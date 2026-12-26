/**
 * @file atelier/detail.js
 * @description One record of the app's data model with all it holds: its name, its picture, every
 *   field that has a value with its label, and what can be done to it. The app names the collection and
 *   the record; the labels and formats come from the model, and the view follows the record while it is
 *   open, so a change made in another tab or by an AI is seen here too.
 *
 *   openRecord() is the same in a dialog: what `onPick: 'open'` of records() opens.
 * @parts detail root · picture · title · facts · fact · label · value · actions · related
 * @slots detail title(record) · value(record, field)
 * @variants detail plain
 * @tokens detail --ak-detail-label · --ak-detail-picture
 * @fork detail Do not fork it to leave a field out or to change its words: name the `fields`, or change the model. For one value drawn another way, fill the `value` slot.
 * @use detail view · act
 * @structure detail(spec) → { el, set, destroy } · openRecord(col, rec, opts)
 * @usage
 *   AIMEAT.atelier.detail({ target: '#loan', from: loans, id, actions: ['edit', 'remove'] });
 * @version-history
 *   v0.84.0 — 2026-12-26 — `fields` takes one field of an object by `cash.date`.
 *   v0.83.0 — 2026-12-25 — The title of a `related` list may be a function, which gets how many there are.
 *   v0.83.0 — 2026-12-25 — `related` takes a part of the app's own (`draw`) and a match of its own.
 *   v0.81.0 — 2026-12-25 — Without `id`, the record chosen in the view; who wrote the record and who checked it.
 *   v0.80.0 — 2026-12-25 — `related`: the records that point at this one, under it.
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { el, clear, resolve } from './dom.js';
import { dialog } from './dialog.js';
import { emptyState } from './state.js';
import { partEl, slotInto, applyVariant } from './parts-model.js';
import { aimed, boundActions, follow, standIn } from './model-bind.js';
import { editRecord } from './model-form.js';
import { factLine, factNode, actButton, mainAt } from './fact-parts.js';
import { tb } from './model-i18n.js';
import { fieldAt } from '../data/model-fields.js';

/** @type {((spec: any) => any)|null} */
let drawList = null;

/** How `related` is drawn. records() opens this component, so it cannot be imported here: model-side.js gives it. @param {(spec: any) => any} fn */
export function listsWith(fn) { drawList = fn; }

