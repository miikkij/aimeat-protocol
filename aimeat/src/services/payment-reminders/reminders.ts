/**
 * @file src/services/payment-reminders/reminders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Payment reminders for overdue invoices: the proposal, its text and the owner's
 *   approval. The record is in ./book.ts and the mail in ./send.ts.
 *
 *   HOW A REMINDER COMES TO BE. An invoice that is unpaid `afterDays` days past its due date gets
 *   ONE reminder proposal: a subject and a message, first written from a plain template so the
 *   owner can approve it as it is. The owner's AI rewrites it through the tool
 *   (aimeat_finance_invoice action "remind") or the owner edits it on the page; the record says who
 *   wrote the text. The owner approves and the reminder is mailed. The proposals are made by the
 *   daily job (./job.ts) and, for one owner, whenever their reminders are read (ensureReminders),
 *   so the page and the tool never wait for the job.
 *
 *   ONE PROPOSAL PER INVOICE, NOT TWO. The owner's record holds at most one entry per invoice. An
 *   entry that is proposed stays proposed however many times the check runs. After a reminder was
 *   sent or dismissed, the next round is proposed only after REMINDER_GAP_DAYS, and an invoice gets
 *   at most MAX_ROUNDS reminders; after that the owner decides what to do with the customer.
 *
 *   A REMINDER IS A MESSAGE TO A CUSTOMER. It leaves through the outbound mail service as the
 *   company the invoice was made as (that company's own mail server and address), with the invoice
 *   attached, and the outbound log records it. Sending without the owner's approval is the owner's
 *   own setting (`autoSend`), off by default, and only the owner in person changes it. With it off,
 *   a send by an agent answers `waiting_for_owner` and nothing leaves.
 *
 *   A CREDIT NOTE AFTER THE TEXT. The node's own template follows the sum that is left. A text the owner or
 *   their AI wrote can name the old sum, so it is shown again with both sums and does not leave before that
 *   text is approved with the new one, or rewritten; the node's own send leaves it and tells the owner once.
 *
 *   STORAGE AND HOW IT GOES STALE. One record under the owner, `finance.reminders` (the reserved
 *   `finance.` prefix: no memory write of an agent or an app reaches it): one entry per unpaid
 *   overdue invoice. The settings are the owner's finance settings (finance-settings.ts). An entry is
 *   removed when its invoice was read as paid, credited or gone, never because a list did not name it:
 *   the entry holds which round the customer has had. What was sent stays in the outbound log. So the
 *   record holds only what is open.
 * @structure ReminderSettings · writeReminderSettings · REMINDER_NOTICES · ensureReminders · listReminders ·
 *   writeReminderText · dismissReminder · (./send.ts) sendReminder
 * @usage const { reminders, settings } = await listReminders({ config, storage }, ownerGhii);
 * @version-history
 *   2026-12-29 — A reminder of a read-only or deactivated account waits (services/account/paused.ts).
 *   2026-12-26 — writeReminderText `mayMail`: a text written without outbound:send is not mailed by the
 *     node itself; it waits for the owner (security review portion 73, F-786340f20c).
 *   v1.3.0 — 2026-12-24 — A text somebody wrote keeps the sum it was written for, and asks for the approval
 *     again after a credit note (Jouni, 2026-12-24).
 *   v1.2.1 — 2026-12-23 — A reminder asks for what is left after a credit note of a part of the invoice
 *     (security review portion 44).
 *   v1.2.0 — 2026-12-23 — Every past-due invoice of the owner is read, in pages; the third reminder is the
 *     last one with any number of invoices; a failed send is tried again and told; one mail per approval,
 *     and the approval can name its text (security review portion 43). Record and mail moved to book.ts
 *     and send.ts.
 *   v1.1.2 — 2026-12-23 — The reminder of a seller in a Spanish-speaking country is in Spanish.
 *   v1.1.1 — 2026-12-23 — The owner's notification is written in their language, and the English
 *     reminder writes the due date in words.
 *   v1.1.0 — 2026-12-06 — The settings are read from and written to the finance settings
 *     (finance-settings.ts), one record and one route with the send setting; writeReminderSettings
 *     stays for the deprecated PUT /v1/finance/reminders/settings.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10; the third part of
 *     wish-kuukausilaskutus-muistutus-sahkopostilasku).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvoiceRecord } from '../../models/finance-schemas.js';
import { creditedByInvoice } from '../finance/credit-notes.js';
import { FinanceError } from '../finance/errors.js';
import { readFinanceSettings, writeFinanceSettings, type ReminderSettings } from '../finance/finance-settings.js';
import { requireOwnInvoice, todayIso } from '../finance/invoice-service.js';
import { euros } from '../finance/invoice-pdf.js';
import { UNCHANGED } from '../record-cas.js';
import { sendLocalizedNotice, type NoticeText } from '../notifications/localized-notice.js';
import { emitChange } from '../event-bus.js';
import { pausedAccountSkip } from '../account/paused.js';
import { changeBook, changeEntry, readReminderBook, templateText, viewOf, withTodaysText, type OwedInvoice, type Reminder, type ReminderView } from './internal/book.js';
import { beingSent, REMINDERS_LINK, requireOverdue, sendDueReminders, settleInterrupted } from './internal/send.js';

/** Days between two reminders of one invoice. */
export const REMINDER_GAP_DAYS = 14;
/** The most reminders one invoice gets. */
export const MAX_ROUNDS = 3;
/** How many past-due invoices one read takes, and how many lines one answer holds. */
const PAGE = 500;
const LIST_MAX = 1000;

