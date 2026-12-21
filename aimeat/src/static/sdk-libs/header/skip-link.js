/**
 * @file src/static/sdk-libs/header/skip-link.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The "Skip to content" link of a page that draws its bar with aimeat-header.js, such as
 *   an operator's own front page template. The web app (public/spa.html) and the node's standalone
 *   pages write their own link; a template got none, so the first Tab on such a page went to the
 *   wordmark and a keyboard user went through the whole bar on every page (WCAG 2.4.1).
 *
 *   addSkipLink(mount, label) adds the link as the first element of the body unless the page has one
 *   (`.skip-link`). Its target is the page's main region, an element marked `data-skip-target`, or
 *   `#main-content`; on a page with none of those, the first element after the bar. The target takes
 *   the focus without a ring (skip-link.css, `[data-skip-target]:focus`), because it is not a control.
 *   The link's look is /css/skip-link.css, linked here when the page did not link it.
 *
 *   The words are here (SKIP_LABELS), not read from the locale file: the link has to be on the page
 *   before a screen reader starts reading it, and the locale file arrives after that.
 *   test/unit/sdk-screen-reader.test.ts holds them to `nav.skipToContent` in locales/.
 * @structure SKIP_LABELS · findTarget(mount) · ensureSkipCss() · addSkipLink(mount, label)
 * @usage import { addSkipLink, SKIP_LABELS } from './skip-link.js'; addSkipLink(document.getElementById('aimeat-header'), SKIP_LABELS.fi);
 * @version-history
 *   v1.1.0 -- 2026-12-22 -- SKIP_LABELS: NVDA started at the page's content, past a link that came
 *     with the translations. A page with no mount element gets its link before the bar is drawn.
 *   v1.0.0 -- 2026-12-21 -- Initial: Firefox 162 and Safari 26.4 by hand found no skip link on the node's front page template.
 */

/** The link's words in the languages the node ships: `nav.skipToContent` in locales/. */
export var SKIP_LABELS = { en: 'Skip to content', fi: 'Siirry sisältöön', es: 'Saltar al contenido' };

/** The element after the bar that holds the page's content, or null. */
function findTarget(/** @type {HTMLElement|null} */ mount) {
  var named = document.querySelector('main, [role="main"], [data-skip-target], #main-content');
  if (named) return /** @type {HTMLElement} */ (named);
  // With no element for the bar, the bar goes first in the body, so the content is what is first now.
  var el = mount ? mount.nextElementSibling : document.body.firstElementChild;
  while (el && /^(SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT)$/.test(el.tagName)) el = el.nextElementSibling;
  return /** @type {HTMLElement|null} */ (el);
}

/** Link /css/skip-link.css once, unless the page already links it. */
function ensureSkipCss() {
  var present = Array.prototype.some.call(document.querySelectorAll('link[rel=stylesheet]'), function (l) {
    return (l.getAttribute('href') || '').indexOf('/css/skip-link.css') !== -1;
  });
  if (present) return;
  var link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/css/skip-link.css';
  document.head.appendChild(link);
}

/**
 * Add the skip link to a page that has none.
 * @param {HTMLElement|null} mount the element the bar is drawn into (#aimeat-header), or null
 * @param {string} label the link's words in the page's language
 */
export function addSkipLink(mount, label) {
  if (document.querySelector('.skip-link')) return;
  var target = findTarget(mount);
  if (!target) return;
  if (!target.id) target.id = 'aimeat-content';
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  if (!target.hasAttribute('data-skip-target')) target.setAttribute('data-skip-target', '');
  ensureSkipCss();
  var a = document.createElement('a');
  a.className = 'skip-link';
  a.href = '#' + target.id;
  a.textContent = label;
  a.addEventListener('click', function (e) {
    e.preventDefault();
    target.focus();
    if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
  });
  document.body.insertBefore(a, document.body.firstChild);
}
