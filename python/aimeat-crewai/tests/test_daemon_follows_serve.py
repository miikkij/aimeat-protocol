"""
A running crew follows its local serve daemon to a new address.

The serve daemon listens on a new random port at each start, and removes serve.json when it stops.
The crew kept the address it read at its own start: after a daemon restart it never found the new
one, and whatever program took the old port was asked for tasks. serve.json is in the person's own
folder, so its present content says where the daemon is.

Real HTTP servers on 127.0.0.1 stand in for the serve daemon. No node.
"""
from __future__ import annotations

import contextlib
import json
import os
import signal
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import pytest
import requests

import aimeat_crewai.daemon as d
from aimeat_crewai import usage_telemetry
from aimeat_crewai.messaging import serve_client


class _Serve:
    """One serve daemon: its own port and secret, and the calls it got."""

    def __init__(self, secret: str):
        self.secret = secret
        self.calls: list[str] = []
        outer = self

        class _Handler(BaseHTTPRequestHandler):
            def _answer(self) -> None:
                outer.calls.append(f"{self.command} {self.path.split('?')[0]}")
                length = int(self.headers.get("Content-Length") or 0)
                if length:
                    self.rfile.read(length)
                ok = self.headers.get("Authorization") == f"Bearer {outer.secret}"
                data = {"pid": os.getpid(), "agents": [], "tasks": [], "subscribed": 1}
                body = json.dumps({"ok": ok, "data": data}).encode()
                self.send_response(200 if ok else 401)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = _answer

            def log_message(self, *_args: object) -> None:
                pass

        self.server = HTTPServer(("127.0.0.1", 0), _Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def doc(self, pid: int | None = None) -> dict[str, Any]:
        return {"schema_version": 3, "port": self.port, "pid": pid or os.getpid(), "secret": self.secret, "agents": []}


@pytest.fixture
def two(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AIMEAT_HOME", str(tmp_path))
    first, second = _Serve("one"), _Serve("two")
    try:
        yield first, second, tmp_path / "serve.json"
    finally:
        first.close()
        second.close()


def _write(path: Path, doc: dict[str, Any]) -> None:
    path.write_text(json.dumps(doc), encoding="utf-8")


def _dead_pid() -> int:
    """The process id of a process that has ended."""
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait()
    return proc.pid


def _api(serve: _Serve) -> d._Api:
    return d._Api(f"http://127.0.0.1:{serve.port}", "crew", secret=serve.secret)


def test_a_call_goes_to_the_address_serve_json_names_now(two) -> None:
    first, second, path = two
    _write(path, first.doc())
    api = _api(first)
    assert api.get("/local/status").status_code == 200
    _write(path, second.doc())
    # 200 also says that the new daemon's own secret went with the call.
    assert api.get("/v1/x").status_code == 200
    assert api.post("/v1/y", json={}).status_code == 200
    assert "GET /v1/x" in second.calls and "POST /v1/y" in second.calls
    assert first.calls == ["GET /local/status"]


@pytest.mark.parametrize("gone", ["removed", "dead process"])
def test_nothing_is_sent_to_the_old_port_after_the_daemon_ended(two, gone: str, capsys) -> None:
    first, second, path = two
    _write(path, first.doc())
    api = _api(first)
    api.get("/local/status")
    if gone == "removed":
        path.unlink()
    else:
        _write(path, first.doc(pid=_dead_pid()))
    for _ in range(2):
        with pytest.raises(requests.ConnectionError):
            api.get("/local/tasks/next")
    assert first.calls == ["GET /local/status"]
    assert capsys.readouterr().out.count("local serve daemon has stopped") == 1
    # The daemon starts again at another port: the next call finds it.
    _write(path, second.doc())
    assert api.get("/local/tasks/next").status_code == 200


def test_an_address_that_does_not_answer_as_the_daemon_is_not_used(two) -> None:
    first, second, path = two
    _write(path, first.doc())
    api = _api(first)
    _write(path, {**second.doc(), "secret": "not the one it checks"})
    with pytest.raises(requests.ConnectionError):
        api.get("/v1/x")
    assert "GET /v1/x" not in second.calls and first.calls == []


@pytest.mark.parametrize("names_another", [False, True])
def test_an_address_this_homes_serve_file_does_not_name_is_kept(two, names_another: bool) -> None:
    first, second, path = two
    if names_another:
        _write(path, second.doc())
    api = _api(first)
    assert api.get("/v1/x").status_code == 200
    assert "GET /v1/x" in first.calls and "GET /v1/x" not in second.calls


@pytest.mark.parametrize("place", ["crew", "serve client", "usage reports"])
def test_an_explicit_address_stays_when_a_daemon_starts_later(two, place: str) -> None:
    # The address is one this home's serve.json does not name: a node, or the daemon of another home.
    given, daemon, path = two
    url = f"http://127.0.0.1:{given.port}"
    made = {
        "crew": lambda: _api(given),
        "serve client": lambda: serve_client("crew", base_url=url),
        "usage reports": lambda: usage_telemetry._UsageSender("crew", url)._client_for("crew"),
    }[place]()
    _write(path, daemon.doc())
    made.post("/v1/x", json={})
    assert given.calls == ["POST /v1/x"]
    assert daemon.calls == []


def test_the_next_cycle_of_a_running_crew_asks_the_new_daemon(two, monkeypatch: pytest.MonkeyPatch) -> None:
    first, second, path = two
    _write(path, first.doc())
    stop = threading.Event()
    loads: list[int] = []
    idle = {"n": 0}

    @contextlib.contextmanager
    def liaison(**_kw: Any):
        loads.append(1)
        yield object()

    monkeypatch.setattr(d, "resolve_agent_identity", lambda name, owner=None: d.AgentIdentity(name, "alice", f"{name}#alice@node"))
    monkeypatch.setattr(d, "_read_token", lambda name, owner=None: ("token", "http://node.invalid"))
    monkeypatch.setattr(d, "install_usage_telemetry", lambda *_a, **_kw: None)
    monkeypatch.setattr(d, "serve_params", lambda **_kw: {})
    monkeypatch.setattr(d, "create_liaison_agent", liaison)
    monkeypatch.setattr(d, "_agent_engagements", lambda *_a, **_kw: None)
    monkeypatch.setattr(signal, "signal", lambda *_a: None)
    handled: list[str] = []

    class _Done:
        @staticmethod
        def kickoff() -> str:
            return "ok"

    def build(task: dict[str, Any], _liaison: Any) -> _Done:
        handled.append(task["id"])
        return _Done()

    def on_idle() -> None:
        idle["n"] += 1
        if idle["n"] == 1:
            _write(path, second.doc())
        elif idle["n"] >= 2:
            stop.set()

    d.run_crew_daemon(
        agent_name="crew", build_crew=build, listen_for=("tasks", "records"),
        record_spaces=[{"organism_id": "o", "ws": "w", "space": "s"}],
        poll_interval_seconds=0, on_idle=on_idle, stop_event=stop, max_concurrent_tasks=1,
    )
    assert "GET /v1/agents/crew/tasks" in second.calls
    # The new daemon knows no space of this crew: it is told again, and the missed writes are looked for.
    assert "POST /local/subscribe" in second.calls
    assert handled == ["record-w-s-None", "record-w-s-None"]
    # The liaison's MCP session was with the old daemon, so the next run loads a new one.
    assert len(loads) == 2


@pytest.mark.parametrize("called_before", [True, False])
def test_usage_rows_follow_the_daemon_too(two, called_before: bool) -> None:
    first, second, path = two
    _write(path, first.doc())
    sender = usage_telemetry._UsageSender("crew", f"http://127.0.0.1:{first.port}")
    if called_before:
        assert sender._client_for("crew").post("/v1/agents/crew/telemetry", json={}).status_code == 200
    before = list(first.calls)
    _write(path, second.doc())
    for agent in ("crew", "other"):
        assert sender._client_for(agent).post(f"/v1/agents/{agent}/telemetry", json={}).status_code == 200
    assert first.calls == before
    assert "POST /v1/agents/crew/telemetry" in second.calls and "POST /v1/agents/other/telemetry" in second.calls


def test_a_serve_client_follows_the_daemon(two) -> None:
    first, second, path = two
    _write(path, first.doc())
    client = serve_client("crew", base_url=f"http://127.0.0.1:{first.port}")
    assert client.get("/v1/x").status_code == 200
    _write(path, second.doc())
    assert client.get("/v1/x").status_code == 200 and client.post("/v1/y", json={}).status_code == 200
    assert first.calls == ["GET /v1/x"] and "POST /v1/y" in second.calls
