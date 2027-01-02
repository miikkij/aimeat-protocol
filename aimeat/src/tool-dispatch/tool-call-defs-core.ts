/**
 * @file src/tool-dispatch/tool-call-defs-core.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Memory, discovery, work, wallet, storage, admin, compliance, capabilities, catalogue, consent, flag, group, share, instance and knowledge connect-call tool definitions. Extracted from cli/connect/tool-call.ts to satisfy max-file-lines.
 * @structure
 *   - coreTools[] -- the shell handler table registered by tool-call.ts
 * @usage
 *   import { coreTools } from './tool-call-defs-core.js';
 * @version-history
 *   2027-01-02 -- aimeat_admin_sso_update and aimeat_capabilities_update forward an empty text, which clears
 *     the field; they kept the old value and answered success.
 *   2027-01-02 -- aimeat_memory_write sends `workspace_refs` (Core DATA-06).
 *   2026-12-30 -- aimeat_consent_grant refuses the ttl_hours the node MCP tool refuses, in the same words (security review portion 98).
 *   2026-12-29 -- aimeat_memory_restore takes `preview`: GET /v1/memory/deleted/:key, answered as the node MCP tool does.
 *   2026-12-28 -- aimeat_memory_read and aimeat_discover state an unknown writer for a record an incoming webhook
 *     wrote, for the connector MCP's others' text notice (security review portion 87).
 *   2026-12-26 -- aimeat_memory_write forwards ttl_hours null, which keeps the entry with no end (U8, C4).
 *   2026-12-25 -- aimeat_knowledge_list lists the packages of the caller's owner (knowledge-list.ts). It listed the
 *     public catalogue, so an agent did not find its owner's own packages.
 *   2026-12-25 -- The two surface layout tools moved to tool-call-defs-surface-layout.ts (max-file-lines).
 *   2026-12-25 -- aimeat_datapackage_export: format url answers the resource's address, schema and recipes and refuses a
 *     search, csv answers CSV, and a window says when it is not the whole table, as the node MCP tool.
 *   2026-12-25 -- aimeat_admin_agents: action "anchor" posts to /v1/admin/owners/:name/connector-anchor and
 *     "move_to_key" to /v1/admin/owners/:name/agents/migrate (security review, item E2.5).
 *   2026-12-24 -- aimeat_admin_owner_disable: actions profile and clear_profile, over /v1/admin/ghii/:ghii/profile
 *     (security review, item 45.1). The operator's tools on one account: tool-call-defs-admin-accounts.ts.
 *   2026-12-23 -- aimeat_datapackage_export forwards from, to, filter and orderby to the rows read.
 *   2026-12-22 — aimeat_admin_owner_disable forwards stop_paid_contracts (Jouni, 2026-12-22).
 *   2026-12-16 — aimeat_capabilities_list with network: GET /v1/federation/network-directory (federation phase C.3).
 *   2026-12-15 -- aimeat_knowledge_get reads GET /v1/knowledge/:id/entries: the package with its entries and their
 *     values, as the node MCP tool answers. GET /v1/knowledge/:id answered the manifest only.
 *   2026-12-15 -- aimeat_memory_write with `patch` sends ai_provenance and ai_provenance_id to PATCH /v1/memory/:key.
 *   2026-12-14 -- aimeat_capabilities_list reads `callable` once, with optionalBoolean, which takes true and "true";
 *     the text read beside it refused a boolean once the helpers refused a wrong type.
 *   2026-12-14 -- aimeat_datapackage_publish sends license, sources and legal_basis as `provenance`, the
 *     field the route reads, as the node MCP tool does; they were dropped at the top level.
 *   2026-12-13 -- aimeat_admin_owner_delete: a proxy over DELETE /v1/admin/owners/:name.
 *   2026-12-12 -- The app feedback tools: tool-call-defs-app-feedback.ts.
 *   2026-12-12 -- aimeat_capabilities_invoke forwards dry_run, compare_version and check_output (AI functions phase 2).
 *   2026-12-12 -- aimeat_capabilities_create and _update forward `function`; _invoke forwards `version`
 *     (AI functions phase 1).
 *   2026-12-15 -- aimeat_admin_sso_create forwards restore to POST /v1/admin/sso/connections.
 *   2026-12-05 -- aimeat_admin_sso_update forwards mcp_issuer, mcp_jwks_uri, mcp_groups, mcp_groups_claim
 *     and mcp_tenant to PUT /v1/admin/sso/connections/:id.
 *   2026-12-05 -- aimeat_admin_agents: view "inventory" reads GET /v1/admin/ai-tools (state, q, limit,
 *     cursor), action "import" posts csv to /v1/admin/ai-tools/import and action "invite" posts program
 *     and owners to /v1/admin/ai-tools/invite.
 *   2026-11-25 -- aimeat_knowledge_contribute: a proxy over POST /v1/knowledge/:id/entries (entry_key,
 *     content, model, ai_provenance, ai_provenance_id). It served a NO_HTTP_ROUTE refusal while the
 *     capability had no route.
 *   2026-11-25 -- aimeat_knowledge_create: a proxy over POST /v1/knowledge/import (package, overrides,
 *     entry_data, ai_provenance), so a fleet agent creates a knowledge package over the connector too.
 *   2026-11-15 -- aimeat_action_execute forwards input as given, so the route refuses one that is not a
 *     JSON object with a message naming the field; it was dropped in silence.
 *   2026-11-13 -- aimeat_knowledge_links forwards relation (unit 3b).
 *   2026-11-13 -- aimeat_group_create forwards default_permissions (unit 3b).
 *   2026-11-13 -- aimeat_memory_list forwards archived as ?archived=only or ?include_archived=true (unit 3b).
 *   2026-11-13 -- aimeat_consent_list forwards recipient (unit 3b).
 *   2026-11-13 -- aimeat_instance_list forwards platform (unit 3b).
 *   2026-11-13 -- aimeat_action_execute forwards callback_url to POST /v1/work/request (unit 3b).
 *   2026-11-13 -- aimeat_catalogue_directory forwards country and interests (unit 3b).
 *   2026-11-13 -- aimeat_capabilities_update forwards callable, inputSchema, outputSchema,
 *     deprecationMessage, replacedBy and the record fields to PUT /v1/capabilities/:id (unit 3b).
 *   2026-11-13 -- aimeat_capabilities_create forwards whenNotToUse and the capability record fields
 *     (copyCapabilityRecordFields) to POST /v1/capabilities (structure programme 2026-11, unit 3b).
 *   2026-11-10 -- aimeat_memory_list forwards `cursor` to GET /v1/memory ("" included: the first page).
 *   2026-11-09 -- aimeat_memory_write with `patch` proxies PATCH /v1/memory/:key (utils/memory-write-mode.ts
 *     decides value or patch); aimeat_memory_history, a proxy over GET /v1/memory/history/:key; aimeat_context_check,
 *     over GET /v1/memory/context-check/:slug.
 *   2026-11-08 -- aimeat_consent_grant sends `role` (read | write) in the POST /v1/consent body.
 *   2026-11-01 -- aimeat_consent_grant sends pinned_version, allow_url_key and terms_required as the
 *     consent's metadata, for a party recipient (plan doc-mvwxcas3dom3, D3.4).
 *   2026-11-01 -- aimeat_datapackage_withdraw: a proxy over DELETE /v1/datapackages/{owner}/{name}
 *     (plan doc-mvwxcas3dom3, D0.3).
 *   2026-10-25 -- The aimeat_admin_incident_resolve comment names an incident's entries too ("clear" /
 *     "delete" / "keep"; secaudit2026oct22); the handler is unchanged.
 *   2026-10-25 — aimeat_admin_config forwards section and q; aimeat_admin_config_set proxies PUT /v1/admin/config.
 *   2026-10-23 — The four compliance tools moved unchanged to tool-call-defs-compliance.ts (max-file-lines).
 *   2026-10-18 — The aimeat_admin_incident_resolve comment names the offered default audience caps too
 *     (plan doc-mvdipuyqraas, L5.1); the handler is unchanged.
 *   2026-10-12 — aimeat_consent_grant sends `scope` only when given, as the catalog now marks it
 *     optional (the node's default reach, Core 2026-11 AUTHZ-18).
 *   2026-10-11 — aimeat_datamap_get and aimeat_datamap_set move unchanged to
 *     tool-call-defs-data-map.ts (max-file-lines), where the two tie tools join them.
 *   2026-10-08 — aimeat_memory_write sends the `ai_provenance` declaration in the POST /v1/memory body,
 *     which records it with the write (aiprov E7).
 *   2026-10-06 — aimeat_capabilities_invoke sends its arguments as body.input, which is where the
 *     route reads them; create and update forward status; aimeat_flag_report sends targetType and
 *     targetId, the names POST /v1/flags reads (secaudit 2026-10 follow-up, Part B).
 *   2026-10-06 — aimeat_memory_write forwards expected_version, which POST /v1/memory now reads
 *     (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — aimeat_discover writes both of its paths in the call, so check:field-reach's CodeQL query
 *     sees them; the connector MCP serves it through here now (secaudit 2026-10, M3).
 *   v1.8.0 -- 2026-09-29 -- aimeat_storage_upload, _download and _delete moved to
 *     tool-call-defs-storage.ts, unchanged, when the upload took workspace_refs and this file reached
 *     the 800-line limit.
 *   v1.7.1 -- 2026-09-26 -- The aimeat_admin_incident_resolve comment names the app grants and access
 *     tokens a decision covers.
 *   v1.7.0 -- 2026-09-26 -- aimeat_admin_incident_resolve forwards `name` and `resolution`, to decide
 *     one name of the incident the move to the full identity opened.
 *   v1.6.0 -- 2026-09-06 -- Nine doors that had been dead repaired (see the commit), and the nine
 *     board entries extracted unchanged to tool-call-defs-boards.ts, which is what brought this
 *     file back under the line ceiling.
 *   v1.5.0 -- 2026-09-05 -- aimeat_admin_security_overview (GET /v1/admin/security/overview) and
 *     aimeat_admin_incident_resolve (POST .../incidents/:id/resolve), so the fleet door does not lag
 *     the node's Security page.
 *   v1.4.0 -- 2026-09-03 -- The six skill entries moved to tool-call-defs-skills.ts unchanged (this
 *     file crossed 800 lines when aimeat_skill_update joined them).
 *   v1.3.0 -- 2026-08-15 -- aimeat_storage_delete: DELETE /v1/storage/<key>, own namespace only.
 *   v1.2.0 -- 2026-08-11 -- aimeat_knowledge_contribute stops posting {entry_key, content} to
 *     POST /v1/knowledge/:id/contribute. That route shares a package with an organism and answered
 *     400 MISSING_FIELDS for every one of these calls, so the tool has never worked. It now says
 *     where the capability lives instead of failing on a route that was never its own.
 *   v1.1.0 -- 2026-08-01 -- TARGET-058 Phase 11: aimeat_memory_write forwards `ai_provenance_id` into
 *     the write body. The inline `ai_provenance` declaration is handled once, for every tool in this
 *     table, by withProvenanceCarrying() in tool-call.ts.
 *   v1.0.0 -- 2026-07-13 -- Extracted from tool-call.ts (max-file-lines)
 */
