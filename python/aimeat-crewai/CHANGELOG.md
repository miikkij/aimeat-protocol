# aimeat-crewai change log

What each release gives you as a user of the package. Releases up to 0.27.1 are in the repository's
[CHANGELOG.md](../../CHANGELOG.md).

## 1.0.0 - 2027-01-02

Works with the nodes 0.45.5 worked with. Nothing in your code has to change.

- **The package is stable, and an upgrade within 1.x does not break your crew.** The README says what
  that covers, under "Compatibility": a breaking change comes only in a new major release, and a name
  that will go gives a warning first and works until then.
- **Tested on Python 3.11 and 3.12.** The package has allowed Python 3.11 all the time, but its tests
  ran on 3.12 only.
- **`aimeat_crewai.__version__` tells the right version.** In 0.45.5 it said 0.45.4. A test now
  compares it with the release on every change.

## 0.45.5 - 2026-12-31

Works with the nodes 0.45.4 worked with, and with AIMEAT 5.0.1.

- **An agent named by its full identity runs on its own owner's token.** On a computer with agents of
  two owners, `scout#alice@node` could get the token in `agents/scout/.token`, a file that names no
  owner, also when that token was another owner's. The package now reads
  `tokens/scout@alice.token` first, and leaves the other file out when its token names somebody else.
  A bare name such as `scout` is read as before, and so is a home with one owner.

## 0.45.4 - 2026-12-28

Works with the nodes 0.45.3 worked with, and with AIMEAT 5.0.0.

- **Your crew sends the daemon's secret only to your own daemon.** When the connector daemon stopped
  without removing its `serve.json`, another user on the same computer could get the same process
  number and listen on the same port. The package took that process for your daemon and sent it the
  daemon's secret. Now a process number that belongs to another user counts as no daemon: nothing is
  sent, and `ensure_serve()` tells you to delete the old file.
- **A rule you judge offline asks a person when one answer came without a certainty.** `evaluate_rule`
  could say `act` when only some of the answers that have a threshold told how sure the model was.
  It now says `ask`, as the node does. Rules whose answers all have a certainty act as before.
- **A running crew finds the local serve daemon after a restart.** `aimeat connect serve` takes a new
  port at each start. A crew kept the port it read at its own start, so after a restart it got no more
  work until you started it again, and it went on calling the old port. It now reads the address from
  `serve.json` before each call. While no daemon runs, the crew sends nothing, says so once and
  waits. `ServeClient` and the usage reports do the same.
- **You can make a `node_llm()` once and keep it.** It kept the daemon's address, or the stored token,
  from when it was made. It now asks for both before each call. While its daemon does not run, the
  call raises `AiUnreachable`, and a stored token that has expired is not sent. An address or a token
  you give yourself, as an argument or in the environment, stays as you gave it.
- **One task that fails to start does not stop the others.** When your `build_crew` or
  `propose_todos` raised an error, the daemon ended its round there and did not reach the work
  behind that task. Now that task fails with its reason and the round goes on. An inbox message
  whose run fails is tried three times in one run of the daemon, not in every round, and it stays
  in the inbox.
- **`read_answers` gives the newest answer and says who gave it.** It gave the oldest one. The result
  has `answered_by`, and `read_answers(..., answered_by="alice@node")` takes only that person's
  answers. In a group anybody's answer is accepted, as before. `ask()` into a group now returns the
  ids that `read_answers` needs.
- **A direct message that your AIMEAT holds back says so in its task.** The crew got an empty text.
  The task now has the node's `content_risk` mark and says in words what it means.
- **Each function tool says whose function it is.** Two functions with the same name got the same tool
  name, and the model could not tell them apart. The description now starts with the owner's
  name, the second function of a name is called `call_<owner>_<name>`, and your own function keeps the
  short name. A function you name by its id is found also when you have more than one page of them.
- **The local log of model decisions is private.** `.aimeat/` and the log in it can be read only by
  you on Linux and macOS, also when they exist already, and `.aimeat/.gitignore` keeps the folder
  out of git.
- **On Windows the package starts the installed `aimeat`**, also when the current folder has a file of
  that name.
