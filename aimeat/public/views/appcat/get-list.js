/**
 * @file public/views/appcat/get-list.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Get apps (?view=get): what the package repository this AIMEAT's settings name offers
 *   everyone, as a card per app or package: its first picture (or, without one, its app's sign and
 *   its name large), its name, its whole summary, its price and where the reader stands with it, and
 *   the foot under the cards, as the Apps page's other views end. Pressing a card opens the entry's
 *   own page (get-page.js). With every category on and no search, the cards stand under a heading
 *   per category, the largest first; a chosen category or a search shows one list. The entry page, which
 *   has its own address. The category filters and the search are kept. A visitor is asked to sign in
 *   first, and the address brings them back here. Data only: PageHead, Filters, SearchLine, CardGrid,
 *   Card, Note and Action draw it; no class here (aimeat-apps catalogue/sovelluskatalogi-suunnitelma.md,
 *   B3, after Jouni's review of 4.12.2026).
 * @structure GetAppsView({ get, signedIn, loaded, entry, onOpen })
 * @usage html`<${GetAppsView} get=${get} signedIn=${!!cat.me} entry=${entry} onOpen=${openEntry} />`
 * @version-history
 *   2026-12-04 -- A private package the repository serves this AIMEAT says where it comes from (Bought, Distributed to this AIMEAT) in place of a price.
 *   v1.0.0 — 2026-12-04 — Initial: the cards and the page of each entry, in place of the list rows on
 *     the Packages page of Settings & Controls.
 */
import { h } from 'preact';
import htm from 'htm';
import { PageHead } from '/components/PageHead.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { CardGrid, Card } from '/components/Card.js';
import { Filters, Filter, SearchLine } from '/components/List.js';
import { signInAddress } from '/js/sign-in-return.js';
import { x, categoryWord } from '/views/profile/packages/frame.js';
import { InkFoot } from '/components/InkFoot.js';
import { SubHeading } from '/components/SubHeading.js';
import { nameOf, summaryOf, categoryOf, pictureOf, offerShort, stateWord, signOf, hostOf } from '/views/appcat/get-state.js';
import { GetAppPage } from '/views/appcat/get-page.js';

const html = htm.bind(h);
// The refusals GET /v1/package-catalogue names, each with its own words; any other is refusalMessage's.
const REFUSALS = ['NO_REPOSITORY', 'REPOSITORY_UNREACHABLE', 'REPOSITORY_NO_CATALOGUE', 'REPOSITORY_KEY_MISMATCH'];
const matches = (q, ...fields) => !q || fields.some((f) => String(f || '').toLowerCase().includes(q));


