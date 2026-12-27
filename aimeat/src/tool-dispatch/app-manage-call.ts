/**
 * @file src/tool-dispatch/app-manage-call.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_app_manage for the connector MCP server and the CLI dispatch: one function
 *   both call, which checks the call against its action's field list and sends it to the node's own
 *   REST endpoint. The node MCP server calls the services those endpoints call (src/mcp/app-manage.ts
 *   and src/mcp/app-manage-members.ts), every action included, and never this function.
 *
 *   A `switch` with literal client calls, not a lookup table: check:field-reach pairs a tool with a
 *   route by the REST calls it can see, and it does not follow a table.
 * @structure appManageCall
 * @usage return out(await appManageCall(client, owner, input));
 * @version-history
 *   2026-12-24 -- visitors without a filename reads GET /v1/apps/visitors for all apps, with limit and offset.
 *   2026-12-23 -- marks forwards `analytics`.
 *   2026-12-21 -- errors without a filename reads GET /v1/apps/errors with no query: every app with errors.
 *   2026-12-21 -- legal passes the statement's facts (format statement) to PATCH /v1/apps/:filename.
 *   2026-12-20 -- errors and errors_clear: GET and DELETE /v1/apps/errors.
 *   2026-12-16 -- settings answers `listing` without the older `parked` (app-answer-listing.ts).
 *   2026-12-15 -- seo with no field reads GET /v1/apps/me/:filename/seo, the status the node MCP tool answers;
 *     it sent an empty PATCH, which the route refuses.
 *   2026-12-12 -- marks forwards `feedback`.
 *   2026-12-20 -- spec_history reaches GET /v1/apps/:owner/:filename/design-spec/history, `revision` as ?revision=.
 *   2026-12-07 -- structure_clear reaches DELETE /v1/apps/:owner/:filename/structure.
 *   2026-12-03 -- face_set reaches PUT /v1/apps/me/:filename/agent-face, which writes the face in the
 *     app owner's record; POST /v1/memory wrote an agent's own copy, which the address does not serve.
 *   2026-11-28 -- criteria_set forwards `still_hold`.
 *   2026-12-02 -- compliance calls GET .../compliance, or GET /v1/compliance/apps in pages without a filename.
 *   2026-12-01 -- products_get, products_set, purchases and sale_check call the app's product routes.
 *   2026-11-27 -- member_plan_set sends `sale`, the roles the owner sells.
 *   2026-11-27 -- spec_set forwards `confirm`.
 *   2026-11-28 -- audit forwards no `playtest`, and scenarios_set is gone, with the node's playtest.
 *   2026-11-26 -- scenarios_set reaches PUT /v1/apps/:owner/:filename/design-spec/scenarios.
 *   2026-11-26 -- freshness reaches GET /v1/apps/:owner/:filename/freshness.
 *   2026-11-26 -- criteria_set reaches PUT /v1/apps/:owner/:filename/design-spec/criteria.
 *   2026-12-16 -- move reaches POST /v1/apps/:owner/:filename/move with to.
 *   2026-11-26 -- rollback reaches POST /v1/apps/:owner/:filename/rollback with version and note.
 *   2026-11-25 -- face_set reaches POST /v1/memory with the app's agent face, a public record.
 *   2026-11-15 -- icon_upload reaches POST /v1/apps/{owner}/{app}/icon with icon or storage_key.
 *   2026-11-15 -- parties forwards limit and offset to GET .../parties, a page of the registered people.
 *   2026-11-01 -- party_stop and party_resume reach POST .../parties/{name}/stop and /resume (WP9d).
 *   2026-11-01 -- member_set forwards `party`; parties, party_remove and party_registration_set reach
 *     /v1/apps/{owner}/{app}/parties (plan doc-mvwxcas3dom3, D4).
 *   2026-10-31 -- settings forwards `screenshot_public` (secaudit2026oct31w2 round 10, W2-12).
 *   2026-11-22 -- settings forwards `tour_invite`, the switch for the guided tour's invitation.
 *   2026-11-06 -- settings forwards `about` and `about_lang` (TARGET-093).
 *   2026-10-30 -- structure_set forwards `proposals`.
 *   2026-10-29 -- structure, structure_set and plans over GET and PUT .../structure and GET /v1/app-plans.
 *   2026-10-25 -- subdomain_set forwards `origin` (secaudit2026oct22).
 *   2026-12-20 -- marks forwards `errorReports`.
 *   2026-10-18 -- marks forwards `info` and `tucked`.
 *   2026-10-17 -- settings forwards `open_to` (who may open the app).
 *   2026-10-13 -- scope_allowance and scope_allowance_remove over GET and DELETE .../scope-allowance.
 *   2026-10-12 -- settings forwards `listing` to PATCH /v1/apps/:filename.
 *   2026-10-05 -- MEMBER_ACTIONS removed: the node MCP server calls the member, plan, audit-keeping,
 *     builder and spec services directly; aimeat_app_manage calls the service in place of the route
 *     over loopback HTTP (secaudit 2026-10, M6). The connector and the CLI still send every action here.
 *   2026-10-02 -- spec, spec_set and spec_clear over GET, PUT and DELETE .../design-spec, with the
 *     member actions (the route decides who is inside the build).
 *   2026-10-02 -- builders, builder_set and builder_remove over GET, PUT and DELETE
 *     /v1/apps/:owner/:filename/dev-grants; dev_level is sent as the route's `level`.
 *   2026-10-01 -- Keeping the audit log: audit sends year as ?archive=, audit_archive and audit_keep go
 *     over their routes (and so, on the node, through the loopback with the member actions).
 *   2026-10-01 -- IAM round 2: member_set sends email and locale, members sends q, limit and offset as a query,
 *     member_plan_set sends manage_roles as manageRoles, and member_audit and member_invite_cancel
 *     reach GET .../members/audit and DELETE .../members/invites/:id.
 *   2026-10-01 -- The member actions, over the /v1/apps/:owner/:filename/members routes. Tool fields
 *     are snake_case and the routes read camelCase (expires_at -> expiresAt, roster_visibility ->
 *     rosterVisibility); an empty expires_at is sent as null, the route's "does not end".
 *   2026-09-28 -- config_get and config_set over GET and PUT /v1/apps/:owner/:filename/config.
 *   2026-09-27 -- Agent-facing texts use industry terms: door and surface became tool and interface (docs/coding-guidelines/shell-and-git.md).
 *   v1.0.0 — 2026-09-27 — Initial.
 */
