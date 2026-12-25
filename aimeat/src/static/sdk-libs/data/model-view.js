/**
 * @file data/model-view.js
 * @description A part of a kind that several components share: what a person searched and filtered.
 *   `model.loan.view()` answers a collection like the kind itself, so rows, a calendar, a chart and a
 *   board take it as `from`, and a filter that is chosen once changes all of them.
 *
 *   ONE RECORD IS CHOSEN HERE TOO. A press in a list is `select(rec)`, and the map, the calendar and the
 *   opened record beside it read `selected`. A view made of a view shares the choice with it.
 *
 *   Only what it lists is narrowed. Reading one record, saving, deleting and the rules are the kind's
 *   own, so a record the filter hides can still be opened by its address and still stops a double booking.
 * @structure viewOf(base) → the collection's own members, with items narrowed, and narrow(name, where) ·
 *   order(sort) · sorted · filtered · every() · without(name) · clear() · onClear(fn) · select(rec) · selected
 * @usage
 *   const seen = model.loan.view();
 *   AIMEAT.atelier.records({ from: seen });
 *   seen.narrow('mine', { owner: me });
 * @version-history
 *   v1.1.1 — 2026-12-25 — The chosen record is not the next person's (security review portion 56).
 *   v1.1.0 — 2026-12-25 — The chosen record is shared: select(rec) and selected.
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { whereOf } from './model-asks.js';
import { tallyOf, amountOf } from './model-tally.js';

/** @param {any} base  a collection, or a view of one @returns {any} */
export function viewOf(base) {
  /** @type {Map<string, any>} */
  const held = new Map();
  /** @type {Set<(c: any) => void>} */
  const listeners = new Set();
  /** @type {Set<() => void>} */
  const cleared = new Set();
  /** @type {any} */
  let sort = null;
  /** @type {string|null} the chosen record's id, when the base has no choice of its own to share */
  let chosen = null;
  const shares = typeof base.select === 'function';
  let left = base.left;
  /** The choice of the person on the page now: the one of a person who left goes with them. */
  const choice = function () {
    if (base.left !== left) { left = base.left; chosen = null; }
    return chosen;
  };
  /** @type {any} */
  let view = null;

  const tell = function () {
    Array.from(listeners).forEach(function (fn) {
      try { fn(view); } catch (e) { console.error('[aimeat-data] a listener of a view of "' + base.name + '" threw:', e); }
    });
  };

  const own = {
    /** The records the filters leave, with a `where` and a `sort` of the caller's own on top. @param {any} [opts] */
    items(opts) {
      const o = opts || {};
      return base.items(Object.assign({}, o, { where: Array.from(held.values()).concat(o.where == null ? [] : [o.where]), sort: sort || o.sort }));
    },
    tally(/** @type {any} */ opts) { return tallyOf(view, opts); },
    amount(/** @type {any} */ opts) { return amountOf(view, view.items({ where: opts && opts.where }), opts); },
    /** All the records, whatever is filtered: what a filter offers its choices from. */
    every() { return base.items(); },
    /** The records without one filter: how many each other choice of it would leave. @param {string} name */
    without(name) { return base.items({ where: Array.from(held.keys()).filter(function (k) { return k !== name; }).map(function (k) { return held.get(k); }) }); },
    /** Whether the person has narrowed what is shown. */
    get filtered() { return held.size > 0; },
    /** Set, change or (with null) take away one filter. @param {string} name @param {any} where */
    narrow(name, where) {
      whereOf(base, where);
      if (where == null) { if (!held.delete(name)) return view; } else held.set(name, where);
      tell();
      return view;
    },
    /** The order the person chose, over the components' own; null gives it back to them. @param {any} next */
    order(next) { sort = next || null; tell(); return view; },
    /** The order the person chose, or null. */
    get sorted() { return sort; },
    /** Take every filter away. */
    clear() {
      held.clear();
      cleared.forEach(function (fn) { fn(); });
      tell();
      return view;
    },
    onClear(/** @type {() => void} */ fn) { cleared.add(fn); return function () { cleared.delete(fn); }; },
    on(/** @type {(c: any) => void} */ fn) {
      listeners.add(fn);
      const off = base.on(function () { fn(view); });
      return function () { listeners.delete(fn); off(); };
    },
    /** The chosen record as it is now, or null; a filter that hides it does not take the choice away. */
    get selected() { if (shares) return base.selected; const id = choice(); return id === null ? null : base.get(id); },
    /** Choose a record, given itself or its id, for every component that shares this view; null chooses none. @param {any} rec */
    select(rec) {
      if (shares) { base.select(rec); return view; }
      const id = rec == null ? null : String(typeof rec === 'object' ? rec.id : rec);
      if (id === choice()) return view;
      chosen = id;
      tell();
      return view;
    },
    view() { return viewOf(view); },
  };

  view = new Proxy(base, {
    get: function (target, key) {
      if (Object.prototype.hasOwnProperty.call(own, key)) return /** @type {any} */ (own)[key];
      const v = target[key];
      return typeof v === 'function' ? v.bind(target) : v;
    },
    set: function (target, key, value) { target[key] = value; return true; },
    has: function (target, key) { return key in own || key in target; },
  });
  return view;
}
