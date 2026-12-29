/**
 * @file src/services/config/internal/schema-site-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The site-link settings on the admin Config tab: the apps, the store and the people
 *   this node's public pages point at. A pure move out of config-schema.ts (max-file-lines):
 *   CONFIG_FIELDS spreads these rows where they stood, so the Config tab lists them in the same order.
 * @structure SITE_LINK_CONFIG_FIELDS
 * @usage import { SITE_LINK_CONFIG_FIELDS } from './schema-site-links.js';
 * @version-history
 *   v1.10.0 — 2026-12-29 — site.store_computer_url: where a person buys an agent computer (consumer accounts phase 9).
 *   v1.9.0 — 2026-12-12 — site.desktop_app_url: the desktop app's download on the Your computers page.
 *   v1.8.4 — 2026-12-11 — site.ai_credit_eur_per_usd's description says "AI allowance", the decided
 *     term the screens use; the setting's name stays.
 *   v1.8.3 — 2026-11-26 — site.contacts is `jsonList`: the Config tab edits it as JSON, where one item per
 *     line showed and would have saved "[object Object]".
 *   v1.8.2 — 2026-11-15 — site.store_url, site.signage_admin_url and site.incubator_url say place and link, not door.
 *   v1.8.1 — 2026-11-15 — site.learn_url describes a demo app, not a showroom app.
 *   v1.8.0 — 2026-11-01 — site.build_queue_url: the operator's build queue for "build it with you"
 *     (services/build-with-you.ts; Jouni, 1.11 16.22).
 *   v1.7.0 — 2026-11-01 — site.ai_eur_per_message removed the same night: no message counts are
 *     shown to a customer (Jouni, 1.11 04.00).
 *   v1.6.0 — 2026-11-01 — site.ai_eur_per_message: euros of AI credit per ordinary message, one count
 *     of messages for the store and the place (Jouni's review A3).
 *   v1.5.0 — 2026-10-31 — site.ai_credit_eur_per_usd: euros of AI credit per dollar of the node's key,
 *     set by the fleet service (Jouni's C, 2026-10-31: the owner sees the AI credit in euros).
 *   v1.4.0 — 2026-10-30 — site.dev_links: whether the footer shows the developer links (Jouni,
 *     2026-10-30: one switch, hidden on a node bought from the store unless the operator decides).
 *   v1.3.0 — 2026-10-29 — site.store_topup_url: a customer node's top-up page in the store, set by
 *     the fleet service (UX review 2026-10-29, A1). site.default_locale: the node's own language
 *     before the browser's (C). site.store_orders_url, site.purchase_plan and site.purchase_package:
 *     the customer's orders page and what they bought (B, D).
 *   v1.2.1 — 2026-10-08 — site.store_soon_code's description: the store checks the code (ext:shop's
 *     DISCOUNT_CODE), not Stripe; a Stripe coupon makes the store refuse the payment.
 *   v1.2.0 — 2026-10-06 — site.store_soon_code: the shared discount code "Opens soon" shows when pressed.
 *   v1.1.0 — 2026-10-06 — site.store_status ('open' | 'soon') and site.store_note_en / _fi / _es: the
 *     front page shows the store and its prices while the store does not take orders yet.
 *   v1.0.0 — 2026-10-06 — Moved from config-schema.ts, unchanged.
 */
import type { SiteLinksConfig } from '../../../config/types-site-links.js';
import type { ConfigFieldShape } from '../field-def.js';
import { isEmptyOrHttpUrl, isContactList, oneOf } from '../schema-validators.js';
import { isEurPerUsd } from '../../../utils/eur-per-usd.js';

/** A note is one sentence on the front page: plain text, short. */
const isStoreNote = (v: unknown) => typeof v === 'string' && v.length <= 300;
/** A discount code as the store takes one: letters, digits, - and _, at most 40; empty is none. */
/** A plan's or a package's visible name: plain text, at most 80 characters; empty is none. */
const isPurchaseName = (v: unknown) => typeof v === 'string' && v.length <= 80 && !/[<>]/.test(v);
const isSoonCode = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{0,40}$/.test(v);

