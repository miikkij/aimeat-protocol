/**
 * @file appdev-pitfalls-late.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last curated appdev pitfalls of APPDEV_PITFALLS, moved here unchanged by pure extraction so
 *   appdev-pitfalls.ts stays under the line limit. appdev-pitfalls.ts spreads them back in the same place.
 * @structure LATE_PITFALLS — the entries.
 * @usage import { LATE_PITFALLS } from './appdev-pitfalls-late.js';
 * @version-history
 *   v1.1.1 — 2026-12-30 — The three active entries were read against 5.0.0 (CHECKED_5_0); text unchanged.
 *   v1.1.0 — 2026-12-29 — live-check-accepts-test-path and test-card-proves-no-live-payment marked outdated with
 *     retiredBy: skill aimeat-app-payments says both, and the research list has no floor of twenty curated
 *     entries (decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura). Each still opens by its id.
 *   v1.0.0 — 2026-12-29 — Initial: five entries moved from appdev-pitfalls.ts, text unchanged.
 */

import { CHECKED_5_0, type AppdevPitfallEntry } from './appdev-pitfall-types.js';

const E = (e: AppdevPitfallEntry): AppdevPitfallEntry => e;

export const LATE_PITFALLS: AppdevPitfallEntry[] = [
  E({
    id: 'key-in-page-source',
    enforcedBy: 'generated-code-lint:secretFindings',
    title: 'An API key in the page is public: the publish refuses it',
    symptom: 'A page carries an API key, a token or a private key (sk-…, AKIA…, ghp_…, xoxb-…, sk_live_…, a PEM private key) so it can call a service from the browser. Every visitor can read the published page, so the key would be public at publish, and the publish is refused with APP_ARTIFACT_BROKEN.',
    fix: 'Store the key as a secret (aimeat_secret_set, bound to the host it is for) and call the service through an extension action that names {{secret:NAME}}, so the key stays on the node. Revoke the key at its provider, because it already left your machine in the file.',
    appliesTo: ['app', 'publish'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-11-26',
    ...CHECKED_5_0,
  }),
  E({
    id: 'html-built-from-values',
    enforcedBy: 'generated-code-lint:htmlSinkFindings',
    title: 'Build markup from values with textContent or AIMEAT.escapeHtml, never raw',
    symptom: 'The page reads data from outside itself (AIMEAT.data, a fetch, a form field, the address) and writes values into innerHTML, outerHTML, insertAdjacentHTML or document.write with no escape anywhere. A value that holds markup, such as a record another member wrote, then runs as part of the page (cross-site scripting). The publish answer warns.',
    fix: 'Set text with textContent, build elements with createElement, or wrap every value in AIMEAT.escapeHtml(value) before it goes into a template string. For the text of received HTML (a mail body, a feed item) use new DOMParser().parseFromString(html, "text/html").body.textContent: an element of the page given that HTML through innerHTML runs its image onerror on the app\'s page, even when the element is never shown.',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-11-26',
    ...CHECKED_5_0,
  }),
  // ---- taking money (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja) ----
  E({
    id: 'own-payment-check',
    enforcedBy: 'page-code-lint:paymentLinkFindings',
    title: 'Sell one thing once with the app\'s products, never with a payment link and a check of your own',
    symptom: 'An app sells a card, a level or a document to a buyer with no account, and the build grows an outside payment link, an extension that reads the payment provider with a key of its own, a signing key in the extension\'s config, and a second app that only receives the return from the card page because a payment link returns to one fixed address. Each piece is one more place where a paid thing opens without a payment, and the return detour exists only because the link cannot name the page that sold.',
    fix: 'The owner declares products (aimeat_app_manage action products_set, open: true). The page calls AIMEAT.commerce.finishPurchase() on every load, isPaid(product, ref) to decide what to show and buyProduct(product, { ref }) to sell: the card page is on the owner\'s own Stripe account and returns to the page that opened it. What the server hands out is gated in the app\'s extension on ctx.caller.purchases. Read the build section `payments` or skill aimeat-app-payments first; the template comp-paid-once is the pattern.',
    appliesTo: ['app', 'ext'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-12-01',
    ...CHECKED_5_0,
  }),
  E({
    id: 'live-check-accepts-test-path',
    status: 'outdated', retiredBy: 'skill aimeat-app-payments; the node answers a test purchase as not paid once a live key is stored',
    title: 'A check of a live sale must fail when a test or demo path still opens the paid thing',
    symptom: 'The live check of a paid app passes every step, because its script expects the owner\'s demo or test path to open the paid thing. On the live address that path is the hole: anyone who finds it has the paid thing for free. The check measured that the shortcut works, when it had to measure that it is closed.',
    fix: 'Write no test or demo unlock in the app. Test with the owner\'s Stripe test key: the node marks every such purchase as a test purchase and answers it as not paid (reason TEST_PURCHASE) from the day a live key is stored. When you check a live sale, assert the refusals: a purchase that was never paid, an invented purchase id and a test purchase each open nothing, and only a paid one does. Read aimeat_app_manage action sale_check before the sale opens.',
    appliesTo: ['app', 'ext'],
    severity: 'critical',
    source: 'curated',
    updatedAt: '2026-12-01',
    verifiedAt: '2026-12-01',
    verifiedVersion: '4.3.1',
  }),
  E({
    id: 'test-card-proves-no-live-payment',
    status: 'outdated', retiredBy: 'skill aimeat-app-payments: sale_check, one real purchase, refund',
    title: 'A test card cannot prove the live payment: the first real purchase is watched',
    symptom: 'Every step of a paid app works with the payment provider\'s test card, the app is called ready, and the path a real card takes (a live payment, the return, the paid thing opening) has never run. A wrong live key, a missing webhook or a price the provider refuses shows only when the first customer pays.',
    fix: 'After the owner stores the live key, read sale_check (it names a test key, a missing webhook and a price below the provider\'s minimum). Then one real purchase is made from a browser that is not signed in, the paid thing is seen to open, and the payment is refunded at the provider; the purchase then answers REFUNDED. Tell the owner this step is theirs and that it moves real money for a moment.',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-01',
    verifiedAt: '2026-12-01',
    verifiedVersion: '4.3.1',
  }),
];
