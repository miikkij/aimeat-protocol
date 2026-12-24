/**
 * @file src/services/payment-reminders/reminders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Payment reminders for overdue invoices: the proposal, its text, the owner's
 *   approval and the send.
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
 *   STORAGE AND HOW IT GOES STALE. One record under the owner, `finance.reminders` (the reserved
 *   `finance.` prefix: no memory write of an agent or an app reaches it): one entry per unpaid
 *   overdue invoice. The settings are the owner's finance settings (finance-settings.ts). An entry is removed when its invoice is paid or credited; what
 *   was sent stays in the outbound log. So the record holds only what is open.
 * @structure ReminderSettings · Reminder · readReminderBook · writeReminderSettings · ensureReminders ·
 *   listReminders · writeReminderText · sendReminder · dismissReminder
 * @usage const { reminders, settings } = await listReminders({ config, storage }, ownerGhii);
 * @version-history
 *   v1.1.3 — 2026-12-24 — The buyer's contact is saved for the account that asked, or not at all (security
 *     review portion 51, change-prover).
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
import { FinanceError } from '../finance/errors.js';
import { readFinanceSettings, writeFinanceSettings, type ReminderSettings } from '../finance/finance-settings.js';
import { applyOverdue, requireOwnInvoice, todayIso } from '../finance/invoice-service.js';
import { sellerCompanyOf } from '../finance/finvoice-operator.js';
import { euros, finDate } from '../finance/invoice-pdf.js';
import { ensureContact, sendOutbound, OutboundError } from '../outbound/outbound-service.js';
import { requireSenderAccount } from '../outbound/sender-account.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { sendLocalizedNotice, type NoticeText } from '../notifications/localized-notice.js';
import { emitChange } from '../event-bus.js';
import { calendarDayText } from '../../utils/calendar-day.js';
import { sellerLang } from '../finance/seller-language.js';
import { logger } from '../../utils/logger.js';

const KEY = 'finance.reminders';
/** Days between two reminders of one invoice. */
export const REMINDER_GAP_DAYS = 14;
/** The most reminders one invoice gets. */
export const MAX_ROUNDS = 3;

export type { ReminderSettings } from '../finance/finance-settings.js';

export interface Reminder {
  invoiceId: string;
  /** proposed: waits for the owner. sent: mailed. dismissed: the owner did not want this round sent. */
  state: 'proposed' | 'sent' | 'dismissed';
  /** 1 for the first reminder of the invoice, then 2 and 3. */
  round: number;
  subject: string;
  message: string;
  /** Who wrote the text: "template", "owner", or the principal of the AI that wrote it. */
  writtenBy: string;
  proposedAt: string;
  /** When this round was sent or dismissed. */
  closedAt: string | null;
  /** Who sent it: "owner", "auto" (the setting), or a principal. */
  sentBy: string | null;
}

/**
 * The reminder entries by invoice. `settings` is what an owner chose before the settings joined the
 * finance settings (finance-settings.ts reads it until the owner's first write there); it is carried
 * through every write here unchanged and never read by this file.
 */
interface Book { settings?: unknown; byInvoice: Record<string, Reminder> }
type Deps = { config: AimeatConfig; storage: Storage };

function parseBook(v: unknown): Book {
  const raw = (v && typeof v === 'object' ? v : {}) as { settings?: unknown; byInvoice?: Record<string, Reminder> };
  return {
    ...(raw.settings !== undefined ? { settings: raw.settings } : {}),
    byInvoice: raw.byInvoice && typeof raw.byInvoice === 'object' ? { ...raw.byInvoice } : {},
  };
}

export async function readReminderBook(storage: Storage, ownerGhii: string): Promise<Book> {
  return parseBook((await storage.getMemory(ownerGhii, KEY))?.value);
}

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

