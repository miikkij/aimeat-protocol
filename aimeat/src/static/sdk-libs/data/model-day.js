/**
 * @file data/model-day.js
 * @description Says when a new day begins on this device. What counts days (days left, late) is right only
 *   on its own day, so everything is drawn again at midnight, or when the person comes back to a page the
 *   device had put to sleep.
 *
 *   A CONDITION MAY COUNT HOURS ("quiet for four hours"), and then it comes true while the page is open and
 *   nothing is saved. Once a minute the page looks which records such conditions hold for, and what shows the
 *   kind draws again only when that changed. Nothing is fetched.
 * @structure eachNewDay(fn) · whenMomentsPass(collections)
 * @usage eachNewDay(() => collections.forEach((c) => c.tell()));
 * @version-history
 *   v1.1.0 — 2026-12-28 — whenMomentsPass: a condition that counts hours is seen when it comes true.
 *   v1.0.0 — 2026-12-26 — Moved out of model.js.
 */
import { dayNow } from './model-fields.js';

/** @param {() => void} fn */
export function eachNewDay(fn) {
  let day = dayNow();
  const newDay = function () {
    if (dayNow() === day) return;
    day = dayNow();
    fn();
  };
  const atMidnight = function () {
    const next = new Date();
    next.setHours(24, 0, 1, 0);
    setTimeout(function () { newDay(); atMidnight(); }, next.getTime() - Date.now());
  };
  atMidnight();
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () { if (!document.hidden) newDay(); });
  }
}

/** Whether a condition or a step of the kind counts from this moment. @param {any} raw */
const countsHours = (raw) => /"now[+-]?/.test(JSON.stringify([raw.conditions, Object.values(raw.fields).map(function (/** @type {any} */ f) { return (f.moves || []).map(function (/** @type {any} */ m) { return m.when; }); })]) || '');

/** @param {any[]} collections  the kinds of the model */
export function whenMomentsPass(collections) {
  const timed = collections.filter(function (c) { return countsHours(c.raw); });
  if (!timed.length) return;
  /** Which conditions hold and which steps are open for each record. @param {any} c */
  const now = function (c) {
    return c.items().map(function (/** @type {any} */ r) {
      return c.conditions.filter(function (/** @type {any} */ x) { return c.is(r, x.id); }).map(function (/** @type {any} */ x) { return x.id; }).concat(c.moves(r).map(function (/** @type {any} */ m) { return m.id; })).join();
    }).join('|');
  };
  /** @type {Map<any, string>} */
  const seen = new Map();
  setInterval(function () {
    timed.forEach(function (c) {
      if (c.state !== 'ready') return;
      const is = now(c);
      const was = seen.get(c);
      seen.set(c, is);
      // The first look has nothing to compare with, and a condition may have come true since the page was drawn.
      if (was !== is) c.tell();
    });
  }, 60000);
}