import type { JsonObject, ConnectCliToolDefinition } from './tool-call-helpers.js';
import { inputError, query, requiredString, optionalString, editedTexts, requiredValue, optionalNumber, optionalBoolean, optionalArray, optionalRecord, requiredRecord, withProvenanceFields } from './tool-call-helpers.js';
import { datapackageWindow, type DatapackagePage } from './datapackage-window.js';
import { KNOWLEDGE_MANIFESTS, knowledgePackages } from './knowledge-list.js';
import { dataMapCliTools } from './tool-call-defs-data-map.js';
import { surfaceLayoutCliTools } from './tool-call-defs-surface-layout.js';
import { adminAccountCliTools } from './tool-call-defs-admin-accounts.js';
import { appFeedbackCliTools } from './tool-call-defs-app-feedback.js';
import { memoryWriteMode } from '../utils/memory-write-mode.js';
import { LIFETIME_MAX_HOURS, lifetimeProblem } from '../utils/expiry.js';
import { withReceiverRecords } from '../mcp/others-text-writers.js';
import { complianceCliTools } from './tool-call-defs-compliance.js';

/**
 * The capability record fields both capability write tools take (tool-catalog/definitions/
 * capability-record-input.ts), copied to the body under the names POST and PUT /v1/capabilities
 * read. A null webhookUrl or trustRequired travels as null, because null clears the field.
 */
function copyCapabilityRecordFields(input: JsonObject, body: JsonObject): void {
    const source = optionalRecord(input, 'source'); if (source) body.source = source;
    const authRequired = optionalString(input, 'authRequired'); if (authRequired) body.authRequired = authRequired;
    for (const field of ['exports', 'examples', 'dependencies', 'redactedFields'] as const) {
        const list = optionalArray(input, field); if (list) body[field] = list;
    }
    if (input.webhookUrl === null || typeof input.webhookUrl === 'string') body.webhookUrl = input.webhookUrl;
    if (input.trustRequired === null || typeof input.trustRequired === 'number') body.trustRequired = input.trustRequired;
    // An AI function's definition (create) or its new version (update).
    const fn = optionalRecord(input, 'function'); if (fn) body.function = fn;
}

