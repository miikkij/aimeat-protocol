/**
 * @file src/services/home-link/ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home computers of an account, at the node they join: the person allows one, the
 *   person and their agents list them, and a computer is removed by the person, their agent, the node's
 *   operator (through the peer's removal), or the computer itself.
 *
 *   ONE APPROVAL, NO SECRET. The computer signs its request to join with its node key and shows it to
 *   its person as a link. The person opens the link here, signed in, and allows it. That makes the
 *   federation peer (tier `home`) with the key the request was signed with, so only the computer that
 *   holds the key can connect; the link itself gives nothing to whoever sees it. The link gives the
 *   computer no access to the account: what crosses is what a peer of that tier may send.
 *
 *   The limit is the operator's (home_computers.max_per_account, 50 by default, 0 = none). It is counted before the
 *   write, one approval of an account at a time, and again after it, because another process of the
 *   node has a queue of its own. An account above it keeps its computers.
 * @structure approveHomeComputer · listHomeComputers · removeHomeComputer · endHomeComputer · forgetHomeComputersOf · settleHomePeers
 * @usage const out = await approveHomeComputer(deps, callerOf(req, …), body.request);
 * @version-history
 *   2026-12-28 — A computer the operator stopped does not join under another node id with the same key
 *     (security review, portion 88).
 *   2026-12-26 — The limit is 50 by default (Jouni, 2026-12-26).
 *   2026-12-26 — A computer does not join under the id or key of a server the operator removed, under the id
 *     of one whose people have accounts here, or under a known id in another letter case (security review,
 *     portion 80).
 *   2026-12-24 — forgetHomeComputersOf leaves the computers of the next holder of the name (security review,
 *     item 51.4b).
 *   2026-12-24 — A computer in the list carries the permission of its home account (`account`).
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { randomBytes } from 'node:crypto';
import { ed25519PublicKeyProblem, verify } from '../../auth/keypair.js';
import { homeUrlOf } from '../../utils/home-route.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import type { CallerContext } from '../caller-context.js';
import { emitChange } from '../event-bus.js';
import { selfNodeIdMessage } from '../federation-record/peer-gate.js';
import { removePeer } from '../federation/peer-remove.js';
import { deriveTierFlags, isHomePeer } from '../federation-record/tiers.js';
import { LIVENESS_RECOVERABLE, OPERATOR_PARKED, type PeerInfo } from '../federation.js';
import { notify } from '../notify.js';
import { forgetPeerOriginForGood, listPeerOrigins, readPendingPeer, recordPeerOrigin } from '../peer/origin.js';
import { computerNameOk, decodeJoinRequest, JOIN_WINDOW_MS, joinRequestText, type JoinRequest } from '../home-link-record/contract.js';
import type { HubDeps } from './internal/hub.js';
import { nameHeldHere, nameKnownElsewhere } from './internal/known-names.js';
import { accessView, HOME_COMPUTERS_DOMAIN, homeComputerOfPeer, homeComputers, type HomeComputer } from '../home-link-record/store.js';

type Refusal = { ok: false; status: number; code: string; message: string };
type Outcome = { ok: true; status?: number; data: Record<string, unknown> } | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

export const HOME_COMPUTER_NOTICE = 'home_computer_joined';
const WALLET_PAGE = '/v1/profile#dataWallet';
/** A node id as a federation reads one (services/node/setup-env.ts). */
const NODE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/i;

/** The account behind the caller, or the refusal: a visitor, an app and nobody have no home computers. */
function accountOf(c: CallerContext): Refusal | null {
  return c.visitor || c.anonymous || c.kind === 'app' || c.kind === 'ecosystem'
    ? refuse(403, 'ACCESS_DENIED', 'Home computers belong to the account: its holder and their agents see and remove them.') : null;
}

