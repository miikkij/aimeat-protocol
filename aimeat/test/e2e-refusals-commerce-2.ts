/**
 * @file test/e2e-refusals-commerce-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusals of the commerce, exchange, ledger, wallet, outbound, offers, deliverables
 *   and data package routes that no suite refused yet (check:denial-coverage,
 *   route-refusal-exemptions.json). For each route, the second principal its own check is about is
 *   refused, the rightful caller's same call answers 2xx in the same test, and a refused write leaves
 *   the stored state as it was.
 *
 *   The callers:
 *   - an agent of the owner that holds only memory:read: 403 SCOPE_DENIED on a route that asks a
 *     permission word, 403 ACCESS_DENIED on a route only an owner in person may use (the offers feed,
 *     the deliverables inbox, the monthly billing rollup);
 *   - another owner: a hold, an offering, a need or a contact of somebody else answers the 404 of a
 *     missing record, and a proposal is declined only by its counterparty (403 FORBIDDEN for the
 *     proposer and for a stranger).
 *   Why: an owner's money, contracts, usage and contacts are the owner's alone, and an agent reaches
 *   them only on the permission word its owner gave it.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-commerce-2
 * @version-history
 *   2026-12-26 — A proposal reads as a missing one to an account that is no party of it (404, was 403;
 *     services/exchange/proposals.ts, consumer accounts phase 3).
 *   2026-12-15 — Rule 2b: bob's delisting reads back on GET /v1/exchange/offerings/:id.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

const STAMP = Date.now().toString(36).slice(-6);

interface Who { name: string; token: string; ghii: string }

/** One request as `who`, with a JSON body when one is given. */
const call = (who: { token: string }, method: string, path: string, body?: unknown) => json(path, {
    method,
    headers: { Authorization: `Bearer ${who.token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 300);
const codeOf = (r: { body: any }): string => String(r.body?.error?.code ?? r.body?.code ?? '');

const nobody: Who = { name: '', token: '', ghii: '' };
let alice = nobody;   // the buyer and the consumer
let bob = nobody;     // the seller and the provider
let carol = nobody;   // a stranger to both
let agent = { token: '' };      // alice's agent, memory:read only
let bobAgent = { token: '' };   // bob's agent, memory:read only

console.log('\n=== AIMEAT refusals: commerce, exchange, ledger, outbound ===\n');

await test('Setup: alice, bob and carol, and an agent of alice and of bob with memory:read only', async () => {
    const a = await registerOwner(BASE, `rc2alice${STAMP}`);
    alice = { name: a.name, token: a.token, ghii: a.ghii };
    const b = await registerOwner(BASE, `rc2bob${STAMP}`);
    bob = { name: b.name, token: b.token, ghii: b.ghii };
    const c = await registerOwner(BASE, `rc2carol${STAMP}`);
    carol = { name: c.name, token: c.token, ghii: c.ghii };
    agent = { token: (await makeAgent(BASE, alice, ['memory:read'])).token };
    bobAgent = { token: (await makeAgent(BASE, bob, ['memory:read'])).token };
    assert(alice.ghii.startsWith(`${alice.name}@`) && bob.ghii.startsWith(`${bob.name}@`), `the owners' GHIIs: ${alice.ghii} ${bob.ghii}`);
});

// ── Commerce ─────────────────────────────────────────────────────────────────

await test('GET /v1/commerce/checkout-sessions and /orders: the agent is refused, alice reads both', async () => {
    const sessions = await call(agent, 'GET', '/v1/commerce/checkout-sessions');
    assert(sessions.status === 403 && sessions.body?.error?.code === 'SCOPE_DENIED', `agent sessions: ${sessions.status} ${codeOf(sessions)}`);
    const orders = await call(agent, 'GET', '/v1/commerce/orders');
    assert(orders.status === 403 && orders.body?.error?.code === 'SCOPE_DENIED', `agent orders: ${orders.status} ${codeOf(orders)}`);
    const ownSessions = await call(alice, 'GET', '/v1/commerce/checkout-sessions');
    assert(ownSessions.status === 200 && Array.isArray(ownSessions.body.data.sessions), `alice sessions: ${ownSessions.status} ${short(ownSessions.body)}`);
    const ownOrders = await call(alice, 'GET', '/v1/commerce/orders');
    assert(ownOrders.status === 200 && Array.isArray(ownOrders.body.data.orders), `alice orders: ${ownOrders.status} ${short(ownOrders.body)}`);
});

await test('GET and POST /v1/commerce/beneficiary/payout: the agent is refused both; alice reads her quote', async () => {
    const quote = await call(agent, 'GET', `/v1/commerce/beneficiary/payout?beneficiary=${encodeURIComponent(bob.ghii)}`);
    assert(quote.status === 403 && quote.body?.error?.code === 'SCOPE_DENIED', `agent quote: ${quote.status} ${codeOf(quote)}`);
    const settle = await call(agent, 'POST', '/v1/commerce/beneficiary/payout', { beneficiary: bob.ghii, possible_payment_not_arrived: `nonce-${STAMP}` });
    assert(settle.status === 403 && settle.body?.error?.code === 'SCOPE_DENIED', `agent settle: ${settle.status} ${codeOf(settle)}`);
    const own = await call(alice, 'GET', `/v1/commerce/beneficiary/payout?beneficiary=${encodeURIComponent(bob.ghii)}`);
    assert(own.status === 200 && own.body.data.payable === false, `alice quote: ${own.status} ${short(own.body)}`);
    // A settled payout needs an x402 facilitator that moves money onchain, which the test node does not
    // have: alice's own POST reaches the handler and answers that nothing is owed, not a refusal.
    const ownSettle = await call(alice, 'POST', '/v1/commerce/beneficiary/payout', { beneficiary: bob.ghii, possible_payment_not_arrived: `nonce-${STAMP}` });
    assert(ownSettle.status === 404 && ['NOTHING_OWED', 'NOT_FOUND'].includes(codeOf(ownSettle)), `alice settle: ${ownSettle.status} ${codeOf(ownSettle)}`);
});

let holdId = '';
await test('Setup: alice places a hold toward bob on the test money handler', async () => {
    const r = await call(alice, 'POST', '/v1/commerce/holds', {
        seller: bob.name, amount: 5_000000, currency: 'EUR', purpose: 'bid',
        reference: `refusal-${STAMP}`, payment: { handler: 'test.money', instrument: `pm_refusal_${STAMP}` },
    });
    assert(r.status === 201 && r.body.data.hold.status === 'held', `hold: ${r.status} ${short(r.body)}`);
    holdId = r.body.data.hold.id;
});

await test('GET /v1/commerce/holds/{id}: carol gets 404, the agent 403; alice and bob read it', async () => {
    const byAgent = await call(agent, 'GET', `/v1/commerce/holds/${holdId}`);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent hold: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(carol, 'GET', `/v1/commerce/holds/${holdId}`), 'carol reads the hold');
    const own = await call(alice, 'GET', `/v1/commerce/holds/${holdId}`);
    assert(own.status === 200 && own.body.data.hold.id === holdId, `alice hold: ${own.status} ${short(own.body)}`);
    const seller = await call(bob, 'GET', `/v1/commerce/holds/${holdId}`);
    assert(seller.status === 200 && seller.body.data.hold.id === holdId, `bob hold: ${seller.status}`);
});

