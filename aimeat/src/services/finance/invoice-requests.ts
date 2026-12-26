/**
 * @file src/services/finance/invoice-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The invoice operations as a request arrives: the body schemas, and one function per
 *   operation that parses the body, resolves the seller and the buyer, and calls the lifecycle rules
 *   in invoice-service.ts. The REST routes (routes/finance.ts) and the MCP tool aimeat_finance_invoice
 *   (mcp/finance.ts) both call these, so a body is checked and a party resolved in one place.
 *
 *   THE BODY IS PARSED BY THE CALLER, WITH THE SCHEMAS HERE. A route parses its body in its handler
 *   (`Schema.safeParse(req.body)`, which is what check:write-validation reads), and the MCP handler
 *   through parseBody(); the functions below take the parsed value.
 *
 *   WHAT IS DECIDED HERE AND NOT IN A HANDLER.
 *   - The seller comes from the company named by `company_id`, unless a `seller` block is sent.
 *   - The buyer is a `buyer` block, or `buyer_name`: a name looked up among the owner's earlier
 *     invoices and contacts (buyer-lookup.ts). One match is used; none or several is refused with the
 *     names, so the caller never invoices a guess.
 *   - An e-invoice send is refused BEFORE the draft becomes a sent invoice when it cannot be
 *     delivered (finvoiceBlocker): a sent invoice cannot be changed, so the refusal must leave a draft.
 *   - A draft created with `send` is sent in the same call only when the caller asked for exactly
 *     that; otherwise a draft is answered and nothing leaves the node.
 *   - Every answer that carries one invoice carries `delivery`: which delivery methods would work
 *     for it now, and the sentence that says why one would not.
 * @structure schemas · parseBody · deliveryOptions · draftInvoice · replaceDraft · patchDraft · listInvoicePage ·
 *   readInvoice · sendInvoice · payInvoice · deliverInvoice · refreshInvoiceDelivery · invoiceSummary
 * @usage const { invoice, delivery } = await draftInvoice({ config, storage }, ownerGhii, parsed.data, { contacts });
 * @version-history
 *   v1.3.0 — 2026-12-24 — A delivery by an agent another way than the owner approved waits for the owner, and
 *     a sent invoice's answers carry that request (Jouni, 2026-12-24).
 *   2026-12-24 — A seller block means the company of the organism the invoice goes under, so two companies of
 *     one name keep their own VAT status.
 *   v1.2.0 — 2026-12-23 — A draft's answers carry content_hash and a send names it: a draft that changed
 *     after it was shown, or after it was put up for approval, is not sent (send-content.ts). `again` on a
 *     delivery. The books a draft goes to are checked (booksForWrite) (security review portion 44).
 *   2026-12-23 — SellerSchema: a seller block takes vatStatus, and the company record decides it.
 *   v1.1.4 — 2026-12-06 — A waiting send is filed and read through the one service of invoices and
 *     quotes (send-approval.ts, kind "invoice"); the setting is read from finance-settings.ts.
 *   v1.1.3 — 2026-12-06 — The list's `company` of a company with no organism gives the invoices it sent as
 *     itself (company-scope.ts resolveInvoiceCompanyScope), not none.
 *   v1.1.2 — 2026-12-06 — An agent's send waits only when the owner chose to approve each send
 *     (sendWaitsForOwner, off by default); by default it goes out at once, as before the setting.
 *   v1.1.1 — 2026-12-05 — resolveSeller and resolveBuyer are exported: a quote resolves its parties as an
 *     invoice does (services/quotes/quote-requests.ts).
 *   v1.1.0 — 2026-12-05 — A send by anything but the owner in person waits for the owner unless the owner
 *     allowed it (send-approval.ts): the answer carries `waiting_for_owner` and nothing is sent. `delivery`
 *     reads the operator the invoice would really go out through (a company's own account), so it is async.
 *     An invoice answer carries `send_request` when a send waits.
 *   v1.0.0 — 2026-12-05 — Initial: the schemas and the seller resolution moved from routes/finance.ts,
 *     plus buyer_name, peppolId on a party, PATCH of a draft, `send` on a draft, `delivery`, and the
 *     summary view of a list (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvoiceRecord, InvoiceParty, InvoiceStatus } from '../../models/finance-schemas.js';
import { VAT_STATUSES } from '../../models/finance-schemas.js';
import { checkPeppolId } from '../../utils/peppol-id.js';
import { requireOwnCompany } from '../company/company-service.js';
import { FinanceError } from './errors.js';
import {
  createDraft, updateDraft, send, markPaid, applyOverdue, requireOwnInvoice, type LineInput,
} from './invoice-service.js';
import { finvoiceBlockerFor, submitInvoice, submittedBefore, refreshDeliveryStatus } from './finvoice-operator.js';
import {
  fileSendRequest, clearSendRequest, listSendRequests, sendRequestView, type SendCaller, type SendRequest, type SendRequestView, type WaitingForOwner,
} from './send-approval.js';
import { waitsForMethod } from './internal/send-method.js';
import { assertShown, invoiceContent } from './send-content.js';
import { readFinanceSettings } from './finance-settings.js';
import { booksForWrite, resolveInvoiceCompanyScope } from './company-scope.js';
import { findBuyers } from './buyer-lookup.js';
import { withCompanyVatStatus } from './seller-vat-status.js';

export interface FinanceDeps { config: AimeatConfig; storage: Storage }

// ── Body schemas ─────────────────────────────────────────────────────────────

export const PartySchema = z.object({
  name: z.string().min(2).max(140),
  businessId: z.string().max(35).optional(),
  vatId: z.string().max(35).optional(),
  contactId: z.string().max(80).optional(),
  email: z.string().email().max(200).optional(),
  streetAddress: z.string().max(70).optional(),
  postalCode: z.string().max(20).optional(),
  city: z.string().max(70).optional(),
  country: z.string().length(2).optional(),
  einvoiceAddress: z.string().max(35).optional(),
  einvoiceOperator: z.string().max(35).optional(),
  peppolId: z.string().max(80).optional(),
  iban: z.string().max(34).optional(),
  bic: z.string().max(11).optional(),
}).strict();

/** The seller block: a party, and whether it is in the VAT register. */
export const SellerSchema = PartySchema.extend({ vatStatus: z.enum(VAT_STATUSES).optional() }).strict();

