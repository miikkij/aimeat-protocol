/**
 * @file src/services/payment-reminders/internal/send.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mail of a payment reminder: the owner's approval, the node's own send when the owner
 *   switched `autoSend` on, and what happens when a mail does not go out.
 *
 *   ONE MAIL PER APPROVAL. A send takes the entry (`sending`) on the record's version before it asks the
 *   mail service, so of two approvals at the same moment one mails and the other is answered
 *   REMINDER_BEING_SENT. The mail carries the text that stood in the entry when it was taken, and nobody
 *   changes the text while the mail is on its way.
 *
 *   THE APPROVAL NAMES THE TEXT. A caller may send the `textHash` it showed the person; when the text or
 *   the address changed since, the answer is REMINDER_CHANGED and nothing is mailed. After a credit note of a
 *   part of the invoice, a text somebody wrote leaves only on an approval that names it with the new sum.
 *
 *   A MAIL THAT DID NOT GO OUT leaves the reminder waiting with the reason. The node's own sends are tried
 *   again once a day, up to AUTO_TRIES, and the owner is told the first time. A mail limit is not a
 *   failure: the rest waits for the next run. A send that was interrupted, so that nobody knows whether
 *   the mail left, is looked up in the send log; when the log does not say, the owner is told and decides,
 *   and the node does not send it again by itself.
 * @structure sendReminder · sendDueReminders · settleInterrupted
 * @usage const { sent } = await sendDueReminders({ config, storage }, ownerGhii);
 * @version-history
 *   v1.2.1 — 2026-12-26 — The node's own pass leaves a reminder that began to wait for its owner after the
 *     pass read its list (security review portion 73, change-prover).
 *   v1.2.0 — 2026-12-26 — One owner's pass ends after ten minutes, so a slow mail server does not hold the
 *     others' reminders (security review portion 79).
 *   v1.1.0 — 2026-12-24 — A text written before a credit note waits for a new approval (Jouni, 2026-12-24).
 *   v1.0.1 — 2026-12-24 — The buyer's contact is saved for the account that asked, or not at all (security
 *     review portion 51, change-prover).
 *   v1.0.0 — 2026-12-23 — Moved out of reminders.ts; one mail per approval, the approval names its text, a
 *     failed mail is tried again and told (security review portion 43).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { whatIsLeft } from '../../finance/credit-notes.js';
import { FinanceError } from '../../finance/errors.js';
import { readFinanceSettings } from '../../finance/finance-settings.js';
import { applyOverdue, requireOwnInvoice, todayIso } from '../../finance/invoice-service.js';
import { sellerCompanyOf } from '../../finance/finvoice-operator.js';
import { euros } from '../../finance/invoice-pdf.js';
import { sameAsShown } from '../../finance/shown-content.js';
import { sendLocalizedNotice, type NoticeText } from '../../notifications/localized-notice.js';
import { ensureContact, sendOutbound, OutboundError } from '../../outbound/outbound-service.js';
import { requireSenderAccount } from '../../outbound/sender-account.js';
import { UNCHANGED } from '../../record-cas.js';
import { notify } from '../../notify.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import {
  changeEntry, creditedAfterText, creditedWords, readReminderBook, reminderTextHash, viewOf, withTodaysText, type OwedInvoice, type Reminder,
  type ReminderView,
} from './book.js';

/** How many days in a row the node tries a mail of its own that does not go out. */
export const AUTO_TRIES = 14;
/** Longer than a send takes: a `sending` older than this was interrupted. */
const SENDING_STANDS_MS = 15 * 60_000;
/** One owner's pass starts no new mail after this: the job serves the owners one after another. */
const PASS_MS = 10 * 60_000;
/** The account sent its fill for now: nothing is wrong with the reminder. */
const LIMITS = new Set(['DAILY_LIMIT', 'RATE_LIMITED']);
/** The reminder is not there to be sent any more, it waits for its owner, or somebody else is sending it. */
const NOT_NOW = new Set(['REMINDER_BEING_SENT', 'REMINDER_WAITS_FOR_OWNER', 'NO_REMINDER', 'NOT_OVERDUE', 'NOT_FOUND']);

