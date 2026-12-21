"""
The record round of a contract agent (0.45.3): what one cycle reads, and in what order it works.

A contract agent subscribed to several spaces runs a catch-up once per space when its tunnel
(re)connects, which is every start. On 2026-12-21 crewaimeat measured 78 to 492 s per start for its
contract agents, and found three costs this file holds:

  * the manifest was read with the whole workspace (every record with its provenance) to take one
    field; it now comes from the workspace index with one entry per space;
  * the engagement list was read once per space, so a workspace with five spaces was read five times
    in one cycle; it is now read once per workspace per cycle;
  * the catch-up ran before the records the wake had brought, so a real request waited behind every
    space's catch-up; those records are now handled first.

The whole `run_crew_daemon` runs one cycle here, with the node side replaced as in
test_one_shot_invoke_join.py.
"""
from __future__ import annotations

import signal
from typing import Any

import pytest

import aimeat_crewai.daemon as d


class _Resp:
    def __init__(self, code: int, body: dict[str, Any] | None = None) -> None:
        self.status_code = code
        self._body = body or {}

    def json(self) -> dict[str, Any]:
        return self._body


ORG, WS = "org1", "ws1"
SPACES = ["shared.requests", "shared.answers", "shared.notes"]
MANIFEST = {"objectTypes": [
    {"name": "request", "namespace": "shared.requests", "contract": "research"},
    {"name": "answer", "namespace": "shared.answers", "contract": "research"},
    {"name": "note", "namespace": "shared.notes"},
]}


@pytest.fixture
def node(monkeypatch: pytest.MonkeyPatch):
    state: dict[str, Any] = {"gets": [], "pushed": [
        {"type": "workspace.record", "organism_id": ORG, "ws": WS, "space": "shared.requests", "id": "r1", "op": "created"},
    ]}
    monkeypatch.setattr(d, "resolve_agent_identity", lambda name, owner=None: d.AgentIdentity(name, "alice", f"{name}#alice@node"))
    monkeypatch.setattr(d, "_read_token", lambda name, owner=None: ("token", "http://node.invalid"))
    monkeypatch.setattr(d, "ensure_serve", lambda **_kw: {"port": 9, "secret": "s", "agents": []})
    monkeypatch.setattr(d, "install_usage_telemetry", lambda *_a, **_kw: None)
    monkeypatch.setattr(d, "_serve_agent_status", lambda _api: {"reconnects": 1})
    monkeypatch.setattr(d, "_refresh_stopped", lambda _api: None)
    monkeypatch.setattr(d, "_subscribe_records", lambda _api, spaces: len(spaces))
    monkeypatch.setattr(d, "_check_run_refusals", lambda _api, _since: None)
    monkeypatch.setattr(d, "serve_params", lambda **_kw: {})
    monkeypatch.setattr(signal, "signal", lambda *_a: None)

    def _get(_self: Any, path: str, params: dict[str, Any] | None = None, **_kw: Any) -> _Resp:
        state["gets"].append((path, dict(params or {})))
        if path == "/local/records/next":
            return _Resp(200, {"data": {"event": state["pushed"].pop(0)}}) if state["pushed"] else _Resp(204)
        if path == f"/v1/organisms/{ORG}/workspace/engagements":
            return _Resp(200, {"data": {"engagements": [
                {"agentName": "crew", "owner": "alice", "contract": "research", "state": "active"},
            ]}})
        if path == f"/v1/organisms/{ORG}/workspace/index":
            return _Resp(200, {"data": {"manifest": MANIFEST}})
        return _Resp(404)

    monkeypatch.setattr(d._Api, "get", _get)
    monkeypatch.setattr(d._Api, "post", lambda _self, _path, **_kw: _Resp(200, {"ok": True}))
    return state


def _no_run(_task: dict[str, Any], _liaison: Any) -> Any:
    raise AssertionError("no crew run expected")


def _one_cycle(handled: list[dict[str, Any]]) -> None:
    d.run_crew_daemon(
        agent_name="crew",
        build_crew=_no_run,
        build_propose_crew=_no_run,
        listen_for=["records"],
        record_spaces=[{"organism_id": ORG, "ws": WS, "space": s} for s in SPACES],
        on_record=handled.append,
        one_shot=True,
        max_concurrent_tasks=1,
    )


def test_the_wakes_record_is_handled_before_the_catch_up(node: dict[str, Any]) -> None:
    handled: list[dict[str, Any]] = []
    _one_cycle(handled)
    ops = [(e.get("op"), e.get("space")) for e in handled]
    assert ops[0] == ("created", "shared.requests"), f"the pushed record waited behind the catch-up: {ops}"
    assert [op for op, _ in ops[1:]] == ["catchup"] * len(SPACES), ops


def test_one_cycle_reads_the_engagements_once_per_workspace(node: dict[str, Any]) -> None:
    _one_cycle([])
    reads = [p for p, _ in node["gets"] if p.endswith("/workspace/engagements")]
    assert len(reads) == 1, f"the engagement list was read {len(reads)} times in one cycle over {len(SPACES)} spaces"


def test_the_manifest_comes_from_the_index_with_one_entry_per_space(node: dict[str, Any]) -> None:
    _one_cycle([])
    manifest_reads = [(p, q) for p, q in node["gets"] if p.startswith(f"/v1/organisms/{ORG}/workspace") and not p.endswith("/engagements")]
    assert manifest_reads == [(f"/v1/organisms/{ORG}/workspace/index", {"ws": WS, "limit": 1})], manifest_reads


def test_a_retired_contract_skips_the_pushed_record_by_its_namespace(node: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    # The node pushes the space's NAMESPACE. The agent serves two contracts in the workspace and the
    # one the record belongs to is retired: the record is skipped. Before 0.45.3 the manifest map was
    # keyed by the objectType's name, the lookup missed, the workspace-level rule saw the active
    # contract, and the record was processed.
    real_get = d._Api.get

    def _get(self: Any, path: str, params: dict[str, Any] | None = None, **kw: Any) -> _Resp:
        if path == f"/v1/organisms/{ORG}/workspace/engagements":
            node["gets"].append((path, dict(params or {})))
            return _Resp(200, {"data": {"engagements": [
                {"agentName": "crew", "owner": "alice", "contract": "research", "state": "retired"},
                {"agentName": "crew", "owner": "alice", "contract": "market-scan", "state": "active"},
            ]}})
        return real_get(self, path, params=params, **kw)

    monkeypatch.setattr(d._Api, "get", _get)
    monkeypatch.setattr(d, "_serve_agent_status", lambda _api: {"reconnects": -1})  # no catch-up this cycle
    handled: list[dict[str, Any]] = []
    _one_cycle(handled)
    assert handled == [], f"a record of the retired contract was handled: {handled}"
