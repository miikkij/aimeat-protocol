/**
 * @file package.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Package domain repository interface — create, retrieve, update, and archive
 *   versioned package records. Each record represents a single version; all versions of
 *   the same package share a packageGroupId.
 * @structure PackageRepository interface with CRUD, version queries, and archive
 * @usage import type { PackageRepository } from './package.repository.js';
 * @version-history
 *   2026-12-26 — listVersions takes `withoutContent`, as PackageFilter does (security review portion 63).
 *   v1.1.0 — 2026-10-02 — countPackageGroups, for the per-author package quota.
 *   v1.0.0 — 2026-03-15 — initial implementation (Phase 1 storage layer)
 */

import type { PackageRecord, PackageFilter } from '../interface.js';

export interface PackageRepository {
  createPackage(record: PackageRecord): Promise<PackageRecord>;
  getPackage(id: string): Promise<PackageRecord | null>;
  getPackageByGroupAndVersion(groupId: string, version: string): Promise<PackageRecord | null>;
  getLatestPublished(groupId: string): Promise<PackageRecord | null>;
  listPackages(filter: PackageFilter): Promise<{ packages: PackageRecord[]; total: number }>;
  /** `withoutContent`: for a list, the rows without their components' content (storage/package-list-projection.ts). */
  listVersions(groupId: string, limit?: number, offset?: number, opts?: { withoutContent?: boolean }): Promise<{ versions: PackageRecord[]; total: number }>;
  updatePackage(id: string, updates: Partial<PackageRecord>): Promise<PackageRecord | null>;
  archivePackage(id: string): Promise<boolean>;
  /** Archive every non-archived version of a package group. Returns how many rows changed. */
  archivePackageGroup(groupId: string): Promise<number>;
  /** How many package groups `author` holds with at least one version that is not archived. */
  countPackageGroups(author: string): Promise<number>;
}