export const LineSchema = z.object({
  description: z.string().min(1).max(500),
  quantityMilli: z.number().int().positive(),
  unit: z.string().min(1).max(10),
  unitPriceMinor: z.number().int().min(0),
  vatCodeId: z.string().min(1).max(60),
}).strict();

/** A `content_hash` as a read answered it (send-content.ts). */
export const ShownHash = z.string().max(64).regex(/^[0-9a-f]{64}$/);

export const SendSchema = z.object({
  delivery_method: z.enum(['finvoice', 'email', 'manual']),
  reference_style: z.enum(['fi', 'rf']).optional(),
  /** The `content_hash` of the draft the person was shown: a draft that changed since is not sent (409 INVOICE_CHANGED). */
  content_hash: ShownHash.optional(),
}).strict();

/** POST /v1/finance/invoices/:id/deliver-finvoice. */
export const DeliverSchema = z.object({
  /** Submit it once more although the operator has it, or may have it, or it is paid. */
  again: z.boolean().optional(),
}).strict();

const DRAFT_FIELDS = {
  organism_id: z.string().max(80).nullish(),
  /**
   * Bill AS this registered company: the seller party is filled from its record, so a
   * founder types the legal identity once at company registration instead of onto every
   * invoice. An explicit `seller` still wins: the company is a default.
   */
  company_id: z.string().max(80).optional(),
  seller: SellerSchema.optional(),
  buyer: PartySchema.optional(),
  /** Instead of `buyer`: a name looked up among the owner's earlier invoices and contacts. */
  buyer_name: z.string().min(2).max(140).optional(),
  lines: z.array(LineSchema).min(1).max(200).optional(),
  currency: z.string().length(3).optional(),
  payment_terms_days: z.number().int().min(0).max(120).optional(),
  notes: z.string().max(2000).nullish(),
};

