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
 *   2026-12-23 — ?company= names a company's own books also when it has no organism, and "own" the person's
 *     own; a fiscal year takes company_id; the invoice exports find such a company's invoices, which
 *     came out empty (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   2026-12-23 — A voucher is booked and its files attached through services/finance/voucher-requests.ts, which
 *     the MCP tool aimeat_finance_voucher calls too; the body takes company_id, vat and dry_run as well.
 *   2026-12-05 — The voucher list, one voucher and the VAT codes read through services/finance/ledger-reads.ts,
 *     which the MCP tool aimeat_finance_report calls too (NextGen 2026-12 #5). No behaviour change.
 *   2026-11-19 — POST /v1/finance/vouchers takes payment_method (cash, card, transfer, other), so a cash
 *     payment is told apart for AMLR art. 80 (services/aml/cash.ts).
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-15 — POST /v1/finance/fiscal-years checks overlap within the same company (organism_id) only (feature-list audit #148).
 *   v1.1.0 — 2026-10-11 — The voucher list's source filter no longer names 'morsel': a morsel is
 *     pacing, never a booking (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import { Router, type Request, type Response } from 'express';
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
import { CompanyError } from '../services/company/company-service.js';
import { listVoucherPage, readVoucher, vatCodesFor } from '../services/finance/ledger-reads.js';
import { ensureVatCodesSeeded } from '../services/finance/vat-codes.js';
import { vatPeriodReport } from '../services/finance/vat-report.js';
import { pnlReport } from '../services/finance/pnl.js';
import { vouchersCsv, invoicesCsv, buildZip } from '../services/finance/export.js';
import { buildFinvoiceXml } from '../services/finance/finvoice.js';
import {
  resolveFinanceOwner, grantAccountant, revokeAccountant, listAccountants, listClients,
} from '../services/finance/accountant-access.js';
import { fiscalYearId } from '../services/finance/fiscal-years.js';
import { booksOfCompany, booksOfOrganism, inBooks, resolveBooks, resolveInvoiceCompanyScope } from '../services/finance/company-scope.js';
import { requireOwnCompany } from '../services/company/company-service.js';
import { resolveIdentity } from '../utils/gaii.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

const FiscalYearSchema = z.object({
  label: z.string().min(1).max(40),
  start_date: z.string().regex(DATE_RE).max(INPUT_LIMITS.id),
  end_date: z.string().regex(DATE_RE).max(INPUT_LIMITS.id),
  organism_id: z.string().max(80).nullish(),
  company_id: z.string().max(80).nullish(),
}).strict();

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
      if (b.start_date >= b.end_date) {
        res.status(400).json(error(config.nodeId, 'INVALID_FISCAL_YEAR', 'start_date must be before end_date'));
        return;
      }
      const owner = resolve(req);
      const existing = await storage.listFiscalYears(owner);
      // A fiscal year belongs to one company (company_id or organism_id; neither is the owner's own books), so only
      // that company's years can overlap it. Comparing against every company of the owner refused a
      // second company its year for the same dates (feature-list audit #148).
      const books = b.organism_id ? await booksOfOrganism(storage, owner, b.organism_id)
        : b.company_id ? booksOfCompany(await requireOwnCompany(storage, owner, b.company_id))
          : { companyId: null, organismId: null };
      const overlap = existing.find((y) => inBooks(y, books)
        && y.startDate <= b.end_date && b.start_date <= y.endDate);
      const refuseOverlap = (label: string, start: string, end: string): void => {
        res.status(409).json(error(config.nodeId, 'FISCAL_YEAR_OVERLAP', `These dates overlap ${label}, which already runs from ${start} to ${end}. Choose dates outside it.`));
      };
      if (overlap) { refuseOverlap(overlap.label, overlap.startDate, overlap.endDate); return; }
      const now = new Date().toISOString();
      const record = {
        id: fiscalYearId(owner, books, b.start_date, b.end_date), ownerGhii: owner, ...books,
        label: b.label, startDate: b.start_date, endDate: b.end_date,
        locked: false, lockedAt: null, createdAt: now, updatedAt: now,
      };
      // A booking or a second request made the same year after the read above.
      if (!await storage.createFiscalYear(record)) { refuseOverlap(record.label, record.startDate, record.endDate); return; }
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
      const year = await storage.getFiscalYear(req.params.id as string);
      if (!year || year.ownerGhii !== resolve(req)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Fiscal year not found'));
        return;
      }
      await storage.setFiscalYearLocked(year.id, locked, locked ? new Date().toISOString() : null);
      emitChange('finance', resolve(req));
      res.json(success(config.nodeId, { fiscal_year: { ...year, locked, lockedAt: locked ? new Date().toISOString() : null } }));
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

  router.get('/v1/finance/export/vouchers.csv', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      const from = typeof req.query.from === 'string' ? req.query.from : undefined;
      const to = typeof req.query.to === 'string' ? req.query.to : undefined;
      const vouchers = await storage.listVouchers({
        ownerGhii: owner, books: await resolveBooks(storage, owner, req.query.company), from, to, limit: 10000,
      });
      vouchers.sort((a, b) => a.voucherNumber - b.voucherNumber);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="tositteet.csv"');
      res.send(vouchersCsv(vouchers));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.get('/v1/finance/export/invoices.csv', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      const from = typeof req.query.from === 'string' ? req.query.from : undefined;
      const to = typeof req.query.to === 'string' ? req.query.to : undefined;
      const invoices = await storage.listInvoices({
        ownerGhii: owner, ...await resolveInvoiceCompanyScope(storage, owner, req.query.company), from, to, limit: 10000,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="laskut.csv"');
      res.send(invoicesCsv(invoices));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Every sent/paid/credited invoice in the range as Finvoice XML, bundled in one ZIP.
  router.get('/v1/finance/export/finvoice.zip', requireAuth(), requireScope('finance:read'), async (req, res) => {
    try {
      const owner = await resolveFinanceOwner(config, storage, req);
      const from = typeof req.query.from === 'string' ? req.query.from : undefined;
      const to = typeof req.query.to === 'string' ? req.query.to : undefined;
      const invoices = await storage.listInvoices({
        ownerGhii: owner, ...await resolveInvoiceCompanyScope(storage, owner, req.query.company),
        from, to, status: ['sent', 'paid', 'overdue', 'credited'], limit: 10000,
      });
      const entries = [];
      for (const inv of invoices) {
        let originalNumber: string | null = null;
        if (inv.type === 'credit_note' && inv.creditsInvoiceId) {
          originalNumber = (await storage.getInvoice(inv.creditsInvoiceId))?.invoiceNumber ?? null;
        }
        entries.push({
          name: `finvoice-${inv.invoiceNumber}.xml`,
          data: Buffer.from(buildFinvoiceXml(inv, { originalInvoiceNumber: originalNumber }), 'utf-8'),
        });
      }
      const zip = buildZip(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="finvoice-laskut.zip"');
      res.send(zip);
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