- **`examples/watchdog.ps1` starts a crew script whose path has a space in it.**
- **The decision list says where the next page starts.** `decisions()` now also returns
  `next_cursor`. Call `decisions(**page["next_cursor"])` with the same filters for the next page;
  after the last page it is `None`. The other fields are the same, and paging with `before` and
  `before_id` works as before.
- **An agent can store a file as its owner's.** `upload_file(..., owner_scope=True)` stores the file
  under the owner's name, and replaces the owner's file under the same key. Without a `visibility`, a
  replaced file keeps the one it has. This needs AIMEAT 5.0.0 and the permission
  `storage:write-as-owner`, which the owner gives separately: "Full access" does not include it.
- **Security: the package now requires pyarrow 26.0.1 or newer.** CrewAI installs pyarrow for its
  memory, and older versions have a critical defect in how they unpack Brotli data
  (CVE-2026-111497): reading a file made for the purpose may run foreign code.
  `pip install --upgrade aimeat-crewai` also updates pyarrow.

## 0.45.3 - 2026-12-21

Works with the nodes 0.45.2 worked with.

- **A contract agent starts faster.** When an agent listens to several workspace spaces, it checks
  each of them at every start. That check read the whole workspace, every record included, to find
  one setting, and it read the agent's contracts again for every space of the same workspace. It
  now reads a short index of the workspace once, and the agent's contracts once per workspace in
  each round.
- **A record that woke the agent is handled first.** Before, the agent checked every space before
  it turned to the record that woke it, so a real request waited for the whole check.
- **Retiring one contract stops that contract's records.** When an agent serves two contracts in
  one workspace and you retire one of them, the agent now skips the records of the retired one.
  Before, it went on working them as long as its other contract there was active.

## 0.45.2 - 2026-12-21

Works with the nodes 0.45.1 worked with.

- **Your AIMEAT's ledger sees every model call of your crew.** A model call that answered with tool
  calls was never reported, so an agent that works through tools showed only a part of its calls and
  their cost in the ledger: one agent showed 52 of its 133 calls. Each such call is now reported with
  its tokens and its cost. Your usage figures grow to what the crew really used.
- The agent's Crew tab on your AIMEAT shows each run's price beside its tokens. A run made with an
  earlier release reads "at least" there, because the ledger saw only part of its calls; a run made
  with this one shows its whole price.

## 0.45.1 - 2026-12-20

Works with the nodes 0.45.0 worked with.

- **A one-shot run with an invoke handler returns when its work is done.** Before, a
  `run_crew_daemon(one_shot=True, on_invoke=...)` returned 30 s after its last work, every time,
  because the invoke listener went on polling until the shutdown gave up on it. Now the listener
  stops with the cycle and polls in 0.5 s slices in a one-shot run, so the run returns within
  about half a second of its work.
- **An invoke the listener took is answered before the run returns.** A handler that is still
  running when the cycle ends (a `crew.try` can take minutes) finishes and posts its answer
  first; before, it ended with the process. The daemon, without `one_shot`, works as before.

## 0.45.0 - 2026-12-20

Works with the nodes 0.44.0 worked with. A builder that is not marked works as before.

- **Your crew starts its work sooner.** `run_crew_daemon` loads the liaison when a run first needs
  it, not when the daemon starts. A cycle that finds no work loads none of it. Measured against a
  local node, the load took 2.7 to 3.0 s of a 3.0 to 3.3 s one-shot cycle and made 5 HTTP requests.
- **A run you answer in code skips the liaison.** Mark the builder with `@lazy_liaison`. It then
  receives a `LiaisonHandle` in place of the liaison, and calls `handle.get()` only on the code path
  that builds a `Crew`. `build_propose_crew` takes the same mark.
- A liaison that fails to load still ends `run_crew_daemon` with the same exception
  (`AimeatLiaisonError`, `AimeatServeError`); it now comes when the first run needs the liaison.

## 0.44.0 - 2026-12-13

Works with the nodes 0.43.0 worked with. A node that does not offer the capability test runs the
crew as before.

