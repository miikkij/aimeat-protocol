/**
 * @file public/views/appcat/sections/organism.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Organisation": who the app belongs to (GET /v1/apps/{stableId}/organism),
 *   in three states. Your own app: ask to make it an app of one of your organisms, or answer or
 *   withdraw an open request. An organism's app: its responsible person and the group that builds it;
 *   its owners and admins name the group and its level (PUT .../organism/builders), give it to another
 *   member (POST /v1/apps/{stableId}/transfer) or release it (DELETE .../organism). Waiting for a
 *   responsible person: give it to a member, or keep it (POST .../organism/keep). Only the buttons the
 *   caller may use show; the routes decide (services/app/organism-binding/). App space phase 4.
 * @structure meta · OrganismSection({ d })
 * @usage loaded by the detail view: import('./sections/organism.js')
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import { h } from 'preact';
import { useEffect, useState, useCallback } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { date } from '/js/format.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Select } from '/components/Select.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions } from '/components/Action.js';
import { ConfirmDialog } from '/components/Modal.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);
const LEVELS = ['drafter', 'publisher', 'full'];

export const meta = {
  id: 'organism', title: 'organismApp.title',
  show: (d) => !!(d && d.app && d.app.stable_id && (d.isOwn || d.app.organism)),
};

export default function OrganismSection({ d }) {
  const id = d.app.stable_id;
  const base = `/v1/apps/${encodeURIComponent(id)}/organism`;
  const [st, setSt] = useState({ state: 'loading', data: null });
  const [orgs, setOrgs] = useState([]);
  const [members, setMembers] = useState([]);
  const [groups, setGroups] = useState([]);
  const [pick, setPick] = useState('');
  const [to, setTo] = useState('');
  const [group, setGroup] = useState('');
  const [level, setLevel] = useState('drafter');
  const [releasing, setReleasing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    let live = true;
    apiGet(base).then((res) => {
      if (!live) return;
      const s = res?.data ?? null;
      setSt({ state: 'ready', data: s });
      if (s?.builders) { setGroup(s.builders.group); setLevel(s.builders.level); }
    }).catch((err) => {
      if (!live) return;
      // Not this person's to read: the section stays quiet rather than saying something failed.
      if (err?.status === 404) { setSt({ state: 'hidden', data: null }); return; }
      console.warn('appcat: the organisation of the app could not be read', err);
      setSt({ state: 'error', data: null });
    });
    return () => { live = false; };
  }, [base]);
  useEffect(() => load(), [load]);
  useEffect(() => onLiveUpdate(['apps', 'organisms'], () => { load(); }), [load]);

  const s = st.data;
  const orgId = s?.organism?.id || '';
  // The owner of an app that belongs to no organism, who may ask one to take it.
  const mayAsk = !!s && !s.organism && !!s.you?.owner;
  // The organisms the owner may ask, and the bound organism's members and groups for its managers.
  useEffect(() => {
    if (!mayAsk || !d.me) return;
    apiGet(`/v1/organisms?member=${encodeURIComponent(d.me)}`)
      .then((res) => { const list = (res?.data?.organisms || []).map((o) => [o.id, o.name || o.id]); setOrgs(list); if (list.length) setPick(list[0][0]); })
      .catch((err) => { console.warn('appcat: the organisms could not be read', err); setOrgs([]); });
  }, [mayAsk, d.me]);
  useEffect(() => {
    if (!orgId || !s?.you?.manages) return;
    apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/members`)
      .then((res) => setMembers((res?.data?.members || []).filter((m) => m.status === 'active' && m.ghii !== s.responsible).map((m) => [m.ghii, m.ghii])))
      .catch((err) => { console.warn('appcat: the members could not be read', err); setMembers([]); });
    apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/groups`)
      .then((res) => setGroups((res?.data?.groups || []).map((g) => [g.id, `${g.name || g.id} (${(g.members || []).length})`])))
      .catch((err) => { console.warn('appcat: the groups could not be read', err); setGroups([]); });
  }, [orgId, s?.you?.manages, s?.responsible]);

  const act = async (fn, done) => {
    setBusy(true);
    try { await fn(); if (done) d.notice(done); load(); d.reload(); }
    catch (err) { d.notice((err && err.message) || x('organismApp.failed'), 'error'); }
    finally { setBusy(false); setReleasing(false); }
  };

  if (st.state === 'hidden') return null;
  if (st.state === 'loading') return html`<${Note} kind="quiet" size="small" inline>…<//>`;
  if (st.state === 'error' || !s) return html`<${Note} kind="quiet" chapter inline>${x('organismApp.loadFailed')}<//>`;
  const name = d.app.manifest?.name || d.filename;
  const req = s.request;

  // A. Not an organism's app.
  if (!s.organism) {
    if (req) {
      return html`
        <${Note} kind="lead" chapter>${x(req.asked_by === 'app' ? 'organismApp.waitingOrg' : 'organismApp.orgAsks', { org: req.organism_name || '', when: date(req.expires_at) })}<//>
        <${Actions}>
          ${s.you?.answers_request ? html`
            <${Action} disabled=${busy} onClick=${() => act(() => apiPost(base + '/accept', {}), x('organismApp.accepted'))}>${x('organismApp.accept')}<//>
            <${Action} soft disabled=${busy} onClick=${() => act(() => apiPost(base + '/decline', {}), x('organismApp.declined'))}>${x('organismApp.decline')}<//>` : null}
          ${req.asked_by === 'app' && s.you?.owner ? html`<${Action} soft disabled=${busy} onClick=${() => act(() => apiDelete(base + '/request'), x('organismApp.cancelled'))}>${x('organismApp.cancel')}<//>` : null}
        <//>`;
    }
    return html`
      <${Note} kind="lead" chapter>${x('organismApp.ownLede')}<//>
      ${orgs.length ? html`
        <${Select} label=${x('organismApp.place')} value=${pick} onChange=${setPick} options=${orgs} />
        <${Actions}><${Action} disabled=${busy || !pick} onClick=${() => act(() => apiPost(base, { organism_id: pick }), x('organismApp.asked'))}>${x('organismApp.ask')}<//><//>
        <${Note} kind="hint">${x('organismApp.askHint')}<//>` : html`<${Note} kind="hint">${x('organismApp.noPlaces')}<//>`}
      <${Note} kind="aside">${x('organismApp.askAi', { app: name, org: orgs.find((o) => o[0] === pick)?.[1] || '…' })}<//>`;
  }

  const facts = [
    { k: x('organismApp.belongs'), v: s.organism.name },
    { k: x('organismApp.responsible'), v: s.responsible },
    { k: x('organismApp.builds'), v: s.builders ? x('organismApp.buildsGroup', { level: x('organismApp.level.' + s.builders.level) }) : x('organismApp.buildsManagers') },
  ];
  const offer = (primary) => html`
    <${SubHeading} level=${3}>${x('organismApp.giveTo')}<//>
    <${Actions}>
      <${Select} fit ariaLabel=${x('organismApp.giveTo')} value=${to} onChange=${setTo} placeholder=${x('organismApp.pickMember')} options=${members} />
      <${Action} soft=${!primary} disabled=${busy || !to} onClick=${() => act(() => apiPost(`/v1/apps/${encodeURIComponent(id)}/transfer`, { to }), x('organismApp.offered', { who: to }))}>${x('organismApp.offer')}<//>
    <//>`;

  // C. Waiting for a responsible person.
  if (s.custody === 'organism') {
    return html`
      <${Note} kind="aside" tone="waiting">${x('organismApp.waiting', { org: s.organism.name })}<//>
      <${Facts} rows=${facts} />
      ${s.you?.manages ? html`
        ${offer(true)}
        ${s.you?.owner ? html`<${Actions} apart><${Action} soft disabled=${busy} onClick=${() => act(() => apiPost(base + '/keep', {}), x('organismApp.kept'))}>${x('organismApp.keep')}<//><//>` : null}` : html`<${Note} kind="hint">${x('organismApp.managersDecide')}<//>`}`;
  }

  // B. An organism's app.
  return html`
    <${Note} kind="lead" chapter>${x('organismApp.boundLede', { org: s.organism.name })}<//>
    <${Facts} rows=${facts} />
    ${s.you?.manages ? html`
      <${SubHeading} level=${3}>${x('organismApp.group')}<//>
      <${Actions}>
        <${Select} fit ariaLabel=${x('organismApp.group')} value=${group} onChange=${setGroup} placeholder=${x('organismApp.noGroup')} options=${groups} />
        ${group ? html`<${Select} fit ariaLabel=${x('organismApp.groupLevel')} value=${level} onChange=${setLevel} options=${LEVELS.map((l) => [l, x('organismApp.levelOpt.' + l)])} />` : null}
        <${Action} soft disabled=${busy} onClick=${() => act(() => apiPut(base + '/builders', { group: group || null, ...(group ? { level } : {}) }), x('organismApp.buildersSaved'))}>${x('organismApp.saveBuilders')}<//>
      <//>
      ${offer(false)}
      <${Actions} apart>
        <${Action} tone="danger" soft disabled=${busy} onClick=${() => setReleasing(true)}>${x('organismApp.release')}<//>
      <//>
      <${ConfirmDialog} open=${releasing} onClose=${() => setReleasing(false)} danger
        title=${x('organismApp.releaseTitle')} message=${x('organismApp.releaseAsk', { app: name, who: s.responsible })}
        confirmLabel=${x('organismApp.release')} cancelLabel=${x('organismApp.keepBound')}
        onConfirm=${() => act(() => apiDelete(base), x('organismApp.released'))} />` : html`<${Note} kind="hint">${x('organismApp.managersDecide')}<//>`}`;
}
