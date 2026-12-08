"""
Tests for the model default on aimeat_task_complete.

An AIMEAT node records the model an agent reports when it completes a task: a workflow run's log shows
it for the step, and a workspace may require it (the step fails with AGENT_MODEL_REQUIRED without it).
The liaison knows the LLM it runs on, so it fills `model` when the caller left it blank. An explicit
model wins, another tool is untouched, and a node whose tool has no `model` field is called as before.
"""
from __future__ import annotations

from pydantic import BaseModel

from aimeat_crewai.liaison import _install_task_model_default, _llm_model_name


class _CompleteArgs(BaseModel):
    task_id: str
    model: str | None = None


class _OldCompleteArgs(BaseModel):
    task_id: str


class _FakeTool:
    def __init__(self, name: str, schema: type) -> None:
        self.name = name
        self.args_schema = schema


def test_fills_model_when_omitted_or_blank() -> None:
    tool = _FakeTool("aimeat_task_complete", _CompleteArgs)
    _install_task_model_default(tool, "openrouter/gpt-x")
    assert tool.args_schema.model_validate({"task_id": "t1"}).model == "openrouter/gpt-x"
    assert tool.args_schema.model_validate({"task_id": "t1", "model": ""}).model == "openrouter/gpt-x"


def test_explicit_model_wins() -> None:
    tool = _FakeTool("aimeat_task_complete", _CompleteArgs)
    _install_task_model_default(tool, "openrouter/gpt-x")
    assert tool.args_schema.model_validate({"task_id": "t1", "model": "own/model"}).model == "own/model"


def test_other_tool_and_old_node_untouched() -> None:
    other = _FakeTool("aimeat_task_fail", _CompleteArgs)
    _install_task_model_default(other, "m")
    assert other.args_schema is _CompleteArgs
    old = _FakeTool("aimeat_task_complete", _OldCompleteArgs)
    _install_task_model_default(old, "m")
    assert old.args_schema is _OldCompleteArgs


def test_llm_model_name() -> None:
    class _Llm:
        model = "anthropic/claude-x"

    assert _llm_model_name(_Llm()) == "anthropic/claude-x"
    assert _llm_model_name("gpt-4o") == "gpt-4o"
    assert _llm_model_name(None) is None
    assert _llm_model_name(object()) is None
