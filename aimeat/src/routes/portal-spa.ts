/**
 * @file portal-spa.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Serving the SPA shell: the per-process build stamp that busts the browser's ES
 *   module cache, the public site-link block handed to the page, the shell server itself, and the
 *   public/ file locator every page route uses to find its HTML.
 *
 *   Extracted from portal.ts unchanged when that file passed the 800-line ceiling. A pure move:
 *   the functions, their comments and their behaviour are the same, and the tests that proved them
 *   still do. `resolvePublicFile` travels with them because it resolves paths RELATIVE TO THIS
 *   DIRECTORY — it works from here only because portal-spa.ts is portal.ts's sibling.
 *
 * @structure
 *   - PROCESS_BUILD_ID    — the process's own start stamp (GET /v1/build)
 *   - BUILD_ID            — the served pages' cache-busting stamp, named after the code
 *   - publicSiteLinks()   — the site-link block injected as window.__SITE
 *   - serveSpa()          — the shell, with head metadata, nonces and cache busting
 *   - stampAssets()       — each importmap module and stylesheet link gets its file's content tag
 *   - resolvePublicFile() — locate a file under public/ from src/ or dist/
 * @usage
 *   const spaPath = resolvePublicFile('spa.html');
 *   if (spaPath) serveSpa(res, spaPath, config, '/v1/glossary');
 * @version-history
 *   v1.21.0 — 2026-12-26 — window.__SITE says `frontPageView: 'focus'` when the operator chose the new
 *     front page for visitors (site.front_page_view).
 *   v1.21.0 — 2026-12-27 — window.__SITE.publicReports: the footer then links to the page that takes a report.
 *   v1.20.1 — 2026-12-26 — A `$` in the operator's site links or themes is written as it is (security review portion 77).
 *   v1.20.0 — 2026-12-22 — On the shared app host the shell answers with a redirect to the same page on the node.
 *   v1.19.0 — 2026-12-02 — The shell's stylesheet links are joined, run by run, into one file each
 *     (utils/stylesheet-bundle.ts): a first visit made 273 stylesheet requests. The modules the shell
 *     imports at run time point at the build's bundles (utils/module-bundle.ts): 152-441 modules.
 *   v1.18.1 — 2026-11-28 — window.__SITE says `anonymous: true` when the node gives the shared
 *     anonymous identity its read scopes (config.anonymousMode), so a view asks for that identity
 *     only where a read with it can succeed.
 *   v1.18.0 — 2026-11-10 — The modules only a relative import reaches join the importmap (utils/
 *     relative-modules.ts) and get their content tag, so the browser keeps them as it keeps the rest:
 *     555 modules that were revalidated on every page load, level after level of the import graph.
 *   v1.17.0 — 2026-11-09 — isCurrentAssetTag(): whether a requested `?v=` is the file's current content
 *     tag, so the static server can let the browser keep that address for good.
 *   v1.16.0 — 2026-11-06 — stampAssets() tags each importmap module and stylesheet with its own
 *     content hash (utils/asset-version.ts) instead of the build stamp, so a deploy changes the
 *     address of the files that changed and of no other. The build stamp stays the fallback for a
 *     path with no file under public/ (TARGET-090 Y2: 4 515 .js addresses with a `?v=` tag sat in
 *     Search Console as "Crawled, currently not indexed", a new set after every release).
 *   v1.15.0 — 2026-11-04 — BUILD_ID names the code (a clean stamped build's commit and built_at), so
 *     a restart on the same build no longer reloads every open page; PROCESS_BUILD_ID keeps the
 *     per-process stamp for GET /v1/build (codebase analysis 2026-11-03, item A7).
 *   v1.14.0 — 2026-11-03 — serveSpa() sets the session hint cookie on a request that carries the refresh
 *     cookie and no hint (restoreSessionHint), so a session from before the hint restores at boot.
 *   v1.13.0 — 2026-10-31 — A step of signing in (data/sign-in-steps.ts) is served with the static footer
 *     hidden on every node: the store's sign-in window showed the developer links (v27 follow-up B).
 *   v1.12.0 — 2026-10-30 — The static footer follows site.dev_links (devLinksShown()): 'auto' keeps
 *     the customer's-node rule below, 'show' and 'hide' decide for the node.
 *   v1.11.0 — 2026-10-29 — On a customer's node (site.purchase_plan) the static agent-facing footer is
 *     hidden: still in the markup for a reader without JavaScript, not shown to the buyer.
 *   v1.10.0 — 2026-10-18 — The build watch is an event: window.__BUILD_ID and live-updates.js
 *     watchBuild() (the stream's `hello` names the build) replace the fetch of /v1/build every 60 s
 *     and on every return to the tab (Jouni, 2026-10-18: live data is an event, never a poll).
 *   v1.9.0 — 2026-10-17 — A node set to signed-in content access gets a shell without the built
 *     page head (a person's portfolio, an app's name) and without the live page body, and
 *     window.__SITE says `contentAccess: 'signed-in'` so the shell offers a sign-in (plan
 *     doc-mvcn6c7e4e5q V1).
 *   v1.8.0 — 2026-10-03 — The shell links /v1/themes/fonts.css?v=<hash> after the base faces when the
 *     operator has added a face (the font manager).
 *   v1.7.0 — 2026-10-03 — The build watchdog runs in the top window only: a framed shell (the design
 *     lab's previews, Themes & Styles) is reloaded with its parent, and dozens of frames each polling
 *     /v1/build added their requests to a page that had already run out of them.
 *   v1.6.0 — 2026-09-30 — A route with no registry page gets <meta name="robots" content="noindex, follow">.
 *   v1.5.0 — 2026-09-24 — The shell carries window.__AIMEAT_THEMES (Themes & Styles) before its first
 *     paint: the offered themes, their styles and each theme's own stamped sheet.
 *   v1.4.0 — 2026-09-24 — serveSpa() takes the page's live markdown (apps, change log, members, help)
 *     and appends it to the authored body, for readers that do not run JavaScript (Bing).
 *   v1.3.0 — 2026-09-23 — stampAssets(): the build stamp reaches every first-party stylesheet, not
 *     only the view sheets, theme.css and margin-pattern.css (new markup met an old poster.css and
 *     old component sheets in a browser and broke the home).
 *   v1.2.0 — 2026-09-11 — serveSpa() puts the registry page's authored body into the shell
 *     (utils/page-body.ts). The head had described each page correctly since July while the body
 *     stayed the same 203 characters on all of them, which is what a reader that does not run
 *     JavaScript actually got: twelve addresses, one near-empty document.
 *   v1.1.0 — 2026-08-29 — The build stamp reaches /css/margin-pattern.css as well as theme.css.
 *   v1.0.0 — 2026-08-25 — Extracted from portal.ts (line ceiling)
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AimeatConfig } from '../config.js';
import { getSoftwareVersion } from '../utils/version.js';
import { themeSnapshot } from '../services/themes/service.js';
import { fontsSheetHref } from '../services/themes/font-registry.js';
import { findPublicPage, type PublicPage } from '../data/public-pages.js';
import { injectPageHead, injectSiteHead } from '../utils/page-head.js';
import { injectPageBody } from '../utils/page-body.js';
import { signedInOnly } from '../config/visibility.js';
import { restoreSessionHint } from '../services/owner/session.js';
import { buildGlossaryBody } from './glossary.js';
import { SIGN_IN_STEP_PATHS } from '../data/sign-in-steps.js';
import { pageBuildId, runningBuild } from '../utils/build-stamp.js';
import { publicAssetVersioner, type AssetVersioner } from '../utils/asset-version.js';
import { relativeModulePaths, addModulesToImportmap } from '../utils/relative-modules.js';
import { bundleStylesheets } from '../utils/stylesheet-bundle.js';
import { bundledImportmap } from '../utils/module-bundle.js';

/**
 * The site-link block handed to the browser, with empty entries dropped so the injected
 * object only names what this node actually has. Consumers check for presence, so an
 * absent key and an empty string mean the same thing — dropping them keeps the payload
 * small and makes "not configured" unambiguous in devtools.
 *
 * Everything here is already public (they are links printed on public pages). No secret,
 * no internal id, and no operator field beyond the contact details the operator chose to
 * publish may be added to this object — it ships to every anonymous visitor.
 */
