/**
 * @file src/services/finance/internal/finvoice-operator-maventa.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Maventa adapter of the e-invoice operator code path (finvoice-operator.ts): sends a
 *   Finvoice 3.0 invoice to Maventa's AutoXChange API, which delivers it to the buyer's e-invoice
 *   operator or over the Peppol network, and reads the delivery status back.
 *
 *   NOT TRIED AGAINST THE REAL SERVICE. This adapter was written on 2026-12-05 from Maventa's public
 *   documentation and its public OpenAPI definition, and has only run against a fake server in the
 *   tests (test/e2e-einvoice-operator.ts, test/unit/upstream-error-text.test.ts). Nobody has
 *   sent an invoice through it with a Maventa account. Try it in Maventa's test environment
 *   (https://ax-stage.maventa.com, AIMEAT_FINVOICE_OPERATOR_URL) before production use.
 *
 *   WHAT THE DOCUMENTATION SAYS, AND WHERE (read 2026-12-05):
 *   - https://documentation.maventa.com/api-specification/rest-api/getting-started/ : production is
 *     https://ax.maventa.com, the test environment https://ax-stage.maventa.com. A token comes from
 *     POST /oauth2/token with client_id (the company's UUID), client_secret (the user's API key) and
 *     vendor_api_key (the calling software's key, which Maventa issues to a partner); without a
 *     `scope` the token cannot send invoices.
 *   - https://ax-stage.maventa.com/swagger_doc : POST /oauth2/token takes
 *     application/x-www-form-urlencoded with grant_type "client_credentials" and answers
 *     { access_token, token_type, expires_in }; a token lives 60 minutes. POST /v1/invoices needs
 *     scope invoice:send, takes multipart/form-data with `file` (with a file name), `format`
 *     (FINVOICE30 is one of its values), `recipient_eia`, `recipient_operator` and
 *     `disabled_routes[]` (print, email, einvoice), and answers 201 with { id, status }.
 *     GET /v1/invoices/{id} answers { status } as PENDING, DELIVERED or FAILED.
 *   - https://documentation.maventa.com/integration-guide/invoice-sending/invoice-sending/ : the
 *     parameters win over what the XML says; an operator code beside the address forces that route;
 *     a Peppol recipient is `recipient_eia` "0216:0037..." with `recipient_operator` "PEPPOL".
 *
 *   CHOICES MADE HERE.
 *   - The print and email routes are always disabled. The person asked for an e-invoice; Maventa's
 *     default falls back to email and then to a printed letter, which costs money and is a
 *     different delivery than the one the invoice record says.
 *   - One token per call, not kept. A kept token would be a process-local cache on a node that may
 *     run several processes, and a send is one extra request without it.
 *   - No custom `uuid`. Maventa refuses a repeated uuid, and this code path's retry (POST
 *     .../deliver-finvoice) sends the same invoice again after a failed delivery.
 *   - Maventa's answers go to the node log, redacted, and the invoice sender gets a fixed sentence:
 *     the calls carry the node's or the company's key (secrets audit 2026-10-09, finding d5).
 * @structure MaventaAccount · maventaOperator(base, account) · MAVENTA_PRODUCTION_URL
 * @usage const op = maventaOperator(base, { companyId, userApiKey, vendorApiKey });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { InvoiceRecord, InvoiceDeliveryStatus } from '../../../models/finance-schemas.js';
import { safeFetch } from '../../../utils/url-validator.js';
import { logger } from '../../../utils/logger.js';
import { redactKeyShaped } from '../../../utils/redact-credentials.js';
import { readText } from '../../../utils/read-capped.js';
import { FinanceError } from '../errors.js';
import type { FinvoiceOperator } from './finvoice-operator-types.js';

/** The most of one of Maventa's answers this adapter reads: a token, an invoice record or an error, each a few kilobytes. */
const ANSWER_MAX_BYTES = 256 * 1024;

/** Maventa's production API. The test environment is https://ax-stage.maventa.com. */
export const MAVENTA_PRODUCTION_URL = 'https://ax.maventa.com';

/** The three values a Maventa token request carries. */
export interface MaventaAccount {
  /** The company's UUID at Maventa: the token request's client_id. */
  companyId: string;
  /** The user's API key at Maventa: the token request's client_secret. */
  userApiKey: string;
  /** The calling software's key, issued by Maventa to a partner: vendor_api_key. */
  vendorApiKey: string;
}

/** What goes to the log from one of Maventa's answers: the first characters, with key shapes redacted. */
const forLog = (text: string): string => redactKeyShaped(text.slice(0, 300));

