/**
 * @file src/middleware/app-origin-sign-in.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app does not sign people in: the routes that create an account, start an owner
 *   session or hand back an owner credential refuse a request that comes from an app. An app gets a
 *   scoped grant through AIMEAT.auth.signIn() and the apex bridge, never the session (security DNA,
 *   boundary 4).
 *
 *   WHAT "FROM AN APP" MEANS. Three signals, each one the browser or the proxy sets and page script
 *   cannot:
 *   - the request arrived on the app host family (`req.appOrigin`, set by middleware/subdomain.ts
 *     from the Host nginx routed on). A password sign-in there used to answer with an owner JWT and
 *     an `aimeat_rt` cookie on the app's own origin, good for 90 days (found 2026-10-04 from
 *     aimeat-commercial's store);
 *   - the same for the portfolio and company host families (`req.portfolioOrigin`, `req.coOrigin`):
 *     their pages are author HTML with inline script too;
 *   - the `Origin` header names a host in the app, portfolio or company family. Each family is same-site with the apex, so
 *     a credentialed fetch from an app to the apex login route set the apex session cookie: an app
 *     could sign its visitor in to an account the app controls (login CSRF);
 *   - the `Origin` header is `null`, which is what an app in the node's isolated frame sends. The
 *     SAML assertion consumer is exempt: an identity provider's form post can carry `Origin: null`
 *     under a strict referrer policy, and that post is a top-level navigation no frame can make.
 *
 *   A non-browser caller (the crew image at boot, an agent's HTTP client, curl) sends no Origin and
 *   reaches the node's own host, so nothing here applies to it.
 *
 *   The refusal is 403 APP_ORIGIN_SIGN_IN with the sentence an app author needs. The CORS middleware
 *   has already run, so an app can read it.
 *
 *   ON BY DEFAULT, BY RULING. config.appOriginSignInRefuse (AIMEAT_APP_ORIGIN_SIGN_IN_REFUSE) is on
 *   unless set to false (decision-app-origin-sign-in-refusal-on-by-default-apps-and-the-store-,
 *   2026-12-21, which replaced the ruling of 2026-11-19 that kept it off). The served sign-in library
 *   no longer posts a password from an app: on a refusing node its in-page calls refuse before any
 *   request and showLoginModal() opens signIn(), the node's own window (sdk-libs/auth/app-sign-in.js).
 *   Off lets each request through and logs it, for a node whose apps still have their own form.
 * @structure SIGN_IN_ROUTES · isSignInRoute() · requestFromApp() · appOriginSignIn(config)
 * @usage app.use(appOriginSignIn(config));   // after corsMiddleware
 * @version-history
 *   2026-12-21 — The refusal is on by default (config.ts), by the ruling of that day. The sign-in
 *     link's two-step code (POST /v1/ghii/magic-link/second-factor) is a sign-in route too: it set the
 *     owner session for a request from an app (change-prover run of 2026-12-21).
 *   2026-12-14 — isSignInRoute folds the path with the shared routePathKey (middleware/route-path-key.ts,
 *     coherence R10); the same answer for every path.
 *   v1.1.2 — 2026-12-01 — The sign-in link's open route counts for every method: its POST now spends
 *     the link and opens the session (routes/ghii/login-link-open.ts).
 *   v1.1.1 — 2026-11-19 — Comment only: the default stays off by ruling, and why; the earlier
 *     "turns on once the log is quiet" promised a change that will not come.
 *   v1.1.0 — 2026-10-27 — Portfolio pages and company front pages count as apps: they serve author
 *     script same-site with the apex too (req.portfolioOrigin, req.coOrigin, and an Origin in either
 *     host family). A sign-in route is recognised whatever the case of its path, as Express routes it
 *     (secaudit2026oct26, requestFromApp-misses-portfolio-company-origins-and-case-variant-paths).
 *   v1.0.0 — 2026-10-04 — Initial.
 */