export type { ReminderSettings } from '../finance/finance-settings.js';
export type { Reminder, ReminderView } from './internal/book.js';
export { sendReminder, type ReminderSendAnswer } from './internal/send.js';

type Deps = { config: AimeatConfig; storage: Storage };

/** The owner's reminder settings, from the finance settings. */
const settingsOf = async (storage: Storage, ownerGhii: string): Promise<ReminderSettings> => (await readFinanceSettings(storage, ownerGhii)).reminders;

/**
 * Change the reminder settings: the finance settings' write (finance-settings.ts), kept for the
 * deprecated PUT /v1/finance/reminders/settings. The caller has already established that this is the
 * owner in person.
 */
export async function writeReminderSettings(storage: Storage, ownerGhii: string, patch: Partial<ReminderSettings>): Promise<ReminderSettings> {
  return (await writeFinanceSettings(storage, ownerGhii, { reminders: patch })).reminders;
}

const daysBetween = (fromIso: string, toIso: string): number =>
  Math.floor((Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`) - Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`)) / 86_400_000);

/**
 * Every unpaid invoice of the owner past its due date, most overdue first, with the sum the buyer still
 * owes as its total: a reminder asks for no money a credit note took off. Nothing is written here.
 */
async function unpaidPastDue(storage: Storage, ownerGhii: string): Promise<OwedInvoice[]> {
  const today = todayIso();
  const credited = await creditedByInvoice(storage, ownerGhii);
  const out: OwedInvoice[] = [];
  for (let after: { dueDate: string; id: string } | undefined; ;) {
    const page = await storage.listInvoicesPastDue(ownerGhii, today, { limit: PAGE, ...(after ? { after } : {}) });
    out.push(...page.map((inv) => ({ ...inv, billedMinor: inv.totalGrossMinor, totalGrossMinor: inv.totalGrossMinor - (credited.get(inv.id) ?? 0) })));
    const last = page.at(-1);
    if (page.length < PAGE || !last?.dueDate) return out;
    after = { dueDate: last.dueDate, id: last.id };
  }
}

/** The entries whose invoice is paid, credited or gone: each one's own invoice says so. */
async function closedEntries(storage: Storage, ownerGhii: string, unpaid: Map<string, InvoiceRecord>): Promise<Set<string>> {
  const closed = new Set<string>();
  for (const id of Object.keys((await readReminderBook(storage, ownerGhii)).byInvoice)) {
    if (unpaid.has(id)) continue;
    const inv = await storage.getInvoice(id);
    if (!inv || inv.ownerGhii !== ownerGhii || (inv.status !== 'sent' && inv.status !== 'overdue')) closed.add(id);
  }
  return closed;
}

