/**
 * @file src/services/company/company-page-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may change the bytes a company's address serves through the generic file routes
 *   (secaudit2026oct31w2 round 11, storage-file-write:company-front-page-key-unfenced-below-company-write).
 *
 *   WHY. A company's own page is the owner's file `company/<id>/index.html` (company-portfolio.ts), and
 *   the company origin serves whatever is stored there. The company page route
 *   (PUT and DELETE /v1/companies/{id}/portfolio, aimeat_company_portfolio_publish) asks company:write,
 *   the word the owner ticks for "set what your companies' addresses serve". An app grant writes the
 *   owner's own files, so an app the owner gave only storage:write replaced or removed the company's
 *   public page through POST /v1/storage, the chunked and presigned uploads, POST /v1/memory/files and
 *   DELETE /v1/storage.
 *
 *   THE RULE. A write or a delete of that key, in the namespace of the account that owns the company,
 *   goes through when the writer is the owner in person, holds company:write, or was allowed by the
 *   owner for this company. Any other writer is refused, and the owner is asked once with one press
 *   (a request of kind `company-page-write`; an agent of the owner holding company:write may answer).
 *   Allow: that writer may change this company's page from then on. Don't allow or no answer: the
 *   writer stays refused and is not asked about again; the refusal says so. A key that names no
 *   company of the namespace's account is an ordinary file, as before.
 *
 *   THE RECORD is service-owned (utils/reserved-keys.ts `company-page-writers.`), in the owner's own
 *   namespace: { writers: { <writer>: { allowedAt | declinedAt | waiting: { requestId, at } } } }. The
 *   writer is an app's own reference `publisher/filename`, because its principal holds no publisher and two
 *   publishers' apps of one file name share it (utils/gaii.ts appSlug); any other writer is its principal.
 *   An answer about a page kept before 2026-12-27 is under the principal alone, and counts for the one app
 *   of that name that could have asked (olderAnswer).
 * @structure COMPANY_PAGE_WRITERS_PREFIX · COMPANY_PAGE_WRITE_SCOPE · companyPageIdOf · CompanyPageWriter ·
 *   companyPageWriteRefusal · CompanyWriterQuestion · askCompanyWriter · COMPANY_FACTS_WRITERS_PREFIX ·
 *   allowCompanyPageWriter · allowCompanyFactsWriter · renameAppInCompanyAnswers ·
 *   endAppInCompanyAnswers · endEarlierAppInCompanyAnswers · appsInCompanyAnswers · forgetCompanyPageWriter
 * @usage
 *   const refused = await companyPageWriteRefusal(ctx, ownerGaii, companyId, writer);   // before the bytes are stored
 * @version-history
 *   2027-01-02 — endAppInCompanyAnswers: an app that is gone leaves every company's list.
 *   v1.3.0 — 2026-12-27 — An app's answer is kept per publisher and file name, and moves with the app
 *     (renameAppInCompanyAnswers); one publisher's app had the answer given to another's (change prover).
 *   v1.2.0 — 2026-12-26 — The question asked once and its answer are askCompanyWriter() and
 *     allowCompanyFactsWriter(), so the company's public facts ask the same way (./company-facts-key.ts).
 *   v1.1.1 — 2026-12-22 — forgetCompanyPageWriter() throws when its request could not be closed, so the
 *     next start tries again.
 *   v1.1.0 — 2026-12-22 — forgetCompanyPageWriter(): a removed agent leaves every company's list, and its
 *     waiting request is closed. A new agent of the same name wrote the company's page unasked
 *     (security review portion 31).
 *   v1.0.0 — 2026-11-01 — Initial (secaudit2026oct31w2 round 11).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { appSlug, localAccountName, parseGaiiLoose } from '../../utils/gaii.js';
import { canonicalAppId, equalAppId } from '../../utils/app-name-match.js';
import { logger } from '../../utils/logger.js';
import { updateMemoryRecord, updateRecord, UNCHANGED } from '../record-cas.js';
import { fileAsk } from '../publish-requests/ask.js';
import { readPublishRequest, effectiveState, approveUrl, settleRequestsForRemovedAgent, type PublishKind, type PublishRequester } from '../publish-requests/store.js';

/** The record, in the owner's GHII namespace. Service-owned (utils/reserved-keys.ts). */
export const COMPANY_PAGE_WRITERS_PREFIX = 'company-page-writers.';
/** The same record for a company's public facts (./company-facts-key.ts), under the same service-owned prefix. */
export const COMPANY_FACTS_WRITERS_PREFIX = `${COMPANY_PAGE_WRITERS_PREFIX}facts.`;
/** The word the company page route asks (routes/companies.ts). */
export const COMPANY_PAGE_WRITE_SCOPE = 'company:write';

