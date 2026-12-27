/**
 * @file src/services/company/company-einvoice-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's own account at the node's e-invoice operator: store it, read it back
 *   without the key, remove it, and open it at send time.
 *
 *   WHY A COMPANY HAS ONE. With Maventa an account belongs to one company (the token request names
 *   the company's UUID), so an e-invoice goes out from the company whose account signed in. A server
 *   with one account sends every company's invoices from that one company. A company that sets its
 *   own account id and key sends from itself; the software's vendor key stays the server's.
 *
 *   THE KEY, as the company's SMTP password (company-smtp.ts): stored as AES-256-GCM ciphertext,
 *   returned by no read, and refused when the server has no encryption key to protect it with.
 * @structure setCompanyEinvoiceAccount · getCompanyEinvoiceAccountPublic · deleteCompanyEinvoiceAccount ·
 *   openCompanyEinvoiceAccount · nodeAccountSet · ownAccountPossible
 * @usage const acct = await openCompanyEinvoiceAccount(config, storage, company.id);
 * @version-history
 *   v1.0.2 — 2026-12-26 — A save writes only while the owner's account stands (services/account/late-write.ts;
 *     security review portion 64, F-8bee8cd3ad).
 *   v1.0.1 — 2026-12-23 — A stored key that this node's key does not open is a CompanyError that says so
 *     (security review portion 43).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CompanyEinvoiceAccountPublic } from '../../models/company-einvoice-account-schemas.js';
import { encrypt, decrypt, getEncryptionKey } from '../encryption.js';
import { CompanyError, requireOwnCompany } from '../company-record/own-company.js';
import { accountsNow } from '../account/late-write.js';
import { logger } from '../../utils/logger.js';

/** Whether the server has an e-invoice account of its own that companies without one send through. */
export function nodeAccountSet(config: AimeatConfig): boolean {
  switch (config.finvoiceOperator) {
    case 'mock': return true;
    case 'rest': return !!config.finvoiceOperatorUrl && !!config.finvoiceOperatorApiKey;
    case 'maventa': return !!config.finvoiceMaventaCompanyId && !!config.finvoiceOperatorApiKey && !!config.finvoiceMaventaVendorKey;
    default: return false;
  }
}

/** Whether a company's own account works with the server's operator: Maventa, once the server has its vendor key. */
export function ownAccountPossible(config: AimeatConfig): boolean {
  return config.finvoiceOperator === 'maventa' && !!config.finvoiceMaventaVendorKey;
}

async function publicShape(config: AimeatConfig, storage: Storage, companyId: string): Promise<CompanyEinvoiceAccountPublic> {
  const row = await storage.getCompanyEinvoiceAccount(companyId);
  const own = !!row && ownAccountPossible(config);
  return {
    operator: config.finvoiceOperator || null,
    node_account: nodeAccountSet(config),
    own_account_possible: ownAccountPossible(config),
    account_id: row?.accountId ?? null,
    key_set: !!row,
    sends_from: own ? 'company' : nodeAccountSet(config) ? 'node' : 'none',
  };
}

/** Store (or replace) a company's own account. `key` absent keeps the stored key. */
export async function setCompanyEinvoiceAccount(
  config: AimeatConfig, storage: Storage, ownerGhii: string, companyId: string, input: { accountId?: unknown; key?: unknown },
): Promise<CompanyEinvoiceAccountPublic> {
  // An account erased before this line has no company any more, which the ownership check answers.
  const account = await accountsNow(storage, null, [ownerGhii]);
  await requireOwnCompany(storage, ownerGhii, companyId);
  const accountId = typeof input.accountId === 'string' ? input.accountId.trim() : '';
  if (!accountId || accountId.length > 80 || !/^[A-Za-z0-9._:-]+$/.test(accountId)) {
    throw new CompanyError('INVALID_EINVOICE_ACCOUNT', 400, 'account_id is the account id the e-invoice operator gave the company (for Maventa, the company UUID): letters, digits, dot, dash, colon, at most 80 characters.');
  }
  const existing = await storage.getCompanyEinvoiceAccount(companyId);
  let keyEnc = existing?.keyEnc ?? null;
  if (typeof input.key === 'string' && input.key !== '') {
    if (input.key.length > 500) throw new CompanyError('INVALID_EINVOICE_ACCOUNT', 400, 'key is at most 500 characters.');
    const dataKey = getEncryptionKey(config);
    if (!dataKey) {
      throw new CompanyError('NO_ENCRYPTION_KEY', 503, 'This server cannot store an account key: AIMEAT_ENCRYPTION_KEY is unset.');
    }
    keyEnc = encrypt(input.key, dataKey);
  }
  if (!keyEnc) throw new CompanyError('INVALID_EINVOICE_ACCOUNT', 400, 'key is required the first time: the API key of the company\'s account at the operator.');
  await account.write(() => storage.setCompanyEinvoiceAccount(companyId, { accountId, keyEnc }));
  return publicShape(config, storage, companyId);
}

/** The account as any read returns it: no key, only whether one is set, and which account the company sends from. */
export async function getCompanyEinvoiceAccountPublic(config: AimeatConfig, storage: Storage, ownerGhii: string, companyId: string): Promise<CompanyEinvoiceAccountPublic> {
  await requireOwnCompany(storage, ownerGhii, companyId);
  return publicShape(config, storage, companyId);
}

export async function deleteCompanyEinvoiceAccount(config: AimeatConfig, storage: Storage, ownerGhii: string, companyId: string): Promise<CompanyEinvoiceAccountPublic> {
  await requireOwnCompany(storage, ownerGhii, companyId);
  await storage.setCompanyEinvoiceAccount(companyId, null);
  return publicShape(config, storage, companyId);
}

/** The account with its key in the clear, for the send. Null when the company has none. The caller has decided the company. */
export async function openCompanyEinvoiceAccount(config: AimeatConfig, storage: Storage, companyId: string): Promise<{ accountId: string; key: string } | null> {
  const row = await storage.getCompanyEinvoiceAccount(companyId);
  if (!row) return null;
  const dataKey = getEncryptionKey(config);
  if (!dataKey) throw new CompanyError('NO_ENCRYPTION_KEY', 503, 'The stored account key cannot be read: AIMEAT_ENCRYPTION_KEY is unset.');
  try {
    return { accountId: row.accountId, key: decrypt(row.keyEnc, dataKey) };
  } catch (e) {
    logger.warn(`[company-einvoice] the stored account key of company ${companyId} does not open with this node's key: ${(e as Error).message}`);
    throw new CompanyError('EINVOICE_KEY_UNREADABLE', 409,
      'The company\'s stored e-invoice account key cannot be opened, because the server\'s encryption key has changed, so no e-invoice goes out from that account. Enter the key again in the company\'s e-invoice settings.');
  }
}
