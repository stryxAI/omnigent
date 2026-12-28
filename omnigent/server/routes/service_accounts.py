"""Admin API routes for managing OAuth 2.0 service accounts (``/v1/service-accounts``)."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from omnigent.errors import ErrorCode, OmnigentError
from omnigent.server.auth import AuthProvider, UnifiedAuthProvider, effective_admin
from omnigent.server.routes._auth_helpers import require_user
from omnigent.server.service_accounts import (
    create_service_account,
    delete_service_account,
    list_service_accounts,
    rotate_service_account_secret,
)
from omnigent.server.user_profiles import upsert_user_profile
from omnigent.stores.permission_store import PermissionStore


class CreateServiceAccountRequest(BaseModel):
    """Body of ``POST /v1/service-accounts``."""

    name: str = Field(..., min_length=1, max_length=80)
    slug: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=240)
    token_ttl_seconds: int = Field(default=3600, ge=60, le=3600)


def _extract_cookie_secret(auth_provider: AuthProvider | None) -> bytes | None:
    if not isinstance(auth_provider, UnifiedAuthProvider):
        return None
    if auth_provider._source == "oidc" and auth_provider._oidc_config is not None:
        return auth_provider._oidc_config.cookie_secret
    if auth_provider._source == "accounts" and auth_provider._accounts_config is not None:
        return auth_provider._accounts_config.cookie_secret
    return None


def create_service_accounts_router(
    *,
    auth_provider: AuthProvider | None = None,
    permission_store: PermissionStore | None = None,
) -> APIRouter:
    """Create the admin service-accounts router (mounted under ``/v1``)."""
    router = APIRouter()

    async def _require_admin(request: Request) -> str:
        user_id = require_user(request, auth_provider)
        if user_id is None:
            raise OmnigentError("Authentication required", code=ErrorCode.UNAUTHORIZED)
        is_adm = (
            permission_store is not None
            and effective_admin(await asyncio.to_thread(permission_store.is_admin, user_id))
        )
        if not is_adm:
            raise OmnigentError("Admin privileges required", code=ErrorCode.FORBIDDEN)
        return user_id

    @router.get("/service-accounts")
    async def list_accounts(request: Request) -> dict[str, Any]:
        await _require_admin(request)
        cookie_secret = _extract_cookie_secret(auth_provider)
        records = await asyncio.to_thread(list_service_accounts)
        return {
            "enabled": cookie_secret is not None,
            "token_endpoint": "/oauth/token",
            "service_accounts": [r.to_public_dict() for r in records],
        }

    @router.post("/service-accounts", status_code=201)
    async def create_account(
        request: Request,
        body: CreateServiceAccountRequest,
    ) -> dict[str, Any]:
        admin_id = await _require_admin(request)
        cookie_secret = _extract_cookie_secret(auth_provider)
        if cookie_secret is None:
            raise OmnigentError(
                "Service accounts require OIDC or Accounts auth mode",
                code=ErrorCode.INVALID_INPUT,
            )

        def _create() -> tuple[Any, str]:
            rec, raw_secret = create_service_account(
                name=body.name,
                slug=body.slug,
                description=body.description,
                token_ttl_seconds=body.token_ttl_seconds,
                created_by=admin_id,
                cookie_secret=cookie_secret,
            )
            if permission_store is not None:
                if permission_store.is_admin(rec.sub):
                    delete_service_account(rec.client_id)
                    raise OmnigentError(
                        f"Identity {rec.sub!r} is an admin and cannot be a service account",
                        code=ErrorCode.INVALID_INPUT,
                    )
                permission_store.ensure_user(rec.sub)
            upsert_user_profile(rec.sub, display_name=rec.name)
            return rec, raw_secret

        rec, raw_secret = await asyncio.to_thread(_create)
        return {
            "service_account": rec.to_public_dict(),
            "client_id": rec.client_id,
            "client_secret": raw_secret,
            "sub": rec.sub,
            "token_endpoint": "/oauth/token",
        }

    @router.post("/service-accounts/{client_id}/rotate")
    async def rotate_account_secret(request: Request, client_id: str) -> dict[str, Any]:
        await _require_admin(request)
        cookie_secret = _extract_cookie_secret(auth_provider)
        if cookie_secret is None:
            raise OmnigentError(
                "Service accounts require OIDC or Accounts auth mode",
                code=ErrorCode.INVALID_INPUT,
            )
        rotated = await asyncio.to_thread(
            rotate_service_account_secret,
            client_id,
            cookie_secret=cookie_secret,
        )
        if rotated is None:
            raise OmnigentError("Service account not found", code=ErrorCode.NOT_FOUND)
        rec, raw_secret = rotated
        return {
            "service_account": rec.to_public_dict(),
            "client_id": rec.client_id,
            "client_secret": raw_secret,
            "sub": rec.sub,
            "token_endpoint": "/oauth/token",
        }

    @router.delete("/service-accounts/{client_id}", status_code=204)
    async def revoke_account(request: Request, client_id: str) -> Response:
        await _require_admin(request)
        removed = await asyncio.to_thread(delete_service_account, client_id)
        if removed is None:
            raise OmnigentError("Service account not found", code=ErrorCode.NOT_FOUND)
        return Response(status_code=204)

    return router
