/**
 * @file src/services/company-verification/signatories.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may sign for a company (NextGen 2026-12 #17). The same three steps as a scanned
 *   copy of a data processing agreement (services/compliance/agreements-sign.ts signedCopyOp and
 *   confirmOp): a file comes in, a model reads it, a person decides.
 *
 *   1. THE EXTRACT is a file in the caller's own storage (aimeat_storage_upload, or the page's file
 *      field). It holds personal data, so a file stored as public is refused, and the node keeps no
 *      second copy: the record names the file by its key and its SHA-256.
 *   2. THE PROPOSAL. proposeSignatories asks a model to read who may sign and how (alone, or two
 *      together), once the content's label lets a model read the file. The answer is stored as a
 *      proposal. When no model may or can read it, the proposal is empty and says so, and the person
 *      types the rows.
 *   3. THE PERSON CONFIRMS. confirmSignatories takes the rows the person accepts, corrected where the
 *      model read wrong, and makes them the company's list. Only the company's owner, signed in
 *      themselves on this server's own pages: an agent, an app and a personal access token are
 *      refused with PERSON_REQUIRED. Nothing a model wrote is on the list before this step.
 *
 *   A new extract replaces the list: the newest extract a person confirmed is what the list says.
 * @structure isPersonAtPage · readExtractFile · proposeSignatories · confirmSignatories · discardProposal ·
 *   removeSignatory · linkSignatoryAccount · releaseSignatoryAccount · setSignatoriesShown
 * @usage const p = await proposeSignatories(deps, caller, companyId, { storage_key });
 * @version-history
 *   2026-12-28 — The read of an extract asks about the model that will read it, and the call is held to the models
 *     the file allows (security review portion 89).
 *   v1.2.2 — 2026-12-26 — readExtractFile(): the extract's own refusals, asked before a call stores anything
 *     (security review portion 78).
 *   v1.2.1 — 2026-12-26 — Every change of the list is written only over the list it was made from
 *     (changeSignatories), on every process of the node, and a link is stored only while its account stands
 *     (security review portion 79, change prover).
 *   v1.2.0 — 2026-12-26 — The model reads an extract as the caller who asked, not always as the owner; a
 *     linked account carries the time of the link, and the erasure of that account takes it off
 *     (releaseSignatoryAccount; security review portion 79).
 *   v1.1.0 — 2026-12-24 — setSignatoriesShown: the owner's switch for showing the list by the business id;
 *     the first confirmation tells the owner that it is shown (signatory-lookup.ts).
 *   v1.0.3 — 2026-12-23 — A model reads an extract that is shared into a workspace only when the label the
 *     organism gave it allows it (security review portion 41, u004's lead).
 *   v1.0.2 — 2026-12-22 — An account erased while the model reads the extract ends the proposal with
 *     ACCOUNT_GONE (ai/account-watch.ts; security review portion 31).
 *   v1.0.1 — 2026-12-22 — The answer's JSON is found by llm-strip.ts jsonObjectIn, in linear time.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import type {
  CompanySignatories, CompanySignatory, SignatoryProposal, SignatoryRule,
} from '../../models/company-verification-schemas.js';
import { CompanyError, requireOwnCompany } from '../company-record/own-company.js';
import { readOwnFile } from '../docsign-record/files.js';
import { completeForOwner } from '../ai/completion.js';
import { modelsOfAiCall } from '../ai/call-models.js';
import { watchAccount, type AccountWatch } from '../ai/account-watch.js';
import { aiCallerFromCredential } from '../ai/caller-context.js';
import { readerFor } from '../classification/reader.js';
import { fileTarget } from '../classification/labels.js';
import { jsonObjectIn } from '../ai/llm-strip.js';
import { finnishBusinessId } from '../../utils/business-id.js';
import { logger } from '../../utils/logger.js';
import { accountsNow, type AccountsNow } from '../account/late-write.js';
import { CAS_ATTEMPTS, casPause, UNCHANGED } from '../record-cas.js';
import { readFields, type VerificationDeps } from './checks.js';
import { comparableName } from './internal/register-name.js';
import { switchSignatoryLookup, tellSignatoriesShown } from './signatory-lookup.js';

const MAX_SIGNATORIES = 20;
const EMPTY: CompanySignatories = { list: [], proposal: null };

/** The account holder signed in themselves on this server's pages: not an agent, an app or a token a program holds. */
export function isPersonAtPage(caller: Pick<CallerContext, 'kind' | 'inPerson' | 'via'>): boolean {
  return caller.kind === 'owner' && caller.inPerson && caller.via === 'session';
}

