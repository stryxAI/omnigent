"""Public-on-tailnet download endpoints for the standalone `stryx-bridge` Linux binary."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse

_ALLOWED_ARCHES = ("amd64", "arm64")
_DEFAULT_DIR = "/data/downloads/stryx-bridge"


def _bridge_dir() -> Path:
    return Path(os.environ.get("STRYX_BRIDGE_DOWNLOAD_DIR", _DEFAULT_DIR))


def _binary_path(arch: str) -> Path:
    if arch not in _ALLOWED_ARCHES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported architecture {arch!r}; expected one of {', '.join(_ALLOWED_ARCHES)}.",
        )
    path = _bridge_dir() / f"stryx-bridge-linux-{arch}"
    if not path.is_file():
        raise HTTPException(
            status_code=404,
            detail=f"stryx-bridge binary for linux/{arch} is not published on this server yet.",
        )
    return path


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _public_base_url(request: Request) -> str:
    configured = (
        os.environ.get("OMNIGENT_ACCOUNTS_BASE_URL")
        or os.environ.get("OMNIGENT_DOMAIN")
        or ""
    ).strip()
    if configured:
        if not configured.startswith(("http://", "https://")):
            configured = f"https://{configured}"
        return configured.rstrip("/")
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}".rstrip("/")


def create_stryx_bridge_router() -> APIRouter:
    router = APIRouter()

    @router.get("/stryx-bridge/version")
    async def stryx_bridge_version() -> JSONResponse:
        base = _bridge_dir()
        meta: dict[str, Any] = {"version": "unknown", "built_at": None, "sha256": {}}
        meta_file = base / "version.json"
        if meta_file.is_file():
            try:
                loaded = json.loads(meta_file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    meta.update(loaded)
            except (OSError, ValueError):
                pass
        available: list[str] = []
        sha_map = dict(meta.get("sha256") or {})
        for arch in _ALLOWED_ARCHES:
            p = base / f"stryx-bridge-linux-{arch}"
            if p.is_file():
                available.append(arch)
                if arch not in sha_map:
                    sha_map[arch] = _sha256_file(p)
        meta["sha256"] = sha_map
        meta["available_arches"] = available
        return JSONResponse(meta, headers={"Cache-Control": "no-store"})

    @router.get("/stryx-bridge/download")
    async def stryx_bridge_download(
        arch: str = Query(default="amd64", description="Target Linux architecture: amd64 or arm64"),
    ) -> FileResponse:
        path = _binary_path(arch)
        return FileResponse(
            path=path,
            media_type="application/octet-stream",
            filename="stryx-bridge",
            headers={
                "Cache-Control": "no-store",
                "X-Stryx-Bridge-Arch": arch,
            },
        )

    @router.get("/stryx-bridge/install.sh")
    async def stryx_bridge_install_script(request: Request) -> PlainTextResponse:
        base_url = _public_base_url(request)
        script = f"""#!/usr/bin/env bash
set -euo pipefail

BASE_URL="{base_url}"
OS="$(uname -s)"
if [ "$OS" != "Linux" ]; then
  echo "Erreur : stryx-bridge supporte actuellement Linux uniquement (détecté: $OS)." >&2
  exit 1
fi

RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *)
    echo "Erreur : architecture non supportée ($RAW_ARCH)." >&2
    exit 1
    ;;
esac

TARGET_DIR="${{HOME}}/.local/bin"
TARGET="${{TARGET_DIR}}/stryx-bridge"
mkdir -p "${{TARGET_DIR}}"

TMP="$(mktemp "${{TARGET_DIR}}/.stryx-bridge.XXXXXX")"
trap 'rm -f "${{TMP}}"' EXIT

echo "Téléchargement de stryx-bridge (linux/${{ARCH}}) depuis ${{BASE_URL}}…"
curl -fsSL "${{BASE_URL}}/stryx-bridge/download?arch=${{ARCH}}" -o "${{TMP}}"
chmod 755 "${{TMP}}"
mv -f "${{TMP}}" "${{TARGET}}"

echo "Installé : ${{TARGET}}"
if ! command -v stryx-bridge >/dev/null 2>&1; then
  echo "Ajoute ~/.local/bin à ton PATH si nécessaire :"
  echo '  export PATH="$HOME/.local/bin:$PATH"'
fi
"${{TARGET}}" doctor || true
"""
        return PlainTextResponse(
            script,
            media_type="text/x-shellscript; charset=utf-8",
            headers={"Cache-Control": "no-store"},
        )

    return router
