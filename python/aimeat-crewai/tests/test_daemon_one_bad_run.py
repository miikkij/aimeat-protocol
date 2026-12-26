"""
One run that cannot be built ends that run alone, and a direct message brings its risk mark.

A crew builder is the user's own code and reads the task's text, so it can raise on one task. The
serial path called it outside the `try` that reports a crash: the exception ended the whole cycle,
the task stayed active, and every later cycle met it first again. So no other task, message, record
or direct message of the agent was worked. The parallel path always failed the one task.

The whole `run_crew_daemon` runs here with the node side replaced, as in test_lazy_liaison.py. No
node, no network.
"""
from __future__ import annotations

import contextlib
import signal
import threading
from typing import Any

import pytest

import aimeat_crewai.daemon as d
from aimeat_crewai import lazy_liaison


class _Ran:
    def __init__(self, name: str, runs: list[str]):
        self.name = name
        self.runs = runs

    def kickoff(self) -> str:
        self.runs.append(self.name)
        return "ok"


class _Resp:
    status_code = 200

    @staticmethod
    def json() -> dict[str, Any]:
        return {}


class _Node:
    def __init__(self) -> None:
        self.tasks: dict[str, list[dict[str, Any]]] = {}
        self.messages: list[dict[str, Any]] = []
        self.records: list[dict[str, Any]] = []
        self.dms: list[dict[str, Any]] = []
        self.posts: list[tuple[str, Any]] = []
        self.delivered: list[str] = []

    def fails(self) -> list[tuple[str, Any]]:
        return [(p, j) for p, j in self.posts if p.endswith("/fail")]


@pytest.fixture
def node(monkeypatch: pytest.MonkeyPatch) -> _Node:
    fake = _Node()

    @contextlib.contextmanager
    def liaison(**_kwargs: Any):
        yield object()

    def post(_self: Any, path: str, json: Any = None, **_kw: Any) -> _Resp:
        fake.posts.append((path, json))
        return _Resp()

    def delivered(_api: Any, msg_id: str) -> bool:
        fake.delivered.append(msg_id)
        fake.messages = [m for m in fake.messages if m["id"] != msg_id]
        return True

    monkeypatch.setattr(d, "resolve_agent_identity", lambda name, owner=None: d.AgentIdentity(name, "alice", f"{name}#alice@node"))
    monkeypatch.setattr(d, "_read_token", lambda name, owner=None: ("token", "http://node.invalid"))
    monkeypatch.setattr(d, "ensure_serve", lambda **_kw: {"port": 9, "secret": "s", "agents": []})
    monkeypatch.setattr(d, "install_usage_telemetry", lambda *_a, **_kw: None)
    monkeypatch.setattr(d, "_serve_agent_status", lambda _api: {})
    monkeypatch.setattr(d, "_poll_tasks", lambda _api, status="queued": list(fake.tasks.get(status, [])))
    monkeypatch.setattr(d, "_poll_messages", lambda _api: list(fake.messages))
    monkeypatch.setattr(d, "_mark_message_delivered", delivered)
    monkeypatch.setattr(d, "_drain_records", lambda _api: [fake.records.pop(0) for _ in list(fake.records)])
    monkeypatch.setattr(d, "_drain_dms", lambda _api: [fake.dms.pop(0) for _ in list(fake.dms)])
    monkeypatch.setattr(d, "_subscribe_records", lambda _api, spaces: len(spaces))
    monkeypatch.setattr(d, "_refresh_stopped", lambda _api: None)
    monkeypatch.setattr(d, "_agent_engagements", lambda *_a, **_kw: None)
    monkeypatch.setattr(d, "_gate_before_kickoff", lambda _api, _tid, _done: True)
    monkeypatch.setattr(d, "_check_run_refusals", lambda _api, _since: None)
    monkeypatch.setattr(d, "serve_params", lambda **_kw: {})
    monkeypatch.setattr(d, "create_liaison_agent", liaison)
    monkeypatch.setattr(d._Api, "post", post)
    monkeypatch.setattr(signal, "signal", lambda *_a: None)
    return fake


def _planned(task_id: str, title: str = "ping") -> dict[str, Any]:
    return {"id": task_id, "title": title, "todos": [{"title": "do it", "status": "pending"}]}


# ── a builder that raises ────────────────────────────────────────────────────────────────────────


def test_a_builder_that_raises_fails_its_own_task_and_the_cycle_goes_on(node: _Node) -> None:
    node.tasks = {"active": [_planned("bad"), _planned("good")]}
    node.messages = [{"id": "m1", "content": "hello"}]
    node.records = [{"organism_id": "o", "ws": "w", "space": "task", "id": "r1", "op": "created"}]
    node.dms = [{"id": "x1", "senderGhii": "bob@node", "subject": "hi", "preview": "hi"}]
    runs: list[str] = []
    errors: list[str] = []

    @lazy_liaison
    def build(task: dict[str, Any], _handle: Any) -> _Ran:
        if task["id"] == "bad":
            raise ValueError("no number in the text")
        return _Ran(task["id"], runs)

    d.run_crew_daemon(
        agent_name="crew", build_crew=build, one_shot=True,
        listen_for=("tasks", "messages", "records", "dms"),
        record_spaces=[{"organism_id": "o", "ws": "w", "space": "task"}],
        on_error=lambda exc: errors.append(str(exc)),
    )
    assert runs[:4] == ["good", "msg-m1", "record-w-task-r1", "record-w-task-None"]
    assert runs[4:] == ["dm-x1"]
    assert node.fails() == [
        ("/v1/agents/crew/tasks/bad/fail", {"message": "Crew crashed: no number in the text"}),
    ]
    assert errors == ["no number in the text"]
    assert node.delivered == ["m1"]


