/**
 * @file services/packages/distribution/distribution-grants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The grant of one AIMEAT to one private package, computed from the AIMEAT groups it is a
 *   member of (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap; design
 *   doc-mx8wp3bjj2mt in the Development workspace, approved 4.12.2026).
 *
 *   THE GROUPS DECIDE, THE GRANT SERVES. The pull (package-entitlements.ts resolveNodeRead), the signed
 *   listing, the bundle rule, the key rotation and the rebind read the per-package grant shards
 *   (package-grant-shards.ts) as before. This file is the one code path that writes a grant: after a
 *   group changes, it computes the grant of each (package, node) pair the change reaches and writes
 *   it. A grant it wrote carries `fromGroups: true`.
 *
 *   THE MERGE. Of the groups that have the node as a member and the package distributed:
 *   - the end of updates is null (they run on) when one group says so, else the latest date;
 *   - the channel is the one of the distribution that gives that end;
 *   - `soldBy` and `terms` come from a group a seller owns (the one with the latest end), so the
 *     customer node still learns where to renew;
 *   - one AIMEAT gets each package once.
 *
 *   THE KEY. A grant keeps the key it is bound to (secaudit2026nov26): the key rotation and the rebind
 *   move it. A new grant takes the key the group operation named, else the member's key. A grant that
 *   is bound to no key stays unbound until a key is named explicitly, as package-grant-keys.ts
 *   grantKeyFor refuses to bind one by the peer table alone.
 *
 *   WHEN NO GROUP GIVES THE PACKAGE ANY MORE. `end` (a removal from a group, a stop, a group deleted):
 *   the grant's end of updates becomes now, or stays at an earlier end. The node keeps every version
 *   made before it, as a bought package whose updates ended (Jouni, 4.12.2026, decision 3). `delete` (the
 *   older revoke endpoint): the grant is removed and nothing is served.
 *
 *   ORDER OF WRITES. A change that takes something away computes the grant without it and writes the
 *   grant FIRST, then changes the group (`exclude`): a stop between the two leaves a group that gives
 *   more than the grant, never a grant that gives more than the groups. reconcileAllGrants() at start
 *   and in the daily job writes every pair again.
 * @structure MergeRow · Merged · Exclusion · mergeDistributions() · sameGrant() · applyGrant() · computeGrant() ·
 *   pairsOfGroup() · reconcileAllGrants()
 * @usage await applyGrant(storage, packageGroupId, nodeId, { mode: 'end', actor: 'alice' });
 * @version-history
 *   2026-12-17 — applyGrant changes the grant on the version it reads it at (package-grant-shards.ts
 *     updateGrant), the grant computed in the change from what is stored then (grantFrom, moved out of
 *     computeGrant unchanged); a rotation or a rebind between the read and the write was undone
 *     (secaudit portion 28, F-7a8f84936d).
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import type { Storage, DistributionGroupRow, DistributionMemberRow, DistributionPackageRow } from '../../../storage/interface.js';
import type { PackageEntitlement, PackageChannel } from '../sale/package-entitlements.js';
import { readGrants, updateGrant, listAllGrants } from '../../package-grants/package-grant-shards.js';
import { UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';

/** One group that gives a package to a node. */
export interface MergeRow {
  group: DistributionGroupRow;
  member: DistributionMemberRow;
  dist: DistributionPackageRow;
}

export interface Merged {
  updatesUntil: string | null;
  channel: PackageChannel;
  soldBy?: string;
  terms?: PackageEntitlement['terms'];
  memberKey: string | null;
  groupIds: string[];
}

/** Later end first: null (runs on) is later than every date. */
function laterEnd(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return Date.parse(b) - Date.parse(a);
}

/** The order rows win in: the later end first, then a seller's group, then the older distribution. */
function byWin(a: MergeRow, b: MergeRow): number {
  return laterEnd(a.dist.updatesUntil, b.dist.updatesUntil)
    || (a.group.ownerKind === b.group.ownerKind ? 0 : a.group.ownerKind === 'seller' ? -1 : 1)
    || a.dist.since.localeCompare(b.dist.since)
    || a.group.id.localeCompare(b.group.id);
}

function termsOf(v: Record<string, unknown> | null): PackageEntitlement['terms'] | undefined {
  if (!v || typeof v.offerTermsId !== 'string' || typeof v.acceptedAt !== 'string') return undefined;
  return v as unknown as PackageEntitlement['terms'];
}