await test('POST /v1/commerce/holds/{id}/release: carol gets 404, the agent 403, the hold stays held; alice releases it', async () => {
    const byAgent = await call(agent, 'POST', `/v1/commerce/holds/${holdId}/release`, {});
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent release: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(carol, 'POST', `/v1/commerce/holds/${holdId}/release`, {}), 'carol releases the hold');
    const kept = await call(alice, 'GET', `/v1/commerce/holds/${holdId}`);
    assert(kept.body.data.hold.status === 'held', `the refused releases changed the hold: ${kept.body.data.hold.status}`);
    const own = await call(alice, 'POST', `/v1/commerce/holds/${holdId}/release`, {});
    assert(own.status === 200 && own.body.data.hold.status === 'released', `alice release: ${own.status} ${short(own.body)}`);
});

// ── Ledger, wallet, offers, deliverables, data packages ─────────────────────

await test('GET /v1/ledger/usage/overview, /usage/capabilities and /budget: the agent is refused, alice reads them', async () => {
    const overview = await call(agent, 'GET', '/v1/ledger/usage/overview');
    assert(overview.status === 403 && overview.body?.error?.code === 'SCOPE_DENIED', `agent overview: ${overview.status} ${codeOf(overview)}`);
    const caps = await call(agent, 'GET', '/v1/ledger/usage/capabilities');
    assert(caps.status === 403 && caps.body?.error?.code === 'SCOPE_DENIED', `agent capabilities: ${caps.status} ${codeOf(caps)}`);
    const budget = await call(agent, 'GET', '/v1/ledger/budget');
    assert(budget.status === 403 && budget.body?.error?.code === 'SCOPE_DENIED', `agent budget: ${budget.status} ${codeOf(budget)}`);
    const ownOverview = await call(alice, 'GET', '/v1/ledger/usage/overview');
    assert(ownOverview.status === 200 && Array.isArray(ownOverview.body.data.runs), `alice overview: ${ownOverview.status} ${short(ownOverview.body)}`);
    const ownCaps = await call(alice, 'GET', '/v1/ledger/usage/capabilities');
    assert(ownCaps.status === 200 && Array.isArray(ownCaps.body.data.capabilities), `alice capabilities: ${ownCaps.status} ${short(ownCaps.body)}`);
    const ownBudget = await call(alice, 'GET', '/v1/ledger/budget');
    assert(ownBudget.status === 200 && typeof ownBudget.body.data.date === 'string', `alice budget: ${ownBudget.status} ${short(ownBudget.body)}`);
});

