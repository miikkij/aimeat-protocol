/**
 * @file src/services/identity/move-home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The OLD home's side of a home move (federation phase 4, 4.2, plan doc-mxmp8be9l8tj,
 *   decisions W4 to W8).
 *
 *   1. REQUEST (receiveMoveRequest). The new home asks, signed, for one of this node's people, naming
 *      itself, its key and the person's account there. The request waits for the person.
 *   2. CONFIRM (confirmMoveOut). The person, in person, confirms on this node. This node writes the
 *      move into the person's log: signed with the person's move key when the log has one (the person
 *      gives it once, it is not kept), else with this home's key. The person's account here becomes
 *      a member account of the new home in the same row (W4): it keeps its name (W5), its teams, its
 *      shares and its conversations, signs in only through the new home, and every session of it
 *      ends. The new home gets the log, the agents with their keys (W6), the morsel balance (W7) and
 *      the person's leave for other servers; every peer gets the new log.
 *   3. RECORDS (recordsPage). The new home takes the person's memory records, and their agents'
 *      memory, a page at a time, for the confirmed move only.
 *   4. DONE (moveDone). The new home says everything arrived: the morsels here go to zero (they are
 *      at the new home), the agents here are removed (they act from the new home), and when the
 *      person confirms there, the moved memory records here are removed. Otherwise the purge round
 *      removes them 30 days after the confirmation (W8).
 *
 *   WHAT NEVER LEAVES: a shared place's records and files, credentials, and a service's own records
 *   (moved-record.ts recordStays, fileStays). They are neither sent nor removed; a page names the
 *   credentials and the files among them (`stays`). Only the person's present home gets a page, and none after the
 *   move is done.
 * @structure receiveMoveRequest() · confirmMoveOut() · cancelMoveOut() · recordsPage() · moveDone() ·
 *   moveRound()
 * @usage const out = await confirmMoveOut(deps, caller.ownerGhii, { request_id });
 * @version-history
 *   2027-01-02 — The balance that leaves with the person has a line in their ledger (takeMovedMorsels; Core 2027-01 PACE-04).
 *   2026-12-29 — A computer the operator runs for the person stays here: its anchor does not move, and an agent
 *     whose key is on it moves with a key nobody holds, so it signs in again (consumer accounts phase 9).
 *   2026-12-25 — The confirmation and the done message answer what the move leaves here: connected accounts,
 *     scheduled posts, and the home computers whose permission it ended (security review, decisions of portions
 *     53 and 54).
 *   2026-12-25 — The new home gets the list of the person's organisms here once it took the move; it learned
 *     of them only when a membership happened to change after the confirmation.
 *   2026-12-24 — A shared place's rows and files, secrets and service records stay here; pages go to the present
 *     home and only while the move is under way; a replaced request is named and confirmed by its id; the round
 *     drops a record of another holder of the name (security review portion 53).
 *   2026-12-24 — A home computer holds no member account, so it gets no log of a moved person.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { randomUUID } from 'node:crypto';
import { isHomePeer } from '../federation-record/tiers.js';
import { generateKeyPair, sign, verify } from '../../auth/keypair.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { revokeOwnerCredentials } from '../owner/lifecycle.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { onHostedComputers } from '../connector/registry.js';
import { FEDERATION_ADDRESSES_KEY, FEDERATION_PROVIDER, PERSON_PROVIDER } from '../member-account/lookup.js';
import { noticeDepsOf, sendMembershipNotice } from '../federation/member-act/memberships.js';
import { PERSON_LOG_KIND, verifyPersonLog, type PersonLogEntry, type SignedLogEntry } from '../identity-record/person-log.js';
import { appendSignedEntry, homeLogOf, personOfId, storedHomeLog } from '../identity-record/person-store.js';
import {
  daysFrom, dropMoveIn, dropMoveOut, getMoveOut, isServerLeave, listMoveIns, listMoveOuts, putMoveOut, KEPT_BACK_MAX, MOVE_FORWARD_DAYS, MOVE_PURGE_DAYS, MOVE_REQUEST_DAYS,
  type KeptBack, type MoveDeps, type MoveOut, type NotMoved, type PeerTold,
} from '../identity-record/move-store.js';
import { sendMove, type MoveMessage } from '../identity-record/move-wire.js';
import { filesPage, purgeMovedFiles } from './internal/move-files.js';
import { resumeCopies } from './internal/move-copy.js';
import { leftAtHome } from '../identity-record/move-left.js';
import { type LeftAtHome } from '../identity-record/left-at-home.js';
import { recordStays } from './internal/moved-record.js';
import { isMadeByPerson, removeMade } from './internal/moved-made.js';
import { filesSharedPlacesUse } from '../workspace/operations/place-files.js';
import { UNCHANGED } from '../record-cas.js';

export type { MoveDeps } from '../identity-record/move-store.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const NODE_RE = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

/** 1. The new home asks to move one of this node's people there. */
export async function receiveMoveRequest(deps: MoveDeps, msg: MoveMessage): Promise<{ ok: true; state: MoveOut['state']; request_id: string } | Refusal> {
  const b = msg.body;
  const to = (b.to ?? {}) as Record<string, unknown>;
  const ghii = str(b.ghii).toLowerCase();
  const requestId = str(b.request_id);
  const personId = str(b.person_id);
  if (!/^mv-[A-Za-z0-9_-]{8,64}$/.test(requestId)) return refuse(400, 'VALIDATION_ERROR', 'A move request has a request id mv-….');
  if (str(to.node_id) !== msg.node || !NODE_RE.test(msg.node)) return refuse(403, 'NOT_THE_NEW_HOME', 'A move request comes from the node it names as the new home.');
  const peer = deps.peers.get(msg.node);
  if (!peer?.publicKey || str(to.key) !== peer.publicKey) return refuse(403, 'NOT_THE_NEW_HOME', 'The new home names another key than the one this node holds for it.');
  const newGhii = str(to.ghii).toLowerCase();
  if (!newGhii.endsWith(`@${msg.node}`)) return refuse(400, 'VALIDATION_ERROR', 'The person\'s address at the new home is of that node.');
  if (!ghii.endsWith(`@${deps.config.nodeId}`) || (await personOfId(deps.storage, personId)) !== ghii) {
    return refuse(404, 'NOT_OUR_PERSON', `${deps.config.nodeId} is not the home of that person.`);
  }
  const owner = await deps.storage.getOwner(localAccountName(ghii));
  if (!owner || owner.disabledAt || owner.managedBy) return refuse(404, 'NOT_OUR_PERSON', `${deps.config.nodeId} is not the home of that person.`);
  const at = new Date().toISOString();
  const fresh: MoveOut = { request_id: requestId, person_id: personId, ghii, to: { node_id: msg.node, url: peer.url, key: peer.publicKey, ghii: newGhii }, state: 'waiting', asked_at: at };
  // A second request from the same new home while one waits (the person asked twice, or their page
  // and their AI at once) keeps the one held, and the new home is told its id; decided inside the
  // record's write, so two requests at the same moment agree on one, and a move the person confirms
  // at that moment is not written over.
  const out = await putMoveOut(deps.storage, ghii, cur => {
    // Confirmed since this request was read, also when the new home has everything already.
    if (cur?.state === 'confirmed' || (cur?.state === 'done' && (cur.confirmed_at ?? '') >= at)) return UNCHANGED;
    const waits = cur?.state === 'waiting' && Date.parse(daysFrom(cur.asked_at, MOVE_REQUEST_DAYS)) >= Date.now();
    if (!cur || !waits) return fresh;
    if (cur.to.node_id === msg.node) return UNCHANGED;
    // Another node's request waited: the newer one takes its place, and the person reads that it did.
    return { ...fresh, replaced: { node_id: cur.to.node_id, asked_at: cur.asked_at, at } };
  });
  if (out.state !== 'waiting') return refuse(409, 'MOVE_CONFIRMED', 'This person\'s move is confirmed already.');
  emitChange('identity');
  logger.info('A home move waits for its person', { person: ghii, to: msg.node, replaced: out.replaced?.node_id });
  return { ok: true, state: out.state, request_id: out.request_id };
}

