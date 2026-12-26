/**
 * @file src/utils/calendar-day.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A calendar day written the way a text's language writes it: 22.12.2026 in Finnish,
 *   22/12/2026 in Spanish, 22 December 2026 in English. For a day that is a fact of the text (a due
 *   date, the last day of a link), the same for every reader, so no time zone or reader's format
 *   applies. A moment for one known person is formatForPerson's (services/display-prefs.ts).
 * @structure calendarDayText(day, lang)
 * @usage calendarDayText('2026-12-22', 'fi') // 22.12.2026
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from services/app/internal/accessibility-statement.ts, so the emails that name a
 *     day write it the same way; an ISO time is read by its day.
 */
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The day of an ISO date or time in `lang`; text that is not one comes back as it was. */
export function calendarDayText(day: string, lang: 'en' | 'fi' | 'es'): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!m) return day;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (lang === 'fi') return `${d}.${mo}.${y}`;
  if (lang === 'es') return `${d}/${mo}/${y}`;
  return `${d} ${MONTHS_EN[mo - 1] ?? mo} ${y}`;
}
