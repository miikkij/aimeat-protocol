/**
 * @file src/routes/finance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Invoice endpoints of the generic finance domain: draft CRUD, the
 *   draft→sent transition, payment marking, credit notes and Finvoice 3.0 XML download.
 *   All business rules live in src/services/finance/*; handlers stay thin.
 *
 *   Identity: records are keyed to the OWNER behind the session (owner, the owner's
 *   agent, or an app-grant token all resolve to the same bucket) — the same discipline
 *   as the ledger routes, because the TILIT app and the owner's agents must see the
 *   owner's books, not per-principal shards. Absent and not-yours answer identically
 *   (404) so invoice ids cannot be enumerated.
 *
 * @structure sendErr mapper · financeRouter (invoice endpoints)
 * @usage app.use(financeRouter(config, storage)) in routes-loader
 * @version-history
 *   v1.5.0 — 2026-12-24 — An agent's mail or e-invoice of an invoice the owner approved another way answers
 *     202 with waiting_for_owner (Jouni, 2026-12-24).
 *   v1.4.0 — 2026-12-23 — A send takes `content_hash` (the draft the person was shown) and an e-invoice that
 *     has gone goes again only with `again: true`; a credit note's PDF names the invoice it credits
 *     (security review portion 44).
 *   v1.3.1 — 2026-12-06 — PUT /v1/finance/settings checks its body with FinanceSettingsBody (validateBody):
 *     a field of the wrong kind or an unknown field is 400 VALIDATION_ERROR with the field named.
 *   v1.3.0 — 2026-12-06 — /v1/finance/settings also reads and sets the payment reminders
 *     (`reminders_propose`, `reminders_after_days`, `reminders_auto_send`): the finance settings are one
 *     record and one route. The finvoice.xml name goes through attachmentDisposition.
 *   v1.2.2 — 2026-12-06 — /v1/finance/settings reads and sets `send_waits_for_owner` (off by default:
 *     an agent's send goes out at once); it was `agent_may_send`, off by default, which held every send.
 *   v1.2.1 — 2026-12-05 — The invoice PDF is saved under a name that says what it is ("Lasku 2026-3
 *     <buyer>.pdf", a credit note "Hyvityslasku …"), sent with the RFC 5987 form.
 *   v1.2.0 — 2026-12-05 — A send by anything but the owner in person waits for the owner unless the owner
 *     allowed it: POST .../send and POST /v1/finance/invoices with `send` answer 202 with
 *     `waiting_for_owner`. GET and PUT /v1/finance/settings (the PUT by the owner in person),
 *     DELETE /v1/finance/invoices/:id/send-request (the owner declines).
 *   v1.1.0 — 2026-12-05 — The body schemas (still parsed here), the seller resolution and the list paging moved to
 *     services/finance/invoice-requests.ts, which the MCP tool aimeat_finance_invoice calls too. New:
 *     GET /v1/finance/buyers (a buyer by name from earlier invoices and contacts), `buyer_name` and
 *     `send` on a draft, PATCH of a draft, `peppolId` on a party, `delivery` on every answer with one
 *     invoice, `view=summary` on the list. An e-invoice send that cannot be delivered is refused
 *     while the invoice is still a draft (it used to claim the number first) (NextGen 2026-12 #5).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { callerOf } from '../middleware/caller.js';
import { requireOwnerPrincipal } from '../auth/account-security.js';
import { clearSendRequest } from '../services/finance/send-approval.js';
import { readFinanceSettings, writeFinanceSettings, financeSettingsView, parseFinanceSettingsBody } from '../services/finance/finance-settings.js';
import { emitChange } from '../services/event-bus.js';
import { FinanceError } from '../services/finance/errors.js';
import { deleteDraft, createCreditNote, requireOwnInvoice } from '../services/finance/invoice-service.js';
import {
  draftInvoice, replaceDraft, patchDraft, listInvoicePage, readInvoice, sendInvoice, payInvoice,
  deliverInvoice, refreshInvoiceDelivery, invoiceAnswer,
  DraftSchema, DraftChangeSchema, SendSchema, DeliverSchema, MarkPaidSchema,
} from '../services/finance/invoice-requests.js';
import { originalNumberOf } from '../services/finance/credit-notes.js';
import { findBuyers } from '../services/finance/buyer-lookup.js';
import { mailInvoice } from '../services/outbound/invoice-mail.js';
import { OutboundError } from '../services/outbound/outbound-service.js';
import { buildFinvoiceXml } from '../services/finance/finvoice.js';
import { renderInvoicePdf, invoiceSaveName } from '../services/finance/invoice-pdf.js';
import { attachmentDisposition } from '../utils/file-download-headers.js';
import { resolveFinanceOwner } from '../services/finance/accountant-access.js';
import { CompanyError } from '../services/company-record/own-company.js';
import { validateBody } from '../models/schemas.js';

/**
 * PUT /v1/finance/settings, as openapi.yaml states it: no field but these four. That at least one is
 * sent is parseFinanceSettingsBody's rule (services/finance/finance-settings.ts), which still runs.
 */
