/**
 * @file src/services/identity/person-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a node keeps person logs (person-log.ts): as a HOME, the log of each of its
 *   people, made the first time it is needed; as ANOTHER NODE, a copy of the log of each person who
 *   has a member account here, kept current from what their home sends (federation phase 4, 4.1,
 *   plan doc-mxmp8be9l8tj).
 *
 *   Records live under a system identity no person holds, one record per person (a memory value is
 *   a record), written on their version (record-cas.ts). A copy is replaced only by a log that holds
 *   every entry of the one kept: a log only grows, and a log that forks from the one kept is refused
 *   and reported, never taken.
 *
 *   The move key's private half is never stored (W2): the node makes the pair when the person asks,
 *   signs the entry with it once, and answers the private half to the person once.
 * @structure PERSON_GAII · homeLogOf() · personOfId() · forgetHomeLog() · forgetEarlierHomeLog() · forgetRemoteLog() · createMoveKey() · appendSignedEntry() ·
 *   keepRemoteLog() · remoteLogOf()
 * @usage
 *   const log = await homeLogOf(storage, config, 'alice@home');
 *   const kept = await keepRemoteLog(storage, incoming);
 * @version-history
 *   2026-12-25 — A forgotten log is not kept in the bin (security review portion 53, change-prover).
 *   v1.0.2 — 2026-12-21 — A first log carries the time its request began; homeLogOf forgets and refuses a
 *     log made before the account holding the address was created; forgetHomeLog takes `onlyId` and
 *     deletes on the version read; forgetEarlierHomeLog for the sweep after an erasure (change-prover run).
 *   v1.0.1 — 2026-12-14 — A log made while its person was erased is forgotten again; forgetRemoteLog for a
 *     member account's erasure (change-prover run).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { generateKeyPair, sign } from '../../auth/keypair.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import {
  PERSON_LOG_KIND, extendsLog, personIdOf, verifyPersonLog,
  type PersonLog, type PersonLogEntry, type PersonState, type SignedLogEntry,
} from './internal/person-log.js';

/** The system identity person logs live under. Not an owner: no person holds these records. */
export const PERSON_GAII = '__person_identity__';
const TAG = 'person-identity';
const HOME_PREFIX = 'person.';
const ID_PREFIX = 'person-id.';
const REMOTE_PREFIX = 'person-log.';

export class PersonStoreError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

interface HomeRecord { log: PersonLog }
const parseHome = (v: unknown): HomeRecord | null => (v && typeof v === 'object' && (v as HomeRecord).log?.id ? v as HomeRecord : null);
const parseRemote = parseHome;

