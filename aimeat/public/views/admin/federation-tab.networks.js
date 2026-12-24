/**
 * @file federation-tab.networks.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 08 of the Federation page: the networks this node runs as hub and the networks
 *   it belongs to (federation phase 1, decisions P3, P4, P6, P7, P13 of 2026-12-13). The work itself is
 *   done in chat (aimeat_federation_network); this section shows what happened and holds the three
 *   controls that need a screen: making a one-time code for a role (shown once, with the line the other
 *   node's operator pastes to their AI), withdrawing a member, and syncing now.
 *
 *   The parts draw library components and pass them data; they write no class.
 * @structure Networks() · HubNetwork() · memberLine() · MemberNetwork() · handoverNote() · CodeShown()
 * @usage Imported by views/admin/federation-tab.js.
 * @version-history
 *   2026-12-23 — Withdrawing asks whether the server may come back without a code, and the servers that need a new one are
 *     listed (federation-tab.withdraw.js); publishing shows what differs first (federation-tab.publish.js); a member says when
 *     the network that takes over its own has yet to decide (security review portion 47).
 *   2026-12-23 — A network this node belongs to says which of the hub's documents this node could not take, and since when (security review portion 47).
 *   2026-12-15 — A network this node runs says how many messages its hub passed on between members today, and how many came back refused (federation phase 5.1).
 *   2026-12-14 — A member that moved to the network this one was handed over to has a mark (4.5).
 *   2026-12-14 — A network's agreements under the network this node runs (federation-tab.agreements.js), and a
 *     member's links across an agreement say the other network's role (federation phase 4, 4.4).
 *   v1.1.0 — 2026-12-13 — A hub's member row says its version, the rules it holds and when it last synced,
 *     with a mark when it is behind or not healthy, and the network says how many are behind and which
 *     AIMEAT group it is tied to (federation phase 3, V8 and V9).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { dt } from './shared.js';
import { Section } from '/components/Section.js';
import { List, Row as ListRow, Name, Cell, Desc, Doors } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { SettingBox } from '/components/Box.js';
import { Select } from '/components/Select.js';
import { Stack, Space, Row as Line } from '/components/Layout.js';
import { SubHeading } from '/components/SubHeading.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';
import { swallowed } from '/js/swallowed.js';
import * as api from '/js/services/admin.js';
import { HubAgreements } from './federation-tab.agreements.js';
import { PublishDialog } from './federation-tab.publish.js';
import { WithdrawDialog, NeedsNewCode } from './federation-tab.withdraw.js';

const S = (key, params) => t('admin.fed.net.' + key, params);

/** The code, once, and the line the joining node's operator gives their own AI. */
function CodeShown({ shown, roleName, onClose }) {
  const paste = S('paste', { hub: shown.hub_url, code: shown.code, role: roleName });
  return html`
    <${Space} above="medium">
      <${SettingBox} label=${shown.for_node ? S('codeLabelFor', { role: roleName, node: shown.for_node, until: dt(shown.expires_at) }) : S('codeLabel', { role: roleName, until: dt(shown.expires_at) })} pre>${paste}<//>
      <${Actions}>
        <${Action} small copy=${paste}>${S('copy')}<//>
        <${Action} small soft onClick=${onClose}>${S('close')}<//>
      <//>
      <${Note}>${S('codeOnce')}<//>
    <//>`;
}

/** How a member stands, as the hub sees it (member_status): its version, the rules it holds, and marks. */
function memberLine(net, m) {
  const s = (net.member_status ?? []).find(x => x.node_id === m.node_id);
  const meta = S('memberMeta', {
    url: m.node_url, version: s?.software_version ?? S('unknown'),
    rules: s?.rules_version ?? S('unknown'), synced: s?.last_sync_at ? dt(s.last_sync_at) : S('never'),
  });
  const marks = [];
  if (s?.rules_behind) marks.push(html`<${Mark} key="r" tone="coral">${S('rulesBehind')}<//>`);
  if ((s?.versions_behind ?? 0) > 0) marks.push(html`<${Mark} key="v" tone="coral">${S('versionsBehind', { n: s.versions_behind })}<//>`);
  if (s?.health && s.health !== 'active') marks.push(html`<${Mark} key="h" tone="dim">${S('health_' + s.health)}<//>`);
  if (m.moved_to) marks.push(html`<${Mark} key="m" tone="dim">${S('movedTo', { to: m.moved_to })}<//>`);
  return { meta, marks };
}