/** POST /v1/finance/invoices. `send` sends the new draft in the same call. */
export const DraftSchema = z.object({ ...DRAFT_FIELDS, send: SendSchema.optional() }).strict();
/** PUT (the whole draft) and PATCH (only the fields sent) of /v1/finance/invoices/:id. */
export const DraftChangeSchema = z.object(DRAFT_FIELDS).strict();

export const MarkPaidSchema = z.object({
  paid_at: z.string().datetime().optional(),
  tracking_code: z.string().max(120).optional(),
  external_ref: z.string().max(120).optional(),
}).strict();

export type DraftBody = z.infer<typeof DraftSchema>;
export type DraftChangeBody = z.infer<typeof DraftChangeSchema>;
export type SendBody = z.infer<typeof SendSchema>;
export type MarkPaidBody = z.infer<typeof MarkPaidSchema>;

/** Parse a body with one of the schemas above, for a caller that is not a route: a refusal carries the route's code. */
export function parseBody<T>(schema: z.ZodType<T>, body: unknown, code: string): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new FinanceError(code, 400, parsed.error.message);
  return parsed.data;
}

// ── Parties ──────────────────────────────────────────────────────────────────

/** A party with its Peppol id checked and stored in its normal form; a malformed id is refused. */
function checkedParty(party: z.infer<typeof SellerSchema>, which: 'seller' | 'buyer'): InvoiceParty {
  if (party.peppolId === undefined) return party;
  const checked = checkPeppolId(party.peppolId);
  if (!checked.ok) throw new FinanceError('INVALID_PEPPOL_ID', 400, `${which}.peppolId: ${checked.message}`);
  return { ...party, peppolId: checked.value };
}

/**
 * The invoice's seller party: from the named company's registered legal identity, or from an
 * explicit seller block. An explicit seller wins, so the company is a default. `books` is the organism the
 * document goes under: it says which of two companies of one name a block means.
 */
export async function resolveSeller(
  storage: Storage, ownerGhii: string, companyId: string | undefined, explicit: z.infer<typeof SellerSchema> | undefined, books: string | null | undefined,
): Promise<InvoiceParty> {
  if (explicit) return withCompanyVatStatus(storage, ownerGhii, checkedParty(explicit, 'seller'), books);
  if (!companyId) throw new FinanceError('INVALID_PARTY', 400, 'Either seller or company_id is required');
  const company = await requireOwnCompany(storage, ownerGhii, companyId);
  return {
    name: company.name,
    ...(company.businessId ? { businessId: company.businessId } : {}),
    ...(company.vatId ? { vatId: company.vatId } : {}),
    ...(company.vatStatus ? { vatStatus: company.vatStatus } : {}),
    ...(company.email ? { email: company.email } : {}),
    ...(company.streetAddress ? { streetAddress: company.streetAddress } : {}),
    ...(company.postalCode ? { postalCode: company.postalCode } : {}),
    ...(company.city ? { city: company.city } : {}),
    ...(company.country ? { country: company.country } : {}),
    ...(company.iban ? { iban: company.iban } : {}),
    ...(company.bic ? { bic: company.bic } : {}),
    ...(company.einvoiceAddress ? { einvoiceAddress: company.einvoiceAddress } : {}),
    ...(company.einvoiceOperator ? { einvoiceOperator: company.einvoiceOperator } : {}),
    ...(company.peppolId ? { peppolId: company.peppolId } : {}),
  };
}

/** What a draft operation may read beyond the books. */
export interface DraftReach {
  /** Whether the caller may read the owner's contacts (contacts:read): a buyer_name lookup reads them only then. */
  contacts: boolean;
}

/**
 * The buyer party: the block as sent, or the one buyer `buyer_name` names among the owner's earlier
 * invoices and contacts. `from` says where a looked-up buyer came from.
 */