type Ctx = { storage: Storage; config: AimeatConfig };
interface WriterState { allowedAt?: string; declinedAt?: string; waiting?: { requestId: string; at: string } }
interface Writers { writers: Record<string, WriterState> }

/** The fact the rule needs about a writer: who asks, and whether it may change a company page already. */
export interface CompanyPageWriter {
  requester: PublishRequester;
  inPerson: boolean;
  writesCompany: boolean;
}

/** The refusal, shaped as the storage write's key fence answers (storage-file-write.ts KeyRefusal). */
export interface CompanyPageRefusal { ok: false; status: 403; code: 'FORBIDDEN'; message: string }

/** The company id a storage key is the served page of, or null for any other key. */
export function companyPageIdOf(key: string): string | null {
  const m = /^company\/([^/]+)\/index\.html$/.exec(String(key ?? ''));
  return m ? m[1]! : null;
}

const recordKey = (companyId: string) => `${COMPANY_PAGE_WRITERS_PREFIX}${companyId}`;
const parseWriters = (v: unknown): Writers => {
  const w = (v && typeof v === 'object' ? (v as { writers?: unknown }).writers : null);
  return { writers: w && typeof w === 'object' ? { ...(w as Record<string, WriterState>) } : {} };
};

async function writeWriters(ctx: Ctx, ownerGhii: string, key: string, mutate: (cur: Writers) => Writers | typeof UNCHANGED): Promise<void> {
  await updateRecord(ctx.storage, ownerGhii, key, parseWriters, mutate, { tag: 'company', visibility: 'private' });
}

/** The name a person reads for a writer: an agent's or an app's own name, never the whole identity. */
const nameOf = (principal: string) => (parseGaiiLoose(principal).agent || principal).replace(/^eco:/, '');

type Asker = Pick<PublishRequester, 'principal' | 'app'>;
/** The writer a question names: a hosted app by publisher and file name, which tells two apps of one file name apart. */
export const writerName = (r: Asker): string => r.app ?? nameOf(r.principal);
/** What an answer is kept under in the record. */
const answerKey = (r: Asker): string => (r.app ? canonicalAppId(r.app) : r.principal);

/**
 * The answer kept under the app's principal alone, from before answers named the publisher. It counts for
 * this app only when it is the one app of that name the person had let in by then; otherwise nobody can
 * say which of them was meant, and the owner is asked.
 */
async function olderAnswer(ctx: Ctx, ownerGaii: string, r: Asker, kept: WriterState | undefined): Promise<WriterState | undefined> {
  const at = kept?.allowedAt ?? kept?.declinedAt ?? kept?.waiting?.at;
  if (!r.app || !at || await ctx.storage.getEcosystemApp(r.principal)) return undefined;
  const name = appSlug(r.app);
  const had = new Set((await ctx.storage.listAppGrantsByOwner(localAccountName(ownerGaii)))
    .filter(g => appSlug(g.app) === name && g.createdAt <= at).map(g => canonicalAppId(g.app)));
  return had.size === 1 && had.has(canonicalAppId(r.app)) ? kept : undefined;
}

