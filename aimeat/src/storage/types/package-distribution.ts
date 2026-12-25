/**
 * @file src/storage/types/package-distribution.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of AIMEAT groups on a package repository: a named group of AIMEATs (nodes,
 *   each by node id and key) that private packages are distributed to (services/packages/distribution/).
 *   Four tables on both providers:
 *   - `PackageDistributionGroup` / `package_distribution_groups`: one group, its name and its owner
 *     (an account by bare name, or a seller node by node id);
 *   - `PackageDistributionMember` / `package_distribution_members`: one AIMEAT in one group;
 *   - `PackageDistributionPackage` / `package_distribution_packages`: one package distributed to one
 *     group, with its end of updates and channel;
 *   - `PackageServed` / `package_served`: the version this repository last served a node of a package,
 *     which the group owner's page shows as "last pulled".
 *
 *   THE GRANTS ARE COMPUTED FROM THESE (services/packages/distribution/distribution-grants.ts). The
 *   per-package grant shards (package-grant-shards.ts) stay the one thing the pull and the signed
 *   listing read; the group code writes them.
 * @structure DistributionOwnerKind · DistributionGroupRow · DistributionMemberRow · DistributionPackageRow ·
 *   PackageServedRow · PackageDistributionRepository
 * @usage import type { DistributionGroupRow } from '../storage/interface.js';
 * @version-history
 *   2026-12-25 — deleteDistributionGroupIfEmpty; a package or a member is not added to a group that is
 *     gone (security review portion 60, F-e980852a78).
 *   v1.0.0 — 2026-12-04 — Initial (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 */

/** Who owns a group: an account of this node (bare name), or a seller node (node id). */
export type DistributionOwnerKind = 'account' | 'seller';

export interface DistributionGroupRow {
  id: string;
  name: string;
  ownerKind: DistributionOwnerKind;
  /** The account's bare name, or the seller node's id. */
  ownerRef: string;
  /**
   * The node id of a one-member group made for one AIMEAT: a grant through the older grant API, a
   * sale, a claim, or the migration of a grant. Null for a group a person made. Cleared when a second
   * member is added.
   */
  singleNode: string | null;
  createdAt: string;
  updatedAt: string;
  /** Who made it: an account name, a seller node id, or `migration`. */
  createdBy: string;
}

export interface DistributionMemberRow {
  groupId: string;
  nodeId: string;
  /** The node's Ed25519 public key (base64) given when it was added; null for a grant that had none. */
  nodeKey: string | null;
  /** The node's address, when one was given. */
  nodeUrl: string | null;
  addedAt: string;
  addedBy: string;
}

export interface DistributionPackageRow {
  groupId: string;
  packageGroupId: string;
  /** Versions made after this instant are not served through this group. Null: the updates run on. */
  updatesUntil: string | null;
  channel: 'stable' | 'beta';
  /** The author's terms a sale was made on (package-offer.ts), or null. */
  terms: Record<string, unknown> | null;
  since: string;
  updatedAt: string;
}

export interface PackageServedRow {
  nodeId: string;
  packageGroupId: string;
  version: string;
  servedAt: string;
}

export interface PackageDistributionRepository {
  insertDistributionGroup(row: DistributionGroupRow): Promise<void>;
  getDistributionGroup(id: string): Promise<DistributionGroupRow | null>;
  /** The one-member group an owner has for one node, or null. */
  findSingleNodeGroup(ownerKind: DistributionOwnerKind, ownerRef: string, nodeId: string): Promise<DistributionGroupRow | null>;
  /** Groups by owner (both optional), by name, `limit` (500 by default, at most 5000) from `offset`. */
  listDistributionGroups(opts?: { ownerKind?: DistributionOwnerKind; ownerRef?: string; limit?: number; offset?: number }): Promise<DistributionGroupRow[]>;
  /** Groups by id. */
  getDistributionGroups(ids: string[]): Promise<DistributionGroupRow[]>;
  /** Change the name and/or the single-node mark. Whether the group exists. */
  updateDistributionGroup(id: string, patch: { name?: string; singleNode?: string | null; updatedAt: string }): Promise<boolean>;
  /** Remove the group with its members and packages. Whether there was one. */
  deleteDistributionGroup(id: string): Promise<boolean>;
  /**
   * Remove the group, with the rows it still has, only while it has no package (`packages`) or no
   * member (`members`). The question and the delete are one act: a package or a member added at the
   * same moment is either seen and keeps the group, or is refused because the group is gone. Whether
   * the group was removed.
   */
  deleteDistributionGroupIfEmpty(id: string, of: 'packages' | 'members'): Promise<boolean>;
  /** Insert a member, or replace the one with the same group and node. False, and nothing written, when the group is gone. */
  putDistributionMember(row: DistributionMemberRow): Promise<boolean>;
  deleteDistributionMember(groupId: string, nodeId: string): Promise<boolean>;
  listDistributionMembers(groupId: string): Promise<DistributionMemberRow[]>;
  /** Every group membership of one node. */
  listDistributionMembershipsOfNode(nodeId: string): Promise<DistributionMemberRow[]>;
  /** Move member keys of one node from `fromKey` to `toKey` (a signed key rotation, a rebind); only in `groupIds` when given. The rows changed. */
  setDistributionMemberKeys(nodeId: string, fromKey: string | null, toKey: string, groupIds?: string[]): Promise<number>;
  /** Insert a distribution, or replace the one with the same group and package. False, and nothing written, when the group is gone. */
  putDistributionPackage(row: DistributionPackageRow): Promise<boolean>;
  deleteDistributionPackage(groupId: string, packageGroupId: string): Promise<boolean>;
  /** The packages of these groups. */
  listDistributionPackages(groupIds: string[]): Promise<DistributionPackageRow[]>;
  /** The groups a package is distributed to, by group id, `limit` (500 by default, at most 5000) from `offset`. */
  listDistributionPackagesOfPackage(packageGroupId: string, opts?: { limit?: number; offset?: number }): Promise<DistributionPackageRow[]>;
  /** Record the version served to a node, replacing the earlier one. */
  recordPackageServed(row: PackageServedRow): Promise<void>;
  /** What these nodes were last served, every package. */
  listPackageServed(nodeIds: string[]): Promise<PackageServedRow[]>;
}
