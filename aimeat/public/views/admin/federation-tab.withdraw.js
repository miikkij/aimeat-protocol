/**
 * @file federation-tab.withdraw.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two dialogs of the Federation page that end what a server has here, and the list of
 *   servers that wait for a new code.
 *
 *   - WithdrawDialog: withdraw one membership, and choose whether the server may come back without a code
 *     (as always) or only with a new code (DELETE …/members/:nodeId?rejoin=).
 *   - RemoveServerDialog: stop peering with a server, or cut it off at once. It names the networks this
 *     server runs where that server is a member, each with a tick box that is off: what is ticked is
 *     withdrawn in the same step (DELETE /v1/federation/peers/:nodeId, withdraw_networks). It also says how
 *     many member accounts of that server's people are open here, with one tick box, off, that deactivates
 *     them in the same step (close_member_accounts).
 *   - NeedsNewCode: the servers a network withdrew "only with a new code", each with the act that makes
 *     that code.
 *
 *   The parts draw library components and pass them data; they write no class.
 * @structure WithdrawDialog({ network, node, busy, onClose, onWithdraw }) ·
 *   RemoveServerDialog({ node, emergency, memberAccounts, busy, onClose, onRemove }) · removedWords(data, emergency) ·
 *   NeedsNewCode({ net, busy, onCode })
 * @usage html`<${WithdrawDialog} network=${net} node=${id} busy=${busy} onClose=${close} onWithdraw=${(rejoin) => …} />`
 * @version-history
 *   v1.1.0 — 2026-12-23 — RemoveServerDialog: the member accounts of the server's people (security review portion 46).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { dt } from './shared.js';
import { Modal } from '/components/Modal.js';
import { Action, Loud } from '/components/Action.js';
import { Check } from '/components/Check.js';
import { List, Row as ListRow, Name, Cell, Desc, Doors } from '/components/List.js';
import { Note } from '/components/Note.js';
import { Space, Stack } from '/components/Layout.js';
import { swallowed } from '/js/swallowed.js';
import * as api from '/js/services/admin.js';

const W = (key, params) => t('admin.fed.net.wd.' + key, params);
const R = (key, params) => t('admin.fed.remove.' + key, params);

export function WithdrawDialog({ network, node, busy, onClose, onWithdraw }) {
  const [rejoin, setRejoin] = useState('any');
  return html`
    <${Modal} open onClose=${onClose} title=${W('title', { network: network.name })}
      footer=${html`
        <${Action} onClick=${onClose}>${t('common.cancel')}<//>
        <${Loud} control danger disabled=${busy} onClick=${() => onWithdraw(rejoin)}>${W('go')}<//>`}>
      <${Stack} gap="medium">
        <${Note} kind="caption" size="large">${t('admin.fed.net.confirmWithdraw', { node })}<//>
        <${Check} radio name="fed-rejoin" checked=${rejoin === 'any'} hint=${W('anyHint')} onChange=${() => setRejoin('any')}>${W('any')}<//>
        <${Check} radio name="fed-rejoin" checked=${rejoin === 'new_code'} hint=${W('newCodeHint')} onChange=${() => setRejoin('new_code')}>${W('newCode')}<//>
      <//>
    <//>`;
}

/** What a removal's answer says: the removal, and the memberships that ended or still hold. */
export function removedWords(data, emergency) {
  const named = (list) => list.map(n => n.name).join(', ');
  const still = data?.networks_still_member ?? [];
  const parts = [t(emergency ? 'admin.fed.done.cutOff' : 'admin.fed.done.depeered') + '.'];
  if (data?.networks_withdrawn?.length) parts.push(R('withdrawn', { networks: data.networks_withdrawn.join(', ') }));
  if (still.length) parts.push(R('still', { networks: named(still) }));
  if (data?.member_accounts_closed) parts.push(R('accountsClosed', { n: data.member_accounts_closed }));
  if (data?.member_accounts_open) parts.push(R('accountsOpen', { n: data.member_accounts_open }));
  return parts.join(' ');
}

