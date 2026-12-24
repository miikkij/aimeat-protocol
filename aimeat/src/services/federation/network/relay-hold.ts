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
 *   of those from one sending node, and in bytes: 1 MB an envelope, 20 MB per member, 5 MB of it from one
 *   sending node, and 20 MB from one sending node over all members. Past that the sender is answered as
 *   before, unreachable, and tries again. A member withdrawn or gone is handed nothing, and what was kept for it is deleted (dropAllHeld).
 *
 *   HANDING OVER. The documents the member fetches carry up to HAND_OVER_AT_ONCE held envelopes, about 2.5 MB of them, with the
 *   time the hub took each, and the senders take turns when not all fit. The member opens each as it would have when it was sent (openEnvelope at the
 *   time the hub took it: within five minutes of the sender's clock, as on any relay), runs it, and
 *   acknowledges what it ran (POST /v1/federation/networks/{id}/held/ack); the hub then deletes those.
 *   A message delivered twice is kept once (federated intake keeps a message per id), and a receipt or
 *   reaction again is the same.
 *   Only messages, read receipts and reactions are kept: a step of work has its own outbox
 *   (work/outbox.ts) and is never left with a hub.
 * @structure HOLD_DAYS · HOLD_MS · HOLD_PER_MEMBER · HOLD_PER_SENDER · isKeptKind() · holdEnvelope() · heldFor() · dropHeld() · dropAllHeld()
 * @usage const held = await holdEnvelope(storage, network, target, envelope);
 * @version-history
 *   2026-12-23 — The rooms are bounded in bytes too, and one sender's over all members; they are counted
 *     from the rows without reading an envelope; one sync carries what a member can read, the senders in
 *     turns; a sender is a node of one hub's network, not a node id (security review portion 47).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase B.4).
 */
import type { Storage } from '../../../storage/interface.js';
import { NETWORK_GAII } from './store.js';
import { UNCHANGED, updateRecord } from '../../record-cas.js';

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

const MB = 1024 * 1024;
/** One envelope: the longest text a message may have (200 000 characters of three bytes), sealed, is about 0.8 MB. */
const HOLD_ENVELOPE_BYTES = MB;
/** What is kept for one member, from everyone. */
const HOLD_MEMBER_BYTES = 20 * MB;
/** What is kept for one member from one sending node. */
const HOLD_SENDER_BYTES = 5 * MB;
/** What one sending node keeps at this hub, for every member together. */
const HOLD_SENDER_HUB_BYTES = 20 * MB;
/** What one sync carries, with room left in the 4 MB a member reads for the rules and the withdrawals. */
const HAND_OVER_BYTES = 2.5 * MB;

const KEPT_TYPES = new Set(['message', 'receipt', 'reaction']);
/** Whether a hub keeps an envelope of this kind; a member runs no other kind from what was kept (relay-receive.ts). */
export const isKeptKind = (type: unknown): boolean => KEPT_TYPES.has(String(type));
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
 * One kept record as its row says it, without the envelope: the rooms are counted from these, so a
 * member with megabytes kept for it costs a count and no read of them. `sender` and `network` are the
 * record's tags; a record written before 2026-12-23 has neither and counts toward its member only.
 */
interface KeptRow { key: string; id: string; bytes: number; at: string; sender: string | null; network: string | null }

const TAG = 'federation-held';
/**
 * Who sent an envelope: the node id and the hub whose network it is a member of. A partner network's hub
 * admits its own members, so its member may carry the node id of a member here and be another server.
 */
const senderOf = (e: { hub?: unknown; from_node: string }): string => `${typeof e.hub === 'string' ? e.hub : ''}/${e.from_node}`;
const senderTag = (sender: string) => `from:${sender}`;
const networkTag = (network: string) => `net:${network}`;
const tagged = (tags: readonly string[] | undefined, word: string): string | null => tags?.find(t => t.startsWith(word))?.slice(word.length) ?? null;
const byAge = (a: KeptRow, b: KeptRow) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key);

/**
 * The rows kept for `member` itself, oldest first. A node id may hold a dot, so the prefix of "acme"
 * also matches what is kept for "acme.eu": a key whose rest after the prefix is not an envelope id
 * (which has no dot) is another member's.
 */
async function rowsFor(storage: Storage, member: string): Promise<KeptRow[]> {
  const prefix = prefixOf(member);
  return toRows(await storage.listMemoryMeta(NETWORK_GAII, { prefix }), key => key.slice(prefix.length));
}

/** The rows of every member that `sender` filled, oldest first. */
async function rowsFrom(storage: Storage, sender: string): Promise<KeptRow[]> {
  return toRows(await storage.listMemoryMeta(NETWORK_GAII, { prefix: 'held.', tags: [senderTag(sender)] }), key => key.slice(key.lastIndexOf('.') + 1));
}

function toRows(meta: Awaited<ReturnType<Storage['listMemoryMeta']>>, idOf: (key: string) => string): KeptRow[] {
  return meta.map(r => ({ key: r.key, id: idOf(r.key), bytes: r.byteSize, at: r.updatedAt, sender: tagged(r.tags, 'from:'), network: tagged(r.tags, 'net:') }))
    .filter(r => ID_RE.test(r.id)).sort(byAge);
}

