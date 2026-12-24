/**
 * @file src/commerce/renewal-notes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The note a renewal keeps while its card charge is on its way. It is written right before the
 *   payment provider is asked and deleted with what the answer led to: the new period, a refund, or the
 *   seller's record of a payment that could not be returned. So a note that is there says one thing: this
 *   charge may have been made, and nobody has written what came of it.
 *
 *   WHY NOT ON THE SUBSCRIPTION. The buyer cancels, buys the next period by hand, is refunded, or erases the
 *   account, and each of these writes the subscription again or removes it. A mark kept there went with it,
 *   and so did the charge (security review portion 36). The note has a record of its own, under a system
 *   namespace no account, agent or app writes in, so it stays until renewal-left-charges.ts has settled it.
 *
 *   ERASURE. A note names the buyer. It outlives the buyer's account only while their charge is unsettled, at
 *   most LEFT_CHARGE_DAYS days after the first daily run that finds it left: the money may be theirs.
 * @structure NS_RENEWAL_CHARGES · RenewalNote · readRenewalNote · keepRenewalNote · dropRenewalNote ·
 *   leftRenewalNotes · takeLeftNote · markNote · endNotesOf
 * @usage
 *   await keepRenewalNote(storage, { by: 'subscription', reference, … });
 *   const { trackingCode } = await handler.chargeSaved(…);
 *   await dropRenewalNote(storage, 'subscription', reference);   // in the transaction that writes the period
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 36).
 */
import { createHash, randomInt } from 'node:crypto';
import type { Storage } from '../storage/interface.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';

/** The system namespace of the notes. */
export const NS_RENEWAL_CHARGES = 'commerce-renewal-charges';
const TAG = 'renewal-charge';
/** A note lives as long as it is not settled; this only bounds one that nothing reads any more. */
const TTL_HOURS = 120 * 24;

/** Which renewal job charged: an extension's plan and an app's membership, or a package's update service. */
export type RenewalJob = 'subscription' | 'package';

export interface RenewalNote {
  by: RenewalJob;
  /** Names the subscription and the period; the provider finds the charge by it. */
  reference: string;
  buyer_ghii: string;
  /** The buyer as `reference` spells them. */
  buyer_in_reference: string;
  /** A place bought it, which has no account here to tell. */
  place?: true;
  seller_ghii: string;
  handler: string;
  amount: number;
  currency: string;
  period_days: number;
  /** What was renewed, in the buyer's words. */
  title: string;
  /** The agent whose daily limit counts the amount. */
  agent?: string;
  /** Which subscription it is, as its job looks it up. */
  of: Record<string, string>;
  /** When the provider was first asked for this charge. */
  at: string;
  /** When it was last asked. */
  asked_at: string;
  /** The provider's key of a charge it did not answer about (possible-payment.ts). */
  charge_key?: string;
  /** When a daily run first found that no renewal asks about it any more. */
  left_since?: string;
  /** The provider's id of the charge that a run began to refund. Its refund may have been made. */
  refunding?: string;
  /** The refund is made and everybody who hears of it has heard; only what was given elsewhere goes back still. */
  told?: true;
  /** A refund of an earlier payment ended the purchase itself, so nothing of it is given again. */
  ended?: true;
}

const keyOf = (by: RenewalJob, reference: string): string => `${by}.${createHash('sha256').update(reference).digest('hex').slice(0, 40)}`;

function parseNote(value: unknown): RenewalNote | null {
  const v = value as RenewalNote | null | undefined;
  return v && typeof v.reference === 'string' && typeof v.at === 'string' && typeof v.asked_at === 'string' ? v : null;
}

/** The note of the renewal `reference`, or null: then no charge of it is without an answer. */
export async function readRenewalNote(storage: Storage, by: RenewalJob, reference: string): Promise<RenewalNote | null> {
  return parseNote((await storage.getMemory(NS_RENEWAL_CHARGES, keyOf(by, reference)))?.value);
}

/** Write the note before the provider is asked; one that is there keeps its first date and its charge key. */
export async function keepRenewalNote(storage: Storage, note: Omit<RenewalNote, 'asked_at'>): Promise<void> {
  const now = new Date().toISOString();
  await updateRecord<RenewalNote | null>(storage, NS_RENEWAL_CHARGES, keyOf(note.by, note.reference), parseNote,
    cur => ({ ...note, ...(cur?.charge_key ? { charge_key: cur.charge_key } : {}), at: cur?.at ?? note.at, asked_at: now }),
    { tag: TAG, ttlHours: TTL_HOURS, firstVersion: randomInt(1, 1_000_000_000) });
}

/** The charge has an answer, and what follows from it is written. */
export async function dropRenewalNote(storage: Storage, by: RenewalJob, reference: string): Promise<void> {
  await storage.deleteMemory(NS_RENEWAL_CHARGES, keyOf(by, reference));
}

/** Every note of one job. */
export async function leftRenewalNotes(storage: Storage, by: RenewalJob): Promise<RenewalNote[]> {
  return (await storage.listMemory(NS_RENEWAL_CHARGES, { prefix: `${by}.` })).map(r => parseNote(r.value)).filter((n): n is RenewalNote => !!n);
}

/** Take a note to settle it, on its version: of two runs at the same moment one gets it. Null when it moved. */
export async function takeLeftNote(storage: Storage, note: RenewalNote, now: number): Promise<RenewalNote | null> {
  let taken: RenewalNote | null = null;
  const at = new Date(now).toISOString();
  await updateRecord<RenewalNote | null>(storage, NS_RENEWAL_CHARGES, keyOf(note.by, note.reference), parseNote, cur => {
    taken = cur && cur.asked_at === note.asked_at ? { ...cur, asked_at: at, left_since: cur.left_since ?? at } : null;
    return taken ?? UNCHANGED;
  }, { tag: TAG, ttlHours: TTL_HOURS });
  return taken;
}

/** Write on the note how far its settling is, so a run that stops after this step is taken up by the next one. */
export async function markNote(storage: Storage, note: RenewalNote, mark: Pick<RenewalNote, 'refunding' | 'told' | 'ended'>): Promise<void> {
  await updateRecord<RenewalNote | null>(storage, NS_RENEWAL_CHARGES, keyOf(note.by, note.reference), parseNote,
    cur => (cur ? { ...cur, ...mark } : UNCHANGED), { tag: TAG, ttlHours: TTL_HOURS });
}

/** A refund ended the purchase whose parts `of` names: say so on the notes of its renewals. */
export async function endNotesOf(storage: Storage, by: RenewalJob, of: Record<string, string>): Promise<void> {
  for (const note of await leftRenewalNotes(storage, by)) {
    if (Object.entries(of).every(([part, value]) => note.of[part] === value)) await markNote(storage, note, { ended: true });
  }
}