/** Whether this invoice gets a new proposal now, and which round it would be. */
function nextRound(inv: InvoiceRecord, entry: Reminder | undefined, settings: ReminderSettings, today: string): number | null {
  if (!inv.dueDate || daysBetween(inv.dueDate, today) < settings.afterDays) return null;
  if (!entry) return 1;
  if (entry.state === 'proposed' || entry.round >= MAX_ROUNDS) return null;
  return daysBetween(entry.closedAt ?? entry.proposedAt, today) >= REMINDER_GAP_DAYS ? entry.round + 1 : null;
}

/** The owner's notification of new proposals, with the names the Profit & loss page has in each language. */
export const REMINDER_NOTICES: Record<'one' | 'many', NoticeText> = {
  one: {
    en: { title: 'Invoice {number} is overdue: a payment reminder waits for your approval', body: '{buyer}, {sum}, was due {due}. Open Profit & loss, Payment reminders, to read the reminder and send it. Your AI can write it in your own tone: say "write the payment reminder for invoice {number}".' },
    fi: { title: 'Lasku {number} on erääntynyt: maksumuistutus odottaa hyväksyntääsi', body: '{buyer}, {sum}, eräpäivä {due}. Lue ja lähetä muistutus Tuloslaskelma-sivun kohdassa Maksumuistutukset. Tekoälysi voi kirjoittaa sen omalla tyylilläsi. Sano: "kirjoita maksumuistutus laskusta {number}".' },
    es: { title: 'La factura {number} está vencida: un recordatorio de pago espera tu aprobación', body: '{buyer}, {sum}, venció el {due}. Abre Pérdidas y ganancias, Recordatorios de pago, para leer el recordatorio y enviarlo. Tu IA puede escribirlo con tu propio tono: di "escribe el recordatorio de pago de la factura {number}".' },
  },
  many: {
    en: { title: '{n} invoices are overdue: payment reminders wait for your approval', body: 'Open Profit & loss, Payment reminders, to read each reminder and send it. Your AI can write them in your own tone: say "write my payment reminders".' },
    fi: { title: '{n} laskua on erääntynyt: maksumuistutukset odottavat hyväksyntääsi', body: 'Lue ja lähetä muistutukset Tuloslaskelma-sivun kohdassa Maksumuistutukset. Tekoälysi voi kirjoittaa ne omalla tyylilläsi. Sano: "kirjoita maksumuistutukseni".' },
    es: { title: '{n} facturas están vencidas: los recordatorios de pago esperan tu aprobación', body: 'Abre Pérdidas y ganancias, Recordatorios de pago, para leer cada recordatorio y enviarlo. Tu IA puede escribirlos con tu propio tono: di "escribe mis recordatorios de pago".' },
  },
};

/** Tell the owner about the reminders that wait for approval and were not told yet, once each. */
async function tellWaiting(storage: Storage, ownerGhii: string, autoSend: boolean, byId: Map<string, InvoiceRecord>): Promise<void> {
  // An entry the node mails itself is not the owner's to approve. One made before `told` existed was
  // told when it was proposed, unless it was meant to go by itself and never did.
  const waits = (r: Reminder): boolean => r.state === 'proposed' && !r.sending && !(autoSend && r.auto)
    && byId.has(r.invoiceId) && (r.told === false || (r.told === undefined && autoSend));
  let ids: string[] = [];
  await changeBook(storage, ownerGhii, (cur) => {
    ids = Object.values(cur.byInvoice).filter(waits).map((r) => r.invoiceId);
    if (!ids.length) return UNCHANGED;
    const byInvoice = { ...cur.byInvoice };
    for (const id of ids) byInvoice[id] = { ...(byInvoice[id] as Reminder), told: true };
    return { ...cur, byInvoice };
  });
  if (!ids.length) return;
  const first = byId.get(ids[0] as string) as InvoiceRecord;
  await sendLocalizedNotice(
    storage, ownerGhii, { type: 'finance_reminder_proposed', link: REMINDERS_LINK, dates: ['due'] },
    REMINDER_NOTICES[ids.length === 1 ? 'one' : 'many'],
    { n: ids.length, number: first.invoiceNumber ?? '', buyer: first.buyer.name, sum: euros(first.totalGrossMinor), due: first.dueDate ?? '' },
  );
}

