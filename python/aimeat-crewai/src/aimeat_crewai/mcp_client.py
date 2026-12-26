"""
MCP transport configuration helpers for connecting to an AIMEAT node.

AIMEAT exposes the same tool surface through two MCP transports:

1. **stdio** -- spawn `aimeat connect serve` as a child process. The connector
   reads the agent's token from the connector home (`AIMEAT_HOME`, default
   `<cwd>/.aimeat`) and authenticates automatically.
   This is the recommended transport for local development and self-hosted
   nodes, because authentication "just works" -- whoever ran `aimeat connect
   add` once is the agent identity here.

2. **HTTP / Streamable HTTP** -- connect directly to the AIMEAT node's
   HTTP MCP endpoint at `<node-url>/v1/mcp`. The agent token must be passed
   via the `Authorization: Bearer <token>` header. Recommended when the
   crew runs somewhere without `aimeat connect serve` (CI, serverless,
   container without local AIMEAT install).

3. **SSE** -- legacy MCP transport using Server-Sent Events. Same auth as
   HTTP. The node itself does not serve it (it serves Streamable HTTP at
   `/v1/mcp`), so `sse_params()` is only for an SSE bridge in front of a node.

4. **serve (loopback HTTP)** -- attach to the long-lived `aimeat connect serve
   --http` daemon on 127.0.0.1 via its discovery file (`serve.json`),
   auto-starting it if needed. The daemon holds ONE persistent WS tunnel per
   agent to the node, so every local MCP/REST call rides that socket instead
   of opening fresh TLS connections. This is the preferred local transport
   since 0.4.0; use `serve_params()`. Every request to the daemon carries the
   secret it wrote into serve.json at start (0.29.0).

This module returns dictionaries (for HTTP/SSE/serve) or
`StdioServerParameters` objects (for stdio) that the caller passes to
`MCPServerAdapter` from `crewai_tools` -- either directly or via
`create_liaison_agent()`.

Changelog:
  unreleased -- 2026-12-26 -- A pid in serve.json that belongs to another user's process is no daemon:
    `ensure_serve()` and `credentials.daemon_route()` read `_pid_alive_as_this_user()`, so neither the
    probe nor a call sends the secret to that pid's port (secaudit 2026-12 p74, F-c208855c23).
    `_pid_alive()` still counts it as alive.
  unreleased -- 2026-12-26 -- On Windows a command name that the current folder and PATH both hold
    starts the program on PATH, and cmd.exe is started by its full path (`_resolve_windows_command`).
    The daemon start prepares the connector home as the connector does (`paths.prepare_home`).
    `running_daemon()` reads where a daemon that runs now listens (security review portion 83).
  0.29.0 -- 2026-09-24 -- The serve daemon requires the secret it writes into serve.json at every
    start (connector schema 3), because it used to answer any web page or local process that
    reached 127.0.0.1 (secaudit 2026-09, A9-1). `serve_params()` sends it instead of the old
    placeholder bearer, the liveness probe behind `ensure_serve()` sends it, and
    `serve_auth_headers(doc)` gives the header to a client that builds its own session.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from .paths import aimeat_home, prepare_home

try:
    from mcp import StdioServerParameters
except ImportError as exc:  # pragma: no cover
    raise ImportError(
        "The `mcp` package is required. Install it with: pip install mcp"
    ) from exc


#: Characters cmd.exe reads as its own in a path that stands without quotation marks.
_CMD_SPECIAL = frozenset("&|<>^%")


def _windows_cmd() -> str:
    """cmd.exe by its full path. Windows looks for the bare name in the current folder first."""
    full = os.path.join(os.environ.get("SystemRoot") or r"C:\Windows", "System32", "cmd.exe")
    return full if os.path.isfile(full) else "cmd.exe"


def _program_on_path(names: Sequence[str]) -> str | None:
    """The first full path among PATH's own folders that holds one of ``names``. A relative entry of
    PATH, which means the current folder, is passed over."""
    for name in names:
        for entry in os.environ.get("PATH", "").split(os.pathsep):
            folder = entry.strip().strip('"')
            if folder and os.path.isabs(folder) and os.path.isfile(os.path.join(folder, name)):
                return os.path.join(folder, name)
    return None


def _path_program_over_current_folder(command: str, start_folder: str | None) -> tuple[str, list[str]] | None:
    """What to start for the bare name ``command`` when the current folder (or the folder the child
    starts in) holds a program of that name and PATH holds one too: the one on PATH, by its full
    path. None when only one of them holds it, and the name is then resolved as it always was.

    Windows and cmd.exe look in the current folder before PATH, so a crew program started inside a
    folder that somebody else made would run that folder's program with the person's environment. The
    Node connector has the same rule (aimeat/src/cli/connect/command-path.ts)."""
    has_extension = command.lower().endswith((".exe", ".bat", ".cmd"))
    extensions = [""] if has_extension else [".exe", ".cmd", ".bat"]
    folders = {os.getcwd(), *([start_folder] if start_folder else [])}
    if not any(os.path.isfile(os.path.join(f, command + ext)) for f in folders for ext in (*extensions, "", ".com")):
        return None
    found = _program_on_path([command + ext for ext in extensions])
    if found is None:
        return None
    if has_extension or found.lower().endswith(".exe"):
        return found, []
    if _CMD_SPECIAL.intersection(found):
        return None
    # `call` keeps the quotation marks round a path with spaces: cmd.exe removes the first and the
    # last one of a command line that starts with one, unless the line meets several conditions.
    return _windows_cmd(), ["/c", "call", found]


def _resolve_windows_command(command: str, start_folder: str | None = None) -> tuple[str, list[str]]:
    """
    Windows-specific shim resolution for stdio MCP transport.

    On Windows, `npm install -g <pkg>` installs a `.cmd` wrapper script (e.g.
    `aimeat.cmd`) into the global node_modules/bin path. Python's stdio MCP
    client calls `CreateProcess` to spawn the server, and `CreateProcess`
    cannot directly execute a `.cmd` file -- it returns WinError 193
    ("%1 is not a valid Win32 application"). The standard workaround is to
    spawn it through `cmd.exe /c <name>` which DOES know how to handle
    .cmd shims.

    This function detects whether the caller's `command` is a bare name (no
    path separators, no extension) AND we're on Windows AND a matching
    `.cmd` or `.bat` shim exists on PATH. If so, returns the wrapped form:
    `(<full path of cmd.exe>, ["/c", command, ...])`. Otherwise returns the
    command unchanged so users with a real executable (Linux/Mac, or a Windows
    .exe on PATH) are unaffected.

    When the current folder holds a program of the same name as one on PATH,
    the one on PATH is returned by its full path
    (`_path_program_over_current_folder`); `start_folder` is the folder the
    child starts in, when that is another one.

    Returns:
        (resolved_command, args_prefix) -- args_prefix is empty list unless
        we wrapped via cmd.exe, in which case it's ["/c", original_command].
    """
    if sys.platform != "win32":
        return command, []
    # If command is an absolute path or contains directory separators, trust
    # the caller -- they know what they're doing.
    if os.path.sep in command or (os.path.altsep and os.path.altsep in command):
        return command, []
    preferred = _path_program_over_current_folder(command, start_folder)
    if preferred is not None:
        return preferred
    # If the command already ends in .exe (or .bat/.cmd that the user explicitly
    # named), no rewriting needed.
    lower = command.lower()
    if lower.endswith((".exe", ".bat", ".cmd")):
        return command, []
    # Look for an .exe first -- that runs directly, no shell needed.
    if shutil.which(command + ".exe"):
        return command, []
    # Then look for a shim. If found, wrap in cmd.exe /c.
    if shutil.which(command + ".cmd") or shutil.which(command + ".bat") or shutil.which(command):
        # Use cmd.exe /c to handle the shim. The original command name goes
        # into args so PATH resolution picks the .cmd / .bat shim.
        return _windows_cmd(), ["/c", command]
    # Couldn't find anything; let it fail downstream with a clearer error
    # rather than silently rewriting.
    return command, []


def stdio_params(
    *,
    agent_name: str | None = None,
    owner: str | None = None,
    aimeat_command: str = "aimeat",
    extra_args: list[str] | None = None,
    env: dict[str, str] | None = None,
) -> StdioServerParameters:
    """
    Build StdioServerParameters that spawn `aimeat connect serve` as a
    subprocess. The connector reads the agent's stored token from the connector
    home (`AIMEAT_HOME`, default `<cwd>/.aimeat`) so no auth header is needed here.

    Args:
        agent_name: Which registered agent to serve. If omitted, the connector
            uses whichever agent is marked `primary: true` in its per-agent
            config. For a multi-agent install with a CrewAI crew, pass the
            crew's agent name explicitly so calls route through the right
            identity.
        owner: Disambiguate when the same agent name exists under multiple
            owners locally. Usually not needed.
        aimeat_command: Path / command name for the AIMEAT CLI. Defaults to
            `aimeat` (assumes it's on PATH). Use a full path if not.
        extra_args: Extra args appended after `connect serve`.
        env: Extra environment variables passed to the subprocess.

    Returns:
        StdioServerParameters ready to pass to MCPServerAdapter.
    """
    args = ["connect", "serve"]
    if agent_name is not None:
        args.extend(["--agent", agent_name])
    if owner is not None:
        args.extend(["--owner", owner])
    if extra_args:
        args.extend(extra_args)

    # Windows: aimeat is typically installed as a `.cmd` shim by npm, which
    # CreateProcess (used by the stdio MCP client) cannot launch directly --
    # it returns WinError 193. Detect that case and wrap through cmd.exe /c.
    # No-op on Linux/Mac or when the user passed an absolute path.
    resolved_command, prefix_args = _resolve_windows_command(aimeat_command)
    final_args = prefix_args + args

    return StdioServerParameters(
        command=resolved_command,
        args=final_args,
        env=env,
    )


def http_params(
    *,
    node_url: str,
    agent_token: str,
    mcp_path: str = "/v1/mcp",
) -> dict[str, Any]:
    """
    Build a Streamable-HTTP MCP server-params dict pointing at an AIMEAT node's
    HTTP MCP endpoint.

    Args:
        node_url: Base URL of the AIMEAT node, e.g. "https://aimeat.io" or
            "http://localhost:40050". Trailing slash is normalised away.
        agent_token: Bearer token issued for the agent that will be the
            "voice" of this crew on the AIMEAT side. Obtain via
            `aimeat connect add` -- the token is stored under the connector
            home (`AIMEAT_HOME`, default `<cwd>/.aimeat`) at agents/<name>/.token .
        mcp_path: Path of the MCP endpoint on the node. Defaults to "/v1/mcp".

    Returns:
        Dict suitable for `MCPServerAdapter({"url": ..., "transport": ...})`.
    """
    base = node_url.rstrip("/")
    return {
        "url": f"{base}{mcp_path}",
        "transport": "streamable-http",
        "headers": {"Authorization": f"Bearer {agent_token}"},
    }


def sse_params(
    *,
    node_url: str,
    agent_token: str,
    mcp_path: str = "/v1/mcp",
) -> dict[str, Any]:
    """
    Build an SSE MCP server-params dict. Use `http_params()` to reach an
    AIMEAT node: the node serves MCP over Streamable HTTP at `/v1/mcp` and has
    no separate SSE endpoint, so this builder is for an SSE bridge you run in
    front of it.

    See `http_params()` for argument semantics. The only difference is the
    transport identifier. The default `mcp_path` is the node's one MCP path;
    until 0.37.0 it was `/v1/mcp/sse`, a path the node never served.
    """
    base = node_url.rstrip("/")
    return {
        "url": f"{base}{mcp_path}",
        "transport": "sse",
        "headers": {"Authorization": f"Bearer {agent_token}"},
    }


# ---------------------------------------------------------------------------
# Loopback serve daemon (aimeat connect serve --http) -- 0.4.0+
# ---------------------------------------------------------------------------

class AimeatServeError(RuntimeError):
    """Raised when the local `aimeat connect serve --http` daemon cannot be
    discovered or auto-started. Deliberately NOT AimeatLiaisonError so this
    module stays importable without CrewAI installed."""


def _aimeat_home() -> Path:
    """Connector home dir. See :func:`aimeat_crewai.paths.aimeat_home` -- the
    single source of truth (AIMEAT_HOME env wins, else ``<cwd>/.aimeat``)."""
    return aimeat_home()


def serve_discovery_path() -> Path:
    """Path of the serve daemon's discovery file (`<AIMEAT_HOME>/serve.json`)."""
    return _aimeat_home() / "serve.json"


def _pid_alive(pid: int) -> bool:
    """Does a process with this pid exist, whoever owns it? Cross-platform, no extra deps.

    A process of another user counts: this is the answer for "may a second daemon start", and the
    Node daemon refuses to start on the same rule (`pidAlive()` in local-discovery.ts). Whether the
    pid is the daemon a caller may send its secret to is `_pid_alive_as_this_user()`.
    """
    return _pid_state(pid) != "none"


def _pid_alive_as_this_user(pid: int) -> bool:
    """Is the pid a live process of THIS operating-system user?

    The daemon a caller sends its secret and its calls to runs as the same user (its home is 0700).
    After a crash serve.json stays, and on a shared machine the recorded pid can be given to a
    process of another user who listens on the recorded port. That process answers EPERM on Unix and
    ERROR_ACCESS_DENIED from OpenProcess on Windows, and `_pid_alive()` counts it as alive. Same rule
    as `pidAliveAsThisUser()` in aimeat/src/cli/connect/mcp/local-discovery.ts (secaudit 2026-12 p74,
    F-c208855c23).
    """
    return _pid_state(pid) == "mine"


def _pid_state(pid: int) -> str:
    """``"mine"`` (a live process this user may signal or open), ``"other"`` (a live process this
    user may not: another user's), or ``"none"`` (no such process).

    On Windows, `os.kill(pid, 0)` would TERMINATE the target process (Python
    maps non-CTRL signals to TerminateProcess), so we must go through
    OpenProcess instead.
    """
    if pid <= 0:
        return "none"
    if sys.platform == "win32":
        import ctypes
        import ctypes.wintypes

        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        ERROR_ACCESS_DENIED = 5
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            # Access denied means the pid exists but belongs to another user.
            return "other" if ctypes.get_last_error() == ERROR_ACCESS_DENIED else "none"
        try:
            code = ctypes.wintypes.DWORD()
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return "mine" if code.value == STILL_ACTIVE else "none"
            return "mine"  # handle opened -- assume alive
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return "none"
    except PermissionError:
        return "other"  # exists, owned by someone else
    except OSError:
        return "none"

    # A ZOMBIE ANSWERS THE SIGNAL TOO. On Unix a child that has exited and has not been reaped is
    # still a pid, and `os.kill(pid, 0)` succeeds for it — so this said "alive" about a daemon that
    # had already stopped. It matters beyond the test that found it: this function decides whether
    # to REUSE a running daemon, so on Linux a crew whose daemon had died would have been handed a
    # loopback URL to nothing. Windows has no such state, which is why it never showed there.
    #
    # We are the parent (the daemon is spawned from this process), so we can settle it: reap
    # without blocking. A pid that comes back has exited; (0, 0) means it is genuinely still
    # running; ChildProcessError means it is not ours to reap, and then it cannot be a zombie we
    # are holding open.
    if hasattr(os, "waitpid"):
        try:
            reaped, _status = os.waitpid(pid, os.WNOHANG)
            if reaped == pid:
                return "none"
        except ChildProcessError:
            pass
        except OSError:
            pass
    return "mine"


def _read_discovery(path: Path) -> dict[str, Any] | None:
    """Parse serve.json; None if absent/corrupt (corrupt == mid-write or stale)."""
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(doc, dict) or not isinstance(doc.get("port"), int):
        return None
    return doc


def serve_secret(doc: dict[str, Any] | None) -> str | None:
    """The secret a serve daemon wrote into its discovery file, or None for a daemon older than
    connector schema 3, which writes none and checks none."""
    secret = (doc or {}).get("secret")
    return secret if isinstance(secret, str) and secret else None


def serve_auth_headers(doc: dict[str, Any] | None) -> dict[str, str]:
    """The header every request to the serve daemon carries: `Authorization: Bearer <secret>`,
    with the secret from `doc` (what `ensure_serve()` returns). Empty for an older daemon.

    For a client that builds its own HTTP session against the daemon. The helpers in this package
    (`serve_params`, the daemon's REST session, `ServeClient`) already send it."""
    secret = serve_secret(doc)
    return {"Authorization": f"Bearer {secret}"} if secret else {}


def _secret_for_port(port: int | None) -> str | None:
    """The secret of the daemon this home's serve.json names, when that daemon listens on `port`.

    Matched on the port so the secret goes to the one daemon it was made for and nowhere else."""
    if not port:
        return None
    doc = _read_discovery(serve_discovery_path())
    if doc is None or doc.get("port") != port:
        return None
    return serve_secret(doc)


def loopback_secret(base_url: str) -> str | None:
    """The secret for a loopback base URL such as `http://127.0.0.1:<port>`, read from serve.json
    when it names that port; None otherwise. Used by the clients that are given only a URL."""
    try:
        port = urllib.parse.urlsplit(base_url).port
    except ValueError:
        return None
    return _secret_for_port(port)


def _probe_serve(
    port: int, expected_pid: int | None, timeout: float = 2.0, secret: str | None = None,
) -> bool:
    """GET /local/status on the loopback daemon; True when it answers ok (and,
    when given, with the pid the discovery file promised -- guards against an
    unrelated process having taken over the port).

    The request carries the daemon's secret: `secret` when the caller has it, else the one this
    home's serve.json names for `port`. Without it a schema-3 daemon answers 401, which reads here
    as "does not answer"."""
    if secret is None:
        secret = _secret_for_port(port)
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}/local/status",
        headers={"Authorization": f"Bearer {secret}"} if secret else {},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError):
        return False
    if not isinstance(body, dict) or body.get("ok") is not True:
        return False
    if expected_pid is not None:
        return body.get("data", {}).get("pid") == expected_pid
    return True


