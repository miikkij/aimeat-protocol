/**
 * @file public/views/appcat/stats/sources.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two Statistics sections. "Where people came to the apps from": the ways and the named
 *   sources and campaigns, for all apps and the chosen ones, counted since the day the page names.
 *   "In search engines": how many apps a search engine may show, why it may not show the rest, and the
 *   most opened apps that are not there. Whether an engine does show an app is not known here, and the
 *   section says so. Writes no class.
 * @structure SourcesSection({ s }) · SearchSection({ s })
 * @usage html`<${SourcesSection} s=${s} /><${SearchSection} s=${s} />` (s: the page's readings, view.js)
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { PageSection } from '/components/PageSection.js';
import { CountBars } from '/components/CountBars.js';
import { Readings } from '/components/Readings.js';
import { SeriesName } from '/components/SeriesDot.js';
import { List, Row, Name, Num, Doors, More } from '/components/List.js';
import { Columns, Space } from '/components/Layout.js';
import { Action } from '/components/Action.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { calendar, num } from '/js/format.js';
import { x } from '/views/appcat/i18n.js';
import { opener } from '/views/appcat/stats/table.js';
import { namedRows, searchRows, sourceRows, thinPages, unfound } from '/views/appcat/stats/model.js';
import { sourceName } from '/views/appcat/stats/names.js';

const html = htm.bind(h);
const NAMED_SHOWN = 8;
const FEW = 5;

const partsOf = (parts) => parts.map((p) => ({ slot: p.slot, n: p.n, title: `${p.name}: ${num(p.n)}` }));

/** "LinkedIn · spring-launch", or the campaign alone when the link names no source. */
function labelWords(l) {
  const source = l.source === 'other' ? x('stats.from.other') : sourceName(l.source);
  const campaign = l.campaign ? x('stats.events.campaignIs', { name: l.campaign === 'other' ? x('stats.from.other') : l.campaign }) : '';
  return [source, campaign].filter(Boolean).join(' · ');
}

export function SourcesSection({ s }) {
  const [all, setAll] = useState(false);
  const { report, picked } = s;
  const { since, counting } = report.sources;
  const ways = sourceRows(report, picked);
  const named = namedRows(report, picked);
  const scope = picked.length ? picked.map((a) => a.name).join(', ') : x('stats.all');
  return html`<${PageSection} num="10" title=${x('stats.from.title')}>
    <${Note} kind="lead">${since ? x('stats.from.lead', { day: calendar(since) }) : x('stats.from.notYet')}<//>
    ${counting ? null : html`<${Note} kind="hint">${x('stats.from.off')}<//>`}
    ${since ? html`<${Columns}>
      <${Space} below="medium"><${Label} block>${x('stats.from.ways')}<//>
        ${ways.length ? html`<${CountBars} under rows=${ways.map((r) => ({ key: r.key, name: x('stats.ways.' + r.key), count: r.count, parts: partsOf(r.parts) }))} />`
          : html`<${Note} kind="quiet">${x('visitors.noneYet')}<//>`}<//>
      <div><${Label} block>${x('stats.from.named', { apps: scope })}<//>
        ${named.length ? html`<${CountBars} under bars="sun" rows=${named.slice(0, all ? undefined : NAMED_SHOWN).map((l) => ({
            key: `${l.source}|${l.campaign}`, name: labelWords(l), count: l.people, parts: picked.length > 1 ? partsOf(l.parts) : [] }))} />
          ${named.length > NAMED_SHOWN ? html`<${More} label=${all ? x('stats.apps.fewer') : x('stats.apps.rest', { n: named.length - NAMED_SHOWN })} onMore=${() => setAll(!all)} />` : null}`
          : html`<${Note} kind="quiet">${x('stats.from.noNamed')}<//>`}</div>
    <//>` : null}
    <${Note} kind="hint" size="note">${x('stats.from.how')}<br />${x('stats.from.howExample')}<//>
    <${Note} kind="hint" size="note">${x('stats.from.direct')}<//>
  <//>`;
}

/** What keeps the page of an app that is on out of the list given to search engines. */
const missingWords = (search) => search.missing.map((m) => x('stats.search.missing.' + m)).join(' ');

/** A short list of apps, each with the way to its own page, where the owner changes it. */
function Apps({ title, why, apps }) {
  const [all, setAll] = useState(false);
  if (!apps.length) return null;
  return html`<${Space} below="medium"><${Label} block>${title}<//>
    <${Space} below="small"><${Note} kind="hint" size="note">${why}<//><//>
    <${List} cols="name-n-n" keepCols keepHead head=${[x('stats.apps.app'), { label: x('stats.apps.opens'), num: true }, '']}>
      ${apps.slice(0, all ? undefined : FEW).map((a) => html`<${Row} key=${a.app}>
        <${Name} meta=${missingWords(a.search)}>${a.name}<//><${Num}>${num(a.opens.total)}<//>
        <${Doors}>${opener(a.app) ? html`<${Action} small ariaLabel=${x('stats.notice.openApp', { app: a.name })} onClick=${opener(a.app)}>${x('stats.events.open')}<//>` : null}<//>
      <//>`)}
    <//>
    ${apps.length > FEW ? html`<${More} label=${all ? x('stats.apps.fewer') : x('stats.apps.rest', { n: apps.length - FEW })} onMore=${() => setAll(!all)} />` : null}
  <//>`;
}

export function SearchSection({ s }) {
  const { report, picked } = s;
  const { channels, since } = report.sources;
  const rows = searchRows(report);
  return html`<${PageSection} num="11" title=${x('stats.search.title')}>
    <${Note} kind="lead">${x('stats.search.lead')}<//>
    ${report.search.node_on ? null : html`<${Note} kind="message" error>${x('stats.search.nodeOff')}<//>`}
    ${picked.length ? html`<${Space} below="medium"><${Readings} rows=${picked.map((a, i) => ({
      key: a.app, name: html`<${SeriesName} slot=${a.slot}>${a.name}<//>`, last: i === picked.length - 1, beside: true,
      why: `${x('stats.search.state.' + a.search.state)}. ${a.search.missing.length ? missingWords(a.search) : x('stats.search.why.' + a.search.state)}`,
      end: opener(a.app) ? html`<${Action} small ariaLabel=${x('stats.notice.openApp', { app: a.name })} onClick=${opener(a.app)}>${x('stats.search.open')}<//>` : null }))} /><//>` : null}
    <${CountBars} under rows=${rows.map((r) => ({ key: r.key, name: x('stats.search.state.' + r.key), title: x('stats.search.why.' + r.key), count: r.count }))} />
    ${since ? html`<${Space} above="medium"><${Note}>${x('stats.search.came', { day: calendar(since), search: num(channels.search), ai: num(channels.ai) })}<//><//>` : null}
    <${Space} above="medium"><${Columns}>
      <${Apps} title=${x('stats.search.unfound')} why=${x('stats.search.unfoundWhy')} apps=${unfound(report)} />
      <${Apps} title=${x('stats.search.thin')} why=${x('stats.search.thinWhy')} apps=${thinPages(report)} />
    <//><//>
    <${Note} kind="hint" size="note">${x('stats.search.note')}<//>
  <//>`;
}
