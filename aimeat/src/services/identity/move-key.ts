/**
 * @file src/services/identity/move-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A home move with the person's move key, without the old home (federation phase 4, 4.3;
 *   plan doc-mxmp8be9l8tj, chapter 4.3). The old home may be gone, or refuse: the move key is the
 *   person's alone (W2), and an entry it signs is valid in the log whatever the old home says, so the
 *   person moves on this node by signing the move here.
 *
 *   WHAT THE PERSON BRINGS. Their move key, and their log: from the account export they took at the
 *   old home (`person_log.home`), or the copy this node keeps when they have a member account here.
 *   With the export's agents (their names and public keys) the agents move too, with the same keys.
 *   Their data comes back from the same export through the routes that already take it (memory
 *   import, file upload): that is their AI's work, and nothing here waits for it.
 *
 *   WHICH ACCOUNT. The account here that calls: the person's member account, or an account of this
 *   node whose own identifier was never used (its log holds only its first entry). An account with
 *   an identifier of its own that moved, has a move key, or is another person's, is refused: its
 *   identifier would end with it.
 *
 *   THEN. The move entry, signed with the move key, names this node and its key as the home and the
 *   calling account as the address; the account becomes the person's home account; the agents are
 *   made with their keys; every active peer gets the new log (moved-notice.ts), the old home too,
 *   which then makes its account a member account of this node. A peer that does not answer is told
 *   again by the hourly round while the move is fresh.
 * @structure moveWithKey(deps, ghii, input) · announceKeyMoves(deps)
 * @usage const out = await moveWithKey(deps, caller.ownerGhii, { move_key, log, agents });
 * @version-history
 *   2026-12-29 — An agent the export marks as working on a computer the old home's operator ran is made with a key
 *     nobody holds (consumer accounts phase 9).
 *   2026-12-27 — A move with more agents than the account may have is refused before anything is written
 *     (agent/agent-limit.ts; consumer accounts phase 6).
 *   2026-12-25 — The person's record names what the old home answers that it keeps (security review, decisions of
 *     portions 53 and 54).
 *   2026-12-24 — A move onto a member account ends its other sign-ins, which the former home vouched for,
 *     and the record of an earlier move away from here (security review portion 53).
 *   2026-12-22 — A move waits, 503 RETRY and nothing written, while a removed agent of a moved agent's
 *     name is not all cleared here (move-new.ts movedNamesHeld; security review portion 31, round 11).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.3).
 */
import { randomBytes } from 'node:crypto';
import { generateKeyPair, sign, verify } from '../../auth/keypair.js';
import type { AimeatConfig } from '../../config.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { accountsNow } from '../account/late-write.js';
import { agentsLimitRefusal, storeNewAgent } from '../agent/agent-limit.js';
import { emitChange } from '../event-bus.js';
import { FEDERATION_ADDRESSES_KEY, FEDERATION_PROVIDER, FEDERATION_SINCE_KEY, PERSON_PROVIDER } from '../member-account/lookup.js';
import { PERSON_LOG_KIND, verifyPersonLog, type PersonLog, type PersonLogEntry } from '../identity-record/person-log.js';
import { adoptHomeLog, forgetHomeLog, forgetRemoteLog, keepRemoteLog, personOfId, remoteLogOf, storedHomeLog } from '../identity-record/person-store.js';
import { endPersonSessions } from '../owner/session.js';
import { daysFrom, dropMoveOut, getMoveIn, listMoveIns, putMoveIn, MOVE_FORWARD_DAYS, type MoveIn } from '../identity-record/move-store.js';
import { leftFrom } from '../identity-record/move-left.js';
import { type LeftAtHome } from '../identity-record/left-at-home.js';
import { announceMove, type MoveDeps } from './move-home.js';
import { makeAgents, movedNamesHeld } from './move-new.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export interface KeyMoveInput {
  move_key: string;
  /** The person's log: the export's `person_log.home`. Optional for a member account, whose copy is here. */
  log?: unknown;
  /** The export's agents: their identifier at the old home, public key and scopes. */
  agents?: Array<{ gaii?: unknown; public_key?: unknown; on_hosted_computer?: unknown; default_scopes?: unknown; display_name?: unknown; description?: unknown }>;
}

/**
 * Move the person's home to this node, onto the calling account, with their move key. `keepSession` is
 * the session the call was made in: it stays, while the other sign-ins of a member account end.
 */
