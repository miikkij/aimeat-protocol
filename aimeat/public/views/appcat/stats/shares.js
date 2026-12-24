/**
 * @file public/views/appcat/stats/shares.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Four Statistics sections side by side: who came (people, AIs, other bots), on which
 *   device, which AIs by name, and by which way people came. The first two draw the whole and each
 *   chosen app as one full-width bar; the AIs are the chosen apps' when some are chosen; the ways are
 *   counted for the account and not per app, and the section says so. Writes no class.
 * @structure SharesSections({ s })
 * @usage html`<${SharesSections} s=${s} />` (s: the page's readings, view.js)
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-tilastosivu-sovelluskatalogiin).
 */
import { h } from 'preact';
import htm from 'htm';
import { PageSection } from '/components/PageSection.js';
import { SplitBars } from '/components/SplitBars.js';
import { CountBars } from '/components/CountBars.js';
import { Note } from '/components/Note.js';
import { Columns } from '/components/Layout.js';
import { num } from '/js/format.js';
import { x } from '/views/appcat/i18n.js';
import { BEHAVIOUR_DAYS } from '/views/appcat/stats/data.js';
import { aiRows, channelRows, deviceRows, kindsOf } from '/views/appcat/stats/model.js';

const html = htm.bind(h);
const AIS_SHOWN = 7;
/** The names the AIs' makers use; an AI not here keeps the name the node counts it by. */
const AI_NAMES = {
  chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', copilot: 'Copilot', perplexity: 'Perplexity', 'meta-ai': 'Meta AI',
  mistral: 'Mistral', bytedance: 'ByteDance', amazon: 'Amazon', 'apple-ai': 'Apple', commoncrawl: 'Common Crawl', duckassist: 'DuckAssist',
  you: 'You.com', cohere: 'Cohere', ai2: 'Ai2', diffbot: 'Diffbot', firecrawl: 'Firecrawl', timpi: 'Timpi',
};

/** One bar for the whole and one for each chosen app. */
const bars = (s, whole, of) => [
  { key: 'all', slot: 0, name: x('stats.all'), values: whole },
  ...s.picked.map((a) => ({ key: a.app, slot: a.slot, name: a.name, values: of(a) })),
];

function Who({ s }) {
  const { report, withDc } = s;
  const apart = !withDc && report.totals.data_centre > 0;
  const parts = [
    { key: 'people', label: x('visitors.humans'), tone: 'ink' },
    ...(apart ? [{ key: 'dc', label: x('stats.who.dc'), tone: 'soft' }] : []),
    { key: 'ai', label: x('visitors.ai'), tone: 'sun' }, { key: 'bots', label: x('visitors.bots'), tone: 'grey' },
  ];
  return html`<${PageSection} num="4" title=${x('stats.who.title')}>
    <${Note} kind="lead">${x('stats.who.lead')}<//>
    <${SplitBars} parts=${parts} missing=${x('stats.who.none')}
      rows=${bars(s, report.totals.measured_apps ? kindsOf(report.totals, withDc) : null, (a) => kindsOf(a.visitors, withDc))} />
  <//>`;
}

function Devices({ s }) {
  const { behaviour } = s;
  const rows = deviceRows(behaviour);
  let body;
  if (behaviour === null) body = html`<${Note} kind="loading">${x('visitors.loading')}<//>`;
  else if (behaviour === false) body = html`<${Note} kind="quiet">${x('stats.partFailed')}<//>`;
  else body = html`<${SplitBars} missing=${x('stats.device.none')} rows=${bars(s, rows.whole, rows.of)}
    parts=${[{ key: 'phone', label: x('stats.device.phone'), tone: 'ink' }, { key: 'tablet', label: x('stats.device.tablet'), tone: 'sun' }, { key: 'desktop', label: x('stats.device.desktop'), tone: 'grey' }]} />`;
  return html`<${PageSection} num="5" title=${x('stats.device.title')}>
    <${Note} kind="lead">${x('stats.device.lead', { n: BEHAVIOUR_DAYS })}<//>
    ${body}
  <//>`;
}

function Ais({ s }) {
  const rows = aiRows(s.report, s.picked, s.details);
  const scope = s.picked.length ? s.picked.map((a) => a.name).join(', ') : x('stats.ais.whole');
  return html`<${PageSection} num="6" title=${x('stats.ais.title')}>
    <${Note} kind="lead">${scope}. ${x('stats.ais.lead')}<//>
    ${rows.length ? html`<${CountBars} under bars="sun" rows=${rows.slice(0, AIS_SHOWN).map((r) => ({
      key: r.name, name: AI_NAMES[r.name] || r.name, count: r.asked + r.crawled,
      figures: x('stats.ais.figures', { asked: num(r.asked), crawled: num(r.crawled) }),
    }))} />` : html`<${Note} kind="quiet">${x('stats.ais.none')}<//>`}
  <//>`;
}

function Ways({ s }) {
  const rows = channelRows(s.channels);
  let body;
  if (s.channels === null) body = html`<${Note} kind="loading">${x('visitors.loading')}<//>`;
  else if (s.channels === false) body = html`<${Note} kind="quiet">${x('stats.partFailed')}<//>`;
  else if (!rows.some((r) => r.count > 0)) body = html`<${Note} kind="quiet">${x('visitors.noneYet')}<//>`;
  else body = html`<${CountBars} under rows=${rows.map((r) => ({ key: r.key, name: x('stats.ways.' + r.key), count: r.count }))} />`;
  return html`<${PageSection} num="7" title=${x('stats.ways.title')}>
    <${Note} kind="lead">${x('stats.ways.lead', { n: s.days })}<//>
    ${body}
  <//>`;
}

export function SharesSections({ s }) {
  // Two and two: four in one grid stand three and one on a wide page.
  return html`<${Columns}><${Who} s=${s} /><${Devices} s=${s} /><//>
    <${Columns}><${Ais} s=${s} /><${Ways} s=${s} /><//>`;
}
