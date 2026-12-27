/**
 * @file services/packages/distribution/distribution-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT groups on a package repository: what their owner does with them (design
 *   doc-mx8wp3bjj2mt, approved 4.12.2026). A group is a named list of AIMEATs (nodes, each by node id
 *   and key) that private packages are distributed to. The REST routes (routes/package-distribution.ts)
 *   and the MCP tool aimeat_package_distribution call these functions; nothing else changes a group a
 *   person made. A sale, a claim and the older grant API write one-member groups (giveToSingleNode).
 *
 *   WHO. A group's owner is the account that made it; an operator changes any group. A package goes to
 *   a group only when the caller may decide who it is served to: its author, or an operator (the rule
 *   grants have, package-entitlements.ts mayManage). A package's author may stop it for any group.
 *   Anyone else gets the answer of a group that does not exist, before anything is written.
 *
 *   NOTHING IS READ FROM A MEMBER. Adding an AIMEAT reads its public node card once, through the peer
 *   registration every package path uses (package-peer-register.ts linkPackagePeer), when an address
 *   and a key are given. Everything else the owner sees is what this repository did: the version it
 *   last served each member (`last_pulled`), never what the member has installed.
 *
 *   WHAT A CHANGE DOES TO THE GRANTS. distribution-grants.ts applyGrant, per (package, node) pair the
 *   change reaches; a change that takes something away writes the grants first, with the group left
 *   out, and changes the group after (its file header says why).
 * @structure DistributionCaller · GroupDeps · MAX_MEMBERS · MAX_GROUPS · listGroups() · getGroup() · createGroup() ·
 *   renameGroup() · deleteGroup() · addMember() · removeMember() · distributePackage() · stopPackage() ·
 *   SINGLE_NODE_TRIES · giveToSingleNode()
 * @usage const out = await addMember(deps, { owner: 'alice', isOperator: false }, groupId, { node_id: 'aimeat-bob-001' });
 * @version-history
 *   2026-12-25 — A package the caller has no relation to answers as a missing one (package-read.ts
 *     knowsPackage), and so does another account's AIMEAT group (consumer accounts phase 1, row 7).
 *   2026-12-25 — A group is stored only while the account it belongs to stands, and a one-member group
 *     only while the accounts of the grant stand, 410 ACCOUNT_GONE (services/account/late-write.ts;
 *     security review portion 60).
 *   2026-12-25 — giveToSingleNode writes a package into a one-member group and makes the group again when
 *     it was deleted at that moment (in place of singleNodeGroup); removeMember deletes a one-member group
 *     only while it has no member; an add to a deleted group is refused 404 (security review portion 60,
 *     F-e980852a78).
 *   2026-12-17 — createGroup and addMember count again after the write and take a row past the limit
 *     back, so parallel requests cannot pass MAX_GROUPS or MAX_MEMBERS (security review portion 28, F-2fa199a40a).
 *   2026-12-17 — addMember takes a node that is not a peer yet only under the node's own id rule
 *     (utils/gaii.ts validateNodeId); a known peer keeps its id (secaudit portion 28, coherence C4).
 *   v1.0.0 — 2026-12-04 — Initial (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 */
import { randomBytes } from 'node:crypto';
import { validateNodeId } from '../../../utils/gaii.js';
import type { Storage, DistributionGroupRow, DistributionOwnerKind, DistributionPackageRow } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import type { AimeatConfig } from '../../../config.js';
import { accountsNow, type AccountsNow } from '../../account/late-write.js';
import type { PackageEntitlement } from '../sale/package-entitlements.js';
import { readGrants } from '../../package-grants/package-grant-shards.js';
import { linkPackagePeer } from '../peer/package-peer-register.js';
import { applyGrant, pairsOfGroup } from './distribution-grants.js';
import { knowsPackage } from '../compose/package-read.js';

export interface DistributionCaller { owner: string; isOperator: boolean }

