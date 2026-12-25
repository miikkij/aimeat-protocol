/**
 * @file public/views/appcat/stats/view.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalogue's view "Statistics" (?view=stats, signed-in only): the use of all the
 *   person's apps together, and up to four of them beside the whole in every part of the page. The bar
 *   at the top holds what changes everything under it (the period, opens or people, the chosen apps);
 *   the sections read one object, `s`, so the map, the curves, the table and the shares never show
 *   different periods or colours. The same numbers answer the owner's AI (aimeat_app_manage, action
 *   "visitors" without a filename), and the head says how to ask for them. Writes no class.
 * @structure StatsView({ signedIn }) · AskBox · Analysis · Figures · DataCentreLine · downloadCsv
 * @usage html`<${StatsView} signedIn=${!!cat.me} />`
 * @version-history
 *   v1.1.0 — 2026-12-25 — Events, the trend, sources and campaigns, search engines and the analysis prompt.
 *   v1.0.0 — 2026-12-24 — Initial (wish-tilastosivu-sovelluskatalogiin).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { PageHead } from '/components/PageHead.js';
import { CompareBar } from '/components/CompareBar.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { SeriesLine } from '/components/SeriesDot.js';
import { Tabs } from '/components/Tabs.js';
import { Select } from '/components/Select.js';
import { Action } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { List, Row, Name, Doors } from '/components/List.js';
import { Note } from '/components/Note.js';
import { EmptyState } from '/components/EmptyState.js';
import { calendar, num, percent } from '/js/format.js';
import { downloadBlob, toCsvBlob } from '/js/utils.js';
import { x, lang } from '/views/appcat/i18n.js';
import { PromptCard } from '/components/PromptCard.js';
import { buildAnalysisPrompt } from '/views/appcat/stats/analysis.prompt.js';
import { EventsSection } from '/views/appcat/stats/events.js';
import { TrendsSection } from '/views/appcat/stats/trends.js';
import { SearchSection, SourcesSection } from '/views/appcat/stats/sources.js';
import { COMPARED_MAX, PERIODS, SEARCH_STATES, chosen, csvTable, dataCentreTowns, peopleOf, toggle } from '/views/appcat/stats/model.js';
import { useDetails, useStatistics } from '/views/appcat/stats/data.js';
import { WhereSection } from '/views/appcat/stats/where.js';
import { CurvesSection } from '/views/appcat/stats/curves.js';
import { AppsSection, QuietSection } from '/views/appcat/stats/table.js';
import { SharesSections } from '/views/appcat/stats/shares.js';
import { NoticesSection } from '/views/appcat/stats/notices.js';

const html = htm.bind(h);
const LEVELS = ['opens', 'kind', 'country', 'region', 'city'];
const TOWNS_SHOWN = 5;

/** The analysis the person's own AI makes of these numbers: one prompt, for the period and the apps on the page. */
function Analysis({ s }) {
  const prompt = buildAnalysisPrompt({ url: window.location.origin, days: s.days, apps: s.picked, eventsKey: s.report.events.key });
  return html`<${Note}>${x('stats.analysis.lead')}<//>
    <${PromptCard} loud label=${x('stats.analysis.label')} prompt=${prompt} />`;
}

/** The analysis, and single questions the person's own AI answers from the same numbers, each copied with a press. */
function AskBox({ s }) {
  // The chosen apps first, then the most opened ones.
  const names = [...new Set([...s.picked, ...s.report.apps].map((a) => a.name))].slice(0, 2);
  const asks = [
    x('stats.ask.grew'),
    names.length > 1 ? x('stats.ask.compare', { a: names[0], b: names[1], n: s.days }) : null,
    names.length ? x('stats.ask.where', { a: names[0] }) : null,
  ].filter(Boolean);
  return html`<${Box} name=${x('stats.ask.title')}>
    <${Analysis} s=${s} />
    <${Note} kind="hint">${x('stats.ask.lead')}<//>
    <${List} cols="name-doors" keepCols>
      ${asks.map((q) => html`<${Row} key=${q}><${Name}>${q}<//><${Doors}><${Action} small copy=${q}>${x('stats.ask.copy')}<//><//><//>`)}
    <//>
  <//>`;
}

