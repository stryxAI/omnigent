"""API route for LLM token and cost usage reports (``/v1/usage``)."""

from __future__ import annotations

import asyncio
import os
import time
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Query, Request

from omnigent._wrapper_labels import WRAPPER_LABEL_KEY
from omnigent.entities import Conversation
from omnigent.errors import restart_on_stale_cursor
from omnigent.llms.context_window import compute_llm_cost, fetch_model_pricing
from omnigent.runtime.policies.builder import load_session_usage_and_tree
from omnigent.server.auth import (
    LEVEL_OWNER,
    RESERVED_USER_LOCAL,
    RESERVED_USER_PUBLIC,
    AuthProvider,
)
from omnigent.server.feature_flags import Feature, FeatureFlags, resolve_feature_flags
from omnigent.server.routes._auth_helpers import require_user
from omnigent.server.routes._sessions.helpers import (
    _resolve_harness_impl,
    _resolve_llm_model,
)
from omnigent.server.schemas import (
    DailyCost,
    OpenRouterCredits,
    ProviderCreditsResponse,
    SessionDayUsage,
    SessionUsage,
    UsageReport,
)
from omnigent.stores import ConversationStore, PermissionStore, ProjectStore

# The daily rollup floor for an "all-time" sum: earlier than any real row, so
# ``sum_daily_cost`` with this lower bound totals every recorded day.
_EPOCH_DAY = "0000-00-00"

_OPENROUTER_CREDITS_URL = "https://openrouter.ai/api/v1/credits"
_OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key"
_OPENROUTER_CACHE_TTL_SECONDS = 30.0
_openrouter_cache: tuple[float, OpenRouterCredits] | None = None


def _float_or_none(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        return float(raw)
    except (TypeError, ValueError):
        return None


async def _fetch_openrouter_credits(*, refresh: bool = False) -> OpenRouterCredits | None:
    """Fetch live OpenRouter credit balance and key spend using ``OPENROUTER_API_KEY``."""
    global _openrouter_cache

    api_key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not api_key:
        return None

    now_mono = time.monotonic()
    if (
        not refresh
        and _openrouter_cache is not None
        and now_mono - _openrouter_cache[0] < _OPENROUTER_CACHE_TTL_SECONDS
    ):
        return _openrouter_cache[1]

    headers = {"Authorization": f"Bearer {api_key}"}
    fetched_at = time.time()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(6.0)) as client:
            credits_res, key_res = await asyncio.gather(
                client.get(_OPENROUTER_CREDITS_URL, headers=headers),
                client.get(_OPENROUTER_KEY_URL, headers=headers),
                return_exceptions=True,
            )
    except Exception:
        return OpenRouterCredits(
            available=False,
            error="Unable to reach OpenRouter API",
            fetched_at=fetched_at,
        )

    if isinstance(credits_res, BaseException):
        return OpenRouterCredits(
            available=False,
            error="Unable to reach OpenRouter API",
            fetched_at=fetched_at,
        )

    if credits_res.status_code != 200:
        return OpenRouterCredits(
            available=False,
            error=f"OpenRouter returned HTTP {credits_res.status_code}",
            fetched_at=fetched_at,
        )

    try:
        credits_payload = credits_res.json()
        credits_data = (
            credits_payload.get("data", credits_payload)
            if isinstance(credits_payload, dict)
            else {}
        )
        total_credits = float(credits_data.get("total_credits", 0.0) or 0.0)
        total_usage = float(credits_data.get("total_usage", 0.0) or 0.0)
    except (ValueError, TypeError):
        return OpenRouterCredits(
            available=False,
            error="Unexpected OpenRouter credits response",
            fetched_at=fetched_at,
        )

    key_usage_daily: float | None = None
    key_usage_weekly: float | None = None
    key_usage_monthly: float | None = None
    key_limit: float | None = None
    key_limit_remaining: float | None = None
    is_free_tier = False

    if not isinstance(key_res, BaseException) and key_res.status_code == 200:
        try:
            key_payload = key_res.json()
            key_data = (
                key_payload.get("data", key_payload)
                if isinstance(key_payload, dict)
                else {}
            )
            if isinstance(key_data, dict):
                key_usage_daily = _float_or_none(key_data.get("usage_daily"))
                key_usage_weekly = _float_or_none(key_data.get("usage_weekly"))
                key_usage_monthly = _float_or_none(key_data.get("usage_monthly"))
                key_limit = _float_or_none(key_data.get("limit"))
                key_limit_remaining = _float_or_none(key_data.get("limit_remaining"))
                is_free_tier = bool(key_data.get("is_free_tier", False))
        except (ValueError, TypeError):
            pass

    result = OpenRouterCredits(
        available=True,
        total_credits=total_credits,
        total_usage=total_usage,
        remaining_credits=max(0.0, total_credits - total_usage),
        key_usage_daily=key_usage_daily,
        key_usage_weekly=key_usage_weekly,
        key_usage_monthly=key_usage_monthly,
        key_limit=key_limit,
        key_limit_remaining=key_limit_remaining,
        is_free_tier=is_free_tier,
        fetched_at=fetched_at,
    )
    _openrouter_cache = (time.monotonic(), result)
    return result


