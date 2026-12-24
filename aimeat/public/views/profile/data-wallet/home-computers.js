/**
 * @file public/views/profile/data-wallet/home-computers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data wallet's list of the person's home computers: computers of theirs whose AIMEAT
 *   joined this one through a connection the computer opens (services/home-link/). A row says the
 *   computer's name and identifier, when it was allowed and whether it is connected now; Remove ends the
 *   join at both ends. Read with GET /v1/home-computers, removed with DELETE /v1/home-computers/{id}.
 *   A computer whose account the person let act in their account here has a box under the list: what it
 *   may do (PATCH /v1/home-computers/{id}/account) and the end of the permission (DELETE).
 *   Read again on the change domain `home-computers`, never on a timer.
 * @structure useHomeComputers({ federated, confirm, toast }) · homeComputersCount(hc) · secHomeComputers(ctx, num)
 * @usage const homes = useHomeComputers({ federated, confirm, toast }); … ${secHomeComputers(ctx, '01.4')}
 * @version-history
 *   2026-12-24 — The home account that acts in the person's account: its rights and its end.
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { tn } from '/js/i18n.js';
import { date } from '/js/format.js';
import { apiGet, apiDelete, apiPatch } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Desc, When, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Check } from '/components/Check.js';
import { x } from './frame.js';

const html = htm.bind(h);
const b = (key, vars) => x('homes.' + key, vars);

export function useHomeComputers({ federated, confirm, toast }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    if (federated) return;
    try {
      const r = await apiGet('/v1/home-computers');
      setData(r?.data || null);
      setFailed(false);
    } catch (err) { swallowed('data-wallet: home computers', err); setFailed(true); }
  }, [federated]);
  useEffect(() => { load(); }, [load]);
  const ref = useRef(null);
  ref.current = load;
  useEffect(() => onLiveUpdate(['home-computers'], () => ref.current()), []);

  const remove = (row) => confirm(b('removeConfirm', { name: row.name }), async () => {
    setBusy(row.id);
    try {
      await apiDelete('/v1/home-computers/' + encodeURIComponent(row.id));
      toast(b('removed', { name: row.name }));
    } catch (err) { toast(refusalMessage(err, b('failed')), true); }
    await load();
    setBusy('');
  }, { danger: true, title: b('remove'), confirmLabel: b('remove') });

  const path = (row) => '/v1/home-computers/' + encodeURIComponent(row.id) + '/account';
  const setRight = async (row, right, on) => {
    setBusy(row.id);
    try {
      await apiPatch(path(row), { rights: { ...row.account.rights, [right]: on } });
      toast(b('accountSaved'));
    } catch (err) { toast(refusalMessage(err, b('accountFailed')), true); }
    await load();
    setBusy('');
  };
  const endAccount = (row) => confirm(b('accountEndConfirm', { ghii: row.account.ghii }), async () => {
    setBusy(row.id);
    try {
      await apiDelete(path(row));
      toast(b('accountEnded', { ghii: row.account.ghii }));
    } catch (err) { toast(refusalMessage(err, b('accountFailed')), true); }
    await load();
    setBusy('');
  }, { danger: true, title: b('accountEnd'), confirmLabel: b('accountEnd') });

  return { setRight, endAccount, accountsOn: data?.account_access !== false, rows: data?.computers || null, enabled: data?.enabled !== false, max: data?.max || 0, failed, busy, remove };
}

/** The section's count for the rail. */
export const homeComputersCount = (hc) => (hc?.rows ? String(hc.rows.length) : '');

/** What the row says of the connection: open now, or when it was last open. */
function connection(c) {
  if (c.connected) return b('connected');
  return c.last_seen_at ? b('lastSeen', { date: date(c.last_seen_at) }) : b('neverSeen');
}

/** The person's account on that computer that acts in their account here, and what they let it do. */
function accountBox(hc, c) {
  const a = c.account;
  const right = (key, word) => html`<${Check} checked=${a.rights[key]} disabled=${!!hc.busy} onChange=${(on) => hc.setRight(c, key, on)}>${b(word)}<//>`;
  const dates = { date: date(a.allowed_at), used: a.used_at ? date(a.used_at) : '', ends: date(a.ends_at) };
  return html`
    <${Box} key=${c.id} name=${b('accountTitle', { ghii: a.ghii })}
      doors=${html`<${Action} small tone="danger" disabled=${!!hc.busy} onClick=${() => hc.endAccount(c)}>${b('accountEnd')}<//>`}>
      <${Note}>${b('accountLead', { name: c.name })}<//>
      ${hc.enabled && hc.accountsOn ? null : html`<${Note}>${b('accountOff')}<//>`}
      ${right('write', 'rightWrite')}
      ${right('notes', 'rightNotes')}
      ${right('messages', 'rightMessages')}
      <${Note}>${b(a.used_at ? 'accountDates' : 'accountNew', dates)}<//>
    <//>`;
}

export function secHomeComputers(ctx, num) {
  const hc = ctx.homes;
  const rows = hc.rows;
  return html`
    <${Section} id="dw-homes" num=${num} title=${b('title')} count=${rows ? tn('dwpage.homes.count', rows.length, { n: rows.length }) : ''}>
      <${Note} kind="lead">${b('lead')}<//>
      ${rows === null ? (hc.failed ? html`<${Note} kind="quiet">${b('loadFailed')}<//>` : html`<${Note} kind="loading" />`) : html`
        ${hc.enabled ? null : html`<${Note}>${b('off')}<//>`}
        ${hc.enabled && hc.max ? html`<${Note}>${b('max', { n: hc.max })}<//>` : null}
        <${List} cols="name-desc-when-doors" head=${[b('colComputer'), b('colAllowed'), b('colConnection'), '']}
          empty=${html`<${Note} kind="quiet"><b>${b('emptyTitle')}</b> ${hc.enabled ? b('emptyBody') : ''}<//>`}>
          ${rows.map((c) => html`<${Row} key=${c.id}>
            <${Name} meta=${c.node_id}>${c.name}<//>
            <${Desc}>${b('allowed', { date: date(c.approved_at) })}<//>
            <${When}>${connection(c)}<//>
            <${Doors}><${Action} small row tone="danger" disabled=${!!hc.busy} onClick=${() => hc.remove(c)}>${b('remove')}<//><//>
          <//>`)}
        <//>
        ${rows.filter((c) => c.account).map((c) => accountBox(hc, c))}`}
    <//>`;
}
