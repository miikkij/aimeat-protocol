/**
 * @file src/routes/companies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The company registry's REST surface: create a company (claiming
 *   {slug}.co.<apex>), list/read/update your own, set what the address serves, and check
 *   whether a name is free. Business rules live in services/company/company-service.ts.
 *
 *   Identity: the owner bucket behind the session (owner, their agent, or a granted app),
 *   the same resolution the finance routes use — a founder's agent manages the same
 *   companies the founder does. Absent and not-yours answer identically (404).
 *
 * @structure zod schemas · sendErr mapper · companiesRouter
 * @usage app.use(companiesRouter(config, storage)) in routes-loader
 * @version-history
 *   2026-12-26 — New PATCH /v1/companies/:id/smtp, and allow_unprotected on PUT: whether the password may go
 *     to a mail server that gives no protected connection (security review portion 79, F-2a53943bdb).
 *   2026-12-26 — New POST /v1/companies/:id/update-check: the checks of a change of several parts, with
 *     nothing stored (security review portion 78). POST /v1/companies refuses a new company past
 *     companies.max_per_owner with 409 COMPANY_LIMIT (portion 79).
 *   2026-12-26 — Deleting a company removes the record of which apps may change its public facts.
 *   2026-12-26 — An IBAN written with spaces is taken when the number itself fits.
 *   2026-12-26 — The page of an erased account's company opens for nobody, as its address does (security
 *     review portion 79, lead 1).
 *   2026-12-24 — Deleting a company removes its switch for showing the signatories.
 *   2026-12-24 — The onboarding reminder answers recently_reminded and not_sent: one reminder a person and
 *     company in seven days (security review portion 52, F-ff371686bb).
 *   2026-12-23 — PUT /v1/companies/:id/smtp answers password_needed and note when the host changed without a
 *     new password (security review portion 31, decision D4).
 *   2026-12-23 — POST and PUT /v1/companies[/:id] take vat_status.
 *   2026-12-20 — PUT /v1/companies/:id/smtp takes auth_method, entra_tenant_id, entra_client_id and
 *     client_secret: an Entra app registration signs in with XOAUTH2 instead of a password.
 *   2026-12-16 — The limit of POST /v1/companies is named ('companies.create'), so aimeat_company_create
 *     counts in it over MCP (security review portion 17, F-9a84c76d70).
 *   2026-12-15 — A node that serves no company addresses gives out none: `address` is null on every read,
 *     GET /v1/companies/available answers address null, and POST /v1/companies says the company has no
 *     public address and links the company's details instead of the page steps (seventh chat walk).
 *   2026-12-15 — POST /v1/companies answers address_shows and next_step while the address serves no page,
 *     and its next steps name PUT /v1/companies/:id/portfolio first.
 *   2026-12-10 — The rate limit reads its setting (rate_limits.companies; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   2026-12-06 — Deleting a company also removes its own sending identity, its page and the record of
 *     who may change that page, which stayed behind under the deleted company's id.
 *   2026-12-05 — GET/PUT/DELETE /v1/companies/:id/einvoice-account: the company's own account at the e-invoice
 *     operator; POST and PUT /v1/companies[/:id] take peppol_id (NextGen 2026-12 #5).
 *   2026-12-05 — Mounts the company's public agent routes (routes/company/public.ts), and deleting a
 *     company removes its public facts, booking settings and bookers' contact details first.
 *   2026-12-05 — GET /v1/companies and GET /v1/companies/:id answer each company's `verification`: its
 *     register checks, signatories and statements (routes/company-verification.ts has the writes).
 *   2026-12-05 — GET /v1/companies/:id/ai-act and POST /v1/companies/:id/ai-act/remind: the company's
 *     AI Act status and the reminder to its people without a recorded onboarding
 *     (services/compliance/ai-act-status.ts).
 *   2026-11-12 — GET and POST /v1/companies/:id/access-request: a person the front page refuses
 *     because it is opened to one organism's members asks that organism's owners for access
 *     (routes/access-request.ts).
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-18 — Who may open the front page (plan doc-mvcn6c7e4e5q, V3.10): PUT /v1/companies/:id/front-page
 *     takes `access` (anyone, signed-in, organism:<id>; `kind` may be left out to change only that), a
 *     company answers `front_page_access`, and new POST /v1/companies/:id/open answers the address with a
 *     page grant for a signed-in person the page opens for (routes/page-open.ts).
 *   2026-10-18 — PUT /v1/companies/:id/front-page and PUT /v1/companies/:id/portfolio pass the publish
 *     gate (services/company/company-publish-gate.ts): pointing an address that serves nothing at a page, by a
 *     caller the owner is asked about, stores the page, leaves the address as it is and answers 202
 *     with `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-08 — PUT /v1/companies/:id/portfolio passes the writer, so the page carries an AI-provenance record.
 *   2026-10-05 — POST and PUT /v1/companies[/:id] take ai_provenance and ai_provenance_id for the description;
 *     the service records it, and the company answers descriptionProvenanceId (secaudit 2026-10, M3
 *     follow-up; the developer's decision).
 *   2026-09-28 — /sendable leaves out a company whose organism does not admit the calling agent.
 *   v1.3.0 — 2026-08-31 — GET /v1/companies/:id/front-page/check: does the public face answer,
 *     probed server-side through safeFetch because the SPA's CSP cannot ask a foreign origin.
 *   v1.2.0 — 2026-08-08 — GET/PUT/DELETE /v1/companies/:id/portfolio: the company's own page.
 *   v1.1.0 — 2026-08-07 — GET/PUT/DELETE /v1/companies/:id/smtp: a company's own sending identity.
 *   v1.0.0 — 2026-08-07 — Company registry + co origin.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { documentText } from '../models/input-limits.js';
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope, requireRole } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { usageLimitOptions } from '../config/usage-limits.js';
import { emitChange } from '../services/event-bus.js';
import {
  createCompany, updateCompany, deleteCompany, checkSlugAvailable, companyAddress, companyAddressNextStep, slugify,
  listOwnCompanies, type CompanyProvenanceInput,
} from '../services/company/company-service.js';
import { CompanyError, requireOwnCompany } from '../services/company-record/own-company.js';
import { setCompanyFrontPageGated, publishCompanyPortfolioGated } from '../services/company/company-publish-gate.js';
import { publishAskedFields, askedStatus } from '../services/app/publish-gate.js';
import { callerOf } from '../middleware/caller.js';
import { parseDeclaredProvenanceInput } from '../services/ai/provenance-input.js';
import type { CompanyRecord } from '../models/company-schemas.js';
import {
  setCompanySmtp, setCompanySmtpProtection, getCompanySmtpPublic, deleteCompanySmtp,
} from '../services/company/company-smtp.js';
import {
  setCompanyEinvoiceAccount, getCompanyEinvoiceAccountPublic, deleteCompanyEinvoiceAccount,
} from '../services/company/company-einvoice-account.js';
import { listSendableCompanies } from '../services/outbound/company-sender-access.js';
import {
  getCompanyPortfolio, deleteCompanyPortfolio,
} from '../services/company/company-portfolio.js';
import { companyAtAddress } from '../utils/company-served.js';
import { COMPANY_PAGE_WRITERS_PREFIX } from '../services/company/company-page-key.js';
import { COMPANY_FACTS_WRITERS_PREFIX } from '../services/company/company-page-key.js';
import { checkCompanyUpdate } from '../services/company-public/update-check.js';
import { CompanyPublicError } from '../services/company-public/facts.js';
import { safeFetch } from '../utils/url-validator.js';
import { resolveIdentity, isForeignPrincipal, localAccountName } from '../utils/gaii.js';
import { parsePageAccessInput, pageAccessOf } from '../services/page/access.js';
import { answerPageOpen } from './page-open.js';
import { answerAccessRequest, answerAccessRequestState, type AccessRequestTarget } from './access-request.js';
import { companyAccessTarget } from '../services/organism-join-requests/access-targets.js';
import { validateBody } from '../models/schemas.js';
import { AccessRequestBody } from '../models/write-body-schemas.js';
import { companyPublicRouter } from './company/public.js';
import { removeCompanyPublicData } from '../services/company-public/manage.js';
import { verificationWire } from '../services/company-verification/view.js';
import { forgetSignatoryLookup } from '../services/company-verification/signatory-lookup.js';
import { companyAiActForCaller, inviteMissingToOnboarding } from '../services/compliance/ai-act-status.js';

const IdentitySchema = {
  description: z.string().max(500).nullish(),
  organism_id: z.string().max(80).nullish(),
  business_id: z.string().max(35).nullish(),
  vat_id: z.string().max(35).nullish(),
  /** 'registered' or 'not_registered'; the service checks it, as the MCP tools need the same refusal. */
  vat_status: z.string().max(20).nullish(),
  street_address: z.string().max(70).nullish(),
  postal_code: z.string().max(20).nullish(),
  city: z.string().max(70).nullish(),
  country: z.string().length(2).nullish(),
  email: z.string().email().max(200).nullish(),
  phone: z.string().max(40).nullish(),
  /** Longer than an IBAN, for the spaces people write in it; the service holds the number itself to 34. */
  iban: z.string().max(64).nullish(),
  bic: z.string().max(11).nullish(),
  einvoice_address: z.string().max(35).nullish(),
  einvoice_operator: z.string().max(35).nullish(),
  peppol_id: z.string().max(80).nullish(),
};

