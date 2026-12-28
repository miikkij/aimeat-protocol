/**
 * @file atelier/records-pick.js
 * @description Several records at once in records(): a box on each row, a bar that says how many are chosen, and
 *   the actions that all of them take. What an action asks is asked once, one Undo takes the whole back,
 *   and a record that refuses is counted and named while the others go through.
 * @structure bulkBar(col, opts) → { el, box(rec), press(id, on), prune(ids), clear(), destroy() }
 * @usage records({ from: model.item, bulk: ['moves', { id: 'pack', label: t('packed'), set: { packed: true } }] });
 * @version-history
 *   v0.86.0 — 2026-12-28 — A step taken for many says its name in the save, as one taken for a single record does.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, clear, whileBusy } from './dom.js';
import { boundActions } from './model-bind.js';
import { formDialog, editRecord } from './model-form.js';
import { confirm } from './dialog.js';
import { toast } from './parts-ui.js';
import { actionFault, tr } from './records-i18n.js';
import { tb } from './model-i18n.js';

/** @param {any} v @param {any} rec */
const say = (v, rec) => (typeof v === 'function' ? String(v(rec)) : v == null ? '' : String(v));

/**
 * @param {any} col
 * @param {{ actions: any, listed: () => any[], changed: () => void }} opts  `actions` as records() takes them,
 *   `listed` the records on screen, and `changed` draws the rows again
 */
