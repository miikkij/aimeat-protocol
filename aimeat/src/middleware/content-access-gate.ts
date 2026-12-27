/**
 * @file src/middleware/content-access-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node set to `contentAccess: 'signed-in'` serves nothing to a caller who is not an
 *   account of THIS node (plan doc-mvcn6c7e4e5q, V1). Deny by default: every request passes through
 *   here after optionalAuth, and one that is not from an account of this node answers 401
 *   SIGN_IN_REQUIRED unless its route is on OPEN_ROUTES, the short list that sign-in, registration
 *   and the machine connections need to work at all.
 *
 *   WHY DENY BY DEFAULT. The alternative, a check in each route that serves content, is how the
 *   node got here: a dozen content kinds, each with its own idea of public, and a new route open
 *   until someone remembers it. Here a new route is closed until someone adds it to the list, and
 *   test/e2e-content-access-gate.ts walks every route the code declares and fails on one that
 *   answers a stranger without being on it.
 *
 *   WHAT STAYS OPEN, AND WHY IT HOLDS NO CONTENT.
 *   - The SPA shell and its page addresses. A browser keeps its session in localStorage, so a page
 *     load carries no credential even for a signed-in person, and refusing the shell would lock
 *     everyone out. The shell holds no content in this mode: serveSpa drops the live page bodies and
 *     the per-person heads (routes/portal-spa.ts), and every byte of content comes from an API call,
 *     which this gate refuses.
 *   - Sign-in, registration, invitations, recovery, OAuth and MCP discovery, device authorization,
 *     the app-grant steps, setup. They are how a person or an agent becomes an account here.
 *   - Routes that carry a credential of their own in the address or the body: presigned download
 *     and upload tokens, unsubscribe links, the document-signing wallet, connection media, SCIM's
 *     own bearer, payment webhooks (signed), federation (signed by the peer; the federation policy
 *     decides what a peer gets).
 *   - The node's own description for machines: health, build, llms.txt, the API contract, the
 *     library files of the cortexes the node ships (never an owner's cortex), the
 *     served libraries' code. None of it names a person, an organism or an app.
 *   - The look of the node's pages: a theme's stylesheet and the font files the operator added,
 *     which the shell links with <link> and so loads without a session.
 *
 *   THE OTHER ORIGINS. An app origin serves the app page itself, and the app gate asks for a
 *   sign-in grant from the apex before it does (routes/subdomains.ts, appIsRestricted); a welcome
 *   page or company origin serves its page `/` the same way, on a page grant (routes/page-open.ts).
 *   Each of them also passes the open routes under /v1/ (the served libraries, the sign-in steps),
 *   which hold no content; everything else there, the per-app documents included, answers 404, except
 *   the app's legal pages and install files to a request carrying the app's access grant. The
 *   page host serves only what a frame token names, and a token is minted only after the page's own
 *   gate, which in this mode admits accounts only.
 *
 *   THE WATCHED EXCEPTION. An app opened to the internet (services/internet-opening/) is served to
 *   everyone with the forms it declares, on an operator's approval or by an owner the node lets open
 *   on their own; who opened it, why and until when is recorded and listed for the operators.
 * @structure OPEN_ROUTES · isOpenRoute() · openedAppRead() · grantedAppRead() · contentAccessGate(config)
 * @usage app.use(contentAccessGate(config));   // after optionalAuth, CORS and appOriginSignIn
 * @version-history
 *   2026-12-27 — POST /v1/reports is open: the route takes a report only with moderation.public_reports on.
 *   2026-12-25 — The callback address of one federated instance (GET /v1/connections/callback/:issuer) is
 *     open, as the plain one is (security review portion 54).
 *   2026-12-24 — The address of a shared folder's file, which has its own signed ticket.
 *   2026-12-24 — The page that connects a home account, and the home computer's signed question about it.
 *   2026-12-24 — The page that allows a home computer to join is open. Its socket is a WebSocket upgrade,
 *     which does not pass this gate and has its own signed credential (services/home-link/upgrade.ts).
 *   2026-12-24 — isOpenedOriginDocument reads the path in one pass (stripTrailingSlashes).
 *   2026-12-23 — The approval page and the endpoints of an approved backup computer, and a data
 *     export's signed download link, are open: each carries its own credential. They answered 401
 *     SIGN_IN_REQUIRED, so on such a node no computer could be approved and no export link opened.
 *   2026-12-23 — POST /v1/public/compliance-report-mail/stop is open: the stop link of a mailed report.
 *   2026-12-22 — An own domain answers for its own app only (services/subdomain/origin-site.ts). An app
 *     origin passes the two scripts of the page that holds an app in a frame.
 *   2026-12-14 — isOpenRoute folds the path with the shared routePathKey (middleware/route-path-key.ts,
 *     coherence R10); the patterns were already case-insensitive, so every answer is the same.
 *   v1.8.0 — 2026-12-14 — A library file of a cortex the node ships (GET /v1/cortex/:name/libs/:file)
 *     passes on the apex and on every origin (services/cortex/lib-open.ts). It answered 401 (404 on an
 *     app origin), so an app built on aimeat-viewport or aimeat-input drew nothing on such a node.
 *     An owner's cortex stays closed.
 *   2026-12-14 — GET /v1/federation/person/{id}/log is open: another node reads a person's signed log (federation phase 4).
 *   v1.7.0 — 2026-12-13 — An app origin passes its manifest, its two icons and its tab icon to their
 *     routes for a request carrying an app access grant cookie, as it passes its legal pages; the
 *     routes verify the grant. The manifest answered 404 to members, so no app installed on a
 *     signed-in-only node.
 *   v1.6.0 — 2026-12-11 — The apex app read whose `?access=` grant verifies for that app passes to the
 *     route (grantedAppRead). On a node without app origins the open page sends the browser to that
 *     address, and the redirect to the open page made it loop, so no app opened there.
 *   v1.5.1 — 2026-12-07 — GET /v1/mcp-servers/callback is open, for the reason v1.3.0 opened the
 *     connections callback: an OAuth MCP server's redirect carries no session, so on a signed-in-only
 *     node it answered 401 and no OAuth MCP server could be connected (review backtest P14-F1).
 *   v1.5.0 — 2026-12-07 — An app origin passes its legal pages to their route for a request carrying
 *     an app access grant cookie; the route verifies the grant. A member could read no legal page of
 *     an app on a closed node, because the app origin carries no session.
 *   v1.4.13 — 2026-12-06 — The mandate check's reason names its route file at its new path
 *     (routes/agents/mandates.ts).
 *   v1.4.12 — 2026-12-06 — GET and POST /v1/public/bookings/confirm (the booking link's token) and GET
 *     /v1/attestations/:id (a signed record's public check) are open: their pages, /v1/booking-confirm
 *     and /v1/attestation-open, are for a visitor with no account.
 *   v1.4.11 — 2026-11-23 — A browser navigation to GET /v1/pub/:owner/{*key} goes to /v1/file-open, the SPA
 *     page that reads the file with the session (middleware/file-open-redirect.ts): a file link opened
 *     in a new tab answered a signed-in person 401 (seen on an organisation node).
 *   v1.4.10 — 2026-11-22 — /app-catalog.html leaves the open shell files: the old page and its route
 *     are removed (the app catalogue is /v1/appcat, a SPA page address).
 *   v1.4.9 — 2026-11-14 — A secret share's card and deposit card (GET) and its pickup with a code and
 *     deposit with a token (POST) are open: a person with no account picks up or deposits there.
 *   v1.4.8 — 2026-11-06 — GET /index.html is open beside /everything and /start: a constant 301 to the
 *     front page, which holds no content (TARGET-091).
 *   v1.4.7 — 2026-11-05 — A browser navigation to GET /v1/provenance/:id goes to /v1/provenance-open, the
 *     SPA page that reads the record with the session: an AI label's "how this was made" link opens a
 *     new tab, which carries no session, so it answered a signed-in person 401 (seen on orgnode.example).
 *   v1.4.6 — 2026-11-04 — GET /v1/health/live and /v1/health/ready are open, as /v1/health is (codebase analysis 2026-11-03, HA stage 1).
 *   v1.4.5 — 2026-11-04 — A theme's stylesheet, the added faces' stylesheet and the font files are open:
 *     the shell loads them with <link>, which carries no session, so a custom theme never reached a
 *     signed-in person on a signed-in-only node (seen on orgnode.example).
 *   v1.4.4 — 2026-11-01 — The public dataset page /v1/dataset/{owner}/{name} and the share link page
 *     /v1/shared-data open as SPA page addresses (WP9b).
 *   v1.4.3 — 2026-10-31 — isOpenRoute tests the open patterns case-insensitively, as Express routes
 *     paths: /v1/auth/Anonymous and /v1/portfolio/Members passed the gate as open and reached the
 *     handlers the patterns leave out (secaudit 2026-10-31 inv-07).
 *   v1.4.2 — 2026-10-30 — The SPA page addresses come from data/spa-page-paths.ts, the list
 *     routes/portal.ts serves spa.html on. The gate's own copy had missed /v1/appcat/structure,
 *     /v1/secret-allow and /v1/eco-capability-allow, so a link to the structure page an AI handed out
 *     answered a signed-in person SIGN_IN_REQUIRED (seen on orgnode.example).
 *   v1.4.1 — 2026-10-27 — The origin of an app opened to the internet passes the app's own documents
 *     and the open routes only (isOpenedOriginDocument), not every path outside /v1/: the node-wide
 *     agent directory, agent skills, UCP and ACP documents reached strangers there while the apex
 *     answered them 401 (secaudit2026oct26, content-access-gate.ts:opened-app-origin-passes-every-non-v1-path).
 *   v1.4.0 — 2026-10-25 — An app opened to the internet (services/internet-opening/) is the watched
 *     exception: its apex read, its own origin's documents and the public intake routes of the forms
 *     it declares pass. Its other data calls stay closed. The list of openings is in memory
 *     (opening-registry.ts), so a node with none pays one map lookup.
 *   v1.3.0 — 2026-10-19 — Open: the node's own documents the showroom pages link to (site map, page
 *     mirrors, glossary, AI transparency statement, provenance schema, API reference page), the
 *     outbound connection callback and the live stream (its ticket is its credential). A signed-in
 *     person's new tab, an EventSource or the provider's redirect carries no session, so each
 *     answered 401 (signed-in browser audit, scripts/check-signed-in-browser.mjs).
 *   v1.2.0 — 2026-10-19 — An app, welcome-page or company origin passes the served libraries and the
 *     sign-in steps (open routes under /v1/), and a welcome-page or company origin passes its page to
 *     the route that checks the page grant. The app origin answered /v1/libs/* 404, so every app that
 *     loads aimeat-auth.js or aimeat-data.js lost its person; the page origins answered 404 even to a
 *     person holding a page grant (seen on orgnode.example).
 *   v1.1.0 — 2026-10-19 — A browser navigation to the apex app read goes to /v1/app-open instead of
 *     the 401: a new tab carries no session, so every app's Open answered a signed-in person 401
 *     (seen on orgnode.example). API callers and the app's sub-routes keep the 401.
 *   v1.0.0 — 2026-10-17 — Initial (plan doc-mvcn6c7e4e5q, V1).
 */
