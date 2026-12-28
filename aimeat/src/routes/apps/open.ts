/**
 * @file src/routes/apps/open.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Opening an app that needs a sign-in (plan doc-mvcn6c7e4e5q, V2.2 and V2.3).
 *
 *   An app's own setting (`open_to`: signed-in, or one organism's members) or the node's signed-in
 *   content access decides who may open it (services/app-access/access.ts). A browser that opens an app
 *   carries no session on the page load, because the SPA keeps it in localStorage. So the app origin
 *   and the apex read send such a browser to /v1/app-open, the SPA page that holds the session; the
 *   page signs the person in if needed and asks POST /v1/apps/:owner/:filename/open with it. This
 *   route checks who the caller is, and answers the address to open: the app's origin (or the apex
 *   inline address on a node without app origins) with a short-lived grant the origin verifies
 *   (services/app/access-token.ts). The grant names the app and nothing else, as for an access code.
 *
 *   signInGateRefused() is the same decision for GET /v1/apps/:owner/:filename (routes/apps/read.ts),
 *   which also takes a grant this route handed out, so the apex inline address works the same way.
 * @structure signInGateRefused() · appReaderOf() · screenshotFollowsAccess() · screenshotGateRefused() · listedScreenshotUrl() · registerAppOpenRoutes()
 * @usage registerAppOpenRoutes(router, config, storage, canonicalOwner)   // from appsRouter
 * @version-history
 *   2026-12-28 — POST .../open answers a member of the organism an app of a closed account is opened to
 *     (security review portion 85, C-4).
 *   2026-12-28 — POST .../open answers a licence holder of a closed account's app with its address and a grant
 *     (security review portion 85, B-8).
 *   2026-12-27 — With moderation.hide_closed_content the screenshot of a hidden app takes only a grant minted while it is hidden, and a buyer's licence
 *     when the owner's account is closed (consumer accounts phase 5).
 *   2026-12-26 — An app only its owner opens answers an account that does not know it as a missing app; its
 *     screenshot is never public, and the grant minted for it is marked (services/app/access-token.ts).
 *   2026-12-24 — A wrong code sent through invoke counts to the caller's account (security review portion 53, F-b5e77c3180).
 *   2026-12-16 — Security review portion 22, F-b23b94a075: POST .../open counts a wrong access code per
 *     caller and per app (services/app-access/access-code.ts); past ten in fifteen minutes the caller gets 429
 *     TOO_MANY_TRIES.
 *   2026-12-16 — The opening grant names the app's access code (access-token.ts), and the grant check
 *     reads the app as stored now, so a changed or removed code ends a grant at once (security review
 *     portion 23, F-a87dd6fd14).
 *   2026-12-16 — Security review portion 22: the screenshot of an app the operator hid follows the
 *     app's access too (screenshotFollowsAccess), so it answers the missing app's 404 except with a
 *     listing's grant, to its owner or to an operator, and a listing hands that grant to the owner and
 *     the operator only (C1); POST .../open asks hiddenFromReader() and signInGateOf() instead of its
 *     own copies of the two tests, with the same answers (remark 6).
 *   2026-11-12 — GET and POST /v1/apps/:owner/:filename/access-request: a person the app refuses
 *     because it is opened to one organism's members asks that organism's owners for access
 *     (routes/access-request.ts).
 *   2026-11-04 — signInGateRefused() asks signInGateOf() (services/app-read-gate.ts), the same decision
 *     moved unchanged, so the version list answers as the app read does; appReaderOf() builds its
 *     caller (codebase analysis 2026-11-03, item A1).
 *   2026-10-31 — screenshotGateRefused(): the screenshot of an app that needs a sign-in answers as the
 *     app does, unless its owner shows it to everyone; a listing's screenshot grant passes, and the
 *     answer is cached `private` (secaudit2026oct31w2 round 10, W2-12).
 *   v1.2.0 — 2026-10-19 — The grant carries the sign-in session it came from, so it stops opening the
 *     app when the person signs out (services/app-access-token.ts).
 *   v1.1.0 — 2026-10-18 — The grant carries `viewer`, the GHII of the signed-in person it was minted
 *     for; `sub` keeps naming the app owner (plan doc-mvcn6c7e4e5q, V2).
 *   v1.0.0 — 2026-10-17 — Initial.
 */
