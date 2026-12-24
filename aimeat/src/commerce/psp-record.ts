/**
 * @file src/commerce/psp-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seller's payment-settings record (`commerce.psp`): read it, write it whole, and
 *   set the one invoice choice a seller makes for items delivered at once.
 *
 *   The record holds the Stripe credentials, the x402 payout address and the invoice choice side by
 *   side, so every write MERGES: one rail's settings never delete the other's. readPsp and writePsp
 *   moved here unchanged from routes/commerce.ts so that the REST route and the MCP tool
 *   aimeat_commerce_invoice_set write the invoice choice through one function.
 * @structure PspRecord · readPsp(storage, ownerGhii) · PspStatus · readPspStatus(storage, ownerGhii) ·
 *   changePsp(storage, ownerGhii, change, encKey) · writePsp(storage, ownerGhii, next, encKey) ·
 *   setInvoiceAcceptImmediate(storage, config, ownerGhii, accept)
 * @usage import { readPsp, readPspStatus, writePsp, setInvoiceAcceptImmediate } from '../commerce/psp-record.js';
 * @version-history
 *   2026-12-22 — changePsp: every setting is a change of the record as stored, written on its version, so
 *     two settings saved at the same moment both stay; readPspStatus says whether a webhook secret is
 *     stored (security review portion 34, F-3ff974ab6d).
 *   2026-12-16 — readPspStatus: the card rail's `configured`, provider and key hint and the invoice choice,
 *     which GET /v1/commerce/payout and aimeat_commerce_psp_status both read; the tool read the record
 *     itself and repeated the rule (portion 17 coherence remark 20).
 *   v1.0.0 — 2026-10-16 — Initial: readPsp and writePsp moved from routes/commerce.ts;
 *     setInvoiceAcceptImmediate for PUT /v1/commerce/payout/invoice and aimeat_commerce_invoice_set.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { sealPspRecord, pspSecretHint, PSP_RECORD_KEY } from './psp-secrets.js';
import { getEncryptionKey } from '../services/encryption.js';
import { updateRecord } from '../services/record-cas.js';

export type PspRecord = { provider?: string; secretKey?: unknown; webhookSecret?: unknown; payTo?: string; address?: string; x402?: { address?: string; payTo?: string }; invoiceImmediate?: boolean };

/** Read the seller's payment settings record (private, owner-scoped). */
export async function readPsp(storage: Storage, ownerGhii: string): Promise<PspRecord> {
  const rec = await storage.getMemory(ownerGhii, PSP_RECORD_KEY);
  return (rec?.value as PspRecord | undefined) ?? {};
}

/** The card rail and the invoice choice as both surfaces report them; never the secret. */
export interface PspStatus {
  /** The whole record, for the surface that reports the other rails too (GET /v1/commerce/payout). */
  psp: PspRecord;
  /** Card CREDENTIALS are set: a record that holds only the stablecoin address is not configured. */
  configured: boolean;
  provider: string | null;
  keyHint: string | null;
  /** The signing secret of the seller's Stripe webhook is stored, so refunds made in Stripe reach the books. */
  webhookConfigured: boolean;
  invoiceAcceptImmediate: boolean;
  updatedAt: string | null;
}

/**
 * The seller's payment settings, read once for GET /v1/commerce/payout and aimeat_commerce_psp_status:
 * `configured` is the one rule, set card credentials, which both had written out (portion 17 coherence
 * remark 20).
 */
export async function readPspStatus(storage: Storage, ownerGhii: string): Promise<PspStatus> {
  const rec = await storage.getMemory(ownerGhii, PSP_RECORD_KEY);
  const psp = (rec?.value as PspRecord | undefined) ?? {};
  return {
    psp,
    configured: !!psp.secretKey,
    provider: psp.provider ?? null,
    keyHint: pspSecretHint(psp.secretKey),
    webhookConfigured: !!psp.webhookSecret,
    invoiceAcceptImmediate: psp.invoiceImmediate === true,
    updatedAt: rec?.updatedAt ?? null,
  };
}

/**
 * Change the seller's payment settings record. `change` gets the record AS STORED and answers the whole
 * next one: it runs again when another write came between, so a payout address saved at the same moment as
 * a card key keeps both. Answers what is stored.
 */
export async function changePsp(storage: Storage, ownerGhii: string, change: (cur: PspRecord) => PspRecord, encKey: Buffer | null): Promise<PspRecord> {
  return updateRecord(storage, ownerGhii, PSP_RECORD_KEY, (v) => (v ?? {}) as PspRecord, (cur) => {
    const next = change(cur);
    // Every write seals the secrets it carries, including a plain one read back from a record that
    // predates encryption: a record this door touched never leaves it holding a secret in the clear.
    // A node with no encryption key cannot seal; the door that SETS a secret refuses on such a node,
    // so the only plain value that can pass here is one that was already stored.
    return encKey ? sealPspRecord(encKey, next as Record<string, unknown>).record as PspRecord : next;
  }, { tag: 'commerce', visibility: 'private' });
}

/** Write the whole record, whatever is stored: a setup that owns it. A setting goes through changePsp. */
export async function writePsp(storage: Storage, ownerGhii: string, next: PspRecord, encKey: Buffer | null): Promise<void> {
  await changePsp(storage, ownerGhii, () => next, encKey);
}

/**
 * Whether this seller gives invoice credit for what is delivered as soon as a checkout completes (a
 * tool call, a package grant, a pay token, a pacing pack). Off by default: the invoice rail captures
 * nothing, and such a line cannot be withheld afterwards (QA audit S8-03). Merges into the record, so
 * the other rails' settings survive. Answers the value now stored.
 */
export async function setInvoiceAcceptImmediate(storage: Storage, config: AimeatConfig, ownerGhii: string, accept: boolean): Promise<boolean> {
  await changePsp(storage, ownerGhii, (cur) => ({ ...cur, invoiceImmediate: accept }), getEncryptionKey(config));
  return accept;
}
