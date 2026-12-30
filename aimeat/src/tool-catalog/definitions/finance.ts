/**
 * @file src/tool-catalog/definitions/finance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for bookkeeping from chat: aimeat_finance_invoice (an invoice from
 *   draft to paid, and finding the buyer by name), aimeat_finance_report (the voucher journal, the
 *   VAT report, profit and loss, the VAT codes) and aimeat_finance_voucher (book a receipt, attach its
 *   file, reverse a wrong booking). The REST contract is routes/finance.ts and
 *   routes/finance-ledger.ts; the rules are in services/finance/.
 *
 *   WHY THREE TOOLS. The reports only read, so aimeat_finance_report is offered on finance:read alone
 *   and is marked read-only. aimeat_finance_invoice reads and writes under one name, as its routes
 *   split GET (finance:read) from the writes (finance:write): its catalog scope is the read word,
 *   FINANCE_INVOICE_ACTIONS names the word of each action (read by tool-catalog/action-scopes.ts), and
 *   the node MCP handler asks it per call. The CLI dispatch needs no copy: its routes run requireScope.
 *   aimeat_finance_voucher only writes, so it is offered on finance:write.
 *
 *   WHAT IS NOT HERE. Fiscal years and their locking, the accountant grant and the file exports stay on REST (/v1/finance/...): locking a year and
 *   granting an accountant are the person's own acts, and the exports are files.
 * @structure FINANCE_INVOICE_ACTION_NAMES · FINANCE_INVOICE_ACTIONS · FINANCE_REPORT_NAMES · FINANCE_VOUCHER_ACTION_NAMES · financeTools
 * @usage imported by catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.4.0 — 2026-12-24 — A reminder written before a credit note says so (creditedAfterText), and a sent
 *     invoice waits when it would go another way than its owner approved (Jouni, 2026-12-24).
 *   v1.3.0 — 2026-12-23 — aimeat_finance_voucher: book, attach and reverse (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   v1.2.0 — 2026-12-23 — content_hash on send and again on deliver; the reports say how several currencies
 *     are answered and whose AI cost pnl has (security review portion 44).
 *   v1.1.1 — 2026-12-23 — text_hash on send_reminder: the send names the text the person was shown
 *     (security review portion 43).
 *   2026-12-23 — A seller block takes vatStatus.
 *   v1.1.0 — 2026-12-05 — aimeat_finance_invoice also carries quotes (`kind: "quote"` on draft, list, get,
 *     update, delete, send and deliver; action to_invoice) and payment reminders (actions reminders, remind,
 *     send_reminder), with the inputs kind, title, valid_days, subject and message (NextGen 2026-12 #10).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista; the content of
 *     wish-bookkeeping-has-no-mcp-tool-a-person-s-ai-over-mcp-cannot-cr and wish-kirjanpito-chat-tyokalut).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const READ = 'finance:read';
const WRITE = 'finance:write';

/**
 * The actions of aimeat_finance_invoice. `draft` stays last: the parameter-forwarding probe
 * (test/unit/cli-tool-param-forwarding.test.ts) holds `action` at the last enum value, and `draft`
 * carries the most parameters; the others are measured per action in test/unit/finance-dispatch.test.ts.
 */
export const FINANCE_INVOICE_ACTION_NAMES = [
    'list', 'get', 'buyers', 'update', 'delete', 'send', 'deliver', 'delivery_status', 'mark_paid', 'credit_note',
    'to_invoice', 'reminders', 'remind', 'send_reminder', 'draft',
] as const;
export type FinanceInvoiceAction = typeof FINANCE_INVOICE_ACTION_NAMES[number];

/** aimeat_finance_invoice: action → the permission word its route asks (routes/finance.ts). */
export const FINANCE_INVOICE_ACTIONS: Record<FinanceInvoiceAction, string> = {
    list: READ, get: READ, buyers: READ, delivery_status: READ, reminders: READ,
    draft: WRITE, update: WRITE, delete: WRITE, send: WRITE, deliver: WRITE, mark_paid: WRITE, credit_note: WRITE,
    to_invoice: WRITE, remind: WRITE, send_reminder: WRITE,
};

/** The reports of aimeat_finance_report. `vouchers` stays last: it carries the most filters (see above). */
export const FINANCE_REPORT_NAMES = ['vat_codes', 'voucher', 'vat', 'pnl', 'vouchers'] as const;
export type FinanceReport = typeof FINANCE_REPORT_NAMES[number];

