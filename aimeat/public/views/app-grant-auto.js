/**
 * @file app-grant-auto.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When the app-grant consent page (app-grant.js) approves a request with no screen.
 *   Pure functions, no imports, so a unit test reads them as they ship. The server decides `own` again
 *   at consent time (routes/app-grants.ts authorize-consent), so these choose what the person sees;
 *   they are not the gate on what the grant holds.
 * @structure grantHolds(grant, scope) · isOwnApp(request, myOwner) · ownAppAsks(request, grant, ended) · endedByOwner(list, app) ·
 *   autoApproves(request, myOwner, grant, ended) · onlyContinues(request, grant)
 * @usage if (autoApproves(res.data, myOwner, grant)) setState({ status: 'autoapprove', request: res.data });
 * @version-history
 *   2026-12-26 — The owner's own app shows the screen once after the owner ended its whole grant
 *     (security review portion 81; Jouni, 2026-12-26).
 *   2026-12-22 — grantHolds: an app that asks for one data package in place of every file asks nobody.
 *   2026-12-22 — onlyContinues: a sign-in whose grant already covers the request asks for one press.
 *   2026-10-25 — ownAppAsks: the owner's own app shows the screen for scopes the grant lacks when
 *     another account published the live version or the owner narrowed the grant (secaudit2026oct22).
 *   2026-10-24 — Extracted from app-grant.js for a unit test. A covering grant approves with no screen
 *     only on a bound request (secaudit2026oct22).
 */

/**
 * The grant already gives this scope: the same word, or the word for one data package while the grant
 * holds storage:read, which reads every one (services/app-record/grant-scopes.ts beyondGrant).
 * @param {{ scopes?: string[] }|null} grant
 * @param {string} scope
 * @returns {boolean}
 */
export function grantHolds(grant, scope) {
  const held = grant?.scopes || [];
  return held.includes(scope) || (scope.startsWith('datapackage:read:') && held.includes('storage:read'));
}

/**
 * The signed-in owner's OWN app: the request's redirect is bound to exactly this app (origin_bound),
 * the person is its owner, and no package installed it (a package-installed app is somebody else's
 * code under the owner's name).
 * @param {{ origin_bound?: boolean, app_owner?: string|null, package_app?: boolean }} request - GET /v1/app-grants/request/:id data
 * @param {string} myOwner - the signed-in account name
 * @returns {boolean}
 */
export function isOwnApp(request, myOwner) {
  return !!(request.origin_bound && request.app_owner && myOwner && myOwner === request.app_owner && !request.package_app);
}

/**
 * The owner's own app still asks its owner: another account published the live version
 * (`published_by_other`), the owner narrowed the grant by hand (`scopes_fixed_at`) or ended the whole
 * grant (`ended`), and the app asks for a scope the grant does not hold. The silent bridge asks in the
 * same three cases (services/app/own-app-consent.ts).
 * @param {{ published_by_other?: string|null, scopes?: Array<{ scope: string }> }} request
 * @param {{ scopes: string[], scopes_fixed_at?: string|null }|null} grant
 * @param {boolean} [ended] - the owner ended this app's whole grant and has given none since (endedByOwner)
 * @returns {boolean}
 */
export function ownAppAsks(request, grant, ended = false) {
  if (!request.published_by_other && !grant?.scopes_fixed_at && !(ended && !grant)) return false;
  return (request.scopes || []).some((s) => !grantHolds(grant, s.scope));
}

/**
 * The owner ended the whole grant of this app and has given none since.
 * @param {{ ended_by_owner?: Array<{ app: string }> }|undefined} list - GET /v1/app-grants data
 * @param {string} app - `<owner>/<filename>`
 * @returns {boolean}
 */
export function endedByOwner(list, app) {
  return (list?.ended_by_owner || []).some((e) => e.app === app);
}

/**
 * Approve with no screen: the owner's own app, or an app whose live grant already covers every scope
 * it asks for. Never in manage mode (the gear), which always shows the screen. Both need a bound
 * request (origin_bound: the redirect is the requesting app's own address). An unbound redirect can
 * name another app's page, which would receive the code, so the person sees the screen and decides.
 * @param {{ origin_bound?: boolean, app_owner?: string|null, package_app?: boolean, manage?: boolean, scopes?: Array<{ scope: string }> }} request
 * @param {string} myOwner - the signed-in account name
 * @param {{ scopes: string[] }|null} grant - the live grant this person holds for the app, or null
 * @param {boolean} [ended] - the owner ended this app's whole grant and has given none since (endedByOwner)
 * @returns {boolean}
 */
export function autoApproves(request, myOwner, grant, ended = false) {
  if (request.manage || !request.origin_bound) return false;
  if (isOwnApp(request, myOwner)) return !ownAppAsks(request, grant, ended);
  return grantCovers(request, grant);
}

/** The live grant already holds every scope the request asks for. */
function grantCovers(request, grant) {
  return !!grant && (request.scopes || []).every((s) => grantHolds(grant, s.scope));
}

/**
 * The window was opened to sign in, and the live grant already covers what the app asks: there is nothing
 * to decide but whether to go on, so the page asks that alone. Never in manage mode. Nothing is approved
 * here: the person presses, as they do on the full screen (an unbound request always waits for a press).
 * @param {{ manage?: boolean, scopes?: Array<{ scope: string }> }} request
 * @param {{ scopes: string[] }|null} grant - the live grant this person holds for the app, or null
 * @returns {boolean}
 */
export function onlyContinues(request, grant) {
  return !request.manage && grantCovers(request, grant);
}
