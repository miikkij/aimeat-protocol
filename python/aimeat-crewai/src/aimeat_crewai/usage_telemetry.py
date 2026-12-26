"""
Per-LLM-call usage telemetry -> AIMEAT ledger (LEDGER / TARGET-016).

CrewAI runs every LLM call through its event bus, emitting one `LLMCallCompletedEvent`
per call (model + token usage), provider-agnostic -- the litellm path AND the native
providers both emit it. This module subscribes once, and for each real LLM call POSTs a
`type="llm_call"` telemetry event to the node over the loopback `aimeat connect serve`
daemon (no bearer token needed -- the daemon holds it). The node records a priced,
append-only usage row (extractUsageFields -> recordUsageEvent) so the owner sees spend at
`/v1/ledger/usage`. Cost = OpenRouter's authoritative `usage.cost` when the caller enabled
usage.include on the request (CrewAI copies it onto the event's usage dict); litellm can't
price many of our models, so we do NOT compute cost here. Absent -> the node prices it from
its own table or records the call unpriced. The model id is normalized (routing prefix ->
data.provider) so one model = one ledger row.

`run_id` (the AIMEAT task) AND `agent_name` (which AIMEAT agent) are both stamped from
ContextVars the daemon sets around each `crew.kickoff()` (see `usage_run`), so each usage
row is attributed to the task that caused it AND the agent that emitted it. The agent
matters because crewfive's prod runtime (fleet host) runs the whole fleet as THREADS in ONE
process sharing one CrewAI event bus and one loopback serve daemon -- a single install-time
agent would collapse everyone's spend onto the first-started agent. The listener installs
once (idempotent), but the per-call agent comes from the ContextVar, and a fleet-aware sender
POSTs each call to the EMITTING agent's telemetry route so the shared serve daemon (which
holds every agent's token) authenticates it as that agent.

The daemon calls `install_usage_telemetry(agent_name, base_url=...)` once at startup and wraps
every kickoff with `usage_run(task_id, agent_name)`.

Everything here is best-effort: metering never blocks a crew (a background thread does the
HTTP) and never raises into crew code (all failures are swallowed). If the installed crewai
lacks the event bus, install is a logged no-op and crews run unchanged.

Mirrors the node contract in aimeat/src/routes/agent-telemetry.ts +
aimeat/src/services/usage-metering.ts (the node schema wins on any mismatch).

Changelog:
  0.16.0 -- New: deterministic per-LLM-call usage telemetry feeding the node ledger
    (LEDGER TARGET-016). Adds install_usage_telemetry() + usage_run() + build_llm_call_payload().
    Requires an AIMEAT node with the ledger ingest (node >= 1.38).
  0.16.1 -- Fix: per-agent attribution under a multi-agent single process (crewfive fleet
    host). Adds a _current_agent_name ContextVar (set by usage_run alongside run_id) and a
    fleet-aware sender that routes each call to the EMITTING agent's telemetry route, so usage
    no longer all lands on the first-installed agent. run_id/task attribution is unchanged.
  0.16.2 -- The event-bus report now carries OpenRouter's authoritative `usage.cost` as
    data.cost_usd (when the caller enables usage.include on the request) instead of leaving
    text-LLM calls unpriced, + model-id normalization (strip a known routing prefix into
    data.provider) so one model = one ledger row. No litellm pricing (it can't price these
    models); no double-count (cost goes into the existing report).
  unreleased -- 2026-11-04 -- codebase analysis 2026-11-03, item A14: a call through the node's
    /v1/llm route (`node_llm()`, or any LLM pointed at that route) sends no telemetry row. The node
    records that call's usage itself, with the model that ran and the key that paid; the package's
    row was a second ledger row, named after the placeholder model and read as the owner's own spend.
    Calls on the crew's own provider are reported as before.
  0.45.2 -- 2026-12-21 -- A model call that answered with tool calls is reported. crewai emits it
    as call_type "tool_call" with the call's usage, and the handler skipped every "tool_call", so the
    ledger missed most calls of an agent that works through tools (one agent, 2026-12-12..20: 52 calls
    in the ledger, 133 in the runtime's own count). The "tool_call" crewai emits after running a
    function itself carries no usage and is still skipped.
  unreleased -- 2026-12-26 -- The rows follow the local serve daemon to a new address, also when the
    crew's first model call comes after the daemon was started again (security review portion 83).
"""
from __future__ import annotations