export interface GroupDeps {
  storage: Storage;
  peers: Map<string, PeerInfo>;
  timeoutMs?: number;
  thisNodeId?: string;
  peerCap?: number;
  repository?: boolean;
  securityProfile?: AimeatConfig['securityProfile'];
}

type Refusal = { ok: false; status: number; code: string; message: string };
type Result<T> = { ok: true; data: T } | Refusal;

/** The most AIMEATs one group holds. */
export const MAX_MEMBERS = 5000;
/** The most groups one account makes. */
export const MAX_GROUPS = 1000;

const NODE_RE = /^[a-z0-9][a-z0-9.-]{2,127}$/i;
const ISO = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);

const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

function cleanName(raw: unknown): string | Refusal {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 120) return refuse(400, 'INVALID_INPUT', 'name is the group\'s name, 1 to 120 characters.');
  return name;
}

/** Whether the caller changes this group: its owner account, or an operator. */
function owns(caller: DistributionCaller, g: DistributionGroupRow): boolean {
  return caller.isOperator || (g.ownerKind === 'account' && g.ownerRef === caller.owner);
}

/** No such group, or it was deleted while this call was changing it. */
const noGroup = (id: string): Refusal => refuse(404, 'NOT_FOUND', `No AIMEAT group ${id}.`);

async function ownedGroup(storage: Storage, caller: DistributionCaller, id: string): Promise<DistributionGroupRow | Refusal> {
  const g = typeof id === 'string' && id ? await storage.getDistributionGroup(id) : null;
  // Another account's group is a missing one: the group is shown to its owner and an operator only.
  if (!g || !owns(caller, g)) return noGroup(id);
  return g;
}

/** The package's author column, or null when the package does not exist. */
async function authorOf(storage: Storage, packageGroupId: string, caller: DistributionCaller): Promise<{ author: string; visibility: string } | null> {
  const latest = (await storage.listVersions(packageGroupId, 1, 0)).versions[0];
  // A package the caller has no relation to is null too, so it answers as a missing one.
  return latest && await knowsPackage(storage, latest, caller) ? { author: latest.author, visibility: latest.visibility } : null;
}

const isRefusal = (v: unknown): v is Refusal => !!v && typeof v === 'object' && (v as Refusal).ok === false;

/** A group as a list shows it. */
async function summary(storage: Storage, g: DistributionGroupRow) {
  const [members, dists] = await Promise.all([storage.listDistributionMembers(g.id), storage.listDistributionPackages([g.id])]);
  return {
    id: g.id, name: g.name, owner_kind: g.ownerKind, owner: g.ownerRef, single_node: g.singleNode,
    members: members.length, packages: dists.map(d => d.packageGroupId), created_at: g.createdAt, updated_at: g.updatedAt,
  };
}

/**
 * The caller's groups. An operator with `all` sees every group; with `package`, the groups a package
 * is distributed to, for its author or an operator.
 */
export async function listGroups(storage: Storage, caller: DistributionCaller, opts: { all?: boolean; package?: string } = {}): Promise<Result<{ groups: Array<Awaited<ReturnType<typeof summary>>> }>> {
  let groups: DistributionGroupRow[];
  if (opts.package) {
    const pkg = await authorOf(storage, opts.package, caller);
    if (!pkg) return refuse(404, 'NOT_FOUND', `Package not found: ${opts.package}`);
    if (pkg.author !== caller.owner && !caller.isOperator) return refuse(403, 'FORBIDDEN', 'Only the package\'s author or an operator sees which groups it is distributed to.');
    const dists = await storage.listDistributionPackagesOfPackage(opts.package, { limit: 5000 });
    groups = await storage.getDistributionGroups(dists.map(d => d.groupId));
    groups.sort((a, b) => a.name.localeCompare(b.name));
  } else if (opts.all && caller.isOperator) {
    groups = await storage.listDistributionGroups({ limit: 5000 });
  } else {
    groups = await storage.listDistributionGroups({ ownerKind: 'account', ownerRef: caller.owner, limit: 5000 });
  }
  return { ok: true, data: { groups: await Promise.all(groups.map(g => summary(storage, g))) } };
}

