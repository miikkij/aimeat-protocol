/**
 * @file src/services/home-link/join.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description This AIMEAT as a home computer: it asks to join one AIMEAT on the internet, keeps the
 *   connection open while it is joined, and leaves.
 *
 *   JOINING. startHomeLink() reads the other node's card, signs a request with this node's key and
 *   answers the address where the person, signed in there, allows this computer. Nothing comes back
 *   through the browser: this node tries the connection every few seconds, and the first one that is
 *   let in says the computer was allowed.
 *
 *   JOINED. The other node is an ordinary peer here, at its own address, with memory copies, payments,
 *   notices to everyone and its sign-ins off. Requests to it leave as to any peer; its requests to this
 *   node arrive through the connection (./client.ts).
 *
 *   ONE LINK. This node holds one link record (`home.link`), so it joins one AIMEAT at a time.
 *   Several processes of one node each run the loop; the node it joined keeps one connection, and the
 *   process whose connection was replaced waits before it tries again.
 * @structure homeLinkStatus · homeLinkView · startHomeLink · leaveHomeLink · leaveIfJoined · resumeHomeLink · stopHomeLink
 * @usage const out = await startHomeLink(deps, { url: 'https://aimeat.io', name: 'Alice\'s laptop' });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { hostname } from 'node:os';
import type { AimeatConfig } from '../../config.js';
import { sign } from '../../auth/keypair.js';
import type { Storage } from '../../storage/interface.js';
import { runAsNode } from '../../utils/gaii.js';
import { homeHostOf, setOwnHomeLink } from '../../utils/home-route.js';
import { logger } from '../../utils/logger.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { stripTrailingSlashes } from '../../utils/url-validator.js';
import { emitChange } from '../event-bus.js';
import { LIVENESS_RECOVERABLE, notePeerRecovered, type PeerInfo } from '../federation.js';
import { removePeer } from '../federation/peer-remove.js';
import { deriveTierFlags } from '../federation/tiers.js';
import { readNodeCard } from '../node/card.js';
import { listPeerOrigins, recordPeerOrigin } from '../peer/origin.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { openHomeConnection, type Hello, type HomeConnectionEnd, type OpenConnection } from './client.js';
import { CLOSE, computerNameOk, encodeJoinRequest, HOME_APPROVE_PATH, JOIN_WINDOW_MS, joinRequestText, SOCKET_REFUSAL } from './contract.js';

export interface HomeLinkDeps { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }
type Out = { ok: true; status?: number; data: Record<string, unknown> } | { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Out => ({ ok: false, status, code, message });

const KEY = 'home.link';
/** The change event of the join panel. */
export const HOME_LINK_DOMAIN = 'home-link';

/** Why a link ended: nobody allowed it in time, the other AIMEAT removed it, or this one left. */
type EndedWhy = 'expired' | 'removed' | 'left';

interface HomeLink {
  /** Tells one join from the next, so a loop that is still ending never writes on a newer link. */
  try_id: string;
  state: 'waiting' | 'joined' | 'ended';
  url: string;
  node_id: string;
  public_key: string;
  name: string;
  asked_at: string;
  /** While waiting: where the person allows this computer, and until when. */
  approve_url?: string;
  expires_at?: string;
  /** Since it joined: its id there, and the account that allowed it. */
  id?: string;
  account?: string;
  joined_at?: string;
  ended_at?: string;
  ended_why?: EndedWhy;
}

const WAITING_MS = 3_000;
const PAUSED_MS = 120_000;
/** Another copy of this AIMEAT holds the connection. */
const REPLACED_MS = 10 * 60_000;
const BACKOFF_MAX_MS = 60_000;

const systemOf = (config: AimeatConfig): string => `system@${config.nodeId}`;

async function readLink(deps: Pick<HomeLinkDeps, 'config' | 'storage'>): Promise<HomeLink | null> {
  const v = (await deps.storage.getMemory(systemOf(deps.config), KEY))?.value as HomeLink | undefined;
  return v && typeof v === 'object' && typeof v.state === 'string' ? v : null;
}

