/**
 * @file public/views/appcat/sections/msc-roles.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Roles in Central services": what each person may do in the
 *   Microservices Central services the app calls (GET /v1/apps/{stableId}/msc-roles). Per linked
 *   service: where Central is, the roles the service declares (read live from Central) with the
 *   permissions each gives, and who holds which role, a grant that no longer stands marked with its
 *   reason. Its managers link a service (PUT .../services/{service}), give a role to a member, a group
 *   or an agent (POST .../grants), take one away (POST .../grants/revoke) and unlink a service
 *   (DELETE .../services/{service}). Only the app's owner and its organism's owners and admins read
 *   it: the route answers anyone else 403, and the section then stays away, frame and rail entry
 *   included (meta.show waits for its own read). The routes decide
 *   (services/app/msc-roles/). A change emits the domain `apps`, on which the section reads again.
 * @structure meta · MscRolesSection({ d })
 * @usage loaded by the detail view: import('./sections/msc-roles.js')
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import { h } from 'preact';
import { useEffect, useState, useCallback } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Select } from '/components/Select.js';
import { TextField } from '/components/TextField.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions } from '/components/Action.js';
import { ConfirmDialog } from '/components/Modal.js';
import { Space } from '/components/Layout.js';
import { swallowed } from '/js/swallowed.js';
import { getCatalog, setState } from '/views/appcat/store.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);
const KINDS = ['person', 'group', 'agent'];

/*
 * WHO SEES IT. Only the app's owner and its organism's managers may read the roles, and only the
 * route knows who they are. The shell's `meta.show(d)` is synchronous and draws the section's frame
 * and its rail entry as soon as it answers true, so `show` starts one read per app and answers false
 * until it is back, as sections/msc.js does. The answer is kept in the catalogue's store (key
 * `mscRoles`), whose change draws the detail again; a 403 keeps the section away for good.
 */
const asking = new Set();
function ask(id) {
  if (asking.has(id)) return;
  asking.add(id);
  const keep = (v) => setState({ mscRoles: { ...(getCatalog().mscRoles || {}), [id]: v } });
  apiGet(`/v1/apps/${encodeURIComponent(id)}/msc-roles`)
    .then(() => keep(true))
    .catch((err) => { if (err?.status !== 403 && err?.status !== 404) swallowed('appcat msc-roles: read', err); keep(false); })
    .finally(() => asking.delete(id));
}

export const meta = {
  id: 'mscRoles', title: 'mscRoles.title',
  show: (d) => {
    const id = d && d.app && d.app.stable_id;
    if (!id || !(d.isOwn || d.app.organism)) return false;
    const got = (getCatalog().mscRoles || {})[id];
    if (got === undefined) { ask(id); return false; }
    return got;
  },
};

/** The subject of a grant as the status answers it: `{ person }`, `{ group }` or `{ agent }`. */
const subjectOf = (g) => KINDS.map((k) => [k, g[k]]).find(([, v]) => v) || ['person', ''];

