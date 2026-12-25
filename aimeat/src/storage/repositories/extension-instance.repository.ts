/**
 * @file src/storage/repositories/extension-instance.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-backend-agnostic interface for extension instance records — per-owner
 *   instantiations of an extension. Each backend (SQLite, MongoDB, PostgreSQL) implements it.
 *
 * @structure
 *   - ExtensionInstanceRepository: create/get/list/update/delete instances by extension + instanceId
 *   - deleteExtensionInstancesByOwner(ownerIdentity): cascade cleanup for an owner
 *   - listExtensionInstancesByOwner(ownerIdentity): the same rows, read for the owner's data export
 *
 * @version-history
 *   2026-12-25 — The two *ByOwner methods also match the instances the account's agents made (security
 *     review portion 60, C5).
 *   2026-12-17 — updateExtensionInstanceIf: an instance written only while its config, status and
 *     translations are the ones read (security review portion 27, F-bde5fb14b1).
 *   2026-12-13 — listExtensionInstancesByOwner, for the account's data export.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { ExtensionInstanceRecord } from '../interface.js';

export interface ExtensionInstanceRepository {
  createExtensionInstance(record: ExtensionInstanceRecord): Promise<ExtensionInstanceRecord>;
  getExtensionInstance(extensionName: string, instanceId: string): Promise<ExtensionInstanceRecord | null>;
  listExtensionInstances(extensionName: string): Promise<ExtensionInstanceRecord[]>;
  updateExtensionInstance(extensionName: string, instanceId: string, updates: Partial<ExtensionInstanceRecord>): Promise<ExtensionInstanceRecord | null>;
  /**
   * updateExtensionInstance, written only while the row's config, status and translations are still
   * the `expected` ones (the record the caller merged its change into, as getExtensionInstance read
   * it). The written record, or null when there is no such row or it moved: a merge made on an old
   * read lands nowhere, and the caller reads again (F-bde5fb14b1, the shape of updateExtensionIf).
   */
  updateExtensionInstanceIf(
    extensionName: string, instanceId: string,
    expected: Pick<ExtensionInstanceRecord, 'config' | 'status' | 'translations'>, updates: Partial<ExtensionInstanceRecord>,
  ): Promise<ExtensionInstanceRecord | null>;
  deleteExtensionInstance(extensionName: string, instanceId: string): Promise<boolean>;
  /** Delete the instances `ownerIdentity` made, and those an identity under it made (`bot#alice@node`). */
  deleteExtensionInstancesByOwner(ownerIdentity: string): Promise<number>;
  /** The instances deleteExtensionInstancesByOwner deletes, oldest first, a page at a time. */
  listExtensionInstancesByOwner(ownerIdentity: string, page: { limit: number; offset?: number }): Promise<ExtensionInstanceRecord[]>;
}
