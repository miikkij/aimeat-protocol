/**
 * @file src/services/finance/send-approval.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an agent's send of an invoice waits for the owner, and the sends that wait.
 *
 *   THE SETTING. `finance.settings` under the owner holds `sendWaitsForOwner`. Absent or false (the
 *   default, as before the setting existed): the owner's agents and apps that hold finance:write send
 *   on their own. True: a send by anything but the owner in person is not carried out; it is filed as
 *   a send request, the owner is told through the notification path (services/notify.ts), and the
 *   owner sends or declines it on the Profit & loss page. Only the owner in person changes the
 *   setting (the route asks requireOwnerPrincipal), so an agent cannot switch the wait off.
 *
 *   THE REQUESTS. `finance.send-requests` under the owner is one record: invoice id to what was
 *   asked (delivery method, reference style, who asked, when). An invoice has at most one waiting
 *   request; a new one replaces it. It is removed when the invoice is sent, when the owner declines
 *   it, and when the draft is deleted. Both keys are under the reserved `finance.` prefix
 *   (utils/reserved-keys.ts), so no memory write of an agent or an app reaches them.
 * @structure FinanceSettings · readFinanceSettings · writeFinanceSettings · SendRequest ·
 *   listSendRequests · fileSendRequest · clearSendRequest
 * @usage if (!by.inPerson && (await readFinanceSettings(storage, owner)).sendWaitsForOwner) await fileSendRequest(...)
 * @version-history
 *   v1.1.0 — 2026-12-06 — The setting is `sendWaitsForOwner`, off by default: an agent's send goes out
 *     at once as it did before the setting, and the owner may choose to approve each one. It was
 *     `agentMaySend`, off by default, which held every agent's send.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvoiceRecord, InvoiceDeliveryMethod } from '../../models/finance-schemas.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { notify } from '../notify.js';
import { logger } from '../../utils/logger.js';

const SETTINGS_KEY = 'finance.settings';
const REQUESTS_KEY = 'finance.send-requests';

export interface FinanceSettings {
  /** True: a send by the owner's agents and apps waits for the owner's approval. False (the default): they send at once. */
  sendWaitsForOwner: boolean;
}

const parseSettings = (v: unknown): FinanceSettings => ({
  sendWaitsForOwner: !!v && typeof v === 'object' && (v as { sendWaitsForOwner?: unknown }).sendWaitsForOwner === true,
});

export async function readFinanceSettings(storage: Storage, ownerGhii: string): Promise<FinanceSettings> {
  return parseSettings((await storage.getMemory(ownerGhii, SETTINGS_KEY))?.value);
}

/** Change the owner's finance settings. The caller has already established that this is the owner in person. */
export async function writeFinanceSettings(storage: Storage, ownerGhii: string, patch: Partial<FinanceSettings>): Promise<FinanceSettings> {
  return updateRecord(storage, ownerGhii, SETTINGS_KEY, parseSettings, (cur) => {
    const next = { ...cur, ...(typeof patch.sendWaitsForOwner === 'boolean' ? { sendWaitsForOwner: patch.sendWaitsForOwner } : {}) };
    return next.sendWaitsForOwner === cur.sendWaitsForOwner ? UNCHANGED : next;
  }, { tag: 'finance' });
}

export interface SendRequest {
  invoiceId: string;
  deliveryMethod: InvoiceDeliveryMethod;
  referenceStyle: 'fi' | 'rf';
  /** The principal that asked (an agent's or an app's identity). */
  requestedBy: string;
  requestedAt: string;
}

type Requests = Record<string, SendRequest>;
const parseRequests = (v: unknown): Requests => (v && typeof v === 'object' && !Array.isArray(v) ? v as Requests : {});

/** Every send that waits for this owner, by invoice id. */
export async function listSendRequests(storage: Storage, ownerGhii: string): Promise<Requests> {
  return parseRequests((await storage.getMemory(ownerGhii, REQUESTS_KEY))?.value);
}

function euros(minor: number): string {
  return `${Math.floor(minor / 100)},${String(minor % 100).padStart(2, '0')} €`;
}

/** File (or replace) the request to send this draft, and tell the owner. */
export async function fileSendRequest(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, invoice: InvoiceRecord,
  asked: { deliveryMethod: InvoiceDeliveryMethod; referenceStyle: 'fi' | 'rf' }, requestedBy: string,
): Promise<SendRequest> {
  const request: SendRequest = {
    invoiceId: invoice.id, deliveryMethod: asked.deliveryMethod, referenceStyle: asked.referenceStyle,
    requestedBy, requestedAt: new Date().toISOString(),
  };
  await updateRecord(deps.storage, ownerGhii, REQUESTS_KEY, parseRequests, (cur) => ({ ...cur, [invoice.id]: request }), { tag: 'finance' });
  const how = asked.deliveryMethod === 'finvoice' ? 'as an e-invoice' : asked.deliveryMethod === 'email' ? 'by email' : 'as delivered by you';
  await notify(deps.storage, ownerGhii, {
    type: 'finance_send_request',
    title: `An invoice waits for your approval: ${invoice.buyer.name}, ${euros(invoice.totalGrossMinor)}`,
    body: `${requestedBy} asks to send this invoice ${how}. Open Profit & loss, Invoices, to send it or to decline.`,
    link: '/v1/profile?tab=pnl#pnl-invoices',
  }).catch((e: Error) => { logger.warn(`[finance] the send request of invoice ${invoice.id} was filed, and the owner was not told: ${e.message}`); });
  return request;
}

/** Remove the waiting request of one invoice. True when there was one. */
export async function clearSendRequest(storage: Storage, ownerGhii: string, invoiceId: string): Promise<boolean> {
  let had = false;
  await updateRecord(storage, ownerGhii, REQUESTS_KEY, parseRequests, (cur) => {
    if (!cur[invoiceId]) return UNCHANGED;
    had = true;
    const rest = { ...cur };
    delete rest[invoiceId];
    return rest;
  }, { tag: 'finance' });
  return had;
}
