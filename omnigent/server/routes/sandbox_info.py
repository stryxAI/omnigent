"""On-demand sandbox image & pod metadata route (``GET /v1/sessions/{session_id}/sandbox-info``).

Called lazily when the user opens the Agent Info popover in the Web UI.
Reads the live Kubernetes Pod's running image tag + resolved sha256 digest and
optionally compares it against the runner metrics catalog to report whether the
pod is running the latest built image.
"""

from __future__ import annotations

import asyncio
import copy
import logging
import os
import threading
import time
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Request

from omnigent.errors import ErrorCode, OmnigentError
from omnigent.server.auth import LEVEL_EDIT, LEVEL_READ, AuthProvider
from omnigent.server.routes._auth_helpers import require_access, require_user
from omnigent.stores import ConversationStore
from omnigent.stores.host_store import HostStore
from omnigent.stores.permission_store import PermissionStore

_logger = logging.getLogger(__name__)

_POD_CACHE_TTL_S = 10.0
_METRICS_CACHE_TTL_S = 15.0
_UPGRADE_LOCK_GUARD = threading.Lock()
_UPGRADE_LOCKS: dict[str, threading.Lock] = {}

_pod_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_metrics_cache: tuple[float, list[dict[str, Any]]] | None = None

_K8S_JOB_GENERATED_LABELS = frozenset(
    {
        "controller-uid",
        "batch.kubernetes.io/controller-uid",
        "job-name",
        "batch.kubernetes.io/job-name",
    }
)


def _sandbox_upgrade_lock(sandbox_id: str) -> threading.Lock:
    with _UPGRADE_LOCK_GUARD:
        lock = _UPGRADE_LOCKS.get(sandbox_id)
        if lock is None:
            lock = threading.Lock()
            _UPGRADE_LOCKS[sandbox_id] = lock
        return lock


def _load_k8s_config() -> None:
    from kubernetes import config as k8s_config

    kubeconfig = os.environ.get("OMNIGENT_KUBERNETES_KUBECONFIG") or None
    if kubeconfig and os.path.isfile(kubeconfig):
        k8s_config.load_kube_config(config_file=kubeconfig)
    else:
        try:
            k8s_config.load_incluster_config()
        except Exception:
            k8s_config.load_kube_config()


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


def _query_k8s_pod_sync(sandbox_id: str, namespace: str, *, bypass_cache: bool = False) -> dict[str, Any]:
    now = time.monotonic()
    if not bypass_cache:
        cached = _pod_cache.get(sandbox_id)
        if cached is not None and now - cached[0] < _POD_CACHE_TTL_S:
            return dict(cached[1])

    from kubernetes import client as k8s_client

    _load_k8s_config()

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


def _upgrade_k8s_job_sync(sandbox_id: str, namespace: str) -> dict[str, Any]:
    """Recreate a managed sandbox K8s Job in place, preserving its PVC and host token.

    Deletes the existing Job with Foreground propagation so the old pod stops and
    releases its ``/home/omnigent`` PVC cleanly, then recreates the Job with the
    same name and ``imagePullPolicy: Always`` so K3s pulls the newest image tag.
    """
    from kubernetes import client as k8s_client
    from kubernetes.client.rest import ApiException

    lock = _sandbox_upgrade_lock(sandbox_id)
    if not lock.acquire(blocking=False):
        raise HTTPException(
            status_code=409,
            detail="An upgrade is already in progress for this sandbox.",
        )
    try:
        _load_k8s_config()
        batch_v1 = k8s_client.BatchV1Api()
        try:
            old_job = batch_v1.read_namespaced_job(name=sandbox_id, namespace=namespace)
        except ApiException as exc:
            if exc.status == 404:
                raise HTTPException(
                    status_code=404,
                    detail=f"Sandbox Job '{sandbox_id}' not found in namespace '{namespace}'.",
                ) from exc
            raise

        # Build a clean Job object preserving PVC mounts, env vars, secrets, and resources
        job_labels = {
            k: v
            for k, v in (old_job.metadata.labels or {}).items()
            if k not in _K8S_JOB_GENERATED_LABELS
        }
        job_annotations = {
            k: v
            for k, v in (old_job.metadata.annotations or {}).items()
            if k != "kubectl.kubernetes.io/last-applied-configuration"
        }
        tpl = copy.deepcopy(old_job.spec.template)
        if tpl.metadata is None:
            tpl.metadata = k8s_client.V1ObjectMeta()
        tpl.metadata.creation_timestamp = None
        tpl.metadata.labels = {
            k: v
            for k, v in (tpl.metadata.labels or {}).items()
            if k not in _K8S_JOB_GENERATED_LABELS
        }
        if tpl.spec and tpl.spec.containers:
            for container in tpl.spec.containers:
                container.image_pull_policy = "Always"
        if tpl.spec and tpl.spec.init_containers:
            for container in tpl.spec.init_containers:
                container.image_pull_policy = "Always"

        new_spec = k8s_client.V1JobSpec(
            template=tpl,
            backoff_limit=old_job.spec.backoff_limit,
            active_deadline_seconds=old_job.spec.active_deadline_seconds,
            ttl_seconds_after_finished=old_job.spec.ttl_seconds_after_finished,
            completions=old_job.spec.completions,
            parallelism=old_job.spec.parallelism,
        )
        new_job = k8s_client.V1Job(
            api_version="batch/v1",
            kind="Job",
            metadata=k8s_client.V1ObjectMeta(
                name=sandbox_id,
                namespace=namespace,
                labels=job_labels or None,
                annotations=job_annotations or None,
            ),
            spec=new_spec,
        )

        # Delete old Job with Foreground propagation so the old pod releases the RWO PVC first
        batch_v1.delete_namespaced_job(
            name=sandbox_id,
            namespace=namespace,
            propagation_policy="Foreground",
        )
        deadline = time.monotonic() + 45.0
        while time.monotonic() < deadline:
            try:
                batch_v1.read_namespaced_job(name=sandbox_id, namespace=namespace)
            except ApiException as exc:
                if exc.status == 404:
                    break
                raise
            time.sleep(0.5)
        else:
            raise HTTPException(
                status_code=504,
                detail="Timed out waiting for old sandbox pod to terminate.",
            )

        batch_v1.create_namespaced_job(namespace=namespace, body=new_job)
        _pod_cache.pop(sandbox_id, None)

        # Wait briefly for the new pod to enter Running so the UI immediately sees the new digest
        wait_until = time.monotonic() + 20.0
        pod_info: dict[str, Any] = {"pod_found": False}
        while time.monotonic() < wait_until:
            pod_info = _query_k8s_pod_sync(sandbox_id, namespace, bypass_cache=True)
            if pod_info.get("pod_found") and pod_info.get("phase") == "Running" and pod_info.get("image_digest"):
                break
            time.sleep(1.0)
        return pod_info
    finally:
        lock.release()


