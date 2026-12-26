/**
 * @file src/services/finance/internal/send-method.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which ways of sending the owner has approved for a sent invoice. When the owner approves
 *   each send (`sendWaitsForOwner`), an approval covers the way that was approved: an agent or an app that
 *   wants to send the invoice another way (an e-invoice where the owner approved a mail) waits for a new
 *   approval. A new try the same way does not wait (Jouni, 2026-12-24).
 *
 *   WHAT IS APPROVED. The way the invoice was sent (`deliveryMethod`), and each other way the owner in
 *   person has sent it since. Only those others are kept here, because the delivery itself changes
 *   `deliveryMethod`: `finance.send-methods` under the owner is one record, the invoice's id to its ways,
 *   for the invoices that have gone more than one way. The oldest go first over KEPT; the agent then asks
 *   again. The key is under the reserved `finance.` prefix, so no memory write of an agent reaches it.
 *
 *   A send that cannot go is refused before it is put up for approval, and before an approval is kept.
 * @structure SecondWay · waitsForMethod
 * @usage const waiting = await waitsForMethod(deps, ownerGhii, inv, { method: 'email', possible }, by); if (waiting) return { invoice: inv, waiting_for_owner: waiting };
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { InvoiceRecord } from '../../../models/finance-schemas.js';
import { updateRecord } from '../../record-cas.js';
import { readFinanceSettings } from '../finance-settings.js';
import { invoiceContent } from '../send-content.js';
import {
  clearSendRequest, fileSendRequest, listSendRequests, sendRequestView, type SendCaller, type WaitingForOwner,
} from '../send-approval.js';

const METHODS_KEY = 'finance.send-methods';
/** How many invoices with more than one approved way are kept. */
const KEPT = 500;

/** The ways a numbered invoice leaves the server; "manual" sends nothing. */
type Method = 'finvoice' | 'email';
type Methods = Record<string, string[]>;

const parseMethods = (v: unknown): Methods => (v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Methods) } : {});

export interface SecondWay {
  method: Method;
  /** The send repeats one that has gone out already (finvoice-operator.ts); the owner approves that too. */
  again?: boolean;
  /** Throws the refusal of a send that cannot go. */
  possible: () => Promise<void> | void;
}

/**
 * Whether this send waits for the owner: null when it goes now. The owner in person never waits, and their
 * send is the approval of its way, kept for the next try by an agent.
 */
export async function waitsForMethod(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, inv: InvoiceRecord, way: SecondWay, by: SendCaller,
): Promise<WaitingForOwner | null> {
  const { storage } = deps;
  const approved = async (): Promise<boolean> => inv.deliveryMethod === way.method
    || !!parseMethods((await storage.getMemory(ownerGhii, METHODS_KEY))?.value)[inv.id]?.includes(way.method);
  if (by.inPerson) {
    if (!(await approved())) {
      await way.possible();
      await updateRecord(storage, ownerGhii, METHODS_KEY, parseMethods, (cur) => {
        const { [inv.id]: had = [], ...others } = cur;
        const ways = new Set([...had, ...(inv.deliveryMethod ? [inv.deliveryMethod] : []), way.method]);
        return { ...Object.fromEntries(Object.entries(others).slice(-(KEPT - 1))), [inv.id]: [...ways] };
      }, { tag: 'finance' });
    }
    if ((await listSendRequests(storage, ownerGhii, 'invoice'))[inv.id]?.deliveryMethod === way.method) {
      await clearSendRequest(storage, ownerGhii, 'invoice', inv.id);
    }
    return null;
  }
  if (!(await readFinanceSettings(storage, ownerGhii)).sendWaitsForOwner || await approved()) return null;
  await way.possible();
  const content = invoiceContent(inv);
  const request = await fileSendRequest(deps, ownerGhii, {
    kind: 'invoice', id: inv.id, buyerName: inv.buyer.name, totalGrossMinor: inv.totalGrossMinor, content, number: inv.invoiceNumber ?? undefined,
  }, { deliveryMethod: way.method, ...(way.again ? { again: true } : {}) }, by.principal);
  return {
    reason: `The invoice did not go out ${way.method === 'email' ? 'by email' : 'as an e-invoice'}. Its owner approves each send, and has not approved this way for the invoice ${inv.invoiceNumber}: they have been told, and they send or decline it on the Profit & loss page, Invoices. Tell the person it waits for them there. A way they have approved goes out at once.`,
    approve_at: '/v1/profile?tab=pnl#pnl-invoices', request: sendRequestView(request, content),
  };
}