/** The template a proposal starts from, in the language of the invoice (finance/seller-language.ts). */
function templateText(inv: InvoiceRecord, round: number): { subject: string; message: string } {
  const again = round > 1;
  const lang = sellerLang(inv.seller);
  if (lang === 'fi') {
    return {
      subject: `${again ? `${round}. maksumuistutus` : 'Maksumuistutus'}: lasku ${inv.invoiceNumber}`,
      message: `Hei,\n\nlaskumme ${inv.invoiceNumber} eräpäivä oli ${finDate(inv.dueDate)}, emmekä ole vielä saaneet maksua.\n\nSumma: ${euros(inv.totalGrossMinor)}\nViitenumero: ${inv.referenceNumber}${inv.seller.iban ? `\nTilinumero: ${inv.seller.iban}` : ''}\n\nJos olet jo maksanut laskun, tämä viesti on aiheeton. Lasku on liitteenä.\n\n${inv.seller.name}`,
    };
  }
  if (lang === 'es') {
    return {
      subject: `${again ? `${round}.º recordatorio de pago` : 'Recordatorio de pago'}: factura ${inv.invoiceNumber}`,
      message: `Hola:\n\nNuestra factura ${inv.invoiceNumber} venció el ${calendarDayText(inv.dueDate ?? '', 'es')} y todavía no recibimos el pago.\n\nTotal: ${euros(inv.totalGrossMinor)}\nReferencia de pago: ${inv.referenceNumber}${inv.seller.iban ? `\nCuenta: ${inv.seller.iban}` : ''}\n\nSi ya pagaste, ignora este mensaje. La factura va adjunta.\n\n${inv.seller.name}`,
    };
  }
  return {
    subject: `${again ? `Payment reminder ${round}` : 'Payment reminder'}: invoice ${inv.invoiceNumber}`,
    message: `Hello,\n\nour invoice ${inv.invoiceNumber} was due on ${calendarDayText(inv.dueDate ?? '', 'en')}, and we have not received the payment yet.\n\nTotal: ${euros(inv.totalGrossMinor)}\nPayment reference: ${inv.referenceNumber}${inv.seller.iban ? `\nAccount: ${inv.seller.iban}` : ''}\n\nIf you have already paid, please disregard this message. The invoice is attached.\n\n${inv.seller.name}`,
  };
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

/** The owner's unpaid invoices past their due date, with the lazy overdue transition applied. */
async function unpaidPastDue(storage: Storage, ownerGhii: string): Promise<InvoiceRecord[]> {
  const today = todayIso();
  const rows = await storage.listInvoices({ ownerGhii, status: ['sent', 'overdue'], type: 'invoice', limit: 1000 });
  const out: InvoiceRecord[] = [];
  for (const inv of rows) if (inv.dueDate && inv.dueDate < today) out.push(await applyOverdue(storage, inv));
  return out;
}

/** Whether this invoice gets a new proposal now, and which round it would be. */
function nextRound(inv: InvoiceRecord, entry: Reminder | undefined, settings: ReminderSettings, today: string): number | null {
  if (!inv.dueDate || daysBetween(inv.dueDate, today) < settings.afterDays) return null;
  if (!entry) return 1;
  if (entry.state === 'proposed' || entry.round >= MAX_ROUNDS) return null;
  return daysBetween(entry.closedAt ?? entry.proposedAt, today) >= REMINDER_GAP_DAYS ? entry.round + 1 : null;
}

/**
 * Bring the owner's reminder record up to date: an entry for each unpaid invoice that is late
 * enough and has none open, and no entry for an invoice that is no longer unpaid. Running it twice
 * changes nothing the second time. With `autoSend` on, a new proposal is mailed at once. Returns the
 * invoices that got a new proposal, and tells the owner about those that wait for approval.
 */
export async function ensureReminders(deps: Deps, ownerGhii: string): Promise<{ proposed: string[]; sent: string[] }> {
  const { storage } = deps;
  const unpaid = await unpaidPastDue(storage, ownerGhii);
  const byId = new Map(unpaid.map((inv) => [inv.id, inv]));
  const today = todayIso();
  const made: string[] = [];
  const settings = await settingsOf(storage, ownerGhii);
  await updateRecord(storage, ownerGhii, KEY, parseBook, (cur) => {
    made.length = 0;
    const byInvoice = { ...cur.byInvoice };
    let changed = false;
    for (const id of Object.keys(byInvoice)) if (!byId.has(id)) { delete byInvoice[id]; changed = true; }
    if (settings.propose) {
      for (const inv of unpaid) {
        const round = nextRound(inv, byInvoice[inv.id], settings, today);
        if (round === null) continue;
        byInvoice[inv.id] = {
          invoiceId: inv.id, state: 'proposed', round, ...templateText(inv, round), writtenBy: 'template',
          proposedAt: new Date().toISOString(), closedAt: null, sentBy: null,
        };
        made.push(inv.id);
        changed = true;
      }
    }
    return changed ? { ...cur, byInvoice } : UNCHANGED;
  }, { tag: 'finance' });
  if (!made.length) return { proposed: [], sent: [] };
  emitChange('finance', ownerGhii);
  if (settings.autoSend) {
    const sent: string[] = [];
    for (const id of made) {
      try {
        await sendReminder(deps, ownerGhii, id, { inPerson: false, principal: 'auto', auto: true });
        sent.push(id);
      } catch (e) {
        logger.warn(`[reminders] the reminder of invoice ${id} was not sent on its own: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { proposed: made.filter((id) => !sent.includes(id)), sent };
  }
  const first = byId.get(made[0] as string) as InvoiceRecord;
  await sendLocalizedNotice(
    storage, ownerGhii, { type: 'finance_reminder_proposed', link: '/v1/profile?tab=pnl#pnl-reminders', dates: ['due'] },
    REMINDER_NOTICES[made.length === 1 ? 'one' : 'many'],
    { n: made.length, number: first.invoiceNumber ?? '', buyer: first.buyer.name, sum: euros(first.totalGrossMinor), due: first.dueDate ?? '' },
  );
  return { proposed: made, sent: [] };
}

/** One overdue invoice with its reminder, as the page and the tool list it. */
export interface ReminderLine {
  invoice: {
    id: string; invoiceNumber: string | null; buyerName: string; buyerHasEmail: boolean;
    totalGrossMinor: number; dueDate: string | null; daysLate: number;
  };
  /** Absent while the invoice is not yet late enough for a reminder, or reminders are switched off. */
  reminder: Reminder | null;
}

/** The owner's overdue invoices and their reminders, most overdue first, after bringing the record up to date. */
export async function listReminders(deps: Deps, ownerGhii: string): Promise<{ reminders: ReminderLine[]; settings: ReminderSettings }> {
  await ensureReminders(deps, ownerGhii);
  const book = await readReminderBook(deps.storage, ownerGhii);
  const today = todayIso();
  const unpaid = await unpaidPastDue(deps.storage, ownerGhii);
  const reminders = unpaid
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))
    .map((inv) => ({
      invoice: {
        id: inv.id, invoiceNumber: inv.invoiceNumber, buyerName: inv.buyer.name, buyerHasEmail: !!inv.buyer.email,
        totalGrossMinor: inv.totalGrossMinor, dueDate: inv.dueDate, daysLate: inv.dueDate ? daysBetween(inv.dueDate, today) : 0,
      },
      reminder: book.byInvoice[inv.id] ?? null,
    }));
  return { reminders, settings: await settingsOf(deps.storage, ownerGhii) };
}

/** An invoice a reminder can be about: the owner's, numbered, unpaid and past its due date. */
async function requireOverdue(storage: Storage, ownerGhii: string, invoiceId: string): Promise<InvoiceRecord> {
  const inv = await applyOverdue(storage, await requireOwnInvoice(storage, ownerGhii, invoiceId));
  if (inv.status !== 'overdue' || inv.type !== 'invoice') {
    throw new FinanceError('NOT_OVERDUE', 409, `A payment reminder is for an unpaid invoice past its due date. This invoice is ${inv.status}.`);
  }
  return inv;
}

/**
 * Write the reminder's text: the owner's AI in the owner's tone, or the owner on the page. An
 * invoice that has no open proposal yet gets one with this text. A sent round is not rewritten.
 */
export async function writeReminderText(
  deps: Deps, ownerGhii: string, invoiceId: string, text: { subject?: string; message: string }, writtenBy: string,
): Promise<Reminder> {
  const inv = await requireOverdue(deps.storage, ownerGhii, invoiceId);
  const message = text.message.trim();
  if (message.length < 10 || message.length > 4000) throw new FinanceError('INVALID_REMINDER', 400, 'message is the reminder the customer reads, 10 to 4000 characters');
  const subject = text.subject?.trim().slice(0, 200);
  let refused: FinanceError | null = null;
  const book = await updateRecord(deps.storage, ownerGhii, KEY, parseBook, (cur) => {
    refused = null;
    const entry = cur.byInvoice[invoiceId];
    if (entry && entry.state !== 'proposed') {
      if (entry.round >= MAX_ROUNDS) {
        refused = new FinanceError('REMINDERS_USED', 409, `This invoice has had ${MAX_ROUNDS} reminders. Decide with the customer what happens next.`);
        return UNCHANGED;
      }
      if (daysBetween(entry.closedAt ?? entry.proposedAt, todayIso()) < REMINDER_GAP_DAYS) {
        refused = new FinanceError('REMINDER_TOO_SOON', 409, `A reminder of this invoice was ${entry.state} on ${(entry.closedAt ?? entry.proposedAt).slice(0, 10)}. The next one can be written ${REMINDER_GAP_DAYS} days after it.`);
        return UNCHANGED;
      }
    }
    const round = entry ? (entry.state === 'proposed' ? entry.round : entry.round + 1) : 1;
    const base = entry?.state === 'proposed' ? entry : { ...templateText(inv, round), proposedAt: new Date().toISOString() };
    return {
      ...cur,
      byInvoice: {
        ...cur.byInvoice,
        [invoiceId]: { invoiceId, state: 'proposed' as const, round, subject: subject || base.subject, message, writtenBy, proposedAt: base.proposedAt, closedAt: null, sentBy: null },
      },
    };
  }, { tag: 'finance' });
  if (refused) throw refused as FinanceError;
  emitChange('finance', ownerGhii);
  return book.byInvoice[invoiceId] as Reminder;
}

export interface ReminderSendAnswer {
  reminder: Reminder;
  sent: boolean;
  /** The send was not carried out: the owner approves each reminder. */
  waiting_for_owner?: { reason: string; approve_at: string };
}

/** A refusal of the outbound mail, thrown as this service's own error; anything else as it is. */
function asFinanceError(e: unknown): never {
  if (e instanceof OutboundError) throw new FinanceError(e.code, e.statusCode, e.message);
  throw e;
}

/**
 * Mail the proposed reminder to the invoice's buyer, with the invoice attached, as the company the
 * invoice was made as. By the owner in person, or by anything else only when the owner switched
 * `autoSend` on; otherwise the answer says it waits for the owner and nothing leaves.
 */
export async function sendReminder(
  deps: Deps, ownerGhii: string, invoiceId: string, by: { inPerson: boolean; principal: string; auto?: boolean },
): Promise<ReminderSendAnswer> {
  const { config, storage } = deps;
  const account = await requireSenderAccount(storage, ownerGhii).catch(asFinanceError);
  const inv = await requireOverdue(storage, ownerGhii, invoiceId);
  const book = await readReminderBook(storage, ownerGhii);
  const entry = book.byInvoice[invoiceId];
  if (!entry || entry.state !== 'proposed') throw new FinanceError('NO_REMINDER', 409, 'This invoice has no reminder that waits to be sent. Write one first (action "remind").');
  if (!by.inPerson && !(await settingsOf(storage, ownerGhii)).autoSend) {
    return {
      reminder: entry, sent: false,
      waiting_for_owner: {
        reason: 'The reminder is not sent. Its owner approves each reminder: it waits on the Profit & loss page, Payment reminders. Tell the person it waits for them there. The owner can also let reminders go out without approval, on the same page.',
        approve_at: '/v1/profile?tab=pnl#pnl-reminders',
      },
    };
  }
  if (!inv.buyer.email) throw new FinanceError('MISSING_EMAIL', 422, 'The buyer has no email address (buyer.email) on this invoice, so the reminder cannot be mailed.');
  const contact = await ensureContact(storage, ownerGhii, { name: inv.buyer.name, email: inv.buyer.email }, account).catch(asFinanceError);
  const company = await sellerCompanyOf(storage, ownerGhii, inv);
  try {
    await sendOutbound(config, storage, ownerGhii, {
      // The setting's own send has no agent behind it: it goes out as the owner's.
      ...(by.auto ? {} : { principal: by.principal }),
      contactId: contact.id, kind: 'invoice', subject: entry.subject, body: entry.message, invoiceId: inv.id,
      ...(company ? { companyId: company.id } : {}),
    });
  } catch (e) {
    asFinanceError(e);
  }
  const sentBy = by.auto ? 'auto' : by.inPerson ? 'owner' : by.principal;
  const after = await updateRecord(storage, ownerGhii, KEY, parseBook, (cur) => {
    const now = cur.byInvoice[invoiceId];
    if (!now || now.state !== 'proposed') return UNCHANGED;
    return { ...cur, byInvoice: { ...cur.byInvoice, [invoiceId]: { ...now, state: 'sent' as const, closedAt: new Date().toISOString(), sentBy } } };
  }, { tag: 'finance' });
  emitChange('finance', ownerGhii);
  return { reminder: after.byInvoice[invoiceId] ?? { ...entry, state: 'sent', closedAt: new Date().toISOString(), sentBy }, sent: true };
}

/** The owner does not want this round sent. The next round is proposed after the gap, as after a send. */
export async function dismissReminder(deps: Deps, ownerGhii: string, invoiceId: string): Promise<boolean> {
  await requireOwnInvoice(deps.storage, ownerGhii, invoiceId);
  let had = false;
  await updateRecord(deps.storage, ownerGhii, KEY, parseBook, (cur) => {
    const now = cur.byInvoice[invoiceId];
    if (!now || now.state !== 'proposed') return UNCHANGED;
    had = true;
    return { ...cur, byInvoice: { ...cur.byInvoice, [invoiceId]: { ...now, state: 'dismissed' as const, closedAt: new Date().toISOString() } } };
  }, { tag: 'finance' });
  if (had) emitChange('finance', ownerGhii);
  return had;
}
