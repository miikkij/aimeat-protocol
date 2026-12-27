/**
 * @file src/routes/finance-ledger.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ledger endpoints of the finance domain: vouchers (append-only booking,
 *   reversal, evidence), the VAT-code registry, fiscal years with locking, the VAT
 *   period report, and the accountant exports (CSV + Finvoice ZIP). Invoice endpoints
 *   live in finance.ts; both share the owner-bucket identity discipline.
 * @structure zod schemas · financeLedgerRouter (vouchers · vat-codes · fiscal-years ·
 *   vat-report · exports)
 * @usage app.use(financeLedgerRouter(config, storage)) in routes-loader
 * @version-history
 *   2026-12-24 — The invoice CSV gets the owner's dayReader() for its paid column (Jouni, 2026-12-24).
 *   2026-12-23 — ?company= names a company's own books also when it has no organism, and "own" the person's
 *     own; a fiscal year takes company_id; the invoice exports find such a company's invoices, which
 *     came out empty (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   2026-12-23 — A voucher is booked and its files attached through services/finance/voucher-requests.ts, which
 *     the MCP tool aimeat_finance_voucher calls too; the body takes company_id, vat and dry_run as well.
 *   2026-12-23 — The exports are streams of every row; the
 *     fiscal-year rules and the lock are in services/finance/fiscal-years.ts (security review portion 44).
 *   2026-12-05 — The voucher list, one voucher and the VAT codes read through services/finance/ledger-reads.ts,
 *     which the MCP tool aimeat_finance_report calls too (NextGen 2026-12 #5). No behaviour change.
 *   2026-11-19 — POST /v1/finance/vouchers takes payment_method (cash, card, transfer, other), so a cash
 *     payment is told apart for AMLR art. 80 (services/aml/internal/cash.ts).
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-15 — POST /v1/finance/fiscal-years checks overlap within the same company (organism_id) only (feature-list audit #148).
 *   v1.1.0 — 2026-10-11 — The voucher list's source filter no longer names 'morsel': a morsel is
 *     pacing, never a booking (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import { Router, type Request, type Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { INPUT_LIMITS } from '../models/input-limits.js';
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope, requireRole } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { emitChange } from '../services/event-bus.js';
import { FinanceError } from '../services/finance/errors.js';
import { reverseVoucher } from '../services/finance/vouchers.js';
import { VoucherSchema, bookVoucherRequest, attachFiles } from '../services/finance/voucher-requests.js';
import { CompanyError } from '../services/company-record/own-company.js';
import { listVoucherPage, readVoucher, vatCodesFor } from '../services/finance/ledger-reads.js';
import { ensureVatCodesSeeded } from '../services/finance/vat-codes.js';
import { vatPeriodReport } from '../services/finance/vat-report.js';
import { pnlReport } from '../services/finance/pnl.js';
import { eachInvoice, eachVoucher } from '../services/finance/book-rows.js';
import { dayReader } from '../services/finance/business-day.js';
import { vouchersCsv, invoicesCsv, finvoiceEntries, zipStream, MAX_ZIP_ENTRIES } from '../services/finance/export.js';
import { createFiscalYear, setFiscalYearLock } from '../services/finance/fiscal-years.js';
import { attachmentDisposition } from '../utils/file-download-headers.js';
import { logger } from '../utils/logger.js';
import {
  resolveFinanceOwner, grantAccountant, revokeAccountant, listAccountants, listClients,
} from '../services/finance/accountant-access.js';
import { inBooks, resolveBooks, resolveInvoiceCompanyScope, voucherBooksForWrite } from '../services/finance/company-scope.js';
import { resolveIdentity } from '../utils/gaii.js';
import type { InvoiceQuery } from '../models/finance-schemas.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

const FiscalYearSchema = z.object({
  label: z.string().min(1).max(40),
  start_date: z.string().regex(DATE_RE).max(INPUT_LIMITS.id),
  end_date: z.string().regex(DATE_RE).max(INPUT_LIMITS.id),
  organism_id: z.string().max(80).nullish(),
  company_id: z.string().max(80).nullish(),
}).strict();

/**
 * Send a file as its pieces are made. The first piece is made before the headers, so a refusal is still
 * an answer with its reason. A read that fails later ends the connection, and the client sees a download
 * that broke off, never a short file that looks whole.
 */
async function sendFile(res: Response, type: string, name: string, pieces: AsyncGenerator<string | Buffer>): Promise<void> {
  const first = await pieces.next();
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', attachmentDisposition(name));
  try {
    await pipeline(async function* () {
      if (!first.done) yield first.value;
      yield* pieces;
    }, res);
  } catch (e) {
    logger.warn(`[finance] the export ${name} broke off: ${(e as Error).message}`);
  }
}

