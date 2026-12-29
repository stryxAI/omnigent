"""Owner-private sibling creation and sidebar family projections."""

from __future__ import annotations

import asyncio
import logging
from itertools import batched

from fastapi import Request

from omnigent.entities import Conversation
from omnigent.errors import ErrorCode, OmnigentError
from omnigent.server.auth import LEVEL_EDIT, LEVEL_OWNER, LEVEL_READ
from omnigent.server.feature_flags import Feature
from omnigent.server.permissions import check_session_access
from omnigent.server.schemas import SessionFamily
from omnigent.server.sharing_settings import SiblingSessionDestinations
from omnigent.stores.conversation_store import (
    CREATED_BY_SESSION_LABEL_KEY,
    PROJECT_IDENTITY_LABEL_KEY,
    SIDE_CHAT_LABEL_KEY,
    SIDE_CHAT_SOURCE_LABEL_KEY,
    ConversationStore,
    ProjectFence,
    family_pinned_label_key,
    family_representative,
    is_agent_created,
)
from omnigent.stores.permission_store import PermissionStore
from omnigent.util.session_lifecycle import is_session_closed
from omnigent.util.uuid import normalize_uuid

_FAMILY_GRANT_BATCH_SIZE = 1000
_logger = logging.getLogger(__name__)


def _require_editable_sibling_session(
    identifier: str,
    user_id: str,
    conversations: ConversationStore,
    permissions: PermissionStore,
) -> Conversation:
    """Resolve *identifier* and require edit access (>= LEVEL_EDIT) on a live session."""
    session_id = normalize_uuid(identifier)
    conv = conversations.get_conversation(session_id) if session_id else None
    if conv is None or not check_session_access(
        user_id, conv.id, LEVEL_EDIT, permissions, conversations, conversation=conv
    ):
        raise OmnigentError(f"Session {identifier} not found", code=ErrorCode.NOT_FOUND)
    if conv.archived or is_session_closed(conv.labels, conv.title, conversation_id=conv.id):
        closed = is_session_closed(conv.labels, conv.title, conversation_id=conv.id)
        raise OmnigentError(
            f"Session {identifier} is {'closed' if closed else 'archived'}; use another session",
            code=ErrorCode.FORBIDDEN,
        )
    return conv


def resolve_side_chat_sibling_source(
    source_id: str,
    user_id: str | None,
    conversations: ConversationStore,
    permissions: PermissionStore | None,
) -> Conversation:
    """Resolve a side chat's live independent ancestor for nested promotion."""

    def load_live(identifier: str) -> Conversation:
        if permissions is not None and user_id is not None:
            return _require_editable_sibling_session(
                identifier, user_id, conversations, permissions
            )
        session_id = normalize_uuid(identifier)
        conv = conversations.get_conversation(session_id) if session_id else None
        if conv is None:
            raise OmnigentError(f"Session {identifier} not found", code=ErrorCode.NOT_FOUND)
        if conv.archived or is_session_closed(conv.labels, conv.title, conversation_id=conv.id):
            closed = is_session_closed(conv.labels, conv.title, conversation_id=conv.id)
            raise OmnigentError(
                f"Session {identifier} is {'closed' if closed else 'archived'}; use another session",
                code=ErrorCode.FORBIDDEN,
            )
        return conv

    source = load_live(source_id)
    seen: set[str] = {source.id}
    while (
        source.parent_conversation_id is not None
        or source.side_chat_parent_id is not None
        or source.labels.get(SIDE_CHAT_LABEL_KEY) == "1"
    ):
        next_id = (
            source.parent_conversation_id
            or source.side_chat_parent_id
            or source.labels.get(SIDE_CHAT_SOURCE_LABEL_KEY)
        )
        if not next_id or next_id in seen:
            break
        source = load_live(next_id)
        seen.add(source.id)
    if (
        source.parent_conversation_id is not None
        or source.side_chat_parent_id is not None
        or source.labels.get(SIDE_CHAT_LABEL_KEY) == "1"
    ):
        raise OmnigentError(
            "Side chat has no independent parent session to nest under",
            code=ErrorCode.INVALID_INPUT,
        )
    return source


def authorize_sibling_source(
    request: Request,
    source_id: str,
    user_id: str | None,
    conversations: ConversationStore,
    permissions: PermissionStore | None,
    *,
    parent_id: str | None,
    host_id: str | None,
    host_type: str,
) -> Conversation:
    if not request.app.state.feature_flags.enabled(Feature.SIBLING_SESSIONS):
        raise OmnigentError("Nested agents are disabled", code=ErrorCode.FORBIDDEN)
    if parent_id is not None or permissions is None or user_id is None:
        raise OmnigentError(
            "Siblings require an editable source and no execution parent",
            code=ErrorCode.INVALID_INPUT,
        )
    source = _require_editable_sibling_session(source_id, user_id, conversations, permissions)
    seen: set[str] = {source.id}
    while (
        source.parent_conversation_id is not None or source.labels.get(SIDE_CHAT_LABEL_KEY) == "1"
    ):
        next_id = source.parent_conversation_id or source.labels.get(SIDE_CHAT_SOURCE_LABEL_KEY)
        if not next_id or next_id in seen:
            break
        source = _require_editable_sibling_session(next_id, user_id, conversations, permissions)
        seen.add(source.id)
    require_sibling_destination(request, source.host_id, host_id=host_id, host_type=host_type)
    if host_id is not None:
        host_store = getattr(request.app.state, "host_store", None)
        host = host_store.get_host(host_id) if host_store else None
        if host is not None and host.sandbox_provider and source.host_id != host.host_id:
            raise OmnigentError(
                "Only the source session's sandbox can be reused", code=ErrorCode.FORBIDDEN
            )
    return source


