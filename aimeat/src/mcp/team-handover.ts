/**
 * @file src/mcp/team-handover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_handover on the node's MCP endpoint. It holds no logic of its own: every action
 *   calls the function of services/team/handovers.ts or handover-view.ts that its route in
 *   routes/organisms/team-handovers.ts calls, with the session's caller.
 * @structure registerTeamHandoverTool(mcp, storage, config, caller)
 * @usage registerTeamHandoverTool(mcp, storage, config, caller);   // mcp/register-all.ts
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
import { answeringProposal } from '../services/team/proposals.js';
import { finishWork, returnWork, sendWork, setIntake, takeWork, withdrawWork } from '../services/team/handovers.js';
import { readHandover, readHandovers, readIntake } from '../services/team/handover-view.js';

const HANDOVER = 'aimeat_team_handover';
/** The actions about one work, which need its id. */
const ABOUT_ONE = ['take', 'return', 'done', 'withdraw'];

export function registerTeamHandoverTool(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  mcp.registerTool(HANDOVER, {
    description: descriptionFor(HANDOVER), inputSchema: zodShapeFor(HANDOVER), annotations: annotationsFor(HANDOVER),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const c = caller();
    const action = String(a.action ?? 'read');
    const org = String(a.organism_id ?? '');
    const id = String(a.id ?? '');
    const needed = requiredScopeForAction(HANDOVER, action);
    if (needed && !c.has(needed)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText(HANDOVER, [needed], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    if (ABOUT_ONE.includes(action) && !id) return toolError('INVALID_INPUT', `action "${action}" needs id: the work's id, from "read".`);
    if (action === 'intake' && typeof a.on !== 'boolean') return toolError('INVALID_INPUT', 'action "intake" needs on: true or false.');
    const r = await answeringProposal<unknown>(async () => {
      if (action === 'intake') return setIntake(deps, c, org, { on: a.on === true, takes: a.takes, terms: a.terms, receivers: a.receivers });
      if (action === 'send') return sendWork(deps, c, org, { to: a.to, id: a.id, item: a.item, title: a.title, text: a.text, refs: a.refs, checks: a.checks });
      if (action === 'take') return takeWork(deps, c, org, id, { who: a.who, checks: a.checks });
      if (action === 'return') return returnWork(deps, c, org, id, { reason: a.reason, checks: a.checks });
      if (action === 'done') return finishWork(deps, c, org, id, { answer: a.answer });
      if (action === 'withdraw') return withdrawWork(deps, c, org, id);
      if (a.to) return readIntake(deps, c, org, a.to);
      return id ? readHandover(deps, c, org, id) : readHandovers(deps, c, org);
    });
    return r.ok ? { content: [{ type: 'text' as const, text: JSON.stringify(r.data) }] } : toolError(r.code, r.message);
  });
}
