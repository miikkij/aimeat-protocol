"""
A one-shot cycle with an invoke handler returns when its work is done (0.45.1).

Before 0.45.1 a `run_crew_daemon(one_shot=True, on_invoke=...)` returned exactly 30 s after its last
work, every time. The cycle left its loop without setting the stop flag, so the invoke listener went
on with its 25 s long-polls and `invoke_thread.join(timeout=30)` waited the whole timeout. A spawned
worker measured it on two installations; an invoke the listener had already taken ended with the
process.

The whole `run_crew_daemon` runs here, one cycle, with the node side replaced as in
test_lazy_liaison.py. The serve daemon's `/local/invoke/next` holds every request for the full wait
the caller asks, as the real connector does, so a test that passes cannot pass on a quick 204.
"""
from __future__ import annotations

import signal
import threading
import time
from typing import Any

import pytest

import aimeat_crewai.daemon as d
from aimeat_crewai import lazy_liaison


class _Resp:
    def __init__(self, code: int, body: dict[str, Any] | None = None) -> None:
        self.status_code = code
        self._body = body or {}

    def json(self) -> dict[str, Any]:
        return self._body


class _InvokeQueue:
    """The serve daemon's invoke queue for one agent: a long-poll that holds for the asked wait."""

    def __init__(self) -> None:
        self._cv = threading.Condition()
        self._queue: list[dict[str, Any]] = []
        self.released = False  # set by the fixture's teardown, so no poll outlives the test
        self.waits: list[int] = []
        self.taken: list[str] = []
        self.answered: dict[str, dict[str, Any]] = {}

    def put(self, invoke: dict[str, Any]) -> None:
        with self._cv:
            self._queue.append(invoke)
            self._cv.notify_all()

    def next(self, wait_ms: int) -> _Resp:
        with self._cv:
            self.waits.append(wait_ms)
            deadline = time.monotonic() + wait_ms / 1000
            while not self._queue and not self.released:
                left = deadline - time.monotonic()
                if left <= 0:
                    return _Resp(204)
                self._cv.wait(left)
            if not self._queue:
                return _Resp(204)
            item = self._queue.pop(0)
            self.taken.append(item["id"])
            return _Resp(200, {"ok": True, "data": item})

    def release(self) -> None:
        with self._cv:
            self.released = True
            self._cv.notify_all()


@pytest.fixture
def queue(monkeypatch: pytest.MonkeyPatch):
    q = _InvokeQueue()
    q_tasks: dict[str, list[dict[str, Any]]] = {}
    q.tasks = q_tasks  # type: ignore[attr-defined]  # the task lists the cycle reads, by status
    monkeypatch.setattr(d, "resolve_agent_identity", lambda name, owner=None: d.AgentIdentity(name, "alice", f"{name}#alice@node"))
    monkeypatch.setattr(d, "_read_token", lambda name, owner=None: ("token", "http://node.invalid"))
    monkeypatch.setattr(d, "ensure_serve", lambda **_kw: {"port": 9, "secret": "s", "agents": []})
    monkeypatch.setattr(d, "install_usage_telemetry", lambda *_a, **_kw: None)
    monkeypatch.setattr(d, "_serve_agent_status", lambda _api: {})
    monkeypatch.setattr(d, "_poll_tasks", lambda _api, status="queued": list(q_tasks.get(status, [])))
    monkeypatch.setattr(d, "_gate_before_kickoff", lambda _api, _tid, _done: True)
    monkeypatch.setattr(d, "_pre_kickoff_check", lambda _api, _tid: ("run", "active"))
    monkeypatch.setattr(d, "_check_run_refusals", lambda _api, _since: None)
    monkeypatch.setattr(d, "serve_params", lambda **_kw: {})
    monkeypatch.setattr(signal, "signal", lambda *_a: None)

    def _get(_self: Any, path: str, params: dict[str, Any] | None = None, **_kw: Any) -> _Resp:
        assert path == "/local/invoke/next", f"unexpected loopback GET {path}"
        return q.next(int((params or {}).get("wait", 0)))

    def _post(_self: Any, path: str, params: Any = None, json: Any = None, **_kw: Any) -> _Resp:
        if path.startswith("/local/invoke/") and path.endswith("/result"):
            q.answered[path.split("/")[3]] = json
        return _Resp(200, {"ok": True})

    monkeypatch.setattr(d._Api, "get", _get)
    monkeypatch.setattr(d._Api, "post", _post)
    yield q
    q.release()


