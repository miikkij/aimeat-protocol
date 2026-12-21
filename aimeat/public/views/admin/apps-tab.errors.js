/**
 * @file public/views/admin/apps-tab.errors.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Applications page's section "Where apps break": every app of the node that had
 *   uncaught page errors, the one that broke last first. Each row names the app and its owner, how
 *   many different errors and when the last came, and under it the newest error with the browsers it
 *   happened in and the scripts that had not loaded. A row whose failed loads are all the node's own
 *   libraries points at the network or the node, not at the app's code.
 *
 *   ONE SOURCE. GET /v1/admin/app-errors (services/app/error-overview.ts), which the operator's AI
 *   reads as aimeat_admin_app_errors. No visitor's personal data is in it. The section reads it again
 *   on the page's live event.
 * @structure SHOWN · failedText · AppErrorsSection({ number })
 * @usage html`<${AppErrorsSection} number=${n()} />`
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { num, dt } from './shared.js';
import { Section } from '/components/Section.js';
import { Readings } from '/components/Readings.js';
import { Note } from '/components/Note.js';

const html = htm.bind(h);
const A = (key, params) => t('admin.apps.errors.' + key, params);

/** How many apps the section names; the rest are counted under it. */
const SHOWN = 20;

/** The failed loads of one error: "aimeat-auth.js (no answer), aimeat-data.js (502)". */
function failedText(failed) {
  return (failed || []).map((f) => {
    const file = String(f.url || '').split('/').pop() || f.url;
    const status = f.status == null ? A('statusUnknown') : f.status === 0 ? A('statusNone') : String(f.status);
    return `${file} (${status})`;
  }).join(', ');
}

export function AppErrorsSection({ number }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    apiGet('/v1/admin/app-errors').then((r) => { setData((r && r.data) || null); setFailed(false); })
      .catch((err) => { swallowed('apps-tab errors: read', err); setFailed(true); });
  };
  useEffect(() => { load(); }, []);
  useEffect(() => {
    const handler = () => load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, []);

  const apps = data && Array.isArray(data.apps) ? data.apps : [];
  const shown = apps.slice(0, SHOWN);
  return html`
    <${Section} id="adm-ap-errors" num=${number} title=${A('title')}>
      <${Note} kind="lead">${A('lead')}<//>
      ${failed ? html`<${Note} kind="quiet">${A('loadFailed')}<//>`
        : !data ? null
        : !apps.length ? html`<${Note} kind="quiet">${A('none')}<//>`
        : html`<${Readings} rows=${shown.map((a, i) => {
          const newest = a.items && a.items[0];
          const browsers = newest && newest.browsers ? Object.keys(newest.browsers).slice(0, 3).join(', ') : '';
          const loads = newest ? failedText(newest.failed_loads) : '';
          return {
            key: `${a.owner}/${a.app}`,
            name: `${a.app} · ${a.owner}`,
            why: [newest ? newest.message : '', browsers, loads ? A('didNotLoad', { list: loads }) : ''].filter(Boolean).join(' · '),
            value: A('count', { distinct: num(a.distinct), last: dt(a.last_seen) }),
            last: i === shown.length - 1,
          };
        })} />`}
      ${apps.length > SHOWN ? html`<${Note} kind="meta">${A('more', { n: num(apps.length - SHOWN) })}<//>` : null}
      ${data && data.truncated ? html`<${Note} kind="meta">${A('truncated', { n: num(data.records) })}<//>` : null}
    <//>`;
}
