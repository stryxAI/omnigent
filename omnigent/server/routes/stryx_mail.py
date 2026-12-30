"""Project-scoped RBAC proxy routes for Stryx Mail (``/v1/stryx-mail/*``).

Bridges Stryx OS sandboxes (authenticated via ``Authorization: Bearer host:<token>``)
and Stryx OS Web/Admin users to the isolated ``stryx-mail`` service over Tailscale.

Security model:
- Every sandbox pod carries ``OMNIGENT_HOST_TOKEN`` (hashed in ``hosts.token_hash``)
  and ``OMNIGENT_PRIMARY_SESSION_ID``.
- The server verifies the host launch token against ``hosts``, rejects external guests,
  resolves the session's ``project_id`` strictly from ``omnigent_conversation_metadata``
  rows bound to that exact ``host_id`` (a pod can NEVER spoof another session's project),
  maps the project name/id via ``STRYX_MAIL_PROJECT_TAGS`` (e.g. ``biz_log:business``),
  and injects the resulting ``X-Allowed-Tags`` + ``X-Stryx-Mail-Secret`` headers when
  forwarding to ``stryx-mail``.
- Unmapped projects, unbound sessions, and external guests fail closed with HTTP 403.
"""

from __future__ import annotations

import asyncio
import hmac
import logging
import os
import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response
from sqlalchemy import select

from omnigent.db.db_models import (
    SqlConversationMetadata,
    SqlHost,
    SqlProject,
    current_workspace_id,
)
from omnigent.db.utils import now_epoch
from omnigent.errors import ErrorCode, OmnigentError
from omnigent.server.auth import LEVEL_READ, AuthProvider, is_guest_user
from omnigent.server.routes._auth_helpers import require_access, require_user
from omnigent.stores import ConversationStore
from omnigent.stores.host_store import HostStore, hash_host_launch_token
from omnigent.stores.permission_store import PermissionStore

_logger = logging.getLogger(__name__)

DEFAULT_PROJECT_TAGS = "biz_log:business"


@dataclass(frozen=True)
class MailCallerContext:
    user_id: str
    is_admin: bool
    allowed_tags: tuple[str, ...]
    project_id: str | None = None
    project_name: str | None = None

    @property
    def allowed_tags_header(self) -> str:
        return ",".join(self.allowed_tags)


def parse_project_tags_map(raw: str | None = None) -> dict[str, tuple[str, ...]]:
    """Parse ``STRYX_MAIL_PROJECT_TAGS`` (e.g. ``biz_log:business,compta:billing``).

    Multiple tags for a single project may be separated by ``+`` or ``|``
    (e.g. ``finance:billing+business``). Entries are separated by ``,`` or ``;``.
    Project keys are normalized to lowercase.
    """
    text = (
        os.environ.get("STRYX_MAIL_PROJECT_TAGS", DEFAULT_PROJECT_TAGS)
        if raw is None
        else raw
    )
    mapping: dict[str, tuple[str, ...]] = {}
    for entry in re.split(r"[,;]+", text or ""):
        part = entry.strip()
        if not part or ":" not in part:
            continue
        proj_key, raw_tags = part.split(":", 1)
        proj_norm = proj_key.strip().lower()
        if not proj_norm:
            continue
        tags = tuple(
            dict.fromkeys(
                t.strip().lower() for t in re.split(r"[+|]+", raw_tags) if t.strip()
            )
        )
        if tags:
            mapping[proj_norm] = tags
    return mapping


def _mail_base_url() -> str:
    return os.environ.get("STRYX_MAIL_INTERNAL_URL", "").strip().rstrip("/")


def _mail_internal_secret() -> str:
    return os.environ.get("STRYX_MAIL_INTERNAL_SECRET", "").strip()


def _extract_host_token(request: Request) -> str | None:
    auth = (request.headers.get("authorization") or "").strip()
    if auth.lower().startswith("bearer host:"):
        tok = auth[len("bearer host:") :].strip()
        return tok or None
    alt = (request.headers.get("x-omnigent-host-token") or "").strip()
    return alt or None


def _lookup_tags_for_project(
    mapping: dict[str, tuple[str, ...]],
    *,
    project_id: str | None,
    project_name: str | None,
) -> tuple[str, ...]:
    if project_name:
        tags = mapping.get(project_name.strip().lower())
        if tags:
            return tags
    if project_id:
        tags = mapping.get(project_id.strip().lower())
        if tags:
            return tags
    return ()