function requirePerson(caller: CallerContext, what: string): void {
  if (!isPersonAtPage(caller)) {
    throw new CompanyError('PERSON_REQUIRED', 403,
      `${what} is the owner's own decision: the owner makes it signed in themselves, on the Companies page. An AI prepares it and never makes it.`);
  }
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null);
const ruleOf = (v: unknown): SignatoryRule | null => (v === 'alone' || v === 'together' ? v : null);

/**
 * Change a company's signatories from what is stored now, and write only over the list the change was made
 * from: when another write came first, read again and apply the change to that. `change` can run more than
 * once and answers UNCHANGED to write nothing. `accounts` are the accounts a new link names; the write
 * throws ACCOUNT_GONE when one was erased meanwhile.
 */
async function changeSignatories(
  storage: Storage, companyId: string, change: (cur: CompanySignatories) => CompanySignatories | typeof UNCHANGED, accounts?: AccountsNow,
): Promise<CompanySignatories> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    if (attempt) await casPause(attempt - 1);
    const stored = (await readFields(storage, companyId)).signatories ?? null;
    const next = change(stored ?? EMPTY);
    if (next === UNCHANGED) return stored ?? EMPTY;
    const write = (): Promise<boolean> => storage.replaceCompanySignatories(companyId, stored, next);
    if (await (accounts ? accounts.write(write) : write())) return next;
  }
  throw new CompanyError('BUSY', 503, 'The signatories of this company are being changed right now. Try again in a moment.');
}

/** What the model is asked. JSON only, and null where it cannot see a thing. */
function extractPrompt(company: CompanyRecord): string {
  return [
    'You read a trade register extract of a company (for a Finnish company: kaupparekisteriote, with the section "Toiminimen kirjoittaminen" or "Edustaminen").',
    `The company is "${company.name}"${company.businessId ? `, business id ${company.businessId}` : ''}.`,
    'List every person the extract says may sign for or represent the company, with the role the extract gives and how they sign.',
    '"alone": the person\'s signature is enough (for example the managing director alone, the chair of the board alone, a person authorised to sign alone).',
    '"together": the person signs together with another one (for example "two board members together", "kaksi yhdessä").',
    'Answer with JSON only, no prose: {"company_name": string|null, "business_id": string|null, "extract_date": "YYYY-MM-DD"|null,',
    '"rule_text": string|null, "signatories": [{"name": string, "role": string|null, "rule": "alone"|"together"}], "notes": string}.',
    '"rule_text" is the extract\'s own sentence about signing, copied. Say null when you cannot see a thing; never guess a name or a rule.',
  ].join(' ');
}

interface Reading { entries: SignatoryProposal['entries']; extractDate: string | null; businessId: string | null; ruleText: string | null; note: string | null; readBy: string | null }

