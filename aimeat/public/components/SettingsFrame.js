/**
 * @file public/components/SettingsFrame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The frame of Settings & Controls: the side column that holds the menu, the content
 *   column beside it, and on a phone the menu as a drawer behind the loud-action "Menu" button with a
 *   scrim that closes it. SettingsFrameHead is the content's head line (the crumb); SettingsFrameBody
 *   holds an open tab. Its look is css/components/settings-frame.css; the catalogue entry is
 *   `settings-frame`. The menu itself is SideMenu.
 * @structure SettingsFrame({ open, onToggle, onClose, menuLabel, menu, overview, dialogs, children }) ·
 *   SettingsFrameHead({ children }) · SettingsFrameBody({ children }) · SettingsRoot({ children })
 * @usage html`<${SettingsFrame} open=${o} onToggle=${…} onClose=${…} menuLabel=${t('…')} menu=${html`<${SideMenu}>…<//>`}>
 *   <${SettingsFrameHead}><span class="poster-crumb">Apps</span><//><${SettingsFrameBody}>…<//><//>`
 * @version-history
 *   v1.4.1 — 2026-12-20 — The page column is a div: the shell's .page-content is the page's one
 *     main region (WCAG 1.3.1), and a second main inside it was a duplicate landmark.
 *   v1.4.0 — 2026-11-30 — Three widths in place of the fold: the words, a column of marks
 *     (SideMenuWidth tells the menu, components/SideMenu.js) and the bare strip, one control to
 *     each side; the choice is kept per browser, a menu folded before opens as marks.
 *   v1.3.1 — 2026-11-27 — The phone's Menu button drops the ☰ sign; its word stands alone.
 *   v1.3.0 — 2026-11-27 — On a wide screen the menu folds to a narrow strip and opens again
 *     (.settings-frame--folded, the fold control at its top), kept per browser: a page whose work
 *     area is the job (the messenger) gets the menu's 250px.
 *   v1.2.0 — 2026-09-26 — SettingsRoot: the .pf root every Settings sheet keys on (was written by
 *     views/profile.js), and SettingsFrameHead's `crumb` (the open tab's name as the crumb, was a
 *     span the overview wrote). Additive, by page group G8.
 *   v1.1.0 — 2026-09-26 — The phone's Menu button wears .poster-slab, the loud action (Jouni's decision "Phone menu button").
 *   v1.0.0 — 2026-09-25 — Moved out of views/profile/landing-page.js with its markup unchanged apart
 *     from the class names (UI consolidation phase 5, a move).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { Icon, Chevron } from '/components/Action.js';
import { SideMenuWidth } from '/components/SideMenu.js';
import { swallowed } from '/js/swallowed.js';

const html = htm.bind(h);
const WIDTH_KEY = 'aimeat.settings.menuWidth';
/** Until 2026-11-30 the menu had two widths and this key said '1' for the folded one. */
const OLD_FOLD_KEY = 'aimeat.settings.menuFolded';
/** The three widths, widest first: the words, the column of marks, the bare strip. */
const WIDTHS = ['full', 'marks', 'hidden'];
/** Where the menu is the phone's drawer and the widths do not apply (settings-frame.css). */
const PHONE = '(max-width: 900px)';

/** The person's own choice in this browser. A menu folded before the three widths opens as marks. */
function readWidth() {
  // No storage (a private window): the menu stays at full width.
  try {
    const kept = localStorage.getItem(WIDTH_KEY);
    if (WIDTHS.includes(kept)) return kept;
    return localStorage.getItem(OLD_FOLD_KEY) === '1' ? 'marks' : 'full';
  } catch (err) { swallowed('settings-frame: read width', err); return 'full'; }
}
function writeWidth(width) {
  // No storage: the width holds for this visit only.
  try { localStorage.setItem(WIDTH_KEY, width); } catch (err) { swallowed('settings-frame: keep width', err); }
}

/** Is the window a phone's? The drawer then holds the whole menu, whatever width was chosen. */
function usePhone() {
  const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(PHONE) : null;
  const [phone, setPhone] = useState(() => !!query?.matches);
  useEffect(() => {
    if (!query) return undefined;
    const on = () => setPhone(query.matches);
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps -- one listener for the frame's life
  return phone;
}

/**
 * `dialogs` are drawn first inside the frame, before the menu button (the page's open dialogs).
 * On a wide screen the menu has three widths, chosen with the two controls at its top and kept in
 * this browser: its words, a narrow column of marks (every page one press away, its name on the
 * tooltip), and a bare strip with only the control that brings it back. On a phone it is the drawer
 * as before.
 * @param {{ open?: boolean, onToggle: () => void, onClose: () => void, menuLabel: any, menu: any,
 *   overview?: boolean, dialogs?: any, children?: any }} props
 */
export function SettingsFrame({ open, onToggle, onClose, menuLabel, menu, overview, dialogs, children }) {
  const [width, setWidth] = useState(readWidth);
  const phone = usePhone();
  const choose = (next) => { setWidth(next); writeWidth(next); };
  const at = WIDTHS.indexOf(width);
  const wider = at > 0 ? WIDTHS[at - 1] : null;
  const narrower = at < WIDTHS.length - 1 ? WIDTHS[at + 1] : null;
  // What each control does, said as the width it gives.
  const words = { full: t('settings.menuShow'), marks: t('settings.menuMarks'), hidden: t('settings.menuHide') };
  const marks = width === 'marks' && !phone;
  return html`
    <div class="settings-frame${open ? ' settings-frame--open' : ''}${width !== 'full' ? ` settings-frame--${width}` : ''}">
      ${dialogs}
      <button class="settings-frame-toggle poster-slab" onClick=${onToggle}>${menuLabel}</button>
      <div class="settings-frame-scrim" onClick=${onClose}></div>
      <aside class="settings-frame-menu">
        <div class="settings-frame-fold">
          ${narrower ? html`<${Icon} small label=${words[narrower]} onClick=${() => choose(narrower)}><${Chevron} left /><//>` : null}
          ${wider ? html`<${Icon} small label=${words[wider]} onClick=${() => choose(wider)}><${Chevron} /><//>` : null}
        </div>
        <div class="settings-frame-menu-body">
          <${SideMenuWidth.Provider} value=${{ marks, widen: () => choose('full') }}>${menu}<//>
        </div>
      </aside>
      <div class=${`settings-frame-content ${overview ? 'settings-frame-content--overview' : ''}`}>
        ${children}
      </div>
    </div>`;
}

/** The root of Settings & Controls (.pf): every Settings page sheet keys its rules on it.
 *  @param {{ children?: any }} props */
export function SettingsRoot({ children }) {
  return html`<div class="pf">${children}</div>`;
}

/** The content's head line: the crumb of the open tab (`crumb`: its words, drawn as the crumb;
 *  added by page group G8). @param {{ crumb?: any, children?: any }} props */
export function SettingsFrameHead({ crumb, children }) {
  return html`<div class="settings-frame-head">${crumb ? html`<span class="poster-crumb">${crumb}</span>` : null}${children}</div>`;
}

/** The open tab. @param {{ children?: any }} props */
export function SettingsFrameBody({ children }) {
  return html`<div class="settings-frame-body">${children}</div>`;
}

export default SettingsFrame;
