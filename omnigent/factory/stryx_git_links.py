"""Multi-project lookup linking Omnigent Factory tickets to Stryx Git branches.

A single Stryx Git repository (e.g. ``stryx_monorepo``) can be worked on by
multiple Omnigent Factory projects, each with its own stages, reviewer roles,
and approval rules. This module resolves every Factory ticket (across all
projects readable by the viewer) whose ``output`` events link to a Stryx Git
branch URL, preserving each project's own stage name, assignee, and ask state.
"""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import quote

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session, undefer

from omnigent.db.db_models import (
    SqlProject,
    SqlProjectTicket,
    SqlProjectTicketEvent,
    current_workspace_id,
)
from omnigent.db.envelope_rows import select_envelope_rows
from omnigent.entities import Project
from omnigent.factory.asks import needs_human
from omnigent.factory.assignees import ASSIGNEE_LABEL, Roles, project_roles, shown_labels
from omnigent.factory.project_settings import factory_settings
from omnigent.factory.runtime import FactoryRuntime
from omnigent.factory.signoffs import APPROVED_LABEL
from omnigent.factory.stages import Stage, project_stages
from omnigent.factory.ticket_outputs import PULL_REQUEST_OUTPUT, parse_stryx_git_branch_url
from omnigent.factory.ticket_store import EVENT_KINDS
from omnigent.stores.project_store.sqlalchemy_store import project_entity

_logger = logging.getLogger(__name__)

_PROJECTS_CAP = 200
_OUTPUT_EVENTS_CAP = 1000


def _ticket_summary(
    project: Project,
    ticket: SqlProjectTicket,
    stages_by_id: dict[str, Stage],
    roles: Roles,
) -> dict[str, Any]:
    raw_labels = ticket.labels if isinstance(ticket.labels, list) else []
    display_labels = shown_labels(raw_labels, roles)
    assignee_entry = next(
        (lbl for lbl in display_labels if lbl.get("key") == ASSIGNEE_LABEL and lbl.get("value")),
        None,
    )
    stage = stages_by_id.get(ticket.stage_id)
    number = int(ticket.number) if ticket.number is not None else None
    ref = f"T-{number}" if number is not None else str(ticket.id)[:8]
    url = (
        f"/projects/{quote(project.id, safe='')}/T-{number}"
        if number is not None
        else f"/projects/{quote(project.id, safe='')}"
    )
    return {
        "project_id": project.id,
        "project_name": project.name,
        "ticket_id": str(ticket.id),
        "number": number,
        "ref": ref,
        "title": str(ticket.title or ""),
        "stage_id": str(ticket.stage_id),
        "stage_name": stage.name if stage is not None else str(ticket.stage_id),
        "stage_color": stage.color if stage is not None else None,
        "is_complete": bool(stage.is_complete) if stage is not None else False,
        "assignee": str(assignee_entry["value"]) if assignee_entry else None,
        "needs_human": bool(needs_human(raw_labels)),
        "approved": any(lbl.get("key") == APPROVED_LABEL for lbl in raw_labels),
        "updated_at": int(ticket.updated_at or 0),
        "url": url,
    }


def linked_tickets_by_branch(
    factory: FactoryRuntime | None,
    user_id: str | None,
    repo_name: str,
    *,
    branch: str | None = None,
) -> dict[str, list[dict[str, Any]]]:
    """Return ``{branch_name: [ticket_summary, ...]}`` across all readable Factory projects."""
    if factory is None or not user_id or not repo_name:
        return {}
    try:
        ws_id = current_workspace_id()
        ticket_store = factory.tickets
        with Session(ticket_store._engine) as session:
            # 1. Discover Factory-enabled projects in this workspace readable by user_id
            proj_rows = list(
                session.scalars(
                    select(SqlProject)
                    .where(SqlProject.workspace_id == ws_id)
                    .order_by(SqlProject.created_at.desc())
                    .limit(_PROJECTS_CAP)
                )
            )
            readable_projects: dict[str, Project] = {}
            for row in proj_rows:
                proj = project_entity(row)
                if not factory_settings(proj.config).get("enabled"):
                    continue
                if not factory.enabled_for(proj.user_id):
                    continue
                if factory.project_level(proj, user_id, session=session) is None:
                    continue
                readable_projects[proj.id] = proj

            if not readable_projects:
                return {}

            # 2. Scan recent ticket output events across those readable projects
            ev_stmt = (
                select(SqlProjectTicketEvent)
                .where(
                    SqlProjectTicketEvent.workspace_id == ws_id,
                    SqlProjectTicketEvent.project_id.in_(list(readable_projects.keys())),
                    SqlProjectTicketEvent.kind == EVENT_KINDS["output"],
                )
                .order_by(SqlProjectTicketEvent.created_at.desc())
                .limit(_OUTPUT_EVENTS_CAP)
            )
            events = select_envelope_rows(session, ev_stmt, SqlProjectTicketEvent)

            # Map (project_id, ticket_id) -> set of matched branch names on repo_name
            ticket_to_branches: dict[tuple[str, str], set[str]] = {}
            for ev in events:
                payload = ev.payload if isinstance(ev.payload, dict) else None
                if not payload or payload.get("type") != PULL_REQUEST_OUTPUT:
                    continue
                url = payload.get("url")
                if not isinstance(url, str):
                    continue
                parsed = parse_stryx_git_branch_url(url)
                if parsed is None:
                    continue
                ev_repo, ev_branch = parsed
                if ev_repo != repo_name:
                    continue
                if branch is not None and ev_branch != branch:
                    continue
                key = (str(ev.project_id), str(ev.ticket_id))
                ticket_to_branches.setdefault(key, set()).add(ev_branch)

            if not ticket_to_branches:
                return {}

            # 3. Fetch matched ticket rows in one batch
            matched_keys = list(ticket_to_branches.keys())
            t_stmt = (
                select(SqlProjectTicket)
                .options(undefer(SqlProjectTicket.number))
                .where(
                    SqlProjectTicket.workspace_id == ws_id,
                    tuple_(SqlProjectTicket.project_id, SqlProjectTicket.id).in_(matched_keys),
                )
            )
            ticket_rows = select_envelope_rows(session, t_stmt, SqlProjectTicket)

        # 4. Resolve per-project stages and role names once per matched project
        matched_project_ids = {str(t.project_id) for t in ticket_rows}
        stages_by_project: dict[str, dict[str, Stage]] = {}
        roles_by_project: dict[str, Roles] = {}
        for pid in matched_project_ids:
            proj = readable_projects[pid]
            stages_by_project[pid] = {
                st.id: st for st in project_stages(proj.config).stages
            }
            roles_by_project[pid] = project_roles(factory.identities, proj)

        by_branch: dict[str, list[dict[str, Any]]] = {}
        for ticket in ticket_rows:
            pid = str(ticket.project_id)
            key = (pid, str(ticket.id))
            proj = readable_projects.get(pid)
            if proj is None:
                continue
            summary = _ticket_summary(
                proj,
                ticket,
                stages_by_project[pid],
                roles_by_project[pid],
            )
            for bname in ticket_to_branches.get(key, ()):
                by_branch.setdefault(bname, []).append(summary)

        for entries in by_branch.values():
            entries.sort(key=lambda item: (item["is_complete"], -item["updated_at"]))
        return by_branch
    except Exception:
        _logger.warning(
            "Failed to resolve Factory ticket links for Stryx Git repo %s",
            repo_name,
            exc_info=True,
        )
        return {}
