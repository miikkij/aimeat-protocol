/**
 * @file src/services/app/name-shown.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name an answer repeats for an app that somebody asked about.
 *
 *   A caller may name an app without `.html` (app-ref.ts), and an endpoint that repeats the resolved
 *   filename in its answer says by the added extension that the app exists. For an app the caller is not
 *   told of (only its owner opens it, it is unlisted behind a code, the operator hid it, or it is a draft)
 *   the answer repeats the name without the extension, the same as for a name that no app has.
 * @structure appNameShown()
 * @usage
 *   res.json({ app_filename: await appNameShown(storage, config, { auth: req.auth, owner }, 'alice', filename) });
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isSameAccount } from '../../utils/same-account.js';
import { actsForOperatorAccount, type OperatorAuth } from '../operator/override.js';
import { appDisplayName } from '../app-record/app-ref.js';
import { accountAppReader } from '../app-access/read-gate.js';
import { appReadRefusal } from '../app-rights/stranger-gate.js';

/**
 * `filename` when the caller may be told that `ownerName` has the app, else its name without `.html`. A
 * caller always reads the filename of an app of the caller's own account, and the operator's account that
 * of every app.
 */
export async function appNameShown(
  storage: Storage, config: AimeatConfig, caller: { auth: OperatorAuth | null | undefined; owner: string },
  ownerName: string, filename: string,
): Promise<string> {
  if (isSameAccount(caller.owner, ownerName)) return filename;
  const app = await storage.getAppByOwnerName(ownerName, filename);
  if (!app) return appDisplayName(filename);
  const reader = {
    ...accountAppReader(caller.auth, caller.owner),
    operatorReads: () => actsForOperatorAccount(storage, caller.auth),
  };
  const refusal = await appReadRefusal(storage, config, app, app, reader, '');
  return refusal?.status === 404 ? appDisplayName(filename) : filename;
}
