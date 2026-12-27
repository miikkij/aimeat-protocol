/**
 * @file spa-page-paths.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page addresses the SPA shell serves under /v1/, in ONE list. Two readers:
 *   routes/portal.ts serves spa.html on each of them, and middleware/content-access-gate.ts lets
 *   each of them through on a signed-in-only node. A browser keeps its session in localStorage, so
 *   a page opened from a link carries no credential even for a signed-in person, and an address the
 *   gate does not know answers a JSON 401 instead of the page.
 *
 *   The two lists were written out separately until 2026-10-30, and three addresses had reached the
 *   router and not the gate: /v1/appcat/structure, /v1/secret-allow and /v1/eco-capability-allow.
 *   On orgnode.example the structure page link an AI handed out showed SIGN_IN_REQUIRED, while
 *   the same page opened through the catalogue worked, because that was a client-side change of
 *   page. Every address here is also in spa.html's ROUTES, or a refresh shows the wrong view.
 * @structure SPA_PAGE_PATHS
 * @usage import { SPA_PAGE_PATHS } from '../data/spa-page-paths.js';
 * @version-history
 *   v1.9.0 — 2026-12-26 — /v1/all, the page the new front page links to (views/landing-all.js).
 *   v1.9.0 — 2026-12-27 — /v1/report, where anybody reports content (consumer accounts phase 5).
 *   v1.9.0 — 2026-12-26 — /v1/extension-allow, where a person allows an extension to use their data (views/extension-allow.js).
 *   v1.8.0 — 2026-12-23 — /v1/report-mail-stop, the page the stop link of a mailed compliance report opens.
 *   v1.7.0 — 2026-12-11 — /v1/support, the Support form the header bar's Support item opens (views/support.js).
 *   v1.6.0 — 2026-12-05 — /v1/sign-link, the page a mailed acceptance link opens (views/sign-link.js).
 *   v1.5.0 — 2026-12-05 — /v1/booking-confirm, the page a booker's mailed link opens (NextGen 2026-12 #7).
 *   v1.5.0 — 2026-11-27 — /v1/app-join, an app's membership page (views/app-join.js).
 *   v1.5.0 — 2026-12-05 — /v1/attestation-open, the page a browser reaches from GET /v1/attestations/:id
 *     (a privacy proof and its signature, NextGen 2026-12 feature 2).
 *   v1.4.0 — 2026-11-23 — /v1/file-open, the page a file link opened in a new tab reaches when the tab
 *     cannot read the file.
 *   v1.3.1 — 2026-11-22 — Comment only: the old /app-catalog.html beside /v1/appcat is removed.
 *   v1.3.0 — 2026-11-14 — /v1/secret-pickup and /v1/secret-deposit, the pages a secret share's link and
 *     a secret request's link open (wish-holvi-salaisuuksien-talletus-jako-ja-nouto-ihmisille-ja-agen).
 *   v1.2.0 — 2026-11-05 — /v1/provenance-open, the page an AI label's record link reaches on a
 *     signed-in-only node.
 *   v1.1.0 — 2026-11-01 — /v1/shared-data, the page a share link opens (WP9b).
 *   v1.0.0 — 2026-10-30 — Initial: moved out of routes/portal.ts with its comments, and read by the
 *     content access gate too.
 */