await test('GET /v1/ledger/billing: the agent is refused as not the owner in person, alice reads her month', async () => {
    const byAgent = await call(agent, 'GET', '/v1/ledger/billing');
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'ACCESS_DENIED', `agent billing: ${byAgent.status} ${codeOf(byAgent)}`);
    const own = await call(alice, 'GET', '/v1/ledger/billing');
    assert(own.status === 200 && typeof own.body.data.month === 'string', `alice billing: ${own.status} ${short(own.body)}`);
});

await test('GET /v1/wallet/history: the agent is refused, alice reads her history', async () => {
    const byAgent = await call(agent, 'GET', '/v1/wallet/history');
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent history: ${byAgent.status} ${codeOf(byAgent)}`);
    const own = await call(alice, 'GET', '/v1/wallet/history');
    assert(own.status === 200 && Array.isArray(own.body.data.transactions), `alice history: ${own.status} ${short(own.body)}`);
});

await test('GET /v1/offers and /v1/deliverables: the agent is refused as not the owner in person, alice reads both', async () => {
    const offers = await call(agent, 'GET', '/v1/offers');
    assert(offers.status === 403 && offers.body?.error?.code === 'ACCESS_DENIED', `agent offers: ${offers.status} ${codeOf(offers)}`);
    const deliverables = await call(agent, 'GET', '/v1/deliverables');
    assert(deliverables.status === 403 && deliverables.body?.error?.code === 'ACCESS_DENIED', `agent deliverables: ${deliverables.status} ${codeOf(deliverables)}`);
    const ownOffers = await call(alice, 'GET', '/v1/offers');
    assert(ownOffers.status === 200 && ownOffers.body.ok === true, `alice offers: ${ownOffers.status} ${short(ownOffers.body)}`);
    const ownDeliverables = await call(alice, 'GET', '/v1/deliverables');
    assert(ownDeliverables.status === 200 && ownDeliverables.body.ok === true, `alice deliverables: ${ownDeliverables.status} ${short(ownDeliverables.body)}`);
});

await test('POST /v1/datapackages/validate: the agent without storage:write is refused, alice gets the check', async () => {
    const pkg = { resources: [{ name: 'prices', rows: [{ item: 'yarn', price: 4 }, { item: 'wool', price: 7 }] }] };
    const byAgent = await call(agent, 'POST', '/v1/datapackages/validate', pkg);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent validate: ${byAgent.status} ${codeOf(byAgent)}`);
    const own = await call(alice, 'POST', '/v1/datapackages/validate', pkg);
    assert(own.status === 200 && own.body.data.ok === true, `alice validate: ${own.status} ${short(own.body)}`);
});

// ── Outbound contacts and themes ─────────────────────────────────────────────

let contactId = '';
const contactsOf = async (who: Who) => (await call(who, 'GET', '/v1/outbound/contacts')).body.data.contacts as any[];

