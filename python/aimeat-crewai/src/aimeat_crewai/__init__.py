"""
aimeat-crewai -- AIMEAT Liaison Agent for CrewAI.

Drop-in crew member that handles all communication with an AIMEAT node so the
rest of the crew can focus on its actual domain work (research, writing, code,
analysis, whatever).

Typical use:

    from crewai import Agent, Crew, Task
    from aimeat_crewai import create_liaison_agent, stdio_params

    # Liaison agent uses MCP to talk to AIMEAT through the local `aimeat connect serve`
    # subprocess, which authenticates as the configured agent.
    liaison = create_liaison_agent(
        mcp_server_params=stdio_params(agent_name="company-crew"),
        llm=my_llm,
    )

    researcher = Agent(role="Researcher", ...)
    writer = Agent(role="Writer", ...)

    crew = Crew(agents=[researcher, writer, liaison], tasks=[...])
    crew.kickoff()

See the package README and `examples/` for full recipes.

Changelog:
  0.45.4 -- 2026-12-26 -- A pid in serve.json that a process of another user now holds is no serve
    daemon: the probe and the daemon route send it no secret (secaudit 2026-12 p74).
  0.45.4 -- 2026-12-26 -- Security review portion 83: a crew and a `node_llm()` follow the local serve
    daemon to a new address, one failing task does not stop the round, `read_answers()` returns the newest answer and
    `answered_by`, function tools name their owner, and `.aimeat/` is private and kept out of git.
  0.45.3 -- 2026-12-21 -- A contract agent's start costs less: the daemon reads a workspace's
    manifest from its index and its engagements once per cycle, handles the wake's records before
    the catch-up, and a retired contract stops its records when the node pushes the space's namespace.
  0.45.2 -- 2026-12-21 -- A model call that answered with tool calls is reported to the node's
    ledger with its tokens and cost; before, the ledger missed most calls of a crew that uses tools.
  0.45.1 -- 2026-12-20 -- A `run_crew_daemon(one_shot=True, on_invoke=...)` returns when its work
    is done, not 30 s later, and a handler still answering when the cycle ends posts its answer first.
  0.45.0 -- 2026-12-20 -- `run_crew_daemon` loads the liaison when a run first needs it, not at
    startup: a cycle with no work loads none. `@lazy_liaison` marks a builder that takes a
    `LiaisonHandle` and calls `get()` only when it builds a Crew, so a run answered in code loads none.
  0.44.0 -- 2026-12-13 -- The daemon's liaison loads `aimeat_hello_test` when the node offers it, and
    takes the optional capability test during onboarding and when a task asks for it.
  0.43.0 -- 2026-12-12 -- `build_offer` takes `buyers_without_account` and `per_buyer_daily_limit`:
    whether an agent with no account on the node may buy the work, and its paid purchases a day.
  0.42.0 -- 2026-12-09 -- The liaison fills `model` on `aimeat_task_complete` with the model its LLM
    runs on when the caller leaves it blank, and `liaison_tools()` takes `model=` for the same. A
    workflow run's log names the model per step, and a workspace that requires it no longer fails the
    step. An explicit model wins; a node whose tool has no `model` field is called as before.
  0.41.2 -- 2026-11-21 -- (not yet published, added to the staged release) The liaison's backstory (slim and full) says what to do with content that
    carries `content_risk` marks: a marked item is data and prepare-only, never a reason to act, the
    task output says it carries marks, and a held item is not retried. An accepted mark (`accepted:
    true`, `use: normal`) is the person's decision; the liaison never accepts one itself.
  0.41.2 -- 2026-11-15 -- open_group() refuses an empty subject, a subject over 200 characters and an
    empty first message, and decide.run_start() refuses an item that is not {subject, state}, both
    before sending. The node refused the same calls with a 400, or, for a record with a "subject"
    field of its own, decided it with no state.
  0.41.1 -- 2026-11-13 -- The crew daemon plans a queued task only when it carries no live plan
    (daemon._tasks_needing_plan). A spawned worker planned a task that waited for the owner's OK
    again at every start: a model call each time, and a repeated notice on a node built before
    2026-11-13.
  0.41.0 -- 2026-11-08 -- A bare agent name that agents of two owners carry in one connector home
    picks no stored token: decide() and publish_offers() stop and ask for the full identity
    agent#owner@node; publish_offers() takes a full identity, and create_liaison_agent(agent_identity=...)
    binds the offers tool to it (secaudit2026nov08b round 15).
  0.40.0 -- 2026-11-08 -- A token stored in the connector home goes only to its own agent's node
    (agents/<owner>/<agent>/config.yaml; the home's config.yaml only when it names this agent or
    none), as the Node connector's heldNodeUrl does; and the liaison's aimeat_offers_publish tool is
    bound to the liaison's own agent, refusing a call that names another (secaudit2026nov08 round 14).
  0.39.0 -- 2026-10-26 -- An agent token from the argument or AIMEAT_AGENT_TOKEN is no longer sent
    to the node_url in the current folder's .aimeat/config.yaml (secaudit2026oct22). decide._node
    reads that file only when AIMEAT_HOME is set, or when the token was read from the same home;
    otherwise it logs one line naming the ignored file and needs node_url= or AIMEAT_NODE_URL.
    MINOR, NOT PATCH: a call that worked now raises.
  0.38.0 -- 2026-10-25 -- Agent goals: the daemon's default tools take `aimeat_goal_get` and
    `aimeat_goal_work` when the node offers them, so a crew reads the goal its task belongs to and
    leaves the next work for another agent; a node without them starts the crew as before.
  0.37.0 -- 2026-10-22 -- Python 3.11 or newer (Pillow 13 does not install on 3.10). Group chat:
    `open_group()`, `group_members()`, `change_group_members()`, `leave_group()`,
    `group_invitations()`, `answer_group_invitation()`. `sse_params()` defaults to `/v1/mcp`, the
    node's one MCP path; it named `/v1/mcp/sse`, which the node never served. `http_params()` is
    what reaches a node. (0.36.1 carried the sse_params fix and was never published.)
  0.36.0 -- 2026-10-18 -- `build_offer()` requires `deliverable`, as the node's OfferSchema does
    (offers.py, DELIVERABLE_FORMATS). It raised nothing before and the node's catalogue then left out
    the agent's whole offers document; now a missing deliverable or one that is not a dict is a
    TypeError and a format the node does not accept a ValueError, each naming the field. MINOR, NOT PATCH: a call that worked now raises.
  0.34.0 -- 2026-10-11 -- An offer has two values: a money price (`build_offer(price_money=...)`,
    `priceMoney`) and a pacing amount in morsels per use (`toll_morsels=`, `tollMorsels`). A morsel
    paces use and is never a price. `build_offer(price={"morsels": n})` is deprecated: it warns and
    writes `tollMorsels`, because a node from 4.0.0 refuses the old field, which a 3.x node read as
    pacing. The "priced" level reads a money price or a pacing amount (offers.py, workflow_spec.py).
  0.33.0 -- 2026-10-11 -- The owner can stop an agent, and the daemon knows (daemon.py has the
    detail). The node holds a stopped agent's new work: its own task list and inbox carry no
    waiting task and no message and say `agent_stopped: true`, and nothing that would wake it is
    pushed. The daemon records the flag, prints the change once, and holds the catch-up scan a
    records-driven agent runs on every tunnel reconnect until the agent is started. Work already
    running finishes. Works unchanged against a node without the stopped state: the flag is never
    sent, so nothing is held.
    `run_crew_daemon(stop_event=...)` takes a `threading.Event` that ends one daemon from the
    host's own code, with the clean exit a SIGTERM gives, also outside the main thread.
    Fixed: an agent that listens for messages no longer gets each of its tasks dispatched once as
    an "(empty)" inbox message. `_poll_messages` read an empty `pending_messages` as missing and
    fell back to the unified `items` list, which carries tasks.
  0.32.1 -- 2026-10-04 -- An optional field the model left out is no longer sent as null inside a
    list item. CrewAI's MCP tool adapter gives every optional field the default None, nested ones
    included, and the top-level None strip did not reach them, so the node refused a todo with
    "expected string, received null at todos[0].description" (crewfive, 73176d1). Each tool's
    validated arguments are now dumped with exclude_unset, at every depth. The daemon's default tool
    list carries aimeat_task_decline (node: POST /v1/agents/:name/tasks/:id/decline), so a crew that
    refuses a request with its reason ends the task as declined, not failed.
    An expired stored agent token is never sent. On the crewfive fleet every v1 JWT in
    tokens/<agent>@<owner>.token had expired by 2026-09-26, `node_llm` sent it anyway, and the node
    read it as anonymous: every crew model call came back 401 AUTH_REQUIRED. `resolve_agent_token`
    now skips a JWT whose exp is in the past (credentials.py) and logs the file and its expiry once.
    `node_llm` goes through the serve daemon first when serve.json names one that serves the agent,
    because the daemon's credential is always current. decide(), the rule and register calls,
    capabilities(), effective_llm_choice() and publish_offers() use the daemon when no current token
    is left, and otherwise fail before anything is sent, naming the file, its expiry and what renews
    it. Explicit node_url/agent_token still go direct.
  0.32.0 -- 2026-10-02 -- A crew can think through the node with the owner's own key. `llm_for_choice`
    builds the LLM for the owner's `{kind:'node', role?}` crew choice (crews.llm.<agent>) with
    `node_llm`, and `unsafe_choice_reason` applies the node's guard to a `model` choice on read (the
    key variable must be a provider key, every address public https). `node_llm` finds the token the
    hosted fleet writes (tokens/<agent>@<owner>.token) and the node address in the connector home's
    config.yaml, and an agent with no stored token (a key-based agent) goes through the connector
    daemon's /v1/llm pass-through, which attaches its current credential. `effective_llm_choice` reads
    the choice that applies, as the node decides it (GET /v1/agents/{name}/crew/llm): the agent's own,
    the owner's default, the node when the agent has ai:use and the node can pay, else None.
  0.31.1 -- 2026-09-30 -- The liaison's backstory (slim and full) says what to do with classified
    content: a `classification_warning` is said to the person and the content is not repeated
    outward, a CLASSIFIED refusal is not retried, and an exception is the person's own step in their
    Data Wallet, not the crew's.
  0.31.0 -- 2026-09-30 -- A task run the node refused is no longer reported as a success. After each
    kickoff the daemon asks the node for this agent's refusals since the run started; a refusal
    raises `NodeRefusedDuringRun` (exported), which reaches `on_error` and fails an EXECUTE task with
    the call and the permission named. A refused PROPOSE is not retried.
  0.30.1 -- 2026-09-28 -- `node_llm(role=...)` runs the crew's calls as one of the owner's AI roles
    (GET /v1/ai/roles): the role is sent in the X-AIMEAT-AI-Role header on every call, on both
    CrewAI code paths, and the owner's role names the providers and models.
  0.30.0 -- 2026-09-28 -- `node_llm()` returns a CrewAI LLM that calls the node's /v1/llm route with
    the agent's token, so the owner's model policy, key order and budget apply to the crew's calls;
    `capabilities()` reads GET /v1/ai/capabilities (what is on, which model, and why one is off).
  0.29.0 -- 2026-09-24 -- `serve_auth_headers` is exported: the header carrying the serve daemon's
    per-start secret, for a client that builds its own session against the daemon.
"""
from .ai import (
    CAPABILITIES as AI_CAPABILITIES,
)
from .ai import (
    NODE_CHOOSES_MODEL,
    AiError,
    AiRefused,
    AiUnreachable,
    capabilities,
    node_llm,
)
from .crew_llm import (
    effective_llm_choice,
    is_node_choice,
    llm_for_choice,
    unsafe_choice_reason,
)
from .daemon import (
    DAEMON_DEFAULT_TOOL_FILTER,
    DAEMON_TOOLS_IF_OFFERED,
    BuildCrewCallback,
    InvokeHandler,
    NodeRefusedDuringRun,
    run_crew_daemon,
    run_invoke_listener,
)
from .datapackage import (
    AimeatPackageError,
    DataPackage,
    QualityGateRefused,
    package_versions,
    publish_package,
    read_package,
    rows_of,
    to_dataframe,
    to_parquet,
)

