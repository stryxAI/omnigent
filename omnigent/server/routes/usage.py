"""API route for LLM token and cost usage reports (``/v1/usage``)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Query, Request

from omnigent._wrapper_labels import WRAPPER_LABEL_KEY
from omnigent.entities import Conversation
from omnigent.errors import restart_on_stale_cursor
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
from omnigent.server.schemas import DailyCost, SessionUsage, UsageReport
from omnigent.stores import ConversationStore, PermissionStore, ProjectStore

# The daily rollup floor for an "all-time" sum: earlier than any real row, so
# ``sum_daily_cost`` with this lower bound totals every recorded day.
_EPOCH_DAY = "0000-00-00"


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

    # Some harnesses (e.g. Antigravity TUI) populate per-model input_tokens even
    # when the top-level input_tokens field is 0.
    by_model = usage.get("by_model")
    if isinstance(by_model, dict) and by_model:
        if inp == 0:
            inp = sum(_int_val(b.get("input_tokens")) for b in by_model.values() if isinstance(b, dict))
        if out == 0:
            out = sum(_int_val(b.get("output_tokens")) for b in by_model.values() if isinstance(b, dict))
        if cr == 0:
            cr = sum(
                (_int_val(b.get("cache_read_input_tokens")) or _int_val(b.get("cached_input_tokens")))
                for b in by_model.values()
                if isinstance(b, dict)
            )
        if cw == 0:
            cw = sum(
                _int_val(b.get("cache_creation_input_tokens"))
                for b in by_model.values()
                if isinstance(b, dict)
            )

    if tot == 0:
        tot = inp + out + cr + cw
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

    sessions: list[SessionUsage] = []
    for conv in convs:
        usage, tree = load_session_usage_and_tree(
            conv.id,
            conversation_store,
            root_conversation_id=conv.root_conversation_id,
        )
        inp, out, cr, cw, tot = _session_tokens(usage)
        cost_usd = _session_cost(usage)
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
                models=_session_models(usage),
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
                llm_model=(
                    conv.model_override or _resolve_llm_model(conv)
                    if include_page_details
                    else None
                ),
                agent_name=conv.sub_agent_name if include_page_details else None,
            )
        )

    return UsageReport(
        cost_today=cost_today,
        cost_last_7d=cost_7d,
        cost_last_30d=cost_30d,
        total_cost_usd=total,
        daily_costs=[DailyCost(day=d, cost_usd=c) for d, c in daily_costs_raw],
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
        user_id = require_user(request, auth_provider)
        factory_runtime = getattr(request.app.state, "factory", None)
        return await asyncio.to_thread(
            _build_usage_report,
            conversation_store,
            user_id,
            include_page_details=flags.enabled(Feature.USAGE_PAGE),
            scope=scope,
            project_store=project_store,
            permission_store=permission_store,
            factory_runtime=factory_runtime,
        )

    return router
