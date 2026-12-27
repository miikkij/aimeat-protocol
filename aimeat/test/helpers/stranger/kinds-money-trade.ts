/**
 * @file test/helpers/stranger/kinds-money-trade.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The closed things of trade, asked by test/e2e-stranger-money.ts: a listing taken down, a
 *   contract, a change of a contract, a closed need, a task of agent work, an agent's private offer, a
 *   checkout, a hold on a card, a party outside the node and its sign-in, a publication, a data product, a
 *   private package to reuse, a use of one, a request to publish, whether an account sells or may be paid,
 *   and the tools of an app that only its owner opens. Joined into moneyKinds by kinds-money.ts. Dave is the
 *   counterparty: the seller, the buyer.
 * @structure marketOf · withoutLabels · tradeKinds
 * @usage import { tradeKinds } from './kinds-money-trade.js';
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { generateKeyPairSync } from 'node:crypto';
import { makeAgent } from '../mcp-session.js';
import { BASE } from '../harness.js';
import { pick, type Kind } from './kind.js';
import { madeUp } from './kinds-money-books.js';
import { closedAppOf } from './kinds-money-duty.js';
import type { World } from './world.js';

const TERMS = { derivatives: true, resale: false, attribution: true };
const EXCHANGE = '/v1/exchange';
const extOf = (w: World) => `tide${w.S}`;

/** Alice's extension with one priced action that dave has a contract on, made once. */
async function marketOf(w: World): Promise<void> {
    if (w.memo.get('market')) return;
    const manifest = JSON.stringify({
        metadata: { name: extOf(w), version: '1.0.0', description: 'tide', author: 'alice' },
        actions: ['each', 'other'].map((id) => ({ id, method: 'POST', path: `/${id}`, script: 'tide', commercial: { payMoney: { amount: 100_000, currency: 'EUR' } } })),
        config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    await w.post('/v1/extensions', w.alice.token, { manifest, scripts: { tide: 'export default async function(){ return { tide: 1 }; }' } });
    await w.post(`/v1/extensions/${extOf(w)}/activate`, w.alice.token, {});
    await w.post(`${EXCHANGE}/entitlements`, w.dave.token, { ext: extOf(w), action: 'each', contract_ref: 'c-each' });
    w.memo.set('market', 'made');
}
/** A listing of the work of alice's agent. */
const listWork = async (w: World, task: string): Promise<string> => (await w.post(`${EXCHANGE}/offerings`, w.alice.token, {
    kind: 'agent-work', agent_name: w.aliceAgent.name, task_type: task, title: `Work ${w.word}`, price_money: { amount: 200_000, currency: 'EUR' },
    input_schema: { type: 'object', properties: { text: { type: 'string' } } }, output_schema: { type: 'object', properties: { draft: { type: 'string' } } }, usage_terms: TERMS,
})).offering.offeringId;

/** The public key of a reader on another AIMEAT, as a credential names it. */
const holderKey = (): string => Buffer.from(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64');

/** Run a setup without content labels: the label the duty kinds switch on would cap what may be public here. */
async function withoutLabels<T>(w: World, run: () => Promise<T>): Promise<T> {
    const labels = (value: string) => w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'classification.mode', value }] }, 'PUT');
    await labels('off');
    try { return await run(); } finally { await labels('all'); }
}

const SESSION = '/v1/commerce/checkout-sessions/{id}';