/**
 * Bring the owner's reminder record up to date: an entry for each unpaid invoice that is late
 * enough and has none open, and no entry for an invoice that is no longer unpaid. Running it twice
 * changes nothing the second time. With `autoSend` on, a new proposal is mailed at once, and one whose
 * mail did not go out is tried again on another day. Returns the invoices that got a new proposal and
 * wait, and those that were mailed, and tells the owner about those that wait for approval.
 * For a read-only or deactivated account nothing is proposed, written or mailed: a look at the list
 * runs this too, and the answer then holds the unpaid invoices alone.
 */
export async function ensureReminders(deps: Deps, ownerGhii: string): Promise<{ proposed: string[]; sent: string[]; unpaid: OwedInvoice[] }> {
  const { storage } = deps;
  if (await pausedAccountSkip(storage, ownerGhii)) return { proposed: [], sent: [], unpaid: await unpaidPastDue(storage, ownerGhii) };
  await settleInterrupted(deps, ownerGhii);
  const unpaid = await unpaidPastDue(storage, ownerGhii);
  const byId = new Map(unpaid.map((inv) => [inv.id, inv]));
  const closed = await closedEntries(storage, ownerGhii, byId);
  const today = todayIso();
  const made: string[] = [];
  const settings = await settingsOf(storage, ownerGhii);
  await changeBook(storage, ownerGhii, (cur) => {
    made.length = 0;
    const byInvoice = { ...cur.byInvoice };
    let changed = false;
    for (const id of closed) if (byInvoice[id]) { delete byInvoice[id]; changed = true; }
    for (const inv of unpaid) {
      const entry = byInvoice[inv.id];
      const fresh = entry && withTodaysText(entry, inv);
      if (fresh && fresh !== entry) { byInvoice[inv.id] = fresh; changed = true; }
    }
    if (settings.propose) {
      for (const inv of unpaid) {
        const round = nextRound(inv, byInvoice[inv.id], settings, today);
        if (round === null) continue;
        byInvoice[inv.id] = {
          invoiceId: inv.id, state: 'proposed', round, ...templateText(inv, round), writtenBy: 'template',
          proposedAt: new Date().toISOString(), closedAt: null, sentBy: null, auto: settings.autoSend, told: false,
        };
        made.push(inv.id);
        changed = true;
      }
    }
    return changed ? { ...cur, byInvoice } : UNCHANGED;
  });
  if (made.length) emitChange('finance', ownerGhii);
  const { sent } = settings.autoSend ? await sendDueReminders(deps, ownerGhii) : { sent: [] };
  await tellWaiting(storage, ownerGhii, settings.autoSend, byId);
  return { proposed: made.filter((id) => !sent.includes(id)), sent, unpaid };
}

/** One overdue invoice with its reminder, as the page and the tool list it. */
export interface ReminderLine {
  invoice: {
    id: string; invoiceNumber: string | null; buyerName: string; buyerHasEmail: boolean;
    totalGrossMinor: number; dueDate: string | null; daysLate: number;
  };
  /** Absent while the invoice is not yet late enough for a reminder, or reminders are switched off. */
  reminder: ReminderView | null;
}

/**
 * The owner's overdue invoices and their reminders, most overdue first, after bringing the record up to
 * date. `total` is how many there are; the answer holds the LIST_MAX most overdue.
 */
