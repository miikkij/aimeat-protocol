/**
 * @file src/routes/finance/finance-quotes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sales quotes and payment reminders of the finance domain: a quote from draft to
 *   sent to accepted, the invoice draft made from an accepted quote, and the reminder of an
 *   overdue invoice from proposal to send. The rules are in services/quotes/ and
 *   services/payment-reminders/; handlers stay thin.
 *
 *   Identity: records are keyed to the OWNER behind the session (owner, the owner's agent, or an
 *   app-grant token all resolve to the same account), as on the invoice routes (routes/finance.ts).
 *   Absent and not-yours answer identically (404). A quote is not part of the books, so an
 *   accountant's grant does not reach these routes.
 *
 *   What needs the owner in person: declining a send that waits, the reminder settings, and
 *   dismissing a reminder. A send of a quote or a reminder by anything else waits for the owner
 *   unless the owner allowed it (202 with `waiting_for_owner`).
 *
 *   The customer's own routes, for the acceptance link, are in routes/docsign/docsign-link.ts.
 * @structure financeQuotesRouter: quotes (POST, GET, GET :id, PATCH, DELETE, send, mail, send-request,
 *   invoice, pdf) · reminders (GET, PUT settings, PUT :invoiceId, POST :invoiceId/send, DELETE :invoiceId)
 * @usage app.use(financeQuotesRouter(config, storage)) in routes-loader
 * @version-history
 *   2026-12-26 — PUT /v1/finance/reminders/:invoiceId says whether the writer may send mail, so a text
 *     written without outbound:send waits for the owner (security review portion 73, F-786340f20c).
 *   v1.2.0 — 2026-12-23 — A quote's send takes `content_hash`, the draft the person was shown (security
 *     review portion 44, F-4a7cf9aab4).
 *   v1.1.2 — 2026-12-23 — A reminder's send takes text_hash, the text the person was shown, and the list
 *     answers `total` (security review portion 43).
 *   v1.1.1 — 2026-12-06 — Moved from src/routes/finance-quotes.ts into the finance domain folder;
 *     nothing else changed.
 *   v1.1.0 — 2026-12-06 — PUT /v1/finance/reminders/settings is a deprecated alias of the finance
 *     settings (PUT /v1/finance/settings); a quote's waiting send is declined through the one service
 *     of invoices and quotes (services/finance/send-approval.ts).
 *   v1.0.1 — 2026-12-05 — The quote PDF is saved under a name that says what it is
 *     ("Tarjous T-0001 <title> <seller>.pdf"), sent with the RFC 5987 form for its Finnish letters.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { requireOwnerPrincipal } from '../../auth/account-security.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { emitChange } from '../../services/event-bus.js';
import { FinanceError } from '../../services/finance/errors.js';
import { CompanyError } from '../../services/company-record/own-company.js';
import { deleteQuoteDraft } from '../../services/quotes/quote-service.js';
import { attachmentDisposition } from '../../utils/file-download-headers.js';
import {
  draftQuote, patchQuote, listQuotePage, readQuote, sendQuote, mailQuote, declineQuoteSend, quoteToInvoice, quotePdf,
  QuoteDraftSchema, QuoteChangeSchema, QuoteSendSchema,
} from '../../services/quotes/quote-requests.js';
import {
  listReminders, writeReminderSettings, writeReminderText, sendReminder, dismissReminder,
} from '../../services/payment-reminders/reminders.js';

const ReminderSettingsSchema = z.object({
  propose: z.boolean().optional(),
  after_days: z.number().int().min(0).max(90).optional(),
  auto_send: z.boolean().optional(),
}).strict();

const ReminderTextSchema = z.object({
  subject: z.string().min(2).max(200).optional(),
  message: z.string().min(10).max(4000),
}).strict();

/** The send took any body and read none of it before `text_hash`, so another field is not refused. */
const ReminderSendSchema = z.object({ text_hash: z.string().max(64).regex(/^[0-9a-f]{64}$/).optional() });

