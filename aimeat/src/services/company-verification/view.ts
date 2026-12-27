/**
 * @file src/services/company-verification/view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a company's checks and signatories look like to a reader, built from the stored
 *   record and the company as it is now. Three readers:
 *
 *   - THE OWNER (verificationWire): everything, on GET /v1/companies/:id/verification, on a company
 *     in GET /v1/companies and in aimeat_company_list.
 *   - A CUSTOMER CARD (cardView): an obliged organism's customer card names a company by its business
 *     id; the card shows whether a company registered on this server with that id has it checked,
 *     and who its confirmed signatories are (name, role, rule). Never the extract, an account or who
 *     confirmed.
 *   - THE STATEMENT (services/company-verification/statement.ts) reads currentChecks().
 *
 *   A CHECK COUNTS ONLY FOR THE VALUE IT CHECKED. When the company's business id or VAT number was
 *   changed after a check, that check is not shown as the identifier's state: the identifier reads
 *   "not checked" until it is checked again. The same for the name: name_matches is the register's name
 *   compared with the name the company has now (register-name.ts nameMatchesNow).
 * @structure CheckWire · currentChecks · verificationWire · signingRule · cardView
 * @usage res.json(success(nodeId, { verification: await verificationWire(deps, company) }));
 * @version-history
 *   v1.4.0 — 2026-12-27 — cardView leaves out the company of a closed account (consumer accounts phase 5).
 *   v1.3.0 — 2026-12-26 — name_matches is about the company's present name; cardView finds a business id in
 *     each of its valid forms and leaves out the kept row of an erased account (security review portion 79).
 *   v1.2.0 — 2026-12-24 — cardView names the signatories only when the register confirms the company and its
 *     owner has not switched it off; the owner's view says who can see them (signatories.visibility).
 *   v1.1.0 — 2026-12-23 — cardView: with several companies for one business id it names none of their
 *     signatories and says how many there are; with one it says that the account behind it is not checked
 *     (coherence review of portion 44, C1).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import type {
  CompanyCheck, CompanyCheckSource, CompanySignatories, CompanySignatory, CompanyVerification,
} from '../../models/company-verification-schemas.js';
import { isErasedPartyPseudonym } from '../../storage/erased-party.js';
import { businessIdForms } from '../../utils/business-id.js';
import { readFields } from './checks.js';
import { nameMatchesNow } from './internal/register-name.js';
import { lookupWire, signatoriesShown, signatoryLookup } from './signatory-lookup.js';
import { localAccountName } from '../../utils/gaii.js';
import { ownerWithheld } from '../../storage/withheld.js';

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'baseUrl' | 'companyRegistryLookup'> };

export interface CheckWire {
  value: string;
  source: CompanyCheckSource;
  state: CompanyCheck['state'];
  reason: string | null;
  checked_at: string | null;
  attempted_at: string | null;
  /** The last try got no answer, and what is shown is an earlier answer. */
  last_try_unanswered: boolean;
  registered_name: string | null;
  name_matches: boolean | null;
  register_status: string | null;
  trade_register: string | null;
  company_form: string | null;
  situations: string[];
  registered_address: string | null;
}

function checkWire(source: CompanyCheckSource, name: string, value: string | null, stored: CompanyCheck | undefined): CheckWire | null {
  const v = value?.trim();
  if (!v) return null;
  const c = stored && stored.value === v ? stored : undefined;
  return {
    value: v, source, state: c?.state ?? 'not_checked', reason: c?.reason ?? (c ? null : 'never'),
    checked_at: c?.checkedAt ?? null, attempted_at: c?.attemptedAt ?? null,
    last_try_unanswered: !!c && !!c.checkedAt && c.attemptedAt > c.checkedAt,
    registered_name: c?.registeredName ?? null, name_matches: c ? nameMatchesNow(c, name) : null,
    register_status: c?.registerStatus ?? null, trade_register: c?.tradeRegister ?? null,
    company_form: c?.companyForm ?? null, situations: c?.situations ?? [],
    registered_address: c?.registeredAddress ?? null,
  };
}

/** The two checks as they count now: each for the company's current identifier, or null when it has none. */
export function currentChecks(company: CompanyRecord, v: CompanyVerification | null): { business_id: CheckWire | null; vat_id: CheckWire | null } {
  return {
    business_id: checkWire('ytj', company.name, company.businessId, v?.businessId),
    vat_id: checkWire('vies', company.name, company.vatId, v?.vatId),
  };
}

/** How the confirmed list lets the company sign: by one person, by two together, or not at all yet. */
export function signingRule(list: readonly Pick<CompanySignatory, 'rule'>[]): { alone: number; together: number; can_sign: boolean } {
  const alone = list.filter(s => s.rule === 'alone').length;
  const together = list.filter(s => s.rule === 'together').length;
  return { alone, together, can_sign: alone > 0 || together >= 2 };
}

