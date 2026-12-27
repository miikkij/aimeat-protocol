/**
 * @file src/services/team/departed-approvals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a former member's agent asked to send, to pay or to move out while its owner was in the organism, and
 *   nobody decided. The agent works there no more (services/agent/ties.ts readActiveWorkplace), so the
 *   approval holds nothing, but its summary names the recipient or the purchase, and every member could go
 *   on reading it. When the membership ends, each one that still waits is ended and keeps no word of what
 *   was asked. A decided approval stays as the record of the decision, and an approval about the
 *   organism's own records (a delete, a publish) stays with the organism.
 * @structure withdrawDepartedApprovals(storage, organismId, departing)
 * @usage await withdrawDepartedApprovals(storage, organism.id, 'bob');   // after the membership went
 * @version-history
 *   v1.1.0 — 2026-12-26 — Also an agent's move out of the team (workplace-gate.ts).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { endApproval } from '../workspace/gate-expiry.js';
import { AGENT_POLICY_ACTION_PREFIX } from '../place/agent-policy.js';
import { TEAM_GATE_ACTIONS } from '../team-record/action-gate.js';

/** A send, a payment or a move out, held by the team's gate or, the first two, by the organism's agent policy. */
const OWN_MATTERS: readonly string[] = [
  TEAM_GATE_ACTIONS.send, TEAM_GATE_ACTIONS.pay, TEAM_GATE_ACTIONS.workplace, `${AGENT_POLICY_ACTION_PREFIX}send`, `${AGENT_POLICY_ACTION_PREFIX}pay`,
];

/**
 * End the approvals that wait in this organism for a send or a payment by an agent of `departing` (the
 * bare account name). Without the fingerprint of what was asked, so a person who joins again is asked
 * anew, where a declined ask is told back for a day. Answers how many were ended.
 */
export async function withdrawDepartedApprovals(storage: Storage, organismId: string, departing: string): Promise<number> {
  const now = new Date().toISOString();
  let ended = 0;
  for (const a of await storage.listPendingApprovals(organismId, { status: 'pending' })) {
    if (!OWN_MATTERS.includes(a.action) || localAccountOf(a.actor) !== departing) continue;
    const done = await endApproval(storage, a.id, now, "withdrawn: the agent's owner is no longer a member", {
      prompt: 'Withdrawn, because the owner of the agent that asked is no longer a member',
      arguments: { kind: a.arguments?.kind, withdrawn: true },
    });
    if (done) ended += 1;
  }
  if (ended) emitChange('organisms');
  return ended;
}
