"""Persistent store for admin-managed OAuth 2.0 client-credentials service accounts.

Stored in ``<data_dir>/service_accounts.json`` (mode ``0600``, atomic writes,
mtime-cached). Only the HMAC-SHA256 ``secret_hash`` (keyed by the server's
``cookie_secret``) is ever written to disk — raw secrets are returned once at
creation time and never persisted.

Every service account principal (``sub``, defaulting to ``<slug>@bot.local``)
is guaranteed to be non-admin and outside internal email domains (so under
``OMNIGENT_INTERNAL_DOMAINS`` it behaves as a Guest with zero ``__public__``
access — it can only reach projects, conversations, and spaces explicitly
shared with it by name).
"""

from __future__ import annotations

import json
import logging
import os
import re
import secrets
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from omnigent.errors import ErrorCode, OmnigentError
from omnigent.server.auth import (
    RESERVED_USER_LOCAL,
    RESERVED_USER_PUBLIC,
    resolve_internal_domains,
)
from omnigent.server.device_grant_store import hash_secret

logger = logging.getLogger(__name__)

_STORE_FILENAME = "service_accounts.json"
_BOT_DOMAIN = "bot.local"
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,47}$")
_SUB_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}@[a-z0-9][a-z0-9.-]{1,62}$")
_MAX_NAME_LEN = 80
_MAX_DESC_LEN = 240
_DEFAULT_TTL_SECONDS = 3600
_MAX_TTL_SECONDS = 3600

_lock = threading.Lock()
_cached_path: Path | None = None
_cached_mtime: float = -1.0
_cached_records: dict[str, dict[str, Any]] = {}


@dataclass(frozen=True)
class ServiceAccountRecord:
    """One persisted service account (never holds the raw client secret)."""

    client_id: str
    secret_hash: str
    sub: str
    name: str
    description: str | None
    token_ttl_seconds: int
    created_by: str
    created_at: int
    last_used_at: int | None = None

    def to_public_dict(self) -> dict[str, Any]:
        return {
            "client_id": self.client_id,
            "sub": self.sub,
            "name": self.name,
            "description": self.description,
            "token_ttl_seconds": self.token_ttl_seconds,
            "created_by": self.created_by,
            "created_at": self.created_at,
            "last_used_at": self.last_used_at,
        }


def _store_path() -> Path:
    from omnigent.server.sharing_settings import resolve_data_dir

    return resolve_data_dir() / _STORE_FILENAME


def _to_record(raw: dict[str, Any]) -> ServiceAccountRecord | None:
    try:
        client_id = str(raw["client_id"]).strip()
        secret_hash = str(raw["secret_hash"]).strip().lower()
        sub = str(raw["sub"]).strip().lower()
        name = str(raw.get("name") or sub).strip()
        if not (client_id and len(secret_hash) == 64 and sub):
            return None
        ttl = int(raw.get("token_ttl_seconds") or _DEFAULT_TTL_SECONDS)
        ttl = max(60, min(_MAX_TTL_SECONDS, ttl))
        desc = raw.get("description")
        clean_desc = str(desc).strip() if isinstance(desc, str) and desc.strip() else None
        last_used = raw.get("last_used_at")
        return ServiceAccountRecord(
            client_id=client_id,
            secret_hash=secret_hash,
            sub=sub,
            name=name,
            description=clean_desc,
            token_ttl_seconds=ttl,
            created_by=str(raw.get("created_by") or "admin"),
            created_at=int(raw.get("created_at") or 0),
            last_used_at=int(last_used) if isinstance(last_used, (int, float)) else None,
        )
    except (KeyError, TypeError, ValueError):
        return None


