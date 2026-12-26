/**
 * @file atelier/model-steps.js
 * @description Where a record is on its way, and the things that are ticked off one by one. The stages
 *   are the values of a choice field in the order the model lists them, and the buttons beside them are
 *   the `moves` the model declares, so which button shows at which stage is said in one place.
 *
 *   A value with `off: true` in the model (cancelled, lost) is an end outside the way: a record that
 *   ended there shows that word and no stage as reached.
 * @parts checklist root · head · progress · list · item · box · text · add
 * @slots checklist extra(record)
 * @variants checklist dense · plain
 * @tokens checklist --ak-checklist-gap
 * @use checklist list · pick · status
 * @fork checklist Do not fork it for one more line: `fields.sub` names it, and the `extra` slot takes a node of yours.
 * @structure boundSteps(spec, draw) · checklist(spec) → { el, set, destroy }
 * @usage
 *   AIMEAT.atelier.steps({ target: head, from: model.order, id, actions: ['moves'] });
 *   AIMEAT.atelier.checklist({ target: box, from: model.task, where: { trip: id }, add: true });
 * @version-history
 *   v0.84.0 — 2026-12-26 — A choice of several values is no stage.
 *   v0.81.0 — 2026-12-25 — steps() without `id` and checklist() with `id: 'selected'` show the record chosen in the view;
 *     `onPick: 'select'` chooses one.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, clear, resolve, whileBusy } from './dom.js';
import { partEl, slotInto, applyVariant } from './parts-model.js';
import { aimed, boundActions, chosenId, follow, isCollection, markChosen, pick, standIn } from './model-bind.js';
import { actButton, addButton, mainAt } from './fact-parts.js';
import { actionFault } from './records-i18n.js';
import { editRecord } from './model-form.js';
import { openRecord } from './detail.js';
import { tb } from './model-i18n.js';

/** The choice field that says the stage: the one asked for, the first with moves, else the first. @param {any} col @param {string} [asked] */
export function stageField(col, asked) {
  if (asked && col.fields[asked]) return asked;
  const moved = col.moves()[0];
  return moved ? moved.field : Object.keys(col.fields).find(function (n) { return col.fields[n].type === 'choice' && !col.fields[n].many; }) || '';
}

const openers = function (/** @type {any} */ col) {
  return { edit: function (/** @type {any} */ r, /** @type {any} */ o) { editRecord(col, r, o); }, open: function (/** @type {any} */ r, /** @type {any} */ o) { openRecord(col, r, o || undefined); } };
};

/**
 * @param {any} spec  steps()'s own, with `from`, `id` and, when the kind has several choices, `field`.
 *   `variant: 'compact'` is one line with a bar ("2 / 5 Packed"), for a phone or a row; without it a narrow
 *   place takes that form by itself. `actions` are those of records(), such as `['moves']`; `sub(option, rec)`
 *   is a line under a stage
 * @param {(spec: any) => any} draw  the steps that take `data`
 */