/** The model's reading of the extract, or an empty one that says why there is none. */
async function readExtract(deps: VerificationDeps, caller: CallerContext, company: CompanyRecord, file: { data: Buffer; mimeType: string; owner: string; key: string; workspaceRef?: string | null }, account: AccountWatch): Promise<Reading> {
  const none = (note: string): Reading => ({ entries: [], extractDate: null, businessId: null, ruleText: null, note, readBy: null });
  const isPdf = file.mimeType === 'application/pdf';
  if (!isPdf && !file.mimeType.startsWith('image/')) return none('The file is not a PDF or a picture, so no model read it. Type the signatories from the extract yourself.');
  // As who asked: an agent or an app is held to the switch, the models and the limits the owner gave it.
  const who = aiCallerFromCredential(caller, caller.principal);
  const models = modelsOfAiCall(deps.storage, deps.config, caller.ownerGhii, { ...who, ...(isPdf ? { capability: 'files' } : { hasImages: true }) });
  try {
    await readerFor({ storage: deps.storage, config: deps.config }, caller.auth)
      .useForAi([fileTarget(file.owner, file.key, file.workspaceRef)], { capability: isPdf ? 'files' : 'image', models });
  } catch (err) {
    return none(`No model may read this file (${String((err as Error).message ?? err).slice(0, 200)}). Type the signatories from the extract yourself.`);
  }
  try {
    const out = await completeForOwner(deps.storage, deps.config, caller.ownerGhii, {
      prompt: extractPrompt(company), ...who, temperature: 0, models,
      ...(isPdf ? { files: [{ data: new Uint8Array(file.data), mediaType: 'application/pdf', filename: 'trade-register-extract.pdf' }] } : { images: [`data:${file.mimeType};base64,${file.data.toString('base64')}`] }),
    });
    const m = jsonObjectIn(out.content);
    const j = (m ? JSON.parse(m) : {}) as Record<string, unknown>;
    const rows = Array.isArray(j.signatories) ? j.signatories as unknown[] : [];
    const entries: SignatoryProposal['entries'] = [];
    for (const r of rows.slice(0, MAX_SIGNATORIES)) {
      const row = (r ?? {}) as Record<string, unknown>;
      const name = text(row.name, 200);
      const rule = ruleOf(row.rule);
      if (name && rule) entries.push({ name, role: text(row.role, 200), rule });
    }
    const date = text(j.extract_date, 10);
    return {
      entries, readBy: out.model ?? null,
      extractDate: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
      businessId: text(j.business_id, 40), ruleText: text(j.rule_text, 600),
      note: entries.length ? text(j.notes, 600) : (text(j.notes, 600) ?? 'The model found no signatory in this file. Look at the extract and type the signatories yourself.'),
    };
  } catch (err) {
    await account.mustBeThere();
    logger.info('company signatories: the model could not read the extract', { error: String((err as Error).message ?? err).slice(0, 200) });
    return none(`The model could not read this file (${String((err as Error).message ?? err).slice(0, 200)}). Type the signatories from the extract yourself.`);
  }
}

/** The extract a proposal names, read as the caller may read it, or the refusal. Nothing is stored. */
export async function readExtractFile(deps: VerificationDeps, caller: CallerContext, storageKey: unknown) {
  const key = typeof storageKey === 'string' ? storageKey.trim() : '';
  if (!key) throw new CompanyError('INVALID_INPUT', 400, 'storage_key is needed: the trade register extract as a file in your storage. Upload it first with aimeat_storage_upload, as a private file.');
  // A public file is refused before it is read: the extract names people.
  const meta = await deps.storage.getStorageFileMeta(caller.principal, key);
  if (meta && meta.visibility === 'public') {
    throw new CompanyError('EXTRACT_IS_PUBLIC', 400, 'This file is stored as public. A trade register extract names people, so store it as a private file and name that one.');
  }
  try { return { key, meta, file: await readOwnFile(deps, caller, key) }; }
  catch (err) { throw new CompanyError((err as { code?: string }).code ?? 'NOT_FOUND', (err as { status?: number }).status ?? 404, (err as Error).message); }
}

/**
 * A trade register extract came in: read a proposal from it and leave it for the owner to confirm.
 * Any caller that may write the company (the owner, or their agent with company:write) may bring
 * the extract; the file is read from the caller's own storage with the caller's own reach.
 */
export async function proposeSignatories(deps: VerificationDeps, caller: CallerContext, companyId: string, body: { storage_key?: unknown }): Promise<{ company: CompanyRecord; signatories: CompanySignatories }> {
  const account = watchAccount(deps.storage, caller.ownerGhii);
  const company = await requireOwnCompany(deps.storage, caller.ownerGhii, companyId);
  const { key, meta, file } = await readExtractFile(deps, caller, body.storage_key);
  const reading = await readExtract(deps, caller, company, { data: file.data, mimeType: file.mimeType, owner: caller.principal, key, workspaceRef: meta?.workspaceRef }, account);
  await account.mustBeThere();
  const own = finnishBusinessId(company.businessId);
  const onExtract = reading.businessId ? (finnishBusinessId(reading.businessId) ?? reading.businessId) : null;
  const proposal: SignatoryProposal = {
    id: `sp-${randomUUID()}`, storageKey: key, storageOwner: caller.principal,
    sha256: createHash('sha256').update(file.data).digest('hex'), uploadedAt: new Date().toISOString(),
    extractDate: reading.extractDate, businessIdOnExtract: onExtract,
    businessIdMatches: onExtract && company.businessId ? onExtract === (own ?? company.businessId.trim()) : null,
    ruleText: reading.ruleText, readBy: reading.readBy, note: reading.note, entries: reading.entries,
  };
  const signatories = await changeSignatories(deps.storage, companyId, cur => ({ ...cur, proposal }));
  return { company, signatories };
}

