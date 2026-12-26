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
 * @structure MEMBERSHIPS_KEY · MembershipMap · readMemberships() · nodeOfOrganism() · organismOnlyElsewhere() · memberNodes() ·
 *   recordMemberships() · recordMembershipsWhile() · mergeMovedMemberships() · sameAccount() · forgetMemberNode() · memberOrganisms() · membershipNoticeRefusal() ·
 *   registerMembershipNotices() · sendMembershipNotice() · noticeDepsOf() · tellHomeOf()
 * @usage const node = await nodeOfOrganism(storage, ownerGhii, organismId);
 * @version-history
 *   2026-12-25 — organismOnlyElsewhere, which the MCP organism gate asks (consumer accounts phase 1, row 7).
 *   2026-12-25 — mergeMovedMemberships: the map of a person who moved here is merged by node.
 *   2026-12-24 — recordMembershipsWhile: a late answer writes nothing for an account that is gone or a connection that ended.
 *   2026-12-24 — The home computers that act in an account hear its changes too (home-link/account-access.ts).
 *   2026-12-23 — An organism stays with the node that holds it on the map when a second node names it too; the
 *     second one's word is a claim, and the person is told (security review portion 46).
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
import { notify } from '../../notify.js';
import { FEDERATION_PROVIDER } from '../member-account/lookup.js';
import { homeComputers, liveAccess } from '../../home-link/store.js';
import { isHomePeer } from '../tiers.js';

/** The person's own record on their home node. */
export const MEMBERSHIPS_KEY = 'federation.memberships';

/** The most organisms one node's list carries; a person in more is unusual, and the rest is left out. */
export const MAX_ORGANISMS_PER_NODE = 500;

export interface MemberOrganism { id: string; name: string; role: string }
/** Per node: the organisms it holds, and in `claims` the ones it says it holds while another node on the map does. */
export interface MembershipMap { nodes: Record<string, { organisms: MemberOrganism[]; claims?: MemberOrganism[]; updated_at: string }> }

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

/**
 * Whether the person is in `organismId` on another node and this node holds no organism of that id.
 * Both reads run whatever the first one says, so a hidden organism of this node costs what a missing
 * one costs (services/place/known-to.ts).
 */
