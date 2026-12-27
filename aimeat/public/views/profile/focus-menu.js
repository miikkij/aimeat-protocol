/**
 * @file public/views/profile/focus-menu.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Settings & Controls menu in the new view (js/home-view.js, `focus`): Messages and
 *   eleven more pages in sight, and every other page in three groups that open under their name: more
 *   for yourself, for your company, for builders. An operator has the infrastructure group as a fourth.
 *   No page is left out: a page this file does not place falls into the first group, and
 *   test/unit/focus-menu.test.ts holds the lists to SIDEBAR_GROUPS.
 *
 *   What stays in sight without opening a group: a page where something waits for the person, with its
 *   count, and the open page when its group is closed ("Open now: Contexts"). So a link to a page never
 *   opens the whole menu. The pages a person pinned stand first, as in the current view.
 *
 *   On a node the store made, the pages in sight are the ones chosen for that node (CUSTOMER_TAB_IDS).
 *
 *   Two pages have another name in this view, because their names were mixed up with the Wallet and with
 *   Visible to others: the Data Wallet and Visibility. pageName() answers the name for the menu, the path
 *   and the page's title; the search finds both names.
 *   Two pages are one in this view: Agents and Agent status open the Agents page (FOCUS_ELSEWHERE).
 * @structure FOCUS_TOP · FOCUS_GROUPS · FOCUS_ELSEWHERE · FOCUS_NAMES · focusPlaces(ids, { top, operator }) · groupOf(places, id) ·
 *   pageName(id, labelKey, view) · focusFindGroups(places, …) · useOpenGroups() · FocusMenu(props)
 * @usage
 *   const places = focusPlaces(allIds, { operator });
 *   html`<${FocusMenu} places=${places} groups=${openGroups} openId="contexts" waitsOn=${…} renderItem=${…} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view, the settings menu).
 */
import { h } from 'preact';
import { useCallback, useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { rememberedView } from '/js/home-view.js';
import { getSession } from '/js/services/auth.js';
import { SideMenuGroup } from '/components/SideMenu.js';

const html = htm.bind(h);

/** The pages in sight after Messages, in this order. */
export const FOCUS_TOP = [
  'mcp', 'agents', 'memory', 'organisms', 'contacts', 'apps',
  'notifications', 'email', 'exposure', 'dataWallet', 'access',
];

/** The groups that open under their name. */
export const FOCUS_GROUPS = [
  { key: 'own', titleKey: 'profile.landing.focusOwn', mark: 'layers', ids: [
    'discover', 'contexts', 'learned-rules', 'notebook', 'living', 'knowledge', 'boards', 'chatsessions',
    'goals', 'scheduler', 'workflows', 'matters', 'help', 'past-chats', 'portfolio', 'wallet', 'usage', 'vault',
  ] },
  { key: 'company', titleKey: 'profile.landing.focusCompany', mark: 'building', ids: [
    'companies', 'pnl', 'reports', 'visibility', 'kyc', 'publications', 'agreements', 'sharedData',
  ] },
  { key: 'builder', titleKey: 'profile.landing.focusBuilder', mark: 'puzzle', ids: [
    'packages', 'appdev', 'extensions', 'libraries', 'cultivar', 'capabilities', 'skills', 'ai', 'calibrator',
    'work', 'actions', 'offers', 'ecosystem', 'receivers', 'storage',
  ] },
  { key: 'operator', titleKey: 'profile.landing.menuInfra', mark: 'wrench', operator: true, ids: ['federation', 'nodes', 'security'] },
];

/**
 * The pages this view shows on another page: the Agents row opens the Agents page (/v1/home?agents=1),
 * and what Agent status showed is a part of that page. `row`: the page keeps its row in the menu; the
 * search finds both. A link that names one agent (?tab=agents&agent=…) still opens the Settings page.
 */
export const FOCUS_ELSEWHERE = {
  agents: { href: '/v1/home?agents=1', row: true },
  fleet: { href: '/v1/home?agents=1&view=settings', row: false },
};

/** The names of this view, by page id. */
export const FOCUS_NAMES = {
  dataWallet: 'profile.landing.focusNameData',
  visibility: 'profile.landing.focusNameVisitors',
};

/**
 * Where each page of the menu stands: the ones in sight, and each group's own. A page in sight is in no
 * group, and a page no list names goes to the first group, so nothing is ever left out.
 * @param {string[]} every every page the menu has
 * @param {{ top?: Iterable<string>, operator?: boolean }} [opts]
 * @returns {{ top: string[], groups: Array<{ key: string, titleKey: string, mark: string, ids: string[] }> }}
 */
export function focusPlaces(every, { top = FOCUS_TOP, operator = false } = {}) {
  const ids = every.filter((id) => FOCUS_ELSEWHERE[id]?.row !== false);
  const has = new Set(ids);
  const shown = [...top].filter((id) => has.has(id));
  const placed = new Set([...shown, ...FOCUS_GROUPS.flatMap((g) => g.ids)]);
  // A page the usual menu shows and this node's own list does not stands first in the first group.
  const spare = [...ids.filter((id) => FOCUS_TOP.includes(id) && !shown.includes(id)), ...ids.filter((id) => !placed.has(id) && !FOCUS_TOP.includes(id))];
  const groups = FOCUS_GROUPS.filter((g) => !g.operator || operator).map((g) => ({
    key: g.key,
    titleKey: g.titleKey,
    mark: g.mark,
    ids: [...(g.key === 'own' ? spare : []), ...g.ids.filter((id) => has.has(id) && !shown.includes(id))],
  })).filter((g) => g.ids.length > 0);
  return { top: shown, groups };
}

/** The group a page stands in, or null for a page in sight. */
export const groupOf = (places, id) => places.groups.find((g) => g.ids.includes(id)) || null;

/** A page's name in the view the person uses. */
export function pageName(id, labelKey, view = rememberedView(getSession()?.owner)) {
  return t((view === 'focus' && FOCUS_NAMES[id]) || labelKey);
}

/**
 * The menu find's groups in this view: the pages in sight under no heading, then each group under its
 * name. `item(id, name)` answers one row; the search reads the closed groups too.
 */
export function focusFindGroups(places, item) {
  return [
    { key: 'focus-top', title: '', items: [...places.top, ...Object.keys(FOCUS_ELSEWHERE).filter((id) => !FOCUS_ELSEWHERE[id].row)].map(item) },
    ...places.groups.map((g) => ({ key: `focus-${g.key}`, title: t(g.titleKey), items: g.ids.map(item) })),
  ];
}

const STORE_KEY = 'aimeat.sidebar.focusOpen';

/** Which groups are open, remembered in this browser; all closed until the person opens one. */
export function useOpenGroups() {
  const [open, setOpen] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem(STORE_KEY) || '[]')); } catch (err) { swallowed('focus menu: read the open groups', err); return new Set(); }
  });
  const change = useCallback((key, on) => setOpen((prev) => {
    const next = new Set(prev);
    if (on ?? !next.has(key)) next.add(key); else next.delete(key);
    // A blocked store only costs the remembered groups.
    try { localStorage.setItem(STORE_KEY, JSON.stringify([...next])); } catch (err) { swallowed('focus menu: remember the open groups', err); }
    return next;
  }), []);
  return { isOpen: (key) => open.has(key), toggle: (key) => change(key), show: (key) => change(key, true) };
}