/** One row as the person sent it at confirmation. */
export interface ConfirmRow { name?: unknown; role?: unknown; rule?: unknown; account?: unknown }

/** The account a row names, as a GHII of this node that exists; null for none. */
async function accountOf(deps: VerificationDeps, raw: unknown): Promise<string | null> {
  const v = text(raw, 200);
  if (!v) return null;
  const ghii = v.includes('@') ? v : `${v}@${deps.config.nodeId}`;
  if (ghii.includes('#') || !ghii.endsWith(`@${deps.config.nodeId}`) || !await deps.storage.getGHII(ghii)) {
    throw new CompanyError('ACCOUNT_NOT_FOUND', 400, `No person on this server has the account "${v}". Give the person's account name here, or leave it empty.`);
  }
  return ghii;
}

/**
 * The owner confirms the signatories, in person. `rows` is the whole list as the person wants it:
 * the proposal's rows, corrected, with rows removed or typed in. It replaces the list.
 */
export async function confirmSignatories(deps: VerificationDeps, caller: CallerContext, companyId: string, body: { proposal_id?: unknown; signatories?: unknown }): Promise<{ company: CompanyRecord; signatories: CompanySignatories }> {
  const company = await requireOwnCompany(deps.storage, caller.ownerGhii, companyId);
  requirePerson(caller, 'Confirming who may sign for the company');
  const rows = Array.isArray(body.signatories) ? body.signatories as ConfirmRow[] : [];
  if (!rows.length) throw new CompanyError('INVALID_INPUT', 400, 'Name at least one signatory, or discard the proposal.');
  if (rows.length > MAX_SIGNATORIES) throw new CompanyError('INVALID_INPUT', 400, `A company has at most ${MAX_SIGNATORIES} signatories here.`);
  const checked: { name: string; role: string | null; rule: SignatoryRule; account: string | null }[] = [];
  for (const r of rows) {
    const name = text(r?.name, 200);
    const rule = ruleOf(r?.rule);
    if (!name || name.length < 2 || !rule) throw new CompanyError('INVALID_INPUT', 400, 'Each signatory has a name and a rule: "alone" or "together".');
    checked.push({ name, role: text(r?.role, 200), rule, account: await accountOf(deps, r?.account) });
  }
  const linked = checked.map(c => c.account).filter((a): a is string => !!a);
  if (new Set(linked).size !== linked.length) throw new CompanyError('INVALID_INPUT', 400, 'Two signatories name the same account. One account is one person.');
  const accounts = linked.length ? await accountsNow(deps.storage, null, linked) : undefined;
  const signatories = await changeSignatories(deps.storage, companyId, cur => {
    const p = cur.proposal;
    if (!p || p.id !== body.proposal_id) {
      throw new CompanyError('PROPOSAL_CHANGED', 409, 'The proposal you looked at is not the one that waits now. Open the company again and confirm the proposal that is there.');
    }
    const now = new Date().toISOString();
    const list: CompanySignatory[] = checked.map(c => {
      // A row the model read and the person left as it was names the model; a typed or changed row names nobody.
      const asRead = p.entries.some(e => comparableName(e.name) === comparableName(c.name) && e.rule === c.rule);
      return {
        id: `sg-${randomUUID().slice(0, 13)}`, name: c.name, role: c.role, rule: c.rule, account: c.account, ...(c.account ? { linkedAt: now } : {}),
        source: { kind: 'trade-register-extract', storageKey: p.storageKey, sha256: p.sha256, extractDate: p.extractDate },
        proposedBy: asRead ? p.readBy : null, confirmedBy: caller.ownerGhii, confirmedAt: now,
      };
    });
    return { list, proposal: null };
  }, accounts);
  await tellSignatoriesShown(deps.storage, company);
  return { company, signatories };
}

