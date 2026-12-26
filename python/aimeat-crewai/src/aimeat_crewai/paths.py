"""
Single source of truth for the AIMEAT connector home directory.

Resolution (directory-scoped -- mirrors the Node connector's getConfigDir in
``aimeat/src/cli/connect/config.ts``; the node contract wins on any mismatch):

  1. ``AIMEAT_HOME`` env var -- explicit override, always wins.
  2. else ``<cwd>/.aimeat`` -- the directory the process was launched from, so
     two projects on one machine get independent ``serve.json`` / tokens /
     daemon instead of colliding on a single global ``~/.aimeat`` (the old
     default, which caused last-writer / refused-daemon / wrong-agent routing
     when several projects ran ``aimeat connect serve`` at once).

Set ``AIMEAT_HOME=~/.aimeat`` to restore the previous global behaviour.

Changelog:
  unreleased -- 2026-12-26 -- ``prepare_home()``, ``private_dir()`` and ``append_private_text()``: what
    this package writes into the home is for its own account only and stays out of git, as the Node
    connector's ``prepareConnectorHome`` does (aimeat/src/cli/connect/home-dir.ts; security review
    portion 83).
"""
from __future__ import annotations

import logging
import os
import re
from pathlib import Path

logger = logging.getLogger(__name__)

#: Read and write for the owning account, nothing for anyone else (aimeat/src/utils/private-file.ts).
PRIVATE_FILE_MODE = 0o600
#: The same for a folder.
PRIVATE_DIR_MODE = 0o700

#: What a ``.gitignore`` this package writes into the home holds: git ignores the whole folder.
_GITIGNORE_BODY = (
    "# Written by aimeat-crewai: this folder holds agent credentials and logs. Never commit it.\n*\n"
)


def aimeat_home() -> Path:
    """Connector home dir. ``AIMEAT_HOME`` env wins; else ``<cwd>/.aimeat``."""
    return Path(os.environ.get("AIMEAT_HOME") or (Path.cwd() / ".aimeat"))


def _tighten(path: Path, mode: int) -> None:
    """Set the mode of what exists already. Windows has no such modes: there the folder's access list
    decides, and the connector's serve daemon warns when other accounts can read it. A mode that
    cannot be set is logged and the write goes on, as in the connector."""
    if os.name == "nt":
        return
    try:
        path.chmod(mode)
    except OSError as exc:
        logger.warning("Could not set the mode %o on %s; other accounts may be able to read it: %s", mode, path, exc)


def private_dir(path: Path) -> Path:
    """Make ``path`` exist, open to its own account only."""
    path.mkdir(parents=True, exist_ok=True, mode=PRIVATE_DIR_MODE)
    _tighten(path, PRIVATE_DIR_MODE)
    return path


def prepare_home() -> Path:
    """The connector home, made ready for a write: the folder exists for its own account only, and its
    ``.gitignore`` holds ``*``, so git sees nothing in it whatever the project's own ``.gitignore``
    says. A ``.gitignore`` that is there keeps its lines. One that cannot be written is logged, and
    the write the caller came for goes on."""
    home = private_dir(aimeat_home())
    ignore = home / ".gitignore"
    try:
        if not ignore.exists():
            ignore.write_text(_GITIGNORE_BODY, encoding="utf-8")
        elif not any(line.strip() == "*" for line in ignore.read_text(encoding="utf-8").splitlines()):
            with ignore.open("a", encoding="utf-8") as fh:
                fh.write("\n*\n")
    except (OSError, UnicodeDecodeError) as exc:
        logger.warning("Could not write %s, which keeps the connector home out of git: %s", ignore, exc)
    return home


def append_private_text(path: Path, text: str) -> None:
    """Append to ``path``, creating it for its own account only; a file that is there gets that mode
    before the text goes in."""
    if path.exists():
        _tighten(path, PRIVATE_FILE_MODE)
    with open(path, "a", encoding="utf-8", opener=lambda p, flags: os.open(p, flags, PRIVATE_FILE_MODE)) as fh:
        fh.write(text)


def home_is_explicit() -> bool:
    """True when ``AIMEAT_HOME`` names the home, False when the home is the current folder's
    ``.aimeat``. A folder somebody cloned or received can hold a ``.aimeat`` the person did not write,
    so a caller that pairs a credential from elsewhere with this home's contents checks this first."""
    return bool(os.environ.get("AIMEAT_HOME"))


def connector_config_path() -> Path:
    """The connector home's ``config.yaml``."""
    return aimeat_home() / "config.yaml"


_NODE_URL_LINE = re.compile(r"""^node_url:\s*['"]?([^'"\s#]+)""", re.MULTILINE)


def connector_node_url() -> str | None:
    """The node address the connector home's ``config.yaml`` names (``node_url:``), or None.

    The Node connector writes it there (aimeat/src/cli/connect/config.ts), and so does the hosted
    fleet's bootstrap, which sets no ``AIMEAT_NODE_URL`` for the crew runs. Read with a pattern
    rather than a YAML parser: one top-level scalar, and no dependency for it.
    """
    try:
        text = connector_config_path().read_text(encoding="utf-8")
    except OSError:
        return None
    match = _NODE_URL_LINE.search(text)
    return match.group(1).rstrip("/") if match else None


def read_config_scalar(path: Path, key: str) -> str | None:
    """One top-level scalar (``node_url``, ``agent``, ``owner``) of a connector ``config.yaml``, or
    None when the file or the line is missing. The same pattern as ``connector_node_url``."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None
    match = re.search(rf"""^{re.escape(key)}:\s*['"]?([^'"\s#]+)""", text, re.MULTILINE)
    return match.group(1) if match else None
