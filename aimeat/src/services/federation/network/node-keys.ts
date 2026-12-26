/**
 * @file src/services/federation/network/node-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which key belongs to a node id, asked before this node sends through a hub
 *   (relay-send.ts), before it takes what a hub hands over (relay-receive.ts, relay-attachments.ts),
 *   before a network makes a link (member.ts linkPeer), before a handover admits a node or is followed
 *   (agreement-handover.ts), and before a node nobody named comes in (routes/federation-peer/introduce.ts).
 *
 *   A hub signs its members' credentials, so each hub could name any node id with a key of its own.
 *   A node in two networks therefore needs one answer to "whose key is this", or the hub of one network
 *   speaks in the name of a member of the other. The rules, in this order:
 *     1. This node's own id is never somebody else's.
 *     2. A node this node links to directly has the key pinned on that link, a member of a network this
 *        node itself runs has the key it was admitted with, and the hub of a network this node is in has
 *        the key its membership was signed with.
 *     3. The first time an id is seen, the other networks of this node are asked. When one of them names
 *        another key, neither is taken and the operator is told. Otherwise the key is kept, with every
 *        network that named it.
 *     4. Another key later is taken only when every network that named the kept one and still knows the
 *        node names the new one. Which network brings it makes no difference: a hub that repeats the real
 *        key first and changes it afterwards is held to the others' word too. While one of them names
 *        something else, the new key is refused and the operator is told; when one of them does not
 *        answer, the answer is "try again" and nothing is decided. A network that never named the kept key
 *        does not hold up a change by those that did.
 *   So a node that was rebuilt joins again in each of its networks, and its new key counts when the last
 *   of them has it. The operator settles a dispute by leaving the network that names the wrong key: a
 *   membership this node does not hold vouches for nothing.
 *
 *   THE KEY BEFORE the present one still opens what its owner sent before the change, but only from networks
 *   that named both: a network that never named the old key says with its word for the new one that the old
 *   one may have been made up, and the old key is then forgotten. So the other networks are asked before the
 *   old key is used, and one of them that does not answer makes the answer "try again".
 *
 *   A HUB THAT IS AWAY holds up nobody it has not vouched for: it is noted as not heard, asked again at a
 *   later use, and a key that changes meanwhile is told to the operator.
 *
 *   KEPT FROM BEFORE. Until 2026-12-23 only the encryption bundle of a node was kept (`enc.<node>`), with
 *   the key it was checked with. Such a record, and the key on a link that is parked, is read as a key
 *   whose networks are not known: any hub that does not answer may be one of them.
 * @structure KeyClaim · claimOf() · checkNodeKey() · newcomerKeyRefusal() · voucherFirst()
 * @usage
 *   const key = await checkNodeKey(deps, claimOf(credential, membership));
 *   if (!key.ok) return key;
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { LIVENESS_RECOVERABLE } from '../../peer/registry.js';
import { reportPeerIncident } from '../../peer/incidents.js';
import type { MembershipCredential } from './documents.js';
import { isLiveMember, listHubNetworks, listMemberships, NETWORK_GAII, type HubMember, type Membership, type MembershipRef } from './store.js';
import { askHub } from './internal/hub-lookup.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'>; peers?: Map<string, PeerInfo> };

/** A network that named a key: the one that signed the credential, and this node's own membership it came through. */
interface Voucher {
  /** The network and hub that signed the credential: the partner's across an agreement. */
  voucher: MembershipRef;
  /** The voucher itself, or this node's network that has the agreement. */
  via: MembershipRef;
}

/** A key a network names for a node, in the credential's words. */
export interface KeyClaim extends Voucher { node: string; key: string; issuedAt: string }

export const claimOf = (c: MembershipCredential, m: MembershipRef): KeyClaim => ({
  node: c.node_id, key: c.public_key, voucher: { network: c.network, hub: c.hub }, via: { network: m.network, hub: m.hub }, issuedAt: c.issued_at,
});

