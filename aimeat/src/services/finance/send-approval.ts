/**
 * @file src/services/finance/send-approval.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sends that wait for the owner: an invoice or a quote an agent or an app asked to
 *   send while the owner approves each send (`sendWaitsForOwner`, finance-settings.ts). One store and
 *   one service for both kinds.
 *
 *   THE REQUESTS. `finance.send-requests` under the owner is one record: `<kind>:<id>` to what was
 *   asked (the kind and the id, who asked and when, and for an invoice the delivery method and the
 *   reference style). A draft has at most one waiting request; a new one replaces it. It is removed
 *   when the draft is sent, when the owner declines it, and when the draft is deleted. The key is
 *   under the reserved `finance.` prefix (utils/reserved-keys.ts), so no memory write of an agent or
 *   an app reaches it.
 *
 *   WHY ONE RECORD AND NOT A COLUMN ON EACH ROW. Invoices kept their waiting sends in this record and
 *   quotes on their own row. The record fits both with no change to either table: a quote and an
 *   invoice are told apart by the key, the page and the tool read every waiting send of the owner in
 *   one read, and the account's records go with the account.
 *
 *   An invoice request written before the kind was in the key is keyed by the bare invoice id; it is
 *   read as `invoice:<id>`.
 * @structure SendKind · SendRequest · listSendRequests · fileSendRequest · clearSendRequest
 * @usage if (!by.inPerson && (await readFinanceSettings(storage, owner)).sendWaitsForOwner) await fileSendRequest(...)
 * @version-history
 *   v2.0.0 — 2026-12-06 — Quotes too: a request names its kind, and a quote's waiting send moved here
 *     from its row. The settings moved to finance-settings.ts.
 *   v1.1.0 — 2026-12-06 — The setting is `sendWaitsForOwner`, off by default: an agent's send goes out
 *     at once as it did before the setting, and the owner may choose to approve each one. It was
 *     `agentMaySend`, off by default, which held every agent's send.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvoiceDeliveryMethod } from '../../models/finance-schemas.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { notify } from '../notify.js';
import { logger } from '../../utils/logger.js';

const REQUESTS_KEY = 'finance.send-requests';

export type SendKind = 'invoice' | 'quote';

export interface SendRequest {
  kind: SendKind;
  /** The invoice's or the quote's id. */
  id: string;
  /** Kept for the invoice answers that named it so; the same as `id` on an invoice request. */
  invoiceId?: string;
  /** How an invoice is to go out; a quote always goes by email. */
  deliveryMethod?: InvoiceDeliveryMethod;
  referenceStyle?: 'fi' | 'rf';
  /** The principal that asked (an agent's or an app's identity). */
  requestedBy: string;
  requestedAt: string;
}

type Requests = Record<string, SendRequest>;
const keyOf = (kind: SendKind, id: string): string => `${kind}:${id}`;

function parseRequests(v: unknown): Requests {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Requests = {};
  for (const [key, raw] of Object.entries(v as Record<string, SendRequest & { invoiceId?: string }>)) {
    if (!raw || typeof raw !== 'object') continue;
    // An invoice request written before the kind was in the key.
    if (!key.includes(':')) { out[keyOf('invoice', key)] = { ...raw, kind: 'invoice', id: key, invoiceId: key }; continue; }
    out[key] = raw;
  }
  return out;
}

/** Every send of this kind that waits for the owner, by the invoice's or quote's id. */
export async function listSendRequests(storage: Storage, ownerGhii: string, kind: SendKind): Promise<Record<string, SendRequest>> {
  const all = parseRequests((await storage.getMemory(ownerGhii, REQUESTS_KEY))?.value);
  const out: Record<string, SendRequest> = {};
  for (const r of Object.values(all)) if (r.kind === kind) out[r.id] = r;
  return out;
}

function euros(minor: number): string {
  return `${Math.floor(minor / 100)},${String(minor % 100).padStart(2, '0')} €`;
}

/** What a request names of its draft: enough for the owner's notification. */
export interface SendSubject { kind: SendKind; id: string; buyerName: string; totalGrossMinor: number; title?: string }

/** File (or replace) the request to send this draft, and tell the owner. */
export async function fileSendRequest(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, subject: SendSubject,
  asked: { deliveryMethod?: InvoiceDeliveryMethod; referenceStyle?: 'fi' | 'rf' }, requestedBy: string,
): Promise<SendRequest> {
  const request: SendRequest = {
    kind: subject.kind, id: subject.id,
    ...(subject.kind === 'invoice' ? { invoiceId: subject.id } : {}),
    ...(asked.deliveryMethod ? { deliveryMethod: asked.deliveryMethod } : {}),
    ...(asked.referenceStyle ? { referenceStyle: asked.referenceStyle } : {}),
    requestedBy, requestedAt: new Date().toISOString(),
  };
  await updateRecord(deps.storage, ownerGhii, REQUESTS_KEY, parseRequests, (cur) => ({ ...cur, [keyOf(subject.kind, subject.id)]: request }), { tag: 'finance' });
  await notify(deps.storage, ownerGhii, subject.kind === 'invoice' ? {
    type: 'finance_send_request',
    title: `An invoice waits for your approval: ${subject.buyerName}, ${euros(subject.totalGrossMinor)}`,
    body: `${requestedBy} asks to send this invoice ${asked.deliveryMethod === 'finvoice' ? 'as an e-invoice' : asked.deliveryMethod === 'email' ? 'by email' : 'as delivered by you'}. Open Profit & loss, Invoices, to send it or to decline.`,
    link: '/v1/profile?tab=pnl#pnl-invoices',
  } : {
    type: 'finance_send_request',
    title: `A quote waits for your approval: ${subject.buyerName}, ${euros(subject.totalGrossMinor)}`,
    body: `${requestedBy} asks to send the quote "${subject.title ?? ''}" to ${subject.buyerName}. Open Profit & loss, Quotes, to send it or to decline.`,
    link: '/v1/profile?tab=pnl#pnl-quotes',
  }).catch((e: Error) => { logger.warn(`[finance] the send request of ${subject.kind} ${subject.id} was filed, and the owner was not told: ${e.message}`); });
  return request;
}

/** Remove the waiting request of one invoice or quote. True when there was one. */
export async function clearSendRequest(storage: Storage, ownerGhii: string, kind: SendKind, id: string): Promise<boolean> {
  let had = false;
  await updateRecord(storage, ownerGhii, REQUESTS_KEY, parseRequests, (cur) => {
    const key = keyOf(kind, id);
    if (!cur[key]) return UNCHANGED;
    had = true;
    const rest = { ...cur };
    delete rest[key];
    return rest;
  }, { tag: 'finance' });
  return had;
}
