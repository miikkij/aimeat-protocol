/**
 * @file subdomain-origin-docs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The per-origin documents an app origin publishes about ITSELF: llms.txt, robots.txt,
 *   sitemap.xml, the MCP server card, the web-app manifest + icons (installable apps) and, for an
 *   app with its own icon image, /favicon.ico, AGENTS.md,
 *   sitemap.md and the root markdown mirror. Pure extraction from subdomains.ts when that file
 *   crossed the line ceiling — the routes, their comments and their behaviour are unchanged.
 *
 *   An app origin is its own site. Left to fall through, these paths answered with the NODE's
 *   documents on the app's host: a sitemap.xml listing apex URLs (which sitemaps.org forbids
 *   outright — a sitemap may only list URLs from the host that serves it), a robots.txt pointing
 *   at the apex sitemap, and an MCP Server Card describing the node with no mention of the app's
 *   own tools. Each of those is a document about somebody else, served under the app's name.
 *
 *   Everything here is derived from the app record and its tool manifest. There is no per-app
 *   configuration and there must never be one: apps get their origin automatically on first open,
 *   so anything requiring a manual step would be absent on every app already published.
 * @structure
 *   - appOriginFor(req, config) — the app's own origin, from the request host
 *   - registerAppOriginDocs(router, config, storage, deps) — mounts every document route; deps
 *     carry resolveApp/isRestricted from subdomains.ts (same pattern as subdomain-webmcp.ts,
 *     which is what keeps the import between the two files one-directional)
 * @usage registerAppOriginDocs(router, config, storage, { resolveApp, isRestricted });
 * @version-history
 *   2026-12-26 — appOriginFor takes a name and a port number from the Host header and nothing else
 *     (security review portion 77, F-613ea08f37).
 *   2026-12-25 — The app's face names the reader's address, whose share of the extension run slots its run takes.
 *   2026-12-23 — /privacy tells about the owner's analytics tag the app carries (appAnalyticsNoticeFor).
 *   2026-12-22 — A legal page clears a former holder's browser storage, as the app's page does
 *     (F-9fb880f1e2), and an own domain answers for its own app only (security review portion 30).
 *   2026-12-16 — The app grant is checked against the app as served (access-token.ts code mark;
 *     security review portion 23, F-a87dd6fd14).
 *   v1.9.0 — 2026-12-12 — An app with its own icon image puts that picture in its manifest for
 *     purpose any and maskable, with the pixel size read from its header, in place of the emoji SVG
 *     and the apex PNGs, and serves it at /favicon.ico; Chrome installed such an app with the emoji.
 *     /apple-touch-icon.png is typed by its bytes and cached five minutes (appIconImage).
 *   v1.8.0 — 2026-12-08 — A legal page of an organism's app names the organism (legalOrganismOf; app
 *     space phase 3b).
 *   v1.7.0 — 2026-12-07 — A restricted app answers its legal pages to a request carrying its access
 *     grant (installableAppForOrigin), so a member of a closed node reads the privacy notice of an app
 *     they opened; it answered them to nobody.
 *   v1.6.0 — 2026-11-15 — A restricted app (sign-in, access code, pacing) answers its manifest and its
 *     two icons to a request with the app's access grant cookie, so a person the app opens for can
 *     install it; every other request keeps the uniform 404, and the answer is cached privately
 *     (wish-kirjautumista-vaativa-sovellus-asentuu-puhelimeen-ja-agentti).
 *   v1.5.0 — 2026-11-06 — An app with no description of its own serves no sitemap.xml and its
 *     robots.txt names none (appSeoListable, TARGET-089 Y2).
 *   v1.4.0 — 2026-10-20 — The app's MCP server card states 2026-07-28 and lists every revision the
 *     node serves in supportedProtocolVersions (MCP SDK v2 migration step 8, plan item 9).
 *   v1.3.2 — 2026-10-19 — The app's MCP server card states the revision the node negotiates (MCP_PROTOCOL_VERSION,
 *     src/mcp/protocol-version.ts), 2025-11-25; it said 2025-06-18 (wish-mcp-2026-07-28-ja-sdk-v2-siirtym-suunnitelma-palvelinkortin-).
 *   v1.3.1 — 2026-10-08 — A legal page's label is decided for a public surface when served (it is served without the access code).
 *   v1.3.0 — 2026-10-08 — llms.txt, AGENTS.md and the MCP server card count who fetched them for the
 *     app's owner (services/visibility/, AI visibility layer A).
 *   v1.2.1 — 2026-10-05 — HTML is escaped with escapeHtml (utils/html-escape.ts), which escapes all five characters (secaudit 2026-10, C8).
 *   v1.2.0 — 2026-09-24 — The origin sitemap lists the app and its legal pages only; the agent
 *     documents left it (Bing counted them as thin pages).
 *   v1.1.0 — 2026-08-29 — The app's own legal pages at /terms, /privacy, /imprint, /refunds,
 *     /accessibility, /cookies and /support (answered only when the app has the page), and the
 *     Legal section of llms.txt. The page carries its provenance record's headers, marks and label.
 *   v1.0.0 — 2026-08-16 — Extracted from subdomains.ts (max-file-lines); the manifest + icon
 *     routes (installable apps) landed in the same change, in subdomains.ts v1.16.0.
 */
