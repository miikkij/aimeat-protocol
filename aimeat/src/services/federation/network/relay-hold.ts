/**
 * @file src/services/federation/network/relay-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hub keeps an envelope for a member that does not answer (federation phase B.4).
 *
 *   WHY. A member that is away (a personal node that is off, a server being updated) missed every
 *   message relayed to it while away, and the sender tried again for a week. The hub now keeps a sealed
 *   message, read receipt or reaction it could not hand over, for HOLD_DAYS, and the member takes it on
 *   its next sync with the hub (member.ts syncOne, every five minutes).
 *
 *   WHAT THE HUB KEEPS. The envelope as the sender sealed it: the hub cannot read the inside (relay-
 *   envelope.ts), so keeping it changes nothing of what the hub knows. One record per envelope, in the
 *   network namespace (`held.<member>.<envelope id>`, the network named inside), gone after HOLD_DAYS by
 *   its time to live, or when the member acknowledges it. At most HOLD_PER_MEMBER per member and HOLD_PER_SENDER
 *   of those from one sending node; past that the sender is answered as before, unreachable, and tries
 *   again. A member withdrawn or gone is handed nothing, and what was kept for it is deleted (dropAllHeld).
 *
 *   HANDING OVER. The documents the member fetches carry up to HAND_OVER_AT_ONCE held envelopes with the
 *   time the hub took each. The member opens each as it would have when it was sent (openEnvelope at the
 *   time the hub took it: within five minutes of the sender's clock, as on any relay), runs it, and
 *   acknowledges what it ran (POST /v1/federation/networks/{id}/held/ack); the hub then deletes those.
 *   A message delivered twice is kept once (federated intake keeps a message per id), and a receipt or
 *   reaction again is the same.
 *   Only messages, read receipts and reactions are kept: a step of work has its own outbox
 *   (work/outbox.ts) and is never left with a hub.
 * @structure HOLD_DAYS · HOLD_MS · HOLD_PER_MEMBER · HOLD_PER_SENDER · holdEnvelope() · heldFor() · dropHeld() · dropAllHeld()
 * @usage const held = await holdEnvelope(storage, network, target, envelope);
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase B.4).
 */
import type { Storage } from '../../../storage/interface.js';
import { NETWORK_GAII } from './store.js';
import { updateRecord } from '../../record-cas.js';

/** How long the hub keeps an envelope for a member that is away, as the sender's own tries last. */
export const HOLD_DAYS = 7;
/** HOLD_DAYS in milliseconds: how long a receiving node remembers a relay envelope's signature. */
export const HOLD_MS = HOLD_DAYS * 86_400_000;
/** At most this many envelopes are kept for one member. */
export const HOLD_PER_MEMBER = 500;
/** At most this many of them from one sending node, so one sender cannot fill a member's room. */
export const HOLD_PER_SENDER = 100;
/** At most this many are handed over in one sync. */
export const HAND_OVER_AT_ONCE = 50;

const KEPT_TYPES = new Set(['message', 'receipt', 'reaction']);
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const prefixOf = (member: string) => `held.${member}.`;
const keyOf = (member: string, id: string) => `${prefixOf(member)}${id}`;

/** What the member is handed: the envelope as the sender wrote it. */
export interface HeldEnvelope { id: string; network: string; held_at: string; envelope: unknown }

/**
 * What the hub stores. The envelope is kept as the text it came in: a JSON column of PostgreSQL
 * reorders an object's keys, and the sender's signature is over the envelope as it was written.
 */
interface KeptRecord { id: string; network: string; held_at: string; from_node: string; text: string }

/**
 * The records kept for `member` itself. A node id may hold a dot, so the prefix of "acme" also matches
 * what is kept for "acme.eu": a key whose rest after the prefix is not an envelope id (which has no dot)
 * is another member's.
 */
async function keptFor(storage: Storage, member: string, limit: number): Promise<KeptRecord[]> {
  const prefix = prefixOf(member);
  const rows = await storage.listMemory(NETWORK_GAII, { prefix, limit });
  return rows.filter(r => r.key.startsWith(prefix) && ID_RE.test(r.key.slice(prefix.length)))
    .map(r => r.value as KeptRecord).filter(v => !!v && typeof v.held_at === 'string' && typeof v.text === 'string');
}

