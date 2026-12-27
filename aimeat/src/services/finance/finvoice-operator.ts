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
 *   v1.5.0 — 2026-12-24 — The server's own account can be limited to confirmed companies and their confirmed
 *     signatories, by the operator's setting (shared-einvoice-account.ts; Jouni, 2026-12-24).
 *   2026-12-23 — sellerCompaniesOf: of companies that share a business id or a name, the one the invoice was
 *     made as, and nobody when nothing tells them apart (security review portion 44).
 *   2026-12-23 — sellerCompanyOf answers the company's VAT status too.
 *   2026-12-22 — The delivery fields are written without the invoice's status, so a payment recorded
 *     while the operator answers stays (security review portion 37, F-cb5c614375).
 *   v1.4.0 — 2026-12-23 — A submission is claimed before the network call and goes once unless the caller
 *     says `again`; the delivery writes only its own fields (security review portion 44: F-226c341a0b,
 *     F-b652131d98).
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
import { originalNumberOf } from './credit-notes.js';
import { FinanceError } from './errors.js';
import { buildFinvoiceXml } from './finvoice.js';
import { maventaOperator, MAVENTA_PRODUCTION_URL } from './internal/finvoice-operator-maventa.js';
import type { FinvoiceOperator } from './internal/finvoice-operator-types.js';
import { sharedAccountBlocker } from './internal/shared-einvoice-account.js';
import { openCompanyEinvoiceAccount, ownAccountPossible } from '../company/company-einvoice-account.js';
import { CompanyError } from '../company-record/own-company.js';

export type { FinvoiceOperator } from './internal/finvoice-operator-types.js';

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
export type FinvoiceCandidate = Pick<InvoiceRecord, 'seller' | 'buyer'> & { organismId?: string | null };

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

/** What says which company an invoice or a quote was made as. */
type MadeAs = Pick<InvoiceRecord, 'seller'> & { organismId?: string | null } & Partial<Numbered>;
type Numbered = Pick<InvoiceRecord, 'fiscalYearId' | 'creditsInvoiceId'>;
type SellerCompany = Pick<CompanyRecord, 'id' | 'vatStatus'>;

/** Which of `companies` the document was sent as, by the fiscal year it, or the invoice it credits, was numbered in. */
export async function companyItWasSentAs<C extends { id: string }>(storage: Storage, doc: Partial<Numbered>, companies: C[]): Promise<C | null> {
  const numbered = doc.creditsInvoiceId ? await storage.getInvoice(doc.creditsInvoiceId) : doc;
  const year = numbered?.fiscalYearId ? await storage.getFiscalYear(numbered.fiscalYearId) : undefined;
  return companies.find((c) => c.id === year?.companyId) ?? null;
}

/**
 * The owner's companies an invoice may have been made as: matched by the seller's business id, or by its name
 * when the invoice has no business id. `surely` is the one it was made as. A sent invoice with no organism is of
 * the company its fiscal year names, whatever name it has now. When the owner has deleted that company, one with
 * the same business id or name is taken for it: the owner made the company again. Otherwise two companies may
 * share a business id (two trade names of a legal entity) or a name: the one that keeps the invoice's organism,
 * or has none when the invoice has none, is taken, as the number series does (company-scope.ts numberSeriesOf),
 * then the one that both match, as the company's own list does (sellerMatchOf). `surely` is null when several fit
 * and nothing tells them apart, as after a rename.
 */
export async function sellerCompaniesOf(storage: Storage, ownerGhii: string, invoice: MadeAs): Promise<{ fits: SellerCompany[]; surely: SellerCompany | null }> {
  const companies = await storage.listCompanies({ ownerGhii, limit: 200 });
  const { seller, organismId } = invoice;
  const fits = companies.filter((c) => (seller.businessId ? sameText(c.businessId, seller.businessId) : sameText(c.name, seller.name)));
  const sentAs = organismId ? null : await companyItWasSentAs(storage, invoice, companies);
  if (sentAs) return { fits, surely: sentAs };
  // A document with no organism was made as the company that has none; `undefined` says nothing about it.
  const kept = organismId === undefined ? [] : fits.filter((c) => (c.organismId || null) === (organismId || null));
  const among = kept.length > 0 ? kept : fits;
  const exact = among.find((c) => (seller.businessId ? sameText(c.name, seller.name) : !c.businessId));
  return { fits, surely: exact ?? (among.length === 1 ? among[0] : null) };
}