export const REMINDERS_LINK = '/v1/profile?tab=pnl#pnl-reminders';

type Deps = { config: AimeatConfig; storage: Storage };

/** The answer while a reminder's mail is on its way: the text stands and no second mail leaves. */
export const beingSent = (): FinanceError =>
  new FinanceError('REMINDER_BEING_SENT', 409, 'This reminder is being sent now. Read the reminders again in a moment to see whether it left.');

/**
 * An invoice a reminder can be about: the owner's, numbered, unpaid and past its due date. Its total is
 * the sum the buyer still owes, after the credit notes of a part of it.
 */
export async function requireOverdue(storage: Storage, ownerGhii: string, invoiceId: string): Promise<OwedInvoice> {
  const inv = await applyOverdue(storage, await requireOwnInvoice(storage, ownerGhii, invoiceId));
  if (inv.status !== 'overdue' || inv.type !== 'invoice') {
    throw new FinanceError('NOT_OVERDUE', 409, `A payment reminder is for an unpaid invoice past its due date. This invoice is ${inv.status}.`);
  }
  return { ...inv, billedMinor: inv.totalGrossMinor, totalGrossMinor: (await whatIsLeft(storage, inv)).grossMinor };
}

export interface ReminderSendAnswer {
  reminder: ReminderView;
  sent: boolean;
  /** The send was not carried out: the owner approves each reminder. */
  waiting_for_owner?: { reason: string; approve_at: string };
}

export interface ReminderSender {
  inPerson: boolean;
  principal: string;
  /** The setting's own send, with no agent behind it. */
  auto?: boolean;
  /** The `textHash` of the reminder the person was shown. Absent: whatever text the reminder has. */
  textHash?: string;
}

/** A refusal of the outbound mail as this service's own error; anything else as it is. */
const asFinanceError = (e: unknown): unknown => e instanceof OutboundError ? new FinanceError(e.code, e.statusCode, e.message) : e;

/** Give the entry back after a mail that did not go out, with the reason unless it was a limit or an approval. */
async function giveBack(storage: Storage, ownerGhii: string, invoiceId: string, claim: string, by: ReminderSender, err: unknown): Promise<void> {
  const code = err instanceof FinanceError ? err.code : 'SEND_FAILED';
  const waits = LIMITS.has(code) || code.endsWith('_APPROVAL_REQUIRED');
  await changeEntry(storage, ownerGhii, invoiceId, (now) => {
    if (now?.sending?.id !== claim) return UNCHANGED;
    if (waits) return { ...now, sending: null };
    const tries = (now.failed?.tries ?? 0) + (by.auto ? 1 : 0);
    return {
      ...now, sending: null,
      failed: { at: new Date().toISOString(), tries, code, message: err instanceof Error ? err.message.slice(0, 500) : String(err) },
      ...(by.auto ? { auto: tries < AUTO_TRIES, told: true } : {}),
    };
  });
  emitChange('finance', ownerGhii);
}

/**
 * Mail the proposed reminder to the invoice's buyer, with the invoice attached, as the company the
 * invoice was made as. By the owner in person, or by anything else only when the owner switched
 * `autoSend` on; otherwise the answer says it waits for the owner and nothing leaves.
 */
