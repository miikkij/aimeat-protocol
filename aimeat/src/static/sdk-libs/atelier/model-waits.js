/**
 * @file atelier/model-waits.js
 * @description What needs a person now, out of a data model: the records that meet a condition, with the
 *   buttons that deal with them, from one kind or several. The condition is the model's own by name, so
 *   the page, the badge on a row and this list mean the same records.
 *
 *   queue     the records as rows with their actions, a heading for each group, and one card when nothing waits
 *   notices   the same as messages under days, with read and unread kept on this device, for each person apart
 * @structure boundQueue(spec) · boundNotices(spec, draw) · sourcesOf(from)
 * @usage
 *   AIMEAT.atelier.queue({ target: '#now', from: [
 *     { from: model.request, where: 'waiting', actions: ['moves'] },
 *     { from: model.loan, where: 'late', actions: ['moves'] }], onCount: (n) => tabs.set({ badge: n }) });
 * @version-history
 *   v0.86.0 — 2026-12-28 — `empty` takes an action, and may be a function of the moment.
 *   v0.84.0 — 2026-12-26 — What was read is kept for the person who read it (security review portion 84).
 *   v0.81.0 — 2026-12-25 — `empty: false` hides the queue while nothing waits; the notices say what cannot be read.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, resolve } from './dom.js';
import { num } from '../_core/format.js';
import { cover, isCollection, follow, pick, standIn } from './model-bind.js';
import { emptyState } from './state.js';
import { records } from './records.js';
import { openRecord } from './detail.js';
import { tb } from './model-i18n.js';
import { accountNow, onPersonChange } from '../_core/account-change.js';

/** The most read marks kept for one list. */
const READ_MOST = 500;

/** The sources a queue, a graph or a list of notices names, or null when `from` is not of a data model.
 *  In a list, a bare collection is a source with nothing beside it. @param {any} spec @returns {any[]|null} */
export function sourcesOf(spec) {
  const from = spec && spec.from;
  if (isCollection(from)) return [spec];
  if (!Array.isArray(from) || !from.length) return null;
  const all = from.map(function (s) { return isCollection(s) ? { from: s } : s; });
  return all.every(function (s) { return s && isCollection(s.from); }) ? all : null;
}

/** What a source is called: the app's words, or the condition's. @param {any} s */
function titleOf(s) {
  if (s.title) return s.title;
  const c = typeof s.where === 'string' && s.from.conditions.find(function (/** @type {any} */ x) { return x.id === s.where; });
  return c ? c.label : s.from.label;
}

/** The records of a source. @param {any} s */
const rowsOf = (s) => s.from.items({ where: s.where, sort: s.sort });

/**
 * @param {any} spec  `from` is a list of `{ from, where, title, sort, limit }` with what records() takes
 *   (`fields`, `actions`, `onPick`), or one collection with these beside it. `onCount(n)` hears how many wait,
 *   for a badge; `empty` says what stands when nothing does (`{ title, hint, action }`, or a function that answers it), and `empty: false` leaves nothing there
 */
export function boundQueue(spec) {
  const conf = Object.assign({}, spec);
  const root = el('div', { class: 'ak-root ak-waits', 'data-ak-part': 'root' });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  if (conf.target) resolve(conf.target).appendChild(root);
  /** @type {any[]} */
  let groups = [];
  /** @type {any} */
  let card = null;
  let counted = -1;
  /** @type {() => void} */
  let off = function () { /* nothing is followed yet */ };

  function refresh() {
    const late = groups.map(function (g) { return g.source.from; }).find(function (c) { return c.state !== 'ready'; });
    let total = 0;
    groups.forEach(function (g) {
      const n = g.source.from.state === 'ready' ? rowsOf(g.source).length : 0;
      total += n;
      g.count.textContent = num(n);
      // A row that was just dealt with stays for its Undo, so the group stands as long as a row does.
      g.box.hidden = !n && !g.box.querySelector('.ak-records__row');
    });
    const empty = groups.every(function (g) { return g.box.hidden; });
    if (card) { card.destroy(); card = null; }
    const e = (typeof conf.empty === 'function' ? conf.empty() : conf.empty) || {};
    root.hidden = empty && conf.empty === false;
    if (empty && !root.hidden) card = late ? standIn(late, root) : emptyState({ target: root, tone: 'quiet', title: e.title || tb('nothingWaits'), hint: e.hint, action: e.action });
    if (!late && total !== counted) { counted = total; if (conf.onCount) conf.onCount(total); }
  }

  function build() {
    off();
    groups.forEach(function (g) { g.watch.disconnect(); g.list.destroy(); g.box.remove(); });
    const sources = sourcesOf(conf) || [];
    groups = sources.map(function (s) {
      const count = el('span', { class: 'ak-badge ak-waits__count' });
      const box = el('section', { class: 'ak-waits__group', 'data-ak-part': 'group' });
      if (sources.length > 1 || s.title || conf.title) box.appendChild(el('h3', { class: 'ak-waits__title', 'data-ak-part': 'title' }, [titleOf(s), ' ', count]));
      const host = el('div');
      box.appendChild(host);
      root.appendChild(box);
      const list = records(Object.assign({ actions: ['moves'], onPick: 'open', layout: 'rows' }, s, { target: host, title: undefined, look: undefined, empty: undefined }));
      // The rows leave by themselves when their Undo ends, and no record changes then.
      const watch = new MutationObserver(refresh);
      watch.observe(host, { childList: true, subtree: true });
      return { source: s, count: count, box: box, list: list, watch: watch };
    });
    const cols = groups.map(function (g) { return g.source.from; });
    off = cols.length ? follow(cols[0], refresh, cols.slice(1).concat(conf.with || []), root) : off;
    refresh();
  }

  build();
  return {
    el: root,
    set: function (/** @type {any} */ patch) { Object.assign(conf, patch || {}); counted = -1; build(); },
    destroy: function () { off(); groups.forEach(function (g) { g.watch.disconnect(); g.list.destroy(); }); if (card) card.destroy(); root.remove(); },
  };
}

