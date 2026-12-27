/**
 * @file src/services/app-record/deep-link.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address on this node that opens an app, as the notifications carry it: a path, with no
 *   host. In a file of its own with no import, because the roster, the paid memberships and the exchange all
 *   build it, and taking it from services/app/member-approve.ts closed an import cycle through the exchange.
 *   The public address of an app on its own origin is services/app-address/urls.ts.
 * @structure appDeepLink(appId)
 * @usage const link = appDeepLink('alice/game.html');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved unchanged from services/app/member-approve.ts.
 */

/** A deep link back to the app, which is where every roster notification lands. */
export function appDeepLink(appId: string): string {
  const [o, f] = appId.split('/');
  return `/v1/apps/${encodeURIComponent(o ?? '')}/${encodeURIComponent(f ?? '')}?mode=inline`;
}