/** The grant the rows give together, or null when there is none. Pure. */
export function mergeDistributions(rows: MergeRow[]): Merged | null {
  if (!rows.length) return null;
  const sorted = [...rows].sort(byWin);
  const win = sorted[0];
  const seller = sorted.find(r => r.group.ownerKind === 'seller');
  return {
    updatesUntil: win.dist.updatesUntil,
    channel: win.dist.channel,
    ...(seller ? { soldBy: seller.group.ownerRef } : {}),
    ...(seller && termsOf(seller.dist.terms) ? { terms: termsOf(seller.dist.terms) } : {}),
    memberKey: win.member.nodeKey ?? sorted.find(r => r.member.nodeKey)?.member.nodeKey ?? null,
    groupIds: sorted.map(r => r.group.id),
  };
}

/** A group, or one member or one package of it, that a change is about to remove. */
export interface Exclusion { groupId: string; nodeId?: string; packageGroupId?: string }

/** The rows that give `packageGroupId` to `nodeId`, leaving out what `exclude` names. */
async function rowsFor(
  storage: Storage, packageGroupId: string, nodeId: string,
  exclude: Exclusion[] = [],
): Promise<MergeRow[]> {
  const memberships = await storage.listDistributionMembershipsOfNode(nodeId);
  if (!memberships.length) return [];
  const groupIds = memberships.map(m => m.groupId);
  const [groups, dists] = await Promise.all([storage.getDistributionGroups(groupIds), storage.listDistributionPackages(groupIds)]);
  const groupOf = new Map(groups.map(g => [g.id, g]));
  const out: MergeRow[] = [];
  for (const m of memberships) {
    const group = groupOf.get(m.groupId);
    const dist = dists.find(d => d.groupId === m.groupId && d.packageGroupId === packageGroupId);
    if (!group || !dist) continue;
    if (exclude.some(x => x.groupId === m.groupId
      && (x.nodeId === undefined || x.nodeId === nodeId)
      && (x.packageGroupId === undefined || x.packageGroupId === packageGroupId))) continue;
    out.push({ group, member: m, dist });
  }
  return out;
}

const sameTerms = (a: PackageEntitlement['terms'], b: PackageEntitlement['terms']): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Whether two grants serve the same: what the pull and the listing read. */
export function sameGrant(a: PackageEntitlement, b: PackageEntitlement): boolean {
  return a.updatesUntil === b.updatesUntil && (a.channel ?? 'stable') === (b.channel ?? 'stable') && a.nodeKey === b.nodeKey
    && a.soldBy === b.soldBy && sameTerms(a.terms, b.terms) && a.note === b.note && a.fromGroups === b.fromGroups;
}

export interface ApplyOptions {
  /** What happens when no group gives the package any more. */
  mode: 'end' | 'delete';
  /** Who made the change: written as `grantedBy` on a new grant. */
  actor: string;
  /** A key the operation named (a member added with its key): binds the grant to it. */
  explicitKey?: string;
  /** How the explicit key was decided, as package-grant-keys.ts names it. */
  explicitVia?: PackageEntitlement['keyBoundVia'];
  /** A note the older grant API carries. */
  note?: string;
  /** Leave these groups (or a member, or a package of one) out: they are about to be removed. */
  exclude?: Exclusion[];
  now?: string;
}

/**
 * Compute and write the grant of `nodeId` to `packageGroupId` from the groups. Returns the grant as
 * written (null when there is none and none was written).
 */
export async function applyGrant(storage: Storage, packageGroupId: string, nodeId: string, opts: ApplyOptions): Promise<PackageEntitlement | null> {
  const now = opts.now ?? new Date().toISOString();
  const merged = mergeDistributions(await rowsFor(storage, packageGroupId, nodeId, opts.exclude));
  // The grant is changed on the version it is read at (package-grant-shards.ts updateGrant): computed
  // from a copy read before, it put back a key that a rotation or a rebind wrote meanwhile
  // (secaudit portion 28, F-7a8f84936d).
  const out = await updateGrant<PackageEntitlement>(storage, packageGroupId, nodeId, prev => {
    const next = grantFrom(nodeId, prev, merged, opts, now);
    if (next === undefined) return UNCHANGED;
    if (next === null) return prev ? null : UNCHANGED;
    return prev && sameGrant(prev, next) ? UNCHANGED : next;
  });
  return out.grant ?? null;
}

/**
 * The grant the groups give, without writing it. `next` is the grant to write, null to remove the
 * grant, undefined when there is nothing to write (no grant and no group).
 */
