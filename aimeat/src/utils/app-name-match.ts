/**
 * @file src/utils/app-name-match.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether two `owner/filename` names are the same app: the owner's name in any case, the file
 *   name exactly. Moved unchanged out of services/app-record/record-keys.ts, which re-exports both, so that a
 *   service that keeps records about apps compares names without importing services/app
 *   (check:service-folder-pairs).
 * @structure canonicalAppId(appId) · equalAppId(a, b)
 * @usage if (equalAppId(record.app, 'alice/notes.html')) …
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved from services/app-record/record-keys.ts.
 */

export function canonicalAppId(appId: string): string {
  const slash = appId.indexOf('/');
  return slash < 0 ? appId : appId.slice(0, slash).toLowerCase() + appId.slice(slash);
}

export const equalAppId = (a: string, b: string): boolean => typeof a === 'string' && typeof b === 'string' && canonicalAppId(a) === canonicalAppId(b);