import contextlib
import queue
import threading
from collections.abc import Callable
from contextvars import ContextVar
from typing import Any

# The AIMEAT task id (-> ledger run_id) for the crew kickoff running on this context.
# Set by usage_run() around each crew.kickoff(); read by the LLM-call handler. Defaults
# to None -- the node accepts an llm_call telemetry event without a run_id (it groups as
# unattributed), so liaison/onboarding LLM calls outside a task still get metered.
_current_run_id: ContextVar[str | None] = ContextVar("aimeat_usage_run_id", default=None)
# Which AIMEAT agent's kickoff is running on this context. Set by usage_run() alongside the
# run id; read per LLM call so a fleet host (many agents, one process, one event bus) attributes
# each call to the emitting agent instead of the first-installed one. None -> the handler falls
# back to the install-time agent (direct kickoffs outside run_crew_daemon).
_current_agent_name: ContextVar[str | None] = ContextVar("aimeat_usage_agent", default=None)


@contextlib.contextmanager
def usage_run(task_id: str | None, agent_name: str | None = None):
    """Bind the AIMEAT task id and (in a fleet host) the emitting agent for the duration of a
    crew.kickoff(), so per-LLM-call usage events are stamped with run_id=task_id and routed to
    that agent. Both reset on exit (safe to nest). `agent_name` is optional: omit it for the
    single-agent case and the handler uses the install-time agent."""
    run_token = _current_run_id.set(task_id)
    agent_token = _current_agent_name.set(agent_name)
    try:
        yield
    finally:
        _current_run_id.reset(run_token)
        _current_agent_name.reset(agent_token)


def _int(v: Any) -> int:
    """Coerce a usage token count to a non-negative int (0 on anything odd)."""
    try:
        n = int(v)
    except (TypeError, ValueError):
        return 0
    return max(n, 0)


# Known LLM ROUTING prefixes (litellm-style). Stripped from the model id so ONE model = ONE
# ledger row and the routing provider lives in data.provider, not baked into the model string.
# Only the OUTERMOST known prefix is stripped, once, so a real vendor/model-family segment
# survives: openrouter/openai/gpt-oss-120b -> (openai/gpt-oss-120b, openrouter).
_ROUTING_PREFIXES = frozenset(
    {"openrouter", "openai", "nvidia", "xai", "anthropic", "azure", "bedrock", "ollama", "local"}
)


def _normalize_model(model: str) -> tuple[str, str | None]:
    """(canonical_model, routing_provider) — strip ONE leading known routing prefix, `prefix:rest`
    or `prefix/rest`. openrouter/openai/gpt-oss-120b -> (openai/gpt-oss-120b, openrouter);
    openai/z-ai/glm-5.2 -> (z-ai/glm-5.2, openai); nvidia:z-ai/glm-5.2 -> (z-ai/glm-5.2, nvidia).
    Bare / vendor-first ids (z-ai/glm-5.2, bytedance-seed/seedream-4.5) pass through unchanged."""
    m = (model or "").strip()
    for sep in (":", "/"):
        head, found, rest = m.partition(sep)
        if found and rest and head.lower() in _ROUTING_PREFIXES:
            return rest, head.lower()
    return m, None


# The node's OpenAI-compatible route. A call to it is metered by the node itself (llm-proxy.ts ->
# settleAiCall -> recordAiUsage -> recordUsageEvent), with the model that ran and the key that paid.
_NODE_LLM_PATH = "/v1/llm"
# ai.NODE_CHOOSES_MODEL, the placeholder node_llm() sends when the crew names no model. A copy, so
# this module keeps importing nothing from the package; tests/test_usage_telemetry.py holds the two equal.
_NODE_CHOOSES_MODEL = "aimeat-node-chooses"


def _node_metered(source: Any, model: str) -> bool:
    """True when the completed call went through the node's /v1/llm route (a `node_llm()` LLM, or
    any LLM a crew pointed at that route), so the node has already written its usage row.

    `source` is the LLM CrewAI emitted the event from: its `base_url` (native providers) or
    `api_base` (LiteLLM) ends with /v1/llm. The placeholder model name is a second signal for an
    emitter that passes no LLM."""
    for attr in ("base_url", "api_base"):
        url = getattr(source, attr, None)
        if isinstance(url, str) and url.rstrip("/").endswith(_NODE_LLM_PATH):
            return True
    return _normalize_model(model)[0] == _NODE_CHOOSES_MODEL


