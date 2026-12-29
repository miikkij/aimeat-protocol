/**
 * @file src/config/site-contacts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description parseSiteContacts(): the people printed on the public pages, read from
 *   AIMEAT_SITE_CONTACTS. Moved out of config.ts by pure extraction when that file reached the
 *   800-line limit; the code is unchanged and config.ts calls it exactly where it used to.
 * @structure parseSiteContacts() · siteLinksFromEnv() · buildCodeFromEnv()
 * @usage import { siteLinksFromEnv } from './site-contacts.js';
 * @version-history
 *   v1.11.0 — 2026-12-12 — AIMEAT_SITE_DESKTOP_APP_URL: where the Your computers page downloads the
 *     desktop app; unset, the app's latest release, and an empty value hides the download.
 *   v1.10.0 — 2026-11-01 — buildCodeFromEnv(): the store's build code for a place (format in utils/build-code.ts).
 *   v1.9.0 — 2026-11-01 — AIMEAT_SITE_BUILD_QUEUE_URL: the operator's build queue for "build it with you".
 *   v1.8.0 — 2026-11-01 — AIMEAT_SITE_AI_EUR_PER_MESSAGE removed the same night: no message counts
 *     are shown to a customer (Jouni, 1.11 04.00: no promises about what the credit lasts).
 *   v1.7.0 — 2026-11-01 — AIMEAT_SITE_AI_EUR_PER_MESSAGE, kept only when it is a positive decimal up to 1.
 *   v1.6.0 — 2026-10-31 — AIMEAT_SITE_AI_CREDIT_EUR_PER_USD, kept only when it is a positive decimal.
 *   v1.5.0 — 2026-10-30 — AIMEAT_SITE_DEV_LINKS ('auto' unless it says 'show' or 'hide').
 *   v1.4.0 — 2026-10-29 — AIMEAT_SITE_STORE_TOPUP_URL, AIMEAT_SITE_STORE_ORDERS_URL,
 *     AIMEAT_SITE_DEFAULT_LOCALE, AIMEAT_SITE_PURCHASE_PLAN and AIMEAT_SITE_PURCHASE_PACKAGE.
 *   v1.3.0 — 2026-10-06 — AIMEAT_SITE_STORE_SOON_CODE.
 *   v1.2.0 — 2026-10-06 — AIMEAT_SITE_STORE_STATUS ('open' unless it says 'soon') and
 *     AIMEAT_SITE_STORE_NOTE_EN / _FI / _ES.
 *   v1.1.0 — 2026-09-29 — siteLinksFromEnv(): config.ts's siteLinks object, moved here unchanged
 *     when config.ts reached 800 lines, plus the signage screen and its admin panel
 *     (AIMEAT_SITE_SIGNAGE_URL, AIMEAT_SITE_SIGNAGE_ADMIN_URL): the front page showed aimeat.io's own
 *     signage example on every node.
 *   v1.0.0 — 2026-08-11 — Pure extraction from config.ts (max-file-lines). No behaviour change.
 */
import type { SiteContact, SiteLinksConfig } from '../config-types.js';
import { logger } from '../utils/logger.js';

/** The AIMEAT Agency desktop app's latest public release: the Windows installer (.exe). */
export const DESKTOP_APP_RELEASES = 'https://github.com/miikkij/crewaimeat/releases/latest';
import { isEurPerUsd } from '../utils/eur-per-usd.js';
import { BUILD_CODE } from '../utils/build-code.js';

/**
 * AIMEAT_SITE_BUILD_CODE, kept only in the code's format; anything else is no code. Not in siteLinks,
 * which every anonymous visitor's page carries: the owner and their AI read it (services/builder/with-you.ts).
 */
export function buildCodeFromEnv(): string {
  const code = (process.env.AIMEAT_SITE_BUILD_CODE ?? '').trim().toUpperCase();
  return BUILD_CODE.test(code) ? code : '';
}

/**
 * The people printed on the public pages, from `AIMEAT_SITE_CONTACTS` (a JSON array of
 * `{ name, role, email, phone }`, ordered by who should field the first contact).
 *
 * Falls back to the single-contact vars this replaced, and finally to the operator email, so a
 * node configured before multi-contact keeps its card. An entry without an email is dropped:
 * a "talk to a human" card with no way to reach anyone is worse than no card.
 *
 * Malformed JSON degrades to the fallback and warns rather than refusing to boot — a typo in a
 * marketing contact must never take a node down.
 */
export function parseSiteContacts(): SiteContact[] {
  const raw = (process.env.AIMEAT_SITE_CONTACTS ?? '').trim();
  const clean = (c: Partial<SiteContact>): SiteContact => ({
    name: String(c.name ?? '').trim(),
    role: String(c.role ?? '').trim(),
    email: String(c.email ?? '').trim(),
    phone: String(c.phone ?? '').trim(),
    linkedin: String(c.linkedin ?? '').trim(),
  });
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(c => clean(c as Partial<SiteContact>)).filter(c => c.email !== '');
      logger.warn('AIMEAT_SITE_CONTACTS is not a JSON array — ignoring it and falling back');
    } catch (err) {
      logger.warn('AIMEAT_SITE_CONTACTS is not valid JSON — ignoring it and falling back', { error: String(err) });
    }
  }
  const single = clean({
    name: process.env.AIMEAT_SITE_CONTACT_NAME,
    role: process.env.AIMEAT_SITE_CONTACT_ROLE,
    email: process.env.AIMEAT_SITE_CONTACT_EMAIL ?? process.env.AIMEAT_OPERATOR_EMAIL,
    phone: process.env.AIMEAT_SITE_CONTACT_PHONE,
    linkedin: process.env.AIMEAT_SITE_CONTACT_LINKEDIN,
  });
  return single.email ? [single] : [];
}

