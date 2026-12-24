/**
 * @file atelier/detail.js
 * @description One record of the app's data model with all it holds: its name, its picture, every
 *   field that has a value with its label, and what can be done to it. The app names the collection and
 *   the record; the labels and formats come from the model, and the view follows the record while it is
 *   open, so a change made in another tab or by an AI is seen here too.
 *
 *   openRecord() is the same in a dialog: what `onPick: 'open'` of records() opens.
 * @parts detail root · picture · title · facts · fact · label · value · actions
 * @slots detail title(record) · value(record, field)
 * @variants detail plain
 * @tokens detail --ak-detail-label · --ak-detail-picture
 * @fork detail Do not fork it to leave a field out or to change its words: name the `fields`, or change the model. For one value drawn another way, fill the `value` slot.
 * @use detail view · act
 * @structure detail(spec) → { el, set, destroy } · openRecord(col, rec, opts)
 * @usage
 *   AIMEAT.atelier.detail({ target: '#loan', from: loans, id, actions: ['edit', 'remove'] });
 * @version-history
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { el, clear, resolve, whileBusy } from './dom.js';
import { dialog, confirm } from './dialog.js';
import { emptyState } from './state.js';
import { partEl, slotInto, applyVariant } from './parts-model.js';
import { boundActions, follow, standIn } from './model-bind.js';
import { editRecord } from './model-form.js';
import { tr, actionFault } from './records-i18n.js';
import { tb } from './model-i18n.js';

/** @param {any} v @param {any} rec */
const say = (v, rec) => (typeof v === 'function' ? String(v(rec)) : v == null ? '' : String(v));

/**
 * @param {{ target?: string|Element, from: any, id: string, fields?: string[], actions?: any, title?: boolean,
 *   variant?: 'plain', look?: string, parts?: Record<string, any>, with?: any[], onGone?: () => void }} spec
 *   `from` is a collection of AIMEAT.data.model(). `fields` names what is shown and in which order;
 *   left out, every field with a value is. `actions` are records()'s own. `title: false` leaves the
 *   name out, for a place that already says it.
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function detail(spec) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const root = partEl('div', 'ak-root ak-detail', 'root', { 'data-ak-data': col.name });
  /** @type {any} */
  let card = null;
  let there = false;
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  applyVariant(root, conf, ['plain']);
  if (conf.target) resolve(conf.target).appendChild(root);

  /** @param {any} a @param {any} rec @param {boolean} first */
  function button(a, rec, first) {
    const tone = a.tone || (first ? 'main' : 'quiet');
    const b = el('button', { type: 'button', class: 'ak-btn' + (tone === 'main' ? ' ak-btn--primary' : tone === 'danger' ? ' ak-btn--danger' : ''), 'data-ak-act': a.id, 'data-ak-noguard': true }, say(a.label, rec));
    b.addEventListener('click', async function () {
      if (a.feel === 'ask') {
        const question = a.ask ? say(a.ask, rec) : tr('ask', { label: say(a.label, rec) });
        if (!await confirm({ title: question, confirmLabel: say(a.label, rec), tone: a.tone === 'danger' ? 'danger' : 'primary' })) return;
      }
      fault.textContent = '';
      Promise.resolve(whileBusy(b, Promise.resolve().then(function () { return a.run(rec); }))).catch(function (e) {
        fault.textContent = actionFault('detail', a.id, e);
      });
    });
    return b;
  }

  const fault = el('p', { class: 'ak-detail__fault', role: 'alert' });

  /** @param {any} rec @param {string} name */
  function factNode(rec, name) {
    const text = col.text(rec, name);
    if (!text) return null;
    const def = col.fields[name];
    const own = def.type === 'url' && /^https?:\/\//i.test(text) ? el('a', { href: text, target: '_blank', rel: 'noopener noreferrer' }, text)
      : def.type === 'email' ? el('a', { href: 'mailto:' + text }, text)
        : def.type === 'phone' ? el('a', { href: 'tel:' + text.replace(/[^\d+]/g, '') }, text) : text;
    const row = partEl('div', 'ak-detail__fact', 'fact', { 'data-ak-field': name });
    row.appendChild(partEl('dt', 'ak-detail__label', 'label')).textContent = def.label;
    slotInto(row, conf, 'value', own, { tag: 'dd', cls: 'ak-detail__value' + (def.type === 'longtext' ? ' ak-detail__value--long' : ''), args: [rec, name] });
    return row;
  }

  function paint() {
    if (card) { card.destroy(); card = null; }
    clear(root);
    const rec = col.get(conf.id);
    if (!rec) {
      if (col.state !== 'ready') { card = standIn(col, root); return; }
      card = emptyState({ target: root, title: tb('gone') });
      if (there && conf.onGone) conf.onGone();
      return;
    }
    there = true;
    const names = /** @type {string[]} */ (conf.fields || Object.keys(col.fields));
    names.filter(function (n) { return col.fields[n] && col.fields[n].type === 'picture' && rec[n]; }).forEach(function (n) {
      const box = partEl('div', 'ak-detail__picture', 'picture');
      root.appendChild(box);
      Promise.resolve(col.pictureUrl(rec[n])).then(function (url) {
        if (url && box.isConnected) box.appendChild(el('img', { src: url, alt: '', decoding: 'async' }));
      }).catch(function (e) { console.warn('[atelier] detail: a picture could not be loaded', e); });
    });
    if (conf.title !== false) slotInto(root, conf, 'title', col.text(rec, col.title), { tag: 'h3', cls: 'ak-detail__title', args: [rec] });
    const facts = partEl('dl', 'ak-detail__facts', 'facts');
    names.filter(function (n) { return n !== col.title && col.fields[n] && col.fields[n].type !== 'picture'; }).forEach(function (n) {
      const row = factNode(rec, n);
      if (row) facts.appendChild(row);
    });
    if (facts.childNodes.length) root.appendChild(facts);
    const bound = boundActions(col, conf.actions, { edit: function (r, o) { editRecord(col, r, o); }, open: function () { /* it is open */ } });
    const now = (typeof bound === 'function' ? bound(rec) : bound).filter(function (/** @type {any} */ a) { return a.use !== 'open' && (!a.when || a.when(rec)); });
    if (now.length) {
      const bar = partEl('div', 'ak-detail__acts', 'actions');
      now.forEach(function (/** @type {any} */ a, /** @type {number} */ i) { bar.appendChild(button(a, rec, i === 0)); });
      root.appendChild(bar);
    }
    root.appendChild(fault);
  }

  const off = follow(col, paint, conf.with);
  paint();
  return {
    el: root,
    /** Another record (`id`), other fields or other actions. @param {Record<string, any>} patch */
    set(patch) { if (patch && patch.id && patch.id !== conf.id) there = false; Object.assign(conf, patch || {}); paint(); },
    destroy() { off(); if (card) card.destroy(); if (root.parentNode) root.parentNode.removeChild(root); },
  };
}

/**
 * One record in a dialog, which closes when the record is gone.
 * @param {any} col @param {any} rec @param {{ fields?: string[], actions?: any, parts?: Record<string, any> }} [opts]
 */
export function openRecord(col, rec, opts) {
  const o = opts || {};
  /** @type {any} */
  let drawn = null;
  const box = dialog({
    title: col.text(rec, col.title) || col.label, size: 'roomy',
    body: function (host) {
      drawn = detail({ target: host, from: col, id: rec.id, title: false, fields: o.fields, actions: o.actions, parts: o.parts, onGone: function () { box.close('gone'); } });
    },
    onClose: function () { if (drawn) drawn.destroy(); },
  });
  return box;
}
