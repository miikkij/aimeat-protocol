/**
 * @file atelier/shell-brand.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app's name in the bar, the first thing a person sees: the bar in the app's own
 *   colour, a mark on a tile, the name in two weights, a few words under it, and a pattern of what
 *   the app is about on the free ground between the name and the controls. The mark is also on the
 *   sign-in card, and on the browser's tab when the page has no icon of its own.
 *
 *   EVERY APP GETS IT, an app published before it too: without a subject the tile carries the name's
 *   first letter and the pattern is a plain one. AN APP THAT DRESSED ITS OWN BAR KEEPS IT. Such an app
 *   gave the bar a ground or the title a colour in its own styles, or put controls of its own in the
 *   bar, and those were made for the plain bar. The bar compares what is drawn with what the kit
 *   asked for, and goes back to the plain bar when they differ. An app that names `mark`, `pattern`
 *   or `bar: 'colour'` asked for this one, and its own additions stay in it.
 * @structure shellBrand(spec, heading) → { el, art, paint, join, check, signInMark, destroy }
 * @usage  const brand = shellBrand(spec, heading); bar.append(brand.el, brand.art); brand.join(bar);
 * @parts app brand · mark · title · name · tagline · art
 * @fork app Give bar: 'plain' and dress .ak-app__bar yourself; you give up the ground worked out from the accent, the pattern, the mark on the sign-in card and on the tab.
 * @use app layout · explain
 * @tokens app --ak-bar-bg · --ak-bar-ink · --ak-bar-tint · --ak-bar-name-size · --ak-bar-name-weight · --ak-bar-art
 * @version-history
 *   v0.85.0 — 2026-12-27 — Initial.
 */
import { el } from './dom.js';
import { logoEl } from './shell-nav.js';
import { icon } from './nav-icons.js';
import { SUBJECTS, PLAIN_PATTERNS, markArt, patternArt, plainPatternFor } from './brand-art.js';

const COLOUR = 'ak-app__bar--colour';

/** The longest tagline that stands under the name; a longer one is a sentence for the sign-in card. */
const TAGLINE_MAX = 48;

/** What the kit itself puts in the bar. Any other element there is the app's own. */
const KIT_PARTS = ['ak-app__brand', 'ak-app__title', 'ak-app__art', 'ak-app__motion', 'ak-app__weather', 'ak-app__pill',
  'ak-help__button', 'ak-tour__button', 'ak-handbook__button'];

/** @param {any} node */
function isKitPart(node) {
  return !node.classList || KIT_PARTS.some(function (c) { return node.classList.contains(c); });
}

/**
 * @param {any} spec  the app()'s spec: title, motto, tagline, logo, mark, pattern, bar
 * @param {HTMLElement} heading  the bar's title element
 */
