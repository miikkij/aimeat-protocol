"""
CrewAI tools minted from the AI FUNCTIONS an agent may call.

An AI function is a named, versioned piece of AI work on the node: an input schema, an output schema
and a prompt (or a workflow, or an extension action) behind them. It runs as the agent that calls it,
on the agent's own AI, and answers with an object that matches its output schema. So an agent does not
need a prompt of its own for that work: it calls the function by name, and every agent and every
person who calls it gets the same judgement.

ONE TOOL PER FUNCTION, named ``call_<name>``, taking one argument, ``input_json``: the input object as
JSON. Its description is the function's summary, when to use it, and its input schema.

THE ENDINGS. A call is made once and never retried, because it is paid model work. Its answer starts
with how it ended:

    the result object, as JSON                  it ran, and this is its output
    "THE FUNCTION SAID NO."                     it was refused by the function or its run failed
    "NOT ALLOWED, NOTHING RAN."                 the agent may not run it (401, SCOPE_DENIED, NOT_FOUND,
                                                FUNCTION_CALLER_NOT_SUPPORTED)
    "NO ANSWER, NOT KNOWN WHETHER IT RAN."      the node did not answer: this is not a failure

A refusal names its code and message; RATE_LIMITED adds the seconds the node says to wait, and a
refusal for a missing permission names it. An answer whose ``result`` is not an object is SAID NO.

THE SELECTOR. A crew JSON picks these the way it picks any other tool:

    "tools": ["function:aifn:alice/rate-offer"]    that one function
    "tools": ["functions"]                         every AI function the agent may see

``on_call`` (optional) is told each ending with its duration, for run statistics; a NOT ALLOWED is
not counted by convention, which the caller decides.

crewai is imported lazily, so everything here but the tool object is usable without crewai.
"""
from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable
from typing import Any
from urllib.parse import quote

from .decide import DecideRefused, DecideUnreachable, _call, _node

__all__ = [
    "ALL_SELECTOR",
    "SELECTOR",
    "call_function",
    "function_tool_name",
    "function_tools",
    "parse_function_selector",
]

logger = logging.getLogger(__name__)

#: One function: ``function:<id>``. Every function the agent may see: ``functions``.
SELECTOR = "function"
ALL_SELECTOR = "functions"

ENDING_SAID_NO = "THE FUNCTION SAID NO."
ENDING_NOT_ALLOWED = "NOT ALLOWED, NOTHING RAN."
ENDING_NO_ANSWER = "NO ANSWER, NOT KNOWN WHETHER IT RAN."
NOT_ALLOWED_CODES = {"SCOPE_DENIED", "NOT_FOUND", "FUNCTION_CALLER_NOT_SUPPORTED", "UNAUTHORIZED", "HTTP_401"}

#: A function may run for up to five minutes on the node (its limits.timeoutMs); the call waits a little longer.
CALL_TIMEOUT_S = 330


def parse_function_selector(ids: list[str]) -> tuple[bool, list[str]]:
    """Read a crew definition's tool list into (wants_all, named_function_ids)."""
    wants_all = False
    named: list[str] = []
    for raw in ids:
        tool_id = str(raw).strip()
        if tool_id == ALL_SELECTOR:
            wants_all = True
        elif tool_id.startswith(f"{SELECTOR}:"):
            fid = tool_id[len(SELECTOR) + 1 :].strip()
            if fid and fid not in named:
                named.append(fid)
    return wants_all, named


def function_tool_name(function_id: str) -> str:
    """``aifn:alice/rate-offer`` -> ``call_rate_offer``."""
    name = function_id.rsplit("/", 1)[-1]
    return "call_" + "".join(ch if ch.isalnum() else "_" for ch in name).strip("_")[:56]


def _describe(row: dict[str, Any]) -> str:
    parts = [str(row.get("summary") or row.get("name") or row.get("id") or "An AI function.")]
    when = str(row.get("whenToUse") or "").strip()
    if when:
        parts.append(f"When to use it: {when}")
    schema = row.get("inputSchema")
    if isinstance(schema, dict):
        parts.append("input_json is one JSON object that matches this schema: " + json.dumps(schema, separators=(",", ":"))[:2000])
    parts.append("The answer starts with the result JSON, or with THE FUNCTION SAID NO., or with NOT ALLOWED, NOTHING RAN.")
    return "\n".join(parts)


