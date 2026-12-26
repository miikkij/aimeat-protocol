/**
 * @file src/services/company/company-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Company lifecycle: create (slug claim), read, update, set the front page,
 *   delete. Every legality rule lives here; routes stay thin.
 *
 *   Rules encoded:
 *   - The slug is claimed by the unique index, not by a read-then-write check: two founders
 *     naming their company the same thing at the same moment cannot both win. A taken name
 *     answers 409 SLUG_TAKEN, and the availability check is advisory only (it can go stale
 *     between the check and the claim — the insert is what decides).
 *   - Reserved labels and the label shape are refused up front (the same set the apps family
 *     uses, so a company can never shadow an infrastructure host).
 *   - A front page of kind 'app' must name an app the SAME owner published: a company must
 *     not be able to point its address at someone else's app and wear it as its own.
 *   - Deleting a company frees its slug. That is deliberate: an address nobody claims should
 *     be claimable again, and the registry is not an archive.
 *
 * @structure CompanyError · slugify · createCompany · updateCompany · planCompanyUpdate · setFrontPage · resolveFrontPage ·
 *   requireOwnCompany · companyAddress · companyAddressNextStep
 * @usage const company = await createCompany(config, storage, ownerGhii, input);
 * @version-history
 *   2026-12-26 — createCompany refuses a new company past companies.max_per_owner (409 COMPANY_LIMIT;
 *     security review portion 79, F-848f8aaf49).
 *   2026-12-26 — planCompanyUpdate(): updateCompany's checks without the write (security review portion 78).
 *   2026-12-26 — A detail over its limit, a country that is no two-letter code and an email that is no address
 *     are refused (400 INVALID_COMPANY); each was cut and stored with no word (security review U8).
 *   2026-12-25 — A company is stored only while its owner's account stands, 410 ACCOUNT_GONE
 *     (services/account/late-write.ts; security review portion 60).
 *   2026-12-24 — updateCompany tells the owner once when a changed name or business id makes the confirmed
 *     signatories visible by the business id (company-verification/signatory-lookup.ts).
 *   2026-12-23 — vatStatus: whether the company is in the VAT register, checked before the write.
 *   2026-12-16 — updateCompany and setFrontPage write only what they change (storage patchCompany). Each
 *     wrote back the whole record it read, so a detail another write of the same owner changed in between
 *     went back to its old value: an IBAN, a front page, a name (portion 17). Same answers.
 *   2026-12-15 — companyAddress() answers null when the co origin is off, and companyAddressNextStep() then
 *     says the company has no public address on this node (seventh chat walk: a node that does not serve
 *     company addresses gave out one that did not resolve).
 *   2026-12-15 — companyAddressNextStep(): what an address that serves no page shows, and the step that
 *     puts a page there (sixth chat walk: a chat registered a company and left the person an empty address).
 *   2026-12-05 — peppolId: a company's Peppol participant id, checked before the write (utils/peppol-id.ts;
 *     400 INVALID_PEPPOL_ID).
 *   2026-11-20 — An app front page takes the app named without `.html` (services/app/app-ref.ts).
 *   2026-11-13 — listOwnCompanies: the page read GET /v1/companies and aimeat_company_list both call
 *     (structure programme unit 2, pure extraction).
 *   2026-10-18 — setFrontPage also writes `frontPageAccess`, who may open the front page, and keeps what
 *     the address serves when `front` is null; a new company is open to anyone (V3.10).
 *   2026-10-18 — setFrontPage's checks are resolveFrontPage (pure extraction), which the publish gate
 *     asks before it files a request (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-10 — The description's provenance record is held and stored only after the company row
 *     is written, so a SLUG_TAKEN create leaves no orphan record (secaudit 2026-10-10 I11).
 *   2026-10-08 — The description's record is minted against the owner's surface, not a public one: no
 *     public page shows it (aiprov E14).
 *   2026-10-05 — The description carries AI provenance (CompanyProvenanceInput): a declaration is refused
 *     before anything is written, and the record's id is kept on the company (secaudit 2026-10, M3
 *     follow-up; the developer's decision). The name is checked before any write on update.
 *   v1.1.1 — 2026-09-26 — setFrontPage takes both account names from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-08-08 — setFrontPage learns kind 'portfolio' and refuses it (409
 *     NO_PORTFOLIO) until a page exists, so the setting never outruns the document.
 *   v1.0.0 — 2026-08-07 — Company registry + co origin.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AiProvenanceRecordRow } from '../../storage/interface.js';
import type { CompanyRecord, CompanyPatch, NewCompanyInput, CompanyFrontPage } from '../../models/company-schemas.js';
import { VAT_STATUSES, type VatStatus } from '../../models/finance-schemas.js';
import { RESERVED_SUBDOMAINS, SUBDOMAIN_RE } from '../subdomain/names.js';
import { localAccountName } from '../../utils/gaii.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { checkPeppolId } from '../../utils/peppol-id.js';
import { AccountGoneError, accountsNow } from '../account/late-write.js';
import { takeLock } from '../ephemeral-claims.js';
import { resolveAppFilename } from '../app/app-ref.js';
import { tellSignatoriesShown } from '../company-verification/signatory-lookup.js';
import { provenanceForWrite, provenanceDeclarationRefusal, storeHeldProvenance, type DeclaredProvenance } from '../ai/provenance.js';

export class CompanyError extends Error {
  constructor(public readonly code: string, public readonly statusCode: number, message: string) {
    super(message);
    this.name = 'CompanyError';
  }
}

/** Trade name → address label. Same shape rules as an app subdomain. */
export function slugify(name: string): string {
  const base = name.toLowerCase()
    .replace(/[äå]/g, 'a').replace(/ö/g, 'o').replace(/[éè]/g, 'e')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
  return base;
}

