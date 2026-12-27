/**
 * @file src/mcp/finance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node MCP surface for bookkeeping: aimeat_finance_invoice, aimeat_finance_report and
 *   aimeat_finance_voucher.
 *   Each action calls the same service function its REST route calls (routes/finance.ts,
 *   routes/finance-ledger.ts), so the body check, the seller and buyer resolution, the lifecycle
 *   rules and the accountant grant exist once. Nothing is decided here except the permission word,
 *   which the route asks through requireScope and this surface asks through the action table
 *   (tool-catalog/action-scopes.ts) at call time.
 *
 *   Identity: the books belong to the account the session acts in (caller().ownerGhii), never to an
 *   id the caller sends. A read may name a client (`owner`) only when that client granted the caller
 *   the accountant role (services/finance/accountant-access.ts). Absent and not-yours answer the same.
 * @structure registerFinanceTools(mcp, storage, config, caller)
 * @usage registerFinanceTools(mcp, storage, config, caller);   // mcp/register-all.ts
 * @version-history
 *   2026-12-26 — action "remind" says whether the writer may send mail, so a text written without
 *     outbound:send waits for the owner (security review portion 73, F-786340f20c).
 *   2026-12-24 — deliver answers waiting_for_owner and sent: false when the owner approved another way of
 *     sending the invoice (Jouni, 2026-12-24).
 *   2026-12-23 — A report of one company reads that company's own books, also with no organism.
 *   v1.2.0 — 2026-12-23 — aimeat_finance_voucher: book, attach and reverse (services/finance/voucher-requests.ts, vouchers.ts).
 *   v1.2.0 — 2026-12-23 — send takes content_hash (invoices and quotes) and deliver takes again (security
 *     review portion 44, F-4a7cf9aab4, F-226c341a0b).
 *   v1.1.3 — 2026-12-23 — send_reminder takes text_hash, and reminders answers `total` (security review portion 43).
 *   v1.1.2 — 2026-12-06 — Comments name the quote routes at their new path (routes/finance/finance-quotes.ts).
 *   v1.1.1 — 2026-12-06 — A deleted draft's waiting send is cleared through the one service of invoices
 *     and quotes (kind "invoice").
 *   v1.1.0 — 2026-12-05 — aimeat_finance_invoice carries quotes (kind "quote", to_invoice) and payment
 *     reminders (reminders, remind, send_reminder), each through the service function its REST route calls
 *     (routes/finance-quotes.ts) (NextGen 2026-12 #10).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { requiredScopeForAction } from '../tool-catalog/action-scopes.js';
import { FINANCE_INVOICE_ACTION_NAMES, FINANCE_REPORT_NAMES, FINANCE_VOUCHER_ACTION_NAMES } from '../tool-catalog/definitions/finance.js';
import { toolError } from './tool-error.js';
import { withCaughtError } from './tool-fault.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { emitChange } from '../services/event-bus.js';
import { FinanceError } from '../services/finance/errors.js';
import { CompanyError } from '../services/company-record/own-company.js';
import { createCreditNote, deleteDraft } from '../services/finance/invoice-service.js';
import {
  draftInvoice, patchDraft, listInvoicePage, readInvoice, sendInvoice, payInvoice, deliverInvoice,
  refreshInvoiceDelivery, invoiceAnswer, parseBody, DraftSchema, DraftChangeSchema, SendSchema, DeliverSchema, MarkPaidSchema,
} from '../services/finance/invoice-requests.js';
import { findBuyers } from '../services/finance/buyer-lookup.js';
import { clearSendRequest } from '../services/finance/send-approval.js';
import { deleteQuoteDraft } from '../services/quotes/quote-service.js';
import {
  draftQuote, patchQuote, listQuotePage, readQuote, sendQuote, mailQuote, quoteToInvoice, QuoteDraftSchema, QuoteChangeSchema, QuoteSendSchema,
} from '../services/quotes/quote-requests.js';
import { listReminders, writeReminderText, sendReminder } from '../services/payment-reminders/reminders.js';
import { financeReadOwner } from '../services/finance/accountant-access.js';
import { resolveBooks } from '../services/finance/company-scope.js';
import { listVoucherPage, readVoucher, vatCodesFor } from '../services/finance/ledger-reads.js';
import { vatPeriodReport } from '../services/finance/vat-report.js';
import { pnlReport } from '../services/finance/pnl.js';
import { reverseVoucher } from '../services/finance/vouchers.js';
import { VoucherSchema, bookVoucherRequest, attachFiles } from '../services/finance/voucher-requests.js';

const ok = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The draft body POST and PATCH /v1/finance/invoices take, from the tool's input: only the fields sent. */
function draftBody(a: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of ['company_id', 'seller', 'buyer', 'buyer_name', 'lines', 'payment_terms_days', 'notes'] as const) {
    if (a[key] !== undefined) body[key] = a[key];
  }
  return body;
}

