/**
 * @file atelier/router.js
 * @description Hash routing for a kit app: every view gets an address, so a link opens the right
 *   view, a reload stays on it, and the browser's back button goes to the previous view.
 *
 *   THE ADDRESS IS A HASH ROUTE, #/items/42?tab=notes. An app is one file on its own origin, and a
 *   path route (/items/42) would answer 404 on reload because no such file exists on the node. The
 *   part after the hash never reaches the server, so every address the router writes survives a
 *   reload, a bookmark and a copied link.
 *
 *   ONE LISTENER, NO POLLING. The router listens to hashchange on window and to nothing else: a
 *   pushed address (go), the back button (back), a typed address and a clicked <a href="#/...">
 *   all arrive as that one event. A replaced address (go with replace) fires no event, so the
 *   router renders it at once.
 *
 *   ROUTES ARE PATTERNS IN THE ORDER GIVEN. { '': home, 'items': list, 'items/:id': item }: the
 *   first pattern that matches the whole path wins, a ':name' segment is a parameter (URI-decoded),
 *   and the query is the URLSearchParams of the part after '?' inside the hash. A render function
 *   gets (host, params, query) and may return a cleanup function, which the router calls before
 *   the next view and on destroy().
 *
 *   THE SWAP IS THE KIT'S VIEW SWAP. With `transition` on (the default) a view change after the
 *   first runs inside viewSwap from arrive.js, the same move tabs and the bottom bar use: View
 *   Transitions where the browser has them, the kit's curtain where it does not, and the plain
 *   swap under reduced motion or the app's motion: false. This file writes no animation.
 *
 *   FOCUS FOLLOWS THE VIEW. After a view change the target's first heading (h1, h2, h3) takes the
 *   focus, with tabindex -1 when it had none, so a screen reader announces the new view. The first
 *   render takes no focus: the page has just loaded and the person has not moved yet.
 *
 *   THE FIRST VIEW RENDERS IN A MICROTASK after router() returns, so a view may call the router's
 *   own link() or go() on the first render. current() answers null until then.
 * @structure router(spec) → { go, back, current, href, link, refresh, destroy } · matchRoute ·
 *   parseHash
 * @usage
 *   const r = AIMEAT.atelier.router({ target: a.main, routes: {
 *     '': function (host) { host.append(r.link('items/42', 'Open item 42')); },
 *     'items/:id': function (host, params, query) { host.textContent = params.id + ' ' + query.get('tab'); },
 *   } });
 *   r.go('items/7', { replace: true });
 * @parts router link
 * @use router navigate
 * @fork router Handle hashchange yourself; you give up the pattern match, the view cleanup, the kit's view swap, the focus move to the new view's heading and the fallback for an unknown address.
 * @version-history
 *   v1.0.1 — 2026-12-20 — The address segment and the view path go to console.warn and console.error
 *     as arguments, never inside the format string (CodeQL js/tainted-format-string, alerts 1906, 1907).
 *   v1.0.0 — 2026-12-20 — Initial (wish-atelier-kittiin-n-kymien-reititys-osoite-joka-n-kym-lle-ja-t).
 */
import { el, clear } from './dom.js';
import { viewSwap } from './arrive.js';

/** The selector for the heading that takes the focus after a view change. */
const HEADING = 'h1, h2, h3';

/** The class of the kit app's main element, the default target when the caller names none. */
const APP_MAIN = '.ak-app__main';

/**
 * @typedef {(host: HTMLElement, params: Record<string, string>, query: URLSearchParams) => (void|(() => void))} RouteRender
 *   Draws one view into host. A returned function is called before the next view replaces it.
 */

/**
 * @typedef {{ path: string, params: Record<string, string>, query: URLSearchParams, route: string|null }} RouteState
 *   The address the router shows now: the path without the hash and the query, the parameters of
 *   the matched pattern, the query, and the pattern that matched (null when none did and notFound drew).
 */

/**
 * @typedef {{
 *   routes: Record<string, RouteRender>,
 *   target?: string|Element,
 *   notFound?: (host: HTMLElement, path: string) => (void|(() => void)),
 *   onChange?: (state: RouteState) => void,
 *   transition?: boolean|'fade'|'wipe'|'curtain'|'zoom'|'iris'|'slide',
 * }} RouterSpec
 */

/**
 * @typedef {{
 *   go: (path: string, opts?: { replace?: boolean }) => void,
 *   back: () => void,
 *   current: () => RouteState|null,
 *   href: (path: string) => string,
 *   link: (path: string, text: any) => HTMLElement,
 *   refresh: () => void,
 *   destroy: () => void,
 * }} Router
 */

