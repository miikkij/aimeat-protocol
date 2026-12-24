/**
 * @file src/mcp/ai-permission.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_ai_permission on the node's MCP endpoint. It holds no logic of its own: every action
 *   calls the function of services/ai-permission/service.ts that routes/organisms/ai-permission.ts calls,
 *   with the session's caller.
 * @structure registerAiPermissionTool(mcp, storage, config, caller)
 * @usage registerAiPermissionTool(mcp, storage, config, caller);   // mcp/register-all.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { requiredScopeForAction } from '../tool-catalog/action-scopes.js';
import { toolError } from './tool-error.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { clearPermission, readPermission, setPermission } from '../services/ai-permission/service.js';
import { answeringProposal } from '../services/team/proposals.js';

const TOOL = 'aimeat_ai_permission';

export function registerAiPermissionTool(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  mcp.registerTool(TOOL, {
    description: descriptionFor(TOOL), inputSchema: zodShapeFor(TOOL), annotations: annotationsFor(TOOL),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const c = caller();
    const action = String(a.action ?? 'read');
    const org = String(a.organism_id ?? '');
    const needed = requiredScopeForAction(TOOL, action);
    if (needed && !c.has(needed)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText(TOOL, [needed], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    const r = await answeringProposal<unknown>(async () => {
      if (action === 'set') return setPermission(deps, c, org, a);
      if (action === 'clear') return clearPermission(deps, c, org, a);
      return readPermission(deps, c, org);
    });
    return r.ok ? { content: [{ type: 'text' as const, text: JSON.stringify(r.data) }] } : toolError(r.code, r.message);
  });
}