export function bulkBar(col, opts) {
  /** @type {Set<string>} */
  const picked = new Set();
  const count = el('span', { class: 'ak-bulk__count', role: 'status' });
  const all = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', class: 'ak-checklist__box' }));
  const acts = el('div', { class: 'ak-bulk__acts' });
  const root = el('div', { class: 'ak-bulk', 'data-ak-part': 'bulk' }, [el('label', { class: 'ak-bulk__all' }, [all, count]), acts]);

  const chosen = function () { return opts.listed().filter(function (r) { return picked.has(String(r.id)); }); };
  /** The actions as given, each with what it is named by before it is bound: a step that asks must ask once. */
  const actions = function () {
    const given = (opts.actions === true ? ['moves', 'remove'] : opts.actions).filter(function (/** @type {any} */ a) { return a !== 'edit' && a !== 'open'; });
    // A step with fields is bound without them here; the form is asked once for all the records.
    return given.flatMap(function (/** @type {any} */ a) {
      if (a !== 'moves' && a.use !== 'moves') return [a];
      const only = a.only;
      return col.moves().filter(function (/** @type {any} */ m) { return !only || only.indexOf(m.id) >= 0; }).map(function (/** @type {any} */ m) {
        return { id: m.id, label: m.label, tone: m.tone, done: m.done, fields: m.ask, move: m, set: Object.assign({}, m.set, { [m.field]: m.to }), when: function (/** @type {any} */ rec) { return col.moves(rec).some(function (/** @type {any} */ x) { return x.id === m.id; }); } };
      });
    }).map(function (/** @type {any} */ a) {
      const bare = typeof a === 'string' ? a : Object.assign({}, a, { fields: undefined });
      return { ask: typeof a === 'string' ? null : a.fields, bound: boundActions(col, [bare], { edit: function (r, o) { editRecord(col, r, o); }, open: function () { /* not for many */ } })[0], own: a };
    });
  };
  const may = function (/** @type {any} */ a, /** @type {any} */ rec) { return !a.bound.when || a.bound.when(rec); };

  async function run(/** @type {any} */ a, /** @type {any[]} */ recs) {
    const label = say(a.bound.label, recs[0]);
    /** @type {any} */
    let values = null;
    if (a.ask) {
      const set = typeof a.own.set === 'object' ? a.own.set : {};
      values = await formDialog({ title: label + ' (' + recs.length + ')', fields: typeof a.ask === 'function' ? a.ask(recs[0]) : a.ask, from: col, values: set, submitLabel: label, run: function (v) { return v; } });
      if (!values) return;
    } else if (a.bound.feel === 'ask' || a.bound.tone === 'danger') {
      if (!await confirm({ title: tr('ask', { label: label + ' (' + recs.length + ')' }), confirmLabel: label, tone: a.bound.tone === 'danger' ? 'danger' : 'primary' })) return;
    }
    /** @type {any[]} */
    const went = [];
    let why = '';
    const each = async function () { for (const rec of recs) {
      try {
        const step = values && a.own.run ? a.own.run(rec, values) : a.bound.run(rec);
        if (await step === false) continue;
        if (values && !a.own.run) await col.save(Object.assign({}, values, { id: rec.id }));
        went.push(rec);
      } catch (e) { why = why || col.text(rec, col.title) + ': ' + actionFault('records', a.bound.id, e); }
    } };
    await (col.together ? col.together(each) : each());
    went.forEach(function (r) { picked.delete(String(r.id)); });
    paint();
    opts.changed();
    const undo = a.bound.undo;
    toast({
      title: why ? tb('bulkPart', { n: went.length, total: recs.length, why: '' }).trim() : tb('bulkDone', { label: label, n: went.length }), sub: why || undefined, tone: why ? 'err' : 'ok',
      action: !undo || !went.length ? undefined : { label: tr('undo'), onPick: async function () {
        for (const rec of went) {
          try {
            await undo(rec);
            // What the form gave is put back beside what the action set.
            if (values && !a.own.run) await col.save(Object.keys(values).reduce(function (/** @type {any} */ o, k) { if (k !== 'id') o[k] = rec[k] === undefined ? null : rec[k]; return o; }, { id: rec.id }));
          } catch (e) { toast({ title: col.text(rec, col.title) + ': ' + actionFault('records', a.bound.id, e), tone: 'err' }); return; }
        }
      } },
    });
  }

  function paint() {
    const recs = chosen();
    const listed = opts.listed();
    root.hidden = !listed.length;
    all.checked = recs.length > 0 && recs.length === listed.length;
    all.indeterminate = recs.length > 0 && recs.length < listed.length;
    count.textContent = recs.length ? tb('chosen', { n: recs.length }) : tb('chooseAll');
    clear(acts);
    if (!recs.length) return;
    actions().forEach(function (/** @type {any} */ a) {
      const mine = recs.filter(function (r) { return may(a, r); });
      if (!mine.length) return;
      // The number says when the action reaches only some of the chosen.
      const label = say(a.bound.label, mine[0]) + (mine.length < recs.length ? ' (' + mine.length + ')' : '');
      const b = el('button', { type: 'button', class: 'ak-btn' + (a.bound.tone === 'danger' ? ' ak-btn--danger' : ''), 'data-ak-act': 'bulk:' + a.bound.id, 'data-ak-noguard': true }, label);
      b.addEventListener('click', function () { whileBusy(b, run(a, mine)).catch(function (e) { toast({ title: actionFault('records', a.bound.id, e), tone: 'err' }); }); });
      acts.appendChild(b);
    });
    acts.appendChild(el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-act': 'bulk-leave', 'data-ak-noguard': true, on: { click: function () { picked.clear(); paint(); opts.changed(); } } }, tb('leave')));
  }

  all.addEventListener('change', function () {
    const listed = opts.listed();
    if (all.checked) listed.forEach(function (r) { picked.add(String(r.id)); }); else picked.clear();
    paint();
    opts.changed();
  });

  return {
    el: root,
    /** The box of one row. The mark is an attribute, so a row whose choice changed differs from the drawn one. @param {any} rec */
    box: function (rec) {
      return el('span', { class: 'ak-records__pick' }, el('input', { type: 'checkbox', class: 'ak-checklist__box', 'data-ak-pick': '', 'data-ak-act': 'pick', checked: picked.has(String(rec.id)) ? 'checked' : null, 'aria-label': tb('choose') + ': ' + col.text(rec, col.title) }));
    },
    press: function (/** @type {string} */ id, /** @type {boolean} */ on) { if (on) picked.add(id); else picked.delete(id); paint(); opts.changed(); },
    /** After new records: what is no longer listed is not chosen either. */
    prune: function () {
      const there = new Set(opts.listed().map(function (r) { return String(r.id); }));
      Array.from(picked).forEach(function (id) { if (!there.has(id)) picked.delete(id); });
      paint();
    },
  };
}
