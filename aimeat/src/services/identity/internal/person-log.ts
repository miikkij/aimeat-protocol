/**
 * @file src/services/identity/internal/person-log.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's persistent identifier and the log that says where their home is
 *   (federation phase 4, decisions W1 to W3, plan doc-mxmp8be9l8tj).
 *
 *   THE IDENTIFIER IS A HASH OF THE LOG'S FIRST ENTRY (a self-certifying identifier, as KERI and
 *   did:plc have one, with no registry). Anyone who holds the log checks that it belongs to the
 *   identifier, and nobody asks anybody. The identifier never changes; the person's address
 *   (`alice@home`) stays the name people see, and the identifier is how nodes know the same person.
 *
 *   THE LOG. Each entry is JSON text, signed over the exact text, naming the entry before it by its
 *   hash and counting up from 0:
 *     - `inception` (entry 0): the home node (id, address, its node key), the person's address there,
 *       and the person's move key when they made one. Signed by the home node.
 *     - `move-key`: the person's move key, added later. Allowed only while the log has none (a home
 *       cannot replace a move key the person holds, W2). Signed by the home node.
 *     - `move`: a new home (id, address, node key), the person's address there, and the old and new
 *       identifier of each agent that moved with its key (W6). Signed by the MOVE KEY when the log has
 *       one; only a log without a move key may be moved by its current home's node key (the person who
 *       made no move key left that power with their home, as every account has today).
 *   An entry that names a move key carries a second signature by that key, so nobody can add a key
 *   they do not hold.
 *
 *   The home's key is the home node's own Ed25519 key: the home signs with it daily already (the
 *   sign-in attestation, a forwarded call), so a person needs no key of their own until they want to
 *   move without their home.
 * @structure PERSON_LOG_KIND · PersonLogEntry · SignedLogEntry · PersonLog · PersonState ·
 *   personIdOf() · entryHash() · verifyPersonLog() · extendsLog()
 * @usage
 *   const read = await verifyPersonLog(log);
 *   if (read.ok && read.state.home.node_id === signingPeer) { ... }
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.1).
 */
import { createHash } from 'node:crypto';
import { verify } from '../../../auth/keypair.js';

export const PERSON_LOG_KIND = 'aimeat.person-log/v1';
/** How many entries a log may have: a move or a move key each add one. */
export const PERSON_LOG_MAX_ENTRIES = 64;

/** A home as an entry names it. */
export interface LogHome { node_id: string; url: string; key: string }

export interface PersonLogEntry {
  kind: typeof PERSON_LOG_KIND;
  op: 'inception' | 'move-key' | 'move';
  seq: number;
  /** The hash of the previous entry's text (entryHash), null for entry 0. */
  prev: string | null;
  at: string;
  /** For inception and move: the home. */
  home?: LogHome;
  /** For inception and move: the person's address at that home. */
  ghii?: string;
  /** For inception (optional) and move-key: the person's move key, Ed25519, base64. */
  move_key?: string;
  /** For move: each agent that moved with its key, old and new identifier. */
  agents?: { from: string; to: string }[];
}

/** An entry as it travels: the exact text and its signatures. */
export interface SignedLogEntry {
  text: string;
  /** By the home node's key, or by the move key (`signer`). */
  signature: string;
  signer: 'home' | 'move';
  /** When the entry names a move key: the signature by that key, proving the person holds it. */
  possession?: string;
}

export interface PersonLog { id: string; entries: SignedLogEntry[] }

/** What a valid log says now. */
export interface PersonState {
  id: string;
  home: LogHome;
  ghii: string;
  moveKey: string | null;
  seq: number;
  /** The hash of the last entry: a later log extends this one when it holds this entry. */
  head: string;
  /** Every address the person had, oldest first: each home's address in turn. */
  addresses: string[];
  /** Agent identifiers that moved: old to new. */
  agentMoves: { from: string; to: string }[];
}

export type LogRefusal = { ok: false; status: number; code: string; message: string };
const refuse = (message: string): LogRefusal => ({ ok: false, status: 400, code: 'INVALID_PERSON_LOG', message });

const b64url = (buf: Buffer): string => buf.toString('base64url');

/** The hash an entry is named by. */
export function entryHash(text: string): string {
  return b64url(createHash('sha256').update(text, 'utf8').digest());
}

/** The persistent identifier of the log whose entry 0 is `inceptionText`: `ap1-` and 128 bits of its hash. */
export function personIdOf(inceptionText: string): string {
  return `ap1-${b64url(createHash('sha256').update(`aimeat-person-id\u0000${inceptionText}`, 'utf8').digest().subarray(0, 16))}`;
}

