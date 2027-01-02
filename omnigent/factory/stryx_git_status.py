"""Live Stryx Git branch status for Omnigent Factory ticket outputs.

Resolves Stryx Git branch links (``/git-ci?tab=branches&repo=...&branch=...``)
using the caller's identity via the internal Stryx Git service, returning the
same status shape as GitHub/GitLab PR status reads so Factory ticket cards and
panels show live Draft/Open/Merged + CI pipeline state automatically.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from typing import Any
from urllib.parse import quote

import httpx

from omnigent.factory.ticket_outputs import parse_stryx_git_branch_url
from omnigent.server.routes.stryx_git import _git_base_url, _load_internal_secret

_TIMEOUT_S = 6.0
_DEADLINE_S = 12.0

_CI_STATUS_TO_PIPELINE: dict[str, str] = {
    "passed": "success",
    "failed": "failed",
    "timeout": "failed",
    "running": "running",
    "queued": "pending",
    "skipped": "skipped",
}


def is_stryx_git_branch_url(url: str) -> bool:
    return parse_stryx_git_branch_url(url) is not None


def _unavailable(url: str, reason: str) -> dict[str, Any]:
    return {"url": url, "availability": "unavailable", "reason": reason}


async def _read_one(
    client: httpx.AsyncClient,
    url: str,
    repo: str,
    branch: str,
    headers: dict[str, str],
) -> dict[str, Any]:
    base = _git_base_url()
    enc_repo = quote(repo, safe="")
    try:
        resp = await client.get(
            f"{base}/v1/repos/{enc_repo}/branch-detail",
            params={"branch": branch},
            headers=headers,
            timeout=_TIMEOUT_S,
        )
        if resp.status_code in (401, 403):
            return _unavailable(url, "inaccessible")
        if resp.status_code == 404:
            # Branch may have been merged and deleted — check recent merge queue history
            q_resp = await client.get(
                f"{base}/v1/queue",
                params={"repo": repo, "limit": 100},
                headers=headers,
                timeout=_TIMEOUT_S,
            )
            merged = False
            if q_resp.status_code == 200:
                items = (q_resp.json() or {}).get("items", [])
                merged = any(
                    it.get("branch") == branch and it.get("status") == "merged"
                    for it in items
                )
            return {
                "url": url,
                "availability": "available",
                "state": "MERGED" if merged else "CLOSED",
                "is_draft": False,
                "merge_state_status": None,
                "checks_supported": False,
                "checks": {"failing": 0, "pending": 0, "total": 0},
                "pipeline": None,
            }
        if resp.status_code != 200:
            return _unavailable(url, "provider_error")

        data = resp.json()
        br = data.get("branch") if isinstance(data, dict) else None
        if not isinstance(br, dict):
            return _unavailable(url, "provider_error")

        meta = br.get("meta") if isinstance(br.get("meta"), dict) else {}
        is_ready = meta.get("ready_status") == "ready"
        active_q = br.get("active_queue_item")
        latest_run = br.get("latest_run")
        pipeline: dict[str, str] | None = None
        if isinstance(latest_run, dict) and latest_run.get("status"):
            raw_st = str(latest_run["status"]).lower()
            pipeline = {"status": _CI_STATUS_TO_PIPELINE.get(raw_st, "unknown")}

        return {
            "url": url,
            "availability": "available",
            "state": "OPEN",
            "is_draft": not is_ready and not active_q,
            "merge_state_status": None,
            "checks_supported": False,
            "checks": {"failing": 0, "pending": 0, "total": 0},
            "pipeline": pipeline,
        }
    except (httpx.TimeoutException, TimeoutError):
        return _unavailable(url, "timeout")
    except (httpx.HTTPError, ValueError, TypeError):
        return _unavailable(url, "provider_error")


async def pull_request_statuses(
    urls: Sequence[str], *, user_id: str
) -> list[dict[str, Any]]:
    """Fetch live branch + CI state for Stryx Git branch URLs linked on a ticket."""
    targets: list[tuple[str, str, str]] = []
    for url in urls:
        parsed = parse_stryx_git_branch_url(url)
        if parsed is not None:
            targets.append((url, parsed[0], parsed[1]))
    if not targets:
        return []
    secret = _load_internal_secret()
    if not secret:
        return [_unavailable(url, "provider_error") for url, _, _ in targets]

    headers = {
        "X-Stryx-Internal-Secret": secret,
        "X-Stryx-User": user_id,
    }
    slots = asyncio.Semaphore(4)

    async with httpx.AsyncClient(timeout=_TIMEOUT_S) as client:

        async def _bounded(u: str, r: str, b: str) -> dict[str, Any]:
            async with slots:
                return await _read_one(client, u, r, b, headers)

        try:
            async with asyncio.timeout(_DEADLINE_S):
                results = await asyncio.gather(*(_bounded(u, r, b) for u, r, b in targets))
            return list(results)
        except TimeoutError:
            return [_unavailable(u, "timeout") for u, _, _ in targets]
