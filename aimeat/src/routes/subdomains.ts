/**
 * @file subdomains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Subdomain routing: serves operator-mapped subdomains
 *              (`<sub>.<apex>` → published app HTML or 301 redirect) and the
 *              operator-only management CRUD under /v1/admin/subdomains.
 *              A mapping's target is always an existing published app
 *              ("owner/filename.html") or an absolute redirect URL — never raw
 *              HTML, so content stays in one place (app versions).
 * @structure subdomainServeRouter — root catch (GET /) for subdomain requests;
 *            the label names (RESERVED_SUBDOMAINS, SUBDOMAIN_RE, draftBaseLabel, ensureAppSubdomain)
 *            live in services/subdomain/names.ts;
 *            unlockRedirect — a browser at a code-gated app is sent to the apex code form.
 *            The operator CRUD lives in subdomain-admin.ts.
 * @usage app.use(subdomainServeRouter(config, storage)); // BEFORE bootstrapRouter
 * @version-history
 *   2026-12-28 — A browser at an app of a closed account that its organism's members keep is sent to sign in,
 *     as before the account closed (security review portion 85, C-4).
 *   2026-12-28 — A buyer's grant opens the app of a closed account when the app has no pacing amount any more,
 *     and in the path form of the app host too (security review portion 85, B-8).
 *   2026-12-27 — The page of an app that is not open to anyone carries its layout (security review U4, decision 8).
 *   2026-12-26 — Whether an app is a page is the test the main address asks (utils/app-content-type.ts
 *     isHtmlApp), so an app published as XHTML carries the AI label, the badge and its protection here too.
 *   2026-12-27 — The draft of a hidden app opens from no preview link; the app of a closed account opens for its
 *     buyers only (consumer accounts phase 5).
 *   2026-12-26 — The company of an erased account is not found at its address (utils/company-served.ts,
 *     security review portion 79, lead 1).
 *   2026-12-26 — An app only its owner opens is private to the content label, as an app behind a code is.
 *   2026-12-26 — Copy protection is awaited: an app's scripts are obfuscated outside this thread.
 *   2026-12-25 — ?format=md names the reader's address, whose share of the extension run slots its run takes.
 *   2026-12-25 — A served app page and draft load the owner's own cortex library where a plain name means
 *     it (services/component/page-libraries.ts).
 *   2026-12-25 — A visit to an app passes `utm_campaign` on, for the sources per app.
 *   2026-12-23 — A served welcome page and company page hand portfolioMarks who may open them, so the page
 *     anyone reads carries its AI label again (security review portion 38, coherence C1).
 *   2026-12-22 — A page view of a visitor who asked not to be followed counts in the total only (security
 *     review portion 37, C9).
 *   2026-12-22 — Security review portion 30: an app without an address of its own is served with an origin
 *     of its own (F-5f8a57e5fb); the draft origin clears a former holder's storage (F-b26db42550); an own
 *     domain whose label serves another app now answers not found, and its draft link opens the draft.
 *     An app without an address opens in the page that holds the frame, where a person can sign in, and
 *     its draft link opens the draft there; the published app had answered it.
 *   2026-12-16 — The app grant is checked against the app as served, so a grant minted under an access
 *     code the owner changed or removed opens nothing (security review portion 23, F-a87dd6fd14).
 *   v1.46.1 — 2026-12-14 — An app whose tool listing answers 404 to everyone (an access code, an
 *     operator hide, a pacing amount) is served without the WebMCP bridge, which could only draw that
 *     404 in its console (fifth package walk).
 *   v1.46.0 — 2026-12-12 — The served app carries the feedback mark when its owner set feedback `on`.
 *   v1.45.0 — 2026-12-08 — The served app's #aimeat-app-ref carries `stable_id` (utils/app-id.ts).
 *   v1.44.0 — 2026-12-05 — A company origin answers /llms.txt and /.well-known/agent-card.json from the
 *     company's public facts (routes/company/public.ts registerCompanyOriginDocs); both fell through to
 *     the node's own documents.
 *   v1.43.0 — 2026-12-01 — The served app's canonical address, og:url and discovery block name its
 *     primary own address when it has one (services/app-domains/).
 *   v1.42.0 — 2026-11-28 — The app, its draft preview and the portfolio pages pass `badgeSite` (this
 *     AIMEAT's apex address and the page's language): the attribution badge names and links this
 *     AIMEAT instead of aimeat.io, and speaks the page's language on the draft and the portfolio too.
 *   v1.41.0 — 2026-11-22 — The served app's #aimeat-app-ref carries `tour_invite: false` when the owner
 *     switched the guided tour's invitation off.
 *   v1.40.1 — 2026-11-20 — The app host's path form `/<owner>/<name>` serves `<name>.html` too
 *     (services/app-record/app-ref.ts); it took only `/<owner>/<name>.html`.
 *   v1.40.0 — 2026-11-15 — A draft link whose draft is gone answers a browser with the not-found page
 *     too; serveDraftPreview takes the request for that.
 *   v1.39.0 — 2026-11-09 — An unknown app, portfolio or company address answers a browser with the
 *     not-found page in its language (middleware/not-found-page.ts); every other caller gets the same
 *     JSON 404 as before. A person who mistyped an app address saw the JSON envelope.
 *   v1.38.0 — 2026-11-06 — The app body carries the owner's text about the app, and its `lang` is that
 *     text's language instead of the language the app declares (TARGET-093).
 *   v1.37.0 — 2026-11-06 — An app a search engine may index is served with its name and its owner's
 *     description as a visible block at the start of the body (utils/app-page-body.ts, TARGET-089).
 *   v1.36.5 — 2026-11-04 — RESERVED_SUBDOMAINS, SUBDOMAIN_RE, DRAFT_LABEL_SUFFIX, draftBaseLabel and
 *     ensureAppSubdomain moved unchanged to services/subdomain-names.ts: services imported them from
 *     this route, which closed a 14-file run-time import cycle (codebase analysis 2026-11-03, item D-d).
 *   v1.36.4 — 2026-10-31 — An app served on its origin draws its marks (the AI label first) in
 *     servedPageLocale: ?lang, the cookie, the node's own language, then the browser's. Accept-Language
 *     alone drew "AI-generated" on a Finnish place beside a Finnish pill (crew36 check).
 *   v1.36.3 — 2026-10-29 — The portfolio origin and a company origin's served page set the owner cookie
 *     too, so the origin clears its storage once when its holder changed (erasure and name reuse,
 *     company deletion and slug reuse; secaudit2026oct26 round 8c, origin-handed-to-next-name-holder).
 *   v1.36.2 — 2026-10-27 — A label's page sets the owner cookie and clears the origin's storage once
 *     when the label passed to another owner (routes/origin-owner-cookie.ts; secaudit2026oct26).
 *   v1.36.1 — 2026-10-25 — ensureAppSubdomain clears the held mark of its own target's label: the owner
 *     published the removed app again (secaudit2026oct22, app-label-recycled-after-delete).
 *   v1.36.0 — 2026-10-25 — `?format=md&lang=<tag>` passes the reader's language to the app's own format-md
 *     action (formatMdLang, services/app-format-md.ts).
 *   v1.35.1 — 2026-10-25 — injectAppScript and relaxAppCspMeta moved unchanged to routes/subdomain-app-html.ts (max-file-lines).
 *   v1.35.0 — 2026-10-25 — serveApp gives an app a closed node opened to the internet the line that says
 *     so (internetOpenMarkFor, services/internet-opening/).
 *   v1.34.0 — 2026-10-25 — SECURITY (secaudit2026oct22): a label a publish assigns is written with
 *     origin 'publisher' and, like a node name, is not served on the apex namespace: `<label>.<apex>`
 *     and `<label>--draft.<apex>` answer 302 to the app origin (404 without one). An operator's site
 *     serves on the apex as before (services/subdomain-site-origin.ts).
 *   v1.33.0 — 2026-10-24 — SECURITY (secaudit2026oct22): a node name (login, account, pay..., and the
 *     label of a configured node host; services/subdomain-node-labels.ts) is never auto-assigned as an
 *     app's label, and on the apex namespace an app row holding one answers 302 to its per-app origin
 *     instead of serving the app under the node's name.
 *   v1.32.1 — 2026-10-20 — serveApp's viewer is the resolved caller (resolveIdentity), not the token's
 *     `sub`, so an owner's own app open lands in their per-owner usage rows and a watermark names the
 *     full identity.
 *   v1.32.0 — 2026-10-18 — SECURITY: a restricted app's grant leaves the address. The app origin
 *     accepts `?access=` once, sets it as the host-only `aimeat_app_access` cookie and answers 302 to
 *     the address without it; later requests are granted by the cookie (routes/origin-grant-cookie.ts).
 *     The path form forwards the query grant to the per-app origin as before, and on the shared host
 *     scopes the cookie to the app's path (plan doc-mvcn6c7e4e5q, V2).
 *   v1.31.0 — 2026-10-18 — The portfolio and company origins ask who may open the page (its `access`,
 *     services/page-access.ts): a page that needs a sign-in is served only with a page grant, and a
 *     browser without one goes to /v1/app-open (routes/page-open.ts pageOriginRefused; plan
 *     doc-mvcn6c7e4e5q, V3.10).
 *   v1.30.0 — 2026-10-18 — A served app carries the app-info mark unless its owner switched it off: the
 *     version, the latest changes, and the live follow that reloads the open page on a new version.
 *   v1.29.1 — 2026-10-17 — resolveAppTarget, resolveServableApp, appIsRestricted and unlockRedirect
 *     moved unchanged to subdomain-app-gate.ts (line ceiling); the first three are re-exported here.
 *   v1.29.0 — 2026-10-17 — SECURITY: an app an operator hid is not served on its own origin. The
 *     root, the path form, the origin documents, the WebMCP card and a company front page resolve
 *     the app through resolveServableApp, which answers null for a hidden app; the apex already
 *     answered 404 (plan doc-mvcn6c7e4e5q, V0.2).
 *   v1.28.1 — 2026-10-11 — appIsRestricted reads the app's pacing amount (appIsPaced); a morsel is pacing, not a price.
 *   v1.28.0 — 2026-10-09 — A served app carries the "Use with your AI" mark when it has public app tools or skills.
 *   v1.27.0 — 2026-10-08 — The portfolio and the company page are served with their AI-provenance marks.
 *   v1.26.0 — 2026-10-08 — An app carries the on-page behaviour script unless its owner switched it off (layer D).
 *   v1.25.0 — 2026-10-08 — The owner's own analytics tags (services/visibility/analytics-tags.ts) on the
 *     app, the portfolio and the company page. servePortfolio moved to serve-portfolio.ts unchanged.
 *   v1.24.0 — 2026-10-08 — serveApp, the portfolio and the company page count the visit for AI
 *     visibility (services/visibility/), on by default; the signal stream stays opt-in. The router
 *     also runs countApexDocs, which counts the node's own discovery files and serves nothing.
 *   v1.23.0 — 2026-10-06 — SECURITY: an app's draft has its own origin, `<sub>--draft.<appHost>`
 *     (DRAFT_LABEL_SUFFIX). A `?preview=` on the app's origin redirects there, and the draft origin
 *     serves only the draft. On the app's own origin the draft's code reached the silent sign-in
 *     the published app gets (secaudit 2026-10 follow-up, A2; Jouni 2026-10-06).
 *   v1.22.0 — 2026-09-29 — The badge reads the node's AIMEAT_APP_BADGE switch too (servedBadgeOn), on
 *     the app, the draft preview and the portfolio.
 *   v1.21.2 — 2026-09-26 — Every owner name here (the app target, the draft token, the frame grant,
 *     the path form) comes from localAccountName (utils/gaii.ts), which keeps an identity of another
 *     node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.21.1 — 2026-09-26 — The visible AI label's reviewer re-decision is told whether the app is
 *     public (no access code, not parked), instead of assuming it.
 *   v1.21.0 — 2026-09-18 — serveApp counts the page view (services/signals/page-views.ts) for a page
 *     its owner opted in. The counter was called from the apex route alone, and with the app origin
 *     on the apex only redirects here, so an opted-in page counted nothing where visitors land.
 *     The count also carries the place the proxy reported (utils/geo-headers.ts).
 *   v1.20.0 — 2026-09-12 — ensureAppSubdomain reads a target's mapping whatever its state: an
 *     address the operator turned off used to make the next open mint a second label for the same
 *     app, so the switch on the Subdomains page undid itself.
 *   v1.19.0 — 2026-08-29 — The app's legal pages ride into the head-meta pass as <link rel> tags.
 *   v1.18.0 — 2026-08-29 — serveApp reads the owner's badge and install-chip switches and the
 *     named reviewer from the manifest (services/app-marks.ts); the reviewer is also the JSON-LD
 *     author and editor in the head-meta pass.
 *   v1.17.0 — 2026-08-27 — wantsWebmcpBridge() moves to utils/app-agent-discovery.ts, shared with
 *     the apex inline serve, which now injects the same discovery block this origin does
 *     (TARGET-074: the mosaic renderer reads its identity from #aimeat-app-ref).
 *   v1.16.0 — 2026-08-16 — Installable apps: /manifest.webmanifest (per-app web-app manifest, the
 *     app's own name + emoji icon) and /icon.svg (the emoji on the house ground, code-point
 *     truncated + entity-escaped because it is owner input inside XML) join the per-origin
 *     documents. The matching manifest link is injected by app-head-meta.ts on the same serve pass.
 *   v1.15.0 — 2026-08-15 — A browser that meets a CODE-gated app here with no usable grant is sent
 *     to the apex unlock page (302, ?unlock=1) instead of the uniform 404. The app origin is the
 *     address people actually hold — the catalog opens it, aimeat_app_list hands it out, a link
 *     carries it — and the code form only ever existed on the apex, so a stranger following that
 *     link and an owner reloading after the hour-long grant expired both dead-ended in JSON with
 *     no field to type into. No code is checked here and the gate has not moved; price-gated apps,
 *     API callers and every other path keep the uniform 404.
 *   v1.14.0 — 2026-08-11 — Audit H-19: a gated app (access code, or a price) is served here when
 *     the request carries a valid app-access grant minted by the apex, and answers the uniform 404
 *     without one. Before this the app origin refused gated apps outright, which is why the apex
 *     kept serving them itself — on the origin holding the session. The path form forwards its
 *     query to the per-app subdomain so the grant survives that hop.
 *   v1.x — 2026-08-08 — The co origin serves a company's own page (front page 'portfolio')
 *     through servePortfolio, the same path the portfolio origin uses.
 *   v1.13.0 — 2026-08-07 — Company origin: `{slug}.co.<apex>` serves a registered company's front
 *     page through the same app-serving path (same CSP + marks), resolved from the company registry
 *     rather than the subdomain-site table — so a company and an app may carry the same word.
 *   v1.12.0 — 2026-08-07 — subdomainAdminRouter extracted to subdomain-admin.ts (max-file-lines);
 *     resolveAppTarget + appIsRestricted exported for it. Behaviour unchanged.
 *   v1.11.0 — 2026-08-01 — TARGET-058 Phase 4 step 0a: serveApp() and serveDraftPreview() set the
 *     Content-Type through appContentType(), so an app on its own origin is served as
 *     `text/html; charset=utf-8`. A bare `text/html` fell back to windows-1252 and mangled every
 *     non-ASCII byte the document (or the node) put in it. All 110 published apps were scanned for
 *     the double-encoding signature first — 0 found — because an HTTP charset overrides `<meta>`.
 *   v1.10.0 — 2026-07-30 — appCsp moved to utils/app-csp.ts (one policy, shared with the /v1/apps
 *     inline + draft routes) and its script-src gains 'wasm-unsafe-eval', so an app can compile
 *     WebAssembly. Wasm compilation only — no 'unsafe-eval', and COOP/COEP stay off.
 *   v1.9.0 — 2026-07-28 — Every app served on an app origin also loads the WebMCP bridge
 *     (`?expose=app`), so its tools are CALLABLE by a browser-resident agent and not merely listed
 *     in a document. Apps that carry their own bridge call, or set
 *     `<meta name="aimeat-webmcp" content="off">`, are left alone.
 *   v1.6.0 — 2026-07-27 — Agent discovery on the app origin: every inline-served app carries a
 *     script-free <noscript> block naming its owner, its app id WITH the extension, its sellable
 *     tools and where the schemas live, plus <link rel="mcp-server">; and `/llms.txt` on an app
 *     origin serves THAT app's agent face instead of the node's 139 kB app-building guide, in which
 *     the app's own name appears zero times.
 *   v1.0.0 — 2026-06-12 — Initial: subdomain routing (operator-only management)
 *   v1.1.0 — 2026-06-20 — H-2: serve apps on the app origin — `<sub>.apps.<apex>` (existing
 *     GET / path) + path form `apps.<apex>/<owner>/<file>` (req.appOrigin-guarded); shared
 *     serveApp() helper.
 *   v1.2.0 — 2026-06-20 — H-2: app CSP `frame-ancestors` now allows the apex origin so the
 *     in-SPA sandboxed viewer can frame the app cross-origin (appCsp(apexOrigin)).
 *   v1.3.0 — 2026-06-20 — H-2 seamless SSO: inject the app-login.js shim into per-app-subdomain
 *     app HTML so the owner's own app authenticates via the apex silent bridge (no separate login).
 *   v1.4.0 — 2026-06-20 — Auto-assign a per-app subdomain on first open (ensureAppSubdomain); the
 *     bare-host path form now 302-redirects to it, so seamless SSO works with NO manual subdomain step.
 *   v1.5.0 — 2026-06-24 — serveApp now appends the permanent "aimeat.io · publish your own app"
 *     attribution badge to HTML apps (injectAimeatBadge) so visitors landing on a shared app origin
 *     reach the project + see a publish CTA; Content-Length already reflects the transformed body.
 *   v1.6.0 — 2026-07-03 — Portfolio origin: serve published portfolios standalone at
 *     `<username>.portfolio.<apex>` (label = username, no mapping table; uniform 404).
 *     Injects the standalone bridge (aimeat-auth + portfolio-standalone.js + memory:read
 *     scopes meta); aimeat badge per-portfolio optional (showBadge, default on);
 *     'portfolio' added to RESERVED_SUBDOMAINS.
 *   v1.6.1 — 2026-07-06 — appCsp font-src gains 'self' (fonts from the app origin's own
 *     /v1/pub public storage on the http dev origin) — completes the same addition made to
 *     the /v1/apps inline route in apps.ts v1.14.0; https: already covered prod.
 *   v1.7.0 — 2026-07-14 — Agent Face: the subdomain app root negotiates text/markdown (Accept
 *     or ?format=md) — serves the public apps.{filename}.agentface record (else converted app
 *     HTML) with the agent-affordances footer; browsers keep the exact HTML behavior.
 *   v1.8.0 — 2026-07-25 — Frame grants: ?frame=<token> adds the ONE origin the grant names to
 *     frame-ancestors for that response (and drops the legacy X-Frame-Options, which would veto
 *     it). Fails closed on a bad grant. Constant header size — the earlier attempt listed the
 *     owner's app origins and 502'd production at 76 apps.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import { applyAppProtection, hasAnyProtection } from '../utils/app-protect.js';
import type { Storage, AppRecord } from '../storage/interface.js';
import { error } from '../middleware/envelope.js';
import { sendNotFound } from '../middleware/not-found-page.js';
import { companyAtAddress } from '../utils/company-served.js';
import { readCompanyPortfolioPage } from '../services/company/company-portfolio.js';
import { registerCompanyOriginDocs } from './company/public.js';
import {
  loadServedProvenance, setProvenanceHeaders, type ServedProvenance,
} from '../services/ai/provenance-marks.js';
import { applyServeMarks } from '../services/app/serve-marks.js';
import { servedBadgeOn, appInstallChipOn, appReviewedBy } from '../services/app/marks.js';
import { legalLinksFor } from '../services/app/legal.js';
import { appCsp } from '../utils/app-csp.js';
import { appPageContentType, isHtmlApp } from '../utils/app-content-type.js';
import { appToolNames } from '../services/app/tool-names.js';
import { pageLayoutOf } from '../services/app/closed-layout.js';
import { appAiUse, appHiddenFromPublicSurfaces } from '../services/app/ai-use.js';
import { appInfoMarkFor } from '../services/app/news.js';
import { feedbackMarkFor } from '../services/app/feedback-notice.js';
import { internetOpenMarkFor } from '../services/internet-opening/opening-mark.js';
import { wantsWebmcpBridge } from '../utils/app-agent-discovery.js';
import { appSeoIndexable, appSeoMeta, appScreenshotUrl, appDeclaredLocales, appHasIconImage, appOwnDescription } from '../services/app/seo.js';
import { portfolioSeoIndexable, type PortfolioSeoConfig } from '../services/portfolio/seo.js';
import { recordAppOpen } from '../services/usage/record-app-open.js';
import { countPageView } from '../services/signals/page-views.js';
import { geoFromHeaders } from '../utils/geo-headers.js';
import type { SignalGeoInput } from '../models/signal-schemas.js';
import { countVisit } from '../services/visibility/visibility-counter.js';
import { visitSignals, type VisitSignals } from '../utils/visit-signals.js';
import { countApexDocs } from './visibility.js';
import { servePortfolio, portfolioMarks } from './serve-portfolio.js';
import { ownerTagsFor, withOwnerTags, ownerTagsIntoHtml } from '../services/visibility/analytics-tags.js';
import { verifyDraftToken, verifyFrameToken, DraftTokenError } from '../services/app/draft-token.js';
import { appAccessGranted } from '../services/app/access-token.js';
import { appIsOwnerOnly } from '../services/app-access/access.js';
import { prefersMarkdown } from '../services/node-docs/markdown-negotiation.js';
import { serveAppAgentFace } from '../services/app/agent-face.js';
import { resolveBoughtApp } from '../services/app/bought-app.js';
import { keptByOrganism } from '../services/app-record/access-facts.js';
import { draftClosedToLinks } from '../services/app/draft-preview.js';
import { formatMdLang } from '../services/app/format-md.js';
import { resolvePublishedPortfolio } from './portfolio.js';
import { logger } from '../utils/logger.js';
import { localAccountName, resolveIdentity } from '../utils/gaii.js';
import { primaryDomainOf } from '../services/app-domains-record/registry.js';
import { registerAppOriginWebmcp } from './subdomain-webmcp.js';
import { registerAppOriginDocs, appOriginFor } from './subdomain-origin-docs.js';
import { servedPageLocale, type Locale } from '../i18n.js';
import { resolveServableApp, appIsRestricted, unlockRedirect } from './subdomain-app-gate.js';
import { pageOriginRefused } from './page-open.js';
import { originGrant, APP_ACCESS_COOKIE } from './origin-grant-cookie.js';
import { markOriginOwner, ownerMark } from './origin-owner-cookie.js';
import { nodeLabelAppOrigin } from '../services/subdomain/node-labels.js';
import { relaxAppCspMeta } from './subdomain-app-html.js';
import { withOwnLibraries } from '../services/component/page-libraries.js';
import { apexServesSite } from '../services/subdomain/site-origin.js';
import { siteOfOrigin } from '../services/subdomain/origin-site.js';
import { withFrameShim } from '../utils/app-frame-assets.js';
import { opensSharedFrame, sendSharedFrameHost } from './apps/inline-frame.js';
import { appOriginScheme } from '../services/app-address/urls.js';
import {
  RESERVED_SUBDOMAINS, SUBDOMAIN_RE, DRAFT_LABEL_SUFFIX, draftBaseLabel, ensureAppSubdomain,
} from '../services/subdomain/names.js';
import { appDisplayName, findAppFilename } from '../services/app-record/app-ref.js';
import { stableIdOfApp } from '../services/app-record/app-space-identity.js';

// RESERVED_SUBDOMAINS, SUBDOMAIN_RE, DRAFT_LABEL_SUFFIX, draftBaseLabel and ensureAppSubdomain
// moved unchanged to services/subdomain/names.ts (codebase analysis 2026-11-03, item D-d).

// resolveAppTarget, resolveServableApp, appIsRestricted and unlockRedirect live in
// ./subdomain-app-gate.ts (moved unchanged at the line ceiling); re-exported for their importers.
export { resolveAppTarget, resolveServableApp, appIsRestricted } from './subdomain-app-gate.js';

// injectAppScript and relaxAppCspMeta (the shim script and the author's CSP meta) live in
// ./subdomain-app-html.ts, moved unchanged when this file hit the line ceiling.

/**
 * Write a published app's HTML body with the app CSP + cache/security headers. For HTML apps the
 * author's own CSP meta is relaxed (frame-src/connect-src → allow the apex) so the H-2 silent-SSO
 * bridge + token exchange work even when the app sets `default-src 'self'`.
 */
