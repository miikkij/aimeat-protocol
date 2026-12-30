/**
 * @file src/middleware/app-ref-path.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Lets every REST route that addresses an app as `<owner>/<filename>` in its path take
 *   the app's name without `.html`: `/v1/apps/alice/lifecycle-central/tools` reaches the same route
 *   as `/v1/apps/alice/lifecycle-central.html/tools`.
 *
 *   WHY HERE. About a hundred routes in sixteen router files take `:owner/:filename`. Resolving the
 *   name in each handler is a hundred places to forget it in. This middleware runs once, before the
 *   routers, and rewrites the filename segment of the URL to the stored filename when the name as
 *   given names no app of that owner but the name with `.html` does (services/app-record/app-ref.ts, THE
 *   RULE). The routes then see the filename they always saw.
 *
 *   WHAT IT LEAVES ALONE. A segment that already ends in `.html` or `.htm`, a name that matches an app
 *   exactly, and a name that matches nothing (the route answers its own 404 with the name sent). The
 *   static routes that share the `/v1/apps/<a>/<b>` shape (`/v1/apps/ui/catalogue`,
 *   `/v1/apps/backup/inspect`, ...) are listed in RESERVED_APP_OWNER_SEGMENTS and never rewritten;
 *   test/unit/app-ref.test.ts fails when a new static route of that shape is not in the list. A static
 *   route of that shape under another prefix is in STATIC_APP_ROUTES, by its method and its whole path
 *   (test/unit/app-ref-operator-routes.test.ts).
 *
 *   `me` IS THE CALLER. `/v1/apps/me/<name>/...` names the signed-in caller's own app. optionalAuth()
 *   runs before this middleware (server.ts), so the caller is known here: the name is looked up among
 *   the apps of the account the session acts for (`req.auth.owner`), and only there. No caller, the
 *   shared anonymous identity and a visitor from another node get no lookup, and the request goes on
 *   as sent. The route still decides what the caller may do, exactly as for the full filename, so the
 *   lookup widens no access. Until 2026-12-07 `me` was skipped here, and design-spec, freshness,
 *   scope-allowance, structure, rollback, frame-token and publish-draft refused the bare name on it.
 *
 *   NOT HERE. `/v1/apps/:filename` (PATCH, DELETE) may act on the app of an owner named in the body,
 *   which is not parsed into a lookup here, so those two handlers resolve the name themselves
 *   (routes/apps/fork-manage.ts). test/unit/app-ref-coverage.test.ts lists every route that names an
 *   app in its path and fails on one that neither this middleware nor that list covers.
 * @structure APP_OWNER_FILENAME_PATHS · RESERVED_APP_OWNER_SEGMENTS · STATIC_APP_ROUTES · CALLER_OWNER_SEGMENT · appRefPathMiddleware
 * @usage app.use(appRefPathMiddleware(storage)); // before the routers, in mountRoutes()
 * @version-history
 *   2026-12-30 — STATIC_APP_ROUTES: the operator's watermark decoding answers whatever an account names itself.
 *   2026-12-26 — A 404 behind a rewritten name repeats the name as the caller sent it, so it does not say
 *     that an app closed to them exists (nameAsSent; consumer accounts phase 3).
 *   2026-12-12 — /v1/feedback/<owner>/<name>: an app's feedback page resolves the name without `.html`.
 *   v1.1.1 — 2026-12-08 — An app's stable id in the owner's place (`/v1/apps/app_<uuidv7>/space/…`) is passed on as it is.
 *   v1.1.0 — 2026-12-07 — `me` resolves among the caller's own apps; `/v1/cultivar/apps/` is a listed
 *     prefix (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.0.0 — 2026-11-20 — Initial (wish-sovelluksen-nimi-ilman-html-p-tett-kaikkialla).
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Storage } from '../storage/interface.js';
import { findAppFilename, isHtmlAppFile, nameAsSent } from '../services/app-record/app-ref.js';
import { isForeignPrincipal, localAccountName, localAccountOf } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';
import { isAppId } from '../utils/app-id.js';

/**
 * The path prefixes whose next two segments are `<owner>/<filename>`. Every route declared with
 * `:owner/:filename` in src/routes sits under one of these; the unit test holds the list to the code.
 */
export const APP_OWNER_FILENAME_PATHS: readonly string[] = [
  '/v1/apps/',
  '/v1/datamap/apps/',
  '/v1/admin/apps/',
  '/v1/admin/internet-openings/',
  '/v1/admin/app-party-registrations/',
  '/v1/use-with-ai/',
  '/v1/feedback/',
  '/v1/cultivar/apps/',
];