/** The first day or moment of a kind, for a source that names none. @param {any} col */
const dayField = (col) => Object.keys(col.fields).find(function (n) { return ['date', 'datetime'].indexOf(col.fields[n].type) >= 0; });

/**
 * @param {any} spec  notices()'s own, with `from`: a list of `{ from, where, at, title, text, kind, actions }`.
 *   `at` is the field of its day; `title` and `text` are functions of the record, and without them the
 *   condition's words and the record's name are used. A press opens the record. What was read is kept on this
 *   device; `read` (ids) and `onRead(ids)` keep it where the app wants. `onCount(n)` hears how many are unread
 * @param {(spec: any) => any} draw  the notices that take `data`
 */
export function boundNotices(spec, draw) {
  const conf = Object.assign({}, spec);
  const app = (sourcesOf(conf) || [])[0];
  const name = (app ? app.from.model.app : '') + '.' + (conf.id || 'notices');
  let key = '';
  /** @type {string[]} */
  let kept = [];
  /** The marks of the person who is signed in. */
  function recall() {
    key = 'ak.readby.' + accountNow() + '.' + name;
    kept = [];
    try {
      // Until v0.84.0 the marks named nobody, so nobody gets them.
      localStorage.removeItem('ak.read.' + name);
      kept = JSON.parse(localStorage.getItem(key) || '[]');
    } catch (e) { console.debug('[atelier] notices: what was read is not kept here', e); }
  }
  recall();
  const read = function () { return new Set((conf.read || kept).map(String)); };
  let counted = -1;

  function items() {
    const seen = read();
    return (sourcesOf(conf) || []).flatMap(function (s) {
      const col = s.from;
      const c = typeof s.where === 'string' && col.conditions.find(function (/** @type {any} */ x) { return x.id === s.where; });
      const at = s.at || dayField(col);
      return (col.state === 'ready' ? rowsOf(s) : []).map(function (/** @type {any} */ rec) {
        const id = col.name + '/' + rec.id + '/' + (typeof s.where === 'string' ? s.where : '');
        const name = col.text(rec, col.title);
        return {
          id: id, title: typeof s.title === 'function' ? s.title(rec) : (s.title || (c ? c.label : col.label)) + ': ' + name, text: s.text ? s.text(rec) : undefined,
          at: typeof at === 'function' ? at(rec) : rec[at || ''], kind: s.kind || (c && ['ok', 'warn', 'err'].indexOf(c.tone || '') >= 0 ? c.tone : 'info'), read: seen.has(id), rec: rec, source: s,
        };
      });
    });
  }
  function keep(/** @type {string[]} */ ids) {
    if (conf.onRead) conf.onRead(ids);
    if (conf.read) return;
    // Only what is still listed is remembered: a record that comes back later is news again.
    const listed = items().map(function (i) { return i.id; });
    kept = Array.from(new Set(kept.concat(ids))).filter(function (id) { return listed.indexOf(id) >= 0; }).slice(-READ_MOST);
    try { localStorage.setItem(key, JSON.stringify(kept)); } catch (e) { console.debug('[atelier] notices: what was read is not kept here', e); }
    paint();
  }
  const handle = draw(Object.assign({}, conf, {
    data: { items: items() }, onRead: keep,
    onOpen: function (/** @type {any} */ item) {
      if (!item.read) keep([item.id]);
      if (conf.onPick === 'select') pick(item.source.from, item.rec);
      else if (conf.onOpen) conf.onOpen(item.rec);
      else openRecord(item.source.from, item.rec, { actions: item.source.actions || ['moves'] });
    },
  }));
  const cols = (sourcesOf(conf) || []).map(function (s) { return s.from; });
  const over = cover(cols, handle.el);
  function paint() {
    if (!over.paint()) return;
    const now = items();
    handle.set({ data: { items: now } });
    const n = now.filter(function (i) { return !i.read; }).length;
    if (n !== counted) { counted = n; if (conf.onCount) conf.onCount(n); }
  }
  const off = cols.length ? follow(cols[0], paint, cols.slice(1).concat(conf.with || []), handle.el) : null;
  paint();
  const offPerson = onPersonChange(function () { recall(); paint(); });
  return Object.assign({}, handle, {
    set: function (/** @type {any} */ patch) { Object.assign(conf, patch || {}); if (off) off.lift(); paint(); },
    destroy: function () { offPerson(); if (off) off(); over.destroy(); handle.destroy(); },
  });
}