def _utc_today() -> str:
    """Return the current UTC calendar day as ``"YYYY-MM-DD"``."""
    from omnigent.db.utils import now_epoch

    return datetime.fromtimestamp(now_epoch(), tz=UTC).date().isoformat()


def _day_offset(day_utc: str, *, days: int) -> str:
    """Return the UTC day *days* before *day_utc*, as ``"YYYY-MM-DD"``."""
    base = datetime.strptime(day_utc, "%Y-%m-%d").replace(tzinfo=UTC)
    return (base - timedelta(days=days)).date().isoformat()


def _int_val(raw: Any) -> int:
    try:
        v = int(raw)
        return v if v > 0 else 0
    except (TypeError, ValueError):
        return 0


def _session_models(usage: dict[str, Any]) -> dict[str, float]:
    """Project a session's ``by_model`` map into a ``{model_id: cost_usd}`` dict."""
    by_model = usage.get("by_model")
    if not isinstance(by_model, dict):
        return {}
    models: dict[str, float] = {}
    for name, bucket in by_model.items():
        if not isinstance(bucket, dict) or "total_cost_usd" not in bucket:
            continue
        try:
            models[str(name)] = float(bucket["total_cost_usd"])
        except (TypeError, ValueError):
            continue
    return models


def _session_model_tokens(usage: dict[str, Any]) -> dict[str, int]:
    """Project a session's ``by_model`` map into a ``{model_id: total_tokens}`` dict."""
    by_model = usage.get("by_model")
    if not isinstance(by_model, dict):
        return {}
    result: dict[str, int] = {}
    for name, bucket in by_model.items():
        if not isinstance(bucket, dict):
            continue
        inp = _int_val(bucket.get("input_tokens"))
        out = _int_val(bucket.get("output_tokens"))
        cr = _int_val(bucket.get("cache_read_input_tokens")) or _int_val(
            bucket.get("cached_input_tokens")
        )
        cw = _int_val(bucket.get("cache_creation_input_tokens"))
        tot = _int_val(bucket.get("total_tokens"))
        if tot == 0:
            tot = inp + out + cr + cw
        if tot > 0:
            result[str(name)] = tot
    return result


def _session_tokens(usage: dict[str, Any]) -> tuple[int, int, int, int, int]:
    """Extract ``(input_tokens, output_tokens, cache_read, cache_write, total_tokens)``."""
    inp = _int_val(usage.get("input_tokens"))
    out = _int_val(usage.get("output_tokens"))
    cr = _int_val(usage.get("cache_read_input_tokens")) or _int_val(
        usage.get("cached_input_tokens")
    )
    cw = _int_val(usage.get("cache_creation_input_tokens"))
    tot = _int_val(usage.get("total_tokens"))

    # Some harnesses (e.g. Antigravity TUI, Codex) accumulate per-model counters
    # more completely than the top-level fields; take the greater of each so
    # historical sessions don't show truncated token totals.
    by_model = usage.get("by_model")
    if isinstance(by_model, dict) and by_model:
        bm_in = sum(_int_val(b.get("input_tokens")) for b in by_model.values() if isinstance(b, dict))
        bm_out = sum(
            _int_val(b.get("output_tokens")) for b in by_model.values() if isinstance(b, dict)
        )
        bm_cr = sum(
            (_int_val(b.get("cache_read_input_tokens")) or _int_val(b.get("cached_input_tokens")))
            for b in by_model.values()
            if isinstance(b, dict)
        )
        bm_cw = sum(
            _int_val(b.get("cache_creation_input_tokens"))
            for b in by_model.values()
            if isinstance(b, dict)
        )
        inp = max(inp, bm_in)
        out = max(out, bm_out)
        cr = max(cr, bm_cr)
        cw = max(cw, bm_cw)

    tot = max(tot, inp + out + cr + cw)
    return inp, out, cr, cw, tot


