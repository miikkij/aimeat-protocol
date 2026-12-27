/**
 * @file src/routes/apps/legal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The read side of an app's own legal pages and its audit log, on the apex:
 *
 *   GET /v1/apps/:owner/:filename/legal            the pages this app has (state, no content) and
 *                                                  what it should have; the owner also gets the
 *                                                  content, for the editor
 *   GET /v1/apps/:owner/:filename/legal/:kind      the page itself: the owner's HTML verbatim, a
 *                                                  markdown page rendered here, or the link of a
 *                                                  page the owner keeps elsewhere (never a redirect)
 *   GET /v1/apps/:owner/:filename/audit            the owner's audit log of the app's settings;
 *                                                  ?archive=<year> reads that year's archive
 *   POST /v1/apps/:owner/:filename/audit/archive   move the entries before a date into the archive
 *   GET|PUT /v1/audit/apps/settings                how much of each app's log the owner keeps
 *   GET /v1/apps/me/:filename/seo                  where the owner's app stands in search engines
 *
 *   A legal page is pre-contract information, so it is served without the app's access code and
 *   for a parked app; only an operator-hidden app is a 404 to anyone but its owner, the same rule
 *   the app itself follows. The writes are on PATCH /v1/apps/:filename (fork-manage.ts) and on
 *   the MCP tool, both through services/app/legal.ts.
 * @structure registerLegalRoutes(router, config, storage, canonicalOwner)
 * @version-history
 *   2026-12-26 — The pages of an app only its owner opens answer to its owner and an operator only.
 *   2026-12-23 — A privacy notice tells about the owner's analytics tag the app carries (appAnalyticsNoticeFor).
 *   2026-12-17 — GET /v1/apps/:owner/:filename/legal/:kind answers a url-format page as its link
 *     ({ kind, format: 'url', url }) instead of a 302: the node's own address was an open redirect to
 *     any https address an app owner set. The app's own origin keeps the redirect (security review
 *     portion 24, F-1ae89cad5c; decided by Jouni 2026-12-17).
 *   2026-12-15 — GET /v1/apps/me/:filename/seo: the app's search status and own_words, the answer
 *     aimeat_app_manage action seo gives with no field (ownerAppSeoStatus). The CLI dispatch had no read for it
 *     and sent an empty PATCH, which is refused.
 *   2026-12-08 — A legal page of an organism's app names the organism (legalOrganismOf; app space phase 3b).
 *   2026-11-28 — GET …/audit no longer takes `?playtest=true`: the node opens no app in a browser of
 *     its own for a test (Jouni, 2026-11-28, after secaudit2026nov26). The builder verifies in a
 *     browser of their own.
 *   2026-11-26 — GET …/audit carries `changes`: versions published and rollbacks over 90 days (changeRecord).
 *   2026-11-15 — GET …/legal/:kind answers a browser's navigation to a missing app, kind or page with
 *     the not-found page (middleware/not-found-page.ts); every other caller gets the same JSON 404.
 *   2026-10-21 — authenticated() asks isAnonymousPrincipal, so the minted anonymous token is no owner of
 *     an app here (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.6.1 — 2026-10-08 — A legal page's label is decided for a public surface when served (it is served without the access code).
 *   v1.6.0 — 2026-10-05 — The audit archive and the keep setting's logic (the owner test, the
 *     refusals, the account-holder test for a limit that deletes) moved to services/app-audit-keep.ts;
 *     a non-owner operator's archive of a hidden app answers the same 404 without writing an operator
 *     trail row for a read that never happened. aimeat_app_manage calls the service in place of the
 *     route over loopback HTTP (secaudit 2026-10, M6).
 *   v1.5.1 — 2026-10-05 — The owner test is isSameAccount (utils/same-account.ts; secaudit 2026-10, C8).
 *   v1.5.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.4.0 — 2026-10-01 — Keeping the audit log (IAM round 2 leftover 7): the read names the archived
 *     years and the limit in force and reads a year with ?archive=; the owner archives entries before
 *     a date; GET|PUT /v1/audit/apps/settings sets the owner's limit, a number only by the signed-in
 *     person because it deletes.
 *   v1.3.1 — 2026-09-26 — The second lookup's owner comes from localAccountName (utils/gaii.ts), which
 *     keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.3.0 — 2026-09-26 — The page is served with the app frame's sandboxed CSP (sandboxedCsp,
 *     utils/app-csp.ts APP_FRAME_SANDBOX), so it runs in an opaque origin (secaudit 2026-09, A7-1).
 *   v1.2.0 — 2026-09-02 — `?playtest=true` on the audit read: the same service the MCP door calls
 *     opens the app in a headless browser and answers with the eight things a game gets wrong. The
 *     flag is read once, normalized, so `?playtest=false` never counts as yes.
 *   v1.1.1 — 2026-08-31 — Ownership is claimed by an authenticated principal, not by `req.auth`
 *     being set: in anonymous mode optionalAuth injects the node's anonymous owner, so an
 *     unauthenticated caller was answered as the owner of that owner's apps and given the legal
 *     drafts and the hidden-app existence check (invariant 6, audit gate 1576).
 *   v1.1.0 — 2026-08-29 — The served page carries the page's provenance record (headers, marks,
 *     label, lifted by the app's reviewer); readiness answers on money, never morsels; the `me`
 *     forms keep the query; app:write on the three authenticated routes.
 *   v1.0.0 — 2026-08-29 — Initial.
 */
