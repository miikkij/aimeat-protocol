/**
 * @file src/tool-catalog/definitions/mandate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_mandate: agent mandates (services/mandate/). One name with
 *   an `action`, as aimeat_receiver is. A tool of its own because a mandate is a statement the node
 *   signs with its keys and answers for at a public address: no memory record and no existing tool
 *   carries a node signature, a withdrawal the public reads, and a presentation bound to one agent.
 *
 *   ONE TABLE. MANDATE_ACTIONS is the only place an action's fields, required fields, permission word
 *   and summary are written; the catalog input, the description's action list, the per-action
 *   permission (catalog/action-scopes.ts) and checkMandateInput(), which the node MCP and the CLI
 *   dispatch call before anything else, are derived from it.
 * @structure MANDATE_ACTIONS · MANDATE_ACTION_NAMES · checkMandateInput · mandateTools
 * @usage const checked = checkMandateInput(input); if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const READ = 'agent:read';
const WRITE = 'agent:write';
const SEND = 'messages:send';

interface MandateAction { fields: Record<string, boolean>; scope: string; summary: string }

/** action → { fields (true = required), permission word, what it does }. */
export const MANDATE_ACTIONS: Record<string, MandateAction> = {
    prepare: {
        fields: { agent: true, what: true, valid_until: true, permissions: false, in_name_of: false, limit: false },
        scope: WRITE,
        summary: 'write a mandate for the owner to sign; it is NOT in force until the owner signs it in person at approve_url, which the answer gives with the sentence to say',
    },
    list: { fields: { agent: false }, scope: READ, summary: 'the account\'s mandates (prepared, in force, withdrawn, expired, narrowed) with how many times each was shown and checked, and the mandates other parties\' agents showed to this account' },
    withdraw: { fields: { mandate: true }, scope: WRITE, summary: 'end a mandate now, or drop a prepared one; the public check answers withdrawn from that moment' },
    check: { fields: { mandate: true, presenter: false }, scope: READ, summary: 'check a mandate another agent showed you: genuine signature, in force, withdrawn or expired; the result is kept for the owner to read' },
    present: { fields: { mandate: true, audience: true }, scope: SEND, summary: 'get the address to hand to one counterparty on a channel this server does not carry; only the agent the mandate names may ask' },
};

export const MANDATE_ACTION_NAMES = Object.keys(MANDATE_ACTIONS);

/** The checks the three interfaces run before calling anything: a known action and its required fields. */
export function checkMandateInput(input: Record<string, unknown>): { ok: true; action: string } | { ok: false; message: string } {
    const action = typeof input.action === 'string' ? input.action : '';
    const spec = MANDATE_ACTIONS[action];
    if (!spec) return { ok: false, message: `action must be one of: ${MANDATE_ACTION_NAMES.join(', ')}.${action ? ` "${action}" is not one.` : ''}` };
    const missing = Object.entries(spec.fields).filter(([f, req]) => req && (input[f] === undefined || input[f] === null || input[f] === '')).map(([f]) => f);
    if (missing.length) return { ok: false, message: `action "${action}" needs ${missing.join(', ')}.` };
    const allowed = new Set(['action', ...Object.keys(spec.fields)]);
    const extra = Object.keys(input).filter(k => !allowed.has(k) && input[k] !== undefined);
    if (extra.length) return { ok: false, message: `action "${action}" takes no ${extra.join(', ')}.` };
    return { ok: true, action };
}

const actionList = MANDATE_ACTION_NAMES.map(a => `"${a}" (${MANDATE_ACTIONS[a].summary}; needs ${MANDATE_ACTIONS[a].scope})`).join('; ');