def _collect_other_harnesses(
    primary: str | None,
    tree: list[Conversation],
    root_id: str,
) -> list[str] | None:
    """Distinct harnesses used by sub-agents, excluding the primary."""
    seen: set[str] = set()
    for conv in tree:
        if conv.id == root_id:
            continue
        h = _resolve_session_harness(conv)
        if h and h != primary:
            seen.add(h)
    return sorted(seen) if seen else None


def _resolve_session_harness(conv: Conversation) -> str | None:
    """Best-effort harness resolution for the usage report."""
    if conv.harness_override:
        return conv.harness_override
    wrapper = conv.labels.get(WRAPPER_LABEL_KEY)
    if wrapper:
        return wrapper.removesuffix("-ui") if wrapper.endswith("-ui") else wrapper
    return _resolve_harness_impl(conv)


def _session_cost(usage: dict[str, Any]) -> float:
    """Read a session's authoritative cumulative cost, or ``0.0`` when unpriced."""
    if "total_cost_usd" not in usage:
        return 0.0
    try:
        return float(usage["total_cost_usd"])
    except (TypeError, ValueError):
        return 0.0


def _resolve_session_costs(
    usage: dict[str, Any],
    *,
    inp: int,
    out: int,
    cr: int,
    cw: int,
    fallback_model: str | None,
) -> tuple[float, dict[str, float], bool, float]:
    """Return ``(cost_usd, models_cost, cost_estimated, estimated_delta)``.

    Uses recorded provider costs when available, and estimates missing USD costs
    from token counts using the MLflow pricing catalog (e.g. Gemini API rates
    for Antigravity sessions). ``estimated_delta`` is the portion added by
    estimation (not previously recorded in ``SqlUserDailyCost``).
    """
    recorded_cost = _session_cost(usage)
    models = _session_models(usage)
    if recorded_cost > 0:
        return recorded_cost, models, False, 0.0

    by_model = usage.get("by_model")
    est_models: dict[str, float] = dict(models)
    est_total = 0.0
    estimated = False

    if isinstance(by_model, dict) and by_model:
        for name, bucket in by_model.items():
            if not isinstance(bucket, dict):
                continue
            model_name = str(name)
            existing = est_models.get(model_name, 0.0)
            if existing > 0:
                est_total += existing
                continue
            b_in = _int_val(bucket.get("input_tokens"))
            b_out = _int_val(bucket.get("output_tokens"))
            b_cr = _int_val(bucket.get("cache_read_input_tokens")) or _int_val(
                bucket.get("cached_input_tokens")
            )
            b_cw = _int_val(bucket.get("cache_creation_input_tokens"))
            if b_in + b_out + b_cr + b_cw == 0:
                continue
            pricing = fetch_model_pricing(model_name)
            if pricing is None:
                continue
            est = compute_llm_cost(
                {
                    "input_tokens": b_in,
                    "output_tokens": b_out,
                    "cache_read_input_tokens": b_cr,
                    "cache_creation_input_tokens": b_cw,
                },
                pricing,
            )
            if est > 0:
                est_models[model_name] = est
                est_total += est
                estimated = True

    if est_total == 0.0 and (inp + out + cr + cw) > 0 and fallback_model:
        pricing = fetch_model_pricing(fallback_model)
        if pricing is not None:
            est = compute_llm_cost(
                {
                    "input_tokens": inp,
                    "output_tokens": out,
                    "cache_read_input_tokens": cr,
                    "cache_creation_input_tokens": cw,
                },
                pricing,
            )
            if est > 0:
                est_models[fallback_model] = est
                est_total = est
                estimated = True

    if estimated and est_total > 0:
        return est_total, est_models, True, est_total
    return recorded_cost, models, False, 0.0


