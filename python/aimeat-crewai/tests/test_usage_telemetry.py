"""
Tests for per-LLM-call usage telemetry -> node ledger (LEDGER TARGET-016).

Exercises the pure payload builder and the bus handler in isolation -- no real crewai bus,
no background thread, no node -- so the mapping "completed LLM call -> /v1/agents/:name/telemetry
llm_call body" is pinned deterministically. Mirrors what the node reads in
aimeat/src/services/usage-metering.ts (extractUsageFields): model (required), prompt_tokens,
completion_tokens, optional provider, and run_id as the top-level task_id.
"""
from __future__ import annotations

from aimeat_crewai.usage_telemetry import (
    _make_handler,
    build_llm_call_payload,
    usage_run,
)


class _CallType:
    """Duck-typed stand-in for crewai's LLMCallType enum (handler compares .value)."""

    def __init__(self, value: str) -> None:
        self.value = value


class _Event:
    """Duck-typed stand-in for LLMCallCompletedEvent."""

    def __init__(self, call_type: str, model, usage) -> None:
        self.call_type = _CallType(call_type)
        self.model = model
        self.usage = usage


def test_payload_full_shape_with_provider_and_run_id() -> None:
    p = build_llm_call_payload(
        "anthropic/claude-sonnet-4",
        {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15, "cost": 0.0123},
        "task-1",
    )
    # "anthropic" is a known routing prefix -> stripped into data.provider; cost from usage.cost.
    assert p == {
        "type": "llm_call",
        "task_id": "task-1",
        "data": {
            "model": "claude-sonnet-4",
            "prompt_tokens": 10,
            "completion_tokens": 5,
            "provider": "anthropic",
            "cost_usd": 0.0123,
            "run_id": "task-1",
        },
    }


def test_payload_bare_model_no_run_id_defaults_tokens() -> None:
    p = build_llm_call_payload("gpt-4o", {}, None)
    assert "task_id" not in p
    assert p["data"] == {"model": "gpt-4o", "prompt_tokens": 0, "completion_tokens": 0}


def test_payload_coerces_bad_token_values() -> None:
    p = build_llm_call_payload("gpt-4o", {"prompt_tokens": None, "completion_tokens": -3}, None)
    assert p["data"]["prompt_tokens"] == 0
    assert p["data"]["completion_tokens"] == 0


def test_payload_reads_openrouter_cost() -> None:
    # OpenRouter's authoritative usage.cost (present when usage.include was set) -> data.cost_usd.
    p = build_llm_call_payload("openrouter/z-ai/glm-5.2", {"prompt_tokens": 100, "completion_tokens": 40, "cost": 3.83e-05}, None)
    assert p["data"]["cost_usd"] == 3.83e-05


def test_payload_omits_cost_when_absent() -> None:
    # No usage.cost -> no cost_usd; the node then prices from its table or records unpriced.
    p = build_llm_call_payload("z-ai/glm-5.2", {"prompt_tokens": 1, "completion_tokens": 1}, None)
    assert "cost_usd" not in p["data"]


def test_model_normalization_collapses_routing_prefixes() -> None:
    # Strip ONE known routing prefix (colon or slash) into data.provider so one model = one row.
    assert build_llm_call_payload("nvidia:z-ai/glm-5.2", {}, None)["data"] == {
        "model": "z-ai/glm-5.2", "prompt_tokens": 0, "completion_tokens": 0, "provider": "nvidia",
    }
    assert build_llm_call_payload("openai/z-ai/glm-5.2", {}, None)["data"]["model"] == "z-ai/glm-5.2"
    # Only the OUTERMOST prefix is stripped once — the inner vendor segment survives.
    d = build_llm_call_payload("openrouter/openai/gpt-oss-120b", {}, None)["data"]
    assert d["model"] == "openai/gpt-oss-120b" and d["provider"] == "openrouter"
    # Bare / vendor-first ids pass through unchanged, with no provider.
    assert build_llm_call_payload("z-ai/glm-5.2", {}, None)["data"].get("provider") is None
    assert build_llm_call_payload("bytedance-seed/seedream-4.5", {}, None)["data"]["model"] == "bytedance-seed/seedream-4.5"


def _collect() -> tuple[list, callable]:
    """A 2-arg (agent, payload) enqueue sink that records (agent, payload) tuples."""
    got: list[tuple] = []

    def sink(agent, payload) -> None:
        got.append((agent, payload))

    return got, sink


def test_handler_emits_within_usage_run() -> None:
    got, sink = _collect()
    handler = _make_handler(sink)
    with usage_run("task-x", "agent-x"):
        handler(None, _Event("llm_call", "openai/gpt-4o", {"prompt_tokens": 3, "completion_tokens": 7}))
    assert len(got) == 1
    agent, payload = got[0]
    assert agent == "agent-x"
    assert payload["task_id"] == "task-x"
    assert payload["data"]["provider"] == "openai"
    assert payload["data"]["completion_tokens"] == 7


def test_handler_attributes_each_agent_in_a_fleet() -> None:
    # The bug this fixes: in one process (fleet host) usage must land on the EMITTING agent,
    # not the first-installed one. default_agent is the first installer; the ContextVar wins.
    got, sink = _collect()
    handler = _make_handler(sink, default_agent="agent-first")
    ev = _Event("llm_call", "gpt-4o", {"prompt_tokens": 1, "completion_tokens": 1})
    with usage_run("task-a", "agent-a"):
        handler(None, ev)
    with usage_run("task-b", "agent-b"):
        handler(None, ev)
    assert [a for a, _ in got] == ["agent-a", "agent-b"]
    assert [p["task_id"] for _, p in got] == ["task-a", "task-b"]


