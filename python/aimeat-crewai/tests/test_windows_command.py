"""
Which program a bare command name starts on Windows, when the current folder holds a file of that name.

Windows and cmd.exe look for a bare name in the current folder before PATH. A crew program started
inside a folder somebody else made would run that folder's `aimeat.cmd` in place of the installed
one. The rule is the Node connector's (aimeat/src/cli/connect/command-path.ts): the program on PATH
runs, and a program that only the current folder holds runs as before.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from aimeat_crewai import mcp_client
from aimeat_crewai.mcp_client import _resolve_windows_command, stdio_params


@pytest.fixture
def folders(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path]:
    """(the current folder, the one folder on PATH), as Windows sees them."""
    here, installed = tmp_path / "received", tmp_path / "npm (x86) dir"
    here.mkdir()
    installed.mkdir()
    monkeypatch.setattr(mcp_client.sys, "platform", "win32")
    monkeypatch.setenv("PATH", str(installed))
    monkeypatch.setenv("PATHEXT", ".COM;.EXE;.BAT;.CMD")
    monkeypatch.delenv("NoDefaultCurrentDirectoryInExePath", raising=False)
    monkeypatch.chdir(here)
    return here, installed


def _stub(path: Path, text: str = "@echo stub\r\n") -> str:
    path.write_bytes(text.encode())
    return str(path)


def test_the_installed_shim_runs_and_not_the_one_in_the_current_folder(folders: tuple[Path, Path]) -> None:
    here, installed = folders
    _stub(here / "aimeat.cmd")
    real = _stub(installed / "aimeat.cmd")
    command, prefix = _resolve_windows_command("aimeat")
    assert os.path.basename(command).lower() == "cmd.exe"
    assert prefix[-1].lower() == real.lower()
    params = stdio_params(agent_name="crew")
    assert [a.lower() for a in params.args if a.lower().endswith("aimeat.cmd")] == [real.lower()]


def test_an_installed_exe_runs_and_not_the_shim_in_the_current_folder(folders: tuple[Path, Path]) -> None:
    here, installed = folders
    _stub(here / "aimeat.exe")
    real = _stub(installed / "aimeat.exe")
    command, prefix = _resolve_windows_command("aimeat")
    assert (command.lower(), prefix) == (real.lower(), [])


def test_the_folder_the_daemon_is_started_in_counts_too(
    folders: tuple[Path, Path], tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _here, installed = folders
    start = tmp_path / "start"
    start.mkdir()
    _stub(start / "aimeat.cmd")
    real = _stub(installed / "aimeat.cmd")
    # On another system the lookup of the running Python asks a Windows function it does not have.
    monkeypatch.setattr(mcp_client.shutil, "which", lambda name: real if name == "aimeat.cmd" else None)
    assert _resolve_windows_command("aimeat")[1] == ["/c", "aimeat"]
    assert _resolve_windows_command("aimeat", str(start))[1][-1].lower() == real.lower()


def test_a_name_with_its_extension_follows_the_same_rule(folders: tuple[Path, Path]) -> None:
    here, installed = folders
    _stub(here / "aimeat.cmd")
    assert _resolve_windows_command("aimeat.cmd") == ("aimeat.cmd", [])
    real = _stub(installed / "aimeat.cmd")
    assert _resolve_windows_command("aimeat.cmd")[0].lower() == real.lower()


def test_a_program_that_only_the_current_folder_holds_runs_as_before(
    folders: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch,
) -> None:
    here, _installed = folders
    _stub(here / "aimeat.cmd")
    # The lookup of the running Python answers for the current folder on Windows only.
    monkeypatch.setattr(mcp_client.shutil, "which", lambda name: str(here / name) if (here / name).is_file() else None)
    command, prefix = _resolve_windows_command("aimeat")
    assert os.path.basename(command).lower() == "cmd.exe"
    assert prefix == ["/c", "aimeat"]


def test_an_installed_shim_with_nothing_in_the_way_is_named_as_before(
    folders: tuple[Path, Path], monkeypatch: pytest.MonkeyPatch,
) -> None:
    _here, installed = folders
    real = _stub(installed / "aimeat.cmd")
    monkeypatch.setattr(mcp_client.shutil, "which", lambda name: real if name == "aimeat.cmd" else None)
    assert _resolve_windows_command("aimeat")[1] == ["/c", "aimeat"]


@pytest.mark.skipif(os.name != "nt", reason="runs cmd.exe")
def test_cmd_exe_is_named_by_its_full_path_and_the_command_line_runs(folders: tuple[Path, Path]) -> None:
    # The PATH folder's name has spaces and brackets, which cmd.exe reads in its own way.
    here, installed = folders
    _stub(here / "aimeat.cmd", "@echo planted\r\n")
    _stub(installed / "aimeat.cmd", "@echo installed %1 %2\r\n")
    command, prefix = _resolve_windows_command("aimeat")
    assert os.path.isabs(command) and sys.platform == "win32"
    out = subprocess.run(
        [command, *prefix, "connect", "two words"], capture_output=True, text=True, timeout=60, check=False,
    )
    assert out.stdout.strip() == 'installed connect "two words"'
