/**
 * @file src/services/data-map/close-maps-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that makes the stored data maps of closed apps private.
 *
 *   WHY. The map of an app that is parked, behind an access code or opened to some people only is told
 *   to those who may open the app (GET /v1/datamap/apps/{owner}/{filename}). Until 2026-12-24 its
 *   memory record was stored public, so the plain memory read gave it to anyone. The writes since then
 *   store it private; a record stored before stays public until its next write.
 *
 *   WHAT IT DOES. Each app that is closed now and whose map record is public gets the record private,
 *   with its content unchanged (data-map-store.ts closeMapWithApp). An open app's map is not touched, and
 *   nobody loses a read they are meant to have: the data map route answers those who may open the app.
 * @structure CLOSED_APP_MAPS_KEY · closeMapsOfClosedAppsOnce(storage, config)
 * @usage
 *   await closeMapsOfClosedAppsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { appDataMapId } from '../app/app-ref.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { closeMapWithApp, mapIsClosed } from './data-map-store.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const CLOSED_APP_MAPS_KEY = 'migrations.2026-12-25.closed-app-maps';

const PAGE = 500;

/**
 * Make the public map record of every closed app private, once on this node. Throws when a write fails,
 * and then leaves no finished record, so the next start tries again.
 * @returns how many records changed, or null on a node that ran the step before
 */
export async function closeMapsOfClosedAppsOnce(storage: Storage, config: AimeatConfig): Promise<{ closed: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, CLOSED_APP_MAPS_KEY);
  if (!claim) return null;
  let closed = 0;
  try {
    for (let offset = 0; ; offset += PAGE) {
      // adminView: parked and operator-hidden apps are apps too.
      const page = await storage.listApps({ adminView: true, limit: PAGE, offset });
      for (const app of page.apps) {
        if (mapIsClosed(app) && await closeMapWithApp(storage, config, app, appDataMapId(app.filename))) closed++;
      }
      if (page.apps.length === 0 || offset + PAGE >= page.total) break;
    }
    await claim.finish({ at: new Date().toISOString(), closed });
  } catch (err) {
    await claim.release();
    throw err;
  }
  if (closed) logger.info(`data maps: the records of ${closed} closed app(s) are private now`);
  return { closed };
}