function signatoriesWire(s: CompanySignatories | null): Record<string, unknown> {
  const list = s?.list ?? [];
  const p = s?.proposal ?? null;
  return {
    list: list.map(x => ({
      id: x.id, name: x.name, role: x.role, rule: x.rule, account: x.account,
      // The account's name as a person types it on this server, for the page.
      account_name: x.account ? localAccountName(x.account) : null,
      source: { kind: x.source.kind, storage_key: x.source.storageKey, sha256: x.source.sha256, extract_date: x.source.extractDate },
      proposed_by: x.proposedBy, confirmed_by: x.confirmedBy, confirmed_at: x.confirmedAt,
    })),
    rule: signingRule(list),
    proposal: p ? {
      id: p.id, storage_key: p.storageKey, sha256: p.sha256, uploaded_at: p.uploadedAt, extract_date: p.extractDate,
      business_id_on_extract: p.businessIdOnExtract, business_id_matches: p.businessIdMatches,
      rule_text: p.ruleText, read_by: p.readBy, note: p.note, entries: p.entries,
    } : null,
  };
}

/** The owner's view of one company's checks, signatories and statements. */
export async function verificationWire(deps: Deps, company: CompanyRecord): Promise<Record<string, unknown>> {
  const [f, lookup] = await Promise.all([readFields(deps.storage, company.id), signatoryLookup(deps.storage, company)]);
  return {
    lookup_enabled: deps.config.companyRegistryLookup,
    ...currentChecks(company, f.verification),
    signatories: { ...signatoriesWire(f.signatories), visibility: lookupWire(company, f, lookup) },
    statements: (f.verification?.statements ?? []).map(s => ({
      id: s.id, issued_at: s.issuedAt, payload_hash: s.payloadHash, verify_url: `${deps.config.baseUrl}/v1/attestations/${s.id}`,
    })),
  };
}

/**
 * The active companies here with this business id, whichever valid form each one wrote it in. The row
 * an account erasure keeps for the bookkeeping is nobody's company, so it is not one of them; nor is the
 * company of a closed account while the account is closed.
 */
async function companiesWithBusinessId(storage: Storage, businessId: string): Promise<CompanyRecord[]> {
  const found = new Map<string, CompanyRecord>();
  for (const form of businessIdForms(businessId)) {
    for (const c of await storage.listCompanies({ businessId: form, status: 'active', limit: 1000 })) {
      if (!isErasedPartyPseudonym(c.ownerGhii) && !ownerWithheld(c.ownerGhii)) found.set(c.id, c);
    }
  }
  return [...found.values()];
}

/**
 * What a customer card shows about the company it names by business id: the checks of the active
 * company on this server with that business id, and its confirmed signatories. `found` false when no
 * company here has the id.
 *
 * ANYBODY CAN WRITE ANY BUSINESS ID on a company of their own, and a real id checks out in the register
 * whoever wrote it. So the answer says that the account that keeps the company confirmed the list and
 * that this server has not checked that account (`account_checked` false), and with more than one company
 * for the id it gives their number and nobody's checks or signatories (coherence review of portion 44, C1).
 *
 * The signatories are named only when the trade register confirms the company and its owner has not switched
 * it off (signatory-lookup.ts; Jouni, 2026-12-24). Both cases answer the same empty list, and nothing here
 * says which it is. This read writes, counts and logs nothing: the owner must not learn that somebody looked
 * the company up, because that could tell a customer of a suspicion (AMLR art. 73).
 */
export async function cardView(deps: Pick<Deps, 'storage'>, businessId: string | null | undefined): Promise<Record<string, unknown> | null> {
  const id = businessId?.trim();
  if (!id) return null;
  const companies = await companiesWithBusinessId(deps.storage, id);
  const company = companies[0];
  if (!company) return { found: false, business_id: id };
  if (companies.length > 1) {
    return {
      found: true, companies: companies.length, account_checked: false,
      company_name: null, business_id: null, vat_id: null, signatories: [], rule: signingRule([]),
    };
  }
  const f = await readFields(deps.storage, company.id);
  const checks = currentChecks(company, f.verification);
  const brief = (c: CheckWire | null) => (c ? {
    value: c.value, source: c.source, state: c.state, checked_at: c.checked_at,
    registered_name: c.registered_name, name_matches: c.name_matches, register_status: c.register_status,
    trade_register: c.trade_register, situations: c.situations,
  } : null);
  const list = signatoriesShown(company, f, await signatoryLookup(deps.storage, company)) ? f.signatories?.list ?? [] : [];
  return {
    found: true, companies: 1, account_checked: false, company_name: company.name,
    business_id: brief(checks.business_id), vat_id: brief(checks.vat_id),
    signatories: list.map(s => ({ name: s.name, role: s.role, rule: s.rule, confirmed_at: s.confirmedAt, extract_date: s.source.extractDate })),
    rule: signingRule(list),
  };
}