def _refusal_text(err: DecideRefused) -> str:
    code = err.code
    details = err.details if isinstance(err.details, dict) else {}
    allowed = not (err.status == 401 or code in NOT_ALLOWED_CODES)
    head = ENDING_SAID_NO if allowed else ENDING_NOT_ALLOWED
    extra = ""
    if code in ("RATE_LIMITED", "AI_CALL_LIMIT", "TOO_MANY_REQUESTS") and (details.get("retry_after_seconds") or err.retry_after):
        extra = f" (the node says to try again in {details.get('retry_after_seconds') or err.retry_after} s)"
    elif details.get("required"):
        extra = f" (needs {details.get('required')})"
    return f"{head} {code}: {err.node_message}{extra}"


def call_function(
    function_id: str,
    input_obj: Any,
    *,
    node: Any = None,
    on_call: Callable[[str, int], None] | None = None,
    **node_kwargs: Any,
) -> str:
    """Run one AI function once and answer with its ending (see the module text)."""
    started = time.monotonic()

    def done(ending: str, text: str) -> str:
        if on_call is not None:
            try:
                on_call(ending, int((time.monotonic() - started) * 1000))
            except Exception:  # statistics never change the answer
                logger.warning("function_tools: the on_call hook failed; the answer is unchanged", exc_info=True)
        return text

    if not isinstance(input_obj, dict):
        return done("said_no", f"{ENDING_SAID_NO} INPUT_SHAPE: input_json is one JSON object.")
    n = node if node is not None else _node(**node_kwargs)
    try:
        data = _call(n, "post", f"/v1/capabilities/{quote(function_id, safe='')}/invoke", {"input": input_obj}, timeout=CALL_TIMEOUT_S)
    except DecideRefused as err:
        text = _refusal_text(err)
        return done("not_allowed" if text.startswith(ENDING_NOT_ALLOWED) else "said_no", text)
    except DecideUnreachable as err:
        return done("no_answer", f"{ENDING_NO_ANSWER} {err}")
    result = data.get("result") if isinstance(data, dict) else None
    if not isinstance(result, dict):
        return done("said_no", f"{ENDING_SAID_NO} OUTPUT_SHAPE: the node answered without a result object.")
    return done("ran", json.dumps(result, ensure_ascii=False))


def _make_tool(row: dict[str, Any], call_kwargs: dict[str, Any], on_call: Callable[[str, int], None] | None) -> Any:
    from crewai.tools import BaseTool
    from pydantic import BaseModel, Field, create_model

    fid = str(row.get("id"))
    schema = create_model(
        f"{function_tool_name(fid)}_args",
        input_json=(str, Field(description="The input object of the function, as JSON.")),
        __base__=BaseModel,
    )

    class _FunctionTool(BaseTool):  # type: ignore[misc]
        name: str = function_tool_name(fid)
        description: str = _describe(row)
        args_schema: type = schema

        def _run(self, input_json: str = "{}", **_: Any) -> str:
            try:
                obj = json.loads(input_json) if isinstance(input_json, str) else input_json
            except ValueError:
                return f"{ENDING_SAID_NO} INPUT_SHAPE: input_json is not JSON. Got: {str(input_json)[:200]!r}"
            return call_function(fid, obj, on_call=on_call, **call_kwargs)

    return _FunctionTool()


def function_tools(
    agent_name: str | None = None,
    *,
    only: list[str] | None = None,
    node_url: str | None = None,
    agent_token: str | None = None,
    session: Any = None,
    functions_data: list[dict[str, Any]] | None = None,
    on_call: Callable[[str, int], None] | None = None,
) -> list[Any]:
    """One CrewAI tool per AI function this agent may see, or per function in ``only``.

    Called at start-up. A function named in ``only`` that the agent cannot see raises, because an
    agent that came up without the tool its crew asked for fails later, in the middle of a task.
    """
    call_kwargs: dict[str, Any] = {k: v for k, v in {"agent_name": agent_name, "node_url": node_url, "agent_token": agent_token, "session": session}.items() if v is not None}
    rows = functions_data
    if rows is None:
        node = _node(**call_kwargs)
        data = _call(node, "get", "/v1/capabilities?source_type=ai-function&per_page=100")
        rows = data.get("capabilities", []) if isinstance(data, dict) else (data or [])
    by_id = {str(r.get("id")): r for r in rows if isinstance(r, dict) and str(r.get("id", "")).startswith("aifn:")}
    wanted = only if only is not None else list(by_id)
    missing = [f for f in wanted if f not in by_id]
    if missing:
        raise DecideRefused("NOT_FOUND", f"No AI function this agent may call: {', '.join(missing)}. aimeat_capabilities_list {{ source_type: 'ai-function' }} lists the ones it may.", status=404)
    return [_make_tool(by_id[f], call_kwargs, on_call) for f in wanted]
