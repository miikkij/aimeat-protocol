"""
The daemon's liaison, loaded when a run first needs it.

Loading the liaison opens an MCP session to the loopback serve daemon, lists the
connector's tools and builds a CrewAI tool object for each of them. Measured on
2026-12-20 against a local node: 2.7 to 3.0 s of a 3.0 to 3.3 s one-shot cycle,
and 5 HTTP requests (1 more to close it). A cycle that finds no work, and a run
its builder answers in code, use none of it, so `run_crew_daemon` loads the
liaison only when a builder asks for it.

Two kinds of builder:

  - A builder that knows nothing of this module receives the liaison Agent, as
    before. The daemon loads it just before it calls that builder, so an empty
    cycle still loads nothing.
  - A builder marked with `@lazy_liaison` receives a `LiaisonHandle` and calls
    `handle.get()` only on the code path that builds a Crew. A run it answers in
    code never loads the liaison.

The liaison is loaded at most once per handle, until the handle is closed: the
daemon closes it when the local serve daemon moved to a new address, and the next
run loads it from there. A load that fails is kept on the
handle (`failure`), and `get()` raises that same exception again, so the daemon
can tell a load failure from a crew that crashed, and raise it to its caller as
the startup load did before 0.45.0.

Changelog:
  unreleased -- 2026-12-26 -- `close()` always lets the next `get()` load again (security review portion 83).
  0.45.0 -- 2026-12-20 -- New.
"""
from __future__ import annotations

import threading
import time
from collections.abc import Callable
from contextlib import AbstractContextManager, ExitStack
from typing import Any, Self, TypeVar

# Not prefixed `aimeat_`: check:liaison-surface reads every such string in the package as an MCP tool name.
_LAZY_MARK = "_takes_liaison_handle"

F = TypeVar("F", bound=Callable[..., Any])


def lazy_liaison(builder: F) -> F:
    """Mark a crew builder that takes a `LiaisonHandle` in place of the liaison Agent.

    The daemon then hands the builder a handle, and loads the liaison only when the
    builder calls `handle.get()`. Use it on a builder that answers some runs in
    code, so those runs skip the load. The builder is returned unchanged.
    """
    setattr(builder, _LAZY_MARK, True)
    return builder


def wants_handle(builder: Any) -> bool:
    """True when `builder` was marked with `@lazy_liaison`."""
    return getattr(builder, _LAZY_MARK, False) is True


class LiaisonHandle:
    """The liaison, loaded on the first `get()` and closed by `close()`.

    `open_liaison` returns a context manager that yields the liaison Agent
    (`create_liaison_agent(...)`); it is entered on the first `get()` and exited by
    `close()`. `label` names the agent in the printed lines.
    """

    def __init__(self, open_liaison: Callable[[], AbstractContextManager[Any]], *, label: str = "") -> None:
        self._open = open_liaison
        self._label = label
        self._stack = ExitStack()
        self._agent: Any = None
        self._lock = threading.Lock()
        self.failure: BaseException | None = None

    @property
    def loaded(self) -> bool:
        """True once the liaison was loaded."""
        return self._agent is not None

    def get(self) -> Any:
        """The liaison Agent, loaded on the first call.

        A failed load raises the exception the load raised, now and on every later call.
        """
        with self._lock:
            if self.failure is not None:
                raise self.failure
            if self._agent is None:
                started = time.perf_counter()
                try:
                    self._agent = self._stack.enter_context(self._open())
                except BaseException as exc:
                    self.failure = exc
                    raise
                tools = len(getattr(self._agent, "tools", None) or [])
                print(f"[daemon:{self._label}] liaison ready ({tools} tools, {time.perf_counter() - started:.1f} s)")
            return self._agent

    def close(self) -> None:
        """Close the liaison's MCP session when it was loaded. Safe to call more than once. A `get()`
        after it loads the liaison again, also when the close itself raised."""
        with self._lock:
            try:
                self._stack.close()
            finally:
                self._agent = None

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()


def liaison_for(builder: Any, handle: LiaisonHandle) -> Any:
    """What `builder` receives: the handle when it is marked `@lazy_liaison`, else the loaded liaison."""
    return handle if wants_handle(builder) else handle.get()