def _invoke(invoke_id: str, capability: str = "crew.try") -> dict[str, Any]:
    return {"id": invoke_id, "capability": capability, "input": {}, "caller": "alice@node", "timeout_ms": 30000}


class _Answered:
    def __init__(self, before: Any = None) -> None:
        self.before = before

    def kickoff(self) -> str:
        if self.before is not None:
            self.before()
        return "done"


def _no_run(_task: dict[str, Any], _liaison: Any) -> Any:
    raise AssertionError("no run expected")


def _run_one_shot(on_invoke: Any, build_crew: Any = _no_run) -> float:
    started = time.monotonic()
    d.run_crew_daemon(
        agent_name="crew",
        build_crew=build_crew,
        build_propose_crew=_no_run,
        on_invoke=on_invoke,
        one_shot=True,
        max_concurrent_tasks=1,
    )
    return time.monotonic() - started


def test_a_one_shot_cycle_with_an_invoke_handler_returns_within_a_second(queue: _InvokeQueue) -> None:
    elapsed = _run_one_shot(lambda _c, _i, _inv: {"ok": True})
    assert elapsed < 1.0, f"the cycle returned {elapsed:.2f} s after its work, waiting on the invoke listener"
    assert queue.waits, "the listener polled the invoke queue"
    assert max(queue.waits) <= 1000, f"a one-shot listener asks for short polls, asked {max(queue.waits)} ms"


def test_a_handler_running_when_the_cycle_ends_gets_its_answer_through(queue: _InvokeQueue) -> None:
    # The invoke is taken while the cycle's task runs, and its handler is still busy when the cycle
    # ends: run_crew_daemon returns only after the answer is posted, and soon after it.
    handler_started = threading.Event()
    handler_done: list[float] = []

    def handler(_capability: str, _input: Any, _invoke: dict[str, Any]) -> dict[str, Any]:
        handler_started.set()
        time.sleep(0.6)
        handler_done.append(time.monotonic())
        return {"tried": True}

    queue.tasks["active"] = [{"id": "t1", "title": "ping", "todos": [{"title": "x", "status": "pending"}]}]  # type: ignore[attr-defined]

    @lazy_liaison
    def execute(_task: dict[str, Any], _handle: Any) -> _Answered:
        def _wait_for_handler() -> None:
            queue.put(_invoke("i1"))
            assert handler_started.wait(5), "the listener took the invoke"
        return _Answered(_wait_for_handler)

    _run_one_shot(handler, execute)
    returned = time.monotonic()
    assert queue.answered.get("i1") == {"ok": True, "result": {"tried": True}}
    assert handler_done and returned - handler_done[0] < 1.0, "the cycle returned soon after the handler's answer"


def test_an_invoke_taken_at_the_end_of_the_cycle_is_answered_not_lost(queue: _InvokeQueue) -> None:
    # An invoke that arrives while the cycle ends (here from on_idle, the last thing before the
    # one-shot break) is either left in the queue or taken and answered, never taken and dropped.
    def on_idle() -> None:
        queue.put(_invoke("late"))

    started = time.monotonic()
    d.run_crew_daemon(
        agent_name="crew",
        build_crew=_no_run,
        build_propose_crew=_no_run,
        on_invoke=lambda _c, _i, _inv: {"late": True},
        on_idle=on_idle,
        one_shot=True,
    )
    assert time.monotonic() - started < 1.0
    for invoke_id in queue.taken:
        assert invoke_id in queue.answered, f"invoke {invoke_id} was taken from the queue and never answered"


def test_the_daemon_mode_listener_keeps_its_long_poll(queue: _InvokeQueue) -> None:
    stop_event = threading.Event()
    errors: list[BaseException] = []

    def _daemon() -> None:
        try:
            d.run_crew_daemon(
                agent_name="crew",
                build_crew=_no_run,
                build_propose_crew=_no_run,
                on_invoke=lambda _c, _i, _inv: {},
                poll_interval_seconds=1,
                stop_event=stop_event,
            )
        except BaseException as exc:  # noqa: BLE001 -- reported to the test thread
            errors.append(exc)

    th = threading.Thread(target=_daemon, daemon=True)
    th.start()
    deadline = time.monotonic() + 5
    while not queue.waits and time.monotonic() < deadline:
        time.sleep(0.02)
    stop_event.set()
    queue.release()  # the daemon's join is bounded at 30 s; the test does not wait out the poll
    th.join(timeout=10)
    assert not th.is_alive() and not errors, errors
    assert queue.waits and queue.waits[0] == 25000