function HubNetwork({ net, busy, onInvite, onWithdraw, onPublish, shown, onCloseCode }) {
  const [role, setRole] = useState(net.roles[0]?.id ?? '');
  const behind = net.behind ?? [];
  return html`
    <${Space} above="large">
      <${SubHeading}>${net.name} <${Mark} tone="sun">${S('hub')}<//><//>
      <${Note} kind="meta">${S('hubFacts', { id: net.id, version: net.rules_version, members: net.members.length, withdrawn: net.withdrawn })}<//>
      <${Note} kind="meta">${behind.length ? S('behindCount', { n: behind.length }) : S('allCurrent')}
        ${' · '}${net.distribution_group ? S('groupFacts', { group: net.distribution_group }) : S('noGroup')}<//>
      <${Note} kind="meta">${S('relayedToday', { n: net.relayed_today?.relayed ?? 0, refused: net.relayed_today?.refused ?? 0 })}<//>
      <${List} cols="name-code-desc-doors" labels empty=${S('noMembers')}
        head=${[S('colNode'), S('colRole'), S('colUntil'), '']}>
        ${net.members.map(m => { const line = memberLine(net, m); return html`
          <${ListRow} key=${m.node_id}>
            <${Name} asKey meta=${line.meta} marks=${line.marks}>${m.node_id}<//>
            <${Cell} meta>${net.roles.find(r => r.id === m.role)?.name ?? m.role}<//>
            <${Desc}>${dt(m.expires_at)}<//>
            <${Doors}>
              <${Action} small tone="danger" disabled=${busy} onClick=${() => onWithdraw(net, m.node_id)}>${S('withdraw')}<//>
            <//>
          <//>`; })}
      <//>
      <${NeedsNewCode} net=${net} busy=${busy} onCode=${(node, r) => onInvite(net.id, r, node)} />
      <${Space} above="medium">
        <${Line} gap="small">
          <${Select} fit value=${role} ariaLabel=${S('role')} onChange=${setRole}
            options=${net.roles.map(r => [r.id, `${r.name} (${r.tier})`])} />
          <${Action} small disabled=${busy || !role} onClick=${() => onInvite(net.id, role)}>${S('makeCode')}<//>
          <${Action} small soft disabled=${busy} onClick=${() => onPublish(net)}>${S('publish')}<//>
        <//>
        <${Note} kind="meta">${S('rolesWhere')}<//>
      <//>
      ${shown && shown.network === net.id
    ? html`<${CodeShown} shown=${shown} roleName=${net.roles.find(r => r.id === shown.role)?.name ?? shown.role} onClose=${onCloseCode} />` : null}
      <${HubAgreements} net=${net} />
    <//>`;
}

/** Why this server did not join the network its own was handed over to: it is not decided yet, or a refusal. */
function handoverNote(r) {
  if (r.code === 'HANDOVER_WAITS') return S('handoverWaits', { at: dt(r.at) });
  if (r.code === 'HANDOVER_REFUSED') return S('handoverNotTaken', { at: dt(r.at) });
  return S('handoverRefused', { code: r.code, message: r.message, at: dt(r.at) });
}

function MemberNetwork({ net }) {
  const live = net.connections.filter(c => !c.dropped);
  return html`
    <${Space} above="large">
      <${SubHeading}>${net.name ?? net.id} <${Mark} tone="dim">${S('member')}<//><//>
      <${Note} kind="meta">${S('memberFacts', { hub: net.hub, role: net.role_name ?? net.role, until: dt(net.expires_at), version: net.rules_version })}<//>
      <${List} cols="name-code-desc" labels empty=${S('noConnections')}
        head=${[S('colNode'), S('colRole'), S('colSince')]}>
        ${net.connections.map(c => html`
          <${ListRow} key=${c.node_id}>
            <${Name} asKey marks=${c.dropped ? [html`<${Mark} key="d" tone="dim">${S('dropped_' + c.dropped)}<//>`] : []}>${c.node_id}<//>
            <${Cell} meta>${c.agreement ? S('acrossRole', { theirs: c.partner_role, mine: c.role_name ?? c.role }) : (c.role_name ?? c.role)}<//>
            <${Desc}>${dt(c.since)}<//>
          <//>`)}
      <//>
      <${Note} kind="meta">${S('connectedCount', { n: live.length })}${(net.agreements ?? []).length ? ' · ' + S('agreementsCount', { n: net.agreements.filter(a => !a.ended).length }) : ''}<//>
      ${(net.agreements ?? []).filter(a => a.handover_refused).map(a => html`
        <${Note} key=${a.id} kind="aside">${handoverNote(a.handover_refused)}<//>`)}
      ${Object.entries(net.documents_refused ?? {}).map(([kind, r]) => html`
        <${Note} key=${kind} kind="aside">${S('documentRefused_' + kind, { code: r.code, message: r.message, at: dt(r.at) })}<//>`)}
    <//>`;
}