/**
 * @param {{ target?: string|Element, from: any, id?: string, origin?: boolean, empty?: any, fields?: string[], actions?: any, title?: boolean,
 *   variant?: 'plain', look?: string, parts?: Record<string, any>, with?: any[], onGone?: () => void,
 *   related?: any[] }} spec
 *   `from` is a collection of AIMEAT.data.model(). Without `id`, the record chosen in the view that `from`
 *   is. `origin: false` leaves out who wrote the record. `fields` names what is shown and in which order;
 *   left out, every field with a value is. `actions` are records()'s own. `title: false` leaves the
 *   name out, for a place that already says it. `related` lists records of another kind that point at
 *   this one: `{ from: model.loan, by: 'item', title }` with anything records() takes; `match(other, record)`
 *   says it when no one field does. `{ title, draw(host, record), when(record) }` among them is a part of the
 *   app's own, drawn once for each record; it may answer a handle with
 *   update(record), called when the record changes, and destroy().
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function detail(spec) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const root = partEl('div', 'ak-root ak-detail', 'root', { 'data-ak-data': col.name });
  /** @type {any} */
  let card = null;
  let there = false;
  /** @type {string|null} the record drawn last */
  let last = null;
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  applyVariant(root, conf, ['plain']);
  if (conf.target) resolve(conf.target).appendChild(root);

  const fault = el('p', { class: 'ak-detail__fault', role: 'alert' });

  // What points at the record stands in a part of its own: a change of the record does not draw it again.
  const own = el('div', { class: 'ak-detail__own' });
  root.appendChild(own);
  /** @type {any[]} */
  let lists = [];
  let listed = '';
  /** @type {any[]} */
  let drawnOf = [];
  function drawRelated() {
    const at = aimed(conf);
    const id = drawList && conf.related && at && col.get(at) ? at : '';
    const rec = id ? col.get(id) : null;
    const shown = !id ? [] : conf.related.filter(function (/** @type {any} */ r) { return !r.when || r.when(rec); });
    const same = id === listed && shown.length === drawnOf.length && shown.every(function (/** @type {any} */ r, /** @type {number} */ i) { return r === drawnOf[i]; });
    // The same parts stay as they are, with what the person is writing in them; one that wants to is told.
    if (same) { lists.forEach(function (l) { if (l.update) l.update(rec); }); return; }
    listed = id;
    drawnOf = shown;
    lists.forEach(function (l) { l.destroy(); });
    lists = shown.map(function (/** @type {any} */ r) {
      const box = partEl('section', 'ak-detail__related', 'related');
      const mine = function () { return [r.match ? function (/** @type {any} */ x) { return r.match(x, col.get(id) || rec); } : { [r.by]: String(id) }].concat(r.where == null ? [] : r.where); };
      const name = el('h4', { class: 'ak-detail__relatedname' });
      const say = function () {
        const n = typeof r.title === 'function' && r.from ? r.from.items({ where: mine() }).length : 0;
        name.textContent = typeof r.title === 'function' ? r.title(col.get(id) || rec, n) : r.title || r.from.label;
      };
      const quiet = typeof r.title === 'function' && r.from ? r.from.on(say) : function () {};
      if (r.title !== false) { say(); box.appendChild(name); }
      root.appendChild(box);
      if (r.draw) {
        const host = el('div', { class: 'ak-detail__part' });
        box.appendChild(host);
        const own = r.draw(host, rec);
        return {
          update: function (/** @type {any} */ now) { if (typeof r.title === 'function') say(); if (own && own.update) own.update(now); },
          destroy: function () { quiet(); if (own && own.destroy) own.destroy(); box.remove(); },
        };
      }
      const drawn = /** @type {any} */ (drawList)(Object.assign({ variant: 'dense', onPick: 'open' }, r, {
        target: box, where: mine(),
        with: r.match ? [col].concat(r.with || []) : r.with,
        add: r.add ? Object.assign({}, r.add === true ? {} : typeof r.add === 'string' ? { label: r.add } : r.add, { values: Object.assign(r.by ? { [r.by]: id } : {}, r.add.values) }) : undefined,
      }));
      return { update: typeof r.title === 'function' ? say : undefined, destroy: function () { quiet(); drawn.destroy(); box.remove(); } };
    });
  }

  function paint() {
    if (card) { card.destroy(); card = null; }
    clear(own);
    paintOwn();
    drawRelated();
  }

  function paintOwn() {
    const id = aimed(conf);
    if (id !== last) { last = id; there = false; fault.textContent = ''; }
    const rec = id == null ? null : col.get(id);
    if (!rec) {
      if (col.state !== 'ready') { card = standIn(col, own); return; }
      if (id == null) { const e = conf.empty || {}; card = emptyState({ target: own, tone: 'quiet', title: e.title || tb('chooseOne'), hint: e.hint }); return; }
      card = emptyState({ target: own, title: tb('gone') });
      if (there && conf.onGone) conf.onGone();
      return;
    }
    there = true;
    const names = /** @type {string[]} */ (conf.fields || Object.keys(col.fields));
    names.filter(function (n) { return col.fields[n] && col.fields[n].type === 'picture' && rec[n]; }).forEach(function (n) {
      const box = partEl('div', 'ak-detail__picture', 'picture');
      own.appendChild(box);
      Promise.resolve(col.pictureUrl(rec[n])).then(function (url) {
        if (url && box.isConnected) box.appendChild(el('img', { src: url, alt: '', decoding: 'async' }));
      }).catch(function (e) { console.warn('[atelier] detail: a picture could not be loaded', e); });
    });
    if (conf.title !== false) slotInto(own, conf, 'title', col.text(rec, col.title), { tag: 'h3', cls: 'ak-detail__title', args: [rec] });
    const facts = partEl('dl', 'ak-detail__facts', 'facts');
    names.filter(function (n) { const def = fieldAt(col.fields, n); return n !== col.title && def && def.type !== 'picture'; }).forEach(function (n) {
      const row = factNode(col, rec, n, conf);
      if (row) facts.appendChild(row);
    });
    const from = conf.origin !== false && typeof col.origin === 'function' ? col.origin(rec) : null;
    if (from) facts.appendChild(factLine(tb('origin'), from.text, {}, [rec], { name: 'origin' }));
    if (facts.childNodes.length) own.appendChild(facts);
    const bound = boundActions(col, conf.actions, { edit: function (r, o) { editRecord(col, r, o); }, open: function () { /* it is open */ } });
    const now = (typeof bound === 'function' ? bound(rec) : bound).filter(function (/** @type {any} */ a) { return a.use !== 'open' && (!a.when || a.when(rec)); });
    if (now.length) {
      const bar = partEl('div', 'ak-detail__acts', 'actions');
      now.forEach(function (/** @type {any} */ a, /** @type {number} */ i) { bar.appendChild(actButton(a, rec, { first: i === mainAt(now, rec), part: 'detail', fault: fault })); });
      own.appendChild(bar);
    }
    own.appendChild(fault);
  }

  const off = follow(col, paint, conf.with, root);
  paint();
  return {
    el: root,
    /** Another record (`id`), other fields or other actions. @param {Record<string, any>} patch */
    set(patch) { Object.assign(conf, patch || {}); off.lift(); paint(); },
    destroy() { off(); lists.forEach(function (l) { l.destroy(); }); if (card) card.destroy(); if (root.parentNode) root.parentNode.removeChild(root); },
  };
}

/**
 * One record in a dialog, which closes when the record is gone.
 * @param {any} col @param {any} rec @param {{ fields?: string[], actions?: any, parts?: Record<string, any>, related?: any[] }} [opts]
 */
export function openRecord(col, rec, opts) {
  const o = opts || {};
  /** @type {any} */
  let drawn = null;
  const box = dialog({
    title: col.text(rec, col.title) || col.label, size: 'roomy',
    body: function (host) {
      drawn = detail({ target: host, from: col, id: rec.id, title: false, fields: o.fields, actions: o.actions, parts: o.parts, related: o.related, onGone: function () { box.close('gone'); } });
    },
    onClose: function () { if (drawn) drawn.destroy(); },
  });
  return box;
}
