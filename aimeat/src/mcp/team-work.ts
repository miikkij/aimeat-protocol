/**
 * @file src/mcp/team-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_proposal and aimeat_team_start_message on the node's MCP endpoint. They hold no
 *   logic of their own: every action calls the function of services/team/ that the routes of
 *   routes/organisms/team-work.ts call, with the session's caller.
 * @structure registerTeamWorkTools(mcp, storage, config, caller)
 * @usage registerTeamWorkTools(mcp, storage, config, caller);   // mcp/register-all.ts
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
import { acceptProposals, answeringProposal, dismissProposals, proposeToTeam, readProposals, setProposalMode } from '../services/team/proposals.js';
import { sendStartMessages, setWeeklyStart } from '../services/team/start-message.js';

const PROPOSAL = 'aimeat_team_proposal';
const START = 'aimeat_team_start_message';

export function registerTeamWorkTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });

  mcp.registerTool(PROPOSAL, {
    description: descriptionFor(PROPOSAL), inputSchema: zodShapeFor(PROPOSAL), annotations: annotationsFor(PROPOSAL),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const c = caller();
    const action = String(a.action ?? 'list');
    const org = String(a.organism_id ?? '');
    const needed = requiredScopeForAction(PROPOSAL, action);
    if (needed && !c.has(needed)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText(PROPOSAL, [needed], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    if (action === 'mode' && typeof a.direct !== 'boolean') return toolError('INVALID_INPUT', 'action "mode" needs direct: true or false.');
    const r = await answeringProposal<unknown>(async () => {
      if (action === 'propose') return proposeToTeam(deps, c, org, a.items, a.accept === true);
      if (action === 'accept') return acceptProposals(deps, c, org, { ids: a.ids, title: a.title, detail: a.detail });
      if (action === 'dismiss') return dismissProposals(deps, c, org, { ids: a.ids, reason: a.reason });
      if (action === 'mode') return setProposalMode(deps, c, org, a.direct === true);
      return readProposals(deps, c, org);
    });
    return r.ok ? text(r.data) : toolError(r.code, r.message);
  });

  mcp.registerTool(START, {
    description: descriptionFor(START), inputSchema: zodShapeFor(START), annotations: annotationsFor(START),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const org = String(a.organism_id ?? '');
    const r = await answeringProposal<unknown>(async () => (typeof a.weekly === 'boolean'
      ? setWeeklyStart(deps, caller(), org, a.weekly)
      : sendStartMessages(deps, caller(), org, { to: a.to, note: a.note, dryRun: a.dry_run !== false })));
    return r.ok ? text(r.data) : toolError(r.code, r.message);
  });
}
