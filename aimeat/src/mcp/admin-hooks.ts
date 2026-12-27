/**
 * @file src/mcp/admin-hooks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's Hooks page over MCP: one read that says which moments in this node's
 *   life call out to somebody's own code, which of them can refuse the thing outright, and what the
 *   bound addresses have been answering; and one write that binds or clears a moment.
 *
 *   The doors exist because hooks were reachable by clicking and no other way, and a capability
 *   reachable only by clicking is not finished. Setting a node up through an agent had no path to
 *   them at all. Both tools check the operator role at call time and call the ONE implementation in
 *   services/hooks/hooks-overview.ts; neither reads storage here.
 * @structure registerAdminHooksTools(mcp, storage, config, getAgentGaii, scopes) — two operator tools.
 * @usage registerAdminHooksTools(mcp, storage, config, () => agentGaii, scopes);
 * @version-history
 *   2026-12-23 — The `config` event of a change is sent by setHookBinding (security review portion 50, C4).
 *   2026-12-23 — aimeat_admin_hook_set names the agent that asked, for the operator's usage history
 *     (security review portion 45, F-337154b7e4).
 *   2026-11-19 — aimeat_admin_hook_set takes `when_missing` and calls setHookBinding, the PUT route's write.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.1.1 — 2026-09-26 — aimeat_admin_hook_set's `actions` says each reference names an action
 *     already published: publish it, then bind it (security audit A8-3).
 *   v1.1.0 — 2026-09-24 — SECURITY (audit A8-1): the operator test asks the operator:admin word as
 *     well as the account (services/owner-lifecycle.ts resolveOperatorAgentName).
 *   v1.0.0 — 2026-09-12 — Initial: aimeat_admin_hooks, aimeat_admin_hook_set.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { buildHooksOverview, setHookBinding } from '../services/hooks/hooks-overview.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

const text = (payload: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(payload) }] });
const refuse = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

export function registerAdminHooksTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  /** This session's granted scopes: operator:admin is asked of them at call time. */
  scopes: readonly string[] = [],
): void {
  const agentGaii = getAgentGaii();
  const operatorName = () => resolveOperatorAgentName(storage, agentGaii, scopes);

  mcp.registerTool('aimeat_admin_hooks', { description: descriptionFor('aimeat_admin_hooks'),
    inputSchema: zodShapeFor('aimeat_admin_hooks'), annotations: annotationsFor('aimeat_admin_hooks') },
    async () => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      return text(await buildHooksOverview(config, storage));
    });

  mcp.registerTool('aimeat_admin_hook_set', { description: descriptionFor('aimeat_admin_hook_set'),
    inputSchema: zodShapeFor('aimeat_admin_hook_set'),
    annotations: annotationsFor('aimeat_admin_hook_set') },
    async ({ hook, actions, when_missing }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const out = await setHookBinding(config, storage, agentGaii, hook, { actions, when_missing });
      if (!out.ok) return refuse(`${out.code}: ${out.message}`);
      return text(out);
    });
}
