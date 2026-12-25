/**
 * @file server.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP server entry point. Loads every credential from
 *   `~/.aimeat/tokens/`, builds an AgentRegistry, registers all MCP tools +
 *   resources against that registry, then either connects the stdio transport
 *   (default — preserved for CI/serverless) or, with `--http`/`--daemon`,
 *   starts the loopback serve daemon (mcp/local-server.ts): one persistent
 *   tunnel WS per agent, local Streamable-HTTP MCP + REST proxy + long-poll
 *   push surface on 127.0.0.1, discovery file at `<AIMEAT_HOME>/serve.json`.
 *
 *   Single-agent UX: when only one credential is loaded, MCP tools accept an
 *   optional `agent_name` parameter that defaults to the only loaded agent.
 *   Multi-agent UX: when 2+ are loaded, tools require `agent_name` and the
 *   registry returns a helpful error listing the available names.
 *
 * @structure
 *   1. Load all agents via `loadAllAgents()`
 *   2. Build AgentRegistry with one AimeatClient per agent
 *   3. `buildMcpServer()` — McpServer with tools (surface-filtered) + resources
 *   4. Daemon mode → runServeDaemon (tunnel transport, push, no upstream poll)
 *      Stdio mode → per-agent pollers + serveStdio (both MCP eras)
 *
 * @usage Called by `aimeat connect serve`.
 *
 * @version-history
 *   2026-11-25 -- Every tool declares the largest text result the client accepts in its `_meta`
 *     (mcp/declared-answer-size.ts), in every surface role.
 *   2026-11-08 -- Stdio mode with --agent (and --owner) serves and polls for that agent only, so a tool
 *     call's agent_name cannot pick another credential in the home; an --agent the home does not hold
 *     stops the start. No --agent, and the daemon, are unchanged (secaudit2026nov08b round 15).
 *   2026-10-25 -- A runner or wake command nobody connected through the connector does not run, and
 *     the start says so in one line per command (command-trust.ts; secaudit2026oct22, lead 4763).
 *   2026-10-20 -- Stdio mode serves through serveStdio: a 2025 client keeps the initialize handshake,
 *     a 2026-07-28 client is served statelessly (MCP SDK v2 migration step 10).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-12-25 -- An answer with text another account wrote carries the node MCP's notice
 *     (../../../mcp/others-text-notice.ts).
 *   2026-10-20 -- Only registerTool is patched; a tool() call throws while the surface registers (MCP SDK v2 migration, step 3).
 *   2026-10-04 -- A null for an optional field that refuses null reads as the field left out.
 *   2026-09-27 -- A call to a tool that moved into aimeat_app_manage answers TOOL_MOVED with the new call.
 *   v1.9.4 -- 2026-05-28 -- Update connector guidance and fail missing credentials without a stack trace
 *   v2.0.0 -- 2026-05-29 -- Multi-agent serve: registry-driven, per-agent poller, task-runner hook
 *   v2.1.0 -- 2026-05-30 -- v2 purpose-scoped surfaces: `--surface <appdev|agent|service|admin>`
 *     registers only that surface's tool allowlist (shared catalog/surfaces.ts); default 'all'.
 *   v2.2.0 -- 2026-06-10 -- Phase 4: `--http`/`--daemon` loopback daemon mode;
 *     extracted buildMcpServer() so the daemon creates one per local MCP session.
 *   v2.3.0 -- 2026-09-26 -- The daemon warns once at start when other accounts on the computer can
 *     read the connector home (../home-access.ts). It changes no permission (secaudit 2026-09, N7).
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { McpServer } from '@modelcontextprotocol/server';
import { loadAllAgents, getConfigDir, type LoadedAgent } from '../config.js';
import { heldNotices } from '../command-trust.js';
import { checkConnectorHome } from '../home-access.js';
import { buildRegistry, type AgentRegistry } from '../agent-registry.js';
import { registerAllTools } from './tools/index.js';
import { answerMovedTools } from '../../../mcp/moved-tools-answer.js';
import { treatNullAsAbsent } from '../../../mcp/null-as-absent.js';
import { withDeclaredAnswerSize } from '../../../mcp/declared-answer-size.js';
import { withOthersTextNotice } from '../../../mcp/others-text-notice.js';
import { CLIENT_RESULT_CEILING_CHARS } from '../../../models/answer-budget.js';
import { getAimeatToolDefinition } from '../../../tool-catalog/definitions.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { registerResources } from './resources.js';
import { startPollerForAgent } from './poller.js';
import { isRunner } from '../task-runner.js';
import { toolsForSurface, isV2Role, V2_ROLES, type SurfaceRole } from '../../../tool-catalog/surfaces.js';

/**
 * The agent an answered call was made as, chosen as dispatch-tools.ts chooses it: `agent_name` names it,
 * except on a tool whose own input that field is.
 */
