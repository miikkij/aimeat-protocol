/**
 * @file test/e2e-refusals-checkout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of the signed-in buyer's checkout on the two agent-commerce protocols,
 *   ACP (/acp/v1/checkout_sessions) and UCP 2026-04-08 (/ucp/v1/checkout-sessions): opening a
 *   session, reading it, changing it and completing it. Every one asks commerce:buy, so the second
 *   principal is alice's agent holding contacts:read only, refused with 403 SCOPE_DENIED; bob,
 *   another owner, is answered for alice's session as for a missing one (404). alice's same calls
 *   answer 2xx, and a refused completion or change leaves the session as it was.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-checkout
 * @version-history
 *   2026-12-15 — Rule 2b: alice's own completion and cancellation read back on the session GET.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, finish, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-6);

/** One call as `token`, answering the status, the error code and the parsed body. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; code: string; body: Body }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body = {};
    try { parsed = JSON.parse(text) as Body; } catch { /* stays empty */ }
    return { status: res.status, code: String(parsed.error?.code ?? parsed.code ?? ''), body: parsed };
}
const show = (r: { status: number; code: string; body?: Body }) => `${r.status} ${r.code} ${JSON.stringify(r.body?.error ?? '').slice(0, 200)}`;

console.log('\n=== ACP and UCP checkout: refusals ===\n');

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let agent!: McpAgent;
let sku = '';

await test('Setup: bob sells a service priced in euros, alice buys, her agent holds contacts:read only', async () => {
    const a = await registerOwner(BASE, `comrefa${stamp}`);
    const b = await registerOwner(BASE, `comrefb${stamp}`);
    alice = { name: a.name, token: a.token }; bob = { name: b.name, token: b.token };
    agent = await makeAgent(BASE, alice, ['contacts:read']);
    const vendor = await makeAgent(BASE, bob, ['memory:read'], `vendor${stamp}`);
    const offers = await call('PUT', `/v1/agents/${vendor.name}/offers`, bob.token, { offers: [{
        id: 'eur-service', title: 'Service priced in euros', ask: 'A euro-priced service.',
        deliverable: { format: 'document', sample: 'untested' }, priceMoney: { amount: 2_000_000, currency: 'EUR' }, visibility: 'public',
    }] });
    assert(offers.status === 200, `bob publishes the offer: ${show(offers)}`);
    sku = `offer:${vendor.gaii}:eur-service`;
});

await test('1. ACP: the agent may not open, read or complete a session; bob finds none of alice\'s; alice completes hers', async () => {
    const open = await call('POST', '/acp/v1/checkout_sessions', agent.token, { items: [{ id: sku }] });
    assert(open.status === 403 && open.code === 'SCOPE_DENIED', `the agent opens a session: ${show(open)}`);
    const own = await call('POST', '/acp/v1/checkout_sessions', alice.token, { items: [{ id: sku }] });
    assert(own.status === 201 && typeof own.body.id === 'string', `alice opens a session: ${show(own)}`);
    const id = own.body.id as string;

    const read = await call('GET', `/acp/v1/checkout_sessions/${id}`, agent.token);
    assert(read.status === 403 && read.code === 'SCOPE_DENIED', `the agent reads the session: ${show(read)}`);
    expectHiddenFromOther(await call('GET', `/acp/v1/checkout_sessions/${id}`, bob.token), 'bob reads alice\'s session');
    const done = await call('POST', `/acp/v1/checkout_sessions/${id}/complete`, agent.token, { payment_data: { handler: 'io.aimeat.invoice' } });
    assert(done.status === 403 && done.code === 'SCOPE_DENIED', `the agent completes the session: ${show(done)}`);

    const still = await call('GET', `/acp/v1/checkout_sessions/${id}`, alice.token);
    assert(still.status === 200 && still.body.status !== 'completed', `a refused completion completed the session: ${show(still)} ${still.body.status}`);
    const ownDone = await call('POST', `/acp/v1/checkout_sessions/${id}/complete`, alice.token, { payment_data: { handler: 'io.aimeat.invoice' } });
    assert(ownDone.status === 200 && ownDone.body.status === 'completed', `alice completes her session: ${show(ownDone)}`);
});

await test('2. UCP: the agent may not open, read, change or complete a session; bob finds none of alice\'s; alice may', async () => {
    const lines = { line_items: [{ item: { id: sku }, quantity: 1 }] };
    const open = await call('POST', '/ucp/v1/checkout-sessions', agent.token, lines);
    assert(open.status === 403 && open.code === 'SCOPE_DENIED', `the agent opens a session: ${show(open)}`);
    const own = await call('POST', '/ucp/v1/checkout-sessions', alice.token, lines);
    assert(own.status === 201 && typeof own.body.checkout_session?.id === 'string', `alice opens a session: ${show(own)}`);
    const id = own.body.checkout_session.id as string;

    const read = await call('GET', `/ucp/v1/checkout-sessions/${id}`, agent.token);
    assert(read.status === 403 && read.code === 'SCOPE_DENIED', `the agent reads the session: ${show(read)}`);
    expectHiddenFromOther(await call('GET', `/ucp/v1/checkout-sessions/${id}`, bob.token), 'bob reads alice\'s session');
    const cancel = await call('PATCH', `/ucp/v1/checkout-sessions/${id}`, agent.token, { cancel: true });
    assert(cancel.status === 403 && cancel.code === 'SCOPE_DENIED', `the agent cancels the session: ${show(cancel)}`);
    const done = await call('POST', `/ucp/v1/checkout-sessions/${id}/complete`, agent.token, { payment: { handler: 'io.aimeat.invoice' } });
    assert(done.status === 403 && done.code === 'SCOPE_DENIED', `the agent completes the session: ${show(done)}`);

    const still = await call('GET', `/ucp/v1/checkout-sessions/${id}`, alice.token);
    const status = still.body.checkout_session?.status;
    assert(still.status === 200 && status !== 'completed' && status !== 'cancelled', `a refused call changed the session: ${show(still)} ${status}`);
    const ownDone = await call('POST', `/ucp/v1/checkout-sessions/${id}/complete`, alice.token, { payment: { handler: 'io.aimeat.invoice' } });
    assert(ownDone.status === 200 && ownDone.body.checkout_session?.status === 'completed', `alice completes her session: ${show(ownDone)}`);

    const second = await call('POST', '/ucp/v1/checkout-sessions', alice.token, lines);
    assert(second.status === 201, `alice opens a second session: ${show(second)}`);
    const ownCancel = await call('PATCH', `/ucp/v1/checkout-sessions/${second.body.checkout_session.id}`, alice.token, { cancel: true });
    assert(ownCancel.status === 200 && ownCancel.body.checkout_session?.status === 'cancelled', `alice cancels her session: ${show(ownCancel)}`);
    const reads = [await call('GET', `/ucp/v1/checkout-sessions/${id}`, alice.token), await call('GET', `/ucp/v1/checkout-sessions/${second.body.checkout_session.id}`, alice.token)];
    assert(reads[0].body.checkout_session?.status === 'completed' && reads[1].body.checkout_session?.status === 'cancelled',
        `alice's completion and cancellation read back: ${show(reads[0])} ${show(reads[1])}`);
});

finish();
