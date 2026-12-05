/**
 * @file public/views/profile/companies/public-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words and the form values of a company's public facts (views/profile/companies/
 *   public.js): the opening hours as one line ("Mon–Fri 9–17, Sat 10–14") and as the text a person
 *   types per weekday ("9-17", "9-12, 13-17", empty for closed), a service as a line, the booking
 *   limits as a line, and the form state built from the stored facts and turned back into what
 *   PUT /v1/companies/:id/public takes as `public_facts`. No component and no request here.
 * @structure WEEKDAYS · dayName · hoursLine · dayText · parseDay · serviceLine · limitsLine ·
 *   formOf · factsOf · serviceId
 * @usage import { hoursLine, formOf, factsOf } from './public-words.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { t } from '/js/i18n.js';
import { money, calendar } from '/js/format.js';

const p = (key, vars) => t('companypage.pub.' + key, vars);

/** The weekdays as the facts record names them, Monday first. */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** A weekday's name as the reader's dates write it: 'short' ("Mon") or 'long' ("Monday"). */
export function dayName(day, form = 'short') {
  // 2024-01-01 was a Monday. The shared calendar formatter pins the day, so no clock moves it.
  return calendar(new Date(2024, 0, 1 + WEEKDAYS.indexOf(day)), { weekday: form });
}

/** "09:00" as "9", "09:30" as "9:30" (the separator is the language's own). */
const clock = (hm) => {
  const [h, m] = String(hm).split(':');
  return m === '00' ? String(Number(h)) : `${Number(h)}${p('clockSep')}${m}`;
};
const windowsText = (list) => (list || []).map((w) => `${clock(w.from)}–${clock(w.to)}`).join(', ');

/** The opening hours as one line: days with the same hours stand together. '' when every day is closed. */
export function hoursLine(hours) {
  const groups = [];
  for (const day of WEEKDAYS) {
    const text = windowsText(hours?.[day]);
    const last = groups[groups.length - 1];
    if (last && last.text === text) last.to = day;
    else groups.push({ from: day, to: day, text });
  }
  const open = groups.filter((g) => g.text);
  const several = open.some((g) => g.text.includes(','));
  return open
    .map((g) => `${g.from === g.to ? dayName(g.from) : `${dayName(g.from)}–${dayName(g.to)}`} ${g.text}`)
    .join(several ? '; ' : ', ');
}

/** One weekday's hours as the text a person types: "9-17", or "9-12, 13-17". */
export function dayText(list) {
  const plain = (hm) => { const [h, m] = String(hm).split(':'); return m === '00' ? String(Number(h)) : `${Number(h)}:${m}`; };
  return (list || []).map((w) => `${plain(w.from)}-${plain(w.to)}`).join(', ');
}

/** The typed hours of one weekday as the record's windows; null when the text is not hours. */
export function parseDay(text) {
  const parts = String(text || '').split(',').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*[-–]\s*(\d{1,2})(?:[:.](\d{2}))?$/.exec(part);
    if (!m) return null;
    const [fh, fm, th, tm] = [Number(m[1]), Number(m[2] || 0), Number(m[3]), Number(m[4] || 0)];
    const from = fh * 60 + fm;
    const to = th * 60 + tm;
    if (fm > 59 || tm > 59 || from >= to || to > 24 * 60) return null;
    const two = (n) => String(n).padStart(2, '0');
    out.push({ from: `${two(fh)}:${two(fm)}`, to: `${two(th)}:${two(tm)}` });
  }
  return out;
}

/** A service as one line: its name, its length and its price. */
export function serviceLine(service) {
  const bits = [];
  if (service.duration_minutes) bits.push(p('minutes', { n: service.duration_minutes }));
  if (service.price) bits.push(money(service.price.amount, service.price.currency));
  return bits.length ? `${service.name} · ${bits.join(', ')}` : service.name;
}

/** The booking limits as one line: how late and how far ahead a time can be booked. */
export function limitsLine(booking) {
  const notice = booking.min_notice_minutes;
  const late = notice % 60 === 0 ? p('noticeHours', { n: notice / 60 }) : p('noticeMinutes', { n: notice });
  return `${late}, ${p('aheadDays', { n: booking.max_days_ahead })}`;
}