/**
 * One group with its AIMEATs and packages. Per AIMEAT and package: the version this repository last
 * served it, when, and the end of updates of its grant. Nothing here is read from the member.
 */
export async function getGroup(storage: Storage, caller: DistributionCaller, id: string) {
  const g = await ownedGroup(storage, caller, id);
  if (isRefusal(g)) return g;
  const [members, dists] = await Promise.all([storage.listDistributionMembers(g.id), storage.listDistributionPackages([g.id])]);
  const served = await storage.listPackageServed(members.map(m => m.nodeId));
  const grantsOf = new Map<string, PackageEntitlement[]>();
  for (const d of dists) grantsOf.set(d.packageGroupId, await readGrants<PackageEntitlement>(storage, d.packageGroupId));
  const names = new Map<string, string>();
  for (const d of dists) names.set(d.packageGroupId, (await storage.listVersions(d.packageGroupId, 1, 0)).versions[0]?.name ?? d.packageGroupId);
  return {
    ok: true as const,
    data: {
      group: { id: g.id, name: g.name, owner_kind: g.ownerKind, owner: g.ownerRef, single_node: g.singleNode, created_at: g.createdAt, updated_at: g.updatedAt },
      packages: dists.map(d => ({
        package_group_id: d.packageGroupId, name: names.get(d.packageGroupId), updates_until: d.updatesUntil, channel: d.channel, since: d.since,
      })),
      members: members.map(m => ({
        node_id: m.nodeId, node_url: m.nodeUrl, has_key: !!m.nodeKey, added_at: m.addedAt,
        packages: dists.map(d => {
          const s = served.find(x => x.nodeId === m.nodeId && x.packageGroupId === d.packageGroupId);
          const grant = grantsOf.get(d.packageGroupId)?.find(x => x.nodeId === m.nodeId);
          return {
            package_group_id: d.packageGroupId,
            last_pulled_version: s?.version ?? null, last_pulled_at: s?.servedAt ?? null,
            // The end of updates the AIMEAT has, from all its groups together.
            updates_until: grant ? grant.updatesUntil : null, key_bound: !!grant?.nodeKey,
          };
        }),
      })),
    },
  };
}

function newId(): string {
  return `dg-${randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, 'x')}`;
}

export async function createGroup(storage: Storage, caller: DistributionCaller, input: { name: unknown }): Promise<Result<{ group: Awaited<ReturnType<typeof summary>> }>> {
  const name = cleanName(input.name);
  if (isRefusal(name)) return name;
  const accounts = await accountsNow(storage, caller.owner);
  const mine = await storage.listDistributionGroups({ ownerKind: 'account', ownerRef: caller.owner, limit: MAX_GROUPS + 1 });
  if (mine.length >= MAX_GROUPS) return refuse(409, 'TOO_MANY_GROUPS', `An account has at most ${MAX_GROUPS} AIMEAT groups. Delete one first.`);
  const now = new Date().toISOString();
  const row: DistributionGroupRow = { id: newId(), name, ownerKind: 'account', ownerRef: caller.owner, singleNode: null, createdAt: now, updatedAt: now, createdBy: caller.owner };
  await accounts.write(() => storage.insertDistributionGroup(row));
  // Counted again after the insert: two creates that both counted one below the limit both wrote, so
  // the one that finds the account past it takes its own row back (F-2fa199a40a).
  const after = await storage.listDistributionGroups({ ownerKind: 'account', ownerRef: caller.owner, limit: MAX_GROUPS + 1 });
  if (after.length > MAX_GROUPS) {
    await storage.deleteDistributionGroup(row.id);
    return refuse(409, 'TOO_MANY_GROUPS', `An account has at most ${MAX_GROUPS} AIMEAT groups. Delete one first.`);
  }
  return { ok: true, data: { group: await summary(storage, row) } };
}

