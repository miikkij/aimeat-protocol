/**
 * @file src/services/node/context.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's running services in one object: the scheduler, the mail service, the AI job
 *   service, the workflow engine and the connector tunnel manager. initializeServices
 *   (server-bootstrap/service-init.ts) fills it as it makes each service, at the same points where the
 *   five process-wide handles (`setActiveScheduler`, `setActiveEmailService`, `setActiveAiJobService`,
 *   `setActiveWorkflowEngine`, `setActiveConnectTunnelManager`) were set before, and the code that used
 *   their getters reads `nodeContext()` instead.
 *
 *   A field is null until its service is made, and stays null when the node does not make it: no mail
 *   service before boot, no tunnel manager when the tunnel is off, none of them in a unit test that
 *   did not provide one. A caller that skipped its step on null before skips it the same way now.
 *
 *   Each field is replaced on its own, never the whole object at once: a second initializeServices in
 *   the same process (the multi-node E2E suites) replaces what it makes and leaves the rest, as the
 *   five handles did, so a node that runs no tunnel keeps the manager the earlier node set.
 * @structure NodeContext · nodeContext() · provideNodeService(name, service)
 * @usage
 *   import { nodeContext } from './context.js';
 *   nodeContext().scheduler?.removeJob(id);
 * @version-history
 *   2026-12-27 — Each service adds its own field to NodeContext, so this file imports no service.
 *   v1.2.0 — 2026-12-25 — extensionRun: the runner of an extension action with nobody present, for the AI
 *     provider code, whose import of it closed an import cycle.
 *   v1.1.0 — 2026-12-15 — mcpSessions: the closer of a principal's open MCP sessions, so a credential cut
 *     made in a service closes them as the routes' cuts do (coherence C4).
 *   v1.0.0 — 2026-11-04 — Initial: the five service locators become fields of one context
 *     (codebase analysis 2026-11-03, item D-i).
 */
/** The open MCP sessions and listen streams of this process (mcp/session-registry.ts), closed by principal. */
export interface McpSessionCloser {
  closeForGaii(principal: string): void;
}

/**
 * The node's running services. A field is null when the node has not made that service.
 *
 * The type of a service's field is declared in the service's own file (`declare module` there), so this
 * file imports none of them and a service can read it: scheduler (services/scheduler.ts), email
 * (email.ts), aiJobs (ai-jobs/index.ts), workflow (workflow/engine.ts), tunnel (connect-tunnel/manager.ts) and
 * extensionRun (extension/system-run.ts), which runs one extension action with nobody present. The AI
 * provider code and the end of an AI job run an extension through extensionRun, because an extension run
 * can itself make an AI call.
 */
export interface NodeContext {
  /**
   * Closes a principal's open MCP sessions. A service cannot import the MCP layer, so a credential cut
   * made in a service (services/owner/key-credentials.ts) closes them through this, as a route closes them
   * through routes/agents/pat-approval-hooks.ts.
   */
  readonly mcpSessions: McpSessionCloser | null;
}

// process-local: the services this process runs. Each process makes its own at boot; a second process
// has its own scheduler, mail transport, AI job queue, workflow engine, tunnel sockets and MCP sessions.
let context: NodeContext = {
  scheduler: null, email: null, aiJobs: null, workflow: null, tunnel: null, mcpSessions: null, extensionRun: null,
};

/** The node's running services. Read it at the moment of use; a field can be set after the caller loaded. */
export function nodeContext(): NodeContext {
  return context;
}

/** Sets one service and leaves the others as they are. null removes it. */
export function provideNodeService<K extends keyof NodeContext>(name: K, service: NodeContext[K]): void {
  context = { ...context, [name]: service };
}
