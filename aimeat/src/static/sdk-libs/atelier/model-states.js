/**
 * @file atelier/model-states.js
 * @description What a component of the data model shows while its records are not there or are not new:
 *   loading, signed out, no workspace, no right, no connection, a failed read, nothing at all, and records
 *   that were read before the connection went.
 *
 *   ONE LINE SAYS IT FOR THE PAGE. When the connection goes, every component keeps its records, and the
 *   first of them on the page has the line "No connection" with the time the data is from. Ten components
 *   do not say it ten times.
 * @structure standIn(col, host, empty) · follow(col, fn, others, at) · cover(cols, node, conf)
 * @usage
 *   const off = follow(col, paint, conf.with, root);
 *   const over = cover([col], handle.el, conf);   // for a component that has no place for these states
 * @version-history
 *   v0.84.0 — 2026-12-26 — A kind in a place of its own says whether that place is not chosen, missing or closed.
 *   v0.82.0 — 2026-12-25 — A component whose code names a field the model does not have says so in its
 *     place, instead of standing at its loading rows.
 *   v0.81.0 — 2026-12-25 — Initial; standIn() and follow() moved from model-bind.js. New: no right and no
 *     connection have words of their own, and the line over records that are not new.
 */
import { time, dateTime } from '../_core/format.js';
import { el, whileBusy } from './dom.js';
import { emptyState, skeleton } from './state.js';
import { i18n, t } from './i18n.js';
import { refusal } from './members-shared.js';
import { tb } from './model-i18n.js';

/** The words for a place of the model that has no records to give. @type {Record<string, string>} */
const PLACE = { unset: 'placeUnset', missing: 'placeMissing', closed: 'placeClosed' };

/** The sign-in button's work, when the page has the library. */
function signIn() {
  const auth = /** @type {any} */ (window).AIMEAT && /** @type {any} */ (window).AIMEAT.auth;
  if (!auth || typeof auth.signIn !== 'function') return null;
  return { label: t('signInAction'), onClick: function () {
    Promise.resolve(auth.signIn()).catch(function (/** @type {any} */ e) { console.debug('aimeat-atelier: sign-in closed', e); });
  } };
}

/**
 * What stands where the records would: the loading rows, the failure with Try again, the sign-in, the
 * missing workspace, the missing right, or the app's own empty card.
 * @param {any} col @param {HTMLElement} host @param {any} [empty]  the app's `empty`
 * @returns {{ destroy: () => void }}
 */
export function standIn(col, host, empty) {
  if (col.state === 'idle' || col.state === 'loading') return skeleton({ target: host, rows: 3 });
  if (col.state === 'signedOut') return emptyState({ target: host, title: tb('signedOut'), action: signIn() });
  const at = col.state === 'unset' && col.place ? PLACE[col.place.state] : null;
  if (at) return emptyState({ target: host, title: tb(at, { place: col.place.label }), hint: tb(at + 'Hint') });
  if (col.state === 'unset') return emptyState({ target: host, title: tb('unset'), hint: tb('unsetHint') });
  if (col.state === 'failed') {
    const kind = col.trouble ? col.trouble.kind : 'failed';
    // Trying again does not give a right, so that card has no button.
    if (kind === 'denied') return emptyState({ target: host, title: tb('denied'), hint: tb('deniedHint') });
    return emptyState({ target: host, tone: 'error', title: kind === 'offline' ? tb('offline') : t('loadFailed'),
      hint: kind === 'offline' ? tb('offlineHint') : refusal(col.error) || t('loadFailedHint'),
      action: { label: t('retry'), onClick: function () { col.load(); } } });
  }
  if (col.filtered) return emptyState({ target: host, tone: 'quiet', title: tb('noMatch'), action: { label: tb('showAll'), onClick: function () { col.clear(); } } });
  const e = empty || {};
  return emptyState({ target: host, tone: 'quiet', title: e.title || t('empty'), hint: e.title ? e.hint : e.hint || t('emptyHint'), action: e.action || null });
}

// ── The line over records that are not new ────────────────────────────────────────────────────

/** @typedef {{ host: HTMLElement, after: boolean, small: boolean, cols: any[], line: HTMLElement|null, said: string }} Place */
/** @type {Set<Place>} every component on the page that shows records */
const places = new Set();

/** The kind itself, whatever view of it a component has. @param {any} c */
const base = (c) => (c.model && c.model[c.name]) || c;
const stale = (/** @type {any} */ c) => c.state === 'ready' && c.trouble;

/** Whether the component is seen: a box that is `display: contents` is where its parent is. @param {HTMLElement} node */
function seen(node) {
  /** @type {HTMLElement|null} */
  let at = node;
  while (at && getComputedStyle(at).display === 'contents') at = at.parentElement;
  return !!at && at.isConnected && (typeof at.checkVisibility !== 'function' || at.checkVisibility());
}

/** When it was read, as a person says it: the hour alone for today. @param {number} at */
function whenRead(at) {
  const hour = { hour: '2-digit', minute: '2-digit' };
  return new Date(at).toDateString() === new Date().toDateString() ? tb('clock', { t: time(at, hour) })
    : dateTime(at, Object.assign({ day: 'numeric', month: 'numeric', year: 'numeric' }, hour));
}

/** Read again everything on the page that is not new. */
function again() {
  const cols = new Set(Array.from(places).flatMap(function (p) { return p.cols.filter(stale).map(base); }));
  return Promise.all(Array.from(cols).map(function (c) { return c.load(); }));
}