export async function organismOnlyElsewhere(storage: Pick<Storage, 'getMemory' | 'getOrganism'>, ownerGhii: string, organismId: string): Promise<boolean> {
  const [here, other] = await Promise.all([storage.getOrganism(organismId), nodeOfOrganism(storage, ownerGhii, organismId)]);
  return !here && !!other;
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

type MapNodes = MembershipMap['nodes'];

/** The first node of `nodes`, other than `not` when given, whose list holds `organismId`, or null: the one nodeOfOrganism finds. */
function holderOf(nodes: MapNodes, organismId: string, not?: string): string | null {
  for (const [id, entry] of Object.entries(nodes)) {
    if (id !== not && Array.isArray(entry?.organisms) && entry.organisms.some(o => o?.id === organismId)) return id;
  }
  return null;
}

/** An organism the node that held it does not name any more goes to a node that claimed it: an honest move. */
function settleClaims(nodes: MapNodes): MapNodes {
  const out: MapNodes = { ...nodes };
  for (const [id, entry] of Object.entries(out)) {
    if (!entry?.claims?.length) continue;
    const free = entry.claims.filter(o => !holderOf(out, o.id, id));
    if (!free.length) continue;
    const { claims, ...rest } = entry;
    const left = claims!.filter(o => !free.includes(o));
    out[id] = { ...rest, organisms: [...entry.organisms, ...free], ...(left.length ? { claims: left } : {}) };
  }
  return out;
}

/**
 * Write what `node` said about the person's memberships there. An empty list keeps the node on the
 * map: the person has a member account there, which aimeat_discover asks (decision V6).
 *
 * An organism another node already holds on the map stays with that node: calls that name the organism go
 * there, and a second node's word alone does not turn them to itself. The second node's word is kept as a
 * claim, which takes effect when the first one does not name the organism any more, and the person is told
 * of a new claim (security review portion 46).
 */
export async function recordMemberships(storage: Storage, ownerGhii: string, node: string, organisms: MemberOrganism[]): Promise<void> {
  let fresh: Array<{ organism: MemberOrganism; holder: string }> = [];
  await updateRecord(storage, ownerGhii, MEMBERSHIPS_KEY, parseMap, cur => {
    fresh = [];
    const before = Object.hasOwn(cur.nodes, node) ? cur.nodes[node] : undefined;
    const own: MemberOrganism[] = [];
    const claims: MemberOrganism[] = [];
    for (const o of organisms) {
      // A map from before claims can list one organism under two nodes; the first one is where calls go, so it holds it.
      const holder = holderOf(cur.nodes, o.id);
      if (!holder || holder === node) { own.push(o); continue; }
      claims.push(o);
      if (!before?.claims?.some(c => c.id === o.id)) fresh.push({ organism: o, holder });
    }
    if (before && JSON.stringify([before.organisms, before.claims ?? []]) === JSON.stringify([own, claims])) return UNCHANGED;
    return { nodes: settleClaims({ ...cur.nodes, [node]: { organisms: own, ...(claims.length ? { claims } : {}), updated_at: new Date().toISOString() } }) };
  }, { tag: 'federation' });
  if (fresh.length) await tellOfClaims(storage, ownerGhii, node, fresh);
}

/** Tell the person that a node says it holds organisms another node holds on their map. One message for all of them. */
async function tellOfClaims(storage: Storage, ownerGhii: string, node: string, fresh: Array<{ organism: MemberOrganism; holder: string }>): Promise<void> {
  const holder = [...new Set(fresh.map(f => f.holder))].join(', ');
  const organism = fresh.slice(0, 3).map(f => f.organism.name || f.organism.id).join(', ') + (fresh.length > 3 ? ` (+${fresh.length - 3})` : '');
  logger.warn('A node claims organisms another node holds on a person\'s membership map; the map stays', { node, holder, organisms: fresh.length });
  try {
    await notify(storage, ownerGhii, {
      type: 'federation_organism_claimed',
      title: `Two servers say they have ${organism}`,
      body: `${node} says it has ${organism}, which you use on ${holder}. Your calls still go to ${holder}. If it has moved, leave it on ${holder}; after that your calls go to ${node}.`,
      i18n: { key: 'federation_organism_claimed', vars: { node, holder, organism } },
    });
  } catch (err) {
    logger.warn('The person could not be told of a claimed organism', { node, error: (err as Error).message });
  }
}

/** Take `node` off the person's map: it said the person has no member account there any more. */
export async function forgetMemberNode(storage: Storage, ownerGhii: string, node: string): Promise<void> {
  await updateRecord(storage, ownerGhii, MEMBERSHIPS_KEY, parseMap, cur => {
    // An own entry only: a node named "constructor" read a property every object has (secaudit portion 28, C6).
    if (!Object.hasOwn(cur.nodes, node)) return UNCHANGED;
    const nodes = { ...cur.nodes };
    delete nodes[node];
    return { nodes: settleClaims(nodes) };
  }, { tag: 'federation' });
}

/**
 * The map the person's old home kept, taken here after a home move (services/identity/internal/move-copy.ts). It is
 * merged by node, because a node may have told this one its list while the copy ran: an entry that is here
 * stays, as the newer word, and the old home's map adds the nodes this one does not name. `thisNode` gets no
 * entry: the person's organisms here are local now. An organism another node holds here goes in as a claim.
 */
export async function mergeMovedMemberships(storage: Storage, ownerGhii: string, moved: unknown, thisNode: string): Promise<void> {
  const from = Object.entries(parseMap(moved).nodes).filter(([node]) => node !== thisNode && /^[a-z0-9][a-z0-9-]*$/.test(node));
  await updateRecord(storage, ownerGhii, MEMBERSHIPS_KEY, parseMap, cur => {
    const nodes: MapNodes = { ...cur.nodes };
    const added = from.filter(([node]) => !Object.hasOwn(nodes, node));
    if (!added.length) return UNCHANGED;
    for (const [node, entry] of added) {
      const all = cleanOrganisms(entry?.organisms);
      const organisms = all.filter(o => !holderOf(nodes, o.id));
      const claims = [...all.filter(o => !organisms.includes(o)), ...cleanOrganisms(entry?.claims)];
      nodes[node] = { organisms, ...(claims.length ? { claims } : {}), updated_at: new Date().toISOString() };
    }
    return { nodes: settleClaims(nodes) };
  }, { tag: 'federation' });
}

/**
 * As recordMemberships, for an answer that was on its way: written only while `holds` answers true. When it
 * ended while the write ran, what was written is taken back, and an account that is gone keeps no map.
 */
export async function recordMembershipsWhile(storage: Storage, ownerGhii: string, node: string, organisms: MemberOrganism[], holds: () => Promise<boolean>): Promise<void> {
  if (!await holds()) return;
  await recordMemberships(storage, ownerGhii, node, organisms);
  if (await holds()) return;
  await forgetMemberNode(storage, ownerGhii, node);
  if (!await storage.getGHII(ownerGhii)) await storage.bulkDeleteMemory([{ ownerGaii: ownerGhii, key: MEMBERSHIPS_KEY }]);
}

/** Is the account `ghii` still the one made at `createdAt`? A later account of a freed name has another time. */
export async function sameAccount(storage: Storage, ghii: string, createdAt: string | undefined): Promise<boolean> {
  const made = (await storage.getGHII(ghii))?.createdAt;
  return !!made && !!createdAt && Date.parse(made) === Date.parse(createdAt);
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

interface NoticeDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs' | 'federationMemberAccounts' | 'homeComputersEnabled' | 'homeComputersAccountAccess'>; peers: ReadonlyMap<string, PeerInfo> }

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

const hasHomeAccounts = (d: NoticeDeps): boolean =>
  d.config.homeComputersEnabled && d.config.homeComputersAccountAccess && [...d.peers.values()].some(isHomePeer);

/** File a node, so its membership changes reach the home nodes of its member accounts. */
export function registerMembershipNotices(deps: NoticeDeps): void {
  byStorage.set(deps.storage, deps);
  setMembershipChangeHook((storage, ghii) => {
    const d = byStorage.get(storage);
    // A node that holds no member accounts, and whose people have no home computers, has nobody to tell.
    if (!d || (d.config.federationMemberAccounts !== true && !hasHomeAccounts(d))) return;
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

/** The nodes that hold a map for the account `name`: the home of a member account, or the home computers that act in it. */
async function mapHoldersOf(deps: NoticeDeps, name: string): Promise<Array<{ peer: PeerInfo; ghii: string }>> {
  const owner = await deps.storage.getOwner(name);
  if (!owner || owner.disabledAt) return [];
  const ghii = `${name}@${deps.config.nodeId}`;
  const out: Array<{ peer: PeerInfo; ghii: string }> = [];
  const add = (node: string, person: unknown): void => {
    const peer = deps.peers.get(node);
    if (peer?.status === 'active' && typeof person === 'string') out.push({ peer, ghii: person });
  };
  // A member account names its manager.
  if (owner.managedBy?.startsWith('federation:')) {
    add(owner.managedBy.slice('federation:'.length), (await deps.storage.getGHII(ghii))?.externalIdentities?.[FEDERATION_PROVIDER]);
  }
  if (hasHomeAccounts(deps)) {
    for (const { value } of await homeComputers(deps.storage).list(ghii)) add(value.node_id, liveAccess(value)?.ghii);
  }
  return out;
}

/** The permission of a home account of `owner` changed or ended (`ended`): its computer hears it, and asks how it stands. */
export function tellHomeOf(storage: Storage, owner: string, ended?: { node: string; ghii: string }): void {
  const deps = byStorage.get(storage);
  if (!deps) return;
  const peer = ended ? deps.peers.get(ended.node) : undefined;
  if (!ended) void sendMembershipNotice(deps, owner);
  else if (peer?.status === 'active') void sendList(deps, peer, ended.ghii, []);
}

/**
 * Send the nodes that hold a map for the account `member` (its name here, or its GHII) its list. Nothing
 * for an account no other node holds one for. Never throws.
 */
export async function sendMembershipNotice(deps: NoticeDeps, member: string): Promise<void> {
  try {
    const name = accountNameOf(member);
    const holders = await mapHoldersOf(deps, name);
    if (!holders.length) return;
    const organisms = await memberOrganisms(deps.storage, name);
    await Promise.all(holders.map(h => sendList(deps, h.peer, h.ghii, organisms)));
  } catch (err) {
    logger.warn('The membership notices of an account could not be sent', { member, error: (err as Error).message });
  }
}

async function sendList(deps: NoticeDeps, peer: PeerInfo, homeGhii: string, organisms: MemberOrganism[]): Promise<void> {
  try {
    const body = { ghii: homeGhii, organisms };
    const headers = await signNodeRequest(deps.storage, deps.config, peer.nodeId, { ghii: homeGhii, organisms_hash: organismsHash(organisms) });
    const answer = await peerFetch(`${peer.url.replace(/\/+$/, '')}/v1/federation/membership-notice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    }, { timeoutMs: deps.config.federationTimeoutMs });
    if (!answer.ok || answer.status >= 400) {
      logger.warn('The home node did not take a membership notice', { home: peer.nodeId, status: answer.ok ? answer.status : answer.reason });
    }
  } catch (err) {
    logger.warn('A membership notice could not be sent', { home: peer.nodeId, error: (err as Error).message });
  }
}
