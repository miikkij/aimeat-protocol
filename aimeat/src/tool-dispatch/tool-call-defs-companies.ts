/**
 * @file src/tool-dispatch/tool-call-defs-companies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's companies and the two public pages on the CLI dispatch (`aimeat connect
 *   call` and `POST /local/call/<tool>`): list, register, fill in the details, choose what the
 *   company address serves, publish the company page, and publish the person's own welcome page.
 *   Thin REST proxies over /v1/companies/* (src/routes/companies.ts) and PUT /v1/portfolio/upload
 *   (src/routes/portfolio.ts), so both interfaces enforce the same rules: slug arbitration, "the
 *   front-page app must be YOURS", the page size cap.
 *
 *   Until 2026-10-12 these six tools had a handler only on the connector MCP
 *   (src/cli/connect/mcp/tools/companies.ts and portfolio.ts), so a fleet daemon and crew code could
 *   not call them. The handlers moved here unchanged in what they send; the connector MCP runs them
 *   through dispatch-tools.ts.
 * @structure companyCliTools[] — the handler table, spread by index.ts
 * @usage import { companyCliTools } from './tool-call-defs-companies.js';
 * @version-history
 *   2026-12-24 — aimeat_company_update forwards the actions signatories_show and signatories_hide to
 *     PUT /v1/companies/:id/signatories/visibility.
 *   2026-12-23 — aimeat_company_create and aimeat_company_update forward vat_status.
 *   v1.3.1 — 2026-12-06 — A comment names the verification routes at their new path (routes/company/).
 *   v1.3.0 — 2026-12-05 — aimeat_company_update forwards public_facts, booking and booking_decision, and
 *     aimeat_company_list forwards public_for (routes/company/public.ts).
 *   v1.3.0 — 2026-12-05 — aimeat_company_update forwards `action` (verify, signatories_propose,
 *     signatories_discard, statement) to the routes of routes/company-verification.ts, with
 *     storage_key and include_signatories (NextGen 2026-12 #17).
 *   v1.3.0 — 2026-12-05 — aimeat_company_list with `ai_act` → GET /v1/companies/:id/ai-act;
 *     aimeat_company_update with `ai_onboarding_reminder` → POST /v1/companies/:id/ai-act/remind.
 *   v1.2.0 — 2026-12-05 — aimeat_company_create and aimeat_company_update forward peppol_id.
 *   v1.1.1 — 2026-10-18 — aimeat_portfolio_publish without `html` lets the node answer the missing page.
 *   v1.1.0 — 2026-10-18 — aimeat_company_front_page and aimeat_portfolio_publish forward `access` (who may
 *     open the page); without `html` the welcome-page tool writes it through PUT /v1/portfolio/config (V3.10).
 *   v1.0.0 — 2026-10-12 — Moved from the connector MCP modules (wish: every MCP tool on aimeat connect serve).
 */
import type { JsonObject, ConnectCliToolDefinition } from './tool-call-helpers.js';
import { inputError, query, requiredString, optionalString, optionalNumber, optionalBoolean, withProvenanceFields } from './tool-call-helpers.js';

/** Wire name → the record field the GET returns, for the merge in aimeat_company_update. */
const RECORD_FIELD: Record<string, string> = {
    description: 'description', organism_id: 'organismId',
    business_id: 'businessId', vat_id: 'vatId', vat_status: 'vatStatus',
    street_address: 'streetAddress', postal_code: 'postalCode', city: 'city', country: 'country',
    email: 'email', phone: 'phone', iban: 'iban', bic: 'bic',
    einvoice_address: 'einvoiceAddress', einvoice_operator: 'einvoiceOperator', peppol_id: 'peppolId',
};

/** Only the keys the caller actually sent, so nothing unmentioned is carried as an empty string. */
function sentFields(input: JsonObject): JsonObject {
    const out: JsonObject = {};
    for (const wire of Object.keys(RECORD_FIELD)) {
        const v = input[wire];
        if (v !== undefined) out[wire] = v;
    }
    return out;
}