/** One linked service: its Central, its roles, who holds them, and the managers' controls. */
function Service({ s, grants, people, groups, base, busy, act }) {
  const groupName = (id) => (groups.find(([g]) => g === id)?.[1] || id).replace(/ \(\d+\)$/, '');
  const roles = s.roles ? Object.keys(s.roles) : [];
  const [role, setRole] = useState(roles[0] || '');
  const [kind, setKind] = useState('person');
  const [who, setWho] = useState('');
  const [unlinking, setUnlinking] = useState(false);
  const choices = kind === 'person' ? people : kind === 'group' ? groups : null;

  const facts = [
    s.central ? { k: x('mscRoles.central'), v: s.central, mono: true } : { k: x('mscRoles.central'), v: x('mscRoles.unreadable'), sub: s.catalogue_error?.message, subTone: 'attention' },
    s.version ? { k: x('mscRoles.version'), v: s.version } : null,
    { k: x('mscRoles.extension'), v: s.extension, mono: true },
    s.address ? { k: x('mscRoles.address'), v: s.address, mono: true } : null,
  ];
  const roleRows = roles.map((r) => ({ key: r, k: r, v: (s.roles[r] || []).join(', ') || x('mscRoles.noPermissions'), mono: true }));
  const holderRows = grants.map((g) => {
    const [k, id] = subjectOf(g);
    const body = { service: s.service, role: g.role, [k]: id };
    return {
      key: `${g.role}/${k}/${id}`,
      k: `${k === 'group' ? groupName(id) : id} (${x('mscRoles.kind.' + k)})`,
      v: html`${g.role} <${Action} tone="link" disabled=${busy} onClick=${() => act(() => apiPost(base + '/grants/revoke', body), x('mscRoles.revoked'))}>${x('mscRoles.revoke')}<//>`,
      ...(g.lapsed ? { sub: x('mscRoles.lapsed', { why: g.lapsed }), subTone: 'attention' } : {}),
    };
  });
  const give = () => act(() => apiPost(base + '/grants', { service: s.service, role, [kind]: who.trim() }), x('mscRoles.granted'))
    .then(() => setWho(''));

  return html`
    <${SubHeading} level=${3}>${s.service}<//>
    <${Facts} rows=${facts} />
    ${roleRows.length ? html`<${SubHeading} level=${4}>${x('mscRoles.rolesThere')}<//><${Facts} rows=${roleRows} />` : null}
    <${SubHeading} level=${4}>${x('mscRoles.holders')}<//>
    <${Space} below="part">${holderRows.length ? html`<${Facts} rows=${holderRows} />` : html`<${Note} kind="hint">${x('mscRoles.noHolders')}<//>`}<//>
    ${roles.length ? html`
      <${Actions}>
        <${Select} fit ariaLabel=${x('mscRoles.role')} value=${role} onChange=${setRole} options=${roles.map((r) => [r, r])} />
        <${Select} fit ariaLabel=${x('mscRoles.kindLabel')} value=${kind} onChange=${(v) => { setKind(v); setWho(''); }} options=${KINDS.map((k) => [k, x('mscRoles.kindOpt.' + k)])} />
        ${choices
          ? html`<${Select} fit ariaLabel=${x('mscRoles.who')} value=${who} onChange=${setWho} placeholder=${x('mscRoles.pick')} options=${choices} />`
          : html`<${TextField} ariaLabel=${x('mscRoles.agentId')} placeholder="helper#alice@node" value=${who} onInput=${setWho} />`}
        <${Action} disabled=${busy || !role || !who.trim()} onClick=${give}>${x('mscRoles.give')}<//>
      <//>` : null}
    <${Actions} apart>
      <${Action} tone="danger" soft disabled=${busy} onClick=${() => setUnlinking(true)}>${x('mscRoles.unlink')}<//>
    <//>
    <${ConfirmDialog} open=${unlinking} onClose=${() => setUnlinking(false)} danger
      title=${x('mscRoles.unlinkTitle')} message=${x('mscRoles.unlinkAsk', { service: s.service, n: grants.length })}
      confirmLabel=${x('mscRoles.unlink')} cancelLabel=${x('mscRoles.keepLinked')}
      onConfirm=${() => { setUnlinking(false); act(() => apiDelete(`${base}/services/${encodeURIComponent(s.service)}`), x('mscRoles.unlinked')); }} />`;
}

export default function MscRolesSection({ d }) {
  const base = `/v1/apps/${encodeURIComponent(d.app.stable_id)}/msc-roles`;
  const [st, setSt] = useState({ state: 'loading', data: null });
  const [people, setPeople] = useState([]);
  const [groups, setGroups] = useState([]);
  const [service, setService] = useState('');
  const [extension, setExtension] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    let live = true;
    apiGet(base).then((res) => { if (live) setSt({ state: 'ready', data: res?.data ?? null }); }).catch((err) => {
      if (!live) return;
      // Not this person's to manage: the section stays away rather than saying something failed.
      if (err?.status === 403 || err?.status === 404) { setSt({ state: 'hidden', data: null }); return; }
      console.warn('appcat: the roles in Central services could not be read', err);
      setSt({ state: 'error', data: null });
    });
    return () => { live = false; };
  }, [base]);
  useEffect(() => load(), [load]);
  useEffect(() => onLiveUpdate(['apps', 'organisms'], () => { load(); }), [load]);

  const s = st.data;
  const orgId = s?.organism?.id || '';
  const ready = !!s;
  useEffect(() => {
    if (!ready) return;
    if (!orgId) { setPeople(d.owner ? [[d.owner, d.owner]] : []); setGroups([]); return; }
    apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/members`)
      .then((res) => setPeople((res?.data?.members || []).filter((m) => m.status === 'active').map((m) => [m.ghii, m.ghii])))
      .catch((err) => { console.warn('appcat: the members could not be read', err); setPeople([]); });
    apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/groups`)
      .then((res) => setGroups((res?.data?.groups || []).map((g) => [g.id, `${g.name || g.id} (${(g.members || []).length})`])))
      .catch((err) => { console.warn('appcat: the groups could not be read', err); setGroups([]); });
  }, [orgId, ready, d.owner]);

  const act = async (fn, done) => {
    setBusy(true);
    try { await fn(); if (done) d.notice(done); load(); }
    catch (err) { d.notice((err && err.message) || x('mscRoles.failed'), 'error'); throw err; }
    finally { setBusy(false); }
  };
  // act has shown the refusal to the person; what follows a success does not run.
  const quiet = (p) => p.catch((err) => console.warn('appcat: a roles change was refused', err));

  if (st.state === 'hidden') return null;
  if (st.state === 'loading') return html`<${Note} kind="quiet" size="small" inline>…<//>`;
  if (st.state === 'error' || !s) return html`<${Note} kind="quiet" chapter inline>${x('mscRoles.loadFailed')}<//>`;
  const name = d.app.manifest?.name || d.filename;
  const link = () => quiet(act(() => apiPut(`${base}/services/${encodeURIComponent(service.trim())}`,
    { extension: extension.trim(), ...(address.trim() ? { address: address.trim() } : {}) }), x('mscRoles.linked'))
    .then(() => { setService(''); setAddress(''); }));

  return html`
    <${Note} kind="lead" chapter>${x(s.organism ? 'mscRoles.lead' : 'mscRoles.leadPersonal', { org: s.organism?.name || '' })}<//>
    ${s.services.map((svc) => html`<${Service} key=${svc.service} s=${svc} grants=${s.grants.filter((g) => g.service === svc.service)}
      people=${people} groups=${groups} base=${base} busy=${busy} act=${(fn, done) => quiet(act(fn, done))} />`)}
    <${SubHeading} level=${3}>${x('mscRoles.linkTitle')}<//>
    ${s.services.length ? null : html`<${Note} kind="hint">${x('mscRoles.none')}<//>`}
    <${Actions}>
      <${TextField} ariaLabel=${x('mscRoles.serviceName')} placeholder=${x('mscRoles.serviceName')} value=${service} onInput=${setService} />
      <${TextField} ariaLabel=${x('mscRoles.extensionName')} placeholder=${x('mscRoles.extensionName')} value=${extension} onInput=${setExtension} />
      <${TextField} ariaLabel=${x('mscRoles.addressLabel')} placeholder="https://prices.example" value=${address} onInput=${setAddress} />
      <${Action} soft disabled=${busy || !service.trim() || !extension.trim()} onClick=${link}>${x('mscRoles.link')}<//>
    <//>
    <${Note} kind="aside">${x('mscRoles.askAi', { app: name })}<//>`;
}
