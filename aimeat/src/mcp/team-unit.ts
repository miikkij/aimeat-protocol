/**
 * @file src/mcp/team-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_unit on the node's MCP endpoint. It holds no logic of its own: every action
 *   calls the function of services/team/unit-*.ts that its route in routes/organisms/team-unit.ts calls,
 *   with the session's caller.
 * @structure registerTeamUnitTool(mcp, storage, config, caller)
 * @usage registerTeamUnitTool(mcp, storage, config, caller);   // mcp/register-all.ts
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
import { answerTeam, askUnit, leaveUnit, setUnitShares } from '../services/team/unit-links.js';
import { answerDecision, markForTeams, takeBlocker } from '../services/team/unit-acts.js';
import { readUnitView } from '../services/team/unit-view.js';

const UNIT = 'aimeat_team_unit';
/** The yes or no an action cannot be done without. */
const NEEDS: Record<string, string> = { answer: 'accept', for_teams: 'on', adopt: 'adopt' };

export function registerTeamUnitTool(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  mcp.registerTool(UNIT, {
    description: descriptionFor(UNIT), inputSchema: zodShapeFor(UNIT), annotations: annotationsFor(UNIT),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const c = caller();
    const action = String(a.action ?? 'read');
    const org = String(a.organism_id ?? '');
    const needed = requiredScopeForAction(UNIT, action);
    if (needed && !c.has(needed)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText(UNIT, [needed], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    if (NEEDS[action] && typeof a[NEEDS[action]] !== 'boolean') return toolError('INVALID_INPUT', `action "${action}" needs ${NEEDS[action]}: true or false.`);
    const r = await answeringProposal<unknown>(async () => {
      if (action === 'ask') return askUnit(deps, c, org, { to: a.unit, blockers: a.blockers, decisions: a.decisions });
      if (action === 'shares') return setUnitShares(deps, c, org, { blockers: a.blockers, decisions: a.decisions });
      if (action === 'leave') return leaveUnit(deps, c, org);
      if (action === 'answer') return answerTeam(deps, c, org, String(a.team ?? ''), { accept: a.accept === true, reason: a.reason });
      if (action === 'take') return takeBlocker(deps, c, org, { team: a.team, item: a.item, who: a.who, note: a.note, answer: a.answer });
      if (action === 'for_teams') return markForTeams(deps, c, org, { decision: a.decision, on: a.on === true });
      if (action === 'adopt') return answerDecision(deps, c, org, { decision: a.decision, adopt: a.adopt === true, reason: a.reason });
      return readUnitView(deps, c, org);
    });
    return r.ok ? { content: [{ type: 'text' as const, text: JSON.stringify(r.data) }] } : toolError(r.code, r.message);
  });
}
