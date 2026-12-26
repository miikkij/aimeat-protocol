/**
 * @file src/routes/company/public.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's public agent: the public facts anyone reads, appointment booking for a
 *   person with no account, and the owner's side of both (services/company-public/).
 *
 *   WHO MAY CALL WHAT.
 *   - The public reads (facts, llms.txt, agent card, free times, a waiting booking's summary) take no
 *     credential, change nothing and call no model. They answer from the owner's public record, and
 *     503 FEATURE_DISABLED while the operator has the feature off (features.company_public, .booking).
 *   - POST …/bookings takes no credential: a session cannot exist, because the booker has no account.
 *     It stores nothing in any account's namespace; it keeps the request as a one-time value and mails
 *     the link. The limits: requests per address (this file), per company, per email address, unconfirmed
 *     ones per address and company (services/company-public/booking-store.ts), and the confirmation mails
 *     of the company's account over all its companies (services/account/limits.ts). Listed in security/open-write-exemptions.json.
 *   - POST /v1/public/bookings/confirm declares acceptCredential('booking-link'): the mailed token
 *     is the credential, verified in the auth layer, and only this route writes the booking row.
 *   - The owner's routes need a session with company:read or company:write, and the company is
 *     looked up under the caller's own account, so another owner's company answers 404.
 * @structure companyPublicRouter(config, storage) · registerCompanyOriginDocs(router, config, storage)
 * @usage router.use(companyPublicRouter(config, storage));
 * @version-history
 *   2026-12-26 — A booking request names the address it is counted to, for the limit of unconfirmed requests (portion 79).
 *   2026-12-24 — The decision names its principal, whose account's mail limit its mail takes a turn of (item 37.5).
 *   2026-12-13 — The booking decision passes who decides (the caller's inPerson): during a place stop an
 *     agent's decision answers 409 PLACE_AGENTS_STOPPED and the owner in person decides (round 2 of F-2bbf6fb531).
 *   v1.1.0 — 2026-12-05 — PUT …/public takes public_answers (the owner's switch for answering with no
 *     sign-in); the confirmation answers name the company for the confirmation page
 *     (public/views/booking-confirm.js); a confirmed booking and a decision emit `companies` to the
 *     company's owner, so the Companies page shows it without a reload.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { jsonRpcHandler } from '@a2a-js/sdk/server/express';
import { UnauthenticatedUser } from '@a2a-js/sdk/server';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { success, error } from '../../middleware/envelope.js';
import { limitCallerKey, rateLimit } from '../../middleware/rate-limit.js';
import { callerOf } from '../../middleware/caller.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { validateBody } from '../../models/schemas.js';
import { SUBDOMAIN_RE } from '../../services/subdomain/names.js';
import { emitChange } from '../../services/event-bus.js';
import { detectLocale } from '../../i18n.js';
import { loadServedProvenance, setProvenanceHeaders, envelopeMeta } from '../../services/ai/provenance-marks.js';
import {
  CompanyPublicError, featureOff, featureState, factsAsText, readPublicFactsRecord, type CompanyFacts,
} from '../../services/company-public/facts.js';
import { readSettings, bookingInfoOf } from '../../services/company-public/settings.js';
import { getCompanyPublic, setCompanyPublic } from '../../services/company-public/manage.js';
import {
  listSlots, requestBooking, describePending, confirmBooking, listBookings, decideBooking, BookingRequestSchema,
} from '../../services/company-public/booking.js';
import { getPending } from '../../services/company-public/booking-store.js';
import { companyAgentCard, companyLinks, CompanyFactsA2AHandler } from '../../services/company-public/agent-card.js';

const record = z.record(z.string().max(200), z.unknown());
const SetPublicBody = z.object({ public_facts: record.optional(), booking: record.optional(), public_answers: z.boolean().optional() }).strict();
const DecisionBody = z.object({ decision: z.enum(['accept', 'decline', 'cancel']), message: z.string().max(1000).optional() }).strict();
const ConfirmBody = z.object({ token: z.string().min(20).max(100) }).strict();

/** What the public routes answer about one company: its facts with the booking rules read live. */
interface PublicCompany { company: CompanyRecord; facts: CompanyFacts; aiProvenanceId: string | null; bookingOffered: boolean }

