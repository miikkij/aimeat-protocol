/**
 * @file data/model-view.js
 * @description A part of a kind that several components share: what a person searched and filtered.
 *   `model.loan.view()` answers a collection like the kind itself, so rows, a calendar, a chart and a
 *   board take it as `from`, and a filter that is chosen once changes all of them.
 *
 *   Only what it lists is narrowed. Reading one record, saving, deleting and the rules are the kind's
 *   own, so a record the filter hides can still be opened by its address and still stops a double booking.
 * @structure viewOf(base) → the collection's own members, with items narrowed, and narrow(name, where) ·
 *   order(sort) · filtered · every() · without(name) · clear() · onClear(fn)
 * @usage
 *   const seen = model.loan.view();
 *   AIMEAT.atelier.records({ from: seen });
 *   seen.narrow('mine', { owner: me });
 * @version-history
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
