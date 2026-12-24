/**
 * @file public/views/appcat/stats/data.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the catalogue's Statistics (view.js) reads, all of it from endpoints the owner's AI
 *   reads too: every app at once (GET /v1/apps/visitors without an app, page by page), one chosen
 *   app's places, countries and AIs (the same endpoint with the app), the views and clicks of 56 days
 *   (GET /v1/visibility/behaviour) and where people came from (GET /v1/visibility/report). A change of
 *   the period keeps the earlier numbers on the page until the new ones are here. An app published or
 *   removed while the page is open arrives as the `apps` live event.
 * @structure BEHAVIOUR_DAYS · useStatistics(signedIn, days) · useDetails(apps, days, stamp)
 * @usage const { report, failed, loading } = useStatistics(!!cat.me, days);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-tilastosivu-sovelluskatalogiin).
 */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { apiGet } from '/js/api.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';

/** The days the node keeps views and clicks for. */
export const BEHAVIOUR_DAYS = 56;
const PAGE = 500;

/** Every page of the answer as one: the totals come whole with the first, the lists are joined. */
async function readAll(days) {
  const first = (await apiGet(`/v1/apps/visitors?days=${days}&limit=${PAGE}`)).data;
  const report = { ...first, quiet: { ...first.quiet } };
  let next = first.next_offset;
  while (next) {
    const page = (await apiGet(`/v1/apps/visitors?days=${days}&limit=${PAGE}&offset=${next}`)).data;
    report.apps = [...report.apps, ...page.apps];
    report.quiet.apps = [...report.quiet.apps, ...page.quiet.apps];
    next = page.next_offset;
  }
  return report;
}

/**
 * All apps at once, and the two account-wide readings beside them. `behaviour` and `channels` are null
 * while they load and false when they could not be read; the page then says so in their own places.
 * @param {boolean} signedIn
 * @param {number} days
 */
export function useStatistics(signedIn, days) {
  const [state, setState] = useState({ report: null, days: 0, failed: false, loading: true, stamp: 0 });
  const [behaviour, setBehaviour] = useState(null);
  const [channels, setChannels] = useState(null);
  const asked = useRef(0);

  const load = useCallback(() => {
    if (!signedIn) return;
    const mine = ++asked.current;
    const isLast = () => mine === asked.current;
    setState((s) => ({ ...s, loading: true }));
    readAll(days)
      .then((report) => { if (isLast()) setState((s) => ({ report, days, failed: false, loading: false, stamp: s.stamp + 1 })); })
      .catch((err) => { swallowed('appcat statistics: all apps', err); if (isLast()) setState((s) => ({ ...s, failed: true, loading: false })); });
    apiGet(`/v1/visibility/report?days=${days}`)
      .then((r) => { if (isLast()) setChannels(r.data.channels); })
      .catch((err) => { swallowed('appcat statistics: channels', err); if (isLast()) setChannels(false); });
  }, [signedIn, days]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => (signedIn ? onLiveUpdate(['apps'], load) : undefined), [signedIn, load]);
  useEffect(() => {
    if (!signedIn) return undefined;
    let alive = true;
    apiGet(`/v1/visibility/behaviour?days=${BEHAVIOUR_DAYS}`)
      .then((r) => { if (alive) setBehaviour(r.data); })
      .catch((err) => { swallowed('appcat statistics: behaviour', err); if (alive) setBehaviour(false); });
    return () => { alive = false; };
  }, [signedIn]);

  return { ...state, behaviour, channels, reload: load };
}

const keyOf = (app, days) => `${app} ${days}`;

/**
 * The chosen apps' own answers, { <owner/filename>: answer }. An answer is read once for an app and a
 * period, and again when `stamp` says that all apps were read anew.
 * @param {string[]} apps @param {number} days @param {number} stamp
 */
export function useDetails(apps, days, stamp) {
  // <app> <days> → { stamp, data }: the earlier answer stays on the page while a newer one is read.
  const held = useRef(new Map());
  const mounted = useRef(true);
  const [, redraw] = useState(0);
  // One string, so the effect runs when the choice changes and not on every draw's new array.
  const wanted = apps.join('\n');
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!stamp || !wanted) return;
    for (const app of wanted.split('\n')) {
      const at = keyOf(app, days);
      const before = held.current.get(at);
      if (before && before.stamp === stamp) continue;
      const mine = { stamp, data: before ? before.data : null };
      held.current.set(at, mine);
      apiGet(`/v1/apps/visitors?app_id=${encodeURIComponent(app)}&days=${days}`)
        .then((r) => { mine.data = r.data; if (mounted.current) redraw((n) => n + 1); })
        .catch((err) => { swallowed('appcat statistics: one app', err); if (held.current.get(at) === mine) held.current.delete(at); });
    }
  }, [wanted, days, stamp]);
  return Object.fromEntries(apps.map((app) => [app, held.current.get(keyOf(app, days))?.data || null]));
}
