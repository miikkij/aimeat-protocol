/**
 * @file public/views/appcat/errors-box.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ErrorsBox, over Your apps: the person's own apps that had page errors, the one that
 *   broke last first, each with how many errors and when the last came, its newest error and the
 *   browsers behind it, and a link to the app's errors section. Draws nothing while none of their apps
 *   has an error.
 *
 *   ONE SOURCE. GET /v1/apps/errors without a filename (services/app/error-overview.ts), which the
 *   person's AI reads as aimeat_app_manage action `errors` without one. The box reads it again on the
 *   live event for the signals domain, so an error that arrives while the page is open shows.
 * @structure SHOWN · ErrorsBox()
 * @usage html`<${ErrorsBox} />`
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { Box } from '/components/Box.js';
import { Note } from '/components/Note.js';
import { Readings } from '/components/Readings.js';
import { Action } from '/components/Action.js';
import { x } from '/views/appcat/i18n.js';
import { dateText } from '/views/appcat/sections/app-write.js';
import { findApp, openDetail } from '/views/appcat/store.js';

const html = htm.bind(h);

/** How many apps the box names; the rest are counted in its line. */
const SHOWN = 5;

export function ErrorsBox() {
  const [data, setData] = useState(null);
  const load = () => {
    apiGet('/v1/apps/errors').then((r) => setData((r && r.data) || null))
      .catch((err) => { swallowed('appcat errors box: read', err); setData(null); });
  };
  useEffect(() => { load(); }, []);
  useEffect(() => {
    // detail.domains is a Set (lib/live-updates.js relayLiveUpdates).
    const onLive = (e) => { const ds = e.detail?.domains; if (ds && !ds.has('signals')) return; load(); };
    window.addEventListener('aimeat-live-update', onLive);
    return () => window.removeEventListener('aimeat-live-update', onLive);
  }, []);

  const apps = data && Array.isArray(data.apps) ? data.apps : [];
  if (!apps.length) return null;
  /** Open the app's page at its errors: the detail reads `?section=` once it shows (detail.js). */
  const openErrors = (a) => {
    const href = `/v1/appcat?app=${encodeURIComponent(`${a.owner}/${a.app}`)}&section=errors`;
    const app = findApp(a.owner, a.app);
    if (!app) { location.href = href; return; }
    history.replaceState(history.state, '', href);
    openDetail(app);
  };
  const rows = apps.slice(0, SHOWN).map((a, i) => {
    const newest = a.items && a.items[0];
    const browsers = newest && newest.browsers ? Object.keys(newest.browsers).slice(0, 2).join(', ') : '';
    return {
      key: a.app,
      name: html`<${Action} tone="link" onClick=${() => openErrors(a)}>${a.app}<//>`,
      why: [newest ? newest.message : '', browsers].filter(Boolean).join(' · '),
      value: x('errorsBox.count', { distinct: a.distinct, last: dateText(a.last_seen) }),
      last: i === Math.min(apps.length, SHOWN) - 1,
    };
  });
  return html`<${Box} tone="attention" name=${x('errorsBox.title')}>
    <${Note} kind="hint">${x('errorsBox.lead', { n: apps.length })}<//>
    <${Readings} rows=${rows} />
  <//>`;
}