export async function sendReminder(deps: Deps, ownerGhii: string, invoiceId: string, by: ReminderSender): Promise<ReminderSendAnswer> {
  const { config, storage } = deps;
  const account = await requireSenderAccount(storage, ownerGhii).catch((e: unknown) => { throw asFinanceError(e); });
  const inv = await requireOverdue(storage, ownerGhii, invoiceId);
  await settleInterrupted(deps, ownerGhii, invoiceId);
  const noReminder = () => new FinanceError('NO_REMINDER', 409, 'This invoice has no reminder that waits to be sent. Write one first (action "remind").');
  const held = (await readReminderBook(storage, ownerGhii)).byInvoice[invoiceId];
  if (!held || held.state !== 'proposed') throw noReminder();
  const waiting = withTodaysText(held, inv);
  if (!by.inPerson && !(await readFinanceSettings(storage, ownerGhii)).reminders.autoSend) {
    const credited = creditedAfterText(waiting, inv);
    return {
      reminder: viewOf(waiting, inv), sent: false,
      waiting_for_owner: {
        reason: `${credited ? `${creditedWords(credited)} Write the text again with the new sum (action "remind") when it names the old one. ` : ''}The reminder is not sent. Its owner approves each reminder: it waits on the Profit & loss page, Payment reminders. Tell the person it waits for them there. The owner can also let reminders go out without approval, on the same page.`,
        approve_at: REMINDERS_LINK,
      },
    };
  }

  const sentBy = by.auto ? 'auto' : by.inPerson ? 'owner' : by.principal;
  const claim = randomUUID();
  let refused: FinanceError | null = null;
  const entry = await changeEntry(storage, ownerGhii, invoiceId, (stored) => {
    const now = stored && withTodaysText(stored, inv);
    const credited = now ? creditedAfterText(now, inv) : null;
    refused = !now || now.state !== 'proposed' ? noReminder()
      : now.sending ? beingSent()
        // The pass read its list before this step: a text that waits for the owner since then is not mailed by it.
        : by.auto && now.auto !== true ? new FinanceError('REMINDER_WAITS_FOR_OWNER', 409, 'This reminder waits for its owner, so the node does not send it by itself.')
        // An approval that names no text may be of the text with the old sum, so after a credit note it is refused too.
        : sameAsShown(reminderTextHash(now, inv), by.textHash) && !(credited && !by.textHash) ? null
          : new FinanceError('REMINDER_CHANGED', 409, credited
            ? `${creditedWords(credited)} Nothing was sent. Read the reminders again and show the person the text with both sums. Write the text again when it names the old sum, or send it as it is with its textHash.`
            : 'The reminder changed after it was shown, so nothing was sent. Read the reminders again, show the person the new text, and send it with its textHash.');
    return refused ? UNCHANGED : {
      ...(now as Reminder), sending: { id: claim, at: new Date().toISOString(), by: sentBy },
      ...(credited ? { owedMinor: credited.nowMinor } : {}),
    };
  });
  if (refused) throw refused as FinanceError;
  const taken = entry as Reminder;

  let handed = false;
  try {
    if (!inv.buyer.email) throw new FinanceError('MISSING_EMAIL', 422, 'The buyer has no email address (buyer.email) on this invoice, so the reminder cannot be mailed.');
    const contact = await ensureContact(storage, ownerGhii, { name: inv.buyer.name, email: inv.buyer.email }, account);
    const company = await sellerCompanyOf(storage, ownerGhii, inv);
    handed = true;
    await sendOutbound(config, storage, ownerGhii, {
      // The setting's own send has no agent behind it: it goes out as the owner's.
      ...(by.auto ? {} : { principal: by.principal }),
      contactId: contact.id, kind: 'invoice', subject: taken.subject, body: taken.message, invoiceId: inv.id,
      ...(company ? { companyId: company.id } : {}),
    });
  } catch (e) {
    const err = asFinanceError(e);
    // An OutboundError says that nothing left. Anything else after the hand-over leaves it open whether
    // the mail did, so the entry stays taken and settleInterrupted reads the send log.
    if (!handed || e instanceof OutboundError) {
      await giveBack(storage, ownerGhii, invoiceId, claim, by, err)
        .catch((x: Error) => { logger.warn(`[reminders] the reminder of invoice ${invoiceId} was not sent, and its record was not written: ${x.message}`); });
    }
    throw err;
  }
  const closed = { state: 'sent' as const, closedAt: new Date().toISOString(), sentBy, sending: null, failed: null };
  const after = await changeEntry(storage, ownerGhii, invoiceId, (now) =>
    now?.state === 'proposed' && now.round === taken.round ? { ...now, ...closed } : UNCHANGED);
  emitChange('finance', ownerGhii);
  return { reminder: viewOf(after ?? { ...taken, ...closed }, inv), sent: true };
}

