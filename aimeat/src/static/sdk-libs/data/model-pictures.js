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
 * @structure pictureCare(app, collections) → { dropped(value), unsaved(value), later() } · uploadFor(col, storage, file, workspace)
 * @usage const pictures = pictureCare('lent-items', collections); pictures.dropped(rec.photo);
 * @version-history
 *   v1.2.0 — 2026-12-26 — uploadFor(): the storing of a picture, moved here from model.js with no change.
 *   v1.1.0 — 2026-12-25 — A picture waits for the workspace it was stored in: a look at another one says
 *     nothing about it. The person's own and the public kinds have no workspace, so their pictures wait for
 *     none (security review portion 56).
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { id as newId } from '../_core/id.js';
import { say } from './model-fields.js';
import { myName } from './model-stores.js';

/** Longer than any Undo stands. */
const DROPPED_MS = 5 * 60 * 1000;
/** A form may stay open for a day. */
const UNSAVED_MS = 24 * 60 * 60 * 1000;
/** How often a deletion that fails is tried again, one try per wait. */
const TRIES = 5;

/**
 * Store a picture for a field of a kind (Collection.upload); answers what the field keeps.
 * @param {any} col @param {any} storage  AIMEAT.storage @param {File} file @param {string} [workspace] @returns {Promise<string>}
 */
export async function uploadFor(col, storage, file, workspace) {
  if (!workspace && col.workspaces.length > 1) throw Object.assign(new Error(say('which')), { code: 'INVALID_RECORD', field: 'workspace' });
  if (!storage) throw new Error('A picture field needs /v1/libs/aimeat-storage.js on the page.');
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(file.name || '') || ['', ''])[1].toLowerCase();
  const key = col.model.app + '-' + col.name + '-' + newId() + (ext ? '.' + ext : '');
  const stored = await storage.upload(file, Object.assign({ key: key }, col.store.files ? col.store.files(workspace) : { visibility: 'owner' }));
  // The owner goes with the key, so a member of the team reads another member's picture by the same value.
  const value = stored.owner_gaii ? stored.owner_gaii + '/' + stored.key : stored.key;
  // A form that is never sent leaves its picture without a record.
  if (!col.byApp) col.model.pictures.unsaved(value);
  return value;
}

/** @typedef {{ value: string, at: number, tries?: number, in?: string }} Waiting `in`: for a picture of a team kind, the workspace that was open then */

/** @param {string} app @param {import('./model.js').Collection[]} collections */
export function pictureCare(app, collections) {
  /** For a page that may keep nothing on the device. @type {Record<string, string>} */
  const held = {};
  /** @type {any} */
  let timer = null;
  let busy = false;
  const place = function () { return 'aimeat-model-pictures:' + app + ':' + myName(); };
  /** The kind a picture was stored for: its key begins with the kind's name (Collection.upload). @param {string} value */
  const kindOf = function (value) {
    const key = value.slice(value.lastIndexOf('/') + 1);
    const all = collections.filter(function (c) { return key.indexOf(app + '-' + c.name + '-') === 0; });
    // "loan" and "loan-item" both begin the key of a loan-item.
    return all.sort(function (a, b) { return b.name.length - a.name.length; })[0] || null;
  };
  /** The workspace open now for a picture of a team kind, '' when none is known yet; null for a picture that no workspace holds. @param {string} value @returns {string|null} */
  const openFor = function (value) {
    const kind = kindOf(value);
    if (!kind || kind.raw.store !== 'team') return null;
    const files = kind.store.files ? kind.store.files() : {};
    return String(files.workspaceRef || '');
  };
  /**
   * Whether the records read now can tell if a waiting picture is used. One written down with no
   * workspace is looked at too, and stays: which workspace shows it is not known.
   * @param {Waiting} w
   */
  const isHere = function (w) { const open = openFor(w.value); return open === null || !w.in || w.in === open; };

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
    const kind = kindOf(value);
    return kind && !kind.byApp ? key : null;
  };

  /** @param {any} value @param {number} ms */
  const wait = function (value, ms) {
    const v = String(value);
    if (!myName() || !ownKey(v)) return;
    keep(waiting().filter(function (w) { return w.value !== v; }).concat([{ value: v, at: Date.now() + ms, in: openFor(v) || undefined }]));
    later();
  };

  /** Look again when the next one is due. Those of another workspace wait until it is read again. */
  const later = function () {
    if (busy) return;
    clearTimeout(timer);
    const list = waiting().filter(isHere);
    if (!list.length) return;
    const due = Math.min.apply(null, list.map(function (w) { return w.at; }));
    timer = setTimeout(sweep, Math.max(0, due - Date.now()));
  };

  const sweep = async function () {
    const storage = /** @type {any} */ (window).AIMEAT.storage;
    const now = Date.now();
    const me = myName();
    const isDue = function (/** @type {Waiting} */ w) { return w.at <= now && isHere(w); };
    if (!waiting().some(isDue) || !storage || busy) return;
    busy = true;
    /** @type {Waiting[]} */
    const again = [];
    try {
      const showing = collections.filter(function (c) { return Object.keys(c.raw.fields).some(function (f) { return c.raw.fields[f].type === 'picture'; }); });
      await Promise.all(showing.map(function (c) { return c.load(); }));
      // Another account signed in meanwhile: what waits for the first one stays on its own list.
      if (myName() !== me) return;
      const due = waiting().filter(isDue);
      const unread = showing.some(function (c) { return c.state !== 'ready' || c.error; });
      const shown = new Set(showing.flatMap(function (c) {
        return Array.from(c.stored.values()).flatMap(function (r) { return Object.values(r); });
      }));
      for (const w of due) {
        // Not known to be unused is a reason to keep it, and to ask again later.
        if (unread) { again.push({ value: w.value, at: now + DROPPED_MS, tries: w.tries, in: w.in }); continue; }
        const key = ownKey(w.value);
        if (shown.has(w.value) || !key || (openFor(w.value) !== null && !w.in)) continue;
        try { await storage.delete(key); } catch (e) {
          const tries = (w.tries || 0) + 1;
          console.warn('[aimeat-data] a picture no record shows could not be deleted:', e);
          if (tries < TRIES) again.push({ value: w.value, at: now + UNSAVED_MS, tries: tries, in: w.in });
        }
      }
      if (myName() !== me) return;
      const done = new Set(due.map(function (w) { return w.value + ' ' + w.at; }));
      keep(waiting().filter(function (w) { return !done.has(w.value + ' ' + w.at); }).concat(again));
    } finally { busy = false; later(); }
  };

  return {
    /** A record held it and does not any more. @param {any} value */
    dropped: function (value) { wait(value, DROPPED_MS); },
    /** It was stored and no record holds it yet. @param {any} value */
    unsaved: function (value) { wait(value, UNSAVED_MS); },
    later: later,
  };
}
