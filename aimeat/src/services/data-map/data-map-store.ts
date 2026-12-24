/**
 * @file src/services/data-map/data-map-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Read and write one app's data map, which lives BESIDE the app as its own record
 *   rather than inside its HTML.
 *
 *   Beside, not inside, for two reasons. The map is prose — a paragraph about what the app is for
 *   and one sentence per row about why the data is where it is — and prose does not fit in a `meta`
 *   attribute. And it is corrected after the fact, by whoever notices the arrangement is wrong,
 *   which must not require republishing the app.
 *
 *   Writes go through `writeMemoryRecord`, never `storage.setMemory`, so the archive guard, the
 *   value ceiling, the key ceiling and the provenance stamp all apply.
 *   A map is as open as its app: public for an app anyone may open, private for one that is parked,
 *   behind an access code or opened to some people only (mapIsClosed). The map of a closed app is read at
 *   GET /v1/datamap/apps/{owner}/{filename}, which asks who may open the app.
 * @structure readAppDataMap · mapIsClosed · writeAppDataMap · storeMapFromModel · closeMapWithApp · stampForApp
 * @usage import { readAppDataMap, writeAppDataMap } from './data-map-store.js';
 * @version-history
 *   v2.2.0 — 2026-12-24 — `keepPrivate`: the map of an app that is not open to anyone is stored private,
 *     and closeMapWithApp makes a public one private when its app is closed. storeMapFromModel writes a
 *     publish's map on the version it read, so a map the owner writes meanwhile stays.
 *   v2.1.0 — 2026-12-22 — A map with `reads` is stored private.
 *   v2.0.0 — 2026-08-25 — Follows the spec/2 shape; the derivation collector is gone with the
 *     guessing it fed.
 *   v1.0.0 — 2026-08-24 — Initial creation for TARGET-073 step 6.
 */