/** How the description was made: checked by parseDeclaredProvenanceInput, recorded by the service. */
const ProvenanceFields = {
  ai_provenance: z.unknown().optional(),
  ai_provenance_id: z.string().max(200).optional(),
};

const CreateSchema = z.object({
  name: z.string().min(2).max(140),
  slug: z.string().min(2).max(63).optional(),
  ...IdentitySchema,
  ...ProvenanceFields,
}).strict();

const UpdateSchema = z.object({
  name: z.string().min(2).max(140).optional(),
  ...IdentitySchema,
  ...ProvenanceFields,
}).strict();

/** One call that changes several parts, as aimeat_company_update names them. The services check what a part holds. */
const UpdateCheckSchema = z.object({
  update: UpdateSchema.optional(),
  public_facts: z.unknown().optional(),
  booking: z.unknown().optional(),
  public_answers: z.boolean().optional(),
  booking_decision: z.unknown().optional(),
  action: z.string().max(60).optional(),
  storage_key: z.string().max(1024).optional(),
  mail_without_protection: z.boolean().optional(),
}).strict();

/** PATCH /v1/companies/:id/smtp: the one field of the sending identity that changes alone. */
const SmtpProtectionSchema = z.object({ allow_unprotected: z.boolean() }).strict();

const SmtpSchema = z.object({
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.boolean().optional(),
  username: z.string().max(200).nullish(),
  /** Plaintext on the way in only — stored encrypted, never returned by any read. */
  password: z.string().max(400).nullish(),
  /** 'entra': an Entra ID app registration signs in with XOAUTH2 (services/company/company-smtp.ts). */
  auth_method: z.enum(['password', 'entra']).optional(),
  entra_tenant_id: z.string().max(253).nullish(),
  entra_client_id: z.string().max(64).nullish(),
  /** The app registration's client secret; plaintext on the way in only, like the password. */
  client_secret: z.string().max(400).nullish(),
  from_address: z.string().email().max(200),
  from_name: z.string().max(140).nullish(),
  reply_to: z.string().email().max(200).nullish(),
  /** Send the password also when the server gives no protected connection. Absent keeps the choice for the same host. */
  allow_unprotected: z.boolean().optional(),
}).strict();