/** The id of a group's title in the page, which the path over a page's title scrolls to. */
export const groupAnchor = (key) => `focus-menu-${key}`;

/**
 * The rows under Messages.
 * @param {{ places: ReturnType<typeof focusPlaces>, groups: ReturnType<typeof useOpenGroups>, openId?: string|null,
 *   pins: string[], waitsOn: (id: string) => number, renderItem: (id: string, opts?: { words?: string, key?: string }) => any,
 *   nameOf: (id: string) => string, extra?: Record<string, any> }} props
 */
export function FocusMenu({ places, groups, openId, pins, waitsOn, renderItem, nameOf, extra = {} }) {
  const closed = (id) => { const g = groupOf(places, id); return !!g && !groups.isOpen(g.key) && !pins.includes(id); };
  const all = places.groups.flatMap((g) => g.ids);
  const waiting = all.filter((id) => closed(id) && id !== openId && waitsOn(id) > 0);
  return html`
    ${pins.length ? html`<${SideMenuGroup} title=${t('profile.landing.menuPinned')}>${pins.map((id) => renderItem(id, { key: `pin-${id}` }))}<//>` : null}
    ${places.top.filter((id) => !pins.includes(id)).map((id) => renderItem(id))}
    ${waiting.map((id) => renderItem(id))}
    ${openId && closed(openId) ? renderItem(openId, { words: t('profile.landing.focusOpenNow', { name: nameOf(openId) }), key: 'open-now' }) : null}
    ${places.groups.map((g) => html`
      <${SideMenuGroup} key=${g.key} id=${groupAnchor(g.key)} framed mark=${g.mark} title=${t(g.titleKey)} tally=${g.ids.length}
        collapsed=${!groups.isOpen(g.key)} onToggle=${() => groups.toggle(g.key)}>
        ${g.ids.filter((id) => !pins.includes(id)).map((id) => renderItem(id))}
        ${extra[g.key] || null}
      <//>`)}`;
}

export default FocusMenu;