/** The actions of aimeat_finance_voucher, every one a write. `book` stays last: it carries the most parameters (see above). */
export const FINANCE_VOUCHER_ACTION_NAMES = ['attach', 'reverse', 'book'] as const;
export type FinanceVoucherAction = typeof FINANCE_VOUCHER_ACTION_NAMES[number];

/** The invoice statuses, as models/finance-schemas.ts InvoiceStatus (the catalog imports nothing above utils/). */
const INVOICE_STATUSES = ['draft', 'sent', 'paid', 'overdue', 'credited', 'cancelled'] as const;

const PARTY_FIELDS = 'name, businessId, vatId, email, streetAddress, postalCode, city, country (two letters), einvoiceAddress, einvoiceOperator, peppolId (e.g. "0216:003712345671")';
const OWNER = { type: 'string', description: 'An accountant reading a client\'s books: the client\'s account name. Leave out for your own books. Without the client\'s grant it answers ACCOUNTANT_ACCESS_DENIED.', zod: z.string().max(60) } as const;
const PAGE = { type: 'number', description: 'Page number (default 1).', zod: z.number().int().min(1).max(100000) } as const;
const PER_PAGE = { type: 'number', description: 'Rows per page (default 50, max 200).', zod: z.number().int().min(1).max(200) } as const;