/** Whether the first rows of `rows`, up to and with `key`, are inside `count` records and `bytes` bytes. */
function inside(rows: KeptRow[], key: string, count: number, bytes: number): boolean {
  let sum = 0;
  for (const [i, r] of rows.entries()) {
    sum += r.bytes;
    if (i >= count || sum > bytes) return false;
    if (r.key === key) return true;
  }
  return false;
}

/**
 * Keep `envelope` for `member` of `network`; true when it is kept, false when it is of a kind not kept,
 * larger than one message can be, or the member's room, the sender's share of it, or the sender's share
 * of the hub is full. Each room is a number of envelopes and a number of bytes. The rooms are checked
 * after the write as well: of envelopes kept at the same moment, the ones past a room by age and key
 * remove themselves, so the rooms hold on any number of processes without a lock.
 */
export async function holdEnvelope(storage: Storage, network: string, member: string, envelope: unknown): Promise<boolean> {
  const e = envelope as { id?: unknown; type?: unknown; from_node?: unknown; hub?: unknown } | null;
  const id = typeof e?.id === 'string' ? e.id : '';
  const from_node = typeof e?.from_node === 'string' ? e.from_node : '';
  if (!id || !ID_RE.test(id) || !from_node || !isKeptKind(e?.type)) return false;
  const sender = senderOf({ hub: e?.hub, from_node });
  const value: KeptRecord = { id, network, held_at: new Date().toISOString(), from_node, text: JSON.stringify(envelope) };
  const bytes = Buffer.byteLength(value.text, 'utf8');
  if (bytes > HOLD_ENVELOPE_BYTES) return false;
  const key = keyOf(member, id);
  /** The three rooms: the member's, the sender's share of it, and what the sender keeps here for everyone. */
  const rooms = async (): Promise<[KeptRow[], number, number][]> => {
    const mine = await rowsFor(storage, member);
    return [
      [mine, HOLD_PER_MEMBER, HOLD_MEMBER_BYTES],
      [mine.filter(r => r.sender === sender), HOLD_PER_SENDER, HOLD_SENDER_BYTES],
      [await rowsFrom(storage, sender), Infinity, HOLD_SENDER_HUB_BYTES],
    ];
  };
  const before = await rooms();
  if (before[0]![0].some(r => r.key === key)) return true;
  if (before.some(([rows, count, max]) => rows.length >= count || rows.reduce((n, r) => n + r.bytes, bytes) > max)) return false;
  let fresh = false;
  // Kept once: the same envelope offered again keeps the time the hub first took it.
  await updateRecord(storage, NETWORK_GAII, key, v => v as KeptRecord | null,
    cur => { fresh = !cur; return cur ? UNCHANGED : value; }, { tag: TAG, tags: [TAG, senderTag(sender), networkTag(network)], ttlHours: HOLD_DAYS * 24 });
  if (!fresh) return true;
  if ((await rooms()).every(([rows, count, max]) => inside(rows, key, count, max))) return true;
  await storage.deleteMemory(NETWORK_GAII, key);
  return false;
}

/**
 * The envelopes kept for `member` of `network`, oldest first: at most HAND_OVER_AT_ONCE and about
 * HAND_OVER_BYTES, because a member reads at most 4 MB of an answer (utils/peer-fetch.ts) and one it
 * cannot read would come again at every sync. The rest comes in the next syncs, as these are acknowledged.
 * When not all fit, the senders take turns: a member may be unable to take one sender's envelopes for days
 * (a server whose key its operator has yet to decide on), and those must not keep the others' from it.
 */
export async function heldFor(storage: Storage, network: string, member: string): Promise<HeldEnvelope[]> {
  const out: Array<{ row: KeptRow; held: HeldEnvelope }> = [];
  let bytes = 0;
  /** Senders whose next envelope did not fit: their later ones wait too, so each sender's order holds. */
  const waits = new Set<string | null>();
  for (const row of inTurns((await rowsFor(storage, member)).filter(r => r.network === null || r.network === network))) {
    if (out.length >= HAND_OVER_AT_ONCE) break;
    if (waits.has(row.sender)) continue;
    if (out.length > 0 && bytes + row.bytes > HAND_OVER_BYTES) { waits.add(row.sender); continue; }
    const v = (await storage.getMemory(NETWORK_GAII, row.key))?.value as KeptRecord | null | undefined;
    if (!v || v.network !== network || typeof v.text !== 'string') continue;
    bytes += row.bytes;
    out.push({ row, held: { id: v.id, network: v.network, held_at: v.held_at, envelope: JSON.parse(v.text) as unknown } });
  }
  return out.sort((a, b) => byAge(a.row, b.row)).map(x => x.held);
}

/** `rows` (oldest first) with each sender's oldest first, then each sender's second, and so on. */
function inTurns(rows: KeptRow[]): KeptRow[] {
  const seen = new Map<string | null, number>();
  const turn = new Map(rows.map(r => {
    const n = seen.get(r.sender) ?? 0;
    seen.set(r.sender, n + 1);
    return [r, n] as const;
  }));
  return [...rows].sort((a, b) => turn.get(a)! - turn.get(b)! || byAge(a, b));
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
  for (const row of await rowsFor(storage, member)) {
    const of = row.network ?? ((await storage.getMemory(NETWORK_GAII, row.key))?.value as KeptRecord | null | undefined)?.network;
    if (of === network && await storage.deleteMemory(NETWORK_GAII, row.key)) n++;
  }
  return n;
}
