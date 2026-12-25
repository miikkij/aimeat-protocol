/**
 * @file public/views/appcat/stats/trends.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Statistics section "Trend": the last four full weeks against the four before them,
 *   for all apps together, for each chosen app, and for the apps that rose and fell the most. Four
 *   weeks, so every weekday is in both periods as often. The period chosen at the top of the page does
 *   not change it. Writes no class.
 * @structure TrendsSection({ s })
 * @usage html`<${TrendsSection} s=${s} />` (s: the page's readings, view.js)
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Num } from '/components/List.js';
import { Columns, Space } from '/components/Layout.js';
import { Note } from '/components/Note.js';
import { Tinted } from '/components/Figure.js';
import { SeriesDot } from '/components/SeriesDot.js';
import { num, percent } from '/js/format.js';
import { x } from '/views/appcat/i18n.js';
import { opener } from '/views/appcat/stats/table.js';
import { trendPct, trendRows } from '/views/appcat/stats/model.js';

const html = htm.bind(h);
/** The heading row, first the words over the names. Short words: the section's first line names the weeks. */
const heads = (first) => [first, ...['before', 'now'].map((k) => ({ label: x('stats.trend.' + k), num: true })), { label: x('stats.apps.change'), num: true }];

function change(trend) {
  const pct = trendPct(trend);
  if (pct === null) return '–';
  return html`<${Tinted} strong tone=${pct >= 0 ? 'fine' : 'danger'}>${pct >= 0 ? '+' : '−'}${percent(Math.abs(pct), { maximumFractionDigits: 0 })}<//>`;
}

const cells = (t, fresh) => html`<${Num}>${t ? num(t.prev28) : '–'}<//><${Num} strong>${t ? num(t.last28) : '–'}<//>
  <${Num} strong>${fresh ? x('stats.apps.isNew') : change(t)}<//>`;

/** The five that moved the most in one direction. */
function Movers({ title, rows, none }) {
  // The box around it keeps a shorter list at its own height (Columns gives both columns the height of
  // the longer), and keeps the second list clear of the first where they stand under each other.
  return html`<${Space} below="medium"><${List} cols="name-n-n-n" keepCols keepHead head=${heads(title)} empty=${none}>
    ${rows.map((r) => html`<${Row} key=${r.app}><${Name} onOpen=${opener(r.app)}>${r.name}<//>${cells(r)}<//>`)}
  <//><//>`;
}

export function TrendsSection({ s }) {
  const { report, picked } = s;
  const { whole, risers, fallers, days } = report.trends;
  return html`<${PageSection} num="4" title=${x('stats.trend.title')}>
    <${Note} kind="lead">${x('stats.trend.lead', { n: days })}<//>
    <${List} cols="name-n-n-n" keepCols keepHead head=${heads(x('stats.apps.app'))}>
      ${trendRows(report, picked, x('stats.all')).map((r) => html`<${Row} key=${r.key}>
        <${Name} before=${html`<${SeriesDot} slot=${r.slot} />`} onOpen=${r.app ? opener(r.app) : undefined}>${r.name}<//>${cells(r.trend, r.fresh)}<//>`)}
    <//>
    ${whole.prev28 ? null : html`<${Note} kind="hint" size="note">${x('stats.trend.noEarlier')}<//>`}
    <${Space} above="medium"><${Columns}>
      <${Movers} title=${x('stats.trend.risers')} rows=${risers} none=${x('stats.trend.noRisers')} />
      <${Movers} title=${x('stats.trend.fallers')} rows=${fallers} none=${x('stats.trend.noFallers')} />
    <//><//>
    <${Note} kind="hint" size="note">${x('stats.trend.reading')}<//>
  <//>`;
}
