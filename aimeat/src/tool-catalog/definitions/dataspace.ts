/**
 * @file dataspace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_dataspace: the owner's side of the Eclipse Dataspace
 *   Protocol provider (plan doc-mvwxcas3dom3, D8.3). One name with an `action`, as aimeat_party does.
 * @structure dataspaceTools · DATASPACE_ACTIONS
 * @usage imported by catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-24 — What a decline leaves owed (`paid_contracts`) and the state of a priced agreement's sale
 *     (`sale`; Jouni, 2026-12-24).
 *   2026-12-23 — A request of a participant whose access is stopped: `party_stopped` and the refusal
 *     (security review portion 48, F-53fa9bb1ea).
 *   2026-12-22 — The person hears the signed price, the listing price now and what a buyer loses before they
 *     approve a priced request (security review portion 36, C1; Jouni, 2026-12-22).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.3).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const DATASPACE_ACTIONS = ['list', 'get', 'approve', 'decline', 'settings'] as const;

export const dataspaceTools = [
    {
        name: 'aimeat_dataspace',
        description: 'The person\'s data packages in data spaces (Eclipse Dataspace Protocol): who asked for which package, and what was agreed. '
            + 'A participant of a data space reads the catalogue of this server, asks for a package and, once the person agrees, pulls the data with a token that ends when the agreement ends. '
            + 'When the person asks "who wants my data" or "is anyone waiting", call action "list" with waiting true and tell them, for each, who asks (the participant) and for which package, in plain words. '
            + 'A request for a priced package is agreed at the price that was signed, `price`. When `price_changed` is true, tell the person both that price and `listing_price`, the price of the listing now (null: no longer listed), before they answer, and that they may decline; when `gives_up` is there, tell them what the participant loses of an earlier paid month or block. '
            + 'When `party_stopped` is true, the access of that participant is stopped and approve is refused (PARTY_STOPPED): tell the person, who resumes the outside party first or declines. '
            + 'Approve with action "approve" { provider_pid } when the person\'s request or your task covers this request; otherwise ask first. Then tell them the sentence in `say`. Decline with action "decline" { provider_pid, reason? }; on an agreement that is already in force, decline ends it, and the next read is refused, though copies already taken stay with the participant. '
            + 'When a decline ends an agreement the participant had paid for and not used up, the answer has it in `paid_contracts`: tell the person how much, and that they return it themselves, because this server moves no money. '
            + 'On a priced agreement, `sale` says whether the sale is booked, cancelled (the participant ended before it was final and had read nothing, so the sale and the operator\'s fee are out of the books) or returned (its payment went back in full, which ends the agreement). `sale.payment_reference` is what the person writes as aimeat_reference into the metadata of the payment in their own Stripe, so that a refund finds the agreement. '
            + 'A package can agree on its own to offers within the published policy: action "settings" { package, auto_agree: true } (false or null puts it back to waiting, the default). A priced offer always waits, because the price is paid by invoice outside this server. '
            + 'Actions: "list" { state?, waiting? }; "get" { provider_pid } (with its transfers); "approve" { provider_pid }; "decline" { provider_pid, reason? }; "settings" (read) or { package, auto_agree } (set). '
            + 'Needs party:manage, which only the owner gives, on the agent\'s page.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Data spaces: requests and agreements', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: 'party:manage',
        surfaces: ['agent', 'service'],
        input: {
            action: { type: 'string', required: true, enum: [...DATASPACE_ACTIONS], description: 'What to do. To see who waits for an answer, "list" with waiting true.' },
            provider_pid: { type: 'string', description: 'For get, approve and decline: the negotiation, as list answers it (urn:aimeat:dsp:cn:…).', zod: z.string().max(200) },
            state: { type: 'string', enum: ['REQUESTED', 'OFFERED', 'ACCEPTED', 'AGREED', 'VERIFIED', 'FINALIZED', 'TERMINATED'], description: 'For list: only negotiations in this state.' },
            waiting: { type: 'boolean', description: 'For list: only the requests that wait for the person.' },
            reason: { type: 'string', description: 'For decline: why, in a sentence; the participant receives it.', zod: z.string().max(300) },
            package: { type: 'string', description: 'For settings: the data package, by name.', zod: z.string().max(64) },
            auto_agree: { type: 'boolean', description: 'For settings: true agrees at once on offers within the published policy; false waits for the person. Send null (with package) to go back to the default.', zod: z.boolean().nullable() },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
