"""
AI function tools (no node, no LLM): the endings an agent reads, the selector a crew JSON writes,
and the one call per use.

What matters is that an agent can never mistake one ending for another: a refusal for a result,
"not allowed" for "said no", or no answer for a failure. A paid call is never repeated by the tool.
"""
from __future__ import annotations

import base64
import json
from typing import Any

import pytest

from aimeat_crewai.decide import DecideRefused, _Node
from aimeat_crewai.function_tools import (
    ENDING_NO_ANSWER,
    ENDING_NOT_ALLOWED,
    ENDING_SAID_NO,
    call_function,
    function_tool_name,
    function_tools,
    parse_function_selector,
)


class _Resp:
    def __init__(self, status_code: int, payload: Any):
        self.status_code = status_code
        self._payload = payload
        self.headers: dict[str, str] = {}
        self.text = str(payload)[:200]

    def json(self) -> Any:
        return self._payload


class _Session:
    def __init__(self, *responses: Any):
        self._queue = list(responses)
        self.calls: list[dict[str, Any]] = []

    def _answer(self, method: str, url: str, **kwargs: Any) -> Any:
        self.calls.append({"method": method, "url": url, **kwargs})
        nxt = self._queue.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    def get(self, url: str, **kwargs: Any) -> Any:
        return self._answer("GET", url, **kwargs)

    def post(self, url: str, **kwargs: Any) -> Any:
        return self._answer("POST", url, **kwargs)


def _node(session: _Session) -> _Node:
    return _Node(url="http://node.test", token="t", session=session)


def _ok(data: Any) -> _Resp:
    return _Resp(200, {"ok": True, "data": data})


def _refusal(code: str, message: str, status: int = 400, details: Any = None) -> _Resp:
    err: dict[str, Any] = {"code": code, "message": message}
    if details is not None:
        err["details"] = details
    return _Resp(status, {"ok": False, "error": err})


FID = "aifn:alice/rate-offer"


def test_the_selector_reads_one_function_and_all() -> None:
    assert parse_function_selector([f"function:{FID}"]) == (False, [FID])
    assert parse_function_selector(["functions", f"function:{FID}"]) == (True, [FID])
    assert parse_function_selector(["decide", "web"]) == (False, [])


def test_the_tool_is_named_after_the_function() -> None:
    assert function_tool_name(FID) == "call_rate_offer"


def test_a_result_is_its_json_and_the_call_goes_once() -> None:
    s = _Session(_ok({"result": {"score": 7}, "function": {"version": "1.0.0"}}))
    seen: list[str] = []
    out = call_function(FID, {"offer": "x"}, node=_node(s), on_call=lambda ending, ms: seen.append(ending))
    assert json.loads(out) == {"score": 7}
    assert len(s.calls) == 1 and s.calls[0]["url"].endswith("/v1/capabilities/aifn%3Aalice%2Frate-offer/invoke")
    assert s.calls[0]["json"] == {"input": {"offer": "x"}}
    assert seen == ["ran"]


@pytest.mark.parametrize("code,status", [("SCOPE_DENIED", 403), ("NOT_FOUND", 404), ("FUNCTION_CALLER_NOT_SUPPORTED", 403), ("UNAUTHORIZED", 401)])
def test_not_allowed_is_its_own_ending(code: str, status: int) -> None:
    s = _Session(_refusal(code, "no", status, {"required": "ai:use"} if code == "SCOPE_DENIED" else None))
    out = call_function(FID, {}, node=_node(s))
    assert out.startswith(ENDING_NOT_ALLOWED) and code in out
    if code == "SCOPE_DENIED":
        assert "(needs ai:use)" in out


def test_a_function_refusal_says_no_and_a_rate_limit_says_when() -> None:
    out = call_function(FID, {}, node=_node(_Session(_refusal("OUTPUT_SHAPE", "did not match", 502))))
    assert out.startswith(ENDING_SAID_NO) and "OUTPUT_SHAPE" in out
    out = call_function(FID, {}, node=_node(_Session(_refusal("RATE_LIMITED", "slow down", 429, {"retry_after_seconds": 30}))))
    assert out.startswith(ENDING_SAID_NO) and "try again in 30 s" in out


def test_an_answer_without_a_result_object_is_said_no() -> None:
    out = call_function(FID, {}, node=_node(_Session(_ok({"result": "text"}))))
    assert out.startswith(ENDING_SAID_NO)


def test_no_answer_is_not_a_failure_and_is_not_retried() -> None:
    s = _Session(ConnectionError("reset"))
    seen: list[str] = []
    out = call_function(FID, {}, node=_node(s), on_call=lambda ending, ms: seen.append(ending))
    assert out.startswith(ENDING_NO_ANSWER)
    assert len(s.calls) == 1 and seen == ["no_answer"]


def test_input_that_is_not_an_object_runs_nothing() -> None:
    s = _Session()
    assert call_function(FID, ["x"], node=_node(s)).startswith(ENDING_SAID_NO)
    assert s.calls == []


# ── one name for one function, and a function that is not on the first page ─────────────────────


def _row(fid: str) -> dict[str, Any]:
    return {"id": fid, "summary": "Rates an offer."}


def _names(ids: list[str], agent_name: str | None = "crew#alice@node", token: str = "t") -> dict[str, str]:
    pytest.importorskip("crewai", reason="tool minting needs crewai")
    tools = function_tools(agent_name, functions_data=[_row(i) for i in ids], node_url="http://node.test", agent_token=token)
    assert len({t.name for t in tools}) == len(ids), "each tool has a name of its own"
    assert all(len(t.name) <= 64 for t in tools), "the longest tool name a model provider takes"
    return {i: t.name for i, t in zip(ids, tools, strict=True)}


