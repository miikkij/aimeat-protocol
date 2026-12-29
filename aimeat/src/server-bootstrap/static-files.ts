/**
 * @file static-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Wires static asset serving (CSP nonce, public/ via express.static,
 *   locales/, PWA assets) onto the Express app. Also redirects direct access to
 *   the underlying `.html` files of any templated page (privacy, connect) to
 *   the canonical `/v1/...` route, so users and search engines never see a
 *   page with unresolved `{{placeholder}}` tokens.
 * @structure
 *   - setupStaticFiles() -- main entry, applied during server bootstrap
 *   - STATIC_HTML_REDIRECTS -- map of legacy .html paths to canonical /v1/ routes
 * @version-history
 *   v1.24.0 -- 2026-12-29 -- The SPA's frame-src names the origin of the signage screen the operator set
 *     (site.signage_url). A screen that is not one of this node's apps was blocked, so its frame stayed empty.
 *   v1.23.3 -- 2026-12-26 -- A file asked for with an address that is no URL, or with empty path
 *     segments, is served with no-cache: the cache header's callback no longer throws on it, and only
 *     addresses the shell writes reach the content tag cache.
 *   v1.23.2 -- 2026-12-23 -- The Spanish privacy and terms templates answer 301 to /v1/privacy/es and
 *     /v1/terms/es like their siblings.
 *   v1.23.1 -- 2026-12-23 -- /connect.es.html, the Spanish connect page's template, answers 301 to
 *     /v1/connect/es like its siblings.
 *   v1.23.0 -- 2026-12-11 -- /locales/<lang>.json?part=first|rest (locale-parts.ts): the SPA draws a
 *     public page with the first part and fetches the rest after the paint. A request without `part`
 *     is the whole file, as before.
 *   v1.22.0 -- 2026-12-02 -- GET /css/bundle/<hash>.css serves the shell's joined stylesheets
 *     (utils/stylesheet-bundle.ts), immutable for a year; the build's module bundles under /bundle/
 *     (scripts/bundle-spa.mjs) are kept the same way, and their manifest is read at start.
 *   v1.21.0 -- 2026-12-02 -- WebKit before 16.4 (utils/old-webkit.ts) gets blob: in script-src: the
 *     import map polyfill spa.html loads for it runs modules from blob: URLs, and that WebKit does not
 *     give them the nonce. Every other browser's policy is unchanged.
 *   2026-12-01 — On an app's own address (req.appDomain) Strict-Transport-Security goes without
 *     includeSubDomains: the domain is its owner's, not the node's (services/app-domains/).
 *   v1.20.0 -- 2026-11-22 -- The GET /app-catalog.html route and its own CSP are removed with the old
 *     page; the app catalogue is the SPA view at /v1/appcat.
 *   v1.19.0 -- 2026-11-15 -- /not-found.html, the not-found page's template (middleware/not-found-page.ts),
 *     answers 301 to `/` like the other templates.
 *   v1.18.0 -- 2026-11-10 -- /sw-offline.js on an app origin: the worker of an app that opens with
 *     no connection (src/static/app-sw-offline.js). /sw.js is unchanged.
 *   v1.17.0 -- 2026-11-09 -- A .js, .mjs or .css file asked for under its current content tag
 *     (`?v=`, portal-spa.ts isCurrentAssetTag) is `public, max-age=31536000, immutable`: a returning
 *     visitor's browser no longer asks again about every module before drawing (about 2 s per page
 *     view on aimeat.io). Any other address of the same file stays no-cache with its ETag.
 *   v1.16.0 -- 2026-11-04 -- The node's own pages allow scripts from the node only: cdnjs.cloudflare.com
 *     and cdn.jsdelivr.net leave script-src, since no node page loads from them (codebase analysis
 *     2026-11-03, item A13). The App Catalog's own policy is unchanged.
 *   v1.16.0 -- 2026-11-06 -- /index.html on the apex answers 301 to `/` (TARGET-091 Y2); it was a 404
 *     that Google had found.
 *   v1.15.1 -- 2026-10-31 -- A .md file under public/ is no-cache with an ETag like JS, CSS and
 *     HTML: the help page's text stayed a week old in the browser after an update.
 *   v1.15.0 -- 2026-10-31 -- /locales is no-cache with an ETag, as the JS and CSS are: a reload
 *     costs a 304, and an edited locale file is read at once (v27 P7).
 *   v1.14.0 -- 2026-10-16 -- The SPA's frame-src names the page host (config.pageHost), where an HTML
 *     page of a workspace runs in its frame (routes/page-host.ts).
 *   v1.13.1 -- 2026-09-26 -- /app-frame-core.js, the module /app-frame.js imports (shared with the App
 *     Catalog's preview), is served with no-cache like the script that imports it.
 *   v1.13.0 -- 2026-09-25 -- The isolated frame (audit A7-1): /app-frame.js, the script of the page
 *     that holds an app on a node several people share, is served with no-cache, so a node update
 *     reaches the next open instead of the next day; and every /lib/ file answers any origin, because
 *     an app in that frame has an opaque origin and its module imports, wasm and JSON fetches from
 *     /lib/ are cross-origin requests (fonts already answered any origin).
 *   v1.12.0 -- 2026-09-08 -- The three inline path-candidate lists move to asset-dirs.ts, and the
 *     static/ one gains the location the PACKAGE carries it at. public/ and locales/ keep their
 *     directory name in the build, so one candidate answered for both the dev tree and the
 *     package; src/static is copied to dist/static, so the same candidate read dist/src/static
 *     and no npm-installed node has ever served /app-catalog.html, /manifest.json,
 *     /app-silent.html or /app-login.js. Measured on aimeat@3.13.1 in production.
 *   v1.7.0 -- 2026-08-29 -- The CSP drops fonts.googleapis.com from style-src and fonts.gstatic.com
 *     from font-src: every face is self-hosted under /lib/fonts now and no page links the CDN.
 *   v1.6.0 -- 2026-08-23 -- The silent SSO bridge is framable from a company address too. The
 *     frame-ancestors list enumerated the app and portfolio families, and the co family is a
 *     SIBLING of the app one rather than a child, so an app served as a company's front page
 *     rendered and could not sign anybody in: the bridge iframe was blocked and the only sign of it
 *     was a console line. Third place to learn this after the two grant doors.
 *   v1.0.0 -- pre-2026-05 -- Initial static file bootstrap with /wizard.html redirect
 *   v1.1.0 -- 2026-05-29 -- Add 301 redirects for /privacy.html, /privacy.fi.html,
 *     /connect.html, /connect.fi.html to their /v1/ canonical routes so the
 *     {{placeholder}}-tokenised raw templates are never served directly.
 *   v1.2.0 -- 2026-05-29 -- Add /terms.html, /terms.fi.html to the redirect map
 *     for the new Terms of Service template pages.
 *   v1.3.0 -- 2026-06-20 -- H-2: when the app origin is enabled, add it to the SPA +
 *     app-catalog `frame-src` so the sandboxed app viewer can frame the app origin
 *     (the apex inline URL 301s there); otherwise frame-src 'self' blocks the launch.
 *   v1.4.0 -- 2026-06-20 -- H-2: inject window.__APP_ORIGIN_ENABLED into app-catalog.html so
 *     it opens published apps top-level on the app origin (clean full page) when provisioned.
 *   v1.5.0 -- 2026-06-20 -- H-2 seamless SSO: serve /app-silent.html (the silent bridge) framable
 *     only by *.appHost (frame-ancestors + drop X-Frame-Options); /app-login.js + /app-silent.js
 *     ride the normal static handler.
 *   v1.6.0 -- 2026-06-26 -- Serve /spa.html via serveSpa (CSP-nonce + importmap/build stamping)
 *     before express.static. The raw static file has no per-script nonce, so the strict
 *     nonce-based CSP blocked all its inline scripts and a direct hit on /spa.html booted to a
 *     blank page; now it behaves like the /, /v1/portal, /v1/admin SPA routes.
 *   v1.8.0 -- 2026-07-14 -- Serve /auth.md (workos.com/auth.md convention): agent-registration
 *     instructions for this node, built from config (services/node-docs/auth-md.ts), text/markdown,
 *     registered before express.static like robots.txt.
 *   v1.7.0 -- 2026-07-14 -- Serve /robots.txt with the Content Signals Policy directive
 *     (contentsignals.org), operator-overridable via AIMEAT_CONTENT_SIGNAL ('off' removes it).
 *   v1.9.0 -- 2026-07-25 -- Access-Control-Allow-Origin: * on font files (woff2/ttf/otf): font
 *     fetches are CORS-gated even between our own subdomains, so published apps on
 *     <name>.apps.<domain> could never load /lib/fonts/* from the apex and silently fell back
 *     to system faces (visible since the fonts pack; blocking for the theme-system faces).
 *   v1.10.0 -- 2026-08-21 -- Explicit dotfile guard: 403 any request with a dotfile path segment
 *     (.env/.env~/.git/.htpasswd/...) before every static handler and route, plus dotfiles:'deny'
 *     on all three static mounts as config hygiene. serve-static's own 'deny' 403 is swallowed by
 *     the default fallthrough (calls next() -> JSON 404), so refusal is enforced in the guard where
 *     it is visible and testable. /.well-known/* (agent discovery, ACME) is the one allowed exception.
 *     Defense-in-depth for a node run without the apex nginx dotfile deny, or a mis-scoped static root.
 *   v1.11.0 -- 2026-08-23 -- Exempt the exact path `/.md` too: it is the ROOT page's markdown mirror
 *     (a scanner appends `.md` to a page URL, so the root's is `/.md`), a legitimate discovery URL
 *     the dotfile guard was 403ing. The mirror router 404s anything it does not recognise, and it is
 *     the only dotfile-shaped mirror, so the exact-path carve-out is safe. e2e-agent-readiness.
 */
