"""
A `node_llm()` object made once asks for the current address and credential before each call.

A crew often makes its LLM at import and keeps it. When the calls go through the local serve daemon,
that object kept the port and the secret of the daemon that ran then, and after a daemon restart it
sent its prompts to the old port. When they go direct, it kept the stored token it read then. An
address or a token the program was given itself, as an argument or in the environment, stays.

Real HTTP servers on 127.0.0.1 stand in for the node and the serve daemon.
"""
from __future__ import annotations

import asyncio
import base64
import copy
import importlib.util
import json
import os
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from aimeat_crewai import AiError, AiUnreachable, node_llm

GAII = "crew#alice@node-1"


class _Server:
    """Answers /local/status as a serve daemon and a completion on POST; keeps the credential of each POST."""

    def __init__(self, secret: str = "") -> None:
        self.secret = secret
        self.sent: list[str] = []
        self.agents: list[str | None] = []
        outer = self

        class _Handler(BaseHTTPRequestHandler):
            def _write(self, body: dict[str, Any]) -> None:
                out = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            def do_GET(self) -> None:
                ok = self.headers.get("Authorization") == f"Bearer {outer.secret}"
                self._write({"ok": ok, "data": {"pid": os.getpid()}})

            def do_POST(self) -> None:
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                outer.sent.append((self.headers.get("Authorization") or "").removeprefix("Bearer "))
                outer.agents.append(self.headers.get("X-Aimeat-Agent"))
                self._write({
                    "id": "c1", "object": "chat.completion", "created": 1, "model": "m",
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": "hello"}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                })

            def log_message(self, *_args: object) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.port = self.server.server_address[1]
        self.url = f"http://127.0.0.1:{self.port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    for var in ("OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE", "AIMEAT_NODE_URL", "AIMEAT_AGENT_TOKEN",
                "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")
    monkeypatch.setenv("CREWAI_DISABLE_TELEMETRY", "true")
    monkeypatch.setenv("OTEL_SDK_DISABLED", "true")
    monkeypatch.setenv("AIMEAT_HOME", str(tmp_path))
    return tmp_path


@pytest.fixture
def servers() -> Iterator[tuple[_Server, _Server, _Server]]:
    """The node, a serve daemon, and the same daemon started again."""
    made = (_Server(), _Server("one"), _Server("two"))
    try:
        yield made
    finally:
        for server in made:
            server.close()


def _serve(home: Path, daemon: _Server) -> None:
    (home / "serve.json").write_text(json.dumps({
        "schema_version": 3, "port": daemon.port, "pid": os.getpid(), "secret": daemon.secret,
        "agents": [{"agent": "crew", "owner": "alice", "gaii": GAII}],
    }), encoding="utf-8")


def _store(home: Path, token: str) -> None:
    (home / "tokens").mkdir(exist_ok=True)
    (home / "tokens" / "crew@alice.token").write_text(token, encoding="utf-8")


def _jwt(exp: float) -> str:
    def seg(obj: dict[str, Any]) -> str:
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).rstrip(b"=").decode()
    return f"{seg({'alg': 'EdDSA'})}.{seg({'sub': GAII, 'exp': int(exp)})}.c2ln"


_LITELLM = pytest.param(
    {"is_litellm": True}, id="litellm",
    marks=pytest.mark.skipif(importlib.util.find_spec("litellm") is None, reason="litellm is not installed"),
)


@pytest.mark.parametrize("path", [pytest.param({}, id="native"), _LITELLM])
def test_the_next_call_goes_to_the_daemon_that_runs_now(home: Path, servers, path: dict[str, Any]) -> None:
    _node, first, second = servers
    _serve(home, first)
    llm = node_llm(agent_name="crew", **path)
    assert "hello" in str(llm.call("hi"))
    _serve(home, second)
    assert "hello" in str(llm.call("hi"))
    assert first.sent == ["one"]
    assert (second.sent, second.agents) == (["two"], ["crew"])


def test_a_copy_of_the_object_follows_too(home: Path, servers) -> None:
    # crew.copy(), which kickoff_for_each and train use, copies each agent's LLM this way.
    _node, first, second = servers
    _serve(home, first)
    copied = copy.copy(node_llm(agent_name="crew"))
    _serve(home, second)
    copied.call("hi")
    assert (first.sent, second.sent) == ([], ["two"])


