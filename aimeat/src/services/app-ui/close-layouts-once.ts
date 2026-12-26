/**
 * @file src/services/app-ui/close-layouts-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that makes the stored page layouts of closed apps private.
 *
 *   WHY. Until 2026-12-27 every layout was stored as a public memory record, so the plain memory read gave
 *   the layout of a closed app to anyone. The writes since then follow the app (closed-record.ts); a record
 *   stored before stays public until its next write.
 *
 *   WHAT IT DOES. Each app that is closed now and whose layout record is public gets the record private, with
 *   its content unchanged. An open app's layout is not touched, and nobody loses a layout they are meant to
 *   see: the page of a closed app carries it (services/app/closed-layout.ts). One record that cannot be written does not keep
 *   the others open: the step goes on to the next app, as services/data-map/close-maps-once.ts does.
 * @structure CLOSED_APP_LAYOUTS_KEY · closeLayoutsOfClosedAppsOnce(storage, config)
 * @usage
 *   await closeLayoutsOfClosedAppsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review U4, decision 8).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { closeLayoutWithApp, layoutVisibility } from './closed-record.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const CLOSED_APP_LAYOUTS_KEY = 'migrations.2026-12-27.closed-app-layouts';

/**
 * Make the public layout record of every closed app private, once on this node. When some of them cannot be
 * written, the rest are, and then it throws and leaves no finished record, so the next start tries again.
 * @returns how many records changed, or null on a node that ran the step before
 */
export async function closeLayoutsOfClosedAppsOnce(storage: Storage, config: AimeatConfig): Promise<{ closed: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, CLOSED_APP_LAYOUTS_KEY);
  if (!claim) return null;
  let closed = 0;
  let failed = 0;
  try {
    // adminView: unlisted and operator-hidden apps are apps too. One read, so an app deleted meanwhile moves
    // none out of it.
    const { apps } = await storage.listApps({ adminView: true, limit: Number.MAX_SAFE_INTEGER });
    for (const listed of apps) {
      if (layoutVisibility(listed) === 'public') continue;
      try {
        // Read again: its owner may have opened it since.
        const app = await storage.getApp(listed.ownerGaii, listed.filename);
        if (app && await closeLayoutWithApp(storage, app)) closed++;
      } catch (err) {
        failed++;
        logger.warn('app layouts: the layout of a closed app is still public', { owner: listed.ownerName, filename: listed.filename, error: String(err) });
      }
    }
    if (failed) throw new Error(`the layouts of ${failed} closed app(s) could not be made private; ${closed} were`);
    await claim.finish({ at: new Date().toISOString(), closed });
  } catch (err) {
    await claim.release();
    throw err;
  }
  if (closed) logger.info(`app layouts: the records of ${closed} closed app(s) are private now`);
  return { closed };
}
