/**
 * @file public/views/appcat/sections/appdata.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Application data": what the app's own space holds, part by part,
 *   on its live or draft side (GET /v1/apps/{stableId}/space/overview): the app's use of its limit,
 *   the shared ceiling (the owner's, or the organism's for an organism's app), the last read and
 *   change, then the keys by first segment, the files by first folder and the row spaces, each with
 *   who reads it. A publisher or full builder copies the draft to live (POST .../space/promote).
 *   Shown to the app's owner, its builders and the owners and admins of its organism (decision
 *   `decision-app-space-phase-4-who-sees-app-data-an-organisation-view-las`, item 1); the route
 *   answers nobody else. App space phase 4.
 * @structure meta · AppDataSection({ d })
 * @usage loaded by the detail view: import('./sections/appdata.js')
 * @version-history
 *   v1.3.0 — 2026-12-29 — One line says how much deleted data of the shown side the server still keeps, and
 *     when each key goes for good (Jouni, 2026-12-29).
 *   v1.2.0 — 2026-12-22 — A full limit is marked on its own figure, and the sentence of what that means
 *     stands under both.
 *   v1.1.0 — 2026-12-09 — For the owner, one line says how much of the app is still in personal storage
 *     (GET .../space/adopt) and what to say to the AI to move it (app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import { h } from 'preact';
import { useEffect, useState, useCallback } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPost } from '/js/api.js';
import { tn } from '/js/i18n.js';
import { date, fmtBytes, num } from '/js/format.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Note } from '/components/Note.js';
import { List, Row, Name, Desc, Num, When, Doors } from '/components/List.js';
import { ModeTabs, ModeTab } from '/components/ModeTabs.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions } from '/components/Action.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);

/** The builder levels that copy the draft to live: publisher (10) and full (0). */
const PROMOTES = (d) => d.isOwn || !!d.app?.organism?.manages || (typeof d.app?.dev_level === 'number' && d.app.dev_level <= 10);

export const meta = {
  id: 'appdata', title: 'appdata.title',
  show: (d) => !!(d && d.app && d.app.stable_id && (d.isOwn || d.isBuilder || d.app.organism?.manages)),
};

const audienceWord = (a) => x('appdata.audience.' + (a || 'builders'));

