/**
 * @file src/services/company-public/internal/booking-mail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The messages a booking sends: the confirmation link to the address the booker gave,
 *   the booker's answer once the booking is stored or decided, and the owner's notification. Every
 *   mail goes through the mail gate (services/mail-gate.ts) as mail of the account that has the company,
 *   because it carries the names that account wrote: the usage watch's block of its mail sending holds
 *   each of them. The link takes a turn of the account's booking mails, the mail of a decision a turn of
 *   its mail limit (security review, item 37.5), and the answer to a confirmation is bounded by the one
 *   use of the link. The owner is told through notify(), so
 *   their own notification settings decide how it reaches them. The words are in the locales under
 *   `companyBooking.mail.*` and `notiftext.company_booking_*`.
 *
 *   NO MAIL NAMES ANOTHER PERSON. The link mail goes to the booker and names the company and the time.
 *   The owner's notification names the booker by the name they gave, never by their email: the email
 *   is read from GET /v1/companies/:id/bookings by a caller holding company:read.
 * @structure confirmLinkUrl · mailEnabled · sendLinkMail · sendBookerMail · tellOwner
 * @usage const sent = await sendLinkMail(deps, pending, token, minutes);
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-26 — The link and the answer to a confirmation are the account's mail too, so a block of its
 *     mail sending holds them (security review portion 79, F-7c1376479e).
 *   2026-12-24 — The mail of a decision carries the turn it took of the account's mail limit, so a block
 *     of the account's mail sending holds it too (security review, item 37.5; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { createT, toLocale } from '../../../i18n.js';
import { logger } from '../../../utils/logger.js';
import { nodeContext } from '../../node/context.js';
import { sendMail, type AccountTurnTaken, type MailIntent } from '../../mail-gate.js';
import { notify } from '../../notify.js';
import type { CompanyPublicDeps } from '../facts.js';

/** What a mail says about one booking. */
export interface BookingWords {
  company: string;
  service: string;
  /** The booked start on the company's clock, `YYYY-MM-DDTHH:mm:ss`. */
  local_start: string;
  time_zone: string;
  locale: string;
  /** Where a reply goes: the company's own contact address, when it gave one. */
  reply_to?: string | null;
}

const base = (deps: CompanyPublicDeps): string => deps.config.baseUrl.replace(/\/+$/, '');
const when = (localStart: string): string => `${localStart.slice(0, 10)} ${localStart.slice(11, 16)}`;

/**
 * The address in the confirmation mail: the confirmation page (public/views/booking-confirm.js), which
 * reads the waiting booking with GET /v1/public/bookings/confirm and confirms it with the POST.
 */
export function confirmLinkUrl(deps: CompanyPublicDeps, token: string): string {
  return `${base(deps)}/v1/booking-confirm?token=${encodeURIComponent(token)}`;
}

/** Whether this node sends mail at all. Booking needs it: the link is the only proof of the address. */
export function mailEnabled(): boolean {
  return nodeContext().email?.enabled === true;
}

async function send(intent: MailIntent, subject: string, body: string, replyTo: string | null | undefined, what: string): Promise<boolean> {
  try {
    const outcome = await sendMail(nodeContext().email, intent,
      { form: 'notification', subject, body, ...(replyTo ? { opts: { replyTo } } : {}) });
    if (outcome !== 'sent') logger.warn(`company booking: the ${what} mail did not leave`, { outcome });
    return outcome === 'sent';
  } catch (err) {
    logger.warn(`company booking: the ${what} mail was not sent`, { error: String(err) });
    return false;
  }
}

/** Mail the confirmation link to the address the booker gave, on the turn the company's account took. False when the mail did not leave. */
export async function sendLinkMail(deps: CompanyPublicDeps, to: string, words: BookingWords, token: string, minutes: number, turn: AccountTurnTaken): Promise<boolean> {
  const t = createT(toLocale(words.locale));
  const vars = { company: words.company, service: words.service, when: when(words.local_start), zone: words.time_zone, url: confirmLinkUrl(deps, token), minutes };
  return send({ kind: 'third-party', to, count: { turn } },
    t('companyBooking.mail.link.subject', vars), t('companyBooking.mail.link.body', vars), words.reply_to, 'confirmation link');
}

export type BookerMailKind = 'confirmed' | 'requested' | 'accepted' | 'declined' | 'cancelled';

/**
 * Tell the booker what became of the booking, at the address they proved by opening the link.
 * `message` is the owner's own words on a decision, shown as written. A decision's mail is the
 * account's own act and carries the turn of the account's mail limit it took (`by.turn`); the answer to a
 * confirmation is bounded by the one use of the booking's link and names the account (`by.account`).
 */
export async function sendBookerMail(to: string, kind: BookerMailKind, words: BookingWords, message: string | null | undefined, by: { turn: AccountTurnTaken } | { account: string }): Promise<boolean> {
  const t = createT(toLocale(words.locale));
  const vars = { company: words.company, service: words.service, when: when(words.local_start), zone: words.time_zone };
  const note = message && message.trim() ? `\n\n${t('companyBooking.mail.ownerSays', vars)}\n${message.trim().slice(0, 1000)}` : '';
  return send({ kind: 'third-party', to, count: 'turn' in by ? { turn: by.turn }
    : { uncounted: 'What became of the booking, to the address the booker proved by opening its confirmation link; the link works once.', account: by.account } },
    t(`companyBooking.mail.${kind}.subject`, vars), `${t(`companyBooking.mail.${kind}.body`, vars)}${note}`, words.reply_to, kind);
}

/** Tell the company's owner about a stored booking: accepted at once, or waiting for their answer. */
export async function tellOwner(deps: CompanyPublicDeps, ownerGhii: string, kind: 'new' | 'requested', booking: { id: string; who: string; words: BookingWords }): Promise<void> {
  const { who, words } = booking;
  const vars = { who, service: words.service, company: words.company, when: when(words.local_start), zone: words.time_zone };
  const type = kind === 'new' ? 'company_booking_new' : 'company_booking_requested';
  await notify(deps.storage, ownerGhii, {
    type, wordsBy: null, // the name the visitor gave
    title: kind === 'new' ? `${who} booked ${words.service} at ${words.company}` : `${who} asks for ${words.service} at ${words.company}`,
    body: kind === 'new'
      ? `${vars.when} (${words.time_zone}). The booking is in the bookings workspace of ${words.company}.`
      : `${vars.when} (${words.time_zone}). The booking waits for your answer: ask your AI to accept or decline it.`,
    link: '/v1/profile?tab=companies',
    ref: `company-booking:${booking.id}`,
    i18n: { key: type, vars },
  });
}
