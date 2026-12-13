/**
 * @file public/views/admin/owners-tab.erase.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The question before the operator erases an account on the Admin Owners page. The
 *   row offers the erase only for an account already deactivated (owners-tab.model.js canErase),
 *   and the node refuses an active one too (DELETE /v1/admin/owners/:name, 409 ACCOUNT_ACTIVE).
 *   The dialog says what goes and what follows the person's apps, and the button stays off until
 *   the operator types the account's name, the same typed confirmation as removing a cortex.
 *
 * @structure EraseOwnerDialog({ row, onClose, onErase }) — the dialog, open while `row` is set
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: an operator could deactivate an account from this page but not
 *     erase it.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { Modal } from '/components/Modal.js';
import { Action, Loud } from '/components/Action.js';
import { SettingBox, Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { TextField } from '/components/TextField.js';
import { Stack } from '/components/Layout.js';

const R = (key, params) => t('dashboard.roster.' + key, params);

/** Ask, then erase. `onErase` returns a promise; the dialog closes when it settles. */
export function EraseOwnerDialog({ row, onClose, onErase }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  if (!row) return null;

  const close = () => { setTyped(''); onClose(); };
  async function erase() {
    setBusy(true);
    try { await onErase(row); } finally { setBusy(false); close(); }
  }

  return html`
    <${Modal} open=${true} onClose=${close} title=${R('eraseTitle', { name: row.name })}
      footer=${html`
        <${Action} onClick=${close}>${t('common.cancel')}<//>
        <${Loud} control danger disabled=${busy || typed !== row.name} onClick=${erase}>${R('eraseBtn')}<//>`}>
      <${Stack}>
        <${SettingBox} label=${R('eraseWarnLabel')}>${R('eraseWarn')}<//>
        <${Box}><${Facts} flush rows=${[
    { k: R('eraseRowGoes'), v: R('eraseRowGoesVal', { count: row.agents }) },
    { k: R('eraseRowApps'), v: R('eraseRowAppsVal') },
    { k: R('eraseRowTrail'), v: R('eraseRowTrailVal') },
  ]} /><//>
        <${TextField} code label=${R('eraseTypeLabel', { name: row.name })} value=${typed}
          placeholder=${row.name} onInput=${setTyped} />
      <//>
    <//>`;
}