/** The entry the text holds, or why it holds none: the parse error is part of the refusal. */
const parseEntry = (text: string): PersonLogEntry | string => {
  let e: PersonLogEntry;
  try {
    e = JSON.parse(text) as PersonLogEntry;
  } catch (err) {
    return `it is not JSON (${(err as Error).message})`;
  }
  return e && e.kind === PERSON_LOG_KIND && typeof e.seq === 'number' ? e : 'it is not a person log entry';
};

const validHome = (h: unknown): h is LogHome => !!h && typeof h === 'object'
  && typeof (h as LogHome).node_id === 'string' && /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test((h as LogHome).node_id)
  && typeof (h as LogHome).url === 'string' && typeof (h as LogHome).key === 'string';

/**
 * Check a log from entry 0 and answer what it says now. Every signature is checked over the text
 * as received, before the text is read for anything but its kind.
 */
export async function verifyPersonLog(log: unknown): Promise<{ ok: true; state: PersonState } | LogRefusal> {
  const l = log as PersonLog;
  if (!l || typeof l !== 'object' || typeof l.id !== 'string' || !Array.isArray(l.entries) || l.entries.length === 0) {
    return refuse('A person log has an id and at least one entry.');
  }
  if (l.entries.length > PERSON_LOG_MAX_ENTRIES) return refuse(`A person log has at most ${PERSON_LOG_MAX_ENTRIES} entries.`);
  let state: PersonState | null = null;
  for (let i = 0; i < l.entries.length; i++) {
    const s = l.entries[i];
    if (!s || typeof s.text !== 'string' || typeof s.signature !== 'string' || s.text.length > 16_384) return refuse(`Entry ${i} is not a signed entry.`);
    const e = parseEntry(s.text);
    if (typeof e === 'string') return refuse(`Entry ${i} cannot be read: ${e}.`);
    if (e.seq !== i) return refuse(`Entry ${i} is not entry ${i} of a person log.`);
    if (i === 0) {
      if (e.op !== 'inception' || e.prev !== null || !validHome(e.home) || typeof e.ghii !== 'string') return refuse('Entry 0 is the inception: a home, an address and no previous entry.');
      if (personIdOf(s.text) !== l.id) return refuse('The log is not the log of that identifier.');
      if (s.signer !== 'home' || !(await verify(e.home.key, s.text, s.signature))) return refuse('Entry 0 is not signed by the home it names.');
      if (e.move_key && !(s.possession && await verify(e.move_key, s.text, s.possession))) return refuse('Entry 0 names a move key it is not signed with.');
      state = {
        id: l.id, home: e.home, ghii: e.ghii, moveKey: e.move_key ?? null, seq: 0, head: entryHash(s.text),
        addresses: [e.ghii], agentMoves: [],
      };
      continue;
    }
    const cur = state as PersonState;
    if (e.prev !== cur.head) return refuse(`Entry ${i} does not follow entry ${i - 1}.`);
    if (e.op === 'move-key') {
      if (cur.moveKey) return refuse('The log has a move key already; a home cannot replace it.');
      if (typeof e.move_key !== 'string' || s.signer !== 'home' || !(await verify(cur.home.key, s.text, s.signature))) return refuse(`Entry ${i} is not signed by the home.`);
      if (!(s.possession && await verify(e.move_key, s.text, s.possession))) return refuse(`Entry ${i} names a move key it is not signed with.`);
      state = { ...cur, moveKey: e.move_key, seq: i, head: entryHash(s.text) };
    } else if (e.op === 'move') {
      if (!validHome(e.home) || typeof e.ghii !== 'string') return refuse(`Entry ${i} moves the person to a home and an address.`);
      const byMoveKey = s.signer === 'move' && !!cur.moveKey && await verify(cur.moveKey, s.text, s.signature);
      const byHome = s.signer === 'home' && !cur.moveKey && await verify(cur.home.key, s.text, s.signature);
      if (!byMoveKey && !byHome) {
        return refuse(cur.moveKey ? `Entry ${i} is not signed with the person's move key.` : `Entry ${i} is not signed by the home it moves from.`);
      }
      const agents = Array.isArray(e.agents) ? e.agents.filter(a => a && typeof a.from === 'string' && typeof a.to === 'string') : [];
      state = {
        ...cur, home: e.home, ghii: e.ghii, seq: i, head: entryHash(s.text),
        addresses: [...cur.addresses, e.ghii], agentMoves: [...cur.agentMoves, ...agents],
      };
    } else {
      return refuse(`Entry ${i} is of no known kind.`);
    }
  }
  return { ok: true, state: state as PersonState };
}

/** Whether `next` holds every entry of `held`, in order: a log only grows. */
export function extendsLog(held: PersonLog, next: PersonLog): boolean {
  if (held.id !== next.id || next.entries.length < held.entries.length) return false;
  return held.entries.every((e, i) => next.entries[i]?.text === e.text);
}
