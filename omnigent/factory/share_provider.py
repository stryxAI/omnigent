"""Project sharing over the ``project_shares`` table.

:class:`SqlProjectShareProvider` implements
:class:`~omnigent.stores.project_store.access.ProjectAccessProvider` for servers
that keep their own grants. A grant is READ, EDIT or MANAGE, compared as ints;
any other stored level, such as an older server's 5 for a commenter, reads as no
access. A project's owner (``projects.user_id``) holds MANAGE without a grant: it's
never stored or listed, and nobody can revoke or lower it. A grant applies only
while the project has turned Factory on, so turning it off falls back to
owner-only access and turning it back on restores the grants.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from sqlalchemy import and_, delete, select
from sqlalchemy.orm import Session

from omnigent.db.account_authority import require_active_account
from omnigent.db.db_models import (
    SqlConversationLabel,
    SqlConversationMetadata,
    SqlPreference,
    SqlProject,
    SqlProjectIdentity,
    SqlProjectShare,
    current_workspace_id,
)
from omnigent.db.keyset import keyset_after
from omnigent.db.utils import (
    get_or_create_engine,
    make_named_managed_session_maker,
    now_epoch,
    run_write_transaction,
)
from omnigent.entities import Conversation, Project
from omnigent.errors import ErrorCode, OmnigentError
from omnigent.factory.identity_store import LEAD_IDENTITY_UUID, parse_id
from omnigent.factory.project_settings import (
    SqlAlchemyFactorySettingsStore,
    factory_enabled,
)
from omnigent.factory.seen import seen_key
from omnigent.factory.ticket_store import DELETE_BATCH
from omnigent.server.auth import RESERVED_USER_PUBLIC, is_guest_user
from omnigent.stores.conversation_store import (
    PROJECT_VISIBILITY_LABEL_KEY,
    PROJECT_VISIBILITY_PRIVATE,
)
from omnigent.stores.project_store import APPROVAL_MEMBERSHIP
from omnigent.stores.project_store.access import LEVEL_EDIT
from omnigent.stores.project_store.access import (
    GRANTABLE_LEVELS,
    LEVEL_MANAGE,
    MAX_LEVELS_BATCH,
    Grant,
    Page,
    session_level_via_project,
)
from omnigent.stores.project_store.sqlalchemy_store import decode_config, encode_config

SHARE_PAGE_MAX = 100
_USER_ID_MAX_CHARS = 128


def _membership_changed(row: SqlProject) -> None:
    """Invalidate delegated decisions atomically without opening sealed policy or growing it."""
    from uuid import uuid4

    config = decode_config(row.config)
    if APPROVAL_MEMBERSHIP in config:
        config[APPROVAL_MEMBERSHIP] = uuid4().hex
        row.config = encode_config(config, seal=False, enforce_limit=False)
        row.updated_at = now_epoch()


def _page_limit(limit: int) -> int:
    if limit < 1:
        raise ValueError("limit must be positive")
    return min(limit, SHARE_PAGE_MAX)


def _batch(ids: Sequence[str]) -> list[str]:
    if len(ids) > MAX_LEVELS_BATCH:
        raise ValueError(f"at most {MAX_LEVELS_BATCH} ids per call")
    return list(dict.fromkeys(parsed for value in ids if (parsed := parse_id(value))))


def _granted(level: int | None, owner_id: str | None, user_id: str, turned_on: bool) -> int | None:
    """*user_id*'s stored grant on a project with this owner and opt-in state, if it
    applies: READ, EDIT or MANAGE, not the owner, and the project has Factory on."""
    if level not in GRANTABLE_LEVELS or owner_id == user_id:
        return None
    return level if turned_on else None


def delete_project_shares_batch(session: Session, project_id: str) -> int:
    """Delete one indexed batch inside the caller's transaction."""
    users = list(
        session.scalars(
            select(SqlProjectShare.user_id)
            .where(
                SqlProjectShare.workspace_id == current_workspace_id(),
                SqlProjectShare.project_id == project_id,
            )
            .limit(DELETE_BATCH)
        )
    )
    if users:
        session.execute(
            delete(SqlPreference).where(
                SqlPreference.workspace_id == current_workspace_id(),
                SqlPreference.user_id.in_(users),
                SqlPreference.key == seen_key(project_id),
            )
        )
        session.execute(
            delete(SqlProjectShare).where(
                SqlProjectShare.workspace_id == current_workspace_id(),
                SqlProjectShare.project_id == project_id,
                SqlProjectShare.user_id.in_(users),
            )
        )
    return len(users)