@restart_on_stale_cursor
def _build_usage_report(
    conversation_store: ConversationStore,
    user_id: str | None,
    *,
    include_page_details: bool = False,
    scope: Literal["workspace", "mine"] = "workspace",
    project_store: ProjectStore | None = None,
    permission_store: PermissionStore | None = None,
    factory_runtime: Any = None,
) -> UsageReport:
    """Build the usage report with tokens, costs, project/harness/user metadata."""
    rollup_user = user_id if user_id is not None else RESERVED_USER_LOCAL
    today = _utc_today()
    day_7d = _day_offset(today, days=6)
    day_30d = _day_offset(today, days=29)

    if scope == "workspace" and hasattr(conversation_store, "list_all_daily_costs"):
        daily_costs_raw = conversation_store.list_all_daily_costs(_EPOCH_DAY)
        cost_today = sum(c for d, c in daily_costs_raw if d >= today)
        cost_7d = sum(c for d, c in daily_costs_raw if d >= day_7d)
        cost_30d = sum(c for d, c in daily_costs_raw if d >= day_30d)
        total = sum(c for _, c in daily_costs_raw)
    else:
        cost_today = conversation_store.sum_daily_cost(rollup_user, today)
        cost_7d = conversation_store.sum_daily_cost(rollup_user, day_7d)
        cost_30d = conversation_store.sum_daily_cost(rollup_user, day_30d)
        total = conversation_store.sum_daily_cost(rollup_user, _EPOCH_DAY)
        daily_costs_raw = (
            conversation_store.list_daily_costs(rollup_user, _EPOCH_DAY)
            if include_page_details
            else []
        )

    convs: list[Conversation] = []
    after: str | None = None
    while True:
        page = conversation_store.list_conversations(
            limit=200,
            after=after,
            accessible_by=None if scope == "workspace" else user_id,
            has_agent_id=True,
            include_archived=True,
            kind="default",
            order="desc",
            sort_by="updated_at",
        )
        for conv in page.data:
            if conv.agent_id is not None:
                convs.append(conv)
        if not page.has_more:
            break
        after = page.last_id

    # Batch-resolve project metadata (name + component) across all owners.
    projects_by_id: dict[str, Any] = {}
    project_ids = list(dict.fromkeys(c.project_id for c in convs if c.project_id))
    if project_store is not None and project_ids:
        get_for_access = getattr(project_store, "get_for_access", None)
        if get_for_access is not None:
            projects_by_id = get_for_access(project_ids)

    # Batch-resolve session owners and caller accessibility.
    perms_by_conv: dict[str, list[Any]] = {}
    is_admin = False
    if permission_store is not None and convs:
        perms_by_conv = permission_store.list_for_sessions([c.id for c in convs])
        if user_id is not None:
            is_admin = bool(permission_store.is_admin(user_id))

    project_levels: dict[str, int] = {}
    if (
        scope == "workspace"
        and factory_runtime is not None
        and user_id is not None
        and factory_runtime.may_be_enabled()
        and convs
    ):
        try:
            project_levels = factory_runtime.session_levels(user_id, [c.id for c in convs])
        except Exception:
            project_levels = {}

    daily_map: dict[str, float] = {d: float(c) for d, c in daily_costs_raw}
    sessions: list[SessionUsage] = []
    for conv in convs:
        usage, tree = load_session_usage_and_tree(
            conv.id,
            conversation_store,
            root_conversation_id=conv.root_conversation_id,
        )
        inp, out, cr, cw, tot = _session_tokens(usage)
        resolved_model = (
            conv.model_override or _resolve_llm_model(conv)
            if include_page_details
            else None
        )
        cost_usd, models_cost, cost_estimated, est_delta = _resolve_session_costs(
            usage,
            inp=inp,
            out=out,
            cr=cr,
            cw=cw,
            fallback_model=resolved_model,
        )
        daily_usage: dict[str, SessionDayUsage] = {}
        day_est_total = 0.0
        raw_by_day = usage.get("by_day")
        if isinstance(raw_by_day, dict):
            for day_key, day_bucket in raw_by_day.items():
                if not isinstance(day_key, str) or not isinstance(day_bucket, dict):
                    continue
                d_inp, d_out, d_cr, d_cw, d_tot = _session_tokens(day_bucket)
                d_cost, d_models, _d_est, d_est_delta = _resolve_session_costs(
                    day_bucket,
                    inp=d_inp,
                    out=d_out,
                    cr=d_cr,
                    cw=d_cw,
                    fallback_model=resolved_model,
                )
                if d_est_delta > 0:
                    daily_map[day_key] = daily_map.get(day_key, 0.0) + d_est_delta
                    day_est_total += d_est_delta
                daily_usage[day_key] = SessionDayUsage(
                    cost_usd=d_cost,
                    models=d_models,
                    input_tokens=d_inp,
                    output_tokens=d_out,
                    cache_read_tokens=d_cr,
                    cache_write_tokens=d_cw,
                    total_tokens=d_tot,
                    model_tokens=_session_model_tokens(day_bucket),
                )
        remaining_est_delta = max(0.0, est_delta - day_est_total)
        if remaining_est_delta > 0:
            est_day = datetime.fromtimestamp(conv.updated_at, tz=UTC).date().isoformat()
            daily_map[est_day] = daily_map.get(est_day, 0.0) + remaining_est_delta
        primary_harness = _resolve_session_harness(conv) if include_page_details else None
        other_harnesses = (
            _collect_other_harnesses(primary_harness, tree, conv.id)
            if include_page_details
            else None
        )

        proj = projects_by_id.get(conv.project_id) if conv.project_id else None
        project_name = proj.name if proj is not None else (conv.labels or {}).get("omni_project")
        raw_comp = proj.config.get("component") if proj is not None else None
        component = (
            raw_comp.strip() if isinstance(raw_comp, str) and raw_comp.strip() else None
        )

        grants = perms_by_conv.get(conv.id, [])
        owner = next((g.user_id for g in grants if g.level >= LEVEL_OWNER), None)
        accessible = True
        if scope == "workspace" and permission_store is not None and user_id is not None and not is_admin:
            has_direct = any(g.user_id in (user_id, RESERVED_USER_PUBLIC) for g in grants)
            has_proj = conv.id in project_levels
            accessible = has_direct or has_proj

        sessions.append(
            SessionUsage(
                id=conv.id,
                created_at=conv.created_at,
                updated_at=conv.updated_at,
                title=conv.title if accessible else "Private session",
                cost_usd=cost_usd,
                cost_estimated=cost_estimated,
                models=models_cost,
                input_tokens=inp,
                output_tokens=out,
                cache_read_tokens=cr,
                cache_write_tokens=cw,
                total_tokens=tot,
                model_tokens=_session_model_tokens(usage),
                project_id=conv.project_id,
                project_name=project_name,
                component=component,
                owner=owner,
                accessible=accessible,
                harness=primary_harness,
                other_harnesses=other_harnesses,
                llm_model=resolved_model,
                agent_name=conv.sub_agent_name if include_page_details else None,
                daily_usage=daily_usage,
            )
        )

    daily_costs_merged = sorted(daily_map.items())
    if daily_costs_merged:
        cost_today = sum(c for d, c in daily_costs_merged if d >= today)
        cost_7d = sum(c for d, c in daily_costs_merged if d >= day_7d)
        cost_30d = sum(c for d, c in daily_costs_merged if d >= day_30d)
        total = sum(c for _, c in daily_costs_merged)

    return UsageReport(
        cost_today=cost_today,
        cost_last_7d=cost_7d,
        cost_last_30d=cost_30d,
        total_cost_usd=total,
        daily_costs=[DailyCost(day=d, cost_usd=c) for d, c in daily_costs_merged],
        sessions=sessions,
    )


