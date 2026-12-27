/**
 * @file src/services/disputes-record/statements.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the parties of a dispute write to it while it is active: a counter-statement, a new
 *   delivery, an offer of a part, a rejected offer, and the escalation to the operator. Each runs in one
 *   transaction with the dispute's row locked, so it is written while the dispute is active or not at
 *   all, and it follows the write before it. The parties' moves on this node (moves.ts), the steps
 *   another server sends (federation/work/dispute.ts) and the timeout job (timeout.ts) all call these.
 *
 *   A dispute that waits for the operator stays with the operator: a counter-statement on it is an entry
 *   in the log and no change of status. A new delivery keeps the output it replaces in its log entry, so
 *   both parties and the operator read what was delivered first.
 * @structure DISPUTE_ENTRY_LIMIT · writeCounter · writeRedelivery · writeOffer · writeRejection ·
 *   escalateDispute · openOffer · overEntryLimit · refusalOf
 * @usage const out = await writeCounter(storage, dispute, me, { reason });
 *        if (out.kind !== 'written') return refusalOf(out.kind);
 * @version-history
 *   v1.0.1 — 2026-12-25 — A statement runs again after a lost deadlock, and is written only while the account
 *     that writes it stands (security review portion 58).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43: F-050541ef01, F-4f062aa443, F-fba241da18, F-53738fd841).
 */
import type { DisputeAuditEntry, DisputeRecord, Storage } from '../../storage/interface.js';
import { accountsNow } from '../account/late-write.js';
import { ACTIVE_DISPUTE, DISPUTED_WORK, PROVIDER_EVENTS, REQUESTER_EVENTS, appendAuditEntry } from './audit.js';

/** The most statements one party writes to one dispute. Ending or escalating the dispute is never limited. */
export const DISPUTE_ENTRY_LIMIT = 20;

export type StatementResult =
  | { kind: 'written'; status: DisputeRecord['status']; entry: DisputeAuditEntry }
  | { kind: 'closed' }
  | { kind: 'limit' };

export interface StatementRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }

/** A statement that was not written, as every caller answers it. */
export function refusalOf(kind: 'closed' | 'limit'): StatementRefusal {
  return kind === 'closed'
    ? { ok: false, status: 404, code: 'DISPUTE_CLOSED', message: 'No active dispute' }
    : {
      ok: false, status: 409, code: 'DISPUTE_ENTRY_LIMIT',
      message: `One party writes at most ${DISPUTE_ENTRY_LIMIT} statements to a dispute, and yours are used. You can still end the dispute, or escalate it to the operator.`,
      details: { limit: DISPUTE_ENTRY_LIMIT },
    };
}

/** Has the party that writes `event` used its statements in this dispute? */
export async function overEntryLimit(storage: Storage, disputeId: string, event: string): Promise<boolean> {
  const own = PROVIDER_EVENTS.includes(event) ? PROVIDER_EVENTS : REQUESTER_EVENTS;
  return (await storage.getDisputeAuditLog(disputeId, { events: own, withoutData: true })).length >= DISPUTE_ENTRY_LIMIT;
}

/**
 * Run `write` in one transaction, while the account of `actor` stands. It locks the dispute and then the
 * work, and an account erasure takes the work first: when PostgreSQL ends this one of the two, nothing of
 * it stayed and it runs again, so `write` works in the storage only. A run that finds the writer's account
 * erased meanwhile throws AccountGoneError (410), or the entry would name them for good.
 */
async function whileWriterStands<T>(storage: Storage, actor: string, write: () => Promise<T>): Promise<T> {
  const accounts = await accountsNow(storage, null, [actor]);
  return storage.transaction(() => accounts.write(write), { againOnDeadlock: true });
}

/** Run `write` with the dispute locked and active, and add its log entry in the same transaction. */
async function statement(
  storage: Storage, disputeId: string, event: string, actor: string,
  write: (current: DisputeRecord) => Promise<{ status?: DisputeRecord['status']; data: Record<string, unknown> }>,
): Promise<StatementResult> {
  return whileWriterStands(storage, actor, async (): Promise<StatementResult> => {
    const current = await storage.lockDispute(disputeId);
    if (!current || !ACTIVE_DISPUTE.includes(current.status)) return { kind: 'closed' };
    if (await overEntryLimit(storage, disputeId, event)) return { kind: 'limit' };
    const { status, data } = await write(current);
    const entry = await appendAuditEntry(storage, disputeId, event, actor, data);
    return { kind: 'written', status: status ?? current.status, entry };
  });
}

/**
 * The provider's counter-statement. An open dispute becomes contested. One that is escalated stays with
 * the operator: it left the operator's list, and the 30-day timeout, until 2026-12-23.
 */