def _delete_exact_project_shares_batch(session: Session, project_id: str) -> int:
    """Remove grants and only their exact grantees' seen preferences in one batch."""
    shares = list(
        session.scalars(
            select(SqlProjectShare)
            .where(
                SqlProjectShare.workspace_id == current_workspace_id(),
                SqlProjectShare.project_id == project_id,
            )
            .limit(DELETE_BATCH)
            .with_for_update()
        )
    )
    if shares:
        users = {share.user_id for share in shares}
        key = seen_key(project_id)
        preferences = session.scalars(
            select(SqlPreference)
            .where(
                SqlPreference.workspace_id == current_workspace_id(),
                SqlPreference.user_id.in_(users),
                SqlPreference.key == key,
            )
            .limit(DELETE_BATCH)
            .with_for_update()
        )
        for preference in preferences:
            if preference.user_id in users and preference.key == key:
                session.delete(preference)
        for share in shares:
            session.delete(share)
    return len(shares)


class SqlProjectShareProvider:
    """Per-user project grants, stored in ``project_shares``.

    :param storage_location: SQLAlchemy database URI, e.g. ``"sqlite:///omnigent.db"``.
    """

    def __init__(self, storage_location: str) -> None:
        self._settings = SqlAlchemyFactorySettingsStore(storage_location)
        self._engine = get_or_create_engine(storage_location)
        self._session = make_named_managed_session_maker(
            self._engine, query_name_prefix="omnigent.factory.share_provider"
        )
        self._session_immediate = make_named_managed_session_maker(
            self._engine, query_name_prefix="omnigent.factory.share_provider", immediate=True
        )

    def level(self, project: Project, user_id: str | None) -> int | None:
        if project.user_id == user_id:
            return LEVEL_MANAGE
        if (
            user_id is None
            or not factory_enabled(project.config)
            or not self._settings.lead_exists(project.id)
        ):
            return None
        return self.cleanup_level(project, user_id)

    def level_for_active_project(self, project: Project, user_id: str | None) -> int | None:
        """Read the grant after the caller verified Factory opt-in and the Lead."""
        return self.cleanup_level(project, user_id)

    def cleanup_level(self, project: Project, user_id: str | None) -> int | None:
        """Read an existing grant for cleanup without opening encrypted role data."""
        if project.user_id == user_id:
            return LEVEL_MANAGE
        if user_id is None:
            return None
        with self._session("select_project_share") as session:
            return self._stored_level(session, project, user_id)

    def level_in_transaction(
        self, project: Project, user_id: str | None, *, session: Session
    ) -> int | None:
        """Check a locked project's opt-in and grant on the caller's write connection."""
        if project.user_id == user_id:
            return LEVEL_MANAGE
        if (
            user_id is None
            or not factory_enabled(project.config)
            or session.get(
                SqlProjectIdentity, (current_workspace_id(), project.id, LEAD_IDENTITY_UUID)
            )
            is None
        ):
            return None
        return self._stored_level(session, project, user_id)

    @staticmethod
    def _effective_public_level(level: int | None) -> int | None:
        """Workspace-wide project shares support Viewer, Editor or Manager."""
        if level in GRANTABLE_LEVELS:
            return level
        return None

    @classmethod
    def _stored_level(cls, session: Session, project: Project, user_id: str) -> int | None:
        ws = current_workspace_id()
        direct_row = session.get(SqlProjectShare, (ws, project.id, user_id))
        direct = (
            direct_row.level
            if direct_row is not None
            and direct_row.user_id == user_id
            and direct_row.level in GRANTABLE_LEVELS
            else None
        )
        public_row = (
            None
            if is_guest_user(user_id)
            else session.get(SqlProjectShare, (ws, project.id, RESERVED_USER_PUBLIC))
        )
        public = (
            cls._effective_public_level(public_row.level)
            if public_row is not None and public_row.user_id == RESERVED_USER_PUBLIC
            else None
        )
        if direct is None:
            return public
        if public is None:
            return direct
        return max(direct, public)

    def levels(self, project_ids: Sequence[str], user_id: str) -> dict[str, int]:
        ids = _batch(project_ids)
        if not ids:
            return {}
        principals = (user_id,) if is_guest_user(user_id) else (user_id, RESERVED_USER_PUBLIC)
        stmt = (
            select(
                SqlProjectShare.project_id,
                SqlProjectShare.level,
                SqlProject.user_id,
                SqlProject.config,
                SqlProjectShare.user_id,
            )
            .join(SqlProject, self._project_of_share())
            .where(
                SqlProjectShare.workspace_id == current_workspace_id(),
                SqlProjectShare.user_id.in_(principals),
                SqlProjectShare.project_id.in_(ids),
            )
        )
        best_by_project: dict[str, tuple[int, str | None, Any]] = {}
        with self._session("select_project_share_levels") as session:
            for project_id, level, owner_id, config, grantee in session.execute(stmt):
                if grantee == user_id:
                    eff = level if level in GRANTABLE_LEVELS else None
                elif grantee == RESERVED_USER_PUBLIC:
                    eff = self._effective_public_level(level)
                else:
                    eff = None
                if eff is None:
                    continue
                prev = best_by_project.get(project_id)
                if prev is None or eff > prev[0]:
                    best_by_project[project_id] = (eff, owner_id, config)
        turned_on = self._settings.projects_turned_on(
            {project_id: decode_config(config) for project_id, (_, _, config) in best_by_project.items()}
        )
        return {
            project_id: level
            for project_id, (stored, owner_id, _config) in best_by_project.items()
            if (level := _granted(stored, owner_id, user_id, project_id in turned_on)) is not None
        }

    def shared_with_me(self, user_id: str, *, after: str | None, limit: int) -> Page[str]:
        """Projects shared with *user_id* directly or workspace-wide (``__public__``)."""
        limit = _page_limit(limit)
        principals = (user_id,) if is_guest_user(user_id) else (user_id, RESERVED_USER_PUBLIC)
        stmt = (
            select(
                SqlProjectShare.project_id,
                SqlProjectShare.level,
                SqlProjectShare.user_id,
                SqlProject.user_id,
                SqlProject.config,
            )
            .join(SqlProject, self._project_of_share())
            .where(
                SqlProjectShare.workspace_id == current_workspace_id(),
                SqlProjectShare.user_id.in_(principals),
                SqlProject.user_id != user_id,
            )
        )
        if after is not None:
            cursor = parse_id(after)
            if cursor is None:
                raise ValueError("malformed cursor")
            stmt = stmt.where(SqlProjectShare.project_id > cursor)
        # Fetch enough rows to dedupe projects that carry both direct + __public__ shares.
        stmt = stmt.order_by(SqlProjectShare.project_id).limit((limit + 1) * 2)
        with self._session("list_projects_shared_with_user") as session:
            rows = session.execute(stmt).all()
        ordered_ids: list[str] = []
        best: dict[str, tuple[int, str | None, Any]] = {}
        for project_id, level, grantee, owner_id, config in rows:
            if grantee == user_id:
                eff = level if level in GRANTABLE_LEVELS else None
            elif grantee == RESERVED_USER_PUBLIC:
                eff = self._effective_public_level(level)
            else:
                eff = None
            if eff is None:
                continue
            if project_id not in best:
                ordered_ids.append(project_id)
                best[project_id] = (eff, owner_id, config)
            elif eff > best[project_id][0]:
                best[project_id] = (eff, owner_id, config)
        has_more = len(ordered_ids) > limit
        page_ids = ordered_ids[:limit]
        turned_on = self._settings.projects_turned_on(
            {project_id: decode_config(best[project_id][2]) for project_id in page_ids}
        )
        return Page(
            [
                project_id
                for project_id in page_ids
                if _granted(best[project_id][0], best[project_id][1], user_id, project_id in turned_on)
                is not None
            ],
            page_ids[-1] if has_more and page_ids else None,
        )

    def grants(self, project: Project, *, after: str | None, limit: int) -> Page[Grant]:
        """The project's stored grants by user id, including any that don't apply right now.

        Rows with an unknown level, or naming the owner, are never listed.
        """
        limit = _page_limit(limit)
        stmt = select(SqlProjectShare).where(
            SqlProjectShare.workspace_id == current_workspace_id(),
            SqlProjectShare.project_id == project.id,
        )
        if after is not None:
            stmt = stmt.where(
                keyset_after(self._engine.dialect.name, (SqlProjectShare.user_id,), (after,))
            )
        stmt = stmt.order_by(SqlProjectShare.user_id).limit(limit + 1)
        with self._session("list_project_shares") as session:
            rows = list(session.execute(stmt).scalars())
        page = rows[:limit]
        return Page(
            [
                Grant(user_id=row.user_id, level=row.level, granted_by=row.created_by)
                for row in page
                if row.level in GRANTABLE_LEVELS and row.user_id != project.user_id
            ],
            page[-1].user_id if len(rows) > limit else None,
        )

    def grant(self, project: Project, user_id: str, level: int, *, actor: str) -> None:
        """Grant *user_id* *level*, replacing an earlier grant.

        The actor must own the project or hold ``LEVEL_MANAGE`` on it, checked on
        the locked project row.

        :raises OmnigentError: ``INVALID_INPUT`` for a level other than READ, EDIT or
            MANAGE, a bad user id, or the owner, whose MANAGE can't be granted or
            lowered; ``FORBIDDEN`` when the actor can't share the project;
            ``NOT_FOUND`` when it no longer exists.
        """
        if level not in GRANTABLE_LEVELS:
            raise OmnigentError(f"level {level} can't be granted", code=ErrorCode.INVALID_INPUT)
        if not user_id or len(user_id) > _USER_ID_MAX_CHARS:
            raise OmnigentError("user id must be 1-128 characters", code=ErrorCode.INVALID_INPUT)

        def write(session: Session) -> None:
            row = self._authorized_project(session, project.id, actor, leaving=None)
            if user_id == row.user_id:
                raise OmnigentError(
                    "The owner already has access to this project", code=ErrorCode.INVALID_INPUT
                )
            share = session.get(SqlProjectShare, (current_workspace_id(), row.id, user_id))
            if share is not None and share.user_id != user_id:
                raise OmnigentError(
                    "A different user ID already uses this share key", code=ErrorCode.CONFLICT
                )
            if share is None or share.level != level:
                _membership_changed(row)
            if share is None:
                session.add(
                    SqlProjectShare(
                        project_id=row.id,
                        user_id=user_id,
                        level=level,
                        created_at=now_epoch(),
                        created_by=actor,
                    )
                )
            elif share.level != level:
                share.level, share.created_by = level, actor

        run_write_transaction(self._session_immediate, "grant_project_share", write)

    def revoke(self, project: Project, user_id: str, *, actor: str) -> None:
        """Remove *user_id*'s grant. The owner, a manager, or the user themselves may.

        :raises OmnigentError: ``INVALID_INPUT`` for the owner, whose access comes from
            owning the project; ``FORBIDDEN`` when the actor can't change its grants.
        """

        def write(session: Session) -> None:
            row = self._authorized_project(session, project.id, actor, leaving=user_id)
            if user_id == row.user_id:
                raise OmnigentError(
                    "The project owner's access can't be revoked", code=ErrorCode.INVALID_INPUT
                )
            share = session.get(
                SqlProjectShare, (current_workspace_id(), row.id, user_id), with_for_update=True
            )
            if share is not None and share.user_id == user_id:
                _membership_changed(row)
                session.delete(share)
            key = seen_key(row.id)
            preference = session.get(
                SqlPreference, (current_workspace_id(), user_id, key), with_for_update=True
            )
            if preference is not None and preference.user_id == user_id and preference.key == key:
                session.delete(preference)

        run_write_transaction(self._session_immediate, "revoke_project_share", write)

    def session_levels(
        self,
        user_id: str,
        session_ids: Sequence[str],
        *,
        sessions: Mapping[str, Conversation] | None = None,
    ) -> dict[str, int]:
        """Levels on sessions filed in projects that have turned Factory on.

        Honors both per-user and workspace-wide (``__public__``) project grants,
        and excludes sessions explicitly overridden to ``private`` visibility.
        """
        del sessions
        ids = _batch(session_ids)
        if not ids:
            return {}
        metadata = SqlConversationMetadata
        ws = current_workspace_id()
        principals = (user_id,) if is_guest_user(user_id) else (user_id, RESERVED_USER_PUBLIC)
        stmt = (
            select(
                metadata.id,
                SqlProject.id,
                SqlProject.user_id,
                SqlProject.config,
                SqlProjectShare.level,
                SqlProjectShare.user_id,
            )
            .join(
                SqlProject,
                and_(
                    SqlProject.workspace_id == metadata.workspace_id,
                    SqlProject.id == metadata.project_id,
                ),
            )
            .outerjoin(
                SqlProjectShare,
                and_(
                    SqlProjectShare.workspace_id == metadata.workspace_id,
                    SqlProjectShare.project_id == metadata.project_id,
                    SqlProjectShare.user_id.in_(principals),
                ),
            )
            .where(metadata.workspace_id == ws, metadata.id.in_(ids))
        )
        private_stmt = select(SqlConversationLabel.conversation_id).where(
            SqlConversationLabel.workspace_id == ws,
            SqlConversationLabel.conversation_id.in_(ids),
            SqlConversationLabel.key == PROJECT_VISIBILITY_LABEL_KEY,
            SqlConversationLabel.value == PROJECT_VISIBILITY_PRIVATE,
        )
        with self._session("select_project_session_levels") as session:
            rows = session.execute(stmt).all()
            private_ids = set(session.execute(private_stmt).scalars())
        turned_on = self._settings.projects_turned_on(
            {project_id: decode_config(config) for _, project_id, _, config, _, _ in rows}
        )
        levels: dict[str, int] = {}
        for session_id, project_id, owner_id, _config, stored, grantee in rows:
            if session_id in private_ids:
                continue
            if owner_id == user_id:
                project_level = LEVEL_MANAGE if project_id in turned_on else None
            else:
                if grantee == user_id:
                    eff_stored = stored if stored in GRANTABLE_LEVELS else None
                elif grantee == RESERVED_USER_PUBLIC:
                    eff_stored = self._effective_public_level(stored)
                else:
                    eff_stored = None
                project_level = _granted(
                    eff_stored,
                    owner_id,
                    user_id,
                    project_id in turned_on,
                )
            if (level := session_level_via_project(project_level)) is not None:
                prev = levels.get(session_id)
                if prev is None or level > prev:
                    levels[session_id] = level
        return levels

    def on_project_created(self, project: Project) -> None:
        del project

    def on_project_deleted(self, project: Project) -> None:
        """Commit one batch of grant cleanup; ask the caller to retry a full batch."""
        cleanup = (
            _delete_exact_project_shares_batch
            if factory_enabled(project.config)
            else delete_project_shares_batch
        )
        deleted = run_write_transaction(
            self._session_immediate,
            "delete_project_shares",
            lambda session: cleanup(session, project.id),
        )
        if deleted == DELETE_BATCH:
            raise OmnigentError(
                "Project share cleanup is incomplete; try deleting it again",
                code=ErrorCode.CONFLICT,
            )

    def share_scopes_many(self, project_ids: Sequence[str]) -> dict[str, str]:
        """Return ``'public_edit' | 'public_read' | 'shared' | 'private'`` for each project."""
        unique = list(dict.fromkeys(parsed for value in project_ids if (parsed := parse_id(value))))
        if not unique:
            return {}
        scopes: dict[str, str] = {pid: "private" for pid in unique}
        with self._session("project_share_scopes") as session:
            for start in range(0, len(unique), MAX_LEVELS_BATCH):
                chunk = unique[start : start + MAX_LEVELS_BATCH]
                rows = session.execute(
                    select(
                        SqlProjectShare.project_id,
                        SqlProjectShare.user_id,
                        SqlProjectShare.level,
                    ).where(
                        SqlProjectShare.workspace_id == current_workspace_id(),
                        SqlProjectShare.project_id.in_(chunk),
                        SqlProjectShare.level.in_(GRANTABLE_LEVELS),
                    )
                ).all()
                for pid, uid, level in rows:
                    if uid == RESERVED_USER_PUBLIC:
                        scopes[pid] = "public_edit" if level >= LEVEL_EDIT else "public_read"
                    elif scopes.get(pid) not in ("public_edit", "public_read"):
                        scopes[pid] = "shared"
        return scopes

    @staticmethod
    def _project_of_share() -> Any:
        return and_(
            SqlProject.workspace_id == SqlProjectShare.workspace_id,
            SqlProject.id == SqlProjectShare.project_id,
        )

    def _authorized_project(
        self, session: Session, project_id: str, actor: str | None, *, leaving: str | None
    ) -> SqlProject:
        """The locked project row, if *actor* may change its grants.

        The owner may (a ``None`` actor only on a single-user server, where the owner
        is ``None`` too), as may a manager while Factory is on, and anyone removing
        their own grant (*leaving*).
        """
        require_active_account(session, actor)
        row = session.get(SqlProject, (current_workspace_id(), project_id), with_for_update=True)
        if row is None:
            raise OmnigentError("Project not found", code=ErrorCode.NOT_FOUND)
        if actor == row.user_id or (leaving is not None and actor == leaving):
            return row
        if actor is None:
            raise OmnigentError(
                "Sharing a project needs a signed-in user", code=ErrorCode.FORBIDDEN
            )
        share = session.get(SqlProjectShare, (current_workspace_id(), project_id, actor))
        # Keep the Lead read in the locked transaction to avoid another pooled connection.
        if (
            share is None
            or share.user_id != actor
            or share.level != LEVEL_MANAGE
            or not factory_enabled(decode_config(row.config))
            or session.get(
                SqlProjectIdentity, (current_workspace_id(), project_id, LEAD_IDENTITY_UUID)
            )
            is None
        ):
            raise OmnigentError(
                "Only the project owner or a manager can share it", code=ErrorCode.FORBIDDEN
            )
        return row