/**
 * A path as the router writes it: no leading hash, no leading or trailing slash.
 * '#/items/42/' and '/items/42' both become 'items/42'. The query stays on.
 * @param {string} path
 * @returns {string}
 */
function normalize(path) {
  let p = String(path == null ? '' : path);
  if (p.charAt(0) === '#') p = p.slice(1);
  const q = p.indexOf('?');
  let base = q >= 0 ? p.slice(0, q) : p;
  const rest = q >= 0 ? p.slice(q) : '';
  base = base.replace(/^\/+/, '').replace(/\/+$/, '');
  return base + rest;
}

/**
 * Split a location hash into its path and its query.
 * @param {string} hash  '#/items/42?tab=notes', '#/', '' or any other hash
 * @returns {{ path: string, query: URLSearchParams }}
 */
export function parseHash(hash) {
  const p = normalize(hash);
  const q = p.indexOf('?');
  return {
    path: q >= 0 ? p.slice(0, q) : p,
    query: new URLSearchParams(q >= 0 ? p.slice(q + 1) : ''),
  };
}

/**
 * One URI-encoded segment, decoded; a malformed escape stays as written instead of throwing.
 * @param {string} s
 * @returns {string}
 */
function decode(s) {
  try { return decodeURIComponent(s); } catch (e) {
    // The segment comes from the address bar, so it is an argument and never part of the format string.
    console.warn('[aimeat-atelier] router: the address segment "%s" has a malformed escape and is used as written: %s', s, e && /** @type {Error} */ (e).message);
    return s;
  }
}

/**
 * The first pattern that matches the whole path, in the order the routes were given.
 * @param {string[]} patterns  normalized patterns, '' for the home view
 * @param {string} path  a path without the query
 * @returns {{ pattern: string, params: Record<string, string> }|null}
 */
export function matchRoute(patterns, path) {
  const segs = path ? path.split('/') : [];
  for (const pattern of patterns) {
    const want = pattern ? pattern.split('/') : [];
    if (want.length !== segs.length) continue;
    /** @type {Record<string, string>} */
    const params = {};
    let ok = true;
    for (let i = 0; i < want.length; i++) {
      const w = want[i];
      if (w.charAt(0) === ':' && w.length > 1) {
        if (!segs[i]) { ok = false; break; }
        params[w.slice(1)] = decode(segs[i]);
      } else if (w !== segs[i]) { ok = false; break; }
    }
    if (ok) return { pattern: pattern, params: params };
  }
  return null;
}

/**
 * The element the views render into: the caller's element or selector, else the kit app's main.
 * @param {string|Element|undefined} target
 * @returns {HTMLElement}
 */
function hostOf(target) {
  /** @type {Element|null} */
  const found = typeof target === 'string' ? document.querySelector(target)
    : (target || document.querySelector(APP_MAIN));
  if (!found) {
    throw new Error('atelier.router: no target. Give target (an element or a selector), or build the app with app() first so its main exists.');
  }
  return /** @type {HTMLElement} */ (found);
}

/**
 * Give the new view's first heading the focus, so a screen reader announces it.
 * @param {HTMLElement} host
 */
function focusHeading(host) {
  const heading = /** @type {HTMLElement|null} */ (host.querySelector(HEADING));
  if (!heading) return;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  heading.focus();
}

/**
 * HASH ROUTING. Renders the view whose pattern matches the address into the target, now and on
 * every hashchange, until destroy().
 *
 * An address no pattern matches renders notFound(host, path) when it is given; otherwise the
 * address is replaced with the home view ('') and that renders. go() to the address already shown
 * does nothing; refresh() renders it again.
 * @param {RouterSpec} spec
 * @returns {Router}
 */
