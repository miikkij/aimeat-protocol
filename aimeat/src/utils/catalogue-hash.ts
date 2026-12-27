/**
 * @file src/utils/catalogue-hash.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Computes the SHA-256 federation catalogue hash used for change-detection between
 *   peers, hashing sorted "name:updatedAt" entries of CSMs marked federate:true (RFC v1.6 §13.11.3).
 *
 * @structure
 *   - computeCatalogueHash: filters federable CSMs, sorts entries, returns their SHA-256 digest
 *
 * @version-history
 *   2026-12-27 — A closed account's CSM is not in the hash (consumer accounts phase 5).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../storage/interface.js';
import { withoutWithheld } from '../storage/withheld.js';

/**
 * Compute a SHA-256 catalogue hash over all federable entries.
 * Algorithm per RFC v1.6 §13.11.3: SHA-256 of sorted entries mapped to "id:updatedAt",
 * joined by newline.
 *
 * Only includes entries from CSMs with `federate: true`.
 */
export async function computeCatalogueHash(storage: Storage): Promise<string> {
  // The hash is over what is sent, so a closed account's CSM counts for nothing in it.
  const csms = withoutWithheld(await storage.listCsms(), c => c.registeredBy);
  const federableCsms = csms.filter(csm => csm.federate === true);

  if (federableCsms.length === 0) {
    return createHash('sha256').update('').digest('hex');
  }

  // Build sorted entry list: "name:updatedAt" for each federable CSM
  const entries = federableCsms
    .map(csm => `${csm.name}:${csm.updatedAt}`)
    .sort();

  return createHash('sha256')
    .update(entries.join('\n'))
    .digest('hex');
}
