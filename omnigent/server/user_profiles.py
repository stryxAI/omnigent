"""Lightweight persistent store for IdP-supplied user display names and avatars.

Backed by ``<data_dir>/user_profiles.json`` with atomic writes and mtime-based
in-memory caching so OIDC logins (e.g. Slack ``name`` / ``picture`` claims)
immediately enrich avatars and names across the UI without requiring DB schema
migrations.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from omnigent.server.auth import RESERVED_USER_LOCAL, RESERVED_USER_PUBLIC, is_guest_user

logger = logging.getLogger(__name__)

_PROFILES_FILENAME = "user_profiles.json"
_MAX_DISPLAY_NAME_LEN = 120
_MAX_AVATAR_URL_LEN = 1024

_lock = threading.Lock()
_cached_path: Path | None = None
_cached_mtime: float = -1.0
_cached_data: dict[str, dict[str, Any]] = {}


@dataclass(frozen=True)
class UserProfile:
    """Display metadata for one user."""

    user_id: str
    display_name: str | None = None
    avatar_url: str | None = None
    is_guest: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "display_name": self.display_name,
            "avatar_url": self.avatar_url,
            "is_guest": self.is_guest,
        }


def _profiles_path() -> Path:
    from omnigent.server.sharing_settings import resolve_data_dir

    return resolve_data_dir() / _PROFILES_FILENAME


def _sanitize_name(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.strip().split())
    if not cleaned:
        return None
    return cleaned[:_MAX_DISPLAY_NAME_LEN]


def _sanitize_avatar_url(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned or len(cleaned) > _MAX_AVATAR_URL_LEN:
        return None
    if not (cleaned.startswith("https://") or cleaned.startswith("http://")):
        return None
    return cleaned


def _load_locked() -> dict[str, dict[str, Any]]:
    global _cached_path, _cached_mtime, _cached_data

    path = _profiles_path()
    try:
        st = path.stat()
        mtime = st.st_mtime
    except FileNotFoundError:
        _cached_path = path
        _cached_mtime = -1.0
        _cached_data = {}
        return _cached_data
    except OSError:
        return _cached_data

    if _cached_path == path and _cached_mtime == mtime:
        return _cached_data

    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            _cached_data = {
                str(k).strip().lower(): dict(v)
                for k, v in raw.items()
                if isinstance(k, str) and isinstance(v, dict)
            }
        else:
            _cached_data = {}
        _cached_path = path
        _cached_mtime = mtime
    except Exception:
        logger.warning("Failed to read %s", path, exc_info=True)
    return _cached_data


def _save_locked(data: dict[str, dict[str, Any]]) -> None:
    global _cached_path, _cached_mtime, _cached_data

    path = _profiles_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    payload = json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    tmp.write_text(payload, encoding="utf-8")
    os.replace(tmp, path)
    _cached_path = path
    _cached_mtime = path.stat().st_mtime
    _cached_data = data


def upsert_user_profile(
    user_id: str,
    *,
    display_name: object = None,
    avatar_url: object = None,
) -> UserProfile | None:
    """Persist non-empty profile fields for *user_id* (preserving existing values when omitted)."""
    key = user_id.strip().lower()
    if not key or key in (RESERVED_USER_LOCAL, RESERVED_USER_PUBLIC):
        return None
    clean_name = _sanitize_name(display_name)
    clean_avatar = _sanitize_avatar_url(avatar_url)
    if clean_name is None and clean_avatar is None:
        return get_user_profile(key)

    with _lock:
        data = dict(_load_locked())
        entry = dict(data.get(key) or {})
        changed = False
        if clean_name is not None and entry.get("display_name") != clean_name:
            entry["display_name"] = clean_name
            changed = True
        if clean_avatar is not None and entry.get("avatar_url") != clean_avatar:
            entry["avatar_url"] = clean_avatar
            changed = True
        if changed:
            entry["updated_at"] = int(time.time())
            data[key] = entry
            try:
                _save_locked(data)
            except OSError:
                logger.warning("Failed to persist user profile for %s", key, exc_info=True)
        return UserProfile(
            user_id=key,
            display_name=_sanitize_name(entry.get("display_name")),
            avatar_url=_sanitize_avatar_url(entry.get("avatar_url")),
            is_guest=is_guest_user(key),
        )


def get_user_profile(user_id: str | None) -> UserProfile | None:
    """Return the stored profile for *user_id*, or a minimal profile with guest status."""
    if not user_id:
        return None
    key = user_id.strip().lower()
    if not key or key in (RESERVED_USER_LOCAL, RESERVED_USER_PUBLIC):
        return None
    with _lock:
        entry = _load_locked().get(key) or {}
        return UserProfile(
            user_id=key,
            display_name=_sanitize_name(entry.get("display_name")),
            avatar_url=_sanitize_avatar_url(entry.get("avatar_url")),
            is_guest=is_guest_user(key),
        )


def list_user_profiles(known_user_ids: list[str] | None = None) -> dict[str, dict[str, Any]]:
    """Return a ``{user_id: {display_name, avatar_url, is_guest}}`` map."""
    with _lock:
        stored = dict(_load_locked())
    all_ids: set[str] = set(stored.keys())
    if known_user_ids:
        for uid in known_user_ids:
            cleaned = uid.strip().lower()
            if cleaned and cleaned not in (RESERVED_USER_LOCAL, RESERVED_USER_PUBLIC):
                all_ids.add(cleaned)
    result: dict[str, dict[str, Any]] = {}
    for uid in sorted(all_ids):
        entry = stored.get(uid) or {}
        result[uid] = {
            "display_name": _sanitize_name(entry.get("display_name")),
            "avatar_url": _sanitize_avatar_url(entry.get("avatar_url")),
            "is_guest": is_guest_user(uid),
        }
    return result