function assertSlug(slug: string): void {
  if (!SUBDOMAIN_RE.test(slug)) {
    throw new CompanyError('INVALID_SLUG', 400,
      'The address must be 2-63 characters: lowercase letters, digits and hyphens, not starting or ending with a hyphen');
  }
  if (RESERVED_SUBDOMAINS.has(slug)) throw new CompanyError('SLUG_RESERVED', 409, `"${slug}" is reserved`);
}

/**
 * The public address a company answers on, or null when this node serves no company addresses. The
 * host is derived from the node address even where the co origin is off (config.ts), so the switch is
 * what decides: an address built from the host alone does not resolve and serves nothing.
 */
export function companyAddress(config: AimeatConfig, company: CompanyRecord): string | null {
  if (!config.coOriginEnabled || !config.coHost) return null;
  let scheme = 'https';
  let port = '';
  try {
    const base = new URL(config.baseUrl);
    scheme = base.protocol.replace(':', '');
    port = base.port ? `:${base.port}` : '';
    // eslint-disable-next-line aimeat/no-silent-catch -- an unparseable baseUrl just means the https default
  } catch { /* https, no port */ }
  return `${scheme}://${company.slug}.${config.coHost}${port}`;
}

/**
 * What a company's address shows while it serves no page, and the step that puts one there, for the
 * answer to a create. Empty when the address serves something. The address answers not-found until a
 * page is published (routes/subdomains.ts), so the AI that registered the company has to say so rather
 * than hand the person an empty address. On a node that serves no company addresses there is no address
 * to give, and the answer says that instead.
 */
export function companyAddressNextStep(config: AimeatConfig, company: CompanyRecord): { address_shows: string; next_step: string } | Record<string, never> {
  const address = companyAddress(config, company);
  if (!address) {
    return {
      address_shows: 'No public address. This server serves no company addresses, so the company has no page or address of its own here.',
      next_step: 'Tell the person the company is registered without a public address on this server. The record still holds the company\'s '
        + 'legal identity, and invoices take their seller details from it (aimeat_company_update fills it in). Do not give them an address.',
    };
  }
  if (company.frontPage.kind !== 'none') return {};
  return {
    address_shows: `Nothing yet. ${address} is reserved for this company and answers a not-found page until a page is published there.`,
    next_step: 'Ask the person what the page should show, then publish it with aimeat_company_portfolio_publish (one whole HTML page; '
      + 'it also points the address at the page), or point the address at one of their own published apps with aimeat_company_front_page kind "app".',
  };
}

/** Fetch + assert ownership. Absent and not-yours answer identically (404). */
export async function requireOwnCompany(storage: Storage, ownerGhii: string, id: string): Promise<CompanyRecord> {
  const company = await storage.getCompany(id);
  if (!company || company.ownerGhii !== ownerGhii) throw new CompanyError('NOT_FOUND', 404, 'Company not found');
  return company;
}