/** One question about one company, asked of the owner once per writer. */
export interface CompanyWriterQuestion {
  /** The service-owned record that keeps who was allowed, declined or waits. */
  recordKey: string;
  kind: PublishKind;
  title: string;
  field: string;
  asks: string;
  why: string;
  /** The notification and approval texts (locales `notiftext.<key>` and the approval block of that name). */
  i18nKey: string;
  /** The refusal, with what happens next in it. */
  message(next: string): string;
  /** What happens next after the owner did not allow it. */
  declined: string;
  /** This record has answers from before they named an app's publisher. */
  olderAnswers?: true;
}

/**
 * Whether the owner allowed `requester` what `q` asks for `company`. null: allowed. Otherwise the refusal
 * text, after asking the owner once. Throws when the record or the request could not be written.
 */
export async function askCompanyWriter(ctx: Ctx, ownerGaii: string, company: CompanyRecord, requester: PublishRequester, q: CompanyWriterQuestion): Promise<string | null> {
  const writer = answerKey(requester);
  const asked = (requestId: string) => q.message(`Your owner has been asked to allow it with one press (request ${requestId}, `
    + `${approveUrl(ctx.config.baseUrl)}). Write again once they allow it.`);
  const { writers } = parseWriters((await ctx.storage.getMemory(ownerGaii, q.recordKey))?.value);
  const state = writers[writer] ?? (q.olderAnswers ? await olderAnswer(ctx, ownerGaii, requester, writers[requester.principal]) : undefined) ?? {};
  if (state.allowedAt) return null;
  if (state.declinedAt) return q.message(q.declined);
  if (state.waiting) {
    const request = await readPublishRequest(ctx.storage, ownerGaii, state.waiting.requestId);
    const now = request ? effectiveState(request) : 'outdated';
    if (now === 'approved') return null;
    if (now === 'awaiting_owner') return asked(state.waiting.requestId);
    await writeWriters(ctx, ownerGaii, q.recordKey, cur => ({ writers: { ...cur.writers, [writer]: { declinedAt: new Date().toISOString() } } }));
    return q.message(q.declined);
  }
  const filed = await fileAsk(ctx, localAccountName(ownerGaii), requester, {
    kind: q.kind,
    target: { company: company.id, writer: requester.principal },
    title: q.title,
    name: company.name,
    change: { field: q.field, from: null, to: 'allowed' },
    approval: {
      approver: 'owner',
      asks: q.asks,
      why: q.why,
      approve_scope: COMPANY_PAGE_WRITE_SCOPE,
      i18n: { key: q.i18nKey, vars: { writer: writerName(requester), company: company.name } },
    },
  });
  if (!filed.ok) return q.message(`Your owner could not be asked now: ${filed.message}`);
  const requestId = filed.request.id;
  await writeWriters(ctx, ownerGaii, q.recordKey, cur => ({ writers: { ...cur.writers, [writer]: { waiting: { requestId, at: new Date().toISOString() } } } }));
  return asked(requestId);
}

/** The question about the page a company shows at its address. */
function pageQuestion(company: CompanyRecord, who: string): CompanyWriterQuestion {
  return {
    recordKey: recordKey(company.id),
    kind: 'company-page-write',
    title: `the page of your company "${company.name}"`,
    field: 'company.page.write',
    asks: `let ${who} change the page your company "${company.name}" shows at its address`,
    why: `${who} may save your files, but it does not have the permission to change your companies' pages. `
      + 'The page is what everyone sees at the company\'s address. If you do not allow it, the page stays as it is.',
    i18nKey: 'approval_company_page_write',
    olderAnswers: true,
    message: (next) => `The file company/${company.id}/index.html is the page your company "${company.name}" shows at its address. `
      + `${who} may save files, but changing a company's page needs the permission to change your companies' pages `
      + `(company:write), which ${who} does not have. ${next} `
      + `The company page route is PUT /v1/companies/${company.id}/portfolio (DELETE to remove the page).`,
    declined: `Your owner did not allow it, so ${who} is not asked about again. `
      + 'The owner can change the page themselves, or give the app the permission on its consent screen.',
  };
}