/** Throw the waiting proposal away. The list stays as it is. */
export async function discardProposal(deps: VerificationDeps, caller: CallerContext, companyId: string): Promise<{ company: CompanyRecord; signatories: CompanySignatories }> {
  const company = await requireOwnCompany(deps.storage, caller.ownerGhii, companyId);
  const signatories = await changeSignatories(deps.storage, companyId, cur => ({ ...cur, proposal: null }));
  return { company, signatories };
}

/** Take one person off the list, in person. */
export async function removeSignatory(deps: VerificationDeps, caller: CallerContext, companyId: string, signatoryId: string): Promise<{ company: CompanyRecord; signatories: CompanySignatories }> {
  const company = await requireOwnCompany(deps.storage, caller.ownerGhii, companyId);
  requirePerson(caller, 'Removing a signatory');
  const signatories = await changeSignatories(deps.storage, companyId, cur => {
    if (!cur.list.some(s => s.id === signatoryId)) throw new CompanyError('NOT_FOUND', 404, 'No such signatory on this company.');
    return { ...cur, list: cur.list.filter(s => s.id !== signatoryId) };
  });
  return { company, signatories };
}

/** Say which account on this server a signatory is, or that they have none, in person. */
export async function linkSignatoryAccount(deps: VerificationDeps, caller: CallerContext, companyId: string, signatoryId: string, account: unknown): Promise<{ company: CompanyRecord; signatories: CompanySignatories }> {
  const company = await requireOwnCompany(deps.storage, caller.ownerGhii, companyId);
  requirePerson(caller, 'Saying which account a signatory uses');
  const ghii = await accountOf(deps, account);
  const accounts = ghii ? await accountsNow(deps.storage, null, [ghii]) : undefined;
  const signatories = await changeSignatories(deps.storage, companyId, cur => {
    if (!cur.list.some(s => s.id === signatoryId)) throw new CompanyError('NOT_FOUND', 404, 'No such signatory on this company.');
    if (ghii && cur.list.some(s => s.id !== signatoryId && s.account === ghii)) {
      throw new CompanyError('INVALID_INPUT', 400, 'Another signatory already names this account. One account is one person.');
    }
    const now = new Date().toISOString();
    return { ...cur, list: cur.list.map(s => (s.id === signatoryId ? { ...s, account: ghii, linkedAt: ghii ? now : undefined } : s)) };
  }, accounts);
  return { company, signatories };
}

/**
 * Take an erased account off every company's list: the signatory stays, with no account. The name is
 * released for reuse, so the entry would name its next holder. Runs inside the erasure's transaction and
 * waits for no lock there. The owner's change of the same list at the same moment holds too, whichever
 * comes first (changeSignatories), and a link counts at its use only for the account that was there when
 * it was made (docsign/internal/company-signing.ts).
 */
export async function releaseSignatoryAccount(storage: Storage, ghii: string): Promise<number> {
  const PAGE = 500;
  let released = 0;
  for (let offset = 0; ; offset += PAGE) {
    const page = await storage.listCompanies({ limit: PAGE, offset });
    for (const { id } of page) {
      let found = false;
      await changeSignatories(storage, id, cur => {
        found = cur.list.some(s => s.account === ghii);
        return found ? { ...cur, list: cur.list.map(s => (s.account === ghii ? { ...s, account: null, linkedAt: undefined } : s)) } : UNCHANGED;
      });
      if (found) released += 1;
    }
    if (page.length < PAGE) return released;
  }
}

/**
 * Show the confirmed signatories to an obliged organisation that looks the company up by its business id, or
 * stop showing them (signatory-lookup.ts). The owner, or an agent with company:write. The list stays as it is.
 */
export async function setSignatoriesShown(deps: VerificationDeps, caller: CallerContext, companyId: string, shown: boolean): Promise<{ company: CompanyRecord }> {
  const company = await requireOwnCompany(deps.storage, caller.ownerGhii, companyId);
  await switchSignatoryLookup(deps.storage, company, caller.principal, shown);
  return { company };
}