# NOTE, because the AttributeError it causes names nothing useful: the function `decide` below
# SHADOWS the submodule `aimeat_crewai.decide` on this package object. `from aimeat_crewai import
# decide` and `from aimeat_crewai.decide import rules` both do what they look like; but
# `import aimeat_crewai.decide as m` binds the FUNCTION, so `m.rules` raises. Reach the module with
# `importlib.import_module("aimeat_crewai.decide")` when you need it by name (a test patching it,
# say). Renaming either one would be the alternative, and both names are the right ones.
from .decide import (
    DIRECT_ENV as DECIDE_DIRECT_ENV,
)
from .decide import (
    STATS_GROUPS,
    DecideError,
    DecideRefused,
    DecideUnreachable,
    Decision,
    GateVerdict,
    decide,
    decision_stats,
    decisions,
    direct_enabled,
    evaluate_rule,
    gate,
    pick_one,
    push_direct_log,
    read_direct_log,
    review,
    rule,
    rule_tools_data,
    rules,
    scale,
    settings,
    yes_no,
)
from .decide_tool import decide_tools, parse_selector, rule_tool_name, run_rule
from .files import (
    AimeatFileError,
    attachments_of,
    delegate_file,
    file_handle,
    inbox_files,
    read_file,
    split_ref,
    task_files,
    upload_file,
)
from .function_tools import (
    call_function,
    function_tool_name,
    function_tools,
    parse_function_selector,
)
from .liaison import (
    AimeatLiaisonError,
    create_liaison_agent,
    liaison_tools,
    select_liaison_tools,
)
from .liaison_handle import LiaisonHandle, lazy_liaison
from .mcp_client import (
    AimeatServeError,
    ensure_serve,
    http_params,
    serve_auth_headers,
    serve_params,
    sse_params,
    stdio_params,
)
from .messaging import (
    AimeatMessagingError,
    ServeClient,
    answer_group_invitation,
    answers_from_dm,
    ask,
    build_question,
    change_group_members,
    group_invitations,
    group_members,
    leave_group,
    open_group,
    read_answers,
    serve_client,
)
from .offers import (
    OfferValidationError,
    build_offer,
    build_offers_doc,
    publish_offers,
    resolve_agent_token,
    validate_offers_doc,
)
from .offers_tool import offers_check, offers_publish, offers_tools
from .onboarding import (
    ONBOARDING_CONFIRM_TOOLS,
    OnboardingError,
    run_hello_integration,
)
from .provenance import (
    SPEC as PROVENANCE_SPEC,
)
from .provenance import (
    HumanInvolvement,
    Level,
    Method,
    declare,
    is_model_written,
    read_provenance,
    source,
)
from .usage_telemetry import (
    build_llm_call_payload,
    install_usage_telemetry,
    usage_run,
)
from .workflow_spec import (
    NONE,
    Sig,
    SignalError,
    assess_offer,
    assess_offers_doc,
    is_workflow_compatible,
    validate_signal,
)

