/**
 * @file public/components/SideMenu.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The side menu of Settings & Controls, read as a table of contents: the way back to
 *   the home, the items (the open one on the sun, a coral count when something waits, a pin that
 *   shows on hover), the groups under a coral capital word that fold, and the one "show all tools"
 *   toggle. Its look is css/components/side-menu.css; the catalogue entry is `side-menu`.
 *
 *   A page's own index (added for appcat): SideMenu({ label, index }) holds the parts; `index` draws
 *   them as the app catalogue's rail: the way home under a heavy rule, the menu's name beside its
 *   framed mark (SideMenuTitle), bold rows, every count in small grey typewriter letters (an item's
 *   `tally`), the open row's count in that row's colour, the smaller grey rows of a long list (`small`),
 *   and under 900px every group a sideways strip of underlined capital words, the title and the
 *   group words hidden. An item that switches the page's view says so (`tab`: role tab, selected);
 *   a group may have no title, and a `role` and `label` (the view switch is a tab list).
 *
 *   The column of marks (SideMenuWidth, set by SettingsFrame): every row is its mark (MenuMark) with
 *   its words as the tooltip and the name, a waiting count on the mark, a group a rule over its marks
 *   and never folded, the titles and labels left out.
 * @structure SideMenuWidth (context) · SideMenu({ label, index, children }) · SideMenuTitle({ mark, children }) ·
 *   SideMenuHome({ href, count, countTitle, mark, children }) · SideMenuItem({ active, onClick, count, tally, small, tab, pin, mark, children }) ·
 *   SideMenuGroup({ title, collapsed, onToggle, role, label, framed, tally, mark, id, children }) ·SideMenuLabel({ children }) ·
 *   SideMenuMore({ onClick, children })
 * @usage html`<${SideMenuGroup} title="Information" collapsed=${false} onToggle=${…}>
 *   <${SideMenuItem} active=${true} count=${3} onClick=${…}>Messages<//><//>`
 *        html`<${SideMenu} index label=${x('rail')}><${SideMenuHome} href="/v1/home">← Home<//>
 *          <${SideMenuTitle} mark="📚">My Apps<//>
 *          <${SideMenuGroup} role="tablist"><${SideMenuItem} tab tally active count=${12} onClick=${…}>Your apps<//><//><//>`
 * @version-history
 *   v1.6.0 — 2026-12-26 — SideMenuGroup `framed`, `tally`, `mark` and `id`: a group whose name is a framed
 *     row with the number of its pages (the settings menu of the new view). Additive.
 *   v1.5.2— 2026-12-26 — The open item of a menu of pages is named to a screen reader (aria-current="page"),
 *     as it was in the column of marks. The look is unchanged.
 *   v1.5.1 — 2026-12-20 — An item's pin has no role of its own (aria-hidden): a control inside the
 *     row's button was a nested control on every Settings page (WCAG 4.1.2). Look and mouse use unchanged.
 *   v1.5.0 — 2026-11-30 — The column of marks: SideMenuWidth, an item's and the way home's `mark`;
 *     in that column every part draws as a mark with its words as the tooltip (SettingsFrame's
 *     middle width). Outside it nothing changes.
 *   v1.4.2 — 2026-11-28 — Comment only: an open row's tally is no longer on a coral chip
 *     (side-menu.css v1.6.0); the markup is unchanged.
 *   v1.4.1 — 2026-11-27 — A group's fold mark is the small down Chevron instead of the ▼ letter;
 *     side-menu.css still turns it 180° while the group is open.
 *   v1.4.0 — 2026-11-26 — SideMenuHome's `count`: how many things wait for the person on the home, as
 *     the coral count. The pin is a drawn mark (inline SVG) instead of an emoji, so it takes the
 *     theme's colours; it has a name for a screen reader.
 *   v1.3.0 — 2026-09-27 — SideMenuLabel: a second word inside a group, whose rows stay in the
 *     group's strip on a phone (the catalogue's "Something missing" in the state group). Additive
 *     (appcat parity).
 *   v1.2.0 — 2026-09-27 — SideMenu (the root, `index`: a page's own index, the app catalogue's rail),
 *     SideMenuTitle, an item's `tally`, `small` and `tab`, a group without a title and its `role`
 *     and `label`. Additive: the Settings menu draws what it drew (appcat).
 *   v1.1.0 — 2026-09-25 — Every small number is the Count (.poster-count waiting or tally), a unification: Jouni's decision Count.
 *   v1.0.0 — 2026-09-25 — Moved out of views/profile/landing-page.js and landing-page.cards.js with its
 *     markup unchanged apart from the class names (UI consolidation phase 5, a move).
 */
import { h, createContext } from 'preact';
import { useContext } from 'preact/hooks';
import htm from 'htm';
import { Chevron } from '/components/Action.js';
import { MenuMark } from '/components/MenuMark.js';
import { Tooltip } from '/components/Tooltip.js';

const html = htm.bind(h);