def build_llm_call_payload(model: str, usage: dict[str, Any], run_id: str | None) -> dict[str, Any]:
    """Telemetry POST body for one LLM call. data.model is CANONICAL (routing prefix stripped),
    the routing provider in data.provider, OpenRouter's authoritative data.cost_usd when the caller
    enabled usage.include (else omitted -> node prices / unpriced), and run_id in data + top-level
    task_id (the node falls back to task_id). Shape matches the node's extractUsageFields."""
    pt = _int(usage.get("prompt_tokens"))
    ct = _int(usage.get("completion_tokens"))
    canonical_model, provider = _normalize_model(model)
    data: dict[str, Any] = {"model": canonical_model, "prompt_tokens": pt, "completion_tokens": ct}
    if provider:
        data["provider"] = provider
    # OpenRouter's authoritative per-call cost (present only when the request set usage.include).
    # litellm can't price many of our models, so this response field is the source of truth; when
    # it's absent the node prices from its table or records the call unpriced.
    cost = usage.get("cost")
    if isinstance(cost, (int, float)) and cost >= 0:
        data["cost_usd"] = float(cost)
    if run_id:
        data["run_id"] = run_id
    payload: dict[str, Any] = {"type": "llm_call", "data": data}
    if run_id:
        payload["task_id"] = run_id
    return payload


def _make_handler(
    enqueue: Callable[[str | None, dict[str, Any]], None],
    default_agent: str | None = None,
) -> Callable[[Any, Any], None]:
    """Build the `(source, event)` bus handler that turns a completed LLM call into a queued
    (agent, telemetry-payload) pair. The agent is the per-kickoff ContextVar (the AIMEAT agent
    whose crew emitted the call), falling back to `default_agent` (the install-time agent) for
    direct kickoffs outside run_crew_daemon. NB the event's own agent_role/agent_id are the
    in-crew role, not the AIMEAT agent, so they can't drive attribution -- the ContextVar can.
    Reports a model call whether it answered with text or with tool calls; filters out the
    function-result events (crewai's "tool_call" with no usage), model-less events and calls the node
    meters itself (a `node_llm()` call: the node's own row names the model that ran and who paid);
    never raises."""

    def _on_llm_completed(source: Any, event: Any) -> None:
        try:
            call_type = getattr(event, "call_type", None)
            # Compare by value to stay robust to enum identity / crewai version drift.
            # "llm_call" is a model call that answered with text. "tool_call" is either a model call
            # that answered with tool calls (it carries that call's usage) or, after crewai ran a
            # function itself, the function's result (no usage); only the first is a model call.
            kind = getattr(call_type, "value", call_type)
            usage = getattr(event, "usage", None) or {}
            if kind == "tool_call":
                if not isinstance(usage, dict) or (_int(usage.get("prompt_tokens")) + _int(usage.get("completion_tokens"))) <= 0:
                    return
            elif kind != "llm_call":
                return
            model = (getattr(event, "model", None) or "").strip()
            if not model:
                return  # no model -> the node can't price it; don't record a ledger row
            if _node_metered(source, model):
                return  # the node wrote this call's ledger row itself; a second one counts it twice
            agent_name = _current_agent_name.get() or default_agent
            enqueue(agent_name, build_llm_call_payload(model, usage, _current_run_id.get()))
        except Exception:  # noqa: BLE001, S110 -- a malformed event must never break the crew's own LLM call
            # Best-effort: a malformed event must never break the crew's LLM call.
            pass

    return _on_llm_completed


