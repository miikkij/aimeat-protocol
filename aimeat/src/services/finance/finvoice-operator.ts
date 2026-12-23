/**
 * @file src/services/finance/finvoice-operator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The e-invoice operator adapter seam. One interface, four implementations:
 *
 *   - 'mock'  — in-process test double (E2E + local dev without an operator account).
 *     Deterministic: submission succeeds unless the buyer's e-invoice address contains
 *     'REJECT'; status() reports delivered/rejected accordingly.
 *   - 'rest'  — a generic REST bridge: POST the Finvoice XML to the configured gateway
 *     URL with a bearer key, poll status from {url}/{messageId}. Every call goes through
 *     safeFetch (Rule 10), for a gateway of the node operator's own.
 *   - 'maventa' — Maventa's AutoXChange API (finvoice-operator-maventa.ts): the Finvoice
 *     document goes to Maventa, which delivers it to the buyer's operator or over Peppol.
 *     It uses the node's one Maventa account (company id, user key, vendor key, all in
 *     node config), so it suits a node whose invoices come from one company. Written from
 *     Maventa's public documentation and not tried against the real service.
 *   - unset   — the safe public default: Finvoice delivery answers 503 and says what
 *     to do instead. Never a silent fallback.
 *
 *   REFUSED BEFORE THE NUMBER IS CLAIMED. finvoiceBlocker() says why an invoice cannot go
 *   as an e-invoice (no operator, no address for the buyer, no bank account for the
 *   seller). The send path asks it before the draft becomes a sent invoice, because a
 *   sent invoice cannot be changed: one sent without the buyer's address could never be
 *   delivered as an e-invoice afterwards.
 *
 *   Posture-driven config, not a code fork: AIMEAT_FINVOICE_OPERATOR selects the
 *   adapter; URL/key live in node config, never in a principal-writable namespace.
 *
 * @structure FinvoiceOperator interface · mock/rest adapters · getFinvoiceOperator() ·
 *   finvoiceBlocker() · submitInvoice() / refreshDeliveryStatus() glue used by the finance routes
 * @usage const op = getFinvoiceOperator(config); if (op) await submitInvoice(...)
 * @version-history
 *   2026-12-23 — sellerCompanyOf answers the company's VAT status too.
 *   2026-12-22 — The delivery fields are written without the invoice's status, so a payment recorded
 *     while the operator answers stays (security review portion 37, F-cb5c614375).
 *   v1.3.0 — 2026-12-05 — operatorForInvoice(): with Maventa, the seller company's own account when it has
 *     one (services/company/company-einvoice-account.ts), else the server's. finvoiceBlockerFor() asks it.
 *   v1.2.0 — 2026-12-05 — The 'maventa' adapter; finvoiceBlocker(), asked before the draft is sent;
 *     a buyer's Peppol id counts as an e-invoice address; the not-configured answer says what to do
 *     (NextGen 2026-12 #5).
 *   v1.1.0 — 2026-10-09 — The operator gateway's error and ack bodies go to the log, redacted, and the
 *     invoice sender gets a plain sentence (secrets audit d5).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 3.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvoiceRecord, InvoiceDeliveryStatus } from '../../models/finance-schemas.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { safeFetch } from '../../utils/url-validator.js';
import { logger } from '../../utils/logger.js';
import { redactKeyShaped } from '../../utils/redact-credentials.js';
import { FinanceError } from './errors.js';
import { buildFinvoiceXml } from './finvoice.js';
import { maventaOperator, MAVENTA_PRODUCTION_URL } from './finvoice-operator-maventa.js';
import type { FinvoiceOperator } from './finvoice-operator-types.js';
import { openCompanyEinvoiceAccount, ownAccountPossible } from '../company/company-einvoice-account.js';

export type { FinvoiceOperator } from './finvoice-operator-types.js';

// ── Mock adapter (tests + local dev) ─────────────────────────────────────────

/** In-process submission book — per process, which is exactly the mock's job. */
const mockSubmissions = new Map<string, InvoiceDeliveryStatus>();

function mockOperator(): FinvoiceOperator {
  return {
    id: 'mock',
    async submit(invoice: InvoiceRecord): Promise<{ messageId: string }> {
      const messageId = `mock-${randomUUID().slice(0, 12)}`;
      const rejected = (invoice.buyer.einvoiceAddress ?? invoice.buyer.peppolId ?? '').toUpperCase().includes('REJECT');
      mockSubmissions.set(messageId, rejected ? 'rejected' : 'delivered');
      return { messageId };
    },
    async status(messageId: string): Promise<InvoiceDeliveryStatus> {
      return mockSubmissions.get(messageId) ?? 'pending';
    },
  };
}

// ── Generic REST bridge ──────────────────────────────────────────────────────

