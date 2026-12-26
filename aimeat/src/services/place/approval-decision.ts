/**
 * @file src/services/place/approval-decision.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking the decision on a pending approval, once. The approval endpoint
 *   (routes/organisms/gates.ts) and a member's suggestion (services/workspace/operations/suggestions.ts) both
 *   decide here, for a person and for an agent that may decide.
 *
 *   THE DECISION IS TAKEN FIRST. The row leaves `pending` in one conditional write before the act that
 *   the approval is for runs (the publish, the change of the workspace), so of two people who decide at
 *   the same moment one decides and the other is told that it is decided. Each of them read `pending`
 *   and wrote without a condition before, and the later write replaced a rejection (security review
 *   portion 59, F-cb62d9abe3 and F-dda0ed8bcd).
 *
 *   AN ACT THAT DOES NOT RUN GIVES THE DECISION BACK. When the act is refused or fails, the approval
 *   waits again with no decider on it, so the cause can be corrected and the same approval approved. A
 *   node that stops between the two writes leaves an approval that says approved and an act that did
 *   not run: the draft is still there, and the writer asks again.
 * @structure takeDecision(storage, approval, decision, act?, opts?) · DecisionOutcome · ActAnswer
 * @usage
 *   const taken = await takeDecision(storage, approval, { status: 'approved', decidedBy, decidedAt }, async () => {
 *     const pub = await publishDraft(...);
 *     return pub.ok ? { done: true, value: pub } : { done: false, value: pub };
 *   });
 *   if (!taken.taken) return alreadyResolved(taken.now);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { PendingApprovalRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';

/** What is written on the approval: the new status, who decided, when, and their note. */
type Decision = Partial<PendingApprovalRecord> & Pick<PendingApprovalRecord, 'status'>;

/** What the act answered:`done` keeps the decision, anything else gives it back. */
export interface ActAnswer<T> { done: boolean; value: T }

export type DecisionOutcome<T> =
    /** Another decision, or a change of what was asked, came first. `now` is the approval as it is stored. */
    | { taken: false; now: PendingApprovalRecord | null }
    /** This decision is stored, and the act ran. */
    | { taken: true; done: true; approval: PendingApprovalRecord; value: T | undefined }
    /** The act was refused, and the approval waits again. */
    | { taken: true; done: false; value: T };

/**
 * Decide `approval`, as the caller read it, and then run `act`. With `sameRequest` the decision is taken
 * only while the approval still asks for exactly what the caller read (its `arguments`), for an act that
 * runs what the approval holds.
 */
export async function takeDecision<T>(
    storage: Storage,
    approval: PendingApprovalRecord,
    decision: Decision,
    act?: () => Promise<ActAnswer<T>>,
    opts: { sameRequest?: boolean } = {},
): Promise<DecisionOutcome<T>> {
    const stored = await storage.updatePendingApproval(approval.id, decision, {
        status: 'pending', ...(opts.sameRequest ? { arguments: approval.arguments } : {}),
    });
    if (!stored) return { taken: false, now: await storage.getPendingApproval(approval.id) };
    if (!act) return { taken: true, done: true, approval: stored, value: undefined };

    let answer: ActAnswer<T>;
    try {
        answer = await act();
    } catch (err) {
        // The caller answers the failure; the approval must not stay decided for an act that did not run.
        await giveBack(storage, approval, decision)
            .catch(e => { logger.error('takeDecision: the approval could not be put back to pending', { approval: approval.id, error: String(e) }); });
        throw err;
    }
    if (answer.done) return { taken: true, done: true, approval: stored, value: answer.value };
    await giveBack(storage, approval, decision);
    return { taken: true, done: false, value: answer.value };
}

/** The approval as it was before the decision, only while that decision is still the stored one. */
async function giveBack(storage: Storage, approval: PendingApprovalRecord, decision: Decision): Promise<void> {
    await storage.updatePendingApproval(approval.id, {
        status: 'pending', decidedBy: null, decidedAt: null, resolutionNote: null, updatedAt: new Date().toISOString(),
        // An approver who edits writes the arguments with the decision; what was asked comes back.
        ...(decision.arguments !== undefined ? { arguments: approval.arguments } : {}),
    }, { status: decision.status });
}