import express from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AimeatConfig } from '../config.js';
import { serveSpa } from '../routes/portal.js';
import { isCurrentAssetTag, BUILD_ID, PROCESS_BUILD_ID, resolvePublicFile } from '../routes/portal-spa.js';
import { buildAuthMd } from '../services/node-docs/auth-md.js';
import { resolveAssetDir } from './asset-dirs.js';
import { localePartsHandler } from './locale-parts.js';
import { appOriginServiceWorker, appOriginOfflineWorker } from '../utils/app-sw-source.js';
import { appFrameHostScript, appFrameCoreScript } from '../utils/app-frame-assets.js';
import { pageOriginOf } from '../services/page/html-page.js';
import { lacksImportMaps } from '../utils/old-webkit.js';
import { stylesheetBundle } from '../utils/stylesheet-bundle.js';
import { loadModuleBundles } from '../utils/module-bundle.js';

/**
 * This module's own directory, which is what asset-dirs.ts measures the asset trees against:
 * it differs between the dev tree and the compiled one, and that difference is the whole map.
 */
function resolveServerDir(): string {
  const __filename = fileURLToPath(import.meta.url);
  return dirname(__filename);
}

/**
 * The Content Signals Policy directive (contentsignals.org) served in robots.txt, in its two
 * shipped forms. CONTENT_SIGNAL_DEFAULT is the literal line `public/robots.node.txt` already
 * carries, so it is the one value that needs no rewrite at boot; the other is what
 * AIMEAT_AI_TRAINING=allow pairs to.
 *
 * They live here rather than in config.ts because config.ts is downstream of this module in the
 * import graph on the test-server entry point, and importing a VALUE (rather than a type) from it
 * turns that into a live ESM cycle: `does not provide an export named CONTENT_SIGNAL_DEFAULT`, at
 * boot, on one entry point and not the other.
 */