def test_handler_falls_back_to_default_agent_for_direct_kickoffs() -> None:
    got, sink = _collect()
    handler = _make_handler(sink, default_agent="agent-default")
    # No usage_run context (a direct kickoff outside run_crew_daemon).
    handler(None, _Event("llm_call", "gpt-4o", {"prompt_tokens": 2, "completion_tokens": 2}))
    assert len(got) == 1
    agent, payload = got[0]
    assert agent == "agent-default"
    assert "task_id" not in payload  # no run id when outside usage_run


def test_handler_reports_a_model_call_that_answered_with_a_tool_call() -> None:
    # crewai emits the model call whose answer was a tool call as call_type "tool_call", with the
    # call's usage. Skipping it left every such call out of the ledger (one agent, 2026-12-12..20:
    # 52 calls in the ledger, 133 in the runtime's own count).
    got, sink = _collect()
    handler = _make_handler(sink)
    with usage_run("task-7", "agent-a"):
        handler(None, _Event("tool_call", "openrouter/qwen/qwen4-35b-a3b", {"prompt_tokens": 70000, "completion_tokens": 300, "cost": 0.0014}))
    assert len(got) == 1
    agent, payload = got[0]
    assert agent == "agent-a"
    assert payload["task_id"] == "task-7"
    assert payload["data"] == {
        "model": "qwen/qwen4-35b-a3b", "prompt_tokens": 70000, "completion_tokens": 300,
        "provider": "openrouter", "cost_usd": 0.0014, "run_id": "task-7",
    }


def test_handler_skips_a_tool_result_event_with_no_tokens() -> None:
    # crewai also emits "tool_call" after it ran a function itself; that event is the function's
    # result, carries no usage, and is not a model call.
    got, sink = _collect()
    handler = _make_handler(sink)
    handler(None, _Event("tool_call", "gpt-4o", None))
    handler(None, _Event("tool_call", "gpt-4o", {}))
    handler(None, _Event("tool_call", "gpt-4o", {"prompt_tokens": 0, "completion_tokens": 0}))
    assert got == []


def test_handler_skips_empty_or_missing_model() -> None:
    got, sink = _collect()
    handler = _make_handler(sink)
    handler(None, _Event("llm_call", "", {"prompt_tokens": 1}))
    handler(None, _Event("llm_call", None, None))
    assert got == []


class _Llm:
    """Duck-typed stand-in for the LLM CrewAI passes as the event's source."""

    def __init__(self, base_url: str | None = None, api_base: str | None = None) -> None:
        self.base_url = base_url
        self.api_base = api_base


def test_handler_skips_a_call_the_node_meters_itself() -> None:
    # Codebase analysis 2026-11-03, item A14: a call through the node's /v1/llm route already has
    # the node's own ledger row; a second row from here would count it twice.
    got, sink = _collect()
    handler = _make_handler(sink, default_agent="agent-x")
    usage = {"prompt_tokens": 3, "completion_tokens": 4}
    with usage_run("task-x", "agent-x"):
        handler(_Llm(base_url="http://127.0.0.1:40050/v1/llm"), _Event("llm_call", "aimeat-node-chooses", usage))
        handler(_Llm(base_url="https://node.example/v1/llm/"), _Event("llm_call", "mistralai/mistral-small", usage))
        handler(_Llm(api_base="https://node.example/v1/llm"), _Event("llm_call", "openai/aimeat-node-chooses", usage))
        # The package's placeholder model names only a node_llm() call, whatever the source says.
        handler(None, _Event("llm_call", "openai/aimeat-node-chooses", usage))
    assert got == []


def test_the_placeholder_model_is_the_one_node_llm_sends() -> None:
    from aimeat_crewai.ai import NODE_CHOOSES_MODEL
    from aimeat_crewai.usage_telemetry import _NODE_CHOOSES_MODEL

    assert _NODE_CHOOSES_MODEL == NODE_CHOOSES_MODEL


def test_handler_still_reports_a_call_on_the_crews_own_provider() -> None:
    got, sink = _collect()
    handler = _make_handler(sink, default_agent="agent-x")
    usage = {"prompt_tokens": 3, "completion_tokens": 4}
    with usage_run("task-x", "agent-x"):
        handler(_Llm(base_url="https://openrouter.ai/api/v1"), _Event("llm_call", "openrouter/z-ai/glm-5.2", usage))
        handler(_Llm(), _Event("llm_call", "gpt-4o", usage))
        # A path that only contains the node's route name is not the node's route.
        handler(_Llm(base_url="https://proxy.example/v1/llm/openai"), _Event("llm_call", "gpt-4o", usage))
    assert [p["data"]["model"] for _, p in got] == ["z-ai/glm-5.2", "gpt-4o", "gpt-4o"]


def test_handler_swallows_sender_errors() -> None:
    def boom(_agent, _payload) -> None:
        raise RuntimeError("node down")

    handler = _make_handler(boom)
    # Must not raise -- metering is best-effort and never breaks the crew's LLM call.
    handler(None, _Event("llm_call", "gpt-4o", {"prompt_tokens": 1, "completion_tokens": 1}))
