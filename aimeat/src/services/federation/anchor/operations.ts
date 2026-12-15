/**
 * @file src/services/federation/anchor/operations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an operator does with anchors, and what a node does with them by itself (federation
 *   phase 5.5, decisions V12 to V14, plan doc-mxnpsvws3tao section 6). REST (routes/federation-peer/
 *   anchors.ts), the MCP tool aimeat_federation_network and the Federation page call these functions.
 *
 *   AS A NODE THAT TRUSTS ANCHORS: trust an anchor by its address (its card names its id and keys, which
 *   are kept), stop trusting one, and read what the trusted anchors published (syncAnchors): each
 *   publication is checked against the anchor's keys before anything in it counts. When the tier a
 *   network gets here changes (a new vouch, a revocation, an anchor added or removed), the links that
 *   network made are given their relations again (network/relations.ts), so a lower ceiling reaches the
 *   peer rows at the next round. A node with a genesis address starts by trusting that node.
 *
 *   AS AN ANCHOR: vouch for a network (by its hub's address, whose card names the hub's key) or for
 *   another anchor, and take a vouch back. Every vouch is signed with this node's keys, and what it
 *   signed is published at GET /v1/federation/anchor (anchorPublication): the live vouches and the
 *   signed list of the serials taken back.
 * @structure trustAnchor() · untrustAnchor() · vouchForNetwork() · vouchForAnchor() · revokeVouch() ·
 *   anchorPublication() · syncAnchors() · anchorStatus()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.5).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { logger } from '../../../utils/logger.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { stripTrailingSlashes, validateOutboundUrl } from '../../../utils/url-validator.js';
import { emitChange } from '../../event-bus.js';
import { readNodeCard } from '../../node/card.js';
import { updateRecord } from '../../record-cas.js';
import { readSignedDocument, signDocument, type SignedDocument } from '../network/documents.js';
import { listMemberships, type Membership } from '../network/store.js';
import { applyNetworkRelations } from '../network/relations.js';
import {
  ANCHOR_REVOCATIONS_KIND, ANCHOR_VOUCH_KIND, NETWORK_VOUCH_KIND, liveAt, vouchTierOf,
  type AnchorPublication, type AnchorRevocations, type AnchorVouch, type NetworkVouch, type VouchTier,
} from './documents.js';
import {
  ANCHOR_NS, MAX_ANCHORS, effectiveAnchors, networkCeiling, readCache, readIssued, readTrusted, writeIssued, writeTrusted,
  type AnchorCache, type EffectiveAnchor, type IssuedVouch, type TrustedAnchor,
} from './store.js';

export type AnchorDeps = { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> };
type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** Read the anchors' publications at most this often by themselves; an operator's sync reads at once. */
const SYNC_EVERY_MS = 3600_000;
/** The most vouches one publication may carry, and the most this node signs. */
const MAX_VOUCHES = 2000;
const TAG = 'federation-anchor';

/** The card of the node at `url`: its id and keys, or why not. */
async function cardAt(deps: AnchorDeps, url: string): Promise<{ ok: true; url: string; nodeId: string; publicKey: string; pqPublicKey: string | null } | Refusal> {
  const base = stripTrailingSlashes(url.trim());
  const check = await validateOutboundUrl(base);
  if (!check.valid) return refuse(400, 'INVALID_URL', `The address is not allowed: ${check.reason ?? 'blocked'}.`);
  const card = await readNodeCard(base, deps.config.federationTimeoutMs);
  if (!card.ok) return refuse(502, 'NODE_UNREACHABLE', `The node did not answer with its card: ${card.detail}`);
  return { ok: true, url: base, nodeId: card.nodeId, publicKey: card.publicKey, pqPublicKey: card.pqPublicKey ?? null };
}

