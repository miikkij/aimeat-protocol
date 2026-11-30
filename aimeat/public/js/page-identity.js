/**
 * @file page-identity.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser tab's words and icon while one page inside a bigger view is open. The SPA
 *   shell names the tab by its address (Settings & Controls for /v1/profile), and a page inside it
 *   that is a place of its own (Messages) names the tab while it is on screen: its title and its own
 *   icon, given back when it leaves. While a page holds the tab, the shell leaves the title alone
 *   (pageOwnsTitle), and when it lets go the shell names the tab again (the `aimeat-page-title`
 *   event).
 * @structure usePageIdentity(title, icon) · pageOwnsTitle() · ENVELOPE_ICON
 * @usage
 *   import { usePageIdentity, ENVELOPE_ICON } from '/js/page-identity.js';
 *   usePageIdentity(`${t('profile.tabs.inbox')} — AIMEAT`, ENVELOPE_ICON);
 * @version-history
 *   v1.0.0 — 2026-11-30 — Initial: Messages names the tab and shows an envelope.
 */
import { useEffect } from 'preact/hooks';

/** The envelope, in the red of the node's own heart icon, on white so it reads on a dark tab bar too. */
export const ENVELOPE_ICON = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
  + '<rect x="2" y="6" width="28" height="20" rx="2.5" fill="#fff" stroke="#e5332a" stroke-width="3"/>'
  + '<path d="M3.5 8.5 16 18 28.5 8.5" fill="none" stroke="#e5332a" stroke-width="3" stroke-linejoin="round"/></svg>');

/** The page that holds the tab now, or null. One at a time: the newest mount wins. */
let holder = null;

/** Does a page hold the tab's title? The shell then does not write its own. */
export function pageOwnsTitle() { return holder !== null; }

/**
 * Name the tab while the calling component is mounted: `title` as the tab's words (set again when it
 * changes, such as on a language switch), `icon` as the tab's icon. On unmount the icon goes back to
 * what it was and the shell is asked to name the tab again.
 * @param {string} title
 * @param {string} [icon]
 */
export function usePageIdentity(title, icon) {
  useEffect(() => {
    const me = {};
    holder = me;
    const link = /** @type {HTMLLinkElement|null} */ (document.querySelector('link[rel="icon"]'));
    const before = link ? { href: link.getAttribute('href'), type: link.getAttribute('type') } : null;
    if (link && icon) { link.setAttribute('href', icon); link.setAttribute('type', 'image/svg+xml'); }
    return () => {
      if (link && icon && before) {
        if (before.href !== null) link.setAttribute('href', before.href);
        if (before.type !== null) link.setAttribute('type', before.type);
      }
      if (holder === me) {
        holder = null;
        window.dispatchEvent(new CustomEvent('aimeat-page-title'));
      }
    };
  }, [icon]);
  useEffect(() => { if (title) document.title = title; }, [title]);
}