/** Change the link when it is still the one `tryId` names (null: whatever is there). Null when it is not. */
async function changeLink(deps: HomeLinkDeps, tryId: string | null, change: (l: HomeLink | null) => HomeLink | null): Promise<HomeLink | null> {
  let written: HomeLink | null = null;
  await updateRecord<HomeLink | null>(deps.storage, systemOf(deps.config), KEY, v => (v as HomeLink | undefined) ?? null, (l) => {
    written = tryId !== null && l?.try_id !== tryId ? null : change(l);
    return written ?? UNCHANGED;
  }, { tag: 'home-link' });
  if (written) emitChange(HOME_LINK_DOMAIN);
  return written;
}

/** One node's running link in this process. */
interface Runner { tryId: string; connection: OpenConnection | null; connected: boolean; note: string | null; stopped: boolean; wake: () => void }

// process-local: the connection this process holds, keyed by node id. The record in storage says whether there is one to open.
const runners = new Map<string, Runner>();

function viewOf(l: HomeLink | null, r: Runner | undefined): Record<string, unknown> {
  if (!l) return { state: 'none' };
  return {
    state: l.state, url: l.url, node_id: l.node_id, name: l.name, asked_at: l.asked_at,
    ...(l.state === 'waiting' ? { approve_url: l.approve_url, expires_at: l.expires_at } : {}),
    ...(l.joined_at ? { account: l.account, joined_at: l.joined_at } : {}),
    ...(l.state === 'joined' ? { connected: r?.connected === true, ...(r?.note ? { problem: r.note } : {}) } : {}),
    ...(l.state === 'waiting' && r?.note ? { problem: r.note } : {}),
    ...(l.state === 'ended' ? { ended_at: l.ended_at, ended_why: l.ended_why } : {}),
  };
}

/** The link as the operator reads it. */
export async function homeLinkStatus(deps: HomeLinkDeps): Promise<Out> {
  return { ok: true, data: { link: await homeLinkView(deps), suggested_name: suggestedName() } };
}

/** The link alone, as the Federation page's one read carries it. */
export async function homeLinkView(deps: Pick<HomeLinkDeps, 'config' | 'storage'>): Promise<Record<string, unknown>> {
  return viewOf(await readLink(deps), runners.get(deps.config.nodeId));
}

function suggestedName(): string {
  const n = hostname().trim().slice(0, 80);
  return computerNameOk(n) ? n : 'Home computer';
}

/** Ask to join the AIMEAT at `url`. */
export async function startHomeLink(deps: HomeLinkDeps, input: { url: string; name?: string }): Promise<Out> {
  return serialByKey(`home-link ${deps.config.nodeId}`, () => start(deps, input));
}