function publicSiteLinks(config: AimeatConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config.siteLinks)) {
    if (typeof value === 'string' && value.trim() !== '') out[key] = value.trim();
  }
  // The contact list travels as-is when it has anyone in it. Every field of it is already
  // printed on the public pages, so nothing here is newly disclosed by the injection.
  if (config.siteLinks.contacts.length > 0) out.contacts = config.siteLinks.contacts;
  return out;
}

/**
 * Whether the footer shows the developer links: site.dev_links, where 'auto' hides them on a customer's
 * node. A step of signing in never shows them, whatever the setting: the store's sign-in window showed
 * them to a buyer who had come to sign in (Jouni, 2026-10-31, v27 follow-up B).
 */
function devLinksShown(config: AimeatConfig, routePath?: string): boolean {
  if (routePath && SIGN_IN_STEP_PATHS.has(routePath)) return false;
  const mode = config.siteLinks.devLinks ?? 'auto';
  return mode === 'auto' ? !(config.siteLinks.purchasePlan ?? '').trim() : mode === 'show';
}

const __dirname_portal = dirname(fileURLToPath(import.meta.url));

/**
 * The process's own stamp: its start time in base 36. GET /v1/build answers it as `build` (and its
 * time as `started_at`), so two calls that answer two values reached two processes.
 */