def running_daemon(path: Path, known_port: int, known_secret: str | None) -> dict[str, Any] | None:
    """The discovery document at ``path`` when the daemon it names runs now, else None.

    For a caller that holds an address already (``known_port``, ``known_secret``): the daemon is asked
    who it is only when the file names another one. It listens on a new port at each start and removes
    the file when it stops, so an address read earlier says nothing about who listens there today."""
    doc = _read_discovery(path)
    if doc is None:
        # The daemon replaces the file in one step, and on Windows a read in that moment can fail.
        time.sleep(0.1)
        doc = _read_discovery(path)
    if doc is None or not _pid_alive(doc.get("pid") or 0):
        return None
    if doc["port"] == known_port and serve_secret(doc) == known_secret:
        return doc
    return doc if _probe_serve(doc["port"], doc["pid"], secret=serve_secret(doc) or "") else None


def _spawn_serve_daemon(
    aimeat_command: str | Sequence[str],
    extra_args: Sequence[str] | None,
    env: dict[str, str] | None,
    cwd: str | None,
) -> subprocess.Popen:
    """Launch `aimeat connect serve --http` fully detached so it outlives this
    Python process (it is a SHARED local daemon, not a per-crew child). Its
    output goes to `<AIMEAT_HOME>/serve.log` for debugging."""
    if isinstance(aimeat_command, str):
        resolved, prefix = _resolve_windows_command(aimeat_command, cwd)
        argv = [resolved, *prefix]
    else:
        argv = list(aimeat_command)
    argv += ["connect", "serve", "--http"]
    if extra_args:
        argv += list(extra_args)

    home = prepare_home()
    popen_kwargs: dict[str, Any] = {}
    if sys.platform == "win32":
        popen_kwargs["creationflags"] = (
            subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
        )
    else:
        popen_kwargs["start_new_session"] = True

    log = open(home / "serve.log", "ab")  # noqa: SIM115 -- the handle is handed to the child process as its stdout and stderr and has to outlive this function; a context manager would close it under the daemon
    try:
        return subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            # Pin AIMEAT_HOME so the spawned Node daemon resolves the SAME home
            # we just computed -- otherwise it would default to its own cwd
            # (= spawn_cwd) and could write serve.json somewhere we never read.
            # Caller-supplied `env` still wins if it sets AIMEAT_HOME explicitly.
            env={**os.environ, "AIMEAT_HOME": str(home), **(env or {})},
            cwd=cwd,
            **popen_kwargs,
        )
    finally:
        log.close()  # the child holds its own inherited handle


