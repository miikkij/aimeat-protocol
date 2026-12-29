/**
 * @file src/tool-dispatch/tool-call-defs-admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's CORS connect-call tool definitions: the CORS page in one read and the
 *   write that sets or clears a person's or an agent's list. Their own file because
 *   tool-call-defs-core.ts sits eight lines under the 800-line ceiling; the next operator page's
 *   tools belong here beside them.
 * @structure adminCliTools[] -- the shell handler table, registered by tool-call.ts
 * @usage import { adminCliTools } from './tool-call-defs-admin.js';
 * @version-history
 *   2026-12-25 — aimeat_admin_service_access sends view=operator on list and accounts, so it answers the
 *     operator only, as the node MCP tool does.
 *   2026-12-25 — aimeat_admin_statistics refuses a half-stated or malformed period, as the node MCP tool does.
 *   2026-12-24 — aimeat_admin_federation_join forwards name (tier home) and end (tier home_account).
 *   2026-12-24 — aimeat_admin_federation_support_set (PUT /v1/federation/peers/:nodeId/support; Jouni, 2026-12-24).
 *   2026-12-23 — aimeat_admin_app_errors_review (POST /v1/admin/app-errors/review with owner, app and until).
 *   2026-12-23 — aimeat_admin_federation_request_decide (PUT /v1/admin/peering/requests/:id with decision,
 *     replace_key and reason; security review portion 47).
 *   2026-12-23 — aimeat_admin_federation_peer_remove forwards `close_member_accounts` (security review portion 46).
 *   2026-12-23 — aimeat_admin_disputes forwards `limit` and `cursor` (security review portion 43).
 *   2026-12-23 — aimeat_federation_network: preview_rules, publish_rules forwards `digest` and revoke `rejoin`;
 *     aimeat_admin_federation_peer_remove forwards `withdraw_networks` (security review portion 47).
 *   2026-12-22 — aimeat_admin_federation_join (POST /v1/admin/federation/join with url, tier and role).
 *   2026-12-21 — aimeat_admin_app_errors (GET /v1/admin/app-errors, limit forwarded).
 *   2026-12-16 — aimeat_federation_network "own_nodes": PUT /v1/federation/networks/{id}/own-nodes-rule (federation phase C.1).
 *   2026-12-15 — aimeat_federation_network: the anchor actions (federation phase 5.5).
 *   2026-12-14 -- aimeat_package_sale sends repository_link with needs, offer and revoke too, as the node
 *     MCP tool does; only claim and grant carried it.
 *   2026-12-14 -- aimeat_federation_network "connect" forwards `agreement` (federation phase 4, 4.4).
 *   2026-12-14 -- aimeat_federation_network "connect" and "leave" forward `hub` (federation phase 4, L1).
 *   2026-12-13 -- aimeat_federation_network "distribution": PUT /v1/federation/networks/{id}/distribution.
 *   2026-12-13 -- aimeat_federation_network: each action one route of routes/federation-peer/network.ts
 *     (GET and POST /v1/federation/networks, PUT .../roles, POST .../publish and .../invites, DELETE
 *     .../members/:nodeId, POST /v1/federation/network/join, /connect-to and /sync).
 *   2026-11-26 -- aimeat_admin_service_access actions account_off and account_on (PUT
 *     /v1/operator-services/:id/accounts/:account, body on and reason).
 *   2026-11-26 -- aimeat_admin_service_access (GET /v1/operator-services, GET /v1/operator-services/:id/accounts
 *     with limit and cursor).
 *   2026-11-19 -- aimeat_admin_hook_set forwards `when_missing`, and `actions` only when given.
 *   2026-11-14 -- aimeat_admin_usage forwards report, owner, from, to, grain, series and limit to
 *     GET /v1/admin/usage/summary when any report parameter is given.
 *   2026-11-13 -- aimeat_admin_knowledge forwards `author` (unit 3b).
 *   v1.14.0 -- 2026-11-15 -- aimeat_admin_disputes (GET /v1/admin/disputes and /:id) and
 *     aimeat_admin_dispute_rule (POST /v1/admin/disputes/:id/rule).
 *   2026-12-24 -- aimeat_admin_backup (GET and POST /v1/admin/backups).
 *   v1.13.0 -- 2026-11-05 -- aimeat_admin_key_reencrypt (GET and POST /v1/admin/encryption/reencrypt;
 *     codebase analysis 2026-11-03, decision 4a of 2026-11-05).
 *   v1.12.0 -- 2026-10-31 -- aimeat_admin_federation_settlement_ceiling_set (PUT /v1/federation/peers/
 *     :nodeId/settlement-ceiling; secaudit2026oct31w2 round 10).
 *   v1.11.0 -- 2026-10-02 -- aimeat_package_sale action review (POST /v1/package-sales/catalogue/review).
 *   v1.10.0 -- 2026-10-02 -- aimeat_package_sale gains offer, claim, catalogue, price, requests and decide;
 *     aimeat_package_claim (POST /v1/package-claims). Package sale design, phase 3.
 *   v1.9.0 -- 2026-10-01 -- aimeat_admin_federation_peer_remove (DELETE /v1/federation/peers/:nodeId).
 *   v1.8.0 -- 2026-09-30 -- aimeat_admin_node_update (GET /v1/admin/node-update, refresh forwarded).
 *   v1.7.0 -- 2026-09-29 -- aimeat_package_sale (GET, PUT, DELETE /v1/package-sales/...), every field forwarded.
 *   v1.6.0 -- 2026-09-28 -- aimeat_admin_install_set (POST /v1/install-sets/apply, GET /v1/install-sets):
 *     action, install_set and secrets forwarded.
 *   v1.5.0 -- 2026-09-25 -- aimeat_admin_federation_relay_claim_set (PUT /v1/federation/peers/:nodeId/
 *     relay-claim), node_id and relay_claim both forwarded.
 *   v1.4.0 -- 2026-09-12 -- aimeat_admin_federation (GET /v1/admin/federation/overview), the third
 *     surface of the Federation page's one read. It takes no parameters: the whole page is the answer.
 *   v1.3.0 -- 2026-09-12 -- aimeat_admin_knowledge (GET /v1/admin/knowledge), the third surface of
 *     the Knowledge page's one read, with all six filters forwarded independently.
 *   v1.2.0 -- 2026-09-12 -- aimeat_admin_statistics (GET /v1/stats, with from and to forwarded as
 *     a pair), the third surface of the Statistics page's one read.
 *   v1.1.0 -- 2026-09-12 -- aimeat_admin_hooks (GET /v1/admin/hooks) and aimeat_admin_hook_set
 *     (PUT /v1/admin/hooks/:hook), on the third surface in the same change as the other two.
 *   v1.0.0 -- 2026-09-08 -- Initial: aimeat_admin_cors_overview (GET /v1/admin/cors/overview) and
 *     aimeat_admin_cors_set (the two PUT cors routes, chosen by the `#` in `who`).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { inputError, requiredString, requiredValue, optionalString, optionalNumber, optionalBoolean, optionalArray, query } from './tool-call-helpers.js';
import { USAGE_REPORT_PARAMS } from '../models/tool-input-vocabulary.js';
import { statsPeriodRefusal } from '../utils/stats-period.js';

export const adminCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_admin_cors_overview',
        handler: ({ client }) => client.get('/v1/admin/cors/overview'),
    },
    {
        name: 'aimeat_admin_hooks',
        handler: ({ client }) => client.get('/v1/admin/hooks'),
    },
    {
        name: 'aimeat_admin_federation',
        handler: ({ client }) => client.get('/v1/admin/federation/overview'),
    },
    {
        // THE THIRD SURFACE forwards both: `node_id` picks the peer in the path, `relay_claim` is the
        // body, and the route refuses any word but optional, required and node.
        name: 'aimeat_admin_federation_relay_claim_set',
        handler: ({ client }, input) =>
            client.put(`/v1/federation/peers/${encodeURIComponent(requiredString(input, 'node_id'))}/relay-claim`,
                { relay_claim: requiredString(input, 'relay_claim') }),
    },
    {
        // THE THIRD SURFACE forwards both: `node_id` picks the peer in the path, `settlement_ceiling`
        // is the body, and the route refuses anything but a whole number, none and node.
        name: 'aimeat_admin_federation_settlement_ceiling_set',
        handler: ({ client }, input) =>
            client.put(`/v1/federation/peers/${encodeURIComponent(requiredString(input, 'node_id'))}/settlement-ceiling`,
                { settlement_ceiling: requiredString(input, 'settlement_ceiling') }),
    },
    {
        // THE THIRD SURFACE forwards both: `node_id` picks the peer in the path, `support` is the body.
        name: 'aimeat_admin_federation_support_set',
        handler: ({ client }, input) =>
            client.put(`/v1/federation/peers/${encodeURIComponent(requiredString(input, 'node_id'))}/support`,
                { support: optionalBoolean(input, 'support') }),
    },
    {
        // THE THIRD SURFACE forwards all five: `node_id` in the path, `emergency`, `reason`, `withdraw_networks` and
        // `close_member_accounts` as the query the route reads (a DELETE here carries no body). Without `emergency` the route starts
        // the grace period, as the page's plain remove does.
        name: 'aimeat_admin_federation_peer_remove',
        handler: ({ client }, input) => client.delete(`/v1/federation/peers/${encodeURIComponent(requiredString(input, 'node_id'))}${query({
            emergency: optionalBoolean(input, 'emergency') === true ? 'true' : undefined,
            reason: optionalString(input, 'reason'),
            withdraw_networks: optionalArray(input, 'withdraw_networks')?.join(',') || undefined,
            close_member_accounts: optionalBoolean(input, 'close_member_accounts') === true ? 'true' : undefined,
        })}`),
    },
    {
        // Approve or reject a waiting peering request; the route compares `replace_key` with the held peer's key.
        name: 'aimeat_admin_federation_request_decide',
        handler: ({ client }, input) => client.put(`/v1/admin/peering/requests/${encodeURIComponent(requiredString(input, 'request_id'))}`, {
            decision: requiredString(input, 'decision'),
            replace_key: optionalString(input, 'replace_key'),
            reason: optionalString(input, 'reason'),
        }),
    },
    {
        // Ask another node to become this node's peer; the route checks and answers every refusal.
        name: 'aimeat_admin_federation_join',
        handler: ({ client }, input) => client.post('/v1/admin/federation/join', {
            url: optionalString(input, 'url'),
            tier: optionalString(input, 'tier'),
            end: input.end === true ? true : undefined,
            role: optionalString(input, 'role'),
            name: optionalString(input, 'name'),
        }),
    },
    {
        // Networks of nodes: each action is one route of routes/federation-peer/network.ts, with its
        // parameters forwarded as given; the route validates them and answers the refusal codes.
        name: 'aimeat_federation_network',
        handler: ({ client }, input) => {
            const action = optionalString(input, 'action') ?? 'status';
            const net = () => encodeURIComponent(requiredString(input, 'network'));
            switch (action) {
                case 'status': return client.get('/v1/federation/networks');
                case 'create': return client.post('/v1/federation/networks', {
                    id: requiredString(input, 'network'), name: requiredString(input, 'name'),
                    ...(input.roles !== undefined ? { roles: input.roles } : {}),
                });
                case 'roles': return client.put(`/v1/federation/networks/${net()}/roles`, { roles: requiredValue(input, 'roles') });
                case 'preview_rules': return client.get(`/v1/federation/networks/${net()}/publish/preview`);
                case 'publish_rules': return client.post(`/v1/federation/networks/${net()}/publish`, {
                    ...(optionalString(input, 'digest') ? { digest: optionalString(input, 'digest') } : {}),
                });
                case 'invite': return client.post(`/v1/federation/networks/${net()}/invites`, {
                    role: requiredString(input, 'role'),
                    ...(optionalNumber(input, 'ttl_hours') !== undefined ? { ttl_hours: optionalNumber(input, 'ttl_hours') } : {}),
                    ...(optionalString(input, 'label') ? { label: optionalString(input, 'label') } : {}),
                    ...(optionalString(input, 'node_id') ? { node_id: optionalString(input, 'node_id') } : {}),
                    ...(Array.isArray(input.tags) ? { tags: input.tags } : {}),
                });
                case 'revoke': return client.delete(`/v1/federation/networks/${net()}/members/${encodeURIComponent(requiredString(input, 'node_id'))}${query({ rejoin: optionalString(input, 'rejoin') })}`);
                case 'distribution': return client.put(`/v1/federation/networks/${net()}/distribution`, { group: requiredString(input, 'group') });
                case 'own_nodes': return client.put(`/v1/federation/networks/${net()}/own-nodes-rule`, { own_nodes: input.own_nodes ?? null });
                case 'join': return client.post('/v1/federation/network/join', {
                    hub_url: requiredString(input, 'hub_url'),
                    ...(optionalString(input, 'code') ? { code: optionalString(input, 'code') } : { network: requiredString(input, 'network') }),
                });
                case 'connect': return client.post('/v1/federation/network/connect-to', {
                    network: requiredString(input, 'network'), member_url: requiredString(input, 'member_url'),
                    ...(optionalString(input, 'hub') ? { hub: optionalString(input, 'hub') } : {}),
                    ...(optionalString(input, 'agreement') ? { agreement: optionalString(input, 'agreement') } : {}),
                });
                case 'sync': return client.post('/v1/federation/network/sync', {});
                case 'leave': return client.post('/v1/federation/network/leave', {
                    network: requiredString(input, 'network'),
                    ...(optionalString(input, 'hub') ? { hub: optionalString(input, 'hub') } : {}),
                });
                // Anchors (federation phase 5.5): routes/federation-peer/anchors.ts.
                case 'anchors': return client.get('/v1/federation/anchors');
                case 'anchor_trust': return client.post('/v1/federation/anchors', { url: requiredString(input, 'anchor_url') });
                case 'anchor_untrust': return client.delete(`/v1/federation/anchors/${encodeURIComponent(requiredString(input, 'node_id'))}`);
                case 'anchor_sync': return client.post('/v1/federation/anchors/sync', {});
                case 'vouch': return client.post('/v1/federation/anchor/vouches', {
                    ...(optionalString(input, 'anchor_url') ? { anchor_url: optionalString(input, 'anchor_url') } : {}),
                    ...(optionalString(input, 'network') ? { network: optionalString(input, 'network') } : {}),
                    ...(optionalString(input, 'hub_url') ? { hub_url: optionalString(input, 'hub_url') } : {}),
                    ...(optionalString(input, 'tier') ? { tier: optionalString(input, 'tier') } : {}),
                    ...(optionalNumber(input, 'days') !== undefined ? { days: optionalNumber(input, 'days') } : {}),
                });
                case 'vouch_revoke': return client.delete(`/v1/federation/anchor/vouches/${encodeURIComponent(requiredString(input, 'serial'))}`);
                default: throw new Error(`INVALID_INPUT: unknown action "${action}".`);
            }
        },
    },
    {
        // THE THIRD SURFACE forwards all three, and forwards each date WHETHER OR NOT its partner
        // is there. A lone date is a mistake, and the route says so in a 400; withholding it here
        // would turn that refusal into thirty days of numbers wearing the caller's label.
        // `ask_provider` picks a SECOND route rather than a query parameter, because asking the
        // provider costs an outbound round trip the page's own read never pays.
        // A REPORT PARAMETER (USAGE_REPORT_PARAMS) picks a THIRD route, GET /v1/admin/usage/summary,
        // with all seven forwarded as given: the route checks the report name and the days.
        name: 'aimeat_admin_usage',
        handler: async ({ client }, input) => {
            if (USAGE_REPORT_PARAMS.some((k) => input[k] !== undefined)) {
                if (optionalBoolean(input, 'ask_provider') === true) {
                    throw new Error('INVALID_INPUT: ask_provider reads the cost page; leave out report, owner, grain, series and limit to use it.');
                }
                return client.get(`/v1/admin/usage/summary${query({
                    report: typeof input.report === 'string' ? input.report : undefined,
                    owner: optionalString(input, 'owner'),
                    from: optionalString(input, 'from'),
                    to: optionalString(input, 'to'),
                    grain: optionalString(input, 'grain'),
                    series: optionalBoolean(input, 'series'),
                    limit: optionalNumber(input, 'limit'),
                })}`);
            }
            const page = await client.get(`/v1/admin/usage/page${query({
                from: optionalString(input, 'from'),
                to: optionalString(input, 'to'),
            })}`);
            if (optionalBoolean(input, 'ask_provider') !== true || !page.ok) return page;
            // The answered keys REPLACE the page's own `keys`, which is the same block with every
            // `spend` left null. Merging into `data` rather than beside the envelope keeps the one
            // shape every other tool on this surface returns.
            const keys = await client.get('/v1/admin/usage/keys');
            const answered = (keys.data as { keys?: unknown } | undefined)?.keys;
            if (!keys.ok || !answered) return page;
            return { ...page, data: { ...(page.data as object), keys: answered } };
        },
    },
    {
        // THE THIRD SURFACE forwards all six, each on its own. None of these is read as a pair, and
        // a filter dropped here answers about a LARGER collection than the caller asked about while
        // still wearing their label — which on a moderation surface reads as "nothing to see".
        name: 'aimeat_admin_knowledge',
        handler: ({ client }, input) => client.get(`/v1/admin/knowledge${query({
            page: optionalNumber(input, 'page'),
            limit: optionalNumber(input, 'limit'),
            q: optionalString(input, 'q'),
            author: optionalString(input, 'author'),
            author_key: optionalString(input, 'author_key'),
            content_type: optionalString(input, 'content_type'),
            flagged: optionalBoolean(input, 'flagged'),
        })}`),
    },
    {
        // THE THIRD SURFACE forwards both dates, and forwards them TOGETHER. The route uses them
        // only as a pair and answers the node's whole life for one alone, so a half-stated period is
        // refused here with the node MCP tool's own check.
        name: 'aimeat_admin_statistics',
        handler: ({ client }, input) => {
            const from = optionalString(input, 'from');
            const to = optionalString(input, 'to');
            const no = statsPeriodRefusal(from, to);
            if (no) throw inputError(no);
            return client.get(`${input.installations === true ? '/v1/admin/installations' : '/v1/stats'}${query({ from, to })}`);
        },
    },
    {
        // THE THIRD SURFACE forwards `limit`; the route caps it and says when there were more records.
        name: 'aimeat_admin_app_errors',
        handler: ({ client }, input) => client.get(`/v1/admin/app-errors${query({ limit: optionalNumber(input, 'limit') })}`),
    },
    {
        name: 'aimeat_admin_app_errors_review',
        handler: ({ client }, input) => client.post('/v1/admin/app-errors/review', {
            owner: requiredString(input, 'owner'), app: requiredString(input, 'app'), until: optionalString(input, 'until'),
        }),
    },
    {
        // THE THIRD SURFACE forwards `refresh`: without it a caller checking right after an update
        // reads the six-hour cache and is told the old version is still the newest.
        name: 'aimeat_admin_node_update',
        handler: ({ client }, input) => client.get(
            `/v1/admin/node-update${query({ refresh: optionalBoolean(input, 'refresh') })}`),
    },
    {
        // THE THIRD SURFACE forwards all three: `hook` picks the moment, `actions` is the body, an
        // empty list included, because that is how a moment is cleared, and `when_missing` rides
        // beside it. Each is sent only when given, so the route decides what a missing one means.
        name: 'aimeat_admin_hook_set',
        handler: ({ client }, input) => {
            const whenMissing = optionalString(input, 'when_missing');
            return client.put(`/v1/admin/hooks/${encodeURIComponent(requiredString(input, 'hook'))}`, {
                // As given, so the route's own check answers a value that is not a list.
                ...(input.actions !== undefined ? { actions: input.actions } : {}),
                ...(whenMissing !== undefined ? { when_missing: whenMissing } : {}),
            });
        },
    },
    {
        // THE THIRD SURFACE forwards both parameters: `who` picks the door (an agent's address carries
        // a `#`, a person's does not) and `origins` is the body, null included, so a clear reaches the
        // node as the null the route understands.
        name: 'aimeat_admin_cors_set',
        handler: ({ client }, input) => {
            const who = requiredString(input, 'who');
            const path = who.includes('#')
                ? `/v1/admin/agents/${encodeURIComponent(who)}/cors`
                : `/v1/admin/ghii/${encodeURIComponent(who)}/cors`;
            return client.put(path, { allowed_origins: requiredValue(input, 'origins') });
        },
    },
    {
        // THE THIRD SURFACE forwards all three: `action` picks the route (list reads, plan and apply
        // post), and plan is the same POST with dry_run, so the route decides what a plan writes.
        name: 'aimeat_admin_install_set',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            if (action === 'list') return client.get('/v1/install-sets');
            const body: Record<string, unknown> = { install_set: requiredValue(input, 'install_set'), dry_run: action === 'plan' };
            if (input.secrets !== undefined) body.secrets = input.secrets;
            return client.post('/v1/install-sets/apply', body);
        },
    },
    {
        // THE THIRD SURFACE forwards every field: `action` picks the route, and `repository_link` folds
        // into `repository` as { node_id, url, public_key }, the shape the grant route reads.
        // The node's own records (catalogue, requests, decide) need no repository; price writes the
        // catalogue entry; claim is the grant's PUT without a node.
        name: 'aimeat_package_sale',
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            if (action === 'catalogue') return client.get('/v1/package-sales/catalogue');
            if (action === 'requests') return client.get('/v1/package-sales/requests');
            if (action === 'decide') {
                return client.post(`/v1/package-sales/requests/${encodeURIComponent(requiredString(input, 'request_id'))}/decision`,
                    { decision: requiredString(input, 'decision') });
            }
            const repository = requiredString(input, 'repository');
            const groupId = requiredString(input, 'group_id');
            if (action === 'review') return client.post('/v1/package-sales/catalogue/review', { repository, group_id: groupId });
            if (action === 'price') {
                const body: Record<string, unknown> = { repository, group_id: groupId };
                for (const k of ['price', 'renewal', 'title', 'state']) if (input[k] !== undefined) body[k] = input[k];
                return client.put('/v1/package-sales/catalogue', body);
            }
            // repository_link goes with every action, as the node MCP tool uses it: in the query for the
            // reads and the revoke (repository_url, repository_public_key), in the body for claim and grant.
            // needs, offer and revoke dropped it, so a repository this node did not know yet was refused.
            const link = input.repository_link as Record<string, unknown> | undefined;
            const linkQuery: Record<string, string> = link
                ? { repository_url: String(link.url ?? ''), repository_public_key: String(link.public_key ?? '') } : {};
            const q = (extra: Record<string, string>) => new URLSearchParams({ repository, group_id: groupId, ...linkQuery, ...extra }).toString();
            if (action === 'needs') return client.get(`/v1/package-sales/config-needs?${q({})}`);
            if (action === 'offer') return client.get(`/v1/package-sales/author-offer?${q({})}`);
            const body: Record<string, unknown> = { repository: link ? { node_id: repository, ...link } : repository, group_id: groupId };
            for (const k of ['updates_until', 'channel', 'note', 'terms_id']) if (input[k] !== undefined) body[k] = input[k];
            if (action === 'claim') return client.put('/v1/package-sales/claims', body);
            const nodeId = requiredString(input, 'node_id');
            if (action === 'revoke') return client.delete(`/v1/package-sales/entitlements?${q({ node_id: nodeId })}`);
            body.node_id = nodeId;
            if (input.node !== undefined) body.node = input.node;
            return client.put('/v1/package-sales/entitlements', body);
        },
    },
    {
        // The buying node's operator redeems a claim code; repository_link folds into repository.
        name: 'aimeat_package_claim',
        handler: ({ client }, input) => {
            const repository = requiredString(input, 'repository');
            const link = input.repository_link as Record<string, unknown> | undefined;
            return client.post('/v1/package-claims', {
                repository: link ? { node_id: repository, ...link } : repository,
                group_id: requiredString(input, 'group_id'), code: requiredString(input, 'code'),
            });
        },
    },
    {
        // → GET /v1/admin/encryption/reencrypt, POST /v1/admin/encryption/reencrypt
        name: 'aimeat_admin_key_reencrypt',
        handler: ({ client }, input) => (optionalString(input, 'action') === 'start'
            ? client.post('/v1/admin/encryption/reencrypt', {})
            : client.get('/v1/admin/encryption/reencrypt')),
    },
    {
        // → GET /v1/admin/backups, POST /v1/admin/backups
        name: 'aimeat_admin_backup',
        handler: ({ client }, input) => (optionalString(input, 'action') === 'make'
            ? client.post('/v1/admin/backups', {})
            : client.get('/v1/admin/backups')),
    },
    {
        // → GET /v1/operator-services, GET /v1/operator-services/:id/accounts,
        //   PUT /v1/operator-services/:id/accounts/:account
        // The tool is the operator's, and the two routes also answer a person and a service's own
        // agent. view=operator makes the route refuse them, as the node MCP tool does.
        name: 'aimeat_admin_service_access',
        handler: ({ client }, input) => {
            const action = optionalString(input, 'action') ?? 'list';
            if (action === 'list') return client.get('/v1/operator-services?view=operator');
            if (action === 'accounts') {
                return client.get(`/v1/operator-services/${encodeURIComponent(requiredString(input, 'service'))}/accounts${query({
                    view: 'operator', limit: optionalNumber(input, 'limit'), cursor: optionalString(input, 'cursor'),
                })}`);
            }
            if (action === 'account_off' || action === 'account_on') {
                const reason = optionalString(input, 'reason');
                return client.put(`/v1/operator-services/${encodeURIComponent(requiredString(input, 'service'))}/accounts/${encodeURIComponent(requiredString(input, 'account'))}`, {
                    on: action === 'account_on', ...(reason !== undefined ? { reason } : {}),
                });
            }
            return Promise.resolve({ ok: false, error: { code: 'INVALID_INPUT', message: 'action is list, accounts, account_off or account_on.' } });
        },
    },
    {
        // → GET /v1/admin/disputes, GET /v1/admin/disputes/:id
        name: 'aimeat_admin_disputes',
        handler: ({ client }, input) => {
            const id = optionalString(input, 'id');
            return id
                ? client.get(`/v1/admin/disputes/${encodeURIComponent(id)}`)
                : client.get(`/v1/admin/disputes${query({ status: optionalString(input, 'status'), limit: optionalNumber(input, 'limit'), cursor: optionalString(input, 'cursor') })}`);
        },
    },
    {
        // → POST /v1/admin/disputes/:id/rule
        name: 'aimeat_admin_dispute_rule',
        handler: ({ client }, input) => client.post(`/v1/admin/disputes/${encodeURIComponent(requiredString(input, 'id'))}/rule`, {
            ruling: requiredString(input, 'ruling'),
            distribution: { to_requester: optionalNumber(input, 'to_requester') ?? 0, burned: optionalNumber(input, 'burned') ?? 0 },
            ...(optionalString(input, 'reason') !== undefined ? { reason: optionalString(input, 'reason') } : {}),
        }),
    },
];