/** AIMEAT_SITE_DEV_LINKS as the setting holds it: 'show', 'hide', or 'auto' for anything else. */
function devLinksFromEnv(raw: string): SiteLinksConfig['devLinks'] {
  return raw === 'show' || raw === 'hide' ? raw : 'auto';
}

/**
 * Links the public pages point at, from the AIMEAT_SITE_* variables. Empty by design: the marketing
 * pages point at apps that belong to whoever runs the node, and a fresh clone must not advertise
 * aimeat.io's apps or Jouni's phone number. Each empty value hides its link, nav item or section.
 */
export function siteLinksFromEnv(): SiteLinksConfig {
  return {
    learn: process.env.AIMEAT_SITE_LEARN_URL ?? '',
    exchange: process.env.AIMEAT_SITE_EXCHANGE_URL ?? '',
    assessment: process.env.AIMEAT_SITE_ASSESSMENT_URL ?? '',
    roadmap: process.env.AIMEAT_SITE_ROADMAP_URL ?? '',
    paper: process.env.AIMEAT_SITE_PAPER_URL ?? '',
    crm: process.env.AIMEAT_SITE_CRM_URL ?? '',
    radar: process.env.AIMEAT_SITE_RADAR_URL ?? '',
    briefing: process.env.AIMEAT_SITE_BRIEFING_URL ?? '',
    apiAccelerator: process.env.AIMEAT_SITE_API_ACCELERATOR_URL ?? '',
    playbooks: process.env.AIMEAT_SITE_PLAYBOOKS_URL ?? '',
    showcase: process.env.AIMEAT_SITE_SHOWCASE_URL ?? '',
    store: (process.env.AIMEAT_SITE_STORE_URL ?? '').trim(),
    // Anything but 'soon' is 'open', so a typo keeps today's behaviour rather than closing the store.
    storeStatus: (process.env.AIMEAT_SITE_STORE_STATUS ?? '').trim().toLowerCase() === 'soon' ? 'soon' : 'open',
    storeNoteEn: (process.env.AIMEAT_SITE_STORE_NOTE_EN ?? '').trim(),
    storeNoteFi: (process.env.AIMEAT_SITE_STORE_NOTE_FI ?? '').trim(),
    storeNoteEs: (process.env.AIMEAT_SITE_STORE_NOTE_ES ?? '').trim(),
    storeSoonCode: (process.env.AIMEAT_SITE_STORE_SOON_CODE ?? '').trim(),
    storeTopup: (process.env.AIMEAT_SITE_STORE_TOPUP_URL ?? '').trim(),
    storeComputer: (process.env.AIMEAT_SITE_STORE_COMPUTER_URL ?? '').trim(),
    buildQueue: (process.env.AIMEAT_SITE_BUILD_QUEUE_URL ?? '').trim(),
    // A rate that does not read as a positive decimal is no rate: the pages count a dollar as a euro.
    aiCreditEurPerUsd: isEurPerUsd((process.env.AIMEAT_SITE_AI_CREDIT_EUR_PER_USD ?? '').trim())
        ? (process.env.AIMEAT_SITE_AI_CREDIT_EUR_PER_USD ?? '').trim() : '',
    storeOrders: (process.env.AIMEAT_SITE_STORE_ORDERS_URL ?? '').trim(),
    purchasePlan: (process.env.AIMEAT_SITE_PURCHASE_PLAN ?? '').trim(),
    purchasePackage: (process.env.AIMEAT_SITE_PURCHASE_PACKAGE ?? '').trim(),
    // Only a language the node ships; anything else is no language, so the browser's applies.
    defaultLocale: ['en', 'fi', 'es'].includes((process.env.AIMEAT_SITE_DEFAULT_LOCALE ?? '').trim().toLowerCase())
        ? (process.env.AIMEAT_SITE_DEFAULT_LOCALE ?? '').trim().toLowerCase() : '',
    // Anything but 'show' or 'hide' is 'auto', so a typo keeps the default rather than deciding.
    devLinks: devLinksFromEnv((process.env.AIMEAT_SITE_DEV_LINKS ?? '').trim().toLowerCase()),
    incubator: (process.env.AIMEAT_SITE_INCUBATOR_URL ?? '').trim(),
    // Unset: the desktop app's latest public release. Set to "" by an operator who ships no download.
    desktopApp: (process.env.AIMEAT_SITE_DESKTOP_APP_URL ?? DESKTOP_APP_RELEASES).trim(),
    signage: (process.env.AIMEAT_SITE_SIGNAGE_URL ?? '').trim(),
    signageAdmin: (process.env.AIMEAT_SITE_SIGNAGE_ADMIN_URL ?? '').trim(),
    contacts: parseSiteContacts(),
  };
}
