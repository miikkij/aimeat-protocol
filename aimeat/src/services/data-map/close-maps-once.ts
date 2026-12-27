/**
 * @file src/services/data-map/close-maps-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that makes the stored data maps of closed apps private.
 *
 *   WHY. The map of an app that is parked, behind an access code or opened to some people only is told
 *   to those who may open the app (GET /v1/datamap/apps/{owner}/{filename}). Until 2026-12-24 its
 *   memory record was stored public, so the plain memory read gave it to anyone. The writes since then
 *   store it private; a record stored before stays public until its next write. An app the operator hid
 *   is closed in the same way since 2026-12-26, so the step has a new key and runs once more on a node
 *   that ran it before.
 *
 *   WHAT IT DOES. Each app that is closed now and whose map record is public gets the record private,
 *   with its content unchanged (data-map-store.ts closeMapWithApp). An open app's map is not touched, and
 *   nobody loses a read they are meant to have: the data map route answers those who may open the app.
 *   One record that cannot be written does not keep the others open: the step goes on to the next app.
 * @structure CLOSED_APP_MAPS_KEY · closeMapsOfClosedAppsOnce(storage, config)
 * @usage
 *   await closeMapsOfClosedAppsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A closed app is read again before its map is closed: the step may run while the
 *     node serves (security review portion 77).
 *   v1.1.0 — 2026-12-26 — The step goes on after an app whose record it cannot write, and stays unfinished
 *     then; an app the operator hid is closed too, so its key is new (security review portion 72,
 *     F-b7d825e860, F-3785c13f85).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { closeMapWithApp, mapIsClosed } from './data-map-store.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const CLOSED_APP_MAPS_KEY = 'migrations.2026-12-26.closed-app-maps';

/**
 * Make the public map record of every closed app private, once on this node. When some of them cannot be
 * written, the rest are, and then it throws and leaves no finished record, so the next start tries again.
 * @returns how many records changed, or null on a node that ran the step before
 */
export async function closeMapsOfClosedAppsOnce(storage: Storage, config: AimeatConfig): Promise<{ closed: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, CLOSED_APP_MAPS_KEY);
  if (!claim) return null;
  let closed = 0;
  let failed = 0;
  try {
    // adminView: parked and operator-hidden apps are apps too. One read, so an app deleted meanwhile moves
    // none out of it.
    const { apps } = await storage.listApps({ adminView: true, limit: Number.MAX_SAFE_INTEGER });
    for (const listed of apps) {
      if (!mapIsClosed(listed)) continue;
      try {
        // Read again: its owner may have opened it since.
        const app = await storage.getApp(listed.ownerGaii, listed.filename);
        if (app && await closeMapWithApp(storage, app, appDataMapId(app.filename))) closed++;
      } catch (err) {
        failed++;
        logger.warn('data maps: the map of a closed app is still public', { owner: listed.ownerName, filename: listed.filename, error: String(err) });
      }
    }
    if (failed) throw new Error(`the data maps of ${failed} closed app(s) could not be made private; ${closed} were`);
    await claim.finish({ at: new Date().toISOString(), closed });
  } catch (err) {
    await claim.release();
    throw err;
  }
  if (closed) logger.info(`data maps: the records of ${closed} closed app(s) are private now`);
  return { closed };
}