export function boundSteps(spec, draw) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const root = partEl('div', 'ak-root ak-stages', 'root', { 'data-ak-data': col.name });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  if (conf.variant === 'compact') root.setAttribute('data-ak-variant', 'compact');
  if (conf.target) resolve(conf.target).appendChild(root);
  const fault = el('p', { class: 'ak-actionbar__said', role: 'alert' });
  /** @type {any} */
  let line = null;
  /** @type {any} */
  let waits = null;

  function paint() {
    if (line) { line.destroy(); line = null; }
    if (waits) { waits.destroy(); waits = null; }
    clear(root);
    const rec = col.get(aimed(conf));
    if (!rec) { if (col.state !== 'ready') waits = standIn(col, root); return; }
    const field = stageField(col, conf.field);
    const def = col.fields[field];
    if (!def) { console.warn('aimeat-atelier: steps({ from }) needs a choice field, and ' + col.name + ' has none'); return; }
    const all = def.options || [];
    const way = all.filter(function (/** @type {any} */ o) { return !o.off; });
    const at = way.findIndex(function (/** @type {any} */ o) { return o.value === rec[field]; });
    const out = at < 0 ? all.find(function (/** @type {any} */ o) { return o.value === rec[field]; }) : null;
    if (out) root.appendChild(el('span', { class: 'ak-badge' + (['ok', 'warn', 'err', 'quiet'].indexOf(out.tone) >= 0 ? ' ak-badge--' + out.tone : ' ak-badge--quiet') }, out.label));
    else {
      const now = Math.max(at, 0);
      line = draw(Object.assign({}, conf, { target: root, data: { current: now, steps: way.map(function (/** @type {any} */ o) { return { label: o.label, sub: conf.sub ? conf.sub(o, rec) : undefined }; }) } }));
      // The same way on one line, which the stylesheet shows where the stations do not fit.
      const share = way.length > 1 ? (now + 1) / way.length : 1;
      const fill = el('span', { class: 'ak-meter__fill ak-tone-fill--' + (now === way.length - 1 ? 'ok' : 'accent') });
      fill.style.setProperty('--ak-fill', (share * 100).toFixed(1) + '%');
      root.appendChild(el('div', { class: 'ak-stages__short' }, [
        el('span', { class: 'ak-stages__now' }, way[now].label),
        el('span', { class: 'ak-stages__count' }, tb('stage', { n: now + 1, total: way.length })),
        el('span', { class: 'ak-meter__bar', 'aria-hidden': 'true' }, fill),
      ]));
    }
    if (conf.actions) {
      const bound = boundActions(col, conf.actions, openers(col));
      const can = (typeof bound === 'function' ? bound(rec) : bound).filter(function (/** @type {any} */ a) { return !a.when || a.when(rec); });
      if (can.length) root.appendChild(el('div', { class: 'ak-actionbar' }, can.map(function (/** @type {any} */ a, /** @type {number} */ i) { return actButton(a, rec, { first: i === mainAt(can, rec), part: 'steps', fault: fault }); })));
    }
    root.appendChild(fault);
  }

  const off = follow(col, paint, conf.with, root);
  paint();
  return {
    el: root,
    set: function (/** @type {any} */ patch) { Object.assign(conf, patch || {}); off.lift(); paint(); },
    destroy: function () { off(); if (line) line.destroy(); if (waits) waits.destroy(); root.remove(); },
  };
}