/** The person cancels a move that waits for them. */
export async function cancelMoveOut(deps: MoveDeps, ghii: string): Promise<{ ok: true } | Refusal> {
  if (!(await dropMoveOut(deps.storage, ghii, m => m.state === 'waiting'))) return refuse(404, 'NO_MOVE', 'No move waits for you here.');
  emitChange('identity');
  return { ok: true };
}

/**
 * 2. The person confirms the move that waits for them. `moveKey` is the private half of their move
 * key, needed when the log has one; it signs the move entry here and is not kept.
 *
 * `request_id` names the move the person saw. Without one the move that waits is confirmed, as long as
 * it is the only one that asked: when it took the place of another node's request, the person may mean
 * that one, so the answer names both and asks for the id.
 */
export async function confirmMoveOut(
  deps: MoveDeps, ghii: string, input: { request_id?: string; move_key?: string },
): Promise<{ ok: true; move: MoveOut; told_new_home: boolean; left: LeftAtHome } | Refusal> {
  const held = await getMoveOut(deps.storage, ghii);
  if (!held || held.state !== 'waiting' || (input.request_id && input.request_id !== held.request_id)) return refuse(404, 'NO_MOVE', 'No move waits for you here.');
  if (!input.request_id && held.replaced) {
    return refuse(409, 'MOVE_REPLACED', `The move that waits now is to ${held.to.node_id} (${held.to.ghii}). It took the place of a request from ${held.replaced.node_id}. If ${held.to.node_id} is where you want to move, confirm with request_id ${held.request_id}. If not, refuse it and ask again from the right server.`);
  }
  if (Date.parse(daysFrom(held.asked_at, MOVE_REQUEST_DAYS)) < Date.now()) return refuse(410, 'MOVE_EXPIRED', 'The move request is older than seven days. Ask again from your new home.');
  const peer = deps.peers.get(held.to.node_id);
  if (!peer || peer.status !== 'active' || peer.publicKey !== held.to.key) return refuse(409, 'NEW_HOME_UNREACHABLE', `${held.to.node_id} is no longer an active peer of this node.`);
  const read = await verifyPersonLog(await homeLogOf(deps.storage, deps.config, ghii));
  if (!read.ok) return refuse(500, read.code, read.message);
  const ownerName = localAccountName(ghii);
  // The person's account name at the new home: its address there without the node (the request
  // named an address of that node, receiveMoveRequest). localAccountName keeps another node's address
  // whole, which is right everywhere else.
  const newOwner = held.to.ghii.slice(0, -(held.to.node_id.length + 1));
  const hosted = await onHostedComputers(deps, ownerName);
  const agents = (await loadOwnerAgents(deps.storage, ownerName)).filter(a => !hosted.anchors.has(a.name));
  const agentMoves = agents.map(a => ({ from: a.gaii, to: `${a.name}#${newOwner}@${held.to.node_id}` }));
  const entry: PersonLogEntry = {
    kind: PERSON_LOG_KIND, op: 'move', seq: read.state.seq + 1, prev: read.state.head, at: new Date().toISOString(),
    home: { node_id: held.to.node_id, url: held.to.url, key: held.to.key }, ghii: held.to.ghii, agents: agentMoves,
  };
  const text = JSON.stringify(entry);
  let signed: SignedLogEntry;
  if (read.state.moveKey) {
    if (!input.move_key) return refuse(400, 'MOVE_KEY_REQUIRED', 'You made a move key: give it to confirm the move. It signs the move here and is not kept.');
    let signature: string;
    try {
      signature = await sign(input.move_key, text);
    } catch (err) {
      return refuse(400, 'WRONG_MOVE_KEY', `That is not a move key (${(err as Error).message}).`);
    }
    if (!(await verify(read.state.moveKey, text, signature))) return refuse(403, 'WRONG_MOVE_KEY', 'That is not your move key.');
    signed = { text, signature, signer: 'move' };
  } else {
    const nodeKey = await deps.storage.getNodeKey();
    if (!nodeKey) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
    signed = { text, signature: await sign(nodeKey.privateKey, text), signer: 'home' };
  }
  const { log } = await appendSignedEntry(deps.storage, ghii, signed);
  // The account stays the same row and becomes a member account of the new home (W4).
  const record = await deps.storage.getGHII(ghii);
  const ids = { ...(record?.externalIdentities ?? {}) };
  await deps.storage.updateGHII(ghii, {
    externalIdentities: { ...ids, [FEDERATION_PROVIDER]: held.to.ghii, [PERSON_PROVIDER]: held.person_id, [FEDERATION_ADDRESSES_KEY]: [ghii, held.to.ghii].join(',') },
  });
  await deps.storage.updateOwner(ownerName, { managedBy: `federation:${held.to.node_id}` });
  // Every credential of the account here ends: from now on it is reached only through the new home.
  const revoked = await revokeOwnerCredentials(deps.storage, ownerName, deps.config);
  if (revoked.incomplete.length) logger.warn('A moved account kept some credentials', { person: ghii, steps: revoked.incomplete });
  const at = new Date().toISOString();
  // The move the person confirmed, whatever was written to the record meanwhile: the log names it.
  const move = await putMoveOut(deps.storage, ghii, () => ({
    ...held, state: 'confirmed', confirmed_at: at, agents: agentMoves,
    purge_after: daysFrom(at, MOVE_PURGE_DAYS), forward_until: daysFrom(at, MOVE_FORWARD_DAYS),
    ...(revoked.homeComputersEnded.length ? { home_computers_ended: revoked.homeComputersEnded } : {}),
  }));
  // What stays here and still works here, counted before the new home can have the agents removed.
  const left = await leftAtHome(deps.storage, move);
  const told = await tellNewHome(deps, move, log);
  void tellPeers(deps, ghii, log, held.to.node_id).catch(err => logger.warn('Telling the peers of a move failed', { person: ghii, error: (err as Error).message }));
  emitChange('identity');
  logger.info('A person moved their home away', { person: ghii, to: held.to.node_id, told });
  return { ok: true, move, told_new_home: told, left };
}

