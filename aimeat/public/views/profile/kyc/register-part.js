/**
 * @file public/views/profile/kyc/register-part.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company customer's card, the part "Register check and signatories" (NextGen 2026-12
 *   #17, canvas board A7): whether the business id on the card is checked from the public register,
 *   and who may sign for the company. The facts are the card read's `register` block
 *   (services/company-verification/view.ts cardView): they come from the Verification and Signatories
 *   sections of the company with that business id on this server's Companies page, and the card only
 *   reads them. A card whose business id no company here has says so in one line.
 *   Made of the component kit: it passes data and writes no class.
 * @structure registerPart
 * @usage ${registerPart(c.read.register)}
 * @version-history
 *   v1.2.0 — 2026-12-24 — No signatories shown: the line names every possible reason and never which one it is.
 *   v1.1.0 — 2026-12-23 — Several companies with the business id: their number and nobody's signatories.
 *     One company: the page says that this server has not checked the account that keeps it (coherence
 *     review of portion 44, C1).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import { h } from 'preact';
import htm from 'htm';
import { Facts, FactLine } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { x, dateWord } from './frame.js';

const html = htm.bind(h);
const R = (key, vars) => x('register.' + key, vars);
const TONE = { verified: 'fine', not_found: 'danger', not_checked: 'off' };

/** One identifier's row: the value, its state, and what the register said. */
function checkRow(name, c, register) {
  if (!c) return null;
  const said = c.state === 'verified'
    ? [R('checkedOn', { register, day: dateWord(c.checked_at) }), c.registered_name, c.trade_register && c.trade_register !== 'registered' ? R('trade.' + c.trade_register) : c.register_status ? R('status.' + c.register_status) : '',
      ...(c.situations || []).map((s) => R('situation.' + s))].filter(Boolean).join(' · ')
    : c.state === 'not_found' ? R('notFound', { register, day: dateWord(c.checked_at) }) : R('notChecked');
  return {
    k: name, v: html`${c.value} <${Mark} kind="status" tone=${TONE[c.state] || 'off'}>${R('state.' + c.state)}<//>`,
    sub: said, subTone: c.state === 'not_found' || c.name_matches === false ? 'notice' : undefined,
    warn: c.state === 'not_found',
  };
}

/**
 * The part, for a company customer. Nothing for a person and for a card without a business id.
 * @param {any} reg the card read's `register` block
 */
export function registerPart(reg) {
  if (!reg) return null;
  const head = html`<${SubHeading} level=${3} rule>${R('title')}<//>`;
  if (!reg.found) return html`${head}<${Note} kind="quiet">${R('noCompany')}<//>`;
  if (reg.companies > 1) return html`${head}<${Note} kind="quiet">${R('several', { n: reg.companies })}<//>`;
  const sigs = reg.signatories || [];
  return html`
    ${head}
    <${Note} kind="lead">${R('lead', { name: reg.company_name })}${sigs.length ? ` ${R('accountNotChecked')}` : ''}<//>
    <${Facts} rows=${[
      checkRow(R('businessId'), reg.business_id, 'YTJ'),
      checkRow(R('vatId'), reg.vat_id, 'VIES'),
      {
        k: R('signatories'),
        v: sigs.length
          ? sigs.map((s, i) => html`<${FactLine} key=${i} sub=${[s.role, R(s.rule === 'alone' ? 'alone' : 'together'), s.extract_date ? R('extract', { day: dateWord(s.extract_date) }) : ''].filter(Boolean).join(' · ')}>${s.name}<//>`)
          : R('noSignatories'),
        sub: sigs.length ? undefined : R('noSignatoriesSub'),
        missing: !sigs.length,
      },
    ]} />`;
}
