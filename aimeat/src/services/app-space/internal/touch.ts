/**
 * @file src/services/app-space/internal/touch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last read and the last write of an app's own space (spec §13, app space phase 4,
 *   decision `decision-app-space-phase-4-who-sees-app-data-an-organisation-view-las`): written at most
 *   once a day per app. The access decision already holds the identity row, so a read compares the
 *   stored day with today and writes only when it is older; most reads write nothing. A read also
 *   clears the mark of a space nobody read in 12 months. An operator's read for moderation is no use
 *   of the app and is not counted.
 * @structure touchSpace
 * @usage await touchSpace(storage, app, 'read');
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import { logger } from '../../../utils/logger.js';

/**
 * Record a read or a write of the app's space when the stored one is from an earlier day (or a read
 * finds the space marked unused). A failure is logged and the read or write it belongs to goes on:
 * the day's mark is a figure for the owner and the operator, never a gate.
 */
export async function touchSpace(storage: Storage, app: AppIdentityRow, kind: 'read' | 'write', now = new Date()): Promise<void> {
  const at = now.toISOString();
  const stored = kind === 'read' ? app.lastReadAt : app.lastWriteAt;
  if (stored && stored.slice(0, 10) === at.slice(0, 10) && !(kind === 'read' && app.unusedAt)) return;
  try {
    await storage.touchAppSpace(app.appId, kind, at);
  } catch (err) {
    logger.warn('app space: the day\'s read or write was not recorded', { appId: app.appId, kind, error: String(err) });
  }
}