export function shellBrand(spec, heading) {
  const logo = logoEl(spec.logo);
  const asked = spec.bar === 'colour' || !!spec.mark || !!spec.pattern;
  let colour = spec.bar !== 'plain';
  /** @type {HTMLElement|null} */ let bar = null;
  /** @type {MutationObserver|null} */ let watch = null;
  /** @type {HTMLElement|null} */ let tab = null;
  /** @type {any[]} */ const timers = [];

  const letter = el('span', { class: 'ak-app__mark-letter' });
  const own = typeof spec.mark === 'string' ? markArt(spec.mark) : null;
  const drawn = own || icon(spec.mark, 24);
  const mark = colour && !logo ? el('span', { class: 'ak-app__mark', 'aria-hidden': 'true' }, [drawn || letter]) : null;
  const tagline = colour ? el('span', { class: 'ak-app__tagline', hidden: true }) : null;
  const art = colour ? el('span', { class: 'ak-app__art', 'aria-hidden': 'true' }) : null;
  const cluster = colour || logo ? el('span', { class: 'ak-app__brand' }, [logo || mark, heading, tagline].filter(Boolean)) : heading;

  /**
   * The name, and what follows from it.
   * @param {string} name @param {string} said the motto or the tagline in the language of the moment
   */
  function paint(name, said) {
    if (!colour) { heading.textContent = name; return; }
    const cut = name.trim().lastIndexOf(' ');
    heading.textContent = '';
    if (cut > 0) heading.appendChild(el('span', { class: 'ak-app__name', text: name.trim().slice(0, cut + 1) }));
    heading.appendChild(el('span', { class: 'ak-app__name ak-app__name--last', text: name.trim().slice(cut + 1) }));
    letter.textContent = ((name.match(/[\p{L}\p{N}]/u) || [''])[0]).toUpperCase();
    const words = said.trim();
    if (tagline) {
      tagline.textContent = spec.motto != null || words.length <= TAGLINE_MAX ? words.replace(/\.$/, '') : '';
      tagline.hidden = !tagline.textContent;
    }
    if (art && !art.firstChild) {
      const wanted = typeof spec.pattern === 'string' ? spec.pattern : (SUBJECTS.indexOf(spec.mark) >= 0 ? spec.mark : plainPatternFor(name));
      const picture = wanted === 'none' ? null : patternArt(wanted);
      if (!picture && wanted !== 'none') {
        console.warn('aimeat-atelier: no pattern named "' + wanted + '"; the names are ' + SUBJECTS.concat(PLAIN_PATTERNS, 'none').join(', '));
      }
      if (picture) art.appendChild(picture);
    }
  }

  /** Back to the plain bar: the title stands where it stood, with whatever the app put after it. */
  function plain() {
    if (!colour) return;
    colour = false;
    if (watch) { watch.disconnect(); watch = null; }
    if (bar) bar.classList.remove(COLOUR);
    const name = heading.querySelector('.ak-app__name') ? heading.textContent : null;
    if (name !== null) heading.textContent = name;
    [mark, tagline, art].forEach(function (n) { if (n) n.remove(); });
    if (!logo && cluster.parentNode) {
      while (cluster.firstChild) cluster.parentNode.insertBefore(cluster.firstChild, cluster);
      cluster.remove();
    }
  }

  /** Whether the app's own styles or its own elements made this another bar than the kit's. */
  function isTheAppsOwn() {
    if (!bar || !art) return false;
    const mine = Array.from(cluster.children).concat(Array.from(bar.children));
    if (mine.some(function (n) { return !isKitPart(n) && n !== mark && n !== logo && n !== tagline; })) return true;
    if (typeof getComputedStyle !== 'function' || !bar.isConnected) return false;
    // The art has the kit's two colours as its border's and its own, so it is what to compare with.
    const drawnBar = getComputedStyle(bar), kit = getComputedStyle(art), name = getComputedStyle(heading);
    return drawnBar.backgroundColor !== kit.borderTopColor || (drawnBar.backgroundImage || 'none') !== 'none' || name.color !== kit.color;
  }

  /** The same mark on the browser's tab, for a page that has no icon of its own. */
  function markTheTab() {
    if (tab || !art || !art.isConnected || !(logo || drawn) || typeof getComputedStyle !== 'function' || !document.head
      || document.head.querySelector('link[rel~="icon"]')) return;
    let href = spec.logo;
    if (!logo) {
      const kit = getComputedStyle(art), sign = /** @type {Element} */ (/** @type {Element} */ (drawn).cloneNode(true));
      const side = own ? 40 : 26;
      Object.entries({ x: (40 - side) / 2, y: (40 - side) / 2, width: side, height: side }).forEach(function (e) { sign.setAttribute(e[0], String(e[1])); });
      href = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" color="' + kit.color + '"><rect width="40" height="40" rx="9" fill="'
        + kit.borderTopColor + '"/>' + sign.outerHTML + '</svg>');
    }
    tab = el('link', { rel: 'icon', href: href });
    document.head.appendChild(tab);
  }

  /** Looks again: after the app's styles arrived, a look changed, or something was put in the bar. */
  function check() {
    if (colour && !asked && isTheAppsOwn()) plain();
    if (!colour) return;
    if (bar && art && bar.isConnected && typeof getComputedStyle === 'function') {
      const pad = getComputedStyle(bar);
      if (pad.paddingTop) art.style.margin = '-' + pad.paddingTop + ' 0 -' + pad.paddingBottom;
    }
    markTheTab();
  }

  return {
    el: cluster,
    art: art,
    paint: paint,
    check: check,

    /** @param {HTMLElement} host the bar, with the brand and the art in it */
    join: function (host) {
      bar = host;
      if (!colour) return;
      host.classList.add(COLOUR);
      if (asked) return;
      if (typeof MutationObserver === 'function') {
        watch = new MutationObserver(check);
        watch.observe(host, { childList: true, subtree: false });
        watch.observe(cluster, { childList: true });
      }
      timers.push(setTimeout(check, 0), setTimeout(check, 400));
      window.addEventListener('load', check);
    },

    /** The app's mark for its sign-in card, when it chose one. @returns {HTMLElement|null} */
    signInMark: function () {
      if (!colour || !(logo || drawn)) return null;
      const copy = /** @type {HTMLElement} */ ((logo || mark).cloneNode(true));
      copy.classList.add('ak-app__mark--card');
      return copy;
    },

    destroy: function () {
      if (watch) watch.disconnect();
      if (tab) tab.remove();
      timers.forEach(clearTimeout);
      window.removeEventListener('load', check);
    },
  };
}
