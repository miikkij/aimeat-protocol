/**
 * @file src/services/knowledge/restrict-audience-keep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only start step that gives a knowledge package an operator restricted before
 *   2026-12-13 the audience a restrict gives now (decision 10 of 2026-12-13).
 *
 *   WHY. A restrict made the manifest record private and took the package off the catalogue, and left
 *   the manifest's `sharing.audience` as it was. The readers of a package shared with the node's members
 *   or an organism admit by that audience, so such a package stayed open to them (coherence C4). Since
 *   42c7a545b a restrict sets the audience to the owner as well (routes/knowledge/admin.ts
 *   reviewedManifest); the packages restricted before it still carry the wider audience.
 *
 *   WHAT IT CHANGES. Every manifest whose standing review is a restrict (the latest of approve, delist and
 *   restrict on that account's package, services/knowledge-record/review-reach.ts standingReview) gets what a
 *   restrict writes now (routes/knowledge/admin.ts reviewedManifest): the record `private`,
 *   `sharing.catalog_listed: false` and `sharing.audience: 'owner'`, on the stored version
 *   (updateMemoryRecord). The record goes back to private too, because before the review held it the
 *   owner's later write could raise it to public again, and a restricted package stays with its owner.
 *   A manifest already private with its owner as audience is not written. A package with no review, or
 *   whose last decision is an approve or a delist, is not touched, nor is any entry. A review that names
 *   no account (its package was gone at the upgrade) decides nothing here.
 * @structure RESTRICT_AUDIENCE_STEP_KEY · narrowRestrictedAudiencesOnce(storage, config)
 * @usage await narrowRestrictedAudiencesOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.1.1 — 2026-12-26 — A package approved while the step runs keeps its audience (security review
 *     portion 77).
 *   2026-12-25 — The key scan pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.1.0 — 2026-12-13 — The step writes the record's visibility private as well, exactly what a
 *     restrict writes now (decision 10 of 2026-12-13).
 *   v1.0.0 — 2026-12-13 — Initial (decision 10 of 2026-12-13).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { packageAudienceOf } from '../knowledge-record/audience.js';
import { standingReview } from '../knowledge-record/review-reach.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const RESTRICT_AUDIENCE_STEP_KEY = 'migrations.2026-12-13.knowledge-restrict-audience';

const MANIFEST_KEY = /^packages\/[^/]+\/manifest$/;
const SCAN_PAGE = 1000;

/**
 * Narrow the audience of every package whose standing review is a restrict, once per node. Throws when
 * a read or a write fails, and then leaves no record, so the next start tries again; a manifest
 * narrowed by a failed run stays narrowed.
 */
export async function narrowRestrictedAudiencesOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ ran: boolean; narrowed?: number }> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, RESTRICT_AUDIENCE_STEP_KEY);
  if (!claim) return { ran: false };
  try {
    // Every manifest by a value-free key scan; the writes below change no key, so the scan's window holds.
    const holders = new Map<string, string[]>();
    for (let after: { key: string; ownerGaii: string } | undefined; ;) {
      const { items } = await storage.listAllMemoryMeta({ prefix: 'packages/', limit: SCAN_PAGE, after, excludeVersionRows: true, archived: 'include' });
      for (const r of items) {
        if (!MANIFEST_KEY.test(r.key) || (r.tags ?? []).includes('data-package')) continue;
        const list = holders.get(r.key);
        if (list) list.push(r.ownerGaii); else holders.set(r.key, [r.ownerGaii]);
      }
      if (items.length < SCAN_PAGE) break;
      after = items.at(-1);
    }
    let narrowed = 0;
    for (const [key, owners] of holders) {
      for (const owner of owners) {
        const restricted = async () => (await standingReview(storage, key, localAccountName(owner)))?.action === 'restrict';
        if (!await restricted()) continue;
        // Exactly what a restrict writes now (routes/knowledge/admin.ts reviewedManifest): the record
        // private, off the catalogue, the audience its owner. A manifest already there is not written.
        // The review is asked again after the manifest is read: an approve is stored first and then raises the
        // manifest's version, so one that comes meanwhile is seen here or makes this write read again.
        const written = await updateMemoryRecord(storage, owner, key, async (rec) => {
          if (!rec || (rec.visibility === 'private' && packageAudienceOf(rec.value) === 'owner')) return UNCHANGED;
          if (!await restricted()) return UNCHANGED;
          const value = { ...(rec.value as Record<string, unknown>) };
          value.sharing = { ...((value.sharing as Record<string, unknown> | undefined) ?? {}), catalog_listed: false, audience: 'owner' };
          return { value, visibility: 'private' };
        });
        if (written) narrowed++;
      }
    }
    await claim.finish({ at: new Date().toISOString(), narrowed });
    if (narrowed) logger.info('Knowledge packages restricted before 2026-12-13: audience narrowed to the owner', { narrowed });
    return { ran: true, narrowed };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