function restOperator(config: AimeatConfig): FinvoiceOperator {
  const base = (config.finvoiceOperatorUrl ?? '').replace(/\/$/, '');
  const key = config.finvoiceOperatorApiKey ?? '';
  return {
    id: 'rest',
    async submit(_invoice: InvoiceRecord, xml: string): Promise<{ messageId: string }> {
      const res = await safeFetch(`${base}/invoices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml', Authorization: `Bearer ${key}` },
        body: xml,
        signal: AbortSignal.timeout(20_000),
      });
      const text = await res.text();
      // The operator's body goes to the log only: the gateway is called with the NODE's key, and a
      // gateway that echoes the request would hand that key to every owner who sends an invoice.
      if (!res.ok) {
        logger.warn(`[finvoice] operator answered ${res.status}`, { reason: redactKeyShaped(text.slice(0, 300)) });
        throw new FinanceError('OPERATOR_REJECTED', res.status >= 500 ? 502 : 422,
          `The e-invoice operator refused the invoice (HTTP ${res.status}). The node operator can see the reason in the node log.`);
      }
      let messageId: string | undefined;
      try {
        const ack = JSON.parse(text) as { id?: string; message_id?: string };
        messageId = ack.id ?? ack.message_id;
        // eslint-disable-next-line aimeat/no-silent-catch -- a non-JSON ack is handled by the missing-id error below; the raw body is already in that error's context
      } catch { /* non-JSON ack */ }
      if (!messageId) {
        logger.warn('[finvoice] operator ack had no message id', { ack: redactKeyShaped(text.slice(0, 200)) });
        throw new FinanceError('OPERATOR_PROTOCOL', 502,
          'The e-invoice operator accepted the invoice but did not say how to follow it. The node operator can see its answer in the node log.');
      }
      return { messageId };
    },
    async status(messageId: string): Promise<InvoiceDeliveryStatus> {
      const res = await safeFetch(`${base}/invoices/${encodeURIComponent(messageId)}`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return 'pending';
      try {
        const body = await res.json() as { status?: string };
        if (body.status === 'delivered') return 'delivered';
        if (body.status === 'rejected' || body.status === 'error') return 'rejected';
        // eslint-disable-next-line aimeat/no-silent-catch -- an unparseable status body means the operator has not decided yet; 'pending' IS the honest reading, and the next poll retries
      } catch { /* unparseable → still pending */ }
      return 'pending';
    },
  };
}

// ── Selection + glue ─────────────────────────────────────────────────────────

/** Returns the configured adapter, or null when Finvoice delivery is not set up. */
export function getFinvoiceOperator(config: AimeatConfig): FinvoiceOperator | null {
  switch (config.finvoiceOperator) {
    case 'mock': return mockOperator();
    case 'rest':
      if (!config.finvoiceOperatorUrl || !config.finvoiceOperatorApiKey) return null;
      return restOperator(config);
    case 'maventa':
      // The node's one Maventa account: all three values, or the adapter is not offered.
      if (!config.finvoiceMaventaCompanyId || !config.finvoiceOperatorApiKey || !config.finvoiceMaventaVendorKey) return null;
      return maventaOperator((config.finvoiceOperatorUrl || MAVENTA_PRODUCTION_URL).replace(/\/$/, ''), {
        companyId: config.finvoiceMaventaCompanyId,
        userApiKey: config.finvoiceOperatorApiKey,
        vendorApiKey: config.finvoiceMaventaVendorKey,
      });
    default: return null;
  }
}

/** The parts of an invoice the e-invoice path reads before sending. A draft has them all. */
export type FinvoiceCandidate = Pick<InvoiceRecord, 'seller' | 'buyer'>;

/**
 * Why this invoice cannot go as an e-invoice now, or null when it can. The codes and statuses are
 * the ones the send path has always answered; the sentences say what the person can do.
 */
export function finvoiceBlocker(config: AimeatConfig, invoice: FinvoiceCandidate, operatorReady: boolean = !!getFinvoiceOperator(config)): FinanceError | null {
  if (!operatorReady) {
    return new FinanceError('FINVOICE_OPERATOR_NOT_CONFIGURED', 503,
      'This server has no e-invoice operator, so it cannot send e-invoices. The person who runs the server sets one '
      + '(setting commerce.finvoice_operator, AIMEAT_FINVOICE_OPERATOR). Until then send the invoice by email, '
      + 'or deliver the PDF yourself (delivery method manual).');
  }
  if (!invoice.buyer.einvoiceAddress && !invoice.buyer.peppolId) {
    return new FinanceError('MISSING_EINVOICE_ADDRESS', 422,
      'The buyer has no e-invoice address (buyer.einvoiceAddress, verkkolaskuosoite) and no Peppol id (buyer.peppolId) '
      + 'on this invoice, so it cannot go as an e-invoice. Ask the buyer for one and change the draft, or send the invoice by email.');
  }
  if (!invoice.seller.iban) {
    return new FinanceError('MISSING_IBAN', 422,
      'The seller has no bank account (seller.iban) on this invoice. An e-invoice carries the payment instructions, so add the IBAN to the company or the draft first.');
  }
  return null;
}

const sameText = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The owner's company an invoice was made as: matched by the seller's business id, or by its name
 * when the invoice has no business id. Null when the seller is none of the owner's companies.
 */
export async function sellerCompanyOf(storage: Storage, ownerGhii: string, invoice: Pick<InvoiceRecord, 'seller'>): Promise<Pick<CompanyRecord, 'id' | 'vatStatus'> | null> {
  const companies = await storage.listCompanies({ ownerGhii, limit: 200 });
  const seller = invoice.seller;
  return companies.find((c) => (seller.businessId ? sameText(c.businessId, seller.businessId) : sameText(c.name, seller.name))) ?? null;
}

/**
 * The operator this invoice goes out through. With Maventa and a seller that is one of the owner's
 * companies with an account of its own (matched by business id, or by name when the invoice has no
 * business id), that company's account; otherwise the server's account, or null when there is none.
 */
export async function operatorForInvoice(
  config: AimeatConfig, storage: Storage, ownerGhii: string, invoice: FinvoiceCandidate,
): Promise<FinvoiceOperator | null> {
  if (ownAccountPossible(config)) {
    const company = await sellerCompanyOf(storage, ownerGhii, invoice);
    const account = company ? await openCompanyEinvoiceAccount(config, storage, company.id) : null;
    if (account) {
      return maventaOperator((config.finvoiceOperatorUrl || MAVENTA_PRODUCTION_URL).replace(/\/$/, ''), {
        companyId: account.accountId, userApiKey: account.key, vendorApiKey: config.finvoiceMaventaVendorKey as string,
      });
    }
  }
  return getFinvoiceOperator(config);
}

/** finvoiceBlocker() with the operator this invoice would really go out through. */
export async function finvoiceBlockerFor(config: AimeatConfig, storage: Storage, ownerGhii: string, invoice: FinvoiceCandidate): Promise<FinanceError | null> {
  return finvoiceBlocker(config, invoice, !!(await operatorForInvoice(config, storage, ownerGhii, invoice)));
}

/**
 * Submits a SENT invoice to the operator and stamps operatorMessageId + deliveryStatus.
 * Retryable: an earlier failed/pending submission is simply replaced.
 */
export async function submitInvoice(config: AimeatConfig, storage: Storage, invoice: InvoiceRecord): Promise<InvoiceRecord> {
  if (!invoice.invoiceNumber) throw new FinanceError('NOT_SENT', 409, 'Send the invoice first (draft → sent)');
  const operator = await operatorForInvoice(config, storage, invoice.ownerGhii, invoice);
  const blocker = finvoiceBlocker(config, invoice, !!operator);
  if (blocker || !operator) throw blocker ?? new FinanceError('FINVOICE_OPERATOR_NOT_CONFIGURED', 503, 'This server has no e-invoice operator.');
  let originalNumber: string | null = null;
  if (invoice.type === 'credit_note' && invoice.creditsInvoiceId) {
    originalNumber = (await storage.getInvoice(invoice.creditsInvoiceId))?.invoiceNumber ?? null;
  }
  const xml = buildFinvoiceXml(invoice, { originalInvoiceNumber: originalNumber });
  const { messageId } = await operator.submit(invoice, xml);
  await storage.setInvoiceDelivery(invoice.id, {
    operatorMessageId: messageId,
    deliveryStatus: 'pending',
    deliveryMethod: 'finvoice',
  });
  const updated = await storage.getInvoice(invoice.id);
  if (!updated) throw new FinanceError('NOT_FOUND', 404, 'Invoice disappeared during submission');
  return updated;
}

/** Polls the operator and updates deliveryStatus when it has moved. */
export async function refreshDeliveryStatus(config: AimeatConfig, storage: Storage, invoice: InvoiceRecord): Promise<InvoiceRecord> {
  const operator = await operatorForInvoice(config, storage, invoice.ownerGhii, invoice);
  if (!operator) {
    throw new FinanceError('FINVOICE_OPERATOR_NOT_CONFIGURED', 503,
      'This server has no e-invoice operator, so there is no delivery status to read. The person who runs the server sets one (setting commerce.finvoice_operator).');
  }
  if (!invoice.operatorMessageId) {
    throw new FinanceError('NOT_SUBMITTED', 409, 'Invoice has not been submitted to the operator');
  }
  const status = await operator.status(invoice.operatorMessageId);
  if (status !== invoice.deliveryStatus) {
    await storage.setInvoiceDelivery(invoice.id, { deliveryStatus: status });
  }
  const updated = await storage.getInvoice(invoice.id);
  if (!updated) throw new FinanceError('NOT_FOUND', 404, 'Invoice disappeared during refresh');
  return updated;
}