async function start(deps: HomeLinkDeps, input: { url: string; name?: string }): Promise<Out> {
  const { config, storage, peers } = deps;
  const name = (input.name ?? suggestedName()).trim();
  if (!computerNameOk(name)) return refuse(400, 'INVALID_INPUT', 'name is the computer\'s name: 1 to 80 visible characters on one line.');
  const text = stripTrailingSlashes(String(input.url ?? '').trim());
  const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(url) || new URL(url).origin !== url.toLowerCase()) return refuse(400, 'INVALID_URL', 'url is the address of the other AIMEAT, such as https://aimeat.io.');
  const now = await readLink(deps);
  if (now?.state === 'joined') return refuse(409, 'ALREADY_JOINED', `This AIMEAT has joined ${now.url}. Leave it before you join another.`);

  const card = await readNodeCard(url, 10_000);
  if (!card.ok) {
    return card.reason === 'blocked' ? refuse(400, 'INVALID_URL', `This address cannot be used: ${card.detail}`)
      : refuse(502, 'DISCOVERY_FAILED', `${url} did not answer as an AIMEAT (${card.detail}). Check the address and your internet connection.`);
  }
  if (card.nodeId === config.nodeId) return refuse(400, 'SELF_NODE_ID', 'That address is this AIMEAT itself, or a copy of it with the same identifier.');
  if (card.homeComputers === null) return refuse(409, 'HOME_COMPUTERS_UNSUPPORTED', `${url} runs an older version that does not take home computers yet.`);
  if (card.homeComputers === false) return refuse(409, 'HOME_COMPUTERS_OFF', `The operator of ${url} has turned home computers off.`);
  // A stop in the middle of the last ending may have left its peer, and resumeHomeLink may not have run yet.
  if (now?.state === 'ended') await dropPeerOf(deps, now);
  if (peers.has(card.nodeId) || await storage.getFederationPeer(card.nodeId)) {
    return refuse(409, 'ALREADY_PEER', `${card.nodeId} is already a peer of this AIMEAT. Remove it on the Federation page first, then join as a home computer.`);
  }
  const key = await storage.getNodeKey();
  if (!key?.privateKey) return refuse(503, 'NODE_KEY_MISSING', 'This AIMEAT has no key yet, so it cannot sign the request. Try again in a minute.');

  const at = new Date();
  const asked = { to: card.nodeId, node_id: config.nodeId, public_key: key.publicKey, name, at: at.toISOString() };
  const signature = await sign(key.privateKey, joinRequestText(asked));
  const link: HomeLink = {
    try_id: signature.slice(0, 24), state: 'waiting', url, node_id: card.nodeId, public_key: card.publicKey, name, asked_at: asked.at,
    approve_url: `${url}${HOME_APPROVE_PATH}?r=${encodeJoinRequest({ ...asked, signature })}`,
    expires_at: new Date(at.getTime() + JOIN_WINDOW_MS).toISOString(),
  };
  stopRunner(config.nodeId);
  await changeLink(deps, null, () => link);
  run(deps, link.try_id);
  return { ok: true, status: 201, data: { link: viewOf(link, undefined) } };
}

/** Leave the joined AIMEAT, or stop asking. `told` says whether the other AIMEAT heard it. */
export async function leaveHomeLink(deps: HomeLinkDeps): Promise<Out> {
  return serialByKey(`home-link ${deps.config.nodeId}`, async () => {
    const link = await readLink(deps);
    if (!link || link.state === 'ended') return refuse(404, 'NOT_JOINED', 'This AIMEAT has not joined another one.');
    const runner = runners.get(deps.config.nodeId);
    let told = false;
    // The loop ends with this connection: the other node closes it as `removed`, which is not why it ended here.
    if (runner) runner.stopped = true;
    if (link.state === 'joined' && runner?.connection?.leave()) {
      // The other node closes the connection once it has removed this computer.
      const ended = await Promise.race([runner.connection.ended, new Promise<null>(r => { setTimeout(r, 5_000, null).unref(); })]);
      told = ended?.how === 'closed' && ended.code === CLOSE.removed;
    }
    await end(deps, link.try_id, 'left');
    stopRunner(deps.config.nodeId);
    return { ok: true, data: {
      left: link.url, told,
      ...(link.state === 'joined' && !told ? { note: `${link.url} was not reached, so this computer is still on your list there. Remove it on the Data Wallet page of ${link.url}.` } : {}),
    } };
  });
}

/** The operator removes the peer `peerId`: when this computer joined it, it leaves. True when it did. */
export async function leaveIfJoined(deps: HomeLinkDeps, peerId: string): Promise<boolean> {
  const link = await readLink(deps);
  // end() removes the peer too, after the link has ended, and that removal goes on as any other.
  if (link?.state !== 'joined' || link.node_id !== peerId) return false;
  return (await leaveHomeLink(deps)).ok;
}

/** At start: go on with the link this node has. */
export async function resumeHomeLink(deps: HomeLinkDeps): Promise<void> {
  const link = await readLink(deps);
  if (!link) return;
  if (link.state === 'ended') {
    // The process stopped after the link ended and before its peer was gone: a peer left there would
    // refuse every later join of the same AIMEAT.
    await serialByKey(`home-link ${deps.config.nodeId}`, () => dropPeerOf(deps, link));
    return;
  }
  if (link.state === 'joined' && link.id) setOwnHomeLink(deps.config.nodeId, { host: homeHostOf(link.id), joinedNodeId: link.node_id });
  run(deps, link.try_id);
}