export async function resolveBuyer(
  storage: Storage, ownerGhii: string, b: { buyer?: z.infer<typeof PartySchema>; buyer_name?: string }, reach: DraftReach,
): Promise<{ buyer: InvoiceParty; from?: 'invoice' | 'contact' }> {
  if (b.buyer) return { buyer: checkedParty(b.buyer, 'buyer') };
  if (!b.buyer_name) throw new FinanceError('INVALID_PARTY', 400, 'Either buyer or buyer_name is required');
  const found = await findBuyers(storage, ownerGhii, b.buyer_name, { contacts: reach.contacts });
  const wanted = b.buyer_name.trim().toLowerCase();
  const exact = found.buyers.filter((c) => c.name.trim().toLowerCase() === wanted);
  const matches = exact.length > 0 ? exact : found.buyers;
  if (matches.length === 1) return { buyer: matches[0]!.party, from: matches[0]!.source };
  if (matches.length === 0) {
    const where = reach.contacts ? 'earlier invoice or contact' : 'earlier invoice';
    throw new FinanceError('BUYER_NOT_FOUND', 422,
      `No ${where} has a buyer named "${b.buyer_name}". Send the buyer's details in \`buyer\` (name, and the address and e-invoice fields they have).`);
  }
  const names = matches.slice(0, 8).map((c) => (c.party.businessId ? `${c.name} (${c.party.businessId})` : c.name)).join('; ');
  throw new FinanceError('BUYER_AMBIGUOUS', 409,
    `"${b.buyer_name}" matches ${matches.length} buyers: ${names}. Ask which one is meant and send its exact name, or send \`buyer\`.`);
}

// ── Delivery ─────────────────────────────────────────────────────────────────

export interface DeliveryOption { ready: boolean; code?: string; reason?: string }
export interface DeliveryOptions { finvoice: DeliveryOption; email: DeliveryOption; manual: DeliveryOption }

/** Which delivery methods would work for this invoice now, and why one would not. */
export async function deliveryOptions(deps: FinanceDeps, ownerGhii: string, invoice: Pick<InvoiceRecord, 'seller' | 'buyer'>): Promise<DeliveryOptions> {
  const blocker = await finvoiceBlockerFor(deps.config, deps.storage, ownerGhii, invoice);
  return {
    finvoice: blocker ? { ready: false, code: blocker.code, reason: blocker.message } : { ready: true },
    email: invoice.buyer.email
      ? { ready: true }
      : { ready: false, code: 'MISSING_EMAIL', reason: 'The buyer has no email address (buyer.email) on this invoice.' },
    manual: { ready: true },
  };
}

export interface InvoiceAnswer {
  invoice: InvoiceRecord;
  delivery: DeliveryOptions;
  /** The hash of a draft's content: a send that names it goes out only when the draft is still this one. */
  content_hash?: string;
  /** A send that waits for the owner: of this draft (send-approval.ts), or of this sent invoice another way (send-method.ts). */
  send_request?: SendRequestView;
}

/** The answer about one invoice: which deliveries would work, and for a draft the hash a send can name. */
export async function invoiceAnswer(deps: FinanceDeps, ownerGhii: string, invoice: InvoiceRecord): Promise<InvoiceAnswer> {
  return {
    invoice, delivery: await deliveryOptions(deps, ownerGhii, invoice),
    ...(invoice.status === 'draft' ? { content_hash: invoiceContent(invoice).hash } : {}),
  };
}

export type { SendCaller, WaitingForOwner } from './send-approval.js';

// ── Draft operations ─────────────────────────────────────────────────────────

export interface DraftAnswer extends InvoiceAnswer {
  /** Where a buyer named with buyer_name was found. */
  buyer_from?: 'invoice' | 'contact';
  /** Present when `send` was asked: whether the invoice left the draft state in this call. */
  sent?: boolean;
  /** When `send` was asked and refused after the draft was stored: the refusal. The draft stays. */
  send_refused?: { code: string; message: string };
  /** When `send` was asked by an agent and the owner chose to approve each send: the send waits. */
  waiting_for_owner?: WaitingForOwner;
}