export async function moveWithKey(deps: MoveDeps, ghii: string, input: KeyMoveInput, keepSession?: string): Promise<{ ok: true; move: MoveIn } | Refusal> {
  const nodeId = deps.config.nodeId;
  const account = await accountsNow(deps.storage, ghii);
  const record = await deps.storage.getGHII(ghii);
  const owner = await deps.storage.getOwner(localAccountName(ghii));
  if (!record || !owner) return refuse(404, 'NOT_FOUND', 'No account was found for this caller.');
  const ids = record.externalIdentities ?? {};
  // The log: as the person brings it, else this node's copy of their member account's person.
  const log = (input.log ?? (ids[PERSON_PROVIDER] ? await remoteLogOf(deps.storage, ids[PERSON_PROVIDER]!) : null)) as PersonLog | null;
  if (!log) return refuse(400, 'LOG_REQUIRED', 'Bring your log: person_log.home from the account export of your old home.');
  const read = await verifyPersonLog(log);
  if (!read.ok) return refuse(400, read.code, read.message);
  const s = read.state;
  if (!s.moveKey) return refuse(409, 'NO_MOVE_KEY', 'This identifier has no move key, so it moves only with its home\'s confirmation.');
  if (s.home.node_id === nodeId) return refuse(409, 'ALREADY_HOME', 'This node is the home of that identifier already.');

  // The calling account: the person's member account, or an account whose own identifier was never used.
  if (ids[PERSON_PROVIDER] && ids[PERSON_PROVIDER] !== s.id) return refuse(409, 'ANOTHER_PERSON', 'This account belongs to another identifier.');
  const own = owner.managedBy?.startsWith('federation:') ? null : await storedHomeLog(deps.storage, ghii);
  if (own && own.id !== s.id && own.entries.length > 1) {
    return refuse(409, 'ACCOUNT_HAS_IDENTITY', 'This account has an identifier of its own that moved or has a move key. Use a new account here.');
  }
  const holder = await personOfId(deps.storage, s.id);
  if (holder && holder !== ghii) return refuse(409, 'ANOTHER_PERSON', 'Another account of this node holds that identifier.');
  // Already this identifier's home here: an old log sent again would sign a second move, a fork.
  if (own && own.id === s.id) return refuse(409, 'ALREADY_HOME', 'This account is the home of that identifier already.');
  // The log may not fork from what this node knows of the person, nor be older than what it knows.
  const kept = await keepRemoteLog(deps.storage, log);
  if (!kept.ok) return refuse(kept.status, kept.code, kept.message);
  if (kept.state.head !== s.head) return refuse(409, 'STALE_LOG', 'This node knows a later log of that identifier. Bring the latest one.');

  const nodeKey = await deps.storage.getNodeKey();
  if (!nodeKey) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const ownerName = localAccountName(ghii);
  // The agents that move: those of the person's address at the old home, under the same names here.
  const agentList = (Array.isArray(input.agents) ? input.agents : []).slice(0, 500).flatMap(a => {
    const from = str(a.gaii);
    const hash = from.indexOf('#');
    // The key was on a disk of the old home's operator, so it is not taken here: the agent signs in again.
    const signsInAgain = a.on_hosted_computer === true;
    if (hash < 1 || from.slice(hash + 1) !== s.ghii || (!signsInAgain && !str(a.public_key))) return [];
    const name = from.slice(0, hash);
    return [{ from, to: `${name}#${ownerName}@${nodeId}`, name, public_key: signsInAgain ? '' : str(a.public_key), scopes: a.default_scopes, display_name: a.display_name, description: a.description }];
  });
  const entry: PersonLogEntry = {
    kind: PERSON_LOG_KIND, op: 'move', seq: s.seq + 1, prev: s.head, at: new Date().toISOString(),
    home: { node_id: nodeId, url: deps.config.baseUrl, key: nodeKey.publicKey }, ghii,
    agents: agentList.map(a => ({ from: a.from, to: a.to })),
  };
  const text = JSON.stringify(entry);
  let signature: string;
  try {
    signature = await sign(input.move_key, text);
  } catch (err) {
    return refuse(400, 'WRONG_MOVE_KEY', `That is not a move key (${(err as Error).message}).`);
  }
  if (!(await verify(s.moveKey, text, signature))) return refuse(403, 'WRONG_MOVE_KEY', 'That is not the move key of this identifier.');
  const moved: PersonLog = { id: log.id, entries: [...log.entries, { text, signature, signer: 'move' }] };
  const check = await verifyPersonLog(moved);
  if (!check.ok) return refuse(400, check.code, check.message);
  const held = await movedNamesHeld(deps, ownerName, agentList);
  if (held) return held;
  const agentDeps = { storage: deps.storage, config: deps.config as AimeatConfig };
  const full = await agentsLimitRefusal(agentDeps, ownerName, agentList.map(a => a.name));
  if (full) return full;

  // The account here becomes the person's home account, in its own row.
  if (own && own.id !== s.id) await forgetHomeLog(deps.storage, ghii);
  await adoptHomeLog(deps.storage, ghii, moved);
  await forgetRemoteLog(deps.storage, s.id);
  const next: Record<string, string> = { ...ids, [PERSON_PROVIDER]: s.id, [FEDERATION_ADDRESSES_KEY]: [...s.addresses, ghii].join(',') };
  delete next[FEDERATION_PROVIDER];
  delete next[FEDERATION_SINCE_KEY];
  await deps.storage.updateGHII(ghii, { externalIdentities: next });
  if (owner.managedBy?.startsWith('federation:')) {
    await deps.storage.updateOwner(ownerName, { managedBy: null });
    // The sign-ins the former home vouched for end; the one the person moves from here stays.
    await endPersonSessions(deps.storage, ownerName, { keep: keepSession });
    // A person who comes back to an account they moved away from: the record of that move ends with it.
    await dropMoveOut(deps.storage, ghii);
  }
  const agents = await makeAgents(deps, ownerName, await Promise.all(agentList.map(async a => ({ name: a.name, public_key: a.public_key || (await generateKeyPair()).publicKey, scopes: a.scopes, display_name: a.display_name, description: a.description }))),
    agent => storeNewAgent(agentDeps, account, agent));

  const at = new Date().toISOString();
  const move = await putMoveIn(deps.storage, s.id, () => ({
    request_id: `mk-${randomBytes(12).toString('base64url')}`, person_id: s.id, ghii,
    from: { node_id: s.home.node_id, url: s.home.url ?? '', ghii: s.ghii }, state: 'done', by_key: true,
    asked_at: at, confirmed_at: at, done_at: at, counts: { records: 0, files: 0, agents, morsels: 0, refused: 0 },
  }));
  emitChange('identity');
  void tellKeyMove(deps, s.id, moved).catch(err => logger.warn('Telling the peers of a key move failed', { person: ghii, error: (err as Error).message }));
  logger.info('A person moved their home here with their move key', { person: ghii, from: s.home.node_id, agents });
  return { ok: true, move };
}

