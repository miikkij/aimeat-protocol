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
 *   MARKED AS LOOKED AT. Each row has the action that takes the app off this list until an error is
 *   seen after it (POST /v1/admin/app-errors/review with the app's last_seen as the page read it). The
 *   owner's own list stays. Apps whose errors only robots met come under their own label, after the
 *   apps that people's browsers had errors in.
 *
 *   ONE SOURCE. GET /v1/admin/app-errors (services/app/error-overview.ts), which the operator's AI
 *   reads as aimeat_admin_app_errors. No visitor's personal data is in it. The section reads it again
 *   on the page's live event.
 * @structure SHOWN · failedText · errorLine · AppErrorsSection({ number })
 * @usage html`<${AppErrorsSection} number=${n()} />`
 * @version-history
 *   v1.1.0 — 2026-12-23 — The action "Mark as looked at" on each row, and robots' errors apart from
 *     people's (wish-appivirheiden-kuittaus-yll-pit-j-n-listalta).
 *   v1.0.0 — 2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { num, dt } from './shared.js';
import { Section } from '/components/Section.js';
import { Readings } from '/components/Readings.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { Label } from '/components/Mark.js';
import { Space } from '/components/Layout.js';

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

/** One error in a line: what it said, its browsers, and what had not loaded. */
function errorLine(item) {
  if (!item) return '';
  const browsers = Object.keys(item.browsers || {}).slice(0, 3).join(', ');
  const loads = failedText(item.failed_loads);
  return [item.message, browsers, loads ? A('didNotLoad', { list: loads }) : ''].filter(Boolean).join(' · ');
}

export function AppErrorsSection({ number }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notSaved, setNotSaved] = useState('');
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
  const review = async (a) => {
    setBusy(true); setNotSaved('');
    try {
      await apiPost('/v1/admin/app-errors/review', { owner: a.owner, app: a.app, until: a.last_seen });
      load();
    } catch (err) {
      swallowed('apps-tab errors: review', err);
      setNotSaved(A('reviewFailed', { app: a.app }));
    } finally { setBusy(false); }
  };

  // An app with an error of a person's stands with those; its robots' errors are counted on the same row.
  const people = apps.filter((a) => a.distinct > 0);
  const robots = apps.filter((a) => !a.distinct);
  const rowsOf = (list, side) => list.map((a, i) => {
    const s = side(a);
    return {
      key: `${a.owner}/${a.app}`,
      name: `${a.app} · ${a.owner}`,
      why: [errorLine(s.items && s.items[0]), s === a && a.robots && a.robots.distinct ? A('robotsToo', { n: num(a.robots.distinct) }) : ''].filter(Boolean).join(' · '),
      children: html`<${Note} kind="meta">${A('count', { distinct: num(s.distinct), last: dt(s.items && s.items[0] ? s.items[0].last_seen : a.last_seen) })}<//>`,
      // The buttons stand in one column at the right edge, on a phone too (Jouni, 2026-12-23).
      end: html`<${Action} small row soft disabled=${busy} onClick=${() => review(a)}>${A('review')}<//>`,
      beside: true,
      last: i === list.length - 1,
    };
  });
  const shownPeople = people.slice(0, SHOWN);
  const shownRobots = robots.slice(0, SHOWN);
  const hidden = apps.length - shownPeople.length - shownRobots.length;
  return html`
    <${Section} id="adm-ap-errors" num=${number} title=${A('title')}>
      <${Note} kind="lead">${A('lead')}<//>
      ${apps.length ? html`<${Note} kind="hint">${A('leadMark')}<//>` : null}
      ${failed ? html`<${Note} kind="quiet">${A('loadFailed')}<//>`
        : !data ? null
        : !apps.length ? html`<${Note} kind="quiet">${A('none')}<//>`
        : html`
          ${shownPeople.length ? html`<${Readings} rows=${rowsOf(shownPeople, (x) => x)} />` : html`<${Note} kind="quiet">${A('nonePeople')}<//>`}
          ${shownRobots.length ? html`<${Space} above="section"><${Label} block>${A('robotsTitle')}<//><//>
            <${Readings} rows=${rowsOf(shownRobots, (x) => x.robots)} />` : null}`}
      ${notSaved ? html`<${Note} kind="state" tone="attention">${notSaved}<//>` : null}
      ${hidden > 0 ? html`<${Note} kind="meta">${A('more', { n: num(hidden) })}<//>` : null}
      ${data && data.reviewed_apps ? html`<${Note} kind="meta">${A('reviewedApps', { n: num(data.reviewed_apps) })}<//>` : null}
      ${data && data.truncated ? html`<${Note} kind="meta">${A('truncated', { n: num(data.records) })}<//>` : null}
    <//>`;
}