def _load_locked() -> dict[str, dict[str, Any]]:
    global _cached_path, _cached_mtime, _cached_records

    path = _store_path()
    try:
        mtime = path.stat().st_mtime
    except FileNotFoundError:
        _cached_path = path
        _cached_mtime = -1.0
        _cached_records = {}
        return _cached_records
    except OSError:
        return _cached_records

    if _cached_path == path and _cached_mtime == mtime:
        return _cached_records

    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            _cached_records = {
                str(k): dict(v)
                for k, v in raw.items()
                if isinstance(k, str) and isinstance(v, dict)
            }
        else:
            _cached_records = {}
        _cached_path = path
        _cached_mtime = mtime
    except Exception:
        logger.warning("Failed to read %s", path, exc_info=True)
    return _cached_records


def _save_locked(records: dict[str, dict[str, Any]]) -> None:
    global _cached_path, _cached_mtime, _cached_records

    path = _store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    payload = json.dumps(records, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, payload.encode("utf-8"))
    finally:
        os.close(fd)
    os.replace(tmp, path)
    _cached_path = path
    _cached_mtime = path.stat().st_mtime
    _cached_records = records


def _slugify(raw: str) -> str:
    slug = re.sub(r"[^a-z0-9._-]+", "-", raw.strip().lower()).strip("._-")
    return slug[:48]


def normalize_service_sub(*, name: str, slug: str | None = None) -> tuple[str, str]:
    """Derive ``(slug, sub)`` from caller input, enforcing bot isolation rules."""
    candidate = (slug or "").strip().lower()
    if candidate:
        if "@" in candidate:
            if not _SUB_RE.fullmatch(candidate):
                raise OmnigentError(
                    "Invalid service account identifier (use letters, digits, '.', '_' or '-', e.g. 'locaux-bot')",
                    code=ErrorCode.INVALID_INPUT,
                )
            sub = candidate
            local_slug = _slugify(candidate.split("@", 1)[0])
        else:
            local_slug = _slugify(candidate)
            if not _SLUG_RE.fullmatch(local_slug):
                raise OmnigentError(
                    "Slug must be 2–48 lowercase letters, digits, '.', '_' or '-'",
                    code=ErrorCode.INVALID_INPUT,
                )
            sub = f"{local_slug}@{_BOT_DOMAIN}"
    else:
        local_slug = _slugify(name)
        if len(local_slug) < 2 or not _SLUG_RE.fullmatch(local_slug):
            raise OmnigentError(
                "Could not derive a valid slug from name; specify a slug (e.g. 'locaux-bot')",
                code=ErrorCode.INVALID_INPUT,
            )
        sub = f"{local_slug}@{_BOT_DOMAIN}"

    if sub in (RESERVED_USER_LOCAL, RESERVED_USER_PUBLIC):
        raise OmnigentError("Reserved identity cannot be used", code=ErrorCode.INVALID_INPUT)

    domain = sub.rsplit("@", 1)[-1]
    internal_domains = resolve_internal_domains()
    if domain in internal_domains:
        raise OmnigentError(
            f"Service accounts cannot use internal domain '@{domain}' (use '@{_BOT_DOMAIN}' so access stays isolated)",
            code=ErrorCode.INVALID_INPUT,
        )
    return local_slug, sub


def list_service_accounts() -> list[ServiceAccountRecord]:
    """Return all active service accounts ordered newest-first."""
    with _lock:
        raw_map = dict(_load_locked())
    records: list[ServiceAccountRecord] = []
    for item in raw_map.values():
        rec = _to_record(item)
        if rec is not None:
            records.append(rec)
    records.sort(key=lambda r: (-r.created_at, r.client_id))
    return records