/**
 * One page of the owner's companies and the owner's total. GET /v1/companies and aimeat_company_list
 * both read through it; each surface clamps its own page and page size before the call.
 */
export async function listOwnCompanies(
  storage: Storage, ownerGhii: string, page: number, perPage: number,
): Promise<{ rows: CompanyRecord[]; total: number }> {
  const [rows, total] = await Promise.all([
    storage.listCompanies({ ownerGhii, limit: perPage, offset: (page - 1) * perPage }),
    storage.countCompanies({ ownerGhii }),
  ]);
  return { rows, total };
}

/** Advisory availability check — the insert is what actually arbitrates. */
export async function checkSlugAvailable(storage: Storage, slug: string): Promise<{ slug: string; available: boolean; reason?: string }> {
  const clean = slug.trim().toLowerCase();
  if (!SUBDOMAIN_RE.test(clean)) return { slug: clean, available: false, reason: 'INVALID_SLUG' };
  if (RESERVED_SUBDOMAINS.has(clean)) return { slug: clean, available: false, reason: 'SLUG_RESERVED' };
  const existing = await storage.getCompanyBySlug(clean);
  return existing ? { slug: clean, available: false, reason: 'SLUG_TAKEN' } : { slug: clean, available: true };
}

/**
 * The company's text details: the field, its name on REST and in the tools, and the most characters it
 * takes. A longer value is refused, never cut: a cut IBAN or address goes onto an invoice as if it were
 * what the person wrote. REST's own schema (routes/companies.ts) has the same limits.
 */
const DETAILS = [
  ['description', 'description', 500], ['organismId', 'organism_id', 80], ['businessId', 'business_id', 35],
  ['vatId', 'vat_id', 35], ['streetAddress', 'street_address', 70], ['postalCode', 'postal_code', 20],
  ['city', 'city', 70], ['country', 'country', 2], ['email', 'email', 200], ['phone', 'phone', 40],
  ['iban', 'iban', 34], ['bic', 'bic', 11], ['einvoiceAddress', 'einvoice_address', 35],
  ['einvoiceOperator', 'einvoice_operator', 35],
] as const;
type DetailKey = (typeof DETAILS)[number][0];

/**
 * The details the input names, checked, before anything is written. An empty value clears the field, and
 * a value the company already has passes as it is, so a detail stored before a rule can be sent back
 * with a change to another field.
 */
function detailsOf(input: Partial<NewCompanyInput>, stored?: CompanyRecord): Partial<Record<DetailKey, string | null>> {
  const out: Partial<Record<DetailKey, string | null>> = {};
  for (const [key, wire, max] of DETAILS) {
    const given = input[key];
    if (given === undefined) continue;
    const text = typeof given === 'string' ? given.trim() : '';
    out[key] = !text || text === stored?.[key] ? text || null : checkedDetail(key, wire, max, text);
  }
  return out;
}

function checkedDetail(key: DetailKey, wire: string, max: number, text: string): string {
  if (key === 'country' && !/^[A-Za-z]{2}$/.test(text)) {
    throw new CompanyError('INVALID_COMPANY', 400, `country is the two-letter code of the country, such as "FI" for Finland; you sent ${text.length} characters.`);
  }
  // The groups of four are a way to write an IBAN; the limit counts the number itself.
  const value = key === 'iban' && text.length > max ? text.replace(/\s/g, '') : text;
  if (value.length > max) {
    throw new CompanyError('INVALID_COMPANY', 400, `${wire} takes at most ${max} characters; you sent ${value.length}. Send a shorter value.`);
  }
  if (key === 'email' && !isValidEmail(value)) {
    throw new CompanyError('INVALID_COMPANY', 400, 'email is one email address, such as info@company.example.');
  }
  return value;
}

/** A Peppol participant id as stored, or null for none. A malformed one is refused (utils/peppol-id.ts). */
function peppolIdOrNull(v: string | null | undefined): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const checked = checkPeppolId(v);
  if (!checked.ok) throw new CompanyError('INVALID_PEPPOL_ID', 400, checked.message);
  return checked.value;
}

