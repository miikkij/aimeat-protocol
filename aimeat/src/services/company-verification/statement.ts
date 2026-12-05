/**
 * @file src/services/company-verification/statement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The company statement: what this node checked about a company, signed by the node
 *   (services/attestation.ts createNodeAttestation, kind `company-statement`) and verifiable by
 *   anyone who holds its id at GET /v1/attestations/:id. The company's owner asks for it and hands
 *   the address to a counterparty.
 *
 *   WHAT IT SAYS. The company's name and identifiers, and for each identifier a register confirmed:
 *   the register, the day and what the register has (name, status). An identifier no register
 *   confirmed is not in it, and a company with no confirmed identifier gets no statement
 *   (409 NOTHING_VERIFIED). The signatories are in it only when the owner asks (`include_signatories`):
 *   the record is public to whoever holds its id and cannot be taken back, and the signatories are
 *   people. By default it says how many there are and how the company signs.
 *
 *   A STATEMENT IS NOT ACCESS. It tells a counterparty a fact as it stood on the day it was issued.
 *   It opens nothing on this node, and it does not follow later changes: a new check is a new
 *   statement.
 * @structure COMPANY_STATEMENT_KIND · issueCompanyStatement
 * @usage const s = await issueCompanyStatement(deps, ownerGhii, companyId, { includeSignatories: false });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import type { CompanyVerification } from '../../models/company-verification-schemas.js';
import { CompanyError, requireOwnCompany } from '../company/company-service.js';
import { createNodeAttestation } from '../attestation.js';
import { readFields, withCompanyLock, type VerificationDeps } from './checks.js';
import { currentChecks, signingRule, type CheckWire } from './view.js';

/** The attestation kind of a company statement. */
export const COMPANY_STATEMENT_KIND = 'company-statement';

const SOURCE_NAME: Record<string, string> = {
  ytj: 'YTJ open data interface of the Finnish Patent and Registration Office',
  vies: 'VIES, the VAT information exchange system of the European Commission',
};

function statedCheck(identifier: 'business_id' | 'vat_id', c: CheckWire | null): Record<string, unknown> | null {
  if (!c || c.state !== 'verified') return null;
  return {
    identifier, value: c.value, source: c.source, source_name: SOURCE_NAME[c.source], checked_at: c.checked_at,
    registered_name: c.registered_name, name_matches: c.name_matches,
    ...(c.register_status ? { register_status: c.register_status } : {}),
    ...(c.trade_register ? { trade_register: c.trade_register } : {}),
    ...(c.company_form ? { company_form: c.company_form } : {}),
    ...(c.situations.length ? { situations: c.situations } : {}),
  };
}

/** Issue one statement about the company's confirmed identifiers and keep its id on the company. */
export async function issueCompanyStatement(
  deps: VerificationDeps, ownerGhii: string, companyId: string, opts: { includeSignatories?: boolean } = {},
): Promise<{ id: string; verify_url: string; payload_hash: string; issued_at: string; payload: unknown }> {
  const company = await requireOwnCompany(deps.storage, ownerGhii, companyId);
  const fields = await readFields(deps.storage, companyId);
  const checks = currentChecks(company, fields.verification);
  const stated = [statedCheck('business_id', checks.business_id), statedCheck('vat_id', checks.vat_id)].filter(Boolean);
  if (!stated.length) {
    throw new CompanyError('NOTHING_VERIFIED', 409, 'No register has confirmed this company\'s business id or VAT number yet, so there is nothing to state. Check the company against the registers first.');
  }
  const list = fields.signatories?.list ?? [];
  const issuedAt = new Date().toISOString();
  const payload = {
    type: 'aimeat.company-statement/v1', node: deps.config.nodeId, issued_at: issuedAt,
    company: { name: company.name, business_id: company.businessId, vat_id: company.vatId, country: company.country },
    checks: stated,
    signing: { confirmed_signatories: list.length, ...signingRule(list) },
    ...(opts.includeSignatories && list.length ? {
      signatories: list.map(s => ({ name: s.name, role: s.role, rule: s.rule, extract_date: s.source.extractDate, confirmed_at: s.confirmedAt })),
    } : {}),
    note: 'This statement says what the node checked on the days it names. It gives no access to anything and does not follow later changes.',
  };
  const att = await createNodeAttestation(deps.storage, deps.config, { kind: COMPANY_STATEMENT_KIND, payload, reference: company.id });
  await withCompanyLock(companyId, async () => {
    const cur: CompanyVerification = (await readFields(deps.storage, companyId)).verification ?? {};
    const statements = [{ id: att.id, issuedAt, payloadHash: att.payloadHash }, ...(cur.statements ?? [])].slice(0, 10);
    await deps.storage.setCompanyVerification(companyId, { verification: { ...cur, statements } });
  });
  return { id: att.id, verify_url: `${deps.config.baseUrl}/v1/attestations/${att.id}`, payload_hash: att.payloadHash, issued_at: issuedAt, payload };
}
