/**
 * @file public/views/profile/data-wallet/backup-computers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data wallet's list of the computers the person allowed to back up the account
 *   (AIMEAT Desktop, the approval page /v1/backup-computers/approve). A row says the computer's name,
 *   when it was allowed and when it last made a backup; Remove ends its permission at once, and the
 *   server removes the export that computer asked for with it (services/backup-computers/ops.ts).
 *   Read with GET /v1/backup-computers, removed with DELETE /v1/backup-computers/{id}. Read again on
 *   the change domain `owner-export`, never on a timer.
 * @structure useBackupComputers({ federated, confirm, toast }) · backupComputersCount(bc) · secBackupComputers(ctx, num)
 * @usage const computers = useBackupComputers({ federated, confirm, toast }); … ${secBackupComputers(ctx, '04.1')}
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (backup of an online account in AIMEAT Desktop).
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
const b = (key, vars) => x('computers.' + key, vars);

export function useBackupComputers({ federated, confirm, toast }) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    if (federated) return;
    try {
      const r = await apiGet('/v1/backup-computers');
      setRows(r?.data?.computers || []);
      setFailed(false);
    } catch (err) { swallowed('data-wallet: backup computers', err); setFailed(true); }
  }, [federated]);
  useEffect(() => { load(); }, [load]);
  const ref = useRef(null);
  ref.current = load;
  useEffect(() => onLiveUpdate(['owner-export'], () => ref.current()), []);

  const remove = (row) => confirm(b('removeConfirm', { name: row.name }), async () => {
    setBusy(row.id);
    try {
      await apiDelete('/v1/backup-computers/' + encodeURIComponent(row.id));
      toast(b('removed', { name: row.name }));
    } catch (err) { toast(refusalMessage(err, b('failed')), true); }
    await load();
    setBusy('');
  }, { danger: true, title: b('remove'), confirmLabel: b('remove') });

  return { rows, failed, busy, remove };
}

/** The section's count for the rail. */
export const backupComputersCount = (bc) => (bc?.rows ? String(bc.rows.length) : '');

export function secBackupComputers(ctx, num) {
  const bc = ctx.computers;
  const rows = bc.rows;
  return html`
    <${Section} id="dw-computers" num=${num} title=${b('title')} count=${rows ? tn('dwpage.computers.count', rows.length, { n: rows.length }) : ''}>
      <${Note} kind="lead">${b('lead')}<//>
      ${rows === null ? (bc.failed ? html`<${Note} kind="quiet">${b('loadFailed')}<//>` : html`<${Note} kind="loading" />`) : html`
        <${List} cols="name-desc-when-doors" head=${[b('colComputer'), b('colAllowed'), b('colLast'), '']}
          empty=${html`<${Note} kind="quiet"><b>${b('emptyTitle')}</b> ${b('emptyBody')}<//>`}>
          ${rows.map((c) => html`<${Row} key=${c.id}>
            <${Name}>${c.name}<//>
            <${Desc}>${b('allowed', { date: date(c.approved_at) })}<//>
            <${When}>${c.last_backup_at ? b('backedUp', { date: date(c.last_backup_at) }) : b('noBackup')}<//>
            <${Doors}><${Action} small row tone="danger" disabled=${!!bc.busy} onClick=${() => bc.remove(c)}>${b('remove')}<//><//>
          <//>`)}
        <//>`}
    <//>`;
}