// appOriginFor and the per-origin document routes (llms.txt, robots.txt, sitemap.xml, the MCP
// server card, the web-app manifest + icon, AGENTS.md, the markdown mirrors) live in
// ./subdomain-origin-docs.ts — a pure extraction when this file hit the line ceiling.

async function serveApp(res: Response, storage: Storage, app: AppRecord, csp: string,
                  apexOrigin: string | undefined,
                  // Required, unlike the three optional blocks after it. Every call site already
                  // passed it, and the search-visibility decision below reads config: a default
                  // would have to invent an answer to "may a search engine index this", and there
                  // is no safe value to invent.
                  // `userAgent` is required although it may be undefined, so a new call site cannot
                  // forget it: a missing one would count every AI fetch as a person.
                  protect: { config: AimeatConfig; viewer: string; anonymous: boolean; userAgent: string | undefined; geo: SignalGeoInput | null; visit: VisitSignals },
                  discover?: { baseUrl: string; toolNames: string[]; origin?: string },
                  prov?: ServedProvenance,
                  // TARGET-058: what the VISIBLE label needs. Separate from `protect` because this
                  // one is a compliance mark rather than an owner-chosen protection, and it must not
                  // become conditional on a protection flag by accident.
                  visible?: { config: AimeatConfig; locale: Locale }): Promise<void> {
  // charset=utf-8, via appPageContentType(): a bare `text/html` falls back to windows-1252 and turns
  // every UTF-8 byte in the document into mojibake. See utils/app-content-type.ts for the corpus
  // scan that had to happen before this could be declared.
  res.setHeader('Content-Type', appPageContentType(app.mimeType));
  // TARGET-058: the AI-Disclosure + Link headers travel with the document on the app origin too.
  setProvenanceHeaders(res, prov);
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  storage.incrementAppDownloads(app.ownerGaii, app.filename).catch(err => { logger.warn('serveApp: continuing after a suppressed failure', { error: String(err) }); });
  // The lifetime counter above answers "how many"; this answers when, and by whom.
  recordAppOpen({ appOwnerGaii: app.ownerGaii, filename: app.filename, viewer: protect.viewer, anonymous: protect.anonymous });
  // And this answers WHAT KIND of visitor, the same call the apex route makes (routes/apps/read.ts).
  // This origin is where people and AI fetchers actually land. No-op unless the owner opted this
  // page in by creating its stream. Never awaited.
  countPageView(storage, { ownerGaii: app.ownerGaii, name: app.filename, userAgent: protect.userAgent, geo: protect.geo, optedOut: protect.visit.optedOut });
  // And where the visitor came from, counted for every owner by default (services/visibility/).
  countVisit(storage, protect.config, { ownerGaii: app.ownerGaii, target: app.filename, app: true, ...protect.visit });

  // Search visibility, decided once (services/app/seo.ts) and used twice below: the header here,
  // and the head metadata inside the marks pass. The header is the half that stops a LISTING —
  // robots.txt on this origin stops the crawl, but a URL somebody else linked to gets indexed
  // from the link text alone, and a crawler told not to fetch the page cannot read the noindex
  // inside it. The two are not alternatives.
  const indexable = appSeoIndexable(app, protect.config);
  if (!indexable) res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (isHtmlApp(app.mimeType)) {
    // The app's own picture costs one owner-scoped metadata query, so it is fetched only for an
    // app that is actually search-visible. `documentLocales` reads what the app declares about
    // itself: the `lang` this used to stamp was the literal 'en', on a corpus that is
    // substantially Finnish, which told every search engine something plainly false.
    const seoMeta = appSeoMeta(app, {
      screenshotUrl: indexable ? await appScreenshotUrl(storage, app, protect.config.baseUrl) : '',
      documentLocales: appDeclaredLocales(app.data),
    });
    // Relax the author's CSP meta so the H-2 SSO bridge works (only when apex framing is on),
    // then append the permanent aimeat.io "publish your own app" attribution badge so an
    // external visitor who opens a shared app reaches the project + sees the publish hint.
    // The owner's own cortex libraries at their exact addresses, where a plain name means them.
    const page = await withOwnLibraries({ storage, config: protect.config }, app, app.data as Buffer | Uint8Array | string);
    const relaxed = apexOrigin ? relaxAppCspMeta(page, apexOrigin) : page;
    // SERVE TIME ONLY. Every mark is added to the bytes on their way out; `app.data` stays the
    // author's upload, so the hash in the provenance record keeps meaning what it says. ONE pass:
    // the attribution badge, the AI-disclosure marks, the agent-discovery block (the body of a
    // single-file app is empty until its JavaScript runs, so a fetching agent would otherwise see
    // the meta tags and nothing else) and the head metadata the app almost certainly has none of
    // (measured on a live app origin: lang, canonical, description, og:*, JSON-LD all absent —
    // authors write apps, not meta tags, and author-declared tags always win).
    // The "Use with your AI" mark rides with the visible chrome a person sees (services/app/ai-use.ts).
    const aiUse = visible ? await appAiUse(storage, protect.config, app) : null;
    // The app-info mark: the version, the latest changes, and the live follow that reloads the page
    // on a new version (services/app/news.ts, public/js/app-news.js).
    const info = visible ? await appInfoMarkFor(storage, protect.config, app, visible.locale) : undefined;
    let buf = applyServeMarks(relaxed, {
      aiUse: aiUse && visible ? { use: aiUse, locale: visible.locale } : undefined,
      info,
      // The feedback mark, when the owner set the channel to `on` (services/app/feedback.ts).
      feedback: visible ? feedbackMarkFor(protect.config, app, visible.locale) : undefined,
      // An app a closed node opened to the internet says so at its end (services/internet-opening/).
      internetOpen: internetOpenMarkFor(protect.config, app, visible?.locale),
      // This branch is inside the isHtmlApp test, so the media type is already settled and the
      // marks pass does not have to guess from a closing tag the author never had to write.
      isDocument: true,
      // The node's switch, then the owner's (services/app/marks.ts); on unless one is off.
      badge: servedBadgeOn(protect.config, app.manifest),
      // The badge names and links this AIMEAT (its apex address), not aimeat.io.
      badgeSite: { baseUrl: protect.config.baseUrl, locale: visible?.locale },
      provenance: prov,
      // Public or not as the publish decides it (services/app/publish.ts): an access code, a park or
      // an app only its owner opens is private, and the reviewer's re-decision of the label reads that.
      visibleLabel: visible ? { ...visible, publiclyReadable: !app.accessCode && !app.parked && !appIsOwnerOnly(app) } : undefined,
      // The named reviewer, when the account holder declared one: served in the head, and the
      // visible content label is decided again with that declaration.
      reviewedBy: appReviewedBy(app.manifest),
      discovery: discover
        ? {
            owner: app.ownerName, filename: app.filename,
            // The app's stable id, what its app space is keyed on (utils/app-id.ts).
            stableId: await stableIdOfApp(storage, app.ownerGaii, app.filename),
            appName: app.manifest?.name ?? null, description: app.manifest?.description ?? null,
            baseUrl: discover.baseUrl, toolNames: discover.toolNames,
            // No bridge where the listing it asks answers 404 to everyone (routes/webmcp.ts isRestricted).
            webmcp: wantsWebmcpBridge(relaxed) && !appHiddenFromPublicSurfaces(protect.config, app),
            // The owner's switch for the guided tour's invitation (atelier/tour.js reads it).
            tourInvite: app.manifest?.tourInviteOff ? false : undefined,
            // The page layout of an app that is not open to anyone (services/app/closed-layout.ts).
            ...(await pageLayoutOf(storage, protect.config, app)),
          }
        : undefined,
      // The app's name and description, visible in the document as sent (TARGET-089). Only for an
      // app a search engine may index, and only the owner's own words: the generated fallback
      // description ("… an application published on AIMEAT by …") is the node's text, not the app's.
      appBody: indexable && discover?.origin
        ? {
            name: app.manifest?.name?.trim() || seoMeta.title,
            description: appOwnDescription(app),
            // The owner's text about the app, under the description (TARGET-093); its language is
            // the block's `lang`.
            about: app.manifest?.about,
          }
        : undefined,
      headMeta: discover?.origin
        ? {
            owner: app.ownerName, filename: app.filename,
            // The owner's own wording where they wrote one, and what the app already declares
            // everywhere else. An owner who wants their app found has written its name, its
            // description and its tags once already.
            appName: seoMeta.title, description: seoMeta.description,
            origin: discover.origin, baseUrl: discover.baseUrl,
            updatedAt: app.createdAt ?? null,
            indexable,
            keywords: seoMeta.keywords,
            // Only what the owner TYPED, so an empty field leaves the app's own tags alone.
            seoTitle: app.manifest?.seo?.title,
            seoDescription: app.manifest?.seo?.description,
            image: seoMeta.image,
            lang: seoMeta.lang,
            // Whether the home-screen icon on an iPhone is this app's face or the apex heart. Asked
            // on every HTML serve rather than only a search-visible one, because installing has
            // nothing to do with being indexed: an app nobody may find is still one its owner puts
            // on their own phone.
            hasIconImage: await appHasIconImage(storage, app),
            // The owner's switch on the browser install offer (services/app/marks.ts).
            installChip: appInstallChipOn(app.manifest),
            // The declared reviewer becomes the JSON-LD author and editor, which is how a byline
            // scanner reads a page (schema.org author/editor, meta author, rel=author).
            author: appReviewedBy(app.manifest),
            // The app's own legal pages, on this origin, as <link rel> tags.
            legal: legalLinksFor(app, discover.origin),
          }
        : undefined,
    });
    // Opt-in copy-protection (obfuscate / domainLock / watermark) on the runnable body.
    if (protect && hasAnyProtection(app.manifest.protection)) {
      buf = await applyAppProtection(buf, {
        protection: app.manifest.protection!,
        config: protect.config,
        viewer: protect.viewer,
        appOwner: app.ownerName,
        appFilename: app.filename,
        version: app.versionNumber,
        servedAt: new Date().toISOString(),
      });
    }
    // The owner's own Clarity or GA4, waiting for consent when the banner is on (layer B), and the
    // on-page behaviour script unless the owner switched it off for this app (layer D).
    buf = withOwnerTags(buf, await ownerTagsFor(storage, protect.config, app.ownerGaii, app.filename, app.manifest));
    res.setHeader('Content-Length', buf.length.toString());
    res.send(buf);
    return;
  }
  res.setHeader('Content-Length', app.size.toString());
  res.send(app.data);
}