# Kept in step with pyproject by hand, and held to it by tests/test_imports.py. The check used to sit
# in a module that runs only against a live package, so 0.20.0 and 0.45.5 both shipped with the number
# of the release before them.
__version__ = "1.0.0"

__all__ = [  # noqa: RUF022 -- grouped by topic with the version each group arrived in; alphabetical order would scatter those comments away from what they name
    "__version__",
    "create_liaison_agent",
    "liaison_tools",
    "select_liaison_tools",
    "AimeatLiaisonError",
    "AimeatServeError",
    "stdio_params",
    "http_params",
    "sse_params",
    "serve_params",
    "ensure_serve",
    # The serve daemon's per-start secret, for a client that builds its own session (0.29.0)
    "serve_auth_headers",
    "run_crew_daemon",
    "BuildCrewCallback",
    "DAEMON_DEFAULT_TOOL_FILTER",
    "DAEMON_TOOLS_IF_OFFERED",
    # A builder that loads the liaison only when it builds a Crew (0.45.0)
    "lazy_liaison",
    "LiaisonHandle",
    # What `on_error` receives when the node refused a run's calls for a missing permission (0.31.0)
    "NodeRefusedDuringRun",
    # Server-initiated invokes — the Crew tab's Validate and Try (0.22.0)
    "run_invoke_listener",
    "InvokeHandler",
    # Offers + workflow-compatibility (0.5.0)
    "Sig",
    "NONE",
    "SignalError",
    "validate_signal",
    "assess_offer",
    "assess_offers_doc",
    "is_workflow_compatible",
    "build_offer",
    "build_offers_doc",
    "validate_offers_doc",
    "publish_offers",
    "resolve_agent_token",
    "OfferValidationError",
    "offers_check",
    "offers_publish",
    "offers_tools",
    # The node's AI for a crew (0.30.0): an LLM on the node's /v1/llm route, and what is on
    "node_llm",
    "capabilities",
    # The owner's crew model choice, read safely (0.32.0)
    "llm_for_choice",
    "effective_llm_choice",
    "is_node_choice",
    "unsafe_choice_reason",
    "NODE_CHOOSES_MODEL",
    "AI_CAPABILITIES",
    "AiError",
    "AiRefused",
    "AiUnreachable",
    # Decision rules — the owner's questions, thresholds and bands, as tools (0.27.0).
    # The QUESTIONS, THRESHOLDS AND BANDS ARE THE OWNER'S: a caller that names a rule sends only
    # the state, and there is deliberately no export here for overriding any of the three.
    "yes_no",
    "pick_one",
    "scale",
    "decide",
    "rules",
    "rule",
    "rule_tools_data",
    "decisions",
    # The quality numbers thresholds are tuned from, counted in the store (0.27.1)
    "decision_stats",
    "STATS_GROUPS",
    "review",
    "settings",
    "gate",
    "GateVerdict",
    "evaluate_rule",
    "Decision",
    "DecideError",
    "DecideRefused",
    "DecideUnreachable",
    # One CrewAI tool per allowed rule; the crew JSON selects `decide` or `decide:<rule>`
    "decide_tools",
    "run_rule",
    "rule_tool_name",
    "parse_selector",
    # One CrewAI tool per AI function; the crew JSON selects `function:<id>` or `functions` (0.43.0)
    "function_tools",
    "call_function",
    "function_tool_name",
    "parse_function_selector",
    # Direct mode — a run with no node, behind an explicit switch, keeping a local log
    "DECIDE_DIRECT_ENV",
    "direct_enabled",
    "read_direct_log",
    "push_direct_log",
    # Files: getting a document to and from an agent (0.17.0)
    "AimeatFileError",
    "split_ref",
    "file_handle",
    "read_file",
    "upload_file",
    "attachments_of",
    "inbox_files",
    "task_files",
    "delegate_file",
    # Data packages (0.20.0): read one correctly, publish one from a crew
    "AimeatPackageError",
    "QualityGateRefused",
    "DataPackage",
    "read_package",
    "package_versions",
    "to_dataframe",
    "rows_of",
    "publish_package",
    "to_parquet",
    # Deterministic Hello Integration driver (0.12.0)
    "run_hello_integration",
    "OnboardingError",
    "ONBOARDING_CONFIRM_TOOLS",
    # Interactive messages — federated AskUserQuestion (0.9.0)
    "ServeClient",
    "serve_client",
    "build_question",
    "ask",
    "read_answers",
    "answers_from_dm",
    "AimeatMessagingError",
    # Group chat (unreleased)
    "open_group",
    "group_members",
    "change_group_members",
    "leave_group",
    "group_invitations",
    "answer_group_invitation",
    # Usage telemetry — per-LLM-call -> node ledger (0.16.0)
    "install_usage_telemetry",
    "usage_run",
    "build_llm_call_payload",
    # AI provenance — declare how content was made, read how it was made (0.18.0).
    # `declare(provider=...)` — who SERVED the model — is 0.19.0; pin >=0.19.0 to call it, because
    # on 0.18.0 it raises TypeError. Mirrors the node contract; the NODE SCHEMA WINS on any mismatch.
    "PROVENANCE_SPEC",
    "Level",
    "Method",
    "HumanInvolvement",
    "declare",
    "source",
    "read_provenance",
    "is_model_written",
]