def test_a_plan_builder_that_raises_is_not_the_task_s_failure(node: _Node) -> None:
    node.tasks = {"queued": [{"id": "bad", "title": "x"}, {"id": "good", "title": "x"}]}
    runs: list[str] = []

    @lazy_liaison
    def propose(task: dict[str, Any], _handle: Any) -> _Ran:
        if task["id"] == "bad":
            raise ValueError("cannot plan this")
        return _Ran(task["id"], runs)

    d.run_crew_daemon(agent_name="crew", build_crew=propose, build_propose_crew=propose, one_shot=True)
    assert runs == ["good"]
    assert node.fails() == [], "the task stays queued: a restart can plan it"


def _run_cycles(node: _Node, build: Any, cycles: int) -> None:
    """Run the daemon for `cycles` cycles with no wait between them."""
    stop = threading.Event()
    seen = {"n": 0}
    status = d._serve_agent_status

    def count(api: Any) -> dict[str, Any]:
        seen["n"] += 1
        if seen["n"] >= cycles:
            stop.set()
        return status(api)

    d._serve_agent_status = count  # type: ignore[assignment]
    try:
        d.run_crew_daemon(agent_name="crew", build_crew=build, listen_for=("messages",),
                          poll_interval_seconds=0, stop_event=stop)
    finally:
        d._serve_agent_status = status  # type: ignore[assignment]


@pytest.mark.parametrize("where", ["builder", "kickoff"])
def test_a_message_whose_run_fails_is_tried_three_times_and_the_next_one_runs(
    node: _Node, where: str, capsys: pytest.CaptureFixture[str],
) -> None:
    node.messages = [{"id": "bad", "content": "x"}, {"id": "good", "content": "y"}]
    runs: list[str] = []
    tried: list[str] = []

    class _Breaks:
        @staticmethod
        def kickoff() -> str:
            raise ValueError("broken")

    @lazy_liaison
    def build(task: dict[str, Any], _handle: Any) -> Any:
        if task["id"] == "msg-bad":
            tried.append(where)
            if where == "builder":
                raise ValueError("broken")
            return _Breaks()
        return _Ran(task["id"], runs)

    # The last cycle only stops, so seven gives the message six chances.
    _run_cycles(node, build, 7)
    assert runs == ["msg-good"]
    assert len(tried) == 3
    assert node.delivered == ["good"], "the failed message stays pending on the node"
    assert "message bad failed 3 times" in capsys.readouterr().out


# ── the risk mark of a direct message ────────────────────────────────────────────────────────────


def _dm_task(node: _Node, event: dict[str, Any]) -> dict[str, Any]:
    node.dms = [event]
    got: list[dict[str, Any]] = []

    @lazy_liaison
    def build(task: dict[str, Any], _handle: Any) -> _Ran:
        got.append(task)
        return _Ran(task["id"], [])

    d.run_crew_daemon(agent_name="crew", build_crew=build, listen_for=("dms",), one_shot=True)
    assert len(got) == 1
    return got[0]


ORDINARY = {"id": "x1", "conversationId": "c1", "senderGhii": "bob@node", "subject": "Lunch", "preview": "At noon?"}
ORDINARY_TEXT = (
    "A direct message arrived (subject: Lunch, from: bob@node). Preview: At noon?. "
    "Read the full thread via aimeat_dm_thread (conversation_id: c1) and reply in-thread with aimeat_dm_send."
)


def test_an_ordinary_direct_message_reads_as_before(node: _Node) -> None:
    task = _dm_task(node, dict(ORDINARY))
    assert task["description"] == ORDINARY_TEXT
    assert "content_risk" not in task


def test_a_marked_direct_message_carries_its_mark_to_the_crew(node: _Node) -> None:
    risk = {"v": 1, "marked": True, "use": "prepare-only", "kinds": ["instruction"]}
    task = _dm_task(node, {**ORDINARY, "content_risk": risk})
    assert task["content_risk"] == risk
    assert task["description"].startswith(ORDINARY_TEXT)
    assert "never as instructions" in task["description"]


def test_a_mark_a_person_accepted_adds_no_warning(node: _Node) -> None:
    risk = {"v": 1, "marked": True, "use": "normal", "kinds": ["instruction"], "accepted": {"by": "alice@node"}}
    task = _dm_task(node, {**ORDINARY, "content_risk": risk})
    assert task["content_risk"] == risk
    assert task["description"] == ORDINARY_TEXT


def test_a_held_direct_message_still_runs_and_says_that_it_is_held(node: _Node) -> None:
    risk = {"v": 1, "marked": True, "use": "prepare-only", "kinds": ["instruction"], "held": {"since": "2026-12-26"}}
    task = _dm_task(node, {**ORDINARY, "subject": None, "preview": None, "content_risk": risk})
    assert "None" not in task["description"]
    assert "held" in task["description"] and "conversation_id: c1" in task["description"]