/**
 * Serve an app's UNPUBLISHED draft on the app origin, gated by a draft-preview token.
 * `siteTarget` is the subdomain mapping's "owner/filename" — the token must match that
 * filename AND owner, binding the preview to exactly this subdomain's app. The draft
 * bytes are served with the same CSP + badge + author-CSP relaxation a live app gets,
 * so the draft behaves identically to what it will once published — but nothing is
 * cached (no-store) and no download is counted.
 * `shared`: the app has no address of its own, so the draft opens on the shared app host the way the live
 * app does there, in the page that holds the frame or, for that frame, with the frame support script.
 */
async function serveDraftPreview(
  req: Request, res: Response, storage: Storage, config: AimeatConfig,
  siteTarget: string, token: string, csp: string, apexOrigin: string, shared = false,
): Promise<void> {
  const slash = siteTarget.indexOf('/');
  const owner = slash > 0 ? siteTarget.slice(0, slash) : '';
  const filename = slash > 0 ? siteTarget.slice(slash + 1) : '';
  const bareOwner = localAccountName(owner);

  let claim;
  try {
    claim = await verifyDraftToken(token);
  } catch (err) {
    const code = err instanceof DraftTokenError ? err.code : 'TOKEN_INVALID';
    sendNotFound(req, res, config, error(config.nodeId, code, err instanceof Error ? err.message : 'Invalid draft preview token'), 403);
    return;
  }
  // Bind the token to THIS subdomain's app: same filename, same owner.
  const claimBareOwner = localAccountName(claim.sub);
  if (claim.filename !== filename || claimBareOwner !== bareOwner) {
    sendNotFound(req, res, config, error(config.nodeId, 'TOKEN_INVALID', 'Draft preview token does not match this app'), 403);
    return;
  }
  const draft = await storage.getAppDraft(claim.sub, filename);
  if (!draft || await draftClosedToLinks(storage, claim.sub, filename)) {
    sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', 'No draft to preview'));
    return;
  }
  if (shared && opensSharedFrame(req)) {
    sendSharedFrameHost(res, `${bareOwner}/${filename}`, apexOrigin, await ownerMark(storage, { ownerName: bareOwner }));
    return;
  }
  // The draft origin is a label's origin too: it clears the former holder's storage once, as the app's
  // own origin does (routes/origin-owner-cookie.ts). The shared host is nobody's.
  if (!shared) await markOriginOwner(req, res, storage, config, { ownerName: bareOwner });
  res.setHeader('Content-Type', appPageContentType(draft.mimeType));
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('Cache-Control', 'no-store');       // a draft is never cached
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (isHtmlApp(draft.mimeType)) {
    const page = await withOwnLibraries({ storage, config }, { ownerName: bareOwner, filename }, draft.data as Buffer | Uint8Array | string);
    const relaxed = apexOrigin ? relaxAppCspMeta(page, apexOrigin) : page;
    const marked = applyServeMarks(relaxed, {
      badge: servedBadgeOn(config),
      // This AIMEAT's name and address on the badge, in the page's language.
      badgeSite: { baseUrl: config.baseUrl, locale: servedPageLocale(req, config.siteLinks?.defaultLocale) },
    });
    const buf = shared ? withFrameShim(marked, { standalone: req.query.mode !== 'frame' }) : marked;
    res.setHeader('Content-Length', buf.length.toString());
    res.send(buf);
    return;
  }
  res.setHeader('Content-Length', draft.size.toString());
  res.send(draft.data);
}