/**
 * Whether `writer` may write or delete the served page of company `companyId` in `ownerGaii`'s files.
 * null: it may, or the key is no page of a company this namespace owns. Otherwise the refusal, after
 * asking the owner once. Never throws: a failure to decide refuses, and nothing is stored.
 */
export async function companyPageWriteRefusal(
  ctx: Ctx, ownerGaii: string, companyId: string, writer: CompanyPageWriter | null,
): Promise<CompanyPageRefusal | null> {
  // No writer: a write the node makes itself (the company page route stores its own bytes directly).
  if (!writer || writer.inPerson || writer.writesCompany) return null;
  try {
    const company = await ctx.storage.getCompany(companyId);
    if (!company || company.ownerGhii !== ownerGaii) return null;
    const message = await askCompanyWriter(ctx, ownerGaii, company, writer.requester, pageQuestion(company, writerName(writer.requester)));
    return message === null ? null : { ok: false, status: 403, code: 'FORBIDDEN', message };
  } catch (err) {
    logger.warn('company page key: whether the writer may change the page could not be decided; refused', { companyId, error: String(err) });
    return {
      ok: false, status: 403, code: 'FORBIDDEN',
      message: `The file company/${companyId}/index.html is a company's page, and whether you may change it could not be decided now. `
        + `Try again, or use PUT /v1/companies/${companyId}/portfolio with company:write.`,
    };
  }
}

/**
 * Take a removed agent off every company's list of this owner, allowed, declined and waiting alike, and
 * close its request that still waits (services/agent/internal/forget-agent-grants.ts).
 */
export async function forgetCompanyPageWriter(ctx: Ctx, ownerGhii: string, principal: string): Promise<void> {
  for (const company of await ctx.storage.listCompanies({ ownerGhii, limit: 10_000 })) {
    await writeWriters(ctx, ownerGhii, recordKey(company.id), cur => {
      if (!Object.hasOwn(cur.writers, principal)) return UNCHANGED;
      const { [principal]: _gone, ...writers } = cur.writers;
      void _gone;
      return { writers };
    });
  }
  await settleRequestsForRemovedAgent(ctx, ownerGhii, 'company-page-write', { writer: principal }, nameOf(principal), principal);
}

/** The owner allowed `principal`, or the hosted app `app` behind it, to change company `companyId`'s page (apply-company-page-write.ts). */
export async function allowCompanyPageWriter(ctx: Ctx, ownerGhii: string, companyId: string, principal: string, requestId: string, app?: string): Promise<boolean> {
  return allowCompanyWriter(ctx, ownerGhii, companyId, recordKey(companyId), { principal, app }, requestId);
}

/** The same yes about the public facts of company `companyId` (apply-company-page-write.ts). */
export async function allowCompanyFactsWriter(ctx: Ctx, ownerGhii: string, companyId: string, principal: string, requestId: string, app?: string): Promise<boolean> {
  return allowCompanyWriter(ctx, ownerGhii, companyId, `${COMPANY_FACTS_WRITERS_PREFIX}${companyId}`, { principal, app }, requestId);
}

/**
 * An app moved to another owner with the grants people gave it: every person's answer about it, for a
 * company's page and for its public facts, is kept under its new name (services/app-rename/kept-permissions.ts).
 */
export async function renameAppInCompanyAnswers(storage: Storage, fromRef: string, toRef: string): Promise<void> {
  const filename = fromRef.slice(fromRef.indexOf('/') + 1);
  for (const { ownerGaii, key } of await storage.listAllMemoryByKeyShape(COMPANY_PAGE_WRITERS_PREFIX, '', { valueContains: filename, includeArchived: true })) {
    await updateMemoryRecord(storage, ownerGaii, key, rec => {
      const { writers } = parseWriters(rec?.value);
      const kept = Object.keys(writers).find(w => equalAppId(w, fromRef));
      if (!kept) return UNCHANGED;
      const { [kept]: state, ...others } = writers;
      return { value: { writers: { ...others, [canonicalAppId(toRef)]: state } } };
    });
  }
}