const PortfolioSchema = z.object({
  /** The whole document. A page is small enough to send inline; the cap is portfolioMaxSizeKb. */
  html: documentText().min(1),
}).strict();

const FrontPageSchema = z.object({
  /** Omitted: the address keeps serving what it serves, and only `access` changes. */
  kind: z.enum(['app', 'portfolio', 'redirect', 'none']).optional(),
  target: z.string().max(500).optional(),
  /** Who may open the front page: anyone, signed-in or organism:<id> (services/page/access.ts). */
  access: z.string().max(120).nullable().optional(),
}).strict().refine(b => b.kind !== undefined || b.access !== undefined, { message: 'Send kind, access, or both.' });

/** Wire shape: the record plus the address it answers on and who may open it (derived, never stored). */
function withAddress(config: AimeatConfig, company: CompanyRecord): Record<string, unknown> {
  return {
    ...company, address: companyAddress(config, company), co_origin_enabled: config.coOriginEnabled,
    front_page_access: pageAccessOf(company.frontPageAccess),
  };
}

const EinvoiceAccountSchema = z.object({
  account_id: z.string().min(1).max(80),
  /** The account's API key. Absent keeps the stored one. */
  key: z.string().max(500).optional(),
}).strict();

function sendErr(res: Response, config: AimeatConfig, e: unknown): boolean {
  if (e instanceof CompanyError) {
    res.status(e.statusCode).json(error(config.nodeId, e.code, e.message));
    return true;
  }
  // The public side's refusal, which POST /v1/companies/:id/update-check gives too.
  if (e instanceof CompanyPublicError) {
    res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
    return true;
  }
  return false;
}