/** What this node keeps of a node id. */
interface KeptKey {
  /** The key, or '' while the networks disagree and none is taken (rule 3). */
  key: string;
  /** Every network that named the key; while they disagree, the ones that named any. */
  vouchers: Voucher[];
  /** When the credential that brought the key was issued. */
  issuedAt: string;
  /** The last write: the record is written on a change, and at most once a day while it is only used. */
  at: string;
  /** The key before this one, while every network in `vouchers` named that one too: what its owner signed with an older credential may still arrive. */
  previous?: string;
  /** When the networks not in `vouchers` were last asked about `previous`, and none named another key. */
  previousAt?: string;
  /** The networks whose hub has not answered about this node yet. */
  unheard?: MembershipRef[];
  /** A key from before its networks were kept. */
  before?: true;
  /**
   * The last other key each network named: that network's next question within a minute gets an answer
   * without the hubs being asked again. Kept per network, so one that repeats a made-up key uses up its
   * own questions and nobody else's.
   */
  disputes?: Array<MembershipRef & { key: string; at: string; stands: boolean }>;
}

const recordKey = (node: string): string => `nodekey.${node}`;
const parse = (v: unknown): KeptKey | null => (v && typeof v === 'object' && typeof (v as KeptKey).key === 'string' && Array.isArray((v as KeptKey).vouchers) ? v as KeptKey : null);
const same = (a: MembershipRef, b: MembershipRef): boolean => a.network === b.network && a.hub === b.hub;
const refOf = (m: MembershipRef): MembershipRef => ({ network: m.network, hub: m.hub });

/** A key is kept this long past the last time it was used. */
const KEEP_HOURS = 24 * 90;
const TOUCH_MS = 86_400_000;
const ASK_AGAIN_MS = 60_000;
/** So many networks are kept beside a key; an older one gives way. */
const VOUCHERS_MAX = 20;

const hasRoute = (list: Voucher[], v: Voucher): boolean => list.some(x => same(x.voucher, v.voucher) && same(x.via, v.via));
/** `list` with `add` in it. A network this node reaches two ways is there once for each, so that both are asked. */
const withVouchers = (list: Voucher[], add: Voucher[]): Voucher[] => add
  .reduce((out, v) => (hasRoute(out, v) ? out : [...out, { voucher: v.voucher, via: v.via }]), list)
  .slice(-VOUCHERS_MAX);
const names = (list: Voucher[], network: MembershipRef): boolean => list.some(v => same(v.voucher, network));

const isLive = (m: Membership): boolean => Date.parse(m.expiresAt) > Date.now();

/**
 * The key of a direct link that is more than a request, of a member of a network this node runs, or of the
 * hub of a network this node is in: decisive while the link or the membership is live, a kept key while the
 * link is parked. `joins` is a network this node runs whose own rules decide about its members, so its
 * member list is not asked here.
 */
async function linkKey(deps: Deps, node: string, joins?: string): Promise<{ key: string; live: boolean } | null> {
  const row = deps.peers?.get(node) ?? await deps.storage.getFederationPeer(node) as PeerInfo | null;
  const link = row?.publicKey && row.status !== 'pending' && row.status !== 'approved' ? { key: row.publicKey, live: LIVENESS_RECOVERABLE.has(row.status) } : null;
  if (link?.live) return link;
  const member = (await listHubNetworks(deps.storage)).filter(n => n.id !== joins).flatMap(n => n.members)
    .filter(m => m.nodeId === node && isLiveMember(m))
    .reduce<HubMember | null>((a, b) => (!a || b.issuedAt > a.issuedAt ? b : a), null);
  if (member) return { key: member.publicKey, live: true };
  const hub = (await listMemberships(deps.storage)).find(m => m.hub === node && isLive(m));
  return hub ? { key: hub.hubPublicKey, live: true } : link;
}

const mismatch = (node: string): Refusal => refuse(403, 'KEY_MISMATCH', `This node knows ${node} by another key than the one this network names. The operators decide which is right; nothing was taken.`);
const unconfirmed = (node: string): Refusal => refuse(503, 'KEY_UNCONFIRMED', `A network that names another key for ${node} did not answer, so this key is not taken yet. Try again later.`);

/** A hub that is asked about a key has this long: a relayed message waits for the answer. */
const ASK_TIMEOUT_MS = 3000;