await test('POST /v1/outbound/contacts: the agent is refused and nothing is stored; alice adds one', async () => {
    const contact = { name: 'Dave Customer', email: `dave${STAMP}@example.com` };
    const before = (await contactsOf(alice)).length;
    const byAgent = await call(agent, 'POST', '/v1/outbound/contacts', contact);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent POST contact: ${byAgent.status} ${codeOf(byAgent)}`);
    assert((await contactsOf(alice)).length === before, 'the refused call stored a contact');
    const own = await call(alice, 'POST', '/v1/outbound/contacts', contact);
    assert(own.status === 201, `alice POST contact: ${own.status} ${short(own.body)}`);
    contactId = own.body.data.contact.id;
});

await test('POST /v1/outbound/contacts/{id}/opt-out and /bounce: bob gets 404, the agent 403, the contact is unchanged; alice does both', async () => {
    const optAgent = await call(agent, 'POST', `/v1/outbound/contacts/${contactId}/opt-out`, { opted_out: true });
    assert(optAgent.status === 403 && optAgent.body?.error?.code === 'SCOPE_DENIED', `agent opt-out: ${optAgent.status} ${codeOf(optAgent)}`);
    const bounceAgent = await call(agent, 'POST', `/v1/outbound/contacts/${contactId}/bounce`, {});
    assert(bounceAgent.status === 403 && bounceAgent.body?.error?.code === 'SCOPE_DENIED', `agent bounce: ${bounceAgent.status} ${codeOf(bounceAgent)}`);
    expectHiddenFromOther(await call(bob, 'POST', `/v1/outbound/contacts/${contactId}/opt-out`, { opted_out: true }), 'bob opts the contact out');
    expectHiddenFromOther(await call(bob, 'POST', `/v1/outbound/contacts/${contactId}/bounce`, {}), 'bob marks a bounce');
    const kept = (await contactsOf(alice)).find(c => c.id === contactId);
    assert(kept?.optedOut === false && kept.bounceCount === 0, `the refused calls changed the contact: ${short(kept)}`);
    const opt = await call(alice, 'POST', `/v1/outbound/contacts/${contactId}/opt-out`, { opted_out: true });
    assert(opt.status === 200 && opt.body.data.contact.optedOut === true, `alice opt-out: ${opt.status} ${short(opt.body)}`);
    const bounce = await call(alice, 'POST', `/v1/outbound/contacts/${contactId}/bounce`, {});
    assert(bounce.status === 200 && bounce.body.data.contact.bounceCount === 1, `alice bounce: ${bounce.status} ${short(bounce.body)}`);
});

await test('DELETE /v1/outbound/contacts/{id}: bob gets 404, the agent 403, the contact stays; alice removes it', async () => {
    const byAgent = await call(agent, 'DELETE', `/v1/outbound/contacts/${contactId}`);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent DELETE contact: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(bob, 'DELETE', `/v1/outbound/contacts/${contactId}`), 'bob removes the contact');
    assert((await contactsOf(alice)).some(c => c.id === contactId), 'the refused removals took the contact');
    const own = await call(alice, 'DELETE', `/v1/outbound/contacts/${contactId}`);
    assert(own.status === 200, `alice DELETE contact: ${own.status} ${short(own.body)}`);
    assert(!(await contactsOf(alice)).some(c => c.id === contactId), 'the contact must be gone');
});

await test('GET /v1/outbound/themes: the agent is refused, alice reads the themes', async () => {
    const byAgent = await call(agent, 'GET', '/v1/outbound/themes');
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent themes: ${byAgent.status} ${codeOf(byAgent)}`);
    const own = await call(alice, 'GET', '/v1/outbound/themes');
    assert(own.status === 200 && own.body.ok === true, `alice themes: ${own.status} ${short(own.body)}`);
});

// ── Exchange ─────────────────────────────────────────────────────────────────

let offeringId = '';
let contract = { ext: '', action: '' };
const TERMS = { derivatives: true, resale: false, attribution: true };

await test('Setup: bob lists an agent-work offering and alice takes a contract on it', async () => {
    const worker = `worker${STAMP}`;
    const reg = await call(bob, 'POST', '/v1/agents', { name: worker, owner: bob.name, capabilities: ['actions'] });
    assert(reg.status === 201, `bob's worker: ${reg.status} ${short(reg.body)}`);
    const off = await call(bob, 'POST', '/v1/exchange/offerings', {
        kind: 'agent-work', agent_name: worker, task_type: 'summarize', title: 'Summaries', toll_morsels: 5, usage_terms: TERMS,
        input_schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
        output_schema: { type: 'object', properties: { summary: { type: 'string' } } },
    });
    assert(off.status === 201, `offering: ${off.status} ${short(off.body)}`);
    offeringId = off.body.data.offering.offeringId;
    const acc = await call(alice, 'POST', '/v1/exchange/entitlements', { offering_id: offeringId, cap_units: 50 });
    assert(acc.status === 201, `contract: ${acc.status} ${short(acc.body)}`);
    const ents = await call(alice, 'GET', '/v1/exchange/entitlements');
    const live = (ents.body.data?.entitlements ?? []).find((e: any) => e.state === 'active');
    assert(live?.ext && live?.action, `alice's contract: ${short(ents.body)}`);
    contract = { ext: live.ext, action: live.action };
});