/** The five figures of the whole, each with the chosen apps' own number under it. */
function Figures({ s }) {
  const { report, picked, withDc } = s;
  const t = report.totals;
  const part = (n, whole) => `${num(n)} (${percent(whole ? (n / whole) * 100 : 0, { maximumFractionDigits: 1 })})`;
  const lines = (of) => (picked.length ? picked.map((a) => html`<${SeriesLine} key=${a.app} slot=${a.slot} ring>${of(a) ?? x('stats.notMeasured')}<//>`) : undefined);
  const people = peopleOf(t, withDc);
  const measured = (n) => (t.measured_apps ? num(n) : '–');
  return html`<${FigureStrip} items=${[
    { key: 'opens', n: num(t.opens), label: x('stats.figure.opens'), sub: lines((a) => part(a.opens.total, t.opens)) },
    { key: 'people', n: measured(people), label: x('stats.figure.people'), sub: lines((a) => (a.visitors ? part(peopleOf(a.visitors, withDc), people) : null)) },
    { key: 'ai', n: measured(t.ai), label: x('stats.figure.ai'), sub: lines((a) => (a.visitors ? part(a.visitors.ai, t.ai) : null)) },
    { key: 'bots', n: measured(t.bots), label: x('stats.figure.bots'), sub: lines((a) => (a.visitors ? part(a.visitors.bots, t.bots) : null)) },
    { key: 'countries', n: measured(t.countries), label: x('stats.figure.countries'), sub: lines((a) => (a.visitors && a.measurement.geo !== 'off' ? num(a.visitors.countries) : null)) },
  ]} />`;
}

/** What was taken out of the people as likely programs, from which towns, and the way to put it back. */
function DataCentreLine({ s, onWithDc }) {
  const n = s.report.totals.data_centre;
  if (!n) return null;
  const towns = dataCentreTowns(s.report);
  const names = towns.slice(0, TOWNS_SHOWN).map((c) => `${c.city} ${num(c.count)}`).join(', ');
  const words = s.withDc ? x('stats.dc.inside', { n: num(n) }) : x('stats.dc.apart', { n: num(n) });
  return html`<${Note} kind="hint">${words} ${x(towns.length > TOWNS_SHOWN ? 'stats.dc.townsMore' : 'stats.dc.towns', { towns: names })} ${' '}
    <${Action} tone="inline" onClick=${() => onWithDc(!s.withDc)}>${x(s.withDc ? 'stats.dc.takeOut' : 'stats.dc.putIn')}<//><//>`;
}

function downloadCsv(s) {
  const { heads, rows } = csvTable(s.report, s.withDc, {
    app: x('stats.apps.app'), file: x('stats.csv.file'), level: x('stats.apps.level'), opens: x('stats.apps.opens'), signedIn: x('visitors.signedIn'),
    anonymous: x('visitors.anonymous'), people: x('visitors.humans'), dc: x('stats.who.dc'), ai: x('visitors.ai'), bots: x('visitors.bots'),
    countries: x('stats.figure.countries'), last7: x('stats.csv.last7'), prev7: x('stats.csv.prev7'),
    last28: x('stats.trend.last'), prev28: x('stats.trend.prev'), search: x('stats.search.title'),
    states: Object.fromEntries(SEARCH_STATES.map((k) => [k, x('stats.search.state.' + k)])),
    levels: Object.fromEntries(LEVELS.map((l) => [l, x('stats.level.' + l)])),
  });
  downloadBlob(toCsvBlob(heads, rows), `${x('stats.csv.name')}-${s.report.from}-${s.report.to}.csv`);
}