def require_sibling_destination(
    request: Request,
    source_host_id: str | None,
    *,
    host_id: str | None,
    host_type: str,
) -> None:
    """Apply the same destination policy to creation and subsequent host launches."""
    destinations = SiblingSessionDestinations.coerce(
        getattr(
            request.app.state,
            "sibling_session_destinations",
            lambda: SiblingSessionDestinations.ANY_HOST,
        )()
    )
    if host_type == "managed":
        if destinations is SiblingSessionDestinations.CURRENT_HOST:
            raise OmnigentError(
                "Add nested agent is limited to the current host by server policy",
                code=ErrorCode.FORBIDDEN,
            )
    elif destinations is not SiblingSessionDestinations.ANY_HOST and (
        host_id is None or host_id != source_host_id
    ):
        allowed = (
            "the current host"
            if destinations is SiblingSessionDestinations.CURRENT_HOST
            else "the current host or a new managed sandbox"
        )
        raise OmnigentError(
            f"Add nested agent is limited to {allowed} by server policy",
            code=ErrorCode.FORBIDDEN,
        )


async def complete_sibling_creation(
    conversations: ConversationStore,
    source_id: str,
    session_id: str,
    *,
    user_id: str | None,
    fence_project: ProjectFence = False,
) -> None:
    from omnigent.stores.conversation_store import ProjectFenceOptions

    fence_options: ProjectFenceOptions = {"fence_project": fence_project} if fence_project else {}
    try:
        await asyncio.to_thread(
            conversations.add_new_sibling, source_id, session_id, user_id=user_id, **fence_options
        )
    except Exception:
        # No runner or fresh sandbox has been launched yet.
        try:
            await conversations.delete_conversation(session_id)
        except Exception:
            _logger.exception("Failed to discard rejected sibling %s", session_id)
        raise


def _role_created(representative: Conversation, members: list[Conversation]) -> bool:
    """Whether a role session in *members* started *representative* in its own project."""
    labels = representative.labels or {}
    creator = labels.get(CREATED_BY_SESSION_LABEL_KEY)
    return is_agent_created(labels) and any(
        member.id == creator
        and PROJECT_IDENTITY_LABEL_KEY in (member.labels or {})
        and member.project_id == representative.project_id
        for member in members
    )


def project_families(
    conversations: ConversationStore,
    permissions: PermissionStore | None,
    sessions: list[Conversation],
    user_id: str | None,
    *,
    expand: bool = False,
    include_archived: bool = False,
    archived_only: bool = False,
) -> tuple[list[Conversation], dict[str, SessionFamily]]:
    """Annotate rows; only explicitly opted-in sidebar lists expand their families."""
    candidates = [item for item in sessions if item.family_id is not None]
    if permissions is not None and user_id is None:
        return sessions, {}

    def accessible_ids(convs: list[Conversation]) -> set[str]:
        if permissions is None:
            return {c.id for c in convs}
        return {
            c.id
            for c in convs
            if check_session_access(
                user_id, c.id, LEVEL_READ, permissions, conversations, conversation=c
            )
        }

    candidate_visible = accessible_ids(candidates)
    family_ids = list(
        dict.fromkeys(
            item.family_id
            for item in candidates
            if item.family_id is not None and item.id in candidate_visible
        )
    )
    members_by_family = conversations.get_session_families(family_ids) if family_ids else {}
    member_visible = accessible_ids(
        [member for members in members_by_family.values() for member in members]
    )
    result = {item.id: item for item in sessions}
    families: dict[str, SessionFamily] = {}
    seen: set[str] = set()
    pin_key = family_pinned_label_key(user_id)
    for item in candidates:
        family_id = item.family_id
        assert family_id is not None
        if family_id in seen or item.id not in candidate_visible:
            continue
        seen.add(family_id)
        members = members_by_family.get(family_id, [])
        visible_members = [member for member in members if member.id in member_visible]
        representative = family_representative(visible_members, family_id)
        info = SessionFamily(
            id=family_id,
            representative_id=representative.id if representative else None,
            representative_title=representative.title if representative else None,
            role_created=representative is not None and _role_created(representative, visible_members),
            pinned=pin_key in item.labels,
            pinned_at=item.labels.get(pin_key),
        )
        for member in visible_members:
            families[member.id] = info
            if expand and (
                member.archived if archived_only else (include_archived or not member.archived)
            ):
                result[member.id] = member
    return list(result.values()), families