export function router(spec) {
  const s = spec || /** @type {RouterSpec} */ ({ routes: {} });
  const routes = s.routes || {};
  /** @type {Record<string, RouteRender>} */
  const table = {};
  /** @type {string[]} */
  const patterns = [];
  for (const key of Object.keys(routes)) {
    const pattern = normalize(key);
    if (Object.prototype.hasOwnProperty.call(table, pattern)) continue;
    table[pattern] = routes[key];
    patterns.push(pattern);
  }
  const host = hostOf(s.target);
  const kind = typeof s.transition === 'string' ? s.transition : 'fade';
  const animate = s.transition !== false;

  /** @type {RouteState|null} */
  let state = null;
  /** @type {(() => void)|null} */
  let cleanup = null;
  let seq = 0;
  let alive = true;

  /** Run the current view's cleanup once, and forget it. */
  function runCleanup() {
    const fn = cleanup;
    cleanup = null;
    if (typeof fn === 'function') {
      try { fn(); } catch (err) { console.error('atelier.router: a view cleanup threw', err); }
    }
  }

  /**
   * Swap the host to one view. Called inside the transition or directly.
   * @param {number} token  the render this swap belongs to; a later render makes it stale
   * @param {RouteState} next
   * @param {(() => (void|(() => void)))} draw
   * @param {boolean} moveFocus
   */
  function swap(token, next, draw, moveFocus) {
    if (!alive || token !== seq) return;
    runCleanup();
    clear(host);
    let out;
    try { out = draw(); } catch (err) { console.error('atelier.router: the view for "%s" threw', next.path, err); }
    cleanup = typeof out === 'function' ? out : null;
    state = next;
    if (moveFocus) focusHeading(host);
    if (s.onChange) s.onChange(next);
  }

  /**
   * Render what the location's hash names now.
   * @param {{ first?: boolean, focus?: boolean }} [how]
   */
  function render(how) {
    if (!alive) return;
    const h = how || {};
    const { path, query } = parseHash(location.hash);
    const hit = matchRoute(patterns, path);
    /** @type {RouteState} */
    let next;
    /** @type {() => (void|(() => void))} */
    let draw;
    if (hit) {
      next = { path: path, params: hit.params, query: query, route: hit.pattern };
      draw = function () { return table[hit.pattern](host, hit.params, query); };
    } else if (s.notFound) {
      const missed = s.notFound;
      next = { path: path, params: {}, query: query, route: null };
      draw = function () { return missed(host, path); };
    } else if (path !== '' && Object.prototype.hasOwnProperty.call(table, '')) {
      // An unknown address with no notFound goes home, in place, so back does not return to it.
      replaceHash('');
      render(h);
      return;
    } else {
      next = { path: path, params: {}, query: query, route: null };
      draw = function () { /* nothing to draw: no route matches and there is no home view */ };
    }
    const token = ++seq;
    const moveFocus = !h.first && h.focus !== false;
    if (h.first || !animate) { swap(token, next, draw, moveFocus); return; }
    viewSwap(function () { swap(token, next, draw, moveFocus); }, { kind: kind, node: host })
      .catch(function (err) { console.error('atelier.router: the view swap failed', err); });
  }

  /**
   * Write an address without a new history entry. replaceState fires no hashchange.
   * @param {string} path
   */
  function replaceHash(path) {
    history.replaceState(history.state, '', href(path));
  }

  /**
   * The address of a path, for an <a href> or for location.hash.
   * @param {string} path
   * @returns {string}
   */
  function href(path) {
    return '#/' + normalize(path);
  }

  function onHashChange() { render(); }
  window.addEventListener('hashchange', onHashChange);
  // The first view renders in a microtask, after router() has returned, so a render function may
  // use the router's own value (const r = router(...); r.link(...) inside a view) on the first
  // render too. A hashchange before then renders normally and makes this one stale.
  const firstToken = seq;
  queueMicrotask(function () { if (seq === firstToken) render({ first: true }); });

  return {
    /**
     * Open a path. Push adds a history entry, so back returns here; replace does not.
     * @param {string} path  'items/42', 'items/42?tab=notes', '' for the home view
     * @param {{ replace?: boolean }} [opts]
     */
    go(path, opts) {
      if (!alive) return;
      const target = href(path);
      if (opts && opts.replace) { replaceHash(path); render(); return; }
      if (location.hash === target) return;
      location.hash = target;
    },
    /** The previous history entry; the router renders it when its hashchange arrives. */
    back() { history.back(); },
    /** @returns {RouteState|null} the address shown now, null before the first render */
    current() { return state; },
    href: href,
    /**
     * A real link to a path, so middle-click, a new tab and a copied address all work.
     * @param {string} path
     * @param {any} text  a string, a node or an array of them
     * @returns {HTMLElement}
     */
    link(path, text) {
      return el('a', { href: href(path), 'data-ak-part': 'link' }, text);
    },
    /** Render the address shown now again, through the cleanup, without moving the focus. */
    refresh() { render({ focus: false }); },
    /** Stop listening and run the current view's cleanup. The last view stays on the page. */
    destroy() {
      if (!alive) return;
      alive = false;
      seq++;
      window.removeEventListener('hashchange', onHashChange);
      runCleanup();
    },
  };
}