export const SPA_PAGE_PATHS: readonly string[] = [
  '/v1/profile',
  // The built-in chat. Registered here AND in spa.html's ROUTES, or F5 is a 404.
  '/v1/chat',
  // KOTI — the remake's home path. Registered here AND in spa.html's ROUTES: without both,
  // the view works on a client-side click and 404s on a refresh.
  '/v1/home',
  '/v1/aimeat-os',
  '/v1/app-store',
  '/v1/classic',
  '/v1/portfolio',
  // The Agents section (Agent v2 V3). Registered here AND in spa.html's ROUTES.
  '/v1/fleet',
  '/v1/members',
  '/v1/admin',
  // appcat, the app catalogue on the component library (2026-09-27). Registered here AND in
  // spa.html's ROUTES. The old /app-catalog.html it replaced is removed (2026-11-22).
  '/v1/appcat',
  // One app's structure and status (views/appcat/structure.js, 2026-10-29). Here AND in spa.html.
  '/v1/appcat/structure',
  // The design lab's preview page, which the lab shows in frames. Registered here AND in
  // spa.html's ROUTES.
  '/v1/design-lab/frame',
  '/v1/help',
  '/v1/publicknowledgeviewer',
  '/v1/publicworkspaceviewer',
  // /v1/pricing left this list on 2026-08-28: the page is gone and the address redirects
  // (routes/portal.ts).
  '/v1/how-it-works',
  // The showroom's two companions (2026-08-28): the whole change log, and how an app gets built.
  '/v1/changelog',
  '/v1/how-an-app-builds',
  // The connect story (2026-08-29): the road from "connect the AI you already use" to the
  // guided path, told before the account exists.
  '/v1/connect-your-ai',
  // The new entry (2026-11-20): what the person wants, in their words, and one message for their own AI
  // (views/goal-start.js, skill node:aimeat-goal-recipes).
  '/v1/goal-start',
  // Everything in AIMEAT (2026-09-15): the whole feature list as a page. Registered here AND in
  // spa.html's ROUTES, or F5 is a 404; /everything is its short address.
  '/v1/everything',
  // What the new front page leaves out: the steps, the slides, the prompts and the published apps
  // (views/landing-all.js). Here AND in spa.html's ROUTES.
  '/v1/all',
  '/v1/glossary',
  '/v1/business',
  // The human sibling of the machine-readable statement at /v1/ai-transparency. A different
  // path on purpose: that one is JSON and is mounted ahead of the portal router, so a page there
  // would never be reached, and a compliance statement is not a surface to route by Accept.
  '/v1/transparency',
  '/v1/start',
  '/v1/app-grant',   // H-2 app-grant consent page (SPA)
  '/v1/app-open',    // Opening an app or a page that needs a sign-in (SPA, ?app=<owner>/<file>, ?portfolio=<user>, ?company=<id>; routes/apps/open.ts, routes/page-open.ts)
  '/v1/app-join',    // An app's membership: its price and the purchase, signed in or with an email address (SPA, ?app=<owner>/<file>; routes/apps/membership.ts)
  '/v1/invite',      // Email-invitation accept page (SPA, token in ?token=)
  '/v1/oauth-round', // The owner confirms a sign-in round an agent started (SPA, ?state=)
  '/v1/allow',       // The owner allows what their agent asked for with one press (SPA, ?agent=&need=)
  '/v1/secret-allow', // The owner allows an extension to send a secret to one address (SPA, ?secret=&extension=&host=)
  '/v1/extension-allow', // The person allows what an extension asks to keep about them and to read of theirs (SPA, ?extension=)
  '/v1/eco-capability-allow', // The owner allows another account's capability to run one action of their outside app (SPA, ?app=&capability=)
  '/v1/shared-data', // A person with no account opens a share link: the terms, the key once, the connection file (SPA, ?invite=; services/party-service/invite.ts)
  '/v1/secret-pickup', // A secret share's pickup page: signed in, with a code, or opened on this device (SPA, ?share=; services/secret-shares/)
  '/v1/sign-link', // The page a mailed acceptance link opens: a quote or a signing request, accepted with no account (SPA, ?request=#t=; services/docsign/email-link.ts)
  '/v1/secret-deposit', // A secret request's deposit page, with the link's token after # or signed in (SPA, ?share=#t=; services/secret-shares/)
  '/v1/provenance-open', // An AI label's "how this was made" record, read with the session on a signed-in-only node (SPA, ?id=; middleware/content-access-gate.ts)
  '/v1/file-open', // A file link a new tab opened with no session: the file read with the session (SPA, ?path=; middleware/file-open-redirect.ts)
  '/v1/booking-confirm', // A booker with no account confirms a booking from the mailed link (SPA, ?token=; services/company-public/internal/booking-mail.ts)
  '/v1/report-mail-stop', // A reader of the mailed compliance report stops the mails, with no account (SPA, ?token=; services/compliance-report/report-mail.ts)
  '/v1/report', // Anybody reports content of this server, with no account (SPA, ?url=; routes/moderation/moderation.ts POST /v1/reports)
  '/v1/support', // The Support form the header bar's Support item opens (SPA, ?subject=; views/support.js)
  '/v1/attestation-open', // A signed record a person opened by its address: the record, or a privacy proof's document, and whether the signature holds (SPA, ?id=; routes/attestations.ts)
  // The public dataset page /v1/dataset/{owner}/{name} is parameterized, so routes/portal.ts serves it
  // with its own head and the content access gate names it with a pattern of its own.
];
