/**
 * @file src/services/federation/member-act/memberships.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's membership map: on which other node each of their organisms is
 *   (federation phase 3, decision V2 of 2026-12-13). Both halves are here.
 *
 *   THE NODE WITH THE MEMBER ACCOUNT. When a membership of a member account starts, changes or ends
 *   (storage/membership-change.ts hands every change here), this node sends the person's home node
 *   the whole list of organisms the account is an active member of, signed (POST
 *   /v1/federation/membership-notice). A second change within a moment is sent once. The same list
 *   goes with every forwarded call's answer (act.ts), so the map is set right by use as well.
 *
 *   THE HOME NODE. It keeps the map as one record of the person's own memory, key
 *   `federation.memberships`: per node, the organisms and when the list came. A forwarded tool finds
 *   an organism's node there (nodeOfOrganism), and aimeat_discover asks the nodes it names
 *   (memberNodes). The map is a routing hint and decides nothing: the other node checks everything
 *   again. It is the person's data, so it goes with their export and their erasure. A node with an
 *   empty list stays on the map, because the person has a member account there (the node sends its
 *   list at each sign-in of the member account too); a node that answers that the person has no
 *   member account there is taken off it (forgetMemberNode).
 * @structure MEMBERSHIPS_KEY · MembershipMap · readMemberships() · nodeOfOrganism() · memberNodes() ·
 *   recordMemberships() · forgetMemberNode() · memberOrganisms() · membershipNoticeRefusal() ·
 *   registerMembershipNotices() · sendMembershipNotice() · noticeDepsOf()
 * @usage const node = await nodeOfOrganism(storage, ownerGhii, organismId);
 * @version-history
 *   2026-12-17 — recordMemberships and forgetMemberNode read the map as an own entry of the node id: a node
 *     named "constructor" read a property every object has (secaudit portion 28, C6).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { setMembershipChangeHook } from '../../../storage/membership-change.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { logger } from '../../../utils/logger.js';
import { localAccountName } from '../../../utils/gaii.js';
import { FEDERATION_PROVIDER } from '../member-account/lookup.js';

/** The person's own record on their home node. */
export const MEMBERSHIPS_KEY = 'federation.memberships';

/** The most organisms one node's list carries; a person in more is unusual, and the rest is left out. */
export const MAX_ORGANISMS_PER_NODE = 500;

export interface MemberOrganism { id: string; name: string; role: string }
export interface MembershipMap { nodes: Record<string, { organisms: MemberOrganism[]; updated_at: string }> }

function parseMap(v: unknown): MembershipMap {
  const nodes = (v && typeof v === 'object' && (v as { nodes?: unknown }).nodes) || {};
  return { nodes: typeof nodes === 'object' && !Array.isArray(nodes) ? nodes as MembershipMap['nodes'] : {} };
}

export async function readMemberships(storage: Pick<Storage, 'getMemory'>, ownerGhii: string): Promise<MembershipMap> {
  const rec = await storage.getMemory(ownerGhii, MEMBERSHIPS_KEY);
  return parseMap(rec?.value);
}

/** The node where `organismId` is, on the person's map, or null. */
export async function nodeOfOrganism(storage: Pick<Storage, 'getMemory'>, ownerGhii: string, organismId: string): Promise<string | null> {
  const map = await readMemberships(storage, ownerGhii);
  for (const [node, entry] of Object.entries(map.nodes)) {
    if (Array.isArray(entry?.organisms) && entry.organisms.some(o => o?.id === organismId)) return node;
  }
  return null;
}

/** The nodes on the person's map. */
export async function memberNodes(storage: Pick<Storage, 'getMemory'>, ownerGhii: string): Promise<string[]> {
  return Object.keys((await readMemberships(storage, ownerGhii)).nodes);
}

