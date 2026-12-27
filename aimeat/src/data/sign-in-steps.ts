/**
 * @file sign-in-steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SPA addresses that are steps of signing in: an app's consent window, an
 *   invitation, an allow page. The browser side has the same list as SIGN_IN_STEPS in
 *   public/js/site.js, which a page cannot import from src/; test/unit/sign-in-steps.test.ts holds
 *   the two lists equal.
 *
 *   One reader on the server: routes/portal-spa.ts serves these addresses with the static
 *   agent-facing footer hidden. The store's sign-in window showed the glossary, site map, llms.txt,
 *   AGENTS.md and API contract to a buyer in the middle of signing in (Jouni, 2026-10-31, v27
 *   follow-up B).
 * @structure SIGN_IN_STEP_PATHS
 * @usage import { SIGN_IN_STEP_PATHS } from '../data/sign-in-steps.js';
 * @version-history
 *   v1.5.0 — 2026-12-26 — /v1/extension-allow: the person allows an extension to use their data there.
 *   v1.6.0 — 2026-12-27 — /v1/report: anybody reports content there, with no account (moderation.public_reports).
 *   v1.4.0 — 2026-12-23 — /v1/report-mail-stop: a reader with no account stops the mailed compliance report.
 *   v1.3.0 — 2026-12-06 — /v1/sign-link, /v1/booking-confirm and /v1/attestation-open: a person with no
 *     account accepts a quote, confirms a booking or checks a signed record there.
 *   v1.2.0 — 2026-11-27 — /v1/app-join: buying an app's membership is a step of signing in for a buyer without an account.
 *   v1.1.0 — 2026-11-14 — /v1/secret-pickup and /v1/secret-deposit: a person picks up or fills a secret
 *     share from a link, often with no account (wish-holvi-salaisuuksien-talletus-jako-ja-nouto-ihmisille-ja-agen).
 *   v1.0.0 — 2026-10-31 — Initial.
 */

export const SIGN_IN_STEP_PATHS: ReadonlySet<string> = new Set([
  '/v1/app-grant', '/v1/app-open', '/v1/app-join', '/v1/invite', '/v1/oauth-round', '/v1/allow', '/v1/secret-allow', '/v1/extension-allow', '/v1/eco-capability-allow',
  '/v1/secret-pickup', '/v1/secret-deposit', '/v1/sign-link', '/v1/booking-confirm', '/v1/attestation-open',
  '/v1/report-mail-stop', '/v1/report',
]);