import type { Router, Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { limitCallerOf } from '../../middleware/rate-limit.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { answerAccessRequest, answerAccessRequestState, type AccessRequestTarget } from '../access-request.js';
import { appIsOwnerOnly, appNeedsSignIn, mayOpenApp } from '../../services/app-access/access.js';
import { hiddenFromMember, hiddenFromReader, signInGateOf, signInRefusalOf, type AppReader } from '../../services/app-access/read-gate.js';
import { knowsApp } from '../../services/app-rights/stranger-gate.js';
import { sendNotFound } from '../../middleware/not-found-page.js';
import { isNodeAccount } from '../../services/audience.js';
import { appIsPaced } from '../../services/app-record/pacing.js';
import { appAccessGranted, appShotGranted, generateAppAccessToken, generateAppShotToken } from '../../services/app/access-token.js';
import { operatorOverride } from '../../services/operator/override.js';
import { appCodeMatches, APP_CODE_TOO_MANY } from '../../services/app-access/access-code.js';
import { mayReadBoughtApp } from '../../services/app/bought-app.js';
import { appAccessTarget } from '../../services/organism-join-requests/access-targets.js';
import { validateBody } from '../../models/schemas.js';
import { AccessRequestBody } from '../../models/write-body-schemas.js';
import { isSameAccount } from '../../utils/same-account.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { resolveAppTarget } from '../subdomain-app-gate.js';
import { appOriginUrl, type CanonicalOwner } from './helpers.js';

/** The SPA page that opens a sign-in-gated app (registered in routes/portal.ts and spa.html). */
export function appOpenPage(app: Pick<AppRecord, 'ownerName' | 'filename'>): string {
  return `/v1/app-open?app=${encodeURIComponent(`${app.ownerName}/${app.filename}`)}`;
}

/**
 * The sign-in gate of the apex read. Answers true when it has already answered the request: a
 * stranger's browser goes to the open page, an API caller gets 401 (no account) or 403 (an account
 * the app does not open for), and an app only its owner opens answers an account that does not know it
 * the 404 of a missing app with `notFoundMessage` (services/app-access/read-gate.ts signInRefusalOf). The
 * owner, a grant from POST .../open and an operator pass.
 */
export async function signInGateRefused(
  req: Request, res: Response, config: AimeatConfig, storage: Storage,
  app: AppRecord, current: AppRecord, canonicalOwner: CanonicalOwner, operatorReads: () => Promise<boolean>, notFoundMessage: string,
): Promise<boolean> {
  const reader = appReaderOf(req, canonicalOwner, operatorReads, current);
  const gate = await signInGateOf(storage, config, app, current, reader);
  if (!gate) return false;
  if (!gate.account && (req.headers.accept ?? '').includes('text/html')) {
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, appOpenPage(app));
    return true;
  }
  const refusal = await signInRefusalOf(gate, notFoundMessage, () => knowsApp(storage, app, current, reader));
  const body = error(config.nodeId, refusal.code, refusal.message);
  if (refusal.status === 404) sendNotFound(req, res, config, body);
  else res.status(refusal.status).json(body);
  return true;
}

/**
 * The caller of an apex app read, for services/app-access/read-gate.ts. `app` names the app whose opening
 * grant (`?access=`) counts, as stored now (a grant minted under a code it no longer has does not);
 * without it no grant is read.
 */
export function appReaderOf(
  req: Request, canonicalOwner: CanonicalOwner, operatorReads: () => Promise<boolean>,
  app?: Pick<AppRecord, 'ownerName' | 'filename'> & Partial<Pick<AppRecord, 'accessCode'>>,
): AppReader {
  return {
    auth: req.auth,
    viewerOwner: async () => (await canonicalOwner(req)).owner,
    operatorReads,
    ...(app ? { accessGranted: (current: Pick<AppRecord, 'access'>) => appAccessGranted(
      req.query.access, app.ownerName, app.filename, { accessCode: app.accessCode, access: current.access }) } : {}),
  };
}

/** The app fields the screenshot decisions read; a listing row (AppSummaryRecord) carries them. */
type ListedApp = Pick<AppRecord, 'access' | 'manifest' | 'ownerName' | 'filename'> & Partial<Pick<AppRecord, 'operatorHidden'>>;

/** Whether the app's sign-in decides who sees its screenshot: it needs one, and its owner did not show the
 *  screenshot to everyone. The screenshot of an app only its owner opens is the owner's, whatever that choice says. */