/** One of Maventa's answers as a JSON object, or null when it is not one. The caller answers the missing field. */
function jsonObject(text: string, what: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch (err) {
    logger.warn(`[finvoice] Maventa answered ${what} with a body that is not JSON`, { error: String(err), answer: forLog(text) });
    return null;
  }
}

/** Where the invoice goes: the buyer's Peppol id through the Peppol network, or the e-invoice address through its operator. */
function recipientOf(invoice: InvoiceRecord): { eia: string; operator: string | null } {
  const buyer = invoice.buyer;
  if (buyer.einvoiceAddress) return { eia: buyer.einvoiceAddress, operator: buyer.einvoiceOperator ?? null };
  return { eia: buyer.peppolId ?? '', operator: 'PEPPOL' };
}

async function accessToken(base: string, account: MaventaAccount): Promise<string> {
  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: account.companyId,
    client_secret: account.userApiKey,
    vendor_api_key: account.vendorApiKey,
    scope: 'invoice:send',
  });
  const res = await safeFetch(`${base}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await readText(res, ANSWER_MAX_BYTES);
  if (!res.ok) {
    logger.warn(`[finvoice] Maventa refused the token request (HTTP ${res.status})`, { reason: forLog(text) });
    throw new FinanceError('OPERATOR_AUTH_FAILED', res.status >= 500 ? 502 : 422,
      `The e-invoice operator did not accept the account's sign-in (HTTP ${res.status}). Check the Maventa account id and key; the node operator can see the reason in the node log.`);
  }
  const token = jsonObject(text, 'the token request')?.access_token;
  if (typeof token !== 'string' || !token) {
    logger.warn('[finvoice] Maventa answered the token request without a token', { answer: forLog(text) });
    throw new FinanceError('OPERATOR_PROTOCOL', 502,
      'The e-invoice operator answered the sign-in without a token. The node operator can see its answer in the node log.');
  }
  return token;
}

/** The Maventa adapter for one account. `base` is the API address without a trailing slash. */
export function maventaOperator(base: string, account: MaventaAccount): FinvoiceOperator {
  return {
    id: 'maventa',
    async submit(invoice: InvoiceRecord, xml: string): Promise<{ messageId: string }> {
      const token = await accessToken(base, account);
      const recipient = recipientOf(invoice);
      const form = new FormData();
      form.append('file', new Blob([xml], { type: 'text/xml' }), `finvoice-${invoice.invoiceNumber ?? invoice.id}.xml`);
      form.append('format', 'FINVOICE30');
      form.append('recipient_eia', recipient.eia);
      if (recipient.operator) form.append('recipient_operator', recipient.operator);
      form.append('disabled_routes[]', 'print');
      form.append('disabled_routes[]', 'email');
      const res = await safeFetch(`${base}/v1/invoices`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
      const text = await readText(res, ANSWER_MAX_BYTES);
      if (!res.ok) {
        logger.warn(`[finvoice] Maventa answered ${res.status} to the invoice`, { reason: forLog(text) });
        throw new FinanceError('OPERATOR_REJECTED', res.status >= 500 ? 502 : 422,
          `The e-invoice operator refused the invoice (HTTP ${res.status}). The node operator can see the reason in the node log.`);
      }
      const messageId = jsonObject(text, 'the invoice')?.id;
      if (typeof messageId !== 'string' || !messageId) {
        logger.warn('[finvoice] Maventa took the invoice without an id', { answer: forLog(text) });
        throw new FinanceError('OPERATOR_PROTOCOL', 502,
          'The e-invoice operator accepted the invoice but did not say how to follow it. The node operator can see its answer in the node log.');
      }
      return { messageId };
    },
    async status(messageId: string): Promise<InvoiceDeliveryStatus> {
      const token = await accessToken(base, account);
      const res = await safeFetch(`${base}/v1/invoices/${encodeURIComponent(messageId)}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        logger.warn(`[finvoice] Maventa answered ${res.status} to the status read`, { reason: forLog(await readText(res, ANSWER_MAX_BYTES)) });
        return 'pending';
      }
      // An answer that is not JSON, or names no known status, means the status is not known yet:
      // 'pending' is the honest reading, and the next read asks again.
      const status = jsonObject(await readText(res, ANSWER_MAX_BYTES), 'the status read')?.status;
      if (status === 'DELIVERED') return 'delivered';
      if (status === 'FAILED') return 'rejected';
      return 'pending';
    },
  };
}
