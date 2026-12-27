/**
 * @file src/utils/package-catalogue-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a data package's catalogue entry is kept in its owner's memory. Moved here from
 *   services/datapackage/catalogue-facts.ts, because the state of withheld content asks it too
 *   (services/moderation/withheld.ts) and may not import the data packages, which import it.
 * @structure catalogueKeyRoot(packageId)
 * @usage const manifest = await storage.getMemory(ownerGhii, `${catalogueKeyRoot('pkg:alice/budget')}/manifest`);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from services/datapackage/catalogue-facts.ts.
 */
import { createHash } from 'node:crypto';

/**
 * The memory key root of a package's catalogue entry: `packages/{id}` with a deterministic id from the
 * packageId. The manifest is `{root}/manifest` and each resource's entry `{root}/{resource}`.
 */
export function catalogueKeyRoot(packageIdValue: string): string {
  return `packages/${createHash('sha256').update(packageIdValue, 'utf8').digest('hex').slice(0, 32)}`;
}