/** What every other network of this node names for the claim's node, all asked at once, and the ones that did not answer. */
async function askOthers(deps: Deps, claim: KeyClaim): Promise<{ named: KeyClaim[]; silent: Membership[] }> {
  const config = { ...deps.config, federationTimeoutMs: Math.min(deps.config.federationTimeoutMs, ASK_TIMEOUT_MS) };
  // A membership that ran out vouches for nothing.
  const asked = (await listMemberships(deps.storage)).filter(m => !same(m, claim.voucher) && isLive(m));
  const answers = await Promise.all(asked.map(async m => ({ m, out: await askHub({ storage: deps.storage, config }, m, claim.node) })));
  const named = answers.flatMap(({ m, out }) => (out.answer === 'found' ? [claimOf(out.found.credential, m)] : []))
    // A hub may answer with the claim's own network, through an agreement: that is the claim again.
    .filter(c => !same(c.voucher, claim.voucher));
  return { named, silent: answers.filter(a => a.out.answer === 'unreachable').map(a => a.m) };
}

/**
 * Whether the key `claim` names is the key of that node, by the rules of the file header. A key seen for
 * the first time is kept. Refusals: 400 for this node's own id, 403 KEY_MISMATCH, 503 KEY_UNCONFIRMED when
 * a network that named another key could not be asked.
 */