/** Every active peer, the old home among them, gets the new log; the answers go on the person's record. */
async function tellKeyMove(deps: MoveDeps, personId: string, log: PersonLog, only?: ReadonlySet<string>): Promise<void> {
  // What the old home keeps comes with its own answer, and nobody else's counts.
  const from = (await getMoveIn(deps.storage, personId))?.from.node_id;
  const kept: { left?: LeftAtHome } = {};
  const told = await announceMove(deps, log, deps.config.nodeId, only, (node, answer) => { if (node === from) kept.left = leftFrom(answer.left, node); });
  await putMoveIn(deps.storage, personId, cur => ({
    ...(cur as MoveIn), ...(kept.left ? { left: kept.left } : {}), peers: [...(cur?.peers ?? []).filter(p => !told.some(t => t.node === p.node)), ...told],
  }));
}

/** The round: a key move's peers that did not answer are told again while the move is fresh. */
export async function announceKeyMoves(deps: MoveDeps, now = Date.now()): Promise<void> {
  for (const m of await listMoveIns(deps.storage)) {
    if (!m.by_key || !m.done_at || Date.parse(daysFrom(m.done_at, MOVE_FORWARD_DAYS)) < now) continue;
    const again = new Set((m.peers ?? []).filter(p => p.outcome === 'unreachable').map(p => p.node));
    if (!again.size) continue;
    const log = await storedHomeLog(deps.storage, m.ghii);
    if (log) await tellKeyMove(deps, m.person_id, log, again);
  }
}