def create_usage_router(
    conversation_store: ConversationStore,
    *,
    auth_provider: AuthProvider | None = None,
    feature_flags: FeatureFlags | None = None,
    project_store: ProjectStore | None = None,
    permission_store: PermissionStore | None = None,
) -> APIRouter:
    """Create the usage-report router (mounted under ``/v1``)."""
    flags = feature_flags or resolve_feature_flags()
    router = APIRouter()

    @router.get("/usage", response_model=UsageReport)
    async def get_usage(
        request: Request,
        scope: Literal["workspace", "mine"] = Query(default="workspace"),
    ) -> UsageReport:
        """Aggregate LLM token and cost usage across workspace or caller sessions."""
        from omnigent.server.auth import is_guest_user

        user_id = require_user(request, auth_provider)
        effective_scope: Literal["workspace", "mine"] = "mine" if is_guest_user(user_id) else scope
        factory_runtime = getattr(request.app.state, "factory", None)
        return await asyncio.to_thread(
            _build_usage_report,
            conversation_store,
            user_id,
            include_page_details=flags.enabled(Feature.USAGE_PAGE),
            scope=effective_scope,
            project_store=project_store,
            permission_store=permission_store,
            factory_runtime=factory_runtime,
        )

    @router.get("/usage/credits", response_model=ProviderCreditsResponse)
    async def get_usage_credits(
        request: Request,
        refresh: bool = Query(default=False),
    ) -> ProviderCreditsResponse:
        """Return live provider credit balances (currently OpenRouter)."""
        from omnigent.server.auth import is_guest_user

        user_id = require_user(request, auth_provider)
        if is_guest_user(user_id):
            return ProviderCreditsResponse(openrouter=None)
        openrouter = await _fetch_openrouter_credits(refresh=refresh)
        return ProviderCreditsResponse(openrouter=openrouter)

    return router
