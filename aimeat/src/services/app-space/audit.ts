/**
 * @file src/services/app-space/audit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the app's audit log (services/app/audit.ts) records about its app space: every
 *   read the operator makes for moderation or a complaint (`space.operator_read`), which the owner
 *   sees, and every promote of the draft side to live (`space.promote`). Written before the answer;
 *   an entry the log cannot take is logged at error level by recordAppAudit, as every audit entry is.
 * @structure recordSpaceOperatorRead · noteOperatorSpaceRead · recordSpacePromote
 * @usage await recordSpaceOperatorRead(storage, app, caller.principal, { kind: 'keys', path: 'levels.one' });
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { recordAppAudit } from '../app/audit.js';
import { parseAppSpaceOwner } from '../../utils/app-id.js';

export async function recordSpaceOperatorRead(
  storage: Storage, app: AppIdentityRow, by: string, part?: { kind: 'keys' | 'files'; path: string },
): Promise<void> {
  await recordAppAudit(storage, {
    ownerGhii: app.ownerGhii, filename: app.filename, by, action: 'space.operator_read',
    detail: { app_id: app.appId, kind: part?.kind ?? null, path: part?.path ?? null },
  });
}

/**
 * The operator read a row of a space through the node's own memory routes (routes/admin/memory.ts):
 * the same entry, found from the row's owner. Nothing for a row that is not of an app space.
 */
export async function noteOperatorSpaceRead(storage: Storage, ownerGaii: string, by: string, key: string): Promise<void> {
  const space = parseAppSpaceOwner(ownerGaii);
  if (!space) return;
  const app = await storage.getAppIdentity(space.appId);
  if (app) await recordSpaceOperatorRead(storage, app, by, { kind: 'keys', path: key.replace(/^appspace\./, '') });
}

export async function recordSpacePromote(
  storage: Storage, app: AppIdentityRow, by: string, detail: { keys: number; files: number; prefix: string | null; folder: string | null },
): Promise<void> {
  await recordAppAudit(storage, {
    ownerGhii: app.ownerGhii, filename: app.filename, by, action: 'space.promote',
    detail: { app_id: app.appId, ...detail },
  });
}
