/**
 * @file public/views/appcat/stats/notices.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Statistics section "Worth a look": what should be known before a conclusion is drawn
 *   from the numbers. The same day a peak in several apps at once, and the clicks the node's behaviour
 *   reading found: pressed again and again, or pressed with nothing happening. Writes no class.
 * @structure NoticesSection({ s })
 * @usage html`<${NoticesSection} s=${s} />` (s: the page's readings, view.js)
 * @version-history
 *   v1.1.0 — 2026-12-25 — The sections have their new numbers.
 *   v1.0.0 — 2026-12-24 — Initial (wish-tilastosivu-sovelluskatalogiin).
 */
import { h } from 'preact';
import htm from 'htm';
import { PageSection } from '/components/PageSection.js';
import { Readings } from '/components/Readings.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { num } from '/js/format.js';
import { x } from '/views/appcat/i18n.js';
import { opener } from '/views/appcat/stats/table.js';
import { BEHAVIOUR_DAYS } from '/views/appcat/stats/data.js';
import { notices } from '/views/appcat/stats/model.js';

const html = htm.bind(h);
const DEVICES = new Set(['phone', 'tablet', 'desktop']);

export function NoticesSection({ s }) {
  const rows = notices(s.report, s.behaviour || null).map((n) => {
    if (n.kind === 'peak') {
      return {
        key: 'peak' + n.at, name: x('stats.notice.peak', { n: n.names.length, day: s.dayWords[n.at] }),
        why: x('stats.notice.peakWhy', { apps: n.names.join(', '), n: num(n.opens) }),
      };
    }
    const open = opener(n.app);
    return {
      key: n.kind + n.filename, name: x(`stats.notice.${n.kind}`, { app: n.name, n: num(n.count) }),
      why: x(`stats.notice.${n.kind}Why`, { element: n.element || '–', device: x('stats.device.' + (DEVICES.has(n.screen) ? n.screen : 'desktop')) }),
      ...(open ? { end: html`<${Action} small ariaLabel=${x('stats.notice.openApp', { app: n.name })} onClick=${open}>${x('stats.notice.open')}<//>`, beside: true } : {}),
    };
  });
  return html`<${PageSection} num="12" title=${x('stats.notice.title')}>
    <${Note} kind="lead">${x('stats.notice.lead', { n: BEHAVIOUR_DAYS })}<//>
    ${rows.length ? html`<${Readings} rows=${rows.map((r, i) => ({ ...r, last: i === rows.length - 1 }))} />`
      : html`<${Note} kind="quiet">${x('stats.notice.none')}<//>`}
  <//>`;
}
