"""A full identity picks its own owner's stored token before the file that names no owner.

``agents/<name>/.token`` carries only the agent's name. In a home where alice and bob both have an
agent ``x``, that file can hold either token, so a crew that passes ``x#alice@node`` reads
``tokens/x@alice.token`` first, and a token in the ownerless file that names bob is not sent as
alice's. A home with only the ownerless file works as before, and so does a bare name.
"""
from __future__ import annotations

import base64
import json
import time
from pathlib import Path

import pytest

from aimeat_crewai.credentials import stored_agent_token_file


def _jwt(owner: str, *, exp: float | None = None) -> str:
    def part(data: dict[str, object]) -> str:
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")

    claims = {"sub": f"x#{owner}@node.example", "owner": owner, "exp": int(exp or time.time() + 3600)}
    return f"{part({'alg': 'EdDSA'})}.{part(claims)}.signature"


@pytest.fixture
def home(tmp_path, monkeypatch) -> Path:
    root = tmp_path / "home"
    (root / "agents" / "x").mkdir(parents=True)
    (root / "tokens").mkdir()
    monkeypatch.setenv("AIMEAT_HOME", str(root))
    return root


def test_the_owners_own_file_is_read_before_the_file_that_names_no_owner(home) -> None:
    (home / "agents" / "x" / ".token").write_text("bobs-token", encoding="utf-8")
    (home / "tokens" / "x@alice.token").write_text("alices-token", encoding="utf-8")

    token, token_file, _ = stored_agent_token_file("x#alice@node.example")
    assert token == "alices-token"
    assert token_file == home / "tokens" / "x@alice.token"


def test_a_token_that_names_another_owner_is_not_used_for_a_full_identity(home) -> None:
    (home / "agents" / "x" / ".token").write_text(_jwt("bob"), encoding="utf-8")
    (home / "tokens" / "x@alice.token").write_text(_jwt("alice", exp=time.time() - 60), encoding="utf-8")

    token, _file, expired = stored_agent_token_file("x#alice@node.example")
    assert token is None
    assert [e.path.name for e in expired] == ["x@alice.token"], "the caller hears which file expired"


# --- the uses kept ---


@pytest.mark.parametrize("stored", ["an-opaque-token", _jwt("alice")])
def test_a_home_with_only_the_ownerless_file_works_for_a_full_identity(home, stored) -> None:
    (home / "agents" / "x" / ".token").write_text(stored, encoding="utf-8")

    assert stored_agent_token_file("x#alice@node.example")[0] == stored


def test_a_bare_name_reads_the_ownerless_file_first_as_before(home) -> None:
    (home / "agents" / "x" / ".token").write_text("documented-place", encoding="utf-8")
    (home / "tokens" / "x@alice.token").write_text("alices-token", encoding="utf-8")

    assert stored_agent_token_file("x")[0] == "documented-place"