/** @param {{ signedIn: boolean }} props */
export function StatsView({ signedIn }) {
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState('opens');
  const [withDc, setWithDc] = useState(false);
  const [sel, setSel] = useState({});
  const [ask, setAsk] = useState(false);
  const { report, failed, loading, stamp, behaviour, channels, reload, days: read } = useStatistics(signedIn, days);
  const picked = report ? chosen(report, sel) : [];
  const details = useDetails(picked.map((a) => a.app), read, stamp);
  const locale = lang();
  const dayWords = report ? report.day_list.map((d) => calendar(d, { day: 'numeric', month: 'numeric' })) : [];

  const onPick = (app) => { if (app) setSel((cur) => toggle(cur, app)); };
  const s = { report, picked, sel, details, days: read, metric, withDc, dayWords, behaviour, channels, onPick, reload };
  const ready = !!report && report.totals.apps > 0;
  const head = html`<${PageHead} low label=${x('header.title')} title=${x('stats.title')} help="concept.appStatistics" desc=${x('stats.lead')}
    actions=${ready ? html`<${Action} expanded=${ask} onClick=${() => setAsk(!ask)}>${x('stats.ask.open')}<//>
      <${Action} onClick=${() => downloadCsv(s)}>${x('stats.csv.get')}<//>` : null} />`;

  if (!report) {
    if (failed) return html`${head}<${EmptyState} start title=${x('stats.failed')} action=${html`<${Action} onClick=${reload}>${x('stats.again')}<//>`} />`;
    return html`${head}<${EmptyState} start loading title=${x('stats.loading')} />`;
  }
  if (!ready) return html`${head}<${EmptyState} start title=${x('stats.emptyTitle')} text=${x('stats.emptyText')} />`;

  const free = report.apps.filter((a) => !(a.app in sel)).sort((a, b) => a.name.localeCompare(b.name, locale));
  const choices = html`
    <${Tabs} tone="filter" label=${x('stats.pick.period')} value=${days} onSelect=${setDays} items=${PERIODS.map((n) => ({ value: n, label: x('stats.pick.days', { n }) }))} />
    <${Tabs} tone="filter" label=${x('stats.pick.metric')} value=${metric} onSelect=${setMetric} items=${[
      { value: 'opens', label: x('stats.metric.opens') }, { value: 'people', label: x('stats.metric.people'), disabled: !report.totals.measured_apps }]} />`;
  return html`${head}
    ${ask ? html`<${AskBox} s=${s} />` : null}
    <${CompareBar} label=${x('stats.pick.label')} choices=${choices} whole=${x('stats.all')} onRemove=${onPick}
      chosen=${picked.map((a) => ({ key: a.app, slot: a.slot, name: a.name }))} removeLabel=${(name) => x('stats.pick.removeApp', { app: name })}>
      ${picked.length < COMPARED_MAX
        ? html`<${Select} fit ariaLabel=${x('stats.pick.addLabel')} placeholder=${x('stats.pick.add')} value="" onChange=${(v, e) => { onPick(v); e.currentTarget.value = ''; }}
            options=${free.map((a) => ({ value: a.app, label: a.name }))} />`
        : html`<${Note} kind="hint" size="note">${x('stats.pick.max', { n: COMPARED_MAX })}<//>`}
      ${picked.length ? html`<${Action} small onClick=${() => setSel({})}>${x('stats.pick.clear')}<//>` : null}
    <//>
    <${Figures} s=${s} />
    <${Note} kind="hint">${calendar(report.from, { day: 'numeric', month: 'numeric' })}–${calendar(report.to)}. ${x('stats.range', { n: report.totals.measured_apps })}${loading ? ` ${x('visitors.loading')}` : ''}<//>
    ${failed ? html`<${Note} kind="message" error>${x('stats.failedKept')}<//>` : null}
    <${DataCentreLine} s=${s} onWithDc=${setWithDc} />
    <${WhereSection} s=${s} />
    <${CurvesSection} s=${s} />
    <${EventsSection} s=${s} />
    <${TrendsSection} s=${s} />
    <${AppsSection} s=${s} />
    ${report.quiet.total ? html`<${QuietSection} report=${report} />` : null}
    <${SharesSections} s=${s} />
    <${SourcesSection} s=${s} />
    <${SearchSection} s=${s} />
    <${NoticesSection} s=${s} />`;
}

export default StatsView;
