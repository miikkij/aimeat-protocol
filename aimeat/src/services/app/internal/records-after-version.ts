/**
 * @file src/services/app/internal/records-after-version.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records beside an app that follow it once a version of it is stored: the data map and the
 *   page layout of a closed app become private, and an app that comes back under a name whose app was
 *   removed gets its tool list and its listings back (../removed-app-tools.ts). The version is stored
 *   already, so nothing here throws.
 * @structure recordsFollowVersion(storage, config, stored, { first, ask })
 * @usage await recordsFollowVersion(storage, config, { ownerName, ownerGaii, filename, ...exposure, operatorHidden }, { first: !isUpdate, ask: input.publishGate });
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from ../publish.ts unchanged, with the return of a removed app's tools.
 */
import type { AimeatConfig } from '../../../config.js';
import type { AppRecord, Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { appDataMapId } from '../../app-record/app-ref.js';
import { closeLayoutWithApp } from '../../app-ui/closed-record.js';
import { closeMapWithApp, type AppExposure } from '../../data-map/data-map-store.js';
import type { PublishAsk } from '../../publish-requests/ask.js';
import { mayOpenTools, openWaitingTools, reopenToolsOfReturnedApp } from '../removed-app-tools.js';

/** `stored` is the app as the caller stored it; `first`: it was the app's first version; `ask`: what the publish gate said about the caller. */
export async function recordsFollowVersion(
  storage: Storage, config: AimeatConfig, stored: Pick<AppRecord, 'ownerName' | 'ownerGaii' | 'filename'> & AppExposure,
  { first, ask }: { first: boolean; ask: PublishAsk | null },
): Promise<void> {
  const { ownerGaii, ownerName: owner, filename } = stored;
  if (mayOpenTools(ask)) await (first ? reopenToolsOfReturnedApp : openWaitingTools)(storage, config, ownerGaii, filename);
  // A version that closes the app, or an act since the row was stored, closes a map the owner wrote and the page layout too.
  const closing = await storage.getApp(ownerGaii, filename).catch(err => {
    logger.warn('publishApp: the stored app could not be read again; its map and layout follow this version', { filename, owner, error: String(err) });
    return null;
  }) ?? stored;
  await closeMapWithApp(storage, closing, appDataMapId(filename))
    .catch(err => logger.warn('publishApp: the data map of a closed app is still public', { filename, owner, error: String(err) }));
  await closeLayoutWithApp(storage, closing)
    .catch(err => logger.warn('publishApp: the page layout of a closed app is still public', { filename, owner, error: String(err) }));
}
