/**
 * @file src/tool-dispatch/tool-call-defs-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public-memory, organism, workspace and schedule connect-call tool definitions. Extracted from cli/connect/tool-call.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-29 — aimeat_workspace_follow and aimeat_workspace_follows call /v1/workspace-follows.
 *   2026-12-25 — aimeat_workspace_member_grant answers organism_member and invitation, and skipped_creator for the
 *     workspace's creator, as the node MCP tool; it dropped the first two and called the third a refusal.
 *   2026-12-25 — aimeat_workspace_rows_append passes expected_updated_at.
 *   2026-12-15 — aimeat_memory_read_public answers a public record only, as the node MCP tool; a members record
 *     the general read admits is refused ACCESS_DENIED (the developer's decision of 2026-12-15).
 *   2026-12-15 — aimeat_schedule_create: an agent_task runs as target_agent, else as the calling agent, as
 *     on the node MCP tool; without agent_name the route answered AGENT_REQUIRED.
 *   2026-12-14 (round 2) — aimeat_schedule_report_internal calls PUT /v1/schedules/self-report, the node
 *     MCP tool's function; it wrote the record over POST /v1/memory and the owner's page heard no change.
 *   2026-12-14 — aimeat_workspace_object_delete calls POST /v1/organisms/:id/workspace/records/delete
 *     with one id, the route that runs the node MCP tool's guards. It listed and deleted keys over
 *     /v1/memory, so an agent got NOT_FOUND for its owner's record and an owner skipped every guard.
 *   2026-12-13 — aimeat_workspace_suggestions forwards revision on action 'decide' (F-2d7eca441f).
 *   2026-12-08 — aimeat_workspace_update forwards workflow_agent_model, the rule for the workspace workflows' agents.
 *   2026-12-07 — aimeat_workspace_publish forwards note, the note to the person who approves.
 *   2026-12-03 — aimeat_organism_update and aimeat_workspace_update forward agent_policy, the AI rules.
 *   2026-11-29 — aimeat_organism_update forwards join_apps, the apps that may add their person.
 *   2026-11-24 — aimeat_workspace_read asks .../workspace/index for the bounded read on every call
 *     and forwards limit, cursor and q.
 *   2026-11-21 — aimeat_workspace_update forwards expected_version (the manifest version lock).
 *   2026-11-19 — aimeat_workspace_share forwards ics_key through shareBodyFromToolInput.
 *   2026-11-15 — aimeat_organism_import forwards preview, people and team (team setup T12).
 *   2026-11-13 — aimeat_workspace_read forwards archived=only to .../workspace/index (unit 3b).
 *   2026-11-13 — aimeat_organism_list forwards visibility on both of its reads (unit 3b).
 *   2026-11-13 — aimeat_organism_update forwards location, max_members and member_visibility (unit 3b).
 *   2026-11-13 — aimeat_organism_create forwards interests, location, max_members and
 *     member_visibility to POST /v1/organisms (structure programme 2026-11, unit 3b).
 *   2026-11-12 — aimeat_access_request → GET or POST …/access-request of the app, welcome page or
 *     company it names; aimeat_organism_join_requests → GET /v1/organisms/:id/join-requests;
 *     aimeat_organism_join_request_review → POST …/join-requests/:requestId/review;
 *     aimeat_organism_update passes access_requests.
 *   2026-11-11 — aimeat_organism_agent_attach → POST /v1/organisms/:id/agents and
 *     aimeat_organism_agent_detach → DELETE /v1/organisms/:id/agents/:gaii.
 *   2026-10-22 — aimeat_workspace_rows_revisions → GET .../rows/:space/:rowId/revisions and
 *     aimeat_workspace_rows_restore → POST .../revisions/:revisionId/restore (secaudit 2026-10, v80).
 *   2026-10-16 — aimeat_workspace_share → PUT /v1/organisms/:id/workspace/share, its body built by
 *     services/workspace-share-input.ts as the node tool builds it.
 *   2026-10-08 — aimeat_workspace_comment forwards ai_provenance and ai_provenance_id, which
 *     POST /v1/organisms/:id/comments records (aiprov E8).
 *   2026-10-01 — aimeat_organism_create forwards `shape` and `lang` (starting shapes).
 *   2026-09-30 — aimeat_workspace_comment_delete handler (DELETE /v1/organisms/:id/comments/:commentId).
 *   2026-09-28 — aimeat_organism_update passes agent_access.
 *   2026-09-27 -- aimeat_schedule_list forwards detail (GET /v1/schedules?detail=true); aimeat_schedule_update forwards prompt with the rest.
 *   v1.6.0 -- 2026-09-25 -- aimeat_workspace_space_add, _sections_set and _suggestions reach the node's
 *     member change doors; _update forwards `member_changes`; _write files a document under a section,
 *     and _object_delete takes a deleted one out, through the section door (workspace-section-filing.ts),
 *     where both wrote the index with POST /v1/memory and read no answer.
 *   v1.5.0 -- 2026-09-06 -- organism get/join/leave/members read `organism_id`, the name the catalog
 *     publishes and the rest of this file already used. They read `id`, so the dispatch refused the
 *     published name and all four were unreachable. join carries `message`, members carries
 *     role/status -- both read by their routes and dropped here.
 *   v1.4.0 -- 2026-08-25 -- aimeat_organism_member_remove handler, so a fleet agent's call reaches the
 *     same route the two MCP doors use, `ban` included.
 *   v1.3.0 -- 2026-08-13 -- Add the aimeat_schedule_trigger connect-call handler (POST
 *     /v1/schedules/:id/trigger), parity with both MCP surfaces.
 *   v1.2.0 -- 2026-07-31 -- workspace_write takes `items: [...]` (batch, all-or-nothing) through the
 *     shared services/workspace-write-items normalisation — parity with both MCP surfaces.
 *   v1.1.0 -- 2026-07-16 -- invite passes role + workspaces; add member_add / invitation_update /
 *     invitation_cancel handlers (name-invite parity with the server MCP).
 *   v1.0.0 -- 2026-07-13 -- Extracted from tool-call.ts (max-file-lines)
 */
