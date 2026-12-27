/**
 * @file src/services/data-map/outside-app-map.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map of an outside app (an ecosystem app, GEAI): the same document a hosted app
 *   has, named `owner/eco:<app>` on the same routes and tools (data-map-access.ts).
 *
 *   IT LIVES IN THE APP'S OWN NAMESPACE, as one private record. A hosted app is published and its map is
 *   public; an outside app is one account's connection, so only that account and the app read its map.
 *
 *   THE APP STATES IT WITH ITS OWN TOKEN, holding `ai:use` or `memory:write`, and no person approves it:
 *   an app that was connected before its map was asked for adds the map itself. The owner and the owner's
 *   agents may state it too, on `memory:write`. A hosted app and another outside app neither state nor read it.
 *
 *   It goes when the owner removes the app (services/ecosystem/owner-apps.ts).
 * @structure OUTSIDE_APP_MAP_KEY · outsideAppOf · readOutsideAppMap · mayStateOutsideAppMap · writeOutsideAppMap · forgetOutsideAppMap
 * @usage const app = outsideAppOf('eco:drum-news'); // 'drum-news'
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: an outside app names the decision service before it sends to it.
 */
import type { Storage } from '../../storage/interface.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { writeMemoryRecord, type MemoryWriteCaller, type MemoryWriteFanout } from '../memory/write.js';
import { publicDataMap, DATA_MAP_SPEC, type DataMap } from '../data-map-record/data-map-types.js';

/** The one record, under the app's own identity. */
export const OUTSIDE_APP_MAP_KEY = 'datamap.self';

const PREFIX = 'eco:';

/** The outside app a map address names (`eco:drum-news` → `drum-news`), or null for a hosted app's file. */
export const outsideAppOf = (name: string): string | null =>
  (name.startsWith(PREFIX) && name.length > PREFIX.length ? name.slice(PREFIX.length) : null);

/** The map this app stated, or null when it stated none. */
export async function readOutsideAppMap(storage: Storage, geai: string): Promise<DataMap | null> {
  const value = (await storage.getMemory(geai, OUTSIDE_APP_MAP_KEY))?.value as DataMap | undefined;
  return value && typeof value === 'object' && value.spec === DATA_MAP_SPEC ? value : null;
}

/** May this caller, already known to act in the app's owner's account, read and state the map of `geai`? */
export const mayStateOutsideAppMap = (caller: { principal: string; roles: readonly string[] }, geai: string): boolean =>
  caller.principal === geai || !(caller.roles.includes('ecosystem') || caller.roles.includes('app'));

/** Store the map. Who may was answered before (mayStateOutsideAppMap); the app itself needs only `ai:use`. */
export async function writeOutsideAppMap(
  deps: MemoryWriteFanout, caller: MemoryWriteCaller, geai: string, map: DataMap,
): Promise<{ ok: true } | { ok: false; status: number; code?: string; message?: string }> {
  const result = await writeMemoryRecord(deps, { ...caller, targetGaii: geai }, {
    key: OUTSIDE_APP_MAP_KEY, value: publicDataMap(map), visibility: 'private', tags: ['datamap'], pipeline: 'rest.datamap',
    ...(caller.principal === geai && !scopeIsCovered(caller.scopes, 'memory:write') ? { authorisingScope: 'ai:use' } : {}),
  });
  return result.ok ? { ok: true } : { ok: false, status: result.status, code: result.code, message: result.message };
}

/** The app is no longer connected: what it said about its data goes with it. */
export async function forgetOutsideAppMap(storage: Storage, geai: string): Promise<void> {
  await storage.deleteMemory(geai, OUTSIDE_APP_MAP_KEY);
}
