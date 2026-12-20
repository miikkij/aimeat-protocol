"""
The daemon loads its liaison only when a run needs it (0.45.0, liaison_handle.py).

Before 0.45.0 `run_crew_daemon` loaded the liaison before it looked for work: an MCP session to the
serve daemon, the tool list, and a CrewAI tool object per tool. Measured on 2026-12-20 against a
local node, that was 2.7 to 3.0 s of a 3.0 to 3.3 s one-shot cycle and 5 HTTP requests, paid also
by a cycle that found nothing and by a run its builder answered in code.

The whole `run_crew_daemon` runs here, one cycle (`one_shot`), with the node side replaced: the
task lists, the serve daemon's discovery and status, and `create_liaison_agent`, which counts how
often it is entered. No node, no network.
"""
from __future__ import annotations

import contextlib
import signal
from typing import Any

import pytest

import aimeat_crewai.daemon as d
from aimeat_crewai import LiaisonHandle, lazy_liaison
from aimeat_crewai.liaison import AimeatLiaisonError


class _FakeLiaison:
    """Stands in for the crewai Agent create_liaison_agent yields."""

    def __init__(self) -> None:
        self.tools: list[Any] = []


class _Node:
    """The node side of one cycle: the task lists, the liaison loads, the /fail posts."""

    def __init__(self, tasks: dict[str, list[dict[str, Any]]] | None = None, load_error: Exception | None = None):
        self.tasks = tasks or {}
        self.load_error = load_error
        self.loads = 0
        self.closes = 0
        self.fails: list[str] = []

    @contextlib.contextmanager
    def create_liaison_agent(self, **_kwargs: Any):
        self.loads += 1
        if self.load_error is not None:
            raise self.load_error
        try:
            yield _FakeLiaison()
        finally:
            self.closes += 1


class _Answered:
    """A run answered in code: kickoff() touches neither the liaison nor a model."""

    def __init__(self, text: str, runs: list[str]):
        self.text = text
        self.runs = runs

    def kickoff(self) -> str:
        self.runs.append(self.text)
        return self.text


@pytest.fixture
def node(monkeypatch: pytest.MonkeyPatch) -> _Node:
    fake = _Node()
    monkeypatch.setattr(d, "resolve_agent_identity", lambda name, owner=None: d.AgentIdentity(name, "alice", f"{name}#alice@node"))
    monkeypatch.setattr(d, "_read_token", lambda name, owner=None: ("token", "http://node.invalid"))
    monkeypatch.setattr(d, "ensure_serve", lambda **_kw: {"port": 9, "secret": "s", "agents": []})
    monkeypatch.setattr(d, "install_usage_telemetry", lambda *_a, **_kw: None)
    monkeypatch.setattr(d, "_serve_agent_status", lambda _api: {})
    monkeypatch.setattr(d, "_poll_tasks", lambda _api, status="queued": list(fake.tasks.get(status, [])))
    monkeypatch.setattr(d, "_gate_before_kickoff", lambda _api, _tid, _done: True)
    monkeypatch.setattr(d, "_pre_kickoff_check", lambda _api, _tid: ("run", "active"))
    monkeypatch.setattr(d, "_check_run_refusals", lambda _api, _since: None)
    monkeypatch.setattr(d, "serve_params", lambda **_kw: {})
    monkeypatch.setattr(d, "create_liaison_agent", fake.create_liaison_agent)
    monkeypatch.setattr(d._Api, "post", lambda _self, path, **_kw: fake.fails.append(path))
    monkeypatch.setattr(signal, "signal", lambda *_a: None)  # the daemon installs handlers in the main thread
    return fake


def _run(build_crew: Any, build_propose_crew: Any, *, concurrent: int = 1) -> None:
    d.run_crew_daemon(
        agent_name="crew",
        build_crew=build_crew,
        build_propose_crew=build_propose_crew,
        one_shot=True,
        max_concurrent_tasks=concurrent,
    )


def _planned(task_id: str, title: str = "ping") -> dict[str, Any]:
    return {"id": task_id, "title": title, "todos": [{"title": "do it", "status": "pending"}]}


def _never(_task: dict[str, Any], _liaison: Any) -> Any:
    raise AssertionError("no run expected")


# ── the three cases of the request ───────────────────────────────────────────────────────────────


def test_a_cycle_that_finds_no_tasks_loads_no_liaison(node: _Node) -> None:
    _run(_never, _never)
    assert node.loads == 0


def test_a_task_answered_in_code_loads_no_liaison(node: _Node) -> None:
    # Plan-less and active: the cycle runs PROPOSE and then EXECUTE on it, both answered in code.
    node.tasks = {"active": [{"id": "t1", "title": "ping"}]}
    runs: list[str] = []
    seen: list[Any] = []

    @lazy_liaison
    def propose(task: dict[str, Any], handle: Any) -> _Answered:
        seen.append(handle)
        return _Answered(f"plan {task['id']}", runs)

    @lazy_liaison
    def execute(task: dict[str, Any], handle: Any) -> _Answered:
        seen.append(handle)
        return _Answered(f"pong {task['id']}", runs)

    _run(execute, propose)
    assert runs == ["plan t1", "pong t1"]
    assert all(isinstance(h, LiaisonHandle) for h in seen) and len(seen) == 2
    assert node.loads == 0
    assert node.fails == []