export async function renameGroup(storage: Storage, caller: DistributionCaller, id: string, input: { name: unknown }): Promise<Result<{ group: Awaited<ReturnType<typeof summary>> }>> {
  const name = cleanName(input.name);
  if (isRefusal(name)) return name;
  const g = await ownedGroup(storage, caller, id);
  if (isRefusal(g)) return g;
  const now = new Date().toISOString();
  await storage.updateDistributionGroup(g.id, { name, updatedAt: now });
  return { ok: true, data: { group: await summary(storage, { ...g, name, updatedAt: now }) } };
}

/** Delete a group. Each AIMEAT keeps what its other groups give; what only this group gave ends now. */
export async function deleteGroup(storage: Storage, caller: DistributionCaller, id: string): Promise<Result<{ deleted: true; ended: number }>> {
  const g = await ownedGroup(storage, caller, id);
  if (isRefusal(g)) return g;
  const pairs = await pairsOfGroup(storage, g.id);
  let ended = 0;
  // The grants first, computed without this group, then the group (distribution-grants.ts, order of writes).
  for (const p of pairs) {
    const after = await applyGrant(storage, p.packageGroupId, p.nodeId, { mode: 'end', actor: caller.owner, exclude: [{ groupId: g.id }] });
    if (after && after.updatesUntil && Date.parse(after.updatesUntil) <= Date.now()) ended++;
  }
  await storage.deleteDistributionGroup(g.id);
  for (const p of pairs) await applyGrant(storage, p.packageGroupId, p.nodeId, { mode: 'end', actor: caller.owner });
  return { ok: true, data: { deleted: true, ended } };
}

/**
 * Add an AIMEAT. With `url` and `public_key`, it is registered under that key after its own card
 * answered with the same id and key (on a node in the repository role); without them, it must be a
 * peer already, and it is added under the peer's key. It gets the group's packages at once.
 */
