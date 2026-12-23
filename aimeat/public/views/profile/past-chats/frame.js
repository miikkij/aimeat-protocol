/**
 * @file public/views/profile/past-chats/frame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Past conversations page's files share: the words (x), and the calls. There is
 *   no endpoint of its own: the chosen conversations are memory records with an end date, and what was
 *   found in them are open items, the one list of what the person is going to do.
 * @structure x · xn · api · crumb · chatSentence · matterHref
 * @usage import { x, api } from './frame.js';
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { t, tn } from '/js/i18n.js';
import { apiPost } from '/js/api.js';
import { num } from '/js/format.js';
import { getMemory } from '/js/services/memory.js';
import { listOpenItems, addOpenItem, switchOff } from '/js/services/open-items.js';
import { MATERIAL_PREFIX, MATERIAL_DAYS, ORIGIN } from './material.js';

/** One word of this page. */
export const x = (key, vars) => t('pastChats.' + key, vars);
/** A count of this page in the language's plural form, the number formatted. */
export const xn = (key, n, vars) => tn('pastChats.' + key, n, { ...vars, n: num(n) });

export const api = {
  /** What was found and is still open, newest first. */
  found: async () => (await listOpenItems()).filter((i) => i.origin === ORIGIN),
  /** The names of what was found and has been taken off the list since, newest first. */
  finished: async () => {
    const list = (await getMemory('open-items.list', { soft: true }))?.data?.value;
    return (Array.isArray(list?.closed) ? list.closed : [])
      .filter((i) => i?.origin === ORIGIN && typeof i.title === 'string')
      .sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt)));
  },
  add: (item) => addOpenItem({ ...item, origin: ORIGIN }),
  off: switchOff,
  /** What is kept for the AI now, from the first record; null when nothing is. */
  material: async () => {
    const value = (await getMemory(MATERIAL_PREFIX + '01', { soft: true }))?.data?.value;
    return value?.type === 'aimeat.past-chats/v1' ? value : null;
  },
  /** Keep the chosen conversations. The page deletes what was kept before first, so two choices never mix. */
  keep: async (parts) => {
    for (const p of parts) {
      await apiPost('/v1/memory', { key: p.key, value: p.value, visibility: 'owner', tags: [ORIGIN], ttl_hours: MATERIAL_DAYS * 24 });
    }
  },
};

/** The sentence a person pastes to their own AI to go on with one thing. */
export const chatSentence = (item) => x(item.kind === 'workflow' ? 'repeatSentence' : 'openSentence',
  { title: item.title, detail: item.detail || '' }).replace(/\s+/g, ' ');

/** The Shared matters page with its first form open and this thing's name in it. */
export const matterHref = (item) => `/v1/profile?tab=matters&start=${encodeURIComponent(item.title)}`;

/** The crumb's steps: Settings / Activity / Past conversations. */
export const crumb = () => [t('nav.profile'), t('profile.landing.menuActivity'), t('profile.tabs.pastChats')];