import type { JsonObject, ConnectCliToolDefinition } from './tool-call-helpers.js';
import { inputError, query, requiredString, optionalString, optionalNumber, optionalArray, optionalBoolean, optionalRecord, requiredArray, coerceObject, wsRoot } from './tool-call-helpers.js';
import { shareBodyFromToolInput } from '../services/workspace/operations/share-input.js';

/** location, max_members and member_visibility, under the names POST and PUT /v1/organisms read. */
function copyOrganismPlaceAndRoster(input: JsonObject, body: JsonObject): void {
    const location = optionalRecord(input, 'location'); if (location) body.location = location;
    const maxMembers = optionalNumber(input, 'max_members'); if (maxMembers !== undefined) body.max_members = maxMembers;
    const memberVisibility = optionalString(input, 'member_visibility'); if (memberVisibility) body.member_visibility = memberVisibility;
}

export const organismTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_memory_read_public',
        // A PUBLIC record only, as the node MCP tool and its description say: the general read answers a
        // `members` record to anyone it admits, and this handler gave that out under the public name
        // (the developer's decision of 2026-12-15). aimeat_memory_read still reads what the reader may.
        handler: async ({ client }, input) => {
            const r = await client.get(`/v1/memory/${encodeURIComponent(requiredString(input, 'gaii'))}/${encodeURIComponent(requiredString(input, 'key'))}`);
            const visibility = (r.data as { visibility?: unknown } | undefined)?.visibility;
            if (r.ok !== false && visibility !== undefined && visibility !== 'public') {
                return { ok: false as const, error: { code: 'ACCESS_DENIED', message: 'Access denied: entry is not public' } };
            }
            return r;
        },
    },
    {
        name: 'aimeat_organism_list',
        // Public discovery + the agent's own (possibly private) organisms. A bare GET /v1/organisms
        // is public-only, so an agent could not list an organism it is already a member of (join
        // answered ALREADY_MEMBER while this list omitted it). Mirrors the server-MCP tool.
        handler: async ({ client, config }, input) => {
            // ?visibility= narrows both reads, as GET /v1/organisms reads it (unit 3b).
            const visibility = optionalString(input, 'visibility');
            const [pub, mine] = await Promise.all([
                client.get(`/v1/organisms${query({ visibility })}`),
                client.get(`/v1/organisms${query({ member: config.owner, visibility })}`),
            ]);
            if (pub.ok === false && mine.ok === false) return pub;
            const mineList = ((mine.data as { organisms?: { id: string }[] } | undefined)?.organisms) ?? [];
            const pubList = ((pub.data as { organisms?: { id: string }[] } | undefined)?.organisms) ?? [];
            const memberIds = new Set(mineList.map(o => o.id));
            const seen = new Set<string>();
            const organisms = [...mineList, ...pubList]
                .filter(o => { if (seen.has(o.id)) return false; seen.add(o.id); return true; })
                .map(o => ({ ...o, is_member: memberIds.has(o.id) }));
            return { ...(pub.ok !== false ? pub : mine), data: { organisms, total: organisms.length } };
        },
    },
    {
        name: 'aimeat_organism_get',
        handler: ({ client }, input) => client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}`),
    },
    {
        name: 'aimeat_organism_overview',
        // The route spells it includeArchived.
        handler: ({ client }, input) => client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/overview${query({
            includeArchived: optionalBoolean(input, 'include_archived') ? 'true' : undefined,
        })}`),
    },
    {
        name: 'aimeat_organism_update',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const name = optionalString(input, 'name'); if (name !== undefined) body.name = name;
            const description = optionalString(input, 'description'); if (description !== undefined) body.description = description;
            const readme = optionalString(input, 'readme'); if (readme !== undefined) body.readme = readme;
            const interests = optionalArray(input, 'interests'); if (interests) body.interests = interests;
            const joinPolicy = optionalString(input, 'join_policy'); if (joinPolicy) body.join_policy = joinPolicy;
            const visibility = optionalString(input, 'visibility'); if (visibility) body.visibility = visibility;
            const agentAccess = optionalString(input, 'agent_access'); if (agentAccess) body.agent_access = agentAccess;
            const accessRequests = optionalString(input, 'access_requests'); if (accessRequests) body.access_requests = accessRequests;
            const joinApps = optionalArray(input, 'join_apps'); if (joinApps) body.join_apps = joinApps;
            if (input.agent_policy !== undefined) body.agent_policy = coerceObject(input.agent_policy) as JsonObject;
            copyOrganismPlaceAndRoster(input, body);
            return client.put(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}`, body);
        },
    },
    {
        name: 'aimeat_access_request',
        // `kind` picks the route and `ref` names the target on it; `check` reads the state and files nothing.
        handler: ({ client }, input) => {
            const kind = requiredString(input, 'kind');
            const ref = requiredString(input, 'ref');
            const check = optionalBoolean(input, 'check');
            const body: JsonObject = {};
            const message = optionalString(input, 'message'); if (message !== undefined) body.message = message;
            // Each branch names its route in full, so a reader (and the field-reach check) sees which
            // REST route this tool is the twin of.
            if (kind === 'app') {
                const slash = ref.indexOf('/');
                if (slash <= 0 || slash === ref.length - 1) throw new Error('INVALID_INPUT: for an app, ref is <owner>/<filename>');
                const owner = encodeURIComponent(ref.slice(0, slash)), filename = encodeURIComponent(ref.slice(slash + 1));
                return check ? client.get(`/v1/apps/${owner}/${filename}/access-request`) : client.post(`/v1/apps/${owner}/${filename}/access-request`, body);
            }
            if (kind === 'portfolio') {
                return check
                    ? client.get(`/v1/portfolio/${encodeURIComponent(ref)}/access-request`)
                    : client.post(`/v1/portfolio/${encodeURIComponent(ref)}/access-request`, body);
            }
            if (kind !== 'company') throw new Error('INVALID_INPUT: kind is app, portfolio or company');
            return check
                ? client.get(`/v1/companies/${encodeURIComponent(ref)}/access-request`)
                : client.post(`/v1/companies/${encodeURIComponent(ref)}/access-request`, body);
        },
    },
    {
        name: 'aimeat_organism_join_requests',
        handler: ({ client }, input) => client.get(
            `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/join-requests${query({ status: optionalString(input, 'status') })}`,
        ),
    },
    {
        name: 'aimeat_organism_join_request_review',
        handler: ({ client }, input) => client.post(
            `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/join-requests/${encodeURIComponent(requiredString(input, 'request_id'))}/review`,
            { decision: requiredString(input, 'decision') },
        ),
    },
    {
        name: 'aimeat_organism_join',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const message = optionalString(input, 'message'); if (message !== undefined) body.message = message;
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/join`, body);
        },
    },
    {
        name: 'aimeat_organism_leave',
        handler: ({ client }, input) => client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/leave`),
    },
    {
        name: 'aimeat_organism_members',
        handler: ({ client }, input) => client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/members${query({ role: optionalString(input, 'role'), status: optionalString(input, 'status') })}`),
    },
    // ── Organism create / backup (parity with the appdev MCP surface; thin REST wrappers, authz server-side) ──
    {
        name: 'aimeat_organism_create',
        handler: ({ client }, input) => {
            const body: JsonObject = { name: requiredString(input, 'name') };
            const description = optionalString(input, 'description'); if (description) body.description = description;
            const type = optionalString(input, 'type'); if (type) body.type = type;
            const joinPolicy = optionalString(input, 'join_policy'); if (joinPolicy) body.join_policy = joinPolicy;
            const visibility = optionalString(input, 'visibility'); if (visibility) body.visibility = visibility;
            const shape = optionalString(input, 'shape'); if (shape) body.shape = shape;
            const lang = optionalString(input, 'lang'); if (lang) body.lang = lang;
            const interests = optionalArray(input, 'interests'); if (interests) body.interests = interests;
            copyOrganismPlaceAndRoster(input, body);
            return client.post('/v1/organisms', body);
        },
    },
    {
        name: 'aimeat_organism_export',
        handler: ({ client }, input) => client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/export${query({ format: 'base64' })}`),
    },
    {
        name: 'aimeat_organism_import',
        handler: ({ client }, input) => {
            const body: JsonObject = { zip_base64: requiredString(input, 'zip_base64') };
            const preview = optionalBoolean(input, 'preview'); if (preview !== undefined) body.preview = preview;
            const people = optionalString(input, 'people'); if (people) body.people = people;
            const team = optionalBoolean(input, 'team'); if (team !== undefined) body.team = team;
            return client.post('/v1/organisms/import', body);
        },
    },
    {
        name: 'aimeat_organism_invite',
        handler: ({ client }, input) => {
            const body: JsonObject = { invitee: requiredString(input, 'invitee') };
            const role = optionalString(input, 'role'); if (role) body.role = role;
            const workspaces = optionalArray(input, 'workspaces'); if (workspaces) body.workspaces = workspaces;
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/invitations`, body);
        },
    },
    {
        name: 'aimeat_organism_member_add',
        handler: ({ client }, input) => {
            const body: JsonObject = { ghii: requiredString(input, 'ghii') };
            const role = optionalString(input, 'role'); if (role) body.role = role;
            const workspaces = optionalArray(input, 'workspaces'); if (workspaces) body.workspaces = workspaces;
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/members`, body);
        },
    },
    {
        name: 'aimeat_organism_agent_attach',
        handler: ({ client }, input) => client.post(
            `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/agents`,
            { agent_gaii: requiredString(input, 'agent_gaii') },
        ),
    },
    {
        name: 'aimeat_organism_agent_detach',
        handler: ({ client }, input) => client.delete(
            `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/agents/${encodeURIComponent(requiredString(input, 'agent_gaii'))}`,
        ),
    },
    {
        name: 'aimeat_organism_member_remove',
        handler: ({ client }, input) => {
            // `ban` rides the query string, exactly as the web door sends it.
            const ban = optionalBoolean(input, 'ban') === true ? '?ban=1' : '';
            return client.delete(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/members/${encodeURIComponent(requiredString(input, 'ghii'))}${ban}`);
        },
    },
    {
        name: 'aimeat_organism_invitation_update',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const role = optionalString(input, 'role'); if (role) body.role = role;
            const workspaces = optionalArray(input, 'workspaces'); if (workspaces) body.workspaces = workspaces;
            return client.patch(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/invitations/${encodeURIComponent(requiredString(input, 'invitee'))}`, body);
        },
    },
    {
        name: 'aimeat_organism_invitation_cancel',
        handler: ({ client }, input) => client.delete(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/invitations/${encodeURIComponent(requiredString(input, 'invitee'))}`),
    },
    {
        name: 'aimeat_organism_invitations',
        handler: ({ client }) => client.get('/v1/organisms/invitations/mine'),
    },
    {
        name: 'aimeat_organism_invitation_respond',
        handler: ({ client }, input) => {
            const decision = requiredString(input, 'decision') === 'accept' ? 'accept' : 'decline';
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/invitations/${decision}`, {});
        },
    },
    {
        name: 'aimeat_organism_search',
        handler: ({ client }, input) => {
            const ws = optionalString(input, 'ws');
            // An archive SCOPE — "exclude" (default), "only", "include" — not a flag. The route reads
            // `archived=only` and `includeArchived=true`; `archived=include` reached it as nothing, so
            // a search asked to include the archive searched without it.
            const archived = optionalString(input, 'archived');
            return client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/search${query({
                q: requiredString(input, 'q'),
                ...(ws ? { ws } : {}),
                archived: archived === 'only' ? 'only' : undefined,
                includeArchived: archived === 'include' ? 'true' : undefined,
            })}`);
        },
    },
    {
        name: 'aimeat_workspace_comment',
        handler: ({ client }, input) => {
            const body: JsonObject = {
                ws: requiredString(input, 'ws'), space: requiredString(input, 'space'),
                instance_id: requiredString(input, 'instance_id'), body: requiredString(input, 'body'),
            };
            if (input && typeof input === 'object' && 'anchor' in input && input.anchor != null) body.anchor = (input as JsonObject).anchor;
            const parentId = optionalString(input, 'parent_id'); if (parentId) body.parent_id = parentId;
            // The route records the declaration and an id from the body (aiprov E8).
            if (input.ai_provenance && typeof input.ai_provenance === 'object') body.ai_provenance = input.ai_provenance as JsonObject;
            const provenanceId = optionalString(input, 'ai_provenance_id'); if (provenanceId) body.ai_provenance_id = provenanceId;
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/comments`, body);
        },
    },
    {
        name: 'aimeat_workspace_comments',
        handler: ({ client }, input) => client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/comments${query({ ws: requiredString(input, 'ws'), space: requiredString(input, 'space'), instance_id: requiredString(input, 'instance_id') })}`),
    },
    {
        name: 'aimeat_workspace_comment_delete',
        handler: ({ client }, input) => client.delete(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/comments/${encodeURIComponent(requiredString(input, 'comment_id'))}${query({ ws: requiredString(input, 'ws'), space: requiredString(input, 'space'), instance_id: requiredString(input, 'instance_id') })}`),
    },
    {
        name: 'aimeat_workspace_follow',
        handler: ({ client }, input) => {
            const at = {
                organism_id: requiredString(input, 'organism_id'), ws: requiredString(input, 'ws'),
                space: requiredString(input, 'space'), instance_id: requiredString(input, 'instance_id'),
            };
            return input.follow === false
                ? client.delete(`/v1/workspace-follows${query(at)}`)
                : client.post('/v1/workspace-follows', at);
        },
    },
    {
        name: 'aimeat_workspace_follows',
        handler: ({ client }, input) => client.get(`/v1/workspace-follows${query({
            organism_id: optionalString(input, 'organism_id'), ws: optionalString(input, 'ws'),
            limit: input.limit === undefined ? undefined : String(input.limit), cursor: optionalString(input, 'cursor'),
        })}`),
    },
    // ── Workspace ROW spaces. This is the door a fleet daemon actually calls, and it is the one a
    //    parameter added to the other two has historically failed to reach. ──
    {
        name: 'aimeat_workspace_rows_append',
        handler: ({ client }, input) => {
            const org = encodeURIComponent(requiredString(input, 'organism_id'));
            const space = encodeURIComponent(requiredString(input, 'space'));
            const rows = Array.isArray(input.rows) ? input.rows : null;
            const payload: JsonObject = rows?.length
                ? { rows }
                : { body: input.body, row_id: input.row_id, occurred_at: input.occurred_at, expected_updated_at: input.expected_updated_at };
            return client.post(`/v1/organisms/${org}/workspace/rows/${space}${query({ ws: requiredString(input, 'ws') })}`, payload);
        },
    },
    {
        name: 'aimeat_workspace_rows_read',
        handler: ({ client }, input) => {
            const org = encodeURIComponent(requiredString(input, 'organism_id'));
            const space = encodeURIComponent(requiredString(input, 'space'));
            // Every declared field in `where` rides the query string as itself: the route reads any
            // non-reserved parameter as a filter, and refuses one the space does not index.
            const params: Record<string, string | undefined> = { ws: requiredString(input, 'ws') };
            const where = input.where;
            if (where && typeof where === 'object' && !Array.isArray(where)) {
                for (const [k, v] of Object.entries(where as JsonObject)) if (v != null) params[k] = String(v);
            }
            params.since = optionalString(input, 'since');
            params.until = optionalString(input, 'until');
            params.changed_since = optionalString(input, 'changed_since');
            params.cursor = optionalString(input, 'cursor');
            params.order = optionalString(input, 'order');
            if (typeof input.limit === 'number') params.limit = String(input.limit);
            return client.get(`/v1/organisms/${org}/workspace/rows/${space}${query(params)}`);
        },
    },
    {
        name: 'aimeat_workspace_rows_stats',
        handler: ({ client }, input) => {
            const org = encodeURIComponent(requiredString(input, 'organism_id'));
            const space = encodeURIComponent(requiredString(input, 'space'));
            return client.get(`/v1/organisms/${org}/workspace/rows/${space}/stats${query({ ws: requiredString(input, 'ws') })}`);
        },
    },
    {
        name: 'aimeat_workspace_rows_delete',
        handler: ({ client }, input) => {
            const org = encodeURIComponent(requiredString(input, 'organism_id'));
            const space = encodeURIComponent(requiredString(input, 'space'));
            const ws = requiredString(input, 'ws');
            const rowId = optionalString(input, 'row_id');
            const before = optionalString(input, 'before');
            if (!!rowId === !!before) {
                throw inputError('Pass exactly one of `row_id` (remove that row) or `before` (remove everything created before that ISO timestamp).');
            }
            return rowId
                ? client.delete(`/v1/organisms/${org}/workspace/rows/${space}/${encodeURIComponent(rowId)}${query({ ws })}`)
                : client.delete(`/v1/organisms/${org}/workspace/rows/${space}${query({ ws, before })}`);
        },
    },
    {
        name: 'aimeat_workspace_rows_revisions',
        handler: ({ client }, input) => {
            const org = encodeURIComponent(requiredString(input, 'organism_id'));
            const space = encodeURIComponent(requiredString(input, 'space'));
            const rowId = encodeURIComponent(requiredString(input, 'row_id'));
            return client.get(`/v1/organisms/${org}/workspace/rows/${space}/${rowId}/revisions${query({ ws: requiredString(input, 'ws') })}`);
        },
    },
    {
        name: 'aimeat_workspace_rows_restore',
        handler: ({ client }, input) => {
            const org = encodeURIComponent(requiredString(input, 'organism_id'));
            const space = encodeURIComponent(requiredString(input, 'space'));
            const rowId = encodeURIComponent(requiredString(input, 'row_id'));
            const revisionId = encodeURIComponent(requiredString(input, 'revision_id'));
            return client.post(`/v1/organisms/${org}/workspace/rows/${space}/${rowId}/revisions/${revisionId}/restore${query({ ws: requiredString(input, 'ws') })}`, {});
        },
    },
    // ── In-place DOCUMENT edits. Same door, same reason as the row entries above: this is what a
    //    fleet daemon actually calls, and it is the surface a parameter added to the other two has
    //    historically failed to reach. `section` is optional on the append and required on the
    //    replace, and both ride in the BODY — the route reads nothing about the edit from the URL.
    {
        name: 'aimeat_workspace_doc_append',
        handler: ({ client }, input) => {
            const org = encodeURIComponent(requiredString(input, 'organism_id'));
            const space = encodeURIComponent(requiredString(input, 'space'));
            const docId = encodeURIComponent(requiredString(input, 'id'));
            const section = optionalString(input, 'section');
            return client.post(
                `/v1/organisms/${org}/workspace/documents/${space}/${docId}/append${query({ ws: requiredString(input, 'ws') })}`,
                { markdown: requiredString(input, 'markdown'), ...(section ? { section } : {}) },
            );
        },
    },
    {
        name: 'aimeat_workspace_doc_section_replace',
        handler: ({ client }, input) => {
            const org = encodeURIComponent(requiredString(input, 'organism_id'));
            const space = encodeURIComponent(requiredString(input, 'space'));
            const docId = encodeURIComponent(requiredString(input, 'id'));
            return client.post(
                `/v1/organisms/${org}/workspace/documents/${space}/${docId}/section${query({ ws: requiredString(input, 'ws') })}`,
                { section: requiredString(input, 'section'), markdown: requiredString(input, 'markdown') },
            );
        },
    },
    // ── Agent SCHEDULES (parity with the agent MCP surface; routes enforce ownership). create/list/
    //    update/delete wrap /v1/schedules; report_internal is a structured memory write (no REST route). ──
    {
        name: 'aimeat_schedule_create',
        // An agent_task schedule runs as target_agent, else as the calling agent, as the node MCP tool
        // sets it (mcp/agent-schedules.ts). The route reads agent_name before target_agent, so the
        // body names the one agent; without it the route answered AGENT_REQUIRED.
        handler: ({ client, config }, input) => {
            if (input.kind !== 'agent_task') return client.post('/v1/schedules', input);
            const { agent_name: _picked, ...rest } = input;
            void _picked;
            return client.post('/v1/schedules', { ...rest, agent_name: optionalString(input, 'target_agent') ?? config.agent });
        },
    },
    {
        name: 'aimeat_schedule_list',
        // → GET /v1/schedules, with ?detail=true for each schedule's prompt.
        handler: ({ client }, input) => client.get(optionalBoolean(input, 'detail') ? '/v1/schedules?detail=true' : '/v1/schedules'),
    },
    {
        name: 'aimeat_schedule_update',
        handler: ({ client }, input) => {
            const id = requiredString(input, 'schedule_id');
            const { schedule_id: _omit, ...rest } = input;
            void _omit;
            return client.patch(`/v1/schedules/${encodeURIComponent(id)}`, rest);
        },
    },
    {
        name: 'aimeat_schedule_delete',
        handler: ({ client }, input) => client.delete(`/v1/schedules/${encodeURIComponent(requiredString(input, 'schedule_id'))}`),
    },
    {
        name: 'aimeat_schedule_trigger',
        handler: ({ client }, input) => client.post(`/v1/schedules/${encodeURIComponent(requiredString(input, 'schedule_id'))}/trigger`, {}),
    },
    {
        name: 'aimeat_schedule_report_internal',
        // → PUT /v1/schedules/self-report, the node MCP tool's function (services/schedule/self-report.ts):
        // the record, the ids and the `scheduler` event the owner's Agents page listens for are decided there.
        handler: ({ client }, input) => client.put('/v1/schedules/self-report', { entries: requiredArray(input, 'entries') }),
    },
    // ── Organism WORKSPACES (parity with the appdev MCP surface; the routes enforce membership,
    //    schema validation, the creator-gate, and the publish gate — so authz is unchanged here) ──
    {
        name: 'aimeat_workspace_list',
        // The membership-gated discovery route aggregates the registry across ALL member identities and
        // resolves access by owner — a raw /v1/memory prefix read is caller-scoped, so a sub-agent (whose
        // identity ≠ the owner that wrote the registry) would see an empty list.
        handler: async ({ client }, input) => {
            const orgId = requiredString(input, 'organism_id');
            const resp = await client.get(`/v1/organisms/${encodeURIComponent(orgId)}/workspaces`);
            if (!resp.ok) return resp;
            const workspaces = (resp.data as { workspaces?: unknown[] } | undefined)?.workspaces ?? [];
            return { ok: true, data: { organism_id: orgId, workspaces } };
        },
    },
    {
        name: 'aimeat_workspace_read',
        // → GET /v1/organisms/:id/workspace/index: readWorkspaceOp(), the index or the named ids,
        // as the node's MCP answers. This definition read GET /v1/organisms/:id/workspace, which reads
        // none of ids, space or include_archived, so every read was the whole workspace.
        // bounded=true on every call: a tool answer has a size limit, so the index comes one page per
        // space and a batch-open stops at the size of one answer, as on the node's MCP.
        handler: ({ client }, input) => {
            const ids = optionalArray(input, 'ids')?.filter((i): i is string => typeof i === 'string');
            const limit = optionalNumber(input, 'limit');
            return client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspace/index${query({
                ws: requiredString(input, 'ws'),
                ids: ids?.length ? ids.join(',') : undefined,
                space: optionalString(input, 'space'),
                include_archived: optionalBoolean(input, 'include_archived') ? 'true' : undefined,
                archived: optionalString(input, 'archived') === 'only' ? 'only' : undefined,
                bounded: 'true',
                limit: limit !== undefined ? String(limit) : undefined,
                cursor: optionalString(input, 'cursor'),
                q: optionalString(input, 'q'),
            })}`);
        },
    },
    {
        name: 'aimeat_workspace_overview',
        handler: ({ client }, input) => client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspace/overview${query({ ws: requiredString(input, 'ws') })}`),
    },
    {
        name: 'aimeat_workspace_write',
        // → POST /v1/organisms/:id/workspace/drafts: writeWorkspaceDraftsOp(), the node MCP tool's own
        // function. Every item is resolved and schema-validated before any is written, each is filed
        // under its section by the node, and one declaration is recorded per item. This definition
        // wrote each draft with POST /v1/memory and filed it with a second call, a copy of all three.
        handler: ({ client }, input) => {
            const body: JsonObject = { ws: requiredString(input, 'ws') };
            for (const field of ['space', 'value', 'id', 'section', 'items', 'ai_provenance', 'ai_provenance_id'] as const) {
                if (input[field] !== undefined) body[field] = input[field];
            }
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspace/drafts`, body);
        },
    },
    {
        name: 'aimeat_workspace_publish',
        handler: ({ client }, input) => {
            const body: JsonObject = { ws: requiredString(input, 'ws'), namespace: requiredString(input, 'namespace'), id: requiredString(input, 'id') };
            // The optimistic lock the route reads; a namespace that requires it refused every publish
            // made here.
            const expected = optionalNumber(input, 'expected_version'); if (expected !== undefined) body.expected_version = expected;
            // The note to the approver; the route checks it.
            if (input.note !== undefined) body.note = input.note;
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/publish`, body);
        },
    },
    {
        name: 'aimeat_workspace_share',
        // → PUT /v1/organisms/:id/workspace/share: setWorkspaceShareOp(), the node MCP tool's own
        // function. The body is built by the same function the node tool builds it with.
        handler: ({ client }, input) => {
            const built = shareBodyFromToolInput({
                space: input.space, id: input.id, shared: input.shared, access: input.access, password: input.password, until: input.until,
                ics_key: input.ics_key,
            });
            if ('error' in built) throw inputError(built.error);
            return client.put(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspace/share${query({ ws: requiredString(input, 'ws') })}`, built.body as JsonObject);
        },
    },
    {
        name: 'aimeat_workspace_revert_to_draft',
        handler: ({ client }, input) => client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/revert`, {
            ws: requiredString(input, 'ws'), namespace: requiredString(input, 'namespace'), id: requiredString(input, 'id'),
        }),
    },
    {
        name: 'aimeat_workspace_update',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            if (typeof input.name === 'string') body.name = input.name;
            if (typeof input.readme === 'string') body.readme = input.readme;
            const add = coerceObject(input.add_spaces); if (Array.isArray(add)) body.add_spaces = add;
            if (input.manifest !== undefined) body.manifest = coerceObject(input.manifest);
            if (input.schemas !== undefined) body.schemas = coerceObject(input.schemas);
            const apps = coerceObject(input.apps); if (Array.isArray(apps)) body.apps = apps;
            const memberChanges = optionalString(input, 'member_changes'); if (memberChanges !== undefined) body.member_changes = memberChanges;
            const agentModel = optionalString(input, 'workflow_agent_model'); if (agentModel !== undefined) body.workflow_agent_model = agentModel;
            if (input.agent_policy !== undefined) body.agent_policy = coerceObject(input.agent_policy) as JsonObject;
            if (Object.keys(body).length === 0) throw inputError('Provide a name, readme, add_spaces, manifest, schemas, apps, member_changes, workflow_agent_model and/or agent_policy.');
            // Added after the check above: a version alone changes nothing, so it does not count as a change.
            const expected = optionalNumber(input, 'expected_version'); if (expected !== undefined) body.expected_version = expected;
            return client.put(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspace${query({ ws: requiredString(input, 'ws') })}`, body);
        },
    },
    {
        name: 'aimeat_workspace_create',
        // → POST /v1/organisms/:id/workspaces: provisionWorkspace(), which the node's MCP tool runs too
        // (manifest envelope, space normalisation, schema locks, readme and the registry entry, under
        // the owner). This definition wrote those records itself with POST /v1/memory, without the
        // envelope backfill or the space check, and registered the workspace under whichever
        // identity made the call.
        handler: ({ client }, input) => {
            const body: JsonObject = {
                name: requiredString(input, 'name'),
                manifest: coerceObject(input.manifest) as JsonObject,
            };
            if (input.schemas !== undefined) body.schemas = coerceObject(input.schemas) as JsonObject;
            const readme = optionalString(input, 'readme'); if (readme !== undefined) body.readme = readme;
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspaces`, body);
        },
    },
    {
        name: 'aimeat_workspace_object_delete',
        handler: async ({ client }, input) => {
            const orgId = requiredString(input, 'organism_id');
            const ws = requiredString(input, 'ws');
            const namespace = requiredString(input, 'namespace');
            const id = requiredString(input, 'id');
            const base = `${wsRoot(orgId, ws)}.${namespace}.${id}`;
            // The batched delete route with one id: services/workspace/records-delete-op.ts, which asks
            // what the node MCP tool asks (membership, the workflow space, the fenced space, the
            // workspace write rule, the append-only guard, the team gate) and removes the section
            // index entry. This handler listed the keys with GET /v1/memory and deleted them one by
            // one: an agent's listing does not show its owner's rows, so it answered NOT_FOUND for a
            // record that existed, and an owner's delete skipped every guard above.
            const r = await client.post(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/records/delete`, { ws, namespace, ids: [id] });
            if (!r.ok) return r;
            const data = r.data as { deleted?: { id: string; keys: number }[]; failed?: { id: string; reason: string }[] } | undefined;
            const done = data?.deleted?.find(d => d.id === id);
            if (!done) return { ok: false, error: { code: 'NOT_FOUND', message: `Nothing to delete at ${base} (no record/draft/latest/version).` } };
            return { ok: true, data: { deleted: base, keys: done.keys } };
        },
    },
    {
        name: 'aimeat_workspace_access',
        handler: ({ client }, input) => {
            const orgId = requiredString(input, 'organism_id');
            const ws = requiredString(input, 'ws');
            const action = requiredString(input, 'action');
            const orgPath = `/v1/organisms/${encodeURIComponent(orgId)}/workspace-access`;
            if (action === 'list') return client.get(`${orgPath}${query({ ws })}`);
            if (action === 'decide') {
                const requester = optionalString(input, 'requester');
                if (!requester) throw inputError("action='decide' needs a requester.");
                const body: JsonObject = { ws, requester, decision: optionalString(input, 'decision') === 'deny' ? 'deny' : 'approve' };
                const role = optionalString(input, 'role'); if (role === 'viewer' || role === 'contributor') body.role = role;
                return client.post(`${orgPath}/decision`, body);
            }
            if (action === 'request') {
                const body: JsonObject = { ws };
                const message = optionalString(input, 'message'); if (message != null) body.message = message;
                return client.post(orgPath, body);
            }
            throw inputError("action must be 'request', 'list' or 'decide'.");
        },
    },
    {
        name: 'aimeat_workspace_member_grant',
        handler: async ({ client }, input) => {
            const orgId = requiredString(input, 'organism_id');
            const grantee = requiredString(input, 'grantee');
            const role = requiredString(input, 'role');
            if (role !== 'viewer' && role !== 'contributor') throw inputError("role must be 'viewer' or 'contributor'.");
            const targets = [...new Set([
                ...(optionalString(input, 'ws') ? [optionalString(input, 'ws') as string] : []),
                ...(optionalArray(input, 'workspaces') ?? []).filter((w): w is string => typeof w === 'string' && w.trim() !== ''),
            ])];
            if (!targets.length) throw inputError('Provide `ws` and/or `workspaces`.');
            const orgPath = `/v1/organisms/${encodeURIComponent(orgId)}/workspace-access/grant`;
            const results: Array<{ ws: string; status: string; role?: string }> = [];
            // Where the grantee stands in the organism, from the first grant: the later ones find the
            // invitation that one sent, and answer it as waiting.
            let standing: JsonObject = {};
            for (const w of targets) {
                const r = await client.post(orgPath, { ws: w, grantee, role });
                if (r.ok === false) {
                    const creator = (r.error?.details as { reason?: string } | undefined)?.reason === 'workspace_creator';
                    results.push({ ws: w, status: creator ? 'skipped_creator' : 'forbidden_or_not_found' });
                    continue;
                }
                results.push({ ws: w, status: 'granted', role });
                const said = (r.data ?? {}) as JsonObject;
                if (!('organism_member' in standing)) {
                    standing = Object.fromEntries(['organism_member', 'invitation', 'invitation_refusal'].filter(k => k in said).map(k => [k, said[k]]));
                }
            }
            const data = { grantee, role, granted: results.filter(r => r.status === 'granted').length, total: targets.length, results, ...standing };
            // Refused on every workspace is a refusal, not a grant of nothing.
            return results.every(r => r.status === 'forbidden_or_not_found')
                ? { ok: false, data, error: { code: 'ACCESS_DENIED', message: 'Every workspace refused the grant: the workspace does not exist, or you are neither its creator nor an organism admin.' } }
                : { ok: true, data };
        },
    },
    {
        name: 'aimeat_workspace_member_revoke',
        handler: async ({ client }, input) => {
            const orgId = requiredString(input, 'organism_id');
            const grantee = requiredString(input, 'grantee');
            const targets = [...new Set([
                ...(optionalString(input, 'ws') ? [optionalString(input, 'ws') as string] : []),
                ...(optionalArray(input, 'workspaces') ?? []).filter((w): w is string => typeof w === 'string' && w.trim() !== ''),
            ])];
            if (!targets.length) throw inputError('Provide `ws` and/or `workspaces`.');
            const orgPath = `/v1/organisms/${encodeURIComponent(orgId)}/workspace-access/revoke`;
            const results: Array<{ ws: string; status: string; revoked?: number }> = [];
            for (const w of targets) {
                const r = await client.post(orgPath, { ws: w, grantee });
                if (r.ok === false) { results.push({ ws: w, status: 'forbidden_or_not_found' }); continue; }
                const n = Number((r.data as { revoked?: number } | undefined)?.revoked ?? 0);
                results.push({ ws: w, status: n > 0 ? 'revoked' : 'not_a_member', revoked: n });
            }
            const data = { grantee, revoked: results.filter(r => r.status === 'revoked').length, total: targets.length, results };
            // `not_a_member` is an answer; refused on every workspace is a refusal.
            return results.every(r => r.status === 'forbidden_or_not_found')
                ? { ok: false, data, error: { code: 'ACCESS_DENIED', message: 'Every workspace refused the revoke: the workspace does not exist, or you are neither its creator nor an organism admin.' } }
                : { ok: true, data };
        },
    },
    {
        name: 'aimeat_workspace_members',
        // The route answers the access panel ({ ws, requests, members }); this tool answers the members.
        handler: async ({ client }, input) => {
            const orgId = requiredString(input, 'organism_id');
            const ws = requiredString(input, 'ws');
            const resp = await client.get(`/v1/organisms/${encodeURIComponent(orgId)}/workspace-access${query({ ws })}`);
            if (!resp.ok) return resp;
            return { ...resp, data: { ws, members: (resp.data as { members?: unknown[] } | undefined)?.members ?? [] } };
        },
    },
    // ── A member's change to a workspace, and the decision on a member's suggestion: the node's REST
    //    doors, which apply the workspace's rule and decide who may decide. ──
    {
        name: 'aimeat_workspace_space_add',
        handler: ({ client }, input) => {
            const body: JsonObject = { spaces: coerceObject(input.spaces) as JsonObject };
            if (input.schemas !== undefined) body.schemas = coerceObject(input.schemas) as JsonObject;
            return client.post(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspace/spaces${query({ ws: requiredString(input, 'ws') })}`, body);
        },
    },
    {
        name: 'aimeat_workspace_sections_set',
        handler: ({ client }, input) => client.put(
            `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspace/sections/${encodeURIComponent(requiredString(input, 'space'))}${query({ ws: requiredString(input, 'ws') })}`,
            { sections: coerceObject(input.sections) as JsonObject },
        ),
    },
    {
        name: 'aimeat_workspace_suggestions',
        handler: ({ client }, input) => {
            const base = `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/workspace/suggestions`;
            const action = requiredString(input, 'action');
            if (action === 'list') return client.get(`${base}${query({ ws: optionalString(input, 'ws'), status: optionalString(input, 'status') })}`);
            if (action === 'decide') {
                const sid = optionalString(input, 'suggestion_id');
                if (!sid) throw inputError("action='decide' needs a suggestion_id: list them with action='list'.");
                const body: JsonObject = {};
                const decision = optionalString(input, 'decision'); if (decision !== undefined) body.decision = decision;
                const note = optionalString(input, 'note'); if (note !== undefined) body.note = note;
                const revision = optionalNumber(input, 'revision'); if (revision !== undefined) body.revision = revision;
                return client.post(`${base}/${encodeURIComponent(sid)}`, body);
            }
            throw inputError("action must be 'list' or 'decide'.");
        },
    },
    // NOTE: the organism email-invitation tools (aimeat_organism_invite_email / _invitations_email /
    // _invitation_email_cancel) are NOT cliFallback — they are exposed on the connector MCP surface
    // (mcp/tools/organisms.ts) but intentionally have no `aimeat connect call` shell handler, so no orphan
    // handler is added here.
];
