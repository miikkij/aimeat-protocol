/**
 * @file src/services/company-verification/statement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The company statement: what this node checked about a company, signed by the node
 *   (services/attestation/attestation.ts createNodeAttestation, kind `company-statement`) and verifiable by
 *   anyone who holds its id at GET /v1/attestations/:id. The company's owner asks for it and hands
 *   the address to a counterparty.
 *
 *   WHAT IT SAYS. The company's name and identifiers, and for each identifier a register confirmed:
 *   the register, the day and what the register has (name, status). An identifier no register
 *   confirmed is not in it, and a company with no confirmed identifier gets no statement
 *   (409 NOTHING_VERIFIED). By default it says how many signatories there are and how the company
 *   signs. With `include_signatories` the signed record also holds a salted digest of each
 *   signatory, and the names with their salts are kept on the company and shown beside the record
 *   (companyStatementDisclosure): the record is public and cannot be taken back, and the signatories
 *   are people, so their names go when the company is deleted while the statement keeps verifying.
 *
 *   A STATEMENT IS NOT ACCESS. It tells a counterparty a fact as it stood on the day it was issued.
 *   It opens nothing on this node, and it does not follow later changes: a new check is a new
 *   statement.
 * @structure COMPANY_STATEMENT_KIND · checkCompanyStatement · issueCompanyStatement · companyStatementDisclosure
 * @usage const s = await issueCompanyStatement(deps, ownerGhii, companyId, { includeSignatories: false });
 * @version-history
 *   v1.3.0 — 2026-12-26 — checkCompanyStatement(): the refusal of a statement, asked before a call stores anything.
 *   v1.3.0 — 2026-12-27 — While the owner's account is closed, the names are not disclosed (consumer
 *     accounts phase 5).
 *   v1.2.0 — 2026-12-26 — A statement says that the account behind the company is not checked, and the names
 *     are no longer disclosed after the owner's account is erased (security review portion 79).
 *   v1.1.0 — 2026-12-06 — The signatories' names are disclosed beside the signed record, not inside it:
 *     the record holds salted digests, so the names go with the company and the statement still verifies.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import type { CompanyVerification, DisclosedSignatory } from '../../models/company-verification-schemas.js';
import { isErasedPartyPseudonym } from '../../storage/erased-party.js';
import { CompanyError, requireOwnCompany } from '../company-record/own-company.js';
import { createNodeAttestation, canonicalJson } from '../attestation/attestation.js';
import { ownerWithheld } from '../../storage/withheld.js';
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

/** What a statement about `company` says of its identifiers. Refused while no register confirmed either. */
async function statedOf(deps: VerificationDeps, company: CompanyRecord) {
  const fields = await readFields(deps.storage, company.id);
  const checks = currentChecks(company, fields.verification);
  const stated = [statedCheck('business_id', checks.business_id), statedCheck('vat_id', checks.vat_id)].filter(Boolean);
  if (!stated.length) {
    throw new CompanyError('NOTHING_VERIFIED', 409, 'No register has confirmed this company\'s business id or VAT number yet, so there is nothing to state. Check the company against the registers first.');
  }
  return { fields, stated };
}

/** The statement's one refusal, asked with nothing issued, of the company as the same call leaves it. */
export async function checkCompanyStatement(deps: VerificationDeps, company: CompanyRecord): Promise<void> {
  await statedOf(deps, company);
}

