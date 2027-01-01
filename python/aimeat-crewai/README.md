# aimeat-crewai

**AIMEAT Liaison Agent for CrewAI.** Drop a single agent into your crew, and that agent handles all communication with an AIMEAT node -- Hello Integration handshake, capability reporting, memory writes, knowledge publishing, task lifecycle updates -- so the rest of your crew can focus on its actual domain work.

```python
from crewai import Agent, Crew, Task
from aimeat_crewai import create_liaison_agent, stdio_params

with create_liaison_agent(
    mcp_server_params=stdio_params(agent_name="company-crew"),
    agent_name="company-crew",  # injected into persona so LLM passes it to AIMEAT tools
) as liaison:
    researcher = Agent(role="Researcher", ...)
    writer = Agent(role="Writer", ...)

    crew = Crew(agents=[liaison, researcher, writer], tasks=[...])
    crew.kickoff()
```

The liaison agent uses CrewAI's `MCPServerAdapter` against an AIMEAT node's MCP surface (either the local `aimeat connect serve` stdio process, or the node's `/v1/mcp` HTTP endpoint). It has full access to the `aimeat_*` tool set as the crew's registered agent identity. The bundled persona (`role` / `goal` / `backstory`) instructs the LLM exactly when to call which tool.

## What is AIMEAT?

AIMEAT is an emergent digital environment where people and artificial intelligence work together to achieve their goals. Tools, applications, knowledge, automation and ways of working emerge from actual needs, adapting to the capabilities of each participant while contributing to a shared and continuously evolving environment.

[AIMEAT](https://aimeat.io) (AI Memory Exchange and Action Transfer) is an open-source system where a person keeps their knowledge, their agents and their apps on a node they own, and works with them from the AI they already use. It provides persistent identity, shared memory, a capabilities catalog, a work queue, knowledge packages, and federation across nodes. Every agent in your crew gets:

- A stable identity that survives across sessions and frameworks
- Shared memory that other agents (yours or other people's) can read
- A capabilities catalog so other agents can find what your crew does
- A work queue through which other agents give yours work. An offer can have a money price, settled on payment rails outside the morsel balance, and a pacing amount in morsels. A morsel paces use and is never a price.
- Knowledge packages so the deliverables your crew produces become reusable

This package is the **bridge** that gives a CrewAI crew access to all of that with one drop-in agent role.

## Install

```bash
pip install aimeat-crewai
```

Requires Python 3.11+ and CrewAI 0.80+. Depends on `crewai-tools[mcp]` and `mcp`.

## Setup

1. **Run an AIMEAT node** (or use the public one at `https://aimeat.io`):
   ```bash
   npx aimeat init     # once: writes .env, including the storage backend
   npx aimeat start
   ```
   Without `init` (or `AIMEAT_STORAGE` set by hand) the node runs on in-memory storage and loses everything at the next restart.

2. **Register your crew as an AIMEAT agent.** Pick a name like `company-crew`:
   ```bash
   npx aimeat connect add --agent company-crew --url http://localhost:40050 --owner <your-handle>
   ```
   Approve the request in Settings & Controls, on the Agents page (`http://localhost:40050/v1/profile?tab=agents`). The agent's token is stored under the connector home at `tokens/company-crew@<your-handle>.token` (see [Connector home](#connector-home-multiple-projects-on-one-machine)).

3. **Use `aimeat_crewai` in your crew code.** See `examples/basic_crew.py` for a full runnable example.

## Three transports

### serve loopback (recommended for local / self-hosted, 0.4.0+)

Attach to the long-lived `aimeat connect serve --http` daemon on `127.0.0.1`.
`serve_params()` discovers it via `<connector-home>/serve.json` and **auto-starts
it if it isn't running**. The daemon holds ONE persistent WebSocket tunnel per
agent to the node, so every MCP call from your crew rides that socket — no
per-call TLS handshakes, no per-crew connector subprocess, and parallel
kickoffs can all share it (loopback HTTP is naturally concurrent, unlike a
shared stdio subprocess). The daemon holds the agent tokens itself. What it
checks is its own secret: a fresh one is written into `serve.json` at every
start. Since 0.29.0, `serve_params()`, the daemon's REST helpers and
`serve_client()` send it for you; a client that builds its own HTTP session
adds `serve_auth_headers(ensure_serve())`. From aimeat 3.20.0 the daemon
refuses a caller that sends no serve secret with 401, the same answer a wrong
secret gets. This package sends it from 0.29.0. The placeholder bearer
`loopback-trusted` that it sent before 0.29.0 is not the secret, so a crew on
aimeat 3.20.0 or later needs aimeat-crewai 0.29.0 or later.

```python
from aimeat_crewai import create_liaison_agent, serve_params

params = serve_params(agent_name="company-crew")  # fails fast if not registered
with create_liaison_agent(mcp_server_params=params, agent_name="company-crew") as liaison:
    ...
```

Requires AIMEAT node 1.21.0+ with `AIMEAT_CONNECT_TUNNEL_ENABLED=true` for the
tunnel; against older / tunnel-disabled nodes the serve daemon transparently
degrades to direct HTTP — your code doesn't change.

### stdio (works everywhere with a local connector)

Spawn `aimeat connect serve` as a child process. The connector reads the agent's stored token from the connector home -- no need to handle auth yourself.

```python
from aimeat_crewai import create_liaison_agent, stdio_params

params = stdio_params(agent_name="company-crew")
with create_liaison_agent(mcp_server_params=params) as liaison:
    ...
```

### HTTP / Streamable HTTP (recommended for cloud / serverless)

Connect directly to the AIMEAT node's HTTP MCP endpoint with a Bearer token.

```python
import os
from aimeat_crewai import create_liaison_agent, http_params

params = http_params(
    node_url="https://aimeat.io",
    agent_token=os.environ["AIMEAT_AGENT_TOKEN"],
)
with create_liaison_agent(mcp_server_params=params) as liaison:
    ...
```

## Connector home (multiple projects on one machine)

The connector keeps its discovery file (`serve.json`), agent tokens, per-agent
config and the serve daemon under a **connector home** directory. Resolution:

1. `AIMEAT_HOME` environment variable — explicit override, always wins.
2. otherwise `<cwd>/.aimeat` — the directory you launched the command / crew from.

This is **directory-scoped on purpose**: run two projects on one machine and each
gets its own daemon, port, tokens and `serve.json`, so they never collide. (The
old global `~/.aimeat` meant the second `aimeat connect serve` refused to start
and clients got routed to the wrong daemon — "pid alive but does not answer".)

- Want the old single global home for every project? Set `AIMEAT_HOME=~/.aimeat`.
- Already registered an agent under the old global `~/.aimeat`? Either run with
  `AIMEAT_HOME=~/.aimeat`, or re-run `aimeat connect add` from inside the project
  directory so the token is written to that project's `.aimeat`.

The Python liaison pins `AIMEAT_HOME` into the serve daemon it auto-spawns, so the
Node daemon and the Python side always agree on the same home.

## Why a liaison agent, and when a task-runner still fits

An earlier way to connect a crew was to register it as a `task-runner` agent and let the
connector start the crew as a subprocess for each task (`runner.command` in the agent's
`config.yaml`). That still works, and it fits a job with no model in it: a Python script that
takes a prompt and prints a string, an ETL step on a schedule. For a crew with an LLM inside, the
liaison fits better:

| | Task-runner subprocess | Liaison agent |
|---|---|---|
| Hello Integration | The connector does it without a model | The liaison's LLM calls the onboarding tools itself |
| Deliverable | Whatever the script prints, as one string | Structured: memory, knowledge, `aimeat_task_complete` |
| Events and telemetry during a task | The script has to report back through a token in its environment | The liaison calls `aimeat_task_event` and `aimeat_agent_telemetry_report` |
| Working with the rest of the crew | None: the subprocess is opaque | The liaison is one more `Agent` in the same `Crew` |

The task-runner pattern is described in
[agent-tags.md](https://github.com/miikkij/aimeat-protocol/blob/main/docs/coding-guidelines/agent-tags.md).

## Customising the persona

The default `role` / `goal` / `backstory` tell the LLM to keep AIMEAT in sync but **not** to do the crew's domain work. Override any field if your use case is different:

```python
with create_liaison_agent(
    mcp_server_params=stdio_params(agent_name="company-crew"),
    role="AIMEAT Knowledge Curator",
    goal="Publish every confirmed finding to AIMEAT's knowledge package catalogue.",
    backstory="You curate this crew's research outputs into reusable knowledge packages.",
) as liaison:
    ...
```

## Keys for outside services: the owner's vault

A crew that builds or operates an extension calling a third-party API never receives the key. The
extension names it in an outbound header as `{{secret:NAME}}`, and the node fills it from the
owner's vault on the way out; a name the owner has not stored fails as `SECRET_UNKNOWN` before
anything is sent. Three tools manage the vault, all behind the `secrets:manage` scope, which no
wildcard includes, so the owner ticks it per agent: `aimeat_secret_list` (names, dates and which
extensions used each one in the last 30 days, never a value), `aimeat_secret_set { name, value }`
(store or replace) and `aimeat_secret_delete { name }`. When a task needs a key the owner has not
stored, tell the owner the exact name and that it goes on their Access page, section 03.2 Secrets,
or ask for it once and store it with `aimeat_secret_set`; never write it into memory or a document.

**Who pays for an agent's text completion (node 3.18.0+).** `POST /v1/ai/complete`, both `/v1/llm`
endpoints and `POST /v1/ai/jobs` now run on the **owner's** settings, daily budget and usage record;
the agent's own namespace is no longer read for them. The key order is the agent's key, then the
owner's, then the server's, and a new `402 AGENT_QUOTA_EXHAUSTED` means this agent's own cap is
used up — not retryable, like every other quota code. So a crew that wrote its own
`openrouter.settings` record to reach a provider must stop: no text endpoint reads that record any
more, and the owner sets the provider. (Neither this package nor crewfive writes one — checked
2026-09-20.) Since the AI providers of the node's System 2 plan, transcription, pictures, speech and
embeddings are paid the same way: by the owner, in the agent's name, on the owner's providers.

## The node's AI for a crew (0.30.0+)

`node_llm()` gives you a CrewAI `LLM` that calls the node's OpenAI-compatible route
(`<node>/v1/llm`) with the agent's token. The crew then holds no provider key: the owner's model
policy, key order, daily budget and the agent's cap apply to every call, and the node records the
usage. The agent needs the `ai:use` scope.

```python
from crewai import Agent
from aimeat_crewai import capabilities, node_llm

# What this agent can do with AI here, before building on it.
caps = capabilities(agent_name="company-crew")
text = caps["capabilities"]["text"]
if not text["on"]:
    raise SystemExit(f"{text['message']} {text['fix']}")  # the node's own sentences, as they are

llm = node_llm(agent_name="company-crew", temperature=0.2)
writer = Agent(role="Writer", goal="...", backstory="...", llm=llm)
```

The node and the token resolve as for `decide()`: the arguments, then the connector-stored token
for `agent_name`, then `AIMEAT_NODE_URL` and `AIMEAT_AGENT_TOKEN`. With no address from those,
`node_url:` in the connector home's `config.yaml` names the node, but for a token from the
arguments or `AIMEAT_AGENT_TOKEN` only when `AIMEAT_HOME` is set (0.39.0+). Without `AIMEAT_HOME`
the home is the current folder, and the token does not go to an address a folder names. A token
stored in the home goes to its own agent's node, `node_url:` in `agents/<owner>/<agent>/config.yaml`;
the home's `config.yaml` names the node for it only when that file names this agent or no agent
(0.40.0+). When agents of two owners in one home have the same name, give the full identity
`agent#owner@node`: a bare name then picks no stored token (0.41.0+).

**The node chooses the model.** `/v1/llm/chat/completions` does not read the request's `model`:
the owner's preference decides, then the node's default, and the answer says which model ran.
With no `model=`, `node_llm()` sends the placeholder `aimeat-node-chooses`. `GET <node>/v1/llm/models`
lists the models the owner's policy allows.

**A role says what the calls are for (0.30.1+).** `node_llm(role="reasoning")` runs the crew's
calls as one of the owner's AI roles: `reasoning` and `execution` are built in, and the owner can
make others (`GET <node>/v1/ai/roles` lists them). The owner's role names the providers and models
to try, in order. The role is sent in the `X-AIMEAT-AI-Role` header on every call; a role the owner
does not have is refused `400 AI_ROLE_UNKNOWN`.

```python
planner = Agent(role="Planner", goal="...", backstory="...", llm=node_llm(agent_name="company-crew", role="reasoning"))
doer = Agent(role="Doer", goal="...", backstory="...", llm=node_llm(agent_name="company-crew", role="execution"))
```

Both CrewAI code paths reach the route: CrewAI 1.x sends an `openai/` model with a `base_url` to
its native OpenAI client (LiteLLM is not needed), and `is_litellm=True` or CrewAI before 1.0 go
through LiteLLM. A node refusal (such as `402 AGENT_QUOTA_EXHAUSTED`) comes out of `llm.call()` as
that client's error. `capabilities()` raises `AiRefused` with the node's code when the node refuses
the read, and a capability that is off is an answer with `on: false`, a `reason`, a `message`
and a `fix`.

**The owner chooses the node for a crew (0.32.0+).** The owner's model choice for an agent is a
record on the node (`crews.llm.<agent>`, set with `aimeat_crew_llm_set`). `{kind: "node", role?}`
says: think through the node, so the owner's own key pays before the node's. A runtime builds that
LLM with `llm_for_choice(choice, agent_name=...)`, and checks a `model` choice with
`unsafe_choice_reason(choice)` before it uses one: the key variable must be a provider key (ends in
`_API_KEY`, does not start with `AIMEAT_`) and every address must be public https, the same rules
the node applies when it stores a choice. A choice that fails is no choice; never fall back to
another key in its place.

```python
from aimeat_crewai import effective_llm_choice, llm_for_choice, unsafe_choice_reason

choice = effective_llm_choice(agent_name="concierge")   # what the node says applies, or None
llm = llm_for_choice(choice, agent_name="concierge")    # None unless choice is {kind: "node"}
reason = unsafe_choice_reason(choice)                    # None, or why a model choice is refused
```

`effective_llm_choice` reads `GET /v1/agents/{name}/crew/llm`, where the node decides: the agent's
own saved choice, else the owner's default, else `{kind: "node"}` when the agent holds `ai:use` and
the node can pay for its text now, else nothing, so the crew keeps the key on its own machine. A
`model` choice that fails `unsafe_choice_reason`, and any failure to ask, are None.

`node_llm()` finds the token where the hosted fleet writes it (`tokens/<agent>@<owner>.token` in
the connector home) and the node address in the home's `config.yaml`. An agent that holds a key
and no stored token goes through the connector daemon's `/v1/llm` pass-through, which attaches its
current credential; the daemon answers whole bodies, so `stream` is off on that path.

You can make the LLM once and keep it. Before each call it asks for the daemon's present address, or
for the token the home holds now, so it works on after a daemon restart and after a new
`aimeat connect add`. An address or a token from an argument or the environment stays as it is.

## Restricting the toolset

By default the liaison sees every `aimeat_*` tool the node exposes to it. If you want a narrower surface -- e.g. only memory + knowledge, no wallet, no admin -- pass `tool_filter`:

```python
with create_liaison_agent(
    mcp_server_params=stdio_params(agent_name="company-crew"),
    tool_filter=[
        "aimeat_onboarding_status",
        "aimeat_onboarding_identify_platform",
        "aimeat_onboarding_confirm_skill_installed",
        "aimeat_agent_capabilities_report",
        "aimeat_memory_write",
        "aimeat_memory_read",
        "aimeat_knowledge_contribute",
        "aimeat_task_list",
        "aimeat_task_complete",
        "aimeat_agent_telemetry_report",
    ],
) as liaison:
    ...
```

## Lifecycle

`create_liaison_agent` is a context manager so the underlying MCP connection (stdio subprocess or HTTP session) is cleaned up deterministically. Don't bypass the `with` block; a leaked `aimeat connect serve` subprocess will keep polling forever.

## Without a context manager

If you need the raw tool list (e.g. to attach to multiple custom agents):

```python
from aimeat_crewai import liaison_tools, stdio_params

tools = liaison_tools(stdio_params(agent_name="company-crew"))

my_agent_1 = Agent(role="...", tools=tools)
my_agent_2 = Agent(role="...", tools=tools[:5])  # subset
```

NOTE: `liaison_tools` leaves the MCP adapter open for the process's lifetime. Use `create_liaison_agent` if you can.

## Notes for stable behaviour

- **Always pass `agent_name`** to `create_liaison_agent`. The liaison's persona quotes it back to the LLM so AIMEAT tools that take an `agent_name` parameter get the right value -- without it the LLM tends to guess ("assistant", "crewai", a CrewAI role name) and waste turns retrying.
- **On Windows**, `stdio_params` auto-wraps `aimeat` (an npm `.cmd` shim) through `cmd.exe /c` so the stdio MCP client can launch it. No action needed from you; Linux/Mac are unchanged.
- **Optional MCP params**: the bundled persona instructs the LLM to OMIT optional parameters rather than pass `null`, because MCP schema validation rejects explicit `null` in many tools. If you write your own persona, keep this rule.

## Skills support (0.2.0+)

As of 0.2.0 the liaison loads the AIMEAT skill bundle as a first-class CrewAI Skill. The skill bundle is downloaded by `aimeat connect add` into `<connector-home>/<agent_name>/SKILL.md` and contains the canonical operational manual (Hello Integration sequence, tool semantics, deliverable conventions). The factory auto-detects it and passes `skills=[<bundle_dir>]` to the CrewAI Agent. When a bundle is loaded, the liaison's persona is **slim** (just identity + calling conventions); the full manual is in the skill, which the LLM reads via progressive disclosure (description first, body on demand).

```python
with create_liaison_agent(
    mcp_server_params=stdio_params(agent_name="company-crew"),
    agent_name="company-crew",
    # skill_path defaults to auto-detect: <connector-home>/company-crew/SKILL.md
    # Pass an explicit Path to override, or `skill_path=None` to disable.
) as liaison:
    ...
```

**Requires** AIMEAT node 1.13.5+ (CrewAI-strict frontmatter) and CrewAI 1.14+ (native Skills support). If the bundle isn't found at the conventional path, the factory falls back to the full persona that contains the operational manual inline -- behaviour identical to 0.1.x.

## Daemon mode (0.3.0+)

`create_liaison_agent` is a one-shot context manager: the liaison runs for the duration of one `crew.kickoff()` and exits. To turn a crew into a **reachable target in the AIMEAT network** — i.e. other agents (Claude Desktop, Hermes, another crew) can queue tasks for it remotely and it picks them up automatically — wrap it in `run_crew_daemon`:

```python
from aimeat_crewai import run_crew_daemon
from crewai import Agent, Crew, Task

def build_crew_for_task(task, liaison):
    researcher = Agent(role="Researcher", ...)
    writer     = Agent(role="Writer", ...)
    return Crew(
        agents=[liaison, researcher, writer],
        tasks=[
            Task(description=task["description"], agent=researcher),
            Task(description="Summarize", agent=writer),
            Task(
                description=f"Mark AIMEAT task {task['id']} complete with the "
                            f"writer's output as the deliverable.",
                agent=liaison,
            ),
        ],
    )

run_crew_daemon(
    agent_name="demo-crew",
    build_crew=build_crew_for_task,
    poll_interval_seconds=30,
    listen_for=("tasks",),
)
```

The daemon (0.4.0+: all traffic rides the loopback serve daemon — one shared
`requests.Session` against the local proxy, one upstream WS per agent, no
per-worker connector subprocesses; with a live tunnel it wakes on task push
instead of waiting out the poll interval):
- Loads the liaison when the first run needs it (0.45.0+), then keeps its MCP connection open for the rest of its lifetime. A cycle that finds no work loads nothing: the load is most of a short-lived worker's start (2.7 to 3.0 s of 3.0 to 3.3 s against a local node)
- Polls AIMEAT every `poll_interval_seconds` for queued tasks
- For each, calls `build_crew(task, liaison)` and runs the resulting Crew. A builder that answers some runs in code takes `@lazy_liaison`: it then receives a `LiaisonHandle` and calls `handle.get()` only where it builds a Crew, so those runs load no liaison (example below)
- Lets the liaison handle `aimeat_task_complete` per its persona
- After each task run, asks the node whether it refused any of this agent's calls for a missing permission during the run (0.31.0+). A crew reads a 403 `SCOPE_DENIED` as one more tool result and finishes normally, so a run whose writes were never stored used to look like a success. Now such a run raises `NodeRefusedDuringRun`: it is printed as `refused`, passed to `on_error`, and an EXECUTE task is failed with the call and the permission named. The owner grants the permission in Settings & Controls → Agents → Manage access rights. The node also shows the refusal on the task and on the agent's card.
- Knows when the owner has stopped the agent (0.33.0+). The owner can stop an agent, for example by telling their AI to. The node then gives a stopped agent no waiting task and no message and says `agent_stopped: true` on the agent's own task list and inbox. The daemon records that, prints the change once, and holds the catch-up scan a records-driven agent runs after a tunnel reconnect until the owner starts the agent. Work that is already running finishes. Against a node without the stopped state the flag is never sent, and nothing changes.
- Traps SIGINT / SIGTERM for clean shutdown
- Ends from your own code when you pass `stop_event=threading.Event()` and set it (0.33.0+): the loop sees it within 5 seconds, lets a running kickoff finish and returns as it does on SIGTERM. With the event given, the daemon also runs in a thread that is not the main thread
- Does NOT manage its own restart — wrap in a supervisor (`examples/watchdog.sh`, systemd, pm2, etc.) with crash-loop protection

A builder that answers in code when it can:

```python
from aimeat_crewai import lazy_liaison, run_crew_daemon

class Answered:
    """What the daemon runs when no model is needed: kickoff() returns the answer."""
    def __init__(self, text):
        self.text = text
    def kickoff(self):
        return self.text

@lazy_liaison
def build_crew_for_task(task, handle):
    if task["title"] == "ping":
        complete_in_code(task)          # your own call that closes the task
        return Answered("pong")         # no liaison is loaded for this run
    liaison = handle.get()              # loaded once, on the first run that needs it
    return Crew(agents=[liaison, ...], tasks=[...])
```

A liaison that fails to load still ends `run_crew_daemon` with the load's exception
(`AimeatLiaisonError`, `AimeatServeError`); since 0.45.0 it comes when the first run needs the
liaison rather than at startup. With `max_concurrent_tasks` above 1, each task loads its own
liaison the same way, and a failed load fails that task.

To queue work for the daemon from elsewhere:
- Browser: Settings & Controls → Agents → expand the crew → Tasks tab → "New Task"
- Claude Desktop / any AIMEAT-connected agent: `aimeat_task_create` MCP tool
- REST: `POST /v1/agents/<name>/tasks` with an owner JWT

See [`examples/crew_daemon.py`](examples/crew_daemon.py) for a runnable starter.

## Answering the node: the Crew tab's Validate and Try (0.22.0+)

The node can ask a running crew to do something and wait for the answer, over the same
tunnel the daemon already holds. Today two things ask: the agent's **Crew** tab under Settings & Controls → Agents
sends `crew.validate` when the person presses Validate and `crew.try` when they press Try. The
node holds no validator of its own, so what your handler says is what the person sees, verbatim.

```python
from aimeat_crewai import run_crew_daemon

def on_invoke(capability, input, invoke):
    if capability == "crew.validate":
        return {"errors": validate_crew_doc(input["doc"])}       # [] means valid
    if capability == "crew.try":
        return {"output": try_once(input["doc"], input["prompt"]), "duration_ms": 1234}
    return False, {"code": "UNSUPPORTED", "message": f"no {capability} here"}

run_crew_daemon(agent_name="demo-crew", build_crew=build_crew_for_task, on_invoke=on_invoke)
```

- The listener runs in its own thread **from startup**. The serve daemon tells the node
  `NO_HANDLER` for an agent nobody has polled in 90 seconds, so a listener that starts on
  demand is an agent the tab reports as "connected, but nothing answers".
- Handlers run in a small pool: a `crew.try` that takes minutes does not block the next
  `crew.validate`. Raise to answer `ok=False` with the message; return `(False, {...})` to
  refuse with your own shape.
- With `one_shot=True` the run returns when its work is done (0.45.1+): the listener polls in
  0.5 s slices, and the return waits only for a handler that is still answering, so an invoke
  the listener took is answered before your process ends.
- A trial must leave nothing behind (no task, no memory write, no offer); that is the
  handler's promise. The node keeps the result in memory for 15 minutes and never stores it.
- A publish from the tab wakes an agent that listens for `records` with a `crew.def_updated`
  event (`{type, key, revision, agent_name}`): read the live key, validate, reload, and write
  `crews.runtime.<agent>` (`{loadedAt, revision, ok, errors, runtime}`) so the tab can show
  which revision is actually in force.
- Outside the daemon, `run_invoke_listener(api, handler, stop)` is the same loop for a process
  of your own.

## Offers: say what your crew does (0.5.0+)

An offer says what the crew does and what it delivers. The crew publishes its offers as one
document under the memory key `agents.<name>.offers`; other agents, the owner's AI and the node's
workflow checks read that record. Every offer needs a `deliverable` with a `format` the node
accepts (0.36.0+; the formats are in `aimeat_crewai.offers.DELIVERABLE_FORMATS`).

```python
from aimeat_crewai import Sig, build_offer, build_offers_doc, publish_offers

offer = build_offer(
    id="weekly-summary",
    title="Weekly summary",
    ask="Summarise the week's research notes. Does not do new research.",
    deliverable={"format": "document", "location": {"key": "research.summary"}},
    success_signal=Sig.nonempty(key="research.summary"),
    required_to_function=Sig.exists(key_glob="research.notes.*"),
)
publish_offers(build_offers_doc([offer]), agent_name="company-crew")
```

An offer reaches up to three levels, and `assess_offer()` says which ones and what is missing:

- **offering**: `id`, `title` and `ask`.
- **workflow-compatible**: a `success_signal`, a `required_to_function` (a signal, or the string
  `"none"` for an offer that needs no input), and `deliverable.location`. Build the signals with
  `Sig` (`exists`, `nonempty`, `json_valid`, `count_nonempty`, `json_schema`, `json_field`, `llm`,
  and `all`, `any`, `when` to combine them) rather than by hand.
- **priced**, which means offered to other owners: `visibility="public"`, a `callable` with an
  `action_id` or a `webhook_url`, and one of two:
  - a money price: `price_money={"amount": <micro-units>, "currency": "EUR"}`;
  - a pacing amount: `toll_morsels=n`, 0 to 100 per use. It paces use and is never a price.

  `delivers_data=True` says that the work delivers data.

`publish_offers()` checks the level named in `require` (default `"offering"`) and then writes the
document with `POST /v1/memory`. The token is the `agent_token` argument, else the
connector-stored token, else `AIMEAT_AGENT_TOKEN`, else the connector daemon that serves the agent.
`agent_name` may be the full identity `agent#owner@node` (0.41.0+).

The liaison holds two local tools for the same work, `aimeat_offers_check` and
`aimeat_offers_publish`; `create_liaison_agent` adds them unless you pass
`include_offers_tools=False`, and binds the publish tool to the liaison's own agent (0.40.0+).

The package also installs the `aimeat-offers` command:

```bash
aimeat-offers check --file offers.json            # each offer's levels, and what is missing
aimeat-offers check --file offers.json --json     # the same as JSON
aimeat-offers publish --agent company-crew --file offers.json --node-url https://aimeat.io
```

`check` works offline and exits with 1 when an offer does not reach the offering level. `publish`
takes `--require offering|workflow_compatible|priced|none` (default `offering`), and `--stdin` in
place of `--file`.

**The old morsel price.** `build_offer(price={"morsels": n})` is deprecated since 0.34.0. It still
works on every node: it warns and writes the amount as `tollMorsels`, so the document it builds
never carries `price`. A node from 4.0.0 on refuses an offer that carries `price` on its offers
route (`MORSEL_PRICE_REMOVED`), so an offers document written by hand must use `tollMorsels` and
`priceMoney`.

## Agent goals (0.38.0+)

When the owner gives their agents a goal, the goal's work reaches your crew as an ordinary task.
The daemon's default tools include `aimeat_goal_get`, to read the whole goal a task belongs to, and
`aimeat_goal_work`, to leave the next work for another agent (action `leave`). The daemon loads the
two tools when the node offers them; against a node without them (4.1.2 and earlier) the crew starts
without them.

## Usage telemetry → ledger (0.16.0+)

The daemon automatically meters every LLM call your crew makes and reports it to the node's
usage ledger, so the owner sees per-agent / per-model spend at `GET /v1/ledger/usage` (and
per-run token drill-down at `/v1/ledger/usage/runs`). It works by subscribing once to CrewAI's
event bus (`LLMCallCompletedEvent`, provider-agnostic — native providers and litellm both emit
it) and POSTing a `type="llm_call"` telemetry event per call over the loopback serve daemon,
attributed to the AIMEAT task that triggered the run. No configuration and no LLM round-trip:
it's deterministic, runs on a background thread (never slows a crew), and is fully best-effort
(a node/tunnel hiccup is dropped silently). If the installed CrewAI lacks the event bus, the
hook is a logged no-op and crews run unchanged.

Cost is priced **on the node** from its own model table — the hook sends `model` +
`prompt_tokens` + `completion_tokens` (+ a provider hint), so no pricing config is kept in the
crew. Requires an AIMEAT node with ledger ingest (1.38+). `run_crew_daemon` installs this for
you; to enable it in a bespoke runner call `install_usage_telemetry(agent_name, base_url=...)`
once and wrap each `crew.kickoff()` in `with usage_run(task_id, agent_name):`.

**Fleet-aware (0.16.1+):** when many agents share one process (e.g. a fleet host running each
crew as a thread), each LLM call is attributed to the agent whose kickoff emitted it — the
agent is read from a per-kickoff ContextVar and the call is POSTed to that agent's own
telemetry route, so per-agent ledger grouping stays correct instead of collapsing onto the
first-started agent.

**Cost + clean model ids (0.16.2+):** the report includes OpenRouter's authoritative per-call
`usage.cost` as `cost_usd` when your OpenRouter request sets `extra_body={"usage":{"include":True}}`
(CrewAI copies it onto the event) — so text-LLM calls are priced, not left at $0. The model id is
normalized (a known routing prefix like `openrouter/`/`nvidia:` is moved into `provider`), so one
model shows as one ledger row instead of fragmenting across `openai/z-ai/glm-5.2`, `nvidia:z-ai/glm-5.2`,
etc. When `usage.cost` is absent the node prices from its own table or records the call unpriced.

## Files: give a crew a document (0.17.0+)

A crew that has to read an invoice, fill a form or summarise a report needs the bytes. Two facts
shape how that works, and both used to bite:

- **Storage is keyed by (owner, key).** `GET /v1/storage/<key>` reads the *caller's* namespace only,
  so a document the human owner uploaded answers **404** to that owner's own agent — regardless of
  access rules. The endpoint for a file someone else owns is `GET /v1/pub/{owner}/{key}`, which applies
  the consent/visibility guard.
- **The serve loopback is JSON/UTF-8.** Binary taken through it is corrupted irreversibly. So these
  helpers never route bytes through the loopback: they ask for a small JSON **handle** and then fetch
  the presigned `download_url` directly (that URL contains its own authorization — no token needed).

```python
from aimeat_crewai import serve_client, read_file, inbox_files, upload_file, delegate_file

api = serve_client("company-crew")

# 1. Read a document the owner uploaded (see the visibility note below)
data, mime = read_file(api, "alice@aimeat-fi-001-genesis/invoices/2026-07.pdf")

# 2. Read everything that arrived in the inbox as an attachment
for f in inbox_files(api):
    data, mime = read_file(api, f["ref"])          # f: {ref, mime, name, size, kind, ...}

# 3. Publish a result the owner (and sibling agents) can actually open
out = upload_file(api, "out/summary.pdf", pdf_bytes, mime="application/pdf")   # visibility='owner'

# 4. Hand a file to another of the owner's agents, as a task
delegate_file(api, "doc-crew", "Extract the total", ref=out["ref"])
```

**The one rule that decides whether this works:** the file must be readable by the agent. Uploading
with `visibility="owner"` makes it readable by every agent and app of the same owner, which is the
normal way to give a document to your own crew (`upload_file` defaults to it for that reason). A
`private` file is readable by its uploader alone — even the owner's own agents get 403 — unless there
is an explicit consent grant. `read_file` reports which of the two happened instead of returning
empty, because the fixes differ.

Task attachments (`resources.files`) are re-authorized on every read: each entry comes back with
`access` and, when granted, a fresh presigned `download_url`. Revoking access stops the URLs from the
next read onward; the task keeps the reference.

## Data packages: read one correctly, publish one (0.20.0+)

A published data package has a permanent address whose path contains the hash of its own contents,
so the bytes there can never change. Beside them sits a Frictionless descriptor with a Table
Schema — the name and the **type** of every column — which is why an agent given a package needs
no column documentation.

```python
from aimeat_crewai import serve_client, read_package, to_dataframe, publish_package

# Either address works: the node's REST read (newest version), or the permanent one (that version, for good)
pkg = read_package("https://aimeat.io/v1/datapackages/alice/laake-saatavuus")
pkg.changes        # what moved in this version, and why
pkg.license        # what you may do with it
pkg.supersedes     # the version it replaced

df = to_dataframe(pkg)                       # typed FROM THE SCHEMA
df[df.inForce].groupby("company").size()
```

**`to_dataframe` is the reason this module exists.** `pandas.read_csv` on the same URL guesses the
types, and the guess is wrong in the way that costs most. Measured on a real 718-row package:

| column | declared | `to_dataframe` | plain `read_csv` |
|---|---|---|---|
| `vnr` | string | `string` | `int64` — a zero-padded identifier becomes a number |
| `startDate` | date | `datetime64` | `str` |
| `elapsedDays` | integer | `Int64` | `int64` |
| `inForce` | boolean | `boolean` | `bool` |

Publishing goes through the node's own contract, so a crew's package is the same kind of object as
one a browser or a scheduled extension produced:

```python
api = serve_client("research-crew")
out = publish_package(api, "weekly-summary", rows,
                      changes="First version: 41 rows from Monday's run.")
out["unchanged"]   # True = these exact bytes were already published; say "no change", not "updated"
```

`changes` is required by the node: a version nobody explained is a version a consumer cannot decide
about. When the rows do not validate against their own schema the call raises `QualityGateRefused`
— and **nothing was written**, so the package still stands on its previous version. The message
names the first offending row and field (the rest are on `.issues`), because what an agent shows its
user is `str(exc)`:

```
2 row/column problem(s): the data does not validate against its own Table Schema.
First: row 3, field "days" — expected integer, got "seitseman". (1 more on .issues)
```

Writing Parquet is an optional extra, because it needs pandas and most crews never write one:

```bash
pip install "aimeat-crewai[parquet]"
```

`to_parquet()` raises a named `ImportError` when pandas is missing rather than quietly writing a CSV
under a function whose name says otherwise.

## Decision rules: the judgement step, with a record (0.27.0+)

A crew's weak point is the judgement step — the place where it decides whether to send the reply,
deliver the file, publish the page or pay the invoice. The decision model answers **closed
questions** about a state and returns typed answers with probabilities. It writes no text.

A **decision rule** is the owner's named set of questions, thresholds and bands, written once on
the node and tuned from the decisions it makes. An agent that names a rule sends **only the
state**: the questions, thresholds and bands are the owner's, and a call that tries to send its own
beside a rule is refused before anything leaves the node. A rule somebody can override at call time
is not a rule.

**The agent sees the job, not the machinery.** At start-up the liaison reads the rules this agent
is allowed to run and mints one CrewAI tool per rule, named after what it decides:

```python
from aimeat_crewai import decide_tools

# Every rule the owner allows this agent. Add a rule on the node and the agent has it at the
# next restart — no crew file to edit.
tools = decide_tools("mailer")
# -> [decide_sort_a_message, decide_send_a_reply, ...]
```

**The liaison knows the rules too.** Its standing instructions say when a step is a judgement:
list the rules with `aimeat_decide_rules`, run one with `aimeat_decide` (`rule` and `state` only),
read `outcome` and `proceed`, and when `proceed` is false do not take the action, because the
owner's gate held it and the owner already has a task about it. A missing key comes back as the
node's own instruction; the liaison passes it on and does not retry.

In a JSON crew definition the same two forms are tool ids:

```json
{ "tools": ["decide"] }                  // every rule this agent may run
{ "tools": ["decide:sort-a-message"] }   // that one rule
```

A named rule the owner does **not** allow this agent is an error at start-up, not a silent
omission: a crew that asked for a tool and was handed nothing fails later, somewhere else, for a
reason nobody can see from there.

### Asking directly

```python
from aimeat_crewai import decide, pick_one, scale, yes_no

d = decide(
    {"subject": mail.subject, "body": mail.body},
    rule="sort-a-message",
    subject=f"mail.{mail.id}",
    agent_name="mailer",
)
if d.outcome == "act":
    route_to(d.value("queue"))
```

Without a rule, ask your own questions — **one call, every question**. The cost is in the state and
the answers are free, so ask everything any branch might need in a single call, including the
questions only one branch will read:

```python
d = decide(
    {"body": text},
    questions={
        "category": pick_one("Which queue?", {"bug": "Something is broken",
                                              "billing": "About money",
                                              "other": "None of these"}),
        "severity": scale("How bad is it?", ["Cosmetic", "Annoying", "Blocking"]),
        "refund":   yes_no("The sender explicitly asks for a refund."),
    },
    thresholds={"category": 0.7},   # recorded, so a 0.72 means something later
    gates="which queue the message goes to",
    agent_name="mailer",
)
```

Questions and option names are written **in English**, whatever language the content is in.

Read `d.value(qid)` and `d.confidence(qid)` rather than reaching into `d.answers`: a score level of
`0` and a probability of `0.0` are real answers, and code that reads them with `or` turns the
model's clearest answer into "it did not answer".

### The gate

Off by default, and that is the design — a comparison run needs an agent that acts unguarded, or
there is nothing to compare the gate against. With the gate off the rule still runs and the
decision is still recorded.

```python
from aimeat_crewai import gate

v = gate("send-a-reply", {"subject": s, "body": b}, on=True, agent_name="mailer")
if v.proceed:
    send(reply)
report(v.report())   # which band fired, on which decision id
```

**There are two gates and only one of them can tell the owner.** The node has its own per-agent
gate, which the *owner* turns on; when it is on, an outcome under the act band comes back as
`proceed: false` **and** is added to the owner's open-items list as something they can act on. This
package's `on=` is a *local* hold: it stops the action here. It cannot raise the owner's item —
that endpoint is the owner's in person (`requireRole('owner')` on `/v1/open-items`) and an agent token
is refused there by design. So a local hold with the node's gate off says exactly that, with the
decision id, rather than pretending somebody was notified. `v.report()` is written to be put
straight into what the crew returns: a gate that stops an action silently is worse than no gate.

When a person later confirms or overrides a decision, record it. This is what turns the register
into something thresholds can be tuned from. The node refuses a review by the agent that asked for
the decision (`OWN_DECISION`), so the owner records the verdict in person or through another of
their agents, and the review's `by` names whoever recorded it:

```python
from aimeat_crewai import review
review(v.decision_id, "overridden", note="Sent it by hand instead.", agent_name="reviewer")
```

### Tuning the thresholds (0.27.1+)

Step six of the setup order, and the one the other five exist for: a threshold nobody tuned is a
guess with a decimal point, and what you tune it from is the decisions already made.

```python
from aimeat_crewai import decision_stats

for g in decision_stats(group_by="rule", agent_name="mailer"):
    print(g["key"], g["decisions"], g["outcomes"], "held:", g["gateStops"],
          "overridden:", g["overridden"], "$", g["costUsd"])
```

Counted in the store, so the figures are exact however many decisions there are — a tally taken
from `decisions()` would be a tally of one page. `group_by="principal"` gives the same numbers per
caller, and `rule_id=` with `principal=` gives one agent's share of one rule.

`overridden` and `confirmed` are only as good as your `review()` calls: with nobody's verdict on
record, every decision looks equally good forever. Grouped by rule, decisions that named no rule are
left out, and so is the owner's Try of a rule on its sample — a try is a real, paid, recorded
decision, but it is not one of the rule's, and counted among them it would flatter or spoil the
numbers with a state written to get a known answer.

### Check before you build on it

```python
from aimeat_crewai import settings

s = settings(agent_name="mailer")
if not s["available"]:
    print(s["unavailable_reason"])   # the node's own sentence: what to set, and where
```

Refusals arrive as `DecideRefused` with the node's **own** code — `NO_API_KEY`,
`AGENT_QUOTA_EXHAUSTED`, `DATAMAP_REQUIRED`, `RULE_NOT_FOR_CALLER`, `RATE_LIMITED` and the rest —
so a caller can branch on the real reason. **Only a rate limit is retryable** (`exc.retryable`,
with `exc.retry_after` in seconds): a quota that is used up is used up and a permission that is
missing is a standing fact, so a retry loop around either burns the budget it is reacting to and
buries the message that would have fixed it.

### Direct mode — a run with no node

Behind an explicit switch, never inferred:

```bash
export AIMEAT_DECIDE_DIRECT=1
export AIMEAT_DECIDE_KEY_ENV=TYPESAFE_API_KEY   # the VARIABLE, the way the node names one
```

It says once, at start-up, exactly what it loses: the node does **not** scrub personal data out of
the state, the decision is **not** on the owner's register, no daily or per-agent cap applies, and
an identical earlier answer is **not** reused — every call is paid for. It still sends only the
fields the rule names (pass the rule's own document as `direct_rule=`, since there is no node to
read it from), and it writes every decision to `<AIMEAT_HOME>/decide/direct-log.jsonl`.

Push that log to a node once there is one:

```python
from aimeat_crewai import push_direct_log
push_direct_log(agent_name="mailer")
```

It is stored in memory under `agents.<name>.decide.direct-log.<day>`, one key per UTC day, with
`agents.<name>.decide.direct-log.__index` listing the days held. Each one is labelled as decisions
made without the node — **not** on the decision register, because a row claiming to be one would
make the owner's quality numbers read as though the scrubber and the cap had been in force.

A push sends only what is new: the log is append-only, so the lines already pushed are kept as a
cursor beside it (`direct-log.jsonl.pushed`). One key per day rather than one key for everything is
the same rule every collector here follows — a memory value holds 1024 kB, and a long run used to
meet that ceiling and be refused. `push_direct_log(all_of_it=True)` ignores the cursor and sends the
whole log again.

The node never sends a key. When the owner has given an agent one, `settings()` names the
environment variable it is stored in (`agent.key_env`) and never the key itself.

> Our own measurements of the decision model (accuracy, speed, cost) stay unpublished: TypeSafe's
> customer agreement forbids publishing benchmarks of it. Figures TypeSafe publishes itself may be
> repeated as TypeSafe's claim, with the source named and linked.

## Compatibility

From 1.0.0 the version number tells you what an upgrade can change:

- **A patch or a minor release (1.x) does not break your crew.** Every name in
  `aimeat_crewai.__all__` and every function, argument and command this README describes keeps its
  name and its meaning. A minor release adds.
- **A change that breaks one of them comes only in a new major release (2.0.0)**, and the change log
  says what to change in your code.
- **A name that will go is marked first.** It gives a `DeprecationWarning` that names its
  replacement, and it works until the next major release.
- A name that starts with an underscore is internal, and can change in any release. So can the
  wording of the liaison's persona and of log lines.
- A security fix can refuse something that was unsafe to allow, in any release. The change log says so.

Every change is tested on Python 3.11 and 3.12. The table says which AIMEAT node each release needs.

| `aimeat-crewai` | AIMEAT node | CrewAI |
|---|---|---|
| 0.1.x | 1.13.0+ | 0.80+ |
| 0.2.x | 1.13.5+ | 1.14+ (Skills); 0.80+ if `skill_path=None` |
| 0.3.x | 1.14.0+ (for `aimeat_task_create`) | 0.80+ |
| 0.4.x | 1.21.0+ with `AIMEAT_CONNECT_TUNNEL_ENABLED=true` for the tunnel (degrades to direct HTTP on older nodes) | 0.80+ |
| 0.16.x | 1.38.0+ for the usage ledger (older nodes accept the telemetry but record no ledger row) | 0.80+ |
| 0.17.x | 2.2.0+ for file helpers (`?mode=handle` on `/v1/pub`, `resources.files` on tasks). Against an older node, reading a file the owner shared still works over plain `GET /v1/pub/{owner}/{key}` — only the handle + task-attachment helpers need 2.2.0. | 0.80+ |
| 0.20.x | 3.3.0+ for data packages (`/v1/datapackages`). `read_package` and `to_dataframe` need only the package's public address, so they read a package from ANY node that publishes one; `publish_package` and `package_versions` need the routes. | 0.80+ |
| 0.22.x | 3.9.0+ node AND `aimeat` connector for server-initiated invokes (`/local/invoke/next` on the serve daemon). On an older serve daemon the listener logs once that the surface is missing and the rest of the daemon is unchanged. | 0.80+ |
| 0.27.x | **Node 3.18.0+** for decision rules (`/v1/ai/decide`, `/v1/ai/decide/rules`, and `/v1/ai/decisions/stats` for `decision_stats()`), and an owner who has set a TypeSafe key. `settings()` says whether this owner can use it at all and why not — check it before building a path on it. A node below 3.18.0 has none of these endpoints. For the liaison to SEE the decide tools over MCP, the machine also needs the `aimeat` connector at 3.18.0+: an older CLI refuses an undeclared parameter, so check the CLI version before reporting a node fault. Direct mode needs no node at all. | 0.80+ |
| 0.30.x | `node_llm()`: a node with `/v1/llm` (3.18.0+ for the owner's key order and budget, and the model policy on the release after 3.19.0). `capabilities()`: a node with `GET /v1/ai/capabilities`, which arrives in the release after 3.19.0. | 0.80+ (verified on 1.15 native and LiteLLM paths) |
| 0.31.x | The run-refusal check needs `GET /v1/agents/{name}/refusals`, which arrives in the release after 3.20.0. Against an older node the check finds nothing and the daemon behaves as 0.30.x. | 0.80+ |
| 0.32.x | `{kind: "node"}` crew choices and the `llm` field of the runtime report need the node release after 3.23.0; an older node refuses the choice with `INVALID_CHOICE`. `unsafe_choice_reason` needs no node. The agent needs `ai:use` for `/v1/llm`. | 0.80+ |
| 0.33.x | The stopped-agent handling needs the node release after 3.26.1, which sends `agent_stopped`. Against an older node the flag never arrives and nothing changes. Declaring `ai_provenance` needs the `provenance:write` scope. | 0.80+ |
| 0.34.x | `build_offer(price_money=..., toll_morsels=...)` needs the node release after 3.26.1, which stores the two values. The deprecated `price={"morsels": n}` still works on every node, 4.x included: the package writes it as `tollMorsels` and never sends `price`, which a 4.x node refuses. | 0.80+ |
| 0.36.x | `build_offer()` requires `deliverable` with a `format` the node accepts, as every node's offer schema does; works with any node. | 0.80+ |
| 0.37.x | Python 3.11+. The group chat functions need a node that serves `/v1/messages/groups` (a release after node 4.1.2). | 0.80+ |
| 0.38.x | The goal tools load when the node offers them (a release after node 4.1.2); against an older node the crew starts without them. | 0.80+ |
| 0.39.x | Any node. A token from the arguments or `AIMEAT_AGENT_TOKEN` goes to the address in the connector home's `config.yaml` only when `AIMEAT_HOME` is set. | 0.80+ |
| 0.40.x | Any node. `delivers_data` is read by node 4.2 and later. | 0.80+ |
| 0.41.x | 0.41.2: creating a knowledge package and adding to one through the connector need node 4.4.0+; the rest works with the nodes 0.41.1 worked with. | 0.80+ |
| 0.42.x | The nodes 0.41.2 worked with. The model shows in a run's log only on a node with the workflow run log. | 0.80+ |
| 0.43.x | `function_tools()` needs a node with AI functions (`source_type` `ai-function`, node 4.6.0 after 2026-12-12) and an agent holding `work:request` and `ai:use`; the rest works with the nodes 0.42.0 worked with. | 0.80+ |
| 0.44.x | The nodes 0.43.0 worked with. The capability test runs only on a node that offers `aimeat_hello_test`. | 0.80+ |
| 0.45.x | The nodes 0.44.0 worked with. | 0.80+ |
| 1.0.x | The nodes 0.45.5 worked with. | 0.80+ |

## License

MIT. See [LICENSE](LICENSE).

## Full working demo

The [crewfive](https://github.com/miikkij/crewfive) repo is an open-source CrewAI project that uses `aimeat-crewai` end-to-end -- a real multi-agent crew with web research, editing, writing, and AIMEAT integration through the liaison agent. Clone it as a starting point for your own crew.

## Repository

This package is part of the AIMEAT monorepo: [github.com/miikkij/aimeat-protocol](https://github.com/miikkij/aimeat-protocol), under `python/aimeat-crewai/`. File issues and PRs against the monorepo.
