/**
 * @file commerce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog definitions for the MCP commerce tools (TARGET-033/034 over MCP): seller
 *   PSP credential management (masked — the secret NEVER returns), app-tool manifest publishing +
 *   pricing, agent-offer money pricing, and buyer-side checkout sessions. Every tool wraps an
 *   EXISTING commerce mechanism (commerce.psp / apps.{appId}.tools memory records, the offers
 *   document, src/commerce/session-service.ts) — no new business logic. Money amounts are integer
 *   6-decimal MICRO-UNITS (1 EUR = 1_000_000); the pacing amount is whole morsels per use and is
 *   never a price; the two never mix.
 * @usage import { commerceTools } from './definitions/commerce.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-26 — aimeat_app_tools_publish says an ODPS address is http or https.
 *   2026-12-26 — idempotency_key on aimeat_checkout_open and aimeat_checkout_complete (security review portion U4).
 *   2026-12-25 — The 3.x morsel names say what the node does with them: the price names are refused, and
 *     the checkout's "morsel" and io.aimeat.morsels are read as omitted.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-25 — aimeat_checkout_open: a line states the price the owner agreed to (security review portion 56).
 *   2026-12-24 — aimeat_commerce_beneficiary_paid_outside, on all three interfaces (Jouni, 2026-12-24).
 *   2026-12-23 — The beneficiary payout names its new refusals, the possible payouts the beneficiary's own
 *     address, and a split's weight has a maximum (security review portion 43).
 *   2026-12-22 — aimeat_checkout_complete says what a session answers when a part of it could not be delivered
 *     (security review portion 34).
 *   2026-12-14 — aimeat_app_tools_get says what an app that publishes no tools answers.
 *   2026-11-28 — aimeat_checkout_delete: remove an unfinished checkout session, on all three
 *     interfaces (DELETE /v1/commerce/checkout-sessions/{id}; secaudit2026nov26).
 *   2026-11-24 — aimeat_app_tools_publish and aimeat_app_tools_get on the `appdev` surface: a v2
 *     surface is a task, and an app's tools are part of building it (wish-v2-surfaces-kuntoon).
 *   2026-11-21 — aimeat_app_tools_publish says a binding to an action marked `decision: person` is refused PERSON_DECIDES.
 *   2026-11-21 — aimeat_app_tools_get takes `tool` (one tool's entry) and an owner written `user:alice`.
 *   2026-11-20 — aimeat_app_tools_publish and aimeat_app_tools_get name the app without `.html`
 *     (services/app-record/app-ref.ts).
 *   2026-10-29 — aimeat_admin_possible_payouts: the operator lists the open possible payouts and marks
 *     one arrived (secaudit2026oct26 round 8c).
 *   2026-10-27 — aimeat_commerce_beneficiary_payout: possible_payment_not_arrived (secaudit2026oct26).
 *   2026-10-16 — aimeat_commerce_invoice_set: the chat path for PUT /v1/commerce/payout/invoice
 *     (commerce:sell, on all three interfaces).
 *   2026-10-16 — aimeat_commerce_psp_delete is screen-only like psp_set: it refuses and returns the Wallet
 *     page link (decision D5; QA audit D2-02).
 *   2026-10-16 — aimeat_checkout_complete says it carries no payment instrument, when the invoice handler
 *     is refused (INVOICE_NOT_ACCEPTED, QA audit S8-03) and that a second completion is refused
 *     (SESSION_NOT_OPEN, QA audit S8-04).
 *   2026-10-12 — The six beneficiary tools declare all three interfaces (agentEverywhere). They declared
 *     connectorMcp: false while the connector registered them, and had no CLI dispatch definition.
 *   2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-
 *     kaksi-arvoa): aimeat_offer_price_set sets the money price and `toll_morsels` (price_morsels and
 *     clear_morsels stay as deprecated 3.x names until 4.0.0); the checkout tools describe the money
 *     total, the session's pacing, the 'pacing-pack' item and what to do on INSUFFICIENT_MORSELS; the
 *     checkout handler has no morsel default.
 *   2026-10-07 — aimeat_app_tools_publish says where an unpriced callable tool lists: for the
 *     owner's own principals in /v1/commerce/tools?include=own.
 *   2026-10-06 —aimeat_app_tools_publish and aimeat_offer_price_set carry the bounds the node's MCP wrote
 *     by hand (app id pattern, at most 200 tools, positive integer prices), so all surfaces take one
 *     schema (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   2026-10-01 — aimeat_commerce_psp_set is screen-only: it refuses and returns the Wallet page link (decision D5).
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.3.1 — 2026-09-27 — aimeat_app_tools_publish: app_id without its extension lands under the app's filename.
 *   v1.3.0 — 2026-09-13 — aimeat_app_tools_publish states the developer's two decisions: a tool and the
 *     extension action it calls list once (DUPLICATE_OF, unless lockedInput), and a publish that makes
 *     an ODPS field too long is refused with ODPS_FIELD_TOO_LONG while unchanged stored text publishes.
 *   v1.2.0 — 2026-09-13 — aimeat_app_tools_publish: `exchange: true` lists an unbound tool with an agent
 *     too (the description said action_id was required), the answer's `exchange` block is named with its
 *     skip reasons and warnings, and the ODPS length caps and SLA units a provider trips over are stated.
 *   v1.1.0 — 2026-07-30 — Beneficiary splitting: declare who shares what a capability earns, read
 *     what you are owed and what you owe, release a share, and record the approval that gates a
 *     payout. The REST surface shipped without an agent surface, so the only way to configure any
 *     of it from a chat was a hand-rolled bearer token.
 *   v1.0.0 — 2026-07-14 — Initial commerce MCP tool definitions (9 tools)
 */