/** The VAT register status as stored, or null for not said. Any other word is refused. */
function vatStatusOrNull(v: string | null | undefined): VatStatus | null {
  const word = typeof v === 'string' ? v.trim() : '';
  if (!word) return null;
  const known = VAT_STATUSES.find((s) => s === word);
  if (!known) throw new CompanyError('INVALID_VAT_STATUS', 400, `vat_status is ${VAT_STATUSES.map((s) => `"${s}"`).join(' or ')}, or empty when it is not known.`);
  return known;
}

/**
 * Who writes a company's description and what they say about how it was made. The description is
 * the sentence the front page and the company tools show, so it carries AI provenance like a board
 * post: provenanceForWrite decides from the principal whether anything is minted (an owner typing it
 * in person is not stamped; an agent's or an app's write is), and a declaration needs provenance:write.
 */
export interface CompanyProvenanceInput {
  config: AimeatConfig;
  /** The writer's resolved identity (resolveIdentity): the owner's GHII in person, an agent's GAII. */
  principal: string;
  /** The session's own words: a declaration needs provenance:write there too. */
  scopes?: readonly string[];
  declared?: DeclaredProvenance;
  declaredId?: string;
  /** Which interface wrote it: 'rest.companies' or 'mcp.company'. */
  pipeline: string;
}

/** Refuse a declaration the writer may not make, before anything is written (invariant 14). */
async function refuseDeclaration(storage: Storage, p: CompanyProvenanceInput | undefined): Promise<void> {
  if (!p) return;
  const refusal = await provenanceDeclarationRefusal(storage, {
    principal: p.principal, declaredId: p.declaredId, declared: p.declared, enabled: p.config.aiProvenance, scopes: p.scopes,
  });
  if (refusal) throw new CompanyError(refusal.code, 403, refusal.message);
}

/**
 * The provenance record of a description about to be written, or null when there is none to record.
 * A newly minted record is pushed onto `held` and stored by the caller only after the company write
 * succeeded, so a refused write (SLUG_TAKEN) leaves no orphan record (secaudit 2026-10-10 I11).
 */
async function descriptionProvenance(
  storage: Storage, description: string | null, p: CompanyProvenanceInput | undefined, held: AiProvenanceRecordRow[],
): Promise<string | null> {
  if (!description || !p) return null;
  const id = await provenanceForWrite(storage, {
    principal: p.principal,
    scopes: p.scopes,
    content: description,
    declaredId: p.declaredId,
    declared: p.declared,
    pipeline: p.pipeline,
    // Read only by its owner today: every /v1/companies route needs a session with company:read, and
    // no public page shows the description. Minted 'public', the record claimed a label owed on a
    // surface nobody can reach; a public page that shows it decides the label when it serves it
    // (aiprov E14).
    surface: { visibility: 'owner', humanAudience: true, mediaKind: 'text' },
    labelPolicy: p.config.aiLabelPublic,
    nodeId: p.config.nodeId,
    baseUrl: p.config.baseUrl,
    enabled: p.config.aiProvenance,
    held,
  });
  return id ?? null;
}

/** How long the count of an account's companies and the new one hold their place, and how long another waits. */
const NEW_COMPANY_LOCK = { standMs: 15_000, waitMs: 10_000 };

/**
 * Store a new company while the account holds fewer than companies.max_per_owner. The count and the write
 * run one at a time per account, or companies made at the same moment all count before any is stored. An
 * account past the limit keeps what it has: only the next new one is refused. 0 is no limit.
 */
async function storeWithinLimit(storage: Storage, ownerGhii: string, max: number, store: () => Promise<void>): Promise<void> {
  if (!max) return store();
  const lock = await takeLock('company-new', ownerGhii, NEW_COMPANY_LOCK);
  if (!lock) throw new CompanyError('BUSY', 429, 'Many calls make a new company at the same moment. Try again in a few seconds. Nothing was written.');
  try {
    const held = await storage.countCompanies({ ownerGhii });
    if (held >= max) {
      throw new CompanyError('COMPANY_LIMIT', 409, `This account has ${held} companies, and one account may have ${max} on this node. `
        + 'Delete one you no longer need (DELETE /v1/companies/<id>, or the Companies page) and make this one again. The operator sets this limit (companies.max_per_owner).');
    }
    await store();
  } finally { await lock.release(); }
}

