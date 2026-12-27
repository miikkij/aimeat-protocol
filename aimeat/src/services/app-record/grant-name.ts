/**
 * @file src/services/app-record/grant-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app behind a session's grant, by the name a person knows it by. A grant given at the
 *   app's own address with no consent window stores the filename as its name (origin-target.ts), so a
 *   notice that printed the grant's name said `task-starter.html`. The published app's name is read
 *   here; the grant's own name, or the filename without its ending, stands in when it cannot be read.
 * @structure grantedApp(storage, grantId) → { app, name }
 * @usage const { name } = await grantedApp(storage, req.auth.app_grant);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { appDisplayName } from './app-ref.js';

/** Never throws: with no readable grant the answer is `{ app: '', name: 'An app' }`. */
export async function grantedApp(storage: Storage, grantId: string | null | undefined): Promise<{ app: string; name: string }> {
  try {
    const grant = grantId ? await storage.getAppGrant(grantId) : null;
    if (!grant) return { app: '', name: 'An app' };
    const slash = grant.app.indexOf('/');
    const filename = grant.app.slice(slash + 1);
    if (slash > 0 && (!grant.appName || grant.appName === filename)) {
      const record = await storage.getAppByOwnerName(grant.app.slice(0, slash), filename);
      return { app: grant.app, name: (record?.manifest?.name?.trim() || appDisplayName(filename)).slice(0, 200) };
    }
    return { app: grant.app, name: (grant.appName || grant.app).slice(0, 200) };
  } catch (err) {
    logger.warn('app grant: the name of the app behind a session was not read', { error: String(err) });
    return { app: '', name: 'An app' };
  }
}