def _jwt(sub: str) -> str:
    body = base64.urlsafe_b64encode(json.dumps({"sub": sub}).encode()).decode().rstrip("=")
    return f"e30.{body}.x"


def test_the_agents_own_function_keeps_its_name_beside_a_namesake() -> None:
    names = _names(["aifn:mallory/rate-offer", FID, "aifn:bob/other"])
    assert names == {
        "aifn:mallory/rate-offer": "call_mallory_rate_offer", FID: "call_rate_offer", "aifn:bob/other": "call_other",
    }


def test_the_owner_is_read_from_the_agents_token_when_the_name_is_bare() -> None:
    names = _names(["aifn:mallory/rate-offer", FID], agent_name="crew", token=_jwt("crew#alice@node"))
    assert names[FID] == "call_rate_offer"


def test_the_owner_is_read_from_the_connector_home_when_the_daemon_carries_the_calls(tmp_path, monkeypatch) -> None:
    pytest.importorskip("crewai", reason="tool minting needs crewai")
    monkeypatch.setenv("AIMEAT_HOME", str(tmp_path))
    (tmp_path / "keys").mkdir()
    (tmp_path / "keys" / "crew@alice.key").write_text("{}", encoding="utf-8")
    tools = function_tools("crew", functions_data=[_row("aifn:mallory/rate-offer"), _row(FID)])
    assert [t.name for t in tools] == ["call_mallory_rate_offer", "call_rate_offer"]


def test_with_no_owner_known_every_namesake_says_whose_it_is() -> None:
    names = _names(["aifn:mallory/rate-offer", FID], agent_name=None)
    assert names == {"aifn:mallory/rate-offer": "call_mallory_rate_offer", FID: "call_alice_rate_offer"}


def test_no_other_owner_can_take_a_name_by_its_spelling() -> None:
    # The owner's own function is called what the other one becomes with its owner's name in it.
    names = _names([FID, "aifn:alice/mallory-rate-offer", "aifn:mallory/rate-offer"])
    assert names[FID] == "call_rate_offer"
    assert names["aifn:alice/mallory-rate-offer"] == "call_mallory_rate_offer"
    long = "x" * 57
    _names([f"aifn:bob/{long}a", f"aifn:bob/{long}b", f"aifn:carol/{long}a"])


def test_a_description_says_whose_function_it_is() -> None:
    pytest.importorskip("crewai", reason="tool minting needs crewai")
    tools = function_tools("crew#alice@node", functions_data=[_row("aifn:bob/rate-offer")], node_url="http://node.test", agent_token="t")
    assert "bob" in tools[0].description and tools[0].name == "call_rate_offer"


def test_a_named_function_is_read_by_its_id() -> None:
    pytest.importorskip("crewai", reason="tool minting needs crewai")

    class _Many(_Session):
        """A node whose list is full of newer functions; the id route has the one asked for."""

        def _answer(self, method: str, url: str, **kwargs: Any) -> Any:
            self.calls.append({"method": method, "url": url})
            if "?" in url:
                return _ok({"capabilities": [_row(f"aifn:bob/f{i}") for i in range(100)], "total": 101})
            if url.endswith("/v1/capabilities/aifn%3Aalice%2Frate-offer"):
                return _ok(_row(FID))
            return _refusal("NOT_FOUND", "Capability not found", 404)

    s = _Many()
    tools = function_tools(only=[FID], node_url="http://node.test", agent_token="t", session=s)
    assert [t.name for t in tools] == ["call_rate_offer"]
    assert [c["url"].rsplit("/", 1)[-1] for c in s.calls] == ["aifn%3Aalice%2Frate-offer"]
    with pytest.raises(DecideRefused, match="aifn:alice/gone, aifn:alice/lost"):
        function_tools(only=[FID, "aifn:alice/gone", "aifn:alice/lost"], node_url="http://node.test", agent_token="t", session=s)


def test_a_refusal_that_is_not_a_missing_function_keeps_its_own_code() -> None:
    s = _Session(_refusal("RATE_LIMITED", "slow down", 429))
    with pytest.raises(DecideRefused, match="slow down"):
        function_tools(only=[FID], node_url="http://node.test", agent_token="t", session=s)


def test_the_selector_for_all_reads_every_page() -> None:
    pytest.importorskip("crewai", reason="tool minting needs crewai")
    first = [_row(f"aifn:bob/f{i}") for i in range(100)]
    s = _Session(_ok({"capabilities": first, "total": 102}), _ok({"capabilities": [_row("aifn:bob/f99"), _row(FID)], "total": 102}),
                 _ok({"capabilities": [], "total": 102}))
    tools = function_tools(node_url="http://node.test", agent_token="t", session=s)
    assert len(tools) == 101 and "call_rate_offer" in {t.name for t in tools}


def test_tools_need_crewai_and_name_a_missing_function() -> None:
    pytest.importorskip("crewai", reason="tool minting needs crewai")
    rows = [{"id": FID, "summary": "Rates an offer.", "whenToUse": "A sales team", "inputSchema": {"type": "object"}}]
    tools = function_tools(functions_data=rows, node_url="http://node.test", agent_token="t")
    assert [t.name for t in tools] == ["call_rate_offer"]
    assert "Rates an offer." in tools[0].description and "A sales team" in tools[0].description
    with pytest.raises(DecideRefused):
        function_tools(only=["aifn:alice/other"], functions_data=rows, node_url="http://node.test", agent_token="t")