export const PROCESS_BUILD_ID = Date.now().toString(36);

/**
 * The stamp the served pages carry: a query-string version on all first-party ES module and
 * stylesheet URLs, and the build the live stream's `hello` names (routes/sse.ts). New code busts
 * the browser's ES-module cache, because browsers keep modules in the module registry for the
 * whole session whatever the HTTP headers say.
 *
 * It names the code (utils/build-stamp.ts pageBuildId): a clean stamped build answers the same
 * value in every process and after every restart, so a restart on the same code, or a stream that
 * lands on the standby, does not reload every open page. A source checkout and a dirty build keep
 * the per-process value, so a restart there still busts the cache.
 */
export const BUILD_ID = pageBuildId(runningBuild(), PROCESS_BUILD_ID);

/**
 * The content tag of each first-party file the shell links. Frozen exactly when BUILD_ID names the
 * code: a clean stamped build's public/ does not change under the running process, so a file is
 * hashed once. Anywhere else the size and mtime are checked per page load, so an edit in a source
 * checkout reaches the next reload.
 */
const assetVersionOf: AssetVersioner = publicAssetVersioner(BUILD_ID !== PROCESS_BUILD_ID);

/**
 * True when `tag` is the current content tag of the public file at `urlPath`, the tag the shell
 * stamps on it. Such an address names those bytes and no others, so the static server lets the
 * browser keep it for good (server-bootstrap/static-files.ts). A tag that is not the file's current
 * one (a page from before a deploy asking for an old address) answers false, so new bytes are never
 * kept under an old address.
 */
export function isCurrentAssetTag(urlPath: string, tag: string): boolean {
  return tag.length > 0 && assetVersionOf(urlPath) === `?v=${tag}`;
}

/**
 * Serve spa.html with:
 *  - Cache-Control: no-cache so the browser always revalidates the shell
 *  - window.__B injected so dynamic import() calls can append ?v=BUILD_ID
 *  - importmap entries stamped with BUILD_ID so ALL first-party modules
 *    (static + dynamic imports from any view) get fresh URLs after restart
 *  - CSP nonce injected into all script and style tags
 */