import type { Router, Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, AppRecord } from '../storage/interface.js';
import { appToolNames } from '../services/app/tool-names.js';
import { MCP_PROTOCOL_VERSION, MCP_SERVED_REVISIONS } from '../mcp/protocol-version.js';
import { buildAppAgentFace } from '../services/app/agent-face.js';
import { appLlmsTxt, appAgentsMd, appSitemapMd, appRootMirrorMd } from '../services/app/agent-surfaces.js';
import { sendMarkdown } from '../services/node-docs/markdown-negotiation.js';
import { appSeoIndexable, appSeoListable, appIconKey } from '../services/app/seo.js';
import { rasterImageType, type RasterImageType } from '../utils/raster-image.js';
import { sniffImage } from '../services/ai/openrouter.js';
import { legalLinksFor, renderLegalPage, legalOrganismOf, LEGAL_KIND_INFO } from '../services/app/legal.js';
import { APP_LEGAL_KINDS } from '../storage/types/apps.js';
import { detectLocale } from '../i18n.js';
import { appCsp } from '../utils/app-csp.js';
import { applyServeMarks } from '../services/app/serve-marks.js';
import { loadServedProvenance, setProvenanceHeaders } from '../services/ai/provenance-marks.js';
import { appReviewedBy } from '../services/app/marks.js';
import { escapeHtml } from '../utils/html-escape.js';
import { countVisit } from '../services/visibility/visibility-counter.js';
import { appAnalyticsNoticeFor } from '../services/visibility/privacy-notice.js';
import { visitSignals } from '../utils/visit-signals.js';
import type { VisibilityDoc } from '../models/visibility-schemas.js';
import { originGrant, APP_ACCESS_COOKIE } from './origin-grant-cookie.js';
import { appAccessGranted } from '../services/app/access-token.js';
import { siteOfOrigin } from '../services/subdomain/origin-site.js';
import { markOriginOwner } from './origin-owner-cookie.js';

export interface AppOriginDocDeps {
  resolveApp: (target: string) => Promise<AppRecord | null>;
  isRestricted: (app: AppRecord) => boolean;
}

/** The name and the port at the start of a Host header; the port only when it ends the header. */
const HOST_AND_PORT = /^(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5}$)?/i;

/**
 * The app's own origin, e.g. `https://nuotta.apps.aimeat.io`. Built from the request host so a
 * node on a different domain, or a dev box on http, describes itself correctly. Falls back to the
 * apex when there is no host to read.
 *
 * The address goes into pages and documents another person may read, so only a name (or an IPv6
 * literal) and a port number are taken from the header, and anything written after them is left out.
 */
export function appOriginFor(req: Request, config: AimeatConfig): string {
  const host = HOST_AND_PORT.exec(req.get('host') ?? '')?.[0];
  if (!host) return config.baseUrl.replace(/\/$/, '');
  const proto = config.baseUrl.startsWith('https') ? 'https' : (req.protocol || 'http');
  return `${proto}://${host}`;
}

