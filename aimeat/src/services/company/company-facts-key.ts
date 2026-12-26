/**
 * @file src/services/company/company-facts-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may change a company's public facts through a path that takes a memory key.
 *
 *   WHY. A company's public facts are the owner's memory record `company.public.<slug>`
 *   (services/company-public/facts.ts). The node serves them to anyone, and the email address in them is
 *   where a booker's reply goes. The company route (PUT /v1/companies/{id}/public, aimeat_company_update)
 *   asks company:write, and a general memory write asked memory:write only.
 *
 *   THE RULE. A write, a delete or a restore of that key, in the namespace of the account that owns the
 *   company, is for the owner in person and for a principal holding company:write. An agent without it gets
 *   the address where its person gives the permission with one press (services/permission-ask.ts). An app
 *   cannot be given a permission its author did not declare, so the owner is asked once, with one press,
 *   whether this app may change this company's facts (a request of kind `company-facts-write`), as for the
 *   company's page (./company-page-key.ts). A key with the address of another account's company is an
 *   ordinary record, because the node reads the facts from the company's own account only. A key whose
 *   address no company has yet takes a write only with the permission, so nothing waits there for a
 *   company made later. An incoming webhook writes the one place it was made for: its making asks this
 *   rule (companyFactsReachRefusal, services/receivers/manage.ts).
 *
 *   THE RECORD of an app's answer is service-owned: `company-page-writers.facts.<company id>`.
 *   The owner's yes is kept by allowCompanyFactsWriter() in ./company-page-key.ts.
 * @structure COMPANY_FACTS_KEY_PREFIX · CompanyFactsWriter · CompanyFactsRefusal ·
 *   isCompanyFactsKey · companyFactsWriteRefusal · companyFactsReachRefusal
 * @usage
 *   const refused = await companyFactsWriteRefusal({ storage, config }, targetGaii, key, writer);   // before anything is stored
 * @version-history
 *   v1.1.0 — 2026-12-27 — The app that asks is named with its publisher, so the owner's answer about one
 *     publisher's app is not another's; an app grant with no reference is refused and not asked about.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, F-625e24d7b2).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { callerPrincipal, isOwnerInPerson, localAccountName, parseGaiiLoose } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { serviceAsk } from '../permission-ask.js';
import type { PublishRequester } from '../publish-requests/store.js';
import { COMPANY_FACTS_WRITERS_PREFIX, COMPANY_PAGE_WRITE_SCOPE, askCompanyWriter, writerName, type CompanyWriterQuestion } from './company-page-key.js';

type Ctx = { storage: Storage; config: AimeatConfig };

/** The key of a company's public facts is this and the company's slug (company-public/facts.ts publicFactsKey). */
export const COMPANY_FACTS_KEY_PREFIX = 'company.public.';


/** Who writes, in the terms every memory path has. */
export interface CompanyFactsWriter {
  principal: string;
  roles: readonly string[];
  scopes: readonly string[];
  federated?: boolean;
  /** `owner/filename` of an app grant, so the question names the app. */
  app?: string;
}

export interface CompanyFactsRefusal {
  ok: false; status: 403; code: 'SCOPE_DENIED'; message: string;
  /** For an agent: where its person allows it with one press. */
  details?: { allow_url: string; one_press: true };
}

export function isCompanyFactsKey(key: unknown): key is string {
  return typeof key === 'string' && key.startsWith(COMPANY_FACTS_KEY_PREFIX) && key.length > COMPANY_FACTS_KEY_PREFIX.length;
}

/** The start of every refusal: what the record is, and the permission that changes it. */
function head(company: CompanyRecord | null, key: string, who: string): string {
  return `"${key}" ${company ? `holds what your company "${company.name}" tells` : 'is where this node keeps what a company of yours tells'} anyone who asks, and the replies to its bookings go to the email address in it. `
    + `Changing it needs the permission to manage companies (${COMPANY_PAGE_WRITE_SCOPE}), which ${who} does not have.`;
}

const tail = (company: CompanyRecord | null): string => ` The company route is PUT /v1/companies/${company?.id ?? '{id}'}/public.`;