export const financeTools = [
    {
        name: 'aimeat_finance_invoice',
        description: 'A sales invoice of the person\'s business, from draft to paid. Amounts are euro; the server computes every total, so never send one. Actions: "buyers" finds a buyer by name (q) among the person\'s earlier invoices and, when you may read contacts, their contacts: each answer has the party block to invoice and has_einvoice_address. "draft" makes a draft from company_id (the company it is sent as; aimeat_company_list) or seller, buyer or buyer_name (looked up the same way: one match is used, several answer BUYER_AMBIGUOUS with the names, none BUYER_NOT_FOUND), and lines [{ description, quantityMilli (thousandths: 12 hours is 12000), unit ("h", "kpl"), unitPriceMinor (cents, without VAT), vatCodeId (aimeat_finance_report report "vat_codes") }]; optional payment_terms_days (default 14) and notes. The answer is the draft with its totals and `delivery`: which of finvoice (e-invoice), email and manual would work now, and why one would not (for example the buyer has no e-invoice address). SEND IT WHEN THE PERSON\'S REQUEST OR YOUR TASK COVERS SENDING THIS INVOICE; otherwise show them the draft and ask first. Give "send" the content_hash of the draft you read or showed: a draft that changed since is not sent (INVOICE_CHANGED or QUOTE_CHANGED names what changed; show it again). "update" changes only the fields you send on a draft; "delete" removes a draft. "send" (id, delivery_method) gives the invoice its number, payment reference and due date: finvoice delivers it as an e-invoice through the server\'s e-invoice operator, also over Peppol when the buyer has a Peppol id (refused, and the invoice stays a draft, when the server has no operator or the buyer no address); email records the method, and you send the mail with aimeat_mail_send and invoice_id; manual means the person delivers the PDF. Only when the person asked to send it without looking first: "draft" with send_now true and delivery_method does both in one call. A SENT INVOICE NEVER CHANGES: correct it with "credit_note" (id), which makes a credit note draft of the whole invoice; "update" its lines to credit a part, or the rest after an earlier credit note, and then send it. "deliver" submits an e-invoice the operator refused; one the operator has, or may have, goes again only with again true, when the person asked for that after hearing the buyer may get it twice. When the person approves each send, their yes covers the way they approved: an invoice they sent by email does not go as an e-invoice, nor the other way round, before they approve that too; the answer is then waiting_for_owner with sent false, so tell them it waits. "delivery_status" asks the operator how the delivery went. "mark_paid" (id, optional paid_at) books the income. "list" answers one line per invoice (filters status, type, from, to, company_id; pages); an unpaid invoice past its due date reads overdue. "get" answers one invoice in full. An invoice that is not the person\'s answers NOT_FOUND. QUOTES: the same actions with kind "quote" work on a quote, which is what the business offers before there is an invoice. "draft" with kind "quote" takes title (what the quote is for), the seller and buyer as an invoice does, lines, and valid_days (default 14); "update", "delete", "get" and "list" (status draft, sent, accepted or expired) work the same. "send" with kind "quote" gives the quote its number (its own series, T-0001), mails its PDF to the buyer\'s email address with a one-time link, and the customer accepts on a page with no account, until the valid-until date; the buyer needs an email address. It is sent as an invoice is: when the request or the task covers it, otherwise after you showed it and asked. That acceptance is recorded as the address and the time; it is not a qualified electronic signature. When the customer accepts, the server makes the invoice draft by itself and tells the person; "to_invoice" (id of the accepted quote) answers that draft, or makes it. "deliver" with kind "quote" mails a sent quote again with a new link. A sent quote never changes: make a new one. PAYMENT REMINDERS: "reminders" lists the unpaid invoices past their due date, each with its reminder when it has one (the server proposes one from a plain template when an invoice is late enough). "remind" (id of the invoice, message, optional subject) writes the reminder in the person\'s own tone: polite, the invoice number, the sum, the due date, what to do if it is already paid. "send_reminder" (id of the invoice) mails it with the invoice attached; give it the textHash of the reminder you showed the person as text_hash, and a text that changed since is not sent (REMINDER_CHANGED). `creditedAfterText` means that a part of the invoice was credited after the text was written, so it may name the old sum: write it again with the new sum, or show it with both sums and send it with its textHash. A reminder with `failed` did not go out, and `failed.message` says why. A send of an invoice or a quote by you goes out at once unless the person chose to approve each send, and a reminder waits unless they let reminders go out on their own: a send that waits answers waiting_for_owner, nothing was sent, and you tell them where it waits. Reading needs "finance:read"; draft, update, delete, send, deliver, mark_paid, credit_note, to_invoice, remind and send_reminder need "finance:write"; sending a quote or a reminder needs "outbound:send" as well.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Invoices', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: READ,
        surfaces: ['agent', 'commerce'],
        input: {
            action: { type: 'string', required: true, enum: FINANCE_INVOICE_ACTION_NAMES, description: 'What to do. "buyers" and "draft" start an invoice; "list" shows how things stand.' },
            id: { type: 'string', description: 'The invoice, or with kind "quote" the quote. Every action but list, buyers, reminders and draft. For "to_invoice" the accepted quote; for "remind" and "send_reminder" the overdue invoice.', zod: z.string().min(1).max(80) },
            kind: { type: 'string', enum: ['invoice', 'quote'], description: 'For draft, list, get, update, delete, send and deliver: "quote" works on quotes. Absent: invoices.' },
            title: { type: 'string', description: 'For "draft" and "update" with kind "quote": what the quote is for, in a few words ("Kitchen renovation").', zod: z.string().min(2).max(140) },
            valid_days: { type: 'number', description: 'For "draft" and "update" with kind "quote": days the quote stays valid from the day it is sent (1-365, default 14).', zod: z.number().int().min(1).max(365) },
            message: { type: 'string', description: 'For "remind": the reminder the customer reads, written in the person\'s tone (10 to 4000 characters).', zod: z.string().min(10).max(4000) },
            subject: { type: 'string', description: 'For "remind": the mail\'s subject line. Absent: the subject the reminder has.', zod: z.string().min(2).max(200) },
            text_hash: { type: 'string', description: 'For "send_reminder": the textHash of the reminder the person read ("reminders" and "remind" answer it). Absent: the text the reminder has now is sent, unless it has creditedAfterText.', zod: z.string().max(64).regex(/^[0-9a-f]{64}$/) },
            content_hash: { type: 'string', description: 'For "send": the content_hash of the draft the person saw ("draft", "update" and "get" answer it, the list has contentHash). Absent: the draft as it is now is sent.', zod: z.string().max(64).regex(/^[0-9a-f]{64}$/) },
            again: { type: 'boolean', description: 'For "deliver" of an invoice: true sends an e-invoice to the operator again although it has gone there, or may have. Only when the person asked for that.' },
            company_id: { type: 'string', description: 'For "draft" and "update": the company the invoice is sent as (aimeat_company_list); its details become the seller. For "list": only that company\'s invoices.', zod: z.string().max(80) },
            seller: { type: 'object', description: `For "draft" and "update", instead of company_id: the seller party { ${PARTY_FIELDS}, iban, bic, vatStatus ("registered" or "not_registered" in the VAT register; one of the person's own companies follows its own record) }.` },
            buyer: { type: 'object', description: `For "draft" and "update": the buyer party { ${PARTY_FIELDS} }. Only what the person stated: leave a field out when it is not known.` },
            buyer_name: { type: 'string', description: 'For "draft" and "update", instead of buyer: the buyer\'s name, looked up among earlier invoices and contacts.', zod: z.string().min(2).max(140) },
            lines: { type: 'array', description: 'For "draft" and "update": the invoice lines [{ description, quantityMilli, unit, unitPriceMinor, vatCodeId }]. On "update" the list replaces the lines.', zod: z.array(z.record(z.string(), z.unknown())).min(1).max(200) },
            payment_terms_days: { type: 'number', description: 'For "draft" and "update": days until the due date (0-120, default 14).', zod: z.number().int().min(0).max(120) },
            notes: { type: 'string', description: 'For "draft" and "update": a free text printed on the invoice.', zod: z.string().max(2000) },
            send_now: { type: 'boolean', description: 'For "draft": true sends the new invoice in the same call, with delivery_method. Only when the person asked for that.' },
            delivery_method: { type: 'string', enum: ['finvoice', 'email', 'manual'], description: 'For "send", and "draft" with send_now: finvoice (e-invoice), email or manual.' },
            reference_style: { type: 'string', enum: ['fi', 'rf'], description: 'For "send", and "draft" with send_now: the payment reference form, fi (Finnish, the default) or rf (international).' },
            paid_at: { type: 'string', description: 'For "mark_paid": when the payment arrived (ISO 8601 time). Absent: now.', zod: z.string().max(40) },
            q: { type: 'string', description: 'For "buyers": part of the buyer\'s name. Empty lists the buyers invoiced before.', zod: z.string().max(140) },
            status: { type: 'string', enum: INVOICE_STATUSES, description: 'For "list": only invoices in this status. With kind "quote": draft, sent, accepted or expired.' },
            type: { type: 'string', enum: ['invoice', 'credit_note'], description: 'For "list": only invoices, or only credit notes.' },
            from: { type: 'string', description: 'For "list": invoice date from (YYYY-MM-DD).', zod: z.string().max(10) },
            to: { type: 'string', description: 'For "list": invoice date to (YYYY-MM-DD).', zod: z.string().max(10) },
            owner: OWNER,
            page: PAGE,
            per_page: PER_PAGE,
        },
    },
    {
        name: 'aimeat_finance_report',
        description: 'Read the books of the person\'s business. report "vat" answers the VAT for a period by VAT code: sales VAT, deductible purchase VAT and the VAT payable (from and to are months, YYYY-MM; to defaults to from). "pnl" answers profit and loss for a period of months: income and expenses by source, the result before taxes, and the VAT payable; aiCostUsd in it is the AI cost of the whole account, also when company_id names one company. When the period has money in several currencies, "vat" and "pnl" have one set of figures for each in byCurrency; never add two currencies together. "vouchers" lists the voucher journal, one booking each: date, description, income or expense, gross amount in cents, the VAT breakdown (filters from and to as dates YYYY-MM-DD, direction, source, company_id; pages). "voucher" answers one voucher (id). "vat_codes" answers the VAT codes valid on a date (default today): an invoice line names one with vatCodeId. Amounts are cents of the currency beside them (EUR unless it says another). A voucher is never edited: a wrong one is reversed with aimeat_finance_voucher. Needs "finance:read".',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Bookkeeping Reports', readOnlyHint: true },
        scope: READ,
        surfaces: ['agent', 'commerce'],
        input: {
            report: { type: 'string', required: true, enum: FINANCE_REPORT_NAMES, description: 'Which report: vat, pnl, vouchers, voucher or vat_codes.' },
            from: { type: 'string', description: 'For "vat" and "pnl": the first month (YYYY-MM). For "vouchers": booking date from (YYYY-MM-DD).', zod: z.string().max(10) },
            to: { type: 'string', description: 'For "vat" and "pnl": the last month (YYYY-MM), default the first. For "vouchers": booking date to (YYYY-MM-DD).', zod: z.string().max(10) },
            company_id: { type: 'string', description: 'Only that company\'s books (aimeat_company_list), or "own" for the person\'s own books, the entries of no company. Absent: every book of the person.', zod: z.string().max(80) },
            id: { type: 'string', description: 'For "voucher": the voucher id.', zod: z.string().min(1).max(80) },
            date: { type: 'string', description: 'For "vat_codes": the date the codes are valid on (YYYY-MM-DD). Absent: today.', zod: z.string().max(10) },
            direction: { type: 'string', enum: ['income', 'expense', 'transfer'], description: 'For "vouchers": only this direction.' },
            source: { type: 'string', enum: ['stripe', 'checkout', 'invoice', 'receipt', 'manual'], description: 'For "vouchers": only bookings from this source.' },
            owner: OWNER,
            page: PAGE,
            per_page: PER_PAGE,
        },
    },
    {
        name: 'aimeat_finance_voucher',
        description: 'Book a receipt into the books of the person\'s business, attach its file, or reverse a wrong booking. Amounts are euro cents: for a receipt in another currency, book the euros that left the account. "book" takes date (of the receipt), description, direction (expense for a purchase, income for a sale), amount_minor (the total paid, VAT included), vat (the receipt\'s VAT per rate) and, when known, counterparty (the shop), payment_method, company_id and attachments. In vat, give each rate one entry { vatCodeId, grossMinor, vatMinor }: grossMinor is that rate\'s share of the total with VAT in it, vatMinor the VAT the receipt prints (leave it out and the server computes it), and the grossMinor amounts add up to amount_minor. The codes valid on the date come from aimeat_finance_report report "vat_codes". Leave vat out only when the receipt shows no VAT: nothing is then deducted. A VOUCHER IS NEVER EDITED OR DELETED, so first call "book" with dry_run true: nothing is stored, and the answer is the entry with its VAT, books (whose books it goes into: company null is the person\'s own), companies_to_choose (their companies, when you named none: ASK WHICH ONE PAID, because an entry with no company is in no company\'s reports), possible_duplicates (vouchers of the same day, direction and amount) and files_not_found. CHECK IT, and send the same call without dry_run when the person\'s request or your task covers the entry and nothing in it is unclear; otherwise show it to them and ask first. If a call ended without an answer, read aimeat_finance_report report "vouchers" before you repeat it. The receipt\'s picture or PDF: store it with aimeat_storage_upload and give its key in attachments, or later with "attach" (id, files). "reverse" (id, reason) books the counter-entry that cancels a voucher, dated today; then book the right one. A voucher is reversed once: the second try answers ALREADY_REVERSED. A date in a locked fiscal year answers FISCAL_YEAR_LOCKED: the person opens the year themselves. A paid invoice and a Stripe payment book their own vouchers: never book those here. Needs "finance:write".',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Book Receipts', readOnlyHint: false, destructiveHint: false, idempotentHint: false },
        scope: WRITE,
        surfaces: ['agent', 'commerce'],
        input: {
            action: { type: 'string', required: true, enum: FINANCE_VOUCHER_ACTION_NAMES, description: 'What to do: book, attach or reverse.' },
            id: { type: 'string', description: 'For "attach" and "reverse": the voucher id.', zod: z.string().min(1).max(80) },
            reason: { type: 'string', description: 'For "reverse": why, in a few words. It is kept in the counter-entry.', zod: z.string().min(1).max(300) },
            files: { type: 'array', description: 'For "attach": the storage keys of the files.', zod: z.array(z.string().min(1).max(1024)).min(1).max(20) },
            date: { type: 'string', description: 'For "book": the date on the receipt (YYYY-MM-DD).', zod: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).max(INPUT_LIMITS.id) },
            description: { type: 'string', description: 'For "book": what was bought or sold, in the person\'s language.', zod: z.string().min(1).max(500) },
            direction: { type: 'string', enum: ['income', 'expense'], description: 'For "book": expense (a purchase) or income (a sale).' },
            amount_minor: { type: 'number', description: 'For "book": the total of the receipt in cents, VAT included, always positive.', zod: z.number().int().positive() },
            vat: { type: 'array', description: 'For "book": the VAT per rate [{ vatCodeId, grossMinor, vatMinor (optional) }], in cents. The grossMinor amounts add up to amount_minor.', zod: z.array(z.record(z.string(), z.unknown())).min(1).max(10) },
            counterparty: { type: 'string', description: 'For "book": the shop, supplier or customer.', zod: z.string().max(200) },
            payment_method: { type: 'string', enum: ['cash', 'card', 'transfer', 'other'], description: 'For "book": how it was paid. Say cash when it was cash.' },
            company_id: { type: 'string', description: 'For "book": the company whose books the entry belongs to (aimeat_company_list). Leave it out only for the person\'s own books.', zod: z.string().max(80) },
            source: { type: 'string', enum: ['receipt', 'manual'], description: 'For "book": receipt (the default), or manual for an entry with no receipt.' },
            attachments: { type: 'array', description: 'For "book": the storage keys of the receipt\'s files.', zod: z.array(z.string().min(1).max(300)).max(20) },
            dry_run: { type: 'boolean', description: 'For "book": true shows the entry and stores nothing. Do this first.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
