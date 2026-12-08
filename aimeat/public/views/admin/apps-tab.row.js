/**
 * @file public/views/admin/apps-tab.row.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One app as a row of the list (design canvas "AIMEAT Admin Applications", direction
 *   A): what it is, who owns it, how big, how often it has been opened, how many people forked it,
 *   when it was published, and what an operator can do to it.
 *
 *   DELETING LIVES IN THE ROW MENU. It removes an app, its versions and its screenshot for good and
 *   the owner is not asked, and it used to be a red button on every one of seventy-six rows, beside
 *   Hide and the same size. Taking an app down does everything a mistake needs and is undone in one
 *   press, so that stays on the row and the irreversible one moved behind the three dots.
 *
 *   OPEN IS FIRST because an operator was choosing by filename: the page never offered a way to
 *   look at the app it was about to take off the wall.
 * @structure appChips · AppRow
 * @usage html`<${AppRow} app=${a} onHide=${fn} onRestore=${fn} onDelete=${fn} ... />` inside the page's List
 * @version-history
 *   v1.3.0 — 2026-12-08 — The app's own space on the row (app space phase 4): the owner's cell names
 *     the organism the app belongs to, the figures are the space's bytes, its rows and the times opened,
 *     the time is the space's last read; the chips "Custody" and "Unused"; "Open the space" opens the
 *     logged dialog (apps-tab.space.js).
 *   v1.2.0 — 2026-10-25 — The chip "Open to the internet" on an app a closed node opens to everyone
 *     (`open_to_internet` on GET /v1/admin/apps).
 *   v1.1.1 — 2026-09-28 — No escHtml() on text preact renders: preact escapes text and attributes
 *     itself, so an app name, filename, owner or take-down reason with a quote or an ampersand
 *     showed as &quot; / &amp;.
 *   v1.1.0 — 2026-09-27 — On the library components (page group G5): the row is a List Row (an app
 *     taken down is faded), its chips the Name's marks, the reason its line, the figures Num cells,
 *     the doors action links and the ⋯ menu of the Doors (CardMenu: the arrow keys, Escape, a line
 *     between the groups, the delete in the danger tone). The file writes no class and no style.
 *   v1.0.0 — 2026-09-12 — Initial, with the page in the poster face.
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { dt, fmtBytes, num, Badge } from './shared.js';
import { Row, Name, Cell, Num, When, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';

const html = htm.bind(h);
const A = (key, params) => t('admin.apps.' + key, params);

/** What is true about this app, in chips. The quiet state (on the wall, nothing set) shows none. */
export function appChips(app) {
  const chips = [];
  if (app.operator_hidden) chips.push(html`<${Badge} key="d" type="critical" label=${A('chip.down')} />`);
  if (app.parked) chips.push(html`<${Badge} key="p" type="muted" label=${A('chip.parked')} />`);
  if (app.protected) chips.push(html`<${Badge} key="c" type="info" label=${A('chip.code')} />`);
  // A closed node's watched exception: everyone on the internet sees this app (internet-openings-tab.js).
  if (app.open_to_internet) chips.push(html`<${Badge} key="i" type="watch" label=${A('chip.internet')} />`);
  if (app.operator_seo_blocked) chips.push(html`<${Badge} key="s" type="watch" label=${A('chip.seoBlocked')} />`);
  if (app.custody) chips.push(html`<${Badge} key="k" type="watch" label=${A('chip.custody')} />`);
  if (app.space?.unused_at) chips.push(html`<${Badge} key="u" type="muted" label=${A('chip.unused')} />`);
  if (!app.operator_hidden && !app.parked && (app.downloads || 0) === 0) {
    chips.push(html`<${Badge} key="n" type="muted" label=${A('chip.neverOpened')} />`);
  }
  return chips;
}

export function AppRow({ app, onHide, onRestore, onDelete, onSeo, onSpace, spaceLimit, busy }) {
  const name = app.manifest?.name || app.filename;
  const reason = app.operator_hidden
    ? `${app.operator_hide_reason ? `"${app.operator_hide_reason}" ` : ''}${app.operator_hidden_by
      ? A('takenBy', { by: app.operator_hidden_by, at: dt(app.operator_hidden_at) })
      : ''}`
    : null;
  // The one irreversible action lives in the menu, not on the row.
  const menu = [
    { label: A('menu.open'), onClick: () => window.open(app.download_url, '_blank', 'noopener') },
    { label: app.operator_seo_blocked ? A('menu.seoAllow') : A('menu.seoBlock'), onClick: () => onSeo(app) },
    app.stable_id && { label: A('menu.space'), onClick: () => onSpace(app) },
    { divider: true },
    !app.operator_hidden && { label: A('menu.takeDown'), onClick: () => onHide(app) },
    { label: A('menu.delete'), onClick: () => onDelete(app), danger: true },
  ];

  return html`
    <${Row} faded=${!!app.operator_hidden}>
      <${Name} meta=${`${app.filename ?? ''}${app.version_number ? ` · v${num(app.version_number)}` : ''}`}
        marks=${appChips(app)} desc=${reason || null}>${name}<//>
      <${Cell} meta sub=${app.organism ? app.organism.name : ''}>${app.owner}<//>
      <${Num} quiet title=${spaceLimit ? A('spaceOf', { of: fmtBytes(spaceLimit) }) : undefined}>${fmtBytes(app.space?.bytes || 0)}<//>
      <${Num} quiet>${num(app.space?.rows || 0)}<//>
      <${Num} quiet>${num(app.downloads || 0)}<//>
      <${When}>${app.space?.last_read_at ? dt(app.space.last_read_at) : '—'}<//>
      <${Doors} menu=${menu} menuLabel=${A('more')}>
        <${Action} small soft href=${app.download_url} newTab>${A('open')}<//>
        ${app.stable_id && (app.space?.bytes || 0) > 0 ? html`<${Action} small soft onClick=${() => onSpace(app)}>${A('openSpace')}<//>` : null}
        ${app.operator_hidden
          ? html`<${Action} small soft disabled=${busy} onClick=${() => onRestore(app)}>${A('putBack')}<//>`
          : html`<${Action} small soft disabled=${busy} onClick=${() => onHide(app)}>${A('takeDown')}<//>`}
      <//>
    <//>`;
}
