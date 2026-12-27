/**
 * @file companies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for the company registry — a thin layer over the same service core the
 *   REST /v1/companies routes use, so both surfaces enforce identical rules (slug arbitration,
 *   "the front-page app must be YOURS", the portfolio size cap).
 *
 *   Identity: companies belong to the OWNER, so every call resolves the agent's owner GHII and
 *   never a client-supplied id — an agent manages the same companies its owner does, and can
 *   reach no one else's. Absent and not-yours answer identically.
 *
 * @structure registerCompanyTools(mcp, storage, config, getAgentGaii, scopes, caller) — registers
 *   aimeat_company_list, _create, _update, _front_page, _portfolio_publish.
 * @usage import { registerCompanyTools } from './companies.js';
 * @version-history
 *   2026-12-26 — aimeat_company_update takes mail_without_protection (security review portion 79, F-2a53943bdb).
 *   2026-12-26 — aimeat_company_update checks every part of a call before it stores the first one
 *     (services/company-public/update-check.ts; security review portion 78).
 *   2026-12-26 — aimeat_company_list states who wrote its answer, so the bookings, which are visitors'
 *     words, carry the notice about other people's text (security review portion 79, lead 2).
 *   2026-12-26 — The owner's pages are told after each write, and of the front page and the company page
 *     too: the change went out before the write, so a page read the old record (security review portion 79).
 *   2026-12-24 — booking_decision names its principal, whose account's mail limit its mail takes a turn of (item 37.5).
 *   2026-12-24 — The onboarding reminder answers recently_reminded and not_sent: one reminder a person and
 *     company in seven days (security review portion 52, F-ff371686bb).
 *   2026-12-23 — aimeat_company_create and aimeat_company_update take vat_status, and an update writes only the
 *     fields it was sent.
 *   2026-12-15 — aimeat_company_create answers address_shows and next_step while the address serves no page.
 *   2026-12-13 — booking_decision passes who decides (the caller's inPerson): during a place stop an agent's
 *     decision is refused with PLACE_AGENTS_STOPPED and its details (round 2 of F-2bbf6fb531).
 *   2026-12-05 — aimeat_company_update takes public_facts, booking and booking_decision, and
 *     aimeat_company_list takes public_for (services/company-public/): a company's public facts and bookings.
 *   2026-12-05 — aimeat_company_update takes `action` (verify, signatories_propose, signatories_discard,
 *     statement) and aimeat_company_list answers each company's `verification` (company-verification.ts;
 *     NextGen 2026-12 #17).
 *   2026-12-05 — aimeat_company_list with `ai_act` answers a company's AI Act status, and
 *     aimeat_company_update with `ai_onboarding_reminder` reminds its people without a recorded
 *     onboarding (services/compliance/ai-act-status.ts).
 *   2026-12-05 — aimeat_company_create and aimeat_company_update take peppol_id (the Peppol participant id).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — aimeat_company_front_page takes `access` (who may open the front page; `kind` may be left
 *     out to change only that), and a company answers `front_page_access` (V3.10).
 *   2026-10-18 — aimeat_company_front_page and aimeat_company_portfolio_publish pass the publish gate
 *     (services/company/company-publish-gate.ts): an agent without publish:public pointing an address that serves
 *     nothing at a page gets `publish_request`, the page stored and the address left as it was (V4).
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-08 — aimeat_company_portfolio_publish passes the agent as the page's writer (AI provenance).
 *   2026-10-05 — aimeat_company_create and aimeat_company_update take ai_provenance and ai_provenance_id
 *     for the description and answer the record (secaudit 2026-10, M3 follow-up; the developer's decision).
 *     The update no longer sends the current description back, so only a new one gets a new record.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-08-08 — Initial: the company setup an AI chat can drive end to end.
 *   v1.0.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 */
import { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CompanyRecord, NewCompanyInput } from '../models/company-schemas.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { emitChange } from '../services/event-bus.js';
import { localAccountName } from '../utils/gaii.js';
import {
  createCompany, updateCompany, companyAddress, companyAddressNextStep, listOwnCompanies,
  type CompanyProvenanceInput,
} from '../services/company/company-service.js';
import { CompanyError, requireOwnCompany } from '../services/company-record/own-company.js';
import { toDeclaredProvenance, type AiProvenanceToolInput } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import { setCompanyFrontPageGated, publishCompanyPortfolioGated } from '../services/company/company-publish-gate.js';
import { publishAskedFields } from '../services/app/publish-gate.js';
import type { CallerContext } from '../services/caller-context.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { IDENTITY_FIELDS } from '../tool-catalog/definitions/companies.js';
import { parsePageAccessInput, pageAccessOf } from '../services/page/access.js';
import { toolError } from './tool-error.js';
import { withWriters } from './others-text-writers.js';
import { CompanyPublicError } from '../services/company-public/facts.js';
import { getCompanyPublic, setCompanyPublic } from '../services/company-public/manage.js';
import { listBookings, decideBooking } from '../services/company-public/booking.js';
import { checkCompanyUpdate } from '../services/company-public/update-check.js';
import { setCompanySmtpProtection } from '../services/company/company-smtp.js';
import { runCompanyAction, companyVerificationBlock } from './company-verification.js';
import { companyAiActForCaller, inviteMissingToOnboarding } from '../services/compliance/ai-act-status.js';