def ensure_serve(
    *,
    aimeat_command: str | Sequence[str] = "aimeat",
    extra_args: Sequence[str] | None = None,
    env: dict[str, str] | None = None,
    spawn_cwd: str | None = None,
    auto_start: bool = True,
    start_timeout: float = 60.0,
) -> dict[str, Any]:
    """
    Make sure a live `aimeat connect serve --http` loopback daemon exists and
    return its discovery document (`{schema_version, port, pid, agents:
    [{agent, owner, node_url, transport}], started_at}`).

    Discovery: reads `<AIMEAT_HOME or <cwd>/.aimeat>/serve.json`. The file is
    trusted only if its recorded pid is alive AND `GET /local/status` on the
    recorded port answers with that pid -- anything else counts as stale.
    When stale/absent and `auto_start` is True, the daemon is spawned detached
    (it is a shared, long-lived process -- one per machine, reused by every
    crew) and we wait up to `start_timeout` seconds for a live discovery file.

    Args:
        aimeat_command: The AIMEAT CLI -- a command name/path, or a full argv
            prefix (e.g. `["node", "--import", "tsx", "src/index.ts"]` for a
            repo checkout, paired with `spawn_cwd`).
        extra_args: Appended after `connect serve --http`.
        env: Extra environment variables for the spawned daemon.
        spawn_cwd: Working directory for the spawn.
        auto_start: If False, only discover -- never spawn.
        start_timeout: Seconds to wait for the daemon to come up after spawn.

    Raises:
        AimeatServeError: No live daemon and it could not be (auto-)started.
    """
    path = serve_discovery_path()

    doc = _read_discovery(path)
    if doc is not None:
        pid = doc.get("pid") or 0
        state = _pid_state(pid)
        if state == "other":
            # Another user's process holds the recorded pid: the file is stale, and whoever listens
            # on its port is not our daemon, so neither the probe nor a call carries the secret
            # there. A spawn would refuse too, because the daemon counts that pid as alive.
            raise AimeatServeError(
                f"{path} names pid {pid}, which is now a process of another user, so it is no serve "
                f"daemon of yours and nothing was sent to port {doc['port']}. The file is stale: "
                f"delete it and run `aimeat connect serve --http` again."
            )
        if state == "mine":
            if _probe_serve(doc["port"], pid, secret=serve_secret(doc)):
                return doc
            # Pid alive but the daemon does not answer -- we must not spawn a
            # second one (it would refuse on the discovery-file lock anyway).
            raise AimeatServeError(
                f"A serve daemon is recorded in {path} (pid {pid}, port {doc['port']}) "
                f"and the pid is alive, but http://127.0.0.1:{doc['port']}/local/status "
                f"does not answer. Stop that process or delete the file if it is stale."
            )
        # dead pid -> stale file; fall through to auto-start

    if not auto_start:
        raise AimeatServeError(
            f"No live serve daemon found via {path} and auto_start=False. "
            f"Run: aimeat connect serve --http"
        )

    child = _spawn_serve_daemon(aimeat_command, extra_args, env, spawn_cwd)
    deadline = time.monotonic() + start_timeout
    while time.monotonic() < deadline:
        doc = _read_discovery(path)
        if doc is not None and doc.get("pid") and _pid_alive_as_this_user(doc["pid"]) \
                and _probe_serve(doc["port"], doc["pid"], timeout=1.0, secret=serve_secret(doc)):
            return doc
        if child.poll() is not None:
            break  # spawned daemon exited -- report instead of spinning
        time.sleep(0.25)

    log_path = _aimeat_home() / "serve.log"
    tail = ""
    try:
        tail = log_path.read_text(encoding="utf-8", errors="replace")[-2000:]
    except OSError:
        pass
    raise AimeatServeError(
        f"`aimeat connect serve --http` did not produce a live {path} within "
        f"{start_timeout:.0f}s"
        + (f" (daemon exited with code {child.returncode})" if child.poll() is not None else "")
        + (f".\n--- {log_path} (tail) ---\n{tail}" if tail else ".")
    )


