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

WHOSE FUNCTION. The agent sees every public function of every owner, so two of them can have one name.
The agent's own owner's function keeps ``call_<name>``, and the other one becomes
``call_<owner>_<name>``. Every description starts with the owner's name.

Changelog:
  unreleased -- 2026-12-26 -- Two functions no longer get one tool name, and a description names the
    function's owner. A function in ``only`` is read by its id, and ``functions`` reads every page:
    both read one page of 100, which other owners' newer functions could fill (security review
    portion 83).
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import time
from collections import Counter
from collections.abc import Callable
from typing import Any
from urllib.parse import quote

from .credentials import owners_holding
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


#: The longest part after ``call_``: a model provider takes a tool name of at most 64 characters.
_NAME_CHARS = 56


def _tool_word(text: str) -> str:
    return "".join(ch if ch.isalnum() else "_" for ch in text).strip("_")


def function_tool_name(function_id: str) -> str:
    """``aifn:alice/rate-offer`` -> ``call_rate_offer``."""
    name = function_id.rsplit("/", 1)[-1]
    return "call_" + _tool_word(name)[:_NAME_CHARS]


def _function_owner(function_id: str) -> str:
    """The owner in a function's id, which the node writes: ``aifn:alice/rate-offer`` -> ``alice``."""
    return function_id.removeprefix("aifn:").partition("/")[0]


def _tool_names(function_ids: list[str], own_owner: str | None) -> dict[str, str]:
    """A tool name for each function, no two the same.

    A name one function has alone stays ``call_<name>``. When two or more share it, the function of
    the agent's own owner keeps it and the others get their owner's name in it. With no owner known
    all of them do, because nothing then says which one is the crew's own. A name still taken after
    that ends with a digest of the id, so it is the same at every start. The own functions are named
    first, so no other owner's function can take a name from them by its spelling."""
    plain = {fid: function_tool_name(fid) for fid in function_ids}
    shared = {name for name, count in Counter(plain.values()).items() if count > 1}

    def is_own(fid: str) -> bool:
        return own_owner is not None and _function_owner(fid) == own_owner

    names: dict[str, str] = {}
    used: set[str] = set()
    for fid in sorted(plain, key=lambda f: (not is_own(f), plain[f] in shared, f)):
        name = plain[fid]
        if name in shared and not is_own(fid):
            name = "call_" + _tool_word(f"{_function_owner(fid)}_{fid.rsplit('/', 1)[-1]}")[:_NAME_CHARS]
        if name in used:
            digest = hashlib.sha256(fid.encode()).hexdigest()[:8]
            name = f"{name[: len('call_') + _NAME_CHARS - 9]}_{digest}"
        used.add(name)
        names[fid] = name
    return names


def _identity_in(token: str) -> str | None:
    """The ``sub`` of a JWT, read and not verified: here it only chooses a tool's name."""
    parts = token.split(".")
    if len(parts) != 3:
        return None
    try:
        claims = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
    except ValueError:
        return None
    sub = claims.get("sub") if isinstance(claims, dict) else None
    return sub if isinstance(sub, str) else None


def _own_owner(agent_name: str | None, token: str, *, token_given: bool) -> str | None:
    """The owner this agent works for: from its full identity, else from the identity its token
    carries, else the one owner whose credential of that name the connector home holds (a call
    through the connector daemon carries no token of the agent). None when nothing says."""
    for identity in (agent_name or "", _identity_in(token) or ""):
        if "#" in identity:
            return identity.partition("#")[2].partition("@")[0] or None
    if agent_name and not token_given:
        owners = owners_holding(agent_name)
        if len(owners) == 1:
            return owners[0]
    return None


def _describe(row: dict[str, Any]) -> str:
    fid = str(row.get("id") or "")
    parts = [f"An AI function of the owner {_function_owner(fid)}."] if "/" in fid else []
    parts.append(str(row.get("summary") or row.get("name") or row.get("id") or "An AI function."))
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


def _make_tool(
    row: dict[str, Any], tool_name: str, call_kwargs: dict[str, Any], on_call: Callable[[str, int], None] | None,
) -> Any:
    from crewai.tools import BaseTool
    from pydantic import BaseModel, Field, create_model

    fid = str(row.get("id"))
    schema = create_model(
        f"{tool_name}_args",
        input_json=(str, Field(description="The input object of the function, as JSON.")),
        __base__=BaseModel,
    )

    class _FunctionTool(BaseTool):  # type: ignore[misc]
        name: str = tool_name
        description: str = _describe(row)
        args_schema: type = schema

        def _run(self, input_json: str = "{}", **_: Any) -> str:
            try:
                obj = json.loads(input_json) if isinstance(input_json, str) else input_json
            except ValueError:
                return f"{ENDING_SAID_NO} INPUT_SHAPE: input_json is not JSON. Got: {str(input_json)[:200]!r}"
            return call_function(fid, obj, on_call=on_call, **call_kwargs)

    return _FunctionTool()


#: Rows asked for at a time.
_LIST_PAGE = 100


def _read_named(node: Any, function_ids: list[str]) -> list[dict[str, Any]]:
    """The functions named, each read by its id. One the agent may not see is left out."""
    rows = []
    for fid in function_ids:
        try:
            row = _call(node, "get", f"/v1/capabilities/{quote(fid, safe='')}")
        except DecideRefused as err:
            if err.status == 404 or err.code == "NOT_FOUND":
                continue
            raise
        rows.append(row)
    return rows


def _read_all(node: Any) -> list[dict[str, Any]]:
    """Every AI function the agent may see, page by page. A row that a change moved to the next page
    while this read went on comes twice, and the caller keeps one row per id."""
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    page = 1
    while True:
        data = _call(node, "get", f"/v1/capabilities?source_type=ai-function&per_page={_LIST_PAGE}" + (f"&page={page}" if page > 1 else ""))
        got = data.get("capabilities", []) if isinstance(data, dict) else (data or [])
        new = {str(r.get("id")) for r in got if isinstance(r, dict)} - seen
        rows.extend(got)
        seen |= new
        # A short page is the last one, and a page that brings nothing new ends a list that repeats.
        if len(got) < _LIST_PAGE or not new:
            return rows
        page += 1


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
    token = agent_token or ""
    if rows is None:
        node = _node(**call_kwargs)
        token = node.token
        rows = _read_named(node, only) if only is not None else _read_all(node)
    by_id = {str(r.get("id")): r for r in rows if isinstance(r, dict) and str(r.get("id", "")).startswith("aifn:")}
    wanted = only if only is not None else list(by_id)
    missing = [f for f in wanted if f not in by_id]
    if missing:
        raise DecideRefused("NOT_FOUND", f"No AI function this agent may call: {', '.join(missing)}. aimeat_capabilities_list {{ source_type: 'ai-function' }} lists the ones it may.", status=404)
    names = _tool_names(wanted, _own_owner(agent_name, token, token_given=agent_token is not None))
    return [_make_tool(by_id[f], names[f], call_kwargs, on_call) for f in wanted]