function callingAgent(registry: AgentRegistry, tool: string, input: unknown): string {
  const own = 'agent_name' in (getAimeatToolDefinition(tool)?.input ?? {});
  const named = (input as { agent_name?: string } | undefined)?.agent_name;
  return registry.resolve(own ? undefined : named).gaii;
}

/**
 * Build a fully tool-registered MCP server for the given surface role. The
 * stdio path builds exactly one; the loopback daemon builds one per
 * Streamable-HTTP session (mirrors how the node's /v1/mcp works).
 */
export function buildMcpServer(role: SurfaceRole | 'all', registry: AgentRegistry): McpServer {
  const mcp = new McpServer({
    name: role === 'all' ? 'aimeat-connect' : `aimeat-connect-${role}`,
    version: '0.1.0',
  });
  // A null sent for an optional field the client left out reads as left out (mcp/null-as-absent.ts).
  treatNullAsAbsent(mcp);

  type ToolFn = (...args: unknown[]) => unknown;
  const patchable = mcp as unknown as { tool: ToolFn; registerTool: ToolFn };
  const origRegister = patchable.registerTool.bind(mcp) as ToolFn;
  // The node holds the size of an answer (its setting mcp.tool_answer_chars) and this server passes
  // the node's answer on, so each tool declares the largest text result the client accepts: the
  // client then holds no lower limit of its own (../../../mcp/declared-answer-size.ts).
  // An answer with text another account wrote is marked as on the node MCP (mcp/others-text-notice.ts).
  // The connector does not know who is in an organism, so an organism's content is marked for everyone.
  const declaredRegister = withOthersTextNotice(
    withDeclaredAnswerSize(origRegister, () => CLIENT_RESULT_CEILING_CHARS),
    { owner: (name, input) => ownerGhiiOf(callingAgent(registry, name, input)) },
  );
  if (role === 'all') {
    patchable.registerTool = declaredRegister;
    registerAllTools(mcp, registry);
    patchable.registerTool = origRegister;
  } else {
    // Filter registration to the surface allowlist by patching registerTool for the duration. Every
    // tool registers through registerTool (the MCP SDK v2 form); a tool() call would skip the
    // allowlist, so it throws instead of registering.
    const allow = toolsForSurface(role);
    const origTool = patchable.tool;
    const gate = (name: string) => allow.has(name);
    patchable.tool = (...a: unknown[]) => { throw new Error(`the tool() form is not used here (${String(a[0])}): register with registerTool`); };
    patchable.registerTool = (...a: unknown[]) => gate(a[0] as string) ? declaredRegister(...a) : undefined;
    registerAllTools(mcp, registry);
    patchable.tool = origTool;
    patchable.registerTool = origRegister;
  }
  registerResources(mcp, registry);
  // A tool that became an action of another answers with the call that replaces it (mcp/moved-tools-answer.ts).
  answerMovedTools(mcp);
  return mcp;
}

/**
 * The one agent `--agent` (a bare name or a full identity) and `--owner` name, or the start stops
 * with a line that says what the home holds. A bare name two owners share needs --owner or the full
 * identity, the rule `registry.resolve` applies to a tool call.
 */
function namedAgent(loaded: LoadedAgent[], agent: string, owner?: string): LoadedAgent {
  const matches = loaded.filter(a => (a.gaii === agent || a.agent === agent) && (!owner || a.owner === owner));
  if (matches.length === 1) return matches[0];
  const held = loaded.map(a => a.gaii).sort().join(', ');
  if (matches.length === 0) {
    console.error(`Agent "${agent}"${owner ? ` of ${owner}` : ''} is not in the connector home at ${getConfigDir()}. It holds: ${held}.`);
  } else {
    console.error(`"${agent}" is the name of more than one agent in the connector home: ${matches.map(a => a.gaii).sort().join(', ')}. Pass --owner, or the full identity as --agent.`);
  }
  process.exit(1);
}