/** A clean list from what a node sent: at most MAX_ORGANISMS_PER_NODE, each with bounded strings. */
export function cleanOrganisms(raw: unknown): MemberOrganism[] {
  if (!Array.isArray(raw)) return [];
  const out: MemberOrganism[] = [];
  for (const o of raw.slice(0, MAX_ORGANISMS_PER_NODE)) {
    if (!o || typeof o !== 'object') continue;
    const { id, name, role } = o as Record<string, unknown>;
    if (typeof id !== 'string' || !id || id.length > 128) continue;
    out.push({ id, name: typeof name === 'string' ? name.slice(0, 200) : '', role: typeof role === 'string' ? role.slice(0, 20) : 'member' });
  }
  return out;
}

/**
 * Write what `node` said about the person's memberships there. An empty list keeps the node on the
 * map: the person has a member account there, which aimeat_discover asks (decision V6).
 */
export async function recordMemberships(storage: Storage, ownerGhii: string, node: string, organisms: MemberOrganism[]): Promise<void> {
  await updateRecord(storage, ownerGhii, MEMBERSHIPS_KEY, parseMap, cur => {
    const before = Object.hasOwn(cur.nodes, node) ? cur.nodes[node]?.organisms : undefined;
    if (before && JSON.stringify(before) === JSON.stringify(organisms)) return UNCHANGED;
    return { nodes: { ...cur.nodes, [node]: { organisms, updated_at: new Date().toISOString() } } };
  }, { tag: 'federation' });
}

/** Take `node` off the person's map: it said the person has no member account there any more. */
export async function forgetMemberNode(storage: Storage, ownerGhii: string, node: string): Promise<void> {
  await updateRecord(storage, ownerGhii, MEMBERSHIPS_KEY, parseMap, cur => {
    // An own entry only: a node named "constructor" read a property every object has (secaudit portion 28, C6).
    if (!Object.hasOwn(cur.nodes, node)) return UNCHANGED;
    const nodes = { ...cur.nodes };
    delete nodes[node];
    return { nodes };
  }, { tag: 'federation' });
}

/** The account name in `nameOrGhii`: a membership row holds the bare name, a sign-in the GHII of this node. */
function accountNameOf(nameOrGhii: string): string {
  return localAccountName(nameOrGhii);
}

/** The organisms the account `account` (its name here) is an active member of, as the list a notice carries. */
export async function memberOrganisms(storage: Storage, account: string): Promise<MemberOrganism[]> {
  const rows = (await storage.listMembershipsByGhii(accountNameOf(account))).filter(m => m.status === 'active');
  if (!rows.length) return [];
  const names = await storage.organismNames(rows.map(r => r.organismId));
  return rows.slice(0, MAX_ORGANISMS_PER_NODE).map(r => ({ id: r.organismId, name: names[r.organismId] ?? '', role: r.role }));
}

/** The hash a notice's signature covers: the list as JSON. */
export function organismsHash(organisms: unknown): string {
  return createHash('sha256').update(JSON.stringify(organisms ?? [])).digest('hex');
}

// ── The home node: taking a notice ────────────────────────────────────────────────────────────────

type Refusal = { ok: false; status: number; code: string; message: string };

/** A peer's word about one of this node's people: their organisms there. */
export interface MembershipNotice { ghii: string; node: string; organisms: MemberOrganism[] }

/**
 * A notice an active peer signed about a person of THIS node, or the refusal. The peer speaks only
 * for the organisms it holds, so all it can change is its own entry on the person's map.
 */