/**
 * The company an invoice goes out as: its mail server and its e-invoice account. When nothing tells two companies
 * apart, the first of them sends it: they are one legal entity or carry one name. Which books it belongs to is
 * asked of `surely` instead (company-scope.ts booksOfInvoice). Null when the seller is none of the owner's companies.
 */
export async function sellerCompanyOf(storage: Storage, ownerGhii: string, invoice: MadeAs): Promise<SellerCompany | null> {
  const { fits, surely } = await sellerCompaniesOf(storage, ownerGhii, invoice);
  return surely ?? fits[0] ?? null;
}

/** The operator an invoice goes out through, and whether it is the server's own account (`shared`) or the company's. */
interface InvoiceRoute { operator: FinvoiceOperator | null; shared: boolean }

/**
 * The operator this invoice goes out through. With Maventa and a seller that is one of the owner's
 * companies with an account of its own (matched by business id, or by name when the invoice has no
 * business id), that company's account; otherwise the server's account, or null when there is none.
 */
async function routeOf(config: AimeatConfig, storage: Storage, ownerGhii: string, invoice: FinvoiceCandidate): Promise<InvoiceRoute> {
  if (ownAccountPossible(config)) {
    const company = await sellerCompanyOf(storage, ownerGhii, invoice);
    const account = company ? await openCompanyEinvoiceAccount(config, storage, company.id) : null;
    if (account) {
      return { shared: false, operator: maventaOperator((config.finvoiceOperatorUrl || MAVENTA_PRODUCTION_URL).replace(/\/$/, ''), {
        companyId: account.accountId, userApiKey: account.key, vendorApiKey: config.finvoiceMaventaVendorKey as string,
      }) };
    }
  }
  return { shared: true, operator: getFinvoiceOperator(config) };
}

export async function operatorForInvoice(
  config: AimeatConfig, storage: Storage, ownerGhii: string, invoice: FinvoiceCandidate,
): Promise<FinvoiceOperator | null> {
  return (await routeOf(config, storage, ownerGhii, invoice)).operator;
}

/** finvoiceBlocker(), and for the server's own account the operator's setting of whose invoices it carries. */
async function blockerOn(config: AimeatConfig, storage: Storage, ownerGhii: string, invoice: FinvoiceCandidate, route: InvoiceRoute): Promise<FinanceError | null> {
  const blocker = finvoiceBlocker(config, invoice, !!route.operator);
  if (blocker || !route.shared || !config.finvoiceSharedAccountConfirmedOnly) return blocker;
  const { fits, surely } = await sellerCompaniesOf(storage, ownerGhii, invoice);
  return sharedAccountBlocker(config, storage, ownerGhii, invoice, [...new Set([surely, ...fits].flatMap((c) => (c ? [c.id] : [])))]);
}

/**
 * finvoiceBlocker() with the operator this invoice would really go out through. A company account whose
 * key does not open is a blocker too: the invoice is read, stored and sent by other means all the same.
 */
export async function finvoiceBlockerFor(config: AimeatConfig, storage: Storage, ownerGhii: string, invoice: FinvoiceCandidate): Promise<FinanceError | null> {
  try {
    return await blockerOn(config, storage, ownerGhii, invoice, await routeOf(config, storage, ownerGhii, invoice));
  } catch (e) {
    if (e instanceof CompanyError) return new FinanceError(e.code, e.statusCode, e.message);
    throw e;
  }
}

/** The operator message of a submission whose answer has not come: the claim taken before the network call. */
const CLAIM = 'submitting:';
const claimed = (inv: Pick<InvoiceRecord, 'operatorMessageId'>): boolean => !!inv.operatorMessageId?.startsWith(CLAIM);

const AGAIN = 'To send it once more anyway, ask with again: true.';

/**
 * Why this invoice is not submitted without the caller saying that it goes again: the buyer has it from
 * the operator already, or it may be there, or it is paid or credited. Null when nothing stands against it.
 */
export function submittedBefore(inv: InvoiceRecord): FinanceError | null {
  if (inv.type === 'invoice' && (inv.status === 'paid' || inv.status === 'credited')) {
    return new FinanceError('INVOICE_SETTLED', 409,
      `The invoice ${inv.invoiceNumber} is ${inv.status}, so sending it asks the buyer to pay it again. ${AGAIN}`);
  }
  if (!inv.operatorMessageId || inv.deliveryStatus === 'rejected') return null;
  if (claimed(inv)) {
    return new FinanceError('DELIVERY_UNKNOWN', 409,
      `The invoice ${inv.invoiceNumber} was given to the e-invoice operator and no answer came, so the buyer may have it. Ask the operator or the buyer first. ${AGAIN}`);
  }
  return new FinanceError('ALREADY_SUBMITTED', 409,
    `The invoice ${inv.invoiceNumber} already went to the e-invoice operator (${inv.deliveryStatus === 'delivered' ? 'delivered' : 'on its way'}). A second one could be paid twice. ${AGAIN}`);
}

