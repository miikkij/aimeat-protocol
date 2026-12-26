"""
examples/watchdog.ps1 starts the crew script from a folder with a space in its name.

Start-Process joins its arguments with spaces and adds no quotation marks, so Python got the part of
the path before the first space as its script. watchdog.sh quotes the same path.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

WATCHDOG = Path(__file__).resolve().parents[1] / "examples" / "watchdog.ps1"


def test_the_script_path_is_given_in_quotation_marks() -> None:
    line = next(x for x in WATCHDOG.read_text(encoding="utf-8").splitlines() if "-ArgumentList" in x)
    assert "'\"{0}\"' -f $CrewScript" in line


@pytest.mark.skipif(os.name != "nt", reason="runs Windows PowerShell")
@pytest.mark.parametrize("quoted_by_the_person", [False, True])
def test_a_script_in_a_folder_with_a_space_runs(tmp_path: Path, quoted_by_the_person: bool) -> None:
    folder = tmp_path / "my crews"
    folder.mkdir()
    script = folder / "crew_daemon.py"
    script.write_text("import pathlib\npathlib.Path(__file__).with_name('ran').write_text('x')\n", encoding="utf-8")
    # What Python was given before: a program that takes the first part of the path.
    (tmp_path / "my").write_text("raise SystemExit(3)\n", encoding="utf-8")
    env = {
        **os.environ, "PYTHON": sys.executable, "MAX_FAST_CRASHES": "1",
        "CREW_SCRIPT": f'"{script}"' if quoted_by_the_person else str(script),
    }
    done = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(WATCHDOG)],
        env=env, capture_output=True, text=True, timeout=120, check=False,
    )
    assert (done.returncode, (folder / "ran").exists()) == (0, True), done.stdout