import type { Router, Request } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { optionalAuth, requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { detectLocale } from '../../i18n.js';
import { sendNotFound } from '../../middleware/not-found-page.js';
import { sandboxedCsp } from './inline-frame.js';
import {
  appLegalState, legalReadiness, renderLegalPage, legalOrganismOf, isLegalKind, LEGAL_KIND_INFO, legalLinksFor, apexLegalBase,
  appSellsForMoney,
} from '../../services/app/legal.js';
import { changeRecord, readAppAudit } from '../../services/app-audit/audit.js';
import { listArchives, readArchiveYear, effectiveKeep } from '../../services/app-audit/audit-archive.js';
import { archiveAuditFor, readAuditKeep, setAuditKeep } from '../../services/app/audit-keep.js';
import { sendAppOp } from '../app-op-answer.js';
import { applyServeMarks } from '../../services/app/serve-marks.js';
import { loadServedProvenance, setProvenanceHeaders } from '../../services/ai/provenance-marks.js';
import { appReviewedBy } from '../../services/app/marks.js';
import { appAnalyticsNoticeFor } from '../../services/visibility/privacy-notice.js';
import { localAccountName } from '../../utils/gaii.js';
import { appIsOwnerOnly } from '../../services/app-access/access.js';
import { ownerAppSeoStatus } from '../../services/app/seo.js';
import { isSameAccount } from '../../utils/same-account.js';
import type { CanonicalOwner } from './helpers.js';
import { operatorOverride } from '../../services/operator/override.js';

export function registerLegalRoutes(
  router: Router,
  config: AimeatConfig,
  storage: Storage,
  canonicalOwner: CanonicalOwner,
): void {
  /**
   * A principal that actually authenticated. `req.auth` being set is not that test: optionalAuth
   * hands an anonymous caller an identity too, and that identity carries a REAL owner name — the
   * node's anonymous owner. On a node whose anonymous owner had published the app, `if (!req.auth)`
   * therefore answered "yes, this is the owner" to somebody who had presented nothing, and handed
   * them the owner's own unpublished legal drafts (security invariant 6).
   */
  const authenticated = (req: Request): boolean => !!req.auth && !isAnonymousPrincipal(req.auth);

  /** The app, or null; false when the viewer may not know it exists. */
  async function visibleApp(req: Request, owner: string, filename: string): Promise<AppRecord | null | 'hidden'> {
    let app = await storage.getAppByOwnerName(owner, filename);
    const bare = localAccountName(owner);
    if (!app && bare !== owner) app = await storage.getAppByOwnerName(bare, filename);
    if (!app) return null;
    // A page about an app only its owner opens would name the app, so it answers as the app does. The
    // pages of an app opened to signed-in people or to one organism stay readable: a legal page is
    // read before a person signs in.
    if (app.operatorHidden || appIsOwnerOnly(app)) {
      const isOwner = authenticated(req) ? isSameAccount((await canonicalOwner(req)).owner, app.ownerName) : false;
      // The operator reading another person's hidden app writes the operator trail.
      if (!isOwner && !(await operatorOverride(storage, config, req.auth, {
        ownerOf: app.ownerName, area: 'app', action: 'read', subject: filename,
      }))) return 'hidden';
    }
    return app;
  }

  async function isOwnerOf(req: Request, app: AppRecord): Promise<boolean> {
    if (!authenticated(req)) return false;
    return isSameAccount((await canonicalOwner(req)).owner, app.ownerName);
  }

  // `me` in the owner slot means the signed-in account: the connector and CLI doors carry a
  // filename and a token and no owner name, and they need the same two answers the owner's own
  // browser gets. Registered before the `:owner` forms so `me` is never read as a name.
  const query = (req: Request) => { const i = req.originalUrl.indexOf('?'); return i >= 0 ? req.originalUrl.slice(i) : ''; };
  // An agent needs app:write on these three — the scope the owner grants for managing an app is
  // the one that reads its settings and its log, and the only app scope the owner's checkboxes
  // carry (test/unit/scope-vocabulary-parity.test.ts). An owner passes on the role, as everywhere.
  router.get('/v1/apps/me/:filename/legal', requireAuth(), requireScope('app:write'), async (req, res) => {
    const { owner } = await canonicalOwner(req);
    res.redirect(307, `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(req.params.filename as string)}/legal${query(req)}`);
  });
  router.get('/v1/apps/me/:filename/audit', requireAuth(), requireScope('app:write'), async (req, res) => {
    const { owner } = await canonicalOwner(req);
    // The query travels with the redirect: `?limit=1` dropped here answered oldest-first and
    // handed an agent the first entry as if it were the latest.
    res.redirect(307, `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(req.params.filename as string)}/audit${query(req)}`);
  });
  // Where the app stands in search engines, read without a change: the answer aimeat_app_manage
  // action seo gives when it names no field (services/app/seo.ts ownerAppSeoStatus), with own_words,
  // for the account `me` names, as the other `me` reads resolve it.
  router.get('/v1/apps/me/:filename/seo', requireAuth(), requireScope('app:write'), async (req, res) => {
    const filename = req.params.filename as string;
    const { ownerGhii } = await canonicalOwner(req);
    const out = await ownerAppSeoStatus(storage, config, ownerGhii, filename);
    if ('error' in out) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', out.error));
      return;
    }
    res.json(success(config.nodeId, {
      filename, state: out.state, ...(out.note ? { note: out.note } : {}), seo: out.seo,
      own_words: out.own_words, own_words_min: out.own_words_min,
    }));
  });

  router.get('/v1/apps/:owner/:filename/legal', optionalAuth(), async (req, res) => {
    const owner = req.params.owner as string;
    const filename = req.params.filename as string;
    const app = await visibleApp(req, owner, filename);
    if (!app || app === 'hidden') {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"`));
      return;
    }
    const own = await isOwnerOf(req, app);
    const base = apexLegalBase(config.baseUrl, app);
    res.json(success(config.nodeId, {
      owner: app.ownerName,
      filename: app.filename,
      legal: appLegalState(app),
      // Money, never morsels, decides whether the app is a shop (appSellsForMoney).
      readiness: legalReadiness(app, { sellsForMoney: await appSellsForMoney(storage, app) }),
      links: legalLinksFor(app, base),
      kinds: LEGAL_KIND_INFO,
      // The content is the owner's to edit; a reader gets the page, not the source.
      ...(own ? { documents: app.manifest?.legal ?? {} } : {}),
    }));
  });

  router.get('/v1/apps/:owner/:filename/legal/:kind', optionalAuth(), async (req, res) => {
    const owner = req.params.owner as string;
    const filename = req.params.filename as string;
    const kind = req.params.kind as string;
    // A legal page is opened in a browser, so each 404 here answers a browser's navigation with the
    // not-found page and every other caller with the JSON (middleware/not-found-page.ts).
    if (!isLegalKind(kind)) {
      sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `"${kind}" is not a kind of legal page`));
      return;
    }
    const app = await visibleApp(req, owner, filename);
    if (!app || app === 'hidden') {
      sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"`));
      return;
    }
    const doc = app.manifest?.legal?.[kind];
    if (!doc) {
      sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `This app has no ${LEGAL_KIND_INFO[kind].title.toLowerCase()} page`));
      return;
    }
    const locale = detectLocale(req.headers['accept-language']);
    const organism = await legalOrganismOf(storage, app);
    const analyticsNotice = await appAnalyticsNoticeFor(storage, config, app, kind, doc, locale);
    const page = renderLegalPage(app, kind, doc, { baseUrl: config.baseUrl, locale, analyticsNotice, ...(organism ? { organism } : {}) });
    // A page the owner keeps elsewhere is answered as its link, never as a 302: the node's own
    // address would otherwise send a reader to any https address an app owner names. The app's own
    // origin keeps the redirect (subdomain-origin-docs.ts), and legalLinksFor already gives the
    // outside address (decision-a-url-format-legal-page-does-not-redirect-from-the-node-s-ow).
    if ('redirect' in page) {
      res.json(success(config.nodeId, { kind, format: 'url', url: page.redirect }));
      return;
    }
    // The record minted for this text rides out with it, the way an app's own record does: the
    // headers, the machine marks, and the visible label where the law asks — lifted by the app's
    // named reviewer, the same act that lifts it on the app itself. The label is decided for this
    // page as served: a legal page is pre-contract information, served to anyone who reaches it
    // without the app's access code, so it is a public surface.
    const prov = await loadServedProvenance(storage, config, doc.aiProvenanceId, { surface: { visibility: 'public' } });
    setProvenanceHeaders(res, prov);
    const body = applyServeMarks(page.html, {
      provenance: prov, visibleLabel: { config, locale }, reviewedBy: appReviewedBy(app.manifest),
    });
    // The CSP the app's own bytes get in the isolated frame, `sandbox` directive included, on every
    // node and for every format. A page written as HTML is the owner's document with the owner's
    // script in it, served on the node's own address from a link alone: without the sandbox it would
    // run as the node's origin, beside the session and the stored data of whoever opened the link.
    // The copy of this page on the app's own origin (subdomain-origin-docs.ts) is already apart.
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', sandboxedCsp(config));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.send(body);
  });

  router.get('/v1/apps/:owner/:filename/audit', requireAuth(), requireScope('app:write'), async (req, res) => {
    const owner = req.params.owner as string;
    const filename = req.params.filename as string;
    const app = await visibleApp(req, owner, filename);
    if (!app || app === 'hidden' || !(await isOwnerOf(req, app))) {
      // The log is the owner's; to anyone else the app may as well have none.
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found in your uploads`));
      return;
    }
    // `?archive=<year>` reads that year's archived entries instead of the active log.
    const year = typeof req.query.archive === 'string' ? req.query.archive : undefined;
    if (year !== undefined && !/^\d{4}$/.test(year)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'archive must be a year of four digits, e.g. 2026.'));
      return;
    }
    const all = year
      ? await readArchiveYear(storage, app.ownerGaii, app.filename, year)
      : await readAppAudit(storage, app.ownerGaii, app.filename);
    // `?limit=N` returns the newest N, newest first — what a person or an agent asking "what
    // happened lately" wants. Without it, the whole log oldest first, as it is kept.
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(500, Math.floor(limitRaw)) : null;
    const entries = limit ? all.slice(Math.max(0, all.length - limit)).reverse() : all;
    res.json(success(config.nodeId, {
      owner: app.ownerName, filename: app.filename, entries, total: all.length,
      order: limit ? 'newest-first' : 'oldest-first',
      // What else is kept, and how much: the archived years, and the limit in force.
      archives: await listArchives(storage, app.ownerGaii, app.filename),
      keep: await effectiveKeep(storage, app.ownerGaii),
      // How often a change had to be undone, over 90 days (services/app-audit/audit.ts changeRecord).
      ...(year ? { year } : { changes: changeRecord(await storage.listAppVersionSummaries(app.ownerGaii, app.filename), all) }),
    }));
  });

  // ── The owner's "archive entries before a date": they move into the archive for their year and
  //    stay readable with ?archive=<year>. Nothing is deleted, so an agent in the owner's name may. ──
  router.post('/v1/apps/me/:filename/audit/archive', requireAuth(), requireScope('app:write'), async (req, res) => {
    const { owner } = await canonicalOwner(req);
    res.redirect(307, `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(req.params.filename as string)}/audit/archive`);
  });
  // The owner test, the refusals and the move are services/app/audit-keep.ts, which the
  // aimeat_app_manage MCP tool (audit_archive) calls too.
  router.post('/v1/apps/:owner/:filename/audit/archive', requireAuth(), requireScope('app:write'), async (req, res) =>
    sendAppOp(res, config.nodeId, await archiveAuditFor(storage, config, req.auth!, {
      owner: req.params.owner as string, filename: req.params.filename as string,
    }, (req.body ?? {}).before)));

  // ── How much of each app's audit log the owner keeps. `keep` 0 or "all" keeps everything; a
  //    number keeps that many newest entries per app and deletes the rest at once. Deleting audit
  //    entries is the person's own act: an app or an agent may read the setting and set "all", and
  //    only the signed-in person sets a number (services/app/audit-keep.ts, which the
  //    aimeat_app_manage MCP tool's audit_keep calls too). `keep: null` returns to the node default. ──
  router.get('/v1/audit/apps/settings', requireAuth(), requireScope('app:write'), async (req, res) =>
    sendAppOp(res, config.nodeId, await readAuditKeep(storage, config, req.auth!)));
  router.put('/v1/audit/apps/settings', requireAuth(), requireScope('app:write'), async (req, res) =>
    sendAppOp(res, config.nodeId, await setAuditKeep(storage, config, req.auth!, (req.body ?? {}).keep)));
}