/** @param {Place} p @param {string} text */
function say(p, text) {
  if (!p.line) {
    const button = el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-act': 'retry', 'data-ak-noguard': true }, t('retry'));
    button.addEventListener('click', function () { whileBusy(button, again()); });
    p.line = el('p', { class: 'ak-stale', role: 'status', 'data-ak-part': 'stale' }, [el('span'), button]);
  }
  if (p.said !== text) { p.said = text; /** @type {HTMLElement} */ (p.line.firstChild).textContent = text; }
  const right = p.after ? p.host.nextSibling === p.line : p.host.firstChild === p.line;
  if (right) return;
  if (!p.after) p.host.insertBefore(p.line, p.host.firstChild);
  else if (p.host.parentNode) p.host.parentNode.insertBefore(p.line, p.host.nextSibling);
}

/** Put the line at the first component of the page that is seen, and take it from the others. */
function settle() {
  const late = Array.from(places).filter(function (p) { return p.cols.some(stale); });
  /** @type {Place|null} */
  let first = null;
  if (late.length) {
    const there = late.filter(function (p) { return seen(p.host); });
    // A badge or a bar says it only when nothing larger does.
    const large = there.filter(function (p) { return !p.small; });
    (large.length ? large : there).forEach(function (p) {
      if (!first || (p.host.compareDocumentPosition(first.host) & Node.DOCUMENT_POSITION_FOLLOWING)) first = p;
    });
  }
  places.forEach(function (p) { if (p !== first && p.line) { p.line.remove(); p.line = null; p.said = ''; } });
  if (!first) return;
  const troubles = late.flatMap(function (p) { return p.cols.filter(stale).map(function (c) { return c.trouble; }); });
  const since = troubles.map(function (x) { return x.since; }).filter(Boolean);
  const text = tb(troubles.some(function (x) { return x.kind === 'offline'; }) ? 'offline' : 'notUpdated') + '.';
  say(first, since.length ? text + ' ' + tb('readAt', { at: whenRead(Math.min.apply(null, since)) }) : text);
}

let listens = false;
/** Another tab of the page brings other components to sight, and no record changes then. */
function listen() {
  if (listens || typeof document === 'undefined' || !document.addEventListener) return;
  listens = true;
  const soon = function () { if (Array.from(places).some(function (p) { return p.cols.some(stale); })) setTimeout(settle, 60); };
  document.addEventListener('click', soon);
  window.addEventListener('hashchange', soon);
  window.addEventListener('popstate', soon);
}

/**
 * Draw again after every change of the records and of the language. `others` are further collections
 * whose records the app's own places read, such as the loans that say where a thing is.
 * @param {any} col @param {() => void} fn @param {any} [others]
 * @param {HTMLElement|{ after: HTMLElement, small?: boolean }} [at]  where the line about records that are not new
 *   stands: inside the component, or after one that has no room inside
 * @returns {(() => void) & { lift: () => void }}
 */
export function follow(col, fn, others, at) {
  const cols = [col].concat(others || []);
  const outside = at && 'after' in at && !('nodeType' in at) ? at : null;
  /** @type {Place|null} */
  const place = !at ? null : { host: outside ? outside.after : /** @type {HTMLElement} */ (at), after: !!outside, small: !!(outside && outside.small), cols: cols, line: null, said: '' };
  if (place) { places.add(place); listen(); }
  const node = place && place.host;
  /** @type {HTMLElement|null} */
  let fault = null;
  const lift = function () { if (fault && node) { fault.remove(); fault = null; node.removeAttribute('data-ak-broken'); } };
  const draw = function () {
    lift();
    try { fn(); } catch (e) {
      if (!node || !node.parentNode) throw e;
      console.error('[aimeat-atelier] a component of "' + col.name + '" cannot be drawn:', e);
      node.setAttribute('data-ak-broken', '');
      fault = el('div', { class: 'ak-bound ak-bound--stack' });
      node.parentNode.insertBefore(fault, node);
      emptyState({ target: fault, tone: 'error', title: tb('broken'), hint: e instanceof Error ? e.message : String(e) });
    }
    if (place) settle();
  };
  const offs = cols.map(function (c) { return c.on(draw); }).concat(i18n.onChange(draw));
  if (place && cols.some(stale)) setTimeout(settle, 0);
  const off = function () {
    offs.forEach(function (stop) { stop(); });
    lift();
    if (!place) return;
    places.delete(place);
    if (place.line) place.line.remove();
    settle();
  };
  /** What a component's own set() calls before it draws: the card that said why it could not goes. */
  off.lift = lift;
  return off;
}

/**
 * For a component that draws only what it is given: while a collection is not ready, what standIn() says
 * takes its place. `paint()` answers whether the component is shown.
 * @param {any[]} cols @param {HTMLElement} node @param {{ empty?: any, quiet?: boolean }} [conf]  `quiet` shows nothing while loading
 */
export function cover(cols, node, conf) {
  /** @type {any} */
  let card = null;
  /** @type {HTMLElement|null} */
  let box = null;
  const lift = function () { if (card) card.destroy(); if (box) box.remove(); card = null; box = null; };
  return {
    paint: function () {
      const late = cols.find(function (c) { return c.state !== 'ready'; });
      lift();
      node.toggleAttribute('data-ak-covered', !!late);
      if (late && node.parentNode && !(conf && conf.quiet && (late.state === 'idle' || late.state === 'loading'))) {
        box = el('div', { class: 'ak-bound ak-bound--stack' });
        node.parentNode.insertBefore(box, node);
        card = standIn(late, box);
      }
      return !late;
    },
    destroy: lift,
  };
}