export const SITE_LINK_CONFIG_FIELDS: ConfigFieldShape<`siteLinks.${keyof SiteLinksConfig}`>[] = [
  // ── Site links (mutable) ──
  // The apps, the store and the people this node's public pages point at. Every one is empty on a
  // fresh clone and every page renders without it (the link, the nav item or the whole section is
  // dropped), so none of these may ever be required. Mutable: a store opens, an app moves, and the
  // front page should follow without a restart. These are the one nested group in this file; the
  // key addresses config.siteLinks.<name> through readConfigField / writeConfigField.
  { key: 'siteLinks.learn', dotPath: 'site.learn_url', envVar: 'AIMEAT_SITE_LEARN_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Hands-on academy / demo app. Renders the "Learn" nav item when set; empty hides it' },
  { key: 'siteLinks.exchange', dotPath: 'site.exchange_url', envVar: 'AIMEAT_SITE_EXCHANGE_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Capability marketplace app. Renders the "EXCHANGE" nav item and the front page\'s live-proof link when set' },
  { key: 'siteLinks.assessment', dotPath: 'site.assessment_url', envVar: 'AIMEAT_SITE_ASSESSMENT_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Free AI current-state assessment, the business page\'s entry point' },
  { key: 'siteLinks.roadmap', dotPath: 'site.roadmap_url', envVar: 'AIMEAT_SITE_ROADMAP_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Public roadmap and portfolio surface' },
  { key: 'siteLinks.paper', dotPath: 'site.paper_url', envVar: 'AIMEAT_SITE_PAPER_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Agent-written publication, the "work happens without you" proof on the business page' },
  { key: 'siteLinks.crm', dotPath: 'site.crm_url', envVar: 'AIMEAT_SITE_CRM_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'CRM app shown as a business case' },
  { key: 'siteLinks.radar', dotPath: 'site.radar_url', envVar: 'AIMEAT_SITE_RADAR_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Company-intelligence / mention radar app shown as a business case' },
  { key: 'siteLinks.briefing', dotPath: 'site.briefing_url', envVar: 'AIMEAT_SITE_BRIEFING_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Morning briefing board app shown as a business case' },
  { key: 'siteLinks.apiAccelerator', dotPath: 'site.api_accelerator_url', envVar: 'AIMEAT_SITE_API_ACCELERATOR_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Make-an-existing-API-agent-native app shown as a business case' },
  { key: 'siteLinks.playbooks', dotPath: 'site.playbooks_url', envVar: 'AIMEAT_SITE_PLAYBOOKS_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Playbook app (the repeatable change package) shown as a business case' },
  { key: 'siteLinks.showcase', dotPath: 'site.showcase_url', envVar: 'AIMEAT_SITE_SHOWCASE_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'An external site running on AIMEAT, shown as third-party proof' },
  { key: 'siteLinks.store', dotPath: 'site.store_url', envVar: 'AIMEAT_SITE_STORE_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'The store where a visitor buys their own AIMEAT: the ONE place that shows prices. Empty hides the front page\'s store section, every "get your own" control and every price; set, the section renders, the tiers are read from the store\'s public ext:shop/tiers record, and /v1/pricing redirects there' },
  // Whether the store takes orders yet. 'soon' keeps the store section and its prices on the front
  // page and turns every "get your own" control into an "Opens soon" label; /v1/pricing still goes to
  // the store. The default is 'open', so a node that never sets it behaves as before.
  { key: 'siteLinks.storeStatus', dotPath: 'site.store_status', envVar: 'AIMEAT_SITE_STORE_STATUS', type: 'string', ...oneOf('open', 'soon'), immutable: false, description: 'Whether the store takes orders: "open" links every "get your own" control to the store; "soon" keeps the store section and its prices, says the marketplace opens soon, and shows "Opens soon" in place of every link to the store. Has no effect while the store link is empty', range: 'open | soon' },
  { key: 'siteLinks.storeNoteEn', dotPath: 'site.store_note_en', envVar: 'AIMEAT_SITE_STORE_NOTE_EN', type: 'string', validate: isStoreNote, immutable: false, description: 'The English sentence the store section shows while the store status is "soon". Empty shows the default: "The marketplace opens soon."' },
  { key: 'siteLinks.storeNoteFi', dotPath: 'site.store_note_fi', envVar: 'AIMEAT_SITE_STORE_NOTE_FI', type: 'string', validate: isStoreNote, immutable: false, description: 'The Finnish sentence the store section shows while the store status is "soon". Empty shows the default: "Kauppapaikka aukeaa pian."' },
  { key: 'siteLinks.storeNoteEs', dotPath: 'site.store_note_es', envVar: 'AIMEAT_SITE_STORE_NOTE_ES', type: 'string', validate: isStoreNote, immutable: false, description: 'The Spanish sentence the store section shows while the store status is "soon". Empty shows the default: "El mercado abre pronto."' },
  // One discount code for everybody. The store checks it (ext:shop's secret config field DISCOUNT_CODE)
  // and takes the discount off the first payment; a Stripe coupon would make the Stripe total differ
  // from the order, and the store would refuse to settle. This node only shows it: a visitor who
  // presses "Opens soon" gets it to use when the store opens.
  { key: 'siteLinks.storeSoonCode', dotPath: 'site.store_soon_code', envVar: 'AIMEAT_SITE_STORE_SOON_CODE', type: 'string', validate: isSoonCode, immutable: false, description: 'The discount code a visitor gets by pressing "Opens soon" while the store status is "soon": one code for everybody. Set the same code in the store\'s own setting DISCOUNT_CODE (the shop extension); the store checks the code and takes the discount off the first payment. Do not make it a Stripe coupon: the Stripe total then differs from the order and the store refuses the payment. This node only shows the code. Letters, digits, - and _, at most 40. Empty keeps "Opens soon" a label with nothing to press' },
  { key: 'siteLinks.defaultLocale', dotPath: 'site.default_locale', envVar: 'AIMEAT_SITE_DEFAULT_LOCALE', type: 'string', validate: v => typeof v === 'string' && ['', 'en', 'fi', 'es'].includes(v), range: 'en | fi | es, or empty', immutable: false, description: 'The language this node\'s pages use before a visitor chooses one, ahead of the browser\'s. A node bought from the store gets its buyer\'s language. Empty: the browser\'s language' },
  { key: 'siteLinks.devLinks', dotPath: 'site.dev_links', envVar: 'AIMEAT_SITE_DEV_LINKS', type: 'string', ...oneOf('auto', 'show', 'hide'), immutable: false, description: 'Whether the footer shows the developer links: "For Developers", "Run your own AIMEAT", GitHub, and the row for machines (glossary, site map, llms.txt, AGENTS.md, API contract). "auto" shows them except on a node bought from the store (site.purchase_plan set); "show" and "hide" decide for this node. The documents themselves stay served either way', range: 'auto | show | hide' },
  // A customer node's own pages in the store and what its owner bought, set by the fleet service.
  { key: 'siteLinks.storeOrders', dotPath: 'site.store_orders_url', envVar: 'AIMEAT_SITE_STORE_ORDERS_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'The owner\'s orders and invoices in the store. The node adds the person\'s language. Empty hides the "Orders and invoices" link' },
  { key: 'siteLinks.purchasePlan', dotPath: 'site.purchase_plan', envVar: 'AIMEAT_SITE_PURCHASE_PLAN', type: 'string', validate: isPurchaseName, immutable: false, description: 'What the owner bought (Solo, Team), set by the store\'s fleet service. Set, this is a customer\'s node: the welcome on the home, the shorter menu, and no node maintenance in the top bar. Empty: the full view' },
  { key: 'siteLinks.purchasePackage', dotPath: 'site.purchase_package', envVar: 'AIMEAT_SITE_PURCHASE_PACKAGE', type: 'string', validate: isPurchaseName, immutable: false, description: 'The visible name of the package the owner bought with the plan, for the welcome on the home. Empty: no package' },
  { key: 'siteLinks.storeTopup', dotPath: 'site.store_topup_url', envVar: 'AIMEAT_SITE_STORE_TOPUP_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Where this node\'s owner buys more AI allowance: the store\'s top-up page for this node. The node adds the person\'s language. Empty: the notice that the allowance is spent offers no purchase' },
  { key: 'siteLinks.storeComputer', dotPath: 'site.store_computer_url', envVar: 'AIMEAT_SITE_STORE_COMPUTER_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Where a person buys an agent computer that you run for their account. The Your computers page shows it first under "Add a computer", with the person\'s language added, and the person\'s AI gets the address from aimeat_connector_list. Empty: no computer is offered for sale' },
  { key: 'siteLinks.buildQueue', dotPath: 'site.build_queue_url', envVar: 'AIMEAT_SITE_BUILD_QUEUE_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'The operator\'s build queue for "build it with you": the owner\'s one build request waits on this node until the operator\'s fleet service sends it to this queue (GET and PUT /v1/operator/build-request), and the node then asks its status at POST <url>/getStatus. The store\'s fleet service sets it on a node it sold. Empty: the feature is off' },
  { key: 'siteLinks.aiCreditEurPerUsd', dotPath: 'site.ai_credit_eur_per_usd', envVar: 'AIMEAT_SITE_AI_CREDIT_EUR_PER_USD', type: 'string', validate: isEurPerUsd, immutable: false, range: 'a decimal above 0, at most 10, or empty', description: 'On a node bought from the store: euros of AI allowance per US dollar of this node\'s AI key limit, so the owner sees their AI allowance in euros. The store\'s fleet service writes it when it makes the key and again on every top-up, as the AI allowance in euros after the store\'s fee divided by the key\'s dollar limit (the day\'s EUR-per-USD rate it converted at). Empty: a dollar is shown as a euro' },  { key: 'siteLinks.signage', dotPath: 'site.signage_url', envVar: 'AIMEAT_SITE_SIGNAGE_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'The signage screen the front page frames as its "built by asking" example. The pages of the node may then frame that address. Empty hides the example; aimeat.io sets its own screen here' },
  { key: 'siteLinks.signageAdmin', dotPath: 'site.signage_admin_url', envVar: 'AIMEAT_SITE_SIGNAGE_ADMIN_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'The admin panel the front page\'s signage example was made in (the example\'s second link)' },
  { key: 'siteLinks.incubator', dotPath: 'site.incubator_url', envVar: 'AIMEAT_SITE_INCUBATOR_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'The agent incubator (adopt a ready-made helper): the "start here" link on the front page\'s incubator card' },
  { key: 'siteLinks.desktopApp', dotPath: 'site.desktop_app_url', envVar: 'AIMEAT_SITE_DESKTOP_APP_URL', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, description: 'Where the owner downloads the desktop app that connects a computer to this AIMEAT (AIMEAT Agency), shown first on the Your computers page. Unset: the app\'s latest public release. Empty hides the download; the page still shows the two commands' },
  { key: 'siteLinks.contacts', dotPath: 'site.contacts', envVar: 'AIMEAT_SITE_CONTACTS', type: 'object', jsonList: true, validate: isContactList, immutable: false, description: 'People shown on the public pages, in the order they should be approached: a JSON list of {name, role, email, phone, linkedin}. Every "talk to us" control uses the first entry with an email; empty shows no contact card at all' },
];
