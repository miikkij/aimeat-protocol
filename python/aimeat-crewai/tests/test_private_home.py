"""
The connector home this package makes is private and outside git.

The direct-mode decision log holds the whole state of every decision. It was written with the
system's default modes, into a home that has a `.gitignore` only when the Node connector made it.
The default home is `<current folder>/.aimeat`, so the log could go into a project's history. The
Node connector's rule is aimeat/src/cli/connect/home-dir.ts.
"""
from __future__ import annotations

import importlib
import json
import os
import stat
import sys
from pathlib import Path
from typing import Any

import pytest

from aimeat_crewai import mcp_client, paths

# The package gives the name `decide` to the function, so the module is taken by its path.
decide = importlib.import_module("aimeat_crewai.decide")

posix_modes = pytest.mark.skipif(os.name == "nt", reason="Windows has no such modes")


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "project" / ".aimeat"
    monkeypatch.setenv("AIMEAT_HOME", str(path))
    return path


def _mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def _ignores_everything(home: Path) -> bool:
    return "*" in (home / ".gitignore").read_text(encoding="utf-8").splitlines()


def test_the_decision_log_keeps_its_home_out_of_git(home: Path) -> None:
    decide._append_direct_log({"id": 1, "state": {"name": "Bob"}})
    decide._append_direct_log({"id": 2})
    assert _ignores_everything(home)
    lines = decide.direct_log_path().read_text(encoding="utf-8").splitlines()
    assert [json.loads(line)["id"] for line in lines] == [1, 2]


def test_the_log_is_created_for_its_own_account_only(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    asked: dict[str, int] = {}
    real = os.open

    def spy(path: Any, flags: int, mode: int = 0o777, **kw: Any) -> int:
        asked[Path(path).name] = mode
        return real(path, flags, mode, **kw)

    monkeypatch.setattr(os, "open", spy)
    decide._append_direct_log({"id": 1})
    assert asked.get("direct-log.jsonl") == 0o600


@posix_modes
def test_the_modes_of_a_new_home_and_log(home: Path) -> None:
    decide._append_direct_log({"id": 1})
    log = decide.direct_log_path()
    assert (_mode(home), _mode(log.parent), _mode(log)) == (0o700, 0o700, 0o600)


@posix_modes
def test_a_log_that_is_there_already_is_closed_to_others(home: Path) -> None:
    log = decide.direct_log_path()
    log.parent.mkdir(parents=True, mode=0o755)
    log.write_text('{"id": 0}\n', encoding="utf-8")
    for path, mode in ((home, 0o755), (log.parent, 0o755), (log, 0o644)):
        path.chmod(mode)
    decide._append_direct_log({"id": 1})
    assert (_mode(home), _mode(log.parent), _mode(log)) == (0o700, 0o700, 0o600)
    assert len(log.read_text(encoding="utf-8").splitlines()) == 2


def test_the_daemon_start_prepares_the_home_the_same_way(home: Path) -> None:
    child = mcp_client._spawn_serve_daemon([sys.executable, "-c", "pass"], None, None, None)
    child.wait(timeout=60)
    assert _ignores_everything(home)


def test_a_gitignore_that_is_there_keeps_its_lines(home: Path) -> None:
    home.mkdir(parents=True)
    ignore = home / ".gitignore"
    ignore.write_text("tokens/", encoding="utf-8")
    paths.prepare_home()
    paths.prepare_home()
    assert ignore.read_text(encoding="utf-8").splitlines() == ["tokens/", "*"]


def test_a_gitignore_that_cannot_be_read_does_not_stop_the_write(home: Path) -> None:
    home.mkdir(parents=True)
    (home / ".gitignore").mkdir()
    decide._append_direct_log({"id": 1})
    assert decide.direct_log_path().is_file()
