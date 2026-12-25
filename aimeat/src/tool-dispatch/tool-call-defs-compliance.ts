/**
 * @file src/tool-dispatch/tool-call-defs-compliance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance tools in the CLI dispatch (`aimeat connect call` and
 *   POST /local/call/<tool>): the report, the register read and write, and the kept reports. Moved
 *   unchanged out of tool-call-defs-core.ts (max-file-lines) when the register tools took the records
 *   of processing of plan doc-mvlftkh9zmc9.
 * @structure compliancePart() · complianceDocKind() · complianceScopeQuery() · complianceCliTools
 * @usage import { complianceCliTools } from './tool-call-defs-compliance.js';
 * @version-history
 *   v1.6.0 — 2026-12-23 — aimeat_compliance_snapshot's mail_list, mail_set, mail_remove and mail_test
 *     call /v1/admin/compliance/report-mail.
 *   v1.5.0 — 2026-12-16 — aimeat_compliance_register_write part "usecases" with item_id and set calls
 *     PATCH /v1/admin/compliance/usecases/:id (one use case changed, added from the draft or removed).
 *   v1.4.0 — 2026-12-05 — aimeat_compliance_report forwards `section` (the AI Act status alone).
 *   v1.4.0 — 2026-12-05 — The approvals export's start forwards organism_id: the whole node's export
 *     narrowed to one organism.
 *   v1.3.0 — 2026-12-05 — aimeat_compliance_report with `approvals_export` reaches
 *     /v1/admin/compliance/approvals-export, with from, to, max_rows and lang.
 *   v1.2.0 — 2026-11-13 — The read's part "lia_draft" reaches GET /v1/compliance/lia/draft, and `lang`
 *     is forwarded on every scoped read. The parts lias, trial and contact are document kinds, and
 *     the approval of a balancing test is the PATCH of part lias.
 *   v1.1.0 — 2026-10-24 — The write sends item_id + set as PATCH /v1/compliance/docs/<kind>/<id>;
 *     scope "all" on the read rides in the scope query as before (C7.7).
 *   v1.0.0 — 2026-10-23 — Moved from tool-call-defs-core.ts; the register read and write reach
 *     /v1/compliance/catalog, /draft, /gaps and /docs/<kind> with the scope (plan doc-mvlftkh9zmc9, C7.1).
 */
import type { JsonObject, ConnectCliToolDefinition } from './tool-call-helpers.js';
import { inputError, query, requiredString, optionalString, optionalNumber, optionalBoolean, optionalRecord, requiredRecord } from './tool-call-helpers.js';
import { COMPLIANCE_DOC_KINDS } from '../tool-catalog/definitions/compliance.js';

/**
 * The compliance register's `part`, checked against the two documents that exist.
 *
 * It becomes a path segment, so an unchecked value would build a URL the route never declared and
 * the caller would read the resulting 404 as "the report is empty" rather than "you asked for
 * something that is not a thing".
 */
function compliancePart(input: JsonObject, allowDraft = false): 'draft' | 'usecases' | 'questionnaire' {
    const part = requiredString(input, 'part');
    const allowed = allowDraft ? ['draft', 'usecases', 'questionnaire'] : ['usecases', 'questionnaire'];
    if (!allowed.includes(part)) {
        throw inputError(`part has to be one of ${allowed.map(a => `"${a}"`).join(', ')}, not "${part}"`);
    }
    return part as 'draft' | 'usecases' | 'questionnaire';
}

/** A scoped compliance document's kind (plan doc-mvlftkh9zmc9), or null for an AI Act part. */
function complianceDocKind(input: JsonObject): string | null {
    const part = requiredString(input, 'part');
    return (COMPLIANCE_DOC_KINDS as readonly string[]).includes(part) ? part : null;
}

/** The scope query of a scoped compliance document, as the routes read it. */
function complianceScopeQuery(input: JsonObject, extra: Record<string, string | number | undefined> = {}): string {
    return query({
        scope: optionalString(input, 'scope'), organism_id: optionalString(input, 'organism_id'),
        app: optionalString(input, 'app'), app_owner: optionalString(input, 'app_owner'), ...extra,
    });
}

