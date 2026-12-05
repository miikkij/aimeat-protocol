/**
 * @file public/js/services/handover.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser's calls to a handover (routes/handover/handover.ts): what a leaving
 *   person hands to a team. The person's own page reads their topics and sends their decision; a
 *   shared place's page reads what was handed over there and, for its lead, the counts; the
 *   operator's pages read the counts per account. The node decides who may read what.
 * @structure myHandover · decideHandover · placeHandover · adminHandover · handoverDay · handoverCounts · handoverLine
 * @usage import { myHandover, decideHandover } from '/js/services/handover.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */
import { apiGet, apiPost } from '/js/api.js';
import { getLocale, t, tn } from '/js/i18n.js';
import { date } from '/js/format.js';

const data = (r) => r?.data ?? null;

/** The signed-in person's own topics, the places they can hand over to, and the counts. */
export const myHandover = () => apiGet('/v1/handover').then(data);

/** The person's decision on one topic: `hand_over` (with `organism_id`), `keep` or `delete`. */
export const decideHandover = (topic, body) => apiPost(`/v1/handover/topics/${encodeURIComponent(topic)}/decide`, { ...body, lang: getLocale() }).then(data);

/** What was handed over to one shared place; `lead` is there for its owners and admins only. */
export const placeHandover = (organismId) => apiGet(`/v1/organisms/${encodeURIComponent(organismId)}/handover`).then(data);

/** The operator's read: every account with a handover, or one account's. */
export const adminHandover = (owner) => apiGet(`/v1/admin/handover${owner ? `?owner=${encodeURIComponent(owner)}` : ''}`).then(data);

/** A stored moment as a day, the way the reader writes days (js/format.js). */
export function handoverDay(iso) {
  return iso ? date(iso) : '';
}

/** The two counts of one person's handover as phrases: "1 topic handed over", "2 wait for this person's decision". */
export function handoverCounts(person) {
  return { handedOver: tn('handover.counts.handedOver', person.handed_over), waiting: tn('handover.counts.waiting', person.waiting) };
}

/** One person's handover in a line: the counts, then what became of the account (`account`: open, closed, gone). */
export function handoverLine(person, { open = false } = {}) {
  const counts = handoverCounts(person);
  // An erased account has nothing left that could wait: the line says what was handed over and that the rest is gone.
  if (person.account === 'gone') return t('handover.counts.lineGone', counts);
  const account = person.account === 'closed' ? t('handover.counts.accountClosed', { day: handoverDay(person.closed_at) })
    : open ? t('handover.counts.accountOpen') : '';
  return [account, t(person.waiting > 0 ? 'handover.counts.line' : 'handover.counts.lineDone', counts)].filter(Boolean).join(' ');
}
