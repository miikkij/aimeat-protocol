/**
 * @file public/views/profile/companies/verification-section.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The company page's section "Verification" (NextGen 2026-12 #17, canvas board O03):
 *   whether the business id is checked from the Finnish YTJ register and the VAT number from the
 *   EU's VIES, with the register, the day and the name the register has; the button that checks
 *   again; and the company statement, which this server signs and anyone verifies at its address.
 *
 *   The facts are the company's `verification` block (GET /v1/companies, re-read by the page on the
 *   `companies` live event); a press here shows its own answer at once. The server makes the register
 *   calls from its own address; the browser calls no register.
 *   Made of the component kit: it passes data and writes no class.
 * @structure VerificationSection · checkRow · stateMark
 * @usage html`<${VerificationSection} company=${co} num="05" showToast=${toast} confirm=${confirm} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { date } from '/js/format.js';
import { refusalMessage } from '/js/refusal-words.js';
import { PageSection } from '/components/PageSection.js';
import { Facts } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { Action, Loud } from '/components/Action.js';
import { FormActions } from '/components/Field.js';
import { Stack } from '/components/Layout.js';
import { checkCompany, issueStatement } from './verification-api.js';

const html = htm.bind(h);
/** The section's words: companyverify.<key>. */
export const V = (key, vars) => t('companyverify.' + key, vars);

const TONE = { verified: 'fine', not_found: 'danger', not_checked: 'off' };

/** The state of one check as a status mark. */
export function stateMark(state) {
  return html`<${Mark} kind="status" tone=${TONE[state] || 'off'}>${V('state.' + (state || 'not_checked'))}<//>`;
}

/** The grey line under one identifier: which register said what, and when. */
function checkSub(c, register) {
  if (c.state === 'verified') {
    const said = V('sub.verified', { register, day: date(c.checked_at) });
    return c.last_try_unanswered ? `${said} ${V('sub.lastTryUnanswered', { register, day: date(c.attempted_at) })}` : said;
  }
  if (c.state === 'not_found') return V(c.source === 'vies' ? 'sub.notValidVies' : 'sub.notFoundYtj', { day: date(c.checked_at) });
  switch (c.reason) {
    case 'register_unavailable': return V('sub.unavailable', { register, day: date(c.attempted_at) });
    case 'lookup_off': return V('sub.lookupOff');
    case 'malformed': return V(c.source === 'vies' ? 'sub.malformedVat' : 'sub.malformedBusinessId');
    case 'not_finnish': return V('sub.notFinnish');
    default: return V('sub.never');
  }
}

/** One identifier as a Facts row. */
function checkRow(key, name, c, register) {
  if (!c) return { key, k: name, v: V('missingValue'), missing: true };
  return { key, k: name, v: html`${c.value} ${stateMark(c.state)}`, sub: checkSub(c, register), subTone: c.state === 'not_found' ? 'notice' : undefined };
}

/** What the register has for the business id: its name for the company and where the company stands there. */
function registerNameRow(c, companyName) {
  if (!c || c.state !== 'verified' || !c.registered_name) return null;
  const words = [c.registered_name];
  if (c.trade_register && c.trade_register !== 'registered') words.push(V('tradeRegister.' + c.trade_register));
  else if (c.register_status) words.push(V('registerStatus.' + c.register_status));
  for (const s of c.situations || []) words.push(V('situation.' + s));
  const differs = c.name_matches === false;
  return {
    key: 'regname', k: V('registeredName'), v: words.join(', '), warn: differs || (c.trade_register && c.trade_register !== 'registered') || (c.situations || []).length > 0,
    sub: differs ? V('nameDiffers', { name: companyName }) : undefined, subTone: differs ? 'notice' : undefined,
  };
}

export function VerificationSection({ company, num, showToast, confirm }) {
  const [busy, setBusy] = useState(false);
  // The answer of a press here, shown until the page's own re-read brings the same.
  const [fresh, setFresh] = useState(null);
  useEffect(() => { setFresh(null); }, [company.id, company.verification]);
  const v = fresh || company.verification || {};
  const has = !!(v.business_id || v.vat_id);
  const anyVerified = v.business_id?.state === 'verified' || v.vat_id?.state === 'verified';
  const checked = !!(v.business_id?.checked_at || v.vat_id?.checked_at || v.business_id?.attempted_at || v.vat_id?.attempted_at);
  const newest = (v.statements || [])[0] || null;

  const run = async (work, done) => {
    setBusy(true);
    try {
      const res = await work();
      if (done) done(res);
    } catch (e) { showToast?.(refusalMessage(e, t('profile.error')), 'error'); }
    finally { setBusy(false); }
  };
  const check = () => run(() => checkCompany(company.id), (view) => { setFresh(view); showToast?.(V('checkedToast')); });
  const statement = (withNames) => run(() => issueStatement(company.id, withNames), () => showToast?.(V('statementToast')));
  const signatories = (v.signatories?.list || []).length;

  const rows = [
    checkRow('bid', V('businessId'), v.business_id, 'YTJ'),
    registerNameRow(v.business_id, company.name),
    checkRow('vat', V('vatId'), v.vat_id, 'VIES'),
    v.vat_id?.state === 'verified' && v.vat_id.registered_address ? { key: 'vataddr', k: V('registeredAddress'), v: v.vat_id.registered_address } : null,
    anyVerified || newest ? {
      key: 'statement', k: V('statement'),
      v: newest ? V('statementIssued', { day: date(newest.issued_at) }) : V('statementNone'),
      missing: !newest,
      sub: V('statementSub'),
      actions: html`
        ${newest ? html`<${Action} small copy=${newest.verify_url} copiedLabel=${V('addressCopied')}>${V('copyAddress')}<//>
          <${Action} small soft href=${newest.verify_url} newTab>${V('openStatement')}<//>` : null}
        ${anyVerified ? html`<${Action} small soft=${!!newest} disabled=${busy} onClick=${() => statement(false)}>${V(newest ? 'statementAgain' : 'statementMake')}<//>` : null}
        ${anyVerified && signatories > 0 ? html`<${Action} small soft disabled=${busy} onClick=${() => confirm(V('statementNamesConfirm'), () => statement(true))}>${V('statementWithNames')}<//>` : null}`,
    } : null,
  ];

  return html`
    <${PageSection} id="co-verify" num=${num} title=${V('title')} count=${V('sub')}>
      <${Stack} gap="medium">
        ${has ? html`
          <${Facts} rows=${rows} />
          <${FormActions}>
            <${Loud} control disabled=${busy || v.lookup_enabled === false} onClick=${check}>${V(busy ? 'checking' : checked ? 'checkAgain' : 'check')}<//>
          <//>`
        : html`<${Note} kind="quiet">${V('nothingToCheck')}<//>`}
        <${Note} kind="aside" size="small">${V('sayToAi')}<//>
      <//>
      <${Hint}>${V('hint')}<//>
    <//>`;
}
