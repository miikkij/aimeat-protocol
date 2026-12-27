/**
 * @file src/services/company-verification/checks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The register checks of a company and the record they are kept in (NextGen 2026-12
 *   #17). REST (routes/company-verification.ts) and MCP (mcp/companies.ts) both call verifyCompany;
 *   nothing about who may ask is decided outside requireOwnCompany.
 *
 *   WHAT A CHECK STORES: the value sent, the source, the state and the day
 *   (models/company-verification-schemas.ts). A register that does not answer is not an error for the
 *   person: the check reads "not checked" with the reason, and an earlier answer about the same value
 *   stays with its own day.
 *
 *   ONLY THE COMPANY'S OWNER. requireOwnCompany answers an absent company and another owner's
 *   company the same way (404), as every other company route does.
 *
 *   THE LIMIT. One owner starts at most rate_limits.company_register checks (10 by default; the
 *   operator sets it, config/usage-limits.ts) in ten minutes, counted here so the REST route and the
 *   MCP tool share it. The registers are public services with limits of their own.
 * @structure readFields · confirmedSignatories · withCompanyLock · mustHaveIdToCheck · verifyCompany · namesMatch
 * @usage const view = await verifyCompany({ storage, config }, ownerGhii, companyId);
 * @version-history
 *   v1.2.1 — 2026-12-26 — mustHaveIdToCheck(): the refusal of a company with nothing to check, for a call that
 *     asks before it stores anything (security review portion 78).
 *   v1.2.0 — 2026-12-24 — A check that confirms the company tells the owner once that the confirmed
 *     signatories are shown by the business id (signatory-lookup.ts). namesMatch moved to register-name.ts.
 *   v1.1.1 — 2026-12-24 — A check keeps the name it compared, so a later rename is seen
 *     (finance/internal/shared-einvoice-account.ts).
 *   v1.1.0 — 2026-12-10 — The number of checks is a setting (rate_limits.company_register), read on every check.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import type {
  CompanyCheck, CompanyCheckReason, CompanyCheckSource, CompanySignatory, CompanyVerification, CompanyVerificationFields,
} from '../../models/company-verification-schemas.js';
import { CompanyError, requireOwnCompany } from '../company-record/own-company.js';
import { finnishBusinessId, euVatNumber } from '../../utils/business-id.js';
import { lookupBusinessId, lookupVatNumber, type RegisterAnswer } from './internal/registers.js';
import { usageLimitOf } from '../../config/usage-limits.js';
import { namesMatch } from './internal/register-name.js';
import { tellSignatoriesShown } from './signatory-lookup.js';

export { namesMatch } from './internal/register-name.js';

export interface VerificationDeps { storage: Storage; config: AimeatConfig }

// process-local: each process counts its own register checks; with two processes an owner gets up to twice the count in a window.
const started = new Map<string, number[]>();

/** Count one check for this owner, or refuse it when the window is full. */
function countLookup(config: AimeatConfig, ownerGhii: string): void {
  const { windowMs, max } = usageLimitOf(config, 'companyRegister');
  const now = Date.now();
  const recent = (started.get(ownerGhii) ?? []).filter(t => now - t < windowMs);
  if (recent.length >= max) {
    const wait = Math.ceil((windowMs - (now - (recent[0] as number))) / 60_000);
    throw new CompanyError('RATE_LIMITED', 429, `The registers were asked ${max} times in the last ten minutes for your companies. Try again in about ${wait} minutes. The node's operator sets this number (rate_limits.company_register).`);
  }
  recent.push(now);
  started.set(ownerGhii, recent);
  if (started.size > 5000) for (const [k, v] of started) if (!v.some(t => now - t < windowMs)) started.delete(k);
}

/** The two columns of a company, each empty when nothing was written yet. */
export async function readFields(storage: Storage, companyId: string): Promise<CompanyVerificationFields> {
  const f = await storage.getCompanyVerification(companyId);
  return { verification: f?.verification ?? null, signatories: f?.signatories ?? null };
}

/** The confirmed signatories of a company; the signature check reads them (services/docsign/internal/company-signing.ts). */
export async function confirmedSignatories(storage: Storage, companyId: string): Promise<CompanySignatory[]> {
  return (await readFields(storage, companyId)).signatories?.list ?? [];
}

// process-local: orders this process's own changes of one company's columns; a change in a second process at the same moment is not ordered with them.
const locks = new Map<string, Promise<void>>();
/** Run `fn` after every earlier change of the same company's columns: a read and its write stay together. */
export async function withCompanyLock<T>(companyId: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(companyId) ?? Promise.resolve();
  let release!: () => void;
  const mine = prev.then(() => new Promise<void>((r) => { release = r; }));
  locks.set(companyId, mine);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(companyId) === mine) locks.delete(companyId);
  }
}

