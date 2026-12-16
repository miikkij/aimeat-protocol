/**
 * @file test/e2e-paywall-locked-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two money products on one extension action, told apart by a field each tool fixes
 *   (its manifest's lockedInput). A direct call to the action (POST /v1/ext/:name/:action) settles
 *   the contract the caller holds, and now runs with that product's fixed input: until 2026-12-16 it
 *   ran the caller's own input, so a contract on the cheap tool bought the dear tool's answer
 *   (appdev pitfall paid-action-needs-its-own-price, reproduced on a sandbox). A caller who holds
 *   both gets the one their input asks for, at its price; a caller with no contract is refused and
 *   charged nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-paywall-locked-input
 * @version-history
 *   v1.1.0 -- 2026-12-16 -- A buyer's delete of the provider's extension is refused 403, and the contract still runs.
 *   v1.0.0 -- 2026-12-16 -- Initial (pitfall review 2026-12-16, group A item 2; services/extension-access/paywall.ts 3.5).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';

const TAG = Date.now().toString(36).slice(-6);
const EXT = `tier${TAG}`;
const APP = `tierapp-${TAG}.html`;
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });
const echoOf = (r: { body: any }): any => r.body?.data?.result?.echo ?? r.body?.data?.echo;

console.log('\nA direct extension call settled on an app-tool contract runs with that product\'s fixed input');

let provider: RegisteredOwner;

await test('setup: the provider installs an echo action and sells it as two money tiers that fix q', async () => {
    await registerOwner(BASE, `tierop${TAG}`);   // a fresh database makes its first owner the operator
    provider = await registerOwner(BASE, `tierprov${TAG}`);
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'locked input e2e', author: 'e2e' },
        actions: [{ id: 'echo', method: 'POST', path: '/echo', script: 'echo' }],
        config: { public_access: { default: true } },
        limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    const scripts = { echo: 'export default async function(ctx, input){ return { echo: input, caller: ctx.caller.owner }; }' };
    const inst = await json('/v1/extensions', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ manifest, scripts }) });
    assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(provider.token) });
    assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);

    const base = {
        action_id: `ext:${EXT}:echo`, exchange: true,
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        outputSchema: { type: 'object', properties: { echo: {}, caller: { type: 'string' } } },
        usageTerms: { derivatives: true, resale: false, attribution: true, note: 'locked input e2e' },
    };
    const tools = [
        { ...base, name: 'basic', description: 'Basic tier', priceMoney: { amount: 10000, currency: 'EUR' }, lockedInput: { q: 'basic' } },
        { ...base, name: 'premium', description: 'Premium tier', priceMoney: { amount: 500000, currency: 'EUR' }, lockedInput: { q: 'premium' } },
    ];
    const put = await json('/v1/memory', { method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ key: `apps.${APP}.tools`, visibility: 'public', value: { version: 1, tools } }) });
    assert(put.status === 201 || put.status === 200, `manifest ${put.status}: ${JSON.stringify(put.body?.error)}`);
});

/** Take a contract on one tier, for `buyer`. */
async function takeTier(buyer: RegisteredOwner, tier: string, cap: number): Promise<void> {
    const off = await json('/v1/exchange/offerings', { headers: auth(buyer.token) });
    const mine = (off.body?.data?.offerings ?? []) as any[];
    const o = mine.find(x => x.providerOwner === provider.name && x.action === tier);
    assert(!!o, `the ${tier} tier is listed: ${JSON.stringify(mine.filter(x => x.providerOwner === provider.name).map(x => x.action))}`);
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: o.offeringId, cap_units: cap }) });
    assert(acc.status === 201, `accept ${tier}: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
}

/** The buyer's contract on one tier, as the node sees it. */
async function contractOf(buyer: RegisteredOwner, tier: string): Promise<any> {
    const r = await json('/v1/exchange/entitlements', { headers: auth(buyer.token) });
    return ((r.body?.data?.entitlements ?? []) as any[]).find(e => e.ext === `apptool:${provider.name}/${APP}` && e.action === tier) ?? null;
}

const callRaw = (token: string, q: string) =>
    json(`/v1/ext/${EXT}/echo`, { method: 'POST', headers: auth(token), body: JSON.stringify({ q }) });

let buyer: RegisteredOwner;

await test('a contract on the basic tier runs the direct call with q "basic", whatever q the caller sends', async () => {
    buyer = await registerOwner(BASE, `tierb${TAG}`);
    await takeTier(buyer, 'basic', 100000);
    const raw = await callRaw(buyer.token, 'premium');
    assert(raw.status === 200, `the held contract settles: ${raw.status} ${JSON.stringify(raw.body?.error)}`);
    assert(echoOf(raw)?.q === 'basic', `the action ran with the held product's fixed input, got ${JSON.stringify(raw.body?.data)}`);
    const held = await contractOf(buyer, 'basic');
    assert(held?.budget?.spent_units === 10000 && held?.budget?.calls === 1, `the basic contract paid its own price once: ${JSON.stringify(held?.budget)}`);
});

await test('a caller holding both tiers gets the one their input asks for, at its price, and the other is not touched', async () => {
    const both = await registerOwner(BASE, `tierc${TAG}`);
    await takeTier(both, 'basic', 1000000);
    await takeTier(both, 'premium', 1000000);
    const r = await callRaw(both.token, 'premium');
    assert(r.status === 200 && echoOf(r)?.q === 'premium', `the premium input runs as premium: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    const premium = await contractOf(both, 'premium');
    const basic = await contractOf(both, 'basic');
    assert(premium?.budget?.spent_units === 500000, `the premium contract paid: ${JSON.stringify(premium?.budget)}`);
    assert((basic?.budget?.spent_units ?? 0) === 0 && (basic?.budget?.calls ?? 0) === 0, `the basic contract is not touched: ${JSON.stringify(basic?.budget)}`);
});

await test('FAILURE: a caller with no contract is refused 402, and the contracts list shows nothing taken', async () => {
    const stranger = await registerOwner(BASE, `tierd${TAG}`);
    const refused = await callRaw(stranger.token, 'premium');
    expectRefusal(refused, 402, 'PAYMENT_REQUIRED');
    assert(await contractOf(stranger, 'premium') === null && await contractOf(stranger, 'basic') === null, 'the refused caller holds no contract afterwards');
});

await test('FAILURE: a buyer cannot remove the provider\'s extension, and their contract still runs as before', async () => {
    const del = await json(`/v1/extensions/${EXT}`, { method: 'DELETE', headers: auth(buyer.token) });
    assert(del.status === 403, `another owner's delete is refused: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const still = await json(`/v1/extensions/${EXT}`, { headers: auth(provider.token) });
    assert(still.status === 200, `the provider still has the extension: ${still.status}`);
    const raw = await callRaw(buyer.token, 'premium');
    assert(raw.status === 200 && echoOf(raw)?.q === 'basic', `the held basic contract still runs as basic: ${raw.status} ${JSON.stringify(raw.body?.data ?? raw.body?.error)}`);
    const held = await contractOf(buyer, 'basic');
    assert(held?.budget?.spent_units === 20000 && held?.budget?.calls === 2, `the basic contract paid its price a second time: ${JSON.stringify(held?.budget)}`);
});

finish();