type IdentityInput = { [K in keyof typeof IDENTITY_FIELDS]?: string };

/**
 * Wire names → record names. Only keys the caller actually sent are returned, so an update
 * never blanks a field the conversation did not mention.
 */
function toRecordFields(input: IdentityInput): Record<string, string> {
    const map: Record<keyof IdentityInput, string> = {
        description: 'description', organism_id: 'organismId',
        business_id: 'businessId', vat_id: 'vatId', vat_status: 'vatStatus',
        street_address: 'streetAddress', postal_code: 'postalCode', city: 'city', country: 'country',
        email: 'email', phone: 'phone', iban: 'iban', bic: 'bic',
        einvoice_address: 'einvoiceAddress', einvoice_operator: 'einvoiceOperator', peppol_id: 'peppolId',
    };
    const out: Record<string, string> = {};
    for (const [wire, rec] of Object.entries(map)) {
        const v = input[wire as keyof IdentityInput];
        if (v !== undefined) out[rec] = v;
    }
    return out;
}

export function registerCompanyTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    /** The session's scopes: declaring how a description was made needs provenance:write there too. */
    scopes: readonly string[],
    /** The session's caller, for the publish gate a front page passes (services/company/company-publish-gate.ts). */
    caller: () => CallerContext,
): void {
    /** The description's provenance input, for the agent writing it. */
    const provenanceOf = (ai_provenance: AiProvenanceToolInput | undefined, ai_provenance_id: string | undefined): CompanyProvenanceInput => ({
        config, principal: getAgentGaii(), scopes, pipeline: 'mcp.company',
        ...(ai_provenance ? { declared: toDeclaredProvenance(ai_provenance) } : {}),
        ...(ai_provenance_id ? { declaredId: ai_provenance_id } : {}),
    });

    /** Companies belong to the OWNER — resolve the agent's owner GHII, never a client-supplied id. */
    const ownerGhii = (): string => {
        const owner = localAccountName(getAgentGaii());
        return owner.includes('@') ? owner : `${owner}@${config.nodeId}`;
    };

    /**
     * Tell the owner's open pages, after the write, as routes/companies.ts does: the companies tab reads
     * the list again when a change carries this domain (companies-tab.js).
     */
    const tellPages = (): void => emitChange('companies', ownerGhii());

    const wire = (c: CompanyRecord): Record<string, unknown> => ({
        ...c, address: companyAddress(config, c), co_origin_enabled: config.coOriginEnabled,
        front_page_access: pageAccessOf(c.frontPageAccess),
    });

    /** CompanyError carries the code the REST surface reports; keep the same words here. */
    const fail = (e: unknown): { content: { type: 'text'; text: string }[]; isError: true } => withCaughtError({
        content: [{
            type: 'text' as const,
            text: e instanceof CompanyError
                ? `${e.code}: ${e.message}`
                // A refusal of the public side carries what to send instead (the fields, a manifest) beside the sentence.
                : e instanceof CompanyPublicError
                    ? `${e.code}: ${e.message}${e.details ? ` ${JSON.stringify(e.details)}` : ''}`
                    : ((e as Error)?.message || 'Company operation failed'),
        }],
        isError: true as const,
    }, e);
    const ok = (payload: unknown): { content: { type: 'text'; text: string }[] } => ({
        content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    });
    /** The caller's own company for its public side: another account's and a missing one are the same refusal. */
    const ownPublicCompany = (id: string): Promise<CompanyRecord> => requireOwnCompany(storage, ownerGhii(), id);

    // ── aimeat_company_list ──
    mcp.registerTool(
        'aimeat_company_list',
        {
            description: descriptionFor('aimeat_company_list'),
            inputSchema: zodShapeFor('aimeat_company_list'),
            annotations: annotationsFor('aimeat_company_list'),
        },
        async ({ page, per_page, public_for, ai_act }) => {
            // One company's AI Act status instead of the list (services/compliance/ai-act-status.ts).
            if (typeof ai_act === 'string' && ai_act) {
                const out = await companyAiActForCaller({ storage, config }, caller(), ai_act);
                return out.ok ? withWriters(ok({ ai_act: out.status }), [ownerGhii()]) : toolError(out.code, out.message);
            }
            // One company's public side: GET /v1/companies/:id/public and GET /v1/companies/:id/bookings.
            if (public_for !== undefined) {
                try {
                    const company = await ownPublicCompany(public_for);
                    const view = await getCompanyPublic({ storage, config }, company);
                    // A company with no booking workspace yet has no bookings to list: the reason stands in their place.
                    const bookings = await listBookings({ storage, config }, company, { limit: per_page }, { inPerson: caller().inPerson })
                        .catch((e: unknown) => { if (e instanceof CompanyPublicError) return { not_listed: `${e.code}: ${e.message}` }; throw e; });
                    // A booking is a visitor's words, whom the node knows only by the address they gave.
                    const booked = 'bookings' in bookings && bookings.bookings.length > 0;
                    return withWriters(ok({ company_public: view, ...bookings }), booked ? [null] : [ownerGhii()]);
                } catch (e) { return fail(e); }
            }
            const p = Math.max(1, page ?? 1);
            const pp = Math.min(100, Math.max(1, per_page ?? 50));
            const { rows, total } = await listOwnCompanies(storage, ownerGhii(), p, pp);
            // Each company with its register checks, signatories and statements (company-verification.ts).
            const companies = await Promise.all(rows.map(async c => ({ ...wire(c), verification: await companyVerificationBlock({ storage, config }, c) })));
            return withWriters(ok({ companies, total, page: p, per_page: pp }), [ownerGhii()]);
        },
    );

    // ── aimeat_company_create ──
    mcp.registerTool(
        'aimeat_company_create',
        {
            description: descriptionFor('aimeat_company_create'),
            inputSchema: zodShapeFor('aimeat_company_create'),
            annotations: annotationsFor('aimeat_company_create'),
        },
        async ({ name, slug, ai_provenance, ai_provenance_id, ...identity }) => {
            try {
                const company = await createCompany(storage, ownerGhii(), {
                    name, slug, ...toRecordFields(identity as IdentityInput),
                } as never, provenanceOf(ai_provenance, ai_provenance_id), config);
                tellPages();
                // What the reserved address shows now and the step that puts a page there.
                return ok({
                    company: wire(company), ...companyAddressNextStep(config, company),
                    ...(await writeProvenanceEcho(storage, config, company.descriptionProvenanceId ?? undefined)),
                });
            } catch (e) { return fail(e); }
        },
    );

    // ── aimeat_company_update ──
    mcp.registerTool(
        'aimeat_company_update',
        {
            description: descriptionFor('aimeat_company_update'),
            inputSchema: zodShapeFor('aimeat_company_update'),
            annotations: annotationsFor('aimeat_company_update'),
        },
        async ({ company_id, name, ai_provenance, ai_provenance_id, public_facts, booking, public_answers, booking_decision, mail_without_protection, action, storage_key, include_signatories, ai_onboarding_reminder, ...identity }) => {
            // The reminder to the people without a recorded AI onboarding: it changes no detail.
            if (ai_onboarding_reminder === true) {
                const out = await inviteMissingToOnboarding({ storage, config }, caller(), company_id);
                return out.ok ? ok(out.result) : toolError(out.code, out.message);
            }
            try {
                // A register check, a signatory proposal or a statement, alone or after the fields below (company-verification.ts).
                const act = async () => {
                    if (!action) return {};
                    const action_result = await runCompanyAction({ storage, config }, caller(), company_id, { action, storage_key, include_signatories });
                    tellPages();
                    return { action_result };
                };
                const hasPublicSide = public_facts !== undefined || booking !== undefined || public_answers !== undefined || booking_decision !== undefined
                    || mail_without_protection !== undefined;
                if (action && !hasPublicSide && name === undefined && Object.keys(toRecordFields(identity as IdentityInput)).length === 0) {
                    return ok({ company: wire(await requireOwnCompany(storage, ownerGhii(), company_id)), updated_fields: [], ...(await act()) });
                }
                const patch = toRecordFields(identity as IdentityInput);
                const update = { ...(name !== undefined ? { name } : {}), ...patch } as Partial<NewCompanyInput>;
                const provenance = provenanceOf(ai_provenance, ai_provenance_id);
                // Every part of the call is checked before the first one is stored (company-public/update-check.ts).
                // `current` is the company the public side belongs to, and the answer of a call that carries only that.
                const { company: current, decision } = await checkCompanyUpdate({ storage, config }, ownerGhii(), caller(), company_id, {
                    update, provenance, public_facts, booking, public_answers, booking_decision, action, storage_key, mail_without_protection,
                });
                // The company's public side (services/company-public/): the same functions as
                // PUT /v1/companies/:id/public and POST /v1/companies/:id/bookings/:bookingId/decision.
                const publicSide: Record<string, unknown> = {};
                if (public_facts !== undefined || booking !== undefined || public_answers !== undefined) {
                    const c = caller();
                    publicSide.company_public = await setCompanyPublic({ storage, config }, {
                        principal: c.principal, scopes: [...c.scopes], roles: [...c.roles], pipeline: 'mcp.company_public',
                    }, current, {
                        ...(public_facts !== undefined ? { facts: public_facts } : {}), ...(booking !== undefined ? { booking } : {}),
                        ...(typeof public_answers === 'boolean' ? { answers: public_answers } : {}),
                    });
                    tellPages();
                }
                if (decision) {
                    // Who decides: the owner in person passes a place stop, an agent meets it (decided 2026-12-13).
                    publicSide.booking_decision = await decideBooking({ storage, config }, current, decision.booking_id, decision.decision, decision.message,
                        { inPerson: caller().inPerson, principal: caller().principal });
                    emitChange('organisms');
                    tellPages();
                }
                if (typeof mail_without_protection === 'boolean') {
                    // The same function as PATCH /v1/companies/:id/smtp; the answer never has the password.
                    publicSide.company_mail = await setCompanySmtpProtection(storage, ownerGhii(), company_id, mail_without_protection);
                    tellPages();
                }
                // A call that carries only the public side leaves the registry record as it is.
                if (Object.keys(publicSide).length > 0 && name === undefined && Object.keys(patch).length === 0) {
                    return ok({ company: wire(current), updated_fields: [], ...publicSide, ...(await act()) });
                }
                // Only what the caller sent: the service keeps a field it is not given. Sending back the
                // record read above undid a change another write stored in between, and a description it
                // IS given gets a new provenance record.
                const company = await updateCompany(storage, ownerGhii(), company_id, update, provenance);
                tellPages();
                const wroteDescription = 'description' in patch;
                return ok({
                    company: wire(company), updated_fields: Object.keys(patch),
                    ...(wroteDescription ? await writeProvenanceEcho(storage, config, company.descriptionProvenanceId ?? undefined) : {}),
                    ...publicSide,
                    ...(await act()),
                });
            } catch (e) { return fail(e); }
        },
    );

    // ── aimeat_company_front_page ──
    mcp.registerTool(
        'aimeat_company_front_page',
        {
            description: descriptionFor('aimeat_company_front_page'),
            inputSchema: zodShapeFor('aimeat_company_front_page'),
            annotations: annotationsFor('aimeat_company_front_page'),
        },
        async ({ company_id, kind, target, access: accessIn }) => {
            try {
                if (kind === undefined && accessIn === undefined) return toolError('INVALID_FRONT_PAGE', 'Send kind, access, or both.');
                // Who may open the front page (services/page/access.ts), checked for the owner before any write.
                const access = accessIn === undefined ? undefined : await parsePageAccessInput(storage, accessIn, { identity: ownerGhii() });
                if (access && 'refusal' in access) return toolError(access.refusal.code, access.refusal.message);
                // Through the publish gate, as PUT /v1/companies/:id/front-page (services/company/company-publish-gate.ts).
                const { company, asked } = await setCompanyFrontPageGated({ storage, config }, { caller: caller() },
                    ownerGhii(), company_id, kind ? { kind, target: target ?? '' } : null, access?.store);
                tellPages();
                return ok({ company: wire(company), ...publishAskedFields(asked) });
            } catch (e) { return fail(e); }
        },
    );

    // ── aimeat_company_portfolio_publish ──
    mcp.registerTool(
        'aimeat_company_portfolio_publish',
        {
            description: descriptionFor('aimeat_company_portfolio_publish'),
            inputSchema: zodShapeFor('aimeat_company_portfolio_publish'),
            annotations: annotationsFor('aimeat_company_portfolio_publish'),
        },
        async ({ company_id, html }) => {
            try {
                const { company, status, asked } = await publishCompanyPortfolioGated({ storage, config }, { caller: caller() },
                    ownerGhii(), company_id, html,
                    { principal: getAgentGaii(), pipeline: 'mcp.company_portfolio_publish' },
                );
                tellPages();
                return ok({ company: wire(company), portfolio: status, ...publishAskedFields(asked) });
            } catch (e) { return fail(e); }
        },
    );
}