export async function computeGrant(
  storage: Storage, packageGroupId: string, nodeId: string, opts: ApplyOptions,
): Promise<{ prev: PackageEntitlement | undefined; next: PackageEntitlement | null | undefined }> {
  const now = opts.now ?? new Date().toISOString();
  const prev = (await readGrants<PackageEntitlement>(storage, packageGroupId)).find(g => g.nodeId === nodeId);
  const merged = mergeDistributions(await rowsFor(storage, packageGroupId, nodeId, opts.exclude));
  return { prev, next: grantFrom(nodeId, prev, merged, opts, now) };
}

/** The grant `merged` gives a node whose grant is `prev`: the part of computeGrant that reads nothing. */
function grantFrom(
  nodeId: string, prev: PackageEntitlement | undefined, merged: ReturnType<typeof mergeDistributions>, opts: ApplyOptions, now: string,
): PackageEntitlement | null | undefined {
  if (!merged) {
    if (!prev) return undefined;
    if (opts.mode === 'delete') return null;
    // No group gives it any more: the updates end now, or at the earlier end the grant had.
    const end = prev.updatesUntil && Date.parse(prev.updatesUntil) < Date.parse(now) ? prev.updatesUntil : now;
    return { ...prev, updatesUntil: end, fromGroups: true, updatedAt: now };
  }
  // The key: the one named now, else the one the grant holds, else (a new grant) the member's.
  const nodeKey = opts.explicitKey ?? (prev ? prev.nodeKey : merged.memberKey ?? undefined);
  const keyChanged = nodeKey !== prev?.nodeKey;
  const note = opts.note ?? prev?.note;
  const next: PackageEntitlement = {
    nodeId,
    updatesUntil: merged.updatesUntil,
    channel: merged.channel,
    ...(note ? { note } : {}),
    ...(merged.soldBy ? { soldBy: merged.soldBy } : {}),
    ...(merged.terms ? { terms: merged.terms } : {}),
    ...(nodeKey ? {
      nodeKey,
      keyBoundAt: keyChanged || !prev?.keyBoundAt ? now : prev.keyBoundAt,
      keyBoundVia: keyChanged || !prev?.keyBoundVia ? (opts.explicitKey ? (opts.explicitVia ?? 'grant') : prev ? (prev.keyBoundVia ?? 'grant') : 'grant') : prev.keyBoundVia,
    } : {}),
    grantedAt: prev?.grantedAt ?? now,
    grantedBy: prev?.grantedBy ?? opts.actor,
    updatedAt: now,
    fromGroups: true,
  };
  return next;
}

/** Every (package, node) pair a group gives. */
export async function pairsOfGroup(storage: Storage, groupId: string): Promise<Array<{ packageGroupId: string; nodeId: string }>> {
  const [members, dists] = await Promise.all([storage.listDistributionMembers(groupId), storage.listDistributionPackages([groupId])]);
  return dists.flatMap(d => members.map(m => ({ packageGroupId: d.packageGroupId, nodeId: m.nodeId })));
}

/**
 * Write every grant again from the groups: every pair a group gives, and every grant written from
 * groups that no group gives any more (it ends). What a stop between a grant write and a group write
 * left behind is set right here. Grants not written from groups are not touched.
 */
export async function reconcileAllGrants(storage: Storage, opts: { now?: string } = {}): Promise<{ pairs: number; changed: number }> {
  const seen = new Set<string>();
  const pairs: Array<{ packageGroupId: string; nodeId: string }> = [];
  const add = (packageGroupId: string, nodeId: string) => {
    const k = `${packageGroupId}\n${nodeId}`;
    if (seen.has(k)) return;
    seen.add(k);
    pairs.push({ packageGroupId, nodeId });
  };
  for (let offset = 0; ; offset += 500) {
    const groups = await storage.listDistributionGroups({ limit: 500, offset });
    for (const g of groups) for (const p of await pairsOfGroup(storage, g.id)) add(p.packageGroupId, p.nodeId);
    if (groups.length < 500) break;
  }
  for (const { groupId, grants } of await listAllGrants<PackageEntitlement>(storage)) {
    for (const g of grants) if (g.fromGroups) add(groupId, g.nodeId);
  }
  let changed = 0;
  for (const p of pairs) {
    const before = (await readGrants<PackageEntitlement>(storage, p.packageGroupId)).find(g => g.nodeId === p.nodeId);
    const after = await applyGrant(storage, p.packageGroupId, p.nodeId, { mode: 'end', actor: 'reconcile', now: opts.now });
    if (!before || !after || !sameGrant(before, after)) changed++;
  }
  if (changed) logger.info('AIMEAT groups: grants written again from the groups', { pairs: pairs.length, changed });
  return { pairs: pairs.length, changed };
}