export const complianceCliTools: ConnectCliToolDefinition[] = [
    {
        // `part` is validated against the two literals rather than interpolated, because it lands in
        // a path segment. An unchecked value here would be a path the route never declared.
        name: 'aimeat_compliance_report',
        handler: ({ client }, input) => {
            // Two doors for two reports: the owner slice asks wallet:read of an agent, the whole installation
            // needs an operator account plus the exact word. Defaulting to the slice is least
            // privilege, and it is what almost every caller means.
            // With approvals_export: the whole node's approvals export (routes/owners/approvals-export.ts).
            const exp = optionalString(input, 'approvals_export');
            if (exp !== undefined) {
                const base = '/v1/admin/compliance/approvals-export';
                if (exp === 'start') {
                    const body: Record<string, unknown> = {};
                    const from = optionalString(input, 'from');
                    const to = optionalString(input, 'to');
                    const maxRows = optionalNumber(input, 'max_rows');
                    const lang = optionalString(input, 'lang');
                    const organismId = optionalString(input, 'organism_id');
                    if (organismId !== undefined) body.organism_id = organismId;
                    if (from !== undefined) body.from = from;
                    if (to !== undefined) body.to = to;
                    if (maxRows !== undefined) body.max_rows = maxRows;
                    if (lang !== undefined) body.lang = lang;
                    return client.post(base, body);
                }
                if (exp === 'cancel') return client.delete(`${base}/current`);
                if (exp === 'status') return client.get(`${base}/current`);
                throw inputError('approvals_export is start, status or cancel.');
            }
            const scope = optionalString(input, 'scope');
            const path = scope === 'node' ? '/v1/admin/compliance/report' : '/v1/compliance/report/mine';
            return client.get(`${path}${query({
                month: optionalString(input, 'month'),
                since_days: optionalNumber(input, 'since_days'),
                // One section of the node-wide report (the AI Act status); the owner slice answers 400 for it.
                section: optionalString(input, 'section'),
            })}`);
        },
    },
    {
        name: 'aimeat_compliance_register_read',
        handler: ({ client }, input) => {
            // The records of processing and the documents beside them: /v1/compliance/* with the scope.
            // since_days rides along on every part: the AI Act's draft reads it and the scoped routes
            // ignore it, and a published parameter that never leaves the process is the defect the
            // forwarding test exists for.
            const part = requiredString(input, 'part');
            // lang rides along the same way: the balancing test draft reads it, the other routes ignore it.
            const days = { since_days: optionalNumber(input, 'since_days'), lang: optionalString(input, 'lang') };
            if (part === 'catalog') return client.get(`/v1/compliance/catalog${query(days)}`);
            if (part === 'registers_draft') return client.get(`/v1/compliance/draft${complianceScopeQuery(input, days)}`);
            if (part === 'gaps') return client.get(`/v1/compliance/gaps${complianceScopeQuery(input, days)}`);
            if (part === 'lia_draft') return client.get(`/v1/compliance/lia/draft${complianceScopeQuery(input, days)}`);
            const kind = complianceDocKind(input);
            if (kind) return client.get(`/v1/compliance/docs/${kind}${complianceScopeQuery(input, days)}`);
            return client.get(`/v1/admin/compliance/${compliancePart(input, true)}${query({
                since_days: optionalNumber(input, 'since_days'),
            })}`);
        },
    },
    {
        name: 'aimeat_compliance_register_write',
        handler: ({ client }, input) => {
            const kind = complianceDocKind(input);
            if (kind) {
                const q = complianceScopeQuery(input, { dry_run: optionalBoolean(input, 'dry_run') ? 'true' : undefined });
                // item_id + set changes one entry (PATCH); value replaces the document (PUT).
                const itemId = optionalString(input, 'item_id');
                const set = optionalRecord(input, 'set');
                if (itemId !== undefined || set !== undefined) {
                    if (!itemId) throw inputError('item_id names the entry that set changes');
                    return client.patch(`/v1/compliance/docs/${kind}/${encodeURIComponent(itemId)}${q}`, { set: set ?? {} });
                }
                return client.put(`/v1/compliance/docs/${kind}${q}`, requiredRecord(input, 'value'));
            }
            // One use case of the AI Act register: item_id + set (PATCH), as on the node MCP.
            const ucItem = optionalString(input, 'item_id');
            const ucSet = optionalRecord(input, 'set');
            if (ucItem !== undefined || ucSet !== undefined) {
                if (!ucItem) throw inputError('item_id names the use case that set changes');
                if (compliancePart(input) !== 'usecases') throw inputError('item_id with set changes one use case (part "usecases"); the question set is written whole with value');
                return client.patch(
                    `/v1/admin/compliance/usecases/${encodeURIComponent(ucItem)}${optionalBoolean(input, 'dry_run') ? '?dry_run=true' : ''}`,
                    { set: ucSet ?? {} },
                );
            }
            return client.put(
                `/v1/admin/compliance/${compliancePart(input)}${optionalBoolean(input, 'dry_run') ? '?dry_run=true' : ''}`,
                requiredRecord(input, 'value'),
            );
        },
    },
    {
        name: 'aimeat_compliance_snapshot',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            if (action === 'save') {
                const sinceDays = optionalNumber(input, 'since_days');
                return client.post('/v1/admin/compliance/snapshot',
                    sinceDays === undefined ? {} : { since_days: sinceDays });
            }
            // The report by email: the operator's list of addresses (routes/admin/compliance-mail.ts).
            if (action === 'mail_list') return client.get('/v1/admin/compliance/report-mail');
            if (action === 'mail_set') {
                return client.put('/v1/admin/compliance/report-mail/recipients', {
                    email: requiredString(input, 'email'), every: optionalString(input, 'every'),
                    full: optionalBoolean(input, 'full'), lang: optionalString(input, 'lang'),
                });
            }
            if (action === 'mail_remove') return client.delete(`/v1/admin/compliance/report-mail/recipients/${encodeURIComponent(requiredString(input, 'email'))}`);
            if (action === 'mail_test') return client.post('/v1/admin/compliance/report-mail/test', { who: requiredString(input, 'email') });
            // The id is forwarded whenever it is given, rather than only when action says "read".
            // The route already branches on its presence, so gating it here would add a second
            // opinion that can only ever drop a value the caller meant — which is the exact defect
            // this dispatch table has produced three times. It goes through query(), which encodes
            // it: it is caller text landing next to a stored key.
            return client.get(`/v1/admin/compliance/reports${query({
                id: optionalString(input, 'id'),
            })}`);
        },
    },
];
