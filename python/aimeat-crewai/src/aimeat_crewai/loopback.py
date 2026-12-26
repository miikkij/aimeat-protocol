"""
A REST client's address on the local serve daemon, kept true while the client lives.

The serve daemon (`aimeat connect serve --http`) listens on a new random port with a new secret at each
start, writes both into the connector home's serve.json, and removes that file when it stops. A client
that kept the address it was made with found nothing after a daemon restart, and sent its calls to
whatever program had taken the old port. That program could answer with tasks of its own.

`FollowsServeDaemon` is what the daemon's own client (`daemon._Api`), `messaging.ServeClient` and a
`node_llm()` object (`ai._DaemonAddress`) share.
Before each call it reads serve.json and checks that the process the file names is alive; it asks the
daemon who it is only when the address changed. crewai-free.

Changelog:
  unreleased -- 2026-12-26 -- New (security review portion 83).
"""
from __future__ import annotations

import threading
import urllib.parse
from pathlib import Path
from typing import Any


class FollowsServeDaemon:
    """`base_url` and the daemon's secret in the session's Authorization header, for a client of the
    local serve daemon. An address that this home's serve.json does not name is kept as given."""

    base_url: str
    session: Any

    def _bind(self, base_url: str, session: Any, secret: str | None, label: str) -> None:
        """Take the address and the secret: the one given, else the one serve.json names for this
        port. Absent only against a daemon older than connector schema 3, which checks none."""
        from .mcp_client import loopback_secret  # local import: only a loopback client needs `mcp`

        self.base_url = base_url.rstrip("/")
        self.session = session
        self._secret = secret or loopback_secret(self.base_url)
        if self._secret:
            self.session.headers.update({"Authorization": f"Bearer {self._secret}"})
        self._label = label
        self._serve_file = self._file_that_names_it()
        self._follow_lock = threading.Lock()  # one client serves the poll loop, the workers and the invoke listener
        self._daemon_gone = False
        # How often the daemon was found at a new address. The poll loop compares it, because a new
        # daemon knows nothing of this crew's record subscriptions.
        self.moves = 0

    def _port(self) -> int:
        try:
            parts = urllib.parse.urlsplit(self.base_url)
            return (parts.port or 0) if parts.hostname in ("127.0.0.1", "localhost") else 0
        except ValueError:
            return 0

    def _file_that_names_it(self) -> Path | None:
        """This home's serve.json when it names a running daemon at the address in use. As a full
        path: a crew that changes its current folder later must not read another folder's file."""
        from .mcp_client import running_daemon, serve_discovery_path

        port, path = self._port(), serve_discovery_path().absolute()
        if not port or not path.is_file():
            return None
        doc = running_daemon(path, port, self._secret)
        return path if doc is not None and doc["port"] == port else None

    def address(self) -> str:
        """The address the daemon listens at now, for a second client made later than this one."""
        self._follow()
        return self.base_url

    def _follow(self) -> None:
        """Make sure the next call goes to the daemon that runs now.

        When no daemon runs, this raises the error a call to a closed port raises, which every caller
        already takes as "nothing this time", and nothing is sent. It starts no daemon: a person who
        stopped it meant to."""
        if self._serve_file is None:
            return
        from .mcp_client import running_daemon, serve_secret

        with self._follow_lock:
            port = self._port()
            doc = running_daemon(self._serve_file, port, self._secret)
            if doc is None:
                import requests

                if not self._daemon_gone:
                    self._daemon_gone = True
                    print(
                        f"[{self._label}] the local serve daemon has stopped or does not answer "
                        f"({self._serve_file}). Nothing is sent until it runs again: aimeat connect serve --http"
                    )
                raise requests.ConnectionError("the local serve daemon is not running")
            secret = serve_secret(doc)
            if doc["port"] != port or secret != self._secret:
                self.base_url = f"http://127.0.0.1:{doc['port']}"
                self._secret = secret
                self.session.headers.pop("Authorization", None)
                if secret:
                    self.session.headers.update({"Authorization": f"Bearer {secret}"})
                self.moves += 1
                print(f"[{self._label}] the local serve daemon was started again; using it at {self.base_url}")
            elif self._daemon_gone:
                print(f"[{self._label}] the local serve daemon answers again at {self.base_url}")
            self._daemon_gone = False