import type { Request, RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import { signedInOnly } from '../config/visibility.js';
import { isNodeAccount } from '../services/audience.js';
import { mirroredPages } from '../data/public-pages.js';
import { SPA_PAGE_PATHS } from '../data/spa-page-paths.js';
import { localAccountName } from '../utils/gaii.js';
import { prefersHtmlPage } from '../services/node-docs/markdown-negotiation.js';
import { fileOpenRedirect } from './file-open-redirect.js';
import { routePathKey } from './route-path-key.js';
import { appAccessGranted } from '../services/app/access-token.js';
import type { Storage } from '../storage/interface.js';
import { siteOfOrigin } from '../services/subdomain/origin-site.js';
import {
  anyOpenings, isAppOpenToInternet, isOpenedIntakeRoute, isTargetOpenToInternet,
} from '../services/internet-opening/opening-registry.js';
import { strangerMayLoadCortexLib } from '../services/cortex/lib-open.js';
import { error } from './envelope.js';
import { stripTrailingSlashes } from '../utils/url-validator.js';

/** One pattern that matches any of `paths` whole, each taken literally. */
function wholePaths(paths: readonly string[]): RegExp {
  return new RegExp(`^(${paths.map(p => p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})$`);
}

/** `method` null matches every method. A path is matched whole, after its trailing slashes go. */
export const OPEN_ROUTES: ReadonlyArray<{ method: string | null; path: RegExp; why: string }> = [
  // ── The SPA shell and its page addresses (no content in this mode, see the header) ──
  { method: 'GET', path: /^\/$/, why: 'the front page shell' },
  { method: 'GET', path: /^\/(spa|app-silent)\.html$/, why: 'shell files' },
  // /index.html: a constant 301 to `/` (server-bootstrap/static-files.ts, TARGET-091).
  { method: 'GET', path: /^\/(everything|start|index\.html)$/, why: 'redirects to shell pages' },
  { method: 'GET', path: /^\/v1\/(portal|echat)$/, why: 'SPA page addresses served outside the portal list' },
  // The same list routes/portal.ts serves spa.html on, so a page served there opens from a link here.
  { method: 'GET', path: wholePaths(SPA_PAGE_PATHS), why: 'SPA page addresses' },
  // A person's portfolio PAGE, never the portfolio API beside it (catalog, config, data, me, members).
  { method: 'GET', path: /^\/v1\/portfolio\/(?!(catalog|config|data|me|members|upload)$)[^/]+$/, why: 'SPA page address; the shell drops the person from the head in this mode' },
  { method: 'GET', path: /^\/v1\/use-with-ai\/[^/]+\/[^/]+$/, why: 'SPA page address; the shell drops the app from the head in this mode' },
  { method: 'GET', path: /^\/v1\/dataset\/[^/]+\/[^/]+$/, why: 'SPA page address; the shell gives no dataset head in this mode (services/datapackage/landing-page.ts)' },
  { method: 'GET', path: /^\/v1\/mandates\/[^/]+$/, why: 'the public check of an agent mandate: a counterparty outside this node reads it, as a page or as the record (routes/agents/mandates.ts)' },
  { method: 'GET', path: /^\/v1\/(connect|privacy|terms)(\/[^/]+)?$/, why: 'operator-written pages' },
  { method: 'GET', path: /^\/v1\/admin\/(ui|setup)$/, why: 'admin shell and first-run setup page' },
  { method: 'GET', path: /^\/v1\/agents\/verify$/, why: 'device authorization consent page' },
  { method: 'GET', path: /^\/v1\/oauth\/consent$/, why: 'OAuth consent page' },
  { method: 'GET', path: /^\/v1\/backup-computers\/approve$/, why: 'the page that approves a backup computer; the approval itself needs a session' },
  { method: 'GET', path: /^\/v1\/home-computers\/approve$/, why: 'the page that allows a home computer to join; the approval itself needs a session' },
  { method: 'GET', path: /^\/v1\/home-computers\/account$/, why: 'the page that lets a home account use the person\'s account; the approval itself needs a session' },
  { method: 'POST', path: /^\/v1\/federation\/home-account$/, why: 'only a home computer that joined asks it, signed with its node key' },
  { method: 'GET', path: /^\/v1\/federation\/shared-folders(\/[^/]+\/files(\/[^/]+)?)?$/, why: 'only the AIMEAT this home computer joined asks it, signed with its node key' },
  { method: 'GET', path: /^\/v1\/site\/header-nav$/, why: 'the operator\'s navigation' },
  { method: 'GET', path: /^\/v1\/portal\/(cookie-consent\.js|platforms|prompts|prompts\/[^/]+|prompt\/[^/]+)$/, why: 'the node\'s connect prompts and consent script' },
  { method: 'GET', path: /^\/(favicon\.(ico|svg)|sw\.js|app-frame(-core)?\.js|robots\.txt)$/, why: 'static files' },
  { method: 'GET', path: /^\/[A-Za-z0-9_-]+\.txt$/, why: 'domain verification files' },
  { method: 'GET', path: /^\/docs\/specs\/[^/]+$/, why: 'protocol specifications' },
  // ── Sign-in, registration, recovery ──
  { method: null, path: /^\/v1\/auth\/(?!anonymous$).+$/, why: 'sessions, tokens, providers, the silent app grant (cookie-borne)' },
  { method: 'POST', path: /^\/v1\/ghii$/, why: 'registration' },
  { method: 'POST', path: /^\/v1\/owners$/, why: 'registration by API' },
  { method: null, path: /^\/v1\/ghii\/login(\/.*)?$/, why: 'password, passkey, provider and SAML sign-in' },
  { method: null, path: /^\/v1\/ghii\/magic-link(\/.*)?$/, why: 'sign-in links' },
  { method: 'POST', path: /^\/v1\/ghii\/(register-web|verify-email|totp\/verify|account\/recover|email\/(verify|confirm)|password\/(reset|reset-request))$/, why: 'registration, second factor and recovery' },
  { method: 'GET', path: /^\/v1\/ghii\/username-available$/, why: 'registration form' },
  { method: null, path: /^\/v1\/ghii\/verify\/(ftn|eudiw)(\/.*)?$/, why: 'identity verification callbacks' },
  { method: 'POST', path: /^\/v1\/registration-invites$/, why: 'asking for an invitation' },
  { method: null, path: /^\/v1\/invitations\/[^/]+(\/accept)?$/, why: 'accepting an invitation (token in the address)' },
  { method: null, path: /^\/v1\/setup\/(status|wizard|init)$/, why: 'first-run setup' },
  { method: null, path: /^\/v1\/admin\/setup(\/(auth|register|token))?$/, why: 'first-run operator setup' },
  { method: null, path: /^\/v1\/scim\/v2\/.+$/, why: 'SCIM provisioning (its own bearer)' },
  { method: 'GET', path: /^\/v1\/sso\/[^/]+\/metadata$/, why: 'SAML service provider metadata' },
  // ── Agents and apps becoming principals ──
  { method: null, path: /^\/(mcp|v1\/mcp|v2\/mcp\/[^/]+)$/, why: 'MCP endpoints answer their own 401 with the OAuth pointer' },
  { method: null, path: /^\/v1\/mcp\/(register|authorize|authorize-consent|token|token\/revoke)$/, why: 'MCP OAuth' },
  { method: 'GET', path: /^\/\.well-known\/(oauth-authorization-server|oauth-protected-resource(\/.*)?|aimeat|api-catalog|did\.json|http-message-signatures-directory)$/, why: 'OAuth and node discovery, signature keys' },
  { method: 'POST', path: /^\/v1\/agents\/(device-authorize|device-token|verify)$/, why: 'device authorization (RFC 8628)' },
  { method: 'GET', path: /^\/v1\/agents\/(device-authorize\/pending|verify\/info\/[^/]+)$/, why: 'device authorization' },
  { method: 'POST', path: /^\/v1\/agents\/v2\/token$/, why: 'agent token' },
  { method: null, path: /^\/v1\/app-grants\/(scopes|authorize|authorize-consent|token|request\/[^/]+)$/, why: 'app grant steps' },
  { method: null, path: /^\/v1\/oauth-rounds\/[^/]+(\/approve)?$/, why: 'a sign-in round an agent started' },
  // ── Routes that carry their own credential ──
  { method: 'GET', path: /^\/v1\/download\/[^/]+$/, why: 'presigned download token' },
  { method: 'GET', path: /^\/v1\/reuse\/files\/[^/]+(\/[^/]+)?$/, why: 'an address of a shared file, for the account that took it (services/folder-share/transfer.ts)' },
  { method: 'PUT', path: /^\/v1\/upload\/[^/]+$/, why: 'presigned upload token' },
  // A data export's link names one file of one ready export for an hour (services/owner-export/ops.ts
  // resolveDownload), and the browser that opens it sends no session header.
  { method: 'GET', path: /^\/v1\/exports\/download\/[^/]+$/, why: 'a data export\'s signed download link' },
  // A computer a person of this node approved: each endpoint verifies the computer's key, or the
  // one-time code of its approval, before it answers (credential kinds backup-computer and
  // backup-computer-code).
  { method: 'POST', path: /^\/v1\/backup-computers\/[^/]+\/bc_[0-9a-f]{16}\/key$/, why: 'an approved backup computer takes its key (its one-time code)' },
  { method: 'DELETE', path: /^\/v1\/backup-computers\/[^/]+\/bc_[0-9a-f]{16}$/, why: 'an approved backup computer gives up its key (that key)' },
  { method: 'GET', path: /^\/v1\/backup-computers\/[^/]+\/bc_[0-9a-f]{16}\/plan$/, why: 'an approved backup computer reads the sizes (its key)' },
  { method: null, path: /^\/v1\/backup-computers\/[^/]+\/bc_[0-9a-f]{16}\/export$/, why: 'an approved backup computer\'s export (its key)' },
  { method: 'GET', path: /^\/v1\/connections\/media\/[^/]+\/[^/]+$/, why: 'connection media token' },
  { method: null, path: /^\/v1\/outbound\/unsubscribe$/, why: 'unsubscribe token' },
  // A reader of the mailed compliance report stops the mails, often with no account (credential kind
  // report-mail-stop); without the address's token it refuses (routes/admin/compliance-mail.ts).
  { method: 'POST', path: /^\/v1\/public\/compliance-report-mail\/stop$/, why: 'a mailed compliance report\'s stop link (its token)' },
  // Anybody reports content, when the operator allows it; off, the route answers 404 (moderation.public_reports).
  { method: 'POST', path: /^\/v1\/reports$/, why: 'a report on content, without an account' },
  { method: null, path: /^\/v1\/docsign\/wallet(\/.*)?$/, why: 'document-signing wallet session' },
  { method: 'POST', path: /^\/$/, why: 'document-signing wallet response' },
  { method: 'POST', path: /^\/v1\/commerce\/webhooks\/.+$/, why: 'payment webhooks (signed)' },
  // A secret share's pickup and deposit pages, for a person with no account: the card names the share
  // and its maker to whoever holds its unguessable id, the deposit card needs the link's token, and
  // the two writes are refused without a code or a token (credential kinds secret-share-code and
  // secret-share-deposit).
  { method: 'GET', path: /^\/v1\/secret-shares\/shr_[a-z2-7]{20}\/(card|deposit-card)$/, why: 'a secret share\'s pickup and deposit pages (its id; the deposit token)' },
  { method: 'POST', path: /^\/v1\/secret-shares\/shr_[a-z2-7]{20}\/(pickup-with-code|deposit-with-token)$/, why: 'a secret share\'s pickup code or a request\'s deposit token' },
  // Accepting a signing request (a quote) through the one-time link mailed to a person with no account:
  // every route is refused without the link's token (credential kind docsign-link).
  { method: 'POST', path: /^\/v1\/docsign\/link\/ds-[0-9a-f-]{36}\/(card|document|sign)$/, why: 'a signing request\'s one-time acceptance link (its token)' },
  // A booker with no account confirms a booking from the mailed link (/v1/booking-confirm): the GET
  // describes the booking the token names and the POST confirms it (credential kind booking-link);
  // without the token both refuse (routes/company/public.ts).
  { method: null, path: /^\/v1\/public\/bookings\/confirm$/, why: 'a booking\'s mailed confirmation link (its token)' },
  // A signed record a counterparty checks by its address (/v1/attestation-open): a privacy proof, a
  // company statement, an agent mandate (which redirects to /v1/mandates/:id). Each is made to be
  // shown to someone outside the node, read by its unguessable id, as the mandate check above.
  { method: 'GET', path: /^\/v1\/attestations\/[^/]+$/, why: 'the public check of a signed record (its id)' },
  // Federation: the protocol messages a peer signs (POST), and the GETs a handshake needs. The public
  // federation reads (directory, catalogue, book, packages, templates, stats) list this node's
  // people and content, so on this node they answer a signed-in account only.
  { method: 'POST', path: /^\/v1\/federation\/.+$/, why: 'federation protocol messages (signed by the peer; the federation policy decides)' },
  { method: 'GET', path: /^\/v1\/federation\/(node-card|peer\/(introduce|request)\/[^/]+\/status)$/, why: 'federation handshake' },
  // Another node reads a person's signed log at a sign-in through the home or on a forwarded call; it
  // holds no content of the account (federation phase 4, routes/identity/person-identity.ts).
  { method: 'GET', path: /^\/v1\/federation\/person\/[^/]+\/log$/, why: 'a person\'s persistent identifier log' },
  // ── The node describing itself to machines (no person, organism or app named) ──
  { method: 'GET', path: /^\/v1\/(health|health\/live|health\/ready|build)$/, why: 'health, the liveness and readiness probes, and build' },
  { method: 'GET', path: /^\/v1\/spec$/, why: 'the API reference page (the contract, no content)' },
  { method: 'GET', path: /^\/(llms|llms-full)\.txt$/, why: 'the node\'s own agent guide' },
  { method: 'GET', path: /^\/(auth\.md|skill\.md|agents\.txt|openapi\.json|AGENTS\.md)$/, why: 'the node\'s own agent documents' },
  { method: 'GET', path: /^\/v1\/libs(\/.*)?$/, why: 'served library code' },
  // The look of the node's own pages: a theme's stylesheet and the faces the operator added. The shell
  // links them with <link>, which carries no session, so a 401 here left every signed-in person on
  // the built-in look (seen on orgnode.example). Each is the operator's CSS or a font file; neither
  // names a person, an organism or an app. The theme list and the account's choice stay closed.
  { method: 'GET', path: /^\/v1\/themes\/(fonts\.css|fonts\/[^/]+\/[^/]+|[^/]+\/theme\.css)$/, why: 'theme stylesheets and added font files (loaded by <link>, no session)' },
  // The node's own documents the showroom pages link to (a signed-in person's new tab carries no
  // session, so these answered a raw 401): the site map, the markdown mirrors of the authored pages
  // (data/public-pages.ts), the glossary, the AI transparency statement and the provenance schema.
  // Each is built from the code or the operator's config; none names a person, an organism or an app.
  { method: 'GET', path: /^\/sitemap\.md$/, why: 'the node\'s site map (a fixed list of its pages)' },
  { method: 'GET', path: pageMirrors(), why: 'markdown mirrors of the authored pages' },
  { method: 'GET', path: /^\/v1\/glossary\.(md|json)$/, why: 'the glossary (fixed terms)' },
  { method: 'GET', path: /^\/v1\/ai-transparency(\.md)?$/, why: 'the AI transparency statement (from config)' },
  { method: 'GET', path: /^\/v1\/schemas\/ai-provenance\/v1\.json$/, why: 'the provenance record schema' },
  // The provider sends the browser back here at the end of connecting a mail account; the browser
  // carries no session, and the route's own gates are the single-use state and the round cookie.
  { method: 'GET', path: /^\/v1\/connections\/callback(\/[^/]+)?$/, why: 'outbound connection callback (single-use state and round cookie)' },
  // The same for an OAuth MCP server: its authorization server sends the browser back here with no
  // session, and the route's own gates are the single-use state and the round cookie scoped to this
  // path (routes/mcp-servers.ts, services/mcp-client/oauth.ts).
  { method: 'GET', path: /^\/v1\/mcp-servers\/callback$/, why: 'MCP server OAuth callback (single-use state and round cookie)' },
  // An EventSource sends no Authorization header: the stream's credential is the single-use ticket in
  // the address, which POST /v1/events/ticket mints for a signed-in caller behind this gate.
  { method: 'GET', path: /^\/v1\/events$/, why: 'the live stream (single-use ticket from a gated route)' },
  { method: 'GET', path: /^\/v1\/docs$/, why: 'the API reference page (reads the contract, no content)' },
];

/** The markdown mirror paths, exactly as routes/markdown-mirrors.ts registers them. */
function pageMirrors(): RegExp {
  const paths = ['/.md', ...mirroredPages().map(p => (p.path === '/' ? '/index.md' : `${p.path}.md`))];
  return new RegExp(`^(${paths.map(p => p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})$`);
}

/**
 * OPEN_ROUTES as the gate tests them: case-insensitively. Express routes a path whatever its letter
 * case (no router on this node sets caseSensitive), so /v1/auth/Anonymous reaches the
 * /v1/auth/anonymous handler, and a pattern tested case-sensitively let such a spelling past the
 * routes a pattern leaves out by name (secaudit 2026-10-31 inv-07).
 */
const OPEN_ROUTE_TESTS = OPEN_ROUTES.map(r => ({
  method: r.method,
  path: r.path.flags.includes('i') ? r.path : new RegExp(r.path.source, `${r.path.flags}i`),
}));

export function isOpenRoute(method: string, rawPath: string): boolean {
  const path = routePathKey(rawPath);
  const m = method === 'HEAD' ? 'GET' : method;
  return OPEN_ROUTE_TESTS.some(r => (r.method === null || r.method === m) && r.path.test(path));
}

/** The paths an app origin serves in this mode: the app page itself, which asks for a grant. */
const APP_ORIGIN_PAGE = /^\/([^/]+\/[^/]+\.html?)?$/i;

const FRAME_PAGE_SCRIPT = /^\/app-frame(-core)?\.js$/;

/**
 * The documents an app origin publishes about itself (routes/subdomain-origin-docs.ts and
 * routes/subdomain-webmcp.ts): llms.txt, robots.txt, the sitemaps, the markdown mirrors, AGENTS.md,
 * the web-app manifest and icons, the MCP server card, WebMCP, and the app's own legal pages
 * (services/app/legal.ts LEGAL_KIND_INFO; test/unit/content-access-gate-origin-docs.test.ts holds the
 * two lists equal). Spelled here because the gate does not load the app services.
 */
const APP_ORIGIN_DOCUMENT = new RegExp('^/(?:'
  + 'llms(?:-full)?\\.txt|robots\\.txt|sitemap\\.(?:xml|md)|\\.md|index\\.md|AGENTS\\.md|agents\\.md'
  + '|manifest\\.webmanifest|icon\\.svg|apple-touch-icon\\.png'
  + '|\\.well-known/mcp\\.json|\\.well-known/mcp/server-card\\.json|webmcp(?:/.*)?'
  + '|terms|privacy|imprint|refunds|accessibility|cookies|support'
  + ')$');

/** An app's own legal pages on its origin (services/app/legal.ts LEGAL_KIND_INFO paths). */
export const APP_LEGAL_PAGE = /^\/(?:terms|privacy|imprint|refunds|accessibility|cookies|support)$/;

/**
 * The files a browser fetches to install an app and to show its icon: the web-app manifest, the two
 * icons it names, and the tab icon (routes/subdomain-origin-docs.ts installableAppForOrigin). Each of
 * those routes verifies the app's access grant itself.
 */
export const APP_INSTALL_FILE = /^\/(?:manifest\.webmanifest|icon\.svg|apple-touch-icon\.png|favicon\.ico)$/;

/**
 * Whether the request carries an app access grant cookie at all (routes/origin-grant-cookie.ts
 * APP_ACCESS_COOKIE, spelled here because the gate does not load the routes). Only a presence test:
 * the legal page route verifies the grant against the app the origin names.
 */
export function carriesAppAccessGrant(req: Pick<Request, 'headers'>): boolean {
  const header = req.headers.cookie;
  return typeof header === 'string' && header.split(';').some(part => part.trim().startsWith('aimeat_app_access='));
}

/**
 * What the origin of an app opened to the internet serves a stranger beside the page: its own
 * documents, and the open routes, which hold no content (static files such as the favicon). The
 * node's other documents outside /v1/ (the agent directory, the agent skills, the commerce profiles)
 * answer 401 on the apex and so answer 404 here.
 */
export function isOpenedOriginDocument(method: string, rawPath: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const path = rawPath.length > 1 ? stripTrailingSlashes(rawPath) : rawPath;
  if (path.startsWith('/v1/')) return false;
  return APP_ORIGIN_DOCUMENT.test(path) || isOpenRoute(method, path);
}

/**
 * The apex app read, GET /v1/apps/:owner/:filename, with the characters an owner name and an app
 * filename are made of, so the segments go into the query without decoding. `ui/catalogue` is a list
 * route of the same shape.
 */
const APEX_APP_READ = /^\/v1\/apps\/([\w.@~-]+)\/([\w.~-]+)$/;

/**
 * A browser navigation to the apex app read goes to the open page, which holds the session the tab
 * could not carry (routes/apps/open.ts appOpenPage). The store's Open, a feed or notification link and
 * a version link all open a new tab on this address, and a new tab sends no credential even for a
 * signed-in person, so a 401 here broke every app on a signed-in-only node. The redirect names only
 * the address the browser asked for; the open page asks POST .../open with the session, which decides.
 */
function appOpenRedirect(method: string, path: string, accept: string | undefined): string | null {
  if (method !== 'GET' && method !== 'HEAD') return null;
  if (!(accept ?? '').includes('text/html')) return null;
  const m = APEX_APP_READ.exec(path);
  if (!m || (m[1] === 'ui' && m[2] === 'catalogue')) return null;
  return `/v1/app-open?app=${encodeURIComponent(`${m[1]}/${m[2]}`)}`;
}

/**
 * The apex app read carrying an opening grant (`?access=`) that this node signed for exactly the app
 * the address names, still inside its lifetime and from a session that has not ended. On a node
 * without app origins, POST /v1/apps/:owner/:filename/open answers this address, and the open page
 * sends the browser there; the tab carries no session, only the grant. Before 2026-12-11 the redirect
 * above took it back to the open page, which asked for a new grant, and no app opened on such a
 * node. The grant is verified here, not only seen: a forged, expired or other app's grant gets the
 * redirect or the 401 as before. The route verifies it again (routes/apps/read.ts signInGateRefused).
 * The isolated frame's own request (`?mode=frame`) keeps the query and so the grant (static/app-frame.js).
 */
async function grantedAppRead(req: Request): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const access = req.query.access;
  if (typeof access !== 'string' || access === '') return false;
  const m = APEX_APP_READ.exec(req.path);
  if (!m || (m[1] === 'ui' && m[2] === 'catalogue')) return false;
  return appAccessGranted(access, localAccountName(m[1]), m[2]);
}

