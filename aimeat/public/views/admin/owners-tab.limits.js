/**
 * @file public/views/admin/owners-tab.limits.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dialog where the operator reads and sets the limits of one account
 *   (GET and PUT /v1/admin/owners/:name/limits). An empty field means the server's setting, which stands
 *   under the field; a number is this account's own. Only the changed fields are sent. A number with which
 *   this account can use up the server's whole number of extensions or cortexes gets a warning while it is typed.
 * @structure OwnerLimitsDialog({ row, onClose, onSaved })
 * @usage <${OwnerLimitsDialog} row=${limiting} onClose=${() => setLimiting(null)} onSaved=${saved} />
 * @version-history
 *   v1.1.0 — 2026-12-28 — The warning about the server's whole number of extensions or cortexes.
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { date as fmtDate } from '/js/format.js';
import { getOwnerLimits, setOwnerLimits } from '/js/services/admin.js';
import { Modal } from '/components/Modal.js';
import { Action, Loud } from '/components/Action.js';
import { Fields } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Note } from '/components/Note.js';
import { Stack } from '/components/Layout.js';
import { num } from './shared.js';
import { limitChanges, limitsThatTakeAll, ZERO_IS_NO_LIMIT } from './owners-tab.limits.model.js';

const L = (key, params) => t('accountLimits.' + key, params);

/** The server's number, in words where it is no limit. */
function nodeWords(name, value) {
  if (value === null || (value === 0 && ZERO_IS_NO_LIMIT.has(name))) return L('nodeNoLimit');
  if (value === 0 && name === 'ai_monthly_usd') return L('nodeNoAmount');
  return L('node', { value: num(value) });
}

const fieldId = (name) => `account-limit-${name}`;

export function OwnerLimitsDialog({ row, onClose, onSaved }) {
  const [view, setView] = useState(null);
  const [typed, setTyped] = useState({});
  const [failed, setFailed] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const name = row?.name;

  useEffect(() => {
    setView(null); setTyped({}); setFailed(''); setErrors({});
    if (!name) return undefined;
    let live = true;
    getOwnerLimits(name).then((v) => { if (live) setView(v); }, (e) => { if (live) setFailed(e.message); });
    return () => { live = false; };
  }, [name]);

  if (!row) return null;

  async function save() {
    const found = limitChanges(view.limits, typed);
    setErrors(found.errors);
    setFailed('');
    const wrong = Object.keys(view.limits).find((key) => found.errors[key]);
    if (wrong) { document.getElementById(fieldId(wrong))?.focus(); return; }
    if (!Object.keys(found.changes).length) { onClose(); return; }
    setBusy(true);
    try {
      await setOwnerLimits(name, found.changes);
      onSaved(row);
    } catch (e) { setFailed(e.message); } finally { setBusy(false); }
  }

  // The warning stands under its own field, where the operator types: at the foot of the dialog it is out of sight.
  const takesAll = Object.fromEntries((view ? limitsThatTakeAll(view.limits, typed) : [])
    .map((w) => [w.name, L(`takesAll.${w.name}`, { total: num(w.total) })]));

  return html`
    <${Modal} open=${true} onClose=${onClose} size="lg" title=${L('title', { name })}
      footer=${html`
        <${Action} onClick=${onClose}>${t('common.cancel')}<//>
        <${Loud} control disabled=${busy || !view} onClick=${save}>${t('common.save')}<//>`}>
      <${Stack}>
        <p>${L('lead')}</p>
        ${failed ? html`<${Note} kind="state" tone="attention">${failed}<//>` : null}
        ${view ? html`
          <${Fields} cols=${2}>
            ${Object.entries(view.limits).map(([key, limit]) => html`
              <${Stack} key=${key}>
                <${TextField} id=${fieldId(key)} size="short" inputMode="decimal" label=${L(`name.${key}`)}
                  value=${typed[key] ?? (limit.own === null ? '' : String(limit.own))}
                  hint=${nodeWords(key, limit.node)}
                  message=${errors[key] ? { text: L('range', { min: num(limit.min), max: num(limit.max) }), error: true } : undefined}
                  onInput=${(v) => setTyped((was) => ({ ...was, [key]: v }))} />
                ${takesAll[key] ? html`<${Note} kind="state" tone="attention">${takesAll[key]}<//>` : null}
              <//>`)}
          <//>
          ${view.quota_per_account ? null : html`<${Note} kind="hint">${L('eachAlone')}<//>`}
          <${Note} kind="hint">${L('zero')}<//>
          <${Note} kind="hint">${L('smaller')}<//>
          ${view.set_at ? html`<${Note} kind="hint">${L('setBy', { date: fmtDate(view.set_at), who: view.set_by })}<//>` : null}
        ` : null}
      <//>
    <//>`;
}
