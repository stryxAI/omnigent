"""Creating and listing conversations inside shared Factory projects."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from omnigent.runtime.agent_cache import AgentCache
from omnigent.server.app import create_app
from omnigent.server.auth import UnifiedAuthProvider
from omnigent.server.feature_flags import resolve_feature_flags
from omnigent.stores.agent_store.sqlalchemy_store import SqlAlchemyAgentStore
from omnigent.stores.artifact_store.local import LocalArtifactStore
from omnigent.stores.conversation_store.sqlalchemy_store import SqlAlchemyConversationStore
from omnigent.stores.file_store.sqlalchemy_store import SqlAlchemyFileStore
from omnigent.stores.permission_store.sqlalchemy_store import SqlAlchemyPermissionStore
from omnigent.stores.project_store.sqlalchemy_store import SqlAlchemyProjectStore

OWNER = "henri@stryx.ai"
EDITOR = "pierre-louis@stryx.ai"
VIEWER = "alice@stryx.ai"
OUTSIDER = "outsider@stryx.ai"
AGENT_ID = "087b7cb7ac30abf4debfaa578d052ec6"


def _build_app(db_uri: str, tmp_path: Path) -> FastAPI:
    artifacts = LocalArtifactStore(str(tmp_path / "artifacts"))
    agent_store = SqlAlchemyAgentStore(db_uri)
    agent_store.create(agent_id=AGENT_ID, name="test-agent", bundle_location=f"{AGENT_ID}/bundle")
    return create_app(
        agent_store=agent_store,
        file_store=SqlAlchemyFileStore(db_uri),
        conversation_store=SqlAlchemyConversationStore(db_uri),
        artifact_store=artifacts,
        agent_cache=AgentCache(artifact_store=artifacts, cache_dir=tmp_path / "cache"),
        project_store=SqlAlchemyProjectStore(db_uri),
        permission_store=SqlAlchemyPermissionStore(db_uri),
        auth_provider=UnifiedAuthProvider(source="header"),
        feature_flags=resolve_feature_flags({"OMNIGENT_FEATURES": "factory"}),
    )


def _headers(user: str) -> dict[str, str]:
    return {"X-Forwarded-Email": user}


async def _setup_shared_project(
    client: httpx.AsyncClient,
) -> tuple[str, str]:
    agent_id = AGENT_ID

    created = await client.post(
        "/v1/projects",
        headers=_headers(OWNER),
        json={
            "name": "stryx_monorepo",
            "config": {
                "host_type": "managed",
                "repository": "https://github.com/stryxAI/stryx_monorepo",
                "workspace": "/home/henri/private/path",
                "model": "gemini-4-neon-high",
            },
        },
    )
    assert created.status_code in (200, 201), created.text
    project_id = created.json()["id"]

    enable = await client.put(
        f"/v1/projects/{project_id}/factory",
        headers=_headers(OWNER),
        json={"enabled": True},
    )
    assert enable.status_code == 200, enable.text

    for user, level in ((EDITOR, "editor"), (VIEWER, "viewer")):
        r = await client.put(
            f"/v1/projects/{project_id}/factory/shares/{user}",
            headers=_headers(OWNER),
            json={"level": level},
        )
        assert r.status_code == 200, r.text

    return project_id, agent_id


@pytest.mark.anyio
async def test_shared_project_session_create_and_list(tmp_path: Path) -> None:
    db_uri = f"sqlite:///{tmp_path / 'shared.db'}"
    app = _build_app(db_uri, tmp_path)

    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            project_id, agent_id = await _setup_shared_project(client)

            # Shared GET /v1/projects/{id} exposes safe shareable defaults only.
            proj_resp = await client.get(f"/v1/projects/{project_id}", headers=_headers(EDITOR))
            assert proj_resp.status_code == 200, proj_resp.text
            proj_cfg: dict[str, Any] = proj_resp.json()["config"]
            assert proj_cfg.get("repository") == "https://github.com/stryxAI/stryx_monorepo"
            assert proj_cfg.get("host_type") == "managed"
            assert proj_cfg.get("model") == "gemini-4-neon-high"
            assert "workspace" not in proj_cfg
            assert "factory" not in proj_cfg

            # Owner creates a session in the project.
            s_owner = await client.post(
                "/v1/sessions",
                headers=_headers(OWNER),
                json={"agent_id": agent_id, "project_id": project_id, "title": "Owner chat"},
            )
            assert s_owner.status_code in (200, 201), s_owner.text
            owner_sid = s_owner.json()["id"]
            assert s_owner.json().get("project_id") == project_id

            # Editor creates a session in the shared project.
            s_editor = await client.post(
                "/v1/sessions",
                headers=_headers(EDITOR),
                json={"agent_id": agent_id, "project_id": project_id, "title": "Editor chat"},
            )
            assert s_editor.status_code in (200, 201), s_editor.text
            editor_sid = s_editor.json()["id"]
            assert s_editor.json().get("project_id") == project_id

            # Viewer cannot create a session in the shared project (403).
            s_viewer = await client.post(
                "/v1/sessions",
                headers=_headers(VIEWER),
                json={"agent_id": agent_id, "project_id": project_id, "title": "Viewer chat"},
            )
            assert s_viewer.status_code == 403, s_viewer.text

            # Outsider gets 404 (no project existence leak).
            s_out = await client.post(
                "/v1/sessions",
                headers=_headers(OUTSIDER),
                json={"agent_id": agent_id, "project_id": project_id, "title": "Outsider chat"},
            )
            assert s_out.status_code == 404, s_out.text

            # Owner, Editor, and Viewer all see BOTH sessions via ?project_id=.
            for caller in (OWNER, EDITOR, VIEWER):
                listed = await client.get(
                    f"/v1/sessions?project_id={project_id}",
                    headers=_headers(caller),
                )
                assert listed.status_code == 200, (caller, listed.text)
                by_id = {item["id"]: item for item in listed.json()["data"]}
                assert {owner_sid, editor_sid}.issubset(by_id.keys()), (caller, by_id.keys())
                assert by_id[owner_sid].get("owner") == OWNER
                assert by_id[editor_sid].get("owner") == EDITOR

            # Outsider cannot list sessions by project_id.
            out_list = await client.get(
                f"/v1/sessions?project_id={project_id}",
                headers=_headers(OUTSIDER),
            )
            assert out_list.status_code == 404, out_list.text

            # Owner can open the Editor's session directly.
            owner_read = await client.get(f"/v1/sessions/{editor_sid}", headers=_headers(OWNER))
            assert owner_read.status_code == 200, owner_read.text
    finally:
        app.state.factory.close()


@pytest.mark.anyio
async def test_workspace_wide_project_and_private_session_override(tmp_path: Path) -> None:
    db_uri = f"sqlite:///{tmp_path / 'visibility.db'}"
    app = _build_app(db_uri, tmp_path)

    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            project_id, agent_id = await _setup_shared_project(client)

            # __public__ cannot be granted Manager.
            bad = await client.put(
                f"/v1/projects/{project_id}/factory/shares/__public__",
                headers=_headers(OWNER),
                json={"level": "manager"},
            )
            assert bad.status_code == 400, bad.text

            # Owner makes the project visible to everyone in workspace as Editor.
            pub = await client.put(
                f"/v1/projects/{project_id}/factory/shares/__public__",
                headers=_headers(OWNER),
                json={"level": "editor"},
            )
            assert pub.status_code == 200, pub.text

            # Outsider (not explicitly invited) sees the project in shared-projects as Editor.
            sp = await client.get("/v1/factory/shared-projects", headers=_headers(OUTSIDER))
            assert sp.status_code == 200, sp.text
            shared_map = {p["id"]: p for p in sp.json()["data"]}
            assert project_id in shared_map
            assert shared_map[project_id]["permission_level"] == 2

            # Owner does NOT see their own public project duplicated in shared-projects.
            sp_owner = await client.get("/v1/factory/shared-projects", headers=_headers(OWNER))
            assert sp_owner.status_code == 200
            assert all(p["id"] != project_id for p in sp_owner.json()["data"])

            # Outsider can create a conversation in the workspace-wide project.
            s_out = await client.post(
                "/v1/sessions",
                headers=_headers(OUTSIDER),
                json={"agent_id": agent_id, "project_id": project_id, "title": "Team chat"},
            )
            assert s_out.status_code in (200, 201), s_out.text
            out_sid = s_out.json()["id"]

            # Default conversation visibility is "inherit": Owner & Viewer can see and open it.
            perm_info = await client.get(
                f"/v1/sessions/{out_sid}/permissions", headers=_headers(OUTSIDER)
            )
            assert perm_info.status_code == 200, perm_info.text
            assert perm_info.json()["project_id"] == project_id
            assert perm_info.json()["project_visibility"] == "inherit"
            assert perm_info.json()["can_edit_project_visibility"] is True

            assert (
                await client.get(f"/v1/sessions/{out_sid}", headers=_headers(OWNER))
            ).status_code == 200
            assert (
                await client.get(f"/v1/sessions/{out_sid}", headers=_headers(VIEWER))
            ).status_code == 200

            # Creator overrides conversation visibility to "private".
            priv = await client.put(
                f"/v1/sessions/{out_sid}/permissions/project-visibility",
                headers=_headers(OUTSIDER),
                json={"mode": "private"},
            )
            assert priv.status_code == 200, priv.text
            assert priv.json()["project_visibility"] == "private"

            # Owner & Viewer can no longer see it in project list or open it directly.
            for other in (OWNER, VIEWER):
                listed = await client.get(
                    f"/v1/sessions?project_id={project_id}", headers=_headers(other)
                )
                assert listed.status_code == 200
                assert out_sid not in {item["id"] for item in listed.json()["data"]}
                assert (
                    await client.get(f"/v1/sessions/{out_sid}", headers=_headers(other))
                ).status_code == 404

            # Creator still sees their own private session in the project folder.
            creator_list = await client.get(
                f"/v1/sessions?project_id={project_id}", headers=_headers(OUTSIDER)
            )
            assert creator_list.status_code == 200
            assert out_sid in {item["id"] for item in creator_list.json()["data"]}

            # Creator explicitly shares the private session with VIEWER -> VIEWER sees it, OWNER still does not.
            grant = await client.put(
                f"/v1/sessions/{out_sid}/permissions",
                headers=_headers(OUTSIDER),
                json={"user_id": VIEWER, "level": 1},
            )
            assert grant.status_code == 200, grant.text
            viewer_list = await client.get(
                f"/v1/sessions?project_id={project_id}", headers=_headers(VIEWER)
            )
            assert out_sid in {item["id"] for item in viewer_list.json()["data"]}
            assert (
                await client.get(f"/v1/sessions/{out_sid}", headers=_headers(VIEWER))
            ).status_code == 200
            assert (
                await client.get(f"/v1/sessions/{out_sid}", headers=_headers(OWNER))
            ).status_code == 404

            # Creator restores "inherit" -> Owner sees & opens it again.
            inh = await client.put(
                f"/v1/sessions/{out_sid}/permissions/project-visibility",
                headers=_headers(OUTSIDER),
                json={"mode": "inherit"},
            )
            assert inh.status_code == 200, inh.text
            assert (
                await client.get(f"/v1/sessions/{out_sid}", headers=_headers(OWNER))
            ).status_code == 200

            # Owner lowers __public__ to viewer -> Outsider can read project but cannot create sessions.
            pub_v = await client.put(
                f"/v1/projects/{project_id}/factory/shares/__public__",
                headers=_headers(OWNER),
                json={"level": "viewer"},
            )
            assert pub_v.status_code == 200, pub_v.text
            s_out_denied = await client.post(
                "/v1/sessions",
                headers=_headers(OUTSIDER),
                json={"agent_id": agent_id, "project_id": project_id, "title": "Denied chat"},
            )
            assert s_out_denied.status_code == 403, s_out_denied.text

            # Owner revokes __public__ -> project becomes private + selected members again.
            rev = await client.delete(
                f"/v1/projects/{project_id}/factory/shares/__public__",
                headers=_headers(OWNER),
            )
            assert rev.status_code == 204, rev.text
            assert (
                await client.get(
                    f"/v1/sessions?project_id={project_id}", headers=_headers(OUTSIDER)
                )
            ).status_code == 404
    finally:
        app.state.factory.close()
