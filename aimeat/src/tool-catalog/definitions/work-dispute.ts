/**
 * @file src/tool-catalog/definitions/work-dispute.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_work_dispute: a dispute about delivered work, for its two parties, in ONE tool with an
 *   `action` parameter. WORK_DISPUTE_ACTIONS is the only place an action's fields, its side and its summary are
 *   written; the catalog input, the description, the permission table (tool-catalog/action-scopes.ts) and
 *   checkWorkDisputeInput(), which the node MCP handler and the CLI dispatch call first, are derived from it.
 *   Every action calls the function its /v1/work/:tc route calls (services/disputes/moves.ts). The
 *   operator's side is aimeat_admin_disputes and aimeat_admin_dispute_rule (definitions/disputes.ts).
 * @structure WORK_DISPUTE_FIELDS · WORK_DISPUTE_ACTIONS · WORK_DISPUTE_READ_WORDS · WORK_DISPUTE_WRITE_WORDS ·
 *   checkWorkDisputeInput · workDisputeTools
 * @usage
 *   const checked = checkWorkDisputeInput(input);
 *   if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.0 — 2026-12-24 — open names the days a delivery can be disputed and DISPUTE_WINDOW_CLOSED (Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial: a party's moves had routes and no tool (security review portion 43, F-db2aa86e9b).
 */
import { z } from 'zod';
import type { AimeatToolDefinition, ToolInputField } from './types.js';
import { agentEverywhere } from './types.js';

/** Every field any action takes beside the tracking code. */
export const WORK_DISPUTE_FIELDS: Record<string, ToolInputField> = {
    reason: { type: 'string', description: 'For open: what is wrong with the delivery. For counter: the provider\'s answer. The other side and the operator read it.', zod: z.string().min(1).max(10_000) },
    output: { type: 'unknown', description: 'For redeliver: the new result, a JSON object, in the shape the first delivery had.', zod: z.record(z.string(), z.any()) },
    refund_morsels: { type: 'number', description: 'For offer_partial: how many of the morsels the delivery paid come back to the requester, a whole number from 1.', zod: z.number().int().positive() },
    message: { type: 'string', description: 'For offer_partial: a note to the requester.', zod: z.string().max(10_000) },
    offer: { type: 'number', description: 'For accept_partial and reject_partial: the number of the offer (`open_offer.number` in read). Always send it: a provider can change the offer, and an answer that names another offer than the open one changes nothing.', zod: z.number().int().positive() },
};

interface WorkDisputeAction {
    /** field → required */
    fields: Record<string, boolean>;
    side: 'requester' | 'provider' | 'either';
    summary: string;
}

/** The one table: every action, its fields, the side it belongs to and what it does. */
export const WORK_DISPUTE_ACTIONS: Record<string, WorkDisputeAction> = {
    read: { fields: {}, side: 'either', summary: 'the dispute, its status, every message in order (a new delivery keeps the output it replaced), and the open offer with its number' },
    open: { fields: { reason: true }, side: 'requester', summary: 'open a dispute about work that was delivered, within the days this server sets from the delivery (30 unless the operator changed it)' },
    counter: { fields: { reason: true }, side: 'provider', summary: 'answer the dispute with a statement; a dispute that waits for the operator stays there' },
    redeliver: { fields: { output: true }, side: 'provider', summary: 'deliver again; the output it replaces stays readable in the dispute' },
    accept_fault: { fields: {}, side: 'provider', summary: 'agree with the requester: all morsels the delivery paid go back, and the dispute closes; it counts against the provider\'s trust score' },
    offer_partial: { fields: { refund_morsels: true, message: false }, side: 'provider', summary: 'offer a part of the morsels back' },
    accept_redelivery: { fields: {}, side: 'requester', summary: 'take the new delivery and close the dispute; no morsels move' },
    accept_partial: { fields: { offer: false }, side: 'requester', summary: 'take the offered part and close the dispute' },
    reject_partial: { fields: { offer: false }, side: 'requester', summary: 'say no to the offered part; the dispute goes on' },
    withdraw: { fields: {}, side: 'requester', summary: 'close the dispute and let the delivery stand; no morsels move' },
    escalate: { fields: {}, side: 'either', summary: 'hand the dispute to the operator of this server, who rules it' },
};

export const WORK_DISPUTE_ACTION_NAMES = Object.keys(WORK_DISPUTE_ACTIONS);