/** The question the owner gets about an app, asked once per app and company. */
function questionFor(company: CompanyRecord, key: string, who: string): CompanyWriterQuestion {
  return {
    recordKey: `${COMPANY_FACTS_WRITERS_PREFIX}${company.id}`,
    kind: 'company-facts-write',
    title: `the public facts of your company "${company.name}"`,
    field: 'company.facts.write',
    asks: `let ${who} change what your company "${company.name}" tells anyone who asks`,
    why: `${who} may write your records, but it does not have the permission to manage your companies. `
      + 'These facts are what everyone reads about the company, and the replies to its bookings go to the email address in them. If you do not allow it, they stay as they are.',
    i18nKey: 'approval_company_facts_write',
    message: (next) => `${head(company, key, who)} ${next}${tail(company)}`,
    declined: `Your owner did not allow it, so ${who} is not asked about again. The owner can change the facts on the company's page, or give the app the permission when its author declares it.`,
  };
}

/** Whether the caller passes without a question: the owner in person, or a holder of the permission. */
const managesCompanies = (writer: CompanyFactsWriter): boolean =>
  isOwnerInPerson(writer) || scopeIsCovered([...writer.scopes], COMPANY_PAGE_WRITE_SCOPE);


/** The refusal for a writer the owner is not asked about here: an agent gets the address of the one press. */
function permissionRefusal(ctx: Ctx, company: CompanyRecord | null, key: string, writer: CompanyFactsWriter): CompanyFactsRefusal {
  const ask = serviceAsk(writer.principal, [COMPANY_PAGE_WRITE_SCOPE], ctx.config.baseUrl);
  const who = writerName(writer.roles.includes('app') ? appRequester(ctx, writer.principal, writer) : writer);
  return {
    ok: false, status: 403, code: 'SCOPE_DENIED',
    message: `${head(company, key, who)} ${ask ? ask.text : 'The owner gives it, or changes the facts on the company\'s page.'}${tail(company)}`,
    ...(ask?.allow_url ? { details: { allow_url: ask.allow_url, one_press: true as const } } : {}),
  };
}

/**
 * Whether `writer` may write, put back or (`act` remove) delete `key` in `ownerGaii`'s namespace. null: it
 * may, or the key is no facts record of this account.
 */
export async function companyFactsWriteRefusal(
  ctx: Ctx, ownerGaii: string, key: string, writer: CompanyFactsWriter, act: 'write' | 'remove' = 'write',
): Promise<CompanyFactsRefusal | null> {
  // An agent's or an ecosystem app's own namespace: no company reads its facts there.
  if (!isCompanyFactsKey(key) || parseGaiiLoose(ownerGaii).agent || writer.roles.includes('receiver') || managesCompanies(writer)) return null;
  const company = await ctx.storage.getCompanyBySlug(key.slice(COMPANY_FACTS_KEY_PREFIX.length)) ?? null;
  if (company ? company.ownerGhii !== ownerGaii : act === 'remove') return null;
  // An app grant with no reference has nothing an answer could be kept for.
  if (!company || !writer.roles.includes('app') || !writer.app) return permissionRefusal(ctx, company, key, writer);
  const requester = appRequester(ctx, ownerGaii, writer);
  const message = await askCompanyWriter(ctx, ownerGaii, company, requester, questionFor(company, key, writerName(requester)));
  return message === null ? null : { ok: false, status: 403, code: 'SCOPE_DENIED', message };
}

/**
 * Whether `writer` may give a program a place that covers a company's public facts: an incoming webhook on
 * one key, or on every key under a prefix (`key` ends in a dot). A prefix wider than the facts asks only
 * when the account has a company.
 */
export async function companyFactsReachRefusal(ctx: Ctx, ownerGhii: string, key: string, writer: CompanyFactsWriter): Promise<CompanyFactsRefusal | null> {
  const inside = key.startsWith(COMPANY_FACTS_KEY_PREFIX);
  if (!inside && !(key.endsWith('.') && COMPANY_FACTS_KEY_PREFIX.startsWith(key))) return null;
  if (managesCompanies(writer)) return null;
  if (!inside && await ctx.storage.countCompanies({ ownerGhii }) === 0) return null;
  return permissionRefusal(ctx, null, `${COMPANY_FACTS_KEY_PREFIX}*`, writer);
}

/** The app of a grant as the one who asks, named as publish-requests/ask.ts requesterOf names it. */
function appRequester(ctx: Ctx, ownerGaii: string, writer: CompanyFactsWriter): PublishRequester {
  const auth = {
    sub: writer.principal, owner: localAccountName(ownerGaii), roles: [...writer.roles], scopes: [...writer.scopes],
    ...(writer.app ? { app: writer.app } : {}),
  };
  return { principal: callerPrincipal(auth, ctx.config.nodeId), kind: 'app', sub: writer.principal, ...(writer.app ? { app: writer.app } : {}) };
}
