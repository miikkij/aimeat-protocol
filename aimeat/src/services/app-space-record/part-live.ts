/**
 * @file src/services/app-space-record/part-live.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The live event of one key or one file of an app's own space: a write or a delete is
 *   told to exactly the open streams that read that part, as a row space's change is (live.ts decides
 *   per stream from the holder frozen in its ticket, and the change journal keeps the same mark for a
 *   catch-up). The audience is the part's own, from the app's data map (`space.parts`, the longest
 *   prefix, else builders), the same one a read is decided on (access.ts); the draft side is for its
 *   builders. The event names the app, the side, the kind and the key or path, never the value.
 *
 *   It replaces emitRecordChange('memory' | 'files', 'app:<id>', 'private'): an `app:` owner has no `@`,
 *   so that change was not owner-only and went to every open stream on the node as a bare `memory` or
 *   `files` frame, which told every page that somebody wrote and told no reader of the space what.
 *
 *   NEVER THROWS. A data map it cannot read sends the event to the builders only, the narrowest live
 *   audience, and says so in the log.
 * @structure announceSpacePart(storage, at, kind, path) · announceStoredSpaceFile(storage, ownerGaii, key)
 * @usage await announceSpacePart(storage, { app, side }, 'keys', 'levels.one');
 * @version-history
 *   2026-12-28 — A change in an app of a closed account is told to the members of the organism that keeps it
 *     (security review portion 85, C-4).
 *   v1.2.0 — 2026-12-26 — The same for an app only its owner opens.
 *   v1.1.0 — 2026-12-22 — A part of an app the operator hid is announced to the builders' audience
 *     (security review portion 30, F-55b22dea49).
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5).
 */
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { parseAppSpaceOwner, type AppSpaceSide } from '../../utils/app-id.js';
import { audienceOfPart, audienceWhileClosed, type AppSpaceAudience, type AppSpaceParts } from '../data-map-record/app-space-parts.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../data-map-record/data-map-types.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { appClosureOf } from '../app-access/access.js';
import { emitAppSpacePartChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { SPACE_FILE_PREFIX } from './prefixes.js';

/** The audience of one part on one side: the data map's on the live side, builders on the draft side
 *  and for a closed app (services/app-access/access.ts appClosureOf; live.ts then tells its owner alone, and
 *  the members of the organism that keeps the app: audienceWhileClosed). */
async function audienceOf(
  storage: Storage, app: AppIdentityRow | null, side: AppSpaceSide, kind: 'keys' | 'files', path: string,
): Promise<AppSpaceAudience> {
  if (side === 'draft' || !app) return 'builders';
  const closure = await appClosureOf(storage, app);
  if (closure && !closure.keptFor) return 'builders';
  // The map as data-map-store.ts readAppDataMap reads it, read here directly: that module imports the
  // person's memory write path, which reaches the file write, which imports this file (a cycle).
  const value = (await storage.getMemory(app.ownerGhii, appDataMapKey(appDataMapId(app.filename))))?.value as
    { spec?: unknown; space?: AppSpaceParts } | undefined;
  const space = value && typeof value === 'object' && value.spec === DATA_MAP_SPEC ? value.space ?? null : null;
  return audienceWhileClosed(audienceOfPart(space, { kind, path }), { closed: closure !== null, kept: !!closure?.keptFor });
}

/** Tell the streams that read this key or file that it changed. `path` is without the space prefix. */
export async function announceSpacePart(
  storage: Storage, at: { app?: AppIdentityRow; appId?: string; side: AppSpaceSide }, kind: 'keys' | 'files', path: string,
): Promise<void> {
  const appId = at.app?.appId ?? at.appId;
  if (!appId) return;
  let audience: AppSpaceAudience = 'builders';
  try {
    const app = at.app ?? await storage.getAppIdentity(appId);
    audience = await audienceOf(storage, app, at.side, kind, path);
  } catch (err) {
    logger.warn('app space live: the data map was unread, the change is told to the builders only', { appId, kind, error: String(err) });
  }
  emitAppSpacePartChange(appId, at.side, kind, path, audience);
}

/**
 * The file write and delete of every owner (stored-files/write.ts) ask this first: for a file of an
 * app space it announces the part and answers true, and the caller sends no `files` or `memory`
 * change; for any other owner it answers false.
 */
export async function announceStoredSpaceFile(storage: Storage, ownerGaii: string, key: string): Promise<boolean> {
  const space = parseAppSpaceOwner(ownerGaii);
  if (!space) return false;
  // A file of a space owner outside the prefix is no part the data map can name: builders only.
  if (!key.startsWith(SPACE_FILE_PREFIX)) {
    emitAppSpacePartChange(space.appId, space.side, 'files', key, 'builders');
    return true;
  }
  await announceSpacePart(storage, { appId: space.appId, side: space.side }, 'files', key.slice(SPACE_FILE_PREFIX.length));
  return true;
}
