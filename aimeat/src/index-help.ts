/**
 * @file src/index-help.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description CLI help text constants (top-level + connector) for the aimeat binary. Extracted from index.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 — `aimeat totp-reset --account <name>`.
 *   2026-12-26 — `connect call` names --expand-files and the fields where @file: expands without it (security review U7, item 6).
 *   2026-12-23 — `aimeat connect add --events json`, for a program that runs the sign-in.
 *   2026-12-21 — `aimeat connect anchor` (crewfive recommendation 09).
 *   2026-11-08 — The serve help names --agent and --owner (secaudit2026nov08b round 15).
 *   2026-11-07 — The first line describes the node as the story does (docs/AIMEAT-Story.md).
 *   2026-12-24 — backup and restore are of the whole server.
 *   2026-10-16 — backup and restore say the export is partial and name the operator token they need
 *     (--token or AIMEAT_OP_TOKEN) and --url (QA audit P6-07, F19b-01).
 *   2026-10-15 — The client help says --surface is used by claude-desktop only (feature-list audit #6).
 *   v1.1.11 — 2026-10-12 — The serve help names AIMEAT_RUNTIME_FEATURES.
 *   v1.1.10 — 2026-10-11 — The task-runner paragraph names the runner block's fields instead of
 *     docs/integrations/crewai.md, a repository file an installed CLI cannot open and which never
 *     described the block.
 *   v1.1.9 — 2026-10-10 — The serve help names the install id, AIMEAT_INSTALL_NAME and AIMEAT_RUN_MODES.
 *   v1.1.8 — 2026-10-09 — `aimeat config export --format consul --include-secrets`.
 *   v1.1.7 — 2026-09-30 — `--scopes` on the plain `aimeat connect` usage too, and what it does on a
 *     re-approval.
 *   v1.1.6 — 2026-09-30 — `aimeat connect add --scopes`.
 *   v1.1.5 — 2026-09-29 — The serve help says that from 3.20.0 the daemon refuses a request without
 *     the secret.
 *   v1.1.4 — 2026-09-28 — `aimeat init --install-set` and `--install-set-secrets`.
 *   v1.1.3 — 2026-09-26 — The serve help names 3.20.0 as the release that refuses a request without
 *     the secret; until then the daemon lets it in and names its caller once in its log.
 *   v1.1.2 — 2026-09-24 — `connect call` goes through the serve daemon when one serves the agent.
 *   v1.1.1 — 2026-09-24 — The serve help says every loopback request presents the secret from serve.json.
 *   v1.1.0 — 2026-09-24 — `aimeat connect tui` in the connector help.
 *   v1.0.0 — 2026-07-13 — Extracted from index.ts (max-file-lines)
 */