def serve_params(
    *,
    agent_name: str | None = None,
    aimeat_command: str | Sequence[str] = "aimeat",
    extra_args: Sequence[str] | None = None,
    env: dict[str, str] | None = None,
    spawn_cwd: str | None = None,
    auto_start: bool = True,
    start_timeout: float = 60.0,
) -> dict[str, Any]:
    """
    Build Streamable-HTTP MCP params that target the LOCAL loopback serve
    daemon (`aimeat connect serve --http`) instead of spawning a per-crew
    stdio subprocess or hitting the node directly.

    Discovers the daemon via `<AIMEAT_HOME>/serve.json` and auto-starts it if
    absent (see `ensure_serve()`). The daemon holds one persistent WS tunnel
    per agent to the node; every MCP call from this crew rides that socket.
    Loopback HTTP is naturally concurrent, so multiple liaisons / parallel
    kickoffs can share the one daemon -- the "shared stdio can't be parallel"
    constraint of `stdio_params()` does not apply.

    Auth: the daemon holds the real agent tokens itself. What it checks is its
    own secret, written into serve.json at every start (connector schema 3):
    the Bearer value returned here is that secret, and the daemon refuses a
    session without it. Against an older daemon, which writes no secret and
    checks none, it is a placeholder as before.

    AGENT SELECTION: THE SESSION SAYS WHO IT IS. The resolved GAII is sent as
    `X-Aimeat-Agent` on every request of this MCP session, so the daemon knows
    which identity the session speaks as before a single tool is called.

    It used to send nothing and rely on the daemon picking its primary agent.
    That default is gone: `primary` became per-owner, so a daemon holding two
    owners has two correct answers and refuses rather than guessing one. An
    anonymous session is therefore refused at connect time, and the adapter --
    which is waiting on a socket, not reading a status -- simply timed out after
    30 seconds having reported nothing. The node's refusal already said exactly
    what to do ("Send it as X-Aimeat-Agent on this MCP session"); nobody saw it.

    `agent_name` may be a bare name or a full GAII. A bare name resolves when
    exactly one loaded agent carries it, and is REFUSED naming both identities
    when two owners share it -- the same rule the connector registry applies,
    because picking one would be the silent-replace defect moved one layer up.
    Omitting it resolves the single loaded agent, and is refused at once, naming
    the candidates, when there are several.

    Keep using `stdio_params()` / `http_params()` for environments without a
    local connector install (CI, serverless) -- they are unchanged.

    Returns:
        Dict suitable for `MCPServerAdapter` (same shape as `http_params()`).

    Raises:
        AimeatServeError: No live daemon and it could not be (auto-)started;
            `agent_name` is not registered with the daemon; or the identity is
            ambiguous -- a bare name two owners share, or no name at all while
            several agents are loaded.
    """
    doc = ensure_serve(
        aimeat_command=aimeat_command,
        extra_args=extra_args,
        env=env,
        spawn_cwd=spawn_cwd,
        auto_start=auto_start,
        start_timeout=start_timeout,
    )
    params = http_params(
        node_url=f"http://127.0.0.1:{doc['port']}",
        # The daemon's own secret; the placeholder only for a daemon that predates it.
        agent_token=serve_secret(doc) or "loopback-trusted",
    )
    params["headers"]["X-Aimeat-Agent"] = _resolve_session_identity(doc, agent_name)
    return params


