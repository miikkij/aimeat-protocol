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
 * @structure findTarget(mount) · ensureSkipCss() · addSkipLink(mount, label)
 * @usage import { addSkipLink } from './skip-link.js'; addSkipLink(document.getElementById('aimeat-header'), t['nav.skipToContent']);
 * @version-history
 *   v1.0.0 -- 2026-12-21 -- Initial: Firefox 162 and Safari 26.4 by hand found no skip link on the node's front page template.
 */

/** The element after the bar that holds the page's content, or null. */
function findTarget(/** @type {HTMLElement|null} */ mount) {
  var named = document.querySelector('main, [role="main"], [data-skip-target], #main-content');
  if (named) return /** @type {HTMLElement} */ (named);
  var el = mount ? mount.nextElementSibling : null;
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
 * @param {HTMLElement|null} mount the element the bar was drawn into (#aimeat-header), or null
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
