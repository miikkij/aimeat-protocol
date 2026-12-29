/**
 * @file stats-tab.installations.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Statistics page's section 07, only on a node that other AIMEATs ask for new versions:
 *   how many run, which versions and modes, and the tools they use most. It draws nothing elsewhere.
 *
 *   The figures are GET /v1/admin/installations, the read aimeat_admin_statistics makes with
 *   `installations`. They are counts of daily reports; no report and no sender is stored.
 * @structure Installations({ from, to })
 * @usage html`<${Installations} from=${from} to=${to} />`   // in stats-tab.js
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (node 5.0.0).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { num } from './shared.js';
import * as api from '/js/services/admin.js';
import { swallowed } from '/js/swallowed.js';
import { Section } from '/components/Section.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { List, Row, Name, Num } from '/components/List.js';
import { Facts } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { Stack } from '/components/Layout.js';

const S = (key, params) => t('admin.stats.installs.' + key, params);

/** The set-up rows, in the order an operator asks them. */
const SETUP = ['version', 'mode', 'type', 'install', 'os', 'node_js', 'storage', 'profile', 'accounts', 'agents', 'features'];
const TOOLS_SHOWN = 20;

/** "4.9.0 (12) · 5.0.0 (3)", the largest first. */
const parts = (counts) => Object.entries(counts || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${num(n)})`).join(' · ');

export function Installations({ from, to }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let gone = false;
    api.getInstallations(from, to)
      .then((r) => { if (!gone) setData(r.data || null); })
      .catch((e) => swallowed('stats-tab: installations', e));
    return () => { gone = true; };
  }, [from, to]);
  if (!data || !data.counts) return null;

  const setup = SETUP.map(k => ({ k: S('setup.' + k), v: parts(data.setup?.[k]) })).filter(r => r.v);
  const tools = (data.tools || []).slice(0, TOOLS_SHOWN);

  return html`
    <${Section} id="adm-st-07" num="07" title=${S('title')}>
      <${Note} kind="lead">${S('lead')}<//>
      <${Stack} gap="large">
      <${FigureStrip} wrap items=${[
    { key: 'day', n: num(data.active.day), label: S('day'), sub: data.setup_day || S('noDay') },
    { key: 'week', n: num(data.active.week), label: S('week'), sub: S('weekSub') },
    { key: 'month', n: num(data.active.month), label: S('month'), sub: S('monthSub') },
    { key: 'new', n: num(data.new_installs), label: S('new'), sub: S('newSub') },
  ]} />
      ${setup.length ? html`<${Facts} rows=${setup} />` : null}
      ${tools.length ? html`
        <${List} cols="name-n-n-n" labels
          head=${[S('tool'), { label: S('reports'), num: true }, { label: S('calls'), num: true }, { label: S('failed'), num: true }]}>
          ${tools.map(x => html`
            <${Row} key=${x.tool}>
              <${Name}>${x.tool}<//>
              <${Num}>${num(x.reports)}<//>
              <${Num}>${num(x.calls_at_least)}<//>
              <${Num}>${num(x.failed_reports)}<//>
            <//>`)}
        <//>` : null}
      <//>
    <//>`;
}