/** GET /v1/provenance/:id, the record a visible AI label's "how this was made" link names. */
const PROVENANCE_READ = /^\/v1\/provenance\/([\w-]+)$/;

/**
 * A browser navigation to a provenance record goes to the SPA page that reads it with the session
 * (views/provenance-open.js). The label inside an app opens the record in a new tab, and a new tab
 * sends no credential even for a signed-in person, so on a signed-in-only node every label's link
 * answered a raw 401. The test is the route's own (prefersHtmlPage), so only a client that would have
 * got the readable page is redirected; an API caller keeps the 401, and the page's read decides what
 * the session may see. The redirect names only the id the browser asked for.
 */
function provenanceOpenRedirect(req: Request): string | null {
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  const m = PROVENANCE_READ.exec(req.path);
  if (!m || !prefersHtmlPage(req)) return null;
  return `/v1/provenance-open?id=${encodeURIComponent(m[1])}`;
}

/** True for GET /v1/apps/:owner/:filename of an app opened to the internet. */
function openedAppRead(method: string, path: string): boolean {
  if ((method !== 'GET' && method !== 'HEAD') || !anyOpenings()) return false;
  const m = APEX_APP_READ.exec(path);
  return !!m && isAppOpenToInternet(localAccountName(m[1]), m[2]);
}

