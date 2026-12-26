/**
 * @file atelier/record-parts.js
 * @description The small parts apps drew by hand most often: a status badge, a bar against a limit, a list
 *   of facts and a row of buttons for one record. Each takes plain values, or with `from` a record of the
 *   app's data model, and then it follows the record and wears the words and tones the model gives.
 *
 *   A survey of published apps (2026-12-25) found a badge made by hand in three apps of five, a bar and an
 *   action row in one of three and a facts list in one of five.
 * @parts badge root
 * @use badge status
 * @fork badge Do not fork it for a colour: give the value a `tone` in the model; the look says what colour each tone is.
 * @parts meter root · head · label · value · bar · fill · hint
 * @slots meter label · value · hint
 * @variants meter plain · dense
 * @tokens meter --ak-meter-size
 * @use meter status · count
 * @fork meter Copy .ak-meter and .ak-meter__* out of model-parts.css; you keep the tokens and give up the spoken value.
 * @parts facts root · fact · label · value
 * @slots facts value(record or item, field)
 * @variants facts plain
 * @tokens facts --ak-detail-label
 * @use facts view
 * @fork facts Do not fork it to leave a line out: name the `fields`. One value drawn another way is the `value` slot.
 * @parts actionBar root · said
 * @variants actionBar end · fill
 * @use actionBar act
 * @fork actionBar The buttons are the kit's own .ak-btn; a row of your own keeps their look with that class.
 * @structure badge(spec) · meter(spec) · facts(spec) · actionBar(spec) — each → { el, set, destroy }
 * @usage
 *   AIMEAT.atelier.badge({ target: head, from: model.loan, id, show: ['late', 'state'] });
 *   AIMEAT.atelier.meter({ target: box, label: t('budget'), from: model.cost, sum: 'price', of: 5000 });
 * @version-history
 *   v0.84.0 — 2026-12-26 — facts() takes one field of an object by `cash.date`.
 *   v0.81.0 — 2026-12-25 — Without `id`, the record chosen in the view; what cannot be read is said, and so are records
 *     that are not new.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, clear, resolve } from './dom.js';
import { num } from '../_core/format.js';
import { partEl, slotInto, applyVariant } from './parts-model.js';
import { aimed, isCollection, boundActions, cover, follow, standIn } from './model-bind.js';
import { factLine, factNode, actButton, mainAt } from './fact-parts.js';
import { editRecord } from './model-form.js';
import { openRecord } from './detail.js';
import { tb } from './model-i18n.js';
import { fieldAt } from '../data/model-fields.js';

const TONES = ['ok', 'warn', 'err', 'quiet'];

/**
 * Put it on the page and keep it drawn.
 * @param {any} conf @param {HTMLElement} root @param {() => void} draw @param {() => void} [end]
 * @param {{ small?: boolean, covered?: boolean }} [opts]  `covered`: a part of one record, whose place says why it cannot be read
 */
export function standing(conf, root, draw, end, opts) {
  const o = opts || {};
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  if (conf.target) resolve(conf.target).appendChild(root);
  const over = o.covered && isCollection(conf.from) ? cover([conf.from], root, { quiet: true }) : null;
  const paint = function () { if (over) over.paint(); draw(); };
  const off = isCollection(conf.from) ? follow(conf.from, paint, conf.with, { after: root, small: o.small }) : null;
  paint();
  return {
    el: root,
    /** Any part of the spec. @param {Record<string, any>} patch */
    set(patch) { Object.assign(conf, patch || {}); if (off) off.lift(); paint(); },
    destroy() { if (off) off(); if (over) over.destroy(); if (end) end(); if (root.parentNode) root.parentNode.removeChild(root); },
  };
}

