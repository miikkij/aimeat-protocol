/**
 * @file atelier-2/activity.js
 * @description What has happened, read from the records themselves, and what of it is new since the person was
 *   last here.
 *
 *   WHERE IT COMES FROM. A kind that declares `writers` keeps on every record who made it and who changed it last,
 *   and a step that writes `now` and `me` leaves its own time and name. So the list needs no log of its own and no
 *   code in the app. It says the last change of a record, not every one: a record holds no more.
 *
 *   ONE ACT IS ONE LINE. A changed rule that marks every open task, or an AI that adds ten tasks, is one line with
 *   the number and the names, so it does not push out what the others did.
 *
 *   THE LAST VISIT is one small record of the person's own, `<app>.__visits`, a key no kind can
 *   have, with a time for each workspace. A break
 *   of half an hour begins a new visit, so a reload in the middle of the work loses nothing.
 * @parts activity root
 * @use activity view · explain
 * @fork activity eventsOf() is the whole reading; draw it with timeline() yourself.
 * @structure eventsOf(cols) · asActs(list) · lastVisit(app, place) · activity(spec)
 * @usage AIMEAT.atelier.activity({ target: host, model: model, kinds: ['task'], place: 'ws-1' });
 * @version-history
 *   v2.0.2 — 2026-12-28 — One act on many records is one line.
 *   v2.0.1 — 2026-12-28 — A key of its own, apart from a kind named visits, and a visit is merged in, so two at once both stay.
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { el, resolve } from '../atelier/dom.js';
import { section } from '../atelier/shell.js';
import { timeline } from '../atelier/timeline.js';
import { callout } from '../atelier/bound.js';
import { stageField } from '../atelier/model-steps.js';
import { t2, nameOf, meNow } from './words.js';

/** How long a person may be away within one visit. */
const VISIT_MS = 30 * 60 * 1000;
/** Two times of one save differ by less than this. */
const SAME_MS = 3000;
const SHOWN = 12;
/** Changes of one person to one kind are one act when the next follows within this time and there are at least so many. */
const ACT_MS = 5000;
const ACT_LEAST = 3;
/** How many names the line of an act says. */
const ACT_NAMES = 6;

/** @typedef {{ id: string, ts: string, name: string, how: string, by: string, title: string, sub?: string, tone?: 'ok'|'warn'|'err'|'plain', who?: string, col: any, rec: any }} Happening */

/** What the steps of a kind write when they are taken: the field of the time and the field of the name. @param {any} col */
function marksOf(col) {
  /** @type {Map<string, string>} */
  const out = new Map();
  col.moves().forEach(function (/** @type {any} */ m) {
    const set = m.set || {};
    const at = Object.keys(set).find(function (n) { return set[n] === 'now'; });
    if (at && !out.get(at)) out.set(at, Object.keys(set).find(function (n) { return set[n] === 'me'; }) || '');
  });
  return out;
}

/**
 * What the records say has happened, the newest first.
 * @param {any[]} cols  collections of AIMEAT.data.model()
 * @returns {Happening[]}
 */
export function eventsOf(cols) {
  /** @type {Happening[]} */
  const out = [];
  cols.forEach(function (col) {
    const marks = marksOf(col);
    const stage = stageField(col);
    col.items().forEach(function (/** @type {any} */ rec) {
      const what = col.text(rec, col.title) || col.label;
      const o = rec.origin || {};
      const tone = function () { const s = col.sign(rec, stage || []); return s && s.tone && s.tone !== 'accent' && s.tone !== 'quiet' ? s.tone : 'plain'; };
      /** @type {number[]} */
      const taken = [];
      const put = function (/** @type {string} */ id, /** @type {any} */ at, /** @type {string} */ title, /** @type {any} */ who, /** @type {string} */ sub, /** @type {any} */ how) {
        const ms = Date.parse(String(at || ''));
        if (!ms || taken.some(function (t) { return Math.abs(t - ms) < SAME_MS; })) return;
        taken.push(ms);
        out.push({ id: col.name + '/' + rec.id + '/' + id, ts: new Date(ms).toISOString(), name: what, how: id === 'new' ? 'evAdded' : id === 'changed' ? 'evChanged' : '', by: nameOf(who) || t2('somebody'), title: title, sub: sub || '', tone: how || 'plain', who: String(who || ''), col: col, rec: rec });
      };
      const by = function (/** @type {any} */ a) { return nameOf(a && a.who) || t2('somebody'); };
      if (o.at) put('new', o.at, t2('evAdded', { who: by(o), what: what }), o.who, col.label);
      if (o.changed && o.changed.at) put('changed', o.changed.at, t2('evChanged', { who: by(o.changed), what: what }), o.changed.who, stage ? col.text(rec, stage) : col.label, tone());
      marks.forEach(function (whoField, at) {
        const who = whoField ? rec[whoField] : '';
        put(at, rec[at], t2('evStep', { step: col.fields[at].label, what: what }), who, nameOf(who));
      });
    });
  });
  return asActs(out.sort(function (a, b) { return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0; }));
}

