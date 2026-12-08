/**
 * @file src/services/app-space/unused-sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How an app space goes stale (spec §13; decision
 *   `decision-app-space-phase-4-who-sees-app-data-an-organisation-view-las`, item 3): a weekly core job
 *   (`app-space-unused`) marks an app space that holds something and that nobody read in 12 months,
 *   and tells its owner, or the owners and admins of its organism, once. Nothing is deleted: the mark
 *   is a fact for the owner and a filter on the operator's Apps page, and the next read clears it
 *   (touch.ts).
 *
 *   ONLY ON EVIDENCE. The node began recording reads on RECORDING_SINCE. An app never read since then
 *   counts from its creation or from that day, whichever is later, so no space is marked for a year
 *   in which nobody was counting (backend.md: a step that can hide data acts on positive evidence).
 * @structure RECORDING_SINCE · markUnusedSpaces
 * @usage scheduler.registerCoreHandler('app-space-unused', () => markUnusedSpaces(storage, config));
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { notify } from '../notify.js';
import { notifyManagers } from '../app/organism-binding/service.js';

/** The day the node began recording an app space's reads (migration 0159). */
export const RECORDING_SINCE = '2026-12-09T00:00:00.000Z';
const YEAR_MS = 365 * 86_400_000;
const PAGE = 200;

/** Mark the spaces nobody read in 12 months and tell their people. The number marked. */
export async function markUnusedSpaces(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<number> {
  const before = new Date(now - YEAR_MS).toISOString();
  // No space can be a year unread before the node has counted reads for a year.
  if (before < RECORDING_SINCE) return 0;
  const at = new Date(now).toISOString();
  let marked = 0;
  for (let after: string | undefined; ;) {
    const page = await storage.listAppSpacesUnreadSince(before, { limit: PAGE, ...(after ? { after } : {}) });
    const holding = new Set((await storage.appSpaceTotalsFor(page.map(a => a.appId))).map(t => t.appId));
    for (const app of page) {
      if (!holding.has(app.appId) || (app.lastReadAt && app.lastReadAt >= before)) continue;
      if (!(await storage.markAppSpaceUnused(app.appId, at))) continue;
      marked++;
      const msg = {
        type: 'app_space_unused', title: `Nobody has read the data of ${app.filename} in a year`,
        body: 'Its own space is kept as it is. Open the app\'s details in App Catalog to see what it holds, and delete what it no longer needs.',
      };
      const organism = app.organismId ? await storage.getOrganism(app.organismId) : null;
      if (organism) await notifyManagers({ storage, config }, organism, msg);
      else {
        await notify(storage, app.ownerGhii, { ...msg, link: '/v1/appcat' })
          .catch((err: unknown) => logger.warn('app space: the owner was not told of an unused space', { appId: app.appId, error: String(err) }));
      }
    }
    if (page.length < PAGE) break;
    after = page[page.length - 1]!.appId;
  }
  if (marked) logger.info('app space: spaces nobody read in a year were marked', { count: marked });
  return marked;
}
