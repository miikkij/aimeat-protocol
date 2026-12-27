/**
 * @file src/services/surface-layout/close-records-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that closes the node's page layout records to the plain memory reads.
 *
 *   WHY. Until 2026-12-26 a page layout was stored as a public record, so the plain memory read gave all
 *   of it to anyone: the hidden blocks, who changed it and the message they left. The layout reads give
 *   those to the operator only. They and the sync feed take the record whatever its visibility is.
 *
 *   WHAT IT ACTS ON. The node's own records under LAYOUT_KEY_PREFIX that are public. Only the visibility
 *   changes, on the version that was read, so a layout saved at the same moment stays. A kept earlier
 *   version has no visibility and is read by the operator only (SurfaceLayoutService.versions).
 *   Then the passages that the front page does not show: a block that left the front page before 2026-12-26 left
 *   its text public (SurfaceLayoutService.followPortalBlocks). Words and history stay.
 * @structure CLOSED_LAYOUT_RECORDS_KEY · closeLayoutRecordsOnce(storage, config)
 * @usage
 *   await closeLayoutRecordsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U9, F-843bbd433b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { UNCHANGED, updateMemoryRecord } from '../record-cas.js';
import { SITE_OWNER_GAII } from '../site-record/site-owner.js';
import { LAYOUT_KEY_PREFIX } from './keys.js';
import { SurfaceLayoutService } from './service.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const CLOSED_LAYOUT_RECORDS_KEY = 'migrations.2026-12-26.closed-layout-records';

/**
 * Close the node's public page layout records and the passages that the front page does not show, once on this node.
 * Throws when a write fails, and then leaves no finished record, so the next start tries again.
 * @returns how many layout records were closed, or null on a node that ran the step before
 */
export async function closeLayoutRecordsOnce(storage: Storage, config: AimeatConfig): Promise<{ closed: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, CLOSED_LAYOUT_RECORDS_KEY);
  if (!claim) return null;
  let closed = 0;
  try {
    for (const { key, visibility } of await storage.listMemoryMeta(SITE_OWNER_GAII, { prefix: LAYOUT_KEY_PREFIX })) {
      if (visibility !== 'public') continue;
      const written = await updateMemoryRecord(storage, SITE_OWNER_GAII, key,
        kept => (kept?.visibility === 'public' ? { visibility: 'owner' } : UNCHANGED));
      if (written) closed++;
    }
    await new SurfaceLayoutService(config, storage).followPortalBlocks();
    await claim.finish({ at: new Date().toISOString(), closed });
  } catch (err) {
    await claim.release();
    throw err;
  }
  if (closed) logger.info(`page layouts: ${closed} stored layout(s) are no longer public memory records`);
  return { closed };
}