/** Create a draft, and send it in the same call when `send` says so. */
export async function draftInvoice(deps: FinanceDeps, ownerGhii: string, b: DraftBody, reach: DraftReach, by?: SendCaller): Promise<DraftAnswer> {
  const { config, storage } = deps;
  if (!b.lines) throw new FinanceError('INVALID_LINES', 400, 'At least one invoice line is required');
  const organismId = await booksForWrite(storage, ownerGhii, { organismId: b.organism_id, companyId: b.company_id }) ?? null;
  const seller = await resolveSeller(storage, ownerGhii, b.company_id, b.seller, organismId);
  const { buyer, from } = await resolveBuyer(storage, ownerGhii, b, reach);
  // An e-invoice that cannot be delivered is refused before anything is stored.
  if (b.send?.delivery_method === 'finvoice') {
    const blocker = await finvoiceBlockerFor(config, storage, ownerGhii, { seller, buyer, organismId });
    if (blocker) throw blocker;
  }
  const draft = await createDraft(storage, ownerGhii, {
    organismId, seller, buyer, lines: b.lines as LineInput[],
    currency: b.currency, paymentTermsDays: b.payment_terms_days, notes: b.notes ?? null,
  });
  const fromField = from ? { buyer_from: from } : {};
  if (!b.send) return { ...(await invoiceAnswer(deps, ownerGhii, draft)), ...fromField };
  try {
    const sent = await sendInvoice(deps, ownerGhii, draft.id, b.send, by);
    return { ...sent, sent: !sent.waiting_for_owner, ...fromField };
  } catch (e) {
    if (!(e instanceof FinanceError)) throw e;
    // The draft is stored. Whether it was sent is read back, because a refused delivery leaves a sent invoice.
    const now = await requireOwnInvoice(storage, ownerGhii, draft.id);
    return {
      ...(await invoiceAnswer(deps, ownerGhii, now)), sent: now.status !== 'draft',
      send_refused: { code: e.code, message: e.message }, ...fromField,
    };
  }
}

/** The lines of a stored invoice as a draft body carries them: without the computed amounts. */
const lineInputs = (inv: InvoiceRecord): LineInput[] => inv.lines.map((l) => ({
  description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitPriceMinor: l.unitPriceMinor, vatCodeId: l.vatCodeId,
}));

/** PUT: the whole draft again. A sent invoice is refused by the lifecycle rules (409 NOT_DRAFT). */
export async function replaceDraft(deps: FinanceDeps, ownerGhii: string, id: string, b: DraftChangeBody, reach: DraftReach): Promise<InvoiceAnswer> {
  const { storage } = deps;
  if (!b.lines) throw new FinanceError('INVALID_LINES', 400, 'At least one invoice line is required');
  const current = await requireOwnInvoice(storage, ownerGhii, id);
  const moved = await movedBooks(storage, ownerGhii, b);
  const seller = await resolveSeller(storage, ownerGhii, b.company_id, b.seller, { ...current, ...moved }.organismId);
  const { buyer } = await resolveBuyer(storage, ownerGhii, b, reach);
  const invoice = await updateDraft(storage, ownerGhii, id, {
    ...moved,
    seller, buyer, lines: b.lines as LineInput[],
    currency: b.currency, paymentTermsDays: b.payment_terms_days, notes: b.notes ?? null,
  });
  return invoiceAnswer(deps, ownerGhii, invoice);
}

/**
 * A draft changed to another company moves to that company's books, as a new draft of it would be; an
 * organism_id says the same by its organism, and neither keeps the books the draft is in.
 */
export async function movedBooks(
  storage: Storage, ownerGhii: string, b: { organism_id?: string | null; company_id?: string },
): Promise<{ organismId?: string | null }> {
  const organismId = await booksForWrite(storage, ownerGhii, { organismId: b.organism_id ?? undefined, companyId: b.company_id });
  return organismId === undefined ? {} : { organismId };
}

