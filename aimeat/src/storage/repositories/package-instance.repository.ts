/**
 * @file package-instance.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Package instance repository interface — tracks installed copies of packages.
 *   Each instance links to a package group and version, and records the real components
 *   created during installation with their original content hashes for customization detection.
 * @structure PackageInstanceRepository interface with CRUD and query methods
 * @usage import type { PackageInstanceRepository } from './package-instance.repository.js';
 * @version-history
 *   v1.0.0 — 2026-03-15 — initial implementation (Phase 1 storage layer)
 *   v1.1.0 — 2026-09-09 — listInstancesByPackage deleted: no caller (listInstances filters by package).
 *   2026-12-26 — updateInstance `onlyWhile`: a write that holds only while the component list is the
 *     one the caller read (security review portion 73, F-985e55582c).
 */

import type { PackageInstanceRecord, InstanceFilter } from '../interface.js';

export interface PackageInstanceRepository {
  createInstance(record: PackageInstanceRecord): Promise<PackageInstanceRecord>;
  getInstance(id: string): Promise<PackageInstanceRecord | null>;
  listInstances(filter: InstanceFilter): Promise<{ instances: PackageInstanceRecord[]; total: number }>;
  /**
   * Write `updates` on the install, or answer null when there is none. With `onlyWhile` the write
   * happens only while the stored component list is still the one given (the list the caller read),
   * and null also says that another write changed it.
   */
  updateInstance(
    id: string, updates: Partial<PackageInstanceRecord>, onlyWhile?: Pick<PackageInstanceRecord, 'installedComponents'>,
  ): Promise<PackageInstanceRecord | null>;
  deleteInstance(id: string): Promise<boolean>;
}
