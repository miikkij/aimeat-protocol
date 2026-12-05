/**
 * @file public/views/profile/companies/einvoice.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The E-invoice address section of one company's page (canvas board O03, block
 *   "Verkkolaskuosoite"): the company's e-invoice address and operator id, its Peppol id, and the
 *   account at the e-invoice operator its e-invoices are sent from. The account is the company's
 *   own (an account id and a key the company got from the operator) or the one this server has;
 *   the row says which, and why nothing can be sent when there is neither.
 *
 *   Reads GET /v1/companies/:id/einvoice-account; writes PUT /v1/companies/:id (address, operator
 *   id, peppol_id) and PUT or DELETE /v1/companies/:id/einvoice-account. The key is written and
 *   never read back: the form shows only that one is stored. Every part is a kit component.
 * @structure accountWords · EinvoiceSection
 * @usage html`<${EinvoiceSection} key=${co.id} co=${co} num="05" showToast=${showToast} onSaved=${reload} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { apiGet, apiPut, apiDelete } from '/js/api.js';
import { PageSection } from '/components/PageSection.js';
import { Facts } from '/components/Facts.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { Action, Loud } from '/components/Action.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Space } from '/components/Layout.js';
import { refusalMessage } from '/js/refusal-words.js';
import { c, fieldLabel, missingWord } from './frame.js';

const e = (key, vars) => c('einv.' + key, vars);

/** The account row: which account the company's e-invoices leave from, and the line under it. */
function accountWords(acct) {
  if (!acct) return { v: '', sub: undefined };
  if (acct.sends_from === 'company') return { v: e('acctOwn'), sub: e('acctOwnSub', { id: acct.account_id }) };
  if (acct.sends_from === 'node') return { v: e('acctShared'), sub: e(acct.own_account_possible ? 'acctSharedSubOwn' : 'acctSharedSub') };
  return { v: e('acctNone'), sub: e(acct.own_account_possible ? 'acctNoneSubOwn' : 'acctNoneSub'), missing: true };
}

export function EinvoiceSection({ co, num, showToast, onSaved }) {
  const [acct, setAcct] = useState(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ einvoice_address: '', einvoice_operator: '', peppol_id: '', account_id: '', key: '' });

  const load = useCallback(async () => {
    try {
      const res = await apiGet(`/v1/companies/${co.id}/einvoice-account`);
      setAcct(res?.data?.account ?? null);
    } catch (err) { showToast?.(refusalMessage(err), 'error'); }
  }, [co.id, showToast]);
  useEffect(() => { load(); }, [load]);

  const start = () => {
    setForm({
      einvoice_address: co.einvoiceAddress ?? '', einvoice_operator: co.einvoiceOperator ?? '', peppol_id: co.peppolId ?? '',
      account_id: acct?.account_id ?? '', key: '',
    });
    setEditing(true);
  };
  const set = (key) => (v) => setForm((f) => ({ ...f, [key]: v }));

  const save = useCallback(async () => {
    setBusy(true);
    try {
      await apiPut(`/v1/companies/${co.id}`, {
        einvoice_address: form.einvoice_address.trim() || null,
        einvoice_operator: form.einvoice_operator.trim() || null,
        peppol_id: form.peppol_id.trim() || null,
      });
      const accountId = form.account_id.trim();
      if (accountId && (form.key || acct?.key_set)) {
        const res = await apiPut(`/v1/companies/${co.id}/einvoice-account`, { account_id: accountId, ...(form.key ? { key: form.key } : {}) });
        setAcct(res?.data?.account ?? null);
      }
      showToast?.(e('saved'), 'success');
      setEditing(false);
      await onSaved?.();
    } catch (err) { showToast?.(refusalMessage(err), 'error'); }
    setBusy(false);
  }, [co.id, form, acct, showToast, onSaved]);

  const removeAccount = useCallback(async () => {
    setBusy(true);
    try {
      const res = await apiDelete(`/v1/companies/${co.id}/einvoice-account`);
      setAcct(res?.data?.account ?? null);
      setForm((f) => ({ ...f, account_id: '', key: '' }));
      showToast?.(e('acctRemoved'), 'success');
    } catch (err) { showToast?.(refusalMessage(err), 'error'); }
    setBusy(false);
  }, [co.id, showToast]);

  const account = accountWords(acct);
  const doors = editing ? null : html`<${Action} small onClick=${start}>${c('fill')}<//>`;
  // An account needs its key the first time; a stored key stays when the field is left empty.
  const accountHalf = !!form.account_id.trim() !== !!(form.key || acct?.key_set);
  return html`
    <${PageSection} id="co-einvoice" num=${num} title=${e('title')} count=${e('sub')} doors=${doors}>
      ${editing ? html`
        <${Fields} cols=${2}>
          <${TextField} label=${fieldLabel('einvoice_address')} value=${form.einvoice_address} placeholder="003712345678" onInput=${set('einvoice_address')} />
          <${TextField} label=${fieldLabel('einvoice_operator')} help="company.einvoiceOperator" value=${form.einvoice_operator} placeholder="003721291126" onInput=${set('einvoice_operator')} />
          <${TextField} label=${e('peppolId')} value=${form.peppol_id} placeholder="0216:003712345678" onInput=${set('peppol_id')} />
        <//>
        ${acct?.own_account_possible || acct?.key_set ? html`
          <${Space} above="medium"><${Note} kind="lead">${e('acctFormLead')}<//><//>
          <${Fields} cols=${2}>
            <${TextField} label=${e('acctId')} value=${form.account_id} autoComplete="off" onInput=${set('account_id')} />
            <${TextField} label=${e('acctKey')} type="password" autoComplete="new-password" value=${form.key}
              placeholder=${acct?.key_set ? e('acctKeyKept') : ''} onInput=${set('key')} />
          <//>` : html`<${Note} kind="quiet">${e(acct?.node_account ? 'acctFormShared' : 'acctFormNone')}<//>`}
        <${FormActions}>
          <${Loud} control disabled=${busy || accountHalf} onClick=${save}>${e('save')}<//>
          <${Action} small soft disabled=${busy} onClick=${() => setEditing(false)}>${e('cancel')}<//>
          ${acct?.key_set ? html`<${Action} small soft disabled=${busy} onClick=${removeAccount}>${e('acctRemove')}<//>` : null}
        <//>`
      : html`
        <${Facts} rows=${[
          { key: 'address', k: fieldLabel('einvoice_address'), v: co.einvoiceAddress || missingWord('finvoice'), missing: !co.einvoiceAddress },
          { key: 'operator', k: html`<${HelpLabel} term="company.einvoiceOperator" label=${fieldLabel('einvoice_operator')}>${fieldLabel('einvoice_operator')}<//>`,
            v: co.einvoiceOperator || missingWord('finvoice'), missing: !co.einvoiceOperator },
          { key: 'peppol', k: e('peppolId'), v: co.peppolId || c('missing'), missing: !co.peppolId, sub: co.peppolId ? undefined : e('peppolSub') },
          acct && { key: 'account', k: e('acct'), v: account.v, sub: account.sub, missing: account.missing },
        ]} />`}
      <${Hint}>${e('hint')}<//>
    <//>`;
}