export async function listReminders(deps: Deps, ownerGhii: string): Promise<{ reminders: ReminderLine[]; total: number; settings: ReminderSettings }> {
  const { unpaid } = await ensureReminders(deps, ownerGhii);
  const book = await readReminderBook(deps.storage, ownerGhii);
  const today = todayIso();
  const reminders = unpaid.slice(0, LIST_MAX).map((inv) => {
    const entry = book.byInvoice[inv.id];
    return {
      invoice: {
        id: inv.id, invoiceNumber: inv.invoiceNumber, buyerName: inv.buyer.name, buyerHasEmail: !!inv.buyer.email,
        totalGrossMinor: inv.totalGrossMinor, dueDate: inv.dueDate, daysLate: inv.dueDate ? daysBetween(inv.dueDate, today) : 0,
      },
      reminder: entry ? viewOf(entry, inv) : null,
    };
  });
  return { reminders, total: unpaid.length, settings: await settingsOf(deps.storage, ownerGhii) };
}

/**
 * Write the reminder's text: the owner's AI in the owner's tone, or the owner on the page. An
 * invoice that has no open proposal yet gets one with this text. A sent round is not rewritten, and
 * neither is one whose mail is on its way.
 *
 * `mayMail` is whether the writer may put a mail out in the owner's name (outbound:send, which the
 * send itself asks). A reminder the node was to mail by itself waits for the owner instead when its
 * text comes from a writer without it, and the owner is told that it waits.
 */
export async function writeReminderText(
  deps: Deps, ownerGhii: string, invoiceId: string, text: { subject?: string; message: string }, writtenBy: string, mayMail = true,
): Promise<ReminderView> {
  const inv = await requireOverdue(deps.storage, ownerGhii, invoiceId);
  const message = text.message.trim();
  if (message.length < 10 || message.length > 4000) throw new FinanceError('INVALID_REMINDER', 400, 'message is the reminder the customer reads, 10 to 4000 characters');
  const subject = text.subject?.trim().slice(0, 200);
  await settleInterrupted(deps, ownerGhii, invoiceId);
  let refused: FinanceError | null = null;
  const stored = await changeEntry(deps.storage, ownerGhii, invoiceId, (entry) => {
    refused = null;
    if (entry?.state === 'proposed') {
      if (entry.sending) { refused = beingSent(); return UNCHANGED; }
      return {
        ...entry, subject: subject || entry.subject, message, writtenBy, failed: null, owedMinor: inv.totalGrossMinor,
        ...(entry.auto && !mayMail ? { auto: false, told: false } : {}),
      };
    }
    if (entry && entry.round >= MAX_ROUNDS) {
      refused = new FinanceError('REMINDERS_USED', 409, `This invoice has had ${MAX_ROUNDS} reminders. Decide with the customer what happens next.`);
      return UNCHANGED;
    }
    if (entry && daysBetween(entry.closedAt ?? entry.proposedAt, todayIso()) < REMINDER_GAP_DAYS) {
      refused = new FinanceError('REMINDER_TOO_SOON', 409, `A reminder of this invoice was ${entry.state} on ${(entry.closedAt ?? entry.proposedAt).slice(0, 10)}. The next one can be written ${REMINDER_GAP_DAYS} days after it.`);
      return UNCHANGED;
    }
    const round = entry ? entry.round + 1 : 1;
    return {
      invoiceId, state: 'proposed', round, subject: subject || templateText(inv, round).subject, message, writtenBy,
      proposedAt: new Date().toISOString(), closedAt: null, sentBy: null, told: true,
      owedMinor: inv.totalGrossMinor,
    };
  });
  if (refused) throw refused as FinanceError;
  emitChange('finance', ownerGhii);
  return viewOf(stored as Reminder, inv);
}

/** The owner does not want this round sent. The next round is proposed after the gap, as after a send. */
export async function dismissReminder(deps: Deps, ownerGhii: string, invoiceId: string): Promise<boolean> {
  await requireOwnInvoice(deps.storage, ownerGhii, invoiceId);
  await settleInterrupted(deps, ownerGhii, invoiceId);
  let had = false;
  let sending = false;
  await changeEntry(deps.storage, ownerGhii, invoiceId, (now) => {
    had = now?.state === 'proposed';
    sending = had && !!now?.sending;
    if (!now || !had || sending) return UNCHANGED;
    return { ...now, state: 'dismissed', closedAt: new Date().toISOString() };
  });
  if (sending) throw beingSent();
  if (had) emitChange('finance', ownerGhii);
  return had;
}