def _resolve_host_token_sync(
    host_store: HostStore,
    raw_token: str,
    session_id: str | None,
    mapping: dict[str, tuple[str, ...]],
) -> MailCallerContext:
    digest = hash_host_launch_token(raw_token)
    ws = current_workspace_id()
    now = now_epoch()

    with host_store._session("stryx_mail_auth") as session:
        host_row = session.execute(
            select(SqlHost).where(
                SqlHost.workspace_id == ws,
                SqlHost.token_hash == digest,
                SqlHost.deleted_at.is_(None),
            )
        ).scalar_one_or_none()

        if (
            host_row is None
            or host_row.token_hash is None
            or host_row.token_expires_at is None
            or not hmac.compare_digest(host_row.token_hash, digest)
            or host_row.token_expires_at < now
        ):
            raise HTTPException(status_code=401, detail="Invalid or expired host token")

        if is_guest_user(host_row.user_id):
            raise HTTPException(
                status_code=403,
                detail="External guest accounts are not allowed to access stryx-mail",
            )

        project_id: str | None = None
        clean_sid = (session_id or "").strip()
        if clean_sid:
            try:
                meta = session.execute(
                    select(SqlConversationMetadata).where(
                        SqlConversationMetadata.workspace_id == ws,
                        SqlConversationMetadata.id == clean_sid,
                        SqlConversationMetadata.host_id == host_row.host_id,
                    )
                ).scalar_one_or_none()
            except ValueError:
                meta = None
            if meta is not None and meta.project_id:
                project_id = meta.project_id

        if project_id is None:
            proj_rows = (
                session.execute(
                    select(SqlConversationMetadata.project_id)
                    .where(
                        SqlConversationMetadata.workspace_id == ws,
                        SqlConversationMetadata.host_id == host_row.host_id,
                        SqlConversationMetadata.project_id.is_not(None),
                    )
                    .distinct()
                )
                .scalars()
                .all()
            )
            distinct_projects = [p for p in proj_rows if p]
            if len(distinct_projects) == 1:
                project_id = distinct_projects[0]
            elif len(distinct_projects) > 1:
                raise HTTPException(
                    status_code=403,
                    detail="Multiple projects bound to this host; send X-Omnigent-Session-Id",
                )

        if not project_id:
            raise HTTPException(
                status_code=403,
                detail="This session is not attached to a Stryx OS project; stryx-mail requires a mapped project",
            )

        project_row = session.execute(
            select(SqlProject).where(
                SqlProject.workspace_id == ws,
                SqlProject.id == project_id,
            )
        ).scalar_one_or_none()
        project_name = project_row.name if project_row is not None else None

    allowed = _lookup_tags_for_project(
        mapping, project_id=project_id, project_name=project_name
    )
    if not allowed:
        label = project_name or project_id
        raise HTTPException(
            status_code=403,
            detail=f"Project '{label}' is not authorized to access stryx-mail",
        )

    return MailCallerContext(
        user_id=host_row.user_id,
        is_admin=False,
        allowed_tags=allowed,
        project_id=project_id,
        project_name=project_name,
    )


def _lookup_project_name_sync(host_store: HostStore | None, project_id: str) -> str | None:
    if host_store is None:
        return None
    ws = current_workspace_id()
    with host_store._session("stryx_mail_project_name") as session:
        row = session.execute(
            select(SqlProject.name).where(
                SqlProject.workspace_id == ws,
                SqlProject.id == project_id,
            )
        ).scalar_one_or_none()
        return str(row) if row else None


