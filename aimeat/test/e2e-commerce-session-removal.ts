/**
 * @file test/e2e-commerce-session-removal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who removes a checkout session, and how large its line input may be.
 *
 *   A checkout session could not be removed by anyone, had no lifetime and no size bound. The buyer
 *   removes an unfinished one on DELETE /v1/commerce/checkout-sessions/:id and on the memory route; a
 *   completed one is the purchase record and is kept (409 SESSION_COMPLETED); another owner gets 404;
 *   an agent of the buyer without a checkout word is refused; a line input over the memory value
 *   limit is refused 413 and nothing is stored.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-commerce-session-removal
 * @version-history
 *   2026-12-15 — Rule 2b: 10c reads the ordinary session back after it opens.
 *   v1.0.0 — 2026-11-28 — Initial: tests 10b and 10c moved from e2e-commerce.ts, which stays under
 *     its line baseline, with an agent's refusal beside them (secaudit2026nov26).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

const TAG = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const PRICE = 10;
const OFFER = {
    id: 'translate-doc', title: 'Translate a document', ask: 'Send a document; I translate it to Finnish.',
    deliverable: { format: 'document', sample: 'untested' }, tollMorsels: PRICE, visibility: 'public',
};

console.log('\nRemoving a checkout session, and the size of its line input');

// A neutral first owner, so neither the seller nor the buyer is the operator on a fresh database.
await registerOwner(BASE, `csrop${TAG}`);
const seller = await registerOwner(BASE, `csrseller${TAG}`);
const buyer = await registerOwner(BASE, `csrbuyer${TAG}`);
let vendorGaii = '';
let sessionId = '';

await test('setup: the seller offers work and the buyer completes one purchase', async () => {
    const ag = await json('/v1/agents', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({ name: 'vendor', owner: seller.name, capabilities: ['social'] }) });
    assert(ag.status === 201, `agent ${ag.status}: ${JSON.stringify(ag.body.error)}`);
    vendorGaii = `vendor#${seller.name}@${String(seller.ghii).split('@')[1]}`;
    const offers = await json('/v1/agents/vendor/offers', { method: 'PUT', headers: auth(seller.token), body: JSON.stringify({ offers: [OFFER] }) });
    assert(offers.status === 200, `offers ${offers.status}: ${JSON.stringify(offers.body.error)}`);
    const r = await json('/v1/commerce/checkout-sessions', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ items: [{ agent: vendorGaii, offer_id: 'translate-doc', quantity: 1 }] }) });
    assert(r.status === 201, `open ${r.status}: ${JSON.stringify(r.body.error)}`);
    sessionId = r.body.data.session.id as string;
    const done = await json(`/v1/commerce/checkout-sessions/${sessionId}/complete`, { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({}) });
    assert(done.status === 200 && done.body.data.session.status === 'completed', `complete ${done.status}: ${JSON.stringify(done.body.error ?? done.body.data?.session?.status)}`);
});

// secaudit2026nov26: a checkout session could not be removed by anyone, had no lifetime and no size
// bound. The buyer removes an unfinished one on the checkout route and the memory route; a completed
// one is the purchase record and is kept; a line input over the memory value limit is refused 413.
await test('10b. The buyer removes an unfinished session (route and memory delete); a completed one is 409 SESSION_COMPLETED and kept; another owner gets 404', async () => {
    const open = async () => (await json('/v1/commerce/checkout-sessions', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ items: [{ agent: vendorGaii, offer_id: 'translate-doc' }] }) })).body.data.session.id as string;
    const a = await open();
    const theirs = await json(`/v1/commerce/checkout-sessions/${a}`, { method: 'DELETE', headers: auth(seller.token) });
    expectRefusal(theirs, 404);
    // Written as assert() rather than expectRefusal(): check:denial-coverage ties a route to a refusal
    // only through an assert() that compares with 401 or 403 (scripts/lib/route-refusals.ts refusalIn).
    const nobody = await json(`/v1/commerce/checkout-sessions/${a}`, { method: 'DELETE' });
    assert(nobody.status === 401, `a DELETE with no credential: ${nobody.status} ${nobody.body.error?.code}`);
    const del = await json(`/v1/commerce/checkout-sessions/${a}`, { method: 'DELETE', headers: auth(buyer.token) });
    assert(del.status === 200 && del.body.data.removed === true, `DELETE an open session: ${del.status} ${JSON.stringify(del.body.error)}`);
    const gone = await json(`/v1/commerce/checkout-sessions/${a}`, { headers: auth(buyer.token) });
    assert(gone.status === 404, `the removed session reads 404: ${gone.status}`);
    const b = await open();
    const viaMemory = await json(`/v1/memory/${encodeURIComponent(`commerce.session.${b}`)}`, { method: 'DELETE', headers: auth(buyer.token) });
    assert(viaMemory.status === 200, `the memory DELETE of an open session: ${viaMemory.status} ${JSON.stringify(viaMemory.body.error)}`);
    const done = await json(`/v1/commerce/checkout-sessions/${sessionId}`, { method: 'DELETE', headers: auth(buyer.token) });
    expectRefusal(done, 409, 'SESSION_COMPLETED');
    const doneMem = await json(`/v1/memory/${encodeURIComponent(`commerce.session.${sessionId}`)}`, { method: 'DELETE', headers: auth(buyer.token) });
    expectRefusal(doneMem, 409, 'SESSION_COMPLETED');
    const kept = await json(`/v1/commerce/checkout-sessions/${sessionId}`, { headers: auth(buyer.token) });
    assert(kept.status === 200 && kept.body.data.session.status === 'completed', `the purchase stays: ${kept.status}`);
});

await test('10b-agent. An agent of the buyer holding neither commerce:buy nor contract:spend is 403 SCOPE_DENIED on the DELETE, and the session stays', async () => {
    const r = await json('/v1/commerce/checkout-sessions', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ items: [{ agent: vendorGaii, offer_id: 'translate-doc' }] }) });
    assert(r.status === 201, `open ${r.status}: ${JSON.stringify(r.body.error)}`);
    const id = r.body.data.session.id as string;
    const reader = await connectAgentByDevice(BASE, { owner: buyer.name, ownerToken: buyer.token, name: `csrreader${TAG}`, scopes: ['memory:read'] });
    const del = await json(`/v1/commerce/checkout-sessions/${id}`, { method: 'DELETE', headers: auth(reader.token) });
    assert(del.status === 403 && del.body?.error?.code === 'SCOPE_DENIED', `an agent without a checkout word: ${del.status} ${del.body?.error?.code}`);
    const still = await json(`/v1/commerce/checkout-sessions/${id}`, { headers: auth(buyer.token) });
    assert(still.status === 200 && still.body.data.session.status === 'open', `the session stays open: ${still.status} ${JSON.stringify(still.body.data?.session?.status)}`);
});

await test('10c. A line input larger than one memory value is refused 413 QUOTA_EXCEEDED and nothing is stored; an ordinary input opens', async () => {
    const before = (await json('/v1/commerce/checkout-sessions?limit=200', { headers: auth(buyer.token) })).body.data.total as number;
    const big = await json('/v1/commerce/checkout-sessions', {
        method: 'POST', headers: auth(buyer.token),
        body: JSON.stringify({ items: [{ agent: vendorGaii, offer_id: 'translate-doc', input: { blob: 'x'.repeat(1_100_000) } }] }),
    });
    expectRefusal(big, 413, 'QUOTA_EXCEEDED');
    const after = (await json('/v1/commerce/checkout-sessions?limit=200', { headers: auth(buyer.token) })).body.data.total as number;
    assert(after === before, `nothing stored: ${before} → ${after}`);
    const small = await json('/v1/commerce/checkout-sessions', {
        method: 'POST', headers: auth(buyer.token),
        body: JSON.stringify({ items: [{ agent: vendorGaii, offer_id: 'translate-doc', input: { brief: 'short' } }] }),
    });
    assert(small.status === 201, `an ordinary input: ${small.status} ${JSON.stringify(small.body.error)}`);
    const opened = await json(`/v1/commerce/checkout-sessions/${small.body.data.session.id}`, { headers: auth(buyer.token) });
    assert(opened.body.data?.session?.status === 'open', `the opened session reads back: ${JSON.stringify(opened.body.data?.session?.status)}`);
});

finish();