/**
 * The menu's width as its frame set it (SettingsFrame): `marks` true while the menu stands as a
 * narrow column of marks, and `widen()` opens it to its full width (the find does, when pressed).
 * Outside a frame that sets it the menu draws its words, as before.
 */
export const SideMenuWidth = createContext(/** @type {{ marks: boolean, widen?: () => void }} */ ({ marks: false }));

/** The words of a row as a plain string, for a mark's name and its tooltip. */
function wordsOf(children) {
  const parts = Array.isArray(children) ? children.flat(Infinity) : [children];
  return parts.filter(p => typeof p === 'string' || typeof p === 'number').join('').replace(/\s+/g, ' ').trim();
}

/** A row drawn as its mark: the words are the tooltip and the name; a waiting count stays on it. */
function MarkRow({ cls, mark, words, active, count, onClick, href }) {
  const shown = mark ? html`<${MenuMark} name=${mark} />` : html`<span class="side-menu-mark-letter" aria-hidden="true">${words.slice(0, 1).toUpperCase()}</span>`;
  const badge = typeof count === 'number' && count > 0 ? html`<span class="poster-count poster-count--waiting side-menu-mark-count" aria-hidden="true">${count}</span>` : null;
  const name = typeof count === 'number' && count > 0 ? `${words} (${count})` : words;
  const inner = html`${shown}${badge}`;
  return html`<${Tooltip} text=${words}>
    ${href
      ? html`<a class=${`${cls} side-menu-item--mark`} href=${href} aria-label=${name}>${inner}</a>`
      : html`<button type="button" class=${`${cls} side-menu-item--mark`} aria-label=${name}
          aria-current=${active ? 'page' : undefined} onClick=${onClick}>${inner}</button>`}
  <//>`;
}

/**
 * The menu itself (added for appcat): a nav that holds the parts. `index`: the page's own index, the
 * app catalogue's rail (see the file's description); `label` names it for a screen reader.
 * @param {{ label?: string, index?: boolean, children?: any }} props
 */
export function SideMenu({ label, index, children }) {
  return html`<nav class=${`side-menu${index ? ' side-menu--index' : ''}`} aria-label=${label}>${children}</nav>`;
}

/**
 * The menu's own name beside its mark in a framed square (added for appcat: the catalogue's 📚 and
 * "My Apps"). Hidden on a phone in the index.
 * @param {{ mark?: any, children?: any }} props
 */
export function SideMenuTitle({ mark, children }) {
  if (useContext(SideMenuWidth).marks) return null;
  return html`<div class="side-menu-title">${mark ? html`<span class="side-menu-title-mark" aria-hidden="true">${mark}</span>` : null}<span class="side-menu-title-words">${children}</span></div>`;
}

/**
 * The way back to the home, an anchor that lines up with the items under it. `count` (a number
 * above 0) is how many things wait for the person there, as the coral count; `countTitle` says so
 * to a pointer and a screen reader.
 * In the column of marks it is the house mark (`mark` names another).
 * @param {{ href: string, count?: number|null, countTitle?: string, mark?: string, children?: any }} props
 */
export function SideMenuHome({ href, count, countTitle, mark = 'home', children }) {
  if (useContext(SideMenuWidth).marks) {
    return html`<${MarkRow} cls="side-menu-item side-menu-home" mark=${mark} href=${href}
      words=${wordsOf(children).replace(/^←\s*/, '')} count=${count} />`;
  }
  return html`
    <a class="side-menu-item side-menu-home" href=${href}>
      <span class="side-menu-label">${children}</span>
      ${typeof count === 'number' && count > 0 ? html`<span class="poster-count poster-count--waiting" title=${countTitle} aria-label=${countTitle}>${count}</span>` : null}
    </a>`;
}

/** The pin: a drawn mark, so a theme's colours reach it. */
const PIN = html`<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">
  <path d="M9.6 1.6 14.4 6.4 12.6 7 10.2 9.4 10.4 12.6 3.4 5.6 6.6 5.8 9 3.4Z" />
  <path d="M6.9 9.1 2.2 13.8" /></svg>`;

/**
 * One item. `count` shows a coral count when it is a number above 0; `pin` ({ on, title, onToggle })
 * adds the pin that keeps the item under Pinned.
 * `tally` (added for appcat): the count is only how many, said whatever it is (0 too; '' says
 * nothing yet) in small grey typewriter letters, in the open row's colour while the item is open. `small`: a
 * row of a long list (a tag), smaller and grey. `tab`: the item switches the page's view (role tab,
 * aria-selected = active).
 * `mark` (added 2026-11-30): the MenuMark the row shows while the menu is a column of marks; a
 * row without one shows its first letter there. The pin is not drawn in that column.
 * @param {{ active?: boolean, onClick: () => void, count?: number|string|null, tally?: boolean, small?: boolean, tab?: boolean,
 *   pin?: { on: boolean, title: string, onToggle: () => void }, mark?: string, children?: any }} props
 */
