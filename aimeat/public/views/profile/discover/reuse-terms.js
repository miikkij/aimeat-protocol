/**
 * @file public/views/profile/discover/reuse-terms.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a material's licence allows, in one line of words, for every page that shows one.
 * @structure USES · termsWords(terms)
 * @usage termsWords(item.terms)   // "You may: change it, publish it. Credit the maker."
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: moved unchanged out of reuse.js, for the page of a shared folder.
 */
import { t } from '/js/i18n.js';

const m = (key, vars) => t('discover.material.' + key, vars);
/** The uses a person asks for, in the order the page shows them. */
export const USES = ['modify', 'publish', 'commercial', 'resell', 'ai_training'];

/** What the terms allow and do not, as one line of words. */
export function termsWords(terms) {
  const uses = terms?.uses || {};
  const list = (answer) => USES.filter((u) => uses[u] === answer).map((u) => m('can.' + u)).join(', ');
  const parts = [];
  if (list('yes')) parts.push(m('allows', { list: list('yes') }));
  if (list('no')) parts.push(m('forbids', { list: list('no') }));
  if (!list('yes') && !list('no')) parts.push(m('unstated'));
  if (terms?.attribution) parts.push(m('creditNeeded'));
  return parts.join(' ');
}
