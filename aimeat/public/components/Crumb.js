/**
 * @file public/components/Crumb.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The crumb over a page's title (component plan C9, page parts): the mono path from
 *   Settings down to the page you are on, a step you can go back to as a coral link, the page you
 *   are on in ink, a slash between the steps. A page passes the steps as data and never writes a
 *   class. Its look is css/components/crumb-trail.css (.og-crumb, shared with the admin).
 *
 *   A step is one of:
 *   - a string: a plain word (grey). The LAST step, when it is a string, is the page you are on.
 *   - { label, onClick } or { label, href }: a step you can go back to (a coral link).
 *   - { label, here: true }: a page you are on, wherever it stands (Discover, Contacts and
 *     Knowledge mark every step after their own name so).
 *   - { label }: a plain word, also when it is the last step.
 *   Empty steps (null, false, '') are left out, so a page can write `cond && step`.
 *   A plain word that names a place the shell knows (CrumbPlaces: the overview, a menu group, the
 *   page itself) is drawn as the link to that place, unless it is the page you are on.
 * @structure Crumb({ steps }) · CrumbPlaces
 * @usage html`<${Crumb} steps=${[t('nav.profile'), t('profile.landing.menuBuildShare'), t('skills.tabLabel')]} />`
 *        html`<${Crumb} steps=${[t('nav.profile'), { label: t('contacts.title'), onClick: back }, { label: name, here: true }]} />`
 * @version-history
 *   v1.2.0 — 2026-12-26 — A place may answer its own `word` for a step, or `hide` it: in the new view the
 *     menu's groups have other names, and a page in sight has no group.
 *   v1.1.0— 2026-12-05 — CrumbPlaces: every earlier word of the path is a link to its place (the
 *     overview, the menu group, the page at its start), named once by the shell and not by each page.
 *     A person with a company open could not go back to the list by pressing "Companies" in the path.
 *   v1.0.0 — 2026-09-26 — Initial: the crumb every Settings page wrote by hand (crumb() in each
 *     views/profile/<page>/frame.js), as data (component plan C9).
 */
import { h, createContext } from 'preact';
import { useContext } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

const present = (s) => s !== null && s !== undefined && s !== false && s !== '';

/**
 * The places the shell knows by their names (added 2026-12-05). A page writes its path as plain
 * words ("Settings & Controls", its menu group, its own name), and the shell that draws the menu
 * knows where each of those words leads: the overview, the group in the menu, the page at its start.
 * The shell provides `(word, index) => ({ href?, onClick?, title? }) | null`; a plain word the shell
 * knows, and that is not the page you are on, is drawn as the link to its place. A step a page wrote
 * as a link of its own is left as it is. Without a shell around it the crumb draws plain words.
 */
export const CrumbPlaces = createContext(null);

/** One step. `last` makes a bare string the page you are on. */
function Step({ step, last, at }) {
  const placeOf = useContext(CrumbPlaces);
  if (typeof step === 'string' || typeof step === 'number') {
    if (last) return html`<span class="og-crumb-here">${step}</span>`;
    const place = typeof placeOf === 'function' ? placeOf(String(step), at) : null;
    if (place?.href) return html`<a class="og-crumb-link" href=${place.href} title=${place.title} onClick=${place.onClick}>${place.word || step}</a>`;
    if (place?.onClick) return html`<button type="button" class="og-crumb-link" title=${place.title} onClick=${place.onClick}>${place.word || step}</button>`;
    return html`<span>${step}</span>`;
  }
  const { label, onClick, href, here, title } = step;
  if (href) return html`<a class="og-crumb-link" href=${href} title=${title} onClick=${onClick}>${label}</a>`;
  if (onClick) return html`<button type="button" class="og-crumb-link" title=${title} onClick=${onClick}>${label}</button>`;
  if (here) return html`<span class="og-crumb-here" title=${title}>${label}</span>`;
  return html`<span title=${title}>${label}</span>`;
}

/** @param {{ steps: Array<string|number|{ label: any, onClick?: Function, href?: string, here?: boolean, title?: string }> }} props */
export function Crumb({ steps }) {
  const placeOf = useContext(CrumbPlaces);
  const given = (steps || []).filter(present);
  // A step the shell answers `hide` for is a menu group the person's menu does not have.
  const list = given.filter((step, i) => !(i > 0 && i < given.length - 1 && typeof step === 'string'
    && typeof placeOf === 'function' && placeOf(step, i)?.hide));
  const lastAt = list.length - 1;
  return html`
    <div class="og-crumb">
      ${list.map((step, i) => [
        i > 0 ? html`<span key=${'s' + i}>/</span>` : null,
        html`<${Step} key=${'c' + i} step=${step} last=${i === lastAt} at=${i} />`,
      ])}
    </div>`;
}

export default Crumb;
