/**
 * @file src/tool-catalog/definitions/account-rights.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account may read and what it carries out (Comicland v3 A-3, A-5, A-8):
 *   aimeat_adult_status (verified adult yes or no), aimeat_subscription_list and
 *   aimeat_subscription_cancel (subscriptions to extensions' plans), aimeat_provenance_embed (AI
 *   provenance written into an exported file). On all three surfaces: the node's MCP endpoint
 *   (src/mcp/account-rights.ts), the connector MCP and the CLI dispatch
 *   (src/tool-dispatch/tool-call-defs-account-rights.ts), the last two over the REST routes.
 * @structure accountRightsTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-28 — aimeat_subscription_list says that a renewal waits for an app only its owner opens
 *     (security review portion 87).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-22 — aimeat_subscription_list says what a waiting renewal, an unanswered charge and a test
 *     payment are (security review portion 34, C4, C10).
 *   2026-12-23 — aimeat_provenance_embed says that the copy gets the file's classification label (security
 *     review portion 51, F-15a2b6b136).
 *   v1.0.2 — 2026-11-27 — aimeat_subscription_list names an app membership and how to buy one.
 *   v1.0.1 — 2026-10-30 — aimeat_adult_status says that a card payment to a seller who does not run the
 *     node is confirmed by the owner in person (secaudit2026oct26 round 8c, commerce-07).
 *   v1.0.0 — 2026-10-18 — Initial (Comicland v3 A-3, A-5, A-8).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const accountRightsTools = [
    {
        name: 'aimeat_adult_status',
        description: 'Whether your owner is a verified adult: verified true or false, the method (eudiw, ftn or credit-card) and when, never a birth date. Ask it before buying or opening adult content for them. When it is false, tell them they can verify with a bank identification or by paying with a credit card; a debit or prepaid card does not count. After a card payment to a seller who does not run this node, they confirm it themselves with one press in their notifications ("I paid with my own card"); you cannot press it for them.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Verified Adult', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The word GET /v1/ghii/me/adult asks: the answer is a record of the account.
        scope: 'memory:read',
        surfaces: ['agent', 'appdev', 'service'],
        input: {},
    },
    {
        name: 'aimeat_subscription_list',
        description: 'Your owner\'s subscriptions to plans that extensions offer (a creator\'s or a studio\'s monthly plan, for example), running and ended: the plan, its price, when it runs until, and whether it renews on the kept card. renewal_waits says whose deactivated account the renewal waits for, or "app" when only its owner opens the app now, renewal_unknown that the payment provider has not answered yet, and reason TEST_PURCHASE that a test payment paid it and the seller takes real money now. To subscribe, open a checkout with an item { kind: "subscription", app: <extension>, tool: <plan id> } (aimeat_checkout_open). A membership of an app that its owner sells is listed here too (kind "membership", with app and role): buy one with an item { kind: "membership", app: "<owner>/<app file>", tool: "<role>" }; GET /v1/apps/<owner>/<file>/membership names the roles for sale and their price.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Subscriptions', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'wallet:read',
        surfaces: ['agent', 'appdev', 'service'],
        input: {},
    },
    {
        name: 'aimeat_subscription_cancel',
        description: 'Stop one of your owner\'s subscriptions from renewing. The period already paid runs to its end and nothing is refunded. Call it when your owner\'s request or your task covers it; otherwise ask first.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Cancel Subscription', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'commerce:buy',
        surfaces: ['agent', 'appdev', 'service'],
        input: {
            ext: { type: 'string', required: true, description: 'The extension that offers the plan.', zod: z.string().min(1).max(200) },
            plan: { type: 'string', required: true, description: 'The plan id.', zod: z.string().min(1).max(200) },
        },
    },
    {
        name: 'aimeat_provenance_embed',
        description: 'Write the AI provenance INTO an exported file, so it stays with the file: a PNG, a JPEG, a PDF or a CBZ (a ZIP of pages) in storage, marked with the records its content was made from (the provenance_id each picture of aimeat_image_generate came with). The marked copy is stored beside the original as <key>.marked.<ext>, or at output_key; the original stays as it was. The copy gets the classification label of the original; CLASSIFIED means its place has a lower label that a person set. It contains the IPTC digital source type that image tools and platforms read, and each record\'s address. Several records, or composite: true, mark it as combined from AI and human work.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Mark an Export', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'storage:write',
        surfaces: ['agent', 'appdev', 'service'],
        input: {
            storage_key: { type: 'string', required: true, description: 'The exported file in your storage.', zod: z.string().min(1).max(512) },
            provenance_ids: { type: 'array', required: true, description: 'The provenance records the content was made from (at most 500).', zod: z.array(z.string().min(1).max(200)).min(1).max(500) },
            output_key: { type: 'string', description: 'Where to store the marked copy. Default: <key>.marked.<ext>.', zod: z.string().min(1).max(512) },
            composite: { type: 'boolean', description: 'Mark as combined from AI and human work even with one record.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
