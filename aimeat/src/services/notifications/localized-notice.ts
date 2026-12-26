/**
 * @file src/services/notifications/localized-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One notification from a text table in English, Finnish and Spanish, written in the
 *   recipient's stored language (the pattern of services/app/member-notices.ts, for services whose
 *   texts are their own table in code). The `{name}` places are filled from `vars`; a variable may
 *   itself have one value per language, and a variable named in `dates` holds an ISO day or time and
 *   is written the way the recipient writes dates.
 *
 *   A failed notification is logged and never thrown: the act it tells about stands.
 * @structure NoticeText · NoticeVars · noticeInLanguage() · sendLocalizedNotice()
 * @usage await sendLocalizedNotice(storage, ownerGhii, { type: 'app_transferred' }, TEXTS.accepted, { app });
 * @version-history
 *   v1.1.0 — 2026-12-26 — `accountSince` is passed to notify (security review portion 60).
 *   v1.0.0 — 2026-12-23 — Initial: the app transfer, shared place, finance and AI function notices were
 *     English for every reader.
 */
import type { Storage } from '../../storage/interface.js';
import { toLocale, type Locale } from '../../i18n.js';
import { calendarDayText } from '../../utils/calendar-day.js';
import { logger } from '../../utils/logger.js';
import { displayPrefsFor, formatForPerson } from '../display-prefs.js';
import { notify } from '../notify.js';
import { fillNotifTemplate } from './recipient-words.js';

export type NoticeText = Record<Locale, { title: string; body: string }>;
/** A value of a `{name}` place: the same in every language, or one per language. */
export type NoticeVars = Record<string, string | number | Record<Locale, string>>;

/** The title and the body in `lang`, with their places filled. */
export function noticeInLanguage(text: NoticeText, lang: Locale, vars: NoticeVars): { title: string; body: string } {
  const v: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(vars)) v[name] = typeof value === 'object' ? value[lang] : value;
  return { title: fillNotifTemplate(text[lang].title, v), body: fillNotifTemplate(text[lang].body, v) };
}

/** Notify `recipient` with `text` in their stored language, English without one. Never throws. */
export async function sendLocalizedNotice(
  storage: Storage, recipient: string, notice: { type: string; link?: string; dates?: string[]; accountSince?: string }, text: NoticeText, vars: NoticeVars,
): Promise<void> {
  try {
    const prefs = await displayPrefsFor(storage, recipient);
    const lang = toLocale(prefs.locale ?? undefined);
    const v = { ...vars };
    for (const name of notice.dates ?? []) {
      const day = v[name];
      if (typeof day === 'string' && day) v[name] = prefs.region ? formatForPerson(prefs, day, { dateStyle: 'medium' }) : calendarDayText(day, lang);
    }
    await notify(storage, recipient, { type: notice.type, ...noticeInLanguage(text, lang, v), ...(notice.link ? { link: notice.link } : {}), ...(notice.accountSince ? { accountSince: notice.accountSince } : {}) });
  } catch (err) {
    logger.warn('localized notice: a notification was not written; the act it tells about stands', { recipient, type: notice.type, error: String(err) });
  }
}
