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
 *   when the draft is sent, when the owner declines it, and when the draft is deleted. A sent invoice has
 *   one while an agent waits to send it a way the owner has not approved (send-method.ts). The key is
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
 * @structure SendKind · SendRequest · SendCaller · WaitingForOwner · sendRequestView · listSendRequests · fileSendRequest · clearSendRequest
 * @usage if (!by.inPerson && (await readFinanceSettings(storage, owner)).sendWaitsForOwner) await fileSendRequest(...)
 * @version-history
 *   v2.2.0 — 2026-12-24 — A sent invoice's request to go another way too, with its own words to the owner;
 *     SendCaller and WaitingForOwner moved here from invoice-requests.ts (Jouni, 2026-12-24).
 *   v2.0.1 — 2026-12-23 — The owner's notification is written in their language.
 *   v2.1.0 — 2026-12-23 — A request keeps the content the agent asked to send, and a read says which parts
 *     of the draft changed since (security review portion 44: F-4a7cf9aab4).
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
import { changedParts, type ContentPart, type DraftContent } from './send-content.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import type { Locale } from '../../i18n.js';
import { sendLocalizedNotice, type NoticeText } from '../notifications/localized-notice.js';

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
  /** A sent invoice that the operator has, or may have, is to go to it once more. */
  again?: boolean;
  /** The principal that asked (an agent's or an app's identity). */
  requestedBy: string;
  requestedAt: string;
  /** What the draft held when the send was asked (send-content.ts). Absent on a request from before it was kept. */
  content?: DraftContent;
}

/** A waiting request as a read answers it: what changed in the draft since it was filed, by part. */
export type SendRequestView = Omit<SendRequest, 'content'> & { changed: ContentPart[] };

/** `now` is the draft's content at the read. An empty `changed` says the draft is what the agent asked to send. */
export function sendRequestView(request: SendRequest, now: DraftContent): SendRequestView {
  const { content, ...rest } = request;
  return { ...rest, changed: content ? changedParts(content, now) : [] };
}

/** Who asks for a send: the owner in person sends at once, anything else may have to wait for the owner. */
export interface SendCaller { inPerson: boolean; principal: string }

/** What a send that waits for the owner answers. */
export interface WaitingForOwner { reason: string; approve_at: string; request: SendRequestView }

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

/** What a request names of its draft: enough for the owner's notification. `number` is set on a sent invoice that is to go another way too. */
export interface SendSubject { kind: SendKind; id: string; buyerName: string; totalGrossMinor: number; title?: string; content: DraftContent; number?: string }

/** How an invoice is to go out, as the notification says it. */
const SEND_WAYS: Record<'finvoice' | 'email' | 'manual', Record<Locale, string>> = {
  finvoice: { en: 'as an e-invoice', fi: 'verkkolaskuna', es: 'como factura electrónica' },
  email: { en: 'by email', fi: 'sähköpostilla', es: 'por correo electrónico' },
  manual: { en: 'as delivered by you', fi: 'niin, että toimitat sen itse', es: 'para que tú la entregues' },
};

/** The owner's notification of a waiting send, with the names the Profit & loss page has in each language. */
export const SEND_NOTICES: Record<SendKind, NoticeText> = {
  invoice: {
    en: { title: 'An invoice waits for your approval: {buyer}, {sum}', body: '{who} asks to send this invoice {how}. Open Profit & loss, Invoices, to send it or to decline.' },
    fi: { title: 'Lasku odottaa hyväksyntääsi: {buyer}, {sum}', body: '{who} pyytää lupaa lähettää laskun {how}. Avaa Tuloslaskelma-sivun kohta Laskut, ja lähetä lasku tai hylkää pyyntö.' },
    es: { title: 'Una factura espera tu aprobación: {buyer}, {sum}', body: '{who} pide permiso para enviar esta factura {how}. Abre Pérdidas y ganancias, Facturas, para enviarla o rechazar la solicitud.' },
  },
  quote: {
    en: { title: 'A quote waits for your approval: {buyer}, {sum}', body: '{who} asks to send the quote "{title}" to {buyer}. Open Profit & loss, Quotes, to send it or to decline.' },
    fi: { title: 'Tarjous odottaa hyväksyntääsi: {buyer}, {sum}', body: '{who} pyytää lupaa lähettää tarjouksen "{title}". Vastaanottaja on {buyer}. Avaa Tuloslaskelma-sivun kohta Tarjoukset, ja lähetä tarjous tai hylkää pyyntö.' },
    es: { title: 'Una cotización espera tu aprobación: {buyer}, {sum}', body: '{who} pide permiso para enviar la cotización "{title}" a {buyer}. Abre Pérdidas y ganancias, Cotizaciones, para enviarla o rechazar la solicitud.' },
  },
};

/** The same for a sent invoice an agent wants to send a way the owner has not approved (send-method.ts). */
export const OTHER_WAY_NOTICE: NoticeText = {
  en: { title: 'An invoice waits for your approval: {buyer}, {sum}', body: '{who} asks to send the invoice {number} {how} too. You have not approved this way of sending yet. Open Profit & loss, Invoices, to send it or to decline.' },
  fi: { title: 'Lasku odottaa hyväksyntääsi: {buyer}, {sum}', body: '{who} pyytää lupaa lähettää laskun {number} myös {how}. Et ole vielä hyväksynyt tätä lähetystapaa. Avaa Tuloslaskelma-sivun kohta Laskut, ja lähetä lasku tai hylkää pyyntö.' },
  es: { title: 'Una factura espera tu aprobación: {buyer}, {sum}', body: '{who} pide permiso para enviar la factura {number} también {how}. Todavía no aprobaste esta forma de envío. Abre Pérdidas y ganancias, Facturas, para enviarla o rechazar la solicitud.' },
};

/** File (or replace) the request to send this draft, or this invoice another way, and tell the owner. */
export async function fileSendRequest(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, subject: SendSubject,
  asked: { deliveryMethod?: InvoiceDeliveryMethod; referenceStyle?: 'fi' | 'rf'; again?: boolean }, requestedBy: string,
): Promise<SendRequest> {
  const request: SendRequest = {
    kind: subject.kind, id: subject.id,
    ...(subject.kind === 'invoice' ? { invoiceId: subject.id } : {}),
    ...(asked.deliveryMethod ? { deliveryMethod: asked.deliveryMethod } : {}),
    ...(asked.referenceStyle ? { referenceStyle: asked.referenceStyle } : {}),
    ...(asked.again ? { again: true } : {}),
    requestedBy, requestedAt: new Date().toISOString(), content: subject.content,
  };
  await updateRecord(deps.storage, ownerGhii, REQUESTS_KEY, parseRequests, (cur) => ({ ...cur, [keyOf(subject.kind, subject.id)]: request }), { tag: 'finance' });
  await sendLocalizedNotice(
    deps.storage, ownerGhii,
    { type: 'finance_send_request', link: `/v1/profile?tab=pnl#pnl-${subject.kind === 'invoice' ? 'invoices' : 'quotes'}` },
    subject.number ? OTHER_WAY_NOTICE : SEND_NOTICES[subject.kind],
    {
      number: subject.number ?? '',
      buyer: subject.buyerName, sum: euros(subject.totalGrossMinor), who: requestedBy, title: subject.title ?? '',
      how: SEND_WAYS[asked.deliveryMethod === 'finvoice' || asked.deliveryMethod === 'email' ? asked.deliveryMethod : 'manual'],
    },
  );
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
