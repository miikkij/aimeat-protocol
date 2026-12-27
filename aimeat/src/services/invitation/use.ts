/**
 * @file src/services/invitation/use.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One accept uses an emailed invitation. An accept reads the invitation, makes an account,
 *   joins it and writes the invitation used, and between the read and the last write another accept of
 *   the same link, or an admin's cancel, could run. So the accept takes the invitation first, in one
 *   conditional write (storage updateInvitationIf), before an account is made: of several at once one
 *   takes it (F-a086179a48), and an invitation cancelled before that moment is not taken (F-9ff56a7b23).
 *
 *   THE CLAIM is a row with status 'accepted', `acceptedAt` the moment it was taken and `acceptedBy`
 *   null. No finished accept leaves that shape, because finish() writes who accepted.
 *     - finish(owner) writes the account and the time the accept ended.
 *     - giveBack() makes the invitation pending again after a refusal or an error in the same request.
 *     - A process that ends between the two leaves a claim. After CLAIM_MS it is nobody's: the next
 *       accept takes it over, the preview reads the invitation as open, and the node's cleaning job
 *       returns it to pending (services/core-jobs/core-jobs.ts runInvitationExpiryJob). So a crash costs the
 *       person a few minutes, never the invitation.
 * @structure CLAIM_MS · isLiveClaim(inv) · isAbandonedClaim(inv) · claimedBefore() · withdrawInvitation ·
 *   InvitationUse (take, finish, giveBack)
 * @usage
 *   const use = new InvitationUse(storage, inv);
 *   const taken = await use.take(); if (!taken) return refuse();
 *   try { ...; await use.finish(owner); } finally { await use.giveBack(); }
 * @version-history
 *   v1.2.0 — 2026-12-23 — finish() writes who used the invitation also when it was ended while the accept ran
 *     (the erasure of its sender): the person has joined, and their recovery address is read from it
 *     (security review portion 37, change-prover).
 *   v1.1.0 — 2026-12-22 — withdrawInvitation: the cancel's conditional write, moved out of
 *     cancelEmailInvitation, for an organism's invitation and a contact's (security review portion 37, C10).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 37, F-a086179a48 and F-9ff56a7b23).
 */
import type { Storage } from '../../storage/interface.js';
import type { InvitationRecord } from '../../storage/repositories/invitation.repository.js';
import { logger } from '../../utils/logger.js';

type UseStorage = Pick<Storage, 'updateInvitationIf' | 'createInvitation'>;

/**
 * How long an accept holds an invitation it has not finished with. An accept takes seconds, also with
 * an extension asked about the new account and a slow mail server, so five minutes is past every one.
 */
export const CLAIM_MS = 5 * 60_000;

const isClaim = (inv: InvitationRecord): boolean => inv.status === 'accepted' && !inv.acceptedBy && inv.type !== 'code';

/** An accept that began before this moment and did not finish has ended without an answer. */
export const claimedBefore = (now = Date.now()): string => new Date(now - CLAIM_MS).toISOString();

/** The claim of an accept that ended without an answer: the invitation is open again. */
export function isAbandonedClaim(inv: InvitationRecord, now = Date.now()): boolean {
  return isClaim(inv) && (inv.acceptedAt ?? '') < claimedBefore(now);
}

/** An accept of this invitation is running now. */
export function isLiveClaim(inv: InvitationRecord, now = Date.now()): boolean {
  return isClaim(inv) && !isAbandonedClaim(inv, now);
}

/**
 * Withdraw an invitation nobody has used. One conditional write decides between this and an accept at
 * the same moment: whichever comes first holds, so an answer that the invitation is withdrawn is never
 * followed by the person joining with it (security review portion 37, F-9ff56a7b23). An accept that
 * ended without an answer holds nothing. The row is kept as `cancelled` and its link opens nothing
 * (404). Null when it was used, cancelled or ended before. The
 * caller has already decided that the invitation is theirs to withdraw.
 */
export async function withdrawInvitation(storage: Pick<Storage, 'updateInvitationIf'>, id: string): Promise<InvitationRecord | null> {
  return await storage.updateInvitationIf(id, { status: 'pending' }, { status: 'cancelled' })
    ?? await storage.updateInvitationIf(id, { claimedBefore: claimedBefore() }, { status: 'cancelled', acceptedAt: null });
}

/** One accept's hold on one invitation. */
export class InvitationUse {
  private claimedAt: string | null = null;
  private taken: InvitationRecord | null = null;

  constructor(private readonly storage: UseStorage, private readonly id: string) {}

  /**
   * Take the invitation. Answers the row as it is at that moment, so what an admin edited since the
   * accept read it is what the person gets, or null when another accept or a cancel came first.
   */
  async take(): Promise<InvitationRecord | null> {
    const now = Date.now();
    const at = new Date(now).toISOString();
    const claim = { status: 'accepted', acceptedAt: at, acceptedBy: null } as const;
    const taken = await this.storage.updateInvitationIf(this.id, { status: 'pending' }, claim)
      ?? await this.storage.updateInvitationIf(this.id, { claimedBefore: claimedBefore(now) }, claim);
    if (taken) { this.claimedAt = at; this.taken = taken; }
    return taken;
  }

  /**
   * The accept is done: write who used the invitation. The time is now and not the time of the claim,
   * because the account made in between must not be newer than its own invitation's accept
   * (services/owner/recovery-address.ts compares the two).
   *
   * The erasure of the sender ends an invitation while an accept holds it (storage endInvitationsOf):
   * cancelled when it is an organism's, deleted when it was the sender's own. The accept that is done has
   * made the account and joined it, so the record of it is written all the same.
   */
  async finish(owner: string): Promise<void> {
    if (!this.claimedAt) return;
    const used = { status: 'accepted', acceptedAt: new Date().toISOString(), acceptedBy: owner } as const;
    let done = await this.storage.updateInvitationIf(this.id, { claimedAt: this.claimedAt }, used)
      ?? await this.storage.updateInvitationIf(this.id, { status: 'cancelled' }, used);
    if (!done && this.taken?.organismId === null) {
      // Refused by the row's key when the invitation is still there: another accept took it over.
      done = await this.storage.createInvitation({ ...this.taken, ...used }).then(() => this.taken, () => null);
    }
    if (!done) logger.warn('invitation: an accept ended after its hold on the invitation did', { invitation: this.id });
    this.claimedAt = null;
  }

  /** Make the invitation pending again when the accept took it and did not finish. Nothing otherwise. */
  async giveBack(): Promise<void> {
    if (!this.claimedAt) return;
    await this.storage.updateInvitationIf(this.id, { claimedAt: this.claimedAt }, { status: 'pending', acceptedAt: null });
    this.claimedAt = null;
  }
}
