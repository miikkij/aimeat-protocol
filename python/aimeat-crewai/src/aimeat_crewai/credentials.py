"""
Which credential a call to the node runs on: a stored agent token that is still current, or the
connector daemon on this machine, which holds the agent's current credential itself.

A STORED TOKEN CAN EXPIRE. The connector home keeps v1 bearer JWTs in ``tokens/<agent>@<owner>.token``
beside the v2 ``<agent>@<owner>.key`` an agent actually runs on, and nothing renews the file. On the
crewfive fleet every one of them had expired by 2026-09-26 while the agents kept working through the
daemon, which mints a current credential from the key. Sent anyway, an expired JWT reads as anonymous
on the node and comes back ``401 AUTH_REQUIRED: This endpoint requires authentication``, which says
nothing about the file. So a stored JWT whose ``exp`` is in the past counts as no token here, and the
caller either goes through the daemon or fails before it sends anything, naming the file and when
it expired.

The payload is decoded without checking the signature: this only decides whether the token is worth
sending, and the node still checks everything it receives. A token that is not a JWT, or a JWT with
no ``exp``, is returned as it is.
"""
from __future__ import annotations

import base64
import json
import logging
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from .paths import aimeat_home

logger = logging.getLogger(__name__)

__all__ = [
    "AGENT_HEADER",
    "ExpiredToken",
    "daemon_route",
    "expired_token_message",
    "held_node_url",
    "jwt_expiry",
    "owners_holding",
    "shared_name_message",
    "stored_agent_token",
    "stored_agent_token_file",
]

#: The header the connector daemon reads to pick which of its agents a proxied call runs as.
AGENT_HEADER = "X-Aimeat-Agent"

#: Token files already reported as expired in this process, so a crew that asks on every call logs
#: each file once.
_REPORTED: set[str] = set()


@dataclass(frozen=True)
class ExpiredToken:
    """A stored token file whose JWT ``exp`` is in the past."""

    path: Path
    expired_at: datetime

    def describe(self) -> str:
        return f"{self.path} expired on {self.expired_at.strftime('%Y-%m-%d %H:%M UTC')}"


def _jwt_claims(token: str) -> dict[str, object] | None:
    """What a JWT says, its signature not checked. None for a token that is not a JWT."""
    parts = token.split(".")
    if len(parts) != 3:
        return None
    try:
        payload = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
    except (ValueError, TypeError):
        return None
    return payload if isinstance(payload, dict) else None


def jwt_expiry(token: str) -> datetime | None:
    """The ``exp`` of a JWT as a UTC datetime, or None for a token that is not a JWT or has no ``exp``.
    The signature is not checked."""
    exp = (_jwt_claims(token) or {}).get("exp")
    if not isinstance(exp, (int, float)) or isinstance(exp, bool):
        return None
    try:
        return datetime.fromtimestamp(exp, tz=UTC)
    except (OverflowError, OSError, ValueError):
        return None


def owners_holding(agent: str) -> list[str]:
    """The owners whose token (``tokens/<agent>@<owner>.token``) or key (``keys/<agent>@<owner>.key``)
    for the bare name ``agent`` this home holds, sorted. The Node connector counts both kinds the
    same way (config.ts otherOwnerHoldsAgent): an agent the daemon's enrolment connected holds only a
    key, so counting token files alone missed it."""
    home = aimeat_home()
    owners: set[str] = set()
    for folder, ext in (("tokens", ".token"), ("keys", ".key")):
        try:
            files = list((home / folder).glob(f"{agent}@*{ext}"))
        except OSError:
            continue
        for path in files:
            name = path.name[: -len(ext)]
            file_agent, _, owner = name.partition("@")
            if file_agent == agent and owner:
                owners.add(owner)
    return sorted(owners)