export async function checkNodeKey(deps: Deps, claim: KeyClaim, attempt = 0): Promise<{ ok: true } | Refusal> {
  const { node } = claim;
  if (node === deps.config.nodeId) return refuse(400, 'OWN_NODE_ID', 'The credential names this node\'s own id, which no other node holds.');
  const link = await linkKey(deps, node);
  if (link?.live) {
    if (link.key === claim.key) return { ok: true };
    await report(deps, claim, link.key, null, 'key-dispute');
    return mismatch(node);
  }

  const now = new Date().toISOString();
  const recent = (at: string): boolean => Date.parse(now) - Date.parse(at) < ASK_AGAIN_MS;
  const rec = await deps.storage.getMemory(NETWORK_GAII, recordKey(node));
  const stored = parse(rec?.value);
  // A record's time to live counts from the day it was made, so each write reaches from that day to now and on.
  const ttlHours = KEEP_HOURS + (rec ? Math.max(0, Math.ceil((Date.parse(now) - Date.parse(rec.createdAt)) / 3_600_000)) : 0);
  /** Write `next` when the record is still the one this was decided on, and decide again when it is not. */
  const settle = async (next: Omit<KeptKey, 'at'>, then: { ok: true } | Refusal): Promise<{ ok: true } | Refusal> => {
    let moved = false;
    await updateRecord(deps.storage, NETWORK_GAII, recordKey(node), parse, cur => {
      moved = JSON.stringify(cur) !== JSON.stringify(stored);
      return moved ? UNCHANGED : { ...next, at: now };
    }, { tag: 'federation-node-key', ttlHours });
    if (!moved) return then;
    return attempt < 3 ? checkNodeKey(deps, claim, attempt + 1) : unconfirmed(node);
  };
  const unheardOf = (silent: Membership[]): Pick<KeptKey, 'unheard'> => (silent.length ? { unheard: silent.map(refOf) } : {});
  const held = stored ?? await keptBefore(deps.storage, node, link?.key);
  /** The answer this claim's network got, for its next question within the minute. */
  const noted = (stands: boolean): Pick<KeptKey, 'disputes'> => ({
    disputes: [...(held?.disputes ?? []).filter(d => !same(d, claim.voucher)), { ...refOf(claim.voucher), key: claim.key, at: now, stands }].slice(-VOUCHERS_MAX),
  });
  /** No key is taken while the networks disagree (rule 3). */
  const contested = async (other: KeyClaim, vouchers: Voucher[]): Promise<{ ok: true } | Refusal> => {
    await report(deps, claim, other.key, other.voucher, 'key-dispute');
    return settle({ key: '', vouchers: withVouchers(vouchers, [claim, other]), issuedAt: claim.issuedAt, ...noted(true) }, mismatch(node));
  };

  if (!held) {
    const { named, silent } = await askOthers(deps, claim);
    const other = named.find(c => c.key !== claim.key);
    if (other) return contested(other, []);
    return settle({ key: claim.key, vouchers: withVouchers([], [claim, ...named]), issuedAt: claim.issuedAt, ...unheardOf(silent) }, { ok: true });
  }

  const known = held.key !== '' && names(held.vouchers, claim.voucher);
  if (held.key === claim.key) {
    const ask = (held.before || !!held.unheard?.length) && !recent(held.at);
    if (hasRoute(held.vouchers, claim) && !ask && Date.parse(now) - Date.parse(held.at) < TOUCH_MS) return { ok: true };
    const { unheard, before, previous, ...kept } = held;
    /** The record with `add` beside the networks that named the key; the key before it stays only while they named that one too. */
    const namedBy = (add: Voucher[]) => ({
      ...kept, vouchers: withVouchers(held.vouchers, add), ...(previous && add.every(v => names(held.vouchers, v.voucher)) ? { previous } : {}),
    });
    if (!ask) {
      const still = unheard?.filter(u => !same(u, claim.voucher));
      return settle({ ...namedBy([claim]), ...(still?.length ? { unheard: still } : {}), ...(before ? { before } : {}) }, { ok: true });
    }
    const { named, silent } = await askOthers(deps, claim);
    const other = named.find(c => c.key !== claim.key);
    // A network heard for the first time names another key: that is the first-seen case, decided late. A key
    // this node knew before any of them keeps its place.
    if (other && !before && unheard?.some(u => same(u, other.via))) return contested(other, held.vouchers);
    if (other) await report(deps, other, held.key, claim.voucher, 'key-dispute');
    return settle({
      ...namedBy([claim, ...named.filter(c => c.key === claim.key)]),
      ...unheardOf(silent), ...(before && silent.length ? { before } : {}),
    }, { ok: true });
  }

  // Another key than the kept one, or a key while none is taken.
  const early = known && claim.key === held.previous && Date.parse(claim.issuedAt) <= Date.parse(held.issuedAt);
  // A network that only carried a partner's word has not said anything about the node itself.
  const listed = (m: MembershipRef): boolean => names(held.vouchers, m);
  if (early && ((held.previousAt && recent(held.previousAt)) || (await listMemberships(deps.storage)).every(m => !isLive(m) || listed(m)))) return { ok: true };
  const last = held.disputes?.find(d => same(d, claim.voucher));
  if (last && recent(last.at)) return last.stands && last.key === claim.key ? mismatch(node) : unconfirmed(node);
  const { named, silent } = await askOthers(deps, claim);
  if (early) {
    // The key before: a network that is not on the list may know the node, by the present key only.
    const against = named.find(c => c.key !== claim.key && !names(held.vouchers, c.voucher));
    if (against) {
      await report(deps, claim, against.key, against.voucher, 'key-dispute');
      return settle({ ...held, previous: undefined, previousAt: undefined, vouchers: withVouchers(held.vouchers, named.filter(c => c.key === held.key)), ...noted(true) }, mismatch(node));
    }
    if (silent.some(m => !listed(m))) return settle({ ...held, ...noted(false) }, unconfirmed(node));
    return settle({ ...held, previousAt: now }, { ok: true });
  }
  // A claim by a network that named the kept key is held to the others that did, whichever key they name now
  // (rule 4); a claim by any other network is held to every network.
  const against = named.find(c => c.key !== claim.key && (!known || c.key === held.key || names(held.vouchers, c.voucher)));
  if (against) {
    // Nobody has a key taken while they disagree; nor has one that was kept without this network's word.
    if (held.key === '' || (!held.before && held.unheard?.some(u => same(u, claim.via)))) return contested(against, held.vouchers);
    await report(deps, claim, against.key, against.voucher, 'key-dispute');
    const { previous, ...kept } = held;
    const add = named.filter(c => c.key === held.key);
    return settle({
      ...kept, vouchers: withVouchers(held.vouchers, add), ...(previous && add.every(v => names(held.vouchers, v.voucher)) ? { previous } : {}), ...noted(true),
    }, mismatch(node));
  }
  const waits = silent.some(m => held.before || held.vouchers.some(v => !same(v.voucher, claim.voucher) && (same(v.via, m) || same(v.voucher, m))));
  if (waits) return settle({ ...held, ...noted(false) }, unconfirmed(node));
  const vouchers = withVouchers([], [claim, ...named.filter(c => c.key === claim.key)]);
  // Every network that named the kept key names the new one: a node that joined again. Anything less is taken
  // too, because nobody says otherwise, and the operator is told.
  const all = known && !silent.length && held.vouchers.every(v => names(vouchers, v.voucher));
  if (held.key && !all) await report(deps, claim, held.key, held.vouchers[0]?.voucher ?? null, 'key-replaced');
  return settle({
    key: claim.key, vouchers, issuedAt: claim.issuedAt,
    ...(held.key && vouchers.every(v => names(held.vouchers, v.voucher)) ? { previous: held.key } : {}), ...unheardOf(silent),
  }, { ok: true });
}