async def _fetch_runner_images() -> list[dict[str, Any]]:
    global _metrics_cache
    url = os.environ.get("STRYX_RUNNER_METRICS_URL", "http://100.87.215.14:8101/metrics").strip()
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
            permission_store,
            conversation_store,
            read_conversation=True,
        )
        if conv is None or not conv.host_id or host_store is None:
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
        base["session_running"] = bool(
            conv.live_status == "running" or getattr(conv, "background_work_running", False)
        )
        can_upgrade = False
        if pod_info.get("pod_found"):
            try:
                await require_access(
                    user_id,
                    session_id,
                    LEVEL_EDIT,
                    permission_store,
                    conversation_store,
                    read_conversation=False,
                )
                can_upgrade = True
            except Exception:
                can_upgrade = False
        base["can_upgrade"] = can_upgrade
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

    @router.post("/sessions/{session_id}/sandbox-upgrade")
    async def upgrade_session_sandbox(
        session_id: str,
        request: Request,
        force: bool = False,
    ) -> dict[str, Any]:
        user_id = require_user(request, auth_provider)
        if auth_provider is not None and not user_id:
            raise OmnigentError("Authentication required", code=ErrorCode.UNAUTHORIZED)
        if conversation_store is None or host_store is None:
            raise HTTPException(status_code=503, detail="Sandbox upgrade unavailable")

        conv = await require_access(
            user_id,
            session_id,
            LEVEL_EDIT,
            permission_store,
            conversation_store,
            read_conversation=True,
        )
        if conv is None or not conv.host_id:
            raise HTTPException(status_code=404, detail="Session has no managed sandbox")

        if not force and (
            conv.live_status == "running" or getattr(conv, "background_work_running", False)
        ):
            raise HTTPException(
                status_code=409,
                detail="Cannot upgrade sandbox while an agent turn is running. Stop or wait for the turn to finish first.",
            )

        host = await asyncio.to_thread(host_store.get_host, conv.host_id)
        if host is None or host.sandbox_provider != "kubernetes" or not host.sandbox_id:
            raise HTTPException(
                status_code=400,
                detail="Only Kubernetes-managed sandboxes can be upgraded in place.",
            )

        namespace = "omnigent-sandboxes"
        sandbox_cfg = getattr(request.app.state, "sandbox_config", None)
        if sandbox_cfg is not None:
            k8s_target = getattr(sandbox_cfg, "kubernetes", None)
            if k8s_target is not None and getattr(k8s_target, "namespace", None):
                namespace = str(k8s_target.namespace)

        pod_info = await asyncio.to_thread(_upgrade_k8s_job_sync, host.sandbox_id, namespace)
        return {
            "upgraded": True,
            "sandbox_id": host.sandbox_id,
            **pod_info,
        }

    return router
