/**
 * @file public/views/profile/data-wallet/home-computers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data wallet's list of the person's home computers: computers of theirs whose AIMEAT
 *   joined this one through a connection the computer opens (services/home-link/). A row says the
 *   computer's name and identifier, when it was allowed and whether it is connected now; Remove ends the
 *   join at both ends. Read with GET /v1/home-computers, removed with DELETE /v1/home-computers/{id}.
 *   Read again on the change domain `home-computers`, never on a timer.
 * @structure useHomeComputers({ federated, confirm, toast }) · homeComputersCount(hc) · secHomeComputers(ctx, num)
 * @usage const homes = useHomeComputers({ federated, confirm, toast }); … ${secHomeComputers(ctx, '01.4')}
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { tn } from '/js/i18n.js';
import { date } from '/js/format.js';
import { apiGet, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Desc, When, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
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

  return { rows: data?.computers || null, enabled: data?.enabled !== false, max: data?.max || 0, failed, busy, remove };
}

/** The section's count for the rail. */
export const homeComputersCount = (hc) => (hc?.rows ? String(hc.rows.length) : '');

/** What the row says of the connection: open now, or when it was last open. */
function connection(c) {
  if (c.connected) return b('connected');
  return c.last_seen_at ? b('lastSeen', { date: date(c.last_seen_at) }) : b('neverSeen');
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
        <//>`}
    <//>`;
}
