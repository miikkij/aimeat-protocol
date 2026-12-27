/**
 * @file atelier/shell-nav.js
 * @description What the app shell draws around its navigation: the app's own mark beside its name,
 *   and which entries the phone's bottom bar carries when the pages stand in a side column. Moved
 *   out of shell.js so that file stays under 800 lines.
 * @structure logoEl(src) · MENU_ID · phoneBar(items, openMenu)
 * @usage  import { logoEl, phoneBar, MENU_ID } from './shell-nav.js';
 * @version-history
 *   v0.85.0 — 2026-12-27 — Moved out of shell.js; the Menu entry has an icon.
 */
import { el } from './dom.js';
import { t } from './i18n.js';

/** The longest inline logo drawn: a 64px WebP is 1 to 3 kB of base64, a photograph is not a logo. */
const LOGO_INLINE_MAX = 8192;

/**
 * The app's own mark beside its name: an https URL (or a same-origin path) to a square image, or a
 * SMALL inline image (a data:image URI of at most LOGO_INLINE_MAX characters). The inline form is
 * the one that reaches every node the app is installed on, because a package carries the app's
 * file and not the owner's storage. A larger data: URI, or one that is not an image, is refused
 * like the hero refuses one: a picture that size belongs in storage.
 * @param {any} src
 * @returns {HTMLElement|null}
 */
export function logoEl(src) {
  if (typeof src !== 'string' || !src.trim()) return null;
  if (/^\s*data:/i.test(src) && (!/^\s*data:image\//i.test(src) || src.length > LOGO_INLINE_MAX)) {
    console.warn('[atelier] app({ logo }) refuses this data: URI; an inline logo is a data:image of at most '
      + LOGO_INLINE_MAX + ' characters, anything larger goes to storage as a URL.');
    return null;
  }
  // The name stands beside it, so the image is decoration to a screen reader.
  return el('img', { class: 'ak-app__logo', src: src, alt: '', width: '32', height: '32', decoding: 'async' });
}

/**
 * The entries the phone's bottom bar carries when the app runs the side navigation: the
 * top-level pages (entries without a group), plus any entry that says `bottom: true`. An entry
 * saying `bottom: false` is left out. A bar of eight is not a bar.
 * @param {any[]} items
 */
function bottomEntries(items) {
  const chosen = items.filter(function (it) { return it.bottom === true || (it.bottom !== false && !it.group); });
  // Every entry grouped and none marked for the bar would leave a phone with no navigation.
  return chosen.length ? chosen : items.slice(0, 3);
}

/** The id of the kit's own Menu entry at the end of the phone's bar. */
export const MENU_ID = 'ak-menu';

/**
 * The phone's bar for a side-navigation app: its entries, then the kit's Menu entry when the bar
 * leaves any page out, so no page is out of reach on a phone. An app that already carries its own
 * `more` entry in the bar has answered this itself and keeps its answer.
 * @param {any[]} items @param {() => void} openMenu
 */
export function phoneBar(items, openMenu) {
  const bar = bottomEntries(items);
  if (bar.length === items.length || bar.some(function (it) { return it.id === 'more'; })) return bar;
  return bar.concat([{ id: MENU_ID, label: t('menu'), icon: 'menu', action: true, onPick: openMenu }]);
}
