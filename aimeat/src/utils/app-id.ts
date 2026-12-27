/**
 * @file src/utils/app-id.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's stable id, `app_<uuidv7>`, and the memory and file owner of its app space.
 *
 *   An app was named by its owner and its file name (storage/types/apps.ts AppRecord), and both
 *   change: a file is renamed, an app is moved to another owner. Everything that has to stay with
 *   the app (its app space, the grants people gave it, the mark on the records it wrote, its audit
 *   log) keys on this id instead, which never changes (app space spec, Development doc-mxeh7z642pg1
 *   §4, ruled 2026-12-08).
 *
 *   UUIDv7 (RFC 9562): 48 bits of millisecond time and 74 random bits, so ids sort by when the app
 *   was made and two made in the same millisecond on two nodes collide with a probability of about
 *   1 in 10^22. The `uuid` package makes it, because it takes the time to stamp: the migration that
 *   gives an existing app its id stamps the app's own first publish. A unique index in both storage
 *   providers refuses a duplicate anyway. Across nodes the home node is written beside the id
 *   (`app_<uuidv7>@<node>`), never inside it, so the id itself does not change when an app is
 *   mirrored or moved.
 *
 *   THE SPACE OWNER IS NEVER A PERSON. An app space's memory rows and files are stored under the
 *   owner `app:<appId>` (live) or `app:<appId>~draft`. Neither holds `@` nor `#`, so every lookup
 *   that walks an identity back to a person (resolveGhii, payingAccountOf, isOwnerOf) finds nobody,
 *   and the cross-node form with `@<node>` is never stored as an owner, because an `@` without `#`
 *   reads as a person's GHII (storage ghii-resolve).
 * @structure APP_ID_PREFIX · newAppId(atMs?) · isAppId · appIdAt · parseAppIdAt ·
 *   APP_SPACE_PREFIX · APP_SPACE_KEY_PREFIX · APP_SPACE_FILE_PREFIX · appSpaceOwner(appId, side) ·
 *   isAppSpaceOwner · parseAppSpaceOwner
 * @usage const id = newAppId(); const owner = appSpaceOwner(id, 'live');   // 'app:app_0193…'
 * @version-history
 *   v1.1.0 — 2026-12-09 — APP_SPACE_KEY_PREFIX and APP_SPACE_FILE_PREFIX moved here from
 *     services/app-space-record/prefixes.ts, so the storage totals count by the same strings (app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { v7 as uuidv7 } from 'uuid';

export const APP_ID_PREFIX = 'app_';
/** The prefix of an app space's memory and file owner. */
export const APP_SPACE_PREFIX = 'app:';
/**
 * Every key of an app space is stored under this prefix, and every file under the next. Defined here
 * so the storage providers count a space's own content by the same strings the services write it
 * under (services/app-space-record/prefixes.ts re-exports them).
 */
export const APP_SPACE_KEY_PREFIX = 'appspace.';
export const APP_SPACE_FILE_PREFIX = 'appspace/';
const DRAFT_SUFFIX = '~draft';

export type AppSpaceSide = 'live' | 'draft';

/** A UUID of version 7 in its canonical lower-case form. */
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A new app id, `app_<uuidv7>`, stamped with `atMs` (an app's first publish) or now. */
export function newAppId(atMs?: number): string {
  return APP_ID_PREFIX + (typeof atMs === 'number' && Number.isFinite(atMs) ? uuidv7({ msecs: atMs }) : uuidv7());
}

/** Is this an app id this node would have made: `app_` and a canonical UUIDv7. */
export function isAppId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(APP_ID_PREFIX) && UUID_V7.test(value.slice(APP_ID_PREFIX.length));
}

/** The id with its home node beside it, the form another node reads. Never stored as an owner. */
export function appIdAt(appId: string, nodeId: string): string {
  return `${appId}@${nodeId}`;
}

/** `app_<uuidv7>@<node>` taken apart, or null when it is not that shape. */
export function parseAppIdAt(value: string): { appId: string; nodeId: string } | null {
  const at = value.indexOf('@');
  if (at <= 0) return null;
  const appId = value.slice(0, at);
  const nodeId = value.slice(at + 1);
  return isAppId(appId) && nodeId ? { appId, nodeId } : null;
}

/** The memory and file owner of one side of an app's space. */
export function appSpaceOwner(appId: string, side: AppSpaceSide): string {
  if (!isAppId(appId)) throw new Error(`not an app id: ${appId}`);
  return APP_SPACE_PREFIX + appId + (side === 'draft' ? DRAFT_SUFFIX : '');
}

/** Is this owner string an app space (either side). */
export function isAppSpaceOwner(owner: unknown): owner is string {
  return parseAppSpaceOwner(owner) !== null;
}

/** An app space owner taken apart, or null when it is not one. */
export function parseAppSpaceOwner(owner: unknown): { appId: string; side: AppSpaceSide } | null {
  if (typeof owner !== 'string' || !owner.startsWith(APP_SPACE_PREFIX)) return null;
  const rest = owner.slice(APP_SPACE_PREFIX.length);
  const draft = rest.endsWith(DRAFT_SUFFIX);
  const appId = draft ? rest.slice(0, -DRAFT_SUFFIX.length) : rest;
  return isAppId(appId) ? { appId, side: draft ? 'draft' : 'live' } : null;
}
