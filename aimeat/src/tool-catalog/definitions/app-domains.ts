/**
 * @file src/tool-catalog/definitions/app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools of an app on its own domain (services/app-domains/). The owner (or their AI)
 *   adds a domain they hold to their app, reads whose turn each address is, has the DNS checked, sets
 *   the primary address and removes one; an operator lists every address and approves, declines,
 *   suspends, resumes or removes one. On all three surfaces: the node's MCP endpoint
 *   (src/mcp/app-domains.ts), the connector MCP and the CLI dispatch
 *   (src/tool-dispatch/tool-call-defs-app-domains.ts), the last two over routes/apps/app-domains.ts.
 * @structure appDomainTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.0 — 2026-12-22 — aimeat_admin_domain_decide takes `request_id`; the descriptions name the proof of a
 *     taken domain, the kept suspensions and the add limit (security review portion 30).
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const APP = { type: 'string' as const, required: true, description: 'The app\'s name, e.g. "calendar" (its file name "calendar.html" works too).' };
const DOMAIN = { type: 'string' as const, required: true, description: 'The address, e.g. "calendar.example.com", without https://. A name with letters such as ä or ö is fine.' };

const TURNS = 'Each address answers `state` (waiting_dns: the owner adds the DNS records; waiting_approval: an operator approves; waiting_certificate: the server fetches the certificate; live; failing: its DNS stopped pointing here, suspended after 7 days and removed after 30; suspended; declined; ended), `turn` ({ step 1-5, whose: owner | node | operator | null, what }: say `what` to the person in their own words), `records` (the DNS records the owner adds: a TXT `_aimeat.<domain>` that proves the name is theirs, and A/AAAA records that point it here), `cname_instead` (for a name under their own domain, one CNAME may replace the A/AAAA records), `dns` (what the last check saw), `approval`, `certificate` and `primary`.';

export const appDomainTools = [
    {
        name: 'aimeat_app_domain_status',
        description: `The addresses of the person's own app on domains they hold, such as calendar.example.com, beside its address on this node. Answers the node's \`mode\` (self: the owner adds an address and the operators are told; operator: an operator approves each one; off), \`ready\` (false: the node is not set up for it, \`missing\` names what), \`may_add_directly\`, \`others\` (what the app's other addresses do: "redirect" to the primary one, or "site": each serves the app on its own) and \`domains\`. ${TURNS} Same data as GET /v1/apps/{owner}/{filename}/domains.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'App Own Domains', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: { app: APP },
    },
    {
        name: 'aimeat_app_domain_add',
        description: `Give one of the person's own apps an address on a domain they hold, such as calendar.example.com: people then open the app, sign in and buy there, and its address on this node keeps working. The answer names the two DNS records the person adds where they bought the domain (give them \`records\` exactly as they are; \`cname_instead\` for a name under their own domain) and what the node saw at once. The node checks the records by itself and the person is told when they are found and when the address is live. The app's first address is its primary one; \`primary\` true makes a new one primary. On a node where an operator approves (\`mode\` operator), \`reason\` is required (who the address is for) and \`until\` may give an end date; the answer is then HTTP 202 with outcome "requested". Adding a declined or ended address of the same app asks again. Refused: DOMAIN_TAKEN (another app has it: when the domain is the person's, the refusal names the TXT record that proves it; after they add that record, call this again and the domain is theirs), RATE_LIMITED (too many adds in a day), DOMAIN_ALREADY_ADDED, DOMAIN_OF_THIS_NODE, INVALID_DOMAIN, TOO_MANY_DOMAINS, REASON_REQUIRED, APP_DOMAINS_OFF, APP_DOMAINS_NOT_SET_UP. ${TURNS} Same as POST /v1/apps/{owner}/{filename}/domains.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Add App Own Domain', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app: APP,
            domain: DOMAIN,
            primary: { type: 'boolean', description: 'Make this the app\'s primary address: links, search engines and mail use it. The first address is primary anyway.' },
            reason: { type: 'string', description: 'Who the address is for and what they do there, 3 to 500 characters. Required where an operator approves.' },
            until: { type: 'string', description: 'Where an operator approves: the last day the address is needed, e.g. "2027-01-31". Leave out for no end.' },
        },
    },
    {
        name: 'aimeat_app_domain_check',
        description: `Check one address's DNS records now instead of waiting for the node's next check (every 10 minutes on the first day, hourly after). Use it after the person says they added the records. A change at a DNS provider can take up to an hour to show. ${TURNS} Same as POST /v1/apps/{owner}/{filename}/domains/{domain}/check.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Check App Own Domain', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: { app: APP, domain: DOMAIN },
    },
    {
        name: 'aimeat_app_domain_set',
        description: 'Set which of the app\'s own addresses is primary, and what its other addresses do: "redirect" sends a visitor to the primary one (recommended: one sign-in, one place where a purchase shows, one site for search engines), "site" serves the app on each address on its own (a visitor signs in on each separately, for addresses that serve different audiences). Give `primary`, `others` or both. Same as PATCH /v1/apps/{owner}/{filename}/domains.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set App Own Domains', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app: APP,
            primary: { type: 'string', description: 'The address that becomes primary.' },
            others: { type: 'string', enum: ['redirect', 'site'], description: '"redirect" or "site".' },
        },
    },
    {
        name: 'aimeat_app_domain_remove',
        description: 'Remove one of the app\'s own addresses. The app stops answering there at once and the server removes its certificate; the app\'s address on this node keeps working. When the primary one goes, the oldest one left becomes primary. The person may then take the DNS records away. Same as DELETE /v1/apps/{owner}/{filename}/domains/{domain}.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove App Own Domain', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: { app: APP, domain: DOMAIN },
    },
    {
        name: 'aimeat_admin_domains',
        description: 'Operator-only. Every app address on this node: the node\'s `mode` and `policy`, whether it is `ready` and what is `missing`, the addresses owners\' records must point at (`ipv4`, `ipv6`, `cname_target`), `counts` (live, waiting for an operator, waiting for the owner, failing, certificate ending within 30 days, suspended), `task` (the server\'s certificate task: last run, `late` after 6 hours without one), `kept_suspensions` (domains an operator suspended whose address was removed since: each comes back suspended when somebody adds it, until an operator resumes it) and `domains` (each with its app and owner, state, whose turn it is, what DNS showed, the approval, the certificate and its history). `state` narrows the list; "waiting_operator" is the approval queue. Same data as GET /v1/admin/app-domains. Returns an operator-role error for non-operators.',
        caller: 'operator', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: App Own Domains', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            state: { type: 'string', enum: ['waiting_operator', 'waiting_dns', 'waiting_approval', 'waiting_certificate', 'live', 'failing', 'suspended', 'declined', 'ended'], description: 'Only the addresses in this state; "waiting_operator" for the approval queue.' },
        },
    },
    {
        name: 'aimeat_admin_domain_decide',
        description: 'Operator-only. Act on one app address: "approve" or "decline" a request (approving before its DNS is right is allowed: it then opens once the records are found), "suspend" it at once (the app stops answering there and the owner keeps their settings; `note` is the reason; the suspension stands when the domain is removed and added again), "resume" it (also a domain in `kept_suspensions`, which has no address now: the answer is then `released`), or "remove" it. A decline and a suspend need `note`, which the owner reads. With "approve" and "decline", give `request_id` from the request you read (`approval.request_id` in aimeat_admin_domains): when the owner made a new request since, the answer is REQUEST_CHANGED and nothing is decided. The owner is told, and the act is recorded on their account. Same as POST /v1/admin/app-domains/{domain}/decision, /suspend, /resume and DELETE /v1/admin/app-domains/{domain}.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Decide an App Own Domain', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            domain: DOMAIN,
            decision: { type: 'string', required: true, enum: ['approve', 'decline', 'suspend', 'resume', 'remove'], description: 'What to do.' },
            note: { type: 'string', description: 'The reason, for the owner. Required with "decline" and "suspend".' },
            request_id: { type: 'string', description: 'With "approve" or "decline": the `approval.request_id` of the request you read, so the decision reaches that request and no later one.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