await test('GET /v1/exchange/proposals, /entitlements/history and /provider/history: the agent is refused, alice reads all three', async () => {
    const proposals = await call(agent, 'GET', '/v1/exchange/proposals');
    assert(proposals.status === 403 && proposals.body?.error?.code === 'SCOPE_DENIED', `agent proposals: ${proposals.status} ${codeOf(proposals)}`);
    const consumed = await call(agent, 'GET', '/v1/exchange/entitlements/history');
    assert(consumed.status === 403 && consumed.body?.error?.code === 'SCOPE_DENIED', `agent consumer history: ${consumed.status} ${codeOf(consumed)}`);
    const provided = await call(agent, 'GET', '/v1/exchange/provider/history');
    assert(provided.status === 403 && provided.body?.error?.code === 'SCOPE_DENIED', `agent provider history: ${provided.status} ${codeOf(provided)}`);
    const ownProposals = await call(alice, 'GET', '/v1/exchange/proposals');
    assert(ownProposals.status === 200 && Array.isArray(ownProposals.body.data.proposals), `alice proposals: ${ownProposals.status} ${short(ownProposals.body)}`);
    const ownConsumed = await call(alice, 'GET', '/v1/exchange/entitlements/history');
    assert(ownConsumed.status === 200 && Array.isArray(ownConsumed.body.data.history), `alice consumer history: ${ownConsumed.status} ${short(ownConsumed.body)}`);
    const ownProvided = await call(bob, 'GET', '/v1/exchange/provider/history');
    assert(ownProvided.status === 200 && Array.isArray(ownProvided.body.data.history), `bob provider history: ${ownProvided.status} ${short(ownProvided.body)}`);
});

await test("GET /v1/exchange/offerings/{id}/consumers: carol and alice get 404, bob's agent 403; bob reads his consumers", async () => {
    const byAgent = await call(bobAgent, 'GET', `/v1/exchange/offerings/${offeringId}/consumers`);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `bob's agent consumers: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(carol, 'GET', `/v1/exchange/offerings/${offeringId}/consumers`), 'carol reads the consumers');
    expectHiddenFromOther(await call(alice, 'GET', `/v1/exchange/offerings/${offeringId}/consumers`), 'the consumer reads the consumers');
    const own = await call(bob, 'GET', `/v1/exchange/offerings/${offeringId}/consumers`);
    assert(own.status === 200 && own.body.data.count >= 1, `bob consumers: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/exchange/proposals/{id}/decline: the proposer gets 403, carol 404, the agent 403, it stays pending; alice declines', async () => {
    const prop = await call(bob, 'POST', '/v1/exchange/proposals', { ...contract, consumer_gaii: alice.ghii, new_price_per_call: 7, note: 'volume up' });
    assert(prop.status === 201, `proposal: ${prop.status} ${short(prop.body)}`);
    const pid = prop.body.data.proposal.proposal_id as string;
    const byProposer = await call(bob, 'POST', `/v1/exchange/proposals/${pid}/decline`, {});
    assert(byProposer.status === 403 && byProposer.body?.error?.code === 'FORBIDDEN', `bob declines his own: ${byProposer.status} ${codeOf(byProposer)}`);
    const byStranger = await call(carol, 'POST', `/v1/exchange/proposals/${pid}/decline`, {});
    expectHiddenFromOther(byStranger, 'carol declines');
    const byAgent = await call(agent, 'POST', `/v1/exchange/proposals/${pid}/decline`, {});
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent declines: ${byAgent.status} ${codeOf(byAgent)}`);
    const pending = (await call(alice, 'GET', '/v1/exchange/proposals')).body.data.proposals.find((p: any) => p.proposal_id === pid);
    assert(pending?.status === 'pending', `the refused declines changed the proposal: ${short(pending)}`);
    const own = await call(alice, 'POST', `/v1/exchange/proposals/${pid}/decline`, {});
    assert(own.status === 200 && own.body.data.proposal.status === 'declined', `alice declines: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/exchange/entitlements/off: carol and bob get 404, the agent 403, the contract stays; alice pauses it', async () => {
    const off = { ...contract, mode: 'pause' };
    const byAgent = await call(agent, 'POST', '/v1/exchange/entitlements/off', off);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent off: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(carol, 'POST', '/v1/exchange/entitlements/off', off), 'carol switches the contract off');
    expectHiddenFromOther(await call(bob, 'POST', '/v1/exchange/entitlements/off', off), 'the provider switches the consumer off');
    const kept = (await call(alice, 'GET', '/v1/exchange/entitlements')).body.data.entitlements.find((e: any) => e.ext === contract.ext && e.action === contract.action);
    assert(kept?.state === 'active', `the refused calls changed the contract: ${short(kept)}`);
    const own = await call(alice, 'POST', '/v1/exchange/entitlements/off', off);
    assert(own.status === 200 && own.body.data.applied === true, `alice off: ${own.status} ${short(own.body)}`);
});