import type { RequestHandler, Request } from 'express';
import type { AimeatConfig } from '../config.js';
import { error } from './envelope.js';
import { logger } from '../utils/logger.js';
import { routePathKey } from './route-path-key.js';

/**
 * The routes that create an account or hand back an owner credential (a session cookie, an owner
 * JWT, or an owner or agent private key). `method` null matches every method.
 */
const SIGN_IN_ROUTES: Array<{ method: string | null; path: RegExp }> = [
    { method: 'POST', path: /^\/v1\/ghii$/ },                       // registration
    { method: 'POST', path: /^\/v1\/ghii\/register-web$/ },
    { method: 'POST', path: /^\/v1\/ghii\/verify-email$/ },         // answers with an agent token and keys
    { method: null, path: /^\/v1\/ghii\/login(\/.*)?$/ },           // password, passkey, Google/Entra, SAML, attach-email
    { method: null, path: /^\/v1\/ghii\/magic-link\/(open|verify|second-factor)$/ }, // the emailed GET, the press that posts it, and its two-step code
    { method: 'POST', path: /^\/v1\/owners$/ },                     // returns the owner private key
    { method: 'POST', path: /^\/v1\/owners\/[^/]+\/recover$/ },
    { method: 'POST', path: /^\/v1\/auth\/refresh$/ },
    { method: 'POST', path: /^\/v1\/invitations\/[^/]+\/accept$/ },
];

/** A form post from an identity provider; see the file header. */
const SAML_ACS = /^\/v1\/ghii\/login\/saml\/[^/]+\/acs$/;

export function isSignInRoute(method: string, rawPath: string): boolean {
    // Lowercased: Express routes paths case-insensitively, so /V1/GHII/LOGIN reaches the same handler.
    const path = routePathKey(rawPath);
    return SIGN_IN_ROUTES.some(r => (r.method === null || r.method === method.toUpperCase()) && r.path.test(path));
}

/** The host of an Origin header, or null when it is absent, `null` or does not parse. */
function originHost(origin: string): string | null {
    try { return new URL(origin).hostname.toLowerCase(); } catch { return null; }   // eslint-disable-line aimeat/no-silent-catch -- an Origin that does not parse names no host
}

/** Which signal marks this request as coming from an app, or null when none does. */
export function requestFromApp(req: Request, config: AimeatConfig): 'app_host' | 'app_origin' | 'opaque_origin' | null {
    if (req.appOrigin || req.portfolioOrigin || req.coOrigin) return 'app_host';
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!origin) return null;
    if (origin === 'null') return SAML_ACS.test(req.path.toLowerCase()) ? null : 'opaque_origin';
    const host = originHost(origin);
    if (!host) return null;
    // Every host family that serves author-written script: apps, portfolio pages and company pages.
    const families = [config.appHost, config.portfolioHost, config.coHost]
        .map(h => (h || '').toLowerCase()).filter(Boolean);
    return families.some(f => host === f || host.endsWith(`.${f}`)) ? 'app_origin' : null;
}

export function appOriginSignIn(config: AimeatConfig): RequestHandler {
    return (req, res, next) => {
        if (!isSignInRoute(req.method, req.path)) { next(); return; }
        const from = requestFromApp(req, config);
        if (!from) { next(); return; }
        const refuse = config.appOriginSignInRefuse;
        logger.warn(refuse ? 'app-origin sign-in refused' : 'app-origin sign-in (would be refused; AIMEAT_APP_ORIGIN_SIGN_IN_REFUSE is off)',
            { path: req.path, method: req.method, from, origin: req.headers.origin ?? null });
        if (!refuse) { next(); return; }
        res.status(403).json(error(config.nodeId, 'APP_ORIGIN_SIGN_IN',
            'An app does not sign people in or create accounts itself. Call AIMEAT.auth.signIn() from a click: '
            + `the person signs in on ${config.baseUrl}, and the app gets a scoped grant. On later visits `
            + 'AIMEAT.auth.login() restores it with no click.'));
    };
}