export async function createCompany(
  storage: Storage, ownerGhii: string, input: NewCompanyInput, provenance?: CompanyProvenanceInput, limits?: Pick<AimeatConfig, 'maxCompaniesPerOwner'>,
): Promise<CompanyRecord> {
  const accounts = await accountsNow(storage, ownerGhii);
  const name = (input.name ?? '').trim();
  if (name.length < 2 || name.length > 140) throw new CompanyError('INVALID_NAME', 400, 'name must be 2-140 characters');
  const slug = (input.slug?.trim().toLowerCase()) || slugify(name);
  assertSlug(slug);
  const peppolId = peppolIdOrNull(input.peppolId);
  const vatStatus = vatStatusOrNull(input.vatStatus);
  const details = detailsOf(input);

  await refuseDeclaration(storage, provenance);
  const now = new Date().toISOString();
  const description = details.description ?? null;
  const held: AiProvenanceRecordRow[] = [];
  const record: CompanyRecord = {
    id: randomUUID(), slug, ownerGhii, name,
    description,
    descriptionProvenanceId: await descriptionProvenance(storage, description, provenance, held),
    organismId: details.organismId ?? null,
    frontPage: { kind: 'none', target: '' },
    frontPageAccess: null,
    businessId: details.businessId ?? null,
    vatId: details.vatId ?? null,
    vatStatus,
    streetAddress: details.streetAddress ?? null,
    postalCode: details.postalCode ?? null,
    city: details.city ?? null,
    country: details.country ?? null,
    email: details.email ?? null,
    phone: details.phone ?? null,
    iban: details.iban ?? null,
    bic: details.bic ?? null,
    einvoiceAddress: details.einvoiceAddress ?? null,
    einvoiceOperator: details.einvoiceOperator ?? null,
    peppolId,
    status: 'active',
    createdAt: now, updatedAt: now,
  };
  try {
    await storeWithinLimit(storage, ownerGhii, limits?.maxCompaniesPerOwner ?? 0, () => accounts.write(() => storage.createCompany(record)));
  } catch (e) {
    if (e instanceof AccountGoneError || e instanceof CompanyError) throw e;
    // The unique index is the arbitration; a duplicate surfaces here and only here.
    const taken = await storage.getCompanyBySlug(slug);
    if (taken) throw new CompanyError('SLUG_TAKEN', 409, `The address "${slug}" is already taken`);
    throw e;
  }
  await storeHeldProvenance(storage, held);
  return record;
}

export async function updateCompany(storage: Storage, ownerGhii: string, id: string, input: Partial<NewCompanyInput>, provenance?: CompanyProvenanceInput): Promise<CompanyRecord> {
  const { company, patch, held } = await planCompanyUpdate(storage, ownerGhii, id, input, provenance);
  // The slug is the published address: renaming the company never silently moves it.
  await storage.patchCompany(company.id, patch);
  await storeHeldProvenance(storage, held);
  const updated = { ...company, ...patch };
  // A name or a business id that agrees with the stored register check again shows the signatories again.
  if (patch.name !== undefined || patch.businessId !== undefined) await tellSignatoriesShown(storage, updated);
  return updated;
}

/**
 * Every check of an update and what it would write, with nothing stored: updateCompany writes it, and a
 * call that changes more than the company record asks it first (company-public/update-check.ts).
 */
export async function planCompanyUpdate(
  storage: Storage, ownerGhii: string, id: string, input: Partial<NewCompanyInput>, provenance?: CompanyProvenanceInput,
): Promise<{ company: CompanyRecord; patch: CompanyPatch; held: AiProvenanceRecordRow[] }> {
  const company = await requireOwnCompany(storage, ownerGhii, id);
  const newName = input.name !== undefined ? (input.name ?? '').trim() : company.name;
  if (newName.length < 2 || newName.length > 140) throw new CompanyError('INVALID_NAME', 400, 'name must be 2-140 characters');
  const peppolId = input.peppolId !== undefined ? peppolIdOrNull(input.peppolId) : company.peppolId;
  const vatStatus = input.vatStatus !== undefined ? vatStatusOrNull(input.vatStatus) : company.vatStatus;
  // A new description gets its own record; an update that leaves it alone keeps the one it has.
  const { description: newDescription, ...details } = detailsOf(input, company);
  const descriptionChanges = newDescription !== undefined;
  if (descriptionChanges) await refuseDeclaration(storage, provenance);
  const description = descriptionChanges ? newDescription : company.description;
  const held: AiProvenanceRecordRow[] = [];
  // Only what the input names is written (storage patchCompany). Writing the whole record read
  // above put back any detail another write changed after that read: an agent setting the phone
  // number reverted the IBAN its person had just changed (portion 17).
  const patch: CompanyPatch = { ...details, updatedAt: new Date().toISOString() };
  if (input.name !== undefined) patch.name = newName;
  if (descriptionChanges) {
    patch.description = description;
    patch.descriptionProvenanceId = await descriptionProvenance(storage, description, provenance, held);
  }
  if (input.vatStatus !== undefined) patch.vatStatus = vatStatus;
  if (input.peppolId !== undefined) patch.peppolId = peppolId;
  return { company, patch, held };
}