export const mandateTools = [
    {
        name: 'aimeat_mandate',
        description: 'Agent mandates: a signed proof, for a counterparty outside this server, of what one agent may do, in whose name, within which limit and until when. '
            + 'Use it when the person says something like "give my purchasing agent a mandate to order supplies up to 500 euros until the end of March", and when another party\'s agent shows you a mandate. '
            + 'You PREPARE a mandate; only the owner makes it: "prepare" { agent, what, valid_until, permissions?, in_name_of?, limit? } stores a draft and answers approve_url. Give the person that address and say the sentence in `say`. No tool and no agent can sign a mandate, for itself or for another agent. '
            + 'what is the plain sentence the counterparty reads ("Order office supplies"). valid_until is a date (2027-03-31) or a timestamp; every mandate ends, and the server has a longest time. '
            + 'permissions are permission words the agent itself holds; a mandate gives no more than the agent\'s own permissions, and a word the agent does not hold is refused (MANDATE_EXCEEDS_AGENT). '
            + 'in_name_of is { kind: "person" } (the account holder, the default) or { kind: "company", company_id } (a company of this account, aimeat_company_list); the name itself is read from the server\'s records. '
            + 'limit is { amount, currency?: "EUR", per?: "order" | "day" | "month" | "total" }: a statement the counterparty reads. This server does not enforce another company\'s order sizes. '
            + 'A mandate is a proof, not an access right: it opens nothing on this server, where the agent\'s own permissions decide as before. '
            + 'To SHOW a mandate, the agent it names passes its id as `mandate` to aimeat_dm_send or aimeat_mcp_call, or asks "present" { mandate, audience } for an address to hand over elsewhere. The counterparty opens that address: a page for a person, the record for a program, with the state in force, withdrawn, expired or narrowed (the agent lost a permission the mandate names). '
            + `Actions: ${actionList}. `
            + 'Refusals come back as CODE: message with the codes the REST routes /v1/mandates answer (MANDATES_OFF, OWNER_IN_PERSON, MANDATE_EXCEEDS_AGENT, VALIDITY_TOO_LONG, VALIDITY_IN_PAST, NOT_YOUR_MANDATE, MANDATE_NOT_IN_FORCE, AGENT_NOT_FOUND, COMPANY_NOT_FOUND, NOT_FOUND, SCOPE_DENIED, INVALID_INPUT).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Agent mandates: a signed proof of what an agent may do', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: READ,
        surfaces: ['agent'],
        input: {
            action: { type: 'string', required: true, enum: MANDATE_ACTION_NAMES, description: 'What to do. To give an agent a mandate, "prepare"; the owner signs it.' },
            agent: { type: 'string', description: 'For prepare: the agent the mandate is for, by name or full identity. For list: only this agent\'s mandates.', zod: z.string().max(300) },
            what: { type: 'string', description: 'For prepare: what the agent may do, in one plain sentence the counterparty reads (3 to 500 characters).', zod: z.string().max(500) },
            valid_until: { type: 'string', description: 'For prepare: the end date (2027-03-31, the whole day) or a timestamp. Required: every mandate ends.', zod: z.string().max(40) },
            permissions: { type: 'array', description: 'For prepare: permission words the agent holds that the mandate names, such as exchange:write. Never "*".', zod: z.array(z.string().max(80)).max(30) },
            in_name_of: { type: 'object', description: 'For prepare: { kind: "person" } (default) or { kind: "company", company_id }.', zod: z.record(z.string(), z.unknown()) },
            limit: { type: 'object', description: 'For prepare: { amount, currency?, per? } with per one of order, day, month, total. A statement, not enforced by this server.', zod: z.record(z.string(), z.unknown()) },
            mandate: { type: 'string', description: 'For withdraw and present: the mandate\'s id. For check: an id of this server or the check address you were shown.', zod: z.string().max(5000) },
            presenter: { type: 'string', description: 'For check: the identity of the agent that showed you the mandate, when you know it; the answer says whether the mandate names it.', zod: z.string().max(300) },
            audience: { type: 'string', description: 'For present: whom you show it to: an identity (agent#owner@node, owner@node) or the host of the other party\'s server.', zod: z.string().max(300) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
