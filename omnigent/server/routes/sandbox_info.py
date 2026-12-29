"""On-demand sandbox image & pod metadata route (``GET /v1/sessions/{session_id}/sandbox-info``).

Called lazily when the user opens the Agent Info popover in the Web UI.
Reads the live Kubernetes Pod's running image tag + resolved sha256 digest and
optionally compares it against the runner metrics catalog to report whether the
pod is running the latest built image.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any

import httpx
from fastapi import APIRouter, Request

from omnigent.errors import ErrorCode, OmnigentError
from omnigent.server.auth import LEVEL_READ, AuthProvider
from omnigent.server.routes._auth_helpers import require_access, require_user
from omnigent.stores import ConversationStore
from omnigent.stores.host_store import HostStore
from omnigent.stores.permission_store import PermissionStore

_logger = logging.getLogger(__name__)

_POD_CACHE_TTL_S = 10.0
_METRICS_CACHE_TTL_S = 15.0

_pod_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_metrics_cache: tuple[float, list[dict[str, Any]]] | None = None


def _short_image_ref(full_ref: str) -> str:
    """Strip localhost/private registry host prefix (e.g. ``127.0.0.1:5000/stryx-host:base`` -> ``stryx-host:base``)."""
    if "/" in full_ref:
        first, rest = full_ref.split("/", 1)
        if "." in first or ":" in first or first == "localhost":
            return rest
    return full_ref


def _extract_sha256_digest(image_id: str | None) -> tuple[str | None, str | None]:
    """Return ``(full_digest, short_12_hex)`` from a K8s ``imageID`` string."""
    if not image_id:
        return None, None
    idx = image_id.find("sha256:")
    if idx == -1:
        return None, None
    digest = image_id[idx:].strip()
    hex_part = digest[len("sha256:") :]
    if not hex_part:
        return None, None
    return digest, hex_part[:12]


def _query_k8s_pod_sync(sandbox_id: str, namespace: str) -> dict[str, Any]:
    now = time.monotonic()
    cached = _pod_cache.get(sandbox_id)
    if cached is not None and now - cached[0] < _POD_CACHE_TTL_S:
        return dict(cached[1])

    from kubernetes import client as k8s_client
    from kubernetes import config as k8s_config

    kubeconfig = os.environ.get("OMNIGENT_KUBERNETES_KUBECONFIG") or None
    if kubeconfig and os.path.isfile(kubeconfig):
        k8s_config.load_kube_config(config_file=kubeconfig)
    else:
        try:
            k8s_config.load_incluster_config()
        except Exception:
            k8s_config.load_kube_config()

    v1 = k8s_client.CoreV1Api()
    pods = v1.list_namespaced_pod(
        namespace=namespace,
        label_selector=f"job-name={sandbox_id}",
        timeout_seconds=5,
    ).items
    if not pods:
        result: dict[str, Any] = {"pod_found": False}
        _pod_cache[sandbox_id] = (now, result)
        return dict(result)

    # Prefer a Running pod, else newest creation timestamp.
    pods.sort(
        key=lambda p: (
            1 if (p.status and p.status.phase == "Running") else 0,
            p.metadata.creation_timestamp.timestamp()
            if (p.metadata and p.metadata.creation_timestamp)
            else 0.0,
        ),
        reverse=True,
    )
    pod = pods[0]
    statuses = list((pod.status.container_statuses or []) if pod.status else [])
    cs = next((c for c in statuses if c.name == "host"), statuses[0] if statuses else None)
    spec_containers = list((pod.spec.containers or []) if pod.spec else [])
    spec_c = next(
        (c for c in spec_containers if c.name == "host"),
        spec_containers[0] if spec_containers else None,
    )

    full_image = (cs.image if cs and cs.image else None) or (spec_c.image if spec_c else None)
    digest, short_digest = _extract_sha256_digest(cs.image_id if cs else None)
    started_at: str | None = None
    if cs and cs.state and cs.state.running and cs.state.running.started_at:
        started_at = cs.state.running.started_at.isoformat()
    elif pod.status and pod.status.start_time:
        started_at = pod.status.start_time.isoformat()

    result = {
        "pod_found": True,
        "pod_name": pod.metadata.name if pod.metadata else None,
        "phase": pod.status.phase if pod.status else None,
        "full_image": full_image,
        "image": _short_image_ref(full_image) if full_image else None,
        "image_digest": digest,
        "short_digest": short_digest,
        "started_at": started_at,
    }
    _pod_cache[sandbox_id] = (now, result)
    return dict(result)


async def _fetch_runner_images() -> list[dict[str, Any]]:
    global _metrics_cache
    url = os.environ.get("STRYX_RUNNER_METRICS_URL", "http://100.88.200.21:8101/metrics").strip()
    if not url:
        return []
    now = time.monotonic()
    if _metrics_cache is not None and now - _metrics_cache[0] < _METRICS_CACHE_TTL_S:
        return _metrics_cache[1]
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(url)
            if resp.status_code == 200:
                images = resp.json().get("images") or []
                if isinstance(images, list):
                    _metrics_cache = (now, images)
                    return images
    except Exception:
        _logger.debug("Runner metrics unavailable for sandbox-info comparison", exc_info=True)
    return _metrics_cache[1] if _metrics_cache is not None else []


def create_sandbox_info_router(
    *,
    auth_provider: AuthProvider | None = None,
    host_store: HostStore | None = None,
    conversation_store: ConversationStore | None = None,
    permission_store: PermissionStore | None = None,
) -> APIRouter:
    """Create the ``/v1/sessions/{session_id}/sandbox-info`` route."""
    router = APIRouter()

    @router.get("/sessions/{session_id}/sandbox-info")
    async def get_session_sandbox_info(
        session_id: str,
        request: Request,
    ) -> dict[str, Any]:
        user_id = require_user(request, auth_provider)
        if auth_provider is not None and not user_id:
            raise OmnigentError("Authentication required", code=ErrorCode.UNAUTHORIZED)
        if conversation_store is None:
            return {"managed": False}

        conv = await require_access(
            user_id,
            session_id,
            LEVEL_READ,
            auth_provider=auth_provider,
            permission_store=permission_store,
            conversation_store=conversation_store,
        )
        if not conv.host_id or host_store is None:
            return {"managed": False}

        host = await asyncio.to_thread(host_store.get_host, conv.host_id)
        if host is None or not host.sandbox_provider:
            return {"managed": False}

        base: dict[str, Any] = {
            "managed": True,
            "sandbox_provider": host.sandbox_provider,
            "sandbox_id": host.sandbox_id,
        }
        if host.sandbox_provider != "kubernetes" or not host.sandbox_id:
            return base

        namespace = "omnigent-sandboxes"
        sandbox_cfg = getattr(request.app.state, "sandbox_config", None)
        if sandbox_cfg is not None:
            k8s_target = getattr(sandbox_cfg, "kubernetes", None)
            if k8s_target is not None and getattr(k8s_target, "namespace", None):
                namespace = str(k8s_target.namespace)

        try:
            pod_info = await asyncio.to_thread(_query_k8s_pod_sync, host.sandbox_id, namespace)
        except Exception:
            _logger.debug("Failed to inspect K8s pod for sandbox %s", host.sandbox_id, exc_info=True)
            return base

        base.update(pod_info)
        full_image = pod_info.get("full_image")
        short_image = pod_info.get("image")
        running_digest = pod_info.get("image_digest")

        if full_image or short_image:
            catalog = await _fetch_runner_images()
            match = next(
                (
                    item
                    for item in catalog
                    if isinstance(item, dict)
                    and (
                        (full_image and item.get("full_ref") == full_image)
                        or (short_image and item.get("ref") == short_image)
                    )
                ),
                None,
            )
            if match is not None:
                latest_digest = match.get("digest")
                latest_short = (
                    latest_digest[len("sha256:") : len("sha256:") + 12]
                    if isinstance(latest_digest, str) and latest_digest.startswith("sha256:")
                    else None
                )
                base["latest_digest"] = latest_digest
                base["latest_short_digest"] = latest_short
                base["latest_created_at"] = match.get("created_at")
                base["dockerfile_url"] = match.get("dockerfile_url")
                if running_digest and latest_digest:
                    base["up_to_date"] = running_digest == latest_digest

        return base

    return router