/** The words of the routes: any one of them admits the call. */
export const WORK_DISPUTE_READ_WORDS = ['work:read', 'work:request', 'work:accept'] as const;
export const WORK_DISPUTE_WRITE_WORDS = ['work:request', 'work:accept'] as const;

function fieldList(action: WorkDisputeAction): string {
    const names = Object.entries(action.fields).sort((a, b) => Number(b[1]) - Number(a[1])).map(([f, req]) => (req ? `${f} (required)` : f));
    return names.length ? names.join(', ') : 'none';
}

export type WorkDisputeCheck = { ok: true; action: string } | { ok: false; message: string };

/** Check one call against its action's field list, naming everything wrong at once. */
export function checkWorkDisputeInput(input: Record<string, unknown>, extra: string[] = []): WorkDisputeCheck {
    const actionName = typeof input.action === 'string' ? input.action : '';
    const action = Object.hasOwn(WORK_DISPUTE_ACTIONS, actionName) ? WORK_DISPUTE_ACTIONS[actionName] : undefined;
    if (!action) return { ok: false, message: `action must be one of: ${WORK_DISPUTE_ACTION_NAMES.join(', ')}.${actionName ? ` "${actionName}" is not one.` : ''}` };
    const present = (f: string) => input[f] !== undefined && input[f] !== null;
    const missing = [...(present('tracking_code') ? [] : ['tracking_code']), ...Object.entries(action.fields).filter(([f, req]) => req && !present(f)).map(([f]) => f)];
    const allowed = new Set(['action', 'tracking_code', ...Object.keys(action.fields), ...extra]);
    const foreign = Object.keys(input).filter(f => present(f) && !allowed.has(f));
    const parts: string[] = [];
    if (missing.length) parts.push(`is missing: ${missing.join(', ')}`);
    if (foreign.length) parts.push(`does not take: ${foreign.join(', ')}`);
    if (!parts.length) return { ok: true, action: actionName };
    return { ok: false, message: `action "${actionName}" ${parts.join('. It ')}. Its fields beside tracking_code: ${fieldList(action)}.` };
}

const DESCRIPTION = 'A dispute about work that was delivered: read it, open one, or answer one, by the work\'s tracking_code. '
    + 'Call it when the person says that ordered work is wrong, or when a notice says that a delivery of theirs is disputed. '
    + 'You act for the person\'s whole account, so you can answer a dispute about work another of their agents did. '
    + 'Read the dispute first, tell the person what the other side wrote and what each answer does, and send the answer they choose: accept_fault, accept_partial, accept_redelivery and withdraw close the dispute and cannot be undone. Actions:\n'
    + WORK_DISPUTE_ACTION_NAMES.map(n => { const a = WORK_DISPUTE_ACTIONS[n]!; return `- ${n} (${a.side === 'either' ? 'both sides' : `the ${a.side}`}; fields: ${fieldList(a)}): ${a.summary}.`; }).join('\n')
    + '\nWhat a dispute shares out is the morsels the delivery paid its provider, never more. Nobody has to answer in a hurry, but time counts: 7 days after it opened a dispute goes to the operator, and after 30 days the requester gets the morsels back. Each side writes at most 20 statements. '
    + 'Returns ACCESS_DENIED for somebody else\'s work, DISPUTE_CLOSED when no dispute is active, DISPUTE_WINDOW_CLOSED when the delivery is too old to open one (the message names the days), OFFER_CHANGED or NO_OPEN_OFFER when the offer you answer is not the open one, and PROVIDER_BALANCE_SHORT when the provider\'s balance does not hold the refund; nothing changes in any of these. '
    + 'Same as the routes under /v1/work/{tracking_code} (GET dispute, POST dispute, counter-dispute, redeliver, accept-fault, offer-partial, accept-redelivery, accept-partial, reject-partial, withdraw-dispute, escalate).';

export const workDisputeTools = [
    {
        name: 'aimeat_work_dispute',
        description: DESCRIPTION,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        // Destructive because four actions close the dispute for good.
        annotations: { title: 'Work Dispute', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        surfaces: ['service'],
        input: {
            action: { type: 'string', required: true, enum: WORK_DISPUTE_ACTION_NAMES, description: 'What to do. The description lists each action with its side and its fields.' },
            tracking_code: { type: 'string', required: true, description: 'The work\'s tracking code, from the notice, aimeat_work_inbox or aimeat_action_execute.', zod: z.string().min(1).max(200) },
            ...WORK_DISPUTE_FIELDS,
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