export function SideMenuItem({ active, onClick, count, tally, small, tab, pin, mark, children }) {
  const cls = `side-menu-item${active ? ' side-menu-item--active' : ''}${small ? ' side-menu-item--small' : ''}`;
  if (useContext(SideMenuWidth).marks) {
    return html`<${MarkRow} cls=${cls} mark=${mark} words=${wordsOf(children)} active=${active}
      count=${tally ? null : count} onClick=${onClick} />`;
  }
  return html`
    <button type=${tab || tally || small ? 'button' : undefined} class=${cls} onClick=${onClick}
      role=${tab ? 'tab' : undefined} aria-selected=${tab ? String(!!active) : undefined}
      aria-current=${!tab && active ? (tally ? 'true' : 'page') : undefined}>
      <span class="side-menu-label">${children}</span>
      ${tally
        ? (count !== null && count !== undefined ? html`<span class="side-menu-tally">${count}</span>` : null)
        : (typeof count === 'number' && count > 0 ? html`<span class="poster-count poster-count--waiting">${count}</span>` : null)}
      ${/* The pin is a mouse shortcut inside the row's button, out of the tab order as before. It
            has no role of its own: a control inside a control is announced as neither (axe
            nested-interactive, WCAG 4.1.2). */''}
      ${pin ? html`<span class=${`side-menu-pin${pin.on ? ' side-menu-pin--on' : ''}`}
        aria-hidden="true" title=${pin.title}
        onClick=${(e) => { e.stopPropagation(); pin.onToggle(); }}>${PIN}</span>` : null}
    </button>`;
}

/**
 * A group of items. With `onToggle` its title is a button that folds the group; without it the
 * title is a plain word (Pinned).
 * A group with no title draws none (added for appcat: the view switch at the top of the index);
 * `role` and `label` say what the group is to a screen reader (role="tablist" for a view switch).
 * `framed` (with `onToggle`): the group's name is a framed row of the menu with how many pages it holds
 * (`tally`) at its end, for a menu whose other rows stand outside the groups. In the column of marks
 * it is its own `mark`, and a press opens its marks under it. `id` names the title for a link to it.
 * @param {{ title?: any, collapsed?: boolean, onToggle?: () => void, role?: string, label?: string,
 *   framed?: boolean, tally?: number, mark?: string, id?: string, children?: any }} props
 */
export function SideMenuGroup({ title, collapsed, onToggle, role, label, framed, tally, mark, id, children }) {
  const titled = title !== undefined && title !== null && title !== '';
  const { marks } = useContext(SideMenuWidth);
  if (framed && onToggle) {
    return html`
      <div class=${`side-menu-group ${marks ? 'side-menu-group--marks' : 'side-menu-group--framed'}`}>
        ${marks ? html`<${MarkRow} cls="side-menu-item" mark=${mark} words=${String(title)} onClick=${onToggle} />` : html`
          <button type="button" id=${id} class="side-menu-group-framed" aria-expanded=${String(!collapsed)} onClick=${onToggle}>
            <span class="side-menu-label">${title}</span>
            ${typeof tally === 'number' ? html`<span class="side-menu-tally">${tally}</span>` : null}
            <span class=${`side-menu-chevron ${collapsed ? '' : 'side-menu-chevron--open'}`} aria-hidden="true"><${Chevron} small down /></span>
          </button>`}
        ${!collapsed && children}
      </div>`;
  }
  // In the column of marks a group is a rule over its marks, and a folded group shows them too: a
  // fold there would hide pages the narrow menu is meant to keep one press away.
  if (marks) {
    return html`<div class="side-menu-group side-menu-group--marks" role=${role} aria-label=${label || (typeof title === 'string' ? title : undefined)}>${children}</div>`;
  }
  return html`
    <div class="side-menu-group" role=${role} aria-label=${label}>
      ${onToggle ? html`
        <button class="side-menu-group-title side-menu-group-toggle" onClick=${onToggle}>
          <span class=${`side-menu-chevron ${collapsed ? '' : 'side-menu-chevron--open'}`} aria-hidden="true"><${Chevron} small down /></span> ${title}
        </button>` : titled ? html`<div class="side-menu-group-title">${title}</div>` : null}
      ${!collapsed && children}
    </div>`;
}

/**
 * A second word inside a group (added for appcat parity): the rows after it belong to the same
 * group and, on a phone, to the same sideways strip (the old catalogue's "Something missing" in the
 * state group). It looks as the group's own title and hides where the titles hide.
 * @param {{ children?: any }} props
 */
export function SideMenuLabel({ children }) {
  if (useContext(SideMenuWidth).marks) return null;
  return html`<div class="side-menu-group-title">${children}</div>`;
}

/** The toggle between the basic menu and every tool, an underlined mono action; in the column of
 *  marks, the three dots. */
export function SideMenuMore({ onClick, children }) {
  if (useContext(SideMenuWidth).marks) {
    return html`<${MarkRow} cls="side-menu-item side-menu-more" mark="more" words=${wordsOf(children)} onClick=${onClick} />`;
  }
  return html`
    <button class="side-menu-item side-menu-more" onClick=${onClick}>
      <span class="side-menu-label">${children}</span>
    </button>`;
}

export default SideMenuItem;