/** PATCH: only the fields sent change; the rest of the draft stays. Refused on a sent invoice (409 NOT_DRAFT). */
export async function patchDraft(deps: FinanceDeps, ownerGhii: string, id: string, b: DraftChangeBody, reach: DraftReach): Promise<InvoiceAnswer> {
  const { storage } = deps;
  const current = await requireOwnInvoice(storage, ownerGhii, id);
  if (current.status !== 'draft') {
    throw new FinanceError('NOT_DRAFT', 409, 'Only a draft invoice can be edited; make corrections with a credit note');
  }
  const moved = await movedBooks(storage, ownerGhii, b);
  const seller = b.seller || b.company_id ? await resolveSeller(storage, ownerGhii, b.company_id, b.seller, { ...current, ...moved }.organismId) : current.seller;
  const buyer = b.buyer || b.buyer_name ? (await resolveBuyer(storage, ownerGhii, b, reach)).buyer : current.buyer;
  const invoice = await updateDraft(storage, ownerGhii, id, {
    ...moved, seller, buyer, lines: (b.lines as LineInput[] | undefined) ?? lineInputs(current), linesKept: !b.lines,
    currency: b.currency, paymentTermsDays: b.payment_terms_days,
    ...(b.notes !== undefined ? { notes: b.notes } : {}),
  });
  return invoiceAnswer(deps, ownerGhii, invoice);
}

// ── Reads ────────────────────────────────────────────────────────────────────

const STATUSES = ['draft', 'sent', 'paid', 'overdue', 'credited', 'cancelled'] as const;

/** One line of an invoice list: enough to say how things stand without the parties and the lines. */
export interface InvoiceSummary {
  id: string; type: InvoiceRecord['type']; status: InvoiceStatus; invoiceNumber: string | null;
  buyerName: string; totalGrossMinor: number; currency: string;
  invoiceDate: string | null; dueDate: string | null; paidAt: string | null;
  deliveryMethod: InvoiceRecord['deliveryMethod']; deliveryStatus: InvoiceRecord['deliveryStatus'];
  referenceNumber: string | null; creditsInvoiceId: string | null;
  /** For a draft: what a send names as `content_hash`, so what goes out is this draft and no later one. */
  contentHash?: string;
  /** A send that waits for the owner: of this draft, or of this sent invoice another way than was approved. */
  sendRequest?: SendRequestView;
}

export function invoiceSummary(inv: InvoiceRecord, waiting?: SendRequest): InvoiceSummary {
  const content = inv.status === 'draft' || waiting ? invoiceContent(inv) : undefined;
  return {
    ...(content && inv.status === 'draft' ? { contentHash: content.hash } : {}),
    ...(content && waiting ? { sendRequest: sendRequestView(waiting, content) } : {}),
    id: inv.id, type: inv.type, status: inv.status, invoiceNumber: inv.invoiceNumber,
    buyerName: inv.buyer.name, totalGrossMinor: inv.totalGrossMinor, currency: inv.currency,
    invoiceDate: inv.invoiceDate, dueDate: inv.dueDate, paidAt: inv.paidAt,
    deliveryMethod: inv.deliveryMethod, deliveryStatus: inv.deliveryStatus,
    referenceNumber: inv.referenceNumber, creditsInvoiceId: inv.creditsInvoiceId,
  };
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const whole = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : parseInt(typeof v === 'string' ? v : '', 10);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};

/**
 * One page of the invoices of `ownerGhii` (the books being read), newest first, with the lazy
 * overdue transition applied to each returned row. `query` is the route's query string or the
 * tool's input: page, per_page, status, type, from, to, company, view ("summary" for one line each).
 */
