/**
 * @file src/models/team-proposal-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input of the team proposals (services/team/proposals.ts): what an AI noticed in its
 *   owner's work that belongs to a team, waiting for the owner's yes. The REST routes validate their
 *   bodies with these and the MCP tool aimeat_team_proposal declares the same shapes.
 * @structure TEAM_PROPOSAL_KINDS · teamProposalItems · TeamProposalBody · TeamProposalAcceptBody ·
 *   TeamProposalDismissBody · TeamProposalModeBody · startMessageTo · TeamStartMessageBody ·
 *   TeamStartWeeklyBody (services/team/start-message.ts)
 * @version-history
 *   v1.1.0 — 2026-12-24 — Kinds `blocker` and `risk`.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

/** decision: what was decided · open: a matter nobody has taken · task: somebody does it · waiting: a person must act · blocker: the work stops at it · risk: it may stop the work later. */
export const TEAM_PROPOSAL_KINDS = ['decision', 'open', 'task', 'waiting', 'blocker', 'risk'] as const;
export type TeamProposalKind = (typeof TEAM_PROPOSAL_KINDS)[number];

/** At most this many in one call, so a person can go through what one conversation gave. */
export const MAX_PROPOSALS_AT_ONCE = 20;

export const teamProposalItems = z.array(z.strictObject({
  kind: z.enum(TEAM_PROPOSAL_KINDS).describe('"decision": the team or the person decided it. "open": a matter nobody has taken. "task": somebody does it (`who`). "waiting": it waits for one person (`who`). "blocker": the team\'s work stops at it, and the unit the team belongs to can take it forward. "risk": it may stop the work later.'),
  title: z.string().max(300).describe('The matter in one sentence that a team member understands without this conversation.'),
  detail: z.string().max(2000).optional().describe('What else the team needs: for a decision why it was made, for a task what is to be done.'),
  who: z.string().max(INPUT_LIMITS.id).optional().describe('For task, waiting, blocker and risk: the account name of the member who has it. Your owner when left out.'),
  source: z.string().max(200).optional().describe('Where it came from, so that the person recognises it: "the call with the supplier on Tuesday".'),
})).min(1).max(MAX_PROPOSALS_AT_ONCE);

const proposalIds = z.array(z.string().max(INPUT_LIMITS.id)).min(1).max(50);

/** POST /v1/teams/:id/proposals */
export const TeamProposalBody = z.strictObject({
  items: teamProposalItems,
  accept: z.boolean().optional(),
});

/** POST /v1/teams/:id/proposals/accept. `title` and `detail` change the words of one proposal. */
export const TeamProposalAcceptBody = z.strictObject({
  ids: proposalIds,
  title: z.string().max(300).optional(),
  detail: z.string().max(2000).optional(),
});

/** POST /v1/teams/:id/proposals/dismiss */
export const TeamProposalDismissBody = z.strictObject({
  ids: proposalIds,
  reason: z.string().max(300).optional(),
});

/** POST /v1/teams/:id/proposals/mode */
export const TeamProposalModeBody = z.strictObject({ direct: z.boolean() });

/** The members a start message goes to, by account name; every other member when left out. */
export const startMessageTo = z.array(z.string().max(INPUT_LIMITS.id)).min(1).max(200);

/** POST /v1/teams/:id/start-message */
export const TeamStartMessageBody = z.strictObject({
  to: startMessageTo.optional(),
  note: z.string().max(600).optional(),
  dry_run: z.boolean().optional(),
});

/** POST /v1/teams/:id/start-message/weekly */
export const TeamStartWeeklyBody = z.strictObject({ on: z.boolean() });