/** The confirmed move to the new home: the log, the agents with their keys, the morsels. */
async function tellNewHome(deps: MoveDeps, move: MoveOut, log: unknown): Promise<boolean> {
  const peer = deps.peers.get(move.to.node_id);
  if (!peer) return false;
  const ownerName = localAccountName(move.ghii);
  const hosted = await onHostedComputers(deps, ownerName);
  const noOnesKey = async () => (await generateKeyPair()).publicKey;
  const agents = await Promise.all((await loadOwnerAgents(deps.storage, ownerName)).filter(a => !hosted.anchors.has(a.name)).map(async a => ({
    name: a.name, public_key: hosted.agents.has(a.name) ? await noOnesKey() : a.publicKey, display_name: a.displayName ?? null, description: a.description ?? null,
    capabilities: a.capabilities ?? [], scopes: a.defaultScopes ?? [],
  })));
  const morsels = Math.max(0, Math.floor((await deps.storage.getGHII(move.ghii))?.morselBalance ?? 0));
  // The person's leave for other servers (to sign them in, to act for them) goes with them; a leave
  // for the new home itself is no longer needed there.
  const consents = (await deps.storage.listConsents(move.ghii, { status: 'active' }))
    .filter(c => isServerLeave(c) && c.recipient.startsWith('node:') && c.recipient !== `node:${move.to.node_id}`)
    .map(c => ({ recipient: c.recipient, scope: c.scope, data_pattern: c.dataPattern, purpose: c.purpose, expires: c.expires }));
  const out = await sendMove(deps, peer, 'move-confirmed', { request_id: move.request_id, person_id: move.person_id, log, agents, morsels, consents });
  if (!out.ok) {
    logger.warn('The new home did not take the confirmed move; the round tries again', { person: move.ghii, to: move.to.node_id, code: out.code });
    return false;
  }
  // The new home learns at once which teams the person is in here, so their AI there reaches them. Sent
  // after it took the move, because the move is what gives it the person's leave for this node.
  const notices = noticeDepsOf(deps.storage);
  if (notices) void sendMembershipNotice(notices, move.ghii);
  return true;
}