def create_stryx_mail_router(
    *,
    auth_provider: AuthProvider | None = None,
    host_store: HostStore | None = None,
    conversation_store: ConversationStore | None = None,
    permission_store: PermissionStore | None = None,
    admin_list: Any = None,
) -> APIRouter:
    """Create the Stryx Mail project-scoped RBAC proxy router (mounted under ``/v1``)."""
    router = APIRouter(prefix="/stryx-mail")

    async def _resolve_caller(
        request: Request,
        *,
        project_filter: str | None = None,
        session_id_param: str | None = None,
    ) -> MailCallerContext:
        mapping = parse_project_tags_map()

        # Path 1: Sandbox pod authenticating with OMNIGENT_HOST_TOKEN
        host_token = _extract_host_token(request)
        if host_token is not None:
            if host_store is None:
                raise HTTPException(
                    status_code=503, detail="Host authentication store unavailable"
                )
            sid = (
                request.headers.get("x-omnigent-session-id")
                or session_id_param
                or ""
            ).strip() or None
            return await asyncio.to_thread(
                _resolve_host_token_sync, host_store, host_token, sid, mapping
            )

        # Path 2: Authenticated Web UI / admin caller
        user_id = require_user(request, auth_provider)
        if not user_id:
            raise OmnigentError("Authentication required", code=ErrorCode.UNAUTHORIZED)
        if is_guest_user(user_id):
            raise HTTPException(
                status_code=403,
                detail="External guest accounts are not allowed to access stryx-mail",
            )

        listed_admin = admin_list is not None and bool(admin_list.is_admin(user_id))
        flagged_admin = permission_store is not None and await asyncio.to_thread(
            permission_store.is_admin, user_id
        )
        is_admin = listed_admin or flagged_admin

        if is_admin:
            if project_filter:
                scoped = mapping.get(project_filter.strip().lower())
                if not scoped:
                    raise HTTPException(
                        status_code=403,
                        detail=f"Project '{project_filter}' has no configured stryx-mail tags",
                    )
                return MailCallerContext(
                    user_id=user_id,
                    is_admin=True,
                    allowed_tags=scoped,
                    project_name=project_filter.strip(),
                )
            return MailCallerContext(
                user_id=user_id,
                is_admin=True,
                allowed_tags=("*",),
            )

        # Non-admin web user: must prove access to a session belonging to a mapped project
        sid = (
            session_id_param or request.headers.get("x-omnigent-session-id") or ""
        ).strip()
        if not sid or conversation_store is None:
            raise HTTPException(
                status_code=403,
                detail="Stryx Mail access requires an authorized project session or admin privileges",
            )
        conv = await require_access(
            user_id,
            sid,
            LEVEL_READ,
            permission_store,
            conversation_store,
            read_conversation=True,
        )
        if conv is None or not conv.project_id:
            raise HTTPException(
                status_code=403,
                detail="Session is not attached to a Stryx OS project",
            )
        proj_name = await asyncio.to_thread(
            _lookup_project_name_sync, host_store, conv.project_id
        )
        allowed = _lookup_tags_for_project(
            mapping, project_id=conv.project_id, project_name=proj_name
        )
        if not allowed:
            raise HTTPException(
                status_code=403,
                detail=f"Project '{proj_name or conv.project_id}' is not authorized to access stryx-mail",
            )
        return MailCallerContext(
            user_id=user_id,
            is_admin=False,
            allowed_tags=allowed,
            project_id=conv.project_id,
            project_name=proj_name,
        )

    async def _proxy(
        method: str,
        path: str,
        *,
        ctx: MailCallerContext,
        params: dict[str, Any] | None = None,
        timeout: float = 30.0,
        binary: bool = False,
    ) -> Any:
        base_url = _mail_base_url()
        secret = _mail_internal_secret()
        if not base_url or not secret:
            raise HTTPException(
                status_code=503,
                detail="stryx-mail integration is not configured on this server",
            )
        headers = {
            "X-Stryx-Mail-Secret": secret,
            "X-Allowed-Tags": ctx.allowed_tags_header,
        }
        clean_params = {k: v for k, v in (params or {}).items() if v is not None}
        url = f"{base_url}{path}"
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.request(
                    method,
                    url,
                    headers=headers,
                    params=clean_params,
                )
        except httpx.HTTPError as exc:
            _logger.warning("stryx-mail upstream unreachable (%s %s): %s", method, path, exc)
            raise HTTPException(
                status_code=502, detail=f"stryx-mail service unreachable: {exc}"
            ) from exc

        if resp.status_code >= 400:
            try:
                err_data = resp.json()
                detail = err_data.get("detail", err_data)
            except Exception:
                detail = resp.text or resp.reason_phrase
            raise HTTPException(status_code=resp.status_code, detail=detail)

        if binary:
            out_headers: dict[str, str] = {}
            disp = resp.headers.get("content-disposition")
            if disp:
                out_headers["Content-Disposition"] = disp
            return Response(
                content=resp.content,
                media_type=resp.headers.get("content-type", "application/octet-stream"),
                headers=out_headers,
            )
        return resp.json()

    @router.get("/whoami")
    async def whoami(
        request: Request,
        project: str | None = Query(default=None),
        session_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        ctx = await _resolve_caller(
            request, project_filter=project, session_id_param=session_id
        )
        return {
            "user_id": ctx.user_id,
            "is_admin": ctx.is_admin,
            "project_id": ctx.project_id,
            "project_name": ctx.project_name,
            "allowed_tags": list(ctx.allowed_tags),
        }

    @router.get("/health")
    async def health(
        request: Request,
        project: str | None = Query(default=None),
        session_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        ctx = await _resolve_caller(
            request, project_filter=project, session_id_param=session_id
        )
        return await _proxy("GET", "/health", ctx=ctx, timeout=10.0)

    @router.get("/search")
    async def search_mails(
        request: Request,
        q: str | None = Query(default=None),
        tags: str | None = Query(default=None),
        from_domain: str | None = Query(default=None),
        company: str | None = Query(default=None),
        since: str | None = Query(default=None),
        until: str | None = Query(default=None),
        has_attachments: bool | None = Query(default=None),
        limit: int = Query(default=25, ge=1, le=100),
        offset: int = Query(default=0, ge=0),
        project: str | None = Query(default=None),
        session_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        ctx = await _resolve_caller(
            request, project_filter=project, session_id_param=session_id
        )
        return await _proxy(
            "GET",
            "/v1/mails/search",
            ctx=ctx,
            params={
                "q": q,
                "tags": tags,
                "from_domain": from_domain,
                "company": company,
                "since": since,
                "until": until,
                "has_attachments": has_attachments,
                "limit": limit,
                "offset": offset,
            },
        )

    @router.get("/threads/{thread_id:path}")
    async def get_thread(
        thread_id: str,
        request: Request,
        project: str | None = Query(default=None),
        session_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        ctx = await _resolve_caller(
            request, project_filter=project, session_id_param=session_id
        )
        encoded = quote(thread_id, safe="")
        return await _proxy("GET", f"/v1/mails/threads/{encoded}", ctx=ctx)

    @router.get("/messages/{mail_id}")
    async def get_mail(
        mail_id: str,
        request: Request,
        project: str | None = Query(default=None),
        session_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        ctx = await _resolve_caller(
            request, project_filter=project, session_id_param=session_id
        )
        encoded = quote(mail_id, safe="")
        return await _proxy("GET", f"/v1/mails/{encoded}", ctx=ctx)

    @router.get("/messages/{mail_id}/attachments/{attachment_id}")
    async def download_attachment(
        mail_id: str,
        attachment_id: str,
        request: Request,
        project: str | None = Query(default=None),
        session_id: str | None = Query(default=None),
    ) -> Response:
        ctx = await _resolve_caller(
            request, project_filter=project, session_id_param=session_id
        )
        enc_mail = quote(mail_id, safe="")
        enc_att = quote(attachment_id, safe="")
        return await _proxy(
            "GET",
            f"/v1/mails/{enc_mail}/attachments/{enc_att}",
            ctx=ctx,
            timeout=60.0,
            binary=True,
        )

    @router.delete("/messages/{mail_id}")
    async def delete_mail(
        mail_id: str,
        request: Request,
        reason: str = Query(default="user_deleted"),
        project: str | None = Query(default=None),
        session_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        ctx = await _resolve_caller(
            request, project_filter=project, session_id_param=session_id
        )
        encoded = quote(mail_id, safe="")
        return await _proxy(
            "DELETE",
            f"/v1/mails/{encoded}",
            ctx=ctx,
            params={"reason": reason},
        )

    @router.get("/stats")
    async def stats(
        request: Request,
        project: str | None = Query(default=None),
        session_id: str | None = Query(default=None),
        daily_days: int = Query(default=15, ge=1, le=90),
    ) -> dict[str, Any]:
        # Sandbox pods stay strictly tag-scoped to their project.
        if _extract_host_token(request) is not None:
            ctx = await _resolve_caller(
                request, project_filter=project, session_id_param=session_id
            )
            return await _proxy("GET", "/v1/stats", ctx=ctx, params={"daily_days": daily_days})

        # Web users: any authenticated internal @stryx.ai member may read pure
        # aggregate stats (no email content, no subjects, no company names).
        user_id = require_user(request, auth_provider)
        if not user_id:
            raise OmnigentError("Authentication required", code=ErrorCode.UNAUTHORIZED)
        if is_guest_user(user_id):
            raise HTTPException(
                status_code=403,
                detail="External guest accounts are not allowed to access stryx-mail stats",
            )
        ctx = MailCallerContext(user_id=user_id, is_admin=False, allowed_tags=("*",))
        data = await _proxy(
            "GET",
            "/v1/stats",
            ctx=ctx,
            params={"include_companies": "false", "daily_days": daily_days},
        )
        mapping = parse_project_tags_map()
        data["rbac_mappings"] = {proj: list(tags) for proj, tags in sorted(mapping.items())}
        return data

    @router.post("/sync")
    async def trigger_sync(request: Request) -> dict[str, Any]:
        ctx = await _resolve_caller(request)
        if not ctx.is_admin:
            raise HTTPException(
                status_code=403, detail="Only admins may trigger a manual mail sync"
            )
        return await _proxy("POST", "/v1/sync/trigger", ctx=ctx, timeout=180.0)

    return router