export function companyPublicRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };

  /** Answer a refusal of this feature as the REST envelope; anything else reaches the error handler. */
  const refuse = (res: Response, err: unknown): void => {
    if (!(err instanceof CompanyPublicError)) throw err;
    const retry = err.details?.retry_after_seconds;
    if (typeof retry === 'number') res.set('Retry-After', String(retry));
    res.status(err.status).json(error(config.nodeId, err.code, err.message, err.status, err.details));
  };

  const companyBySlug = async (req: Request): Promise<CompanyRecord | null> => {
    const slug = String(req.params.slug ?? '').toLowerCase();
    return SUBDOMAIN_RE.test(slug) ? (await storage.getCompanyBySlug(slug)) ?? null : null;
  };

  /** The company's facts for a caller with no account, or the refusal: the feature off, or no public facts. */
  const publicCompany = async (company: CompanyRecord | null): Promise<PublicCompany> => {
    const feature = featureState(config);
    if (!feature.facts) throw featureOff('facts');
    const found = company ? await readPublicFactsRecord(deps, company) : null;
    if (!company || !found) throw new CompanyPublicError('NOT_FOUND', 404, 'No company with public facts at this address.');
    // The booking rules are read from the settings and the node's switch now, never from the record's copy.
    const booking = bookingInfoOf(await readSettings(storage, company), feature.booking);
    return { company, facts: { ...found.facts, booking }, aiProvenanceId: found.aiProvenanceId, bookingOffered: booking.offered };
  };

  const textOf = (p: PublicCompany): string => {
    const links = companyLinks(deps, p.company.slug);
    return factsAsText(p.facts, { facts: links.facts, slots: links.slots, book: links.book });
  };

  // ── Public reads: no credential, nothing changed, no model called ──
  const readLimit = rateLimit({ windowMs: 60_000, max: 120, keyBy: 'ip' });

  router.get('/v1/public/companies/:slug', readLimit, async (req, res) => {
    try {
      const p = await publicCompany(await companyBySlug(req));
      // The owner's AI may have written the description: its provenance record rides out with it.
      const prov = await loadServedProvenance(storage, config, p.aiProvenanceId ?? undefined, { surface: { visibility: 'public' } });
      setProvenanceHeaders(res, prov);
      res.setHeader('Cache-Control', 'public, max-age=60');
      if (req.query.format === 'md') { res.type('text/markdown; charset=utf-8').send(textOf(p)); return; }
      const links = companyLinks(deps, p.company.slug);
      res.json(success(config.nodeId, {
        company: p.facts,
        links: { llms: links.llms, agent_card: links.card, ...(p.bookingOffered ? { slots: links.slots, book: links.book } : {}) },
      }, undefined, envelopeMeta(prov)));
    } catch (err) { refuse(res, err); }
  });

  router.get('/v1/public/companies/:slug/llms.txt', readLimit, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.type('text/plain; charset=utf-8').send(textOf(await publicCompany(await companyBySlug(req))));
    } catch (err) { refuse(res, err); }
  });

  router.get('/v1/public/companies/:slug/agent-card.json', readLimit, async (req, res) => {
    try {
      const p = await publicCompany(await companyBySlug(req));
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json(companyAgentCard(deps, p.facts, p.bookingOffered));
    } catch (err) { refuse(res, err); }
  });

  // The card's JSON-RPC interface: any message is answered with the facts (services/company-public/
  // agent-card.ts). Mounted with use(), as the node's directory interface is, because the SDK's
  // handler is a router whose own path is `/`.
  router.use('/v1/public/companies/:slug/a2a', readLimit, async (req, res, next) => {
    let p: PublicCompany;
    try { p = await publicCompany(await companyBySlug(req)); } catch (err) { refuse(res, err); return; }
    return jsonRpcHandler({
      requestHandler: new CompanyFactsA2AHandler(companyAgentCard(deps, p.facts, p.bookingOffered), p.facts, companyLinks(deps, p.company.slug)),
      legacyCompat: { enabled: true },
      userBuilder: async () => new UnauthenticatedUser(),
    })(req, res, next);
  });

  router.get('/v1/public/companies/:slug/slots', rateLimit({ windowMs: 60_000, max: 60, keyBy: 'ip' }), async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(success(config.nodeId, await listSlots(deps, await companyBySlug(req), { service: req.query.service, from: req.query.from, to: req.query.to })));
    } catch (err) { refuse(res, err); }
  });

  // ── A booking request: no credential can exist. It writes one sealed one-time value and mails the link. ──
  router.post('/v1/public/companies/:slug/bookings',
    rateLimit({ windowMs: 60 * 60_000, max: 20, keyBy: 'ip' }),
    validateBody(BookingRequestSchema, config.nodeId),
    async (req, res) => {
      try {
        const body = (req as Request & { validated: z.infer<typeof BookingRequestSchema> }).validated;
        const out = await requestBooking(deps, await companyBySlug(req), body, { locale: detectLocale(req.headers['accept-language']), network: limitCallerKey(req) });
        res.setHeader('Cache-Control', 'no-store');
        res.status(202).json(success(config.nodeId, out));
      } catch (err) { refuse(res, err); }
    });

  // ── The confirmation link. A GET only describes the waiting booking, so a mail scanner that opens
  //    the link confirms nothing; the POST carries the token as its credential and writes the row. ──
  const linkLimit = rateLimit({ windowMs: 15 * 60_000, max: 60, keyBy: 'ip' });

  router.get('/v1/public/bookings/confirm', linkLimit, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!featureState(config).booking) { refuse(res, featureOff('booking')); return; }
    const pending = await getPending(req.query.token);
    if (!pending) { res.status(404).json(error(config.nodeId, 'LINK_NOT_VALID', 'This link is not valid any more. Ask for the booking again.')); return; }
    const company = await storage.getCompany(pending.company_id);
    res.json(success(config.nodeId, { ...describePending(pending), company_name: company?.name ?? pending.slug }, [{ description: 'Confirm the booking', method: 'POST', url: '/v1/public/bookings/confirm' }]));
  });

  router.post('/v1/public/bookings/confirm', linkLimit, validateBody(ConfirmBody, config.nodeId), acceptCredential('booking-link', { config }), async (req, res) => {
    try {
      const link = credentialOf(req, 'booking-link');
      const out = await confirmBooking(deps, link.token, link.pending);
      const company = await storage.getCompany(link.pending.company_id);
      emitChange('organisms');
      emitChange('companies', link.pending.owner_ghii);
      res.status(201).json(success(config.nodeId, { ...out, company_name: company?.name ?? link.pending.slug }));
    } catch (err) { refuse(res, err); }
  });

  // ── The owner's side ──
  /** The caller's own company: another account's, and one that does not exist, are the same 404. */
  const ownCompany = async (req: Request): Promise<CompanyRecord> => {
    const caller = callerOf(req, config.nodeId, storage);
    const company = await storage.getCompany(String(req.params.id ?? ''));
    if (!company || company.ownerGhii !== caller.ownerGhii) throw new CompanyPublicError('NOT_FOUND', 404, 'Company not found');
    return company;
  };

  router.get('/v1/companies/:id/public', requireAuth(), requireScope('company:read'), async (req, res) => {
    try { res.json(success(config.nodeId, await getCompanyPublic(deps, await ownCompany(req)))); } catch (err) { refuse(res, err); }
  });

  router.put('/v1/companies/:id/public', requireAuth(), requireScope('company:write'), validateBody(SetPublicBody, config.nodeId), async (req, res) => {
    try {
      const caller = callerOf(req, config.nodeId, storage);
      // The fields by name, as the company tool sends them (aimeat_company_update: public_facts, booking, public_answers).
      const { public_facts, booking, public_answers } = req.body as z.infer<typeof SetPublicBody>;
      const out = await setCompanyPublic(deps, {
        principal: caller.principal, scopes: [...caller.scopes], roles: [...caller.roles], pipeline: 'rest.company_public',
        ...(caller.visitor ? { federated: true } : {}), ...(req.auth?.app ? { app: req.auth.app } : {}),
      }, await ownCompany(req), {
        ...(public_facts !== undefined ? { facts: public_facts } : {}), ...(booking !== undefined ? { booking } : {}),
        ...(public_answers !== undefined ? { answers: public_answers } : {}),
      });
      emitChange('companies', caller.ownerGhii);
      res.status(out.publish_request ? 202 : 200).json(success(config.nodeId, out));
    } catch (err) { refuse(res, err); }
  });

  router.get('/v1/companies/:id/bookings', requireAuth(), requireScope('company:read'), async (req, res) => {
    try {
      const limit = typeof req.query.limit === 'string' && /^\d{1,3}$/.test(req.query.limit) ? Number(req.query.limit) : undefined;
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(success(config.nodeId, await listBookings(deps, await ownCompany(req), { from: req.query.from, to: req.query.to, limit },
        { inPerson: callerOf(req, config.nodeId, storage).inPerson })));
    } catch (err) { refuse(res, err); }
  });

  router.post('/v1/companies/:id/bookings/:bookingId/decision', requireAuth(), requireScope('company:write'), validateBody(DecisionBody, config.nodeId), async (req, res) => {
    try {
      const body = (req as Request & { validated: z.infer<typeof DecisionBody> }).validated;
      const company = await ownCompany(req);
      // Who decides: the owner in person passes a place stop, an agent meets it (decided 2026-12-13).
      const caller = callerOf(req, config.nodeId, storage);
      const out = await decideBooking(deps, company, String(req.params.bookingId ?? ''), body.decision, body.message ?? null,
        { inPerson: caller.inPerson, principal: caller.principal });
      emitChange('organisms');
      emitChange('companies', company.ownerGhii);
      res.json(success(config.nodeId, out));
    } catch (err) { refuse(res, err); }
  });

  return router;
}