export function serveSpa(
  res: import('express').Response,
  spaPath: string,
  config: AimeatConfig,
  /** The route being served, so the head can describe THIS page and not the shell. */
  routePath?: string,
  /**
   * A page BUILT for this request rather than looked up in the registry. One route can serve as
   * many pages as there are people — /v1/portfolio/:username is that case — and the registry
   * cannot hold those, so the caller composes the description and hands it over.
   */
  builtPage?: PublicPage,
  /**
   * Markdown from live data to append to the page's authored body: the apps, the change log, the
   * members (services/portfolio/body-live.ts). The caller awaits it, because this function is sync.
   */
  liveMarkdown?: string,
): void {
  // The shared app host holds no session and gives no document of its own an origin there
  // (middleware/shared-app-host.ts): a page of the node opens on the node, where a person can use it.
  if (res.req?.appOrigin && !res.req.subdomain) {
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, config.baseUrl.replace(/\/$/, '') + res.req.originalUrl);
    return;
  }
  // A session from before the hint cookie gets it on this page load, so the shell restores it at boot.
  if (res.req) restoreSessionHint(res.req, res, config);
  // A node that shows its content to its own accounts only: the shell is served to everybody (a page
  // load carries no session), so it carries no person, app or live list. The page reads its content
  // through the API, which refuses a stranger (middleware/content-access-gate.ts).
  const closed = signedInOnly(config);
  const ownPage = closed ? undefined : builtPage;
  const live = closed ? undefined : liveMarkdown;
  const appOriginEnabled = config.appOriginEnabled && !!config.appHost;
  const v = `?v=${BUILD_ID}`;
  let html = readFileSync(spaPath, 'utf-8');

  // A safety net for absolute https://aimeat.io URLs in the shell: unrewritten, every OTHER node
  // running this software would tell each crawler, unfurler and AI reader that it was aimeat.io.
  // The tags this was written for — og:url, og:image and the two site-level JSON-LD blocks — are
  // config-driven now and injected below, so today it matches nothing. It stays because the
  // failure it prevents is silent and the cost of keeping it is one string scan.
  const canonicalBase = config.baseUrl.replace(/\/$/, '');
  if (canonicalBase !== 'https://aimeat.io') {
    html = html.replaceAll('https://aimeat.io', canonicalBase);
  }

  // Inject CSP nonce into all script and style tags
  const nonce = res.locals.cspNonce as string || '';
  if (nonce) {
    html = html.replace(/<script(?=[ >])/g, `<script nonce="${nonce}"`);
    html = html.replace(/<style(?=[ >])/g, `<style nonce="${nonce}"`);
  }

  // Inject window.__B for dynamic import() cache-busting in spa.html scripts, PLUS the build watch:
  // window.__BUILD_ID names this build, and live-updates.js watchBuild() keeps the page's live
  // stream open, whose every (re)connect begins with the build that answers (routes/sse.ts). A node
  // restarted on new code drops the stream, the reconnect reads a different build, and the page
  // reloads so fresh ES modules are fetched. No F5, and no timer asking /v1/build (Jouni,
  // 2026-10-18: live data is an event, never a poll). Only the top window watches: a shell inside a
  // frame (the design lab's previews) is reloaded with the page around it.
  const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
  const bootScript =
    `window.__B="${v}";` +
    // H-2: when the app origin is provisioned, the frontend opens published apps TOP-LEVEL
    // (the apex inline URL 301s to apps.<domain>) — a clean full page on an isolated origin,
    // no opaque-sandbox overlay. Off → the Phase-0 sandboxed iframe is used instead.
    `window.__APP_ORIGIN_ENABLED=${appOriginEnabled ? 'true' : 'false'};` +
    // This node's own public-page links (its academy, marketplace, proof apps, contact).
    // Injected rather than fetched so the first paint already knows which nav items and
    // sections exist. Empty on a fresh clone, and every consumer treats empty as "absent".
    // `anonymous`: the node gives the shared anonymous identity its read scopes (AIMEAT_ANONYMOUS), so
    // a view may read with it; without it the token POST /v1/auth/anonymous mints holds no scope,
    // and a view that read with it got 403 on every visit.
    // `frontPageView`: the operator's front page for visitors (site.front_page_view), so the first
    // paint draws the right one; absent means the classic one.
    `window.__SITE=${JSON.stringify({ ...publicSiteLinks(config), ...(closed ? { contentAccess: 'signed-in' } : {}), ...(config.anonymousMode ? { anonymous: true } : {}), ...(config.publicReports ? { publicReports: true } : {}), ...(config.frontPageView === 'focus' ? { frontPageView: 'focus' } : {}) })};` +
    // After load, so the importmap in the body has registered and these resolve to the same module
    // instances the views import (one shared stream, not two).
    `window.__BUILD_ID="${BUILD_ID}";` +
    `(function(){if(window.self!==window.top)return;window.addEventListener("load",function(){` +
    `Promise.all([import("/lib/live-updates.js"),import("/js/services/auth.js")])` +
    `.then(function(m){m[0].watchBuild(function(){var s=m[1].getSession();return s&&s.jwt;});})` +
    `.catch(function(){});},{once:true});})();`;
  // A function here and for the themes: they carry the operator's text, and a `$` in a replacement
  // string is a pattern.
  html = html.replace('</head>', () => `<script${nonceAttr}>${bootScript}</script>\n</head>`);

  // A node whose footer hides the developer links (site.dev_links; 'auto' hides them on a customer's
  // node, site.purchase_plan) keeps the agent-facing links in the markup for a reader without
  // JavaScript, and hidden from the person, who reads them as developer material at the foot of every
  // page (UX review 2026-10-29, C, measured on crew26). A sign-in step hides them on every node.
  if (!devLinksShown(config, routePath)) html = html.replace('<footer class="agent-footer">', '<footer class="agent-footer" hidden>');

  // Themes & Styles: which themes this node offers, their styles, the address of each theme's sheet
  // (stamped with its own hash, so an edit reaches the next page load without a restart) and who
  // chooses, before the first paint: the shell's look script reads window.__AIMEAT_THEMES. The
  // snapshot is ThemeService's, refreshed on every theme write and every config change.
  const themesJson = JSON.stringify(themeSnapshot()).replace(/</g, '\\u003c');
  html = html.replace('<!-- __AIMEAT_THEMES__ -->', () => `<script${nonceAttr}>window.__AIMEAT_THEMES=${themesJson};</script>`);
  // The faces the operator added (the font manager), right after the base faces' sheet: the address
  // carries its own hash, so a face added or removed reaches the next page load. None, no link.
  const fontsHref = fontsSheetHref();
  html = html.replace('<!-- __AIMEAT_FONTS__ -->', fontsHref ? `<link rel="stylesheet" href="${fontsHref}">` : '');

  // The node's own identity — its name, description, social image, verification tags and the two
  // site-level JSON-LD blocks — unconditionally, because it is true of every route including the
  // ones with no registry entry. /v1/portfolio/:username is served through here without a
  // routePath and therefore had no head metadata whatsoever.
  html = injectSiteHead(html, config, nonceAttr);

  // Per-route head metadata: one spa.html shell answers ten routes, so the canonical link, the
  // title and the description are stamped per request. Runs second, so a page that describes
  // itself wins over the node-wide fallback just written. Shared with the static info pages.
  const page = ownPage ?? (routePath ? findPublicPage(routePath) : undefined);
  if (page) html = injectPageHead(html, page, config, nonceAttr);
  // A route the registry does not name is a signed-in view or a tool, not a content page: its
  // document is the bare shell titled "AIMEAT". The X-Robots-Tag header (middleware/robots-header.ts)
  // already says noindex; the meta tag says it to a reader that has the HTML without the headers.
  // "follow", so a crawler still follows the links in it.
  else if (config.seoIndexing !== 'off') {
    html = html.replace('</head>', `<meta name="robots" content="noindex, follow">\n</head>`);
  }

  // The page's own words, in the document as SENT rather than only in the one a browser builds.
  // The head above says what the page is; without this the body said nothing, identically, on
  // twelve of the fifteen registry pages. Only for the spa.html shell: /v1/connect, /v1/privacy
  // and /v1/terms come through here as real HTML pages that already carry their own content.
  html = injectPageBody(html, page, config, {
    isShell: spaPath.endsWith('spa.html'),
    // The glossary is the one page whose real body is generated rather than written into the
    // registry: two hundred defined terms from src/data/glossary.ts, the same text its .md mirror
    // serves. Its registry entry is a one-paragraph summary, which would have made the best page
    // on this node one of the thinnest.
    //
    // Live data follows the authored text on the pages that show some: without it the front page
    // gave a crawler 130 words and the change log 105 (Bingbot, 2026-09-23).
    markdown: page?.path === '/v1/glossary'
      ? buildGlossaryBody()
      : live ? `${page?.markdown ?? ''}\n\n${live}` : undefined,
  });

  // Make the running AIMEAT version visible from the page itself — a view-source comment plus a
  // queryable meta tag. Lets anyone confirm which version a node runs (esp. across federation peers)
  // without an API call: View Source, or `document.querySelector('meta[name=aimeat-version]').content`.
  const version = getSoftwareVersion();
  html = html.replace(
    '</head>',
    `<meta name="aimeat-version" content="${version}">\n` +
    `<meta name="aimeat-build" content="${BUILD_ID}">\n` +
    `<!-- AIMEAT v${version} · build ${BUILD_ID} -->\n</head>`,
  );

  // The modules only a relative import reaches join the importmap, so they are tagged and kept by the
  // browser like the rest (utils/relative-modules.ts).
  html = addModulesToImportmap(html, relativeModulesOf(dirname(spaPath)));
  html = stampAssets(html, v, assetVersionOf);
  // The shell's 271 stylesheet links become a few: each run of consecutive sheets is one file
  // (utils/stylesheet-bundle.ts), served at /css/bundle/<hash>.css by server-bootstrap/static-files.ts.
  html = bundleStylesheets(html, dirname(spaPath));
  // The modules the shell imports at run time point at the build's bundles (utils/module-bundle.ts,
  // scripts/bundle-spa.mjs), so a page loads a dozen or two files instead of hundreds.
  html = bundledImportmap(html, dirname(spaPath));

  res.setHeader('Cache-Control', 'no-cache');
  res.type('text/html').send(html);
}