export async function membershipNoticeRefusal(
  config: Pick<AimeatConfig, 'nodeId'>, peers: ReadonlyMap<string, PeerInfo> | undefined,
  headers: Record<string, string | string[] | undefined>, body: { ghii?: unknown; organisms?: unknown },
): Promise<{ ok: true; notice: MembershipNotice } | Refusal> {
  const ghii = typeof body.ghii === 'string' ? body.ghii.trim().toLowerCase() : '';
  if (!ghii || !ghii.endsWith(`@${config.nodeId}`)) {
    return { ok: false, status: 400, code: 'NOT_OUR_PERSON', message: `A membership notice names a person of ${config.nodeId}: <account>@${config.nodeId}.` };
  }
  const checked = await checkNodeRequest(headers, {
    thisNodeId: config.nodeId,
    fields: { ghii, organisms_hash: organismsHash(body.organisms) },
    keyOf: (source) => {
      const peer = peers?.get(source);
      if (!peer || peer.status !== 'active' || !peer.publicKey) return { ok: false, status: 403, code: 'NOT_A_PEER', message: 'Only an active peer of this node sends a membership notice.' };
      return { publicKey: peer.publicKey, pqPublicKey: peer.pqPublicKey ?? null, pqPinnedAt: peer.pqPinnedAt ?? null };
    },
    missingMessage: 'A membership notice is signed by the node it comes from (x-source-node, x-timestamp, x-audience, x-nonce, x-signature).',
    badSignatureMessage: 'The membership notice is not signed with the key this node holds for that peer, or its list changed on the way.',
  });
  if (!checked.ok) return checked;
  return { ok: true, notice: { ghii, node: checked.nodeId, organisms: cleanOrganisms(body.organisms) } };
}

// ── The node with the member account: telling the home node ───────────────────────────────────────

interface NoticeDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs' | 'federationMemberAccounts'>; peers: ReadonlyMap<string, PeerInfo> }

/** Each node's storage, config and peers, by its storage object (the hook is handed the storage). */
const byStorage = new WeakMap<object, NoticeDeps>();
// process-local: a change made in a second process is sent from that process; two processes may each send the list once.
const pending = new Map<string, ReturnType<typeof setTimeout>>();
/** A burst of changes (an import, a member added to several organisms) is sent once. */
const NOTICE_DELAY_MS = 1500;

/** The filed deps of the node whose storage this is (a member's sign-in sends its list through them). */
export function noticeDepsOf(storage: object): NoticeDeps | undefined {
  return byStorage.get(storage);
}

/** File a node, so its membership changes reach the home nodes of its member accounts. */
export function registerMembershipNotices(deps: NoticeDeps): void {
  byStorage.set(deps.storage, deps);
  setMembershipChangeHook((storage, ghii) => {
    const d = byStorage.get(storage);
    // A node that holds no member accounts has nobody to tell.
    if (!d || d.config.federationMemberAccounts !== true) return;
    const key = `${d.config.nodeId}\u0000${ghii}`;
    const earlier = pending.get(key);
    if (earlier) clearTimeout(earlier);
    const timer = setTimeout(() => {
      pending.delete(key);
      void sendMembershipNotice(d, ghii);
    }, NOTICE_DELAY_MS);
    timer.unref?.();
    pending.set(key, timer);
  });
}

/**
 * Send the home node of the member account `member` (its name here, or its GHII) its list. Nothing
 * for any other account. Never throws.
 */
export async function sendMembershipNotice(deps: NoticeDeps, member: string): Promise<void> {
  try {
    const name = accountNameOf(member);
    const owner = await deps.storage.getOwner(name);
    // A member account names its manager; every other account is passed by before anything else is read.
    const home = owner?.managedBy?.startsWith('federation:') ? owner.managedBy.slice('federation:'.length) : null;
    const peer = home ? deps.peers.get(home) : undefined;
    if (!peer || peer.status !== 'active' || owner?.disabledAt) return;
    const record = await deps.storage.getGHII(`${name}@${deps.config.nodeId}`);
    const homeGhii = record?.externalIdentities?.[FEDERATION_PROVIDER];
    if (typeof homeGhii !== 'string') return;
    const organisms = await memberOrganisms(deps.storage, name);
    const body = { ghii: homeGhii, organisms };
    const headers = await signNodeRequest(deps.storage, deps.config, peer.nodeId, { ghii: homeGhii, organisms_hash: organismsHash(organisms) });
    const answer = await peerFetch(`${peer.url.replace(/\/+$/, '')}/v1/federation/membership-notice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    }, { timeoutMs: deps.config.federationTimeoutMs });
    if (!answer.ok || answer.status >= 400) {
      logger.warn('The home node did not take a membership notice', { home: peer.nodeId, status: answer.ok ? answer.status : answer.reason });
    }
  } catch (err) {
    logger.warn('A membership notice could not be sent', { member, error: (err as Error).message });
  }
}