function screenshotFollowsSignIn(config: AimeatConfig, app: ListedApp): boolean {
  return appIsOwnerOnly(app) || (appNeedsSignIn(config, app) && app.manifest?.screenshotPublic !== true);
}

/**
 * Whether the screenshot of `app` follows who may open it: the operator hid the app, or the app needs
 * a sign-in (its own setting or the node's) and its owner has not chosen to show the screenshot to
 * everyone. An app anyone may open answers false, so its screenshot stays public (secaudit2026oct31w2
 * round 10, W2-12). A hidden app's screenshot is a picture of what the operator took down, so it goes
 * only where the app itself goes: its owner and the operator (security review portion 22, C1).
 */
export function screenshotFollowsAccess(config: AimeatConfig, app: ListedApp): boolean {
  return !!app.operatorHidden || screenshotFollowsSignIn(config, app);
}

/**
 * The gate of GET /v1/apps/:owner/:filename/screenshot. Answers true when it has already answered the
 * request: a hidden app's 404 with `notFoundMessage` (the missing app's, so moderation is not
 * revealed), or the app's own sign-in refusal (signInGateRefused). Passes a screenshot grant from a
 * listing (appShotGranted), and everyone the two gates pass. Where the screenshot follows the app's
 * access, the answer is sent `private`, so no shared cache keeps it for somebody else.
 */
export async function screenshotGateRefused(
  req: Request, res: Response, config: AimeatConfig, storage: Storage, app: AppRecord, canonicalOwner: CanonicalOwner,
  notFoundMessage: string,
): Promise<boolean> {
  if (!screenshotFollowsAccess(config, app)) return false;
  res.setHeader('Cache-Control', 'private, max-age=3600');
  if (await appShotGranted(req.query.shot, app.ownerName, app.filename, app)) return false;
  let operatorRead: boolean | undefined;
  const operatorReads = async (): Promise<boolean> => (operatorRead ??= await operatorOverride(
    storage, config, req.auth, { ownerOf: app.ownerName, area: 'app', action: 'read', subject: app.filename }));
  if (await hiddenFromReader(app, app.ownerName, appReaderOf(req, canonicalOwner, operatorReads))
    && !(await mayReadBoughtApp(storage, config.nodeId, app, req.auth, app.versionNumber))) {
    sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', notFoundMessage));
    return true;
  }
  if (!screenshotFollowsSignIn(config, app)) return false;
  return signInGateRefused(req, res, config, storage, app, app, canonicalOwner, operatorReads, notFoundMessage);
}

/**
 * The screenshot address a listing hands this caller, for an app that has a screenshot. An app whose
 * screenshot is public gets the plain address, as before. Where the screenshot follows the app's
 * access, a caller who may open the app (its owner, an operator, an account the app's setting admits;
 * for an app the operator hid, its owner and an operator only) gets the address with a screenshot
 * grant, because an <img> carries no session; anybody else gets null, so the card shows no picture.
 */
export async function listedScreenshotUrl(
  config: AimeatConfig, storage: Storage, app: ListedApp, auth: Request['auth'], viewer: { isOwn: boolean; isOperator: boolean },
): Promise<string | null> {
  const base = `/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}/screenshot`;
  if (!screenshotFollowsAccess(config, app)) return base;
  const may = viewer.isOwn || viewer.isOperator
    || (!app.operatorHidden && isNodeAccount(auth) && await mayOpenApp(storage, config, app, auth));
  return may ? `${base}?shot=${encodeURIComponent(await generateAppShotToken(app.ownerName, app.filename, app))}` : null;
}

