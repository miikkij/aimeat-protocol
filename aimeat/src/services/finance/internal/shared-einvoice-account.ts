/**
 * @file src/services/finance/internal/shared-einvoice-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose invoices the server's own e-invoice account carries. The operator's setting
 *   commerce.finvoice_shared_account_confirmed_only (AIMEAT_FINVOICE_SHARED_ACCOUNT_CONFIRMED_ONLY), off at
 *   first, limits it to companies that are confirmed. Without the setting any seller block goes out through it.
 *
 *   THE SELLER IS CONFIRMED when one of the sender's companies that fits the invoice has an identifier a
 *   public register knows (company-verification/checks.ts: YTJ for the Finnish business id, VIES for a VAT
 *   number), the register has the name that is on the invoice, and every identifier on the invoice that a
 *   register can check is that company's checked one. A check of an earlier value or name does not count.
 *
 *   THE SENDER IS A CONFIRMED SIGNATORY when the account the invoice is sent for is on that company's
 *   confirmed list (company-verification/signatories.ts), alone or together with another person. An agent
 *   sends in the name of its owner, so the owner is asked.
 *
 *   WHAT IT DOES NOT PROVE. The list of signatories is confirmed by the account that keeps the company,
 *   from the extract that account added. The server does not check that extract with the register.
 *
 *   A company with an e-invoice account of its own never comes here (finvoice-operator.ts), and the answer
 *   to an earlier delivery is read whatever the setting is.
 * @structure sharedAccountBlocker
 * @usage const refusal = await sharedAccountBlocker(config, storage, ownerGhii, invoice, companyIds);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { CompanyRecord } from '../../../models/company-schemas.js';
import type { InvoiceParty } from '../../../models/finance-schemas.js';
import type { CompanyCheck } from '../../../models/company-verification-schemas.js';
import { euVatNumber, finnishBusinessId } from '../../../utils/business-id.js';
import { ownAccountPossible } from '../../company/company-einvoice-account.js';
import { namesMatch, readFields } from '../../company-verification/checks.js';
import { FinanceError } from '../errors.js';

/** The check when the register knows the company's identifier as it is now. */
const known = (check: CompanyCheck | undefined, value: string | null): CompanyCheck | null =>
  (check?.state === 'verified' && !!value && check.value === value.trim() ? check : null);

/** Whether the register has this name for the identifier: its own name, or the one the check compared and found there. */
const hasName = (check: CompanyCheck, name: string): boolean =>
  namesMatch(name, [check.registeredName, check.nameMatches ? check.checkedName : null].filter((n): n is string => !!n)) === true;

/** Whether the registers confirm the seller block of the invoice as this company. */
function confirmedAs(company: CompanyRecord, checks: { businessId?: CompanyCheck; vatId?: CompanyCheck } | null, seller: InvoiceParty): boolean {
  const ytj = known(checks?.businessId, company.businessId);
  const vies = known(checks?.vatId, company.vatId);
  if (![ytj, vies].some((check) => check && hasName(check, seller.name))) return false;
  const ownId = ytj ? finnishBusinessId(company.businessId) : null;
  const ownVat = vies ? euVatNumber(company.vatId)?.value ?? null : null;
  const finnishVat = ownId ? `FI${ownId.replace('-', '')}` : null;
  const namedId = finnishBusinessId(seller.businessId);
  // A Finnish business id is checked with YTJ, or by the Finnish VAT number that is made of it.
  if (namedId && namedId !== ownId && ownVat !== `FI${namedId.replace('-', '')}`) return false;
  if (!seller.vatId) return true;
  const namedVat = euVatNumber(seller.vatId)?.value;
  return !!namedVat && (namedVat === ownVat || namedVat === finnishVat);
}

/**
 * Why the server's own account does not carry this invoice, or null when it does. `companyIds` are the
 * owner's companies the invoice may have been made as (finvoice-operator.ts sellerCompaniesOf).
 */
export async function sharedAccountBlocker(
  config: AimeatConfig, storage: Storage, ownerGhii: string, invoice: { seller: InvoiceParty }, companyIds: string[],
): Promise<FinanceError | null> {
  if (!config.finvoiceSharedAccountConfirmedOnly) return null;
  let confirmed: CompanyRecord | null = null;
  for (const id of companyIds) {
    const company = await storage.getCompany(id);
    if (!company || company.ownerGhii !== ownerGhii) continue;
    const { verification, signatories } = await readFields(storage, id);
    if (!confirmedAs(company, verification, invoice.seller)) continue;
    if (signatories?.list.some((s) => s.account === ownerGhii)) return null;
    confirmed ??= company;
  }
  const page = `${config.baseUrl}/v1/profile?tab=companies`;
  const otherWays = `You can also send the invoice by email${ownAccountPossible(config) ? ', or give the company an e-invoice account of its own on that page' : ''}.`;
  if (confirmed) {
    return new FinanceError('EINVOICE_SENDER_NOT_SIGNATORY', 403,
      `This server sends an e-invoice from its own e-invoice account only for a confirmed signatory of the seller, and you are not on ${confirmed.name}'s confirmed list. `
      + `On the Companies page (${page}) add the trade register extract, confirm the signatories and link your account to your own name. ${otherWays}`);
  }
  return new FinanceError('EINVOICE_SELLER_NOT_CONFIRMED', 403,
    `This server sends an e-invoice from its own e-invoice account only when a public register confirms the seller, and ${invoice.seller.name} is not confirmed with the name and the ids that are on this invoice. `
    + (config.companyRegistryLookup
      ? `On the Companies page (${page}) check the company's business id and VAT number, and use the name the register has. `
      : `The register checks are off on this server, so ask the person who runs it to switch them on (setting companies.registry_lookup), and then check the company on the Companies page (${page}). `)
    + otherWays);
}