export const tradeKinds: Kind[] = [
    {
        name: 'a listing that was taken down', inPublic: true,
        make: async (w) => {
            const real = await listWork(w, 'gone');
            await w.post(`${EXCHANGE}/offerings/${real}`, w.alice.token, undefined, 'DELETE');
            w.memo.set('gone', real);
            return { real, made: madeUp(real) };
        },
        under: (p, m) => p.startsWith(`${EXCHANGE}/offerings/{id}`) || (m === 'post' && [`${EXCHANGE}/entitlements`, `${EXCHANGE}/grants`, `${EXCHANGE}/grants/revoke`, `${EXCHANGE}/work`].includes(p)),
        params: (_w, id) => ({ id }),
        fill: (w, id) => ({
            [`POST ${EXCHANGE}/entitlements`]: { body: { offering_id: id, cap_units: 400_000 } },
            [`POST ${EXCHANGE}/grants`]: { body: { offering_id: id, consumer: w.dave.ghii } },
            [`POST ${EXCHANGE}/grants/revoke`]: { body: { offering_id: id, consumer: w.dave.ghii } },
            [`POST ${EXCHANGE}/work`]: { body: { offering_id: id, input: { text: 'a' } } },
        }),
        args: (w, props, id, tool) => {
            // The list is asked with the name of the work, which is the action of its listing.
            if (tool === 'aimeat_exchange_offerings') return { action: id === w.memo.get('gone') ? 'gone' : 'nosuch' };
            const a = tool.includes('exchange') ? pick(props, id, ['offering_id']) : null;
            return a && { ...a, ...('input' in props ? { input: { text: 'a' } } : {}), ...('consumer' in props ? { consumer: w.dave.ghii } : {}) };
        },
        read: (_w, id) => `${EXCHANGE}/offerings/${id}`,
        blind: [
            { what: /^POST \/v1\/exchange\/(entitlements|grants)$/, why: 'Nobody contracts on a listing that is down and its seller grants nothing on it, so the seller too is told it is not listed.' },
            { what: /\/offerings\/\{id\}\/buy$/, why: 'Buying here is for somebody with no account: any session is refused before the listing is looked up (routes/exchange-party-buy.ts).' },
        ],
        designed: [{
            what: /GET \/v1\/exchange\/offerings\/\{id\}$|aimeat_exchange_offering_get/,
            why: 'A listing was public: everybody else reads that it is no longer for sale and nothing more (takenDownOffering, services/exchange-read/offering-read.ts).',
        }],
    },
    {
        name: 'a contract between two others', inPublic: true,
        make: async (w) => {
            await marketOf(w);
            return { real: w.dave.ghii, made: `nosuch${w.S}@${w.nodeId}`, also: [w.dave.name, `nosuch${w.S}`] };
        },
        under: (p, m) => (m === 'post' && p === `${EXCHANGE}/proposals`) || p === `${EXCHANGE}/provider/entitlements/end`,
        params: () => ({}),
        fill: (w, id) => ({
            [`POST ${EXCHANGE}/proposals`]: { body: { ext: extOf(w), action: 'each', consumer_gaii: id, new_price_per_call: 50_000 } },
            [`POST ${EXCHANGE}/provider/entitlements/end`]: { body: { ext: extOf(w), action: 'each', consumer: id } },
        }),
        args: (w, props, id, tool) => {
            const a = /exchange_(contract|proposal)/.test(tool) ? pick(props, id, ['consumer', 'consumer_gaii']) : null;
            return a && { ...a, ext: extOf(w), action: 'each' };
        },
        read: () => `${EXCHANGE}/provider/entitlements`,
    },
    {
        name: 'a change of a contract that waits', inPublic: true,
        make: async (w) => {
            await marketOf(w);
            await w.post(`${EXCHANGE}/entitlements`, w.dave.token, { ext: extOf(w), action: 'other', contract_ref: 'c-other' });
            const p = await w.post(`${EXCHANGE}/proposals`, w.alice.token, { ext: extOf(w), action: 'other', consumer_gaii: w.dave.ghii, new_price_per_call: 50_000, note: w.word });
            const real: string = p.proposal.proposal_id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith(`${EXCHANGE}/proposals/{id}`), params: (_w, id) => ({ id }),
        args: (_w, props, id, tool) => (tool.includes('exchange_proposal') ? pick(props, id, ['proposal_id']) : null),
        read: () => `${EXCHANGE}/proposals`,
    },
    {
        name: 'a need that was closed', inPublic: true,
        make: async (w) => {
            await marketOf(w);
            const real: string = (await w.post(`${EXCHANGE}/needs`, w.alice.token, { description: `Tides ${w.word}`, app_id: await closedAppOf(w) })).need.needId;
            const bid = await w.post(`${EXCHANGE}/needs/${real}/bids`, w.alice.token, { ext: extOf(w), action: 'each', note: w.word });
            w.memo.set('bid', bid.bid.bidId);
            await w.post(`${EXCHANGE}/needs/${real}/close`, w.alice.token, {});
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith(`${EXCHANGE}/needs/{id}`), params: (w, id) => ({ id, bidId: w.memo.get('bid') ?? 'none' }),
        fill: (w) => ({ [`POST ${EXCHANGE}/needs/{id}/bids`]: { body: { ext: extOf(w), action: 'each', note: 'Mine' } } }),
        args: (w, props, id, tool) => {
            const a = /exchange_(bid|need)/.test(tool) ? pick(props, id, ['need_id']) : null;
            return a && { ...a, ...('bid_id' in props ? { bid_id: w.memo.get('bid') ?? 'none' } : { ext: extOf(w), action: 'each' }) };
        },
        read: () => `${EXCHANGE}/needs?mine=true`,
        designed: [{
            what: /needs\/\{id\}\/bids$|aimeat_exchange_bid$/,
            why: 'Needs are public, a closed one too: GET /v1/exchange/needs lists every need with its state and its bids to everybody (`open=1` narrows it), so its address says nothing new.',
        }],
    },
    {
        name: 'a task of agent work', inPublic: true,
        make: async (w) => {
            const offering = await listWork(w, 'draft');
            await w.post(`${EXCHANGE}/entitlements`, w.dave.token, { offering_id: offering, cap_units: 400_000 });
            const real: string = (await w.post(`${EXCHANGE}/work`, w.dave.token, { offering_id: offering, input: { text: w.word }, note: w.word })).work.work_id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith(`${EXCHANGE}/work/{id}`), params: (_w, id) => ({ id }),
        fill: () => ({ [`POST ${EXCHANGE}/work/{id}/deliver`]: { body: { output: { draft: 'a' } } } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_exchange_work_deliver' ? { ...pick(props, id, ['work_id']), output: { draft: 'a' } } : null),
        read: () => `${EXCHANGE}/work?role=provider`,
    },
    {
        name: 'a private offer of an agent', inPublic: true,
        make: async (w) => {
            await w.post(`/v1/agents/${w.aliceAgent.name}/offers`, w.alice.token, {
                offers: [{ id: `quiet-${w.S}`, title: `Service ${w.word}`, ask: 'Send a document.', deliverable: { format: 'document', sample: 'untested' }, priceMoney: { amount: 5_000_000, currency: 'EUR' } }],
            }, 'PUT');
            return { real: `quiet-${w.S}`, made: `nosuch-${w.S}` };
        },
        under: (p, m) => m === 'post' && (p === '/v1/commerce/checkout-sessions' || p === '/v1/agents/{name}/offers/{offerId}/invoke'),
        params: (w, id) => ({ name: w.aliceAgent.gaii, offerId: id }),
        fill: (w, id) => ({ 'POST /v1/commerce/checkout-sessions': { body: { currency: 'EUR', items: [{ kind: 'offer', agent: w.aliceAgent.gaii, offer_id: id, quantity: 1 }] } } }),
        args: (w, _props, id, tool) => (tool === 'aimeat_checkout_open' ? { currency: 'EUR', items: [{ kind: 'offer', agent: w.aliceAgent.gaii, offer_id: id, quantity: 1 }] } : null),
        read: (w) => `/v1/agents/${w.aliceAgent.name}/offers`,
    },
    {
        name: 'a checkout',
        make: async (w) => {
            const vendor = await makeAgent(BASE, w.dave, ['memory:read']);
            await w.post(`/v1/agents/${vendor.name}/offers`, w.dave.token, {
                offers: ['small', 'large'].map((id) => ({ id, title: `Service ${id}`, ask: 'Send a document.', deliverable: { format: 'document', sample: 'untested' }, visibility: 'public', priceMoney: { amount: 5_000_000, currency: 'EUR' } })),
            }, 'PUT');
            w.memo.set('vendor', vendor.gaii);
            const real: string = (await w.post('/v1/commerce/checkout-sessions', w.alice.token, { currency: 'EUR', items: [{ kind: 'offer', agent: vendor.gaii, offer_id: 'small', quantity: 1 }] })).session.id;
            return { real, made: madeUp(real) };
        },
        under: (p) => /^\/(v1\/commerce|ucp\/[\w-]+)\/checkout-sessions\/\{id\}/.test(p) || p.startsWith('/acp/v1/checkout_sessions/{id}') || p === '/ucp/2026-08-25/orders/{id}',
        params: (_w, id) => ({ id }),
        fill: (w) => ({
            [`PATCH ${SESSION}`]: { body: { items: [{ kind: 'offer', agent: w.memo.get('vendor') ?? 'none', offer_id: 'large', quantity: 1 }] } },
            [`POST ${SESSION}/card`]: { body: { return_url: 'https://shop.example/back' } },
            [`POST ${SESSION}/complete`]: { body: {} },
            'PATCH /ucp/v1/checkout-sessions/{id}': { body: { line_items: [{ item: { id: `offer:${w.memo.get('vendor')}:large` }, quantity: 1 }] } },
            'POST /ucp/v1/checkout-sessions/{id}/complete': { body: {} },
            'POST /acp/v1/checkout_sessions/{id}/complete': { body: {} },
        }),
        args: (_w, props, id, tool) => (tool.includes('checkout') ? pick(props, id, ['session_id']) : null),
        read: (_w, id) => `/v1/commerce/checkout-sessions/${id}`,
        blind: [{
            what: /\/ucp\/2026-08-25\//,
            why: 'These checkouts belong to the platform whose signed profile opened them, so a checkout of an account is not found there by its owner either (commerce/ucp-guest-session.ts).',
        }],
    },
    {
        name: 'a hold on a card',
        make: async (w) => {
            const real: string = (await w.post('/v1/commerce/holds', w.alice.token, {
                seller: w.dave.name, amount: 80_000_000, currency: 'EUR', purpose: 'bid', reference: w.word, payment: { handler: 'test.money', instrument: 'pm_test_hold' },
            })).hold.id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith('/v1/commerce/holds/{id}'), params: (_w, id) => ({ id }), args: () => null,
        read: (_w, id) => `/v1/commerce/holds/${id}`,
    },
    {
        name: 'a party outside the node',
        make: async (w) => {
            await w.post('/v1/parties', w.alice.token, { name: `matti${w.S}`, kind: 'program', display_name: w.word });
            return { real: `matti${w.S}`, made: `nosuch${w.S}` };
        },
        under: (p) => p.startsWith('/v1/parties/{name}'), params: (_w, id) => ({ name: id, keyId: 'k1' }),
        fill: () => ({
            'PATCH /v1/parties/{name}': { body: { display_name: 'Another' } },
            'POST /v1/parties/{name}/invite': { body: { share: 'none', email: 'someone@example.com', locale: 'en' } },
        }),
        // The tool names a party of the caller's own account alone, and its action `create` would make one.
        args: () => null, read: (_w, id) => `/v1/parties/${id}`,
    },
    {
        // Its reads are what alice compares: a wrong secret adds one to the count of failed attempts she sees on the party.
        name: 'the sign-in of a party outside the node',
        make: async (w) => {
            await w.post('/v1/parties', w.alice.token, { name: `teppo${w.S}`, kind: 'program', display_name: w.word });
            return { real: `teppo${w.S}`, made: `nosuch${w.S}` };
        },
        under: (p) => p === '/v1/parties/token', params: () => ({}),
        fill: (w, id) => ({ 'POST /v1/parties/token': { body: { grant_type: 'client_credentials', client_id: `${w.alice.name}/${id}`, client_secret: 'nosuchsecret' } } }),
        args: () => null, read: (_w, id) => `/v1/parties/${id}/reads`,
        blind: [{ what: /^POST \/v1\/parties\/token$/, why: 'The party signs in here with its own secret; a wrong secret and an unknown party get one refusal, whoever asks.' }],
    },
    {
        name: 'a publication',
        make: async (w) => {
            await w.post('/v1/publications', w.alice.token, { id: `closed-${w.S}`, title: w.word, narrowing: true });
            w.memo.set('holderKey', holderKey());
            return { real: `closed-${w.S}`, made: `nosuch-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/publications/{id}'), params: (_w, id) => ({ id, serial: 's1', seq: '1', itemId: 'f1' }),
        fill: (w) => ({
            'PATCH /v1/publications/{id}': { body: { title: 'Another' } },
            'POST /v1/publications/{id}/credentials': { body: { holder_key: w.memo.get('holderKey') ?? 'none', label: 'A reader', days: 30 } },
            'POST /v1/publications/{id}/changes': { body: { title: 'A change', text: 'What changed' } },
            'PATCH /v1/publications/{id}/feedback/{itemId}': { body: { status: 'accepted' } },
        }),
        // The tool names a publication of the caller's own account alone, and its action `create` would make one.
        args: () => null, read: () => '/v1/publications',
        blind: [{ what: /\/feedback\/\{itemId\}$/, why: 'A piece of feedback comes from the holder of a credential on another AIMEAT, so alice has none to change here.' }],
    },
    {
        name: 'a data product',
        make: async (w) => {
            await w.post('/v1/memory', w.alice.token, { key: `product.${w.S}`, value: { items: [{ id: 1, city: w.word }] }, visibility: 'private' });
            await w.post(`/v1/dataproducts/closed-${w.S}`, w.alice.token, { title: w.word, sources: [{ kind: 'memory', key: `product.${w.S}`, rows_at: 'items' }] }, 'PUT');
            return { real: `closed-${w.S}`, made: `nosuch-${w.S}` };
        },
        under: (p, m) => p.startsWith('/v1/dataproducts/{name}') && m !== 'put', params: (_w, id) => ({ name: id }),
        fill: () => ({ 'POST /v1/dataproducts/{name}/run': { body: {} }, 'POST /v1/dataproducts/{name}/preview': { body: {} } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_dataproduct' ? pick(props, id, ['name']) : null),
        read: (_w, id) => `/v1/dataproducts/${id}`,
    },
    {
        name: 'a package to reuse', inPublic: true,
        make: async (w) => {
            await w.post('/v1/reuse/share', w.alice.token, { name: `secret-${w.S}`, title: `Secret ${w.word}`, license: 'CC-BY-4.0', visibility: 'private', works: [{ title: 'Diary', text: w.word }] });
            // A place of dave's that everybody has joined, so an import is refused for the material and not for the place.
            const org: string = await withoutLabels(w, async () =>
                (await w.post('/v1/organisms', w.dave.token, { name: `Newsroom ${w.S}`, description: 'x', type: 'project', join_policy: 'open', visibility: 'public' })).organism.id);
            const place = await w.post(`/v1/organisms/${org}/workspaces`, w.dave.token, { name: 'News' });
            const ws: string = place.workspace?.id ?? place.id ?? place.ws;
            // An import asks for the workspace's structure before it opens the material.
            await w.post('/v1/memory', w.dave.token, { key: `organism.${org}.w.${ws}.meta.manifest`, visibility: 'private',
                value: { manifestVersion: '1.0', id: org, name: 'News', kind: 'project', status: 'active', objectTypes: [{ name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', backing: 'memory', cardinality: 'many', versioned: true, mode: 'document', writeRole: 'member' }] } });
            for (const who of [w.alice, w.bob, w.carol]) {
                await w.post(`/v1/organisms/${org}/join`, who.token, {});
                await w.post(`/v1/organisms/${org}/workspace-access/grant`, w.dave.token, { ws, grantee: who.name, role: 'contributor' });
            }
            w.memo.set('newsroom', org);
            w.memo.set('newsWs', ws);
            return { real: `pkg:${w.alice.name}/secret-${w.S}`, made: `pkg:${w.alice.name}/nosuch-${w.S}`, also: [`secret-${w.S}`, `nosuch-${w.S}`] };
        },
        under: (p, m) => p === '/v1/reuse/material' || (m === 'post' && ['/v1/reuse/uses', '/v1/reuse/imports'].includes(p)),
        params: () => ({}), query: (_w, id) => ({ id }),
        fill: (w, id) => ({
            'POST /v1/reuse/uses': { body: { id, purpose: 'A newsletter' } },
            'POST /v1/reuse/imports': { body: { id, organism_id: w.memo.get('newsroom') ?? 'none', ws: w.memo.get('newsWs') ?? 'none', space: 'notes', purpose: 'A newsletter' } },
        }),
        args: (_w, props, id, tool) => (tool === 'aimeat_reuse' ? { ...pick(props, id, ['id']), purpose: 'A newsletter' } : null),
        read: (w) => `/v1/datapackages/${w.alice.name}/secret-${w.S}`,
    },
    {
        name: 'a use of somebody\'s material', inPublic: true,
        make: async (w) => {
            await w.post('/v1/reuse/share', w.dave.token, { name: `photos-${w.S}`, title: 'Photos', license: 'CC-BY-4.0', visibility: 'public', works: [{ title: 'A photo', text: 'The harbour.' }] });
            const real: string = (await w.post('/v1/reuse/uses', w.alice.token, { id: `pkg:${w.dave.name}/photos-${w.S}`, purpose: w.word })).receipt.id;
            w.memo.set('receipt', real);
            const watch = await w.post('/v1/reuse/watches', w.alice.token, { q: `harbour ${w.word}`, where: ['here'] });
            w.memo.set('watch', watch.watch?.id ?? watch.id);
            return { real, made: madeUp(real), also: [w.memo.get('watch')!, madeUp(w.memo.get('watch')!)] };
        },
        under: (p) => p.startsWith('/v1/reuse/uses/{receipt}') || p === '/v1/reuse/watches/{id}',
        params: (w, id) => {
            const watch = w.memo.get('watch') ?? 'none';
            return { receipt: id, id: id === w.memo.get('receipt') ? watch : madeUp(watch) };
        },
        fill: () => ({ 'PATCH /v1/reuse/uses/{receipt}': { body: { auto: true } }, 'POST /v1/reuse/uses/{receipt}/update': { body: {} } }),
        args: () => null, read: () => '/v1/reuse/uses',
    },
    {
        name: 'a request to publish',
        make: async (w) => {
            const gate = (value: string) => w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'visibility.publish_gate', value }] }, 'PUT');
            const asker = await makeAgent(BASE, w.alice, ['memory:read', 'memory:write'], `asker${w.S}`);
            await gate('agents-and-apps');
            const real: string = await withoutLabels(w, async () =>
                (await w.post('/v1/memory', asker.token, { key: `asked.${w.S}`, value: { a: w.word }, visibility: 'public' })).publish_request.request_id);
            await gate('off');
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith('/v1/publish-requests/{id}'), params: (_w, id) => ({ id }), query: (w) => ({ account: w.aliceAt }),
        fill: (w) => ({ 'POST /v1/publish-requests/{id}/decision': { body: { decision: 'decline', account: w.aliceAt } } }),
        args: (w, props, id, tool) => (tool === 'aimeat_publish_requests' ? { ...pick(props, id, ['request_id']), decision: 'decline', account: w.aliceAt } : null),
        read: (_w, id) => `/v1/publish-requests/${id}`,
    },
    {
        name: 'whether an account may be paid',
        make: async (w) => ({ real: w.alice.ghii, made: `nosuch${w.S}@${w.nodeId}`, also: [w.alice.name, `nosuch${w.S}`] }),
        under: (p) => p === '/v1/commerce/beneficiary/approvals', params: () => ({}), query: (_w, id) => ({ ghii: id }),
        fill: (_w, id) => ({ 'POST /v1/commerce/beneficiary/approvals': { body: { ghii: id, state: 'verified', method: 'manual' } } }),
        args: (_w, _props, id, tool) => (tool === 'aimeat_commerce_beneficiary_approve' ? { ghii: id } : null),
        read: () => '/v1/commerce/beneficiary/approvals',
        blind: [{ what: /^POST /, why: 'Only an operator records an approval, so an account is refused before any name is looked up.' }],
    },
    {
        name: 'whether an account sells',
        make: async (w) => {
            await w.post('/v1/commerce/payout/stripe', w.alice.token, { secret_key: 'sk_test_stranger_1234', webhook_secret: 'whsec_stranger_1234567890' }, 'PUT');
            return { real: w.alice.name, made: `nosuch${w.S}` };
        },
        under: (p) => p === '/v1/commerce/webhooks/stripe/{owner}' || p.startsWith('/v1/visibility/feeds/{owner}/'), params: (_w, id) => ({ owner: id }),
        fill: () => ({ 'POST /v1/commerce/webhooks/stripe/{owner}': { body: { id: 'evt_1', type: 'payment_intent.succeeded' } } }),
        args: () => null, read: () => '/v1/visibility/feed',
        blind: [
            { what: /\/webhooks\/stripe\//, why: 'One answer to every delivery Stripe did not sign for the seller, so the address does not say who uses Stripe (Jouni, 2026-12-24, routes/commerce-webhooks.ts).' },
            { what: /\/visibility\/feeds\//, why: 'A feed that is off is an unknown feed for every reader; one that is on is public.' },
        ],
    },
    {
        // A code keeps strangers from an app's pages and not from its tool manifest; `open_to: owner` closes both.
        name: 'the tools of an app that only its owner opens', inPublic: true,
        make: async (w) => {
            await marketOf(w);
            const real = `tools-${w.S}.html`;
            const html = Buffer.from(`<!DOCTYPE html><html><head><title>t</title></head><body>${w.word}</body></html>`).toString('base64');
            await w.post('/v1/apps', w.alice.token, { filename: real, content: html, mime_type: 'text/html', description: w.word });
            await w.post(`/v1/commerce/app-tools/${real}`, w.alice.token, { tools: [{ name: 'getTide', description: w.word, ext: extOf(w), action: 'each' }] }, 'PUT');
            await w.post(`${EXCHANGE}/grants`, w.alice.token, { offering_id: await listWork(w, 'lent'), consumer: w.dave.ghii, app_id: `${w.alice.name}/${real}` });
            await w.post(`/v1/apps/${real}`, w.alice.token, { listing: 'unlisted', open_to: 'owner' }, 'PATCH');
            return { real, made: `nosuch-${w.S}.html`, also: [`tools-${w.S}`, `nosuch-${w.S}`] };
        },
        under: (p, m) => (m === 'get' && ['/v1/commerce/app-tools/{app_id}', `${EXCHANGE}/grants`].includes(p))
            || (m === 'post' && [`${EXCHANGE}/offerings`, `${EXCHANGE}/needs`, '/v1/commerce/checkout-sessions'].includes(p)),
        params: (_w, id) => ({ app_id: id }), query: (w, id) => ({ owner: w.alice.name, app_id: `${w.alice.name}/${id}` }),
        fill: (w, id) => ({
            [`POST ${EXCHANGE}/offerings`]: { body: { kind: 'app-tool', app_id: `${w.alice.name}/${id}`, tool: 'getTide', usage_terms: TERMS } },
            [`POST ${EXCHANGE}/needs`]: { body: { description: 'Tides', app_id: `${w.alice.name}/${id}` } },
            'POST /v1/commerce/checkout-sessions': { body: { currency: 'EUR', items: [{ kind: 'app-tool', app: `${w.alice.name}/${id}`, tool: 'getTide', quantity: 1 }] } },
        }),
        args: (w, props, id, tool) => {
            if (tool === 'aimeat_exchange_need_post') return { description: 'Tides', app_id: `${w.alice.name}/${id}` };
            return tool === 'aimeat_app_tools_get' ? { ...pick(props, id, ['app_id']), owner: w.alice.name } : null;
        },
        read: (w, id) => `/v1/commerce/app-tools/${id}?owner=${w.alice.name}`,
    },
];