/**
 * A status in one word: a tone and what it means.
 * @param {{
 *   target?: string|Element, text?: string, tone?: 'ok'|'warn'|'err'|'quiet',
 *   from?: any, id?: string, show?: string|string[], with?: any[], look?: string,
 * }} spec  with `from` and `id`, what the model says of that record: `show` names conditions and fields, and
 *   the first that applies is shown; left out, the kind's conditions and then its choice. Nothing to say
 *   draws nothing
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function badge(spec) {
  const conf = Object.assign({}, spec);
  const root = el('span', { class: 'ak-root ak-badge', 'data-ak-part': 'root' });
  return standing(conf, root, function () {
    const s = isCollection(conf.from) ? conf.from.sign(conf.from.get(aimed(conf)), conf.show) : { text: conf.text, tone: conf.tone };
    const tone = s && TONES.indexOf(s.tone || '') >= 0 ? ' ak-badge--' + s.tone : '';
    root.className = 'ak-root ak-badge' + tone;
    root.textContent = s && s.text ? s.text : '';
    root.hidden = !root.textContent;
  }, undefined, { small: true });
}

/**
 * How much of a limit is used, as a bar and in words: "3 / 12", "420 € / 500 €".
 * @param {{
 *   target?: string|Element, label?: string, value?: number, of?: any, hint?: string,
 *   from?: any, where?: any, sum?: any, avg?: any, with?: any[],
 *   tone?: 'ok'|'warn'|'err'|'accent'|((share: number) => string), format?: (n: number) => string,
 *   variant?: 'plain'|'dense', look?: string, parts?: Record<string, any>,
 * }} spec  `of` is the limit: a number, or with `from` the records it counts among (`where` as records takes
 *   it, `true` for all). With `from`, the value is how many records `where` keeps, or the `sum` or `avg` of a
 *   field. Without `tone` the bar is the accent, a warning from nine tenths and an error past the limit
 *   when `limit: true`
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function meter(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const root = el('div', { class: 'ak-root ak-meter', 'data-ak-part': 'root' });
  applyVariant(root, conf, ['plain', 'dense']);
  /** @type {any} */
  let waits = null;
  return standing(conf, root, function () {
    if (waits) { waits.destroy(); waits = null; }
    clear(root);
    const col = isCollection(conf.from) ? conf.from : null;
    if (col && col.state !== 'ready') { waits = standIn(col, root); return; }
    const value = col ? col.amount({ where: conf.where, sum: conf.sum, avg: conf.avg }) : Number(conf.value) || 0;
    const of = typeof conf.of === 'number' ? conf.of : col && conf.of != null ? col.amount({ where: conf.of, sum: conf.sum, avg: conf.avg }) : 1;
    const say = conf.format || (col ? col.tally({ by: function () { return ''; }, sum: conf.sum, avg: conf.avg }).text : function (/** @type {number} */ n) { return num(n); });
    const share = of > 0 ? value / of : 0;
    const tone = typeof conf.tone === 'function' ? conf.tone(share) : conf.tone || (conf.limit && share > 1 ? 'err' : conf.limit && share >= 0.9 ? 'warn' : 'accent');
    const words = say(value) + ' / ' + say(of);
    const head = partEl('div', 'ak-meter__head', 'head');
    slotInto(head, conf, 'label', conf.label, { cls: 'ak-meter__label' });
    slotInto(head, conf, 'value', words, { cls: 'ak-meter__value', args: [value, of] });
    root.appendChild(head);
    const fill = partEl('div', 'ak-meter__fill ak-tone-fill--' + tone, 'fill');
    fill.style.setProperty('--ak-fill', (Math.min(Math.max(share, 0), 1) * 100).toFixed(1) + '%');
    root.appendChild(partEl('div', 'ak-meter__bar', 'bar', {
      role: 'progressbar', 'aria-label': conf.label || null, 'aria-valuemin': '0', 'aria-valuemax': String(of), 'aria-valuenow': String(Math.min(value, of)), 'aria-valuetext': words,
    })).appendChild(fill);
    slotInto(root, conf, 'hint', conf.hint, { tag: 'p', cls: 'ak-meter__hint', args: [value, of] });
  }, function () { if (waits) waits.destroy(); });
}

/**
 * Names and values under each other: what a record holds, or lines of the app's own.
 * @param {{
 *   target?: string|Element, items?: { label: string, value: any }[],
 *   from?: any, id?: string, fields?: string[], with?: any[],
 *   variant?: 'plain', look?: string, parts?: Record<string, any>,
 * }} spec  with `from` and `id`, the fields of that record that hold something, in the order of `fields` or
 *   of the model; detail() is the same with the picture, the name and the actions. A value is a text, a number or a node
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function facts(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const root = el('dl', { class: 'ak-root ak-detail ak-facts ak-detail__facts', 'data-ak-part': 'root' });
  applyVariant(root, conf, ['plain']);
  return standing(conf, root, function () {
    clear(root);
    if (!isCollection(conf.from)) {
      (conf.items || []).filter(function (/** @type {any} */ i) { return i && i.value != null && i.value !== ''; })
        .forEach(function (/** @type {any} */ i) { root.appendChild(factLine(i.label, i.value, conf, [i])); });
      return;
    }
    const rec = conf.from.get(aimed(conf));
    if (!rec) return;
    (conf.fields || Object.keys(conf.from.fields)).filter(function (/** @type {string} */ n) { const def = fieldAt(conf.from.fields, n); return def && def.type !== 'picture'; })
      .forEach(function (/** @type {string} */ n) { const row = factNode(conf.from, rec, n, conf); if (row) root.appendChild(row); });
    // An app that names the fields has said what is shown.
    const from = !conf.fields && typeof conf.from.origin === 'function' ? conf.from.origin(rec) : null;
    if (from) root.appendChild(factLine(tb('origin'), from.text, {}, [rec], { name: 'origin' }));
  }, undefined, { covered: true });
}

/**
 * The buttons of one record or of a page, in a row that wraps: the first is the main one, a button waits
 * while its work runs, and a refusal is said under them.
 * @param {{
 *   target?: string|Element, actions: any, from?: any, id?: string, with?: any[],
 *   variant?: 'end'|'fill', look?: string,
 * }} spec  with `from` and `id`, `actions` are those of records(): 'edit', 'remove', 'moves' and the app's
 *   own, and only what that record has now is shown. Without them each is `{ id, label, run, tone, ask, feel }`
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function actionBar(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const root = el('div', { class: 'ak-root ak-actionbar', 'data-ak-part': 'root' });
  const fault = partEl('p', 'ak-actionbar__said', 'said', { role: 'alert' });
  applyVariant(root, conf, ['end', 'fill']);
  return standing(conf, root, function () {
    clear(root);
    const col = isCollection(conf.from) ? conf.from : null;
    const rec = col ? col.get(aimed(conf)) : null;
    if (col && !rec) return;
    const all = col ? boundActions(col, conf.actions, { edit: function (r, o) { editRecord(col, r, o); }, open: function (r, o) { openRecord(col, r, o || undefined); } }) : conf.actions;
    const now = (typeof all === 'function' ? all(rec) : all || []).filter(function (/** @type {any} */ a) { return a && (!a.when || a.when(rec)); });
    now.forEach(function (/** @type {any} */ a, /** @type {number} */ i) { root.appendChild(actButton(a, rec, { first: i === mainAt(now, rec), part: 'actionBar', fault: fault })); });
    root.appendChild(fault);
  }, undefined, { small: true });
}
