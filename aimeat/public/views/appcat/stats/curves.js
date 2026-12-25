/**
 * @file public/views/appcat/stats/curves.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Statistics section "Use by day": all apps together on the upper chart, the chosen
 *   apps on a lower one with a scale of their own, so a small app is still seen beside the whole. Both
 *   read the same day, and the line over them says that day in words. New apps are marked on the
 *   upper chart, the chosen apps' publishes on the lower, and the events (events.js) at the top of
 *   both. Writes no class.
 * @structure CurvesSection({ s })
 * @usage html`<${CurvesSection} s=${s} />` (s: the page's readings, view.js)
 * @version-history
 *   v1.1.0 — 2026-12-25 — The events' marks.
 *   v1.0.0 — 2026-12-24 — Initial (wish-tilastosivu-sovelluskatalogiin).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { PageSection } from '/components/PageSection.js';
import { CompareLines, DayReadout } from '/components/CompareLines.js';
import { Tabs } from '/components/Tabs.js';
import { Note } from '/components/Note.js';
import { Label } from '/components/Mark.js';
import { Row, Space } from '/components/Layout.js';
import { num, percent } from '/js/format.js';
import { x, xn } from '/views/appcat/i18n.js';
import { placeName } from '/views/appcat/stats/names.js';
import { dayOfPeak, eventDays, eventRows, newByDay, publishMarks, seriesOf, shaped, wholeSeries } from '/views/appcat/stats/model.js';

const html = htm.bind(h);
/** A day with more new apps than this names these and counts the rest. */
const NAMES = 3;

const named = (names) => (names.length > NAMES
  ? x('stats.days.more', { names: names.slice(0, NAMES).join(', '), n: names.length - NAMES }) : names.join(', '));

export function CurvesSection({ s }) {
  const [over, setOver] = useState(null);
  const [scale, setScale] = useState('count');
  const { report, picked, metric, withDc, dayWords } = s;
  const whole = wholeSeries(report, metric, withDc);
  // The day that is read: the one pointed at, else the best one.
  const at = over !== null && over < whole.length ? over : dayOfPeak(whole);
  const curves = picked.map((a) => ({ a, values: seriesOf(a, metric, withDc) })).filter((c) => c.values);
  const hidden = picked.filter((a) => !curves.some((c) => c.a.app === a.app));
  const what = x(metric === 'people' ? 'stats.metric.people' : 'stats.metric.opens');
  const share = (v) => percent(whole[at] ? (v / whole[at]) * 100 : 0, { maximumFractionDigits: 1 });

  const fresh = newByDay(report);
  const marks = publishMarks(report, picked);
  const events = eventDays(eventRows(report, picked));
  const eventWords = (d) => d.events.map((e) => x('stats.days.event', { what: placeName(e.where) || (e.message || '').slice(0, 60) }));
  const eventMarks = events.map((d) => ({ at: d.at, slot: 0, top: true, title: `${dayWords[d.at]}: ${eventWords(d).join(' · ')}` }));
  const notes = [
    ...events.filter((d) => d.at === at).flatMap(eventWords),
    ...fresh.filter((d) => d.at === at).map((d) => x('stats.days.new', { names: named(d.names) })),
    ...marks.filter((m) => m.at === at).map((m) => x('stats.days.published', { app: m.name, v: m.version })),
  ];
  const newApps = fresh.reduce((n, d) => n + d.names.length, 0);
  const say = (i) => `${dayWords[i]}: ${num(whole[i])}`;
  const sayOwn = (i) => `${dayWords[i]}: ${curves.map((c) => `${c.a.name} ${num(c.values[i])}`).join(', ')}`;

  return html`<${PageSection} num="2" title=${x('stats.days.title')}>
    <${Note} kind="lead">${x('stats.days.lead')}<//>
    <${DayReadout} day=${dayWords[at]} notes=${notes}
      items=${[{ key: 'all', slot: 0, name: x('stats.all'), value: num(whole[at]) },
        ...curves.map((c) => ({ key: c.a.app, slot: c.a.slot, name: c.a.name, value: num(c.values[at]), share: share(c.values[at]) }))]} />
    <${Space} below="small"><${Label} block>${x('stats.days.whole', { what })}<//><//>
    <${CompareLines} area lines=${[{ slot: 0, values: whole }]} days=${dayWords} at=${at} onAt=${setOver} say=${say}
      label=${x('stats.days.whole', { what })}
      marks=${[...fresh.map((d) => ({ at: d.at, slot: 0, title: `${dayWords[d.at]}: ${x('stats.days.new', { names: named(d.names) })}` })), ...eventMarks]} />
    ${newApps ? html`<${Note} kind="hint" size="note">${xn('stats.days.newCount', newApps)}<//>` : null}
    ${events.length ? html`<${Note} kind="hint" size="note">${x('stats.days.events')}<//>` : null}
    ${curves.length ? html`<${Space} above="medium">
      <${Row} wrap justify="between" align="center" below="small">
        <${Label}>${x('stats.days.picked', { what })}<//>
        <${Tabs} tone="filter" label=${x('stats.days.scale')} value=${scale} onSelect=${setScale} items=${[
          { value: 'count', label: x('stats.days.count') }, { value: 'share', label: x('stats.days.share') }, { value: 'peak', label: x('stats.days.peak') }]} />
      <//>
      <${CompareLines} lines=${curves.map((c) => ({ slot: c.a.slot, values: shaped(c.values, scale, whole) }))} days=${dayWords}
        top=${scale === 'peak' ? 100 : undefined} unit=${scale === 'count' ? '' : ' %'} at=${at} onAt=${setOver} say=${sayOwn}
        label=${x('stats.days.picked', { what })}
        marks=${[...marks.map((m) => ({ at: m.at, slot: m.slot, title: `${dayWords[m.at]}: ${x('stats.days.published', { app: m.name, v: m.version })}` })), ...eventMarks]} />
      ${marks.length ? html`<${Note} kind="hint" size="note">${x('stats.days.marks')}<//>` : null}
    <//>` : null}
    ${hidden.length ? html`<${Note} kind="hint" size="note">${x('stats.days.noPeople', { apps: hidden.map((a) => a.name).join(', ') })}<//>` : null}
    ${picked.length ? null : html`<${Note} kind="quiet">${x('stats.days.none')}<//>`}
  <//>`;
}
