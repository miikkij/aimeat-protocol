/**
 * @file data/model-pictures.js
 * @description Deletes a stored picture that no record of the app's data model shows any more: the
 *   record was deleted, its picture was changed, or the form it was chosen in was never sent.
 *
 *   NOT AT ONCE. A deletion and a change have an Undo, so the file goes some minutes later, and only
 *   when the records, read again, do not hold it. What waits is kept on the device, so a page that was
 *   closed in between goes on where it was when the app is next opened.
 *
 *   ONLY WHAT THIS MODEL STORED FOR THIS PERSON. A file of another member, one the app took from
 *   somewhere else and one kept by the app's own server code are never touched.
 * @structure pictureCare(app, collections) → { dropped(value), unsaved(value), later() }
 * @usage const pictures = pictureCare('lent-items', collections); pictures.dropped(rec.photo);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { myName } from './model-stores.js';

/** Longer than any Undo stands. */
const DROPPED_MS = 5 * 60 * 1000;
/** A form may stay open for a day. */
const UNSAVED_MS = 24 * 60 * 60 * 1000;
/** How often a deletion that fails is tried again, one try per wait. */
const TRIES = 5;

/** @typedef {{ value: string, at: number, tries?: number }} Waiting */

/** @param {string} app @param {import('./model.js').Collection[]} collections */
export function pictureCare(app, collections) {
  /** For a page that may keep nothing on the device. @type {Record<string, string>} */
  const held = {};
  /** @type {any} */
  let timer = null;
  let busy = false;
  const place = function () { return 'aimeat-model-pictures:' + app + ':' + myName(); };

  /** @returns {Waiting[]} */
  const waiting = function () {
    let text = held[place()];
    try { text = localStorage.getItem(place()) || text; } catch (e) { console.debug('[aimeat-data] nothing is kept on this device:', e); }
    try { return JSON.parse(text || '[]'); } catch (e) { console.warn('[aimeat-data] the list of pictures to delete could not be read:', e); return []; }
  };
  /** @param {Waiting[]} list */
  const keep = function (list) {
    const text = JSON.stringify(list);
    delete held[place()];
    try { if (list.length) localStorage.setItem(place(), text); else localStorage.removeItem(place()); } catch (e) {
      console.debug('[aimeat-data] nothing is kept on this device:', e);
      held[place()] = text;
    }
  };

  /** The key of a picture this model stored for the signed-in person, else null. @param {string} value */
  const ownKey = function (value) {
    const cut = value.lastIndexOf('/');
    const key = value.slice(cut + 1);
    if (cut >= 0 && value.slice(0, cut) !== myName()) return null;
    return collections.some(function (c) { return c.raw.store !== 'app' && key.indexOf(app + '-' + c.name + '-') === 0; }) ? key : null;
  };

  /** @param {any} value @param {number} ms */
  const wait = function (value, ms) {
    const v = String(value);
    if (!myName() || !ownKey(v)) return;
    keep(waiting().filter(function (w) { return w.value !== v; }).concat([{ value: v, at: Date.now() + ms }]));
    later();
  };

  /** Look again when the next one is due. */
  const later = function () {
    if (busy) return;
    clearTimeout(timer);
    const list = waiting();
    if (!list.length) return;
    const due = Math.min.apply(null, list.map(function (w) { return w.at; }));
    timer = setTimeout(sweep, Math.max(0, due - Date.now()));
  };

  const sweep = async function () {
    const storage = /** @type {any} */ (window).AIMEAT.storage;
    const now = Date.now();
    const me = myName();
    const due = waiting().filter(function (w) { return w.at <= now; });
    if (!due.length || !storage || busy) return;
    busy = true;
    /** @type {Waiting[]} */
    const again = [];
    try {
      const showing = collections.filter(function (c) { return Object.keys(c.raw.fields).some(function (f) { return c.raw.fields[f].type === 'picture'; }); });
      await Promise.all(showing.map(function (c) { return c.load(); }));
      const unread = showing.some(function (c) { return c.state !== 'ready' || c.error; });
      const shown = new Set(showing.flatMap(function (c) {
        return Array.from(c.stored.values()).flatMap(function (r) { return Object.values(r); });
      }));
      for (const w of due) {
        // Not known to be unused is a reason to keep it, and to ask again later.
        if (unread) { again.push({ value: w.value, at: now + DROPPED_MS, tries: w.tries }); continue; }
        const key = ownKey(w.value);
        if (shown.has(w.value) || !key) continue;
        try { await storage.delete(key); } catch (e) {
          const tries = (w.tries || 0) + 1;
          console.warn('[aimeat-data] a picture no record shows could not be deleted:', e);
          if (tries < TRIES) again.push({ value: w.value, at: now + UNSAVED_MS, tries: tries });
        }
      }
      // Another account signed in meanwhile: what waits for the first one stays on its own list.
      if (myName() !== me) return;
      const done = new Set(due.map(function (w) { return w.value + ' ' + w.at; }));
      keep(waiting().filter(function (w) { return !done.has(w.value + ' ' + w.at); }).concat(again));
    } finally { busy = false; }
    later();
  };

  return {
    /** A record held it and does not any more. @param {any} value */
    dropped: function (value) { wait(value, DROPPED_MS); },
    /** It was stored and no record holds it yet. @param {any} value */
    unsaved: function (value) { wait(value, UNSAVED_MS); },
    later: later,
  };
}