/** The process stops: the connection closes and nothing opens another. */
export function stopHomeLink(nodeId: string): void {
  stopRunner(nodeId);
}

function stopRunner(nodeId: string): void {
  const r = runners.get(nodeId);
  if (!r) return;
  runners.delete(nodeId);
  r.stopped = true;
  r.connection?.close();
  r.wake();
}

/** The link is over: the other AIMEAT is no longer a peer here and has no address for this one. */
async function end(deps: HomeLinkDeps, tryId: string, why: EndedWhy): Promise<void> {
  const link = await changeLink(deps, tryId, l => l && { ...l, state: 'ended', approve_url: undefined, expires_at: undefined, ended_at: new Date().toISOString(), ended_why: why });
  if (!link) return;
  setOwnHomeLink(deps.config.nodeId, null);
  await dropPeerOf(deps, link);
}

/** The peer an ended link made goes. One the operator added since then, under the same id, stays. */
async function dropPeerOf(deps: HomeLinkDeps, link: HomeLink): Promise<void> {
  if (!link.joined_at || !deps.peers.has(link.node_id)) return;
  const origin = (await listPeerOrigins(deps.storage)).get(link.node_id);
  if (origin?.source !== 'home-link' || origin.requestedAt !== link.asked_at) return;
  await removePeer(deps, link.node_id, { emergency: true, reason: `home_link_${link.ended_why}`, automatic: true });
}

/** The loop ends the link in the same turn as start and leave, so a new request finds the peer gone. */
const endInTurn = (deps: HomeLinkDeps, tryId: string, why: EndedWhy): Promise<void> =>
  serialByKey(`home-link ${deps.config.nodeId}`, () => end(deps, tryId, why));

function run(deps: HomeLinkDeps, tryId: string): void {
  const r: Runner = { tryId, connection: null, connected: false, note: null, stopped: false, wake: () => undefined };
  runners.set(deps.config.nodeId, r);
  runAsNode(deps.config.nodeId, () => {
    loop(deps, r).catch(err => logger.error('home-link: the connection to the joined AIMEAT stopped; a restart opens it again', { error: String(err) }));
  });
}

async function loop(deps: HomeLinkDeps, r: Runner): Promise<void> {
  let failures = 0;
  while (!r.stopped) {
    const link = await readLink(deps);
    if (!link || link.try_id !== r.tryId || link.state === 'ended') return;
    if (link.state === 'waiting' && Date.now() > Date.parse(link.expires_at ?? '')) { await endInTurn(deps, r.tryId, 'expired'); return; }
    let wasOpen = false;
    const over = await once(deps, r, link, () => { wasOpen = true; });
    if (r.connected) { r.connected = false; emitChange(HOME_LINK_DOMAIN); }
    if (r.stopped) return;
    if (wasOpen) failures = 0;
    const joined = wasOpen || link.state === 'joined';
    const gone = (over.how === 'refused' && over.code === SOCKET_REFUSAL.notApproved) || (over.how === 'closed' && over.code === CLOSE.removed);
    if (gone && joined) { await endInTurn(deps, r.tryId, 'removed'); return; }
    note(r, problemOf(over, joined));
    await sleep(r, waitAfter(over, joined, failures++));
  }
}

function waitAfter(over: HomeConnectionEnd, joined: boolean, failures: number): number {
  if (over.how === 'closed' && over.code === CLOSE.replaced) return REPLACED_MS;
  if (!joined) return WAITING_MS;
  if ((over.how === 'closed' && over.code === CLOSE.paused) || (over.how === 'refused' && (over.code === SOCKET_REFUSAL.off || over.code === SOCKET_REFUSAL.paused))) return PAUSED_MS;
  // Computers that lost the same node do not all come back in the same second.
  return Math.min(BACKOFF_MAX_MS, 1_000 * 2 ** Math.min(failures, 6)) * (0.5 + Math.random() / 2);
}