function sendErr(res: Response, config: AimeatConfig, e: unknown): boolean {
  if (e instanceof FinanceError || e instanceof CompanyError) {
    res.status(e.statusCode).json(error(config.nodeId, e.code, e.message));
    return true;
  }
  return false;
}

export function financeLedgerRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const resolve = (req: Request): string => `${req.auth!.owner}@${config.nodeId}`;

  // ── Vouchers ──────────────────────────────────────────────────────────────

  // Manual/receipt booking. Stripe/checkout/invoice vouchers come from their own hooks.
  router.post('/v1/finance/vouchers', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = VoucherSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_VOUCHER', parsed.error.message));
        return;
      }
      const answer = await bookVoucherRequest(storage, resolve(req), parsed.data, resolveIdentity(req.auth!, config.nodeId));
      if (answer.booked) emitChange('finance', resolve(req));
      res.status(answer.booked ? 201 : 200).json(success(config.nodeId, answer));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.get('/v1/finance/vouchers', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      const { vouchers, total, page, per_page: perPage } = await listVoucherPage(storage, owner, req.query as Record<string, unknown>);
      res.json(success(config.nodeId, { vouchers, total }, undefined, { page, per_page: perPage, total }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.get('/v1/finance/vouchers/:id', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      res.json(success(config.nodeId, await readVoucher(storage, owner, req.params.id as string)));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Correction: books the opposite-direction counter-voucher; the original is never touched.
  router.post('/v1/finance/vouchers/:id/reverse', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!reason || reason.length > 300) {
        res.status(400).json(error(config.nodeId, 'INVALID_REASON', 'reason is required (max 300 chars)'));
        return;
      }
      const voucher = await reverseVoucher(storage, resolve(req), req.params.id as string, reason);
      emitChange('finance', resolve(req));
      res.status(201).json(success(config.nodeId, { voucher }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Adds evidence (storage keys, e.g. receipt images) to a booked voucher.
  router.post('/v1/finance/vouchers/:id/attachments', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const answer = await attachFiles(storage, resolve(req), req.params.id as string, req.body?.keys, resolveIdentity(req.auth!, config.nodeId));
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, answer));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── VAT codes ─────────────────────────────────────────────────────────────

  router.get('/v1/finance/vat-codes', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      if (req.query.all === 'true') {
        await ensureVatCodesSeeded(storage);
        res.json(success(config.nodeId, { vat_codes: await storage.listVatCodes(), date: null }));
        return;
      }
      res.json(success(config.nodeId, await vatCodesFor(storage, req.query.date)));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── Fiscal years ──────────────────────────────────────────────────────────

  router.get('/v1/finance/fiscal-years', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const fyOwner = await resolveFinanceOwner(config, storage, req);
      const scope = await resolveBooks(storage, fyOwner, req.query.company);
      const years = await storage.listFiscalYears(fyOwner);
      res.json(success(config.nodeId, {
        fiscal_years: scope ? years.filter((y) => inBooks(y, scope)) : years,
      }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.post('/v1/finance/fiscal-years', requireAuth(), requireScope('finance:write'), async (req, res) => {
    try {
      const parsed = FiscalYearSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_FISCAL_YEAR', parsed.error.message));
        return;
      }
      const b = parsed.data;
      const owner = resolve(req);
      const books = await voucherBooksForWrite(storage, owner, { organismId: b.organism_id, companyId: b.company_id });
      const record = await createFiscalYear(storage, owner, books, { label: b.label, startDate: b.start_date, endDate: b.end_date });
      emitChange('finance', owner);
      res.status(201).json(success(config.nodeId, { fiscal_year: record }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Lock/unlock the period — the human's close. Same gate note as the accountant block:
  // the scope is what fences an agent whose token inherited the owner role.
  router.post('/v1/finance/fiscal-years/:id/lock', requireAuth(), requireRole('owner'), requireScope('finance:write'), async (req, res) => {
    try {
      const locked = req.body?.locked;
      if (typeof locked !== 'boolean') {
        res.status(400).json(error(config.nodeId, 'INVALID_LOCK', 'locked must be a boolean'));
        return;
      }
      const year = await setFiscalYearLock(storage, resolve(req), req.params.id as string, locked);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { fiscal_year: year }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── VAT period report ─────────────────────────────────────────────────────

  router.get('/v1/finance/vat-report', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const from = typeof req.query.from === 'string' ? req.query.from : '';
      const to = typeof req.query.to === 'string' ? req.query.to : from;
      if (!MONTH_RE.test(from)) {
        res.status(400).json(error(config.nodeId, 'INVALID_PERIOD', 'from (yyyy-mm) is required'));
        return;
      }
      const vatOwner = await resolveFinanceOwner(config, storage, req);
      const report = await vatPeriodReport(storage, vatOwner, from, to, await resolveBooks(storage, vatOwner, req.query.company));
      res.json(success(config.nodeId, { report }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── P&L period summary (tuloslaskelma-kooste) ─────────────────────────────

  router.get('/v1/finance/pnl', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const from = typeof req.query.from === 'string' ? req.query.from : '';
      const to = typeof req.query.to === 'string' ? req.query.to : from;
      if (!MONTH_RE.test(from)) {
        res.status(400).json(error(config.nodeId, 'INVALID_PERIOD', 'from (yyyy-mm) is required'));
        return;
      }
      const pnlOwner = await resolveFinanceOwner(config, storage, req);
      const report = await pnlReport(storage, pnlOwner, from, to, await resolveBooks(storage, pnlOwner, req.query.company));
      res.json(success(config.nodeId, { report }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── Exports ───────────────────────────────────────────────────────────────

  const period = (req: Request): { from?: string; to?: string } => ({
    from: typeof req.query.from === 'string' ? req.query.from : undefined,
    to: typeof req.query.to === 'string' ? req.query.to : undefined,
  });

  router.get('/v1/finance/export/vouchers.csv', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      const rows = eachVoucher(storage, { ownerGhii: owner, books: await resolveBooks(storage, owner, req.query.company), ...period(req) });
      await sendFile(res, 'text/csv; charset=utf-8', 'tositteet.csv', vouchersCsv(rows));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.get('/v1/finance/export/invoices.csv', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      const rows = eachInvoice(storage, { ownerGhii: owner, ...(await resolveInvoiceCompanyScope(storage, owner, req.query.company)), ...period(req) });
      await sendFile(res, 'text/csv; charset=utf-8', 'laskut.csv', invoicesCsv(rows, await dayReader(storage, owner)));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Every sent/paid/credited invoice in the range as Finvoice XML, bundled in one ZIP. An invoice that
  // has no Finvoice is named in the ZIP with the reason (services/finance/export.ts).
  router.get('/v1/finance/export/finvoice.zip', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      const query: InvoiceQuery = {
        ownerGhii: owner, ...(await resolveInvoiceCompanyScope(storage, owner, req.query.company)), ...period(req),
        status: ['sent', 'paid', 'overdue', 'credited'],
      };
      const count = await storage.countInvoices(query);
      if (count > MAX_ZIP_ENTRIES) {
        throw new FinanceError('EXPORT_TOO_LARGE', 422, `The period has ${count} invoices, and one ZIP holds ${MAX_ZIP_ENTRIES}. Export a shorter period with from and to.`);
      }
      await sendFile(res, 'application/zip', 'finvoice-laskut.zip', zipStream(finvoiceEntries(storage, eachInvoice(storage, query))));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── Accountant role (read-only grant to another local owner) ──────────────
  // Gate note: agent tokens inherit the owner role on this node (intra-owner scope
  // collapse, routes/auth.ts), so requireRole('owner') alone does not fence agents —
  // the scope is the fence: an owner session bypasses it, an agent needs finance:write.

  router.get('/v1/finance/accountants', requireAuth(), requireRole('owner'), requireScope('finance:read'), async (req, res) => {
    res.json(success(config.nodeId, { accountants: await listAccountants(storage, resolve(req)) }));
  });

  router.post('/v1/finance/accountants', requireAuth(), requireRole('owner'), requireScope('finance:write'), async (req, res) => {
    try {
      const name = typeof req.body?.accountant === 'string' ? req.body.accountant.trim() : '';
      const accountants = await grantAccountant(config, storage, resolve(req), name);
      emitChange('finance', resolve(req));
      res.status(201).json(success(config.nodeId, { accountants }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.delete('/v1/finance/accountants/:name', requireAuth(), requireRole('owner'), requireScope('finance:write'), async (req, res) => {
    try {
      const accountants = await revokeAccountant(config, storage, resolve(req), req.params.name as string);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { accountants }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // The accountant's verified client list (the multi-client view's backbone).
  router.get('/v1/finance/clients', requireAuth(), requireScope('finance:read'), async (req, res) => {
    res.json(success(config.nodeId, { clients: await listClients(storage, resolve(req)) }));
  });

  return router;
}