/** The closed dates as the reader writes dates. */
export const closedLine = (dates) => (dates || []).map((d) => calendar(d)).join(', ');

/** A service id from its name: lowercase letters, digits and hyphens, at most 40. */
export function serviceId(name, taken) {
  const base = String(name || '').toLowerCase()
    .replace(/[äå]/g, 'a').replace(/ö/g, 'o').replace(/[éè]/g, 'e').replace(/ñ/g, 'n')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'service';
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

/** The form's state from the stored facts (or an empty form for a company with none). */
export function formOf(facts) {
  const zone = facts?.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const hours = {};
  for (const day of WEEKDAYS) hours[day] = dayText(facts?.opening_hours?.[day]);
  const services = (facts?.services || []).map((s) => ({
    id: s.id, name: s.name, description: s.description, minutes: s.duration_minutes ? String(s.duration_minutes) : '',
    price: s.price ? String(s.price.amount) : '', vat_included: s.price?.vat_included, bookable: s.bookable === true,
  }));
  return {
    description: facts?.description || '',
    time_zone: zone,
    hours,
    closed: (facts?.closed_dates || []).join(', '),
    currency: facts?.services?.find((s) => s.price)?.price.currency || 'EUR',
    services,
    faq: (facts?.faq || []).map((f) => ({ q: f.q, a: f.a })),
    contact: { email: facts?.contact?.email || '', phone: facts?.contact?.phone || '', address: facts?.contact?.address || '', website: facts?.contact?.website || '' },
    languages: facts?.languages,
  };
}

/**
 * The form as `public_facts`, or the fields that do not read as what they should be.
 * @returns {{ facts?: object, invalid: string[] }} `invalid` names the fields: a weekday, 'closed',
 *   'service:<index>' or 'currency'.
 */
export function factsOf(form) {
  const invalid = [];
  const opening_hours = {};
  for (const day of WEEKDAYS) {
    const windows = parseDay(form.hours[day]);
    if (windows === null) invalid.push(day);
    else if (windows.length) opening_hours[day] = windows;
  }
  const closed = form.closed.split(',').map((s) => s.trim()).filter(Boolean);
  if (closed.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) invalid.push('closed');
  const currency = form.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) invalid.push('currency');
  const taken = new Set(form.services.map((s) => s.id).filter(Boolean));
  const services = [];
  form.services.forEach((s, i) => {
    const name = s.name.trim();
    const minutes = s.minutes.trim() ? Number(s.minutes) : null;
    const price = s.price.trim() ? Number(s.price.replace(',', '.')) : null;
    const bad = !name || (minutes !== null && !(Number.isInteger(minutes) && minutes >= 5 && minutes <= 480))
      || (price !== null && !(Number.isFinite(price) && price >= 0)) || (s.bookable && minutes === null);
    if (bad) { invalid.push(`service:${i}`); return; }
    const id = s.id || serviceId(name, taken);
    taken.add(id);
    services.push({
      id, name, ...(s.description ? { description: s.description } : {}),
      ...(minutes !== null ? { duration_minutes: minutes } : {}),
      ...(price !== null ? { price: { amount: price, currency, ...(s.vat_included !== undefined ? { vat_included: s.vat_included } : {}) } } : {}),
      ...(s.bookable ? { bookable: true } : {}),
    });
  });
  const contact = {};
  for (const key of ['email', 'phone', 'address', 'website']) if (form.contact[key].trim()) contact[key] = form.contact[key].trim();
  const faq = form.faq.map((f) => ({ q: f.q.trim(), a: f.a.trim() })).filter((f) => f.q && f.a);
  if (invalid.length) return { invalid };
  return {
    invalid,
    facts: {
      time_zone: form.time_zone.trim(),
      opening_hours,
      ...(closed.length ? { closed_dates: closed } : {}),
      ...(form.description.trim() ? { description: form.description.trim() } : {}),
      ...(Object.keys(contact).length ? { contact } : {}),
      ...(services.length ? { services } : {}),
      ...(faq.length ? { faq } : {}),
      ...(form.languages?.length ? { languages: form.languages } : {}),
    },
  };
}