export async function listInvoicePage(storage: Storage, ownerGhii: string, query: Record<string, unknown>): Promise<{
  invoices: InvoiceRecord[] | InvoiceSummary[]; total: number; page: number; per_page: number;
}> {
  const page = Math.max(1, whole(query.page, 1));
  const perPage = Math.min(200, Math.max(1, whole(query.per_page, 50)));
  const status = (STATUSES as readonly string[]).includes(query.status as string) ? query.status as InvoiceStatus : undefined;
  const type = (['invoice', 'credit_note'] as const).find((t) => t === query.type);
  const q = {
    ownerGhii, ...(await resolveInvoiceCompanyScope(storage, ownerGhii, query.company)),
    status, type, from: text(query.from), to: text(query.to),
  };
  const [rows, total] = await Promise.all([
    storage.listInvoices({ ...q, limit: perPage, offset: (page - 1) * perPage }),
    storage.countInvoices(q),
  ]);
  const invoices: InvoiceRecord[] = [];
  for (const inv of rows) invoices.push(await applyOverdue(storage, inv));
  if (query.view !== 'summary') return { invoices, total, page, per_page: perPage };
  const waiting = await listSendRequests(storage, ownerGhii, 'invoice');
  return { invoices: invoices.map((inv) => invoiceSummary(inv, waiting[inv.id])), total, page, per_page: perPage };
}

/** One invoice of `ownerGhii` (the books being read), with the lazy overdue transition applied. */
export async function readInvoice(deps: FinanceDeps, ownerGhii: string, id: string): Promise<InvoiceAnswer> {
  const invoice = await applyOverdue(deps.storage, await requireOwnInvoice(deps.storage, ownerGhii, id));
  const waiting = (await listSendRequests(deps.storage, ownerGhii, 'invoice'))[invoice.id];
  return { ...(await invoiceAnswer(deps, ownerGhii, invoice)), ...(waiting ? { send_request: sendRequestView(waiting, invoiceContent(invoice)) } : {}) };
}

// ── Send, pay, deliver ───────────────────────────────────────────────────────

export interface SendAnswer extends InvoiceAnswer {
  /** What the caller still does itself, when the method leaves a step to it. */
  next?: string;
  /** The send was not carried out: it waits for the owner, who sends or declines it. */
  waiting_for_owner?: WaitingForOwner;
}

/**
 * Draft → sent: claims the number, derives the reference and the dates, and for an e-invoice submits
 * the document to the operator. An e-invoice that cannot be delivered is refused while the invoice is
 * still a draft. A submission the operator refuses leaves a sent invoice, which the refusal says.
 */