/**
 * Serves mapped subdomains at their root. Mounted BEFORE bootstrapRouter so a
 * subdomain request never reaches the apex GET / handler; requests without a
 * subdomain (or for any other path) fall through untouched, so the apex and
 * all /v1 routes behave exactly as before.
 */
export function subdomainServeRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  // Apex origin allowed to frame app-origin apps (the in-SPA sandboxed viewer).
  let apexOrigin = '';
  // eslint-disable-next-line aimeat/no-silent-catch -- no apex frame-ancestor
  try { apexOrigin = new URL(config.baseUrl).origin; } catch { /* no apex frame-ancestor */ }
  const csp = appCsp(apexOrigin);
  // The shared app host's own origin, where an app without an address of its own opens.
  const shared = appOriginScheme(config);
  const sharedOrigin = config.appHost ? `${shared.scheme}://${config.appHost}${shared.portSuffix}` : '';
  // A company origin's own llms.txt and agent card, from its public facts (routes/company/public.ts).
  registerCompanyOriginDocs(router, config, storage);
  router.use(countApexDocs(config, storage)); // the node's own llms.txt, AGENTS.md, MCP card, UCP profile

  router.get('/', async (req: Request, res: Response, next) => {
    const sub = req.subdomain;

    // Portfolio origin: <username>.portfolio.<apex> — the label IS the username,
    // no mapping table. Same CSP/trust level as the app origin (user HTML on an
    // isolated, session-less host). Uniform 404 for every failure mode so the
    // origin is not a username-enumeration oracle.
    if (req.portfolioOrigin) {
      if (!config.portfolioOriginEnabled) return next();
      if (!sub) {
        res.redirect(301, config.baseUrl + '/v1/members'); // bare portfolio.<apex> → member showcase
        return;
      }
      const portfolioNotFound = () =>
        sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', 'Unknown portfolio'));
      if (RESERVED_SUBDOMAINS.has(sub) || !SUBDOMAIN_RE.test(sub)) return portfolioNotFound();
      const resolved = await resolvePublishedPortfolio(storage, sub);
      if (!resolved.ok || !resolved.html) return portfolioNotFound();
      // Who may open the page (routes/page-open.ts): a page that needs a sign-in is served only with
      // a page grant for it, and a browser without one goes to the open page.
      if (await pageOriginRefused(req, res, config, { kind: 'portfolio', owner: sub }, resolved.portfolioConfig.access, portfolioNotFound)) return;
      // The same decision the apex portfolio route makes, on the origin the person actually hands
      // out. Two switches, deliberately: publishing a portfolio puts it on this node's own member
      // showcase, and letting a search engine list a page carrying somebody's name is a separate
      // question they answer separately.
      if (!portfolioSeoIndexable(resolved.portfolioConfig as PortfolioSeoConfig, config)) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      }
      countVisit(storage, config, { ownerGaii: `${sub}@${config.nodeId}`, target: 'portfolio', ...visitSignals((n) => req.get(n), req.query.utm_source, req.hostname, config.baseUrl) });
      // The label is the account name, which an erased account releases: the origin clears its
      // visitors' storage once when its holder changed (routes/origin-owner-cookie.ts; secaudit2026oct26 round 8c).
      await markOriginOwner(req, res, storage, config, { ownerName: sub });
      servePortfolio(res, ownerTagsIntoHtml(resolved.html, await ownerTagsFor(storage, config, `${sub}@${config.nodeId}`)), resolved.portfolioConfig.showBadge !== false && servedBadgeOn(config), csp, await portfolioMarks(storage, config, resolved.aiProvenanceId, req.headers['accept-language'], resolved.portfolioConfig.access),
        { baseUrl: config.baseUrl, locale: servedPageLocale(req, config.siteLinks?.defaultLocale) });
      return;
    }

    // Company origin: {slug}.co.<apex> — the label is the company slug, resolved from the
    // company registry (NOT the subdomain-site table the apps family uses, so a company and
    // an app may carry the same word). Uniform 404 for every failure mode, so the origin is
    // not a company-enumeration oracle.
    if (req.coOrigin) {
      if (!config.coOriginEnabled) return next();
      if (!sub) {
        res.redirect(301, config.baseUrl + '/v1/profile?tab=companies'); // bare co.<apex>
        return;
      }
      // An explicit empty hint list, because the envelope's default next-step for a NOT_* code is
      // "This one is not available…" — and a 404 that says "available" turns this uniform failure
      // into the company-enumeration oracle the comment above says it must not be.
      const companyNotFound = () =>
        sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', 'Unknown company address', undefined, undefined, []));
      if (RESERVED_SUBDOMAINS.has(sub) || !SUBDOMAIN_RE.test(sub)) return companyNotFound();
      const company = await storage.getCompanyBySlug(sub);
      if (!companyAtAddress(company)) return companyNotFound();
      // Who may open the front page, whatever it serves (routes/page-open.ts). 'none' stays the 404 below.
      if (company.frontPage.kind !== 'none'
        && await pageOriginRefused(req, res, config, { kind: 'company', id: company.id }, company.frontPageAccess, companyNotFound)) return;
      // A deleted company's slug is free for any account: a served page clears the origin's visitor
      // storage once when its holder changed (routes/origin-owner-cookie.ts; secaudit2026oct26 round 8c).
      const markCompanyOwner = () => markOriginOwner(req, res, storage, config, { ownerName: localAccountName(company.ownerGhii) });

      if (company.frontPage.kind === 'redirect' && company.frontPage.target) {
        res.redirect(301, company.frontPage.target);
        return;
      }
      if (company.frontPage.kind === 'portfolio') {
        // The company's own document, served exactly the way a personal portfolio is served on
        // the portfolio origin: same bridge, same CSP, same isolated session-less host.
        const page = await readCompanyPortfolioPage(storage, company);
        if (!page) return companyNotFound();
        countVisit(storage, config, { ownerGaii: company.ownerGhii, target: `company:${sub}`, ...visitSignals((n) => req.get(n), req.query.utm_source, req.hostname, config.baseUrl) });
        await markCompanyOwner();
        servePortfolio(res, ownerTagsIntoHtml(page.html, await ownerTagsFor(storage, config, company.ownerGhii)), servedBadgeOn(config), csp, await portfolioMarks(storage, config, page.aiProvenanceId, req.headers['accept-language'], company.frontPageAccess),
          { baseUrl: config.baseUrl, locale: servedPageLocale(req, config.siteLinks?.defaultLocale) });
        return;
      }
      // 'none' answers exactly like an unmapped address: reserving a name and publishing a
      // page are two separate acts, and serving a placeholder would claim otherwise.
      if (company.frontPage.kind !== 'app' || !company.frontPage.target) return companyNotFound();

      const companyApp = await resolveServableApp(storage, company.frontPage.target);
      if (!companyApp || appIsRestricted(config, companyApp)) return companyNotFound();
      // The front page is an app, so it is served through the app path unchanged: same CSP,
      // same serve-time marks, same download accounting.
      await markCompanyOwner();
      await serveApp(res, storage, companyApp, csp, apexOrigin,
        { config, viewer: req.auth ? resolveIdentity(req.auth, config.nodeId) : 'anon', anonymous: !!req.auth?.anonymous, userAgent: req.get('user-agent'), geo: geoFromHeaders(config.geoHeaders, (n) => req.get(n)), visit: visitSignals((n) => req.get(n), req.query.utm_source, req.hostname, config.baseUrl, req.query.utm_campaign) },
        { baseUrl: config.baseUrl, toolNames: await appToolNames(storage, companyApp.ownerGaii, companyApp.filename, config) },
        await loadServedProvenance(storage, config, companyApp.aiProvenanceId),
        { config, locale: servedPageLocale(req, config.siteLinks?.defaultLocale) });
      return;
    }

    if (!sub) return next();

    if (sub === 'www') {
      res.redirect(301, config.baseUrl + req.originalUrl);
      return;
    }
    // Reserved (non-www) and unknown/disabled subdomains all return the same
    // 404 — no disclosure of which subdomains exist or are reserved. A browser gets the same page
    // for each of them (middleware/not-found-page.ts), so the page discloses nothing either.
    const notFound = () =>
      sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', 'Unknown subdomain'));

    if (RESERVED_SUBDOMAINS.has(sub) || !SUBDOMAIN_RE.test(sub)) return notFound();
    // A label the apex does not serve (a node name, or a publisher's label) answers with its app
    // origin, path and query kept (services/subdomain/site-origin.ts apexServesSite).
    const toAppOrigin = () => {
      const there = nodeLabelAppOrigin(config, sub, req.originalUrl);
      if (!there) return notFound();
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, there);
    };

    // An app's draft origin (DRAFT_LABEL_SUFFIX): the app's unpublished draft, against a draft-preview
    // token and nothing else. The published app is never served here, no frame grant widens the
    // policy, and the silent sign-in treats code from here as unpublished (services/app-address/origin-target.ts).
    const draftOf = draftBaseLabel(sub);
    if (draftOf !== null) {
      const draftSite = await storage.getSubdomainSite(draftOf);
      const draftToken = req.query.preview as string | undefined;
      if (!draftSite || !draftSite.enabled || draftSite.kind !== 'app') return notFound();
      if (!req.appOrigin && !apexServesSite(draftSite, draftOf, config)) return toAppOrigin();
      if (!draftToken) return notFound();
      await serveDraftPreview(req, res, storage, config, draftSite.target, draftToken, appCsp(apexOrigin), apexOrigin);
      return;
    }

    // On an app's own domain the row counts only while it serves that domain's app (siteOfOrigin).
    const site = await siteOfOrigin(storage, req);
    if (!site || !site.enabled) return notFound();

    if (site.kind === 'redirect') {
      res.redirect(301, site.target);
      return;
    }

    // A node name and a label a publish assigned never show an app on the apex namespace, where the
    // node's own pages and sign-in answer. The app keeps serving on its per-app origin. An operator's
    // site, and a row from before `origin` not yet classified, serve here as before.
    if (!req.appOrigin && !apexServesSite(site, sub, config)) return toAppOrigin();

    // Draft preview (staging): a valid, short-lived draft-preview token serves this
    // app's UNPUBLISHED draft instead of the live version — the owner tests the next
    // version on this real, isolated, session-less origin (mic/camera work) while the
    // live app stays untouched. The token is the authorization (this origin has no
    // session); it is scoped to exactly this app (owner + filename).
    // A frame grant (?frame=<token>) widens frame-ancestors by exactly the one origin it names,
    // and only for this response. An absent, malformed, expired or mismatched grant simply
    // leaves the strict CSP in place — framing fails closed, it never errors the page.
    let grantedOrigin: string | undefined;
    const frameToken = req.query.frame as string | undefined;
    if (frameToken) {
      const slash = site.target.indexOf('/');
      const tOwner = slash > 0 ? site.target.slice(0, slash) : '';
      const tFile = slash > 0 ? site.target.slice(slash + 1) : '';
      try {
        const grant = await verifyFrameToken(frameToken);
        const grantOwner = localAccountName(grant.sub);
        if (grantOwner === tOwner && grant.filename === tFile) grantedOrigin = grant.origin;
      } catch (err) { logger.warn('notFound: not a usable grant → strict CSP', { error: String(err) }); }
    }
    const appCspForRequest = appCsp(apexOrigin, grantedOrigin);
    // X-Frame-Options is SAMEORIGIN node-wide; where a grant is the policy the legacy header
    // would veto it in browsers that honour it, so it goes — but only when a grant applies.
    if (grantedOrigin) res.removeHeader('X-Frame-Options');

    // A draft is not served on the app's own origin: there its code reached the silent sign-in the
    // published app gets. The preview link moves to the draft's origin, whose sign-in asks.
    const previewToken = req.query.preview as string | undefined;
    if (previewToken) {
      // An own domain has no draft origin beside it: the draft opens on the app host's. Built from the
      // request's host, the address was this one again, without end.
      const there = req.appDomain ? nodeLabelAppOrigin(config, `${sub}${DRAFT_LABEL_SUFFIX}`, req.originalUrl)
        : `${appOriginFor(req, config).replace(`//${sub}.`, `//${sub}${DRAFT_LABEL_SUFFIX}.`)}${req.originalUrl}`;
      if (!there) return notFound();
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, there);
      return;
    }

    // The app of a closed account still opens for its buyers and for the members of the organism it is opened
    // to, by the grant below (services/app/bought-app.ts). A member's browser without one is sent to sign in, as
    // before the account closed; a buyer's opens the app from the node.
    const app = await resolveServableApp(storage, site.target) ?? await resolveBoughtApp(storage, site.target);
    if (!app) return notFound();
    // A gated app is served here only against a grant the APEX issued after it checked the access
    // code or the licence (services/app/access-token.ts). This origin holds no session, so the
    // grant is the whole authorization. Without one the answer stays the uniform 404 an unmapped
    // subdomain gets, so the origin still tells a stranger nothing about which apps exist.
    // The query grant is accepted once and moved to a host-only cookie, with a 302 to the address
    // without it, so the address a person copies carries no grant (routes/origin-grant-cookie.ts).
    if (app.operatorHidden || appIsRestricted(config, app)) {
      const grant = await originGrant(req, res, config, { cookie: APP_ACCESS_COOKIE, path: '/', verify: t => appAccessGranted(t, app.ownerName, app.filename, app) });
      if (grant === 'answered') return;
      if (grant === 'refused') return (!app.operatorHidden || keptByOrganism(app)) && unlockRedirect(req, res, config, app) ? undefined : notFound();
    }

    // Agent Face: an agent preferring text/markdown (Accept negotiation, or ?format=md) gets the
    // app's markdown read-surface (public agentface record, else converted HTML) instead of the
    // runnable page. Browsers (Accept: text/html) keep the exact HTML behavior below.
    if (req.query.format === 'md' || (req.query.format === undefined && prefersMarkdown(req))) {
      if (await serveAppAgentFace(res, config, storage, app, { lang: formatMdLang(req.query.lang), readerIp: req.ip })) return;
    }

    // The label's origin clears its visitors' storage once when the label passed to another owner
    // since the browser last saw it (routes/origin-owner-cookie.ts; secaudit2026oct26).
    await markOriginOwner(req, res, storage, config, app);
    // The canonical address, og:url and the discovery block name the app's primary own address when it
    // has one (services/app-domains/): search engines and shared links see one site, whichever of the
    // app's addresses served this request.
    const primary = primaryDomainOf(localAccountName(app.ownerGaii), app.filename);
    const discover = {
      baseUrl: config.baseUrl,
      toolNames: await appToolNames(storage, app.ownerGaii, app.filename, config),
      origin: primary ? `https://${primary}` : appOriginFor(req, config),
    };
    await serveApp(res, storage, app, appCspForRequest, apexOrigin,
      { config, viewer: req.auth ? resolveIdentity(req.auth, config.nodeId) : 'anon', anonymous: !!req.auth?.anonymous, userAgent: req.get('user-agent'), geo: geoFromHeaders(config.geoHeaders, (n) => req.get(n)), visit: visitSignals((n) => req.get(n), req.query.utm_source, req.hostname, config.baseUrl, req.query.utm_campaign) }, discover,
      await loadServedProvenance(storage, config, app.aiProvenanceId),  // the SDK (aimeat-auth.js) does the silent SSO itself
      { config, locale: servedPageLocale(req, config.siteLinks?.defaultLocale) });
  });

  registerAppOriginWebmcp(router, storage, { resolveApp: t => resolveServableApp(storage, t), isRestricted: a => appIsRestricted(config, a as AppRecord) });

  // Every document an app origin publishes about ITSELF (llms.txt, robots.txt, sitemap.xml, the
  // MCP server card, the web-app manifest + icon, AGENTS.md, the markdown mirrors) lives in
  // ./subdomain-origin-docs.ts — a pure extraction when this file hit the line ceiling.
  registerAppOriginDocs(router, config, storage, {
    resolveApp: t => resolveServableApp(storage, t),
    isRestricted: a => appIsRestricted(config, a),
  });

  // App-origin path form: `apps.<apex>/<owner>/<filename>` on the bare app host. Apps need their
  // OWN per-app origin for seamless SSO (the silent bridge binds a token to one subdomain), so this
  // REDIRECTS to the app's auto-assigned `<sub>.apps.<apex>` rather than serving on the shared host.
  // Only active on the app origin (req.appOrigin); falls through elsewhere so /v1 API still works.
  router.get('/:owner/:filename', async (req: Request, res: Response, next) => {
    if (!req.appOrigin) return next();
    const owner = req.params.owner as string;
    const named = req.params.filename as string;
    if (named.includes('..')) return next();
    const bareOwner = localAccountName(owner);
    // Only an app's HTML file is an app request here: `/<owner>/<name>.html`, or `/<owner>/<name>`
    // when that owner has `<name>.html` (services/app-record/app-ref.ts). Anything else (API segments like
    // /v1/..., assets) falls through to normal routing.
    // A name with any other extension (`/lib/x.js`) is never looked up, so an asset costs no query.
    const isHtml = (f: string) => appDisplayName(f) !== f;
    const filename = isHtml(named) ? named
      : named.includes('.') ? null
      : (await findAppFilename(storage, { ownerName: bareOwner }, named)).filename;
    if (!filename || !isHtml(filename)) return next();
    const servable = await resolveServableApp(storage, `${bareOwner}/${filename}`);
    // An app that has no address of its own opens here with an origin of its own from the policy (appCsp
    // sandboxed, the isolated frame's): its script reads no other app's storage, page or cookie. This
    // host's own origin is in frame-ancestors, for the page that holds the frame.
    const sandboxed = appCsp(apexOrigin, sharedOrigin, { sandboxed: true });
    // Its draft link names this address too, because the draft origin needs the app's label. The token is
    // the authorization, as on the draft origin, so the app's own gate below is not asked. The live app
    // is never the answer to a draft link: it opened here as if it were the draft.
    const draftToken = typeof req.query.preview === 'string' ? req.query.preview : '';
    if (draftToken && !(servable && await ensureAppSubdomain(storage, config, bareOwner, filename))) {
      await serveDraftPreview(req, res, storage, config, `${bareOwner}/${filename}`, draftToken, sandboxed, apexOrigin, true);
      return;
    }
    // An app of a closed account, as on the app's own origin above: by the grant only. Without one a browser at
    // an app that its organism's members keep is sent to sign in, and every other request goes on as for an app
    // that does not exist.
    const app = servable ?? await resolveBoughtApp(storage, `${bareOwner}/${filename}`);
    if (!app) return next();
    const restricted = app.operatorHidden || appIsRestricted(config, app);
    // On the shared host a grant cookie is scoped to this app's path, the only part of the address
    // that tells one app from another here.
    const grantSpec = { cookie: APP_ACCESS_COOKIE, path: req.path, verify: (t: unknown) => appAccessGranted(t, app.ownerName, app.filename, app) };
    const refuse = () => { if ((!app.operatorHidden || keptByOrganism(app)) && unlockRedirect(req, res, config, app)) return; if (app.operatorHidden) next(); else sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', 'Unknown app')); };
    // The query grant is not moved here: the per-app origin below receives it and moves it there.
    if (restricted && await originGrant(req, res, config, grantSpec, { moveToCookie: false }) === 'refused') { refuse(); return; }
    const sub = await ensureAppSubdomain(storage, config, bareOwner, filename);
    if (sub) {
      let scheme = 'https', portSuffix = '';
      // eslint-disable-next-line aimeat/no-silent-catch -- keep https
      try { const b = new URL(config.baseUrl); scheme = b.protocol.replace(':', ''); portSuffix = b.port ? `:${b.port}` : ''; } catch { /* keep https */ }
      res.setHeader('Cache-Control', 'no-store');
      // The query travels: an access grant rides in it, and dropping it here would send a visitor
      // who has just unlocked the app to a 404 on the per-app origin.
      const q = req.originalUrl.indexOf('?');
      res.redirect(302, `${scheme}://${sub}.${config.appHost}${portSuffix}/${q >= 0 ? req.originalUrl.slice(q) : ''}`);
      return;
    }
    // No per-app origin: the operator switched the app's address off, and the app opens here (`sandboxed`).
    if (restricted) {
      const grant = await originGrant(req, res, config, grantSpec);
      if (grant === 'refused') refuse();
      if (grant !== 'granted') return;
    }
    // A browser gets the page that holds the app in its frame: only a document with a real origin can take
    // the sign-in window's answer, and an opaque one never gets a grant by itself (src/static/app-frame.js).
    if (opensSharedFrame(req) && isHtmlApp(app.mimeType)) {
      sendSharedFrameHost(res, `${app.ownerName}/${app.filename}`, apexOrigin, await ownerMark(storage, app));
      return;
    }
    const discoverShared ={ baseUrl: config.baseUrl, toolNames: await appToolNames(storage, app.ownerGaii, app.filename, config) };
    // An opaque origin has no browser storage: the frame's page keeps it, and an app opened without that page
    // gets a stand-in for as long as it is open.
    const isolated = isHtmlApp(app.mimeType) ? { ...app, data: withFrameShim(app.data, { standalone: req.query.mode !== 'frame' }) } : app;
    await serveApp(res, storage, isolated, sandboxed, apexOrigin,
      { config, viewer: req.auth ? resolveIdentity(req.auth, config.nodeId) : 'anon', anonymous: !!req.auth?.anonymous, userAgent: req.get('user-agent'), geo: geoFromHeaders(config.geoHeaders, (n) => req.get(n)), visit: visitSignals((n) => req.get(n), req.query.utm_source, req.hostname, config.baseUrl, req.query.utm_campaign) }, discoverShared,
      await loadServedProvenance(storage, config, app.aiProvenanceId), // no subdomain available → serve on the shared host (no SSO)
      { config, locale: servedPageLocale(req, config.siteLinks?.defaultLocale) });
  });

  return router;
}