export async function addMember(
  deps: GroupDeps, caller: DistributionCaller, id: string, input: { node_id?: unknown; url?: unknown; public_key?: unknown },
): Promise<Result<{ node_id: string; registered: boolean; pending: boolean; packages: number }>> {
  const { storage, peers } = deps;
  const nodeId = typeof input.node_id === 'string' ? input.node_id.trim() : '';
  // A node new here takes the node's own id rule (utils/gaii.ts); a peer already known keeps its id (secaudit portion 28, C4).
  if (!NODE_RE.test(nodeId) || (validateNodeId(nodeId) !== null && !peers.get(nodeId))) return refuse(400, 'INVALID_INPUT', 'node_id is an AIMEAT\'s node id, such as "aimeat-customer-001".');
  if (deps.thisNodeId && nodeId.toLowerCase() === deps.thisNodeId.toLowerCase()) {
    return refuse(400, 'INVALID_INPUT', 'node_id names this AIMEAT itself, which needs no distribution.');
  }
  const url = typeof input.url === 'string' && input.url.trim() ? input.url.trim() : undefined;
  const publicKey = typeof input.public_key === 'string' && input.public_key.trim() ? input.public_key.trim() : undefined;
  if (!!url !== !!publicKey) return refuse(400, 'INVALID_INPUT', 'url and public_key come together: the AIMEAT\'s address and the public key its /.well-known/aimeat publishes. Leave both out for an AIMEAT that is a peer already.');
  const g = await ownedGroup(storage, caller, id);
  if (isRefusal(g)) return g;
  const members = await storage.listDistributionMembers(g.id);
  const already = members.find(m => m.nodeId === nodeId);
  if (!already && members.length >= MAX_MEMBERS) return refuse(409, 'GROUP_FULL', `An AIMEAT group holds at most ${MAX_MEMBERS} AIMEATs.`);

  let key: string;
  let registered = false;
  let pending = false;
  if (url && publicKey) {
    if (deps.repository !== true) {
      return refuse(409, 'NOT_A_REPOSITORY', 'This node does not run the package repository role (federation.package_repository), so it cannot register a new AIMEAT. Add an AIMEAT that is a peer already, or ask the operator.');
    }
    const link = await linkPackagePeer(
      { storage, peers, timeoutMs: deps.timeoutMs ?? 10_000, thisNodeId: deps.thisNodeId, cap: deps.peerCap, securityProfile: deps.securityProfile },
      nodeId, { url, public_key: publicKey }, { source: 'package-grant', by: caller.owner }, { pendingWhenUnreachable: true },
    );
    if (!link.ok) return link;
    key = publicKey;
    registered = link.registered;
    pending = link.pending;
  } else {
    const peerKey = peers.get(nodeId)?.publicKey;
    if (!peerKey) {
      return refuse(400, 'NODE_KEY_REQUIRED', `${nodeId} is not a peer of this node, so it has no key to be added under. Send url and public_key: the AIMEAT's address and the public key its /.well-known/aimeat publishes. Nothing was added.`);
    }
    key = peerKey;
  }

  const now = new Date().toISOString();
  if (!(await storage.putDistributionMember({ groupId: g.id, nodeId, nodeKey: key, nodeUrl: url ?? already?.nodeUrl ?? null, addedAt: already?.addedAt ?? now, addedBy: already?.addedBy ?? caller.owner }))) return noGroup(g.id);
  // Counted again after the write, before the member gets anything: two adds that both counted one
  // below the limit both wrote, so a new member that finds the group past it is taken back (F-2fa199a40a).
  if (!already && (await storage.listDistributionMembers(g.id)).length > MAX_MEMBERS) {
    await storage.deleteDistributionMember(g.id, nodeId);
    return refuse(409, 'GROUP_FULL', `An AIMEAT group holds at most ${MAX_MEMBERS} AIMEATs.`);
  }
  if (g.singleNode && g.singleNode !== nodeId) await storage.updateDistributionGroup(g.id, { singleNode: null, updatedAt: now });
  else await storage.updateDistributionGroup(g.id, { updatedAt: now });
  const dists = await storage.listDistributionPackages([g.id]);
  for (const d of dists) {
    await applyGrant(storage, d.packageGroupId, nodeId, {
      mode: 'end', actor: caller.owner, ...(publicKey ? { explicitKey: publicKey, explicitVia: 'grant' as const } : {}),
    });
  }
  return { ok: true, data: { node_id: nodeId, registered, pending, packages: dists.length } };
}

/** Remove an AIMEAT. Its installs stay; what only this group gave it gets no updates from now on. */
export async function removeMember(storage: Storage, caller: DistributionCaller, id: string, nodeId: string): Promise<Result<{ removed: true }>> {
  const g = await ownedGroup(storage, caller, id);
  if (isRefusal(g)) return g;
  const members = await storage.listDistributionMembers(g.id);
  if (!members.some(m => m.nodeId === nodeId)) return refuse(404, 'NOT_FOUND', `${nodeId} is not in this AIMEAT group.`);
  const dists = await storage.listDistributionPackages([g.id]);
  for (const d of dists) await applyGrant(storage, d.packageGroupId, nodeId, { mode: 'end', actor: caller.owner, exclude: [{ groupId: g.id, nodeId }] });
  await storage.deleteDistributionMember(g.id, nodeId);
  for (const d of dists) await applyGrant(storage, d.packageGroupId, nodeId, { mode: 'end', actor: caller.owner });
  // A one-member group made for one AIMEAT has nothing left to say, unless another was added meanwhile.
  const dropped = g.singleNode === nodeId && members.length === 1 && await storage.deleteDistributionGroupIfEmpty(g.id, 'members');
  if (!dropped) await storage.updateDistributionGroup(g.id, { updatedAt: new Date().toISOString() });
  return { ok: true, data: { removed: true } };
}

