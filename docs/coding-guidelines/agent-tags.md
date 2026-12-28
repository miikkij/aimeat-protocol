# Agent Tags & Modes

Agents have two distinct metadata mechanisms for owner-side classification: **mode** (fundamental agent type) and **tags** (free-form owner labels). They do different jobs and are in different fields. Do not collapse them.

## Mode (fundamental type)

Field: `AgentRecord.mode: 'autonomous' | 'interactive' | 'task-runner' | 'coordinator' | 'workstation'`.

Set at registration (`POST /v1/agents/device-authorize`, body field `mode`) and changed later by the owner, or by one of the owner's agents that holds `agent:write` (`PATCH /v1/agents/:name/mode` or MCP tool `aimeat_agent_mode_set`). The union is closed -- agents cannot pick arbitrary modes.

| Mode | Definition | Hello Integration |
|------|-----------|---------|
| `autonomous` | Runs continuously, decides when to act, monitors environment (Hermes, OpenClaw, Auto-GPT-style). | Full 18-step flow (12 required + 6 optional) |
| `interactive` | Responds to user requests in a chat or IDE session (Claude Code, Cursor, Cline, Falcon). | Full 18-step flow (12 required + 6 optional) |
| `task-runner` | Triggered by a task, runs it, exits. No interactive command surface, no continuous presence (CrewAI crews, Inngest-style workers). | Reduced 9-step flow (7 required) -- `authenticate`, `identify_platform`, `install_skill`, `report_capabilities`, `accept_test_task`, `complete_test_task`, `publish_config`, and the optional `set_avatar` and `capability_test`. The test-task pair is kept as the runner's smoke test; the omitted steps are not in the record at all -- not pending, not skipped. |
| `coordinator` | Orchestrates other agents (Claude Desktop with MCP, LangGraph supervisor, CrewAI Manager Agent). Treated as interactive for onboarding. | Full 18-step flow (12 required + 6 optional) |
| `workstation` | Node-visiting agent that runs in the user's own environment (VSCode, Claude Desktop) and uses MCP directly -- not node-resident, so it has no runtime config, slash commands, telemetry, or task queue. | Narrowest 6-step flow (4 required) -- `authenticate`, `identify_platform`, `report_capabilities`, `read_directives`, and the optional `set_avatar` and `capability_test`. The MCP round-trip it already made to authenticate + report capabilities is its smoke test, so no test task is created. The omitted steps are not in the record at all. |

Existing agents (created before this field existed) default to `interactive` -- they already went through the full flow. New agents declare a mode at registration; if omitted, the server treats it as `interactive`.

## Run mode (how the agent is run)

Field: `AgentRecord.runMode: 'spawn' | 'resident' | null` (`src/storage/types/identity.ts`). `spawn` means the agent is data on the node until work arrives, and its runtime starts a worker for the job; `resident` means the runtime keeps the agent running. The node stores and shows the value and does not enforce it: only the runtime can honour it. Absent means nobody has said, which is not the same as `spawn`; `null` on an update clears it. The owner sets it with `PATCH /v1/agents/:name/run-mode` (body `{ run_mode }`, needs `agent:write`) or the MCP tool `aimeat_agent_run_mode_set`. A runtime reads its roster with `GET /v1/agents?run_mode=spawn`. Run mode and mode are independent: mode says what kind of agent it is, run mode says how its process lives.

## Tags (owner labels)

Field: `AgentRecord.tags: string[]`. Each tag is a lowercase string matching `^[a-z0-9][a-z0-9._:-]{0,63}$` (colons allowed, `@` excluded), max 20 tags per agent.

### Conventions

The UI doesn't enforce these prefixes -- they're a convention so groups of agents stay grouped automatically. Owners are free to invent their own.

| Prefix | Purpose | Example |
|--------|---------|---------|
| `crew:<name>` | Agent belongs to a multi-agent crew. | `crew:marketing-001` |
| `source:<name>` | Agent's underlying runtime/framework. | `source:crewai`, `source:hermes`, `source:claude-code` |
| `role:<name>` | Agent's role within a crew. | `role:researcher`, `role:editor` |
| `project:<name>` | Agent is dedicated to a specific project. | `project:comicland-v2` |

Common combos: `crew:* + role:*` lets the owner see "everyone in the marketing crew" and "all researchers across crews" with a single tag filter.

### Setting tags

- UI: Data Access tab on the expanded agent card.
- MCP: `aimeat_agent_tags_set` -- replaces the tag list.
- REST: `PATCH /v1/agents/:name/tags` body `{ tags: string[] }`.

**Auth: same-owner.** The owner may tag any of their agents. An agent may set tags on
itself without any scope, and on a same-owner sibling only when it holds `agent:write`
(`requireScopeUnlessSelf('agent:write')` on `PATCH /v1/agents/:name/tags` in
`src/routes/agents/profile-metadata.ts`; the rule is `src/auth/self-or-scope.ts`).
Cross-owner is rejected. Crew scaffolds rely on this to self-tag (e.g. `concierge`,
`web-search`, `vision`) on every start, which feeds tag-based discovery/matching. Contrast
with **mode**, which needs `agent:write` even on the agent's own record (`PATCH /mode`).

> Validation: tags match `^[a-z0-9][a-z0-9._:-]{0,63}$`: lowercase alphanumerics plus `.`, `_`,
> `:`, `-`. Colons are allowed so the `prefix:value` facets above (`source:crewai`, `role:editor`)
> validate and compose with `aimeat_discover`'s `tags` CSV filter (`tags=source:crewai,role:editor`,
> AND semantics). `@` is excluded so a tag can never be mistaken for a GAII.

Empty array clears all tags. Sending an unchanged list is a no-op.

## UI behaviour (Your Agents tab)

- **Mode badge** on every card (collapsed + expanded), distinct color per mode.
- **Tag chip strip** above the capabilities row on expanded cards.
- **Filter bar** at the top of the list: each unique tag becomes a clickable chip. Multi-select = AND filter (agent must have *all* selected tags). A "Clear" link appears when any tag is active.
- **Group-by selector** with three options: `none` (default flat list), `custom` (the owner's own groups), `mode` (one section per mode in canonical order: autonomous, interactive, task-runner, coordinator, workstation).

Tags filter the list and do not group it, so each agent is in the list once. The filter applies before grouping. Filtering to a tag and then grouping by mode shows the mode breakdown of just that tag's agents.

## Don't

- Don't give tags semantics the backend depends on (e.g. don't gate scopes by `tag === 'admin'`). Tags are owner UI labels only.
- Don't use mode for grouping things tags should handle (which crew, which project). Mode is one of five, tags are free-form.
- Don't add another mode without a corresponding doc + UI + onboarding-step decision in the same change.