/**
 * First segments under `/v1/apps/` that belong to a static route, not to an owner: a request there
 * is never rewritten, whatever account carries the same name. `me` is here because it never names an
 * account; CALLER_OWNER_SEGMENT says what it names instead.
 */
export const RESERVED_APP_OWNER_SEGMENTS: ReadonlySet<string> = new Set(['backup', 'ui', 'visitors', 'cost', 'me']);

/**
 * The static routes with the `<a>/<b>` shape under the other prefixes, as `METHOD path`. Only that request
 * is passed on as sent: an account may carry the first segment as its name, so its apps keep resolving
 * under every other path and method, and the operator's route answers whatever that account publishes.
 */
export const STATIC_APP_ROUTES: ReadonlySet<string> = new Set(['POST /v1/admin/apps/watermark/decode']);

/** Whether this request is one of STATIC_APP_ROUTES, compared as Express matches a path: any case, one `/` at the end. */
function isStaticAppRoute(req: Request): boolean {
  return STATIC_APP_ROUTES.has(`${req.method} ${req.path.toLowerCase().replace(/\/$/, '')}`);
}

/** The owner segment under `/v1/apps/` that names the signed-in caller's own account. */
export const CALLER_OWNER_SEGMENT = 'me';

/**
 * The account `/v1/apps/me/...` names: the one the session acts for, or null when there is no such
 * account here (no session, the shared anonymous identity, a visitor signed in on another node).
 */
function callerAccount(req: Request): string | null {
  const auth = req.auth;
  if (!auth || auth.anonymous || isForeignPrincipal(auth)) return null;
  return localAccountOf(String(auth.owner ?? ''));
}

/**
 * The segment decoded, or null when it is not valid percent-encoding: such a segment names no app,
 * and the request goes on unchanged for the route to answer. Checked before decoding, so nothing is
 * thrown and caught here. A `%` must start two hex digits, and the bytes they make must be UTF-8.
 */
function decodeSegment(s: string): string | null {
  if (/%(?![0-9a-f]{2})/i.test(s)) return null;
  const bytes = s.replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  const raw = Buffer.from(bytes, 'latin1');
  const text = raw.toString('utf8');
  return Buffer.from(text, 'utf8').equals(raw) ? text : null;
}

/**
 * The route's 404 with the app named as the caller sent it. Every other answer goes out as it is; a route
 * that says "nothing is here" with a 200 reads the name from `res.locals.appNameSent`.
 */
function answerWithNameSent(res: Response, stored: string, sent: string): void {
  res.locals.appNameSent = sent;
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const refusal = res.statusCode === 404 ? (body as { error?: { message?: unknown } } | null)?.error : undefined;
    if (refusal && typeof refusal.message === 'string') refusal.message = nameAsSent(refusal.message, stored, sent);
    return json(body);
  };
}

/** The middleware. Reads only; on a lookup failure it lets the request through unchanged. */
export function appRefPathMiddleware(storage: Pick<Storage, 'appFilenamesAmong'>): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const prefix = APP_OWNER_FILENAME_PATHS.find(p => req.path.startsWith(p));
    if (!prefix || isStaticAppRoute(req)) return next();
    const rest = req.path.slice(prefix.length);
    const parts = rest.split('/');
    if (parts.length < 2 || !parts[0] || !parts[1]) return next();
    const owner = decodeSegment(parts[0]);
    const name = decodeSegment(parts[1]);
    if (!owner || !name || isHtmlAppFile(name)) return next();
    // `/v1/apps/app_<uuidv7>/space/…` names an app by its stable id (routes/app-space.ts): no owner to look up.
    if (isAppId(owner)) return next();
    let account = localAccountName(owner);
    if (prefix === '/v1/apps/' && owner === CALLER_OWNER_SEGMENT) {
      const caller = callerAccount(req);
      if (!caller) return next();
      account = caller;
    } else if (prefix === '/v1/apps/' && RESERVED_APP_OWNER_SEGMENTS.has(owner)) {
      return next();
    }
    try {
      const found = await findAppFilename(storage, { ownerName: account }, name);
      if (found.filename && found.filename !== name) {
        const q = req.url.indexOf('?');
        const query = q >= 0 ? req.url.slice(q) : '';
        parts[1] = encodeURIComponent(found.filename);
        req.url = prefix + parts.join('/') + query;
        answerWithNameSent(res, found.filename, name);
      }
    } catch (err) {
      logger.warn('app reference in path not resolved; the route sees the name as sent', { path: req.path, error: String(err) });
    }
    next();
  };
}