/** The quote body POST and PATCH /v1/finance/quotes take, from the tool's input: only the fields sent. */
function quoteBody(a: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of ['company_id', 'seller', 'buyer', 'buyer_name', 'title', 'lines', 'valid_days', 'payment_terms_days', 'notes'] as const) {
    if (a[key] !== undefined) body[key] = a[key];
  }
  return body;
}

/** The body POST /v1/finance/vouchers takes, from the tool's input: only the fields sent. */
function voucherBody(a: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = { source: a.source ?? 'receipt' };
  for (const key of ['date', 'description', 'direction', 'amount_minor', 'vat', 'counterparty', 'payment_method', 'company_id', 'attachments', 'dry_run'] as const) {
    if (a[key] !== undefined) body[key] = a[key];
  }
  return body;
}

/** The send body POST /v1/finance/invoices/:id/send takes, from the tool's input. */
function sendBody(a: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(a.delivery_method !== undefined ? { delivery_method: a.delivery_method } : {}),
    ...(a.reference_style !== undefined ? { reference_style: a.reference_style } : {}),
  };
}

/** The draft the person was shown, for a send of an invoice or a quote; a draft that changed since is not sent. */
const shownDraft = (a: Record<string, unknown>): Record<string, unknown> => (a.content_hash !== undefined ? { content_hash: a.content_hash } : {});

