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
 *   its time to live, or when the member acknowledges it. At most HOLD_PER_MEMBER per member; past that
 *   the sender is answered as before, unreachable, and tries again.
 *
 *   HANDING OVER. The documents the member fetches carry up to HAND_OVER_AT_ONCE held envelopes with the
 *   time the hub took each. The member opens each as it would have when it was sent (openEnvelope at the
 *   time the hub took it: within five minutes of the sender's clock, as on any relay), runs it, and
 *   acknowledges what it ran (POST /v1/federation/networks/{id}/held/ack); the hub then deletes those.
 *   A message delivered twice is kept once (federated intake keeps a message per id), and a receipt or
 *   reaction again is the same.
 *   Only messages, read receipts and reactions are kept: a step of work has its own outbox
 *   (work/outbox.ts) and is never left with a hub.
 * @structure HOLD_DAYS · HOLD_MS · HOLD_PER_MEMBER · holdEnvelope() · heldFor() · dropHeld()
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
/** At most this many are handed over in one sync. */
export const HAND_OVER_AT_ONCE = 50;

const KEPT_TYPES = new Set(['message', 'receipt', 'reaction']);
const keyOf = (member: string, id: string) => `held.${member}.${id}`;

export interface HeldEnvelope { id: string; network: string; held_at: string; envelope: unknown }

/** Keep `envelope` for `member` of `network`; true when it is kept, false when it is of a kind not kept or the member's room is full. */
export async function holdEnvelope(storage: Storage, network: string, member: string, envelope: unknown): Promise<boolean> {
  const e = envelope as { id?: unknown; type?: unknown } | null;
  const id = typeof e?.id === 'string' ? e.id : '';
  if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id) || !KEPT_TYPES.has(String(e?.type))) return false;
  const kept = await storage.listMemory(NETWORK_GAII, { prefix: `held.${member}.`, limit: HOLD_PER_MEMBER + 1 });
  if (kept.length >= HOLD_PER_MEMBER) return false;
  const value: HeldEnvelope = { id, network, held_at: new Date().toISOString(), envelope };
  // Kept once: the same envelope offered again keeps the time the hub first took it.
  await updateRecord(storage, NETWORK_GAII, keyOf(member, id), v => v as HeldEnvelope | null,
    cur => cur ?? value, { tag: 'federation-held', ttlHours: HOLD_DAYS * 24 });
  return true;
}

/** The envelopes kept for `member` of `network`, oldest first, at most HAND_OVER_AT_ONCE. */
export async function heldFor(storage: Storage, network: string, member: string): Promise<HeldEnvelope[]> {
  const kept = await storage.listMemory(NETWORK_GAII, { prefix: `held.${member}.`, limit: HOLD_PER_MEMBER });
  return kept.map(r => r.value as HeldEnvelope)
    .filter(v => !!v && v.network === network)
    .sort((a, b) => a.held_at.localeCompare(b.held_at))
    .slice(0, HAND_OVER_AT_ONCE);
}

/** Delete what `member` acknowledged of `network`; answers how many went. */
export async function dropHeld(storage: Storage, network: string, member: string, ids: readonly string[]): Promise<number> {
  let n = 0;
  for (const id of ids.slice(0, HAND_OVER_AT_ONCE)) {
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) continue;
    const rec = await storage.getMemory(NETWORK_GAII, keyOf(member, id));
    if (!rec || (rec.value as HeldEnvelope | null)?.network !== network) continue;
    if (await storage.deleteMemory(NETWORK_GAII, keyOf(member, id))) n++;
  }
  return n;
}
