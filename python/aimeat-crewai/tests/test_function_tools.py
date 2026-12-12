"""
AI function tools (no node, no LLM): the endings an agent reads, the selector a crew JSON writes,
and the one call per use.

What matters is that an agent can never mistake one ending for another: a refusal for a result,
"not allowed" for "said no", or no answer for a failure. A paid call is never repeated by the tool.
"""
from __future__ import annotations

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


def test_tools_need_crewai_and_name_a_missing_function() -> None:
    pytest.importorskip("crewai", reason="tool minting needs crewai")
    rows = [{"id": FID, "summary": "Rates an offer.", "whenToUse": "A sales team", "inputSchema": {"type": "object"}}]
    tools = function_tools(functions_data=rows, node_url="http://node.test", agent_token="t")
    assert [t.name for t in tools] == ["call_rate_offer"]
    assert "Rates an offer." in tools[0].description and "A sales team" in tools[0].description
    with pytest.raises(DecideRefused):
        function_tools(only=["aifn:alice/other"], functions_data=rows, node_url="http://node.test", agent_token="t")