export function contentAccessGate(
  config: AimeatConfig,
  /** The storage, read late: the server builds it after it mounts this gate (server.ts). */
  storageOf?: () => Storage | null,
): RequestHandler {
  return async (req, res, next) => {
    if (!signedInOnly(config) || req.method === 'OPTIONS') return next();
    if (isNodeAccount(req.auth)) return next();
    if (req.pageOrigin) return next();   // the page host: a frame token names what it serves
    // An app opened to the internet (services/internet-opening/) submits to the forms it declares,
    // on the apex as the intake library calls them; the routes there apply their own guards.
    if (isOpenedIntakeRoute(req.method, req.path)) return next();
    // A library file of a cortex the node ships (aimeat-viewport, aimeat-input), on the apex and on
    // every origin: code the node serves, as /v1/libs/ is. An app loads it with a <script src>, which
    // carries no session. A cortex an owner installed stays closed (services/cortex/lib-open.ts).
    const libStorage = storageOf?.();
    if (libStorage && await strangerMayLoadCortexLib(libStorage, req.method, req.path)) return next();
    if (req.appOrigin || req.portfolioOrigin || req.coOrigin) {
      // The page itself goes to its route, which serves it only on a grant and sends a browser
      // without one to the open page (routes/subdomains.ts, routes/page-open.ts). A welcome page or
      // a company page has only `/`.
      const page = req.appOrigin ? APP_ORIGIN_PAGE.test(req.path) : req.path === '/';
      if (req.method === 'GET' && page) return next();
      // The origin of an app opened to the internet also serves its own documents (the legal pages,
      // llms.txt, the manifest) as on an open node, and nothing else outside /v1/: the node's own
      // discovery documents stay closed as on the apex. Its data calls under /v1/ stay closed. The
      // origin's app is one keyed read, made only while some app is open.
      const storage = storageOf?.();
      if (req.appOrigin && storage && req.subdomain && anyOpenings() && isOpenedOriginDocument(req.method, req.path)) {
        const site = await siteOfOrigin(storage, req);
        if (site && site.enabled && site.kind === 'app' && isTargetOpenToInternet(site.target)) return next();
      }
      // An app's own legal pages go on to their route for a request that carries the app's access
      // grant: the person opened the app, so they may read its privacy notice and terms. The route
      // verifies the grant against this app (routes/subdomain-origin-docs.ts) and answers 404
      // without it. The app origin carries no session, so until 2026-12-07 nobody, members included,
      // could read a legal page of an app that was not opened to the internet.
      if (req.appOrigin && req.method === 'GET' && APP_LEGAL_PAGE.test(req.path) && carriesAppAccessGrant(req)) return next();
      // The same for the files that install the app: the person who may open it may put it on their
      // home screen. Until 2026-12-13 the manifest answered 404 here to everybody, so the page asked
      // for a manifest that never came and no browser offered to install an app on such a node.
      if (req.appOrigin && (req.method === 'GET' || req.method === 'HEAD') && APP_INSTALL_FILE.test(req.path) && carriesAppAccessGrant(req)) return next();
      // The page loads the served libraries and signs in from its own origin. Those routes hold no
      // content and are open on the apex too; the origin's own documents (llms.txt, AGENTS.md) are
      // outside /v1/ and stay closed.
      if (req.path.startsWith('/v1/') && isOpenRoute(req.method, req.path)) return next();
      // The scripts of the page that holds an app on the shared app host (static/app-frame.js), the node's own code.
      if (req.appOrigin && req.method === 'GET' && FRAME_PAGE_SCRIPT.test(req.path)) return next();
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Not found'));
      return;
    }
    if (isOpenRoute(req.method, req.path)) return next();
    // The apex read of an app opened to the internet: the route serves it as on an open node
    // (routes/apps/read.ts asks appAudience, which answers anyone for it).
    if (openedAppRead(req.method, req.path)) return next();
    // The apex app read with a grant POST .../open handed out: the route serves it on that grant.
    if (await grantedAppRead(req)) return next();
    const openPage = appOpenRedirect(req.method, req.path, req.headers.accept) ?? provenanceOpenRedirect(req)
      ?? fileOpenRedirect(req);
    if (openPage) {
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, openPage);
      return;
    }
    res.status(401).json(error(config.nodeId, 'SIGN_IN_REQUIRED',
      'This server shows its content to its own signed-in accounts only. Sign in, or connect your AI to this server, and ask again.'));
  };
}
