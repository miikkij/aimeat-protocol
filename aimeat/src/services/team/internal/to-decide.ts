/**
 * @file src/services/team/internal/to-decide.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What waits for a person in their teams outside the "Waiting for you" workspaces: work that
 *   came from another team and their own work that came back, what a lead decides between a unit and its
 *   teams, and what the person's AI proposed to a team. One row per team and need, with how many, the
 *   oldest one's title and the tool that decides it.
 *
 *   The rows come from the functions the Home page's waiting list calls (services/home/waiting.ts), so
 *   GET /v1/teams/waiting, aimeat_team_waiting and Home cannot disagree. The team page and Home read this
 *   part from their own rows and leave it out here.
 * @structure TeamToDecide · teamToDecide
 * @usage const rows = await teamToDecide(deps, caller);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: aimeat_team_waiting answered with an empty list while work from another
 *     team waited for somebody to take it.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { CallerContext } from '../../caller-context.js';
import { handoverWaiting } from '../handover-view.js';
import { teamHandoverPath } from '../handovers.js';
import { proposalsWaiting, teamProposalPath } from '../proposals.js';
import { teamUnitPath } from '../unit-links.js';
import { unitWaiting } from '../unit-waiting.js';

export interface TeamToDecide {
  organism_id: string;
  team: string;
  kind: 'handover' | 'unit' | 'proposal';
  /** `take` or `fix` for work between teams; `ask`, `blocker` or `decision` for a unit; `review` for proposals. */
  needs: 'take' | 'fix' | 'ask' | 'blocker' | 'decision' | 'review';
  count: number;
  /** The title of the oldest one. Empty when the caller may not read it. */
  first: string;
  at: string;
  act_with: 'aimeat_team_handover' | 'aimeat_team_unit' | 'aimeat_team_proposal';
  decide_url: string;
}

/** Every such matter in the caller's teams, the oldest first. */
export async function teamToDecide(deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext): Promise<TeamToDecide[]> {
  const [work, units, proposals] = await Promise.all([handoverWaiting(deps, caller), unitWaiting(deps, caller), proposalsWaiting(deps, caller)]);
  return [
    ...work.map(w => ({ ...w, kind: 'handover' as const, act_with: 'aimeat_team_handover' as const, decide_url: teamHandoverPath(w.organism_id) })),
    ...units.map(w => ({ ...w, kind: 'unit' as const, act_with: 'aimeat_team_unit' as const, decide_url: teamUnitPath(w.organism_id) })),
    ...proposals.map(p => ({ ...p, kind: 'proposal' as const, needs: 'review' as const, act_with: 'aimeat_team_proposal' as const, decide_url: teamProposalPath(p.organism_id) })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}