export function registerAppOpenRoutes(router: Router, config: AimeatConfig, storage: Storage, canonicalOwner: CanonicalOwner): void {
  /* ── POST /v1/apps/:owner/:filename/open — the address that opens a gated app, with a grant ── */
  // The owner role: the person in their own session (the /v1/app-open page) opens an app. An app grant
  // or an agent token has no use for another app's opening grant.
  router.post('/v1/apps/:owner/:filename/open', requireAuth(), requireRole('owner'), async (req: Request, res: Response) => {
    const app = await resolveAppTarget(storage, `${req.params.owner as string}/${req.params.filename as string}`);
    const notFound = () => res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No app here.'));
    if (!app) { notFound(); return; }
    const { owner: viewerOwner } = await canonicalOwner(req);
    const isOwner = isNodeAccount(req.auth) && isSameAccount(viewerOwner, app.ownerName);
    let operatorRead: boolean | undefined;
    const operatorReads = async (): Promise<boolean> => (operatorRead ??= await operatorOverride(
      storage, config, req.auth, { ownerOf: app.ownerName, area: 'app', action: 'read', subject: app.filename }));

    // A hidden app answers like a missing one, and a person the app's audience does not admit gets its
    // 403, both asked of the apex read's own gates (services/app-access/read-gate.ts). The caller holds no
    // opening grant here: this route is where one is made. The app of a closed account opens for a person who
    // holds a licence for it (services/app/bought-app.ts) and for a member of the organism it is opened to, as
    // on the apex read.
    const reader = appReaderOf(req, canonicalOwner, operatorReads);
    if (await hiddenFromMember(storage, app, app.ownerName, reader)
      && !(await mayReadBoughtApp(storage, config.nodeId, app, req.auth, app.versionNumber))) { notFound(); return; }
    const gate = await signInGateOf(storage, config, app, app, reader);
    if (gate) {
      // This route asks a session, so the caller is told what an account is told, a visitor too.
      const refusal = await signInRefusalOf({ ...gate, account: true }, 'No app here.', () => knowsApp(storage, app, app, reader));
      res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message));
      return;
    }
    if (app.accessCode && !isOwner && !(await operatorReads())) {
      // Counted per caller and per app, as every route that compares the code counts it
      // (services/app-access/access-code.ts; security review portion 22, F-b23b94a075).
      const answer = await appCodeMatches(app, (req.body as { code?: unknown } | undefined)?.code, limitCallerOf(req));
      if (answer === 'too-many') {
        res.status(429).json(error(config.nodeId, 'TOO_MANY_TRIES', APP_CODE_TOO_MANY));
        return;
      }
      if (answer !== 'match') {
        res.status(403).json(error(config.nodeId, 'ACCESS_CODE_REQUIRED', 'This app also asks for its access code. Send it as { "code": "…" }.'));
        return;
      }
    }
    if (appIsPaced(config, app.manifest) && !isOwner) {
      res.status(409).json(error(config.nodeId, 'PACED_APP', 'This app is taken through the store first; open it from there.'));
      return;
    }
    const target = config.appOriginEnabled && config.appHost
      ? await appOriginUrl(config, storage, app.ownerName, app.filename)
      : `${config.baseUrl}/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}?mode=inline`;
    // `sub` stays the app owner, which the origin checks; `viewer` names the person the grant was
    // handed to. The app origin moves the grant from the address to a cookie (routes/origin-grant-cookie.ts).
    const grant = await generateAppAccessToken({
      sub: app.ownerGaii, filename: app.filename, viewer: resolveIdentity(req.auth!, config.nodeId), session: req.auth!.sessionId,
      accessCode: app.accessCode ?? null, access: app.access, operatorHidden: app.operatorHidden,
    });
    const sep = target.includes('?') ? '&' : '?';
    res.setHeader('Cache-Control', 'no-store');
    res.json(success(config.nodeId, { url: `${target}${sep}access=${encodeURIComponent(grant)}`, expires_in: 3600 }));
  });

  /** The route's target, or null after answering the 404 a missing or hidden app gets. */
  const requestedTarget = async (req: Request, res: Response): Promise<AccessRequestTarget | null> => {
    const target = await appAccessTarget(storage, config, req.auth, `${req.params.owner as string}/${req.params.filename as string}`);
    if (!target) res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No app here.'));
    return target;
  };

  /* ── GET /v1/apps/:owner/:filename/access-request — what the refusal page shows this person ── */
  // `social:write` on the read too: it says whether THIS caller may file a request, so it asks the
  // permission the request asks, and the one tool that does both (aimeat_access_request) holds one word.
  router.get('/v1/apps/:owner/:filename/access-request', requireAuth(), requireRole('agent'), requireScope('social:write'), async (req: Request, res: Response) => {
    const target = await requestedTarget(req, res);
    if (target) await answerAccessRequestState(req, res, config, storage, target);
  });

  /* ── POST /v1/apps/:owner/:filename/access-request — ask the organism's owners for access ── */
  // `social:write`, the permission POST /v1/organisms/:id/join asks: both file a join request.
  router.post('/v1/apps/:owner/:filename/access-request', requireAuth(), requireRole('agent'), requireScope('social:write'), validateBody(AccessRequestBody, config.nodeId), async (req: Request, res: Response) => {
    const target = await requestedTarget(req, res);
    if (target) await answerAccessRequest(req, res, config, storage, target);
  });
}
