/**
 * @file public/views/appcat/stats/table.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Statistics section "Apps": every app that was opened, one row each, with how
 *   exactly its visitors are counted, its curve, its numbers, its change and the button that takes it
 *   into the comparison. Filtered, ordered and searched here; the first rows are drawn and the rest on
 *   request, because an account may have hundreds. Under it the apps nobody opened in 30 days, in a
 *   list of their own. An app's name opens the app's own page. Writes no class.
 * @structure AppsSection({ s }) · QuietSection({ report })
 * @usage html`<${AppsSection} s=${s} />` (s: the page's readings, view.js)
 * @version-history
 *   v1.1.0 — 2026-12-25 — The sections have their new numbers.
 *   v1.0.0 — 2026-12-24 — Initial (wish-tilastosivu-sovelluskatalogiin).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Cell, Num, Doors, SearchLine, More } from '/components/List.js';
import { Tabs } from '/components/Tabs.js';
import { Note } from '/components/Note.js';
import { Label, Mark } from '/components/Mark.js';
import { Tinted } from '/components/Figure.js';
import { Action } from '/components/Action.js';
import { SeriesDot } from '/components/SeriesDot.js';
import { Spark } from '/components/Spark.js';
import { Row as Line } from '/components/Layout.js';
import { calendar, num, percent } from '/js/format.js';
import { x, xn } from '/views/appcat/i18n.js';
import { findApp, openDetail } from '/views/appcat/store.js';
import { COMPARED_MAX, changeOf, levelOf, peopleOf, seriesOf, tableRows } from '/views/appcat/stats/model.js';

const html = htm.bind(h);
const SHOWN = 20;
/** Under this many apps a search line is one control too many. */
const FIND_FROM = 12;

/** The app's own page over this one, when the catalogue lists the app. */
export const opener = (ref) => {
  const slash = String(ref || '').indexOf('/');
  const app = slash > 0 ? findApp(ref.slice(0, slash), ref.slice(slash + 1)) : null;
  return app ? () => openDetail(app) : undefined;
};

/** The change in words: "new", "+12 %" in green, "−8 %" in red, or a dash when there is nothing to compare with. */
function changeWords(app) {
  const c = changeOf(app);
  if (c.fresh) return x('stats.apps.isNew');
  if (c.pct === undefined) return '–';
  const said = percent(Math.abs(c.pct), { maximumFractionDigits: 0 });
  return html`<${Tinted} strong tone=${c.pct >= 0 ? 'fine' : 'danger'}>${c.pct >= 0 ? '+' : '−'}${said}<//>`;
}

function AppRow({ a, s }) {
  const slot = s.sel[a.app];
  const on = slot !== undefined;
  const level = levelOf(a);
  const v = a.visitors;
  const full = !on && s.picked.length >= COMPARED_MAX;
  const count = (n) => (n === null || n === undefined ? '–' : num(n));
  return html`<${Row} selected=${on}>
    <${Name} before=${html`<${SeriesDot} slot=${slot || 0} hollow=${!on} />`} onOpen=${opener(a.app)}>${a.name}<//>
    <${Cell}><${Mark} tone=${level === 'opens' ? undefined : 'ink'}>${x('stats.level.' + level)}<//><//>
    <${Cell}><${Spark} values=${seriesOf(a, s.metric, s.withDc) || a.opens.series} slot=${slot || 0} /><//>
    <${Num} strong>${num(a.opens.total)}<//>
    <${Num}>${percent(s.report.totals.opens ? (a.opens.total / s.report.totals.opens) * 100 : 0, { maximumFractionDigits: 1 })}<//>
    <${Num}>${count(peopleOf(v, s.withDc))}<//>
    <${Num}>${count(v?.ai)}<//>
    <${Num}>${count(v?.bots)}<//>
    <${Num} strong>${changeWords(a)}<//>
    <${Doors}><${Action} small pressed=${on} disabled=${full} title=${full ? x('stats.pick.max', { n: COMPARED_MAX }) : undefined}
      ariaLabel=${x(on ? 'stats.pick.removeApp' : 'stats.pick.compareApp', { app: a.name })}
      onClick=${() => s.onPick(a.app)}>${x(on ? 'stats.pick.remove' : 'stats.pick.compare')}<//><//>
  <//>`;
}

export function AppsSection({ s }) {
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('opens');
  const [find, setFind] = useState('');
  const [all, setAll] = useState(false);
  const apps = s.report.apps;
  const on = apps.filter((a) => a.measurement.on).length;
  const rows = tableRows(apps, { filter, sort, find, withDc: s.withDc });
  const shown = all ? rows : rows.slice(0, SHOWN);
  const head = [
    x('stats.apps.app'), x('stats.apps.level'), x('stats.apps.curve'),
    ...['opens', 'share', 'people', 'ai', 'bots', 'change'].map((k) => ({ label: x('stats.apps.' + k), num: true })), { label: x('stats.apps.comparison'), num: true },
  ];
  return html`<${PageSection} num="5" title=${x('stats.apps.title')}>
    <${Note} kind="lead">${x('stats.apps.lead')}<//>
    <${Line} wrap gap="medium" align="center" below="small">
      <${Tabs} tone="filter" label=${x('stats.apps.show')} value=${filter} onSelect=${setFilter} items=${[
        { value: 'all', label: x('stats.apps.all'), count: apps.length }, { value: 'on', label: x('stats.apps.measured'), count: on },
        { value: 'off', label: x('stats.level.opens'), count: apps.length - on }]} />
      <${Line} wrap><${Label}>${x('stats.apps.order')}<//>
        <${Tabs} tone="filter" label=${x('stats.apps.order')} value=${sort} onSelect=${setSort} items=${[
          { value: 'opens', label: x('stats.apps.opens') }, { value: 'people', label: x('stats.apps.people') }, { value: 'change', label: x('stats.apps.change') }]} /><//>
    <//>
    ${apps.length >= FIND_FROM ? html`<${SearchLine} value=${find} onInput=${(e) => setFind(e.target.value)} onClear=${() => setFind('')}
      clearLabel=${x('stats.apps.clearFind')} placeholder=${x('stats.apps.find')} />` : null}
    <${List} cols="name-mark-spark-n6-doors" keepCols head=${head} empty=${x('stats.apps.none')}>
      ${shown.map((a) => html`<${AppRow} key=${a.app} a=${a} s=${s} />`)}
    <//>
    ${rows.length > SHOWN ? html`<${More} label=${all ? x('stats.apps.fewer') : x('stats.apps.rest', { n: rows.length - SHOWN })} onMore=${() => setAll(!all)} />` : null}
  <//>`;
}

export function QuietSection({ report }) {
  const [shown, setShown] = useState(10);
  const { apps, total } = report.quiet;
  return html`<${PageSection} num="5.1" title=${x('stats.quiet.title')} count=${total}>
    <${Note} kind="lead">${x('stats.quiet.lead')}<//>
    <${List} cols="name-n-when" keepCols head=${[x('stats.apps.app'), { label: x('stats.apps.opens'), num: true }, x('stats.quiet.published')]} empty=${x('stats.quiet.none')}>
      ${apps.slice(0, shown).map((a) => html`<${Row} key=${a.app}>
        <${Name} onOpen=${opener(a.app)}>${a.name}<//>
        <${Num}>${num(a.lifetime)}<//>
        <${Cell}>${calendar(a.published)}<//>
      <//>`)}
    <//>
    ${apps.length > shown ? html`<${More} label=${xn('stats.quiet.more', Math.min(50, apps.length - shown))} onMore=${() => setShown(shown + 50)} />` : null}
  <//>`;
}