/** Whether the operator said no: nothing went out, so the invoice can be delivered again without a word. */
const refusedOutright = (e: unknown): boolean => e instanceof FinanceError && (e.statusCode === 422 || e.code === 'OPERATOR_AUTH_FAILED');

/**
 * Submits a SENT invoice to the operator and stamps operatorMessageId + deliveryStatus, never the money
 * state: a payment recorded during the network call stays. ONE SUBMISSION GOES OUT ONCE. The claim is
 * written before the call, conditional on the message that was read, so of two calls one submits. A
 * refusal gives the claim back. No answer keeps it: whether the invoice arrived is not known, and only a
 * caller who asks for it (`again`) sends another.
 */
export async function submitInvoice(config: AimeatConfig, storage: Storage, asked: InvoiceRecord, opts: { again?: boolean } = {}): Promise<InvoiceRecord> {
  const invoice = await storage.getInvoice(asked.id);
  if (!invoice) throw new FinanceError('NOT_FOUND', 404, 'Invoice not found');
  if (!invoice.invoiceNumber) throw new FinanceError('NOT_SENT', 409, 'Send the invoice first (draft → sent)');
  const route = await routeOf(config, storage, invoice.ownerGhii, invoice);
  const { operator } = route;
  const blocker = await blockerOn(config, storage, invoice.ownerGhii, invoice, route);
  if (blocker || !operator) throw blocker ?? new FinanceError('FINVOICE_OPERATOR_NOT_CONFIGURED', 503, 'This server has no e-invoice operator.');
  const before = submittedBefore(invoice);
  if (before && !opts.again) throw before;
  const xml = buildFinvoiceXml(invoice, { originalInvoiceNumber: await originalNumberOf(storage, invoice) });

  const claim = `${CLAIM}${randomUUID()}`;
  const mine = { operatorMessageId: claim };
  if (!(await storage.patchInvoiceDelivery(invoice.id, { operatorMessageId: claim, deliveryStatus: 'pending', deliveryMethod: 'finvoice' },
    { operatorMessageId: invoice.operatorMessageId }))) {
    throw new FinanceError('ALREADY_SUBMITTED', 409, 'The invoice is being given to the e-invoice operator right now. Read it again in a moment.');
  }
  let messageId: string;
  try {
    ({ messageId } = await operator.submit(invoice, xml));
  } catch (e) {
    if (refusedOutright(e)) {
      await storage.patchInvoiceDelivery(invoice.id, {
        operatorMessageId: invoice.operatorMessageId, deliveryStatus: invoice.deliveryStatus,
        ...(invoice.deliveryMethod ? { deliveryMethod: invoice.deliveryMethod } : {}),
      }, mine);
      throw e;
    }
    logger.warn(`[finvoice] no usable answer to the submission of the invoice ${invoice.id}`, { error: String(e) });
    throw new FinanceError(e instanceof FinanceError ? e.code : 'OPERATOR_NO_ANSWER', 502,
      `${e instanceof FinanceError ? e.message : 'The e-invoice operator did not answer.'} It is not known whether the invoice arrived.`);
  }
  await storage.patchInvoiceDelivery(invoice.id, { operatorMessageId: messageId, deliveryStatus: 'pending', deliveryMethod: 'finvoice' }, mine);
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
  if (claimed(invoice)) {
    throw new FinanceError('DELIVERY_UNKNOWN', 409,
      'The e-invoice operator gave no answer when the invoice was sent to it, so there is nothing to follow. Ask the operator or the buyer whether it arrived.');
  }
  // Mailed after the operator turned it down (invoice-service.ts invoiceMailed): the operator's answer is old news.
  if (invoice.deliveryMethod !== 'finvoice') return invoice;
  const status = await operator.status(invoice.operatorMessageId);
  if (status !== invoice.deliveryStatus) {
    // Only the delivery, and only while it is still this submission's: the invoice may be paid or sent again meanwhile.
    await storage.patchInvoiceDelivery(invoice.id, { deliveryStatus: status }, { operatorMessageId: invoice.operatorMessageId });
  }
  const updated = await storage.getInvoice(invoice.id);
  if (!updated) throw new FinanceError('NOT_FOUND', 404, 'Invoice disappeared during refresh');
  return updated;
}