def test_tasks_that_use_the_model_load_the_liaison_once(node: _Node) -> None:
    node.tasks = {"active": [_planned("t1", "write"), _planned("t2", "write")]}
    runs: list[str] = []
    got: list[Any] = []

    @lazy_liaison
    def execute(task: dict[str, Any], handle: Any) -> _Answered:
        got.append(handle.get())  # the code path that builds a Crew
        got.append(handle.get())
        return _Answered(f"wrote {task['id']}", runs)

    _run(execute, _never)
    assert runs == ["wrote t1", "wrote t2"]
    assert node.loads == 1, "two runs that use the model share one load"
    assert node.closes == 1, "the loaded liaison is closed when the daemon ends"
    assert len({id(a) for a in got}) == 1


# ── a builder that knows nothing of 0.45.0 ───────────────────────────────────────────────────────


def test_a_builder_without_the_mark_receives_the_liaison_agent_loaded_once(node: _Node) -> None:
    node.tasks = {"active": [{"id": "t1", "title": "a"}, _planned("t2")]}
    received: list[Any] = []

    def builder(task: dict[str, Any], liaison: Any) -> _Answered:
        received.append(liaison)
        return _Answered(task["id"], [])

    _run(builder, builder)
    assert received and all(isinstance(r, _FakeLiaison) for r in received)
    assert len({id(r) for r in received}) == 1
    assert node.loads == 1


def test_a_builder_without_the_mark_and_no_work_loads_nothing(node: _Node) -> None:
    def builder(_task: dict[str, Any], _liaison: Any) -> Any:
        raise AssertionError("no run expected")

    _run(builder, builder)
    assert node.loads == 0


# ── a load that fails ────────────────────────────────────────────────────────────────────────────


def test_a_failed_load_ends_the_daemon_with_its_exception_and_fails_no_task(node: _Node) -> None:
    # crewaimeat catches AimeatLiaisonError from run_crew_daemon to drop a tool the connector does
    # not offer, then starts the daemon again: the same exception has to reach it.
    node.tasks = {"active": [_planned("t1", "write")]}
    node.load_error = AimeatLiaisonError("the MCP server does not offer aimeat_example")

    @lazy_liaison
    def execute(_task: dict[str, Any], handle: Any) -> Any:
        return handle.get()

    with pytest.raises(AimeatLiaisonError, match="aimeat_example"):
        _run(execute, _never)
    assert node.loads == 1
    assert node.fails == [], "a liaison that did not load is not the task's failure"


def test_a_failed_load_reaches_the_caller_from_a_builder_without_the_mark(node: _Node) -> None:
    node.tasks = {"active": [_planned("t1", "write")]}
    node.load_error = AimeatLiaisonError("no tools")

    with pytest.raises(AimeatLiaisonError, match="no tools"):
        _run(lambda _t, _l: _Answered("x", []), _never)
    assert node.fails == []


# ── the concurrent path: each task its own liaison ───────────────────────────────────────────────


def test_concurrent_tasks_answered_in_code_load_no_liaison(node: _Node) -> None:
    node.tasks = {"active": [_planned("t1"), _planned("t2")]}
    runs: list[str] = []

    @lazy_liaison
    def execute(task: dict[str, Any], _handle: Any) -> _Answered:
        return _Answered(task["id"], runs)

    _run(execute, _never, concurrent=2)
    assert sorted(runs) == ["t1", "t2"]
    assert node.loads == 0


def test_concurrent_tasks_that_use_the_model_load_one_liaison_each(node: _Node) -> None:
    node.tasks = {"active": [_planned("t1"), _planned("t2")]}

    @lazy_liaison
    def execute(task: dict[str, Any], handle: Any) -> _Answered:
        handle.get()
        handle.get()
        return _Answered(task["id"], [])

    _run(execute, _never, concurrent=2)
    assert node.loads == 2
    assert node.closes == 2


# ── the handle itself ────────────────────────────────────────────────────────────────────────────


def test_the_handle_loads_once_keeps_a_failure_and_closes_only_what_it_opened() -> None:
    opened: list[int] = []
    closed: list[int] = []

    @contextlib.contextmanager
    def open_liaison():
        opened.append(1)
        try:
            yield _FakeLiaison()
        finally:
            closed.append(1)

    handle = LiaisonHandle(open_liaison, label="t")
    handle.close()
    assert (opened, closed, handle.loaded) == ([], [], False)
    first = handle.get()
    assert handle.get() is first and handle.loaded and opened == [1]
    handle.close()
    handle.close()
    assert closed == [1]

    @contextlib.contextmanager
    def broken():
        raise AimeatLiaisonError("down")
        yield  # pragma: no cover

    failing = LiaisonHandle(broken, label="t")
    for _ in range(2):
        with pytest.raises(AimeatLiaisonError, match="down"):
            failing.get()
    assert isinstance(failing.failure, AimeatLiaisonError) and not failing.loaded