import type { AppRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { writeMemoryRecord, type MemoryWriteCaller, type MemoryWriteFanout } from '../memory/write.js';
import { stampFor } from './data-map-check.js';
import { followsModel } from './data-map-from-model.js';
import {
  appDataMapKey, publicDataMap, DATA_MAP_SPEC, type DataMap, type DataMapStamp,
} from './data-map-types.js';

/** Read one app's map, or null when it has none. Null is a real answer and is rendered as one. */
export async function readAppDataMap(
  storage: Storage, ownerGhii: string, appId: string,
): Promise<DataMap | null> {
  return (await readWithVersion(storage, ownerGhii, appId)).map;
}

/** The map with the version of its record; version 0 is "no record", as a versioned write states it. */
async function readWithVersion(
  storage: Storage, ownerGhii: string, appId: string,
): Promise<{ map: DataMap | null; version: number; visibility?: string }> {
  const rec = await storage.getMemory(ownerGhii, appDataMapKey(appId));
  const value = rec?.value as DataMap | undefined;
  const map = value && typeof value === 'object' && value.spec === DATA_MAP_SPEC ? value : null;
  return { map, version: rec?.version ?? 0, ...(rec ? { visibility: rec.visibility } : {}) };
}

/** Whether an app is not open to anyone, so that its map is not public either. */
export const mapIsClosed = (app: Pick<AppRecord, 'parked' | 'accessCode' | 'access'> | null): boolean =>
  !!app && (!!app.parked || !!app.accessCode || !!app.access);

/**
 * Write one app's map.
 *
 * Public on purpose — the map is the promise the app makes to whoever installs it — and the finding
 * is stripped on the way IN rather than on the way out, because a stored record carrying an
 * owner-only field is one careless read away from leaking it.
 *
 * A map that names the data packages the app reads is stored private: a package that is not public has
 * a name only its owner knows, and the plain memory read cannot leave one row out. Everybody reads such
 * a map at GET /v1/datamap/apps/{owner}/{filename}, which does (data-map-access.ts readProgramMap).
 */
export async function writeAppDataMap(
  deps: MemoryWriteFanout, caller: MemoryWriteCaller, appId: string, map: DataMap,
  opts: { keepPrivate?: boolean; authorisingScope?: string; expectedVersion?: number } = {},
): Promise<{ ok: boolean; status: number; code?: string; message?: string }> {
  const result = await writeMemoryRecord(deps, caller, {
    key: appDataMapKey(appId),
    value: publicDataMap(map),
    visibility: map.reads?.length || opts.keepPrivate ? 'private' : 'public',
    tags: ['datamap', `app:${appId}`],
    pipeline: 'rest.datamap',
    ownerScoped: true,
    ...(opts.authorisingScope ? { authorisingScope: opts.authorisingScope } : {}),
    ...(opts.expectedVersion !== undefined ? { expectedVersion: opts.expectedVersion } : {}),
  });
  return result.ok
    ? { ok: true, status: 200 }
    : { ok: false, status: result.status, code: result.code, message: result.message };
}

/** How often a write starts again on a newer map before it gives up. */
const MAP_WRITE_TRIES = 5;

/**
 * Store the map a publish made from the app's data model, on the version it is read at. The publish
 * looked at the map long before this write, and the owner may have written their own since, so each try
 * reads it again and asks whether it still follows the model. Answers the map that now stands, or null
 * for `stands` when nothing could be stored.
 */
export async function storeMapFromModel(
  deps: MemoryWriteFanout, caller: MemoryWriteCaller, appId: string, map: DataMap, opts: { keepPrivate: boolean },
): Promise<{ stands: DataMap | null; stored: boolean; code?: string }> {
  let code: string | undefined;
  let stands: DataMap | null = null;
  for (let n = 0; n < MAP_WRITE_TRIES; n++) {
    const now = await readWithVersion(deps.storage, caller.targetGaii, appId);
    stands = now.map;
    if (!followsModel(now.map)) return { stands, stored: false };
    // The map is a part of the app that was just published, so the permission to publish covers it: an
    // agent that may publish and not write memory still leaves the map its version declares.
    const put = await writeAppDataMap(deps, caller, appId, map,
      { keepPrivate: opts.keepPrivate, authorisingScope: 'app:write', expectedVersion: now.version });
    if (put.ok) return { stands: map, stored: true };
    code = put.code;
    if (code !== 'VERSION_CONFLICT') break;
  }
  return { stands, stored: false, code };
}

/**
 * An app that anyone could open was closed: its public map becomes private with it. An app that is opened
 * again keeps a private map until the next write, and every reader still gets it at GET /v1/datamap/apps.
 * Answers whether the record changed.
 */
export async function closeMapWithApp(
  storage: Storage, config: AimeatConfig, app: Pick<AppRecord, 'ownerGaii' | 'parked' | 'accessCode' | 'access'>, appId: string,
): Promise<boolean> {
  if (!mapIsClosed(app)) return false;
  for (let n = 0; n < MAP_WRITE_TRIES; n++) {
    const now = await readWithVersion(storage, app.ownerGaii, appId);
    if (!now.map || now.visibility !== 'public') return false;
    const put = await writeAppDataMap({ storage, config }, { principal: app.ownerGaii, targetGaii: app.ownerGaii, roles: ['owner'], scopes: [] },
      appId, now.map, { keepPrivate: true, expectedVersion: now.version });
    if (put.ok) return true;
    if (put.code !== 'VERSION_CONFLICT') throw new Error(`The app's data map could not be made private (${put.code}): ${put.message}`);
  }
  throw new Error('The app\'s data map could not be made private: it kept changing.');
}

/** The stamp the app manifest carries, so a list renders without reading the document. */
export async function stampForApp(
  storage: Storage, ownerGhii: string, appId: string, at: string,
): Promise<DataMapStamp> {
  const map = await readAppDataMap(storage, ownerGhii, appId);
  return stampFor(map, appId, at);
}
