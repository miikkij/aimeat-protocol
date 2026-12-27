/**
 * @file src/tool-dispatch/tool-call-defs-commerce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The selling side of the shell / local-call dispatch: a seller's PSP credentials, the
 *   sellable app-tool manifest, offer pricing, and the buyer's checkout.
 *
 *   Extracted from tool-call-defs-apps.ts unchanged when that file passed the 800-line ceiling. A
 *   pure move: same definitions, same handlers, same comments, spread into CONNECT_CLI_TOOLS beside
 *   the table they came from. Commerce was never an app-catalog concern; it lived there because the
 *   original extraction from tool-call.ts cut by file size rather than by subject.
 * @structure commerceCliTools[] — the handler table, spread by tool-call.ts
 * @usage import { commerceCliTools } from './tool-call-defs-commerce.js';
 * @version-history
 *   2026-12-26 — idempotency_key on aimeat_checkout_open and aimeat_checkout_complete (security review portion U4).
 *   2026-12-26 — aimeat_offer_price_set writes the offers document back on the `record_version` its GET
 *     read (`expected_record_version`) and reads and patches again after a 409 VERSION_CONFLICT, up to
 *     OFFER_PATCH_ATTEMPTS times, as the node MCP tool does. It wrote back with no version, so a change
 *     stored between its read and its write was lost (F-2052f2dd7e; security review U7, decision 5).
 *   2026-12-25 — aimeat_offer_price_set refuses price_morsels and clear_morsels without asking the version.
 *   2026-12-25 — aimeat_checkout_open names expected_price and expected_currency (security review portion 56).
 *   2026-12-14 (round 2b) — aimeat_app_tools_get calls GET /v1/commerce/app-tools/:app_id, the node MCP
 *     tool's function: a bare owner name, owner@node, user:owner and "owner/app" all read that owner's
 *     manifest, as on MCP. It refused a bare name and answered "owner/app" with the caller's own.
 *   2026-12-14 (round 2) — aimeat_checkout_complete sends the handler as payment.handler, the field the
 *     route reads (a money session could not be completed here); aimeat_offer_price_set refuses a money
 *     amount without its currency (CURRENCY_REQUIRED) and rounds it to whole micro-units, as the node
 *     MCP tool does, instead of pricing it in EUR.
 *   2026-12-14 — aimeat_app_tools_publish calls PUT /v1/commerce/app-tools/:app_id, the node MCP tool's
 *     function. It wrote the record over POST /v1/memory: an invalid manifest was stored and answered
 *     ok, the version was always 1 and the pacing fields were not normalised. aimeat_app_tools_get reads
 *     your own manifest with owner_scope: an agent looked under its own identity and found nothing.
 *   2026-11-28 — aimeat_checkout_delete proxies DELETE /v1/commerce/checkout-sessions/:id (secaudit2026nov26).
 *   2026-11-21 — aimeat_app_tools_get takes `tool` and answers that one tool's entry, and drops a
 *     `user:` prefix from owner, as the node MCP tool does.
 *   2026-11-20 — aimeat_app_tools_get reads the manifest of an app named without `.html`
 *     (services/app-record/app-ref.ts order); aimeat_app_tools_publish already lands there through the shared
 *     memory write (services/app/tools-key.ts).
 *   2026-10-16 — aimeat_commerce_invoice_set proxies PUT /v1/commerce/payout/invoice.
 *   2026-10-16 — aimeat_commerce_psp_delete says the route is the owner's in person; GET /v1/commerce/payout,
 *     which psp_status calls, now admits an agent holding commerce:sell (QA audit D2-02).
 *   v1.3.0 — 2026-12-12 — aimeat_offer_price_set takes buyers_without_account and per_buyer_daily_limit
 *     (decision-verkkokoukku-her-tt-agentin-ja-agentti-voi-ostaa-ilman-aimea).
 *   v1.2.0 — 2026-10-11 — aimeat_offer_price_set writes the pacing amount (`toll_morsels`, `clear_toll`)
 *     and drops the deprecated `price` mirror the GET returns before writing back, so the pacing is not
 *     counted twice; price_morsels / clear_morsels are the 3.x names until 4.0.0. The checkout texts
 *     name the money total, the pacing and the pacing pack; the handler has no morsel default.
 *   v1.1.0 — 2026-09-16 — The three PSP tools call /v1/commerce/payout. Through the generic memory
 *     routes psp_set stored the Stripe key in plain text and psp_status returned it.
 *   v1.0.0 — 2026-08-25 — Extracted from tool-call-defs-apps.ts (max-file-lines)
 */