/**
 * A company origin's own documents: `{slug}.co.<apex>/llms.txt` and `/.well-known/agent-card.json`
 * answer with the company's public facts. Left to fall through, both paths answered with the NODE's
 * documents under the company's name. A company with no public facts, or a node with the feature
 * off, falls through as before.
 */
export function registerCompanyOriginDocs(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps = { storage, config };
  const originCompany = async (req: Request): Promise<{ facts: CompanyFacts; offered: boolean } | null> => {
    const sub = req.subdomain;
    if (!req.coOrigin || !sub || !config.coOriginEnabled || !featureState(config).facts) return null;
    const company = await storage.getCompanyBySlug(sub);
    // The same people the front page opens for: a company whose page asks for a sign-in keeps its origin closed.
    if (!company || company.frontPageAccess) return null;
    const found = await readPublicFactsRecord(deps, company);
    if (!found) return null;
    const booking = bookingInfoOf(await readSettings(storage, company), featureState(config).booking);
    return { facts: { ...found.facts, booking }, offered: booking.offered };
  };

  router.get('/llms.txt', async (req, res, next) => {
    const c = await originCompany(req);
    if (!c) return next();
    const links = companyLinks(deps, c.facts.slug);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.type('text/plain; charset=utf-8').send(factsAsText(c.facts, { facts: links.facts, slots: links.slots, book: links.book }));
  });

  router.get('/.well-known/agent-card.json', async (req, res, next) => {
    const c = await originCompany(req);
    if (!c) return next();
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json(companyAgentCard(deps, c.facts, c.offered));
  });
}
