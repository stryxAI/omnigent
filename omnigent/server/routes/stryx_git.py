"""Proxy routes for Stryx Git & K3s/KVM CI (``/v1/stryx-git/*``).

Access is controlled by ``STRYX_GIT_UI_ALLOWED_USERS`` (comma-separated emails
or ``*`` for all authenticated workspace users, the default).
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from omnigent.errors import ErrorCode, OmnigentError
from omnigent.factory.stryx_git_links import linked_tickets_by_branch
from omnigent.server.auth import AuthProvider
from omnigent.server.routes._auth_helpers import require_user

DEFAULT_ALLOWED_USERS = "*"
DEFAULT_GIT_URL = "http://stryx-git:8790"
DEFAULT_SECRETS_PATH = "/etc/stryx-git/secrets.json"


def _allowed_users() -> set[str]:
    raw = os.environ.get("STRYX_GIT_UI_ALLOWED_USERS", DEFAULT_ALLOWED_USERS)
    return {item.strip().lower() for item in raw.split(",") if item.strip()}


def _is_user_allowed(user_id: str | None) -> bool:
    if not user_id:
        return False
    allowed = _allowed_users()
    if "*" in allowed:
        return True
    return user_id.strip().lower() in allowed


def _load_internal_secret() -> str:
    env_sec = os.environ.get("STRYX_GIT_INTERNAL_SECRET", "").strip()
    if env_sec:
        return env_sec
    secrets_path = Path(os.environ.get("STRYX_GIT_SECRETS_PATH", DEFAULT_SECRETS_PATH))
    if secrets_path.is_file():
        try:
            data = json.loads(secrets_path.read_text(encoding="utf-8"))
            return str(data.get("internal_secret") or "").strip()
        except Exception:
            return ""
    return ""


def _git_base_url() -> str:
    return os.environ.get("STRYX_GIT_INTERNAL_URL", DEFAULT_GIT_URL).strip().rstrip("/")


class CreateRepoBody(BaseModel):
    name: str
    visibility: str = "internal"
    default_branch: str = "main"
    protected_branches: str = "main"


class UpdateRepoBody(BaseModel):
    visibility: str | None = None
    default_branch: str | None = None
    protected_branches: str | None = None


class RepoMemberBody(BaseModel):
    user_id: str
    role: str = "write"


class TriggerRunBody(BaseModel):
    branch: str
    jobs: list[str] | None = None
    all_jobs: bool = False


class MergeBranchBody(BaseModel):
    branch: str
    delete_branch: bool = False


class ApproveBranchBody(BaseModel):
    branch: str
    sha: str | None = None


class QueueMergeBody(BaseModel):
    branch: str
    delete_branch: bool = True
    parent_branch: str | None = None
    title: str | None = None
    description: str | None = None
    merge_strategy: str = "squash"
    source_project: str | None = None
    ticket_ref: str | None = None


class UpdateQueueItemBody(BaseModel):
    title: str | None = None
    description: str | None = None
    merge_strategy: str | None = None
    delete_branch: bool | None = None


class ApproveQueueBody(BaseModel):
    delete_branch: bool | None = None
    title: str | None = None
    description: str | None = None
    merge_strategy: str | None = None


class CreateTokenBody(BaseModel):
    label: str = "laptop"


class PresignArtifactBody(BaseModel):
    name: str
    sha256: str
    size_bytes: int
    content_type: str = "application/octet-stream"
    run_id: int | None = None
    job_name: str | None = None
    branch: str | None = None
    sha: str | None = None
    ref: str | None = None
    pinned: bool = False


class CommitArtifactBody(PresignArtifactBody):
    s3_key: str | None = None


class UpdateArtifactBody(BaseModel):
    pinned: bool | None = None
    ref: str | None = None


class BranchMetaBody(BaseModel):
    branch: str
    title: str | None = None
    description: str | None = None
    ready_status: str | None = None
    parent_branch: str | None = None
    ticket_ref: str | None = None
    source_project: str | None = None


class CreateBranchCommentBody(BaseModel):
    branch: str
    body: str
    kind: str = "comment"
    parent_id: int | None = None
    author_label: str | None = None
    file_path: str | None = None
    line: int | None = None


class UpdateBranchCommentBody(BaseModel):
    body: str | None = None
    kind: str | None = None
    resolved: bool | None = None


def create_stryx_git_router(
    *,
    auth_provider: AuthProvider | None = None,
) -> APIRouter:
    """Create the Stryx Git & CI proxy router (mounted under ``/v1``)."""
    router = APIRouter(prefix="/stryx-git")

    def _require_allowed(request: Request) -> str:
        user_id = require_user(request, auth_provider)
        if not user_id:
            raise OmnigentError("Authentication required", code=ErrorCode.UNAUTHORIZED)
        if not _is_user_allowed(user_id):
            raise OmnigentError("Stryx Git & CI preview is restricted", code=ErrorCode.FORBIDDEN)
        return user_id

    async def _proxy(
        method: str,
        path: str,
        *,
        user_id: str,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        timeout: float = 30.0,
        expect_text: bool = False,
    ) -> Any:
        secret = _load_internal_secret()
        if not secret:
            raise HTTPException(status_code=503, detail="stryx-git internal secret not configured")
        headers = {
            "X-Stryx-Internal-Secret": secret,
            "X-Stryx-User": user_id,
        }
        url = f"{_git_base_url()}{path}"
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.request(
                    method,
                    url,
                    headers=headers,
                    params=params,
                    json=json_body,
                )
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=502, detail=f"stryx-git unreachable: {exc}") from exc

        if resp.status_code >= 400:
            try:
                err_data = resp.json()
                detail = err_data.get("detail", err_data)
            except Exception:
                detail = resp.text or resp.reason_phrase
            raise HTTPException(status_code=resp.status_code, detail=detail)

        if expect_text:
            return Response(content=resp.text, media_type="text/plain; charset=utf-8")
        return resp.json()

    @router.get("/access")
    async def check_access(request: Request) -> dict[str, Any]:
        try:
            user_id = require_user(request, auth_provider)
        except Exception:
            return {"enabled": False}
        enabled = _is_user_allowed(user_id) and bool(_load_internal_secret())
        return {"enabled": enabled}

    @router.get("/repos")
    async def list_repos(request: Request) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "GET",
            "/v1/repos",
            user_id=user_id,
            timeout=20.0,
        )

    def _attach_tree_tickets(
        node: dict[str, Any] | None, links: dict[str, list[dict[str, Any]]]
    ) -> None:
        if not isinstance(node, dict):
            return
        name = str(node.get("name") or "")
        node["linked_tickets"] = links.get(name, [])
        for child in node.get("children") or []:
            _attach_tree_tickets(child, links)

    @router.get("/repos/{repo}/branches")
    async def list_repo_branches(
        request: Request,
        repo: str,
        q: str | None = None,
        filter: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        params: dict[str, Any] = {"limit": limit, "offset": offset}
        if q:
            params["q"] = q
        if filter:
            params["filter"] = filter
        factory = getattr(request.app.state, "factory", None)
        data, links = await asyncio.gather(
            _proxy(
                "GET",
                f"/v1/repos/{quote(repo, safe='')}/branches",
                user_id=user_id,
                params=params,
                timeout=20.0,
            ),
            asyncio.to_thread(linked_tickets_by_branch, factory, user_id, repo),
        )
        if isinstance(data, dict) and isinstance(data.get("branches"), list):
            for br in data["branches"]:
                if isinstance(br, dict):
                    br["linked_tickets"] = links.get(str(br.get("name") or ""), [])
        return data

    @router.get("/repos/{repo}/branches/tree")
    async def get_repo_branch_tree(
        request: Request,
        repo: str,
        days: int = 30,
        queue_only: bool = False,
        ready_only: bool = False,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        params: dict[str, Any] = {
            "days": days,
            "queue_only": "true" if queue_only else "false",
            "ready_only": "true" if ready_only else "false",
        }
        factory = getattr(request.app.state, "factory", None)
        data, links = await asyncio.gather(
            _proxy(
                "GET",
                f"/v1/repos/{quote(repo, safe='')}/branches/tree",
                user_id=user_id,
                params=params,
                timeout=30.0,
            ),
            asyncio.to_thread(linked_tickets_by_branch, factory, user_id, repo),
        )
        if isinstance(data, dict):
            _attach_tree_tickets(data.get("root"), links)
        return data

    @router.get("/repos/{repo}/branch-meta")
    async def get_branch_meta(
        request: Request,
        repo: str,
        branch: str,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "GET",
            f"/v1/repos/{quote(repo, safe='')}/branch-meta",
            user_id=user_id,
            params={"branch": branch},
        )

    @router.patch("/repos/{repo}/branch-meta")
    async def upsert_branch_meta(
        request: Request,
        repo: str,
        body: BranchMetaBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "PATCH",
            f"/v1/repos/{quote(repo, safe='')}/branch-meta",
            user_id=user_id,
            json_body=body.model_dump(exclude_unset=True),
        )

    @router.get("/repos/{repo}/branch-diff")
    async def get_branch_diff(
        request: Request,
        repo: str,
        branch: str,
        parent: str | None = None,
        max_files: int = 200,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        params: dict[str, Any] = {"branch": branch, "max_files": max_files}
        if parent:
            params["parent"] = parent
        return await _proxy(
            "GET",
            f"/v1/repos/{quote(repo, safe='')}/branch-diff",
            user_id=user_id,
            params=params,
            timeout=20.0,
        )

    @router.get("/repos/{repo}/branch-diff-file")
    async def get_branch_diff_file(
        request: Request,
        repo: str,
        branch: str,
        path: str,
        parent: str | None = None,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        params: dict[str, Any] = {"branch": branch, "path": path}
        if parent:
            params["parent"] = parent
        return await _proxy(
            "GET",
            f"/v1/repos/{quote(repo, safe='')}/branch-diff-file",
            user_id=user_id,
            params=params,
            timeout=20.0,
        )

    @router.get("/repos/{repo}/branch-detail")
    async def get_branch_detail(
        request: Request,
        repo: str,
        branch: str,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        factory = getattr(request.app.state, "factory", None)
        data, links = await asyncio.gather(
            _proxy(
                "GET",
                f"/v1/repos/{quote(repo, safe='')}/branch-detail",
                user_id=user_id,
                params={"branch": branch},
                timeout=30.0,
            ),
            asyncio.to_thread(linked_tickets_by_branch, factory, user_id, repo, branch=branch),
        )
        if isinstance(data, dict) and isinstance(data.get("branch"), dict):
            data["branch"]["linked_tickets"] = links.get(branch, [])
        return data

    @router.get("/repos/{repo}/branch-comments")
    async def list_branch_comments_route(
        request: Request,
        repo: str,
        branch: str,
        unresolved_only: bool = False,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        params: dict[str, Any] = {
            "branch": branch,
            "unresolved_only": "true" if unresolved_only else "false",
        }
        return await _proxy(
            "GET",
            f"/v1/repos/{quote(repo, safe='')}/branch-comments",
            user_id=user_id,
            params=params,
        )

    @router.post("/repos/{repo}/branch-comments", status_code=201)
    async def create_branch_comment_route(
        request: Request,
        repo: str,
        body: CreateBranchCommentBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            f"/v1/repos/{quote(repo, safe='')}/branch-comments",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.patch("/branch-comments/{comment_id}")
    async def update_branch_comment_route(
        request: Request,
        comment_id: int,
        body: UpdateBranchCommentBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "PATCH",
            f"/v1/branch-comments/{comment_id}",
            user_id=user_id,
            json_body=body.model_dump(exclude_unset=True),
        )

    @router.delete("/branch-comments/{comment_id}")
    async def delete_branch_comment_route(
        request: Request,
        comment_id: int,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "DELETE",
            f"/v1/branch-comments/{comment_id}",
            user_id=user_id,
        )

    @router.delete("/repos/{repo}/branches/{branch:path}")
    async def delete_repo_branch(request: Request, repo: str, branch: str) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "DELETE",
            f"/v1/repos/{quote(repo, safe='')}/branches/{quote(branch, safe='/')}",
            user_id=user_id,
        )

    @router.post("/repos", status_code=201)
    async def create_repo(request: Request, body: CreateRepoBody) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            "/v1/repos",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.patch("/repos/{repo}")
    async def update_repo(request: Request, repo: str, body: UpdateRepoBody) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "PATCH",
            f"/v1/repos/{quote(repo, safe='')}",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.get("/repos/{repo}/access")
    async def get_repo_access(request: Request, repo: str) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "GET",
            f"/v1/repos/{quote(repo, safe='')}/access",
            user_id=user_id,
        )

    @router.post("/repos/{repo}/members", status_code=201)
    async def upsert_repo_member(
        request: Request,
        repo: str,
        body: RepoMemberBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            f"/v1/repos/{quote(repo, safe='')}/members",
            user_id=user_id,
            json_body=body.model_dump(),
        )

    @router.delete("/repos/{repo}/members/{member_id:path}")
    async def remove_repo_member(request: Request, repo: str, member_id: str) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "DELETE",
            f"/v1/repos/{quote(repo, safe='')}/members/{quote(member_id, safe='')}",
            user_id=user_id,
        )

    @router.get("/runs")
    async def list_runs(
        request: Request,
        repo: str | None = None,
        branch: str | None = None,
        limit: int = 30,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        params: dict[str, Any] = {"limit": limit}
        if repo:
            params["repo"] = repo
        if branch:
            params["branch"] = branch
        return await _proxy("GET", "/v1/runs", user_id=user_id, params=params)

    @router.get("/runs/{run_id}")
    async def get_run(request: Request, run_id: int) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy("GET", f"/v1/runs/{run_id}", user_id=user_id)

    @router.get("/runs/{run_id}/logs")
    async def get_run_logs(request: Request, run_id: int, job: str | None = None) -> Response:
        user_id = _require_allowed(request)
        params = {"job": job} if job else None
        return await _proxy(
            "GET",
            f"/v1/runs/{run_id}/logs",
            user_id=user_id,
            params=params,
            expect_text=True,
        )

    @router.post("/repos/{repo}/run")
    async def trigger_run(request: Request, repo: str, body: TriggerRunBody) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            f"/v1/repos/{quote(repo, safe='')}/run",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.post("/repos/{repo}/approve")
    async def approve_branch(request: Request, repo: str, body: ApproveBranchBody) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            f"/v1/repos/{quote(repo, safe='')}/approve",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.get("/queue")
    async def list_queue(
        request: Request,
        repo: str | None = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        params: dict[str, Any] = {"limit": limit}
        if repo:
            params["repo"] = repo
        return await _proxy("GET", "/v1/queue", user_id=user_id, params=params)

    @router.post("/repos/{repo}/queue", status_code=201)
    async def enqueue_merge(
        request: Request,
        repo: str,
        body: QueueMergeBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            f"/v1/repos/{quote(repo, safe='')}/queue",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.patch("/queue/{item_id}")
    async def update_queue_item(
        request: Request,
        item_id: int,
        body: UpdateQueueItemBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "PATCH",
            f"/v1/queue/{item_id}",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.post("/queue/{item_id}/approve")
    async def approve_queue_item(
        request: Request,
        item_id: int,
        body: ApproveQueueBody | None = None,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        payload = body.model_dump(exclude_none=True) if body is not None else {}
        return await _proxy(
            "POST",
            f"/v1/queue/{item_id}/approve",
            user_id=user_id,
            json_body=payload,
        )

    @router.delete("/queue/{item_id}")
    async def cancel_queue_item(request: Request, item_id: int) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy("DELETE", f"/v1/queue/{item_id}", user_id=user_id)

    @router.post("/repos/{repo}/merge")
    async def merge_branch(request: Request, repo: str, body: MergeBranchBody) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            f"/v1/repos/{quote(repo, safe='')}/merge",
            user_id=user_id,
            json_body=body.model_dump(),
            timeout=1800.0,
        )

    @router.get("/tokens")
    async def list_tokens(request: Request) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy("GET", "/v1/tokens", user_id=user_id)

    @router.post("/tokens", status_code=201)
    async def create_token(request: Request, body: CreateTokenBody) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy("POST", "/v1/tokens", user_id=user_id, json_body=body.model_dump())

    @router.delete("/tokens/{pat_id}")
    async def revoke_token(request: Request, pat_id: str) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy("DELETE", f"/v1/tokens/{quote(pat_id, safe='')}", user_id=user_id)

    @router.get("/repos/{repo}/artifacts")
    async def list_repo_artifacts(
        request: Request,
        repo: str,
        branch: str | None = None,
        ref: str | None = None,
        run_id: int | None = None,
        name: str | None = None,
        pinned_only: bool = False,
        limit: int = 100,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        params: dict[str, Any] = {"limit": limit}
        if branch:
            params["branch"] = branch
        if ref:
            params["ref"] = ref
        if run_id is not None:
            params["run_id"] = run_id
        if name:
            params["name"] = name
        if pinned_only:
            params["pinned_only"] = "true"
        return await _proxy(
            "GET",
            f"/v1/repos/{quote(repo, safe='')}/artifacts",
            user_id=user_id,
            params=params,
        )

    @router.post("/repos/{repo}/artifacts/presign-upload")
    async def presign_artifact_upload(
        request: Request,
        repo: str,
        body: PresignArtifactBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            f"/v1/repos/{quote(repo, safe='')}/artifacts/presign-upload",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.post("/repos/{repo}/artifacts/commit", status_code=201)
    async def commit_artifact(
        request: Request,
        repo: str,
        body: CommitArtifactBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "POST",
            f"/v1/repos/{quote(repo, safe='')}/artifacts/commit",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.get("/repos/{repo}/artifacts/{artifact_id}/download-url")
    async def get_artifact_download_url(
        request: Request,
        repo: str,
        artifact_id: int,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "GET",
            f"/v1/repos/{quote(repo, safe='')}/artifacts/{artifact_id}/download",
            user_id=user_id,
            params={"json": "1"},
        )

    @router.patch("/repos/{repo}/artifacts/{artifact_id}")
    async def update_artifact(
        request: Request,
        repo: str,
        artifact_id: int,
        body: UpdateArtifactBody,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "PATCH",
            f"/v1/repos/{quote(repo, safe='')}/artifacts/{artifact_id}",
            user_id=user_id,
            json_body=body.model_dump(exclude_none=True),
        )

    @router.delete("/repos/{repo}/artifacts/{artifact_id}")
    async def delete_artifact(
        request: Request,
        repo: str,
        artifact_id: int,
    ) -> dict[str, Any]:
        user_id = _require_allowed(request)
        return await _proxy(
            "DELETE",
            f"/v1/repos/{quote(repo, safe='')}/artifacts/{artifact_id}",
            user_id=user_id,
        )

    return router
