/**
 * @file src/mcp/team-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_tools on the node's MCP endpoint. It holds no logic of its own: every action
 *   calls the function of services/team/tools.ts that routes/organisms/team-tools.ts calls, with the
 *   session's caller.
 * @structure registerTeamToolsTool(mcp, storage, config, caller)
 * @usage registerTeamToolsTool(mcp, storage, config, caller);   // mcp/register-all.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — A read lists at most TEAM_TOOLS_CANDIDATES candidates and takes `q`.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { TEAM_TOOLS_CANDIDATES } from '../tool-catalog/definitions/team-tools.js';
import { requiredScopeForAction } from '../tool-catalog/action-scopes.js';
import { toolError } from './tool-error.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { answeringProposal } from '../services/team/proposals.js';
import { readTeamTools, stopTool, useForEveryone, useTool } from '../services/team/tools.js';

const TOOLS = 'aimeat_team_tools';

export function registerTeamToolsTool(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  mcp.registerTool(TOOLS, {
    description: descriptionFor(TOOLS), inputSchema: zodShapeFor(TOOLS), annotations: annotationsFor(TOOLS),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const c = caller();
    const action = String(a.action ?? 'read');
    const org = String(a.organism_id ?? '');
    const needed = requiredScopeForAction(TOOLS, action);
    if (needed && !c.has(needed)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText(TOOLS, [needed], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    if (action !== 'read' && !a.app) return toolError('INVALID_INPUT', `action "${action}" needs app: "<owner>/<app>" or the address it opens at.`);
    const r = await answeringProposal<unknown>(async () => {
      if (action === 'add') return useTool(deps, c, org, { app: a.app, note: a.note });
      if (action === 'remove') return stopTool(deps, c, org, { app: a.app });
      if (action === 'everyone') return useForEveryone(deps, c, org, { app: a.app, on: a.on !== false });
      return readTeamTools(deps, c, org, { limit: TEAM_TOOLS_CANDIDATES, ...(typeof a.q === 'string' ? { q: a.q } : {}) });
    });
    return r.ok ? { content: [{ type: 'text' as const, text: JSON.stringify(r.data) }] } : toolError(r.code, r.message);
  });
}