/** Every active peer gets the person's new log, so their member accounts follow the person. */
/**
 * Send the person's new log to every active peer but `except` (or to `only`), and say what each answered.
 * `took` gets the whole answer of a peer that took it: the old home says there what it keeps.
 */
export async function announceMove(
  deps: MoveDeps, log: unknown, except: string, only?: ReadonlySet<string>, took?: (node: string, answer: Record<string, unknown>) => void,
): Promise<PeerTold[]> {
  const told: PeerTold[] = [];
  for (const peer of deps.peers.values()) {
    if (peer.status !== 'active' || isHomePeer(peer) || peer.nodeId === except || peer.nodeId === deps.config.nodeId) continue;
    if (only && !only.has(peer.nodeId)) continue;
    const out = await sendMove(deps, peer, 'person-moved', { request_id: `pm-${Date.now().toString(36)}`, log });
    const outcome: PeerTold['outcome'] = out.ok ? (out.data.followed === true ? 'followed' : 'no_account')
      : out.code === 'NO_MEMBER_ACCOUNT' ? 'no_account' : out.code === 'NODE_UNREACHABLE' ? 'unreachable' : 'refused';
    if (outcome === 'refused' || outcome === 'unreachable') logger.warn('A peer did not take the person\'s new log', { peer: peer.nodeId, code: out.ok ? '' : out.code });
    if (out.ok) took?.(peer.nodeId, out.data);
    told.push({ node: peer.nodeId, outcome, at: new Date().toISOString() });
  }
  return told;
}