/** Section 08: networks. Its own read, refreshed on the federation live event. */
export function Networks() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [shown, setShown] = useState(null);
  /** The withdrawal being decided ({ net, node }) and the network whose roles are being published. */
  const [leaving, setLeaving] = useState(null);
  const [publishing, setPublishing] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await api.getNetworks();
      setData(r?.data ?? { hub: [], member: [] });
      setFailed(null);
    } catch (e) { swallowed('federation-networks', e); setFailed(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['federation'], () => load()), [load]);

  const run = useCallback(async (fn, ok) => {
    setBusy(true); setMessage(null);
    try { const r = await fn(); if (ok) setMessage({ tone: 'ok', text: ok }); await load(); return r; }
    catch (e) { swallowed('federation-networks', e); setMessage({ tone: 'warn', text: e.message }); return null; }
    finally { setBusy(false); }
  }, [load]);

  const onInvite = useCallback(async (network, role, node) => {
    const r = await run(() => api.inviteToNetwork(network, role, undefined, node));
    if (r?.data?.code) setShown({ ...r.data, ...(node ? { for_node: node } : {}) });
  }, [run]);
  const onWithdraw = useCallback(async (rejoin) => {
    const { net, node } = leaving;
    await run(() => api.withdrawNetworkMember(net.id, node, rejoin), S(rejoin === 'new_code' ? 'withdrawnNewCode' : 'withdrawn', { node }));
    setLeaving(null);
  }, [leaving, run]);
  const onPublished = useCallback(() => { setPublishing(null); setMessage({ tone: 'ok', text: S('published') }); load(); }, [load]);
  const onSync = useCallback(() => run(() => api.syncNetworks(), S('synced')), [run]);

  const none = data && !data.hub.length && !data.member.length;
  return html`
    <${Section} id="adm-fed-08" num="08" title=${S('title')}
      doors=${data?.member?.length ? html`<${Action} small soft disabled=${busy} onClick=${onSync}>${S('sync')}<//>` : null}>
      <${Note} kind="lead">${S('lead')}<//>
      ${failed && !data ? html`<${Note} kind="aside">${failed}<//>` : null}
      ${message ? html`<${Note} kind=${message.tone === 'warn' ? 'aside' : 'meta'}>${message.text}<//>` : null}
      ${none ? html`
        <${Stack}>
          <${Note} kind="quiet">${S('empty')}<//>
          <${SettingBox} label=${S('emptyAskLabel')} pre>${S('emptyAsk')}<//>
        <//>` : null}
      ${(data?.hub ?? []).map(net => html`<${HubNetwork} key=${'h' + net.id} net=${net} busy=${busy} shown=${shown}
        onInvite=${onInvite} onWithdraw=${(n, node) => setLeaving({ net: n, node })} onPublish=${setPublishing} onCloseCode=${() => setShown(null)} />`)}
      ${(data?.member ?? []).map(net => html`<${MemberNetwork} key=${'m' + net.id} net=${net} />`)}
    <//>
    ${leaving ? html`<${WithdrawDialog} key=${leaving.node} network=${leaving.net} node=${leaving.node} busy=${busy}
      onClose=${() => setLeaving(null)} onWithdraw=${onWithdraw} />` : null}
    ${publishing ? html`<${PublishDialog} key=${publishing.id} net=${publishing} onClose=${() => setPublishing(null)} onDone=${onPublished} />` : null}`;
}
