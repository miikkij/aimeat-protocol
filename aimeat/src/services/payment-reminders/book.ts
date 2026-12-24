/**
 * @file src/services/payment-reminders/book.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's payment reminder record (`finance.reminders`): what one entry holds, how it is
 *   read and changed, what a caller is shown of it, and the hash that names the text a person approves.
 *
 *   An entry is `proposed` until it is sent or dismissed. While its mail is on its way it stays proposed
 *   and holds `sending`: one send takes it before the mail server is asked, so a second approval at the
 *   same moment mails nothing. A mail that did not go out clears it and leaves `failed`, which is what the
 *   owner and the daily retry read.
 * @structure Reminder · ReminderView · Book · readReminderBook · changeBook · changeEntry · templateText · withTodaysText ·
 *   reminderTextHash · viewOf
 * @usage await changeEntry(storage, ownerGhii, invoiceId, now => now ? { ...now, state: 'sent' } : UNCHANGED);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved out of reminders.ts, with `sending`, `failed`, `auto`, `told` and the text's
 *     hash (security review portion 43).
 */
import type { Storage } from '../../storage/interface.js';
import type { InvoiceRecord } from '../../models/finance-schemas.js';
import { euros, finDate } from '../finance/invoice-pdf.js';
import { sellerLang } from '../finance/seller-language.js';
import { calendarDayText } from '../../utils/calendar-day.js';
import { shownContentHash } from '../finance/shown-content.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

const KEY = 'finance.reminders';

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
  /** The node mails it itself, because `autoSend` was on when it was proposed. False once it gave up. */
  auto?: boolean;
  /** The one send that has it, while its mail is on its way. */
  sending?: { id: string; at: string; by: string } | null;
  /** The last send that did not go out, and how many of the node's own tries did not. */
  failed?: { at: string; tries: number; code: string; message: string } | null;
  /** Whether the owner was told that it waits. Absent on an entry made before 2026-12-23. */
  told?: boolean;
}

/** A reminder as REST and MCP answer it. `textHash` names the subject, the message and the address. */
export interface ReminderView extends Omit<Reminder, 'auto' | 'sending' | 'failed' | 'told'> {
  textHash: string;
  /** Its mail is on its way now. */
  sending: boolean;
  /** The last send that did not go out: when, and why in words. */
  failed: { at: string; code: string; message: string } | null;
}

/**
 * The reminder entries by invoice. `settings` is what an owner chose before the settings joined the
 * finance settings (finance-settings.ts reads it until the owner's first write there); it is carried
 * through every write here unchanged and never read by this folder.
 */
export interface Book { settings?: unknown; byInvoice: Record<string, Reminder> }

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

/** Change the record on the version that was read. `mutate` may run again, so it depends only on its input. */
export function changeBook(storage: Storage, ownerGhii: string, mutate: (cur: Book) => Book | typeof UNCHANGED): Promise<Book> {
  return updateRecord(storage, ownerGhii, KEY, parseBook, mutate, { tag: 'finance' });
}

/** Change one invoice's entry. Answers the entry as stored, or undefined when the invoice has none. */
export async function changeEntry(
  storage: Storage, ownerGhii: string, invoiceId: string, change: (now: Reminder | undefined) => Reminder | typeof UNCHANGED,
): Promise<Reminder | undefined> {
  const book = await changeBook(storage, ownerGhii, (cur) => {
    const next = change(cur.byInvoice[invoiceId]);
    return next === UNCHANGED ? UNCHANGED : { ...cur, byInvoice: { ...cur.byInvoice, [invoiceId]: next } };
  });
  return book.byInvoice[invoiceId];
}

/** The template a proposal starts from, in the language of the invoice (finance/seller-language.ts). `inv` has the sum still owed as its total. */
export function templateText(inv: InvoiceRecord, round: number): { subject: string; message: string } {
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

/**
 * A waiting entry with the text of today's sum: the node's own template follows a credit note that came
 * after the proposal. A text somebody wrote stays as written, and so does one whose mail is on its way.
 */
export function withTodaysText(r: Reminder, inv: InvoiceRecord): Reminder {
  if (r.state !== 'proposed' || r.sending || r.writtenBy !== 'template') return r;
  const text = templateText(inv, r.round);
  return text.subject === r.subject && text.message === r.message ? r : { ...r, ...text };
}

/** What the owner approves: the subject, the message and the address it goes to. */
export function reminderTextHash(r: Pick<Reminder, 'subject' | 'message'>, inv: Pick<InvoiceRecord, 'buyer'>): string {
  return shownContentHash('payment-reminder', { subject: r.subject, message: r.message, to: inv.buyer.email ?? null });
}

export function viewOf(r: Reminder, inv: Pick<InvoiceRecord, 'buyer'>): ReminderView {
  return {
    invoiceId: r.invoiceId, state: r.state, round: r.round, subject: r.subject, message: r.message,
    writtenBy: r.writtenBy, proposedAt: r.proposedAt, closedAt: r.closedAt, sentBy: r.sentBy,
    textHash: reminderTextHash(r, inv),
    sending: r.state === 'proposed' && !!r.sending,
    failed: r.state === 'proposed' && r.failed ? { at: r.failed.at, code: r.failed.code, message: r.failed.message } : null,
  };
}
