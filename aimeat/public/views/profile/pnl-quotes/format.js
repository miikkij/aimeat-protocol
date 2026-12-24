/**
 * @file pnl-quotes/format.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the Quotes and Payment reminders sections of the Profit & loss page, and the
 *   page a customer accepts a quote on, write a sum, a day, a quantity and a VAT rate: 1 506,00 €,
 *   3.12., 1,5 and 25,5 %, the same forms the Invoices section uses.
 * @structure euros · amount · changedPartNames · day · dayFull · moment · closed · words · quantity · percent · number · downloadBlob
 * @usage import { euros, day } from './format.js';
 * @version-history
 *   v1.1.0 — 2026-12-23 — amount(): a sum with its own currency, for a report that has several.
 *     changedPartNames(): the parts of a draft that changed after an agent asked to send it.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10).
 */
import { t } from '/js/i18n.js';
import { date as formatDate, dateTime } from '/js/format.js';

/** A sum in euros from cents: 1 506,00 €. */
export const euros = (minor) => amount(minor, 'EUR');

/** A sum with its own currency: 1 506,00 €, 80,00 USD. The no-break space, the minus and the euro sign as escapes. */
export function amount(minor, currency) {
  const whole = Math.floor(Math.abs(minor) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  return `${minor < 0 ? '\u2212' : ''}${whole},${String(Math.abs(minor) % 100).padStart(2, '0')}\u00a0${currency === 'EUR' ? '\u20ac' : currency}`;
}

/** The parts of a draft that changed after an agent asked to send it (`sendRequest.changed`), in words. */
export const changedPartNames = (parts) => parts.map((p) => t(`profile.pnl.part.${p}`)).join(', ');

/**
 * A date in the reader's own format, without the year: 3.12. A quote date and a due date are
 * calendar days, the same day for everybody, so they are read in UTC; an acceptance is an instant.
 */
export function day(iso) {
  if (!iso) return '';
  const short = { day: 'numeric', month: 'numeric' };
  return iso.length === 10 ? formatDate(`${iso}T12:00:00Z`, { ...short, timeZone: 'UTC' }) : formatDate(iso, short);
}

/** A calendar day with its year, in the reader's own format: 19.12.2026. */
export const dayFull = (iso) => (iso ? formatDate(`${iso.slice(0, 10)}T12:00:00Z`, { timeZone: 'UTC' }) : '');

/** An instant as a date and a time to the minute, in the reader's own format and clock. */
export const moment = (iso) => dateTime(iso, { dateStyle: 'short', timeStyle: 'short' });

/** A sentence ends with a full stop; a date that ends with one (3.12.) already closed it. */
export const closed = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The words under `prefix` with {name} filled in. */
export const words = (prefix) => (key, vars) => {
  let s = t(prefix + key);
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replaceAll(`{${k}}`, v);
  return s;
};

/** A quantity from thousandths: 1,5. */
export function quantity(milli) {
  const whole = Math.floor(milli / 1000);
  const frac = milli % 1000;
  return frac === 0 ? String(whole) : `${whole},${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

/** A VAT rate from basis points: 25,5 %. */
export function percent(bp) {
  const whole = Math.floor(bp / 100);
  const frac = bp % 100;
  return `${frac === 0 ? whole : `${whole},${String(frac).padStart(2, '0').replace(/0$/, '')}`}\u00a0%`;
}

/** A number a person typed: 85,50 or 85.50. */
export const number = (text) => Number(String(text).replace(/\s/g, '').replace(',', '.'));

/** Hand a fetched file to the browser as a download. */
export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
