/**
 * @file public/views/appcat/org-apps.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App Catalog's view "Organisation apps" (?view=orgapps): one section per organism the
 *   person is a member of that has apps or open requests (GET /v1/me/organism-apps), with its use of
 *   the shared ceiling, its apps with their responsible person and the wait for one, and the open
 *   requests to bind an app, which an owner or admin of the organism accepts or declines here (POST
 *   /v1/apps/{stableId}/organism/accept | decline). Shown in the rail when the person has any
 *   (decision `decision-app-space-phase-4-who-sees-app-data-an-organisation-view-las`, item 2). App
 *   space phase 4.
 * @structure useOrgApps · OrgAppsView({ data, reload, notice })
 * @usage const org = useOrgApps(me); html`<${OrgAppsView} data=${org.data} reload=${org.reload} notice=${notice} />`
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import { h } from 'preact';
import { useEffect, useState, useCallback } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPost } from '/js/api.js';
import { date, fmtBytes, num } from '/js/format.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { List, Row, Name, Cell, Doors } from '/components/List.js';
import { Mark } from '/components/Mark.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { appUrl } from '/views/appcat/dialogs/app-io.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);

/** The person's organisations' apps, read once on sign-in and again on a live change. */
export function useOrgApps(me) {
  const [data, setData] = useState(null);
  const load = useCallback(() => {
    if (!me) { setData(null); return; }
    apiGet('/v1/me/organism-apps')
      .then((res) => setData(res?.data?.organisms || []))
      .catch((err) => { console.warn('appcat: the organisations\' apps could not be read', err); setData([]); });
  }, [me]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['apps', 'organisms'], () => load()), [load]);
  const count = (data || []).reduce((n, o) => n + o.apps.length + (o.you_manage ? o.requests.length : 0), 0);
  return { data, count, reload: load };
}

export function OrgAppsView({ data, reload, notice }) {
  const [busy, setBusy] = useState(false);
  if (data === null) return html`<${Note} kind="quiet" size="small" inline>…<//>`;
  if (!data.length) return html`<${Note} kind="lead">${x('orgApps.empty')}<//>`;

  const answer = async (appId, verb) => {
    setBusy(true);
    try {
      await apiPost(`/v1/apps/${encodeURIComponent(appId)}/organism/${verb}`, {});
      notice(x(verb === 'accept' ? 'organismApp.accepted' : 'organismApp.declined'));
      reload();
    } catch (err) { notice((err && err.message) || x('organismApp.failed'), 'error'); }
    finally { setBusy(false); }
  };

  return html`
    <${Note} kind="lead">${x('orgApps.lede')}<//>
    ${data.map((o) => html`
      <${SubHeading} key=${o.organism.id} level=${2} desc=${x('orgApps.use', { used: fmtBytes(o.usage.bytes), of: fmtBytes(o.usage.quota_bytes) })
        + (o.you_manage ? ' · ' + x('orgApps.youManage') : '')}>${o.organism.name}<//>
      <${List} cols="name-desc-doors" empty=${x('orgApps.none')}>
        ${o.apps.map((a) => html`<${Row} key=${a.app_id}>
          <${Name} href=${appUrl(a.owner, a.filename) + '?mode=inline'} newTab
            after=${a.custody === 'organism' ? html` <${Mark} kind="status" tone="attention">${x('organismApp.waitsMark')}<//>` : html` <${Mark} tone="dim">${x('organismApp.rowMark')}<//>`}>${a.icon ? a.icon + ' ' : ''}${a.name}<//>
          <${Cell} meta sub=${a.builders ? x('orgApps.builds', { level: x('organismApp.level.' + a.builders.level) }) : ''}>${x('organismApp.responsibleLine', { who: a.responsible })}<//>
          <${Doors}><${Action} small soft href=${appUrl(a.owner, a.filename) + '?mode=inline'} newTab>${x('orgApps.open')}<//><//>
        <//>`)}
        ${o.you_manage ? o.requests.map((q) => html`<${Row} key=${'req:' + q.app_id}>
          <${Name} desc=${x(q.asked_by === 'app' ? 'orgApps.asks' : 'orgApps.youAsked', { who: q.owner || '', when: date(q.expires_at) })}>${q.filename}<//>
          <${Cell} meta>${x('orgApps.request')}<//>
          <${Doors}>${q.asked_by === 'app' ? html`
            <${Action} small disabled=${busy} onClick=${() => answer(q.app_id, 'accept')}>${x('organismApp.accept')}<//>
            <${Action} small soft disabled=${busy} onClick=${() => answer(q.app_id, 'decline')}>${x('organismApp.decline')}<//>` : null}<//>
        <//>`) : null}
      <//>`)}
    <${Note} kind="hint">${x('orgApps.count', { n: num(data.reduce((n, o) => n + o.apps.length, 0)) })}<//>`;
}

export default OrgAppsView;