/** Wire names → record names. Shared by create and update, and read by both mappers below. */
const FIELD_MAP: Record<string, string> = {
  description: 'description', organism_id: 'organismId',
  business_id: 'businessId', vat_id: 'vatId', vat_status: 'vatStatus', street_address: 'streetAddress',
  postal_code: 'postalCode', city: 'city', country: 'country',
  email: 'email', phone: 'phone', iban: 'iban', bic: 'bic',
  einvoice_address: 'einvoiceAddress', einvoice_operator: 'einvoiceOperator', peppol_id: 'peppolId',
};

/**
 * The UPDATE mapper: only the keys the caller actually sent.
 *
 * updateCompany merges on `!== undefined` for every field, which is exactly right for a partial
 * update — and toInput below defeated it, because `?? null` turns "absent" into "blank this". Every
 * field of UpdateSchema is optional, so the route invited a partial update and then destroyed the
 * rest of the record: PUT with just a new name wiped the organism link, the business id, the VAT
 * id, the address, the IBAN and the e-invoicing details. The MCP tool never had this (mcp/
 * companies.ts builds its own map for the same reason, with the same comment), so the two doors
 * disagreed about what an update means.
 *
 * Found on 2026-08-23 by an app trying to write ONE field.
 */
function toUpdateInput(b: z.infer<typeof UpdateSchema>): Record<string, unknown> {
  const any = b as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (any.name !== undefined) out.name = any.name;
  for (const [wire, rec] of Object.entries(FIELD_MAP)) {
    if (any[wire] !== undefined) out[rec] = any[wire] ?? null;
  }
  return out;
}

/** The CREATE mapper: absent means null, because a new record's unset fields ARE null. */
function toInput(b: z.infer<typeof CreateSchema>): Record<string, unknown> {
  const any = b as Record<string, unknown>;
  return {
    name: any.name as string,
    slug: any.slug as string | undefined,
    description: any.description ?? null,
    organismId: any.organism_id ?? null,
    businessId: any.business_id ?? null,
    vatId: any.vat_id ?? null,
    vatStatus: any.vat_status ?? null,
    streetAddress: any.street_address ?? null,
    postalCode: any.postal_code ?? null,
    city: any.city ?? null,
    country: any.country ?? null,
    email: any.email ?? null,
    phone: any.phone ?? null,
    iban: any.iban ?? null,
    bic: any.bic ?? null,
    einvoiceAddress: any.einvoice_address ?? null,
    einvoiceOperator: any.einvoice_operator ?? null,
    peppolId: any.peppol_id ?? null,
  };
}

