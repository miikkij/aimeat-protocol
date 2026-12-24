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
 *   A network may ask to decide before the partner hands itself over ("Ask me before a handover", off by
 *   default; services/federation/network/handover-ask.ts). A handover that waits stands in the red decision
 *   box with the number of servers per role, and the network that handed over sees that it waits, or that
 *   the partner said no.
 * @structure HubAgreements({ net }) · Waiting() · HandoverWaits() · agreementLine() · activeDoors()
 * @usage html`<${HubAgreements} net=${net} />` inside HubNetwork (federation-tab.networks.js)
 * @version-history
 *   v1.2.0 — 2026-12-23 — "Ask me before a handover": the choice at the approval and on the row, the waiting handover with
 *     its accept and refuse, and what the partner decided on this network's own (security review portion 47).
 *   v1.1.0 — 2026-12-14 — Merging two networks (4.5): hand over, the moved count, withdraw the moved.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { dt } from './shared.js';
import { List, Row as ListRow, Name, Cell, Desc, Doors } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { Box, SettingBox } from '/components/Box.js';
import { Check } from '/components/Check.js';
import { Facts } from '/components/Facts.js';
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
  const [ask, setAsk] = useState(false);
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
      <${Check} checked=${ask} hint=${S('askHandoverHint', { network: a.partner.network })} onChange=${on => setAsk(on)}>${S('askHandover')}<//>
      <${Actions}>
        <${Action} small disabled=${busy || !Object.keys(chosen).length} onClick=${() => onApprove(a, chosen, ask)}>${S('approve')}<//>
        <${Action} small soft disabled=${busy} onClick=${() => onRefuse(a)}>${S('refuse')}<//>
      <//>
    <//>`;
}

/** A handover that waits for this network's decision: how many servers would join, in which roles. */
function HandoverWaits({ a, roles, busy, onAccept, onRefuseHandover }) {
  const w = a.handover_waits;
  const network = a.partner.network;
  const roleName = (id) => roles.find(r => r.id === id)?.name ?? id;
  const rows = w.servers.map(s => ({
    key: s.their_role, k: S('theirRole', { role: s.their_role }),
    v: s.role ? tn('admin.fed.agr.joinAs', s.count, { role: roleName(s.role) }) : tn('admin.fed.agr.notJoining', s.count),
  }));
  return html`
    <${Box} tone="decide">
      <b>${S('handoverTitle', { network, hub: a.partner.hub })}</b>
      ${' '}${w.counted_from === 'hub' ? tn('admin.fed.agr.handoverCount', w.joining, { since: dt(w.since) }) : S('handoverUncounted', { since: dt(w.since), n: w.joining })}
      ${rows.length ? html`<${Facts} rows=${rows} />` : null}
      <${Note} kind="meta">${S('handoverAcceptHint')}<//>
      <${Note} kind="meta">${S('handoverRefuseHint', { network })}<//>
      <${Actions}>
        <${Action} small disabled=${busy} onClick=${() => onAccept(a)}>${S('handoverAccept')}<//>
        <${Action} small soft disabled=${busy} onClick=${() => onRefuseHandover(a)}>${S('handoverRefuse')}<//>
      <//>
    <//>`;
}

/** What one agreement's row says; with a handover, which way it goes and how far the move is. */
function agreementLine(a, net) {
  const network = a.partner.network;
  const ours = Object.entries(a.our_map ?? {}).map(([theirs, mine]) => `${theirs} → ${mine}`).join(', ');
  const line = S('line', { network, hub: a.partner.hub, map: ours || S('noMap') });
  if (a.handed === 'out' && a.handover_answer?.state === 'waiting') return `${line} ${S('handedOutWaits', { network })}`;
  if (a.handed === 'out' && a.handover_answer?.state === 'refused') return `${line} ${S('handedOutRefused', { network, at: dt(a.handover_answer.at) })}`;
  if (a.handed === 'out' && !net.members.length) return `${line} ${S('handedOutDone', { network })}`;
  if (a.handed === 'out') return `${line} ${S('handedOut', { network, moved: net.moved ?? 0, members: net.members.length })}`;
  if (a.handed === 'in' && a.handover_waits) return `${line} ${S('handedInWaits', { network })}`;
  if (a.handed === 'in' && a.handover_decision?.state === 'refused') return `${line} ${S('handedInRefused', { network, at: dt(a.handover_decision.at) })}`;
  if (a.handed === 'in') return `${line} ${S('handedIn', { network })}`;
  return a.ask_handover && (a.state === 'active' || a.state === 'proposed') ? `${line} ${S('asksHandover', { network })}` : line;
}