/** What the operator reads while there is no connection: a code the page has a sentence for. */
function problemOf(over: HomeConnectionEnd, joined: boolean): string | null {
  if (over.how === 'closed') return over.code === CLOSE.replaced ? 'replaced' : over.code === CLOSE.paused ? 'paused' : 'disconnected';
  if (over.how === 'unreachable') return 'unreachable';
  if (over.code === SOCKET_REFUSAL.off) return 'off';
  if (over.code === SOCKET_REFUSAL.paused) return 'paused';
  if (over.code === SOCKET_REFUSAL.notApproved) return null;
  return joined || over.status !== 0 ? 'refused' : null;
}

function note(r: Runner, text: string | null): void {
  if (r.note === text) return;
  r.note = text;
  emitChange(HOME_LINK_DOMAIN);
}

function sleep(r: Runner, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref();
    r.wake = () => { clearTimeout(t); resolve(); };
  });
}

async function once(deps: HomeLinkDeps, r: Runner, link: HomeLink, opened: () => void): Promise<HomeConnectionEnd> {
  let c: OpenConnection;
  try {
    c = await openHomeConnection(deps, { url: link.url, nodeId: link.node_id }, {
      hello: async (h) => {
        await joinedNow(deps, r.tryId, h);
        opened();
        r.connected = true;
        r.note = null;
        emitChange(HOME_LINK_DOMAIN);
      },
    });
  } catch (err) {
    logger.warn('home-link: the connection could not be opened', { node: link.node_id, error: String(err) });
    return { how: 'unreachable', why: String(err).slice(0, 200) };
  }
  if (r.stopped) { c.close(); return c.ended; }
  r.connection = c;
  const over = await c.ended;
  r.connection = null;
  return over;
}

/** The first frame of a connection: this computer is allowed, and this is who it is there. */
async function joinedNow(deps: HomeLinkDeps, tryId: string, h: Hello): Promise<void> {
  const { config, storage, peers } = deps;
  const now = new Date().toISOString();
  const link = await changeLink(deps, tryId, l => l && l.state !== 'ended'
    ? { ...l, state: 'joined', id: h.id, account: h.account.slice(0, 200), name: h.name.slice(0, 80), joined_at: l.joined_at ?? now, approve_url: undefined, expires_at: undefined }
    : null);
  if (!link) throw new Error('This computer stopped asking to join.');
  setOwnHomeLink(config.nodeId, { host: homeHostOf(h.id), joinedNodeId: link.node_id });
  const known = peers.get(link.node_id);
  if (known) {
    // The connection says the other node is up, sooner than the next heartbeat between the two.
    if (known.status !== 'active' && LIVENESS_RECOVERABLE.has(known.status)) {
      known.status = 'active';
      known.lastSeen = now;
      await storage.saveFederationPeer(known, { fields: ['status', 'lastSeen'], whileStatus: [...LIVENESS_RECOVERABLE] });
      emitChange('federation');
      notePeerRecovered(link.node_id);
    }
    return;
  }
  const operator = systemOf(config);
  await recordPeerOrigin(storage, {
    nodeId: link.node_id, source: 'home-link', by: operator, url: link.url, publicKey: link.public_key,
    proof: 'node-card', requestedAt: link.asked_at, provenAt: now,
  });
  const peer: PeerInfo = {
    nodeId: link.node_id, url: link.url, publicKey: link.public_key, status: 'active', addedAt: now, lastSeen: now,
    ...deriveTierFlags('member'), tier: 'member',
    // The same limits as the other end has for a home computer (tiers.ts, tier `home`).
    replicateMemory: false, allowSettlement: false, allowBroadcast: false, peerMode: 'private',
  };
  peers.set(link.node_id, peer);
  await storage.saveFederationPeer(peer);
  emitChange('federation');
  logger.info('This AIMEAT joined another as a home computer', { node: link.node_id });
}