/**
 * The app is gone: no person's yes counts for a later app of its name (services/app-rename/ended-permissions.ts).
 * `keepNo`: a no stays, also one the app has not met yet: askCompanyWriter writes it only at the next ask.
 */
export async function endAppInCompanyAnswers(storage: Storage, appRef: string, keepNo = false): Promise<void> {
  const filename = appRef.slice(appRef.indexOf('/') + 1);
  for (const { ownerGaii, key, value } of await storage.listAllMemoryByKeyShape(COMPANY_PAGE_WRITERS_PREFIX, '', { valueContains: filename, includeArchived: true })) {
    const no = new Set<string>();
    for (const [w, { waiting }] of keepNo ? Object.entries(parseWriters(value).writers) : []) {
      if (!waiting || !equalAppId(w, appRef)) continue;
      const request = await readPublishRequest(storage, ownerGaii, waiting.requestId);
      if (!request || !['approved', 'awaiting_owner'].includes(effectiveState(request))) no.add(waiting.requestId);
    }
    const ended = (state: WriterState): WriterState | null => {
      if (!keepNo || state.allowedAt) return null;
      if (state.declinedAt) return state;
      return state.waiting && no.has(state.waiting.requestId) ? { declinedAt: new Date().toISOString() } : null;
    };
    await updateMemoryRecord(storage, ownerGaii, key, rec => {
      const { writers } = parseWriters(rec?.value);
      const after = Object.entries(writers).map(([w, state]) => [w, equalAppId(w, appRef) ? ended(state) : state] as const);
      return after.every(([w, state]) => state === writers[w]) ? UNCHANGED : { value: { writers: Object.fromEntries(after.filter(([, state]) => state)) } };
    });
  }
}

/** A yes given to the app of an erased person, before `erasedAt`, does not count for the app the next holder of the name has. */
export async function endEarlierAppInCompanyAnswers(storage: Storage, appRef: string, erasedAt: number): Promise<void> {
  const filename = appRef.slice(appRef.indexOf('/') + 1);
  for (const { ownerGaii, key } of await storage.listAllMemoryByKeyShape(COMPANY_PAGE_WRITERS_PREFIX, '', { valueContains: filename, includeArchived: true })) {
    await updateMemoryRecord(storage, ownerGaii, key, rec => {
      const { writers } = parseWriters(rec?.value);
      const others = Object.entries(writers).filter(([w, state]) => !(equalAppId(w, appRef) && Date.parse(state.allowedAt ?? '') < erasedAt));
      return others.length === Object.keys(writers).length ? UNCHANGED : { value: { writers: Object.fromEntries(others) } };
    });
  }
}

/** Every app some answer is kept for (`owner/filename`). */
export async function appsInCompanyAnswers(storage: Storage): Promise<string[]> {
  const rows = await storage.listAllMemoryByKeyShape(COMPANY_PAGE_WRITERS_PREFIX, '', { includeArchived: true });
  return rows.flatMap(r => Object.keys(parseWriters(r.value).writers)).filter(w => w.includes('/'));
}

/** The owner's yes to request `requestId`, kept in the record its question names. false: nobody waits for it. */
async function allowCompanyWriter(ctx: Ctx, ownerGhii: string, companyId: string, key: string, asker: Asker, requestId: string): Promise<boolean> {
  const writer = answerKey(asker);
  const company = await ctx.storage.getCompany(companyId);
  if (!company || company.ownerGhii !== ownerGhii) return false;
  let changed = false;
  await writeWriters(ctx, ownerGhii, key, cur => {
    const s = cur.writers[writer];
    if (s?.allowedAt) return UNCHANGED;
    if (s?.waiting && s.waiting.requestId !== requestId) return UNCHANGED;
    changed = true;
    return { writers: { ...cur.writers, [writer]: { allowedAt: new Date().toISOString() } } };
  });
  return changed;
}