function unchecked(source: CompanyCheckSource, value: string, reason: CompanyCheckReason, now: string, earlier?: CompanyCheck): CompanyCheck {
  // An earlier answer about the same value stays, with its own day; only the try is new.
  if (earlier && earlier.value === value && earlier.checkedAt) return { ...earlier, attemptedAt: now };
  return { source, value, state: 'not_checked', reason, checkedAt: null, attemptedAt: now };
}

function fromAnswer(source: CompanyCheckSource, value: string, company: CompanyRecord, a: RegisterAnswer, now: string, earlier?: CompanyCheck): CompanyCheck {
  if (a.outcome === 'unavailable') return unchecked(source, value, 'register_unavailable', now, earlier);
  if (a.outcome === 'not_found') {
    return {
      source, value, state: 'not_found', checkedAt: now, attemptedAt: now,
      ...(a.registerStatus ? { registerStatus: a.registerStatus } : {}), ...(a.registeredName ? { registeredName: a.registeredName } : {}),
    };
  }
  return {
    source, value, state: 'verified', checkedAt: now, attemptedAt: now,
    registeredName: a.registeredName, nameMatches: namesMatch(company.name, a.names), checkedName: company.name,
    ...(a.registerStatus !== undefined ? { registerStatus: a.registerStatus } : {}),
    ...(a.tradeRegister !== undefined ? { tradeRegister: a.tradeRegister } : {}),
    ...(a.companyForm !== undefined ? { companyForm: a.companyForm } : {}),
    ...(a.situations ? { situations: a.situations } : {}),
    ...(a.registeredAddress !== undefined ? { registeredAddress: a.registeredAddress } : {}),
  };
}

async function checkBusinessId(deps: VerificationDeps, company: CompanyRecord, now: string, earlier?: CompanyCheck): Promise<CompanyCheck | undefined> {
  const raw = company.businessId?.trim();
  if (!raw) return undefined;
  const id = finnishBusinessId(raw);
  if (!id) {
    const foreign = !!company.country && company.country.toUpperCase() !== 'FI';
    return unchecked('ytj', raw, foreign ? 'not_finnish' : 'malformed', now);
  }
  if (!deps.config.companyRegistryLookup) return unchecked('ytj', raw, 'lookup_off', now, earlier);
  return { ...fromAnswer('ytj', raw, company, await lookupBusinessId(deps.config, id), now, earlier) };
}

async function checkVatId(deps: VerificationDeps, company: CompanyRecord, now: string, earlier?: CompanyCheck): Promise<CompanyCheck | undefined> {
  const raw = company.vatId?.trim();
  if (!raw) return undefined;
  const vat = euVatNumber(raw);
  if (!vat) return unchecked('vies', raw, 'malformed', now);
  if (!deps.config.companyRegistryLookup) return unchecked('vies', raw, 'lookup_off', now, earlier);
  return fromAnswer('vies', raw, company, await lookupVatNumber(deps.config, vat), now, earlier);
}

/** Refuses a register check of a company with nothing to look up. */
export function mustHaveIdToCheck(company: CompanyRecord): void {
  if (company.businessId?.trim() || company.vatId?.trim()) return;
  throw new CompanyError('NOTHING_TO_CHECK', 409, 'This company has no business id and no VAT number yet. Add one of them to the company, then check it.');
}

/**
 * Check the company's business id with YTJ and its VAT number with VIES, and keep both results.
 * Answers the company and the stored record. Never throws for a register that does not answer.
 */
export async function verifyCompany(deps: VerificationDeps, ownerGhii: string, companyId: string): Promise<{ company: CompanyRecord; verification: CompanyVerification }> {
  const company = await requireOwnCompany(deps.storage, ownerGhii, companyId);
  mustHaveIdToCheck(company);
  countLookup(deps.config, ownerGhii);
  const before = (await readFields(deps.storage, companyId)).verification ?? {};
  const now = new Date().toISOString();
  // The two registers are asked side by side; neither waits for the other.
  const [businessId, vatId] = await Promise.all([
    checkBusinessId(deps, company, now, before.businessId),
    checkVatId(deps, company, now, before.vatId),
  ]);
  const verification = await withCompanyLock(companyId, async () => {
    const cur = (await readFields(deps.storage, companyId)).verification ?? {};
    const next: CompanyVerification = { ...cur };
    if (businessId) next.businessId = businessId; else delete next.businessId;
    if (vatId) next.vatId = vatId; else delete next.vatId;
    await deps.storage.setCompanyVerification(companyId, { verification: next });
    return next;
  });
  await tellSignatoriesShown(deps.storage, company);
  return { company, verification };
}