def shared_name_message(agent_name: str | None) -> str | None:
    """Why a bare ``agent_name`` picks no stored credential: the agents of two or more owners in this
    home carry it. None for a full identity, or a name at most one owner holds."""
    if not agent_name or "#" in agent_name:
        return None
    owners = owners_holding(agent_name)
    if len(owners) < 2:
        return None
    held = ", ".join(f"{agent_name}@{o}" for o in owners)
    return (
        f"'{agent_name}' is the name of more than one owner's agent in the connector home {aimeat_home()}: "
        f"{held}. Nothing was sent. Pass the full identity, agent#owner@node (for example "
        f"{agent_name}#{owners[0]}@<node id>), as agent_name for the agent this crew runs as."
    )


def _candidates(agent_name: str) -> list[Path]:
    """The token files for ``agent_name``, in the order they are read.

    A bare name:

    1. ``<AIMEAT_HOME>/agents/<name>/.token`` (the documented location; see mcp_client.http_params).
    2. ``<AIMEAT_HOME>/tokens/<agent>@<owner>.token``, where the Node connector keeps a v1 bearer and
       where the hosted fleet writes the concierge's (aimeat-commercial provision.ts), when exactly one
       owner holds a token or a key of that name in the home, because two owners' agents of one name on
       one machine cannot be told apart by the name alone (owners_holding).

    A full identity ``agent#owner@node`` reads the same two the other way round: its own owner's file
    first, because the other one names no owner. That one is left out when its token names somebody
    else (since 2026-12-30).
    """
    home = aimeat_home()
    agent, owner = agent_name, None
    if "#" in agent_name:
        agent, _, rest = agent_name.partition("#")
        owner = rest.split("@", 1)[0] or None
    ownerless = home / "agents" / agent / ".token"
    tokens_dir = home / "tokens"
    if owner:
        own = tokens_dir / f"{agent}@{owner}.token"
        return [own] if _names_another_owner(ownerless, owner) else [own, ownerless]
    candidates = [ownerless]
    try:
        matches = sorted(tokens_dir.glob(f"{agent}@*.token"))
    except OSError:
        matches = []
    if len(matches) == 1 and len(owners_holding(agent)) == 1:
        candidates.append(matches[0])
    return candidates


def _names_another_owner(token_file: Path, owner: str) -> bool:
    """Whether the stored token is a JWT whose ``owner`` is somebody else. A token that says nothing
    about its owner is not: the file is then used, as it is in a home with one owner."""
    try:
        claims = _jwt_claims(token_file.read_text(encoding="utf-8").strip())
    except OSError:
        return False
    named = claims.get("owner") if claims else None
    return isinstance(named, str) and bool(named) and named != owner


def stored_agent_token(agent_name: str) -> tuple[str | None, list[ExpiredToken]]:
    """The first stored token for ``agent_name`` that has not expired, and the expired files passed
    over on the way. Each expired file is logged once per process, with when it expired."""
    token, _file, expired = stored_agent_token_file(agent_name)
    return token, expired


def stored_agent_token_file(agent_name: str) -> tuple[str | None, Path | None, list[ExpiredToken]]:
    """``stored_agent_token`` with the file the token was read from, so a caller can find the node
    that token belongs to (``held_node_url``)."""
    expired: list[ExpiredToken] = []
    now = time.time()
    for token_file in _candidates(agent_name):
        try:
            token = token_file.read_text(encoding="utf-8").strip()
        except OSError:
            continue
        if not token:
            continue
        exp = jwt_expiry(token)
        if exp is not None and exp.timestamp() <= now:
            found = ExpiredToken(token_file, exp)
            expired.append(found)
            if str(token_file) not in _REPORTED:
                _REPORTED.add(str(token_file))
                logger.warning("The stored agent token %s; it is not sent.", found.describe())
            continue
        return token, token_file, expired
    return None, None, expired