import type { JsonObject, ConnectCliToolDefinition } from './tool-call-helpers.js';
import { query, requiredString, optionalString, optionalNumber, optionalBoolean, requiredArray, optionalRecord } from './tool-call-helpers.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../config/pacing.js';
import { integerMicros, isSupportedMoneyCurrency } from '../commerce/money.js';

/**
 * How many times aimeat_offer_price_set reads and writes the offers document when the PUT answers 409
 * VERSION_CONFLICT: a conflict needs another write in the same moment every time. The node MCP tool's
 * number (mcp/commerce.ts OFFER_PATCH_ATTEMPTS); kept here because this table is loaded by the CLI,
 * which does not load the node's MCP modules.
 */
const OFFER_PATCH_ATTEMPTS = 3;

export const commerceCliTools: ConnectCliToolDefinition[] = [
    {
        // → PUT /v1/commerce/payout/stripe — the route stores the secret encrypted and merges it into
        // commerce.psp. A raw POST /v1/memory stored it in plain text and replaced the whole record.
        name: 'aimeat_commerce_psp_set',
        description: 'Store your owner\'s payment-provider credentials (commerce.psp) for selling in money currencies. The secret is stored server-side.',
        input: {
            provider: { type: 'string', required: true, description: 'PSP identifier, e.g. "stripe".' },
            secret_key: { type: 'string', required: true, description: 'The PSP secret credential.' },
            webhook_secret: { type: 'string', required: false, description: 'Stripe endpoint signing secret for this seller\'s webhook.' },
        },
        handler: ({ client }, input) => client.put('/v1/commerce/payout/stripe', {
            provider: requiredString(input, 'provider'),
            secret_key: requiredString(input, 'secret_key'),
            webhook_secret: optionalString(input, 'webhook_secret'),
        }),
    },
    {
        // → GET /v1/commerce/payout — which rails are configured, the key as a last-four hint only.
        name: 'aimeat_commerce_psp_status',
        description: 'Check whether your owner\'s payment-provider credentials are set. The key is shown as its last four characters.',
        input: {},
        handler: ({ client }) => client.get('/v1/commerce/payout'),
    },
    {
        // → PUT /v1/commerce/payout/invoice — the route checks commerce:sell and refuses a value that
        // is not a boolean (400 INVALID_INPUT), so a missing one is sent as missing.
        name: 'aimeat_commerce_invoice_set',
        description: 'Set whether your owner takes invoice payment for items delivered as soon as a checkout completes (off by default).',
        input: {
            accept_immediate: { type: 'boolean', required: true, description: 'true takes invoice payment for items delivered at once; false refuses it.' },
        },
        handler: ({ client }, input) => client.put('/v1/commerce/payout/invoice', {
            accept_immediate: optionalBoolean(input, 'accept_immediate'),
        }),
    },
    {
        // → DELETE /v1/commerce/payout/stripe — removes the card credentials and keeps the x402 address.
        // The route is the owner's in person (requireRole('owner')), so an agent's call is refused
        // there with ACCESS_DENIED, as the node MCP tool refuses it with SCREEN_ONLY (decision D5).
        name: 'aimeat_commerce_psp_delete',
        description: 'Delete your owner\'s stored PSP credentials (commerce.psp). The owner\'s own session only: an agent is refused and the owner removes the key on the Wallet page.',
        input: {},
        handler: ({ client }) => client.delete('/v1/commerce/payout/stripe'),
    },
    {
        // Publish the sellable tool manifest of an app. → PUT /v1/commerce/app-tools/:app_id, which runs
        // the node MCP tool's function (services/app-tools/publish.ts): the schema, the pacing fields,
        // the version and the owner's namespace are decided there.
        name: 'aimeat_app_tools_publish',
        description: 'Publish/replace the sellable TOOL MANIFEST of one of your apps (apps.{app_id}.tools). Replaces the whole manifest.',
        input: {
            app_id: { type: 'string', required: true, description: 'The app\'s published filename (manifest key is apps.{app_id}.tools).' },
            tools: { type: 'array', required: true, description: 'Full tool list: [{ name, description?, inputSchema?, action_id?, agent?, price?, priceMoney? }].' },
            odps: { type: 'object', description: 'ODPS product block published alongside the manifest.' },
            provenance: { type: 'object', description: 'How the manifest was produced.' },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = { tools: requiredArray(input, 'tools') };
            const odps = optionalRecord(input, 'odps');
            const provenance = optionalRecord(input, 'provenance');
            if (odps) body.odps = odps;
            if (provenance) body.provenance = provenance;
            return client.put(`/v1/commerce/app-tools/${encodeURIComponent(requiredString(input, 'app_id'))}`, body);
        },
    },
    {
        // → GET /v1/memory/apps.{app_id}.tools — read the manifest (own always; others only when public).
        name: 'aimeat_app_tools_get',
        description: 'Read an app\'s sellable tool manifest (apps.{app_id}.tools). Omit owner for your own; name another owner (bare name, owner@node or user:owner, or app_id "owner/app") to read their PUBLIC manifest. Pass tool to read that one tool\'s entry.',
        input: {
            app_id: { type: 'string', required: true, description: 'The app\'s name ("shop" or "shop.html"), or "owner/shop".' },
            owner: { type: 'string', description: 'The app\'s owner: a bare name, owner@node or user:owner. Default: the owner in app_id, else your own owner.' },
            tool: { type: 'string', description: 'One tool\'s name: the answer holds that tool alone.' },
        },
        // → GET /v1/commerce/app-tools/:app_id, the node MCP tool's function (services/app-tools/read.ts):
        // the owner forms, the public-only rule for another owner and the hidden-app rule are decided
        // there. This handler read the memory record itself: it refused a bare owner name, and answered
        // "owner/shop" with the caller's own manifest.
        handler: ({ client }, input) => client.get(`/v1/commerce/app-tools/${encodeURIComponent(requiredString(input, 'app_id'))}${query({
            owner: optionalString(input, 'owner'),
            tool: optionalString(input, 'tool'),
        })}`),
    },
    {
        // Set/clear one offer's price. No single-field route; the shell proxy reads the whole offers doc
        // (GET /v1/agents/:name/offers), patches the one offer, and writes it back (PUT — the same
        // whole-doc contract the server MCP uses), so agent-role authz is unchanged.
        name: 'aimeat_offer_price_set',
        description: 'Set the money price (micro-units; none means free), the pacing amount (toll_morsels: morsels per use, never a price) and the visibility of one offer on your agent.',
        input: {
            agent_name: { type: 'string', required: true, description: 'Bare name of your agent that publishes the offer.' },
            offer_id: { type: 'string', required: true, description: 'The offer id inside agents.{agent_name}.offers.' },
            toll_morsels: { type: 'number', description: 'The pacing amount: whole morsels per use, 0 to 100 (0 removes it).' },
            price_morsels: { type: 'number', description: 'The 3.x name, refused since 4.0.0; use toll_morsels.' },
            money_amount_micros: { type: 'number', description: 'Money price in integer 6-decimal micro-units.' },
            money_currency: { type: 'string', enum: ['EUR', 'USD'], description: 'Currency for money_amount_micros.' },
            clear_toll: { type: 'boolean', description: 'Remove the pacing amount.' },
            clear_morsels: { type: 'boolean', description: 'The 3.x name, refused since 4.0.0; use clear_toll.' },
            clear_money: { type: 'boolean', description: 'Remove the money price, which makes the offer free.' },
            visibility: { type: 'string', enum: ['private', 'unlisted', 'public'], description: 'Offer visibility.' },
            buyers_without_account: { type: 'boolean', description: 'Whether an agent with no account here may buy it over A2A (signed card, pays first). Default true.' },
            per_buyer_daily_limit: { type: 'number', description: 'Paid purchases one such buyer may make in 24 hours, 1 to 1000. Default 20.' },
        },
        handler: async ({ client }, input) => {
            const agentName = requiredString(input, 'agent_name');
            const offerId = requiredString(input, 'offer_id');
            const tollIn = optionalNumber(input, 'toll_morsels');
            const priceMorsels = optionalNumber(input, 'price_morsels');
            const clearToll = optionalBoolean(input, 'clear_toll');
            if (priceMorsels !== undefined || optionalBoolean(input, 'clear_morsels')) {
                return { ok: false as const, error: { code: 'MORSEL_PRICE_REMOVED', message: `price_morsels and clear_morsels were removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}; a morsel is pacing, not a price. Use toll_morsels or clear_toll.` } };
            }
            const path = `/v1/agents/${encodeURIComponent(agentName)}/offers`;
            // Read, change one offer, write the whole document back ON THE VERSION READ, as the node MCP
            // tool does (mcp/commerce.ts, OFFER_PATCH_ATTEMPTS). Another writer of the same owner (the
            // Offers page, a second agent) may store the document between the read and the write; the PUT
            // then answers 409 VERSION_CONFLICT and this edit is applied again on what they stored. It
            // wrote back with no version, and the change in between was lost (F-2052f2dd7e; security
            // review U7, decision 5). A node that answers no record_version gets the PUT of before.
            for (let attempt = 0; attempt < OFFER_PATCH_ATTEMPTS; attempt++) {
                const current = await client.get(path);
                if (current.ok === false) return current;
                const data = current.data as { offers?: Array<Record<string, unknown>>; record_version?: unknown } | undefined;
                // The GET answers each offer with its pacing amount in tollMorsels. A 3.x node also answers the
                // old `price`, a mirror of the same number, so every offer goes back without it.
                const offers = (Array.isArray(data?.offers) ? data!.offers : []).map((o) => {
                    const rest: Record<string, unknown> = { ...o };
                    delete rest.price;
                    return rest;
                });
                const offer = offers.find(o => o.id === offerId);
                if (!offer) return { ok: false as const, error: { code: 'OFFER_NOT_FOUND', message: `No offer "${offerId}" on agent "${agentName}"` } };
                if (tollIn !== undefined) {
                    const toll = Math.min(Math.max(0, tollIn), 100);
                    if (toll > 0) offer.tollMorsels = toll; else delete offer.tollMorsels;
                }
                if (clearToll) delete offer.tollMorsels;
                const moneyMicros = optionalNumber(input, 'money_amount_micros');
                if (moneyMicros !== undefined) {
                    // As the node MCP tool: a money amount names its currency, and is a whole number of micro-units.
                    // This handler priced it in EUR when the currency was left out.
                    const currency = optionalString(input, 'money_currency');
                    if (!currency || !isSupportedMoneyCurrency(currency)) {
                        return { ok: false as const, error: { code: 'CURRENCY_REQUIRED', message: 'money_amount_micros needs money_currency (EUR or USD)' } };
                    }
                    offer.priceMoney = { amount: integerMicros(moneyMicros), currency };
                }
                if (optionalBoolean(input, 'clear_money')) offer.priceMoney = null;
                const visibility = optionalString(input, 'visibility'); if (visibility) offer.visibility = visibility;
                const strangers = optionalBoolean(input, 'buyers_without_account');
                if (input.buyers_without_account !== undefined) offer.buyersWithoutAccount = strangers;
                const perDay = optionalNumber(input, 'per_buyer_daily_limit');
                if (perDay !== undefined) offer.perBuyerDailyLimit = Math.trunc(perDay);
                const version = data?.record_version;
                const versioned = typeof version === 'number' && Number.isInteger(version) && version >= 0;
                const answer = await client.put(path, versioned ? { offers, expected_record_version: version } : { offers });
                if (answer.ok !== false || !versioned || answer.error?.code !== 'VERSION_CONFLICT') return answer;
            }
            return { ok: false as const, error: { code: 'VERSION_CONFLICT', message: 'The offers document kept changing; read it again and retry.' } };
        },
    },
    {
        // → POST /v1/commerce/checkout-sessions — open a buyer checkout session.
        name: 'aimeat_checkout_open',
        description: 'Open a checkout session as a buyer. Items reference agent offers, app-tools or the operator\'s pacing pack; the session quotes a money total (0 = free) and its pacing in morsels.',
        input: {
            items: { type: 'array', required: true, description: '[{ kind?, agent?, offer_id?, app?, tool?, input?, quantity?, expected_price?, expected_currency? }]; kind is offer, app-tool, ext-call, package or pacing-pack. expected_price is the price of one unit you read, in micro-units: another price now answers PRICE_CHANGED and nothing opens.' },
            note: { type: 'string', description: 'Buyer note delivered with the order.' },
            currency: { type: 'string', description: 'A money code (EUR/USD). Omit it to use the first currency every item is priced in; "morsel" is the 3.x value, read as omitted.' },
            idempotency_key: { type: 'string', description: 'Your own name for this purchase, 1 to 200 characters. The same call with the same key answers the checkout it opened; another content under it is refused with IDEMPOTENCY_CONFLICT.' },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = { items: requiredArray(input, 'items') };
            const note = optionalString(input, 'note'); if (note) body.note = note;
            const currency = optionalString(input, 'currency'); if (currency) body.currency = currency;
            const key = optionalString(input, 'idempotency_key'); if (key) body.idempotency_key = key;
            return client.post('/v1/commerce/checkout-sessions', body);
        },
    },
    {
        // → POST /v1/commerce/checkout-sessions/:id/complete — pay + fulfill an open session.
        name: 'aimeat_checkout_complete',
        description: 'Pay + fulfill an open checkout session: the money total through the named handler, and the pacing from your owner\'s morsel balance. On INSUFFICIENT_MORSELS, request the daily allowance (POST /v1/wallet/request) or buy the pacing pack, then complete again.',
        input: {
            session_id: { type: 'string', required: true, description: 'The open session id from aimeat_checkout_open.' },
            handler: { type: 'string', description: 'Payment handler id for a session with a money total; omit it for a free session.' },
            idempotency_key: { type: 'string', description: 'Your own name for this payment, 1 to 200 characters. The same call with the same key answers the completed session with its receipt, and nothing is charged again.' },
        },
        handler: ({ client }, input) => {
            // The route reads the handler from `payment` (CompleteSchema in routes/commerce.ts). Sent at the
            // top level it was never read, so no session with a money total could be completed here.
            const body: JsonObject = {};
            const handler = optionalString(input, 'handler'); if (handler) body.payment = { handler };
            const key = optionalString(input, 'idempotency_key'); if (key) body.idempotency_key = key;
            return client.post(`/v1/commerce/checkout-sessions/${encodeURIComponent(requiredString(input, 'session_id'))}/complete`, body);
        },
    },
    {
        // → GET /v1/commerce/checkout-sessions — list the owner's checkout sessions, newest first.
        name: 'aimeat_checkout_list',
        description: 'List your owner\'s checkout sessions (purchases), newest first.',
        input: { limit: { type: 'number', description: 'Max sessions to return (default 20, max 200).' } },
        handler: ({ client }, input) => client.get(`/v1/commerce/checkout-sessions${query({ limit: optionalNumber(input, 'limit') })}`),
    },
    {
        // → DELETE /v1/commerce/checkout-sessions/:id — the route refuses a completed or completing session (409).
        name: 'aimeat_checkout_delete',
        description: 'Remove one of your owner\'s unfinished checkout sessions (open, cancelled or expired). A completed session is kept as the purchase record.',
        input: { session_id: { type: 'string', required: true, description: 'The session id from aimeat_checkout_list or aimeat_checkout_open.' } },
        handler: ({ client }, input) => client.delete(`/v1/commerce/checkout-sessions/${encodeURIComponent(requiredString(input, 'session_id'))}`),
    },
];
