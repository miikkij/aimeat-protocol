/**
 * @file public/views/appcat/stats/where.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Statistics section "Where people come from": the map shaded by all measured apps
 *   with the chosen apps' towns on it as dots, and the ten countries with the most visits beside it,
 *   each with the chosen apps' own numbers. The country the pointer is on, on the map or in the list,
 *   is the one both point at. Writes no class.
 * @structure WhereSection({ s })
 * @usage html`<${WhereSection} s=${s} />` (s: the page's readings, view.js)
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-tilastosivu-sovelluskatalogiin).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { PageSection } from '/components/PageSection.js';
import { CompareMap } from '/components/CompareMap.js';
import { countryName } from '/components/WorldMap.js';
import { CountBars } from '/components/CountBars.js';
import { Tabs } from '/components/Tabs.js';
import { Note } from '/components/Note.js';
import { Beside } from '/components/Layout.js';
import { num } from '/js/format.js';
import { x, lang } from '/views/appcat/i18n.js';
import { appCountries, countryRows, dotsOf } from '/views/appcat/stats/model.js';

const html = htm.bind(h);
const COUNTRIES_SHOWN = 10;

export function WhereSection({ s }) {
  const [area, setArea] = useState('world');
  const [focus, setFocus] = useState(null);
  const { report, picked, details, withDc } = s;
  const unknown = report.unknown_country;
  const name = (code) => countryName(code, lang(), null, unknown, x('visitors.unknownPlace'));
  const rows = countryRows(report, withDc);
  const known = rows.filter((r) => r.code !== unknown);
  // The third area is the reader's own country on a Finnish page, elsewhere the one with most visits.
  const home = lang() === 'fi' ? 'FI' : (known[0]?.code || 'FI');
  const own = picked.filter((a) => a.visitors).map((a) => ({ a, by: appCountries(details[a.app], withDc) }));
  const noTown = picked.filter((a) => !a.measurement.on || a.measurement.geo !== 'city');
  const focused = rows.find((r) => r.code === focus);
  const words = {
    map: x('visitors.mapLabel'), loading: x('visitors.mapLoading'), failed: x('visitors.mapFailed'),
    few: x('visitors.legendFew'), many: x('visitors.legendMany'), counted: (n) => x('visitors.people', { n: num(n) }),
  };
  const areas = [
    { value: 'world', label: x('visitors.zoomReset') }, { value: 'europe', label: x('stats.where.europe') }, { value: 'home', label: name(home) },
  ];
  const list = html`<${CountBars} under label=${x('stats.where.top')} rows=${rows.slice(0, COUNTRIES_SHOWN).map((r) => ({
    key: r.code, name: name(r.code), count: r.count, on: r.code === focus, onHover: () => setFocus(r.code),
    parts: own.map((o) => ({ slot: o.a.slot, n: o.by.get(r.code) || 0, title: o.a.name })),
  }))} />`;
  let body;
  if (!report.totals.measured_apps) body = html`<${Note} kind="quiet">${x('stats.noneMeasured')}<//>`;
  else if (!rows.length) body = html`<${Note} kind="quiet">${x('visitors.mapEmpty')}<//>`;
  else {
    body = html`<${Beside} wide side=${list}>
      <${CompareMap} area=${area} home=${home} countries=${rows} compared=${picked.length > 0} lang=${lang()} words=${words}
        dots=${dotsOf(picked, details, withDc).map((d) => ({ ...d, title: `${d.name}, ${d.city}: ${num(d.count)}` }))}
        focus=${focus} onFocus=${setFocus}
        read=${focused ? html`${name(focused.code)}: ${words.counted(focused.count)}` : x('stats.where.point')} />
      ${noTown.length ? html`<${Note} kind="hint" size="note">${x('stats.where.noTown', { apps: noTown.map((a) => a.name).join(', ') })}<//>` : null}
      <${Note} kind="hint" size="note">${x('stats.where.note')}<//>
      ${report.measurement.geo_attribution ? html`<${Note} kind="hint" size="note">${report.measurement.geo_attribution}<//>` : null}
    <//>`;
  }
  return html`<${PageSection} num="1" title=${x('stats.where.title')}
    doors=${rows.length ? html`<${Tabs} tone="filter" label=${x('stats.where.area')} value=${area} onSelect=${setArea} items=${areas} />` : null}>
    <${Note} kind="lead">${x('stats.where.lead')}<//>
    ${body}
  <//>`;
}
