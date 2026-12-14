/**
 * @file federation-tab.agreements.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A network's agreements with other networks, under the network on section 08 of the
 *   Federation page (federation phase 4, 4.4; routes/federation-peer/agreements.ts). Proposing is done
 *   in chat (aimeat_network_agreement): this part shows the agreements and holds the decisions that need
 *   a screen. A proposal from another hub waits in the red decision box: for each role of the other
 *   network, the role it gets here, then approve or refuse. An active agreement can be ended, or this
 *   network handed over to the partner (4.5, agreement-handover.ts); after a handover the row says how
 *   many members have moved, and the moved memberships are withdrawn with one press. Its own read,
 *   refreshed on the federation live event.
 *
 *   The parts draw library components and pass them data; they write no class.
 * @structure HubAgreements({ net }) · Waiting() · agreementLine() · activeDoors()
 * @usage html`<${HubAgreements} net=${net} />` inside HubNetwork (federation-tab.networks.js)
 * @version-history
 *   v1.1.0 — 2026-12-14 — Merging two networks (4.5): hand over, the moved count, withdraw the moved.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { dt } from './shared.js';
import { List, Row as ListRow, Name, Cell, Desc, Doors } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { Box, SettingBox } from '/components/Box.js';
import { Select } from '/components/Select.js';
import { Space, Row as Line } from '/components/Layout.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';
import { useConfirm } from '/components/Modal.js';
import { swallowed } from '/js/swallowed.js';
import * as api from '/js/services/admin.js';

const S = (key, params) => t('admin.fed.agr.' + key, params);
const NONE = '';

/** The other network's roles a waiting proposal names: the roles its own map gives our roles. */
const partnerRoles = (a) => [...new Set(Object.values(a.their_map ?? {}))];

/** A proposal that waits: one choice per role of the other network, then approve or refuse. */
function Waiting({ a, roles, busy, onApprove, onRefuse }) {
  const [map, setMap] = useState(() => Object.fromEntries(partnerRoles(a).map(r => [r, roles.some(x => x.id === r) ? r : NONE])));
  const chosen = Object.fromEntries(Object.entries(map).filter(([, v]) => v));
  return html`
    <${Box} tone="decide">
      <b>${S('waitsTitle', { hub: a.partner.hub, network: a.partner.network })}</b>
      ${' '}${S('waitsBody', { until: dt(a.valid_until), key: a.partner.hub_key.slice(0, 12) })}
      ${partnerRoles(a).map(r => html`
        <${Line} key=${r} gap="small">
          <${Note} kind="meta">${S('theirRole', { role: r })}<//>
          <${Select} fit value=${map[r]} ariaLabel=${S('theirRole', { role: r })}
            options=${[[NONE, S('noRole')], ...roles.map(x => [x.id, x.name])]} onChange=${v => setMap(m => ({ ...m, [r]: v }))} />
        <//>`)}
      <${Actions}>
        <${Action} small disabled=${busy || !Object.keys(chosen).length} onClick=${() => onApprove(a, chosen)}>${S('approve')}<//>
        <${Action} small soft disabled=${busy} onClick=${() => onRefuse(a)}>${S('refuse')}<//>
      <//>
    <//>`;
}

/** What one agreement's row says; with a handover, which way it goes and how far the move is. */
function agreementLine(a, net) {
  const ours = Object.entries(a.our_map ?? {}).map(([theirs, mine]) => `${theirs} → ${mine}`).join(', ');
  const line = S('line', { network: a.partner.network, hub: a.partner.hub, map: ours || S('noMap') });
  if (a.handed === 'out' && !net.members.length) return `${line} ${S('handedOutDone', { network: a.partner.network })}`;
  if (a.handed === 'out') return `${line} ${S('handedOut', { network: a.partner.network, moved: net.moved ?? 0, members: net.members.length })}`;
  if (a.handed === 'in') return `${line} ${S('handedIn', { network: a.partner.network })}`;
  return line;
}