/** The request a link carries, checked: whole, for this node, fresh, and signed by the key it names. */
export async function readJoinRequest(nodeId: string, text: string, now = Date.now()): Promise<{ ok: true; request: JoinRequest } | Refusal> {
  const r = decodeJoinRequest(text);
  if (!r || !NODE_ID_RE.test(r.node_id) || !computerNameOk(r.name) || ed25519PublicKeyProblem(r.public_key)) {
    return refuse(400, 'JOIN_REQUEST_INVALID', 'This link is not a home computer\'s request to join. Start again on the computer.');
  }
  if (r.to !== nodeId) return refuse(400, 'JOIN_REQUEST_ELSEWHERE', `This request is for ${r.to}, not for this AIMEAT.`);
  if (!await verify(r.public_key, joinRequestText(r), r.signature)) {
    return refuse(400, 'JOIN_REQUEST_INVALID', 'The request is not signed by the computer it names. Start again on the computer.');
  }
  const at = Date.parse(r.at);
  if (!Number.isFinite(at) || Math.abs(now - at) > JOIN_WINDOW_MS) {
    return refuse(410, 'JOIN_REQUEST_EXPIRED', 'This link is too old. Start again on the computer.');
  }
  return { ok: true, request: r };
}

/** The person allows a home computer to join. */
export async function approveHomeComputer(deps: HubDeps, c: CallerContext, text: string): Promise<Outcome> {
  if (!c.isPerson || c.via !== 'session') {
    return refuse(403, 'OWNER_IN_PERSON', 'Only the account holder, signed in themselves, allows a home computer.');
  }
  if (!deps.config.homeComputersEnabled) return refuse(403, 'HOME_COMPUTERS_OFF', 'Home computers are turned off on this AIMEAT.');
  const read = await readJoinRequest(deps.config.nodeId, text);
  if (!read.ok) return read;
  // One at a time: for the account, so the limit counts each one, and for the node id, so two
  // accounts that allow the same computer at once do not both make its peer.
  return serialByKey(`home-computer-node ${read.request.node_id.toLowerCase()}`, () => serialByKey(`home-computers ${c.ownerGhii}`, () => join(deps, c, read.request)));
}

async function join(deps: HubDeps, c: CallerContext, r: JoinRequest): Promise<Outcome> {
  const { config, storage, peers } = deps;
  if (r.node_id.toLowerCase() === config.nodeId.toLowerCase()) return refuse(400, 'SELF_NODE_ID', selfNodeIdMessage(config.nodeId));
  const store = homeComputers(storage);
  // The stored row too: another process of the node may have made it a moment ago.
  const existing = peers.get(r.node_id) ?? await storage.getFederationPeer(r.node_id);
  const stopped = (): Refusal => refuse(403, 'STOPPED_BY_OPERATOR', 'The operator of this AIMEAT stopped this computer. It joins again when they allow it.');
  if (existing) {
    if (isHomePeer(existing) && OPERATOR_PARKED.has(existing.status)) return stopped();
    // A stopped computer that its person removed, and the operator let go: it joins as a new one.
    const at = isHomePeer(existing) ? await homeComputerOfPeer(storage, existing) : null;
    if (!at || at.record || existing.publicKey !== r.public_key) return again(deps, c, r, existing);
    await removePeer(deps, r.node_id, { emergency: true, reason: 'home_computer_gone' });
  }
  if (await readPendingPeer(storage, r.node_id)) return refuse(409, 'ALREADY_PEER', `${r.node_id} is already waiting to be a peer of this AIMEAT. Its operator removes that first.`);
  const held = await nameHeldHere(deps, r.node_id, r.public_key);
  if (held === 'stopped') return stopped();
  if (held === 'removed') return refuse(403, 'STOPPED_BY_OPERATOR', `The operator of this AIMEAT removed a server that had the identifier ${r.node_id} or the same key. The computer joins with an identifier and a key of its own, or the operator lets that server in again first.`);
  if (held === 'accounts') return refuse(409, 'ALREADY_PEER', `${r.node_id} is the identifier of a server whose people have accounts on this AIMEAT. The computer takes another identifier.`);
  if (held === 'variant') return refuse(409, 'ALREADY_PEER', `${r.node_id} differs only in letter case from an identifier this AIMEAT knows. The computer takes another identifier.`);
  const known = await nameKnownElsewhere(deps, r.node_id, r.public_key);
  if (known === 'taken') return refuse(409, 'ALREADY_PEER', `${r.node_id} is the identifier of another server this AIMEAT knows. The computer takes another identifier.`);
  if (known === 'unanswered') return refuse(503, 'NETWORK_UNANSWERED', `A network this AIMEAT is in did not answer whether ${r.node_id} is one of its servers. Try again later.`);

  const max = config.homeComputersMaxPerAccount;
  const tooMany = (): Refusal => refuse(409, 'TOO_MANY_HOME_COMPUTERS', `This AIMEAT lets an account have ${max} home computers. Remove one you no longer use, then try again.`);
  if (max > 0 && (await store.list(c.ownerGhii)).length >= max) return tooMany();
  const now = new Date().toISOString();
  const computer: HomeComputer = { id: `hc_${randomBytes(8).toString('hex')}`, name: r.name, node_id: r.node_id, approved_at: now };
  await store.create(c.ownerGhii, computer.id, computer);
  if (max > 0 && (await store.list(c.ownerGhii)).length > max) {
    await store.delete(c.ownerGhii, computer.id);
    return tooMany();
  }
  const url = homeUrlOf(computer.id);
  await recordPeerOrigin(storage, {
    nodeId: r.node_id, source: 'home-computer', by: c.ownerGhii, url, publicKey: r.public_key,
    proof: 'signed-request', requestedAt: r.at, provenAt: now,
  });
  const peer: PeerInfo = {
    nodeId: r.node_id, url, publicKey: r.public_key, status: 'offline', addedAt: now, lastSeen: now,
    ...deriveTierFlags('home'), tier: 'home',
  };
  peers.set(r.node_id, peer);
  await storage.saveFederationPeer(peer);
  emitChange('federation');
  emitChange(HOME_COMPUTERS_DOMAIN, c.ownerGhii);
  // The person hears of every computer that joined, so one they did not mean is seen and removed.
  await notify(storage, c.ownerGhii, {
    type: HOME_COMPUTER_NOTICE,
    title: 'Your home computer joined this AIMEAT',
    body: `"${r.name}" joined this AIMEAT in your name. If you do not know this computer, remove it in the Data Wallet.`,
    link: WALLET_PAGE,
    i18n: { key: HOME_COMPUTER_NOTICE, vars: { name: r.name } },
  }).catch(err => logger.warn('home-link: the person could not be told of the new computer', { error: String(err) }));
  return { ok: true, status: 201, data: { computer: view(deps, computer) } };
}