export default function AppDataSection({ d }) {
  const id = d.app.stable_id;
  const [side, setSide] = useState('live');
  const [st, setSt] = useState({ state: 'loading', data: null });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    let live = true;
    apiGet(`/v1/apps/${encodeURIComponent(id)}/space/overview?side=${side}`)
      .then((res) => { if (live) setSt({ state: 'ready', data: res?.data ?? null }); })
      .catch((err) => { console.warn('appcat: the app data could not be read', err); if (live) setSt({ state: 'error', data: null }); });
    return () => { live = false; };
  }, [id, side]);
  useEffect(() => load(), [load]);
  useEffect(() => onLiveUpdate(['apps'], () => { load(); }), [load]);

  // What the app still keeps in personal storage (GET .../space/adopt): read for the owner only, the
  // one who may move it; the move itself happens in chat, where the person sees the plan first.
  const [outside, setOutside] = useState(null);
  useEffect(() => {
    if (!d.isOwn) return undefined;
    let live = true;
    apiGet(`/v1/apps/${encodeURIComponent(id)}/space/adopt`)
      .then((res) => { if (live) setOutside(res?.data ?? null); })
      .catch((err) => { console.warn('appcat: the content outside the app space could not be read', err); });
    return () => { live = false; };
  }, [id, d.isOwn]);

  const promote = async () => {
    setBusy(true);
    try {
      const res = await apiPost(`/v1/apps/${encodeURIComponent(id)}/space/promote`, {});
      const r = res?.data || {};
      d.notice(x('appdata.promoted', { keys: tn('appspace.nKeys', r.keys || 0, { n: num(r.keys || 0) }),
        files: tn('appspace.nFiles', r.files || 0, { n: num(r.files || 0) }) }));
      load();
    } catch (err) { d.notice((err && err.message) || x('appdata.promoteFailed'), 'error'); }
    finally { setBusy(false); }
  };

  const lede = html`<${Note} kind="lead" chapter>${x('appdata.lede')}<//>`;
  const tabs = html`<${ModeTabs}>
    <${ModeTab} on=${side === 'live'} onClick=${() => setSide('live')}>${x('appdata.live')}<//>
    <${ModeTab} on=${side === 'draft'} onClick=${() => setSide('draft')}>${x('appdata.draft')}<//>
  <//>`;
  if (st.state === 'loading') return html`${lede}${tabs}<${Note} kind="quiet" size="small" inline>…<//>`;
  if (st.state === 'error' || !st.data) return html`${lede}${tabs}<${Note} kind="quiet" chapter inline>${x('appdata.failed')}<//>`;

  const v = st.data;
  const shared = v.shared_by?.kind === 'organism' ? x('appdata.sharedOrganism', { org: d.app.organism?.name || '' }) : x('appdata.sharedOwner');
  // A limit that is full says so on its own figure; what that means stands under both.
  const appFull = v.usage.bytes >= v.limits.app_bytes;
  const sharedFull = v.owner_usage.bytes >= v.limits.owner_bytes;
  const gone = v.deleted?.[side];   // what was deleted from this side and the server still keeps
  const keys = tn('appcat.appdata.figKeys', v.usage.keys, { n: num(v.usage.keys), max: num(v.limits.app_keys) });
  const figures = [
    { key: 'app', n: fmtBytes(v.usage.bytes), of: ' / ' + fmtBytes(v.limits.app_bytes), label: x('appdata.figApp'),
      sub: appFull ? `${x('appdata.full')} · ${keys}` : keys, tone: appFull ? 'notice' : undefined },
    { key: 'shared', n: fmtBytes(v.owner_usage.bytes), of: ' / ' + fmtBytes(v.limits.owner_bytes), label: shared,
      sub: sharedFull ? x('appdata.full') : undefined, tone: sharedFull ? 'notice' : undefined },
    { key: 'read', n: v.last_read_at ? date(v.last_read_at) : x('appdata.never'), label: x('appdata.figRead'),
      sub: v.unused_at ? x('appdata.unused') : v.last_write_at ? x('appdata.changed', { when: date(v.last_write_at) }) : '', tone: v.unused_at ? 'notice' : undefined },
  ];
  const head = (what) => [x('appdata.col.' + what), x('appdata.col.who'), x('appdata.col.count'), x('appdata.col.changed'), ''];
  const group = (g, kind) => html`<${Row} key=${kind + ':' + g.name}>
    <${Name} code>${g.name ? (kind === 'files' ? g.name + '/' : kind === 'keys' ? g.name + '.' : g.name) : x('appdata.top')}<//>
    <${Desc}>${kind === 'rows' && g.append ? x('appdata.rowsWho', { read: audienceWord(g.audience), add: x('appdata.append.' + g.append) }) : audienceWord(g.audience)}<//>
    <${Num}>${num(g.count)}<small>${fmtBytes(g.bytes)}</small><//>
    <${When}>${g.changed_at ? date(g.changed_at) : '—'}<//>
    <${Doors} />
  <//>`;
  const list = (what, rows) => html`
    <${SubHeading} level=${3}>${x('appdata.' + what)}<//>
    <${List} cols="name-desc-count-when-doors" head=${head(what)} empty=${x('appdata.empty.' + what)}>
      ${rows.map((g) => group(g, what))}
    <//>`;

  const away = outside && outside.files > 0 ? html`<${Note} kind="hint">${x('appdata.outside', {
    files: tn('appspace.nFiles', outside.files, { n: num(outside.files) }), bytes: fmtBytes(outside.bytes || 0),
    app: d.app.manifest?.name || d.filename,
  })}<//>` : null;

  return html`
    ${lede}${tabs}
    ${side === 'live' ? away : null}
    <${FigureStrip} wrap items=${figures} />
    ${appFull || sharedFull
      ? html`<${Note} kind="state" tone="attention" role="status">${x('appdata.figFull', { who: d.app.owner })}<//>`
      : html`<${Note} kind="hint">${x('appdata.figFull', { who: d.app.owner })}<//>`}
    ${gone?.keys > 0 ? html`<${Note} kind="hint">${x('appdata.deletedKept', {
      keys: tn('appspace.nKeys', gone.keys, { n: num(gone.keys) }), bytes: fmtBytes(gone.bytes), days: v.deleted.kept_days })}<//>` : null}
    ${list('keys', v.keys)}
    ${list('files', v.files)}
    ${list('rows', v.rows)}
    ${side === 'draft' && PROMOTES(d) ? html`<${Actions}><${Action} disabled=${busy} onClick=${promote}>${x('appdata.promote')}<//><//>` : null}
    ${side === 'draft' && !PROMOTES(d) ? html`<${Note} kind="hint">${x('appdata.drafterOnly')}<//>` : null}
    <${Note} kind="aside">${x('appdata.askAi', { app: d.app.manifest?.name || d.filename })}<//>`;
}
