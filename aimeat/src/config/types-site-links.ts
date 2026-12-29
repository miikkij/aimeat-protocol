/**
 * @file src/config/types-site-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The site-link half of the config types: the apps, the store and the people this
 *   node's public pages point at. Extracted verbatim from config-types.ts on 2026-08-28, when the
 *   store and incubator links took that file past its 800-line limit; config-types.ts re-exports
 *   both interfaces, so every importer is unchanged.
 * @structure SiteContact · SiteLinksConfig
 * @usage import type { SiteLinksConfig, SiteContact } from './types-site-links.js';
 * @version-history
 *   v1.10.0 — 2026-12-12 — desktopApp: where the Your computers page downloads the desktop app.
 *   v1.9.0 — 2026-11-01 — buildQueue: the operator's build queue for "build it with you" (Jouni, 1.11 16.22).
 *   v1.8.0 — 2026-11-01 — aiEurPerMessage removed the same night: no message counts are shown to a
 *     customer (Jouni, 1.11 04.00).
 *   v1.7.0 — 2026-11-01 — aiEurPerMessage: euros of AI credit per ordinary message, set by the fleet
 *     service, so the store and the place count messages the same way (Jouni's review A3).
 *   v1.6.0 — 2026-10-31 — aiCreditEurPerUsd: euros of AI credit per dollar of the node's key, set
 *     by the fleet service, so the pages show the credit in euros at the rate it was bought at.
 *   v1.5.0 — 2026-10-30 — devLinks: whether the footer shows the developer links (Jouni, 2026-10-30).
 *   v1.4.0 — 2026-10-29 — storeTopup: a customer node's own top-up page in the store (UX review
 *     2026-10-29, A1). defaultLocale: the node's own language before the browser's (C). storeOrders,
 *     purchasePlan and purchasePackage: the customer's orders page and what they bought (B, D).
 *   v1.3.0 — 2026-10-06 — storeSoonCode: the shared discount code "Opens soon" shows when pressed.
 *   v1.2.0 — 2026-10-06 — storeStatus ('open' | 'soon') and the per-language storeNote*: the front
 *     page can show the store and its prices while the store does not take orders yet.
 *   v1.1.0 — 2026-09-29 — signage and signageAdmin: the front page's signage example.
 *   v1.0.0 — 2026-08-28 — Pure extraction from config-types.ts v1.6.0. No field changed.
 */

/**
 * Links the public marketing pages (landing, how-it-works, business, help) point at.
 *
 * These are THIS node's own apps and contacts, not protocol features. aimeat.io fills them
 * in from its deployment environment; a fresh clone leaves them empty and every page renders
 * without the link, the nav item or the whole section. Nothing here may be required for a
 * page to work — an operator who sets none of it still gets a coherent site that never
 * advertises somebody else's apps or phone number.
 *
 * Same posture rule as the rest of the config (Rule 10): safe public default in the repo,
 * documented per-node override.
 */
/**
 * One person printed on the public pages. The FIRST entry with an email is the one every
 * "book a demo" / "talk to us" call to action mails, so order it by who should field the
 * first contact rather than by seniority.
 */
export interface SiteContact {
  /** Display name. */
  name: string;
  /** Role line under the name (e.g. "CEO and co-founder"). Optional. */
  role: string;
  /** Contact email. An entry with no email is dropped — it would render as a dead card. */
  email: string;
  /** Phone, rendered as a tel: link. Optional. */
  phone: string;
  /** Profile URL (LinkedIn or equivalent), rendered as a link. Optional. */
  linkedin: string;
}