const FinanceSettingsBody = z.object({
  send_waits_for_owner: z.boolean().optional(),
  reminders_propose: z.boolean().optional(),
  reminders_after_days: z.number().int().min(0).max(90).optional(),
  reminders_auto_send: z.boolean().optional(),
}).strict();

function sendErr(res: Response, config: AimeatConfig, e: unknown): boolean {
  if (e instanceof FinanceError) {
    res.status(e.statusCode).json(error(config.nodeId, e.code, e.message));
    return true;
  }
  // A company-id that is not yours must answer like the finance domain's own 404, not leak
  // a different error shape from a neighbouring domain.
  if (e instanceof CompanyError) {
    res.status(e.statusCode).json(error(config.nodeId, e.code, e.message));
    return true;
  }
  return false;
}

export function financeRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const resolve = (req: Request): string => `${req.auth!.owner}@${config.nodeId}`;

  const deps = { config, storage };
  /** A buyer_name lookup reads the contacts only for a caller that may read them (GET /v1/contacts asks contacts:read). */
  const reach = (req: Request): { contacts: boolean } => ({ contacts: callerOf(req, config.nodeId, storage).has('contacts:read') });
  /** Who asks for a send: the owner in person sends at once, an agent or an app may have to wait (send-approval.ts). */
  const sender = (req: Request): { inPerson: boolean; principal: string } => {
    const c = callerOf(req, config.nodeId, storage);
    return { inPerson: c.inPerson, principal: c.principal };
  };

  // The owner's finance settings (services/finance/finance-settings.ts): whether a send by the owner's
  // agents waits for the owner, and the payment reminders. Read by anyone who reads the books.
  router.get('/v1/finance/settings', requireAuth(), requireScope('finance:read'), async (req, res) => {
    res.json(success(config.nodeId, { settings: financeSettingsView(await readFinanceSettings(storage, resolve(req))) }));
  });

  // Changed by the owner in person only: an agent cannot switch the wait off for itself, and cannot
  // let reminders go out without approval.
  router.put('/v1/finance/settings', requireAuth(), requireOwnerPrincipal(), validateBody(FinanceSettingsBody, config.nodeId), async (req, res) => {
    try {
      const patch = parseFinanceSettingsBody(req.body);
      if ('invalid' in patch) { res.status(400).json(error(config.nodeId, 'INVALID_SETTINGS', patch.invalid)); return; }
      const s = await writeFinanceSettings(storage, resolve(req), patch);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { settings: financeSettingsView(s) }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Mail a numbered invoice to its buyer, with the PDF and the e-invoice file (services/outbound/invoice-mail.ts).
  // Two words: the books are written (the delivery state) and a mail leaves in the owner's name.
  // An agent's mail of an invoice the owner approved another way waits for the owner: 202, nothing sent.
  router.post('/v1/finance/invoices/:id/mail', requireAuth(), requireScope('finance:write'), requireScope('outbound:send'), async (req, res) => {
    try {
      const by = sender(req);
      const answer = await mailInvoice(deps, resolve(req), req.params.id as string, by.principal, by);
      emitChange('finance', resolve(req));
      if (answer.waiting_for_owner) {
        res.status(202).json(success(config.nodeId, { ...answer, sent: false }));
        return;
      }
      res.json(success(config.nodeId, answer));
    } catch (e) {
      if (e instanceof OutboundError) {
        res.status(e.statusCode).json(error(config.nodeId, e.code, e.message));
        return;
      }
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // The owner declines a send that waits for them; the draft stays.
  router.delete('/v1/finance/invoices/:id/send-request', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      await requireOwnInvoice(storage, resolve(req), req.params.id as string);
      const removed = await clearSendRequest(storage, resolve(req), 'invoice', req.params.id as string);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { declined: removed }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // A buyer by name, from the owner's earlier invoices and contacts (services/finance/buyer-lookup.ts).
  router.get('/v1/finance/buyers', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 140) : '';
      const limit = parseInt((req.query.limit as string) ?? '', 10);
      const found = await findBuyers(storage, resolve(req), q, { ...reach(req), ...(Number.isFinite(limit) ? { limit } : {}) });
      res.json(success(config.nodeId, found));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Create an invoice draft; with `send`, send it in the same call.
  router.post('/v1/finance/invoices', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = DraftSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_INVOICE', parsed.error.message));
        return;
      }
      const answer = await draftInvoice(deps, resolve(req), parsed.data, reach(req), sender(req));
      emitChange('finance', resolve(req));
      res.status(201).json(success(config.nodeId, answer, answer.invoice.status === 'draft' ? [
        { description: 'Send the invoice', method: 'POST', url: `/v1/finance/invoices/${answer.invoice.id}/send` },
      ] : [
        { description: 'Mark the invoice paid', method: 'POST', url: `/v1/finance/invoices/${answer.invoice.id}/mark-paid` },
      ]));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // List invoices (lazy overdue applied per returned row). ?view=summary answers one line each.
  router.get('/v1/finance/invoices', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      const { invoices, total, page, per_page } = await listInvoicePage(storage, owner, req.query as Record<string, unknown>);
      res.json(success(config.nodeId, { invoices, total }, undefined, { page, per_page, total }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.get('/v1/finance/invoices/:id', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      res.json(success(config.nodeId, await readInvoice(deps, await resolveFinanceOwner(config, storage, req), req.params.id as string)));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Edit a draft: the whole draft again (a sent invoice is immutable → 409 from the service).
  router.put('/v1/finance/invoices/:id', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = DraftChangeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_INVOICE', parsed.error.message));
        return;
      }
      const answer = await replaceDraft(deps, resolve(req), req.params.id as string, parsed.data, reach(req));
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, answer));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Edit a draft: only the fields sent change (a sent invoice is immutable → 409).
  router.patch('/v1/finance/invoices/:id', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = DraftChangeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_INVOICE', parsed.error.message));
        return;
      }
      const answer = await patchDraft(deps, resolve(req), req.params.id as string, parsed.data, reach(req));
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, answer));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.delete('/v1/finance/invoices/:id', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      await deleteDraft(storage, resolve(req), req.params.id as string);
      await clearSendRequest(storage, resolve(req), 'invoice', req.params.id as string);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { removed: req.params.id }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Draft → sent: claims the gapless number, derives reference + dates, resolves the fiscal year.
  // Finvoice delivery submits to the operator right away. An e-invoice that cannot be delivered (no
  // operator, no address for the buyer) is refused while the invoice is still a draft. A submission
  // the operator refuses leaves a sent invoice, retryable via POST .../deliver-finvoice.
  router.post('/v1/finance/invoices/:id/send', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = SendSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_SEND', parsed.error.message));
        return;
      }
      const answer = await sendInvoice(deps, resolve(req), req.params.id as string, parsed.data, sender(req));
      emitChange('finance', resolve(req));
      if (answer.waiting_for_owner) {
        // Not sent: the send waits for the owner (202, as a publish request does).
        res.status(202).json(success(config.nodeId, { ...answer, sent: false }));
        return;
      }
      res.json(success(config.nodeId, answer, [
        { description: 'Download the Finvoice 3.0 XML', method: 'GET', url: `/v1/finance/invoices/${answer.invoice.id}/finvoice.xml` },
        { description: 'Mark the invoice paid', method: 'POST', url: `/v1/finance/invoices/${answer.invoice.id}/mark-paid` },
      ]));
    } catch (e) {
      // A refused submission left a sent invoice: the pages that list invoices read it again.
      if (e instanceof FinanceError && e.statusCode !== 400 && e.statusCode !== 404) emitChange('finance', resolve(req));
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Mark paid; books the income voucher (idempotent — a second call returns the paid invoice).
  router.post('/v1/finance/invoices/:id/mark-paid', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = MarkPaidSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_PAYMENT', parsed.error.message));
        return;
      }
      const answer = await payInvoice(deps, resolve(req), req.params.id as string, parsed.data);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, answer));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Create a credit-note draft mirroring the original.
  router.post('/v1/finance/invoices/:id/credit-note', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const invoice = await createCreditNote(storage, resolve(req), req.params.id as string);
      emitChange('finance', resolve(req));
      res.status(201).json(success(config.nodeId, await invoiceAnswer(deps, resolve(req), invoice), [
        { description: 'Send the credit note', method: 'POST', url: `/v1/finance/invoices/${invoice.id}/send` },
      ]));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Finvoice 3.0 XML, generated deterministically from the immutable sent invoice.
  router.get('/v1/finance/invoices/:id/finvoice.xml', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const inv = await requireOwnInvoice(storage, await resolveFinanceOwner(config, storage, req), req.params.id as string);
      const xml = buildFinvoiceXml(inv, { originalInvoiceNumber: await originalNumberOf(storage, inv) });
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Content-Disposition', attachmentDisposition(`finvoice-${inv.invoiceNumber}.xml`));
      res.send(xml);
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // (Re)submit a sent invoice to the e-invoice operator: the retry after a failed submission. An invoice
  // the operator already has, or may have, goes again only when the body says `again: true`.
  router.post('/v1/finance/invoices/:id/deliver-finvoice', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = DeliverSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_DELIVERY', 'again is true or false: true sends an invoice to the e-invoice operator again although it has gone there already.'));
        return;
      }
      const { invoice, waiting_for_owner } = await deliverInvoice(deps, resolve(req), req.params.id as string, parsed.data, sender(req));
      emitChange('finance', resolve(req));
      // An agent's e-invoice of an invoice the owner approved another way waits for the owner.
      if (waiting_for_owner) {
        res.status(202).json(success(config.nodeId, { invoice, sent: false, waiting_for_owner }));
        return;
      }
      res.json(success(config.nodeId, { invoice }, [
        { description: 'Poll the delivery status', method: 'POST', url: `/v1/finance/invoices/${invoice.id}/refresh-delivery` },
      ]));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Poll the operator for the delivery outcome (the status feedback loop).
  router.post('/v1/finance/invoices/:id/refresh-delivery', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const { invoice } = await refreshInvoiceDelivery(deps, resolve(req), req.params.id as string);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { invoice }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Human-readable A4 PDF, rendered deterministically from the immutable sent invoice; a draft's is a
  // preview marked as one, for whoever may read the books.
  router.get('/v1/finance/invoices/:id/pdf', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const inv = await requireOwnInvoice(storage, await resolveFinanceOwner(config, storage, req), req.params.id as string);
      const pdf = await renderInvoicePdf(inv, { originalInvoiceNumber: await originalNumberOf(storage, inv), draft: true });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', attachmentDisposition(invoiceSaveName(inv)));
      res.send(pdf);
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  return router;
}