async function tellPeers(deps: MoveDeps, ghii: string, log: unknown, except: string, only?: ReadonlySet<string>): Promise<void> {
  const told = await announceMove(deps, log, except, only);
  // Which servers took the new log, for the person's report at the new home (moveDone answers it).
  await putMoveOut(deps.storage, ghii, cur => ({ ...(cur as MoveOut), peers: [...(cur?.peers ?? []).filter(p => !told.some(t => t.node === p.node)), ...told] }));
}

const PAGE = 200;
/** Under MOVE_ANSWER_MAX_BYTES (move-wire.ts) with room for one record at the node's largest size. */
const PAGE_BYTES = 2 * 1024 * 1024;

/** 3. A page of the moved person's memory records, and their agents' memory, for the new home. */
export async function recordsPage(deps: MoveDeps, msg: MoveMessage): Promise<{ ok: true; data: Record<string, unknown> } | Refusal> {
  const move = await moveOfRequest(deps, msg, 'pages');
  if (!move.ok) return move;
  const m = move.move;
  const sources = [m.ghii, ...(m.agents ?? []).map(a => a.from)];
  const source = Math.max(0, Math.min(sources.length, Number(msg.body.source ?? 0) || 0));
  if (source >= sources.length) return { ok: true, data: { records: [], stays: [], next: null } };
  const after = str(msg.body.after) || undefined;
  const rows = await deps.storage.listMemory(sources[source]!, { limit: PAGE, ...(after ? { after } : {}) });
  // A value may be up to the node's record size, so a page also stops at PAGE_BYTES (always one record).
  const records: Record<string, unknown>[] = [];
  const stays: NotMoved[] = [];
  let bytes = 0;
  // The last row looked at, which the next page goes on from, whether it was sent or stays.
  let looked = 0;
  for (const r of rows) {
    const why = recordStays(r.key, r.value);
    if (!why) {
      const rec = { owner: r.ownerGaii, key: r.key, value: r.value, visibility: r.visibility, tags: r.tags, ttl_hours: r.ttlHours, created_at: r.createdAt };
      const size = JSON.stringify(rec).length;
      if (records.length && bytes + size > PAGE_BYTES) break;
      records.push(rec);
      bytes += size;
    } else if (why === 'secret') stays.push({ owner: r.ownerGaii, key: r.key, kind: 'record', why });
    looked++;
  }
  const next = looked < rows.length || rows.length === PAGE ? { source, after: rows[looked - 1]!.key }
    : (source + 1 < sources.length ? { source: source + 1, after: null } : null);
  return { ok: true, data: { records, stays, next } };
}

/** 3b. A page of the moved person's files, and their agents' (move-files.ts). */
export async function filesOfMove(deps: MoveDeps, msg: MoveMessage): Promise<{ ok: true; data: Record<string, unknown> } | Refusal> {
  const move = await moveOfRequest(deps, msg, 'pages');
  if (!move.ok) return move;
  return { ok: true, data: { ...(await filesPage(deps, move.move, msg.body)) } };
}

/** Whether `m` still says where the person's home is: they may have moved on, or come back with their move key. */
async function toPresentHome(deps: MoveDeps, m: MoveOut): Promise<boolean> {
  return (await deps.storage.getOwner(localAccountName(m.ghii)))?.managedBy === `federation:${m.to.node_id}`;
}

/**
 * The confirmed move a message of the new home names. Only the node that is the person's home now
 * asks for it, and `pages` are given while the move is under way and never after it is done.
 */
