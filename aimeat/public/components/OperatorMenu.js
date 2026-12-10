/**
 * @file public/components/OperatorMenu.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's side menu of the admin pages, as one component: the dark ground that
 *   tells at once that this is the operator's side, a heading that says so ("Operator menu"), the
 *   node id, the groups under a small capital word in the sun colour, the items with their counts on
 *   the right, and the chosen item on the sun. A page passes data, never a class. The look is
 *   css/components/operator-menu.css (main's .adm-sidebar in views/admin.css, unchanged), whose
 *   ground, ink and grey are theme hooks: --operator-menu-ground, --operator-menu-ink,
 *   --operator-menu-dim and --operator-menu-hover (the poster's fixed ink and
 *   paper by default, the same in both modes, so a theme may set them and nothing else flips them).
 *
 *   OperatorMenu({ title, nodeId, groups, active, onPick, label, find, closable })
 *   - title: the heading at the top (t('dashboard.operatorMenu')). nodeId: the node's id under it.
 *   - groups: [{ key, title, items: [{ id, label, count }] }]; `count` shows on the right when it is a
 *     number (0 included, as main showed it).
 *   - active: the chosen item's id. onPick(id): an item was chosen.
 *   - label: the navigation's name for a screen reader (defaults to the title).
 *   - find: (items) => markup. The menu find under the node id, given the groups' markup to show
 *     while nothing is typed (components/MenuFind.js, tone "operator").
 *   - closable: a localStorage key. With it, a group's name is a button that closes and opens the
 *     group, and the closed groups are kept under that key in this browser, so they stay closed on
 *     the next visit. A closed group still shows its chosen item, so the open page is never hidden.
 *     Without it the groups are plain names, as before.
 * @structure OperatorMenu(props) · readClosed(key) · keepClosed(key, keys)
 * @usage html`<${OperatorMenu} title=${t('dashboard.operatorMenu')} nodeId=${nodeId} groups=${groups}
 *          active=${activePage} onPick=${switchPage} closable="aimeat.admin.menu.closed"
 *          find=${(items) => html`<${MenuFind} tone="operator" …>${items}<//>`} />`
 * @version-history
 *   v1.2.0 — 2026-12-10 — `closable`: a group closes and opens on a press of its name, and stays as
 *     the operator left it (wish-operator-menu-grouped-by-task-essentials-first). Additive.
 *   v1.1.0 — 2026-10-14 — `find`: the menu find under the node id, wrapping the groups (additive; with
 *     no `find` the menu draws what it drew).
 *   v1.0.0 — 2026-09-27 — Initial: moved out of views/admin.js (.adm-sidebar, .adm-nav-group,
 *     .adm-nav-item, .cnt, .node-id) with its look unchanged, plus the heading "Operator menu"
 *     (Jouni).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { swallowed } from '/js/swallowed.js';

const html = htm.bind(h);

/** The group keys closed in this browser under `key`; none when there is no storage. */
function readClosed(key) {
  if (!key) return [];
  try {
    const kept = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(kept) ? kept.filter((k) => typeof k === 'string') : [];
  } catch (err) {
    // No storage (a private window) or a damaged value: every group open.
    swallowed('operator-menu: read closed groups', err);
    return [];
  }
}

/** Keep the closed group keys under `key`. */
function keepClosed(key, keys) {
  try { localStorage.setItem(key, JSON.stringify(keys)); } catch (err) {
    // No storage: the groups stay as they are for this visit only.
    swallowed('operator-menu: keep closed groups', err);
  }
}

const chevron = html`<svg class="operator-menu-chevron" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"
  fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2.5 3.75 5 6.25l2.5-2.5"></path></svg>`;

/**
 * @param {{ title?: any, nodeId?: string, groups: Array<{ key?: string, title: any, items: Array<{ id: string, label: any, count?: number|null }> }>, active?: string, onPick: (id: string) => void, label?: string, find?: (items: any) => any, closable?: string }} props
 */
export function OperatorMenu({ title, nodeId, groups = [], active, onPick, label, find, closable }) {
  const [closed, setClosed] = useState(() => readClosed(closable));
  // From the state as it is now, not as this render saw it: two presses before a render both count.
  const toggle = (key) => setClosed((now) => {
    const next = now.includes(key) ? now.filter((k) => k !== key) : [...now, key];
    keepClosed(closable, next);
    return next;
  });

  const item = (it) => html`
    <button type="button" key=${it.id}
      class=${`operator-menu-item${active === it.id ? ' operator-menu-item--active' : ''}`}
      aria-current=${active === it.id ? 'page' : undefined}
      onClick=${() => onPick(it.id)}>
      <span class="operator-menu-label">${it.label}</span>
      ${typeof it.count === 'number' ? html`<span class="operator-menu-count">${it.count}</span>` : null}
    </button>`;

  const items = groups.map((group) => {
    const key = group.key || String(group.title);
    if (!closable) {
      return html`
        <div class="operator-menu-group" key=${key}>${group.title}</div>
        ${group.items.map(item)}`;
    }
    const isClosed = closed.includes(key);
    // A closed group keeps its chosen item in sight: the page that is open never loses its place.
    const shown = isClosed ? group.items.filter((it) => it.id === active) : group.items;
    return html`
      <button type="button" key=${key} class=${`operator-menu-group operator-menu-group--toggle${isClosed ? ' is-closed' : ''}`}
        aria-expanded=${!isClosed} onClick=${() => toggle(key)}>
        <span class="operator-menu-group-name">${group.title}</span>
        ${isClosed ? html`<span class="operator-menu-count">${group.items.length}</span>` : null}
        ${chevron}
      </button>
      ${shown.map(item)}`;
  });
  return html`
    <nav class="operator-menu" aria-label=${label || (typeof title === 'string' ? title : undefined)}>
      ${title ? html`<div class="operator-menu-title">${title}</div>` : null}
      <div class="operator-menu-node">${nodeId || ''}</div>
      ${find ? find(items) : items}
    </nav>`;
}

export default OperatorMenu;
