/**
 * @file atelier/model-side.js
 * @description A list with the chosen record beside it, from a data model: the rows, the opened record,
 *   its actions and what points at it, with no code of the app's. On a narrow screen the record takes
 *   the list's place and Back returns, as listDetail() does.
 * @structure boundListDetail(spec, draw) · importing it also gives detail() its `related` lists
 * @usage AIMEAT.atelier.listDetail({ target: '#items', from: model.item, fields: { title: 'name', state: ['late', 'state'] },
 *          actions: ['edit', 'remove'], related: [{ from: model.loan, by: 'item', title: t('loans') }], add: true });
 * @version-history
 *   v0.81.0 — 2026-12-25 — The opened record is the one chosen in the view, when `from` is one.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, resolve } from './dom.js';
import { boundFields, chosenId, follow, standIn } from './model-bind.js';
import { textOf } from './records-data.js';
import { detail, listsWith } from './detail.js';
import { records } from './records.js';
import { addButton } from './fact-parts.js';

listsWith(records);

/**
 * @param {any} spec  listDetail()'s own, with `from`, `where`, `sort` and `limit`. `fields` place the row as in
 *   records() (title, person or note as the second line, state as its badge); `detail` is the spec of
 *   detail() for the opened record, `actions` and `related` its short forms, or `renderDetail(item, body)` with
 *   `item.rec` draws it. `add` offers a new record, and `selected` opens one at first
 * @param {(spec: any) => any} draw  the listDetail that takes `items`
 */
export function boundListDetail(spec, draw) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const root = el('div', { class: 'ak-bound ak-bound--stack' });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  if (conf.target) resolve(conf.target).appendChild(root);
  /** @type {any} */
  let open = null;
  /** @type {any} */
  let waits = null;
  /** @type {any} */
  let pane = null;
  let first = conf.selected;
  const shares = typeof col.select === 'function';
  /** @type {string|null} the record that is open */
  let now = null;

  function rows() {
    const f = boundFields(col, conf.fields);
    const all = col.items({ where: conf.where, sort: conf.sort });
    return (conf.limit ? all.slice(0, conf.limit) : all).map(function (/** @type {any} */ rec) {
      const said = f.state && typeof f.state.show === 'function' ? textOf(rec, f.state) : '';
      const tone = said && f.state.tone ? f.state.tone(rec) : null;
      const sub = [textOf(rec, f.person), textOf(rec, f.note)].filter(Boolean)[0] || (f.more || []).map(function (/** @type {any} */ m) { return textOf(rec, m); }).filter(Boolean)[0];
      return { id: String(rec.id), title: textOf(rec, f.title) || col.label, sub: sub || undefined, badge: said || undefined, badgeTone: tone || undefined, rec: rec };
    });
  }

  const tools = el('div', { class: 'ak-records__tools' });
  if (conf.add) {
    tools.appendChild(addButton(col, conf.add, { cls: 'ak-btn--primary', saved: function (/** @type {any} */ made) {
      if (pane && made && made.id && col.is(made, conf.where)) pane.select(String(made.id));
    } }));
  }
  root.appendChild(tools);

  function make() {
    pane = draw(Object.assign({}, conf, {
      target: root, items: rows(),
      onSelect: function (/** @type {string|null} */ id) { now = id; if (shares && (id || '') !== chosenId(col)) col.select(id); },
      // The opened record follows its own changes, so the pane is drawn again only for another one.
      detailKey: function (/** @type {any} */ item) { return item.id; },
      renderDetail: function (/** @type {any} */ item, /** @type {HTMLElement} */ body) {
        if (open) { open.destroy(); open = null; }
        if (conf.renderDetail) { conf.renderDetail(item, body); return; }
        open = detail(Object.assign({ actions: conf.actions, related: conf.related }, conf.detail, { target: body, from: col, id: item.id, onGone: function () { if (pane) pane.select(null); } }));
      },
    }));
    if (first == null && shares) first = chosenId(col) || null;
    if (first != null) { const id = String(first); first = null; pane.select(id); }
  }

  function paint() {
    if (waits) { waits.destroy(); waits = null; }
    tools.hidden = !conf.add || col.state !== 'ready';
    const items = col.state === 'ready' ? rows() : [];
    if (!items.length) {
      if (open) { open.destroy(); open = null; }
      if (pane) { pane.destroy(); pane = null; }
      waits = standIn(col, root, conf.empty);
      return;
    }
    if (pane) pane.set({ items: items }); else make();
    // Chosen on the map or in another list: opened here without moving the page to it.
    if (shares && pane && chosenId(col) !== (now || '')) {
      const want = chosenId(col);
      if (!want || items.some(function (/** @type {any} */ i) { return i.id === want; })) pane.select(want || null, { still: true });
    }
  }

  const off = follow(col, paint, conf.with, root);
  paint();
  return {
    el: root,
    set: function (/** @type {any} */ patch) {
      Object.assign(conf, patch || {});
      if (patch && 'selected' in patch) { if (pane) pane.select(patch.selected == null ? null : String(patch.selected)); else first = patch.selected; }
      paint();
    },
    /** Open a record, or none with null. */
    select: function (/** @type {string|null} */ id) { if (pane) pane.select(id); else first = id; },
    destroy: function () { off(); if (waits) waits.destroy(); if (open) open.destroy(); if (pane) pane.destroy(); root.remove(); },
  };
}
