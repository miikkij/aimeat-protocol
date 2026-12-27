/**
 * @file public/views/appcat/start.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The first page of the app catalogue in the new view: the person says what they need and
 *   gets a ready app first. In this order: the question with its search field, the six groups and All,
 *   the person's own apps while nothing is searched, the apps that fit, and under them the way to ask
 *   one's own AI to make an app, with the person's sentence in the prompt.
 *
 *   The list is the one the catalogue has already loaded (store.js reads every page of GET /v1/apps),
 *   so the search covers every app the person may see and asks the server for nothing. What fits, in
 *   which order, and which apps look like trials: app-search.js. Which group an app stands in:
 *   app-needs.js. The current list pages are unchanged and one press away.
 *
 *   The sentence and the group stand in the address (?for=, ?need=), so a link opens a search and Back
 *   from an app returns to it.
 * @structure StartView({ cat, onOwn }) · START_PARAMS
 * @usage html`<${StartView} cat=${cat} onOwn=${() => chooseView('library')} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new Apps view; Jouni, 2026-12-26).
 */
import { h } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import htm from 'htm';
import { Action, Actions, Loud } from '/components/Action.js';
import { Card, CardGrid } from '/components/Card.js';
import { EmptyState } from '/components/EmptyState.js';
import { Space, Stack } from '/components/Layout.js';
import { More, SearchLine } from '/components/List.js';
import { Note } from '/components/Note.js';
import { PageHead } from '/components/PageHead.js';
import { PageSection } from '/components/PageSection.js';
import { Tabs } from '/components/Tabs.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { x, xn } from '/views/appcat/i18n.js';
import { appIcon, appName } from '/views/appcat/model.js';
import { appRef, openDetail, openedOn, reloadCatalog } from '/views/appcat/store.js';
import { openDialog } from '/views/appcat/dialogs/host.js';
import { SEARCH_ID } from '/views/appcat/tools.js';
import { AppCard } from './app-card.js';
import { NEEDS, inNeed } from './app-needs.js';
import { searchApps } from './app-search.js';

const html = htm.bind(h);

/** The parameters of this page's own state in the address. */
export const START_PARAMS = ['for', 'need'];
/** How many results stand on the page before the person asks for more. */
const PAGE = 12;
/** How many of the person's own apps stand in the row. */
const OWN_SHOWN = 6;
const RESULTS_ID = 'appcat-start-results';

const param = (name) => (new URLSearchParams(location.search).get(name) || '').trim();

/** Keep the sentence and the group in the address; an empty one is left out. */
function writeStart(q, need) {
  const url = new URL(location.href);
  for (const [name, value] of [['for', q.trim()], ['need', need === 'all' ? '' : need]]) {
    if (value) url.searchParams.set(name, value); else url.searchParams.delete(name);
  }
  if (url.href !== location.href) history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

/** The person's own apps in one row: the ones used last first, then the newest. A press opens the app's own page. */
function OwnRow({ rows }) {
  if (!rows.length) return null;
  const shown = [...rows].sort((a, b) => (openedOn(b) || '').localeCompare(openedOn(a) || '')
    || String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, OWN_SHOWN);
  return html`<${PageSection} list spaced title=${x('view.library')} count=${'· ' + rows.length}>
    <${CardGrid} cols="strip">
      ${shown.map((sa) => html`<${Card} key=${appRef(sa)} tone="framed" name=${appIcon(sa) + ' ' + appName(sa)}
        openLabel=${appName(sa)} onOpen=${() => openDetail(sa)} />`)}
    <//>
  <//>`;
}

/**
 * @param {{ cat: any, onOwn: () => void }} props `cat`: the catalogue's state (store.js); `onOwn` opens
 *   the person's own list with its gaps, order and filters
 */
export function StartView({ cat, onOwn }) {
  const [q, setQ] = useState(() => param('for'));
  const [need, setNeed] = useState(() => (NEEDS.includes(param('need')) ? param('need') : 'all'));
  const [shown, setShown] = useState(PAGE);

  useEffect(() => { setShown(PAGE); }, [q, need]);
  // Written when the typing rests: a browser limits how often the address may change.
  useEffect(() => { const tm = setTimeout(() => writeStart(q, need), 300); return () => clearTimeout(tm); }, [q, need]);
  useEffect(() => onLiveUpdate(['apps'], () => reloadCatalog()), []);

  const found = useMemo(() => searchApps(q, cat.all), [q, cat.all]);
  const rows = useMemo(() => (need === 'all' ? found : found.filter((sa) => inNeed(sa, need))), [found, need]);
  const written = !!q.trim();

  const make = () => openDialog('generate', { mode: 'new', skipReady: true, description: q.trim() });
  // The other groups still have what was searched: "Show all" keeps the sentence. Otherwise it clears both.
  const elsewhere = written && need !== 'all' && found.length > 0;
  const showAll = () => { setNeed('all'); if (!elsewhere) setQ(''); };
  // The results follow the typing, so the button and Enter take the reader to them.
  const toResults = () => { document.getElementById(RESULTS_ID)?.focus(); };

  const list = !cat.loaded ? html`<${Note} kind="loading">${x('common.loading')}<//>`
    : cat.error && !cat.all.length ? html`<${EmptyState} start text=${x('focus.listFailed')}
        action=${html`<${Action} onClick=${() => reloadCatalog()}>${x('focus.retry')}<//>`} />`
    : rows.length ? html`
        <${Note} kind="meta">${xn('mast.count', rows.length)}<//>
        <${CardGrid} cols="one">${rows.slice(0, shown).map((sa) => html`<${AppCard} key=${appRef(sa)} sa=${sa} need=${q} />`)}<//>
        ${rows.length > shown ? html`<${More} label=${x('focus.more')} onMore=${() => setShown(shown + PAGE)} />` : null}`
    : html`<${EmptyState} start
        text=${elsewhere ? xn('focus.emptyInGroup', found.length) : written ? x('focus.emptySearch', { need: q.trim() }) : x('focus.emptyGroup')}
        action=${html`<${Actions}>
          <${Loud} control onClick=${make}>${x('focus.askAi')}<//>
          <${Action} control onClick=${showAll}>${x('focus.showAll')}<//>
        <//>`} />`;

  return html`
    <${PageHead} title=${x('focus.title')}
      actions=${cat.own.length ? html`<${Action} control onClick=${onOwn}>${x('focus.ownList', { n: cat.own.length })}<//>` : null} />
    <${SearchLine} text id=${SEARCH_ID} value=${q} label=${x('focus.title')} placeholder=${x('focus.searchPh')}
      onInput=${(e) => setQ(e.currentTarget.value)} onEnter=${toResults}>
      <${Loud} control onClick=${toResults}>${x('focus.search')}<//>
    <//>
    <${Tabs} tone="filter" label=${x('focus.groups')} value=${need} onSelect=${setNeed}
      items=${NEEDS.map((value) => ({ value, label: x('focus.need.' + value) }))} />
    ${!written && need === 'all' ? html`<${OwnRow} rows=${cat.own} />` : null}
    <${Space} above="large">
      <${Stack} gap="medium" id=${RESULTS_ID} focusLabel=${x('focus.results')}>${list}<//>
    <//>
    ${rows.length ? html`<${Space} above="large"><p>${x('focus.noneFits')} <${Action} tone="inline" onClick=${make}>${x('focus.askAi')}<//></p><//>` : null}`;
}

export default StartView;