export function registerFinanceTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };

  /** The session's permission word for one call: null when held, else the SCOPE_DENIED answer. */
  const denied = (tool: string, c: CallerContext, word: string | null) => (word && !c.has(word)
    ? { content: [{ type: 'text' as const, text: scopeDeniedText(tool, [word], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const }
    : null);

  /** A service refusal is the REST route's code; anything else is a fault the wrapper judges. */
  const failed = (err: unknown) => {
    if (err instanceof FinanceError || err instanceof CompanyError) return toolError(err.code, err.message);
    return withCaughtError(toolError('FINANCE_ERROR', err instanceof Error ? err.message : String(err)), err);
  };

  mcp.registerTool('aimeat_finance_invoice', {
    description: descriptionFor('aimeat_finance_invoice'),
    inputSchema: zodShapeFor('aimeat_finance_invoice'),
    annotations: annotationsFor('aimeat_finance_invoice'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const action = str(a.action);
    if (!(FINANCE_INVOICE_ACTION_NAMES as readonly string[]).includes(action)) {
      return toolError('INVALID_INPUT', `action is one of ${FINANCE_INVOICE_ACTION_NAMES.join(', ')}.`);
    }
    const c = caller();
    const refusal = denied('aimeat_finance_invoice', c, requiredScopeForAction('aimeat_finance_invoice', action));
    if (refusal) return refusal;
    const owner = c.ownerGhii;
    // A buyer_name lookup reads the contacts only for a caller that may read them (GET /v1/contacts asks contacts:read).
    const reach = { contacts: c.has('contacts:read') };
    // Who asks for a send: an agent's send waits for the owner unless the owner allowed it (send-approval.ts).
    const by = { inPerson: c.inPerson, principal: c.principal };
    const id = str(a.id);
    const quote = a.kind === 'quote';
    // A quote's send, its mail and a reminder's send put a mail out in the owner's name: the routes ask
    // outbound:send beside finance:write (routes/finance/finance-quotes.ts), and so does this surface.
    if ((quote && (action === 'send' || action === 'deliver')) || action === 'send_reminder') {
      const mailRefusal = denied('aimeat_finance_invoice', c, 'outbound:send');
      if (mailRefusal) return mailRefusal;
    }
    try {
      // ── Payment reminders (routes/finance/finance-quotes.ts, /v1/finance/reminders) ──
      if (action === 'reminders') {
        const { reminders, total, settings } = await listReminders(deps, owner);
        return ok({ reminders, total, settings: { propose: settings.propose, after_days: settings.afterDays, auto_send: settings.autoSend } });
      }
      if (action === 'remind' || action === 'send_reminder' || action === 'to_invoice') {
        if (!id) return toolError('INVALID_INPUT', `action "${action}" names the ${action === 'to_invoice' ? 'accepted quote' : 'overdue invoice'} with id.`);
        if (action === 'remind') {
          const message = str(a.message);
          if (message.trim().length < 10) return toolError('INVALID_REMINDER', 'message is the reminder the customer reads, 10 to 4000 characters');
          const reminder = await writeReminderText(deps, owner, id, { message, ...(str(a.subject) ? { subject: str(a.subject) } : {}) }, c.inPerson ? 'owner' : c.principal, c.has('outbound:send'));
          return ok({ reminder, next: 'The reminder waits for the person on the Profit & loss page, Payment reminders (/v1/profile?tab=pnl#pnl-reminders): show them the text. "send_reminder" mails it when they allowed reminders without approval.' });
        }
        if (action === 'send_reminder') return ok(await sendReminder(deps, owner, id, { ...by, ...(str(a.text_hash) ? { textHash: str(a.text_hash) } : {}) }));
        const made = await quoteToInvoice(deps, owner, id);
        emitChange('finance', owner);
        return ok(made);
      }
      // ── Quotes (routes/finance/finance-quotes.ts, /v1/finance/quotes) ──
      if (quote) {
        if (action === 'list') {
          return ok(await listQuotePage(deps, owner, { page: a.page, per_page: a.per_page, status: a.status, company: a.company_id }));
        }
        if (action === 'draft') {
          const answer = await draftQuote(deps, owner, parseBody(QuoteDraftSchema, quoteBody(a), 'INVALID_QUOTE'), reach);
          emitChange('finance', owner);
          return ok(answer);
        }
        if (!id) return toolError('INVALID_INPUT', `action "${action}" names the quote with id.`);
        if (action === 'get') return ok(await readQuote(deps, owner, id));
        let answer: unknown;
        if (action === 'update') answer = await patchQuote(deps, owner, id, parseBody(QuoteChangeSchema, quoteBody(a), 'INVALID_QUOTE'), reach);
        else if (action === 'delete') { await deleteQuoteDraft(storage, owner, id); answer = { removed: id }; }
        else if (action === 'send') answer = await sendQuote(deps, owner, id, by, parseBody(QuoteSendSchema, shownDraft(a), 'INVALID_SEND'));
        else if (action === 'deliver') answer = await mailQuote(deps, owner, id, c.principal);
        else return toolError('INVALID_INPUT', 'With kind "quote", action is one of list, get, draft, update, delete, send, deliver, to_invoice.');
        emitChange('finance', owner);
        return ok(answer);
      }
      if (action === 'buyers') {
        return ok(await findBuyers(storage, owner, str(a.q).slice(0, 140), reach));
      }
      if (action === 'list') {
        const books = await financeReadOwner(config, storage, owner, a.owner);
        return ok(await listInvoicePage(storage, books, {
          page: a.page, per_page: a.per_page, status: a.status, type: a.type, from: a.from, to: a.to,
          company: a.company_id, view: 'summary',
        }));
      }
      if (action === 'draft') {
        // POST /v1/finance/invoices. `send` rides along only when the caller asked to send in this call.
        const body = draftBody(a);
        if (a.send_now === true) body.send = sendBody(a);
        const answer = await draftInvoice(deps, owner, parseBody(DraftSchema, body, 'INVALID_INVOICE'), reach, by);
        emitChange('finance', owner);
        return ok(answer);
      }
      if (!id) return toolError('INVALID_INPUT', `action "${action}" names the invoice with id.`);
      switch (action) {
        case 'get': return ok(await readInvoice(deps, await financeReadOwner(config, storage, owner, a.owner), id));
        case 'update': {
          const answer = await patchDraft(deps, owner, id, parseBody(DraftChangeSchema, draftBody(a), 'INVALID_INVOICE'), reach);
          emitChange('finance', owner);
          return ok(answer);
        }
        case 'delete': {
          await deleteDraft(storage, owner, id);
          await clearSendRequest(storage, owner, 'invoice', id);
          emitChange('finance', owner);
          return ok({ removed: id });
        }
        case 'send': {
          try {
            const answer = await sendInvoice(deps, owner, id, parseBody(SendSchema, { ...sendBody(a), ...shownDraft(a) }, 'INVALID_SEND'), by);
            emitChange('finance', owner);
            return ok(answer);
          } catch (err) {
            // A refused submission left a sent invoice: the pages that list invoices read it again.
            if (err instanceof FinanceError && err.statusCode !== 400 && err.statusCode !== 404) emitChange('finance', owner);
            throw err;
          }
        }
        case 'deliver': {
          const answer = await deliverInvoice(deps, owner, id, parseBody(DeliverSchema, a.again !== undefined ? { again: a.again } : {}, 'INVALID_DELIVERY'), by);
          emitChange('finance', owner);
          return ok(answer.waiting_for_owner ? { ...answer, sent: false } : answer);
        }
        case 'delivery_status': {
          const answer = await refreshInvoiceDelivery(deps, owner, id);
          emitChange('finance', owner);
          return ok(answer);
        }
        case 'mark_paid': {
          const answer = await payInvoice(deps, owner, id, parseBody(MarkPaidSchema, a.paid_at !== undefined ? { paid_at: a.paid_at } : {}, 'INVALID_PAYMENT'));
          emitChange('finance', owner);
          return ok(answer);
        }
        default: {
          // credit_note: POST /v1/finance/invoices/:id/credit-note.
          const invoice = await createCreditNote(storage, owner, id);
          emitChange('finance', owner);
          return ok(await invoiceAnswer(deps, owner, invoice));
        }
      }
    } catch (err) {
      return failed(err);
    }
  });

  mcp.registerTool('aimeat_finance_report', {
    description: descriptionFor('aimeat_finance_report'),
    inputSchema: zodShapeFor('aimeat_finance_report'),
    annotations: annotationsFor('aimeat_finance_report'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const report = str(a.report);
    if (!(FINANCE_REPORT_NAMES as readonly string[]).includes(report)) {
      return toolError('INVALID_INPUT', `report is one of ${FINANCE_REPORT_NAMES.join(', ')}.`);
    }
    const c = caller();
    // The catalog scope is the read word, and the tool is offered on it; asked again here because a
    // node in warn-only scope mode (config.mcpEnforceScopes=false) registers every tool regardless.
    const refusal = denied('aimeat_finance_report', c, 'finance:read');
    if (refusal) return refusal;
    try {
      if (report === 'vat_codes') return ok(await vatCodesFor(storage, a.date));
      const books = await financeReadOwner(config, storage, c.ownerGhii, a.owner);
      if (report === 'voucher') {
        if (!str(a.id)) return toolError('INVALID_INPUT', 'report "voucher" names the voucher with id.');
        return ok(await readVoucher(storage, books, str(a.id)));
      }
      if (report === 'vouchers') {
        return ok(await listVoucherPage(storage, books, {
          page: a.page, per_page: a.per_page, company: a.company_id, source: a.source, direction: a.direction, from: a.from, to: a.to,
        }));
      }
      // vat and pnl: GET /v1/finance/vat-report and /v1/finance/pnl. The period is months, and `to` defaults to `from`.
      const from = str(a.from);
      if (!from) return toolError('INVALID_PERIOD', 'from (yyyy-mm) is required');
      const to = str(a.to) || from;
      const scope = await resolveBooks(storage, books, a.company_id);
      return ok({ report: report === 'vat' ? await vatPeriodReport(storage, books, from, to, scope) : await pnlReport(storage, books, from, to, scope) });
    } catch (err) {
      return failed(err);
    }
  });

  mcp.registerTool('aimeat_finance_voucher', {
    description: descriptionFor('aimeat_finance_voucher'),
    inputSchema: zodShapeFor('aimeat_finance_voucher'),
    annotations: annotationsFor('aimeat_finance_voucher'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    const action = str(a.action);
    if (!(FINANCE_VOUCHER_ACTION_NAMES as readonly string[]).includes(action)) {
      return toolError('INVALID_INPUT', `action is one of ${FINANCE_VOUCHER_ACTION_NAMES.join(', ')}.`);
    }
    const c = caller();
    // Asked again here for a node in warn-only scope mode, as aimeat_finance_report does.
    const refusal = denied('aimeat_finance_voucher', c, 'finance:write');
    if (refusal) return refusal;
    const owner = c.ownerGhii;
    const id = str(a.id);
    try {
      if (action === 'book') {
        // POST /v1/finance/vouchers. A receipt unless the caller says manual.
        const answer = await bookVoucherRequest(storage, owner, parseBody(VoucherSchema, voucherBody(a), 'INVALID_VOUCHER'), c.principal);
        if (answer.booked) emitChange('finance', owner);
        return ok(answer);
      }
      if (!id) return toolError('INVALID_INPUT', `action "${action}" names the voucher with id.`);
      if (action === 'attach') {
        const answer = await attachFiles(storage, owner, id, a.files, c.principal);
        emitChange('finance', owner);
        return ok(answer);
      }
      const reason = str(a.reason).trim();
      if (!reason || reason.length > 300) return toolError('INVALID_REASON', 'reason is required (max 300 chars)');
      const voucher = await reverseVoucher(storage, owner, id, reason);
      emitChange('finance', owner);
      return ok({ voucher });
    } catch (err) {
      return failed(err);
    }
  });
}
