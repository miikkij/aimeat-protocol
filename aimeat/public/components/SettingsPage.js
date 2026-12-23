/**
 * @file public/components/SettingsPage.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A whole Settings & Controls page (component plan C9, page parts): the crumb, the head
 *   (PageHead), the figure strip, and under them the page's sections beside the contents rail
 *   (Rail), which on a narrow screen is one closed row over the sections. Every Settings tab wrote this frame by hand
 *   (<div class="og og-<page>">, a crumb() and a pageLinks() helper per page, og-mast, og-grid,
 *   og-main, og-rail); a page now passes data and its sections, and never a class. The look is the
 *   library's page kit: css/components/tab-page.css, page-head.css, crumb-trail.css (the og-*
 *   names, shared with the admin) and css/components/settings-page.css (the two layouts below).
 *
 *   Three layouts, chosen by what the page passes:
 *   - With a rail (`sections`, `pages`, `back` or `rail`): the sections in the page column, the
 *     rail beside it. `rail` may be a list of rails, stacked in the side column (Memory's key
 *     space stands its own rail over the page's). `side` puts a thing of the page's own in the
 *     rail's place (an organism workspace's tree).
 *   - Without one: the head in its own block, then the page's content under it (the classic
 *     Settings pages: Security, Services, Nodes, Fleet, Usage, Work, Chat sessions, ...).
 *   - `page`: a page inside a page (a record, a board, a person): the smaller head, and a rule
 *     over the page column.
 *
 *   The data:
 *   - name: the page's short name as its sheet knows it ('skills' gives the root .og-skills, which
 *     css/views/skills-poster.css keys its rules on). It goes when the page's sheet goes.
 *   - crumb: the steps (see Crumb.js).
 *   - label, title, sub, marks, desc, actions: the head (see PageHead.js). A `desc` that holds a link
 *     (not a plain string) gives `descText`, its words as text, for the page start's explain prompt.
 *   - strip: the figure strip under the head (a slot: the FigureStrip component).
 *   - sections: the page's sections for the rail, [{ id, num, label, count, open }]; railTitle
 *     names that group and the rail; back ({ label, onClick }) stands first in it; railItems are
 *     more items of that group after the sections (a mode of the page, an act; see Rail.js).
 *   - pages: the links to the sibling pages under pagesLabel, [{ tab, label } | { href, label,
 *     newTab } | { onClick, label }] (see Rail.js for every field).
 *   - rail: the whole rail as data ({ title, groups }) when the short form above does not say it,
 *     or a list of them.
 *   - aside: what stands in the side column over the rails (a record's own settings: its
 *     visibility, its tags, the shares that cover it); the column then stacks as with two rails.
 *   - asKey: the title is a memory key (see PageHead.js).
 *   - after: what the page draws after its frame inside it (its confirm dialog, a dialog, a file
 *     field).
 *   - help: a term whose question mark stands after the title words (see PageHead.js).
 *   - start: what stands under the head, before the figure strip (a slot: the PageStart component,
 *     what the page is for, what to do first and what happens next).
 *   - desk: a page whose work area takes the screen (the messenger): the crumb, then one row of the
 *     title with its figures, the actions and the start (pass PageStart `inline`); no rail.
 * @structure SettingsPage(props) · settingsRail(props) · railFold(rails)
 * @usage html`<${SettingsPage} name="skills" crumb=${[t('nav.profile'), t('profile.landing.menuBuildShare'), t('skills.tabLabel')]}
 *          title=${t('skills.tabLabel')} sub=${x('titleSub')} marks=${marks} desc=${x('desc')} actions=${actions}
 *          strip=${strip} railTitle=${x('railTitle')} sections=${sections} pagesLabel=${x('pages')} pages=${pages}
 *          after=${html`<${ctx.ConfirmUI} />`}>…the sections…<//>`
 * @version-history
 *   v1.9.1 — 2026-12-23 — A rail that lists only the related pages is named after them; its bar on a phone had no name.
 *   v1.9.0 — 2026-12-05 — `descText`: the words of a description that holds a link, for the page
 *     start's explain prompt (the Packages page's link to Get apps). Additive: nothing else changes.
 *   v1.8.0 — 2026-11-27 — `desk`: the head of a page whose work area takes the screen is one row. The
 *     messenger's head and closed start took 262 px of a 767 px window, and an open conversation
 *     showed 156 px of messages.
 *   v1.7.0 — 2026-11-26 — The figures stand before the page's start on every page; `stripFirst`, which
 *     asked for that order on one page, is gone. 27 pages showed their guide box above their figures.
 *   v1.6.0 — 2026-11-24 — `stripFirst`: the figures stand over the page's start, for a page whose first
 *     line is its state (the AI page). Without it the order is as before; additive.
 *   v1.5.2 — 2026-11-22 — railFold takes the closed row's count from the first rail's `count` when
 *     it has one (the App Catalog app detail, whose sections stand in several groups); additive.
 *   v1.5.1 — 2026-11-14 — railFold is exported: the home and the Settings & Controls overview draw
 *     the same closed row for their contents rail (components/ContentsRail.js).
 *   v1.5.0 — 2026-11-09 — On a narrow screen the rails are one closed row after the strip and before
 *     the sections (railFold), not the last thing on the page; Jouni's choice "Suljettuna". A wide
 *     screen is unchanged, and a page with `side` (an organism workspace's tree) keeps its place.
 *   v1.4.0 — 2026-11-09 — The `start` slot gets PageInfo ({ title, desc, help }), so PageStart's
 *     "Explain this page to me" carries the page's own title, description and concept.
 *   v1.3.0 — 2026-10-03 — `help` passed to PageHead (the title's question mark) and the `start` slot
 *     under the head (PageStart; guidance for normal people, part B); additive.
 *   v1.2.0 — 2026-09-26 — `edit` passed to PageHead: the rename field in the title's place (a
 *     calibration's page; additive, G4).
 *   v1.1.0 — 2026-09-26 — `aside` (settings over the rails in the side column) and `asKey` (a key as
 *     the title), for Memory's record page (additive, G3).
 *   v1.0.0 — 2026-09-26 — Initial: the Settings page frame as one component (component plan C9).
 */