const senderOf = (v: KeptRecord) => v.from_node;
const byAge = (a: KeptRecord, b: KeptRecord) => a.held_at.localeCompare(b.held_at) || a.id.localeCompare(b.id);

/**
 * Keep `envelope` for `member` of `network`; true when it is kept, false when it is of a kind not kept
 * or the member's room, or the sender's share of it, is full. The room is checked after the write as
 * well: of envelopes kept at the same moment, the ones past the room by age and id remove themselves,
 * so the room holds on any number of processes without a lock.
 */
export async function holdEnvelope(storage: Storage, network: string, member: string, envelope: unknown): Promise<boolean> {
  const e = envelope as { id?: unknown; type?: unknown; from_node?: unknown } | null;
  const id = typeof e?.id === 'string' ? e.id : '';
  const sender = typeof e?.from_node === 'string' ? e.from_node : '';
  if (!id || !ID_RE.test(id) || !sender || !KEPT_TYPES.has(String(e?.type))) return false;
  const full = (kept: KeptRecord[]) => kept.length >= HOLD_PER_MEMBER || kept.filter(v => senderOf(v) === sender).length >= HOLD_PER_SENDER;
  if (full(await keptFor(storage, member, HOLD_PER_MEMBER * 2))) return false;
  const value: KeptRecord = { id, network, held_at: new Date().toISOString(), from_node: sender, text: JSON.stringify(envelope) };
  let fresh = false;
  // Kept once: the same envelope offered again keeps the time the hub first took it.
  await updateRecord(storage, NETWORK_GAII, keyOf(member, id), v => v as KeptRecord | null,
    cur => { fresh = !cur; return cur ?? value; }, { tag: 'federation-held', ttlHours: HOLD_DAYS * 24 });
  if (!fresh) return true;
  const kept = (await keptFor(storage, member, HOLD_PER_MEMBER * 4)).sort(byAge);
  const rank = kept.findIndex(v => v.id === id);
  const senderRank = kept.filter(v => senderOf(v) === sender).findIndex(v => v.id === id);
  if (rank >= 0 && rank < HOLD_PER_MEMBER && senderRank >= 0 && senderRank < HOLD_PER_SENDER) return true;
  await storage.deleteMemory(NETWORK_GAII, keyOf(member, id));
  return false;
}

/** The envelopes kept for `member` of `network`, oldest first, at most HAND_OVER_AT_ONCE. */
export async function heldFor(storage: Storage, network: string, member: string): Promise<HeldEnvelope[]> {
  return (await keptFor(storage, member, HOLD_PER_MEMBER * 2))
    .filter(v => v.network === network)
    .sort(byAge)
    .slice(0, HAND_OVER_AT_ONCE)
    .map(v => ({ id: v.id, network: v.network, held_at: v.held_at, envelope: JSON.parse(v.text) as unknown }));
}

/** Delete what `member` acknowledged of `network`; answers how many went. */
export async function dropHeld(storage: Storage, network: string, member: string, ids: readonly string[]): Promise<number> {
  let n = 0;
  for (const id of ids.slice(0, HAND_OVER_AT_ONCE)) {
    if (!ID_RE.test(id)) continue;
    const rec = await storage.getMemory(NETWORK_GAII, keyOf(member, id));
    if (!rec || (rec.value as KeptRecord | null)?.network !== network) continue;
    if (await storage.deleteMemory(NETWORK_GAII, keyOf(member, id))) n++;
  }
  return n;
}

/**
 * Delete everything kept for `member` of `network`: a withdrawn member or one that left is handed
 * nothing, and a node admitted again under the same id could not open what was sealed for its old key.
 * Answers how many went.
 */
export async function dropAllHeld(storage: Storage, network: string, member: string): Promise<number> {
  let n = 0;
  for (const v of await keptFor(storage, member, HOLD_PER_MEMBER * 4)) {
    if (v.network === network && await storage.deleteMemory(NETWORK_GAII, keyOf(member, v.id))) n++;
  }
  return n;
}