/** How a module or stylesheet under its current content tag is cached: for a year, never asked again. */
const KEPT_ASSET = 'public, max-age=31536000, immutable';

/** The request asked for a .js, .mjs or .css file under the content tag it has now (`?v=<tag>`). */
function isKeptAsset(res: { req?: { url?: string } }): boolean {
  const url = res.req?.url;
  // This runs in send's file callback, outside Express's error handling: an exception here would end the process.
  if (!url || !URL.canParse(url, 'http://local')) return false;
  const u = new URL(url, 'http://local');
  // The shell tags plain paths only, so an escaped one, or one with an empty segment, is never an
  // address it handed out. The tag cache keeps an entry for each path it is asked about.
  if (!/\.(m?js|css)$/.test(u.pathname) || u.pathname.includes('%') || u.pathname.includes('//')) return false;
  return isCurrentAssetTag(u.pathname, u.searchParams.get('v') ?? '');
}

const CONTENT_SIGNAL_DEFAULT = 'search=yes, ai-input=yes, ai-train=no';
const CONTENT_SIGNAL_TRAINING_ALLOWED = 'search=yes, ai-input=yes, ai-train=yes';

/**
 * Say so at boot when a vendored /lib/ asset the manifest promises is not on disk. These are the
 * files too large for git (see public/lib/vendored-assets.json, `pnpm vendor:libs`), so a deploy
 * that skipped the vendor step serves a 404 for them — and a 404 on a library path is exactly the
 * failure that looks like an app bug for a day. Presence only: hashing 32 MB on every boot is not
 * worth it, and `pnpm check:vendored` verifies content.
 */
function warnAboutMissingVendoredAssets(publicDir: string): void {
  const manifestPath = join(publicDir, 'lib', 'vendored-assets.json');
  if (!existsSync(manifestPath)) return;
  let assets: Array<{ path: string }>;
  try {
    assets = (JSON.parse(readFileSync(manifestPath, 'utf-8')) as { assets?: Array<{ path: string }> }).assets ?? [];
  } catch (err) {
    console.warn(`[static] vendored-assets.json is unreadable: ${(err as Error).message}`);
    return;
  }
  const missing = assets.filter(a => !existsSync(join(publicDir, a.path)));
  if (missing.length === 0) return;
  console.warn(`[static] ${missing.length} vendored /lib asset(s) missing — those paths will 404. Run: pnpm vendor:libs`);
  for (const a of missing) console.warn(`[static]   /${a.path}`);
}