class _UsageSender:
    """Single background daemon thread draining a bounded queue of (agent, llm_call payload)
    pairs and POSTing each to the EMITTING agent's telemetry route over the shared loopback
    serve daemon. Fleet-aware: a per-agent serve_client cache (keyed by agent name) lets one
    process meter every agent in the fleet to its own ledger. The cache is only touched on this
    one thread, so no lock is needed. Best-effort: full queue drops, POST failures swallowed,
    so metering never slows or breaks a crew."""

    def __init__(self, default_agent: str, base_url: str | None) -> None:
        self._default_agent = default_agent
        # Made now, while the address is true: a client made after the first model call, hours later,
        # would keep the address of a daemon that has been started again since.
        self._first: Any = None
        if base_url:
            from .messaging import serve_client  # local import: keep module crewai-free
            self._first = serve_client(default_agent, base_url=base_url)
        self._q: queue.Queue[tuple[str, dict[str, Any]] | None] = queue.Queue(maxsize=2000)
        self._clients: dict[str, Any] = {}  # agent_name -> ServeClient (sender-thread-only)
        self._thread = threading.Thread(
            target=self._run, name="aimeat-usage-sender", daemon=True
        )
        self._thread.start()

    def enqueue(self, agent_name: str | None, payload: dict[str, Any]) -> None:
        try:
            self._q.put_nowait((agent_name or self._default_agent, payload))
        except queue.Full:
            pass  # drop under backpressure -- telemetry is best-effort

    def _client_for(self, agent_name: str) -> Any:
        client = self._clients.get(agent_name)
        if client is None:
            try:
                from .messaging import serve_client  # local import: keep module crewai-free
                client = serve_client(agent_name, base_url=self._first.address() if self._first else None)
                self._clients[agent_name] = client
            except Exception:  # noqa: BLE001 -- no serve client means no telemetry this call, which is not the crew's problem
                return None
        return client

    def _run(self) -> None:
        while True:
            item = self._q.get()
            if item is None:  # sentinel (unused today; here for a clean shutdown hook)
                return
            agent_name, payload = item
            if not agent_name:
                continue  # no agent to route to -- can't attribute, drop
            client = self._client_for(agent_name)
            if client is None:
                continue
            try:
                client.post(
                    f"/v1/agents/{agent_name}/telemetry",
                    json=payload,
                    timeout=10,
                )
            except Exception:  # noqa: BLE001, S110 -- node down, tunnel revoked or a transient network; drop the row and keep the session, since a later call recovers
                # Node down, tunnel revoked, transient network -- drop and keep the session
                # (a later call recovers). Never surface to the crew.
                pass


# One-time install state (the crewai event bus is a process-wide singleton).
_install_lock = threading.Lock()
_installed = False
_sender: _UsageSender | None = None
_listener: Any = None


def install_usage_telemetry(
    agent_name: str,
    base_url: str | None = None,
    *,
    enqueue: Callable[[str | None, dict[str, Any]], None] | None = None,
) -> bool:
    """Install the per-LLM-call usage -> ledger telemetry hook. Idempotent (safe to call once
    per agent at daemon startup -- the FIRST call installs the single process-wide listener +
    fleet-aware sender; later calls are no-ops, and every agent is still attributed correctly
    because the per-call agent comes from the ContextVar, not this install). Best-effort:
    returns True if active, False (logged no-op) if the installed crewai lacks the event bus.
    `agent_name` becomes the fallback for calls with no ContextVar agent (direct kickoffs).
    Pass `base_url` to reuse the daemon's discovered loopback serve endpoint; pass `enqueue`
    (an `(agent, payload)` sink) to inject a collector for testing."""
    global _installed, _sender, _listener
    with _install_lock:
        if _installed:
            return True
        try:
            from crewai.events.base_event_listener import BaseEventListener
            from crewai.events.types.llm_events import LLMCallCompletedEvent
        except Exception as exc:  # noqa: BLE001 -- the crewai event API is absent or renamed; reported, then degrade
            print(f"[usage-telemetry] disabled (crewai event API unavailable): {exc}")
            return False

        if enqueue is None:
            _sender = _UsageSender(agent_name, base_url)
            enqueue = _sender.enqueue

        handler = _make_handler(enqueue, default_agent=agent_name)

        class _UsageListener(BaseEventListener):
            def setup_listeners(self, crewai_event_bus: Any) -> None:
                crewai_event_bus.on(LLMCallCompletedEvent)(handler)

        try:
            _listener = _UsageListener()  # __init__ registers on the bus
        except Exception as exc:  # noqa: BLE001 -- listener registration failed; reported, then degrade
            print(f"[usage-telemetry] disabled (listener registration failed): {exc}")
            return False

        _installed = True
        print(
            f"[usage-telemetry] active (per-LLM-call -> ledger; fleet-aware, "
            f"fallback agent {agent_name})"
        )
        return True