/** The view: the visitor's sign-in, the refusal, the cards, or one entry's page. */
export function GetAppsView({ get, signedIn, loaded, entry, onOpen }) {
  // Until the page knows who is here, it says it is reading, not "sign in" to a person who is signed in.
  if (!loaded) return html`<${PageHead} page title=${x('cat.view')} desc=${x('cat.loading')} />`;
  if (!signedIn) {
    return html`
      <${PageHead} page title=${x('cat.view')} desc=${x('cat.signInLead')}
        actions=${html`<${Action} href=${signInAddress(location.pathname + location.search)}>${x('cat.signIn')}<//>`} />`;
  }
  const r = get.read;
  const entries = r?.entries ?? null;
  const host = r?.repository?.url ? hostOf(r.repository.url) : '';
  // An entry's own page stands over the cards, which stay under it for the way back.
  const page = entry
    ? html`<${GetAppPage} get=${get} e=${entries?.find((it) => it.group_id === entry) || null} loading=${!r}
        refusal=${r && !entries ? r : null} entries=${entries || []} entry=${entry} host=${host} onOpen=${onOpen} />`
    : null;
  // Refresh asks the repository again instead of the copy this server keeps for five minutes.
  const refresh = r && r.code !== 'NO_REPOSITORY'
    ? html`<${Action} small soft disabled=${get.busy === 'refresh'} onClick=${() => get.refresh()}>${get.busy === 'refresh' ? x('cat.refreshing') : x('cat.refresh')}<//>`
    : null;
  return html`
    <${PageHead} page title=${x('cat.view')} line=${entries ? x('cat.count', { n: entries.length, host }) : ''}
      desc=${x('cat.lead')} actions=${refresh} />
    ${!r ? html`<${Note} kind="quiet">${x('cat.loading')}<//>`
      : !entries ? html`<${Note} kind="quiet">${REFUSALS.includes(r.code) ? x('cat.err.' + r.code) : r.message}<//>`
      : cards(get, entries, host, onOpen)}
    ${page}`;
}

function cards(get, entries, host, onOpen) {
  if (!entries.length) return html`<${Note} kind="quiet">${x('cat.empty', { host })}<//>`;
  const q = (get.query || '').trim().toLowerCase();
  const cats = [...new Set(entries.map(categoryOf).filter(Boolean))];
  let rows = entries;
  if (get.category) rows = rows.filter((e) => categoryOf(e) === get.category);
  if (q) rows = rows.filter((e) => matches(q, nameOf(e), summaryOf(e), e.description, e.name, categoryWord(categoryOf(e))));
  return html`
    ${cats.length > 1 ? html`
      <${Filters}>
        <${Filter} key="all" on=${!get.category} count=${entries.length} onClick=${() => get.setCategory('')}>${x('facetAll')}<//>
        ${cats.map((c) => html`<${Filter} key=${'c:' + c} on=${get.category === c} count=${entries.filter((e) => categoryOf(e) === c).length} onClick=${() => get.setCategory(c)}>${categoryWord(c)}<//>`)}
      <//>` : null}
    <${SearchLine} value=${get.query || ''} placeholder=${x('cat.search')} label=${x('cat.search')} onInput=${(ev) => get.setQuery(ev.target.value)} />
    ${!rows.length ? html`<${Note} kind="quiet">${x('noMatch')}<//>`
      // Everything shown at once stands under a heading per category, the largest first, because a
      // person reads the first screen and does not press the filters (Jouni's review, 4.12.2026). A
      // chosen category or a search is one list, with each card naming its category.
      : !get.category && !q && cats.length > 1 ? groupsOf(rows).map(([c, list]) => html`
          <${SubHeading} key=${'h:' + c} rule level=${2}>${categoryWord(c)} · ${list.length}<//>
          <${CardGrid} key=${'g:' + c} cols="three">${list.map((e) => card(e, onOpen, false))}<//>`)
      : html`<${CardGrid} cols="three">${rows.map((e) => card(e, onOpen, true))}<//>`}
    <${InkFoot} brand="AIMEAT"><p>${x('cat.foot', { host })}</p><//>`;
}

/** The entries by category, the category with the most entries first; one without a category is "other". */
function groupsOf(rows) {
  const by = new Map();
  for (const e of rows) {
    const c = categoryOf(e) || 'other';
    if (!by.has(c)) by.set(c, []);
    by.get(c).push(e);
  }
  return [...by.entries()].sort((a, b) => b[1].length - a[1].length || categoryWord(a[0]).localeCompare(categoryWord(b[0])));
}

/** One entry's card; `kicker` names its category where no heading over the cards does. */
function card(e, onOpen, kicker) {
  return html`
    <${Card} key=${e.group_id} tone="framed" onOpen=${() => onOpen(e.group_id)} openLabel=${x('cat.openPage', { name: nameOf(e) })}
      picture=${{ src: (e.catalog?.screenshots ?? []).length ? pictureOf(e, 0) : '', alt: '', glyph: signOf(e), title: nameOf(e) }}
      kicker=${kicker ? categoryWord(categoryOf(e)) : undefined} name=${nameOf(e)} text=${summaryOf(e)}
      meta=${`${offerShort(e)} · ${stateWord(e)}`} />`;
}
