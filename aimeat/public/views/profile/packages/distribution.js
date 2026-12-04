/**
 * @file public/views/profile/packages/distribution.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Packages page's Distribution section: the owner's AIMEAT groups on a package
 *   repository, the lists of AIMEATs that their private packages are distributed to (wish-private-
 *   packages-distributed-to-aimeat-groups-seen-in-get-ap, C). Make, rename and delete a group; add and
 *   remove an AIMEAT; distribute a package to a group and stop it; per AIMEAT, which version of each
 *   package it last pulled from here and until when it gets updates. The same as the MCP tool
 *   aimeat_package_distribution and /v1/package-distribution/groups.
 *
 *   NOTHING IS READ FROM AN AIMEAT. "Last pulled" is what this repository served it; the page never
 *   says what the AIMEAT has installed now.
 * @structure DistributionSection({ num, own }) — its own reads (groups, the opened group), re-read on
 *   the live update; GroupPanel, MemberForm and DistributeForm under an opened group.
 * @usage html`<${DistributionSection} num="03" own=${ownPackages} />`
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback } from 'preact/hooks';
const html = htm.bind(h);
import { date } from '/js/format.js';
import { apiGet, apiPost, apiPatch, apiDelete, apiPut } from '/js/api.js';
import { refusalMessage } from '/js/refusal-words.js';
import { FoldSection } from '/components/FoldSection.js';
import { Hint } from '/components/Hint.js';
import { Note } from '/components/Note.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Action, Actions } from '/components/Action.js';
import { List, Row, Name, Desc, Cell, Doors, Panel } from '/components/List.js';
import { Fields } from '/components/Field.js';
import { x } from './frame.js';

const BASE = '/v1/package-distribution/groups';
const day = (iso) => (iso ? date(iso) : '');
const until = (iso) => (iso ? x('dist.until', { date: day(iso) }) : x('dist.continues'));

/** One opened group: its packages, its AIMEATs and the two forms. */
function GroupPanel({ group, own, reload, say, confirm }) {
  const [detail, setDetail] = useState(null);
  const [node, setNode] = useState({ id: '', url: '', key: '' });
  const [pick, setPick] = useState({ pkg: '', end: '' });
  const [name, setName] = useState(group.name);
  const [busy, setBusy] = useState('');
  const load = useCallback(() => apiGet(`${BASE}/${encodeURIComponent(group.id)}`).then((r) => setDetail(r.data || r)).catch((e) => say(refusalMessage(e), true)), [group.id, say]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const handler = () => load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  const run = async (what, fn, done) => {
    setBusy(what);
    try { await fn(); if (done) say(done); await load(); reload(); } catch (e) { say(refusalMessage(e), true); } finally { setBusy(''); }
  };
  const one = `${BASE}/${encodeURIComponent(group.id)}`;
  const privateOwn = own.filter((p) => p.visibility === 'private');
  const pkgName = (id) => detail?.packages.find((p) => p.package_group_id === id)?.name || id;

  return html`
    <${Panel}>
      <${Fields} beside>
        <${TextField} label=${x('dist.nameK')} value=${name} maxLength=${120} onInput=${setName} />
        <${Action} small disabled=${busy === 'rename' || !name.trim() || name === group.name}
          onClick=${() => run('rename', () => apiPatch(one, { name: name.trim() }), x('dist.renamed'))}>${x('dist.rename')}<//>
      <//>
      ${!detail ? html`<${Note} kind="quiet">${x('dist.loading')}<//>` : html`
        <${List} cols="name-desc-doors" head=${[x('dist.colPackage'), x('dist.colUpdates'), '']} empty=${x('dist.noPackages')}>
          ${detail.packages.map((p) => html`
            <${Row} key=${p.package_group_id}>
              <${Name} meta=${p.package_group_id}>${p.name}<//>
              <${Desc}>${until(p.updates_until)}<//>
              <${Doors}><${Action} small soft disabled=${!!busy}
                onClick=${() => confirm(x('dist.stopAsk', { name: p.name }), () => run('stop', () => apiDelete(`${one}/packages/${encodeURIComponent(p.package_group_id)}`), x('dist.stopped')), { title: x('dist.stop'), danger: true })}>${x('dist.stop')}<//><//>
            <//>`)}
        <//>
        <${Fields} beside>
          <${Select} label=${x('dist.pickPackage')} value=${pick.pkg} onChange=${(v) => setPick({ ...pick, pkg: v })}
            options=${[['', x('dist.choose')], ...privateOwn.map((p) => [p.packageGroupId, p.name])]} />
          <${TextField} label=${x('dist.endK')} type="date" value=${pick.end} onInput=${(v) => setPick({ ...pick, end: v })} />
          <${Action} small disabled=${!pick.pkg || busy === 'distribute'}
            onClick=${() => run('distribute', () => apiPut(`${one}/packages/${encodeURIComponent(pick.pkg)}`, { updates_until: pick.end ? new Date(`${pick.end}T23:59:59Z`).toISOString() : null }), x('dist.distributed'))}>${x('dist.distribute')}<//>
        <//>
        ${privateOwn.length ? html`<${Hint}>${x('dist.endHint')}<//>` : html`<${Hint}>${x('dist.noPrivate')}<//>`}

        <${List} cols="name-desc-doors" head=${[x('dist.colAimeat'), x('dist.colPulled'), '']} empty=${x('dist.noMembers')}>
          ${detail.members.map((m) => html`
            <${Row} key=${m.node_id}>
              <${Name} meta=${m.node_url || ''}>${m.node_id}<//>
              <${Desc}>${m.packages.map((p) => html`<div key=${p.package_group_id}>${x('dist.pulledLine', {
                name: pkgName(p.package_group_id),
                version: p.last_pulled_version ? x('dist.pulled', { version: p.last_pulled_version, date: day(p.last_pulled_at) }) : x('dist.notPulled'),
                updates: until(p.updates_until),
              })}</div>`)}<//>
              <${Doors}><${Action} small soft disabled=${!!busy}
                onClick=${() => confirm(x('dist.removeAsk', { node: m.node_id }), () => run('remove', () => apiDelete(`${one}/members/${encodeURIComponent(m.node_id)}`), x('dist.removed')), { title: x('dist.remove'), danger: true })}>${x('dist.remove')}<//><//>
            <//>`)}
        <//>
        <${Fields} beside>
          <${TextField} label=${x('dist.nodeIdK')} value=${node.id} placeholder="aimeat-customer-001" onInput=${(v) => setNode({ ...node, id: v.trim() })} />
          <${TextField} label=${x('dist.nodeUrlK')} value=${node.url} placeholder="https://" onInput=${(v) => setNode({ ...node, url: v.trim() })} />
          <${TextField} label=${x('dist.nodeKeyK')} value=${node.key} code onInput=${(v) => setNode({ ...node, key: v.trim() })} />
        <//>
        <${Actions}>
          <${Action} small disabled=${!node.id || busy === 'add'}
            onClick=${() => run('add', () => apiPost(`${one}/members`, { node_id: node.id, ...(node.url ? { url: node.url } : {}), ...(node.key ? { public_key: node.key } : {}) }), x('dist.added'))
              .then(() => setNode({ id: '', url: '', key: '' }))}>${x('dist.add')}<//>
          <${Action} small soft disabled=${!!busy}
            onClick=${() => confirm(x('dist.deleteAsk', { name: group.name }), () => run('delete', () => apiDelete(one), x('dist.deleted')), { title: x('dist.delete'), danger: true })}>${x('dist.delete')}<//>
        <//>
        <${Hint}>${x('dist.addHint')}<//>`}
    <//>`;
}

export function DistributionSection({ num, own, open, onToggle, say, confirm }) {
  const [groups, setGroups] = useState(null);
  const [opened, setOpened] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  // A failed read says why; the list stays as it was, never an empty list that looks like "no groups".
  const load = useCallback(() => apiGet(BASE).then((r) => setGroups((r.data || r).groups || [])).catch((e) => say(refusalMessage(e), true)), [say]);
  useEffect(() => { if (open) load(); }, [open, load]);
  useEffect(() => {
    const handler = () => { if (open) load(); };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [open, load]);
  const create = async () => {
    setBusy(true);
    try {
      const r = await apiPost(BASE, { name: name.trim() });
      setName('');
      await load();
      setOpened((r.data || r).group?.id || '');
    } catch (e) { say(refusalMessage(e), true); } finally { setBusy(false); }
  };
  return html`
    <${FoldSection} id="pk-dist" num=${num} title=${x('dist.title')} sub=${x('dist.sub')} open=${open} onToggle=${onToggle}>
      <${Note} kind="lead">${x('dist.intro')}<//>
      ${groups === null ? html`<${Note} kind="quiet">${x('dist.loading')}<//>` : html`
        <${List} cols="name-desc-doors" head=${[x('dist.colGroup'), x('dist.colHolds'), '']} empty=${x('dist.empty')}>
          ${groups.map((g) => html`
            <${Row} key=${g.id} open=${opened === g.id} onToggle=${() => setOpened(opened === g.id ? '' : g.id)}>
              <${Name} onOpen=${() => setOpened(opened === g.id ? '' : g.id)} meta=${g.single_node ? x('dist.single') : ''}>${g.name}<//>
              <${Desc}>${x('dist.holds', { members: g.members, packages: g.packages.length })}<//>
              <${Cell} />
            <//>
            ${opened === g.id ? html`<${GroupPanel} key=${'p' + g.id} group=${g} own=${own} reload=${load} say=${say} confirm=${confirm} />` : null}`)}
        <//>
        <${Fields} beside>
          <${TextField} label=${x('dist.newK')} value=${name} maxLength=${120} placeholder=${x('dist.newPlaceholder')} onInput=${setName} onEnter=${() => name.trim() && create()} />
          <${Action} small disabled=${busy || !name.trim()} onClick=${create}>${x('dist.create')}<//>
        <//>`}
    <//>`;
}