export const companyCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/companies. With `ai_act`: GET /v1/companies/:id/ai-act. With `public_for`:
        //   GET /v1/companies/:id/public, then GET /v1/companies/:id/bookings, answered together as
        //   the node MCP tool answers them.
        name: 'aimeat_company_list',
        handler: async ({ client }, input) => {
            const aiAct = optionalString(input, 'ai_act');
            if (aiAct) return client.get(`/v1/companies/${encodeURIComponent(aiAct)}/ai-act`);
            if (input.public_for === undefined) {
                return client.get(`/v1/companies${query({
                    page: optionalNumber(input, 'page'),
                    per_page: optionalNumber(input, 'per_page'),
                })}`);
            }
            const id = encodeURIComponent(requiredString(input, 'public_for'));
            const view = await client.get(`/v1/companies/${id}/public`);
            if (view.ok === false) return view;
            const bookings = await client.get(`/v1/companies/${id}/bookings${query({ limit: optionalNumber(input, 'per_page') })}`);
            // A company with no booking workspace yet has no bookings to list: the reason stands in their place.
            const listed = bookings.ok === false
                ? { not_listed: `${bookings.error?.code ?? 'ERROR'}: ${bookings.error?.message ?? ''}` }
                : (bookings.data as object);
            return { ...view, data: { company_public: view.data, ...listed } };
        },
    },
    {
        // → POST /v1/companies — the route records how the description was made (a
        //   recorded-by-route carrier in ai-provenance-carry.ts), so the declaration goes in the body.
        name: 'aimeat_company_create',
        handler: ({ client }, input) => {
            const slug = input.slug;
            return client.post('/v1/companies', withProvenanceFields({
                name: requiredString(input, 'name'),
                ...(slug ? { slug } : {}),
                ...sentFields(input),
            }, input));
        },
    },
    {
        // → GET then PUT /v1/companies/:id. PUT replaces, so the current record is read and the
        //   sent fields are merged onto it: an update that gathers details over several turns must
        //   not blank what an earlier turn set. The node MCP tool does the same merge; sending only
        //   the mentioned fields here would make the interfaces disagree in the dangerous direction
        //   (a one-field correction removing an IBAN).
        name: 'aimeat_company_update',
        handler: async ({ client }, input) => {
            const id = encodeURIComponent(requiredString(input, 'company_id'));
            // The reminder to the people without a recorded AI onboarding: it changes no detail.
            if (optionalBoolean(input, 'ai_onboarding_reminder') === true) return client.post(`/v1/companies/${id}/ai-act/remind`, {});
            // `action`: one act on the company's checked details and signatories, through its own
            // route (routes/company/company-verification.ts), alone or after the fields of the same call.
            const act = async (): Promise<Awaited<ReturnType<typeof client.get>> | null> => {
                switch (input.action) {
                    case undefined: return null;
                    case 'verify': return client.post(`/v1/companies/${id}/verification`, {});
                    case 'signatories_propose': return client.post(`/v1/companies/${id}/signatories/proposal`, { storage_key: requiredString(input, 'storage_key') });
                    case 'signatories_discard': return client.delete(`/v1/companies/${id}/signatories/proposal`);
                    case 'signatories_show':
                    case 'signatories_hide': return client.put(`/v1/companies/${id}/signatories/visibility`, { shown: input.action === 'signatories_show' });
                    case 'statement': return client.post(`/v1/companies/${id}/statement`, input.include_signatories === true ? { include_signatories: true } : {});
                    default: throw inputError('action is verify, signatories_propose, signatories_discard, signatories_show, signatories_hide or statement.');
                }
            };
            const fieldsSent = input.name !== undefined || Object.keys(sentFields(input)).length > 0;
            const publicSent = input.public_facts !== undefined || input.booking !== undefined || input.public_answers !== undefined || input.booking_decision !== undefined;
            if (input.action !== undefined && !fieldsSent && !publicSent) {
                const done = (await act())!;
                if (done.ok === false) return done;
                return { ...done, data: { updated_fields: [], action_result: { action: input.action, ...(done.data as object) } } };
            }
            const current = await client.get(`/v1/companies/${id}`);
            if (current.ok === false) return current;
            const company = ((current.data as { company?: Record<string, unknown> })?.company) ?? {};
            // The company's public side: PUT /v1/companies/:id/public and
            // POST /v1/companies/:id/bookings/:bookingId/decision, as the node MCP tool calls the same services.
            const publicSide: JsonObject = {};
            if (input.public_facts !== undefined || input.booking !== undefined || input.public_answers !== undefined) {
                const put = await client.put(`/v1/companies/${id}/public`, {
                    ...(input.public_facts !== undefined ? { public_facts: input.public_facts } : {}),
                    ...(input.booking !== undefined ? { booking: input.booking } : {}),
                    ...(input.public_answers !== undefined ? { public_answers: input.public_answers } : {}),
                });
                if (put.ok === false) return put;
                publicSide.company_public = put.data as JsonObject;
            }
            if (input.booking_decision !== undefined) {
                const d = (input.booking_decision ?? {}) as JsonObject;
                const decided = await client.post(`/v1/companies/${id}/bookings/${encodeURIComponent(String(d.booking_id ?? ''))}/decision`, {
                    decision: d.decision, ...(d.message !== undefined ? { message: d.message } : {}),
                });
                if (decided.ok === false) return decided;
                publicSide.booking_decision = decided.data as JsonObject;
            }
            // A call that carries only the public side leaves the registry record as it is.
            if (Object.keys(publicSide).length > 0 && input.name === undefined && Object.keys(sentFields(input)).length === 0) {
                const done = await act();
                if (done && done.ok === false) return done;
                return { ...current, data: { ...(current.data as object), updated_fields: [], ...publicSide, ...(done ? { action_result: { action: input.action, ...(done.data as object) } } : {}) } };
            }
            let body: JsonObject = { name: input.name ?? company.name };
            for (const [wireName, recordName] of Object.entries(RECORD_FIELD)) {
                // The description travels only when the caller wrote one: a description sent is a
                // new one, and the route records its provenance (the node keeps a field it is not sent).
                if (wireName === 'description') continue;
                const v = company[recordName];
                if (v !== undefined && v !== null) body[wireName] = v;
            }
            const patch = sentFields(input);
            Object.assign(body, patch);
            if ('description' in patch) body = withProvenanceFields(body, input);
            const resp = await client.put(`/v1/companies/${id}`, body);
            if (resp.ok === false) return resp;
            const done = await act();
            if (done && done.ok === false) return done;
            return { ...resp, data: { ...(resp.data as object), updated_fields: Object.keys(patch), ...publicSide, ...(done ? { action_result: { action: input.action, ...(done.data as object) } } : {}) } };
        },
    },
    {
        // → PUT /v1/companies/:id/front-page
        name: 'aimeat_company_front_page',
        handler: ({ client }, input) => client.put(`/v1/companies/${encodeURIComponent(requiredString(input, 'company_id'))}/front-page`, {
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.target !== undefined ? { target: input.target } : {}),
            ...(input.access !== undefined ? { access: input.access } : {}),
        }),
    },
    {
        // → PUT /v1/companies/:id/portfolio — publishes the page and points the address at it.
        name: 'aimeat_company_portfolio_publish',
        handler: ({ client }, input) => client.put(`/v1/companies/${encodeURIComponent(requiredString(input, 'company_id'))}/portfolio`, {
            html: requiredString(input, 'html'),
        }),
    },
    {
        // → PUT /v1/portfolio/upload — the person's own welcome page. The route validates the
        //   document, stores it as the owner's portfolio.html and enables the page unless `enable`
        //   is false, so the page has one rule on every interface.
        name: 'aimeat_portfolio_publish',
        //   Without `html` it changes only who may open the page: PUT /v1/portfolio/config with `access`.
        handler: ({ client }, input) => {
            const access = input.access !== undefined ? { access: input.access } : {};
            if (input.html === undefined && input.access !== undefined) return client.put('/v1/portfolio/config', access);
            // Without html the node answers the missing page itself (400), as it does on the node MCP.
            const html = input.html === undefined ? {} : { html: requiredString(input, 'html') };
            return client.put('/v1/portfolio/upload', { ...html, ...(input.enable === undefined ? {} : { enable: input.enable }), ...access });
        },
    },
];