/** Trust the anchor at `url`: its card's id and keys are kept, and its publication read now. */
export async function trustAnchor(deps: AnchorDeps, url: string): Promise<{ ok: true; anchor: TrustedAnchor } | Refusal> {
  const card = await cardAt(deps, url);
  if (!card.ok) return card;
  if (card.nodeId === deps.config.nodeId) return refuse(400, 'VALIDATION_ERROR', 'This node cannot trust itself as an anchor.');
  const held = (await readTrusted(deps.storage)).anchors.find(a => a.node_id === card.nodeId);
  if (held && held.public_key !== card.publicKey) {
    return refuse(409, 'ANCHOR_KEY_MISMATCH', `This node trusts ${card.nodeId} under another key. Remove it first if the anchor changed its key.`);
  }
  const anchor: TrustedAnchor = { node_id: card.nodeId, url: card.url, public_key: card.publicKey, pq_public_key: card.pqPublicKey, added_at: new Date().toISOString(), source: 'operator' };
  const out = await writeTrusted(deps.storage, cur => {
    if (cur.anchors.length >= MAX_ANCHORS && !cur.anchors.some(a => a.node_id === anchor.node_id)) return cur;
    return { ...cur, seeded: true, anchors: [...cur.anchors.filter(a => a.node_id !== anchor.node_id), held ? { ...anchor, added_at: held.added_at } : anchor] };
  });
  if (!out.anchors.some(a => a.node_id === anchor.node_id)) return refuse(409, 'TOO_MANY_ANCHORS', `This node trusts ${MAX_ANCHORS} anchors already.`);
  await syncAnchors(deps, { force: true });
  return { ok: true, anchor };
}

/** Stop trusting anchor `nodeId`; the networks it vouched for fall back to what the rest give. */
export async function untrustAnchor(deps: AnchorDeps, nodeId: string): Promise<{ ok: true; removed: boolean } | Refusal> {
  let removed = false;
  await writeTrusted(deps.storage, cur => {
    removed = cur.anchors.some(a => a.node_id === nodeId);
    return { ...cur, seeded: true, anchors: cur.anchors.filter(a => a.node_id !== nodeId) };
  });
  if (!removed) return refuse(404, 'NOT_FOUND', `This node does not trust ${nodeId} as an anchor.`);
  await syncAnchors(deps, { force: true });
  return { ok: true, removed };
}