/** Parse an end of updates: null runs on, undefined keeps what there was. */
function parseEnd(raw: unknown): { ok: true; value: string | null | undefined } | Refusal {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null || raw === '') return { ok: true, value: null };
  const t = ISO(raw);
  if (!Number.isFinite(t)) return refuse(400, 'INVALID_INPUT', 'updates_until is an ISO date-time, or null for updates that continue.');
  return { ok: true, value: new Date(t).toISOString() };
}

/** Distribute a package to a group, or change its end of updates or channel there. */
export async function distributePackage(
  storage: Storage, caller: DistributionCaller, id: string, input: { package_group_id?: unknown; updates_until?: unknown; channel?: unknown },
): Promise<Result<{ package_group_id: string; updates_until: string | null; channel: 'stable' | 'beta'; members: number }>> {
  const packageGroupId = typeof input.package_group_id === 'string' ? input.package_group_id.trim() : '';
  if (!packageGroupId.includes('::')) return refuse(400, 'INVALID_INPUT', 'package_group_id is a package group id such as "notes::alice".');
  if (input.channel !== undefined && input.channel !== 'stable' && input.channel !== 'beta') return refuse(400, 'INVALID_INPUT', 'channel is "stable" or "beta".');
  const end = parseEnd(input.updates_until);
  if (isRefusal(end)) return end;
  const g = await ownedGroup(storage, caller, id);
  if (isRefusal(g)) return g;
  const pkg = await authorOf(storage, packageGroupId, caller);
  if (!pkg) return refuse(404, 'NOT_FOUND', `Package not found: ${packageGroupId}`);
  if (pkg.author !== caller.owner && !caller.isOperator) {
    return refuse(403, 'FORBIDDEN', 'Only the package\'s author or an operator distributes it.');
  }
  if (pkg.visibility === 'public') {
    return refuse(409, 'PACKAGE_PUBLIC', `${packageGroupId} is public: every AIMEAT may install it already. Distribution is for a private package.`);
  }
  const prev = (await storage.listDistributionPackages([g.id])).find(d => d.packageGroupId === packageGroupId);
  const now = new Date().toISOString();
  const updatesUntil = end.value === undefined ? (prev ? prev.updatesUntil : null) : end.value;
  const channel = (input.channel as 'stable' | 'beta' | undefined) ?? prev?.channel ?? 'stable';
  const members = await storage.listDistributionMembers(g.id);
  // The row, then the grants. A stop between the two leaves an end the grants do not have yet;
  // the reconcile at start and in the daily job writes them (distribution-grants.ts).
  if (!(await storage.putDistributionPackage({ groupId: g.id, packageGroupId, updatesUntil, channel, terms: prev?.terms ?? null, since: prev?.since ?? now, updatedAt: now }))) return noGroup(g.id);
  for (const m of members) await applyGrant(storage, packageGroupId, m.nodeId, { mode: 'end', actor: caller.owner });
  await storage.updateDistributionGroup(g.id, { updatedAt: now });
  return { ok: true, data: { package_group_id: packageGroupId, updates_until: updatesUntil, channel, members: members.length } };
}

/** Stop a package for a group: the group's owner, an operator, or the package's author. */
export async function stopPackage(storage: Storage, caller: DistributionCaller, id: string, packageGroupId: string): Promise<Result<{ stopped: true }>> {
  const g = typeof id === 'string' && id ? await storage.getDistributionGroup(id) : null;
  const pkg = await authorOf(storage, packageGroupId, caller);
  const dist = g ? (await storage.listDistributionPackages([g.id])).find(d => d.packageGroupId === packageGroupId) : undefined;
  // The author of a package the group receives may stop it; anyone else but the owner and an operator
  // meets the group as a missing one.
  if (!g || (!owns(caller, g) && !(dist && pkg?.author === caller.owner))) return noGroup(id);
  if (!dist) return refuse(404, 'NOT_FOUND', `${packageGroupId} is not distributed to this AIMEAT group.`);
  const members = await storage.listDistributionMembers(g.id);
  for (const m of members) await applyGrant(storage, packageGroupId, m.nodeId, { mode: 'end', actor: caller.owner, exclude: [{ groupId: g.id, packageGroupId }] });
  await storage.deleteDistributionPackage(g.id, packageGroupId);
  for (const m of members) await applyGrant(storage, packageGroupId, m.nodeId, { mode: 'end', actor: caller.owner });
  await storage.updateDistributionGroup(g.id, { updatedAt: new Date().toISOString() });
  return { ok: true, data: { stopped: true } };
}