export interface SiteLinksConfig {
  /** Hands-on academy / showroom app. Renders the "Learn" nav item when set. */
  learn: string;
  /** Capability marketplace app. Renders the "EXCHANGE" nav item when set. */
  exchange: string;
  /** Free AI current-state assessment used as the business-page entry point. */
  assessment: string;
  /** Public roadmap + portfolio surface. */
  roadmap: string;
  /** Agent-written publication, used as the "work happens without you" proof. */
  paper: string;
  /** CRM app. */
  crm: string;
  /** Company-intelligence / mention radar app. */
  radar: string;
  /** Morning briefing board app. */
  briefing: string;
  /** API-acceleration app (make an existing API agent-native). */
  apiAccelerator: string;
  /** Playbook app (the repeatable change package). */
  playbooks: string;
  /** An external node running on AIMEAT, shown as third-party proof. */
  showcase: string;
  /**
   * The store where a visitor buys their own AIMEAT. This is the ONE price door: while it is
   * empty the front page carries no store section and no price, and every "get your own" control
   * elsewhere hides itself. The store is its own AIMEAT instance, so prices live there and only
   * there; this node never states one on its own.
   */
  store: string;
  /**
   * Whether the store takes orders: 'open' (the default) or 'soon'. With 'soon' the front page keeps
   * the store section and its prices, says the marketplace opens soon, and every "get your own"
   * control is an "Opens soon" label instead of a link to the store. Means nothing without `store`.
   */
  storeStatus: 'open' | 'soon';
  /** The sentence that replaces the default "opens soon" notice, per language; empty keeps the default. */
  storeNoteEn: string;
  storeNoteFi: string;
  storeNoteEs: string;
  /**
   * The discount code a visitor gets by pressing "Opens soon" while storeStatus is 'soon'. One code for
   * everybody, created in the store's payment provider by the operator; this node only shows it.
   * Empty keeps "Opens soon" a label with nothing to press.
   */
  storeSoonCode: string;
  /**
   * Where this node's owner buys more AI allowance: the store's top-up page for this node, set by
   * the fleet service that made it. The node adds `lang`. Empty: the notice that the allowance is
   * spent offers no purchase.
   */
  storeTopup: string;
  /**
   * Where a person buys an agent computer that the operator runs for their account
   * (services/operator/hosted-computers.ts). The Your computers page adds the person's language. Empty: the
   * page offers none.
   */
  storeComputer: string;
  /**
   * The operator's build queue for "build it with you": the owner's one build request waits on the
   * node until the operator's fleet service hands it to this queue, and the node then asks its status
   * at `<buildQueue>/getStatus` (services/builder/with-you.ts). Set by the store's fleet service on a
   * node it sold. Empty: off.
   */
  buildQueue: string;
  /**
   * Euros of AI credit per US dollar of the node's key limit, written by the fleet service when it
   * mints the key and again as a total on every top-up: the AI credit after the store's fee divided
   * by the dollar limit, which is the day's EUR-per-USD rate the store converted at. A decimal as
   * text, or empty: the pages then count a dollar as a euro, which is how the keys minted before
   * 2026-10-31 were made (Jouni's C, 2026-10-31: the customer's UI shows the credit in euros).
   */
  aiCreditEurPerUsd: string;
  /** The owner's orders and invoices in the store, set by the fleet service. The node adds `lang`. Empty hides the link. */
  storeOrders: string;
  /**
   * What the owner bought, set by the fleet service on a node it made: the plan's name (Solo, Team)
   * and the package's visible name, or empty. A plan makes this a customer's node: the pages show
   * the customer's view (the welcome, the shorter menu, no node maintenance in the top bar).
   */
  purchasePlan: string;
  purchasePackage: string;
  /**
   * The language this node's pages use before a visitor chooses one, ahead of the browser's: a node
   * bought from the store speaks its buyer's language. One of the shipped locales, or empty.
   */
  defaultLocale: string;
  /**
   * Whether the footer shows the developer links ("For Developers", "Run your own AIMEAT", GitHub and the
   * row for machines: glossary, site map, llms.txt, AGENTS.md, API contract). 'auto' shows them except
   * on a customer's node (purchasePlan set); 'show' and 'hide' decide for every node.
   */
  devLinks: 'auto' | 'show' | 'hide';
  /** The agent incubator: where a visitor adopts a ready-made helper. Empty hides its card's door. */
  incubator: string;
  /**
   * Where the owner downloads the desktop app that connects a computer (AIMEAT Agency). Defaults to
   * the app's latest public release; empty hides the download, and the page keeps the commands.
   */
  desktopApp: string;
  /**
   * The signage screen the front page frames as its "built by asking" example, and the admin panel
   * it was made in. Empty hides the whole example: until 2026-09-29 every node showed aimeat.io's.
   */
  signage: string;
  signageAdmin: string;
  /**
   * People shown on the public pages, in the order they should be approached. Empty means the
   * node prints no contact card and no "talk to us" control at all, which is a valid state.
   */
  contacts: SiteContact[];
}