/**
 * The sends that were interrupted (the process stopped, or the store did not answer after the mail
 * server did). The send log says whether the mail left: then the round is sent. When it does not, the
 * reminder waits for the owner with that said, and the node does not mail it again by itself.
 */
export async function settleInterrupted(deps: Deps, ownerGhii: string, only?: string): Promise<void> {
  const { storage } = deps;
  const old = Object.values((await readReminderBook(storage, ownerGhii)).byInvoice).filter((r) =>
    (only === undefined || r.invoiceId === only) && r.state === 'proposed' && !!r.sending && Date.now() - Date.parse(r.sending.at) > SENDING_STANDS_MS);
  const unknown: string[] = [];
  for (const r of old) {
    const sending = r.sending as NonNullable<Reminder['sending']>;
    const mailed = (await storage.listOutboundMessages({ ownerGhii, invoiceId: r.invoiceId, status: 'sent', limit: 20 }))
      .find((m) => m.createdAt >= sending.at && m.subject === r.subject.slice(0, 300));
    let done = false;
    await changeEntry(storage, ownerGhii, r.invoiceId, (now) => {
      done = now?.sending?.id === sending.id;
      if (!now || !done) return UNCHANGED;
      if (mailed) return { ...now, state: 'sent', closedAt: mailed.createdAt, sentBy: sending.by, sending: null, failed: null };
      return {
        ...now, sending: null, auto: false, told: true,
        failed: {
          at: new Date().toISOString(), tries: now.failed?.tries ?? 0, code: 'SEND_UNKNOWN',
          message: 'The send was interrupted, and it is not known whether the mail left. Ask the customer, or look in the Sent folder, before you send it again.',
        },
      };
    });
    if (done && !mailed) unknown.push(r.invoiceId);
  }
  if (!old.length) return;
  emitChange('finance', ownerGhii);
  if (!unknown.length) return;
  const invoices = await numbersOf(storage, unknown);
  await notify(storage, ownerGhii, {
    type: 'finance_reminder_unknown',
    title: `Check whether the payment reminder left: invoice ${invoices}`,
    body: 'The send was interrupted, so it is not known whether the mail reached the customer. Look at it on the Profit & loss page, Payment reminders. It is not sent again without you.',
    link: REMINDERS_LINK,
    i18n: { key: 'finance_reminder_unknown', vars: { invoices } },
  }).catch((e: Error) => { logger.warn(`[reminders] a send was interrupted, and the owner was not told: ${e.message}`); });
}

/** The invoice numbers as a notification names them: five at most. */
async function numbersOf(storage: Storage, ids: string[]): Promise<string> {
  const numbers: string[] = [];
  for (const id of ids.slice(0, 5)) numbers.push((await storage.getInvoice(id))?.invoiceNumber ?? id);
  return `${numbers.join(', ')}${ids.length > 5 ? ` (+${ids.length - 5})` : ''}`;
}

/** The owner's notification when the node leaves a reminder whose text was written before a credit note. */
export const CREDITED_NOTICE: NoticeText = {
  en: { title: 'Read the payment reminder of invoice {number} again: a part of the invoice was credited', body: 'The reminder is not sent. When its text was written, {buyer} owed {before}, and now owes {now}. Open Profit & loss, Payment reminders, check the sum in the text and approve it.' },
  fi: { title: 'Lue laskun {number} maksumuistutus uudelleen: osa laskusta on hyvitetty', body: 'Muistutusta ei lähetetty. Kun teksti kirjoitettiin, asiakkaan {buyer} velka oli {before}. Nyt se on {now}. Tarkista tekstin summa ja hyväksy muistutus Tuloslaskelma-sivun kohdassa Maksumuistutukset.' },
  es: { title: 'Lee otra vez el recordatorio de pago de la factura {number}: una nota crédito redujo la factura', body: 'El recordatorio no se envió. Cuando se escribió el texto, {buyer} debía {before}, y ahora debe {now}. Abre Pérdidas y ganancias, Recordatorios de pago, revisa el monto del texto y apruébalo.' },
};

