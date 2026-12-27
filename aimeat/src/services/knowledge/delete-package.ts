/**
 * @file src/services/knowledge/delete-package.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Delete one stored copy of a knowledge package: its manifest and every entry, under the
 *   identity that holds it. The operator's endpoint and the content review (services/content-review/) call
 *   it; both have answered who may.
 * @structure deletePackageCopy()
 * @usage await deletePackageCopy(storage, hit.ownerGaii, packageId);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved unchanged from DELETE /v1/admin/knowledge/:id (consumer accounts phase 5, row 7).
 */
import type { Storage } from '../../storage/interface.js';

export async function deletePackageCopy(storage: Storage, ownerGaii: string, packageId: string): Promise<void> {
  const allEntries = await storage.listMemory(ownerGaii, { prefix: `packages/${packageId}/` });
  for (const entry of allEntries) {
    await storage.deleteMemory(ownerGaii, entry.key);
  }
}