export function RemoveServerDialog({ node, emergency, memberAccounts = 0, busy, onClose, onRemove }) {
  const [closeAccounts, setCloseAccounts] = useState(false);
  /** The networks this server runs where `node` holds a membership now; null while they are read. */
  const [networks, setNetworks] = useState(null);
  const [unread, setUnread] = useState(false);
  const [chosen, setChosen] = useState([]);
  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const r = await api.getNetworks();
        const now = Date.now();
        const mine = (r?.data?.hub ?? []).flatMap(net => {
          const m = net.members.find(x => x.node_id === node && Date.parse(x.expires_at) > now);
          return m ? [{ id: net.id, name: net.name, role: net.roles.find(x => x.id === m.role)?.name ?? m.role }] : [];
        });
        if (!gone) setNetworks(mine);
      } catch (e) { swallowed('federation-remove', e); if (!gone) { setNetworks([]); setUnread(true); } }
    })();
    return () => { gone = true; };
  }, [node]);
  const pick = (id, on) => setChosen(list => (on ? [...list, id] : list.filter(x => x !== id)));
  return html`
    <${Modal} open onClose=${onClose} title=${R(emergency ? 'titleCut' : 'title', { node })}
      footer=${html`
        <${Action} onClick=${onClose}>${t('common.cancel')}<//>
        <${Loud} control danger disabled=${busy || networks === null} onClick=${() => onRemove(chosen, closeAccounts)}>${t(emergency ? 'admin.fed.peers.cutOff' : 'admin.fed.peers.depeer')}<//>`}>
      <${Stack} gap="medium">
        <${Note} kind="caption" size="large">${t(emergency ? 'admin.fed.confirm.cutOff' : 'admin.fed.confirm.depeer', { node })}<//>
        ${networks === null ? html`<${Note} kind="loading" />` : null}
        ${unread ? html`<${Note} kind="aside">${R('unread')}<//>` : null}
        ${networks?.length ? html`
          <${Note} kind="caption" size="large">${R('memberOf')}<//>
          ${networks.map(n => html`
            <${Check} key=${n.id} checked=${chosen.includes(n.id)} hint=${R('withdrawHint', { role: n.role })}
              onChange=${on => pick(n.id, on)}>${R('withdrawFrom', { network: n.name })}<//>`)}` : null}
        ${memberAccounts ? html`
          <${Note} kind="caption" size="large">${R('accounts', { node, n: memberAccounts })}<//>
          <${Check} checked=${closeAccounts} hint=${R('closeAccountsHint')} onChange=${setCloseAccounts}>${R('closeAccounts', { n: memberAccounts })}<//>` : null}
      <//>
    <//>`;
}

/** The servers `net` withdrew "only with a new code". `onCode(node, role)` makes the code that lets one back. */
export function NeedsNewCode({ net, busy, onCode }) {
  const list = net.needs_new_code ?? [];
  if (!list.length) return null;
  return html`
    <${Space} above="medium">
      <${Note} kind="caption">${W('listTitle')}<//>
      <${List} cols="name-code-desc-doors" labels head=${[t('admin.fed.net.colNode'), W('colLastRole'), W('colWithdrawn'), '']}>
        ${list.map(x => {
    const role = net.roles.find(r => r.id === x.role);
    return html`
          <${ListRow} key=${x.node_id}>
            <${Name} asKey>${x.node_id}<//>
            <${Cell} meta>${role?.name ?? x.role}<//>
            <${Desc}>${dt(x.withdrawn_at)}<//>
            <${Doors}>
              <${Action} small disabled=${busy || !net.roles.length} onClick=${() => onCode(x.node_id, role?.id ?? net.roles[0].id)}>${W('codeFor')}<//>
            <//>
          <//>`; })}
      <//>
    <//>`;
}