import { h } from 'preact';
import htm from 'htm';
import { Crumb } from '/components/Crumb.js';
import { PageHead } from '/components/PageHead.js';
import { Rail, railSection } from '/components/Rail.js';
import { PageInfo } from '/components/PageStart.js';

const html = htm.bind(h);
const cx = (...parts) => parts.filter(Boolean).join(' ');

/**
 * The rail a page's short form says: its sections (with the way back first), then its sibling
 * pages. Null when the page has neither.
 */
export function settingsRail({ railTitle, sections, back, pages, pagesLabel, railItems }) {
  const own = [back ? { back: true, key: 'back', ...back } : null, ...(sections || []).map(railSection), ...(railItems || [])].filter(Boolean);
  const groups = [];
  if (own.length) groups.push({ label: railTitle, items: own });
  // A sibling page is marked → on both sides, whichever way it opens (a tab, a link, a route).
  if (pages && pages.length) groups.push({ label: pagesLabel, items: pages.filter(Boolean).map((p) => ({ mark: '→', count: '→', ...p })) });
  return groups.length ? { title: railTitle || pagesLabel, groups } : null;
}

/**
 * The rails as one closed row over the sections, for a narrow screen (css/components/tab-page.css
 * shows it under 1100px and hides the rails in the side column there). On a phone the side column
 * stands under the whole page, so its contents were the last thing on it (Jouni, 2026-11-09:
 * "eikö tuon menun pitäisi näkyä aika ylhäällä"). A link in it closes it.
 */
export function railFold(rails) {
  const first = rails[0];
  // A rail whose sections stand in several groups (the App Catalog app detail) passes its own count.
  const count = first.count ?? (first.groups?.[0]?.items || []).filter((it) => it && !it.back).length;
  // Closed in the capture phase, before the link's own handler scrolls: closed after it, the fold's
  // height left the page and the section stood that much above the screen.
  const close = (e) => { if (e.target.closest('button, a')) e.currentTarget.open = false; };
  // The row already says the first group's name; inside, that group starts without it.
  const shown = rails.map((r, i) => (i === 0 && r.groups?.[0]?.label === r.title ? { ...r, groups: [{ ...r.groups[0], label: '' }, ...r.groups.slice(1)] } : r));
  return html`
    <details class="og-rail-fold" onClickCapture=${close}>
      <summary class="og-rail-fold-head"><span class="og-rail-label">${first.title}</span>${count ? html`<em>${count}</em>` : null}</summary>
      ${shown.map((r, i) => html`<${Rail} key=${i} ...${r} />`)}
    </details>`;
}

export function SettingsPage(props) {
  const { name, page, crumb, label, title, sub, marks, desc, descText, actions, strip, rail, side, aside, after, asKey, help, start, desk, children } = props;
  // desk: a page whose work area takes the screen (the messenger). The head is one row (the title
  // with its figures, the actions, the start's word), so the work area under it gets the window.
  if (desk) {
    return html`
      <div class=${cx('og', name && `og-${name}`, page && 'og-page')}>
        <div class="settings-page-head settings-page-head--desk">
          ${crumb ? html`<${Crumb} steps=${crumb} />` : null}
          <${PageHead} title=${title} sub=${sub} marks=${marks} desc=${desc} actions=${actions} page=${page} help=${help} />
          ${start ? html`<${PageInfo.Provider} value=${{ title, desc: descText ?? desc, help }}>${start}<//>` : null}
        </div>
        ${strip}
        ${children}
        ${after}
      </div>`;
  }
  const rails = (Array.isArray(rail) ? rail : [rail || settingsRail(props)]).filter(Boolean);
  const head = html`
    ${crumb ? html`<${Crumb} steps=${crumb} />` : null}
    <${PageHead} label=${label} title=${title} sub=${sub} marks=${marks} desc=${desc} actions=${actions} page=${page} asKey=${asKey} edit=${props.edit} help=${help} />`;
  const column = side || (rails.length > 1 || aside
    ? html`<div class="settings-page-side">${aside}${rails.map((r, i) => html`<${Rail} key=${i} ...${r} />`)}</div>`
    : rails.length ? html`<${Rail} ...${rails[0]} />` : null);
  return html`
    <div class=${cx('og', name && `og-${name}`, page && 'og-page')}>
      ${column ? head : html`<div class="settings-page-head">${head}</div>`}
      ${/* The figures stand before the page's start on every page: a page says where things stand
            first, and how to begin after that. */''}
      ${strip}
      ${start ? html`<${PageInfo.Provider} value=${{ title, desc: descText ?? desc, help }}>${start}<//>` : null}
      ${!side && rails.length ? railFold(rails) : null}
      ${column ? html`
        <div class="og-grid">
          <div class=${cx('og-main', page && 'poster-row--thing')}>${children}</div>
          ${column}
        </div>` : children}
      ${after}
    </div>`;
}

export default SettingsPage;
