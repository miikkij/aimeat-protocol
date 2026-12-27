/**
 * @file src/services/notifications/internal/notice-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The text a `notiftext.` locale key gives in one language, for the web push and for the
 *   digest and alert emails. In a module of its own, so that a caller that sends no push loads none.
 * @structure NoticeText · noticeTextIn
 * @usage const title = noticeTextIn('fi', { key: 'direct_message.title', vars: { from } }) ?? fallback;
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved from push.ts, and digestText of sweeps.ts reads it instead of its own
 *     copy (security review portion 32).
 */
import { createT, type Locale } from '../../../i18n.js';

/** A locale key under `notiftext.` and the values of its places. */
export interface NoticeText { key: string; vars?: Record<string, unknown> }

/** The text the key gives in this language with its {var} filled; null when no language has the key. */
export function noticeTextIn(locale: Locale, text: NoticeText): string | null {
  const full = `notiftext.${text.key}`;
  const said = createT(locale)(full);
  if (said === full) return null;
  // The bell's {var} form (public/js/services/notifications.js), not the server's {{var}}.
  return said.replace(/\{(\w+)\}/g, (m, name: string) => (text.vars && name in text.vars ? String(text.vars[name]) : m));
}