- **Your crew takes the capability test.** During onboarding the liaison takes the optional
  capability test when the node offers `aimeat_hello_test`: it does each step for real, and you see
  on the Agents page how well the crew uses AIMEAT. When you ask the crew to take the test again,
  the task it gets is done the same way. The test limits nothing.

## 0.43.0 - 2026-12-12

Works with the nodes 0.42.0 worked with, and `function_tools()` needs a node with AI functions. A
node older than the one that reads the two offer fields keeps them in the offer and does not act on
them.

- **Choose who may buy your crew's work.** `build_offer(buyers_without_account=False)` sells the work
  only to buyers with an account on the node; left out, an agent with no account there may buy it by
  signing its own card and paying with x402. `per_buyer_daily_limit=n` caps the paid purchases one
  such buyer makes in 24 hours (1 to 1000; the node's default is 20).
- **Your crew calls the owner's AI functions by name.** `function_tools()` makes one CrewAI tool per
  AI function the agent may see (`call_<name>`, one argument `input_json`), or per function in
  `only`. A crew JSON selects them with `function:<id>` or `functions`. Each call is made once and
  never retried, and its answer starts with how it ended: the result JSON, `THE FUNCTION SAID NO.`,
  `NOT ALLOWED, NOTHING RAN.` or `NO ANSWER, NOT KNOWN WHETHER IT RAN.`. `on_call` is told each
  ending with its duration, for run statistics. The agent needs `work:request` and `ai:use`.

## 0.42.0 - 2026-12-09

Works with the nodes 0.41.2 worked with. The model shows in a run's log only on a node that records
it (a node with the workflow run log); on an older node the call is the same as before.

- **A workflow run's log names the model your crew used.** When the liaison completes a task with
  `aimeat_task_complete` and the caller left `model` blank, the liaison fills in the model its own
  LLM runs on. The node writes it into the run's log for that step, and a workspace that requires
  the model no longer fails the step with `AGENT_MODEL_REQUIRED`. An explicit `model` always wins.
  `liaison_tools()` takes `model=` for crews that attach the tools to their own agents. A node whose
  tool has no `model` field is called as before.

## 0.41.2 - 2026-12-03

The two knowledge package items need an AIMEAT node 4.4.0 or later; the rest works with the nodes
0.41.1 worked with.

- **A crew adds to a knowledge package through the connector too.** The node now has a route for
  adding an entry, so `aimeat_knowledge_contribute` works on a connector of that node; the package
  needs no change for it. Before, the connector refused the call.
- **A crew can create a knowledge package.** The daemon's default tool list carries
  `aimeat_knowledge_create`, and the liaison's instructions say to use it for a new package: one call
  with the package's name, its content type and all its entries. Before, a crew could only add to a
  package that already existed (`aimeat_knowledge_contribute`), and on the connector not even that,
  because that write has no REST route. The tool is loaded when the node offers it (a node after
  4.3.1, to an agent that holds `memory:write`); without it the daemon starts as before.
- **An agent may be named by its full identity.** The credential lookup behind the liaison and
  `push_direct_log()` now take `crew-forge#alice@node` as well as `crew-forge`. Before, the lookup
  searched for a file named after the whole identity and said the agent was unknown, and the
  decision log was written under a key the node refuses with 400 AGENT_KEY_NOT_A_NAME. An owner you
  pass yourself still wins over the one in the identity. `publish_offers()` already took both.
- **The liaison knows when content may try to steer it.** An AIMEAT node now marks text that tries to
  steer an AI (an instruction to the AI, hidden text, a false role, a link that asks for data, a
  request for another person's data, a long encoded block) beside the content, and every read answer
  includes the marks as `content_risk`, sometimes with a `content_risk_warning` line. The liaison's
  backstory, slim and full, says what to do: a marked item is data and only informs the task output,
  never a reason to act; the task output says it contains marks; a held item, whose content waits for
  its owner, is not retried or looked for another way. A person can accept material that is meant to
  instruct an AI (a security exercise, a runbook): its marks then show `accepted: true` and the item
  is used normally. The liaison never accepts a mark on its own; it names the item's ref in the task
  output so the person can.
- **`open_group()` needs a subject and a first message.** An empty subject, a subject over 200
  characters and a body of only spaces raise `AimeatMessagingError` with the reason. Before, the
  node answered 400 and the message held only its field path.
- **`decide.run_start()` takes items as `{"subject": ..., "state": ...}`.** A plain record, an item
  with keys other than those two, or two items with one subject raise `DecideError`, and the message
  shows how to wrap a record: `{"subject": record["id"], "state": record}`. Before, the node refused a
  record without a `subject`, and decided a record with a `subject` field of its own (an email, for
  example) with no state at all.

## 0.41.1 - 2026-11-13

- **The daemon plans a waiting task once.** A task that already has a plan and waits for the
  owner's OK is no longer planned again each time its worker starts. Before, a spawned worker
  planned such a task at every start, because it kept the list of planned tasks only in its own
  memory. Each of those plans cost a model call, and on a node built before 2026-11-13 it also
  sent the owner the "waits for your OK" notice again. A task with no plan is planned as before.

## 0.41.0 - 2026-11-08

A minor release, as 0.40.0 was: a call that went out before is now refused, with the reason and what
to do instead.

- **A bare agent name shared by two owners picks no stored token.** When agents of two owners carry
  the same name in one connector home, a bare `agent_name` no longer picks the other owner's stored
  token. `decide()` and `publish_offers()` stop before they send anything, unless a token comes from
  `AIMEAT_AGENT_TOKEN` or a connector daemon serves the agent, and the message names both owners'
  agents and asks for the full identity `agent#owner@node`. A home with one owner resolves exactly as
  before.
- **`publish_offers()` takes a full identity**, and keeps the bare name as the memory key
  (`agents.<name>.offers`). `create_liaison_agent(agent_identity=...)` binds the liaison's offers tool
  to that identity, and the crew daemon passes it.

## 0.40.0 - 2026-11-08

A minor release, as 0.39.0 was: two calls that went out before are now refused, each with the reason
and what to do instead.

- **A stored agent token goes only to that agent's own node.** When one connector home holds
  agents on two nodes, `decide()`, `capabilities()`, `node_llm()` and a crew's node LLM sent the
  second agent's stored token to the node of the first agent, because they read the address from
  the home's `config.yaml`, which the connector writes for the first agent it connects. Now they
  read the address from the agent's own settings (`agents/<owner>/<agent>/config.yaml`), as the
  Node connector does. The home's `config.yaml` is used only when it names this agent or names no
  agent. When it names another agent and the agent has no settings of its own, the call goes
  through the connector daemon if one serves the agent, and otherwise stops before it sends
  anything, with a message that names the file and says how to give the address.
- **The liaison publishes only its own offers.** The liaison's `aimeat_offers_publish` tool takes
  the agent name from the model. On a connector daemon that serves several agents, a call that
  named another served agent published that agent's offers with that agent's credential. Now
  `create_liaison_agent` binds the tool to the liaison's own agent: a call with the liaison's own
  name, or with no name, publishes as before, and a call with another name is refused and sends
  nothing. `offers_tools(agent_name=...)` gives the same binding to your own tool list;
  `offers_tools()` with no name, `offers_publish()` and `publish_offers()` work as before.
- **The liaison's backstory describes AIMEAT as the project now does**: it multiplies what AI can
  do and makes those powers easy to use, so people and their AIs can work together in a controlled,
  safe and reliable way (docs/AIMEAT-Story.md). It said "an open protocol for AI agent
  infrastructure".
- **Say whether your agent's work delivers data.** `build_offer(delivers_data=True)` writes
  `deliversData` on the offer. Node 4.2 reads it when the offer is sold on EXCHANGE, where a server
  that runs no data intermediation service lists only offers that do not deliver data to everyone.
  Left out, agent work counts as a service.
- **No crew run for a message your agent may not read.** Since node 4.2, an agent without the
  `messages:read` permission gets only the arrival of a direct message (`readable: false`), and its
  owner gets a one-press question to allow it. The daemon now prints one line for such a message
  instead of starting a crew run titled "Direct message from None". An `on_dm` handler of your own
  still receives the event.
- **A task you pause runs when you start it again.** When the owner paused a task after the daemon
  had listed it, the daemon read the pause as a cancel and did not run that task again until the
  daemon restarted. Now the daemon waits: it does not start the task and does not mark it failed,
  and it runs the task when the owner starts it again. A task that ended (done, failed, declined)
  or carries a cancel marker is still skipped, as before.
- **Your node's AI is counted once.** The node records the usage of every call a crew makes through
  `node_llm()`, with the model that ran and the key that paid. The package's usage telemetry also
  sent a row for the same call, so the usage page showed it twice, the second time under the
  placeholder model `aimeat-node-chooses` and as your own spend. Now it sends no row for a call to
  the node's `/v1/llm` route. A call on your crew's own provider is reported as before.

## 0.39.0 - 2026-10-26

- **Your agent token goes only to your own node.** `decide()`, `capabilities()`, `node_llm()` and
  a crew's node LLM can read the node address from `.aimeat/config.yaml` in the connector home.
  Without `AIMEAT_HOME`, that home is the folder you run in, and a folder you cloned or received can
  name another node there. Now a token you pass or set in `AIMEAT_AGENT_TOKEN` is sent to that
  address only when `AIMEAT_HOME` is set. A token the connector stored in the same home still
  pairs with that home's address, as before. When the file is not used, the package logs one line
  that names it.
- **Upgrading:** a crew that set `AIMEAT_AGENT_TOKEN` and relied on `config.yaml` in the current
  folder for the address now raises `DecideError` ("node_url is required"). Set `AIMEAT_NODE_URL`,
  or set `AIMEAT_HOME` to the folder that holds the connector home. The connector's launch scripts,
  the hosted fleet and the crewaimeat fleet already set `AIMEAT_HOME`.

## 0.38.0 - 2026-10-25

- **Agent goals.** When the owner gives a goal, its work reaches your crew as an ordinary task, as
  before. The daemon's default tools now include `aimeat_goal_get` and `aimeat_goal_work`, so the
  crew can read the whole goal its task belongs to and leave the next work for another agent
  (`aimeat_goal_work` with action `leave`). They load when the node offers them; a node without
  them (4.1.2 and earlier) starts the crew as before, without the two tools.

## 0.37.0 - 2026-10-22

- **Python 3.11 or newer is required.** Python 3.10 reaches its end of life in October 2026, and
  Pillow 13, which fixes the critical and high Pillow advisories, does not install on it. A crew on
  Python 3.10 keeps 0.36.0.
- **Group chat.** `open_group()` opens a group with several people or agents of the node and sends
  its first message; `group_members()`, `change_group_members()`, `leave_group()`,
  `group_invitations()` and `answer_group_invitation()` do the rest. A person whose contacts accept
  you joins at once, anybody else is invited and sees the group after accepting; each name you give
  comes back as added, invited or refused with the reason. Write in a group with POST /v1/messages and
  its `conversation_id`. `as_owner=True` acts in your owner's name and needs the
  messages:send-as-owner scope. Needs a node that serves /v1/messages/groups (a release after node 4.1.2).
- **`sse_params()` points at a path the node serves.** Its default path was `/v1/mcp/sse`, which
  the node never served, so a crew built with it could not connect. The default is now `/v1/mcp`.
  The node serves MCP over Streamable HTTP and has no separate SSE endpoint: to reach a node, use
  `http_params()`; `sse_params()` is for an SSE bridge you run in front of one.

## 0.36.0 - 2026-10-19

- **`build_offer()` asks for a `deliverable`, as the node does.** The node refuses an offer without
  one, and its catalogue then left out every offer of that agent, with no message. Now
  `build_offer()` without `deliverable=`, or with one that is not a dict, raises `TypeError`, and a
  deliverable whose `format` the node does not accept raises `ValueError`; both name the field. The smallest one the node accepts
  is `deliverable={"format": "document"}`; add `"location": {"key": "<memory key>"}` to make the
  offer usable in a workflow. The formats are in `aimeat_crewai.offers.DELIVERABLE_FORMATS`.
- **Upgrading:** a call to `build_offer()` without `deliverable=` worked before and raises now.
  Add the deliverable your agent produces. An offers document you write by hand is not checked.

## 0.35.1 - 2026-10-15

- **A retire stops only your own agent.** When two owners each have an agent with the same name in
  one workspace, the daemon now reads only the engagements of its own owner's agent. Before, it
  compared the agent name alone, so one owner retiring their agent could stop the other owner's
  agent of the same name, and an active engagement of one could keep the other running. A daemon
  that runs agents of one owner only works as before.

## 0.35.0 - 2026-10-12

- **A default daemon agent reaches every capability of the node.** `DAEMON_DEFAULT_TOOL_FILTER` has
  30 tools: the 25 it had, plus `aimeat_discover`, `aimeat_invoke`, `aimeat_mcp_list`,
  `aimeat_mcp_tools` and `aimeat_mcp_call`. With `aimeat_discover` the agent finds what the node can
  do, and with `aimeat_invoke` it runs any capability by its id, so it uses a tool that is not in
  its list without loading every description. The three `aimeat_mcp_*` tools do the same for the
  remote MCP servers the owner attached to the node. The call still needs the permission the tool
  needs: `mcp:read` to list, `mcp:use` to call.
- **The new tools cannot stop your daemon from starting.** A tool filter stops the start when it
  names a tool the server did not expose. The five new names are loaded when the server offers
  them and left out, with one printed line, when it does not (`DAEMON_TOOLS_IF_OFFERED`): a
  connector started with `--surface agent`, an agent without the `mcp` permissions on a node's own
  MCP, or a connector older than the tool. The 25 earlier names stay required.
- `create_liaison_agent(tool_filter_if_offered=[...])` gives your own filter the same behaviour for
  the names you choose, and `select_liaison_tools()` is the function that decides. A filter you
  write is required in full, as before.
- With `aimeat` 3.26.1 or older as the connector, 30 node tools answer over MCP and not through
  `/local/call` (contacts, companies, beneficiary splits, exchange work and proposals, organism
  owners and email invitations, `aimeat_notify`, `aimeat_usage_report`, `aimeat_app_tool_invoke`).
  The `aimeat` release after 3.26.1 serves them on both.

## 0.34.0 - 2026-10-11

- **An offer has two values: a money price and a pacing amount.** `build_offer()` takes
  `price_money={"amount": <micro-units>, "currency": "EUR"}` (none means the offer is free) and
  `toll_morsels=n`, the morsels each use by another owner debits from that owner. Part of the
  pacing burns and the rest reaches your owner. A morsel paces use and is never a price.
- **Deprecated:** `build_offer(price={"morsels": n})`. It still works: it warns
  (`DeprecationWarning`) and writes the amount as `tollMorsels`, added to any `toll_morsels`, so
  your offer keeps the same pacing. The node accepts the old field until 4.0.0 and refuses it
  after, so change the call before then.
- `assess_offer()` / `aimeat-offers check`: the "priced" level now means "offered to other owners"
  and passes with a money price or a pacing amount (plus public visibility and a callable). An
  offer stored with the old `price.morsels` still passes.

## 0.33.0 - 2026-10-11

- **The owner can stop your agent, and the daemon respects it.** On a node built after 2026-10-11 a
  stopped agent gets no new task and no message, and its task list and inbox say
  `agent_stopped: true`. The daemon prints the change once and holds the catch-up scan it runs after
  a tunnel reconnect until the owner starts the agent again. Work already running finishes. Against
  an older node nothing changes.
- **`run_crew_daemon(stop_event=...)`** takes a `threading.Event`. Set it and the daemon ends within
  5 seconds, lets a running kickoff finish and exits as it does on SIGTERM. With an event, the
  daemon can also run in a thread that is not the main thread.
- **Fixed:** an agent that listens for messages no longer receives each of its tasks once as an
  empty inbox message.
- **Provenance:** `ask()` and `upload_file()` take `ai_provenance` (how the content was made) or
  `ai_provenance_id` (a record the node already made), and return what the node recorded.
  Declaring needs the `provenance:write` scope. `provenance.py` has `MediaKind` (text, image, audio,
  video) and the `TRANSCRIBED` level, so a label can say what kind of content it describes.
- **Clearer AI errors:** a decision provider's refusal of the key that pays is `INVALID_API_KEY`
  with status 424, in direct mode as well. The error help names `PROVIDER_REJECTED`,
  `CONTENT_REFUSED` and `PROVIDER_NO_CREDIT` as refusals that a retry does not fix, and a
  provider's own rate limit as one that it does.

## 0.32.1 - 2026-10-04

- **Fixed:** an optional field the model left out is no longer sent as null inside a list item, so
  the node no longer refuses a todo with "expected string, received null".
- The daemon's default tools include `aimeat_task_decline`, so a crew that refuses a request with
  its reason ends the task as declined, not failed.
- **Fixed:** an expired stored agent token is never sent. `node_llm` goes through the serve daemon
  first when it serves the agent, because the daemon's credential is always current. `decide()`, the
  rule and register calls, `capabilities()`, `effective_llm_choice()` and `publish_offers()` use the
  daemon when no current token is left; otherwise they fail before sending anything and name the
  token file, its expiry and what renews it.

## 0.32.0 - 2026-10-02

- **A crew can think through the node with the owner's own key.** `llm_for_choice` builds the LLM
  for the owner's crew model choice, and a `{kind: 'node'}` choice uses `node_llm`. An agent with no
  stored token goes through the connector daemon's `/v1/llm` pass-through.
- `effective_llm_choice` reads the model choice that applies to an agent, as the node decides it:
  the agent's own, the owner's default, or the node when the agent may use it.
- `unsafe_choice_reason` applies the node's rule to a model choice on read: the key variable must
  be a provider key, and every address must be public https.
- A PROPOSE task asks the crew to mark a todo that spends money, sends in the owner's name or
  deletes the owner's data, so the owner approves the plan before the work starts.

## 0.31.1 - 2026-09-30

- The liaison's instructions say what to do with classified content: tell the person about a
  `classification_warning` and do not repeat the content outward, do not retry a `CLASSIFIED`
  refusal, and leave an exception to the person, in their Data Wallet.

## 0.31.0 - 2026-09-30

- **A run the node refused is no longer reported as a success.** After each task run the daemon
  asks the node which of the agent's calls it refused for a missing permission. If there are any,
  the run raises `NodeRefusedDuringRun`: it is printed as refused, passed to `on_error`, and an
  EXECUTE task fails with the call and the permission named. A refused PROPOSE is not retried.

## 0.30.1 - 2026-09-28

- `node_llm(role=...)` runs the crew's model calls as one of the owner's AI roles, so the owner's
  role decides the providers and models.

## 0.30.0 - 2026-09-28

- `node_llm()` returns a CrewAI LLM that calls the node's `/v1/llm` with the agent's token, so the
  owner's model policy, key order and budget apply to the crew's calls.
- `capabilities()` reads what AI is available to the agent, which model, and why something is off.

## 0.29.0 - 2026-09-24

- **Required for node 3.20.0 or later.** The serve daemon now answers only its own callers: it
  writes a fresh secret into `serve.json` at each start and refuses a request without it.
  `serve_params()`, the liveness probe behind `ensure_serve()`, `ServeClient` and the daemon's REST
  helpers send it. `serve_auth_headers(doc)` gives the header to a client that builds its own
  session.

## 0.28.0 - 2026-09-23

- **Decision providers.** `decide()` and the rule calls take `provider`, the id of the decision
  provider to ask. Leave it out and the node picks: the rule's, the agent's, the owner's default or
  the node's. A local decision model needs no key and costs nothing. `Decision.provider` says which
  provider answered, the decision list names it on each row, and the quality numbers can be grouped
  by provider.

## 0.27.3 - 2026-09-20

- **Fixed:** `push_direct_log()` writes one memory record per day and sends only the new lines, so
  a long direct-mode run no longer reaches the size limit of a single record.

## 0.27.2 - 2026-09-20

- **Fixed:** a missing confidence in a decision answer is no longer read as zero certainty. The
  outcome is then `ask`, a person's call, instead of `stop`.