export const HELP_TEXT = `
aimeat — an AIMEAT node: it multiplies what AI can do, for people and their AIs working together

USAGE
  aimeat start [options]         Start the node
  aimeat serve [options]         Alias for start
  aimeat config                  Show all settings and their current values
  aimeat config export [opts]    Export config (--format env|ini|json|consul)
  aimeat config import [opts]    Import config to database (--file <path> | --from consul)
  aimeat validate                Validate configuration (env, files, database)
  aimeat check                   Alias for validate
  aimeat init                    Interactive config wizard (generates .env, .ini, or .json)
  aimeat init --install-set <f>  ...and the node applies that install set at start-up
                                 (--install-set-secrets <f>: its secret config values)
  aimeat update                  Re-scaffold runtime files (safe update)
  aimeat join [URL] [--tier T]   Join another AIMEAT server (T: contact, visiting or member)
  aimeat maintenance on [MSG]    Enable maintenance mode (optional message)
  aimeat maintenance off         Disable maintenance mode
  aimeat maintenance             Show maintenance status
  aimeat totp-reset --account <name>
                                 Take two-step sign-in off an account, on the server itself. For
                                 the only operator who lost the phone and the backup codes. The
                                 password still stands.
  aimeat connect [opts]          Connect an AI agent (device auth flow)
  aimeat connect client <id>     Point a chat client at this node in one command
                                 (goose | claude-code | cursor | vscode | claude-desktop):
                                 authorizes a dedicated agent, writes that client's MCP
                                 config, and leaves a launcher that supplies the token.
  aimeat connect add [opts]      Add another agent to the connector pool
  aimeat connect list            Show all connected agents
  aimeat connect remove <name>   Remove a connected agent
  aimeat connect serve [--surface <role>] [--http]
                                 Start MCP server (stdio). --surface appdev|agent|service|admin
                                 exposes only that purpose-scoped tool set (see "aimeat connect").
                                 --http runs a long-lived loopback daemon instead (one WS per agent
                                 + local /v1/mcp, REST proxy, push) -- for crews / many calls.
  aimeat connect acp [--agent <name>]
                                 Present this agent to a code editor over the Agent Client
                                 Protocol (stdio). The editor spawns it; a prompt there becomes
                                 a task on the node, and what the agent reports comes back into
                                 the editor's chat.
  aimeat connect status          Show agent connection status
  aimeat connect inbox           Check message inbox
  aimeat connect tasks           List assigned tasks
  aimeat connect send [opts]     Send a message (--to GAII --body "text")
  aimeat connect docs [module]   View agent handbook / module docs
  aimeat connect refresh         Re-download skill bundle
  aimeat connect logout          Remove stored credentials
  aimeat seed                    Seed example packages (digital signage, etc.)
  aimeat screenshot-worker [opts] Backfill missing app screenshots (operator; uses system Edge/Chrome)
  aimeat backup  [FILE]          Back up the whole server into one file: the database, the stored
                                 files, the server's key and its settings. The server may run.
                                 Without FILE it goes into the backup folder (AIMEAT_BACKUP_DIR).
                                 --password <pw> or AIMEAT_BACKUP_PASSWORD protects the file.
  aimeat restore <FILE>          Put a backup back; also on a new machine. Stop the server first.
                                 What was there is kept in the backup folder, so you can go back.
                                 An account erased after the backup stays erased. To undo a wrong
                                 erasure: --with-erased-accounts (on the server itself only).
                                 --url <server> does either on a running server, with an operator's
                                 token: --token <token> or AIMEAT_OP_TOKEN.

START OPTIONS
  --db <type>              Storage type: postgres-kysely, sqlite, memory
  --db-url <url>           Database connection URL (PostgreSQL)
  --db-path <path>         SQLite database file path
  -p, --port <port>        HTTP port (default: 40050)
  --node-id <id>           Node identity string
  --admin-password <pw>    Operator admin secret
  -c, --config <path>      Config file path (JSON)
  --consul <url>           Enable Consul and set URL (e.g., http://consul:8500)
  --consul-prefix <prefix> Consul KV prefix (default: aimeat/config)
  --consul-token <token>   Consul ACL token
  -h, --help               Show this help
  -v, --version            Show version

CONFIG EXPORT OPTIONS
  --format <fmt>           Output format: env, ini, json, consul
  --include-secrets        consul only: also write the secret settings (AI keys, TURN) to Consul KV

CONFIG IMPORT OPTIONS
  --file <path>            Import from file (.env, .ini, or .json)
  --from consul            Import from Consul KV into database

QUICK START
  1. Run "aimeat init" to create a config (interactive wizard)
  2. Run "aimeat validate" to check for problems
  3. Run "aimeat start" to launch the node

MIGRATION: .env to database
  1. aimeat start --db postgres-kysely --db-url postgresql://localhost:5432/aimeat
  2. aimeat config import --file .env
  3. Manage config via admin dashboard (changes persist to database)

CONFIG SOURCES (highest priority first)
  1. CLI args (--port, --db, etc.)
  2. Database (admin dashboard changes, persistent)
  3. Consul KV (fleet management, live reload)
  4. aimeat.ini / aimeat.json (in working directory)
  5. .env file / environment variables
  6. Built-in defaults

MULTIPLE ENVIRONMENTS
  aimeat init creates .env (default) or named config files.
  Use config files to manage multiple environments on one machine:
    aimeat start --config production.json
    aimeat start --config staging.json
`;

