/**
 * @file src/services/app-record/atelier-version.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which generation of the Atelier kit a page loads. The library's address is the only mark: a page
 *   that loads /v1/libs/aimeat-atelier-2.js is an Atelier 2 app, whose pages are made from its data model, and
 *   the rules of Atelier 2 hold for it alone. A page that loads /v1/libs/aimeat-atelier.js is an Atelier 1 app,
 *   and none of them hold for it. The two are developed apart (Jouni, 2026-12-28).
 * @structure loadsKit(html) · isAtelier2(html)
 * @usage if (isAtelier2(html)) …
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */

/** Whether the page loads the script or the stylesheet of the Atelier kit, of either generation. */
export const loadsKit = (html: string): boolean => /aimeat-atelier(?:-2)?\.(?:js|css)/i.test(html);

/** Whether the page is an Atelier 2 app. */
export const isAtelier2 = (html: string): boolean => /\/aimeat-atelier-2\.js/i.test(html);