export async function sendInvoice(deps: FinanceDeps, ownerGhii: string, id: string, b: SendBody, by?: SendCaller): Promise<SendAnswer> {
  const { config, storage } = deps;
  const draft = await requireOwnInvoice(storage, ownerGhii, id);
  if (b.delivery_method === 'finvoice' && draft.status === 'draft') {
    const blocker = await finvoiceBlockerFor(config, storage, ownerGhii, draft);
    if (blocker) throw blocker;
  }
  // An agent's send waits for the owner when the owner chose to approve each send (send-approval.ts);
  // by default it goes out at once. Asked after the checks above, so a send that could never go out
  // is refused instead of filed.
  if (by && !by.inPerson && draft.status === 'draft' && (await readFinanceSettings(storage, ownerGhii)).sendWaitsForOwner) {
    const content = invoiceContent(draft);
    assertShown('invoice', content, { hash: b.content_hash });
    const request = sendRequestView(await fileSendRequest(deps, ownerGhii,
      { kind: 'invoice', id: draft.id, buyerName: draft.buyer.name, totalGrossMinor: draft.totalGrossMinor, content },
      { deliveryMethod: b.delivery_method, referenceStyle: b.reference_style ?? 'fi' }, by.principal), content);
    return {
      ...(await invoiceAnswer(deps, ownerGhii, draft)), send_request: request,
      waiting_for_owner: {
        reason: 'The invoice is not sent. Its owner approves each send: they have been told, and they send or decline it on the Profit & loss page, Invoices. Tell the person it waits for them there. The owner chose to approve each send their agents ask for, and can turn that off on the same page.',
        approve_at: '/v1/profile?tab=pnl#pnl-invoices', request,
      },
    };
  }
  // The owner approving a waiting send approves what was put up for approval, or what they were shown.
  const asked = by?.inPerson ? (await listSendRequests(storage, ownerGhii, 'invoice'))[id]?.content : undefined;
  let invoice = await send(storage, ownerGhii, id, b.delivery_method, b.reference_style ?? 'fi',
    (held) => assertShown('invoice', invoiceContent(held), { hash: b.content_hash, asked }));
  // Whatever becomes of the delivery, the send that waited is done.
  await clearSendRequest(storage, ownerGhii, 'invoice', invoice.id);
  if (b.delivery_method === 'finvoice') {
    try {
      invoice = await submitInvoice(config, storage, invoice);
    } catch (e) {
      if (!(e instanceof FinanceError)) throw e;
      if (e.statusCode === 502) {
        throw new FinanceError(e.code, e.statusCode,
          `${e.message} The invoice has its number (${invoice.invoiceNumber}). When the operator or the buyer says it did not arrive, deliver it again with again: true.`);
      }
      throw new FinanceError(e.code, e.statusCode,
        `${e.message} The invoice has its number (${invoice.invoiceNumber}) and is not delivered: deliver it again (POST /v1/finance/invoices/${invoice.id}/deliver-finvoice, tool action "deliver"), or deliver it another way.`);
    }
  }
  const next = b.delivery_method === 'email'
    ? 'The invoice has its number. The mail itself is sent separately: aimeat_mail_send (or POST /v1/outbound/send) with invoice_id attaches the PDF and the e-invoice file.'
    : b.delivery_method === 'manual'
      ? `The invoice has its number. The person delivers it: GET /v1/finance/invoices/${invoice.id}/pdf is the PDF.`
      : undefined;
  return { invoice, delivery: await deliveryOptions(deps, ownerGhii, invoice), ...(next ? { next } : {}) };
}

/** Mark a sent invoice paid; books the income voucher. A second call changes nothing. */
export async function payInvoice(deps: FinanceDeps, ownerGhii: string, id: string, b: MarkPaidBody): Promise<{ invoice: InvoiceRecord }> {
  const invoice = await markPaid(deps.storage, ownerGhii, id, {
    paidAt: b.paid_at, trackingCode: b.tracking_code, externalRef: b.external_ref,
  });
  return { invoice };
}

/**
 * Submit a sent invoice to the e-invoice operator again: the retry after a refused or failed delivery.
 * One the operator has already, or may have, goes once more only with `again` (finvoice-operator.ts).
 * When the owner approves each send and approved another way for this invoice, it waits for them
 * (send-method.ts).
 */
export async function deliverInvoice(
  deps: FinanceDeps, ownerGhii: string, id: string, b: { again?: boolean } = {}, by?: SendCaller,
): Promise<{ invoice: InvoiceRecord; waiting_for_owner?: WaitingForOwner }> {
  const inv = await requireOwnInvoice(deps.storage, ownerGhii, id);
  // A draft is refused by submitInvoice (NOT_SENT).
  if (by && inv.invoiceNumber) {
    const possible = async (): Promise<void> => {
      const refusal = await finvoiceBlockerFor(deps.config, deps.storage, ownerGhii, inv) ?? (b.again ? null : submittedBefore(inv));
      if (refusal) throw refusal;
    };
    const waiting = await waitsForMethod(deps, ownerGhii, inv, { method: 'finvoice', again: b.again, possible }, by);
    if (waiting) return { invoice: inv, waiting_for_owner: waiting };
  }
  return { invoice: await submitInvoice(deps.config, deps.storage, inv, { again: b.again }) };
}

/** Ask the e-invoice operator how the delivery went, and store the answer when it moved. */
export async function refreshInvoiceDelivery(deps: FinanceDeps, ownerGhii: string, id: string): Promise<{ invoice: InvoiceRecord }> {
  const inv = await requireOwnInvoice(deps.storage, ownerGhii, id);
  return { invoice: await refreshDeliveryStatus(deps.config, deps.storage, inv) };
}