def _resolve_session_identity(doc: dict[str, Any], agent_name: str | None) -> str:
    """
    WHICH IDENTITY THIS MCP SESSION SPEAKS AS. Returns a GAII.

    Refusing here is the point. The alternative is what shipped: no header at all, the daemon
    refusing an anonymous session, and the MCP adapter timing out after 30 seconds having reported
    nothing -- while the daemon's refusal, which names the candidates and says to send
    `X-Aimeat-Agent`, went unread because nobody was reading a status.

    An instant refusal that says which identity to send beats a silent half-minute. This is the
    same rule the connector registry and the daemon's own MCP endpoint already apply; it is the
    third place, and it agrees with them rather than inventing a third behaviour.
    """
    rows = [r for r in (doc.get("agents") or []) if isinstance(r, dict)]
    def ident(row: dict[str, Any]) -> str:
        # A schema-1 daemon carries no `gaii`. The bare name is all it ever had and all it can
        # route by, so fall back to it: unchanged behaviour against an older connector.
        return str(row.get("gaii") or row.get("agent") or "")

    served = ", ".join(ident(r) for r in rows) or "none"

    if not rows:
        raise AimeatServeError(
            "The local serve daemon has no agents loaded. Run: aimeat connect add --agent <name> "
            "--owner <owner> --url <node-url>"
        )

    if agent_name is None:
        if len(rows) == 1:
            return ident(rows[0])
        raise AimeatServeError(
            f"More than one agent is connected here, so this session has to say which one it is: "
            f"{served}. Pass agent_name=<full identity> to serve_params()."
        )

    exact = [r for r in rows if r.get("gaii") == agent_name]
    if exact:
        return ident(exact[0])

    by_name = [r for r in rows if r.get("agent") == agent_name]
    if len(by_name) == 1:
        return ident(by_name[0])
    if len(by_name) > 1:
        both = ", ".join(sorted(ident(r) for r in by_name))
        raise AimeatServeError(
            f"'{agent_name}' is the name of more than one agent on this connector: {both}. "
            f"Say which one by passing its full identity instead of the name."
        )

    raise AimeatServeError(
        f"Agent '{agent_name}' is not registered with the local serve "
        f"daemon (it serves: {served}). "
        f"Run: aimeat connect add --agent {agent_name} ..."
    )