async function nodeKeyOrThrow(storage: Storage): Promise<{ publicKey: string; privateKey: string }> {
  const key = await storage.getNodeKey();
  if (!key) throw new PersonStoreError(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  return key;
}

/**
 * The log of `ghii`, a person whose home is this node, made now when it has none (every account
 * gets its identifier the first time anything asks, W3: the move key comes later, when the person
 * asks for it).
 */
export async function homeLogOf(storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>, ghii: string): Promise<PersonLog> {
  const key = HOME_PREFIX + ghii;
  // The inception carries the time this request began, before anything was read: a request that began
  // before the account holding the address was created was made for an earlier person under the name.
  const began = new Date().toISOString();
  const held = parseHome((await storage.getMemory(PERSON_GAII, key))?.value);
  if (held) return held.log;
  const nodeKey = await nodeKeyOrThrow(storage);
  const entry: PersonLogEntry = {
    kind: PERSON_LOG_KIND, op: 'inception', seq: 0, prev: null, at: began,
    home: { node_id: config.nodeId, url: config.baseUrl, key: nodeKey.publicKey }, ghii,
  };
  const text = JSON.stringify(entry);
  const made: PersonLog = { id: personIdOf(text), entries: [{ text, signature: await sign(nodeKey.privateKey, text), signer: 'home' }] };
  const stored = await updateRecord(storage, PERSON_GAII, key, parseHome, cur => (cur ? UNCHANGED : { log: made }), { tag: TAG });
  const log = (stored as HomeRecord).log;
  await updateRecord(storage, PERSON_GAII, ID_PREFIX + log.id, v => v as { ghii: string } | null, cur => (cur ? UNCHANGED : { ghii }), { tag: TAG });
  // The person may have been erased while this log was made, and the name may already have a new
  // holder: either way the log is the erased person's, and whoever takes the name next must get a new
  // one (change-prover runs on phase 4.1, 2026-12-14, and on the erasure sweep, 2026-12-21).
  const account = await storage.getGHII(ghii);
  if (!account || madeBefore(log, config.nodeId, account.createdAt)) {
    await forgetHomeLog(storage, ghii, log.id);
    // By this log's own id too: the sweep after the erasure may have forgotten the home record between
    // the two writes above, and the identifier is found only through it (owner/erasure.ts; cc-joumii-a11y).
    await storage.deleteMemory(PERSON_GAII, ID_PREFIX + log.id);
    throw new PersonStoreError(404, 'NOT_FOUND', `No account ${ghii} on this node.`);
  }
  return log;
}

/**
 * Whether `log` was made on this node before `createdAt`, the creation of the account that holds its
 * address now: then it was made for an earlier person under the same name. A log that moved here
 * names another home in its inception, and is never that.
 */
function madeBefore(log: PersonLog, nodeId: string, createdAt: string): boolean {
  const first = JSON.parse(log.entries[0]?.text ?? 'null') as PersonLogEntry | null;
  return first?.op === 'inception' && first.home?.node_id === nodeId && Date.parse(first.at) < Date.parse(createdAt);
}

/**
 * Forget the home log of `ghii` at the person's erasure: a new person who registers the freed name
 * gets a new identifier, so the member accounts the former person has on other nodes never open
 * for them. With `only`, only a log it accepts (an identifier, or a test of the log), deleted on the
 * version read: a log written in between is kept. Answers whether one was forgotten.
 */
export async function forgetHomeLog(storage: Storage, ghii: string, only?: string | ((log: PersonLog) => Promise<boolean>)): Promise<boolean> {
  const record = await storage.getMemory(PERSON_GAII, HOME_PREFIX + ghii);
  const held = parseHome(record?.value);
  if (!record || !held) return false;
  if (typeof only === 'string' ? held.log.id !== only : only && !(await only(held.log))) return false;
  const deleted = only === undefined
    ? await storage.deleteMemory(PERSON_GAII, HOME_PREFIX + ghii)
    : await storage.deleteMemoryIfVersion(PERSON_GAII, HOME_PREFIX + ghii, record.version);
  if (!deleted) return false;
  await storage.deleteMemory(PERSON_GAII, ID_PREFIX + held.log.id);
  // Not kept in the bin: the log names its person's addresses and homes.
  await storage.purgeBinnedMemory(PERSON_GAII, [HOME_PREFIX + ghii, ID_PREFIX + held.log.id]);
  return true;
}

/**
 * Forget the home log of `ghii` after its person's erasure, unless it belongs to the account that holds
 * the address now: a log of no account, or one made here before that account was created, is the
 * erased person's. Answers whether one was forgotten.
 */
export async function forgetEarlierHomeLog(storage: Storage, nodeId: string, ghii: string): Promise<boolean> {
  return forgetHomeLog(storage, ghii, async (log) => {
    const account = await storage.getGHII(ghii);
    return !account || madeBefore(log, nodeId, account.createdAt);
  });
}

/**
 * Take `log` as the home log of `ghii`, a person whose home moved here (move-new.ts): the log names
 * this node as the home and `ghii` as the address, and was checked by the caller. A home log this
 * node already keeps for `ghii` is kept as it is, unless the new one extends it.
 */
export async function adoptHomeLog(storage: Storage, ghii: string, log: PersonLog): Promise<void> {
  await updateRecord(storage, PERSON_GAII, HOME_PREFIX + ghii, parseHome, cur => (cur && !extendsLog(cur.log, log) ? UNCHANGED : { log }), { tag: TAG });
  await updateRecord(storage, PERSON_GAII, ID_PREFIX + log.id, v => v as { ghii: string } | null, () => ({ ghii }), { tag: TAG });
}

/** The address of the person with identifier `id` whose log this node keeps as home, or null. */
export async function personOfId(storage: Storage, id: string): Promise<string | null> {
  const v = (await storage.getMemory(PERSON_GAII, ID_PREFIX + id))?.value as { ghii?: string } | undefined;
  return typeof v?.ghii === 'string' ? v.ghii : null;
}

/** The home log of `ghii` as stored, or null when none was made yet. */
export async function storedHomeLog(storage: Storage, ghii: string): Promise<PersonLog | null> {
  return parseHome((await storage.getMemory(PERSON_GAII, HOME_PREFIX + ghii))?.value)?.log ?? null;
}

/**
 * Add `entry`, signed, to the home log of `ghii`, after checking that the log with it is still
 * valid. Refuses an entry that does not follow the last one.
 */
export async function appendSignedEntry(storage: Storage, ghii: string, signed: SignedLogEntry): Promise<{ log: PersonLog; state: PersonState }> {
  let result: { log: PersonLog; state: PersonState } | null = null;
  let refusal: { status: number; code: string; message: string } | null = null;
  await updateRecord(storage, PERSON_GAII, HOME_PREFIX + ghii, parseHome, async cur => {
    if (!cur) { refusal = { status: 404, code: 'NO_PERSON_LOG', message: `This node keeps no log for ${ghii}.` }; return UNCHANGED; }
    const next: PersonLog = { id: cur.log.id, entries: [...cur.log.entries, signed] };
    const read = await verifyPersonLog(next);
    if (!read.ok) { refusal = read; return UNCHANGED; }
    result = { log: next, state: read.state };
    return { log: next };
  }, { tag: TAG });
  if (refusal) { const r = refusal as { status: number; code: string; message: string }; throw new PersonStoreError(r.status, r.code, r.message); }
  return result as unknown as { log: PersonLog; state: PersonState };
}

/**
 * Make the person's move key: the node makes the pair, adds the move-key entry signed by this home
 * and by the new key, and answers the private half once. Refused when the log has a move key already.
 */
export async function createMoveKey(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>, ghii: string,
): Promise<{ privateKey: string; publicKey: string; log: PersonLog; state: PersonState }> {
  const log = await homeLogOf(storage, config, ghii);
  const read = await verifyPersonLog(log);
  if (!read.ok) throw new PersonStoreError(500, read.code, read.message);
  if (read.state.moveKey) throw new PersonStoreError(409, 'MOVE_KEY_SET', 'This person has a move key already. Only its holder moves the home; it cannot be replaced here.');
  const nodeKey = await nodeKeyOrThrow(storage);
  const pair = await generateKeyPair();
  const entry: PersonLogEntry = {
    kind: PERSON_LOG_KIND, op: 'move-key', seq: read.state.seq + 1, prev: read.state.head, at: new Date().toISOString(), move_key: pair.publicKey,
  };
  const text = JSON.stringify(entry);
  const signed: SignedLogEntry = { text, signature: await sign(nodeKey.privateKey, text), signer: 'home', possession: await sign(pair.privateKey, text) };
  const out = await appendSignedEntry(storage, ghii, signed);
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, ...out };
}