/** Tell the owner, once for each new sum, that the node does not mail this text by itself. */
async function tellCredited({ storage }: Deps, ownerGhii: string, invoiceId: string): Promise<void> {
  const inv = await requireOverdue(storage, ownerGhii, invoiceId);
  let credited: ReminderView['creditedAfterText'] = null;
  await changeEntry(storage, ownerGhii, invoiceId, (now) => {
    credited = now ? creditedAfterText(now, inv) : null;
    if (!now || !credited || now.creditTold === inv.totalGrossMinor) { credited = null; return UNCHANGED; }
    return { ...now, creditTold: inv.totalGrossMinor };
  });
  const sums = credited as ReminderView['creditedAfterText'];
  if (!sums) return;
  await sendLocalizedNotice(storage, ownerGhii, { type: 'finance_reminder_proposed', link: REMINDERS_LINK }, CREDITED_NOTICE,
    { number: inv.invoiceNumber ?? '', buyer: inv.buyer.name, before: euros(sums.beforeMinor), now: euros(sums.nowMinor) });
}

/** Whether the node mails this entry itself now: its own, waiting, and not tried today. */
function dueToSend(r: Reminder, today: string): boolean {
  return r.state === 'proposed' && r.auto === true && !r.sending && (!r.failed || r.failed.at.slice(0, 10) < today);
}

/**
 * The node's own sends (`autoSend`): the reminders proposed under it that have not left, each at most once
 * a day. A mail limit ends the pass, and so does PASS_MS; the rest goes on the next one. The caller has read that the
 * setting is on; sendReminder asks it again for each.
 */
export async function sendDueReminders(deps: Deps, ownerGhii: string): Promise<{ sent: string[] }> {
  const today = todayIso();
  const due = Object.values((await readReminderBook(deps.storage, ownerGhii)).byInvoice).filter((r) => dueToSend(r, today));
  const sent: string[] = [];
  const failed: string[] = [];
  let why = '';
  const until = Date.now() + PASS_MS;
  for (const [i, r] of due.entries()) {
    if (Date.now() > until) {
      logger.info(`[reminders] ${ownerGhii}: the mail server is slow, ${due.length - i} reminders wait for the next run`);
      break;
    }
    try {
      if ((await sendReminder(deps, ownerGhii, r.invoiceId, { inPerson: false, principal: 'auto', auto: true })).sent) sent.push(r.invoiceId);
    } catch (e) {
      const code = e instanceof FinanceError ? e.code : '';
      const message = e instanceof Error ? e.message : String(e);
      if (LIMITS.has(code)) {
        logger.info(`[reminders] ${ownerGhii}: a mail limit is reached, ${due.length - sent.length - failed.length} reminders wait for the next run`);
        break;
      }
      // A credit note came after somebody wrote the text: the owner reads it again, and the node does not mail it.
      if (code === 'REMINDER_CHANGED') { await tellCredited(deps, ownerGhii, r.invoiceId); continue; }
      logger.warn(`[reminders] the reminder of invoice ${r.invoiceId} was not sent on its own: ${message}`);
      if (NOT_NOW.has(code) || r.failed) continue;
      failed.push(r.invoiceId);
      why ||= message;
    }
  }
  if (failed.length) {
    const invoices = await numbersOf(deps.storage, failed);
    await notify(deps.storage, ownerGhii, {
      type: 'finance_reminder_failed',
      title: `The payment reminder was not sent: invoice ${invoices}`,
      body: `${why} It is tried again once a day for two weeks. You can also send it yourself on the Profit & loss page, Payment reminders.`,
      link: REMINDERS_LINK,
      i18n: { key: 'finance_reminder_failed', vars: { invoices, reason: why } },
    }).catch((e: Error) => { logger.warn(`[reminders] a reminder was not sent, and the owner was not told: ${e.message}`); });
  }
  return { sent };
}