/**
 * `accounts`: the accounts the grant is for, read before the caller waited on another node. Absent, the
 * group's owner is read here; a name nobody has (`operator` on a grant that is migrated) is written as before.
 */
interface SingleNodeMember { nodeKey: string | null; nodeUrl: string | null; actor: string; now: string; accounts?: AccountsNow }

/** How many times a package is put into a one-member group that is deleted at the same moment. */
export const SINGLE_NODE_TRIES = 5;

/**
 * Write one package into the one-member group an owner has for one AIMEAT, made when it does not
 * exist: what a sale, a claim, the older grant API and the migration of a grant write into. `dist`
 * makes the row from the one the group had for the package. A group that is deleted between being
 * found and being written to is found or made again (security review portion 60, F-e980852a78).
 */
export async function giveToSingleNode(
  storage: Storage, owner: { kind: DistributionOwnerKind; ref: string }, nodeId: string, member: SingleNodeMember,
  packageGroupId: string, dist: (had: DistributionPackageRow | undefined) => Omit<DistributionPackageRow, 'groupId' | 'packageGroupId'>,
): Promise<{ group: DistributionGroupRow; had: DistributionPackageRow | undefined }> {
  const accounts = member.accounts ?? await accountsNow(storage, null, owner.kind === 'account' ? [owner.ref] : []);
  for (let i = 0; i < SINGLE_NODE_TRIES; i++) {
    const group = await singleNodeGroup(storage, owner, nodeId, member, accounts);
    if (!group) continue;
    const had = (await storage.listDistributionPackages([group.id])).find(d => d.packageGroupId === packageGroupId);
    if (await storage.putDistributionPackage({ ...dist(had), groupId: group.id, packageGroupId })) return { group, had };
  }
  throw new Error(`The AIMEAT group for ${nodeId} was deleted each time ${packageGroupId} was written to it.`);
}

/** The one-member group, with the member in it. The member gets `nodeKey` when given. Null when the group was deleted meanwhile. */
async function singleNodeGroup(
  storage: Storage, owner: { kind: DistributionOwnerKind; ref: string }, nodeId: string, member: SingleNodeMember, accounts: AccountsNow,
): Promise<DistributionGroupRow | null> {
  const { now } = member;
  let g = await storage.findSingleNodeGroup(owner.kind, owner.ref, nodeId);
  if (!g) {
    const made: DistributionGroupRow = { id: newId(), name: nodeId, ownerKind: owner.kind, ownerRef: owner.ref, singleNode: nodeId, createdAt: now, updatedAt: now, createdBy: member.actor };
    await accounts.write(() => storage.insertDistributionGroup(made));
    g = made;
  }
  const had = (await storage.listDistributionMembers(g.id)).find(m => m.nodeId === nodeId);
  if (!had || (member.nodeKey && had.nodeKey !== member.nodeKey) || (member.nodeUrl && had.nodeUrl !== member.nodeUrl)) {
    const put = await storage.putDistributionMember({
      groupId: g.id, nodeId, nodeKey: member.nodeKey ?? had?.nodeKey ?? null, nodeUrl: member.nodeUrl ?? had?.nodeUrl ?? null,
      addedAt: had?.addedAt ?? now, addedBy: had?.addedBy ?? member.actor,
    });
    if (!put) return null;
  }
  return g;
}