export function companiesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const resolve = (req: Request): string => `${req.auth!.owner}@${config.nodeId}`;
  // The company's public facts and booking (routes/company/public.ts): its own paths, none shared with a route below.
  router.use(companyPublicRouter(config, storage));

  /**
   * The description's provenance input: the WRITER (an agent's GAII, the owner's GHII in person),
   * its session words and its declaration. Undefined when the declaration does not validate, which
   * the caller answers 400.
   */
  const provenanceOf = (req: Request, body: { ai_provenance?: unknown; ai_provenance_id?: string }): CompanyProvenanceInput | { invalid: Array<{ path: string; message: string }> } => {
    const declared = parseDeclaredProvenanceInput(body.ai_provenance);
    if (!declared.ok) return { invalid: declared.violations };
    return {
      config, principal: resolveIdentity(req.auth!, config.nodeId), scopes: req.auth!.scopes, pipeline: 'rest.companies',
      ...(declared.declared ? { declared: declared.declared } : {}),
      ...(body.ai_provenance_id ? { declaredId: body.ai_provenance_id } : {}),
    };
  };
  // Claiming names is the amplification surface here (a squatter would want volume).
  // Named, so aimeat_company_create counts in the same store (mcp/area-rate-limit.ts ROUTE_LIMIT_OF_TOOL).
  const createLimit = rateLimit(usageLimitOptions(config, 'companies'), undefined, 'companies.create');

  // Is this address free? Advisory — the create call is what actually arbitrates.
  router.get('/v1/companies/available', requireAuth(), requireScope('company:read'), async (req, res) => {
    const raw = typeof req.query.slug === 'string' ? req.query.slug : (typeof req.query.name === 'string' ? slugify(req.query.name) : '');
    if (!raw) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'slug or name is required'));
      return;
    }
    const result = await checkSlugAvailable(storage, raw);
    res.json(success(config.nodeId, {
      ...result,
      address: config.coOriginEnabled && config.coHost ? `${result.slug}.${config.coHost}` : null,
    }));
  });

  /* GET /v1/companies/sendable — the companies this caller may send AS, and from which address.
   *
   * A separate read rather than a widening of GET /v1/companies, which means "the companies I
   * registered" and is relied on to mean exactly that. This answers a different question — "whose
   * name may I speak in" — and the two answers differ the moment a team shares a company: an
   * organism's active members may send as a company bound to that organism without owning it.
   *
   * It carries the from-address so a picker needs one call instead of one per company, and it
   * carries `via` so a person can see WHY a company is on their list. The password is not part of
   * any of this; `has_own_server` is the whole of what a chooser needs to know.
   *
   * Registered before /v1/companies/:id, or Express reads "sendable" as an id.
   */
  router.get('/v1/companies/sendable', requireAuth(), requireScope('company:read'), async (req, res) => {
    const rows = await listSendableCompanies(storage, resolve(req), resolveIdentity(req.auth!, config.nodeId));
    const companies = await Promise.all(rows.map(async ({ company, via }) => {
      const smtp = await storage.getCompanySmtp(company.id);
      return {
        id: company.id, name: company.name, slug: company.slug,
        organism_id: company.organismId, via,
        from_address: smtp?.fromAddress ?? null,
        from_name: smtp?.fromName ?? null,
        has_own_server: !!smtp,
      };
    }));
    res.json(success(config.nodeId, { companies }));
  });

  router.get('/v1/companies', requireAuth(), requireScope('company:read'), async (req, res) => {
    const owner = resolve(req);
    const page = Math.max(1, parseInt((req.query.page as string) ?? '1', 10) || 1);
    const perPage = Math.min(100, Math.max(1, parseInt((req.query.per_page as string) ?? '50', 10) || 50));
    const { rows, total } = await listOwnCompanies(storage, owner, page, perPage);
    // Each company with its register checks, signatories and statements (services/company-verification/view.ts).
    const companies = await Promise.all(rows.map(async (c) => ({ ...withAddress(config, c), verification: await verificationWire({ storage, config }, c) })));
    res.json(success(config.nodeId, { companies, total }, undefined, { page, per_page: perPage, total }));
  });

  router.post('/v1/companies', requireAuth(), requireScope('company:write'), createLimit, async (req, res) => {
    try {
      const parsed = CreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_COMPANY', parsed.error.message));
        return;
      }
      const provenance = provenanceOf(req, parsed.data);
      if ('invalid' in provenance) {
        res.status(400).json(error(config.nodeId, 'INVALID_PROVENANCE', 'The ai_provenance block does not validate.', undefined, { violations: provenance.invalid }));
        return;
      }
      const company = await createCompany(storage, resolve(req), toInput(parsed.data) as never, provenance, config);
      emitChange('companies', resolve(req));
      // What the reserved address shows now and the step that puts a page there. A node that serves no
      // company addresses has no page step to offer, so the one link left is the company's own details.
      const pageSteps = companyAddress(config, company)
        ? [
          { description: 'Publish the company page and point the address at it', method: 'PUT', url: `/v1/companies/${company.id}/portfolio` },
          { description: 'Set what the address serves', method: 'PUT', url: `/v1/companies/${company.id}/front-page` },
        ]
        : [{ description: 'Fill in the company\'s legal identity', method: 'PUT', url: `/v1/companies/${company.id}` }];
      res.status(201).json(success(config.nodeId, { company: withAddress(config, company), ...companyAddressNextStep(config, company) }, pageSteps));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.get('/v1/companies/:id', requireAuth(), requireScope('company:read'), async (req, res) => {
    try {
      const company = await requireOwnCompany(storage, resolve(req), req.params.id as string);
      res.json(success(config.nodeId, { company: { ...withAddress(config, company), verification: await verificationWire({ storage, config }, company) } }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // The company's AI Act status: obligation, evidence and gap, read from what the node holds
  // (services/compliance/ai-act-status.ts). The company's owner only; another owner's is 404.
  router.get('/v1/companies/:id/ai-act', requireAuth(), requireScope('company:read'), async (req, res) => {
    const out = await companyAiActForCaller({ storage, config }, callerOf(req, config.nodeId, storage), req.params.id as string);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    res.json(success(config.nodeId, { ai_act: out.status }));
  });

  // Remind the people of the company who have no recorded AI onboarding. It records nothing for them.
  router.post('/v1/companies/:id/ai-act/remind', requireAuth(), requireScope('company:write'), async (req, res) => {
    const out = await inviteMissingToOnboarding({ storage, config }, callerOf(req, config.nodeId, storage), req.params.id as string);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    res.json(success(config.nodeId, out.result));
  });

  router.put('/v1/companies/:id', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const parsed = UpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_COMPANY', parsed.error.message));
        return;
      }
      const provenance = provenanceOf(req, parsed.data);
      if ('invalid' in provenance) {
        res.status(400).json(error(config.nodeId, 'INVALID_PROVENANCE', 'The ai_provenance block does not validate.', undefined, { violations: provenance.invalid }));
        return;
      }
      const company = await updateCompany(storage, resolve(req), req.params.id as string, toUpdateInput(parsed.data) as never, provenance);
      emitChange('companies', resolve(req));
      res.json(success(config.nodeId, { company: withAddress(config, company) }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // The checks of one call that changes several parts of a company, with nothing stored: the connector's
  // aimeat_company_update asks it before its separate calls (tool-dispatch/tool-call-defs-companies.ts).
  router.post('/v1/companies/:id/update-check', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const parsed = UpdateCheckSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_COMPANY', parsed.error.message));
        return;
      }
      const { update = {}, ...parts } = parsed.data;
      const provenance = provenanceOf(req, update);
      if ('invalid' in provenance) {
        res.status(400).json(error(config.nodeId, 'INVALID_PROVENANCE', 'The ai_provenance block does not validate.', undefined, { violations: provenance.invalid }));
        return;
      }
      await checkCompanyUpdate({ storage, config }, resolve(req), callerOf(req, config.nodeId, storage), req.params.id as string, {
        ...parts, update: toUpdateInput(update) as never, provenance,
      });
      res.json(success(config.nodeId, { checked: true }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.put('/v1/companies/:id/front-page', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const parsed = FrontPageSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_FRONT_PAGE', parsed.error.message));
        return;
      }
      // Who may open the front page (V3.10), checked for the setter before any write.
      let access: string | null | undefined;
      if (parsed.data.access !== undefined) {
        const a = await parsePageAccessInput(storage, parsed.data.access, { identity: resolve(req), federated: isForeignPrincipal(req.auth) });
        if ('refusal' in a) {
          res.status(a.refusal.status).json(error(config.nodeId, a.refusal.code, a.refusal.message));
          return;
        }
        access = a.store;
      }
      // Through the publish gate (services/company/company-publish-gate.ts): pointing an address that serves
      // nothing at a page open to anyone, or opening a served page to anyone, makes it public, and a
      // caller the owner is asked about files a request for that one change.
      const { company, asked } = await setCompanyFrontPageGated({ storage, config },
        { caller: callerOf(req, config.nodeId, storage), app: req.auth?.app }, resolve(req), req.params.id as string,
        parsed.data.kind ? { kind: parsed.data.kind, target: parsed.data.target ?? '' } : null, access);
      emitChange('companies', resolve(req));
      res.status(askedStatus(asked, 200)).json(success(config.nodeId, { company: withAddress(config, company), ...publishAskedFields(asked) }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  /* POST /v1/companies/:id/open — the address that opens a front page needing a sign-in (V3.10).
   *
   * For any signed-in person, not only the company's owner: the company origin holds no session, so
   * the SPA page /v1/app-open asks here with the person's session and goes to the address answered,
   * which carries a one-hour page grant (routes/page-open.ts answerPageOpen decides). A company that
   * serves nothing, or is not active, answers 404 as its address does.
   */
  router.post('/v1/companies/:id/open', requireAuth(), requireRole('owner'), async (req, res) => {
    const company = await storage.getCompany(req.params.id as string);
    if (!companyAtAddress(company) || company.frontPage.kind === 'none') {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No page here.'));
      return;
    }
    const address = companyAddress(config, company);
    await answerPageOpen(req, res, config, storage, {
      ref: { kind: 'company', id: company.id }, access: company.frontPageAccess,
      ownerName: localAccountName(company.ownerGhii), url: address ? `${address}/` : null,
    });
  });

  /* GET and POST /v1/companies/:id/access-request — a person the front page refuses because it is
   * opened to one organism's members asks that organism's owners for access; GET says what the
   * refusal page shows them (routes/access-request.ts). The same 404 as the open route.
   */
  const frontPageAccessTarget = async (req: Request, res: Response): Promise<AccessRequestTarget | null> => {
    const target = await companyAccessTarget(storage, req.params.id as string);
    if (!target) res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No page here.'));
    return target;
  };
  router.get('/v1/companies/:id/access-request', requireAuth(), requireRole('agent'), requireScope('social:write'), async (req, res) => {
    const target = await frontPageAccessTarget(req, res);
    if (target) await answerAccessRequestState(req, res, config, storage, target);
  });
  router.post('/v1/companies/:id/access-request', requireAuth(), requireRole('agent'), requireScope('social:write'), validateBody(AccessRequestBody, config.nodeId), async (req, res) => {
    const target = await frontPageAccessTarget(req, res);
    if (target) await answerAccessRequest(req, res, config, storage, target);
  });

  /* GET /v1/companies/:id/front-page/check — does the public face answer?
   *
   * The browser cannot ask: the SPA's CSP (connect-src 'self') refuses every foreign origin, so
   * the reachability probe runs here, through safeFetch — the same SSRF guard every other
   * outbound call uses. A redirect front page is probed at its target, everything else at the
   * company's own address. `answers` is a network-level fact (something responded); it is not a
   * content check, and a URL the guard refuses reads as not answering, which is true for us.
   */
  const checkLimit = rateLimit(usageLimitOptions(config, 'companies', { factor: 2, windowMs: 60 * 1000 }));
  router.get('/v1/companies/:id/front-page/check', requireAuth(), requireScope('company:read'), checkLimit, async (req, res) => {
    try {
      const company = await requireOwnCompany(storage, resolve(req), req.params.id as string);
      const url = company.frontPage.kind === 'redirect' && company.frontPage.target
        ? company.frontPage.target
        : companyAddress(config, company);
      if (!url) {
        res.json(success(config.nodeId, { url: null, answers: null }));
        return;
      }
      let answers = false;
      try {
        await safeFetch(url, { method: 'GET', maxRedirects: 3, signal: AbortSignal.timeout(6000) });
        answers = true;
        // eslint-disable-next-line aimeat/no-silent-catch -- the rejection IS the answer this probe collects: unreachable, timed out and guard-refused all read as "does not answer", which is the state the page shows
      } catch {
        answers = false;
      }
      res.json(success(config.nodeId, { url, answers }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.delete('/v1/companies/:id', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      // What the public agent keeps for this company goes first: the public facts record, the booking
      // settings and the bookers' contact details (services/company-public/manage.ts).
      const company = await requireOwnCompany(storage, resolve(req), req.params.id as string);
      await removeCompanyPublicData(storage, company);
      // Then what is kept beside the company row under its id and has no foreign key to it: its own
      // sending identity (host, user name and encrypted password or client secret, and the token kept
      // in memory for it), the page its address served, the records of who may change that page and its
      // public facts, and the switch for showing its signatories (services/company-verification/signatory-lookup.ts).
      await deleteCompanySmtp(storage, resolve(req), company.id);
      await forgetSignatoryLookup(storage, company);
      await deleteCompanyPortfolio(storage, resolve(req), company.id);
      await storage.deleteMemory(company.ownerGhii, `${COMPANY_PAGE_WRITERS_PREFIX}${company.id}`);
      await storage.deleteMemory(company.ownerGhii, `${COMPANY_FACTS_WRITERS_PREFIX}${company.id}`);
      await deleteCompany(storage, resolve(req), company.id);
      emitChange('companies', resolve(req));
      res.json(success(config.nodeId, { removed: req.params.id }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── A company's own sending identity (outbound door) ──────────────────────

  router.get('/v1/companies/:id/smtp', requireAuth(), requireScope('company:read'), async (req, res) => {
    try {
      const smtp = await getCompanySmtpPublic(storage, resolve(req), req.params.id as string);
      res.json(success(config.nodeId, { smtp }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.put('/v1/companies/:id/smtp', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const parsed = SmtpSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_SMTP', parsed.error.message));
        return;
      }
      const b = parsed.data;
      // One field per secret: a password with the entra method, or a client secret with the password
      // method, is refused rather than stored under the other meaning.
      if ((b.auth_method === 'entra' && b.password) || (b.auth_method !== 'entra' && b.client_secret)) {
        res.status(400).json(error(config.nodeId, 'INVALID_SMTP', b.auth_method === 'entra'
          ? 'With auth_method entra, send the app registration\'s secret as client_secret; there is no password'
          : 'client_secret goes with auth_method entra; with a password sign-in send password'));
        return;
      }
      const saved = await setCompanySmtp(config, storage, resolve(req), req.params.id as string, {
        host: b.host, port: b.port, secure: b.secure,
        username: b.username ?? null, password: (b.auth_method === 'entra' ? b.client_secret : b.password) ?? undefined,
        // A password sent without a method means the password sign-in, never a client secret.
        authMethod: b.auth_method ?? (b.password ? 'password' : undefined),
        entraTenantId: b.entra_tenant_id, entraClientId: b.entra_client_id,
        fromAddress: b.from_address, fromName: b.from_name ?? null, replyTo: b.reply_to ?? null,
        allowUnprotected: b.allow_unprotected,
      });
      emitChange('companies', resolve(req));
      res.json(success(config.nodeId, { ...saved }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // Whether the password may go to a mail server without protection, with the rest of the settings as they are.
  router.patch('/v1/companies/:id/smtp', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const parsed = SmtpProtectionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_SMTP', parsed.error.message));
        return;
      }
      const smtp = await setCompanySmtpProtection(storage, resolve(req), req.params.id as string, parsed.data.allow_unprotected);
      emitChange('companies', resolve(req));
      res.json(success(config.nodeId, { smtp }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.delete('/v1/companies/:id/smtp', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      await deleteCompanySmtp(storage, resolve(req), req.params.id as string);
      emitChange('companies', resolve(req));
      res.json(success(config.nodeId, { removed: req.params.id }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── The company's own account at the e-invoice operator ───────────────────
  // The key is stored as ciphertext and answered by no read (services/company/company-einvoice-account.ts).
  router.get('/v1/companies/:id/einvoice-account', requireAuth(), requireScope('company:read'), async (req, res) => {
    try {
      res.json(success(config.nodeId, { account: await getCompanyEinvoiceAccountPublic(config, storage, resolve(req), req.params.id as string) }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.put('/v1/companies/:id/einvoice-account', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const parsed = EinvoiceAccountSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_EINVOICE_ACCOUNT', parsed.error.message));
        return;
      }
      const account = await setCompanyEinvoiceAccount(config, storage, resolve(req), req.params.id as string, {
        accountId: parsed.data.account_id, key: parsed.data.key,
      });
      emitChange('companies', resolve(req));
      res.json(success(config.nodeId, { account }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.delete('/v1/companies/:id/einvoice-account', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const account = await deleteCompanyEinvoiceAccount(config, storage, resolve(req), req.params.id as string);
      emitChange('companies', resolve(req));
      res.json(success(config.nodeId, { account }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  // ── The company's own page (front page kind 'portfolio') ──────────────────

  router.get('/v1/companies/:id/portfolio', requireAuth(), requireScope('company:read'), async (req, res) => {
    try {
      const status = await getCompanyPortfolio(storage, resolve(req), req.params.id as string);
      res.json(success(config.nodeId, { portfolio: status }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.put('/v1/companies/:id/portfolio', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const parsed = PortfolioSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_PORTFOLIO', parsed.error.message));
        return;
      }
      const { company, status, asked } = await publishCompanyPortfolioGated({ storage, config },
        { caller: callerOf(req, config.nodeId, storage), app: req.auth?.app }, resolve(req), req.params.id as string, parsed.data.html,
        { principal: resolveIdentity(req.auth!, config.nodeId), pipeline: 'rest.companies.portfolio' },
      );
      emitChange('companies', resolve(req));
      res.status(askedStatus(asked, 200)).json(success(config.nodeId, { company: withAddress(config, company), portfolio: status, ...publishAskedFields(asked) }, [
        { description: 'Open the published page', method: 'GET', url: companyAddress(config, company) ?? '/' },
      ]));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  router.delete('/v1/companies/:id/portfolio', requireAuth(), requireScope('company:write'), async (req, res) => {
    try {
      const company = await deleteCompanyPortfolio(storage, resolve(req), req.params.id as string);
      emitChange('companies', resolve(req));
      res.json(success(config.nodeId, { company: withAddress(config, company) }));
    } catch (e) {
      if (!sendErr(res, config, e)) throw e;
    }
  });

  return router;
}