/** Issue one statement about the company's confirmed identifiers and keep its id on the company. */
export async function issueCompanyStatement(
  deps: VerificationDeps, ownerGhii: string, companyId: string, opts: { includeSignatories?: boolean } = {},
): Promise<{ id: string; verify_url: string; payload_hash: string; issued_at: string; payload: unknown }> {
  const company = await requireOwnCompany(deps.storage, ownerGhii, companyId);
  const { fields, stated } = await statedOf(deps, company);
  const list = fields.signatories?.list ?? [];
  const issuedAt = new Date().toISOString();
  const disclosed: DisclosedSignatory[] = opts.includeSignatories ? list.map(s => ({
    name: s.name, role: s.role, rule: s.rule, extract_date: s.source.extractDate, confirmed_at: s.confirmedAt,
    salt: randomBytes(16).toString('hex'),
  })) : [];
  const payload = {
    type: 'aimeat.company-statement/v1', node: deps.config.nodeId, issued_at: issuedAt,
    company: { name: company.name, business_id: company.businessId, vat_id: company.vatId, country: company.country },
    checks: stated,
    signing: { confirmed_signatories: list.length, ...signingRule(list) },
    // Anybody can write any company's identifiers on a company of their own, and the registers confirm them.
    account_checked: false,
    account_note: 'The account holder entered the company\'s details and named its signatories. This node has not checked that the account belongs to the company.',
    // The names are people's, so the signed record holds a salted digest of each entry; the entries
    // themselves are disclosed beside it while the company exists (companyStatementDisclosure).
    ...(disclosed.length ? { signatories_disclosure: { method: DISCLOSURE_METHOD, digests: disclosed.map(signatoryDigest) } } : {}),
    note: 'This statement says what the node checked on the days it names. It gives no access to anything and does not follow later changes.',
  };
  const att = await createNodeAttestation(deps.storage, deps.config, { kind: COMPANY_STATEMENT_KIND, payload, reference: company.id });
  await withCompanyLock(companyId, async () => {
    const cur: CompanyVerification = (await readFields(deps.storage, companyId)).verification ?? {};
    const statements = [{ id: att.id, issuedAt, payloadHash: att.payloadHash }, ...(cur.statements ?? [])].slice(0, 10);
    const disclosures = disclosed.length ? { ...(cur.disclosures ?? {}), [att.id]: disclosed } : cur.disclosures;
    await deps.storage.setCompanyVerification(companyId, { verification: { ...cur, statements, ...(disclosures ? { disclosures } : {}) } });
  });
  return {
    id: att.id, verify_url: `${deps.config.baseUrl}/v1/attestations/${att.id}`, payload_hash: att.payloadHash, issued_at: issuedAt,
    payload: disclosed.length ? { ...payload, signatories: disclosed.map(publicEntry) } : payload,
  };
}

/** How a disclosed entry's digest is made: what a reader recomputes to see the name is the one signed. */
const DISCLOSURE_METHOD = 'sha256 hex of salt + "\\n" + canonical JSON of {name, role, rule, extract_date, confirmed_at}';

const publicEntry = (d: DisclosedSignatory) => ({ name: d.name, role: d.role, rule: d.rule, extract_date: d.extract_date, confirmed_at: d.confirmed_at });

function signatoryDigest(d: DisclosedSignatory): string {
  return createHash('sha256').update(`${d.salt}\n${canonicalJson(publicEntry(d))}`).digest('hex');
}

/**
 * What a company statement discloses beside its signed record, for the public read of
 * GET /v1/attestations/:id. While the company exists: its signatories with their salts, each one
 * matching a digest the statement signed. After the company is deleted the entries are gone with it,
 * and the answer says how many signatories were checked and that their names are no longer shown;
 * the signed record itself does not change and still verifies.
 */
export async function companyStatementDisclosure(storage: Storage, att: { id: string; kind?: string; reference?: string; payload: unknown }): Promise<Record<string, unknown> | null> {
  if (att.kind !== COMPANY_STATEMENT_KIND) return null;
  const payload = (att.payload ?? {}) as { signing?: { confirmed_signatories?: number }; signatories_disclosure?: { digests?: string[] } };
  const digests = payload.signatories_disclosure?.digests ?? [];
  if (!digests.length) return null;
  // The row an account erasure keeps for the bookkeeping counts as a deleted company here, and so does the
  // company of a closed account while the account is closed.
  const company = att.reference ? await storage.getCompany(att.reference) : null;
  const fields = company && !isErasedPartyPseudonym(company.ownerGhii) && !ownerWithheld(company.ownerGhii) ? await storage.getCompanyVerification(company.id) : null;
  const entries = (fields?.verification?.disclosures?.[att.id] ?? []).filter(d => digests.includes(signatoryDigest(d)));
  if (entries.length) return { signatories: entries.map(d => ({ ...publicEntry(d), salt: d.salt })), method: DISCLOSURE_METHOD };
  return {
    signatories: null,
    checked: payload.signing?.confirmed_signatories ?? digests.length,
    note: `The node checked ${payload.signing?.confirmed_signatories ?? digests.length} signatories of this company. The company has since been removed from this node, so their names are no longer shown; the statement itself is unchanged and still verifies.`,
  };
}