export function writeCounter(storage: Storage, dispute: DisputeRecord, actor: string, data: Record<string, unknown>): Promise<StatementResult> {
  return statement(storage, dispute.id, 'counter_dispute', actor, async (current) => {
    if (current.status !== 'open') return { data };
    const now = new Date().toISOString();
    await storage.transitionDisputeStatus(dispute.id, ['open'], 'contested', now);
    await storage.transitionWorkStatus(dispute.trackingCode, DISPUTED_WORK, 'contested', now);
    return { status: 'contested', data };
  });
}

/** The provider's new delivery: the work's output is replaced, and the log entry keeps the one before. */
export function writeRedelivery(storage: Storage, dispute: DisputeRecord, actor: string, output: Record<string, unknown>, data: Record<string, unknown> = {}): Promise<StatementResult> {
  return statement(storage, dispute.id, 're_delivery', actor, async () => {
    const before = await storage.getWork(dispute.trackingCode);
    await storage.updateWork(dispute.trackingCode, { output, updatedAt: new Date().toISOString() });
    return { data: { output_provided: true, replaced_output: before?.output ?? null, ...data } };
  });
}

/** The provider's offer of a part of the toll. The entry's number is the offer's name. */
export function writeOffer(storage: Storage, dispute: DisputeRecord, actor: string, data: { refund_morsels: number; message?: string } & Record<string, unknown>): Promise<StatementResult> {
  return statement(storage, dispute.id, 'partial_offer', actor, () => Promise.resolve({ data }));
}

/** The requester rejects what is offered. `check` runs with the dispute locked; when it throws, nothing is written. */
export function writeRejection(
  storage: Storage, dispute: DisputeRecord, actor: string, data: Record<string, unknown> = {}, check?: () => Promise<void>,
): Promise<StatementResult> {
  return statement(storage, dispute.id, 'partial_rejected', actor, async () => {
    await check?.();
    return { data };
  });
}

/**
 * Move an active dispute to the operator, with its log entry. 'already' when it waits there: nothing is
 * written, so the call repeated adds no entry. Never limited by the count of statements.
 */
export async function escalateDispute(
  storage: Storage, dispute: DisputeRecord, actor: string, data: Record<string, unknown>,
): Promise<'escalated' | 'already' | 'closed'> {
  return whileWriterStands(storage, actor, async () => {
    const current = await storage.lockDispute(dispute.id);
    if (!current || !ACTIVE_DISPUTE.includes(current.status)) return 'closed' as const;
    if (current.status === 'escalated') return 'already' as const;
    const now = new Date().toISOString();
    await storage.transitionDisputeStatus(dispute.id, ['open', 'contested'], 'escalated', now);
    await storage.transitionWorkStatus(dispute.trackingCode, DISPUTED_WORK, 'escalated', now);
    await appendAuditEntry(storage, dispute.id, 'escalated', actor, data);
    return 'escalated' as const;
  });
}

/** The offer the requester can accept now: the newest one, when it was not rejected. */
export interface OpenOffer { number: number; refund_morsels: number; message?: string }

const offerOf = (e: DisputeAuditEntry): OpenOffer => ({
  number: e.sequence, refund_morsels: Number(e.data.refund_morsels),
  ...(typeof e.data.message === 'string' ? { message: e.data.message } : {}),
});

/** The offers of a log that no rejection followed, oldest first; a later offer takes the place of the one before. */
export function standingOffers(entries: readonly DisputeAuditEntry[]): OpenOffer[] {
  let standing: OpenOffer[] = [];
  for (const e of entries) {
    if (e.event === 'partial_rejected') standing = [];
    else if (e.event === 'partial_offer') standing.push(offerOf(e));
  }
  return standing;
}

/**
 * The offer an answer is about. `named` is the number the requester read; without it the answer is taken
 * when one offer was made and it did not change. The same sum offered again is the same offer, also when
 * it arrived twice because the answer to the first was lost between two servers, so a number stays good
 * while every offer after it has its sum. Acceptance took the last offer in the log, so a provider who
 * lowered it at that moment closed the dispute for less than the requester had read, and an acceptance
 * without any offer, or after a rejection, closed it for nothing.
 */
export async function openOffer(storage: Storage, disputeId: string, named?: number): Promise<{ ok: true; offer: OpenOffer } | StatementRefusal> {
  const standing = standingOffers(await storage.getDisputeAuditLog(disputeId, { events: ['partial_offer', 'partial_rejected'] }));
  const current = standing.at(-1);
  if (!current) return { ok: false, status: 409, code: 'NO_OPEN_OFFER', message: 'The provider has no open offer in this dispute. Nothing changed.' };
  const read = named === undefined ? 0 : standing.findIndex(o => o.number === named);
  if (read < 0 || standing.slice(read).some(o => o.refund_morsels !== current.refund_morsels)) {
    return {
      ok: false, status: 409, code: 'OFFER_CHANGED',
      message: `The provider changed the offer. The open offer is number ${current.number}: ${current.refund_morsels} morsels come back. Answer it by its number (offer: ${current.number}). Nothing changed.`,
      details: { open_offer: current },
    };
  }
  return { ok: true, offer: current };
}
