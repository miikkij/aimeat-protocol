"""A pid that belongs to another user is no serve daemon of ours (0.45.4).

serve.json records the daemon's pid and port. After a crash the file stays, and on a shared machine
the operating system can give the same pid to a process of another user, who may listen on the
recorded port. `_pid_alive` counted such a pid as alive (EPERM on Unix, ERROR_ACCESS_DENIED from
OpenProcess on Windows), so `ensure_serve()` probed the port with the daemon's secret and
`daemon_route()` handed the secret to the caller for that port. The Node connector got the same fix
in `pidAliveAsThisUser()` (aimeat/src/cli/connect/mcp/local-discovery.ts, secaudit 2026-12 p74).

Real HTTP to a loopback server that stands in for whatever listens on the recorded port, because
the claim is about what reaches the wire: with another user's pid, nothing does.
"""
from __future__ import annotations

import json
import os
import sys
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

SECRET = "s3cret-of-the-daemon"
AGENT = "concierge#alice@node-1"


class _Listener:
    """Whatever listens on the port serve.json names. Records every request and its headers."""

    def __init__(self, pid: int) -> None:
        self.seen: list[dict[str, Any]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                outer.seen.append({"path": self.path, "authorization": self.headers.get("Authorization")})
                body = json.dumps({"ok": True, "data": {"pid": pid}}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def _another_users_pid() -> int | None:
    """A pid of a live process that this user may not signal or open, or None when there is none."""
    if sys.platform == "win32":
        import ctypes
        import ctypes.wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        psapi = ctypes.WinDLL("psapi", use_last_error=True)
        pids = (ctypes.wintypes.DWORD * 4096)()
        needed = ctypes.wintypes.DWORD()
        if not psapi.EnumProcesses(pids, ctypes.sizeof(pids), ctypes.byref(needed)):
            return None
        for pid in pids[: needed.value // ctypes.sizeof(ctypes.wintypes.DWORD)]:
            if pid in (0, os.getpid()):
                continue
            handle = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
            if handle:
                kernel32.CloseHandle(handle)
            elif ctypes.get_last_error() == 5:  # ERROR_ACCESS_DENIED
                return int(pid)
        return None
    if os.geteuid() == 0:
        return None  # root may signal every process
    try:
        os.kill(1, 0)
    except PermissionError:
        return 1
    except OSError:
        return None
    return None


@pytest.fixture
def home(tmp_path: Path, monkeypatch) -> Iterator[Path]:
    for var in ("AIMEAT_NODE_URL", "AIMEAT_AGENT_TOKEN", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
                "http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")
    monkeypatch.setenv("AIMEAT_HOME", str(tmp_path))
    yield tmp_path


def _write_serve(home: Path, pid: int, port: int) -> None:
    (home / "serve.json").write_text(json.dumps({
        "schema_version": 3, "port": port, "pid": pid, "secret": SECRET,
        "agents": [{"agent": "concierge", "owner": "alice", "gaii": AGENT}],
    }), encoding="utf-8")


# ── a live process of this user is the daemon ────────────────────────────────────────────────────


def test_a_live_process_of_this_user_is_the_daemon(home: Path) -> None:
    from aimeat_crewai import mcp_client
    from aimeat_crewai.credentials import daemon_route

    listener = _Listener(os.getpid())
    try:
        _write_serve(home, os.getpid(), listener.port)
        assert mcp_client.ensure_serve(auto_start=False)["port"] == listener.port
        assert daemon_route(AGENT) == (f"http://127.0.0.1:{listener.port}", SECRET)
        assert listener.seen == [{"path": "/local/status", "authorization": f"Bearer {SECRET}"}]
        assert mcp_client._pid_alive_as_this_user(os.getpid()) is True
    finally:
        listener.stop()


# ── a pid of another user is no daemon, and the secret goes nowhere ──────────────────────────────


def _assert_no_daemon_and_nothing_sent(home: Path, pid: int) -> None:
    from aimeat_crewai.credentials import daemon_route
    from aimeat_crewai.mcp_client import AimeatServeError, ensure_serve

    listener = _Listener(pid)
    try:
        _write_serve(home, pid, listener.port)
        assert daemon_route(AGENT) is None
        with pytest.raises(AimeatServeError, match="another user"):
            ensure_serve(auto_start=False)
        # auto_start too: nothing is spawned and nothing is probed, because the Node daemon refuses
        # to start while the recorded pid is alive, and the probe would carry the secret.
        with pytest.raises(AimeatServeError, match="another user"):
            ensure_serve(auto_start=True, aimeat_command=[sys.executable, "-c", "raise SystemExit(9)"])
        assert listener.seen == []
    finally:
        listener.stop()


def test_a_real_pid_of_another_user_is_no_daemon(home: Path) -> None:
    from aimeat_crewai import mcp_client

    pid = _another_users_pid()
    if pid is None:
        pytest.skip("no process of another user that this user cannot signal or open")
    _assert_no_daemon_and_nothing_sent(home, pid)
    assert mcp_client._pid_alive(pid) is True  # it exists: still enough to refuse a second daemon
    assert mcp_client._pid_alive_as_this_user(pid) is False


def test_eperm_from_kill_is_no_daemon_of_this_user(home: Path, monkeypatch) -> None:
    """The Unix code path on every platform: `os.kill(pid, 0)` raising PermissionError (EPERM)."""
    from types import SimpleNamespace

    from aimeat_crewai import mcp_client

    other_pid = 2_000_000_001
    real_kill = os.kill

    def kill(pid: int, sig: int) -> None:
        if pid == other_pid:
            raise PermissionError(1, "Operation not permitted")
        real_kill(pid, sig)

    monkeypatch.setattr(mcp_client, "sys", SimpleNamespace(platform="linux", executable=sys.executable))
    monkeypatch.setattr(os, "kill", kill)
    _assert_no_daemon_and_nothing_sent(home, other_pid)
    assert mcp_client._pid_alive(other_pid) is True
    assert mcp_client._pid_alive_as_this_user(other_pid) is False