/**
 * Sets what the company address serves. An 'app' front page must be an app THIS owner
 * published — pointing a company address at someone else's app would let it wear that
 * app as its own. `front` null keeps what the address serves. `access` is who may open the front
 * page as stored (null for anyone, services/page/access.ts, checked by the caller); undefined keeps it.
 */
export async function setFrontPage(
  storage: Storage, ownerGhii: string, id: string, front: CompanyFrontPage | null, access?: string | null,
): Promise<CompanyRecord> {
  const company = await requireOwnCompany(storage, ownerGhii, id);
  // Only the front page and its access are written (storage patchCompany), so a detail another write
  // changed after the read above keeps its new value (portion 17).
  const patch: CompanyPatch = {
    ...(front ? { frontPage: await resolveFrontPage(storage, ownerGhii, company, front) } : {}),
    ...(access !== undefined ? { frontPageAccess: access } : {}),
    updatedAt: new Date().toISOString(),
  };
  await storage.patchCompany(company.id, patch);
  return { ...company, ...patch };
}

/**
 * The front page as it would be stored, or the CompanyError that refuses it. setFrontPage's checks,
 * also asked by the publish gate before it files a request (services/company/company-publish-gate.ts).
 */
export async function resolveFrontPage(
  storage: Storage, ownerGhii: string, company: CompanyRecord, front: CompanyFrontPage,
): Promise<CompanyFrontPage> {
  const ownerBare = localAccountName(ownerGhii);

  if (front.kind === 'app') {
    const target = (front.target ?? '').trim();
    const slash = target.indexOf('/');
    if (slash <= 0 || slash === target.length - 1) {
      throw new CompanyError('INVALID_FRONT_PAGE', 400, 'An app front page is "owner/app", e.g. "alice/shop"');
    }
    const targetOwner = localAccountName(target.slice(0, slash));
    if (targetOwner !== ownerBare) {
      throw new CompanyError('FRONT_PAGE_NOT_YOURS', 403, 'The front page must be an app you published');
    }
    // `alice/shop` names `shop.html` (services/app/app-ref.ts); the stored target names the file.
    const filename = await resolveAppFilename(storage, { ownerName: ownerBare }, target.slice(slash + 1));
    const app = await storage.getAppByOwnerName(ownerBare, filename);
    if (!app) throw new CompanyError('APP_NOT_FOUND', 404, `No published app "${filename}"`);
    front = { kind: 'app', target: `${ownerBare}/${filename}` };
  } else if (front.kind === 'redirect') {
    const target = (front.target ?? '').trim();
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      throw new CompanyError('INVALID_FRONT_PAGE', 400, 'A redirect front page must be an absolute URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new CompanyError('INVALID_FRONT_PAGE', 400, 'A redirect front page must be http(s)');
    }
    front = { kind: 'redirect', target: url.toString() };
  } else if (front.kind === 'portfolio') {
    // Pointing the address at a page that was never published would serve a 404 while the
    // settings claim a page is live — so the selector refuses until there is something to serve.
    const file = await storage.getStorageFile(ownerGhii, `company/${company.id}/index.html`);
    if (!file) {
      throw new CompanyError('NO_PORTFOLIO', 409,
        'Publish the page first — there is nothing at this address to serve yet');
    }
    front = { kind: 'portfolio', target: '' };
  } else {
    front = { kind: 'none', target: '' };
  }
  return front;
}

export async function deleteCompany(storage: Storage, ownerGhii: string, id: string): Promise<void> {
  const company = await requireOwnCompany(storage, ownerGhii, id);
  await storage.deleteCompany(company.id);
}