async function moveOfRequest(deps: MoveDeps, msg: MoveMessage, step: 'pages' | 'done'): Promise<{ ok: true; move: MoveOut } | Refusal> {
  const personGhii = await personOfId(deps.storage, str(msg.body.person_id));
  const move = personGhii ? await getMoveOut(deps.storage, personGhii) : null;
  const underWay = move?.state === 'confirmed' || (step === 'done' && move?.state === 'done');
  if (!move || !underWay || move.request_id !== str(msg.body.request_id) || move.to.node_id !== msg.node || !(await toPresentHome(deps, move))) {
    return refuse(404, 'NO_MOVE', 'No confirmed move of that person to that node.');
  }
  return { ok: true, move };
}

/** 4. The new home took everything; with `purge`, the person confirmed it there and the copies here go. */
export async function moveDone(deps: MoveDeps, msg: MoveMessage): Promise<{ ok: true; purged: boolean; peers: PeerTold[]; left: LeftAtHome } | Refusal> {
  const found = await moveOfRequest(deps, msg, 'done');
  if (!found.ok) return found;
  const m = found.move;
  const counts = (msg.body.counts ?? {}) as MoveOut['counts'];
  if (m.state === 'confirmed') {
    // The morsels are at the new home now, and the agents act from there (routes/auth.ts refuses
    // them a token here); their rows go with the moved data, in purgeMoved.
    await takeMovedMorsels(deps, m);
    const keptBack = Array.isArray(msg.body.kept_back) ? (msg.body.kept_back as KeptBack[]) : [];
    await putMoveOut(deps.storage, m.ghii, cur => ({ ...(cur ?? m), state: 'done', done_at: new Date().toISOString(), ...(counts ? { counts } : {}), kept_back: keptBack }));
  }
  const purge = msg.body.purge === true && await purgeMoved(deps, (await getMoveOut(deps.storage, m.ghii)) ?? m);
  emitChange('identity');
  const now = (await getMoveOut(deps.storage, m.ghii)) ?? m;
  return { ok: true, purged: purge, peers: now.peers ?? [], left: await leftAtHome(deps.storage, now) };
}

/**
 * The balance of a person who moved goes to 0 with a line in their ledger that says where the morsels
 * went (Core 2027-01 PACE-04). The balance is debited as it stands, in one step with its line, so an
 * amount that arrives beside it gets a line of its own on the next try and is never set away unseen.
 */
async function takeMovedMorsels(deps: MoveDeps, m: MoveOut): Promise<void> {
  const { storage } = deps;
  for (let tries = 0; tries < 5; tries++) {
    const had = (await storage.getGHII(m.ghii))?.morselBalance ?? 0;
    if (!(had > 0)) return;
    await storage.transaction(async () => {
      if (!await storage.debitBalance(m.ghii, had)) return;
      await storage.addTransaction({
        id: `tx-${randomUUID()}`, gaii: m.ghii, type: 'home_move_out', amount: -had,
        counterpartyGaii: `node:${m.to.node_id}`, trackingCode: `home-move:${m.request_id}`, timestamp: new Date().toISOString(),
      });
    });
  }
}

/**
 * Remove the moved memory records here, once: the person's own and their agents', as they were at
 * the confirmation. A record written after it (the member account here is used through the new
 * home) is not one that moved, and stays. What never left stays too: a shared place's records and
 * files, credentials, a service's own records (moved-record.ts), and a file of the person's that a
 * shared place's record shows. Answers whether the copies are gone.
 */