/** The computer is a peer already: allowed again it keeps its place, and nobody else may take it. */
async function again(deps: HubDeps, c: CallerContext, r: JoinRequest, peer: { nodeId: string; url: string; publicKey: string; tier?: string }): Promise<Outcome> {
  const at = isHomePeer(peer) ? await homeComputerOfPeer(deps.storage, peer) : null;
  if (!at?.record || at.ownerGhii !== c.ownerGhii || peer.publicKey !== r.public_key) {
    return refuse(409, 'ALREADY_PEER', `${r.node_id} is already joined to this AIMEAT in another way or by another account. It is removed there first, or the computer takes another identifier.`);
  }
  const record = await homeComputers(deps.storage).update(c.ownerGhii, at.id, live => ({ ...(live ?? at.record!), name: r.name }));
  emitChange(HOME_COMPUTERS_DOMAIN, c.ownerGhii);
  return { ok: true, data: { computer: view(deps, record) } };
}

/** `connected` is read from the peer's status, which every process of the node shares. */
function view(deps: HubDeps, c: HomeComputer): Record<string, unknown> {
  const peer = deps.peers.get(c.node_id);
  const connected = peer?.status === 'active' || peer?.status === 'degraded';
  return {
    id: c.id, name: c.name, node_id: c.node_id, approved_at: c.approved_at, connected,
    // A computer that has not connected yet has the moment it was allowed there, which says nothing.
    ...(peer && Date.parse(peer.lastSeen) > Date.parse(c.approved_at) ? { last_seen_at: peer.lastSeen } : {}),
    // Which home account may act in this account, and what it may do; null when none may.
    account: accessView(c),
  };
}