/**
 * The relatively imported modules of the public directory, scanned once per process: the files under
 * public/ change only with a deploy, and a module added in a source checkout without a restart is
 * loaded untagged, as every relative import was before, which is slower and never wrong.
 */
const relativeModules: { dir: string; paths: string[] } = { dir: '', paths: [] };
function relativeModulesOf(publicDir: string): string[] {
  if (relativeModules.dir !== publicDir) {
    relativeModules.paths = relativeModulePaths(publicDir);
    relativeModules.dir = publicDir;
  }
  return relativeModules.paths;
}

/**
 * A version tag on each of the shell's first-party assets: every importmap module and every
 * stylesheet link, so a deploy serves new CSS together with the new markup that needs it.
 *
 * The tag is the file's own content hash when `versionOf` knows the file, and `v` (the build stamp)
 * otherwise. A content tag changes only when the file does, so an unchanged module keeps its address
 * across deploys and neither a browser nor a crawler fetches it again (TARGET-090 Y2). Every module
 * the shell loads goes through the importmap, the views' dynamic imports included (public/spa.html
 * ROUTES), so one module has one address and one instance.
 */
export function stampAssets(html: string, v: string, versionOf: AssetVersioner = () => null): string {
  const tagFor = (path: string): string => versionOf(path) ?? v;

  // Every importmap value that is a local path ("/..."), so a new importmap entry is tagged without
  // touching this code.
  html = html.replace(
    /("imports"\s*:\s*\{)([\s\S]*?)(\})/,
    (_match, prefix, entries, suffix) => {
      const stamped = entries.replace(
        /:\s*"(\/[^"?]+\.(?:js|mjs))"/g,
        (_m: string, path: string) => `: "${path}${tagFor(path)}"`,
      );
      return prefix + stamped + suffix;
    },
  );

  // EVERY first-party stylesheet link: the view sheets, the shell's own sheets (theme, poster,
  // dialog, ...), the component sheets and /lib. Until 2026-09-23 only the view sheets, theme.css and
  // margin-pattern.css were stamped, so a browser could keep the old poster.css and component sheets
  // beside new markup that needed the new ones. A second origin ("//...") is left alone.
  html = html.replace(
    /(<link rel="stylesheet" href=")(\/(?!\/)[^"?]+\.css)(")/g,
    (_m: string, open: string, path: string, close: string) => `${open}${path}${tagFor(path)}${close}`,
  );
  return html;
}

/** Resolve a file from public/ directory (works from both src/ and dist/). */
export function resolvePublicFile(filename: string): string | null {
  const candidates = [
    join(__dirname_portal, '..', '..', 'public', filename),      // dev: src/routes/../../public
    join(__dirname_portal, '..', '..', '..', 'public', filename), // dist: dist/src/routes/../../../public
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}