/** The happenings with those of one act as one: the same person, the same kind and the same deed, one right after the other. @param {Happening[]} list the newest first @returns {Happening[]} */
function asActs(list) {
  /** @type {Happening[][]} */
  const acts = [];
  /** The latest act of each person, kind and deed. @type {Map<string, Happening[]>} */
  const open = new Map();
  list.forEach(function (e) {
    const key = e.how ? e.how + ' ' + e.col.name + ' ' + e.who : '';
    const act = open.get(key);
    if (key && act && Date.parse(act[act.length - 1].ts) - Date.parse(e.ts) < ACT_MS) { act.push(e); return; }
    const fresh = [e];
    acts.push(fresh);
    if (key) open.set(key, fresh);
  });
  return acts.flatMap(function (act) {
    if (act.length < ACT_LEAST) return act;
    const e = act[0];
    const names = act.slice(0, ACT_NAMES).map(function (x) { return x.name; }).join(', ') + (act.length > ACT_NAMES ? ' …' : '');
    return [Object.assign({}, e, { title: t2(e.how, { who: e.by, what: e.col.plural + ' (' + act.length + ')' }), sub: names, tone: 'plain' })];
  }).sort(function (a, b) { return a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0; });
}

/** @type {Map<string, Promise<string>>} what this page has already answered, so that a second drawing is the same visit */
const VISITS = new Map();

/**
 * When the person was here the time before this one, '' on the first visit; and this visit is written down.
 * @param {string} app @param {string} place @returns {Promise<string>}
 */
export function lastVisit(app, place) {
  const data = /** @type {any} */ (window).AIMEAT && /** @type {any} */ (window).AIMEAT.data;
  const who = meNow();
  if (!data || typeof data.get !== 'function' || !who) return Promise.resolve('');
  const key = who + ' ' + app + ' ' + place;
  const known = VISITS.get(key);
  if (known) return known;
  const asked = (async function () {
    const kept = /** @type {any} */ (await data.get(app + '.__visits')) || {};
    const v = kept[place] || {};
    const at = Date.parse(v.at || '');
    const since = at ? (Date.now() - at > VISIT_MS ? v.at : v.prev || '') : '';
    if (who === meNow()) await data.patch(app + '.__visits', { [place]: { at: new Date().toISOString(), prev: since || null } }, { visibility: 'owner' });
    return since;
  })().catch(function (e) { VISITS.delete(key); throw e; });
  VISITS.set(key, asked);
  return asked;
}

/**
 * What has happened, with a line that says how much of it is new since the person was last here.
 * @param {{ target?: string|Element, model: any, kinds?: string[], place?: string, title?: string, onPick?: (kind: string, id: string) => void }} spec
 *   `kinds` are the kinds read, all without it; `place` is the workspace whose visits are counted, the model's app without it
 * @returns {{ el: HTMLElement, destroy: () => void }}
 */
export function activity(spec) {
  const root = el('div', { class: 'ak-root ak2-activity', 'data-ak-part': 'root' });
  if (spec.target) resolve(spec.target).appendChild(root);
  const cols = (spec.kinds || spec.model.kinds).map(function (/** @type {string} */ k) { return spec.model[k]; });
  const box = section({ target: root, title: spec.title || t2('happened') });
  const said = callout({ target: box.body, tone: 'info', text: '' });
  const line = timeline({ target: box.body, items: [], empty: { title: t2('nothingYet') } });
  said.el.hidden = true;
  /** @type {string|null} null until it is known */
  let since = null;
  let over = false;
  const day = function (/** @type {string} */ iso) {
    const fmt = /** @type {any} */ (window).AIMEAT.fmt;
    return fmt ? fmt.date(iso) + ' ' + fmt.time(iso, { hour: 'numeric', minute: '2-digit' }) : iso;
  };
  const draw = function () {
    if (over || !cols.every(function (/** @type {any} */ c) { return c.state === 'ready'; })) return;
    const all = eventsOf(cols);
    const mine = meNow();
    const fresh = since ? all.filter(function (e) { return e.ts > /** @type {string} */ (since) && String(e.who || '').split('@')[0] !== mine; }) : [];
    if (since !== null) {
      said.el.hidden = !all.length;
      said.set({ text: !since ? t2('firstVisit') : fresh.length ? t2('sinceN', { n: fresh.length, at: day(since) }) : t2('sinceNone', { at: day(since) }) });
    }
    line.set({ items: all.slice(0, Math.max(SHOWN, Math.min(fresh.length, SHOWN * 4))) });
  };
  const stops = cols.map(function (/** @type {any} */ c) { return c.on(draw); });
  draw();
  lastVisit(spec.model.app, spec.place || 'app').then(function (at) { since = at; draw(); }, function (e) { console.warn('[aimeat-atelier] the time of the last visit could not be read:', e); });
  return {
    el: root,
    destroy: function () { over = true; stops.forEach(function (/** @type {() => void} */ stop) { stop(); }); box.destroy(); if (root.parentNode) root.parentNode.removeChild(root); },
  };
}