/**
 * Whether a node that comes in under no network's word (an open join, or a code that names no node) may
 * have `node` as its id with this key: not when a network this node is in names another key for it, which
 * would give its link the id of somebody else's member. The refusals are introduce's own: 409
 * PEER_KEY_MISMATCH, or 503 KEY_UNCONFIRMED while a network that named another key does not answer. A code
 * that names the node is the operator's own word and is not asked about. `joins` is the network of this
 * node whose open role is asked for: about its own members that network's rules answer (store.ts).
 */
export async function newcomerKeyRefusal(deps: Deps, newcomer: { node: string; key: string; via: string; joins?: string }): Promise<Refusal | null> {
  const { node, key } = newcomer;
  const nobody: MembershipRef = { network: '', hub: '' };
  const claim: KeyClaim = { node, key, voucher: nobody, via: nobody, issuedAt: new Date().toISOString() };
  const refused = async (other: string, voucher: MembershipRef | null): Promise<Refusal> => {
    await reportKeys(deps, { node, key, via: newcomer.via, actor: node }, other, voucher, 'key-dispute');
    return refuse(409, 'PEER_KEY_MISMATCH', `This node knows "${node}" by another key, from a network it is in. Its operator decides; nothing was admitted. A code that names this node id admits it.`);
  };
  const link = await linkKey(deps, node, newcomer.joins);
  if (link?.live) return link.key === key ? null : refused(link.key, null);
  const held = parse((await deps.storage.getMemory(NETWORK_GAII, recordKey(node)))?.value) ?? await keptBefore(deps.storage, node, undefined);
  if (held?.key === key) return null;
  const { named, silent } = await askOthers(deps, claim);
  const against = named.find(c => c.key !== key);
  if (against) return refused(against.key, against.voucher);
  const waits = !!held && silent.some(m => held.before || held.vouchers.some(v => same(v.via, m) || same(v.voucher, m)));
  return waits ? unconfirmed(node) : null;
}

/** The key this node knew before it kept the networks with it: the encryption bundle's, or a parked link's. */
async function keptBefore(storage: Storage, node: string, parkedKey: string | undefined): Promise<KeptKey | null> {
  const bundle = (await storage.getMemory(NETWORK_GAII, `enc.${node}`))?.value as { public_key?: unknown } | null | undefined;
  const key = typeof bundle?.public_key === 'string' ? bundle.public_key : parkedKey;
  return key ? { key, vouchers: [], before: true, issuedAt: new Date(0).toISOString(), at: new Date(0).toISOString() } : null;
}

const nameOf = (r: MembershipRef): string => `${r.network} (hub ${r.hub})`;

/** Tell the operator on the Security page, once per node id and key (peer/incidents.ts holds the bounds). */
async function reportKeys(
  deps: Deps, by: { node: string; key: string; via: string; actor: string }, otherKey: string, voucher: MembershipRef | null, kind: 'key-dispute' | 'key-replaced',
): Promise<void> {
  await reportPeerIncident(deps.storage, deps.config.nodeId, {
    kind, nodeId: by.node, presented: { key: by.key }, other: { key: otherKey, ...(voucher ? { network: nameOf(voucher) } : {}) }, via: by.via, actor: by.actor,
  });
}
const report = (deps: Deps, claim: KeyClaim, otherKey: string, voucher: MembershipRef | null, kind: 'key-dispute' | 'key-replaced'): Promise<void> => reportKeys(
  deps, { node: claim.node, key: claim.key, via: `network ${nameOf(claim.voucher)}`, actor: claim.voucher.hub }, otherKey, voucher, kind,
);

/** The memberships in the order a target is looked up: the networks that vouched for its key first. */
export async function voucherFirst(storage: Storage, memberships: Membership[], node: string): Promise<Membership[]> {
  const kept = parse((await storage.getMemory(NETWORK_GAII, recordKey(node)))?.value);
  const vouched = (m: Membership): boolean => !!kept?.vouchers.some(v => same(v.via, m));
  return [...memberships.filter(vouched), ...memberships.filter(m => !vouched(m))];
}