/**
 * The origin of the signage screen the front page frames, as a frame-src source with a space before it,
 * or '' when none is set. Read per request, because the operator changes the setting while the node runs.
 * An address that holds a character with a meaning in a policy (`;`, `,`, `*`) gives nothing.
 */
function signageFrameSrc(config: AimeatConfig): string {
  const address = config.siteLinks?.signage ?? '';
  if (!URL.canParse(address)) return '';
  const { origin } = new URL(address);
  return /^https?:\/\/[a-z0-9.:[\]-]+$/.test(origin) ? ` ${origin}` : '';
}

/**
 * Set up static file serving, CSP headers, locale files, and PWA assets.
 */
/**
 * The node's robots.txt, prepared at boot from public/robots.txt plus the configured content
 * signal. routes-loader registers the route for it, after the subdomain router — see the note where
 * this is assigned. `null` when the node ships no robots.txt file.
 */
export let nodeRobotsTxt: string | null = null;

export function setupStaticFiles(app: express.Express, config: AimeatConfig): void {
  const __dirname = resolveServerDir();

  // H-2: when apps are served from a separate app origin, the SPA must be
  // allowed to FRAME that origin (the sandboxed opaque-origin app viewer loads it), otherwise
  // `frame-src 'self'` blocks the in-app launch. Allow the app host (bare + per-app subdomain,
  // with/without an explicit port) — scheme inherited from baseUrl. Empty when not enabled.
  let appFrameSrc = '';
  if (config.appOriginEnabled && config.appHost) {
    let scheme = 'https';
    // eslint-disable-next-line aimeat/no-silent-catch -- keep https
    try { scheme = new URL(config.baseUrl).protocol.replace(':', ''); } catch { /* keep https */ }
    const h = config.appHost;
    appFrameSrc = ` ${scheme}://${h} ${scheme}://*.${h} ${scheme}://${h}:* ${scheme}://*.${h}:*`;
  }

  // The page frame (routes/page-host.ts): the SPA frames the one page host, where an HTML page of a
  // workspace runs. Its exact origin, never a family. Empty without a page host.
  const pageOrigin = pageOriginOf(config);
  const pageFrameSrc = pageOrigin ? ` ${pageOrigin}` : '';

  // Dev tree, compiled tree, npm install or scaffolded CWD — asset-dirs.ts holds the layouts.
  const publicDir = resolveAssetDir('public', __dirname, process.cwd());
  // Security headers applied to ALL responses (API and static)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (config.baseUrl?.startsWith('https://')) {
      // On an app's own address the domain is its owner's, and includeSubDomains would force HTTPS on
      // every other name under it for a year: only that name gets the header (services/app-domains/).
      res.setHeader('Strict-Transport-Security', req.appDomain ? 'max-age=31536000' : 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Refuse any request whose path has a dotfile segment (.env, .env~, .git/config, .htpasswd, ...)
  // with an explicit 403, before the static handlers. This is the node's own answer to the
  // leftover-.env~ leak class: the apex nginx already 403s these, but a personal node run without
  // that proxy, or behind a mis-scoped static root, would otherwise fall through to the JSON 404 and
  // rely entirely on the proxy. serve-static's own dotfiles:'deny' cannot do this: its 403 is
  // swallowed by the default fallthrough (it calls next() and the request lands on the 404), so the
  // refusal is made here where it is visible and testable.
  //
  // Scope: static assets only. The API namespaces (/v1, /local) do their own, more specific
  // validation -- e.g. /v1/apps returns 400 INVALID_FILENAME for a `../` traversal -- and this
  // guard would otherwise mask that with a generic 403 (a dot-segment also matches `..`). /.well-known
  // is a legitimate dotfile path (agent discovery, ACME). The guard matches a dot only at the start
  // of a path component, so /js/app.js.map and a filename that merely contains a dot are unaffected.
  app.use((req, res, next) => {
    const p = req.path;
    // `/.md` is the ROOT page's markdown mirror (a scanner forms a page's mirror by appending `.md`,
    // so the root's is `/.md`) — a legitimate agent-discovery URL like /.well-known, not a dotfile.
    // The markdownMirrorsRouter 404s anything it does not recognise, so exempting the exact path is
    // safe; it is the only dotfile-shaped mirror (every other page's is `<page>.md`).
    if (p.startsWith('/v1/') || p.startsWith('/local/') || p.startsWith('/.well-known/') || p === '/.md') {
      next();
      return;
    }
    if (/\/\.[^/]/.test(p)) {
      res.status(403).type('txt').send('Forbidden');
      return;
    }
    next();
  });

  // Serve /auth.md — agent-registration instructions (workos.com/auth.md convention) —
  // BEFORE express.static so no static file can shadow it. Built once per boot from config
  // (it only changes with a deploy); the machine-readable companion is the agent_auth block
  // on /.well-known/oauth-authorization-server. text/markdown per the convention.
  const authMd = buildAuthMd(config);
  app.get('/auth.md', (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.type('text/markdown; charset=utf-8').send(authMd);
  });

  if (publicDir) {
    warnAboutMissingVendoredAssets(publicDir);
    // Redirect legacy and template URLs to the canonical route that renders them.
    // The privacy and connect pages, and both llms documents, are TEMPLATES with {{placeholder}}
    // tokens substituted server-side — direct access to the underlying file serves the raw
    // template with unresolved tokens visible to users + search engines. 301-redirect forces
    // everyone through the substituted route.
    //
    // The llms entries are not decorative: both templates live in public/, so express.static was
    // serving /llms-template.txt with its {{BASE_URL}}, {{NODE_ID}} and {{LIBRARY_PACKS_TABLE}}
    // tokens intact, under the 7-day static cache, to anyone who guessed the name.
    const STATIC_REDIRECTS: Record<string, string> = {
      '/wizard.html':               '/v1/setup/wizard',
      '/privacy.html':              '/v1/privacy',
      '/privacy.fi.html':           '/v1/privacy/fi',
      '/privacy.es.html':           '/v1/privacy/es',
      '/terms.html':                '/v1/terms',
      '/terms.fi.html':             '/v1/terms/fi',
      '/terms.es.html':             '/v1/terms/es',
      '/connect.html':              '/v1/connect',
      '/connect.fi.html':           '/v1/connect/fi',
      '/connect.es.html':           '/v1/connect/es',
      '/llms-index-template.txt':   '/llms.txt',
      '/llms-full-template.txt':    '/llms-full.txt',
      '/llms-template.txt':         '/llms-full.txt',
      '/robots.node.txt':           '/robots.txt',
      // The not-found page's template (middleware/not-found-page.ts fills it for a 404).
      '/not-found.html':            '/',
    };
    app.use((req, res, next) => {
      const target = STATIC_REDIRECTS[req.path];
      if (target) {
        const qs = req.url.includes('?') ? req.url.substring(req.url.indexOf('?')) : '';
        res.redirect(301, target + qs);
        return;
      }
      next();
    });

    // Security headers — CSP with per-request nonce, anti-clickjacking, content-type enforcement
    app.use((req, res, next) => {
      // SECURITY P3-2: Generate a per-request nonce for CSP script/style allowlisting
      const nonce = crypto.randomUUID().replace(/-/g, '');
      res.locals.cspNonce = nonce;
      // WebKit before 16.4 has no import maps; the pages load the polyfill there, which runs each
      // module through import() of a blob: URL that this WebKit does not give the nonce. Only that
      // browser gets blob: (utils/old-webkit.ts); every other one keeps the policy without it.
      const blob = lacksImportMaps(req.get('user-agent')) ? ' blob:' : '';
      res.setHeader('Content-Security-Policy', [
        "default-src 'self'",
        // No script host but the node: no page of the node loads a script from a CDN, and a CDN that
        // serves any npm or GitHub content would let one injected tag load a stranger's script past
        // the nonce (codebase analysis 2026-11-03, item A13). Apps and HTML pages set their own CSP.
        `script-src 'self' 'nonce-${nonce}'${blob}`,
        // Every face the node serves is self-hosted under /lib/fonts (2026-08-29); no page links a
        // font CDN any more, so the policy no longer allows one.
        "style-src 'self' 'unsafe-inline'",
        "connect-src 'self' wss: ws:",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        `frame-src 'self' blob: data:${appFrameSrc}${pageFrameSrc}${signageFrameSrc(config)}`,
        "object-src 'none'",
        "base-uri 'self'",
      ].join('; '));
      next();
    });

    // Serve /spa.html through the SPA handler (CSP-nonce + importmap/build-version
    // stamping) BEFORE express.static, which would otherwise return the raw file —
    // and the raw inline scripts have no nonce, so the strict CSP (script-src with
    // 'nonce-…', no 'unsafe-inline') blocks every one of them and the SPA never boots.
    // The portal routes (/, /v1/portal, /v1/admin…) already use serveSpa; this makes
    // a direct hit on /spa.html behave identically. The CSP middleware above has
    // already set res.locals.cspNonce by the time this runs.
    const spaFile = join(publicDir, 'spa.html');
    if (existsSync(spaFile)) {
      app.get('/spa.html', (_req, res) => {
        serveSpa(res, spaFile, config);
      });
    }

    // The directory the shell is read from (routes/portal-spa.ts resolvePublicFile): a built node reads
    // dist/public/spa.html while the static handler below may serve the source public/ (CWD first), so
    // the bundles made from the shell are found and served from the shell's own directory.
    const shellPath = resolvePublicFile('spa.html') ?? spaFile;
    const shellDir = dirname(shellPath);

    // The build's module bundles (scripts/bundle-spa.mjs; utils/module-bundle.ts reads the manifest),
    // named by content hash and kept for good.
    loadModuleBundles(shellDir, BUILD_ID !== PROCESS_BUILD_ID);
    const bundleRoot = resolve(shellDir, 'bundle');
    app.get(/^\/bundle\/[A-Za-z0-9_\-/.]+\.js$/, (req, res, next) => {
      const file = resolve(shellDir, '.' + req.path);
      if (!file.startsWith(bundleRoot + sep) || !existsSync(file)) { next(); return; }
      res.setHeader('Cache-Control', KEPT_ASSET);
      // Relative to the shell's directory: with an absolute path, send() refuses one with a dot
      // directory anywhere in it (a checkout under .worktrees/) as a dotfile.
      res.sendFile(relative(shellDir, file), { root: shellDir }, (err) => { if (err) next(err); });
    });

    // The shell's joined stylesheets (utils/stylesheet-bundle.ts). The address is the content hash, so
    // the browser keeps it for good; a hash this process has not built is rebuilt from the shell.
    app.get('/css/bundle/:file', (req, res, next) => {
      const m = /^([0-9a-f]{16})\.css$/.exec(String(req.params.file));
      const text = m ? stylesheetBundle(m[1], shellPath, shellDir) : undefined;
      if (text === undefined) { next(); return; }
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.type('text/css').send(text);
    });

    // /index.html is the front page's conventional second address. There is no such file, so it
    // answered 404, and Google had found the address (TARGET-091 Y2, Search Console 2026-11-05). One
    // page, one URL: a 301 to `/`. The Location is a constant, never built from the request, so the
    // redirect cannot be pointed anywhere else. On the apex only: an app or a portfolio origin
    // decides what its own /index.html means.
    app.get('/index.html', (req, res, next) => {
      if (req.appOrigin || req.portfolioOrigin) { next(); return; }
      res.redirect(301, '/');
    });

    // The node's robots.txt source, read once per boot (it only changes with a deploy). It carries
    // the safe public default ("search=yes, ai-input=yes, ai-train=no" — matching the per-bot
    // rules: search bots allowed, training crawlers disallowed); AIMEAT_CONTENT_SIGNAL overrides
    // the directive line for operators on a different policy, and 'off' removes it.
    //
    // The file is named robots.node.txt, NOT robots.txt, so that express.static cannot serve it.
    // While it was called robots.txt it was served from disk on every host including app origins,
    // ahead of any route that could have told them apart — so an app's crawl policy was the node's,
    // ending in a Sitemap: line naming a different host. Every /robots.txt answer now comes from a
    // route: app origins from subdomains.ts, the apex from routes-loader.
    const robotsFile = join(publicDir, 'robots.node.txt');
    if (existsSync(robotsFile)) {
      let robotsTxt = readFileSync(robotsFile, 'utf-8');

      // AIMEAT_AI_TRAINING=allow opens the training crawlers: every Disallow between the markers
      // becomes Allow, and the Content-Signal default pairs to ai-train=yes so the two cannot
      // contradict each other. An explicit AIMEAT_CONTENT_SIGNAL still wins over the pairing.
      const trainingAllowed = config.aiTraining === 'allow';
      if (trainingAllowed) {
        robotsTxt = robotsTxt.replace(
          /#AIMEAT-TRAINING-BEGIN[\s\S]*?#AIMEAT-TRAINING-END/,
          (block) => block.replace(/^Disallow: \/$/gm, 'Allow: /'),
        );
      }
      const defaultSignal = trainingAllowed ? CONTENT_SIGNAL_TRAINING_ALLOWED : CONTENT_SIGNAL_DEFAULT;
      const signal = config.contentSignal || defaultSignal;
      if (signal.toLowerCase() === 'off') {
        robotsTxt = robotsTxt.replace(/^Content-Signal:.*\r?\n/m, '');
      } else if (signal !== CONTENT_SIGNAL_DEFAULT) {
        // CONTENT_SIGNAL_DEFAULT is what the file already carries, so it is the one value that
        // needs no rewrite. Anything else — an operator override, or the ai-train=yes pairing
        // above — replaces the line.
        robotsTxt = robotsTxt.replace(/^Content-Signal:.*$/m, `Content-Signal: ${signal}`);
      }

      // The Sitemap line is templated. It used to hardcode aimeat.io, so every other node running
      // this software advertised somebody else's sitemap to every crawler that read it.
      robotsTxt = robotsTxt.replaceAll('{{BASE_URL}}', config.baseUrl.replace(/\/$/, ''));

      // The text is prepared here; the route is registered by routes-loader, after the subdomain
      // router, so a mapped app origin has already answered with its own.
      nodeRobotsTxt = robotsTxt;
    }

    // JS, CSS, and HTML: Cache-Control: no-cache with ETag.
    // The browser revalidates on every load; if the file hasn't changed the server
    // returns 304 Not Modified (no download). When a file changes on disk, the ETag
    // changes and the browser receives the fresh version automatically — no manual
    // cache clearing needed, no hard refresh, works after every server restart.
    // Static assets (images, fonts, etc.) keep the 7-day cache — they rarely change.

    /**
     * AN APP ORIGIN GETS ITS OWN SERVICE WORKER, and it has to be decided HERE.
     *
     * A push subscription belongs to an origin. Without a worker of its own, a published app could
     * only ever be notified through the node's pages, wearing the node's name and icon, and on iOS
     * that is permanent: Safari ignores the icon inside a payload and takes it from whichever app
     * the notification came from. The apex worker cannot stand in — public/sw.js carries the SPA's
     * share-target intake, its offline page and its caches, none of which belong on somebody else's
     * app, and a worker registered at an app origin's root controls that whole origin.
     *
     * Before the mount below, because `express.static` answers /sw.js with the apex worker on every
     * host it is asked on, so a route registered later never sees the request. `req.appOrigin` is
     * already set: subdomainMiddleware runs ahead of this function, and it is the normalized marker
     * rather than a header, so it cannot be claimed by a caller. The apex falls through untouched.
     *
     * Not cached: a worker a browser holds forever is a fix nobody receives.
     */
    app.get('/sw.js', (req, res, next) => {
      if (!req.appOrigin) { next(); return; }
      const source = appOriginServiceWorker();
      if (!source) { next(); return; }
      res.setHeader('Cache-Control', 'no-cache');
      res.type('application/javascript').send(source);
    });

    /**
     * THE WORKER OF AN APP THAT OPENS WITH NO CONNECTION, on an app origin only. /sw.js above stays
     * what it is, with no fetch handler, for every app that does not ask: this second file is the
     * push worker plus a kept copy of the app's own page, and only the served library aimeat-offline
     * registers it, for a page that declares <meta name="aimeat-offline" content="shell">. The apex
     * has no such file and falls through to a 404. Not cached, for the reason given above.
     */
    app.get('/sw-offline.js', (req, res, next) => {
      if (!req.appOrigin) { next(); return; }
      const offlineSource = appOriginOfflineWorker();
      if (!offlineSource) { next(); return; }
      res.setHeader('Cache-Control', 'no-cache');
      res.type('application/javascript').send(offlineSource);
    });

    app.use(express.static(publicDir, {
      maxAge: '7d',
      etag: true,
      lastModified: true,
      // Never serve a dotfile from the static root. The visible 403 is enforced by the dotfile guard
      // registered above (serve-static's own 'deny' 403 is swallowed by fallthrough); this keeps the
      // option correct as config hygiene so the static layer never treats a dotfile as a real file.
      dotfiles: 'deny',
      setHeaders: (res, filePath) => {
        // Markdown too: the help page's text (public/help/help.<lang>.md) is fetched without the
        // build id, so a 7-day cache kept the old text in a browser for a week after an update.
        // A module or stylesheet asked for under its current content tag (`?v=`, stamped by the shell)
        // is kept by the browser for good: the address changes whenever the bytes do. Before
        // 2026-11-09 every one was no-cache, and a returning visitor's browser asked again about each
        // of the 376 files of aimeat.io's front page (454 on the Home, 859 on a Settings page) before
        // it drew anything: about 2 s per page view. Anything else stays no-cache with its ETag.
        if (/\.(js|css|html|md)$/.test(filePath)) {
          res.setHeader('Cache-Control', isKeptAsset(res) ? KEPT_ASSET : 'no-cache');
        }
        // A /lib/ asset whose directory pins a FULL version (ffmpeg-core@0.12.6/) can never change
        // under that path — the vendoring policy ships even a patch bump as a new directory — so it
        // is cacheable for a year. This is what makes a 32 MB wasm core usable: without it the
        // browser refetches it on every visit. Deliberately not applied to major-only pins
        // (pdfjs@6/, chartjs@4.js), where minor updates DO land in place and must revalidate.
        if (/[/\\]lib[/\\][^/\\]+@\d+\.\d+\.\d+[/\\]/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
        // Fonts are CORS-gated by the font-fetch spec even between our own subdomains: a published
        // app on <name>.apps.<domain> loads /lib/aimeat-theme.css (or /lib/fonts.css) from the apex,
        // and without this header the browser refuses every woff2 — apps silently fell back to
        // system faces since the fonts pack shipped. Public static assets; wildcard is correct.
        //
        // Every /lib/ file too: an app in the isolated frame (audit A7-1) has an opaque origin, so a
        // module import, a wasm fetch or a JSON read of /lib/ is a cross-origin request from it, and
        // without this header the browser refuses the answer. The same public files, no credential.
        if (/\.(woff2?|ttf|otf)$/.test(filePath) || /^lib[/\\]/.test(relative(publicDir, filePath))) {
          res.setHeader('Access-Control-Allow-Origin', '*');
        }
      },
    }));
  }

  // Serve locale files at /locales/*.json (used by SPA i18n module). No-cache with an ETag, as the
  // JS and CSS are: the browser asks again on every page view and gets 304 with no body while the
  // file is unchanged, and a changed file is read at once. With max-age 1h and the build id as the
  // key (public/js/i18n.js), a locale edit stayed invisible for an hour on a node that was not
  // restarted; with the old per-load key, every view downloaded both 2 MB files (v27 P7).
  const localeDir = resolveAssetDir('locales', __dirname, process.cwd());
  if (localeDir) {
    app.use('/locales', localePartsHandler(localeDir));
    app.use('/locales', express.static(localeDir, {
      dotfiles: 'deny',
      etag: true,
      setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); },
    }));
  }

  // PWA manifest + silent-bridge pages. The service worker is NOT here: /sw.js
  // resolves to public/sw.js, which the public/ mount above serves first. The list this reads
  // used to name only src/static, which the package does not carry: see asset-dirs.ts.
  const pwaStaticDir = resolveAssetDir('static', __dirname, process.cwd());
  if (pwaStaticDir) {
    // H-2 seamless SSO: the silent bridge page must be FRAMABLE by app origins (a hidden iframe
    // inside an app), so override the global X-Frame-Options: SAMEORIGIN and pin frame-ancestors
    // to the app host family (*.appHost) — plus the portfolio host family when the portfolio
    // origin is enabled (standalone portfolios use the same silent bridge for members data), plus
    // the company host family when the company origin is enabled. Never framable by anything else.
    //
    // THE CO FAMILY IS A SIBLING, NOT A CHILD. `deriveCoHost` rewrites the leading label, so
    // `acme.co.<apex>` never matched `*.apps.<apex>` and this list is the THIRD place that had to
    // learn it: the grant doors were fixed on 2026-08-23 and an app at a company address still met
    // "Framing violates frame-ancestors" in the console, with the page rendering and the sign-in
    // button doing nothing. Found by driving a browser, which is the only place a blocked frame
    // shows up — the HTTP tests it was hiding behind all passed.
    const appSilentPath = join(pwaStaticDir, 'app-silent.html');
    const coFamily = config.coOriginEnabled && config.coHost ? config.coHost : '';
    if ((config.appHost || (config.portfolioOriginEnabled && config.portfolioHost) || coFamily) && existsSync(appSilentPath)) {
      let scheme = 'https';
      // eslint-disable-next-line aimeat/no-silent-catch -- keep https
      try { scheme = new URL(config.baseUrl).protocol.replace(':', ''); } catch { /* keep https */ }
      const families = [
        ...(config.appHost ? [config.appHost] : []),
        ...(config.portfolioOriginEnabled && config.portfolioHost ? [config.portfolioHost] : []),
        ...(coFamily ? [coFamily] : []),
      ];
      const ancestors = families.map(h => `${scheme}://*.${h} ${scheme}://*.${h}:*`).join(' ');
      app.get('/app-silent.html', (_req, res) => {
        const html = readFileSync(appSilentPath, 'utf-8');
        res.removeHeader('X-Frame-Options');
        res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'; frame-ancestors ${ancestors}; base-uri 'none'`);
        res.setHeader('Cache-Control', 'no-store');
        res.type('html').send(html);
      });
    }

    // The isolated frame's page script (audit A7-1). Revalidated on every open rather than cached for
    // the day the rest of this tree is: the page and the script it loads must be the same version as
    // the node answering them, or a node update breaks sign-in in apps for a day.
    app.get('/app-frame.js', (_req, res, next) => {
      const source = appFrameHostScript();
      if (!source) { next(); return; }
      res.setHeader('Cache-Control', 'no-cache');
      res.type('application/javascript').send(source);
    });
    // The module it imports: the grant and the consent window, shared with the App Catalog's preview.
    app.get('/app-frame-core.js', (_req, res, next) => {
      const source = appFrameCoreScript();
      if (!source) { next(); return; }
      res.setHeader('Cache-Control', 'no-cache');
      res.type('application/javascript').send(source);
    });

    app.use(express.static(pwaStaticDir, { maxAge: '1d', dotfiles: 'deny' }));
  }
}
