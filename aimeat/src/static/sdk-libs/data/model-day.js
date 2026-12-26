/**
 * @file data/model-day.js
 * @description Says when a new day begins on this device. What counts days (days left, late) is right only
 *   on its own day, so everything is drawn again at midnight, or when the person comes back to a page the
 *   device had put to sleep.
 * @structure eachNewDay(fn)
 * @usage eachNewDay(() => collections.forEach((c) => c.tell()));
 * @version-history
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