def test_an_async_call_follows_too(home: Path, servers) -> None:
    _node, first, second = servers
    _serve(home, first)
    llm = node_llm(agent_name="crew")
    _serve(home, second)
    assert "hello" in str(asyncio.run(llm.acall("hi")))
    assert (first.sent, second.sent) == ([], ["two"])


def test_nothing_is_sent_while_no_daemon_runs(home: Path, servers) -> None:
    _node, first, second = servers
    _serve(home, first)
    llm = node_llm(agent_name="crew")
    (home / "serve.json").unlink()
    with pytest.raises(AiUnreachable, match="aimeat connect serve"):
        llm.call("hi")
    assert first.sent == []
    _serve(home, second)
    llm.call("hi")
    assert second.sent == ["two"]


def test_the_home_is_the_one_the_object_was_made_in(home: Path, servers, monkeypatch, tmp_path_factory) -> None:
    # Without AIMEAT_HOME the home is in the current folder. Another folder's serve.json is not this crew's.
    _node, first, second = servers
    monkeypatch.delenv("AIMEAT_HOME")
    mine, other = tmp_path_factory.mktemp("mine"), tmp_path_factory.mktemp("other")
    for folder, daemon in ((mine, first), (other, second)):
        (folder / ".aimeat").mkdir()
        _serve(folder / ".aimeat", daemon)
    monkeypatch.chdir(mine)
    llm = node_llm(agent_name="crew")
    monkeypatch.chdir(other)
    llm.call("hi")
    assert (first.sent, second.sent) == (["one"], [])


@pytest.mark.parametrize("given", ["arguments", "environment", "address argument", "address variable"])
def test_an_address_the_program_was_given_stays(home: Path, servers, monkeypatch, given: str) -> None:
    node, first, second = servers
    _store(home, "stored")
    kwargs: dict[str, Any] = {}
    if given == "arguments":
        kwargs = {"node_url": node.url, "agent_token": "stored"}
    elif given == "address argument":
        kwargs = {"node_url": node.url}
    else:
        monkeypatch.setenv("AIMEAT_NODE_URL", node.url)
    if given == "environment":
        (home / "tokens" / "crew@alice.token").unlink()
        monkeypatch.setenv("AIMEAT_AGENT_TOKEN", "stored")
    llm = node_llm(agent_name="crew", **kwargs)
    llm.call("hi")
    # A daemon that serves this agent starts, and starts again. The program's own address stays.
    for daemon in (first, second):
        _serve(home, daemon)
        llm.call("hi")
    assert node.sent == ["stored"] * 3
    assert first.sent == second.sent == []


@pytest.mark.parametrize("path", [pytest.param({}, id="native"), _LITELLM])
def test_a_renewed_stored_token_is_used_from_the_next_call(home: Path, servers, path: dict[str, Any]) -> None:
    node, _first, _second = servers
    (home / "config.yaml").write_text(f"node_url: {node.url}\n", encoding="utf-8")
    old, new = _jwt(time.time() + 3600), _jwt(time.time() + 7200)
    _store(home, old)
    llm = node_llm(agent_name="crew", **path)
    llm.call("hi")
    _store(home, new)
    llm.call("hi")
    assert node.sent == [old, new]


def test_a_stored_token_that_expired_since_is_not_sent(home: Path, servers, monkeypatch) -> None:
    node, _first, _second = servers
    (home / "config.yaml").write_text(f"node_url: {node.url}\n", encoding="utf-8")
    _store(home, _jwt(time.time() + 3600))
    llm = node_llm(agent_name="crew")
    now = time.time()
    monkeypatch.setattr("aimeat_crewai.credentials.time.time", lambda: now + 7200)
    with pytest.raises(AiError, match="has expired"):
        llm.call("hi")
    assert node.sent == []


def test_a_token_whose_source_is_gone_is_still_used(home: Path, servers) -> None:
    # As before: a file that is empty for the moment it is written again does not stop a crew.
    node, _first, _second = servers
    _store(home, "stored")
    llm = node_llm(agent_name="crew", node_url=node.url)
    _store(home, "")
    llm.call("hi")
    assert node.sent == ["stored"]