async function purgeMoved(deps: MoveDeps, m: MoveOut): Promise<boolean> {
  if (m.purged_at) return true;
  // Only what the new home said it has: a move it never finished, or one made with the move key
  // (which took nothing from here), keeps everything here, in the member account. So does one whose
  // list of what was not taken is full: the rest of that list is not known here.
  if (!m.confirmed_at || !m.done_at || m.by_key || (m.kept_back ?? []).length >= KEPT_BACK_MAX) return false;
  const until = Date.parse(m.confirmed_at);
  const keep = new Set((m.kept_back ?? []).map(k => `${k.kind} ${k.owner} ${k.key}`));
  const owners = [m.ghii, ...(m.agents ?? []).map(a => a.from)];
  const shown = await filesSharedPlacesUse(deps.storage, { name: localAccountName(m.ghii), ghii: m.ghii, identities: owners });
  for (const owner of owners) {
    let after: string | undefined;
    for (;;) {
      const rows = await deps.storage.listMemory(owner, { limit: PAGE, ...(after ? { after } : {}) });
      for (const r of rows) {
        if (Date.parse(r.updatedAt) > until || recordStays(r.key, r.value) || keep.has(`record ${owner} ${r.key}`)) continue;
        if (owner === m.ghii && isMadeByPerson(r.key)) await removeMade(deps, owner, r.key);
        else await deps.storage.deleteMemory(owner, r.key);
      }
      if (rows.length < PAGE) break;
      after = rows[rows.length - 1]!.key;
    }
  }
  await purgeMovedFiles(deps, owners, until, keep, shown);
  // A moved agent's row goes once it holds nothing here; one with records kept back stays, its
  // owner sees it, and it gets no token here (routes/auth.ts).
  for (const a of m.agents ?? []) {
    const holds = (await deps.storage.getMemoryTotals(a.from)).keys > 0 || (await deps.storage.listStorageFilesPage(a.from, { limit: 1 })).length > 0;
    if (!holds) await deps.storage.deleteAgent(a.from);
  }
  await putMoveOut(deps.storage, m.ghii, cur => ({ ...(cur ?? m), purged_at: new Date().toISOString() }));
  logger.info('The moved records of a person were removed from their old home', { person: m.ghii, to: m.to.node_id });
  return true;
}

/**
 * The round: a request nobody confirmed in seven days is dropped; a confirmed move the new home has
 * not taken is sent again; moved records past their 30 days are removed; a record past its 90 days
 * of forwarding is dropped, and so is one whose person does not hold the name any more (the account
 * was erased, and may be another person's now). A copy into this node that stopped goes on.
 */
export async function moveRound(deps: MoveDeps, now = Date.now()): Promise<void> {
  await dropMovesOfOthers(deps);
  for (const m of await listMoveOuts(deps.storage)) {
    try {
      const same = (cur: MoveOut): boolean => cur.request_id === m.request_id && cur.state === m.state;
      if (m.state === 'waiting' && Date.parse(daysFrom(m.asked_at, MOVE_REQUEST_DAYS)) < now) { await dropMoveOut(deps.storage, m.ghii, same); continue; }
      if (m.state === 'confirmed' && !m.done_at && await toPresentHome(deps, m)) await tellNewHome(deps, m, await homeLogOf(deps.storage, deps.config, m.ghii));
      // A server that did not answer the new log is told again while the old address forwards.
      const again = new Set((m.peers ?? []).filter(p => p.outcome === 'unreachable').map(p => p.node));
      if (again.size && m.forward_until && Date.parse(m.forward_until) > now) await tellPeers(deps, m.ghii, await homeLogOf(deps.storage, deps.config, m.ghii), m.to.node_id, again);
      if ((m.state === 'confirmed' || m.state === 'done') && m.purge_after && Date.parse(m.purge_after) < now) await purgeMoved(deps, m);
      if (m.forward_until && Date.parse(m.forward_until) < now) await dropMoveOut(deps.storage, m.ghii, cur => cur.request_id === m.request_id);
    } catch (err) {
      logger.warn('The move round failed for one person', { person: m.ghii, error: (err as Error).message });
    }
  }
  await resumeCopies(deps);
}

/** Drop every move record whose identifier is not the one of the account that holds the name now. */
async function dropMovesOfOthers(deps: MoveDeps): Promise<void> {
  const idsOf = async (ghii: string): Promise<(string | undefined)[]> => [
    (await deps.storage.getGHII(ghii))?.externalIdentities?.[PERSON_PROVIDER], (await storedHomeLog(deps.storage, ghii))?.id,
  ];
  for (const m of await listMoveOuts(deps.storage)) {
    if (!(await idsOf(m.ghii)).includes(m.person_id)) await dropMoveOut(deps.storage, m.ghii, cur => cur.person_id === m.person_id);
  }
  for (const m of await listMoveIns(deps.storage)) {
    if (!(await idsOf(m.ghii)).includes(m.person_id)) await dropMoveIn(deps.storage, m.person_id, cur => cur.ghii === m.ghii);
  }
}