/** What the page says after a decision on a handover; the other hub may learn it later, and then it says so. */
const decided = (key, network) => r => S(key, { network }) + (r?.data?.partner_told === false ? ' ' + S('toldLater') : '');

/** The choice "ask me before a handover", while neither network has handed itself over. */
function choiceDoor(a, busy, onChoice) {
  if (a.handed) return null;
  return html`<${Action} small soft disabled=${busy} onClick=${() => onChoice(a, !a.ask_handover)}>${S(a.ask_handover ? 'askHandoverOff' : 'askHandover')}<//>`;
}

/** The actions of an active agreement: hand this network over, withdraw the moved, end. */
function activeDoors(a, net, busy, { onHandOver, onRetire, onEnd, onChoice, onAccept }) {
  return html`
    ${choiceDoor(a, busy, onChoice)}
    ${a.handed === 'in' && a.handover_decision?.state === 'refused' ? html`<${Action} small disabled=${busy} onClick=${() => onAccept(a)}>${S('handoverAccept')}<//>` : null}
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
  const onApprove = useCallback((a, map, ask) => {
    confirm(S('confirmApprove', { network: a.partner.network }), () => run(() => api.approveNetworkAgreement(a.id, map, ask), S('approved')));
  }, [confirm, run]);
  const onChoice = useCallback((a, ask) => run(() => api.setHandoverChoice(a.id, ask),
    S(ask ? 'askHandoverIsOn' : 'askHandoverIsOff', { network: a.partner.network })), [run]);
  const onAccept = useCallback((a) => {
    confirm(S('confirmHandoverAccept', { network: a.partner.network }), () => run(() => api.acceptHandover(a.id), decided('handoverAccepted', a.partner.network)));
  }, [confirm, run]);
  const onRefuseHandover = useCallback((a) => run(() => api.refuseHandover(a.id), decided('handoverRefused', a.partner.network)), [run]);
  const onRefuse = useCallback((a) => run(() => api.refuseNetworkAgreement(a.id), S('refused')), [run]);
  const onEnd = useCallback((a) => {
    confirm(S('confirmEnd', { network: a.partner.network }), () => run(() => api.endNetworkAgreement(a.id), S('ended')), { danger: true });
  }, [confirm, run]);
  const onHandOver = useCallback((a) => {
    confirm(S('confirmHandOver', { network: a.partner.network }), () => run(() => api.handOverNetwork(a.id),
      r => S(r?.data?.agreement?.handover_answer?.state === 'waiting' ? 'handedOverWaits' : 'handedOver', { network: a.partner.network })), { danger: true });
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
      ${rest.filter(a => a.handover_waits).map(a => html`<${HandoverWaits} key=${'h' + a.id} a=${a} roles=${net.roles} busy=${busy} onAccept=${onAccept} onRefuseHandover=${onRefuseHandover} />`)}
      ${message ? html`<${Note} kind=${message.tone === 'warn' ? 'aside' : 'meta'}>${message.text}<//>` : null}
      <${List} cols="name-code-desc-doors" labels empty=${S('none')} head=${[S('colPartner'), S('colState'), S('colUntil'), '']}>
        ${rest.map(a => html`
          <${ListRow} key=${a.id}>
            <${Name} meta=${agreementLine(a, net)}>${a.partner.network}<//>
            <${Cell} meta><${Mark} kind="status" tone=${a.state === 'active' ? 'fine' : 'off'}>${S('state_' + a.state)}<//><//>
            <${Desc}>${dt(a.valid_until)}<//>
            <${Doors}>${a.state === 'active' ? activeDoors(a, net, busy, { onHandOver, onRetire, onEnd, onChoice, onAccept })
    : a.state === 'proposed' ? choiceDoor(a, busy, onChoice) : null}<//>
          <//>`)}
      <//>
      <${SettingBox} label=${S('askLabel')} pre>${S('ask', { network: net.id })}<//>
    <//>
    <${ConfirmUI} />`;
}
