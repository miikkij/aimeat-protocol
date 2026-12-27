/**
 * @file src/services/disputes-record/across-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this node remembers about a refund of work between two servers that is not finished
 *   (federation phase 5.3, services/federation/work/dispute.ts). Two system records, namespace
 *   `dispute-across`, one key per dispute:
 *
 *   - `asked.<disputeId>`: the other server was asked to take or to give back morsels, and its answer is
 *     not known. While the record is there no other move ends the dispute here (resolveDisputeOnce), so
 *     a withdrawal cannot close a dispute whose refund the other server has taken already. The timeout
 *     job asks again until the other server answers.
 *   - `owed.<disputeId>`: the requester's server gave the morsels back and closed the dispute, and the
 *     provider's balance here did not hold them. The timeout job takes them when it does.
 *
 *   Neither record names a person: who asked is in the dispute's log, and the provider and the requester
 *   are read from the work item, and an erasure puts its pseudonym in both.
 * @structure NS_ACROSS · AskedRefund · OwedRefund · askedRefund · keepAsked · dropAsked · beginCall ·
 *   endCall · keepOwed · dropOwed · owedRefund · listAcross
 * @usage await keepAsked(storage, { dispute_id, tracking_code, side: 'home', to_requester: 5, burned: 0, … });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-77ff9de33c, F-fe2caf649e).
 */
import type { Storage } from '../../storage/interface.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';

export const NS_ACROSS = 'dispute-across';
const ASKED = 'asked.';
const OWED = 'owed.';

/** A refund the other server was asked for and has not answered. */
export interface AskedRefund {
  dispute_id: string;
  tracking_code: string;
  /** `home`: this node is the requester's server and rules. `fault`: this node is the provider's, which accepted fault. */
  side: 'home' | 'fault';
  to_requester: number;
  burned: number;
  /** What the resolution records when the other server has answered. Who asked is in the log entry `refund_asked`. */
  ruling: string;
  reason: string;
  event: string;
  asked_at: string;
  /**
   * The calls that are asking the other server now, and when each began. A call that a stop of the process
   * cut off stays here. `crossed`: another call ended without an answer while this one was on its way, so
   * the answer to this one can be older than what the other server did with that one.
   */
  calls: { id: string; at: string; crossed?: true }[];
  /** A call ended and nobody knows what the other server did with it. */
  unanswered?: boolean;
}

/** A call listed for longer than this was cut off: no answer is waited for this long. */
const CALL_ENDS_MS = 2 * 60_000;

/** Morsels the provider still owes this node for a refund the other server has given. */
export interface OwedRefund {
  dispute_id: string;
  tracking_code: string;
  peer: string;
  morsels: number;
  since: string;
}

async function keep(storage: Storage, key: string, value: AskedRefund | OwedRefund): Promise<void> {
  const now = new Date().toISOString();
  await storage.createMemoryIfAbsent({
    key, ownerGaii: NS_ACROSS, value, visibility: 'private', tags: ['dispute-across'], ttlHours: null,
    version: 1, createdAt: now, updatedAt: now,
  });
}

/** The unanswered refund of a dispute, or null. */
export async function askedRefund(storage: Storage, disputeId: string): Promise<AskedRefund | null> {
  return ((await storage.getMemory(NS_ACROSS, `${ASKED}${disputeId}`))?.value as AskedRefund | undefined) ?? null;
}

export const keepAsked = (storage: Storage, r: AskedRefund): Promise<void> => keep(storage, `${ASKED}${r.dispute_id}`, r);

export async function dropAsked(storage: Storage, disputeId: string): Promise<void> {
  await storage.deleteMemory(NS_ACROSS, `${ASKED}${disputeId}`);
}

async function changeAsked(storage: Storage, disputeId: string, change: (cur: AskedRefund) => AskedRefund): Promise<AskedRefund | null> {
  const written = await updateMemoryRecord(storage, NS_ACROSS, `${ASKED}${disputeId}`, rec => {
    const cur = rec?.value as AskedRefund | undefined;
    return cur ? { value: change(cur) } : UNCHANGED;
  });
  return (written?.value as AskedRefund | undefined) ?? null;
}

/** One more call asks for the same refund. Answers the record with it, or null when there is none. Call it with the dispute locked. */
export function beginCall(storage: Storage, disputeId: string, id: string): Promise<AskedRefund | null> {
  return changeAsked(storage, disputeId, cur => ({ ...cur, calls: [...cur.calls, { id, at: new Date().toISOString() }] }));
}

/**
 * A call ended. `unknown`: nobody knows what the other server did with it. `not-read`: the other server's
 * refund step never saw it, so it says nothing about any other call. `not-made`: the other server says that
 * the refund was not made, which settles every call that ended before this one began. The record goes when
 * no call is on its way and none ended without an answer. Answers the record that stays, or null. Call it
 * with the dispute locked.
 */
export async function endCall(storage: Storage, disputeId: string, id: string, how: 'unknown' | 'not-read' | 'not-made'): Promise<AskedRefund | null> {
  const kept = await changeAsked(storage, disputeId, cur => {
    const mine = cur.calls.find(c => c.id === id);
    const cutOffBefore = (c: { at: string }): boolean => how === 'not-made' && !!mine && Date.parse(c.at) + CALL_ENDS_MS < Date.parse(mine.at);
    const settles = how === 'not-made' && !!mine && !mine.crossed;
    return {
      ...cur,
      calls: cur.calls.filter(c => c.id !== id && !cutOffBefore(c)).map(c => (how === 'unknown' ? { ...c, crossed: true as const } : c)),
      unanswered: how === 'unknown' || (cur.unanswered === true && !settles),
    };
  });
  if (!kept || kept.calls.length || kept.unanswered) return kept;
  await dropAsked(storage, disputeId);
  return null;
}

/** What the provider of a dispute's work still owes this node, or null. */
export async function owedRefund(storage: Storage, disputeId: string): Promise<OwedRefund | null> {
  return ((await storage.getMemory(NS_ACROSS, `${OWED}${disputeId}`))?.value as OwedRefund | undefined) ?? null;
}

export const keepOwed = (storage: Storage, r: OwedRefund): Promise<void> => keep(storage, `${OWED}${r.dispute_id}`, r);

export async function dropOwed(storage: Storage, disputeId: string): Promise<void> {
  await storage.deleteMemory(NS_ACROSS, `${OWED}${disputeId}`);
}

/** Every unfinished refund of this node, for the timeout job; each round reads at most 500 of each kind. */
export async function listAcross(storage: Storage): Promise<{ asked: AskedRefund[]; owed: OwedRefund[] }> {
  const read = async <T>(prefix: string): Promise<T[]> =>
    (await storage.listMemory(NS_ACROSS, { prefix, limit: 500 })).map(r => r.value as T).filter(v => v && typeof v === 'object');
  return { asked: await read<AskedRefund>(ASKED), owed: await read<OwedRefund>(OWED) };
}