/**
 * Things to tick off, with how many are done. A tick is saved at once and can be taken back by pressing again.
 * @param {{
 *   target?: string|Element, from?: any, where?: any, sort?: any, id?: string,
 *   fields?: string[]|{ done?: string, title?: string, sub?: string }, items?: { id: string, label: string, sub?: string, done?: boolean }[],
 *   add?: boolean|string|{ label?: string, fields?: any[], values?: any }, onTick?: (item: any, done: boolean) => any,
 *   title?: string, progress?: boolean, onPick?: 'open'|'select'|((rec: any) => void), actions?: any, with?: any[],
 *   empty?: { title?: string, hint?: string }, variant?: 'dense'|'plain', look?: string, parts?: Record<string, any>,
 * }} spec  three ways: records of a kind, one line each (`fields.done` is the yes-or-no field, left out the
 *   first one); one record with `id`, whose yes-or-no `fields` are the lines; or `items` of the app's own
 *   with `onTick`. `add` offers a new record, `onPick: 'open'` opens one
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function checklist(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const root = partEl('div', 'ak-root ak-checklist', 'root', { 'data-ak-data': isCollection(conf.from) ? conf.from.name : null });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  applyVariant(root, conf, ['dense', 'plain']);
  if (conf.target) resolve(conf.target).appendChild(root);
  const col = isCollection(conf.from) ? conf.from : null;
  const fault = el('p', { class: 'ak-actionbar__said', role: 'alert' });
  /** @type {any} */
  let waits = null;
  /** The box that was pressed keeps the keyboard's place when the list is drawn again. */
  let held = '';

  /** @returns {any[]} */
  function lines() {
    if (!col) return (conf.items || []).map(function (/** @type {any} */ i) { return { key: String(i.id), label: i.label, sub: i.sub, done: !!i.done, rec: i, tick: function (/** @type {boolean} */ on) { return conf.onTick ? conf.onTick(i, on) : null; } }; });
    const yes = Object.keys(col.fields).filter(function (n) { return col.fields[n].type === 'yesno'; });
    if (conf.id != null) {
      const rec = col.get(aimed(conf));
      const names = Array.isArray(conf.fields) ? conf.fields : yes;
      return !rec ? [] : names.map(function (/** @type {string} */ n) {
        return { key: n, label: col.fields[n].label, sub: col.fields[n].hint, done: !!rec[n], rec: rec, mine: col.owns(rec), tick: function (/** @type {boolean} */ on) { return col.save({ id: rec.id, [n]: on }); } };
      });
    }
    const f = conf.fields || {};
    const done = f.done || yes[0];
    if (!done) { console.warn('aimeat-atelier: a checklist needs a yes-or-no field, and ' + col.name + ' has none'); return []; }
    return col.items({ where: conf.where, sort: conf.sort }).map(function (/** @type {any} */ rec) {
      return { key: String(rec.id), label: col.text(rec, f.title || col.title), sub: f.sub ? col.text(rec, f.sub) : '', done: !!rec[done], rec: rec, mine: col.owns(rec), tick: function (/** @type {boolean} */ on) { return col.save({ id: rec.id, [done]: on }); } };
    });
  }

  function lineNode(/** @type {any} */ line) {
    const box = /** @type {HTMLInputElement} */ (partEl('input', 'ak-checklist__box', 'box', { type: 'checkbox', 'data-key': line.key }));
    box.checked = line.done;
    box.disabled = line.mine === false;
    box.addEventListener('change', function () {
      const on = box.checked;
      held = line.key;
      fault.textContent = '';
      Promise.resolve(whileBusy(box, Promise.resolve().then(function () { return line.tick(on); }))).catch(function (e) {
        box.checked = !on;
        fault.textContent = actionFault('checklist', 'tick', e);
      });
    });
    const text = partEl('span', 'ak-checklist__text', 'text');
    const name = el('span', { class: 'ak-checklist__name' }, line.label);
    text.appendChild(name);
    if (line.sub) text.appendChild(el('span', { class: 'ak-checklist__sub' }, line.sub));
    const row = partEl('li', 'ak-checklist__item' + (line.done ? ' is-done' : ''), 'item', { 'data-ak-id': line.key });
    if (col && conf.id == null) markChosen(row, chosenId(col) === line.key);
    row.appendChild(el('label', { class: 'ak-checklist__line' }, [box, text]));
    slotInto(row, conf, 'extra', null, { cls: 'ak-checklist__extra', args: [line.rec] });
    if (conf.onPick && conf.id == null) {
      row.appendChild(el('button', { type: 'button', class: 'ak-btn ak-checklist__open', 'data-ak-act': 'open', 'data-ak-noguard': true, 'aria-label': tb('open') + ': ' + line.label,
        on: { click: function () { if (conf.onPick === 'open' && col) openRecord(col, line.rec, { actions: conf.actions || ['edit', 'remove'] }); else if (conf.onPick === 'select') pick(col, line.rec); else conf.onPick(line.rec); } } }, tb('open')));
    }
    return row;
  }

  function paint() {
    if (waits) { waits.destroy(); waits = null; }
    clear(root);
    const all = col && col.state !== 'ready' ? [] : lines();
    const n = all.filter(function (l) { return l.done; }).length;
    if (conf.title || (all.length && conf.progress !== false)) {
      const head = partEl('div', 'ak-checklist__head', 'head');
      if (conf.title) head.appendChild(el('h3', { class: 'ak-checklist__title' }, conf.title));
      if (all.length && conf.progress !== false) {
        const fill = el('span', { class: 'ak-meter__fill ak-tone-fill--' + (n === all.length ? 'ok' : 'accent') });
        fill.style.setProperty('--ak-fill', (n / all.length * 100).toFixed(1) + '%');
        head.appendChild(partEl('span', 'ak-checklist__progress', 'progress')).append(el('span', { role: 'status' }, tb('stage', { n: n, total: all.length })), el('span', { class: 'ak-meter__bar', 'aria-hidden': 'true' }, fill));
      }
      root.appendChild(head);
    }
    if (all.length) root.appendChild(partEl('ul', 'ak-checklist__list', 'list')).append(...all.map(lineNode));
    else if (col) waits = standIn(col, root, conf.empty);
    root.appendChild(fault);
    if (col && conf.add && conf.id == null && col.state === 'ready') {
      // A line added under { trip: id } belongs to that trip, so the plain values of `where` go with it.
      const w = conf.where && typeof conf.where === 'object' && !Array.isArray(conf.where) ? conf.where : {};
      const plain = Object.keys(w).filter(function (k) { return w[k] !== null && typeof w[k] !== 'object'; }).reduce(function (/** @type {any} */ o, k) { o[k] = w[k]; return o; }, {});
      root.appendChild(addButton(col, conf.add, { cls: 'ak-checklist__add', values: function () { return plain; } }));
    }
    if (held && document.activeElement === document.body) {
      const again = Array.from(root.querySelectorAll('input[data-key]')).find(function (b) { return b.getAttribute('data-key') === held; });
      if (again) /** @type {HTMLElement} */ (again).focus({ preventScroll: true });
    }
  }

  const off = col ? follow(col, paint, conf.with, root) : null;
  paint();
  return {
    el: root,
    set(patch) { Object.assign(conf, patch || {}); if (off) off.lift(); paint(); },
    destroy() { if (off) off(); if (waits) waits.destroy(); root.remove(); },
  };
}