import { BENEFICIARIES_MAX, BENEFICIARY_WEIGHT_MAX } from '../../models/tool-input-vocabulary.js';
import { itemShape } from '../input-schemas.js';
import { z } from 'zod';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

export const commerceTools = [
    // ── Beneficiary splitting: the SECOND RAKE, out of the seller's own cut ───────
    {
        name: 'aimeat_commerce_beneficiary_split_set',
        description: 'Declare who shares what one of YOUR capabilities earns. A second fee, shaped like the platform fee: the platform fee takes a percent of what the BUYER pays, this takes a percent of what YOU earn and routes it to other accounts by weight. The pool comes out of your cut, after the platform fee, NEVER out of the buyer\'s price - declaring a split makes nothing more expensive for anyone, it makes your own revenue go somewhere else. `pool_percent` is how much of your cut leaves you; `weight` divides that pool (two rows at weight 1 split it evenly, 3 and 1 split it 75/25). Set `dynamic: true` when WHO deserves a share depends on what the call was about: the capability then names destinations per call by returning a `_revenue` key, which the node strips before the buyer sees it. That key names destinations ONLY, so it can redirect a share you already committed and can never enlarge its own payout. Always written against YOUR OWN revenue. The coordinate is the metered pair: an extension name, `apptool:{owner}/{appId}`, or `agentwork:{owner}/{agent}`, plus the action id, tool name or task type.',
        caller: 'agent', othersText: 'none',
        // On the connector the six beneficiary tools are thin proxies over /v1/commerce/beneficiary*
        // (tool-dispatch/tool-call-defs-beneficiaries.ts).
        visibility: agentEverywhere,
        annotations: { title: 'Declare a Revenue Split', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // aimeat_app_tools_get is intentionally ungated — it reads PUBLIC manifests (own always).
        // Beneficiary splitting. Declaring who shares your revenue, and paying one of them, both move
        // value out of the owner's own pocket, so they sit with the rest of the seller-side config.
        // READING what you are owed is a wallet question, not a selling one: a beneficiary is usually
        // not a seller at all, and gating their own receivables behind commerce:sell would mean an
        // account could be owed money it had no way to see.
        // The word REST asks for on the same four operations (routes/commerce-beneficiaries.ts:187,
        // :250, :314, :444). They used to ask for commerce:sell here — not stricter or looser, simply a
        // different gate, so an owner who withheld exchange:beneficiary still had an agent that could
        // give their revenue away, and an agent granted exchange:beneficiary could not see the tools.
        // services/scope/vocabulary-migration.ts hands the word to agents already holding commerce:sell,
        // so nothing loses a tool it had and nothing gains one it did not.
        scope: 'exchange:beneficiary',
        // On `commerce`: Beneficiary splits: a seller declares who else earns from a sale, releases what accrued
        // and pays it out; the beneficiary reads its own earnings. Selling-side, same as the rest.
        // On `service`: Beneficiary splits: a seller declares who else earns from a sale, releases what accrued
        // and pays it out; the beneficiary reads its own earnings. Selling-side, same as the rest.
        surfaces: ['service', 'commerce'],
        input: {
            ext: { type: 'string', required: true, description: 'Metered coordinate: extension name, apptool:{owner}/{appId}, or agentwork:{owner}/{agent}', zod: z.string().min(1).max(200) },
            action: { type: 'string', required: true, description: 'The action id, tool name, or task type', zod: z.string().min(1).max(200) },
            pool_percent: { type: 'number', description: '0-100: the share of YOUR cut routed to beneficiaries', zod: z.number().min(0).max(100) },
            beneficiaries: { type: 'array', required: false, description: 'Standing beneficiaries: [{ ghii, weight?, note? }]. May be empty when dynamic is true.', zod: z.array(z.object({
                ghii: z.string().min(3).max(200),
                weight: z.number().positive().max(BENEFICIARY_WEIGHT_MAX).optional(),
                note: z.string().max(2_000).optional(),
            })).max(BENEFICIARIES_MAX) },
            dynamic: { type: 'boolean', required: false, description: 'Let the capability name destinations per call via the _revenue key' },
            capability: { type: 'string', required: false, description: 'Human label; defaults to "{ext}/{action}"', zod: z.string().max(2_000) },
            state: { type: 'string', required: false, description: 'active (default) or paused', zod: z.enum(['active', 'paused']) },
            roles: { type: 'array', description: 'Roles mode: [{ role, percent, ghii?, note? }]. Percents total at most 100 and nobody dilutes anybody.', zod: z.array(z.object({
                role: z.string().min(1).max(80),
                percent: z.number().positive().max(100),
                ghii: z.string().min(3).max(200).nullable().optional(),
                note: z.string().max(2_000).optional(),
            })).max(BENEFICIARIES_MAX) },
            mode: { type: 'string', description: '"pool" divides one percentage by weight; "roles" gives each named role its own independent percent.', zod: z.enum(['pool', 'roles']) },
        },
    },
    {
        name: 'aimeat_commerce_beneficiary_splits',
        description: 'Every beneficiary split YOU have declared, with its pool percent, whether it accepts per-call destinations, and who shares it. Owner-scoped: your own only, never another seller\'s. Pass `remove_ext` + `remove_action` to WITHDRAW one instead. Future calls then keep your whole cut, while shares already accrued still stand, because what was earned does not un-happen when the arrangement ends.',
        caller: 'agent', othersText: 'none',
        // On the connector the six beneficiary tools are thin proxies over /v1/commerce/beneficiary*
        // (tool-dispatch/tool-call-defs-beneficiaries.ts).
        visibility: agentEverywhere,
        annotations: { title: 'Your Revenue Splits', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'exchange:beneficiary',
        surfaces: ['service', 'commerce'],
        input: {
            remove_ext: { type: 'string', required: false, description: 'With remove_action: withdraw this split instead of listing', zod: z.string().max(200) },
            remove_action: { type: 'string', required: false, description: 'With remove_ext: withdraw this split instead of listing', zod: z.string().max(200) },
        },
    },
    {
        name: 'aimeat_commerce_beneficiary_earnings',
        description: 'What YOU have been given a share of, and whether it can be paid yet. A share is owed by the PROVIDER whose call it came from, out of what they earned, not by the buyer. `accrued` means booked and unpaid; the `verification` block is the honest answer to "when do I get this" - false means the amount is real and booked but no operator has verified your account, and it stays booked until one does. Totals are keyed per unit and NEVER summed: a currency code for real money in integer micro-units, and `morsels` for the node\'s pacing meter, which is capacity to call things rather than income. Set `role: "provider"` to see the other side instead: what YOU owe your beneficiaries, each with the tracking code a release needs.',
        caller: 'agent', othersText: 'named',
        // On the connector the six beneficiary tools are thin proxies over /v1/commerce/beneficiary*
        // (tool-dispatch/tool-call-defs-beneficiaries.ts).
        visibility: agentEverywhere,
        annotations: { title: 'Beneficiary Shares Owed', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'wallet:read',
        surfaces: ['service', 'commerce'],
        input: {
            role: { type: 'string', required: false, description: 'beneficiary (default) = what you are owed; provider = what you owe', zod: z.enum(['beneficiary', 'provider']) },
            status: { type: 'string', required: false, description: 'accrued | released | reversed', zod: z.enum(['accrued', 'released', 'paid', 'reversed']) },
            limit: { type: 'number', required: false, description: 'Max entries (default 200, max 1000)', zod: z.number().int().min(1).max(1000) },
        },
    },
    {
        name: 'aimeat_commerce_beneficiary_release',
        description: 'Pay one accrued share you owe. Only the provider who owes it can, and only their own obligations. GATED: refuses with BENEFICIARY_UNVERIFIED until an operator has recorded that the beneficiary may be paid, because paying a party nobody has checked is how a self-declared claimant collects on somebody else\'s identity. What release DOES differs by rail, and `settled_here` reports which happened: a morsel share transfers from your balance to theirs and COMPLETES here, because morsels are the node\'s own pacing meter; a money share is booked onto their payable book and the fiat leg is invoiced off-node, because a node that pushed fiat would first have to hold it. Read `settled_here` as "is there anything left to do", never as "which rail is the real one". Idempotent: releasing the same share twice is refused.',
        caller: 'agent', othersText: 'none',
        // On the connector the six beneficiary tools are thin proxies over /v1/commerce/beneficiary*
        // (tool-dispatch/tool-call-defs-beneficiaries.ts).
        visibility: agentEverywhere,
        annotations: { title: 'Release a Beneficiary Share', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'exchange:beneficiary',
        surfaces: ['service', 'commerce'],
        input: {
            tracking_code: { type: 'string', required: true, description: 'From aimeat_commerce_beneficiary_earnings with role=provider', zod: z.string().min(1).max(200) },
            beneficiary: { type: 'string', required: true, description: 'The beneficiary owner GHII', zod: z.string().min(3).max(200) },
        },
    },
    {
        name: 'aimeat_commerce_beneficiary_approve',
        description: 'OPERATOR ONLY. Record what was established about a beneficiary before money may reach them, the gate between owed and paid. A gate a provider could open for their own payees would not be a gate. `method` says HOW representation was established (suomifi-valtuudet, manual-operator, contract-on-file) and is REQUIRED when verifying: the node keeps no list of acceptable methods, because which evidence suffices is a legal judgement that varies by jurisdiction. `subject` optionally names the external identity the approval attests the account may act for (e.g. fi-ytunnus:3323553-5) and is opaque to the node. Absence of an approval means unverified: the gate fails closed. Omit `state` to READ the current approval instead of setting one; anyone may read their own, another account needs the operator role.',
        caller: 'agent', othersText: 'none',
        // On the connector the six beneficiary tools are thin proxies over /v1/commerce/beneficiary*
        // (tool-dispatch/tool-call-defs-beneficiaries.ts).
        visibility: agentEverywhere,
        annotations: { title: 'Approve a Beneficiary for Payout', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The approval gate is operator-only at the handler; the scope keeps a narrow agent from even
        // seeing the tool, so it is not offered to somebody who could never use it.
        // This one tool covers BOTH halves: reading an approval state and recording one. REST splits
        // them (GET wants wallet:read, POST wants the operator role), so the registration gate stays on
        // the read word and the write word is checked inside the handler on the write branch only.
        // Gating the whole tool on the write word would have made an account unable to see whether it
        // may be paid, which is not the thing anyone meant to restrict.
        scope: 'wallet:read',
        surfaces: ['service', 'commerce'],
        input: {
            ghii: { type: 'string', required: false, description: 'Beneficiary owner GHII. Defaults to you when reading.', zod: z.string().min(3).max(200) },
            state: { type: 'string', required: false, description: 'verified | unverified | rejected. Omit to read.', zod: z.enum(['verified', 'unverified', 'rejected']) },
            method: { type: 'string', required: false, description: 'How representation was established. Required when verifying.', zod: z.string().max(120) },
            subject: { type: 'string', required: false, description: 'Namespaced external identity the approval attests to, opaque to the node', zod: z.string().max(200) },
            evidence: { type: 'string', required: false, description: 'Case number, document reference, mandate id', zod: z.string().max(10_000) },
        },
    },
    {
        name: 'aimeat_commerce_beneficiary_payout',
        description: 'Pay a beneficiary what you owe them, onchain. The last leg, and the one no existing payout could do: neither money handler can push a provider\'s funds to a third party (Stripe has no Connect platform here by design, and x402\'s payout is a no-op because the money moved buyer-to-seller at collect time), so a provider-to-beneficiary transfer is a DIFFERENT payment that its payer has to authorise. Call with no `payment` to QUOTE: you get what is owed plus the x402 exact-scheme requirements to sign with the wallet that holds the funds. Sign them, then call again with the signed `payment` to settle. AGGREGATED across everything released and unpaid in one currency, so one signature clears the balance instead of paying gas on every sub-euro share. The quote is rebuilt server-side on settle, so a signature can only move what is genuinely owed at that instant. Entries become `paid` only after the facilitator confirms, so a failed settlement leaves them payable and a confirmation arriving twice cannot pay twice. A beneficiary who has set no payout address returns BENEFICIARY_NO_ADDRESS and the obligation simply stays owed, which is what an unpaid invoice is. BENEFICIARY_UNVERIFIED means the operator has withdrawn the approval since the release. PAYOUT_IN_PROGRESS means another signature is already paying these shares: read the quote again later and do not sign a second one before. X402_OFF and X402_TEST_NETWORK mean this node takes no real stablecoin, so a debt in real money cannot be paid here. The node holds no key and no funds at any instant.',
        caller: 'agent', othersText: 'none',
        // On the connector the six beneficiary tools are thin proxies over /v1/commerce/beneficiary*
        // (tool-dispatch/tool-call-defs-beneficiaries.ts).
        visibility: agentEverywhere,
        annotations: { title: 'Pay a Beneficiary Onchain', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        // Paying moves value out of the owner's own wallet, so it sits with the seller-side config
        // rather than with the reads.
        // POST /v1/commerce/beneficiary/payout asks for exchange:beneficiary (:444); the quote GET asks
        // for wallet:read (:411). One tool covers both, so it takes the write word — a caller who may
        // only read a quote can use the earnings tool, which is already gated on wallet:read.
        scope: 'exchange:beneficiary',
        surfaces: ['service', 'commerce'],
        input: {
            beneficiary: { type: 'string', required: true, description: 'The beneficiary owner GHII you owe.', zod: z.string().min(3).max(200) },
            currency: { type: 'string', required: false, description: 'Defaults to EUR.', zod: z.string().max(10) },
            payment: { type: 'object', required: false, description: 'The signed x402 exact-scheme payload. Omit to quote.' },
            possible_payment_not_arrived: { type: 'string', required: false, description: 'The nonce of an earlier payout whose settlement did not answer, when your wallet shows the transfer did not arrive. Its entries are quoted again.', zod: z.string().min(1).max(200) },
        },
    },
    {
        name: 'aimeat_commerce_beneficiary_paid_outside',
        description: 'A share paid outside this node, for example by bank transfer. The provider who owes it calls with `tracking_code`, `beneficiary` and `reference` (the bank reference or the invoice number): the share reads paid in both books with that reference, and the beneficiary gets a notice. An accrued share is released first, so BENEFICIARY_UNVERIFIED can be the answer. The node has not seen the payment, so the beneficiary may answer it: they call with `contest: true`, `tracking_code`, `provider` and, when they want, `reason`. The share is then owed again and the provider gets a notice. A share an open stablecoin payout covers is refused (PAYOUT_IN_PROGRESS), and one that is paid already too (ALREADY_PAID). The answer has the share as aimeat_commerce_beneficiary_earnings shows it, with `outside_payment`. The same as POST /v1/commerce/beneficiary/paid-outside and POST /v1/commerce/beneficiary/paid-outside/contest.',
        caller: 'agent', othersText: 'none',
        // On the connector a thin proxy over the two routes (tool-dispatch/tool-call-defs-beneficiaries.ts).
        visibility: agentEverywhere,
        annotations: { title: 'Share Paid Outside the Node', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'exchange:beneficiary',
        surfaces: ['service', 'commerce'],
        input: {
            tracking_code: { type: 'string', required: true, description: 'From aimeat_commerce_beneficiary_earnings; with role=provider when you owe the share.', zod: z.string().min(1).max(200) },
            beneficiary: { type: 'string', required: false, description: 'When you paid: the beneficiary owner GHII.', zod: z.string().min(3).max(200) },
            reference: { type: 'string', required: false, description: 'When you paid: what the beneficiary can look for in their own account, a bank reference or an invoice number.', zod: z.string().min(1).max(200) },
            contest: { type: 'boolean', required: false, description: 'true when the share is yours and the money did not arrive.', zod: z.boolean() },
            provider: { type: 'string', required: false, description: 'With contest: the owner GHII that marked it paid, `from` in your earnings.', zod: z.string().min(3).max(200) },
            reason: { type: 'string', required: false, description: 'With contest: a word to the provider.', zod: z.string().max(500) },
        },
    },
    {
        name: 'aimeat_admin_possible_payouts',
        description: 'Operator-only. The beneficiary payouts whose x402 settlement did not answer, so the transfer from the provider to the beneficiary may or may not have gone out. Call with nothing to LIST the open ones (provider, beneficiary, nonce, amount, payer and payout address, network): look each nonce up on the chain. `beneficiary_address` is the address the beneficiary has set now and `address_matches` says whether the transfer went to it: when it is false or null, ask the beneficiary before you record it. When the transfer arrived, call again with `provider`, `nonce` and `reference` (the transaction hash or your own case number): the covered entries are recorded as paid with that reference, the possible payout closes, and the beneficiary and the provider are told. The same as GET /v1/commerce/beneficiary/possible-payouts and POST /v1/commerce/beneficiary/possible-payouts/arrived. A transfer that did not arrive is closed by the provider (aimeat_commerce_beneficiary_payout with possible_payment_not_arrived). Returns NOT_FOUND for an unknown nonce, CONFLICT for one already closed or one whose amount the beneficiary\'s book does not show, and an operator-role error for non-operators.',
        caller: 'operator', othersText: 'none',
        // On the connector a thin proxy over /v1/commerce/beneficiary/possible-payouts (tool-dispatch/tool-call-defs-beneficiaries.ts).
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Possible Beneficiary Payouts', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin', 'commerce'],
        input: {
            provider: { type: 'string', required: false, description: 'The provider GHII, from the list. With nonce and reference: mark that payout arrived.', zod: z.string().min(3).max(200) },
            nonce: { type: 'string', required: false, description: 'The payout\'s nonce, from the list.', zod: z.string().min(1).max(200) },
            reference: { type: 'string', required: false, description: 'What shows the transfer arrived: the transaction hash or your own case number.', zod: z.string().min(1).max(300) },
        },
    },
    {
        name: 'aimeat_commerce_psp_set',
        description: 'SCREEN ONLY: refuses for an agent, and returns the link to the Wallet page where the owner enters their payment-provider secret themselves (a key that moves money never passes through a chat). Call it only to get that link; do not ask the owner for the key. Money sales always settle on the SELLER\'s own PSP account, never the node\'s. aimeat_commerce_psp_status shows whether one is set, as a masked hint. An offer or tool with no money price (free, with or without a pacing amount) needs no PSP.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set Seller PSP Credentials', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Commerce (TARGET-033/034 over MCP). NOTE: the REST commerce routes are requireAuth-only
        // today — these MCP tools are gated STRICTER than REST on purpose (selling config touches
        // PSP secrets; buying spends the owner's balance). commerce:sell = seller-side config (PSP,
        // app-tool manifests, offer pricing); commerce:buy = spending through checkout sessions.
        // Owner-attached '*' agents get both; granular agents opt in per scope.
        // The seller's payment credentials: an agent that can rewrite these can repoint the payouts.
        // PUT/DELETE /v1/commerce/payout/stripe are owner-only.
        scope: 'commerce:psp',
        // On `service`: Commerce, both sides: a marketplace/provider agent sells (PSP credentials, app-tool
        // manifests, offer pricing) and buys (checkout) on the same commerce core.
        surfaces: ['service', 'commerce'],
        input: {
            provider: { type: 'string', required: true, description: 'PSP identifier, e.g. "stripe"', zod: z.string().min(1).max(60) },
            secret_key: { type: 'string', required: true, description: 'The PSP secret credential (stored, never echoed back)', zod: z.string().min(4).max(500) },
            webhook_secret: { type: 'string', required: false, description: 'Stripe endpoint signing secret for this seller\'s webhook. Stored encrypted, never echoed back', zod: z.string().max(500) },
        },
    },
    {
        name: 'aimeat_commerce_psp_status',
        description: 'Check whether YOUR OWNER has PSP credentials configured for money selling. Returns configured true/false, the provider name, a masked key hint (last 4 characters) and webhook_configured, which says whether a refund made in Stripe reaches the books here. NEVER the secret itself.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Check PSP Status (masked)', readOnlyHint: true },
        scope: 'commerce:sell',
        surfaces: ['service', 'commerce'],
        input: {},
    },
    {
        name: 'aimeat_commerce_invoice_set',
        description: 'Set whether YOUR OWNER takes invoice payment for items delivered as soon as a checkout completes (a callable tool, a package, a pacing pack). Off by default: an invoice captures no money, and such an item cannot be taken back, so turning it on means your owner gives credit and bills afterwards. A task your owner can still decline takes invoice payment either way. Turn it on when your owner\'s request or your task covers it; otherwise ask them first. aimeat_commerce_psp_status reports the current value as invoice_accept_immediate.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set Invoice Credit for Instant Items', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'commerce:sell',
        surfaces: ['service', 'commerce'],
        input: {
            accept_immediate: { type: 'boolean', required: true, description: 'true: take invoice payment for items delivered at once; false: refuse it (the default)', zod: z.boolean() },
        },
    },
    {
        name: 'aimeat_commerce_psp_delete',
        description: 'SCREEN ONLY: refuses for an agent, and returns the link to the Wallet page where the owner removes their payment-provider secret themselves. Removing it stops every money-currency checkout of the owner\'s offers and app-tools until new credentials are set, so it is the owner\'s act in person, like setting it (aimeat_commerce_psp_set). Call it only to get that link. aimeat_commerce_psp_status shows whether a key is set.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Seller PSP Credentials', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'commerce:psp',
        surfaces: ['service', 'commerce'],
        input: {},
    },
    {
        name: 'aimeat_app_tools_publish',
        description: 'Publish or replace the sellable TOOL MANIFEST of one of your owner\'s apps (the public memory record apps.{app_id}.tools) so agents can buy tool calls through the commerce checkout. Each tool: name (sku segment), description, inputSchema, its two values, and a fulfillment binding. The two values: priceMoney {amount in 6-decimal MICRO-UNITS (1 EUR = 1000000), currency EUR|USD} (or pricesMoney, one per currency; none means the call is free), and tollMorsels, the pacing amount: whole morsels per use, 0 to 100, which each use debits from the calling user\'s owner, part burned and the rest credited to your owner. A morsel paces use and is never a price. The 3.x field price {morsels} is refused since 4.0.0; use tollMorsels. The fulfillment binding — action_id (a capability id, runs instantly on purchase) or agent (bare name of your owner\'s agent that receives the order TASK; neither = the task goes to the owner\'s task space). An action_id bound to an extension action marked as the person\'s own decision (decision: person) is REFUSED with PERSON_DECIDES: the person makes that decision in the app, so publish tools that prepare a draft or read the status instead. Set `exchange: true` on a tool to list it on the EXCHANGE marketplace: it lists when it has a non-empty inputSchema AND outputSchema, a money price or a pacing amount, and either action_id (sold per call) or agent (sold per delivered task). The answer\'s `exchange` block says what became of every flagged tool: `listed` with the offering id, `skipped` with the reason (SCHEMA_REQUIRED, NOT_PRICED, NO_ASSIGNEE, ASSIGNEE_NOT_FOUND, DUPLICATE_OF), and `warnings`. One call is listed ONCE: when a tool calls an extension action that is flagged for EXCHANGE too, the tool lists and the action\'s own listing is withdrawn (it appears in `skipped` as DUPLICATE_OF {app}/{tool}, and contracts already signed on it keep their agreed price), unless the tool fixes part of its input with `lockedInput`, which makes it a different product: then both list and each has an ALSO_LISTED_AS warning. Read that block before saying a tool is on the market. PUBLISHING AN APP: fill the ODPS descriptor in the same call — per-tool `odps` (valueProposition, categories, standards, useCases, contentSample as an http or https URL, productType, SLA + dataQuality commitments) plus app-level `odps`/`provenance` defaults inherited by every tool (dataHolder legal entity, logoURL, brandSlogan, governanceProfile, portfolioPriority, licence jurisdiction). Those become the tool\'s Open Data Product Specification v4.2 document at /v1/exchange/offerings/{id}/odps.yaml, which is how outside catalogues and negotiating agents read the listing. ODPS caps some of it: valueProposition 512 characters, the other licence texts and dataHolder description 512, dataHolder legalName and slogan 256, and license restrictions 255, which holds the node\'s own usage-terms sentences (up to 120 characters) followed by usageTerms.note and odps.license.restrictions. A publish that makes one of those too long is REFUSED with ODPS_FIELD_TOO_LONG and nothing is saved; the refusal names the field you wrote, the ODPS field, its length, the cap and the room you have, and the node never shortens the text for you. Text already stored that way keeps publishing, with an ODPS_FIELD_TOO_LONG warning, until you change it. SLA units come from the ODPS list (percent, milliseconds, seconds, minutes, days, weeks, months, years, never, date) and it has no hours unit, so 3 hours is written as 180 minutes. State provenance from what you KNOW about the data; where a legal basis or a legal entity is not established, leave it out for the owner to state. Tools offered to other owners (a money price or a pacing amount) list in /v1/commerce/feed, /v1/commerce/tools, the MCP Server Card, and the WebMCP interface. A tool with neither value and an action_id lists for your own owner\'s agents and apps in /v1/commerce/tools?include=own (price null, own: true), and never for another owner. Replaces the whole manifest — read it first (aimeat_app_tools_get) to edit incrementally.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Publish App Tool Manifest', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // commerce:sell, and the word POST /v1/memory asks, where the tool manifest is written (secaudit 2026-10 follow-up, A4).
        scope: ['commerce:sell', 'memory:write'],
        // On `appdev`: an app's tools are published as part of building the app.
        surfaces: ['service', 'commerce', 'appdev'],
        input: {
            app_id: { type: 'string', required: true, description: 'The app\'s name, e.g. "shop" (its file name "shop.html" works too). The manifest is stored under your app\'s file name, apps.shop.html.tools, and the answer names it.', zod: z.string().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/) },
            tools: { type: 'array', required: true, description: 'Full tool list (the tools an app\'s data model offers are written by the app\'s publish and stay whatever you send): [{ name, description?, inputSchema?, outputSchema?, action_id?, agent?, exchange?, priceMoney?: {amount /* micro-units */, currency}, pricesMoney?: [{amount, currency}], tollMorsels? /* pacing morsels per use, 0-100 */, usageTerms?, provenance?, odps? }]', zod: z.array(z.record(z.string(), z.unknown())).max(200) },
            odps: { type: 'object', required: false, description: 'APP-LEVEL ODPS defaults inherited by every tool: { language, dataHolder: {legalName, businessID, email, URL, addressCountry}, logoURL, brandSlogan, governanceProfile, portfolioPriority, license: {geographicalArea, applicableLaws} }. A tool\'s own `odps` overrides these field by field.' },
            provenance: { type: 'object', required: false, description: 'APP-LEVEL provenance defaults inherited by every tool: { source, legalBasis, consentStatus, retention, transformations, snapshotHash (SHA-256 hex), lineage: [{source, transform, at}] }. State only what you know.' },
        },
    },
    {
        name: 'aimeat_app_tools_get',
        description: 'Read an app\'s sellable tool manifest (apps.{app_id}.tools). Your owner\'s own manifests are always readable; other owners\' only when public. Returns the tools with money prices in 6-decimal micro-units (none means free) and each tool\'s pacing amount (toll_morsels), fulfillment mode (call | task), and the checkout skus. An app that publishes no tools answers `publishes_tools: false` with an empty `tools` list: the app works, and there is nothing in it to call. Pass `tool` to read that one tool, with its inputSchema, before you call it with aimeat_app_tool_invoke: a manifest of many tools is long, and the one tool is all a call needs.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Read App Tool Manifest', readOnlyHint: true },
        // On `agent`: Commerce, buyer side: the owner's personal agent buys priced offers/app-tools.
        // On `appdev`: read the manifest before republishing it, since a publish replaces the whole list.
        surfaces: ['agent', 'service', 'commerce', 'appdev'],
        input: {
            app_id: { type: 'string', required: true, description: 'The app\'s name, e.g. "lifecycle-central" (its file name "lifecycle-central.html" and "owner/lifecycle-central" work too)', zod: z.string().min(1).max(120) },
            owner: { type: 'string', required: false, description: 'App owner: a bare name ("alice"), "alice@node-id" or "user:alice". Default: the owner in app_id, else your own owner', zod: z.string().min(1).max(100) },
            tool: { type: 'string', required: false, description: 'One tool\'s name, e.g. "claim_heartbeat": the answer holds that tool alone. A name the manifest lacks is refused with the names it has.', zod: z.string().min(1).max(120) },
        },
    },
    {
        name: 'aimeat_offer_price_set',
        description: 'Set the two values of one offer on YOUR OWNER\'s agent (the agents.{name}.offers document). (1) The money price: money_amount_micros in 6-decimal MICRO-UNITS (1 EUR = 1000000, 0.002 EUR = 2000) plus money_currency EUR|USD. It settles on the seller\'s own payment account, so the seller\'s PSP has to be configured (aimeat_commerce_psp_status). An offer with no money price is free. (2) The pacing amount: toll_morsels, whole morsels per use from 0 to 100. Each use by another owner debits it from that user\'s owner; part burns and the rest is credited to your owner. A morsel paces how fast an offer is used and is never a price, so describe it to people as "N morsels of pacing per use". Optionally set the offer\'s visibility too (public = listed in the commerce feed). Another owner can use the offer once it has a money price or a pacing amount; your owner\'s own use stays free. price_morsels and clear_morsels are the 3.x names of toll_morsels and clear_toll, refused since 4.0.0. The answer has tollMorsels, priceMoney and visibility.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set an Offer\'s Price and Pacing', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'commerce:sell',
        surfaces: ['service', 'commerce'],
        input: {
            agent_name: { type: 'string', required: true, description: 'Bare name of your owner\'s agent that publishes the offer', zod: z.string().min(1).max(100) },
            offer_id: { type: 'string', required: true, description: 'The offer id inside agents.{agent_name}.offers', zod: z.string().min(1).max(100) },
            toll_morsels: { type: 'number', required: false, description: 'The pacing amount: whole morsels per use, 0 to 100 (0 removes it; the node\'s own ceiling also applies). Omit to leave unchanged', zod: z.number().int().min(0).max(100) },
            price_morsels: { type: 'number', required: false, description: 'The 3.x name, refused since 4.0.0; use toll_morsels', zod: z.number().int().positive() },
            money_amount_micros: { type: 'number', required: false, description: 'Money price in integer 6-decimal MICRO-UNITS (never cents/floats). Omit to leave unchanged', zod: z.number().int().positive() },
            money_currency: { type: 'string', required: false, description: 'ISO code for money_amount_micros: EUR or USD', enum: ['EUR', 'USD'] },
            clear_toll: { type: 'boolean', required: false, description: 'Remove the pacing amount' },
            clear_morsels: { type: 'boolean', required: false, description: 'The 3.x name, refused since 4.0.0; use clear_toll' },
            clear_money: { type: 'boolean', required: false, description: 'Remove the money price, which makes the offer free' },
            visibility: { type: 'string', required: false, description: 'Offer visibility: private | unlisted | public', enum: ['private', 'unlisted', 'public'] },
            buyers_without_account: { type: 'boolean', required: false, description: 'Whether an agent with no account on this node may buy this offer over A2A: it proves who it is with its signed agent card and pays first with x402. Default true. false sells it only to people and agents with an account here.' },
            per_buyer_daily_limit: { type: 'number', required: false, description: 'How many paid purchases one buyer without an account may make of this offer in 24 hours, 1 to 1000. Default 20.' },
        },
    },
    {
        name: 'aimeat_checkout_open',
        description: 'Open a checkout session as a BUYER. Every item has two values: a money price (6-decimal micro-units; 0 means free) and a pacing amount (whole morsels per use, debited from your owner\'s morsel balance when the session completes; a morsel paces use and is never a price). Line items: agent offers ({agent: GAII or bare own name, offer_id}), app-tools ({kind: "app-tool", app: "ownerName/appId", tool, input? — one call per line item}), or pacing capacity from the node\'s operator ({kind: "pacing-pack", quantity}, sold for money; GET /v1/wallet names the pack as data.pacing_pack, which is null when the node sells none). All items share one seller. When your owner agreed to a price, state it on the line: expected_price (micro-units for one unit) and expected_currency; when the price is another one now, the call is refused with PRICE_CHANGED and both prices, no checkout opens, and you ask your owner again. currency: EUR or USD; omit it and the node uses the first money currency every item is priced in, and a cart of free items is priced at 0. Returns the open session: total (money micro-units, 0 = free), currency, and pacingMorsels (the morsels of pacing completion debits). Complete it with aimeat_checkout_complete.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Open Checkout Session', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'commerce:buy',
        surfaces: ['agent', 'service', 'commerce'],
        input: {
            items: { type: 'array', required: true, description: '[{ kind?, agent?, offer_id?, app?, tool?, input?, quantity?, expected_price?, expected_currency? }] — offer items need agent+offer_id; app-tool items need kind:"app-tool"+app+tool; the pacing pack is kind:"pacing-pack"+quantity', zod: itemShape },
            note: { type: 'string', required: false, description: 'Buyer note delivered with the order', zod: z.string().max(2000) },
            currency: { type: 'string', required: false, description: 'A money code: EUR or USD. Omit it to use the first currency every item is priced in. "morsel" is the 3.x value, read as omitted', zod: z.string().min(3).max(10) },
            idempotency_key: { type: 'string', required: false, description: 'Your own name for this purchase, 1 to 200 characters. Send the same call with the same key when you did not get the answer: you get the checkout it opened, and no second one opens. The key stands for 30 days. Another content under it is refused with IDEMPOTENCY_CONFLICT; a new purchase needs a new key', zod: z.string().min(1).max(200) },
        },
    },
    {
        name: 'aimeat_checkout_complete',
        description: 'Pay + fulfill an open checkout session. A session with a money total (total > 0) names its payment `handler`; when it is missing, the refusal PAYMENT_HANDLER_REQUIRED lists the handlers that settle the session\'s currency, so call again with one of them. A free session (total 0) needs no handler. Completion first debits the session\'s pacing (pacingMorsels) from your owner\'s morsel balance: part burns and the rest goes to the seller. When the balance is short, the call is refused with INSUFFICIENT_MORSELS before any money moves; get more morsels with the daily allowance (POST /v1/wallet/request) or, when the node sells one, the pacing pack (open a checkout with {kind: "pacing-pack", quantity: 1}), then complete again. Fulfillment: offers and unbound app-tools queue a TASK for the seller; a callable app-tool runs instantly and its result returns on fulfillment.results. When the first item fails, the money and the pacing go back and the session stays open. When a later item fails, the session completes with the items that were delivered, the price of the rest is refunded, and `undelivered` {items, amount, refund, message} says what is missing: tell your owner. This tool takes no card or other payment instrument, so a card handler (com.stripe.spt) refuses here; a money session completes over MCP on the invoice handler (io.aimeat.invoice), which books what your owner owes for the seller to bill. The invoice handler is refused with INVOICE_NOT_ACCEPTED for an item delivered as soon as the checkout completes (a callable app-tool, a package, a pacing pack) unless its seller takes invoices for that; tell your owner to pay that one on a page with a card. Completing the same session twice, or while another completion of it runs, is refused with SESSION_NOT_OPEN and charges nothing; with the idempotency_key that completed it, you get its receipt instead. Returns the completed session with the receipt {handler, charged (money micro-units), earned, fee, trackingCode, pacing?: {morsels, burned, fee, providerEarned, trackingCode}}.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        // destructiveHint: pays the money total and debits the pacing (irreversible); openWorldHint:
        // a callable app-tool's fulfillment may invoke sandboxed/third-party capability code.
        annotations: { title: 'Complete Checkout (pay + fulfill)', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: 'commerce:buy',
        surfaces: ['agent', 'service', 'commerce'],
        input: {
            session_id: { type: 'string', required: true, description: 'The open session id from aimeat_checkout_open', zod: z.string().min(1).max(120) },
            handler: { type: 'string', required: false, description: 'Payment handler id for a session with a money total (PAYMENT_HANDLER_REQUIRED names the ones that settle its currency). Omit it for a free session. io.aimeat.morsels is the 3.x value, ignored on a free session', zod: z.string().max(100) },
            idempotency_key: { type: 'string', required: false, description: 'Your own name for this payment, 1 to 200 characters. Send the same call with the same key when you did not get the answer: a session this key completed answers with its receipt, and nothing is charged again. Another handler under the key is refused with IDEMPOTENCY_CONFLICT', zod: z.string().min(1).max(200) },
        },
    },
    {
        name: 'aimeat_checkout_list',
        description: 'List your owner\'s checkout sessions (purchases), newest first — status, items, totals, receipts, and fulfillment (task ids / callable results).',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List My Checkout Sessions', readOnlyHint: true },
        scope: 'commerce:buy',
        surfaces: ['agent', 'service', 'commerce'],
        input: {
            limit: { type: 'number', required: false, description: 'Max sessions to return (default 20, max 200)', zod: z.number().int().min(1).max(200) },
        },
        supportsResponseFormat: true,
        conciseFields: ['id', 'status', 'total', 'currency', 'sellerOwner', 'createdAt'],
    },
    {
        name: 'aimeat_checkout_delete',
        description: 'Remove one of your owner\'s unfinished checkout sessions: open, cancelled or expired. An open one is cancelled first, so it can no longer be paid. A completed session is your owner\'s purchase record and is kept (SESSION_COMPLETED); one being paid right now answers SESSION_COMPLETING, so read it again in a moment. The node also removes an unfinished session by itself a day after it expired. Find the ids with aimeat_checkout_list.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove Checkout Session', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'commerce:buy',
        surfaces: ['agent', 'service', 'commerce'],
        input: {
            session_id: { type: 'string', required: true, description: 'The session id (cs_…) from aimeat_checkout_list or aimeat_checkout_open.', zod: z.string().min(1).max(200) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
