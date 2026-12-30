/**
 * @file src/tool-catalog/definitions/secret-addresses.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a vault secret may be sent: set or change its address without the value, and
 *   withdraw an approval the owner gave an extension. The other three secret tools sit in
 *   capabilities-groups-skills.ts, which is at its line ceiling.
 *
 *   ALLOWING IS HERE TOO. A first use the node refused is answered by the account holder signed in, or
 *   by an agent of theirs holding secrets:manage (Jouni, 2026-12-25): `action` of
 *   aimeat_secret_approval_withdraw. The agent whose call or whose extension asked never answers it.
 * @structure secretAddressTools — aimeat_secret_host_set · aimeat_secret_approval_withdraw · aimeat_secret_host_ask
 * @usage imported by tool-catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.3.0 — 2026-12-25 — aimeat_secret_host_set changes and removes an address;
 *     aimeat_secret_approval_withdraw takes `action` (security review, items E2.1 and E2.2).
 *   v1.2.0 — 2026-10-25 — aimeat_secret_host_ask: the owner's "Ask me before my secret is sent to a
 *     new address for the first time", read and switched (secaudit2026oct22; Jouni, 2026-10-25).
 *   v1.1.0 — 2026-10-21 — aimeat_secret_host_set gives only a FIRST address; changing or removing one
 *     is the owner's in person (secaudit 2026-10, R62).
 *   v1.0.0 — 2026-10-21 — Initial (secaudit 2026-10, v58 and v59 follow-up).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const secretAddressTools = [
    {
        name: 'aimeat_secret_host_set',
        description: "Give one secret in your owner's secret store its address (host), change it or remove it, without the value. With an address, the secret goes only there, through any extension, from its next call on. Use it when an extension's call was refused because the secret had no address yet, or when the service moved to a new address. An empty host removes the address: the next use then sets it again. Your owner sees in their feed that you did it. Needs secrets:manage, which no wildcard includes.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set a Secret\'s Address', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'secrets:manage',
        surfaces: ['agent', 'admin'],
        input: {
            name: { type: 'string', required: true, description: 'The secret, exactly as it was stored.' },
            host: { type: 'string', required: true, description: 'The host it may be sent to, as api.example.com or api.example.com:8443: no https:// and no path. An empty string removes the address.' },
        },
    },
    {
        name: 'aimeat_secret_approval_withdraw',
        description: "Answer or withdraw an extension's approval to send one of your owner's secrets to a host. aimeat_secret_list shows each secret's approvals (extension, installer, host, approvedAt; an entry without approvedAt is waiting). `action` says what to do. read: the waiting question, with what the extension says it does with the secret; read it before you answer. allow: the extension may send this secret to this host from now on. decline: the question is dropped and the one who asked is told. withdraw (the default): take back an approval, or drop a waiting question; that extension's next call to that host is refused and asks again. A question that your own call caused, or an extension you wrote, is not yours to answer (OWN_QUESTION): your owner or another agent of theirs answers it. The secret's value is never shown. Needs secrets:manage, which no wildcard includes.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Answer or Withdraw a Secret Approval', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'secrets:manage',
        surfaces: ['agent', 'admin'],
        input: {
            name: { type: 'string', required: true, description: 'The secret, exactly as it was stored.' },
            extension: { type: 'string', required: true, description: 'The extension the approval names.' },
            installer: { type: 'string', description: 'The account that installed it, as the approval names it. Required to withdraw; for allow and decline it is needed when two accounts asked with an extension of the same name.' },
            host: { type: 'string', required: true, description: 'The host the approval names.' },
            action: { type: 'string', enum: ['read', 'allow', 'decline', 'withdraw'], description: 'read, allow, decline or withdraw (the default).' },
        },
    },
    {
        name: 'aimeat_secret_host_ask',
        description: "Your owner's setting \"Ask me before my secret is sent to a new address for the first time\". While it is on (the default), when code you or another of their agents wrote, or an address such an agent set, would send one of their stored secrets to an address it has never gone to, the owner is asked first with one press, unless that agent holds secrets:manage. While it is off, it is sent and the address is kept. Without `on`: the setting, whether the owner chose it, and the node's default. With `on: true`: switched on at once. With `on: false`: switched off at once if you hold secrets:manage; otherwise your owner is asked, the answer contains approval_request (give them its approve_url), and it stays on until they allow it. Change it when your owner's request or your task covers it; otherwise ask first.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Ask Before a Secret Goes Somewhere New', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // GET /v1/ghii/me/secret-host-ask takes memory:read; the PUT takes memory:write, asked by the
        // route the CLI twin calls and by the node MCP handler before it writes.
        scope: 'memory:read',
        surfaces: ['agent', 'service'],
        input: {
            on: { type: 'boolean', description: 'true: ask the owner first; false: do not ask. Omit to read the setting.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