def create_service_account(
    *,
    name: str,
    created_by: str,
    cookie_secret: bytes,
    slug: str | None = None,
    description: str | None = None,
    token_ttl_seconds: int = _DEFAULT_TTL_SECONDS,
) -> tuple[ServiceAccountRecord, str]:
    """Create and persist a new service account; return ``(record, raw_client_secret)``."""
    clean_name = " ".join(name.strip().split())
    if not clean_name:
        raise OmnigentError("Service account name is required", code=ErrorCode.INVALID_INPUT)
    if len(clean_name) > _MAX_NAME_LEN:
        raise OmnigentError(
            f"Name must be at most {_MAX_NAME_LEN} characters",
            code=ErrorCode.INVALID_INPUT,
        )
    clean_desc = " ".join(description.strip().split()) if description and description.strip() else None
    if clean_desc and len(clean_desc) > _MAX_DESC_LEN:
        raise OmnigentError(
            f"Description must be at most {_MAX_DESC_LEN} characters",
            code=ErrorCode.INVALID_INPUT,
        )
    if not isinstance(token_ttl_seconds, int) or not (60 <= token_ttl_seconds <= _MAX_TTL_SECONDS):
        raise OmnigentError(
            f"token_ttl_seconds must be between 60 and {_MAX_TTL_SECONDS}",
            code=ErrorCode.INVALID_INPUT,
        )

    local_slug, sub = normalize_service_sub(name=clean_name, slug=slug)
    raw_secret = f"sa_sec_{secrets.token_urlsafe(32)}"
    secret_hash = hash_secret(raw_secret, cookie_secret)
    client_id = f"sa_{local_slug[:24]}_{secrets.token_hex(4)}"
    now = int(time.time())

    with _lock:
        records = dict(_load_locked())
        for existing in records.values():
            if str(existing.get("sub", "")).strip().lower() == sub:
                raise OmnigentError(
                    f"A service account with identity {sub!r} already exists",
                    code=ErrorCode.CONFLICT,
                )
        while client_id in records:
            client_id = f"sa_{local_slug[:24]}_{secrets.token_hex(4)}"

        entry = {
            "client_id": client_id,
            "secret_hash": secret_hash,
            "sub": sub,
            "name": clean_name,
            "description": clean_desc,
            "token_ttl_seconds": token_ttl_seconds,
            "created_by": created_by,
            "created_at": now,
            "last_used_at": None,
        }
        records[client_id] = entry
        _save_locked(records)

    rec = _to_record(entry)
    assert rec is not None
    return rec, raw_secret


def delete_service_account(client_id: str) -> ServiceAccountRecord | None:
    """Revoke and delete a service account by ``client_id``. Returns removed record or None."""
    key = client_id.strip()
    if not key:
        return None
    with _lock:
        records = dict(_load_locked())
        removed = records.pop(key, None)
        if removed is None:
            return None
        _save_locked(records)
        return _to_record(removed)


def rotate_service_account_secret(
    client_id: str,
    *,
    cookie_secret: bytes,
) -> tuple[ServiceAccountRecord, str] | None:
    """Generate and persist a new secret hash for *client_id*, invalidating the old one.

    Preserves ``client_id``, ``sub``, metadata, and all existing shares.
    Returns ``(updated_record, raw_new_secret)`` or ``None`` if not found.
    """
    key = client_id.strip()
    if not key:
        return None
    raw_secret = f"sa_sec_{secrets.token_urlsafe(32)}"
    secret_hash = hash_secret(raw_secret, cookie_secret)
    with _lock:
        records = dict(_load_locked())
        existing = records.get(key)
        if existing is None:
            return None
        updated = dict(existing)
        updated["secret_hash"] = secret_hash
        records[key] = updated
        _save_locked(records)
        rec = _to_record(updated)
    if rec is None:
        return None
    return rec, raw_secret


def touch_service_account_used(client_id: str, when_epoch: int | None = None) -> None:
    """Best-effort update of ``last_used_at`` (throttled to avoid excessive writes)."""
    key = client_id.strip()
    if not key:
        return
    now = int(when_epoch if when_epoch is not None else time.time())
    with _lock:
        records = dict(_load_locked())
        entry = records.get(key)
        if entry is None:
            return
        prev = entry.get("last_used_at")
        if isinstance(prev, (int, float)) and now - int(prev) < 60:
            return
        updated = dict(entry)
        updated["last_used_at"] = now
        records[key] = updated
        try:
            _save_locked(records)
        except OSError:
            logger.debug("Could not persist last_used_at for %s", key, exc_info=True)