def _token_file_names(token_file: Path) -> tuple[str, str | None]:
    """The agent and owner a stored token file is for: ``tokens/<agent>@<owner>.token``, or
    ``agents/<agent>/.token``, which names no owner."""
    if token_file.name == ".token":
        return token_file.parent.name, None
    agent, _, owner = token_file.name[: -len(".token")].partition("@")
    return agent, owner or None


def held_node_url(token_file: Path) -> tuple[str | None, Path | None]:
    """The node a stored token belongs to, as the Node connector decides it (auth.ts heldNodeUrl,
    config.ts fallbackConfigFor): the agent's own settings, ``agents/<owner>/<agent>/config.yaml``,
    then the older shared ``agents/<agent>/config.yaml``; else the home's ``config.yaml`` when it
    names this agent and owner, or names no agent at all (an install with one agent, and the hosted
    fleet's home).

    Returns ``(address, None)``, or ``(None, path)`` when the home's ``config.yaml`` was written for
    another agent or owner and so was not used, or ``(None, None)`` when nothing names an address.
    The connector writes the home's file only for the first agent it connects, so its address is
    not the node of a token stored later for another agent (secaudit2026nov08 round 14).
    """
    from .paths import connector_config_path, read_config_scalar

    home = aimeat_home()
    agent, owner = _token_file_names(token_file)
    own_configs = [home / "agents" / owner / agent / "config.yaml"] if owner else []
    own_configs.append(home / "agents" / agent / "config.yaml")
    for path in own_configs:
        url = read_config_scalar(path, "node_url")
        if url:
            return url.rstrip("/"), None
    global_path = connector_config_path()
    url = read_config_scalar(global_path, "node_url")
    if not url:
        return None, None
    named_agent = read_config_scalar(global_path, "agent")
    named_owner = read_config_scalar(global_path, "owner")
    if (named_agent and named_agent != agent) or (named_owner and owner and named_owner != owner):
        return None, global_path
    return url.rstrip("/"), None


def expired_token_message(agent_name: str, expired: list[ExpiredToken]) -> str:
    """Why a call cannot go out when the only stored token has expired, and what renews it."""
    files = "; ".join(e.describe() for e in expired)
    return (
        f"The stored agent token for {agent_name} has expired ({files}), so nothing was sent to the "
        f"node. No connector daemon on this machine serves {agent_name} (serve.json in {aimeat_home()}), "
        "and no AIMEAT_AGENT_TOKEN is set. Start the daemon with `aimeat connect serve --http`: it signs "
        f"every call with the agent's own key, so its credential does not expire. Or run "
        f"`aimeat connect add --agent {agent_name.partition('#')[0]}` to store a new token."
    )


def daemon_route(agent_name: str | None) -> tuple[str, str] | None:
    """``(base_url, secret)`` of the connector daemon, when this home's serve.json names a live daemon
    that serves ``agent_name``; None otherwise. ``base_url`` has no path: the daemon answers
    ``ALL /v1/*`` for the agent named in ``X-Aimeat-Agent`` and attaches that agent's current
    credential (aimeat/src/cli/connect/mcp/local-server.ts), so the caller never holds a token."""
    if not agent_name:
        return None
    from .mcp_client import (
        _pid_alive_as_this_user,
        _read_discovery,
        serve_discovery_path,
        serve_secret,
    )

    doc = _read_discovery(serve_discovery_path())
    if doc is None:
        return None
    pid = doc.get("pid")
    # A pid of another user's process is no daemon of ours: the secret would go to whoever listens
    # on the recorded port (secaudit 2026-12 p74, F-c208855c23).
    if isinstance(pid, int) and not _pid_alive_as_this_user(pid):
        return None
    rows = doc.get("agents") or []
    served = any(
        isinstance(r, dict) and agent_name in (r.get("agent"), r.get("gaii")) for r in rows
    ) or any(isinstance(r, str) and r == agent_name for r in rows)
    if not served:
        return None
    return f"http://127.0.0.1:{doc['port']}", serve_secret(doc) or "no-secret"
