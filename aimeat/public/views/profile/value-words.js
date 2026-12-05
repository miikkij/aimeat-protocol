/**
 * @file public/views/profile/value-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words the Reports and Usage pages say about the time the value report counts as
 *   saved (services/value/time-saved.ts): what a kind of result is called, who set its default
 *   minutes and when, what a goal's baseline is per, and the sentence a person says to their own AI
 *   to get default minutes proposed. One home, so the two pages say one thing the same way.
 *
 *   A KIND comes from the server as a memory key family or a start of one ending in `*`
 *   (`notes.meeting-*`). A person reads the name their AI or they gave it (`label`); the pattern is
 *   said in words under it, never shown as the row's name when a label exists.
 * @structure kindPattern · kindWords · sourceWords · rateWords · askDefaultsPrompt · lastDays · REPORTS_HREF · openUsageValue
 * @usage const { name, meta } = kindWords(k.kind, k.label);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista, the pages).
 */
import { t } from '/js/i18n.js';
import { date, hoursMinutes } from '/js/format.js';
import { openItem } from '/js/open-item.js';

const w = (k, v) => t('valueTime.' + k, v);

/** A workspace record's family: the space is the kind a person knows (`doc`, `invoice`). */
const WORKSPACE_FAMILY = /^organism\.<id>\.w\.<id>\.([^.]+)\.\*$/;

/** Which records a kind covers, in words. */
export function kindPattern(kind) {
  const k = String(kind || '');
  if (k === '*') return w('kind.any');
  const ws = WORKSPACE_FAMILY.exec(k);
  if (ws) return w('kind.workspace', { space: ws[1] });
  if (k.endsWith('*')) return w('kind.starts', { start: k.slice(0, -1) });
  return w('kind.one', { name: k });
}

/** A kind as a row names it: the given name with the pattern under it, or the pattern alone. */
export function kindWords(kind, label) {
  const given = typeof label === 'string' ? label.trim() : '';
  return given ? { name: given, meta: kindPattern(kind) } : { name: kindPattern(kind) };
}

/** Who set a default and when: the AI's proposal, or the person. */
export function sourceWords(k) {
  const who = k.set_by === 'owner' ? 'setByOwner' : 'setByAi';
  return k.set_at ? w(who, { when: date(`${k.set_at}T12:00:00`) }) : w(who + 'NoDate');
}

/** "45 min per result": a goal's baseline or a kind's default, with what it is per. */
export function rateWords(minutes, per = 'result') {
  return w('per.' + (['result', 'week', 'month'].includes(per) ? per : 'result'), { time: hoursMinutes(minutes) });
}

/** The sentence a person says to their own AI to get default minutes proposed. */
export const askDefaultsPrompt = () => w('askAi');

/**
 * The last `days` days ending today, as the Usage page's time window counts them (usage-tab.js
 * getRange), so the Reports page's 30 days and the Usage page's "30 days" are the same days.
 */
export function lastDays(days = 30) {
  const iso = (d) => d.toISOString().split('T')[0];
  const from = new Date();
  from.setDate(from.getDate() - (days - 1));
  return { from: iso(from), to: iso(new Date()) };
}

// `section` is a parameter the profile shell keeps in the address when it opens a tab, and it
// scrolls to that section once the page has drawn it (landing-page.js sectionAsked).
export const REPORTS_HREF = '/v1/profile?tab=reports&section=rp-time';

/** Open the Usage page on the value report, from another profile page (js/open-item.js). */
export const openUsageValue = () => openItem('usage', 'value');