export const coreTools: ConnectCliToolDefinition[] = [
    {
        // THE THIRD SURFACE, and the one a fleet actually uses. /local/call/<tool> dispatches through
        // CONNECT_CLI_TOOLS, not through either MCP registration, so a parameter added to both MCP
        // doors still never reaches the node from here. Found by a crew whose 61 agents go through
        // this door exclusively: they watched `owner_scope` work on aimeat_memory_list — three
        // entries below, which has always forwarded it — and answer NOT_FOUND here, for the same key
        // with the same token that a direct REST call served in full.
        name: 'aimeat_memory_read',
        handler: async ({ client }, input) => {
            const resp = await client.get(`/v1/memory/${encodeURIComponent(requiredString(input, 'key'))}${query({
                owner_scope: optionalBoolean(input, 'owner_scope') ? 'true' : undefined,
            })}`);
            // An outside program can have sent the record through an incoming webhook of the person's.
            const tags = (resp?.data as { tags?: unknown } | undefined)?.tags;
            const made = resp?.meta?.provenance as { record?: { generator?: { pipeline?: unknown } } } | undefined;
            return withReceiverRecords(resp, [{ tags, pipeline: made?.record?.generator?.pipeline }]);
        },
    },
    {
        name: 'aimeat_memory_history',
        // A thin proxy: who may read earlier versions is decided in services/memory-history.ts.
        handler: ({ client }, input) => client.get(`/v1/memory/history/${encodeURIComponent(requiredString(input, 'key'))}${query({
            owner_scope: optionalBoolean(input, 'owner_scope') ? 'true' : undefined,
            version: optionalNumber(input, 'version'),
            limit: optionalNumber(input, 'limit'),
        })}`),
    },
    {
        name: 'aimeat_context_check',
        handler: ({ client }, input) => client.get(`/v1/memory/context-check/${encodeURIComponent(requiredString(input, 'context'))}`),
    },
    {
        name: 'aimeat_memory_delete',
        // A THIN PROXY, deliberately. Who may remove what is decided once, in
        // services/memory-bin/bin.ts behind DELETE /v1/memory/:key, and this door brings parameters
        // rather than a second opinion. `owner_scope` reaches the owner's other principals exactly
        // as it does on the read and write doors beside it.
        handler: ({ client }, input) => client.delete(
            `/v1/memory/${encodeURIComponent(requiredString(input, 'key'))}`
            + query({ owner_scope: optionalBoolean(input, 'owner_scope') ? 'true' : undefined }),
        ),
    },
    {
        name: 'aimeat_memory_restore',
        handler: async ({ client }, input) => {
            const key = encodeURIComponent(requiredString(input, 'key'));
            const scope = query({ owner_scope: optionalBoolean(input, 'owner_scope') ? 'true' : undefined });
            if (!optionalBoolean(input, 'preview')) return client.post(`/v1/memory/${key}/restore${scope}`, {});
            const resp = await client.get(`/v1/memory/deleted/${key}${scope}`);
            // The node MCP tool's answer: it says that nothing was put back, and the entry is under `preview`.
            const shown = resp?.ok ? { ...resp, data: { restored: false, preview: resp.data } } : resp;
            // An outside program can have sent the record, as in aimeat_memory_read above.
            return withReceiverRecords(shown, [{ tags: (resp?.data as { tags?: unknown } | undefined)?.tags }]);
        },
    },
    {
        name: 'aimeat_memory_write',
        handler: ({ client }, input) => {
            const mode = memoryWriteMode(input);
            if ('error' in mode) throw new Error(`${mode.error.code}: ${mode.error.message}`);
            if (mode.mode === 'patch') {
                // A thin proxy over PATCH /v1/memory/:key: the route (services/memory-patch) decides,
                // including a patch that is not an object and a record that is not one.
                const pbody: JsonObject = { patch: input.patch as JsonObject };
                const v = optionalString(input, 'visibility');
                if (v) pbody.visibility = v;
                const t = optionalArray(input, 'tags');
                if (t) pbody.tags = t;
                // Null travels as null: it asks for no end, and a field left out keeps the lifetime.
                const ttl = input.ttl_hours === null ? null : optionalNumber(input, 'ttl_hours');
                if (ttl !== undefined) pbody.ttl_hours = ttl;
                if (optionalBoolean(input, 'owner_scope')) pbody.owner_scope = true;
                const ev = optionalNumber(input, 'expected_version');
                if (ev !== undefined) pbody.if_version = ev;
                // The route records the declaration for the merged value, as POST /v1/memory does for a value.
                if (input.ai_provenance && typeof input.ai_provenance === 'object') pbody.ai_provenance = input.ai_provenance as JsonObject;
                const pid = optionalString(input, 'ai_provenance_id');
                if (pid) pbody.ai_provenance_id = pid;
                return client.patch(`/v1/memory/${encodeURIComponent(requiredString(input, 'key'))}`, pbody);
            }
            const body: JsonObject = { key: requiredString(input, 'key'), value: requiredValue(input, 'value') };
            const visibility = optionalString(input, 'visibility');
            const ttlHours = input.ttl_hours === null ? null : optionalNumber(input, 'ttl_hours');
            if (visibility) body.visibility = visibility;
            const tags = optionalArray(input, 'tags');
            const groupId = optionalString(input, 'group_id');
            if (tags) body.tags = tags;
            if (ttlHours !== undefined) body.ttl_hours = ttlHours;
            // Required when visibility is 'group' on a record that has no group: the route refuses the
            // write without it, because such a record opens to nobody but its owner.
            if (groupId) body.group_id = groupId;
            // Required in the same way when visibility is 'workspace'.
            const workspaceRefs = optionalArray(input, 'workspace_refs');
            if (workspaceRefs) body.workspace_refs = workspaceRefs;
            // Where the record LIVES, which is a different question from `visibility`, who may read
            // it. Without this every write from this door landed under the agent however the caller
            // meant it, and the owner's own tools could not see it. The route still decides:
            // resolveWriteTarget() refuses without memory:write-as-owner.
            if (optionalBoolean(input, 'owner_scope')) body.owner_scope = true;
            // The optimistic lock, which POST /v1/memory reads since 2026-10-06 (secaudit 2026-10
            // follow-up, Part B); before that this door dropped it and the write went through.
            const expectedVersion = optionalNumber(input, 'expected_version');
            if (expectedVersion !== undefined) body.expected_version = expectedVersion;
            // POST /v1/memory takes a pre-minted record id (checked against this owner) and, since
            // 2026-10-08, the `ai_provenance` declaration itself, recorded with the write wherever
            // the write lands. Declaring after the write looked for the key in the caller's own
            // namespace, which an owner_scope write is not in (aiprov E7).
            if (input.ai_provenance && typeof input.ai_provenance === 'object') body.ai_provenance = input.ai_provenance as JsonObject;
            const provenanceId = optionalString(input, 'ai_provenance_id');
            if (provenanceId) body.ai_provenance_id = provenanceId;
            return client.post('/v1/memory', body);
        },
    },
    {
        name: 'aimeat_memory_list',
        handler: ({ client }, input) => {
            const tags = optionalArray(input, 'tags')?.filter((tag): tag is string => typeof tag === 'string');
            return client.get(`/v1/memory${query({
                prefix: optionalString(input, 'prefix'),
                visibility: optionalString(input, 'visibility'),
                tags: tags?.length ? tags.join(',') : undefined,
                owner_scope: optionalBoolean(input, 'owner_scope') ? 'true' : undefined,
                limit: optionalNumber(input, 'limit'),
                // A page in key order after the cursor; "" is the first page, so it is forwarded as given.
                cursor: typeof input.cursor === 'string' ? input.cursor : undefined,
                // The route's two spellings for the one choice.
                archived: optionalString(input, 'archived') === 'only' ? 'only' : undefined,
                include_archived: optionalString(input, 'archived') === 'include' ? 'true' : undefined,
                // A LISTING IS A LISTING. `include=meta` is what the node MCP surface has always
                // answered with and what this tool's published output schema promises ("the listing
                // carries no values (always the case)"); this door was the one shipping them, and
                // it moved a whole article archive across a shared socket so a caller could print
                // eighty key names. Measured by crewaimeat-dev on 2026-09-04 at 0.53 MB a day
                // against a 25 MB tunnel cap: 25 MB of bodies, every byte discarded on arrival, and
                // past seven weeks it stopped fitting at all. Whoever wants a value reads it with
                // aimeat_memory_read. → pitfalls §44
                include: 'meta',
            })}`);
        },
    },
    {
        name: 'aimeat_memory_search',
        // A SEARCH IS A SEARCH, on every door. This returned the FULL value of every hit while the
        // node MCP tool of the same name returned snippets, so "which keys mention this" pulled whole
        // records across the wire and through a model's context -- pitfalls #44 again, the shape
        // aimeat_memory_list was fixed for on 2026-09-04 with the search twin left behind. The route
        // takes `include=meta` and `include_versions` now, so both doors can ask for one answer.
        // Review item 6.4.
        // `query` is optional now, because `type` alone answers "every Person record I have" and
        // that question has no text in it. The route decides; this door only forwards, so all three
        // surfaces refuse the same input for the same reason.
        handler: ({ client }, input) => client.get(`/v1/memory/search${query({
            q: optionalString(input, 'query'),
            type: optionalString(input, 'type'),
            visibility: optionalString(input, 'visibility'),
            limit: optionalNumber(input, 'limit'),
            include: 'meta',
            include_versions: optionalBoolean(input, 'include_versions') ? 'true' : 'false',
        })}`),
    },
    {
        name: 'aimeat_catalogue_search',
        // `query` was this door's historical spelling and used to be read as an alias for `search`.
        // It cannot arrive any more: withDeclaredInputOnly refuses a parameter nothing declares, and
        // the refusal names `search`, so the alias was dead code pretending to be compatibility.
        handler: ({ client }, input) => client.get(`/v1/catalogue${query({
            search: optionalString(input, 'search'),
            category: optionalString(input, 'category'),
        })}`),
    },
    {
        name: 'aimeat_discover',
        handler: async ({ client }, input) => {
            const q = query({
                q: optionalString(input, 'q'),
                type: optionalString(input, 'type'),
                tags: optionalString(input, 'tags'),
                segment: optionalString(input, 'segment'),
                scope: optionalString(input, 'scope'),
                uses: optionalString(input, 'uses'),
                per_page: optionalNumber(input, 'limit'),
            });
            // mode=map → facet counts only; mode=find (default) → ranked entries.
            // Two calls with their paths written out, so check:field-reach's CodeQL query sees both routes.
            if (optionalString(input, 'mode') === 'map') return client.get(`/v1/discover/facets${q}`);
            const resp = await client.get(`/v1/discover${q}`);
            const entries = (resp?.data as { entries?: unknown } | undefined)?.entries;
            return withReceiverRecords(resp, Array.isArray(entries) ? entries as Array<{ tags?: unknown }> : []);
        },
    },
    {
        name: 'aimeat_invoke',
        handler: ({ client }, input) => client.post('/v1/invoke', {
            capability: requiredString(input, 'capability'),
            input: optionalRecord(input, 'input') ?? {},
        }),
    },
    {
        name: 'aimeat_agent_profile',
        handler: ({ client }, input) => client.get(`/v1/agents/${encodeURIComponent(requiredString(input, 'gaii'))}`),
    },
    {
        name: 'aimeat_action_execute',
        handler: ({ client }, input) => {
            const body: JsonObject = { action_id: requiredString(input, 'action_id') };
            const providerGaii = optionalString(input, 'provider_gaii');
            const ttlHours = optionalNumber(input, 'ttl_hours');
            // As given: the route refuses an input that is not a JSON object and names the field. This
            // handler dropped one in silence, and the node then answered that input was missing.
            if (input.input !== undefined) body.input = input.input;
            // WHO is being asked, and for how long the grant lasts. Dropping the first sends the
            // request to whoever the node picks; dropping the second silently takes the default TTL.
            if (providerGaii) body.provider_gaii = providerGaii;
            if (ttlHours !== undefined) body.ttl_hours = ttlHours;
            const callbackUrl = optionalString(input, 'callback_url'); if (callbackUrl) body.callback_url = callbackUrl;
            return client.post('/v1/work/request', body);
        },
    },
    {
        name: 'aimeat_work_inbox',
        handler: ({ client }) => client.get('/v1/work/inbox'),
    },
    {
        name: 'aimeat_work_accept',
        handler: ({ client }, input) => client.post(`/v1/work/${encodeURIComponent(requiredString(input, 'tracking_code'))}/accept`),
    },
    {
        name: 'aimeat_work_deliver',
        // `output`/`metadata` are what WorkDeliverySchema takes and what the catalog publishes. This
        // door read `result`, a name nothing declares, so every call died in the dispatch before it
        // reached the node.
        handler: ({ client }, input) => {
            const body: JsonObject = { output: requiredValue(input, 'output') };
            if (input.metadata !== undefined) body.metadata = input.metadata;
            return client.post(`/v1/work/${encodeURIComponent(requiredString(input, 'tracking_code'))}/deliver`, body);
        },
    },
    {
        name: 'aimeat_wallet_balance',
        handler: ({ client }) => client.get('/v1/wallet'),
    },
    {
        name: 'aimeat_datapackage_publish',
        // One door and no twin: publishing goes through /v1/datapackages, which owns the quality
        // gate, the content hash and the address. A connector that assembled a package itself would
        // be the second implementation the whole format exists to prevent.
        // license, sources and legal_basis are the tool's names for the package's provenance, which the
        // route reads from `provenance` (as the node MCP tool sends them). Sent at the top level they
        // were dropped, and the package was published with no licence, source or legal basis.
        handler: ({ client }, input) => {
            const { license, sources, legal_basis, ...rest } = input as JsonObject & { license?: unknown; sources?: unknown; legal_basis?: unknown };
            const provenance: JsonObject = {
                ...(license ? { license } as JsonObject : {}),
                ...(Array.isArray(sources) && sources.length ? { sources } as JsonObject : {}),
                ...(legal_basis ? { legalBasis: legal_basis } as JsonObject : {}),
            };
            return client.post('/v1/datapackages', { ...rest, ...(Object.keys(provenance).length ? { provenance } : {}) });
        },
    },
    {
        name: 'aimeat_datapackage_export',
        // Default 'url' answers with the permanent address rather than the rows, so the common case
        // costs one small response instead of a table pulled through a model context.
        handler: async ({ client }, input) => {
            const ref = requiredString(input, 'ref');
            const m = /^pkg:([^/@]+)\/([^@]+)(?:@(sha256:[a-f0-9]{64}))?$/.exec(ref);
            if (!m) throw inputError('ref must look like "pkg:owner/name" or "pkg:owner/name@sha256:..."');
            const [, owner, name, version] = m;
            const format = optionalString(input, 'format') ?? 'url';
            const base = `/v1/datapackages/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
            const resource = encodeURIComponent(requiredString(input, 'resource'));
            const search = {
                from: optionalString(input, 'from'), to: optionalString(input, 'to'),
                filter: optionalString(input, 'filter'), orderby: optionalString(input, 'orderby'),
            };
            // The address, the schema and the recipes; a search beside it is the route's to refuse.
            if (format === 'url') return client.get(`${base}/rows/${resource}${query({ format, version, ...search })}`);
            // limit, offset and select are read by GET .../rows/:resource and were dropped here. A
            // fleet caller asking for a window of a large table got whatever the default is, and a
            // column projection was ignored while the call answered ok.
            const select = optionalArray(input, 'select')?.filter((c): c is string => typeof c === 'string');
            const page = await client.get(`${base}/rows/${resource}${query({
                version,
                limit: optionalNumber(input, 'limit'),
                offset: optionalNumber(input, 'offset'),
                select: select?.length ? select.join(',') : undefined,
                ...search,
            })}`);
            // The window in the format that was asked, and whether it is all of the table.
            return page.ok === false || !page.data ? page : { ...page, data: datapackageWindow(format, page.data as unknown as DatapackagePage) };
        },
    },
    {
        name: 'aimeat_datapackage_withdraw',
        // A proxy over DELETE /v1/datapackages/{owner}/{name}, which decides who may withdraw.
        handler: ({ client }, input) => {
            const m = /^pkg:([^/@]+)\/([^@]+)(?:@sha256:[a-f0-9]{64})?$/.exec(requiredString(input, 'ref'));
            if (!m) throw inputError('ref must look like "pkg:owner/name"');
            return client.delete(`/v1/datapackages/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}${query({
                purge: optionalBoolean(input, 'purge') ? 'true' : undefined,
            })}`);
        },
    },
    {
        name: 'aimeat_admin_stats',
        handler: ({ client }) => client.get('/v1/admin/stats'),
    },
    {
        // → GET /v1/admin/agents; the inventory of AI tools: GET /v1/admin/ai-tools, POST …/import, POST …/invite;
        // one person's connector: POST /v1/admin/owners/:name/connector-anchor and …/agents/migrate
        name: 'aimeat_admin_agents',
        handler: ({ client }, input) => {
            const action = optionalString(input, 'action');
            if (action === 'import') return client.post('/v1/admin/ai-tools/import', { csv: requiredString(input, 'csv') });
            if (action === 'invite') {
                return client.post('/v1/admin/ai-tools/invite', { program: requiredString(input, 'program'), owners: requiredValue(input, 'owners') });
            }
            if (action === 'ask') return client.post('/v1/admin/ai-tools/question', {});
            if (action === 'anchor') {
                return client.post(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'owner'))}/connector-anchor`, {
                    public_key: requiredString(input, 'public_key'), name: optionalString(input, 'anchor_name'),
                });
            }
            if (action === 'move_to_key') {
                return client.post(`/v1/admin/owners/${encodeURIComponent(requiredString(input, 'owner'))}/agents/migrate`, {
                    agents: requiredValue(input, 'agents'), install_id: optionalString(input, 'install_id'),
                });
            }
            if (action !== undefined) return Promise.resolve({ ok: false, error: { code: 'INVALID_INPUT', message: 'action is import, invite, ask, anchor or move_to_key.' } });
            const view = optionalString(input, 'view') ?? 'agents';
            if (view === 'inventory') {
                return client.get(`/v1/admin/ai-tools${query({
                    state: optionalString(input, 'state'), q: optionalString(input, 'q'),
                    limit: optionalNumber(input, 'limit'), cursor: optionalString(input, 'cursor'),
                })}`);
            }
            if (view !== 'agents') return Promise.resolve({ ok: false, error: { code: 'INVALID_INPUT', message: 'view is agents or inventory.' } });
            return client.get(`/v1/admin/agents${query({ limit: optionalNumber(input, 'limit') })}`);
        },
    },
    {
        // → GET /v1/admin/teams
        name: 'aimeat_admin_teams',
        handler: ({ client }) => client.get('/v1/admin/teams'),
    },
    {
        name: 'aimeat_admin_config',
        handler: ({ client }, input) => client.get(`/v1/admin/config${query({
            section: optionalString(input, 'section'), q: optionalString(input, 'q'),
        })}`),
    },
    {
        name: 'aimeat_admin_config_set',
        handler: ({ client }, input) => client.put('/v1/admin/config', { changes: requiredValue(input, 'changes') }),
    },
    // ── Arranging this node's pages. The third door: a fleet daemon calls this dispatch, not the
    // MCP surfaces above it, and a parameter that exists on those two and not here is dropped in
    // silence — the same defect this repo paid for three times in one week.
    ...surfaceLayoutCliTools,
    // ── BR-04: SSO administration + manual account lifecycle. Every handler forwards the whole
    // declared input; ids and names land in path segments through encodeURIComponent only.
    {
        name: 'aimeat_admin_sso_list',
        handler: ({ client }) => client.get('/v1/admin/sso/connections'),
    },
    {
        name: 'aimeat_admin_sso_get',
        handler: ({ client }, input) => client.get(`/v1/admin/sso/connections/${encodeURIComponent(requiredString(input, 'id'))}`),
    },
    {
        name: 'aimeat_admin_sso_create',
        handler: ({ client }, input) => {
            const body: JsonObject = { id: requiredString(input, 'id'), name: requiredString(input, 'name') };
            const domains = optionalArray(input, 'domains');
            if (domains !== undefined) body.domains = domains;
            const organismId = optionalString(input, 'organism_id');
            if (organismId !== undefined) body.organism_id = organismId;
            const visibility = optionalString(input, 'login_visibility');
            if (visibility !== undefined) body.login_visibility = visibility;
            const idpInitiated = optionalBoolean(input, 'allow_idp_initiated');
            if (idpInitiated !== undefined) body.allow_idp_initiated = idpInitiated;
            const restore = optionalBoolean(input, 'restore');
            if (restore !== undefined) body.restore = restore;
            return client.post('/v1/admin/sso/connections', body);
        },
    },
    {
        name: 'aimeat_admin_sso_update',
        handler: ({ client }, input) => {
            // An empty organism_id clears the binding.
            const body: JsonObject = editedTexts(input, ['name', 'organism_id']);
            const domains = optionalArray(input, 'domains');
            if (domains !== undefined) body.domains = domains;
            const visibility = optionalString(input, 'login_visibility');
            if (visibility !== undefined) body.login_visibility = visibility;
            const idpInitiated = optionalBoolean(input, 'allow_idp_initiated');
            if (idpInitiated !== undefined) body.allow_idp_initiated = idpInitiated;
            // The MCP half (services/sso-record/trust.ts). An empty string is forwarded too: it removes
            // the MCP half (mcp_issuer) or clears the tenant, and the route checks every value.
            if (typeof input.mcp_issuer === 'string') body.mcp_issuer = input.mcp_issuer;
            if (typeof input.mcp_jwks_uri === 'string') body.mcp_jwks_uri = input.mcp_jwks_uri;
            if (typeof input.mcp_groups_claim === 'string') body.mcp_groups_claim = input.mcp_groups_claim;
            if (typeof input.mcp_tenant === 'string') body.mcp_tenant = input.mcp_tenant;
            const mcpGroups = optionalArray(input, 'mcp_groups');
            if (mcpGroups !== undefined) body.mcp_groups = mcpGroups;
            return client.put(`/v1/admin/sso/connections/${encodeURIComponent(requiredString(input, 'id'))}`, body);
        },
    },
    {
        name: 'aimeat_admin_sso_delete',
        handler: ({ client }, input) => client.delete(`/v1/admin/sso/connections/${encodeURIComponent(requiredString(input, 'id'))}`),
    },
    {
        name: 'aimeat_admin_sso_idp_metadata',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const url = optionalString(input, 'url');
            if (url !== undefined) body.url = url;
            const xml = optionalString(input, 'xml');
            if (xml !== undefined) body.xml = xml;
            const nameIdFormat = optionalString(input, 'name_id_format');
            if (nameIdFormat !== undefined) body.name_id_format = nameIdFormat;
            return client.post(`/v1/admin/sso/connections/${encodeURIComponent(requiredString(input, 'id'))}/idp-metadata`, body);
        },
    },
    {
        name: 'aimeat_admin_sso_scim_token',
        handler: ({ client }, input) => client.post(`/v1/admin/sso/connections/${encodeURIComponent(requiredString(input, 'id'))}/scim-token`),
    },
    // The operator's tools on one account: tool-call-defs-admin-accounts.ts (max-file-lines).
    ...adminAccountCliTools,
    {
        name: 'aimeat_admin_security_overview',
        handler: ({ client }) => client.get('/v1/admin/security/overview'),
    },
    {
        // With `name` and `resolution`: one case of an incident, a held name (rows, installs, app grants,
        // access tokens), an offered default audience cap ("apply" / "keep") or an entry of an incident
        // that names records to act on ("clear" / "delete" / "keep"); the route decides which.
        name: 'aimeat_admin_incident_resolve',
        handler: ({ client }, input) => client.post(`/v1/admin/security/incidents/${encodeURIComponent(requiredString(input, 'id'))}/resolve`,
            input.name !== undefined || input.resolution !== undefined
                ? { name: optionalString(input, 'name'), resolution: optionalString(input, 'resolution') } : undefined),
    },
    // The compliance tools: tool-call-defs-compliance.ts (max-file-lines).
    ...complianceCliTools,
    // The data map tools: tool-call-defs-data-map.ts (max-file-lines).
    ...dataMapCliTools,
    // The app feedback tools: tool-call-defs-app-feedback.ts.
    ...appFeedbackCliTools,
    {
        name: 'aimeat_memory_hands',
        handler: ({ client }, input) =>
            client.get(`/v1/memory/${encodeURIComponent(requiredString(input, 'key'))}/hands`),
    },
    {
        name: 'aimeat_capabilities_list',
        handler: ({ client }, input) => {
            // The network's directory: what the networks of this node offer now (federation phase C.3).
            if (optionalBoolean(input, 'network')) return client.get('/v1/federation/network-directory');
            const tags = optionalArray(input, 'tags')?.filter((t): t is string => typeof t === 'string');
            return client.get(`/v1/capabilities${query({
                search: optionalString(input, 'search'),
                tags: tags?.length ? tags.join(',') : undefined,
                // `callable` is a flag and arrives either as a boolean (JSON caller) or as the
                // string "true" (shell caller); `authRequired` is NOT a flag at all — the catalog
                // publishes it as an auth LEVEL (none / anonymous / registered), and reading it as a
                // boolean would have turned "registered" into "true".
                // optionalBoolean reads both forms; a second read as text refuses the boolean.
                callable: optionalBoolean(input, 'callable') ? 'true' : undefined,
                authRequired: optionalString(input, 'authRequired'),
                source_type: optionalString(input, 'source_type'),
            })}`);
        },
    },
    {
        name: 'aimeat_capabilities_get',
        handler: ({ client }, input) => client.get(`/v1/capabilities/${encodeURIComponent(requiredString(input, 'id'))}`),
    },
    {
        name: 'aimeat_capabilities_invoke',
        handler: ({ client }, input) => client.post(
            `/v1/capabilities/${encodeURIComponent(requiredString(input, 'id'))}/invoke${query({ mode: optionalString(input, 'mode') })}`,
            // The route reads the capability's arguments from body.input, as the node's MCP passes them,
            // and an AI function's pinned version, dry_run, compare_version and check_output from the body.
            {
                input: optionalRecord(input, 'input') ?? {},
                ...(optionalString(input, 'version') ? { version: optionalString(input, 'version') } : {}),
                ...(typeof input.dry_run === 'boolean' ? { dry_run: input.dry_run } : {}),
                ...(optionalString(input, 'compare_version') ? { compare_version: optionalString(input, 'compare_version') } : {}),
                ...(input.check_output !== undefined ? { check_output: input.check_output } : {}),
                ...(optionalString(input, 'model') ? { model: optionalString(input, 'model') } : {}),
                ...(optionalString(input, 'pay') ? { pay: optionalString(input, 'pay') } : {}),
            },
        ),
    },
    {
        name: 'aimeat_capabilities_create',
        // `summary` is the field POST /v1/capabilities takes and the one both MCP doors publish.
        // This door required `description` and `type`, neither of them declared anywhere, so the
        // dispatch refused every call before it could be made.
        handler: ({ client }, input) => {
            const body: JsonObject = { name: requiredString(input, 'name'), summary: requiredString(input, 'summary') };
            const id = optionalString(input, 'id'); if (id) body.id = id;
            const callable = optionalBoolean(input, 'callable'); if (callable !== undefined) body.callable = callable;
            const visibility = optionalString(input, 'visibility'); if (visibility) body.visibility = visibility;
            const status = optionalString(input, 'status'); if (status) body.status = status;
            const tags = optionalArray(input, 'tags'); if (tags) body.tags = tags;
            const inputSchema = optionalRecord(input, 'inputSchema'); if (inputSchema) body.inputSchema = inputSchema;
            const outputSchema = optionalRecord(input, 'outputSchema'); if (outputSchema) body.outputSchema = outputSchema;
            const usage = optionalString(input, 'usage'); if (usage) body.usage = usage;
            const whenToUse = optionalString(input, 'whenToUse'); if (whenToUse) body.whenToUse = whenToUse;
            const whenNotToUse = optionalString(input, 'whenNotToUse'); if (whenNotToUse) body.whenNotToUse = whenNotToUse;
            copyCapabilityRecordFields(input, body);
            return client.post('/v1/capabilities', body);
        },
    },
    {
        name: 'aimeat_capabilities_update',
        handler: ({ client }, input) => {
            // Every optional field the catalog publishes, an empty text included: it clears the field.
            const body: JsonObject = editedTexts(input, ['name', 'summary', 'visibility', 'status', 'usage', 'whenToUse', 'whenNotToUse']);
            const tags = optionalArray(input, 'tags');
            if (tags) body.tags = tags;
            const callable = optionalBoolean(input, 'callable'); if (callable !== undefined) body.callable = callable;
            const inputSchema = optionalRecord(input, 'inputSchema'); if (inputSchema) body.inputSchema = inputSchema;
            const outputSchema = optionalRecord(input, 'outputSchema'); if (outputSchema) body.outputSchema = outputSchema;
            // null clears these two, so it travels as null.
            for (const field of ['deprecationMessage', 'replacedBy'] as const) {
                if (input[field] === null || typeof input[field] === 'string') body[field] = input[field];
            }
            copyCapabilityRecordFields(input, body);
            return client.put(`/v1/capabilities/${encodeURIComponent(requiredString(input, 'id'))}`, body);
        },
    },
    {
        name: 'aimeat_capabilities_delete',
        handler: ({ client }, input) => client.delete(`/v1/capabilities/${encodeURIComponent(requiredString(input, 'id'))}`),
    },
    {
        name: 'aimeat_capabilities_vouch',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const comment = optionalString(input, 'comment');
            // The vouch is the signature; the comment is the reason anyone would trust it.
            if (comment) body.comment = comment;
            return client.post(`/v1/capabilities/${encodeURIComponent(requiredString(input, 'id'))}/vouch`, body);
        },
    },
    {
        name: 'aimeat_catalogue_agents',
        handler: ({ client }, input) => client.get(`/v1/catalogue/agents${query({
            search: optionalString(input, 'search'),
            category: optionalString(input, 'category'),
        })}`),
    },
    {
        name: 'aimeat_catalogue_boards',
        handler: ({ client }) => client.get('/v1/catalogue/boards'),
    },
    {
        name: 'aimeat_catalogue_directory',
        handler: ({ client }, input) => client.get(`/v1/catalogue/directory${query({
            city: optionalString(input, 'city'),
            interest: optionalString(input, 'interest'),
            country: optionalString(input, 'country'),
            // The route reads a comma list.
            interests: optionalArray(input, 'interests')?.map(String).join(',') || undefined,
        })}`),
    },
    {
        name: 'aimeat_consent_grant',
        // Same shape as the connector-MCP door: the catalog publishes target_gaii/scope/data_pattern
        // and POST /v1/consent takes `recipient` + `data_pattern`. This door required `recipient`
        // and `keys` — a pair nothing declares — so no consent was ever granted through it.
        handler: ({ client }, input) => {
            // `scope` (the reach) is optional since 2026-10-12: the node picks the default by version.
            const scope = optionalString(input, 'scope');
            const body: JsonObject = {
                recipient: requiredString(input, 'target_gaii'),
                ...(scope !== undefined ? { scope } : {}),
                data_pattern: requiredString(input, 'data_pattern'),
                purpose: requiredString(input, 'purpose'),
            };
            const ttlHours = optionalNumber(input, 'ttl_hours');
            const wrongTtl = ttlHours == null ? null : lifetimeProblem('ttl_hours', ttlHours, LIFETIME_MAX_HOURS);
            if (wrongTtl) throw inputError(wrongTtl);
            if (ttlHours != null) body.expires = new Date(Date.now() + ttlHours * 3_600_000).toISOString();
            // A party recipient's share terms travel as the metadata POST /v1/consent reads them from.
            const terms = Object.fromEntries(['pinned_version', 'allow_url_key', 'terms_required']
                .filter(k => input[k] !== undefined).map(k => [k, input[k]])) as JsonObject;
            if (Object.keys(terms).length) body.metadata = terms;
            // What the recipient may do (read | write); the route decides whether write is possible.
            const role = optionalString(input, 'role');
            if (role !== undefined) body.role = role;
            return client.post('/v1/consent', body);
        },
    },
    {
        name: 'aimeat_consent_list',
        handler: ({ client }, input) => client.get(`/v1/consent${query({ recipient: optionalString(input, 'recipient') })}`),
    },
    {
        name: 'aimeat_access_list',
        handler: ({ client }) => client.get('/v1/access/overview'),
    },
    {
        name: 'aimeat_consent_revoke',
        handler: ({ client }, input) => client.delete(`/v1/consent/${encodeURIComponent(requiredString(input, 'consent_id'))}`),
    },
    {
        name: 'aimeat_flag_report',
        handler: ({ client }, input) => {
            // POST /v1/flags reads targetType and targetId; the snake_case names never reached it.
            const body: JsonObject = {
                targetType: requiredString(input, 'target_type'),
                targetId: requiredString(input, 'target_id'),
                reason: requiredString(input, 'reason'),
            };
            const description = optionalString(input, 'description');
            // `reason` is the category; `description` is what actually happened. A report that
            // arrives as a category alone is a report nobody can act on.
            if (description) body.description = description;
            return client.post('/v1/flags', body);
        },
    },
    {
        name: 'aimeat_group_list',
        handler: ({ client }) => client.get('/v1/groups'),
    },
    {
        name: 'aimeat_group_get',
        handler: ({ client }, input) => client.get(`/v1/groups/${encodeURIComponent(requiredString(input, 'group_id'))}`),
    },
    {
        name: 'aimeat_group_create',
        handler: ({ client }, input) => {
            const body: JsonObject = { name: requiredString(input, 'name') };
            const description = optionalString(input, 'description');
            const members = optionalArray(input, 'members');
            if (description) body.description = description;
            // A sharing group created without its members is an empty group, and group visibility
            // then silently shares with nobody.
            if (members) body.members = members;
            const defaults = optionalRecord(input, 'default_permissions'); if (defaults) body.default_permissions = defaults;
            return client.post('/v1/groups', body);
        },
    },
    {
        name: 'aimeat_group_add_member',
        // `identifier_type` and `permissions` are what the route reads and what both MCP doors send;
        // `role` was a name nothing declared, and the group id was spelled `id` here alone.
        handler: ({ client }, input) => {
            const body: JsonObject = {
                identifier: requiredString(input, 'identifier'),
                identifier_type: requiredString(input, 'identifier_type'),
            };
            const permissions = optionalRecord(input, 'permissions'); if (permissions) body.permissions = permissions;
            return client.post(`/v1/groups/${encodeURIComponent(requiredString(input, 'group_id'))}/members`, body);
        },
    },
    {
        name: 'aimeat_group_remove_member',
        handler: ({ client }, input) => client.delete(`/v1/groups/${encodeURIComponent(requiredString(input, 'group_id'))}/members/${encodeURIComponent(requiredString(input, 'identifier'))}`),
    },
    {
        name: 'aimeat_share_create',
        handler: ({ client }, input) => {
            const body: JsonObject = { key_pattern: requiredString(input, 'key_pattern') };
            const note = optionalString(input, 'note');
            if (note) body.note = note;
            const expiresAt = optionalString(input, 'expires_at');
            if (expiresAt) body.expires_at = expiresAt;
            return client.post(`/v1/groups/${encodeURIComponent(requiredString(input, 'group_id'))}/shares`, body);
        },
    },
    {
        name: 'aimeat_share_list',
        handler: ({ client }, input) =>
            client.get(optionalString(input, 'direction') === 'incoming' ? '/v1/shares/incoming' : '/v1/shares'),
    },
    {
        name: 'aimeat_share_revoke',
        handler: ({ client }, input) => client.delete(`/v1/shares/${encodeURIComponent(requiredString(input, 'share_id'))}`),
    },
    {
        name: 'aimeat_instance_list',
        handler: ({ client }, input) => client.get(`/v1/chat-instances${query({ platform: optionalString(input, 'platform') })}`),
    },
    {
        // An "instance" here is a chat session, which is what all three tool descriptions say and
        // what the node MCP writes. `/v1/instances` is package instances and has no POST at all, so
        // this door had been calling a route that does not exist.
        name: 'aimeat_instance_create',
        handler: ({ client }, input) => {
            const model = optionalString(input, 'model');
            const platform = model ? model.split('-')[0] ?? 'unknown' : 'unknown';
            return client.post('/v1/chat-instances', { platform, app_name: requiredString(input, 'name') });
        },
    },
    {
        name: 'aimeat_instance_status',
        handler: ({ client }, input) => client.get(`/v1/chat-instances/${encodeURIComponent(requiredString(input, 'instance_id'))}`),
    },
    {
        name: 'aimeat_knowledge_list',
        handler: async ({ client }) => {
            const listing = await client.get(`/v1/memory${query(KNOWLEDGE_MANIFESTS)}`);
            return listing.ok === false || !listing.data ? listing : { ...listing, data: knowledgePackages(listing.data as Record<string, unknown>) };
        },
    },
    {
        // The entries with their values, as aimeat_knowledge_get on the node MCP (services/knowledge/package-read.ts).
        name: 'aimeat_knowledge_get',
        handler: ({ client }, input) => client.get(`/v1/knowledge/${encodeURIComponent(requiredString(input, 'package_id'))}/entries`),
    },
    {
        // A proxy over POST /v1/knowledge/import: the route normalises the package, checks it and
        // records the declaration (services/knowledge/package-import.ts). Nothing is decided here.
        name: 'aimeat_knowledge_create',
        handler: ({ client }, input) => client.post('/v1/knowledge/import', withProvenanceFields({
            package: requiredRecord(input, 'package'),
            ...(optionalRecord(input, 'overrides') ? { overrides: optionalRecord(input, 'overrides') } : {}),
            ...(optionalRecord(input, 'entry_data') ? { entry_data: optionalRecord(input, 'entry_data') } : {}),
        }, input)),
    },
    {
        // A proxy over POST /v1/knowledge/:id/entries, which calls services/knowledge/package-entry.ts as
        // the node MCP tool does. Not POST /v1/knowledge/:id/contribute: that route shares a whole
        // package with an organism and requires organism_id.
        name: 'aimeat_knowledge_contribute',
        handler: ({ client }, input) => client.post(`/v1/knowledge/${encodeURIComponent(requiredString(input, 'package_id'))}/entries`, withProvenanceFields({
            entry_key: requiredString(input, 'entry_key'),
            content: requiredString(input, 'content'),
            ...(optionalString(input, 'model') ? { model: optionalString(input, 'model') } : {}),
        }, input)),
    },
    {
        name: 'aimeat_knowledge_links',
        handler: ({ client }, input) => client.get(`/v1/knowledge/${encodeURIComponent(requiredString(input, 'package_id'))}/links${query({ direction: optionalString(input, 'direction'), relation: optionalString(input, 'relation') })}`),
    },
];