export async function runServe(flags: Record<string, string>): Promise<void> {
  const loaded = await loadAllAgents();
  if (loaded.length === 0) {
    console.error('No agents configured. Run: aimeat connect');
    process.exit(1);
  }
  const daemon = flags.http === 'true' || flags.daemon === 'true';
  // Stdio mode with --agent serves that agent only (a CrewAI liaison spawns `serve --agent <its
  // agent>`), so a tool call's agent_name cannot pick another credential in the home. The daemon
  // binds one agent per session already (local-mcp.ts), and without --agent every agent is served.
  const served = !daemon && flags.agent ? [namedAgent(loaded, flags.agent, flags.owner)] : loaded;
  // A runner or wake command nobody connected through the connector (it came with the folder) does
  // not run; one line names it and says that `aimeat connect` here connects it (command-trust.ts).
  for (const notice of heldNotices(served)) console.error(notice);

  const registry = buildRegistry(served);

  // v2 purpose-scoped surface: `aimeat connect serve --surface agent` registers ONLY that surface's
  // tools (same allowlist as the server /v2/mcp/<role>), so a local connector can offer the focused
  // appdev/agent/service surface. Default 'all' = the full connector toolset (unchanged).
  const surfaceFlag = flags.surface ?? flags.role ?? 'all';
  if (surfaceFlag !== 'all' && !isV2Role(surfaceFlag)) {
    console.error(`Unknown --surface "${surfaceFlag}". Use one of: all, ${V2_ROLES.join(', ')}.`);
    process.exit(1);
  }
  const role = surfaceFlag as SurfaceRole | 'all';

  // ── Daemon mode (Phase 4): loopback HTTP surface + one tunnel WS per agent ──
  // Only the daemon binds a port and writes the discovery file, so per-crew
  // stdio spawns (the default below) never collide with it.
  if (daemon) {
    const { runServeDaemon } = await import('./local-server.js');
    // The session's own registry, not the daemon's: it holds the one identity that session speaks
    // as, so every tool module's `registry.resolve()` has a single unambiguous answer.
    await runServeDaemon({ registry, buildMcp: (sessionRegistry) => buildMcpServer(role, sessionRegistry) });
    // One connector home is one trust domain. Checked once, after the start; it only warns.
    const homeWarning = checkConnectorHome(getConfigDir());
    if (homeWarning) console.error(homeWarning.message);
    if (registry.list().some(isRunner)) {
      console.error('SECURITY: runner.command in per-agent config is exec\'d on task arrival. Trust your ~/.aimeat/ contents.');
    }
    return;
  }

  // ── Stdio mode (default — preserved for CI/serverless) ──
  for (const entry of registry.list()) {
    startPollerForAgent(entry);
  }

  // serveStdio decides the era from the client's opening message and pins one server from the
  // factory for the connection: a 2025 client gets the initialize handshake exactly as before, a
  // 2026-07-28 client gets server/discover and stateless requests (MCP SDK v2 migration step 10).
  serveStdio(() => buildMcpServer(role, registry), {
    onerror: (err) => console.error(`MCP stdio: ${err.message}`),
  });

  const summary = registry.list().map(a => {
    // A LOCAL label, derived locally on purpose. The node holds AgentRecord.mode and is
    // authoritative; this line prints at startup before anything has talked to it, and a startup
    // banner is not worth a REST call per agent. What it can say for certain is whether THIS
    // connector will spawn a subprocess for the agent, which is a fact about this machine.
    // `aimeat connect list` is where the node's own answer is shown.
    return `${a.agent}@${a.owner} [${isRunner(a) ? 'task-runner' : 'interactive'}]`;
  }).join(', ');
  const surfaceNote = role === 'all' ? 'full surface' : `surface '${role}' (${toolsForSurface(role).size} tools)`;
  console.error(`AIMEAT MCP server running [${surfaceNote}]. ${registry.size()} agent(s): ${summary}`);

  if (registry.list().some(isRunner)) {
    console.error('SECURITY: runner.command in per-agent config is exec\'d on task arrival. Trust your ~/.aimeat/ contents.');
  }
}