let needId = '';
await test('POST /v1/exchange/needs: the agent is refused and no need is posted; alice posts one', async () => {
    const need = { description: `Weather data ${STAMP}`, app_id: `${alice.name}/weather.html` };
    const mine = async () => ((await call(alice, 'GET', '/v1/exchange/needs?mine=1')).body.data.needs as any[]).length;
    const before = await mine();
    const byAgent = await call(agent, 'POST', '/v1/exchange/needs', need);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent need: ${byAgent.status} ${codeOf(byAgent)}`);
    assert(await mine() === before, 'the refused call posted a need');
    const own = await call(alice, 'POST', '/v1/exchange/needs', need);
    assert(own.status === 201, `alice need: ${own.status} ${short(own.body)}`);
    needId = own.body.data.need.needId;
});

await test('POST /v1/exchange/needs/{id}/bids/{bidId}/accept: carol gets 404, the agent 403', async () => {
    const bidId = `bid-none-${STAMP}`;
    const byAgent = await call(agent, 'POST', `/v1/exchange/needs/${needId}/bids/${bidId}/accept`, {});
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent accept: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(carol, 'POST', `/v1/exchange/needs/${needId}/bids/${bidId}/accept`, {}), "carol accepts a bid on alice's need");
    // A real bid needs an extension of the bidder's own with the action (e2e-exchange covers acceptance):
    // alice's call reaches the handler, past the need check, and answers the missing bid.
    const own = await call(alice, 'POST', `/v1/exchange/needs/${needId}/bids/${bidId}/accept`, {});
    assert(own.status === 404 && /bid/i.test(String(own.body?.error?.message)), `alice accept: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/exchange/reconcile: the agent is refused, alice gets the dry-run report', async () => {
    const byAgent = await call(agent, 'POST', '/v1/exchange/reconcile', { dry_run: true });
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `agent reconcile: ${byAgent.status} ${codeOf(byAgent)}`);
    const own = await call(alice, 'POST', '/v1/exchange/reconcile', { dry_run: true });
    assert(own.status === 200 && own.body.ok === true, `alice reconcile: ${own.status} ${short(own.body)}`);
});

await test("DELETE /v1/exchange/offerings/{id}: carol and alice get 404, bob's agent 403, it stays listed; bob delists it", async () => {
    const byAgent = await call(bobAgent, 'DELETE', `/v1/exchange/offerings/${offeringId}`);
    assert(byAgent.status === 403 && byAgent.body?.error?.code === 'SCOPE_DENIED', `bob's agent DELETE: ${byAgent.status} ${codeOf(byAgent)}`);
    expectHiddenFromOther(await call(carol, 'DELETE', `/v1/exchange/offerings/${offeringId}`), 'carol delists the offering');
    expectHiddenFromOther(await call(alice, 'DELETE', `/v1/exchange/offerings/${offeringId}`), 'the consumer delists the offering');
    const kept = await call(carol, 'GET', `/v1/exchange/offerings/${offeringId}`);
    assert(kept.status === 200, `the refused calls delisted the offering: ${kept.status}`);
    const own = await call(bob, 'DELETE', `/v1/exchange/offerings/${offeringId}?force=1`);
    assert(own.status === 200 && own.body.data.state === 'delisted', `bob DELETE: ${own.status} ${short(own.body)}`);
    const after = await call(bob, 'GET', `/v1/exchange/offerings/${offeringId}`);
    assert(after.status === 404 || after.body?.data?.state === 'delisted' || after.body?.data?.offering?.state === 'delisted',
        `the delisting does not read back: ${after.status} ${short(after.body)}`);
});

finish();