import type { AimeatClient, ApiResponse } from './api-client.js';
import { checkAppManageInput, uiReadQuery } from '../tool-catalog/definitions/app-manage.js';
import { htmlFilenameOf } from '../services/app-record/app-ref.js';
import { withoutParked } from './app-answer-listing.js';

type Input = Record<string, unknown>;

/** The named fields that are present, as one body. Absent means "leave it alone". */
function pick(input: Input, fields: string[]): Input {
    const out: Input = {};
    for (const f of fields) if (input[f] !== undefined && input[f] !== null) out[f] = input[f];
    return out;
}

const enc = encodeURIComponent;

/** The named fields that are present, as a query string with its `?`, or '' when none is. */
function query(input: Input, fields: string[]): string {
    const parts = fields.filter(f => input[f] !== undefined && input[f] !== null && input[f] !== '')
        .map(f => `${f}=${enc(String(input[f]))}`);
    return parts.length ? `?${parts.join('&')}` : '';
}

/**
 * Run one aimeat_app_manage call over REST. `owner` is the caller's own account, the default for
 * every action that names an app. `extra` names parameters the interface adds itself (the
 * connector's agent_name), which the field check ignores.
 */
export async function appManageCall(client: AimeatClient, owner: string, input: Input, extra: string[] = []): Promise<ApiResponse> {
    const checked = checkAppManageInput(input, extra);
    if (!checked.ok) return { ok: false, error: { code: 'INVALID_INPUT', message: checked.message } };
    const file = enc(String(input.filename ?? ''));
    const ownerName = typeof input.owner === 'string' && input.owner ? input.owner : owner;
    const app = `/v1/apps/${enc(ownerName)}/${file}`;
    const provenance = pick(input, ['ai_provenance', 'ai_provenance_id']);

    switch (checked.action) {
        case 'settings':
            // `parked` stays an input (the older switch); the answer names the listing with `listing` alone.
            return withoutParked(await client.patch(`/v1/apps/${file}`, pick(input, ['owner', 'name', 'description', 'descriptions', 'about', 'about_lang', 'listing', 'parked', 'forkable', 'access_code', 'open_to', 'screenshot_public', 'tour_invite', 'protection'])));
        case 'seo': {
            // No field is a question: where the app stands, as the node MCP tool answers it (ownerAppSeo).
            const seo = pick(input, ['index', 'title', 'description', 'keywords', 'image', 'lang']);
            if (Object.keys(seo).length === 0) return client.get(`/v1/apps/me/${file}/seo`);
            return client.patch(`/v1/apps/${file}`, { seo });
        }
        case 'marks':
            return client.patch(`/v1/apps/${file}`, { marks: pick(input, ['badge', 'install', 'aiUse', 'info', 'tucked', 'errorReports', 'analytics', 'feedback']) });
        case 'legal': {
            // No kind is a question: `me` in the owner slot, the node resolves the account.
            if (!input.kind) return client.get(`/v1/apps/me/${file}/legal`);
            // The route records the provenance declaration itself and echoes it in the answer.
            return client.patch(`/v1/apps/${file}`, { legal: { [String(input.kind)]: pick(input, ['format', 'content', 'remove', 'conformance', 'checked', 'method', 'limitations', 'language', 'contact']) }, ...provenance });
        }
        case 'audit': {
            const year = typeof input.year === 'string' && input.year ? `&archive=${enc(input.year)}` : '';
            return client.get(`/v1/apps/me/${file}/audit?limit=${Number(input.limit ?? 50)}${year}`);
        }
        case 'audit_archive':
            return client.post(`${app}/audit/archive`, { before: input.before });
        case 'audit_keep': {
            if (input.keep === undefined || input.keep === null || input.keep === '') return client.get('/v1/audit/apps/settings');
            const raw = String(input.keep).trim().toLowerCase();
            // "all" and "default" are words; anything else is sent as the number it reads as, and the
            // route refuses what is not a whole number.
            const keep = raw === 'all' ? 'all' : raw === 'default' ? null : Number(raw);
            return client.put('/v1/audit/apps/settings', { keep });
        }
        case 'versions':
            return client.get(`${app}/versions`);
        case 'lineage':
            return client.get(`${app}/lineage`);
        case 'screenshot':
            return client.post(`${app}/screenshot/capture`, {});
        case 'screenshot_upload':
            return client.post(`${app}/screenshot`, pick(input, ['screenshot', 'screenshot_mime_type']));
        case 'screenshot_clear':
            return client.delete(`${app}/screenshot`);
        case 'icon_upload':
            return client.post(`/v1/apps/${enc(ownerName)}/${file}/icon`, pick(input, ['icon', 'storage_key']));
        case 'preview_link':
            return client.post(`${app}/draft/preview-token`, {});
        case 'visitors':
            // No app named: the statistics of every app of the account, as the route answers it.
            return client.get(`/v1/apps/visitors${query(input, ['filename', 'days', 'limit', 'offset'])}`);
        case 'visitors_measure':
            return client.put('/v1/apps/visitors/measurement', pick(input, ['filename', 'on', 'geo']));
        case 'errors':
            // No app named: every app of the account that has errors, as the route answers it.
            return client.get(file ? `/v1/apps/errors?filename=${file}` : '/v1/apps/errors');
        case 'errors_clear':
            return client.delete(`/v1/apps/errors?filename=${file}`);
        case 'ui_get':
            return client.get(`/v1/apps/${enc(owner)}/${file}/ui${uiReadQuery(input.detail)}`);
        case 'ui_set': {
            const layout = (input.layout ?? {}) as Record<string, unknown>;
            const withNote = input.note ? { ...layout, meta: { ...((layout.meta as object) ?? {}), note: input.note } } : layout;
            return client.put(`/v1/apps/${enc(owner)}/${file}/ui`, { layout: withNote, ...provenance });
        }
        case 'ui_restore':
            return client.post(`/v1/apps/${enc(owner)}/${file}/ui/restore`, { version: input.version });
        case 'face_set':
            // The face in the app owner's own record, the one the app's address serves, through the
            // service the node MCP calls (services/app/agent-face-write.ts). Always the caller's own app.
            return client.put(`/v1/apps/me/${enc(htmlFilenameOf(String(input.filename ?? '')))}/agent-face`, {
                markdown: input.markdown, ...provenance,
            });
        case 'config_get':
            return client.get(`${app}/config`);
        case 'config_set':
            return client.put(`${app}/config`, { values: input.values });
        case 'cost':
            return client.get(`/v1/apps/cost?app_id=${enc(`${ownerName}/${String(input.filename)}`)}`);
        case 'agent_deploy':
            return client.post(`${app}/agents/${enc(String(input.bundled_agent))}/deploy`, pick(input, ['runner_agent', 'organism_id']));
        case 'agent_undeploy':
            return client.post(`${app}/agents/${enc(String(input.bundled_agent))}/undeploy`, pick(input, ['runner_agent']));
        case 'agent_instances':
            return client.get(`${app}/agents/${enc(String(input.bundled_agent))}/instances`);
        case 'agent_status': {
            const runner = input.runner_agent ? `?runner_agent=${enc(String(input.runner_agent))}` : '';
            return client.get(`${app}/agents/${enc(String(input.bundled_agent))}/status${runner}`);
        }
        case 'grants':
            return client.get('/v1/app-grants');
        case 'backup_export':
            return client.get('/v1/apps/backup?to=storage');
        case 'subdomain_list':
            return client.get('/v1/admin/subdomains');
        case 'subdomain_set': {
            const sub = String(input.subdomain);
            const body: Input = pick(input, ['target', 'enabled', 'origin']);
            if (input.subdomain_kind !== undefined) body.kind = input.subdomain_kind;
            // Change it when it exists, create it when it does not: the route pair has no upsert.
            const updated = await client.patch(`/v1/admin/subdomains/${enc(sub)}`, body);
            if (updated.ok || updated.error?.code !== 'NOT_FOUND') return updated;
            return client.post('/v1/admin/subdomains', { subdomain: sub, ...body });
        }
        case 'subdomain_delete':
            return client.delete(`/v1/admin/subdomains/${enc(String(input.subdomain))}`);
        // The member paths are written out from /v1 rather than from `app`: check:field-reach reads a
        // path that starts with a computed part as no path at all, and then pairs no route with this
        // tool. Spelled out, the member routes count this tool as their twin.
        case 'members':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/members${query(input, ['q', 'limit', 'offset'])}`);
        case 'member_set': {
            const body: Input = pick(input, ['account', 'email', 'party', 'locale', 'role', 'level', 'note', 'offerings', 'days']);
            if (input.expires_at !== undefined && input.expires_at !== null) body.expiresAt = input.expires_at === '' ? null : input.expires_at;
            return client.post(`/v1/apps/${enc(ownerName)}/${file}/members`, body);
        }
        case 'parties':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/parties${query(input, ['limit', 'offset'])}`);
        case 'party_remove':
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/parties/${enc(String(input.party_name))}`);
        case 'party_stop':
            return client.post(`/v1/apps/${enc(ownerName)}/${file}/parties/${enc(String(input.party_name))}/stop`, {});
        case 'party_resume':
            return client.post(`/v1/apps/${enc(ownerName)}/${file}/parties/${enc(String(input.party_name))}/resume`, {});
        case 'party_registration_set':
            return client.put(`/v1/apps/${enc(ownerName)}/${file}/parties/registration`, pick(input, ['open', 'role']));
        case 'member_remove':
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/members/${enc(String(input.account))}`);
        case 'member_decline':
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/members/requests/${enc(String(input.account))}`);
        case 'member_dismiss':
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/members/seen/${enc(String(input.account))}`);
        case 'member_plan_get':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/members/plan`);
        case 'member_plan_set': {
            const body: Input = pick(input, ['roles', 'seats', 'terms', 'access', 'sale']);
            if (input.roster_visibility !== undefined && input.roster_visibility !== null) body.rosterVisibility = input.roster_visibility;
            if (input.manage_roles !== undefined && input.manage_roles !== null) body.manageRoles = input.manage_roles;
            return client.put(`/v1/apps/${enc(ownerName)}/${file}/members/plan`, body);
        }
        case 'products_get':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/products`);
        case 'products_set':
            return client.put(`/v1/apps/${enc(ownerName)}/${file}/products`, pick(input, ['products', 'open']));
        case 'purchases':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/purchases${query(input, ['limit', 'offset', 'status'])}`);
        case 'sale_check':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/sale-check`);
        case 'compliance':
            // No filename: every app of the owner with something open.
            if (!input.filename) {
                const page = { limit: input.limit ?? 50, ...(input.offset !== undefined ? { offset: input.offset } : {}) };
                return client.get(`/v1/compliance/apps${query(page, ['limit', 'offset'])}`);
            }
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/compliance`);
        case 'member_sweep':
            return client.post(`/v1/apps/${enc(ownerName)}/${file}/members/sweep`, {});
        case 'member_me':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/members/me`);
        case 'member_request':
            return client.post(`/v1/apps/${enc(ownerName)}/${file}/members/requests`, pick(input, ['note']));
        case 'member_audit':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/members/audit${query(input, ['limit', 'before'])}`);
        case 'member_invite_cancel':
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/members/invites/${enc(String(input.invite_id))}`);
        case 'builders':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/dev-grants`);
        case 'builder_set':
            return client.put(`/v1/apps/${enc(ownerName)}/${file}/dev-grants/${enc(String(input.account))}`,
                { level: input.dev_level, ...pick(input, ['note']) });
        case 'builder_remove':
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/dev-grants/${enc(String(input.account))}`);
        case 'spec':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/design-spec`);
        case 'spec_set':
            return client.put(`/v1/apps/${enc(ownerName)}/${file}/design-spec`, pick(input, ['markdown', 'confirm', 'expected_revision']));
        case 'spec_history':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/design-spec/history${typeof input.revision === 'number' ? `?revision=${input.revision}` : ''}`);
        case 'spec_clear':
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/design-spec`);
        case 'criteria_set':
            return client.put(`/v1/apps/${enc(ownerName)}/${file}/design-spec/criteria`, pick(input, ['criteria', 'still_hold', 'expected_revision']));
        case 'freshness':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/freshness`);
        case 'move':
            return client.post(`/v1/apps/${enc(ownerName)}/${file}/move`, pick(input, ['to']));
        case 'rollback':
            return client.post(`/v1/apps/${enc(ownerName)}/${file}/rollback`, pick(input, ['version', 'note']));
        case 'structure':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/structure`);
        case 'structure_set':
            return client.put(`/v1/apps/${enc(ownerName)}/${file}/structure`,
                pick(input, ['name', 'purpose', 'data', 'choices', 'proposals', 'now', 'expected_revision']));
        case 'structure_clear':
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/structure`);
        case 'plans':
            return client.get('/v1/app-plans');
        case 'scope_allowance':
            return client.get(`/v1/apps/${enc(ownerName)}/${file}/scope-allowance`);
        case 'scope_allowance_remove': {
            const words = Array.isArray(input.words) ? input.words.map(String).join(',') : String(input.words ?? '');
            return client.delete(`/v1/apps/${enc(ownerName)}/${file}/scope-allowance?words=${enc(words)}`);
        }
        default:
            return { ok: false, error: { code: 'INVALID_INPUT', message: `Unknown action "${checked.action}".` } };
    }
}