/** The actions of an active agreement: hand this network over, withdraw the moved, end. */
function activeDoors(a, net, busy, { onHandOver, onRetire, onEnd }) {
  return html`
    ${!a.handed ? html`<${Action} small soft disabled=${busy} onClick=${() => onHandOver(a)}>${S('handOver')}<//>` : null}
    ${a.handed === 'out' && (net.moved ?? 0) > 0 ? html`<${Action} small disabled=${busy} onClick=${() => onRetire(a)}>${S('retire', { n: net.moved })}<//>` : null}
    <${Action} small tone="danger" disabled=${busy} onClick=${() => onEnd(a)}>${S('end')}<//>`;
}

/** The agreements of one network this node runs. */
export function HubAgreements({ net }) {
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const { confirm, ConfirmUI } = useConfirm();
  const load = useCallback(async () => {
    try {
      const r = await api.getNetworkAgreements(net.id);
      setList(r?.data?.agreements ?? []);
    } catch (e) { swallowed('federation-agreements', e); setList([]); }
  }, [net.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['federation'], () => load()), [load]);
  const run = useCallback(async (fn, ok) => {
    setBusy(true); setMessage(null);
    try { const r = await fn(); setMessage({ tone: 'ok', text: typeof ok === 'function' ? ok(r) : ok }); await load(); }
    catch (e) { swallowed('federation-agreements', e); setMessage({ tone: 'warn', text: e.message }); }
    finally { setBusy(false); }
  }, [load]);
  const onApprove = useCallback((a, map) => {
    confirm(S('confirmApprove', { network: a.partner.network }), () => run(() => api.approveNetworkAgreement(a.id, map), S('approved')));
  }, [confirm, run]);
  const onRefuse = useCallback((a) => run(() => api.refuseNetworkAgreement(a.id), S('refused')), [run]);
  const onEnd = useCallback((a) => {
    confirm(S('confirmEnd', { network: a.partner.network }), () => run(() => api.endNetworkAgreement(a.id), S('ended')), { danger: true });
  }, [confirm, run]);
  const onHandOver = useCallback((a) => {
    confirm(S('confirmHandOver', { network: a.partner.network }), () => run(() => api.handOverNetwork(a.id), S('handedOver')), { danger: true });
  }, [confirm, run]);
  const onRetire = useCallback((a) => {
    confirm(S('confirmRetire', { n: net.moved ?? 0 }), () => run(() => api.retireMovedMembers(a.id),
      r => S('retired', { n: r?.data?.withdrawn ?? 0, left: r?.data?.remaining ?? 0 })), { danger: true });
  }, [confirm, run, net.moved]);
  if (!list) return null;
  const waiting = list.filter(a => a.state === 'asked');
  const rest = list.filter(a => a.state !== 'asked');
  return html`
    <${Space} above="medium">
      ${waiting.map(a => html`<${Waiting} key=${a.id} a=${a} roles=${net.roles} busy=${busy} onApprove=${onApprove} onRefuse=${onRefuse} />`)}
      ${message ? html`<${Note} kind=${message.tone === 'warn' ? 'aside' : 'meta'}>${message.text}<//>` : null}
      <${List} cols="name-code-desc-doors" labels empty=${S('none')} head=${[S('colPartner'), S('colState'), S('colUntil'), '']}>
        ${rest.map(a => html`
          <${ListRow} key=${a.id}>
            <${Name} meta=${agreementLine(a, net)}>${a.partner.network}<//>
            <${Cell} meta><${Mark} kind="status" tone=${a.state === 'active' ? 'fine' : 'off'}>${S('state_' + a.state)}<//><//>
            <${Desc}>${dt(a.valid_until)}<//>
            <${Doors}>${a.state === 'active' ? activeDoors(a, net, busy, { onHandOver, onRetire, onEnd }) : null}<//>
          <//>`)}
      <//>
      <${SettingBox} label=${S('askLabel')} pre>${S('ask', { network: net.id })}<//>
    <//>
    <${ConfirmUI} />`;
}