/** The account's home computers. */
export async function listHomeComputers(deps: HubDeps, c: CallerContext): Promise<Outcome> {
  const no = accountOf(c);
  if (no) return no;
  const all = (await homeComputers(deps.storage).list(c.ownerGhii)).map(r => r.value);
  return { ok: true, data: {
    computers: all.sort((a, b) => b.approved_at.localeCompare(a.approved_at)).map(v => view(deps, v)),
    enabled: deps.config.homeComputersEnabled, account_access: deps.config.homeComputersAccountAccess, max: deps.config.homeComputersMaxPerAccount,
  } };
}

/** The person, or their agent, removes a home computer, named by its id here or by its node id. */
export async function removeHomeComputer(deps: HubDeps, c: CallerContext, id: string): Promise<Outcome> {
  const no = accountOf(c);
  if (no) return no;
  const record = (await homeComputers(deps.storage).list(c.ownerGhii)).map(r => r.value).find(r => r.id === id || r.node_id === id);
  if (!record) return refuse(404, 'NOT_FOUND', 'There is no such home computer on this account.');
  const peer = deps.peers.get(record.node_id);
  // The peer goes with the record only when it is this computer's: its URL carries the id.
  if (peer && peer.url === homeUrlOf(record.id)) await endHomeComputer(deps, record.node_id, 'home_computer_removed', true);
  await homeComputers(deps.storage).delete(c.ownerGhii, record.id);
  emitChange(HOME_COMPUTERS_DOMAIN, c.ownerGhii);
  return { ok: true, data: { removed: record.id, node_id: record.node_id } };
}

/**
 * The peer of a home computer ends at once: removePeer() closes its connection, deletes the record of
 * the account and everything the node kept of the peer. A home computer has no grace period: it
 * serves nobody but its person.
 *
 * `byPerson`: the person or the computer ends it. When the operator had stopped the computer, its id
 * stays held as a stopped peer, so removing it and allowing it again does not undo the stop.
 */
export async function endHomeComputer(deps: HubDeps, nodeId: string, reason: string, byPerson = false): Promise<void> {
  const held = byPerson ? [deps.peers.get(nodeId), await deps.storage.getFederationPeer(nodeId)] : [];
  await removePeer(deps, nodeId, { emergency: true, reason, keepStopped: held.some(p => !!p && OPERATOR_PARKED.has(p.status)) });
}

/**
 * The account is erased: its computers go. Read from the peers' origins, which outlive its records. A
 * computer allowed after `upTo` stays: it is the next holder's of the name
 * (services/owner/internal/erasure-sweeps.ts lineAfterCommit).
 */
export async function forgetHomeComputersOf(deps: HubDeps, ownerGhii: string, upTo?: string): Promise<void> {
  for (const o of (await listPeerOrigins(deps.storage)).values()) {
    if (o.source !== 'home-computer' || o.by !== ownerGhii) continue;
    if (upTo !== undefined && Date.parse(o.provenAt) > Date.parse(upTo)) continue;
    await endHomeComputer(deps, o.nodeId, 'account_erased');
    // The origin names the person; the peer's removal only moved it to the bin.
    await forgetPeerOriginForGood(deps.storage, o.nodeId);
  }
}

/**
 * At start, before the first connection is taken: a row that says `active` is a leftover (a process
 * that still holds the connection writes it again at its next round); and a peer whose account or record is gone (a stop in the middle of a removal) goes.
 */
export async function settleHomePeers(deps: HubDeps): Promise<void> {
  const homes = [...deps.peers.values()].filter(isHomePeer);
  if (homes.length === 0) return;
  const origins = await listPeerOrigins(deps.storage);
  for (const peer of homes) {
    const at = await homeComputerOfPeer(deps.storage, peer, origins);
    const account = at ? await deps.storage.getOwner(localAccountName(at.ownerGhii)) : null;
    // Stopped by the operator, and then removed by its person: the id stays held.
    if (at && account && !at.record && OPERATOR_PARKED.has(peer.status)) continue;
    if (!at?.record || !account) {
      await endHomeComputer(deps, peer.nodeId, 'home_computer_gone');
    } else if (peer.status === 'active' || peer.status === 'degraded') {
      peer.status = 'offline';
      await deps.storage.saveFederationPeer(peer, { fields: ['status'], whileStatus: [...LIVENESS_RECOVERABLE] });
    }
  }
}