/** Mount every per-origin document route on the subdomain router. */
export function registerAppOriginDocs(
  router: Router, config: AimeatConfig, storage: Storage, deps: AppOriginDocDeps,
): void {
  /**
   * The app behind the current app-origin request, or null when this is not an app origin, the
   * subdomain is unmapped, or the app is restricted. Every per-origin discovery document goes
   * through this so they cannot disagree about which app they are describing.
   */
  async function appForOrigin(req: Request): Promise<AppRecord | null> {
    if (!req.appOrigin || !config.appOriginEnabled) return null;
    const site = await siteOfOrigin(storage, req);
    if (!site || !site.enabled || site.kind !== 'app') return null;
    const app = await deps.resolveApp(site.target);
    if (!app || deps.isRestricted(app)) return null;
    return app;
  }

  /**
   * The app behind the request for the three files a browser needs to INSTALL it: the manifest and
   * the two icons. A restricted app (a sign-in, an access code or a pacing amount) answers them to a
   * request that carries the app's access grant, the same grant cookie the page itself is served
   * with (routes/origin-grant-cookie.ts), and the uniform 404 to everybody else. Before this the
   * three files answered 404 to every request for a restricted app, so nobody, the owner included,
   * could install one. `restricted` tells the caller to keep its answer out of shared caches.
   */
  async function installableAppForOrigin(req: Request, res: Response): Promise<{ app: AppRecord; restricted: boolean } | null> {
    if (!req.appOrigin || !config.appOriginEnabled) return null;
    const site = await siteOfOrigin(storage, req);
    if (!site || !site.enabled || site.kind !== 'app') return null;
    const app = await deps.resolveApp(site.target);
    if (!app) return null;
    if (!deps.isRestricted(app)) return { app, restricted: false };
    // moveToCookie false: these are subresource requests, never a navigation to redirect.
    const grant = await originGrant(req, res, config, {
      cookie: APP_ACCESS_COOKIE, path: '/', verify: t => appAccessGranted(t, app.ownerName, app.filename, app),
    }, { moveToCookie: false });
    return grant === 'granted' ? { app, restricted: true } : null;
  }

  /** Count a fetch of one of the app's discovery files for its owner (services/visibility/). */
  const countDoc = (req: Request, app: AppRecord, doc: VisibilityDoc): void => countVisit(storage, config, {
    ownerGaii: app.ownerGaii, target: `${app.filename}${req.path}`, doc,
    ...visitSignals((n) => req.get(n), req.query.utm_source, req.hostname, config.baseUrl),
  });

  /**
   * The app's own icon image, when it has one that is a picture: the bytes, the type they say they
   * are (never the stored label, as GET /v1/apps/:owner/:filename/icon reads them, A7-2), and the
   * manifest `sizes` from the picture's header. A header that does not give its size keeps the
   * 512x512 the manifest said before the size was read. A file under the icon key that is not a
   * PNG, JPEG, WebP, GIF or AVIF image is no icon, and every route below answers as for an app
   * without one.
   */
  async function appIconImage(app: AppRecord): Promise<{ data: Buffer; type: RasterImageType; sizes: string } | null> {
    const file = await storage.getStorageFile(app.ownerGaii, appIconKey(app.filename));
    if (!file) return null;
    const data = Buffer.from(file.data);
    const type = rasterImageType(data);
    if (!type) return null;
    const { width, height } = sniffImage(data);
    return { data, type, sizes: width && height ? `${width}x${height}` : '512x512' };
  }

  /**
   * Send the icon image. Five minutes in a cache, so a newly uploaded icon reaches the tab and the
   * next install soon; a restricted app's answer stays out of shared caches.
   */
  function sendIconImage(res: Response, icon: { data: Buffer; type: RasterImageType }, restricted: boolean): void {
    res.setHeader('Content-Type', icon.type);
    res.setHeader('Content-Length', String(icon.data.length));
    res.setHeader('Cache-Control', restricted ? 'private, max-age=300' : 'public, max-age=300');
    // Owner-supplied bytes served from the app's own origin: name the type and refuse to let a
    // browser guess a different one, the same rule every stored-file download follows.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(icon.data);
  }

  // `llms.txt` on an APP origin is the app's own agent-facing document, not the node's.
  // The node-wide guide is 139 kB of app-BUILDING instructions in which the app's own name
  // appears zero times, and it was being served here: an agent that habitually tries
  // /llms.txt read the wrong manual and stopped looking. Serving the same markdown the
  // Agent Face serves keeps one source and answers the habit.
  router.get(['/llms.txt', '/llms-full.txt'], async (req: Request, res: Response, next) => {
    const app = await appForOrigin(req);
    if (!app) return next();
    countDoc(req, app, req.path === '/llms-full.txt' ? 'llms-full.txt' : 'llms.txt');
    const face = await buildAppAgentFace(config, storage, app, { readerIp: req.ip });
    const tools = await appToolNames(storage, app.ownerGaii, app.filename, config);
    // text/plain, not text/markdown: llmstxt.org names that content type, and this path was
    // answering markdown — a conformance failure on a document whose whole job is conformance.
    const origin = appOriginFor(req, config);
    res.type('text/plain; charset=utf-8')
      .send(appLlmsTxt(config, app, origin, tools, face?.markdown, legalLinksFor(app, origin)));
  });

  // The app's own legal pages, on the app's own origin: /terms, /privacy, /imprint, /refunds,
  // /accessibility, /cookies, /support. Registered for every kind and answered only when the app
  // has that page; otherwise the request falls through to whatever served the path before, so an
  // app that routes /terms itself keeps doing so until its owner writes one here. Served without
  // the app's access code: a legal page is pre-contract information.
  router.get(APP_LEGAL_KINDS.map((k) => LEGAL_KIND_INFO[k].path), async (req: Request, res: Response, next) => {
    // A restricted app (a sign-in, an access code, pacing; on a node closed to strangers, every app)
    // answers its legal pages to a request carrying its access grant, as it answers its manifest:
    // the person who may open the app reads its privacy notice. Until 2026-12-07 a restricted app
    // answered them to nobody.
    const found = await installableAppForOrigin(req, res);
    if (!found) return next();
    const { app } = found;
    const kind = APP_LEGAL_KINDS.find((k) => LEGAL_KIND_INFO[k].path === req.path);
    const doc = kind ? app.manifest?.legal?.[kind] : undefined;
    if (!kind || !doc) return next();
    const locale = detectLocale(req.headers['accept-language']);
    const organism = await legalOrganismOf(storage, app);
    const analyticsNotice = await appAnalyticsNoticeFor(storage, config, app, kind, doc, locale);
    const page = renderLegalPage(app, kind, doc, { baseUrl: config.baseUrl, locale, analyticsNotice, ...(organism ? { organism } : {}) });
    if ('redirect' in page) { res.redirect(302, page.redirect); return; }
    // The record minted for this text rides out with it: headers, machine marks, and the visible
    // label where the law asks, lifted by the app's named reviewer as on the app itself. Decided
    // for a public surface: this page is served without the app's access code.
    const prov = await loadServedProvenance(storage, config, doc.aiProvenanceId, { surface: { visibility: 'public' } });
    setProvenanceHeaders(res, prov);
    const body = applyServeMarks(page.html, {
      provenance: prov, visibleLabel: { config, locale }, reviewedBy: appReviewedBy(app.manifest),
    });
    // The owner's document may carry a script, and it runs on the label's origin: the storage a former
    // holder's app left in this browser is cleared first, as on the app's page (routes/origin-owner-cookie.ts).
    await markOriginOwner(req, res, storage, config, app);
    // The app's base CSP (no apex framing, no frame grant): the owner's document on the owner's
    // app, with no more reach than the app itself has on the apex.
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', appCsp());
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // A page answered on a grant stays out of shared caches.
    res.setHeader('Cache-Control', found.restricted ? 'private, no-store' : 'no-cache, must-revalidate');
    res.send(body);
  });

  router.get('/robots.txt', async (req: Request, res: Response, next) => {
    const app = await appForOrigin(req);
    if (!app) return next();
    const origin = appOriginFor(req, config);
    const header = `# ${app.ownerName}/${app.filename} — an application published on AIMEAT\n`;
    // Search visibility is the app owner's own decision and it is off until they make it. This
    // document used to say Allow to everyone unconditionally, which meant publishing an app was
    // also, silently, a decision to have it indexed.
    //
    // No Sitemap line on the refusal: naming a sitemap in a document that forbids the crawl is a
    // contradiction, and the sitemap route below refuses in the same breath so the two answers
    // cannot drift apart.
    if (!appSeoIndexable(app, config)) {
      res.type('text/plain; charset=utf-8').send(
        `${header}# Its owner has not asked for it to be findable in a search engine.\n`
        + `User-agent: *\nDisallow: /\n`);
      return;
    }
    // The Sitemap line only when the sitemap route below answers one, so the two cannot disagree.
    const sitemapLine = appSeoListable(app, config) ? `\nSitemap: ${origin}/sitemap.xml\n` : '';
    res.type('text/plain; charset=utf-8').send(
      `${header}User-agent: *\nAllow: /\n${sitemapLine}`);
  });

  router.get('/sitemap.xml', async (req: Request, res: Response, next) => {
    const app = await appForOrigin(req);
    if (!app) return next();
    // A sitemap says "index these". On an app whose owner has not asked to be found, that
    // contradicts the robots.txt above, and the two documents disagreeing about the same host is
    // worse than either answer alone. The agent-facing documents on this origin — llms.txt, the
    // MCP card — are unaffected: they address a reader who was sent here, not one deciding what to
    // crawl, and that reader is welcome either way.
    // Listable, not only indexable: an app with no description of its own gets no sitemap, and its
    // robots.txt names none (TARGET-089 Y2).
    if (!appSeoListable(app, config)) return next();
    const origin = appOriginFor(req, config);
    const now = new Date().toISOString().split('T')[0];
    // Pages a person reads: the app and its own legal pages. llms.txt, AGENTS.md and sitemap.md
    // are for agents, which find them through the Link headers and llms.txt, and they are nearly
    // the same text on every app origin. Listed here they were 108 thin, near-duplicate URLs to
    // Bing, whose report on aimeat.io said "too many pages with insufficient content" (2026-09-23).
    const legal = legalLinksFor(app, origin).map((l) => l.href).filter((u) => u.startsWith(`${origin}/`));
    const urls = [`${origin}/`, ...legal];
    res.type('application/xml').send([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls.map((u) => `  <url><loc>${u}</loc><lastmod>${now}</lastmod></url>`),
      '</urlset>',
    ].join('\n'));
  });

  router.get(['/.well-known/mcp.json', '/.well-known/mcp/server-card.json'],
    async (req: Request, res: Response, next) => {
    const app = await appForOrigin(req);
    if (!app) return next();
    countDoc(req, app, 'mcp.json');
    const origin = appOriginFor(req, config);
    const tools = await appToolNames(storage, app.ownerGaii, app.filename, config);
    const name = app.manifest?.name ?? app.filename.replace(/\.[^.]+$/, '');
    res.set('Access-Control-Allow-Origin', '*');
    res.json({
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-10-17/server.schema.json',
      // BOTH shapes. server.json (SEP-2127) wants name/description/version at the root; other
      // readers look for serverInfo.name and report the card as having no name without it. The
      // first version of this card carried only the root fields and cost the app origin six points
      // on a scanner that had been passing it — a card is read by whoever reads it, not by the
      // spec. Node card (wellknown.ts) carries both for the same reason.
      protocolVersion: MCP_PROTOCOL_VERSION,
      supportedProtocolVersions: MCP_SERVED_REVISIONS,
      serverInfo: {
        name: `${app.ownerName}/${app.filename}`,
        title: app.manifest?.name ?? app.filename.replace(/\.[^.]+$/, ''),
        version: String(app.versionNumber ?? 1),
      },
      name: `io.aimeat.app/${app.ownerName}/${app.filename}`,
      description: app.manifest?.description
        ?? `${name} — an application published on AIMEAT by ${app.ownerName}.`,
      version: String(app.versionNumber ?? 1),
      // The node's MCP server is where these tools are called; the card names the app so a client
      // that landed on the app's host learns the two identifiers it needs — owner, and an app id
      // WITH its extension. Reading the id off the subdomain drops the extension and every lookup
      // for it misses.
      transport: { type: 'streamable-http', endpoint: `${config.baseUrl}/v1/mcp` },
      authentication: { required: true },
      app: { owner: app.ownerName, app_id: app.filename, origin, tools },
      webmcp: {
        library: `${config.baseUrl}/v1/libs/aimeat-webmcp.js`,
        listing: `${config.baseUrl}/v1/apps/${app.ownerName}/${app.filename}/webmcp`,
        pages: [`${origin}/`],
      },
    });
  });

  // Installable app: the per-app web-app manifest. This is what turns "open the app in a tab"
  // into "put the app behind its own button": a browser that reads it offers to install the app
  // under its OWN name and icon, scoped to its own origin, with no author work — the manifest
  // link is injected at serve time (app-head-meta.ts) the same way every other missing head tag
  // is. A restricted app answers it to a request with the app's access grant (installableAppForOrigin)
  // and the uniform 404 to every other request.
  router.get('/manifest.webmanifest', async (req: Request, res: Response, next) => {
    const found = await installableAppForOrigin(req, res);
    if (!found) return next();
    const { app } = found;
    const apex = config.baseUrl.replace(/\/$/, '');
    const name = app.manifest?.name?.trim() || app.filename.replace(/\.[^.]+$/, '');
    const own = await appIconImage(app);
    // An app with its own icon image wears it everywhere a browser looks: for purpose `any` (the
    // installed icon on a computer and the WebAPK on Android) and for `maskable` (Android's round
    // or squircle crop), and nothing else is listed. Listed after the emoji SVG, it lost: Chrome
    // took the SVG, whose `sizes: any` fits every size, and installed the app with the emoji.
    // An owner who uploads a picture means it as the app's face, so it is the maskable icon too;
    // the icon_upload documentation tells them to keep its subject inside the middle 80 %.
    //
    // Without one: the emoji icon first (it is the app's own face); the apex PNGs after it,
    // because Android's WebAPK minting refuses SVG.
    const icons = own
      ? [
        { src: '/apple-touch-icon.png', sizes: own.sizes, type: own.type, purpose: 'any' },
        { src: '/apple-touch-icon.png', sizes: own.sizes, type: own.type, purpose: 'maskable' },
      ]
      : [
        { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        { src: `${apex}/icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
        { src: `${apex}/icons/icon-512.png`, sizes: '512x512', type: 'image/png' },
      ];
    res.setHeader('Cache-Control', found.restricted ? 'private, no-cache' : 'no-cache');
    res.type('application/manifest+json').send(JSON.stringify({
      id: '/',
      name,
      short_name: name.length <= 12 ? name : name.slice(0, 12).trim(),
      description: app.manifest?.description
        ?? `${name} — an application published on AIMEAT by ${app.ownerName}.`,
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#FAFAF8',
      theme_color: '#FAFAF8',
      icons,
    }));
  });

  // The app's icon as an SVG: its manifest emoji on the house light ground. The emoji is OWNER
  // INPUT landing in an XML document, so it is truncated by CODE POINT (a string slice can cut a
  // surrogate pair in half, which is invalid XML) and entity-escaped; with text/svg served under
  // a no-script CSP, the worst a hostile value can be is a strange-looking icon.
  router.get('/icon.svg', async (req: Request, res: Response, next) => {
    const found = await installableAppForOrigin(req, res);
    if (!found) return next();
    const { app } = found;
    const raw = Array.from((app.manifest?.icon ?? '').trim()).slice(0, 8).join('') || '♥';
    const safe = escapeHtml(raw);
    res.setHeader('Cache-Control', found.restricted ? 'private, max-age=3600' : 'public, max-age=86400');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.type('image/svg+xml').send(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">`
      + `<rect width="512" height="512" fill="#FAFAF8"/>`
      + `<text x="256" y="256" text-anchor="middle" dominant-baseline="central" font-size="300" fill="#E8564A">${safe}</text>`
      + `</svg>`);
  });

  // The app origin's own service worker is NOT here, and could not be: `express.static(publicDir)`
  // is mounted before any route and answers /sw.js with the apex SPA's worker on every host it is
  // asked on. It is served in server-bootstrap/static-files.ts, ahead of that mount, off the marker
  // subdomainMiddleware has already set. Same reasoning as the node's robots.txt, in the other
  // direction: that one had to move LATER so an app origin could answer first.

  // THE APP'S OWN FACE ON A HOME SCREEN. iOS reads the installed icon from `apple-touch-icon` and
  // ignores SVG there, so `/icon.svg` above cannot serve it and every published app installed on an
  // iPhone wore the apex heart. An author who uploads an icon image gets their own; one who has not
  // falls through to `next()`, and app-head-meta points them at the apex PNG exactly as before.
  //
  // No auth for an app anyone with the link can open: it is the same picture the apex serves at
  // /v1/apps/:owner/:filename/icon. A restricted app answers it with the app's access grant, like
  // the manifest that names it.
  router.get('/apple-touch-icon.png', async (req: Request, res: Response, next) => {
    const found = await installableAppForOrigin(req, res);
    if (!found) return next();
    const icon = await appIconImage(found.app);
    if (!icon) return next();
    sendIconImage(res, icon, found.restricted);
  });

  // The browser tab's icon. No app page links an icon of its own unless its author wrote one, so
  // the browser asks /favicon.ico, which answered the node's heart (routes/bootstrap.ts) on every
  // app origin, also for an app with its own icon image. Such an app answers its picture here;
  // every other request falls through to the node's heart as before.
  router.get('/favicon.ico', async (req: Request, res: Response, next) => {
    const found = await installableAppForOrigin(req, res);
    if (!found) return next();
    const icon = await appIconImage(found.app);
    if (!icon) return next();
    sendIconImage(res, icon, found.restricted);
  });

  // One SOURCE, three shapes. Pointing all of these at the Agent Face was one document too few:
  // llms.txt is asked for a blockquote summary and link lists, sitemap.md for links, AGENTS.md for
  // installation/configuration/usage sections, and the face is prose with none of those shapes.
  // The face is still the substance inside each — src/services/app/agent-surfaces.ts wraps it.
  router.get(['/AGENTS.md', '/agents.md'], async (req: Request, res: Response, next) => {
    const app = await appForOrigin(req);
    if (!app) return next();
    countDoc(req, app, 'AGENTS.md');
    const face = await buildAppAgentFace(config, storage, app, { readerIp: req.ip });
    const tools = await appToolNames(storage, app.ownerGaii, app.filename, config);
    sendMarkdown(res, appAgentsMd(config, app, appOriginFor(req, config), tools, face?.markdown));
  });

  router.get('/sitemap.md', async (req: Request, res: Response, next) => {
    const app = await appForOrigin(req);
    if (!app) return next();
    sendMarkdown(res, appSitemapMd(config, app, appOriginFor(req, config)));
  });

  // The app root's markdown mirror, on both paths a reader might form: `/.md` (page URL + `.md`,
  // which is what a scanner constructs) and `/index.md`. Same document the root serves under
  // `?format=md`, so there is one surface and two ways in.
  router.get(['/.md', '/index.md'], async (req: Request, res: Response, next) => {
    const app = await appForOrigin(req);
    if (!app) return next();
    const face = await buildAppAgentFace(config, storage, app, { readerIp: req.ip });
    res.set('Link', `<${appOriginFor(req, config)}/>; rel="canonical"`);
    sendMarkdown(res, appRootMirrorMd(config, app, appOriginFor(req, config), face?.markdown));
  });
}
