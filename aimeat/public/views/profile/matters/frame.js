/**
 * @file public/views/profile/matters/frame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Shared matters page's files share: the words (x), the calls to /v1/matters
 *   (the routes the MCP tool aimeat_matter has as its twin), and the helpers that turn an answer into
 *   the reader's words: what waits for the person, the other person's name, the sentence that hands a
 *   matter to one's own AI, and the task lines of the proposal form.
 *
 *   What waits for whom is decided by the node (services/matters/view.ts, waits_for_you); the page
 *   draws it and never works it out again.
 * @structure x · xn · api · nameOf · waitWords · taskLines · chatSentence · crumb
 * @usage import { x, api, waitWords } from './frame.js';
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { t, tn } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { num } from '/js/format.js';

/** One word of this page. */
export const x = (key, vars) => t('matters.' + key, vars);
/** A count of this page in the language's plural form, the number formatted. */
export const xn = (key, n, vars) => tn('matters.' + key, n, { ...vars, n: num(n) });

const path = (id) => `/v1/matters/${encodeURIComponent(id)}`;
const data = (r) => r?.data ?? null;

export const api = {
  list: () => apiGet('/v1/matters?include_closed=true').then(data),
  /** One matter with its newest entries, or the ones before place `before`. */
  read: (id, before) => apiGet(`${path(id)}${before ? `?before=${before}` : ''}`).then(data),
  start: (body) => apiPost('/v1/matters', body).then(data),
  act: (id, action, body = {}) => apiPost(`${path(id)}/act`, { action, ...body }).then(data),
};

/** The other person's name; an erased account has none. */
export const nameOf = (person) => person?.name || x('gone');

/** What waits for the person on a row, the first thing in words; '' when nothing does. */
export function waitWords(row) {
  const first = row.waits_for_you?.[0];
  return first ? x(`wait.${first.what}`) : '';
}

/**
 * The tasks one person does, from a field with one task on each line. A date at the end of a line
 * (YYYY-MM-DD) is the task's due date; the node checks that it exists.
 */
export function taskLines(text, who) {
  return linesOf(text).map((line) => {
    const m = /^(.*\S)\s+(\d{4}-\d{2}-\d{2})$/.exec(line);
    return m ? { what: m[1], who, due: m[2] } : { what: line, who };
  });
}
export const linesOf = (text) => String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);

/** The sentence a person pastes to their own AI to go on with one matter. */
export const chatSentence = (m) => x('chatSentence', { title: m.title, id: m.id });

/** The crumb's steps: Settings / Activity / Shared matters. */
export const crumb = () => [t('nav.profile'), t('profile.landing.menuActivity'), t('profile.tabs.matters')];
