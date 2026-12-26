/**
 * @file public/views/booking-confirm.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page a booker opens from the mailed link, at /v1/booking-confirm?token=<token>
 *   (services/company-public/internal/booking-mail.ts writes the address). The booker has no account, so the
 *   page asks for no sign-in: the token in the address is the only credential.
 *
 *   It reads the waiting booking (GET /v1/public/bookings/confirm?token=: the company, the service
 *   and the time; the read confirms nothing, so a mail scanner that opens the link books nothing)
 *   and shows one button. The button sends the token (POST /v1/public/bookings/confirm), which
 *   writes the booking, and the page then says whether the booking is confirmed or waits for the
 *   company to accept it. The time is shown on the company's clock, with its time zone named.
 *   Every refusal is said as a sentence (bookingConfirm.refusal.<CODE>).
 * @structure default export BookingConfirm() — loading · link not valid · waiting · confirmed · requested
 * @usage routed at /v1/booking-confirm by spa.html (and SPA_PAGE_PATHS in src/data/spa-page-paths.ts)
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { dateTime } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { refusalText } from '/js/refusal-words.js';
import { AskPage } from '/components/AskPage.js';
import { Loud } from '/components/Action.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Stack } from '/components/Layout.js';

const html = htm.bind(h);
const b = (key, vars) => t('bookingConfirm.' + key, vars);
const words = (err) => refusalText(err, 'bookingConfirm.refusal.', 'bookingConfirm.refusal.failed');

/** The booked time on the company's clock: the weekday, the date and the time. */
const whenWords = (booking) => dateTime(booking.start, {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: booking.time_zone,
});

export default function BookingConfirm() {
  const token = new URLSearchParams(window.location.search).get('token') || '';
  // undefined while loading, null when the link is not valid, else the waiting booking.
  const [booking, setBooking] = useState(undefined);
  const [gone, setGone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  useEffect(() => {
    let live = true;
    (async () => {
      if (!token) { setGone(b('refusal.LINK_NOT_VALID')); setBooking(null); return; }
      try {
        const res = await apiGet(`/v1/public/bookings/confirm?token=${encodeURIComponent(token)}`);
        if (live) setBooking(res?.data || null);
      } catch (err) {
        swallowed('booking-confirm: read', err);
        if (live) { setGone(words(err)); setBooking(null); }
      }
    })();
    return () => { live = false; };
  }, [token]);

  const confirm = async () => {
    setBusy(true); setError('');
    try {
      const res = await apiPost('/v1/public/bookings/confirm', { token });
      setResult(res?.data || {});
    } catch (err) {
      swallowed('booking-confirm: confirm', err);
      setError(words(err));
    } finally { setBusy(false); }
  };

  const tag = html`<${Label}>${b('tag')}<//>`;
  if (booking === undefined) return html`<${AskPage} message=${b('loading')} />`;
  if (!booking) {
    return html`<${AskPage} tag=${tag} title=${b('goneTitle')}>
      <${Note} kind="lead">${gone}<//>
    <//>`;
  }

  const shown = result?.booking_id ? { ...booking, ...result } : booking;
  const company = shown.company_name || shown.company;
  const who = { name: company, meta: b('from'), text: (company[0] || 'A').toUpperCase() };
  const facts = html`<${Facts} rows=${[
    { key: 'service', k: b('service'), v: shown.service?.name || '' },
    { key: 'when', k: b('when'), v: whenWords(shown), sub: b('zone', { zone: shown.time_zone }) },
  ]} />`;

  if (result) {
    const accepted = result.status === 'confirmed';
    return html`
      <${AskPage} who=${who} tag=${tag} title=${accepted ? b('doneTitle') : b('requestedTitle')}>
        <${Stack} gap="medium">
          ${facts}
          <${Note} kind="lead">${accepted ? b('done', { company }) : b('requested', { company })}<//>
          <${Note}>${accepted ? b('doneMail') : b('requestedMail')}<//>
        <//>
      <//>`;
  }

  return html`
    <${AskPage} who=${who} tag=${tag} title=${b('title')}
      doors=${html`<${Loud} control disabled=${busy} onClick=${confirm}>${busy ? b('working') : b('confirm')}<//>`}>
      <${Stack} gap="medium">
        ${facts}
        <${Note} kind="lead">${b('lead', { company })}<//>
        ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      <//>
    <//>`;
}