/**
 * Keep `incoming` as this node's copy of a person's log, when it is valid and holds every entry of
 * the copy kept. A log that forks from the copy is refused LOG_FORK. Answers what the log says now.
 */
export async function keepRemoteLog(storage: Storage, incoming: unknown): Promise<{ ok: true; state: PersonState; changed: boolean } | { ok: false; status: number; code: string; message: string }> {
  const read = await verifyPersonLog(incoming);
  if (!read.ok) return read;
  const log = incoming as PersonLog;
  let changed = false;
  let forked = false;
  await updateRecord(storage, PERSON_GAII, REMOTE_PREFIX + log.id, parseRemote, cur => {
    if (!cur) { changed = true; return { log }; }
    if (cur.log.entries.length === log.entries.length && extendsLog(cur.log, log)) return UNCHANGED;
    if (extendsLog(cur.log, log)) { changed = true; return { log }; }
    // An older copy than the one kept is no news; a different history is a fork.
    if (extendsLog(log, cur.log)) return UNCHANGED;
    forked = true;
    return UNCHANGED;
  }, { tag: TAG });
  if (forked) return { ok: false, status: 409, code: 'LOG_FORK', message: `The log of ${log.id} differs from the one this node keeps; it was not taken.` };
  const kept = await remoteLogOf(storage, log.id);
  const now = kept ? await verifyPersonLog(kept) : read;
  return now.ok ? { ok: true, state: now.state, changed } : now;
}

/**
 * Forget this node's copy of the log of `id`, at the erasure of the member account it was kept for.
 * Answers whether there was one.
 */
export async function forgetRemoteLog(storage: Storage, id: string): Promise<boolean> {
  if (!(await storage.getMemory(PERSON_GAII, REMOTE_PREFIX + id))) return false;
  await storage.bulkDeleteMemory([{ ownerGaii: PERSON_GAII, key: REMOTE_PREFIX + id }]);
  return true;
}

/** This node's copy of the log of `id`, or null. */
export async function remoteLogOf(storage: Storage, id: string): Promise<PersonLog | null> {
  return parseRemote((await storage.getMemory(PERSON_GAII, REMOTE_PREFIX + id))?.value)?.log ?? null;
}