const serialOf = () => `v-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;
const daysFrom = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

async function keepIssued(deps: AnchorDeps, v: IssuedVouch): Promise<boolean> {
  let kept = false;
  await writeIssued(deps.storage, cur => {
    const live = cur.vouches.filter(x => !x.revoked_at && Date.parse(x.valid_until) > Date.now()).length;
    if (live >= MAX_VOUCHES) return cur;
    kept = true;
    return { ...cur, vouches: [...cur.vouches, v] };
  });
  return kept;
}

/**
 * As an anchor: vouch that network `network` of the hub at `hubUrl` may give relations up to `tier`, for
 * `days` days. The hub's card names the hub's id and key, which the vouch carries.
 */
export async function vouchForNetwork(
  deps: AnchorDeps, input: { network: string; hubUrl: string; tier: string; days?: number },
): Promise<{ ok: true; vouch: IssuedVouch } | Refusal> {
  const tier = vouchTierOf(input.tier);
  if (!tier) return refuse(400, 'VALIDATION_ERROR', 'A vouch gives the tier member, visiting or contact.');
  const days = input.days ?? 365;
  if (!Number.isInteger(days) || days < 1 || days > 730) return refuse(400, 'VALIDATION_ERROR', 'A vouch holds 1 to 730 days.');
  if (!/^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/.test(input.network)) return refuse(400, 'VALIDATION_ERROR', 'A network id is 2 to 48 lowercase letters, digits and hyphens.');
  const hub = await cardAt(deps, input.hubUrl);
  if (!hub.ok) return hub;
  if (hub.nodeId === deps.config.nodeId) return refuse(400, 'SELF_VOUCH', 'An anchor does not vouch for a network it runs itself; another anchor does.');
  const doc: NetworkVouch = {
    kind: NETWORK_VOUCH_KIND, serial: serialOf(), anchor: deps.config.nodeId, network: input.network,
    hub: hub.nodeId, hub_key: hub.publicKey, tier, issued_at: new Date().toISOString(), valid_until: daysFrom(days),
  };
  const signed = await signDocument(deps.storage, doc);
  if (!signed) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const vouch: IssuedVouch = { serial: doc.serial, kind: 'network', about: `${doc.network}@${doc.hub}`, tier, issued_at: doc.issued_at, valid_until: doc.valid_until, signed };
  if (!await keepIssued(deps, vouch)) return refuse(409, 'TOO_MANY_VOUCHES', `This node holds ${MAX_VOUCHES} live vouches already.`);
  emitChange('federation');
  return { ok: true, vouch };
}

/** As an anchor: vouch that the node at `anchorUrl` is an anchor, for `days` days. */
export async function vouchForAnchor(deps: AnchorDeps, input: { anchorUrl: string; days?: number }): Promise<{ ok: true; vouch: IssuedVouch } | Refusal> {
  const days = input.days ?? 365;
  if (!Number.isInteger(days) || days < 1 || days > 730) return refuse(400, 'VALIDATION_ERROR', 'A vouch holds 1 to 730 days.');
  const card = await cardAt(deps, input.anchorUrl);
  if (!card.ok) return card;
  if (card.nodeId === deps.config.nodeId) return refuse(400, 'SELF_VOUCH', 'An anchor does not vouch for itself.');
  const doc: AnchorVouch = {
    kind: ANCHOR_VOUCH_KIND, serial: serialOf(), anchor: deps.config.nodeId,
    subject: { node_id: card.nodeId, url: card.url, public_key: card.publicKey, pq_public_key: card.pqPublicKey },
    issued_at: new Date().toISOString(), valid_until: daysFrom(days),
  };
  const signed = await signDocument(deps.storage, doc);
  if (!signed) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const vouch: IssuedVouch = { serial: doc.serial, kind: 'anchor', about: card.nodeId, issued_at: doc.issued_at, valid_until: doc.valid_until, signed };
  if (!await keepIssued(deps, vouch)) return refuse(409, 'TOO_MANY_VOUCHES', `This node holds ${MAX_VOUCHES} live vouches already.`);
  emitChange('federation');
  return { ok: true, vouch };
}

/** As an anchor: take vouch `serial` back. It goes on the signed revocations this node publishes. */
export async function revokeVouch(deps: AnchorDeps, serial: string): Promise<{ ok: true; serial: string } | Refusal> {
  const issued = await readIssued(deps.storage);
  const v = issued.vouches.find(x => x.serial === serial);
  if (!v) return refuse(404, 'NOT_FOUND', `This node signed no vouch ${serial}.`);
  if (v.revoked_at) return { ok: true, serial };
  const at = new Date().toISOString();
  const serials = [...new Set([...issued.vouches.filter(x => x.revoked_at).map(x => x.serial), serial])];
  // Only the serials of vouches still inside their term: one past its end counts for nobody anyway.
  const listed = serials.filter(s => { const x = issued.vouches.find(y => y.serial === s); return !!x && Date.parse(x.valid_until) > Date.now(); });
  const doc: AnchorRevocations = { kind: ANCHOR_REVOCATIONS_KIND, anchor: deps.config.nodeId, serials: listed, issued_at: at };
  const signed = await signDocument(deps.storage, doc);
  if (!signed) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  await writeIssued(deps.storage, cur => ({
    vouches: cur.vouches.map(x => (x.serial === serial && !x.revoked_at ? { ...x, revoked_at: at } : x)),
    revocations: signed,
  }));
  emitChange('federation');
  return { ok: true, serial };
}

/** What this node publishes as an anchor: its live vouches and the serials it took back. */
export async function anchorPublication(deps: Pick<AnchorDeps, 'storage' | 'config'>): Promise<AnchorPublication> {
  const issued = await readIssued(deps.storage);
  const now = Date.now();
  return {
    node_id: deps.config.nodeId,
    vouches: issued.vouches.filter(v => !v.revoked_at && Date.parse(v.valid_until) > now).slice(-MAX_VOUCHES).map(v => v.signed),
    revocations: issued.revocations ?? null,
  };
}

/** Read and check the publication of `anchor`; the cache keeps the last good one beside an error. */
async function fetchPublication(deps: AnchorDeps, anchor: EffectiveAnchor): Promise<AnchorCache> {
  const prior = await readCache(deps.storage, anchor.node_id);
  const now = new Date().toISOString();
  const failed = (error: string): AnchorCache => ({ ...(prior ?? { node_id: anchor.node_id, network_vouches: [], anchor_vouches: [], revoked: [] }), fetched_at: now, error });
  const check = await validateOutboundUrl(anchor.url);
  if (!check.valid) return failed(`The address is not allowed: ${check.reason ?? 'blocked'}.`);
  const answer = await peerFetch(`${stripTrailingSlashes(anchor.url)}/v1/federation/anchor`, { method: 'GET' }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
  if (!answer.ok) return failed(answer.message);
  const pub = (answer.json as { data?: Partial<AnchorPublication> } | null)?.data;
  if (answer.status !== 200 || !pub || pub.node_id !== anchor.node_id || !Array.isArray(pub.vouches)) return failed(`The anchor answered ${answer.status} without its publication.`);
  const keys = { publicKey: anchor.public_key, pqPublicKey: anchor.pq_public_key ?? null };
  const networkVouches: NetworkVouch[] = [];
  const anchorVouches: AnchorVouch[] = [];
  for (const s of pub.vouches.slice(0, MAX_VOUCHES)) {
    const kind = kindOf(s);
    if (kind === NETWORK_VOUCH_KIND) {
      const read = await readSignedDocument<NetworkVouch>(s, NETWORK_VOUCH_KIND, keys);
      if (read.ok && read.document.anchor === anchor.node_id && vouchTierOf(read.document.tier)) networkVouches.push(read.document);
    } else if (kind === ANCHOR_VOUCH_KIND) {
      const read = await readSignedDocument<AnchorVouch>(s, ANCHOR_VOUCH_KIND, keys);
      if (read.ok && read.document.anchor === anchor.node_id && read.document.subject?.node_id) anchorVouches.push(read.document);
    }
  }
  let revoked: string[] = [];
  if (pub.revocations) {
    const read = await readSignedDocument<AnchorRevocations>(pub.revocations, ANCHOR_REVOCATIONS_KIND, keys);
    if (!read.ok || read.document.anchor !== anchor.node_id) return failed('The anchor\'s revocations are not signed by it.');
    revoked = read.document.serials.slice(0, MAX_VOUCHES * 2);
  }
  return { node_id: anchor.node_id, fetched_at: now, good_at: now, network_vouches: networkVouches, anchor_vouches: anchorVouches, revoked };
}

/** The kind a signed document's text names, read before its signature picks the reader; '' when it is not JSON. */
function kindOf(s: unknown): string {
  try {
    return String((JSON.parse(String((s as SignedDocument | null)?.text ?? 'null')) as { kind?: unknown } | null)?.kind ?? '');
  } catch (err) {
    logger.warn('anchors: a vouch in a publication is not JSON; it is left out', { error: (err as Error).message });
    return '';
  }
}

/** The ceiling each membership's network has here now, by `network@hub`. */
async function ceilingsNow(deps: AnchorDeps, memberships: Membership[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const m of memberships) out.set(`${m.network}@${m.hub}`, (await networkCeiling(deps.storage, deps.config, { network: m.network, hub: m.hub, hubKey: m.hubPublicKey })).tier);
  return out;
}

/** Give the links membership `m` made their relations again (network/relations.ts). */
async function reapplyLinks(deps: AnchorDeps, m: Membership): Promise<number> {
  const ids = new Set<string>((m.connections ?? []).filter(c => c.madeByNetwork && !c.droppedAt).map(c => c.nodeId));
  if (m.hubLinkMadeByNetwork) ids.add(m.hub);
  let n = 0;
  for (const id of ids) {
    const out = await applyNetworkRelations(deps, id);
    if (out.outcome === 'updated' || out.outcome === 'parked') n++;
  }
  return n;
}

/** A node with a genesis address and no list yet starts by trusting the genesis node. Never throws. */
async function seedDefault(deps: AnchorDeps): Promise<void> {
  const held = await readTrusted(deps.storage);
  if (held.exists || !deps.config.genesisUrl) return;
  const card = await cardAt(deps, deps.config.genesisUrl);
  if (!card.ok || card.nodeId === deps.config.nodeId) {
    if (!card.ok) logger.warn('anchors: the genesis node did not answer with its card; this node trusts no anchor yet', { error: card.message });
    return;
  }
  await writeTrusted(deps.storage, cur => (cur.seeded ? cur : {
    seeded: true, anchors: [{ node_id: card.nodeId, url: card.url, public_key: card.publicKey, pq_public_key: card.pqPublicKey, added_at: new Date().toISOString(), source: 'default' }],
  }));
}

/**
 * Read what the anchors of the set published, the anchors that join the set on the way included, and
 * give the links of every network whose ceiling changed their relations again. By itself at most once an
 * hour (the network sync round calls it); `force` reads now. Never throws.
 */
export async function syncAnchors(deps: AnchorDeps, opts: { force?: boolean } = {}): Promise<{ ran: boolean; fetched: string[]; failed: string[]; reapplied: number }> {
  const out = { ran: false, fetched: [] as string[], failed: [] as string[], reapplied: 0 };
  try {
    const last = (await deps.storage.getMemory(ANCHOR_NS, 'synced'))?.value as { at?: string } | null;
    if (!opts.force && last?.at && Date.now() - Date.parse(last.at) < SYNC_EVERY_MS) return out;
    out.ran = true;
    await seedDefault(deps);
    const memberships = await listMemberships(deps.storage);
    const before = await ceilingsNow(deps, memberships);
    const done = new Set<string>();
    for (let round = 0; round < MAX_ANCHORS; round++) {
      const todo = (await effectiveAnchors(deps.storage)).filter(a => !done.has(a.node_id));
      if (todo.length === 0) break;
      for (const a of todo) {
        done.add(a.node_id);
        const cache = await fetchPublication(deps, a);
        (cache.error ? out.failed : out.fetched).push(a.node_id);
        await updateRecord(deps.storage, ANCHOR_NS, `cache.${a.node_id}`, v => v, () => cache, { tag: TAG });
      }
    }
    // A cache of an anchor no longer in the set is dropped, so it vouches for nothing.
    const inSet = new Set((await effectiveAnchors(deps.storage)).map(a => a.node_id));
    for (const r of await deps.storage.listMemory(ANCHOR_NS, { prefix: 'cache.', limit: MAX_ANCHORS * 2 })) {
      if (!inSet.has(r.key.slice('cache.'.length))) await deps.storage.deleteMemory(ANCHOR_NS, r.key);
    }
    await updateRecord(deps.storage, ANCHOR_NS, 'synced', v => v, () => ({ at: new Date().toISOString() }), { tag: TAG });
    const after = await ceilingsNow(deps, memberships);
    for (const m of memberships) {
      const key = `${m.network}@${m.hub}`;
      if (before.get(key) !== after.get(key)) out.reapplied += await reapplyLinks(deps, m);
    }
    emitChange('federation');
  } catch (err) {
    logger.warn('anchors: the round failed', { error: (err as Error).message });
  }
  return out;
}

/** What the Federation page, the MCP tool and GET /v1/federation/anchors show. */
export async function anchorStatus(deps: Pick<AnchorDeps, 'storage' | 'config'>): Promise<Record<string, unknown>> {
  const { storage, config } = deps;
  const set = await effectiveAnchors(storage);
  const anchors = [];
  for (const a of set) {
    const c = await readCache(storage, a.node_id);
    anchors.push({
      node_id: a.node_id, url: a.url, source: a.source, ...(a.by ? { vouched_by: a.by } : {}),
      read_at: c?.good_at ?? null, error: c?.error ?? null,
      vouches_for_networks: c?.network_vouches.filter(v => liveAt(v) && !c.revoked.includes(v.serial)).length ?? 0,
    });
  }
  const networks = [];
  for (const m of await listMemberships(storage)) {
    const ceiling = await networkCeiling(storage, config, { network: m.network, hub: m.hub, hubKey: m.hubPublicKey });
    networks.push({ network: m.network, hub: m.hub, tier: ceiling.tier, vouched: ceiling.vouched });
  }
  const issued = (await readIssued(storage)).vouches.map(v => ({ serial: v.serial, kind: v.kind, about: v.about, ...(v.tier ? { tier: v.tier as VouchTier } : {}), issued_at: v.issued_at, valid_until: v.valid_until, revoked_at: v.revoked_at ?? null }));
  const last = (await storage.getMemory(ANCHOR_NS, 'synced'))?.value as { at?: string } | null;
  return { unvouched_tier: config.federationUnvouchedNetworkTier ?? 'member', anchors, networks, issued, synced_at: last?.at ?? null };
}