export function financeQuotesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { config, storage };
  const resolve = (req: Request): string => callerOf(req, config.nodeId, storage).ownerGhii;
  const reach = (req: Request): { contacts: boolean } => ({ contacts: callerOf(req, config.nodeId, storage).has('contacts:read') });
  const sender = (req: Request): { inPerson: boolean; principal: string } => {
    const c = callerOf(req, config.nodeId, storage);
    return { inPerson: c.inPerson, principal: c.principal };
  };
  const sendErr = (res: Response, e: unknown): boolean => {
    if (e instanceof FinanceError || e instanceof CompanyError) {
      res.status(e.statusCode).json(error(config.nodeId, e.code, e.message));
      return true;
    }
    return false;
  };

  // ── Quotes ─────────────────────────────────────────────────────────────────

  // Create a quote draft.
  router.post('/v1/finance/quotes', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = QuoteDraftSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_QUOTE', parsed.error.message));
        return;
      }
      const answer = await draftQuote(deps, resolve(req), parsed.data, reach(req));
      emitChange('finance', resolve(req));
      res.status(201).json(success(config.nodeId, answer, [
        { description: 'Send the quote to the customer', method: 'POST', url: `/v1/finance/quotes/${answer.quote.id}/send` },
      ]));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // List quotes, one line each (lazy expiry applied per returned row).
  router.get('/v1/finance/quotes', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const { quotes, total, page, per_page } = await listQuotePage(deps, resolve(req), req.query as Record<string, unknown>);
      res.json(success(config.nodeId, { quotes, total }, undefined, { page, per_page, total }));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  router.get('/v1/finance/quotes/:id', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      res.json(success(config.nodeId, await readQuote(deps, resolve(req), req.params.id as string)));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // Edit a draft: only the fields sent change (a sent quote never changes → 409).
  router.patch('/v1/finance/quotes/:id', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = QuoteChangeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_QUOTE', parsed.error.message));
        return;
      }
      const answer = await patchQuote(deps, resolve(req), req.params.id as string, parsed.data, reach(req));
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, answer));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  router.delete('/v1/finance/quotes/:id', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      await deleteQuoteDraft(storage, resolve(req), req.params.id as string);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { removed: req.params.id }));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // Draft → sent: the number, the valid-until date, the customer's acceptance link and the mail.
  // Two words: the quote is written, and a mail leaves in the owner's name. `content_hash` names the draft
  // the person was shown: when it changed since, nothing is sent (409 QUOTE_CHANGED).
  router.post('/v1/finance/quotes/:id/send', requireAuth(), requireScope('finance:write'), requireScope('outbound:send'), async (req, res) => {
    try {
      const parsed = QuoteSendSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_SEND', 'content_hash is the content_hash of the quote as GET /v1/finance/quotes/:id answers it: 64 hexadecimal characters.'));
        return;
      }
      const answer = await sendQuote(deps, resolve(req), req.params.id as string, sender(req), parsed.data);
      emitChange('finance', resolve(req));
      if (answer.waiting_for_owner) {
        res.status(202).json(success(config.nodeId, { ...answer, sent: false }));
        return;
      }
      res.json(success(config.nodeId, { ...answer, sent: true }));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // Mail a sent quote again, with a new link; the earlier link stops working when the new mail has left.
  router.post('/v1/finance/quotes/:id/mail', requireAuth(), requireScope('finance:write'), requireScope('outbound:send'), async (req, res) => {
    try {
      const answer = await mailQuote(deps, resolve(req), req.params.id as string, sender(req).principal);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, answer));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // The owner declines a send that waits for them; the draft stays.
  router.delete('/v1/finance/quotes/:id/send-request', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      const declined = await declineQuoteSend(deps, resolve(req), req.params.id as string);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { declined }));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // The invoice draft of an accepted quote: made now, or the one that exists.
  router.post('/v1/finance/quotes/:id/invoice', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const { quote, invoice, created } = await quoteToInvoice(deps, resolve(req), req.params.id as string);
      emitChange('finance', resolve(req));
      res.status(created ? 201 : 200).json(success(config.nodeId, { quote, invoice, created }, [
        { description: 'Send the invoice', method: 'POST', url: `/v1/finance/invoices/${invoice.id}/send` },
      ]));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // The quote as an A4 PDF. A sent quote renders to the same bytes every time; a draft is a preview.
  router.get('/v1/finance/quotes/:id/pdf', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const { pdf, name } = await quotePdf(deps, resolve(req), req.params.id as string);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', attachmentDisposition(name));
      res.send(pdf);
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // ── Payment reminders ──────────────────────────────────────────────────────

  // The overdue invoices with their reminders, and the settings. Reading brings the proposals up to date.
  router.get('/v1/finance/reminders', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const { reminders, total, settings } = await listReminders(deps, resolve(req));
      res.json(success(config.nodeId, {
        reminders, total, settings: { propose: settings.propose, after_days: settings.afterDays, auto_send: settings.autoSend },
      }));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // DEPRECATED alias, kept for one release: the reminder settings are part of the finance settings,
  // PUT /v1/finance/settings (reminders_propose, reminders_after_days, reminders_auto_send). This
  // writes the same record through the same service. Changed by the owner in person only.
  router.put('/v1/finance/reminders/settings', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      const parsed = ReminderSettingsSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_SETTINGS', parsed.error.message));
        return;
      }
      const s = await writeReminderSettings(storage, resolve(req), {
        ...(parsed.data.propose !== undefined ? { propose: parsed.data.propose } : {}),
        ...(parsed.data.after_days !== undefined ? { afterDays: parsed.data.after_days } : {}),
        ...(parsed.data.auto_send !== undefined ? { autoSend: parsed.data.auto_send } : {}),
      });
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { settings: { propose: s.propose, after_days: s.afterDays, auto_send: s.autoSend } }));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // Write the reminder's text for one overdue invoice: the owner's AI, or the owner on the page.
  router.put('/v1/finance/reminders/:invoiceId', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = ReminderTextSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_REMINDER', parsed.error.message));
        return;
      }
      const c = callerOf(req, config.nodeId, storage);
      const reminder = await writeReminderText(deps, resolve(req), req.params.invoiceId as string, parsed.data, c.inPerson ? 'owner' : c.principal, c.has('outbound:send'));
      res.json(success(config.nodeId, { reminder }, [
        { description: 'Send the reminder', method: 'POST', url: `/v1/finance/reminders/${req.params.invoiceId as string}/send` },
      ]));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // Mail the reminder to the invoice's buyer. By anything but the owner in person it waits for the
  // owner unless the owner allowed reminders to go out without approval (202). `text_hash` names the text
  // the person was shown: when the reminder changed since, nothing is mailed (409 REMINDER_CHANGED).
  router.post('/v1/finance/reminders/:invoiceId/send', requireAuth(), requireScope('finance:write'), requireScope('outbound:send'), async (req, res) => {
    try {
      const parsed = ReminderSendSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'text_hash is the textHash of the reminder as GET /v1/finance/reminders answers it: 64 hexadecimal characters.'));
        return;
      }
      const textHash = parsed.data.text_hash;
      const answer = await sendReminder(deps, resolve(req), req.params.invoiceId as string, { ...sender(req), ...(textHash ? { textHash } : {}) });
      res.status(answer.waiting_for_owner ? 202 : 200).json(success(config.nodeId, answer));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  // The owner does not want this reminder sent.
  router.delete('/v1/finance/reminders/:invoiceId', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      const dismissed = await dismissReminder(deps, resolve(req), req.params.invoiceId as string);
      res.json(success(config.nodeId, { dismissed }));
    } catch (e) {
      if (!sendErr(res, e)) throw e;
    }
  });

  return router;
}
