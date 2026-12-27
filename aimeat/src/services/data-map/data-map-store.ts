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
 *   behind an access code, opened to some people only or hidden by the operator (mapIsClosed). The map of
 *   a closed app is read at GET /v1/datamap/apps/{owner}/{filename}, which asks who may open the app.
 * @structure readAppDataMap · readMapWithVersion · mapIsClosed · writeAppDataMap · storeMapFromModel ·
 *   closeMapWithApp · stampForApp
 * @usage import { readAppDataMap, writeAppDataMap } from './data-map-store.js';
 * @version-history
 *   v2.4.0 — 2026-12-27 — A hide that is not stored on the app (AppRecord.withheld) does not close its map
 *     (consumer accounts phase 5).
 *   v2.3.0 — 2026-12-26 — An app the operator hid is closed too, and closeMapWithApp changes the visibility
 *     alone, so no rule about the value (a schema lock, a size, the archive) keeps a closed app's map public.
 *     readMapWithVersion is exported for a writer that changes the map it read (security review portion 72,
 *     F-3785c13f85, F-b7d825e860, F-217f7fcb26).
 *   v2.2.0 — 2026-12-24 — `keepPrivate`: the map of an app that is not open to anyone is stored private,
 *     and closeMapWithApp makes a public one private when its app is closed. storeMapFromModel writes a
 *     publish's map on the version it read, so a map the owner writes meanwhile stays.
 *   v2.1.0 — 2026-12-22 — A map with `reads` is stored private.
 *   v2.0.0 — 2026-08-25 — Follows the spec/2 shape; the derivation collector is gone with the
 *     guessing it fed.
 *   v1.0.0 — 2026-08-24 — Initial creation for TARGET-073 step 6.
 */
import type { AppRecord, MemoryRecord, Storage } from '../../storage/interface.js';
import { emitRecordChangeAt } from '../event-bus.js';
import { writeMemoryRecord, type MemoryWriteCaller, type MemoryWriteFanout } from '../memory/write.js';
import { UNCHANGED, updateMemoryRecord } from '../record-cas.js';
import { stampFor } from './data-map-check.js';
import { followsModel } from './data-map-from-model.js';
import {
  appDataMapKey, publicDataMap, DATA_MAP_SPEC, type DataMap, type DataMapStamp,
} from '../data-map-record/data-map-types.js';

/** Read one app's map, or null when it has none. Null is a real answer and is rendered as one. */
export async function readAppDataMap(
  storage: Storage, ownerGhii: string, appId: string,
): Promise<DataMap | null> {
  return (await readMapWithVersion(storage, ownerGhii, appId)).map;
}

/** The map with its record and the record's version; version 0 is "no record", as a versioned write states it. */
export async function readMapWithVersion(
  storage: Storage, ownerGhii: string, appId: string,
): Promise<{ map: DataMap | null; version: number; record: MemoryRecord | null }> {
  const record = await storage.getMemory(ownerGhii, appDataMapKey(appId));
  const value = record?.value as DataMap | undefined;
  const map = value && typeof value === 'object' && value.spec === DATA_MAP_SPEC ? value : null;
  return { map, version: record?.version ?? 0, record };
}

/** What of an app says whether it is open to anyone. */
export type AppExposure = Pick<AppRecord, 'parked' | 'accessCode' | 'access' | 'operatorHidden' | 'withheld'>;

/**
 * Whether an app is not open to anyone, so that its map is not public either. An app that is hidden only as
 * it is read (its owner's account is closed, or a moderator decided against it: `withheld`) keeps its map as
 * it is: nothing opens a closed map again, and the hide ends with the closing or the decision.
 */
export const mapIsClosed = (app: AppExposure | null): boolean =>
  !!app && (!!app.parked || !!app.accessCode || !!app.access || (!!app.operatorHidden && !app.withheld));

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
    const now = await readMapWithVersion(deps.storage, caller.targetGaii, appId);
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
 * Only the visibility changes, on the version that was read: the value was accepted when it was written,
 * and a rule about values (a schema lock set later, a quota, the archive) must not keep it public.
 * Answers whether the record changed.
 */
export async function closeMapWithApp(
  storage: Storage, app: Pick<AppRecord, 'ownerGaii'> & AppExposure, appId: string,
): Promise<boolean> {
  if (!mapIsClosed(app)) return false;
  const key = appDataMapKey(appId);
  const closed = await updateMemoryRecord(storage, app.ownerGaii, key,
    rec => (rec?.visibility === 'public' ? { visibility: 'private' } : UNCHANGED));
  if (!closed) return false;
  // Both visibilities: a page that shows the map as public hears that it is not public now.
  emitRecordChangeAt([key], 'memory', app.ownerGaii, 'public', 'private');
  return true;
}

/** The stamp the app manifest carries, so a list renders without reading the document. */
export async function stampForApp(
  storage: Storage, ownerGhii: string, appId: string, at: string,
): Promise<DataMapStamp> {
  const map = await readAppDataMap(storage, ownerGhii, appId);
  return stampFor(map, appId, at);
}