export const CONNECT_HELP_TEXT = `
AIMEAT Agent Connector

USAGE
  aimeat connect client <goose|claude-code|cursor|vscode|claude-desktop> [options]
      Point a chat client at this node in ONE command: authorize a dedicated agent
      into its own connector home, write that client's MCP config (merging, never
      replacing what is already there), and leave a launcher that supplies the
      token at run time so it is never written to a config file.
      Options: --url --owner --agent --workdir --home --surface --name --reuse
      (--surface is used by claude-desktop only; the other clients get the full toolset)
      e.g. aimeat connect client goose --url https://aimeat.io --owner alice

      Interactive clients reach the node over its HTTP MCP endpoint (/v1/mcp).
      Claude Desktop is the exception: its config file cannot contain a remote URL,
      so it is wired through the local connector over stdio.

  aimeat connect --url <node-url> --owner <owner> [--agent <name>] [--mode <mode>] [--scopes <list>] [--events json]
      Authenticate an AI agent with OAuth device authorization. --scopes names
      the permissions the agent asks for, comma-separated; the owner sees them
      on the consent screen. Without it a new agent gets the default set,
      which cannot take work. On a re-approval of an existing agent the
      consent screen starts from this list, so name every permission the
      agent should keep. --events json asks nothing on the terminal and also
      prints the approval address and the result as lines that start with
      AIMEAT-EVENT, for a program that runs this command.

  aimeat connect anchor --url <node-url> --owner <owner> [--name <anchor-name>]
      Give this computer an anchor: a holder of the connector's connection that
      is not a working agent. It takes on the agents the owner approves for this
      computer and does nothing else, and its key stays here, so it has no token
      to run out. Needs the owner's token: --owner-token-file <file>, or
      --owner-token <token>.

  aimeat connect serve [--surface <appdev|agent|service|admin>] [--http]
      Start the local MCP server for the connected agent. Configure your AI
      runtime to launch this command so it can see AIMEAT tools.
      --surface restricts the exposed tools to one purpose-scoped set (focuses
      the agent, fewer tools = less confusion). Omit for the full toolset.
      e.g. aimeat connect serve --surface agent

      --agent <name or identity> [--owner <owner>] serves that one agent in
      stdio mode: tool calls are made with its credential only. Without it,
      every agent in the connector home is served and a call picks one by
      agent_name.
      e.g. aimeat connect serve --agent company-crew

      --http (a.k.a. --daemon) runs a long-lived loopback daemon on 127.0.0.1
      instead of the default stdio transport. It holds ONE persistent WebSocket
      per agent to the node (forward API calls + realtime task delivery, no
      polling) and exposes a local Streamable-HTTP MCP endpoint (/v1/mcp), a
      REST proxy (/v1/*), and a long-poll push surface (/local/tasks/next),
      advertised via the discovery file <AIMEAT_HOME>/serve.json. Every request
      sends "Authorization: Bearer <secret>" with the secret from serve.json,
      which is new at every start; a request from a web page is refused. From
      aimeat 3.20.0 the daemon refuses a request without the secret (401).
      Prefer this for CrewAI crews / clients that make many calls; the default
      stdio mode stays for one-shot and CI/serverless use.
      e.g. aimeat connect serve --http

      The daemon tells the node which installation it is: an id kept in
      <AIMEAT_HOME>/install-id, and a name. The name is this computer's host
      name unless AIMEAT_INSTALL_NAME is set, and the owner sees it in their
      list of connectors, where they can replace it with a name of their own.
      e.g. AIMEAT_INSTALL_NAME="Office server" aimeat connect serve --http

      The daemon also says how its runtime runs agents. It says "spawn" (a
      worker per piece of work). A runtime that keeps agents running sets
      AIMEAT_RUN_MODES=spawn,resident when it starts the daemon.

      A runtime also names what it can do beyond running tools, with
      AIMEAT_RUNTIME_FEATURES (for example record_spaces: it starts an agent
      when a record is published in a workspace the agent watches). The owner's
      pages offer such an agent only for a computer that says so.

  aimeat connect tui [--once] [--interval <ms>] [--no-color]
      Watch the running serve daemon in the terminal: how long it has run,
      its CPU and memory, traffic to the node and from local clients, every
      agent's connection, and the deliveries as they arrive. Tab shows the
      selected agent's open tasks or inbox, read from the node. It only
      reads, so it is safe beside a running crew. --once prints one frame.

  aimeat connect status
      Show the connected agent, owner, node, and token status.

  aimeat connect inbox
      Show pending agent messages.

  aimeat connect tasks
      List assigned tasks.

  aimeat connect send --body "message"
      Send an outbound message from the connected agent.

  aimeat connect docs [module]
      Print the agent handbook or one module: tasks, messages, work, services,
      memory, activity, social, collaboration, appdev, or mcp.

    aimeat connect tools [--json]
      List shell-callable AIMEAT tools for runtimes without MCP access.

    aimeat connect schema <tool-name>
      Print JSON input metadata for a shell-callable tool.

    aimeat connect call <tool-name> --json input.json
      Call a shell-callable tool. When a serve daemon in this connector home
      serves the agent, the call goes through it; otherwise it goes to the
      node with the agent's current credential. Use --stdin to read the JSON
      object from standard input. A value "@file:<path>" is replaced by the
      file's text in the fields whose schema says so (an app's content, a
      manifest); --expand-files replaces it in every field.

  aimeat connect refresh
      Re-download and extract the local skill bundle.

  aimeat connect logout
      Remove stored credentials for the configured agent.

  aimeat connect add [--url <node-url> --owner <owner> --agent <name>] [--mode <mode>] [--scopes <list>]
      Alias for the default \`aimeat connect\` flow -- adds another agent to
      the connector so a single \`aimeat connect serve\` process can serve
      multiple agents (e.g. one Claude Code interactive agent plus several
      CrewAI task-runner agents) from one local MCP server.

      --mode <mode>   one of: autonomous | interactive | task-runner | coordinator | workstation
                      Default: interactive. Use task-runner for CrewAI crews
                      / triggered workers -- the agent gets the reduced
                      5-step Hello Integration (no commands, no test task,
                      no test message) and is treated as a subprocess
                      target. You must still add a \`runner:\` block to
                      ~/.aimeat/agents/<name>/config.yaml to wire the
                      subprocess; mode alone does not configure execution.
      --scopes <list> the permissions the agent asks for, comma-separated,
                      e.g. task:read,task:write,agent:write. The owner sees
                      them on the consent screen. Without it the agent gets
                      the default set, which cannot take work.

  aimeat connect list
      Show every agent registered with the connector, including their mode
      (interactive vs task-runner) and which one is marked as primary.

  aimeat connect remove <agent-name> [--owner <owner>]
      Remove an agent's stored token and per-agent config. \`--owner\` is only
      needed if the same agent name exists under multiple owners.

SURFACES (--surface <role>)
  A surface is a purpose-scoped tool set. Pick the one that matches what this
  agent is for — fewer, focused tools = less confusion, less context, fewer
  mistakes. The same surfaces are served remotely at <node>/v2/mcp/<role>.

    agent    The owner's personal agent (DEFAULT choice for most setups).
             Memory, tasks, messages, knowledge, discovery, board reading.
    appdev   Build & publish apps, extensions, and cortex for the node
             (e.g. an MCP in VSCode). Storage + component tools only.
    service  Provide a service / do marketplace: boards, work queue, wallet,
             capabilities, organisms.
    admin    Operator/owner governance: node admin, moderation, sharing
             groups, consent, agent mode/tags.

  Omit --surface for the full toolset (everything). Each surface has its own
  handbook — call aimeat_handbook_get with surface:"<role>" (or GET
  <node>/v1/agents/me/handbook/surface/<role>) to read how to operate it.
  e.g.  aimeat connect serve --surface agent

EXAMPLES
  aimeat connect --url http://localhost:40050 --owner happyadmin --agent hermes
  aimeat connect serve --surface agent
  aimeat connect add --agent marketing-crew --mode task-runner --url http://localhost:40050 --owner happyadmin
  aimeat connect list
  aimeat connect serve
  aimeat connect docs tasks
  aimeat connect call aimeat_onboarding_status

NOTES
  MCP tool names such as aimeat_handbook_get are not terminal commands. They
  appear inside an AI runtime after it attaches to \`aimeat connect serve\`.

  Multi-agent: \`aimeat connect serve\` loads every token in ~/.aimeat/tokens/
  and exposes one MCP surface for all of them. In multi-agent mode, MCP tool
  calls accept an optional \`agent_name\` parameter; when omitted, the agent
  marked \`primary: true\` in its per-agent config (~/.aimeat/agents/{name}/
  config.yaml) is used. The first agent connected is marked primary by default.

  Task runner: add a \`runner:\` block to a per-agent config to turn that agent
  into a subprocess runner. When a task arrives for it, the connector launches
  the configured executable with the task prompt provided via env vars and
  posts whatever the subprocess prints (or writes to a file) as the task
  completion summary. The block takes command (required), args, cwd and
  timeout_seconds (default 3600); the prompt arrives in AIMEAT_TASK_PROMPT and
  the task id in AIMEAT_TASK_ID. A CrewAI crew is better run with the
  aimeat-crewai package's own daemon: see the node skill add-a-crew-agent.
`;
