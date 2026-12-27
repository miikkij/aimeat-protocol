/**
 * @file public/views/home/away-results.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "While you were away" in the new view: what finished and what happened since the last
 *   visit, on every node. A row says what happened, quotes the first sentence of the result when the
 *   work left one (GET /v1/home/feed?results=1, services/home/feed-results.ts), and has one button to
 *   it: Read for a result, Look for a thing that was made, Open for the rest.
 *
 *   The sources are the ones of the current card (away.js): the home feed and the unread
 *   notifications, and the last visit this browser remembers. A notification about something a feed
 *   row already tells is left out. When nothing is new since the last visit, or this browser remembers
 *   none, the newest rows stand under "Latest activity": the results stay in sight until newer ones come.
 * @structure AwayResults({ navigate }) · internal: rowsOf, doorWord
 * @usage html`<${AwayResults} navigate=${navigate} />` (the home.feed block, views/surface/blocks-home.js)
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view, first batch).
 */
import { h } from 'preact';
import { useMemo } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { ago } from '/js/format.js';
import { useShared } from '/js/shared-read.js';
import { FoldFacts } from '/views/home/home-fold.js';
import { Band, BandNote } from '/components/Band.js';
import { List, Row, Name, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';
import { titleOf } from '/js/services/notifications.js';
import { kindCategory, shownLine, isBookkeeping } from './feed.js';
import { noteVisit, notifHref, NOT_NEWS } from './away.js';
import { useAgentNames } from './agent-names.js';

/** Rows about the account and this page themselves: the person did them here and they lead nowhere else. */
const OWN_STEPS = new Set(['account_created', 'home_initialized']);
/** A glance: the rest is one press away in the history. */
const ROWS = 5;
const HISTORY = '/v1/home?history=1';

function doorWord(row) {
  if (row.result) return t('homeFocus.read');
  return row.category === 'made' ? t('homeFocus.look') : t('homeFocus.open');
}

/** The rows of both sources, newest first; `after` in ms, 0 for no limit. */
function rowsOf(feed, notes, after, shownName) {
  const told = feed
    .filter((it) => Date.parse(it.at) > after && !NOT_NEWS.has(it.kind) && !OWN_STEPS.has(it.kind) && !isBookkeeping(it))
    .map((it) => ({ at: it.at, category: kindCategory(it.kind), href: it.link, text: shownLine(it, shownName), result: it.data?.result || '' }))
    .filter((r) => r.text);
  const links = new Set(told.map((r) => r.href).filter(Boolean));
  const said = notes
    .filter((n) => Date.parse(n.createdAt) > after && titleOf(n) && !links.has(n.link))
    .map((n) => ({ at: n.createdAt, category: 'system', href: notifHref(n), text: titleOf(n), result: '' }));
  return [...told, ...said].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** @param {{ navigate?: (path: string) => void }} props */
export function AwayResults({ navigate }) {
  const since = useMemo(() => noteVisit(), []);
  const { data: feed } = useShared('home-feed-results', '/v1/home/feed?results=1', ['home'], (d) => d?.items ?? []);
  const { data: notes } = useShared('notifications-unread', '/v1/notifications?unread=1&limit=50',
    ['notifications'], (d) => d?.notifications ?? []);
  const shownName = useAgentNames(true);
  if (!feed || !notes) return null;

  const fresh = since ? rowsOf(feed, notes, Date.parse(since) || 0, shownName) : [];
  const rows = fresh.length ? fresh : rowsOf(feed, notes, 0, shownName);
  if (!rows.length) return null;

  const follow = (href) => (e) => {
    if (!navigate || !href || !href.startsWith('/v1/') || href.includes('#')) return;
    e.preventDefault();
    navigate(href);
  };
  const drawn = Math.min(rows.length, ROWS);
  const said = tn('home.fold.sum.events', drawn);
  return html`
    <${FoldFacts} summary=${said} times=${rows.map((r) => r.at)} />
    <${Band} title=${fresh.length ? t('homeFocus.awayTitle') : t('homeFocus.latestTitle')}>
      <${List} cols="name-doors">
        ${rows.slice(0, ROWS).map((r, i) => html`
          <${Row} key=${r.at + i}>
            <${Name} href=${r.href} onFollow=${follow(r.href)} desc=${r.result ? `"${r.result}"` : ''} meta=${ago(r.at, { horizonDays: Infinity })}>${r.text}<//>
            <${Doors}>${r.href && html`<${Action} control href=${r.href} onClick=${follow(r.href)}>${doorWord(r)}<//>`}<//>
          <//>`)}
      <//>
      <${BandNote}><${Action} tone="link" href=${HISTORY} onClick=${follow(HISTORY)}>${t('homeFocus.allActivity')}<//><//>
    <//>`;
}

export default AwayResults;
