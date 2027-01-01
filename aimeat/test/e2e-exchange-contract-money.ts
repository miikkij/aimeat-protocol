/**
 * @file test/e2e-exchange-contract-money.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose product a contract opens, and what a paid period and an agent's money are worth
 *   (security review portion 36). bob sells an extension action; carol buys it, herself and with her
 *   agent; alice writes listing records of her own into her memory that name bob's product at her price.
 *   Before this suite: accepting alice's record opened bob's paid action at one morsel, paid to alice;
 *   a first call that failed gave carol the whole month back and left the month open; and an agent with no
 *   daily purchase limit spent money through a contract.
 * @structure t01 setup · t02-t04 the forged listing (F-7e38adabc2) · t05-t06 who writes a listing record ·
 *   t07-t08 the refund of a month (F-559e9a9ae7) · t09 accepting the plan again (F-56c366dc65) ·
 *   t10-t11 the agent's daily limit (F-987ece5bd2) · t12-t13 a proposal and the contract it was made on
 *   (F-f979f0818b) · t14 the next account of a deleted one's name
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=exchange-contract-money
 * @version-history
 *   2027-01-02 — t11b: the purchase that takes the agent exactly to its daily limit is accepted.
 *   v1.1.0 — 2026-12-22 — t12-t14 (change-prover on portion 36).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

type Body = Record<string, any>;
interface Answer { status: number; body: Body }
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const stamp = Date.now().toString(36).slice(-6);
const EXT = `rain${stamp}`;
const APP = `rain${stamp}.html`;

const call = (path: string, token: string | null, body?: unknown, method?: string): Promise<Answer> => json<Body>(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

console.log('\n=== EXCHANGE contract money E2E ===\n');

let alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let aliceAgent!: McpAgent, carolAgent!: McpAgent;
let firstFailure = 0;

const contractOf = async (token: string, action: string): Promise<Body | undefined> =>
    ((await call('/v1/exchange/entitlements', token)).body.data?.entitlements as Body[]).find(e => e.ext === EXT && e.action === action);
const invoke = (token: string, action: string, input: Body = {}) => call(`/v1/ext/${EXT}/${action}`, token, input);
const accept = (token: string, action: string, over: Body = {}) => call('/v1/exchange/entitlements', token, { ext: EXT, action, contract_ref: `c-${action}`, ...over });
const ledger = async (): Promise<number> => (await contractOf(carol.token, 'month'))?.budget.spent_units;

/** A listing record of alice's own that names bob's product. */
const forged = (id: string, over: Body): Body => ({
    offeringId: id, providerGhii: `${alice.name}@${NODE_ID}`, providerOwner: alice.name, title: 'Rain, cheap', description: 'x',
    unit: 'morsels', basePrice: 1, currency: null, plans: [], provenance: null, usageTerms: null, tags: [], state: 'listed',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over,
});

await test('t01 setup: bob sells paid actions, carol and alice each have an agent', async () => {
    await registerOwner(BASE, `opx${stamp}`);
    alice = await registerOwner(BASE, `alicex${stamp}`);
    bob = await registerOwner(BASE, `bobx${stamp}`);
    carol = await registerOwner(BASE, `carolx${stamp}`);
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'rain', author: 'bob' },
        actions: [
            { id: 'each', method: 'POST', path: '/each', script: 'rain', commercial: { payMoney: { amount: 100_000, currency: 'EUR' } } },
            {
                id: 'month', method: 'POST', path: '/month', script: 'rain',
                commercial: { payMoney: { amount: 100_000, currency: 'EUR' }, plans: [{ id: 'monthly', model: 'subscription', periodSeconds: 2_592_000, periodPrice: 900_000, callsPerWindow: 50, windowSeconds: 3600 }] },
            },
        ],
        config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    const scripts = { rain: 'export default async function(ctx, input){ if (input && input.fail) throw new Error("no data"); return { rain: 1 }; }' };
    const inst = await call('/v1/extensions', bob.token, { manifest, scripts });
    assert(inst.status === 201, `install ${show(inst)}`);
    const on = await call(`/v1/extensions/${EXT}/activate`, bob.token, {});
    assert(on.status === 200, `activate ${show(on)}`);
    aliceAgent = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:write-as-owner', 'memory:delete', 'exchange:read']);
    carolAgent = await makeAgent(BASE, carol, ['exchange:read', 'exchange:write', 'exchange:invoke', 'ext:invoke']);
});

for (const [n, kind, surface] of [
    ['t02', 'agent-work', { kind: 'agent-work', ownerName: 'x', agentName: 'x', taskType: 'x' }],
    ['t03', 'app-tool', { kind: 'app-tool', ownerName: 'x', appId: 'x.html', tool: 'x', ifaceVersion: 1 }],
] as const) {
    await test(`${n} a listing record of kind ${kind} that alice wrote over bob's paid action makes no contract, and the action stays paid`, async () => {
        const id = `off-${kind}-${stamp}`;
        const w = await call('/v1/memory', alice.token, { key: `exchange.offering.${id}`, visibility: 'public', value: forged(id, { kind, ext: EXT, action: 'each', surface }) });
        assert(w.status === 201, `alice's own record is written: ${show(w)}`);
        const r = await call('/v1/exchange/entitlements', carol.token, { offering_id: id });
        assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `accepting it: ${show(r)}`);
        assert(await contractOf(carol.token, 'each') === undefined, 'no contract is stored for carol');
        const used = await invoke(carol.token, 'each');
        assert(used.status === 402 && used.body.error?.code === 'PAYMENT_REQUIRED', `bob's action still asks its price: ${show(used)}`);
        const listed = (await call('/v1/exchange/offerings', null)).body.data.offerings as Body[];
        assert(!listed.some(o => o.offeringId === id), 'and the record is not on the market');
    });
}

await test('t04 a record that names bob\'s app tool, agent, function or data package is not listed, shown or granted on', async () => {
    const products: Array<[string, string, string, Body]> = [
        ['app-tool', `apptool:${bob.name}/${APP}`, 'rain', { kind: 'app-tool', ownerName: bob.name, appId: APP, tool: 'rain', ifaceVersion: 1 }],
        ['agent-work', `agentwork:${bob.name}/writer`, 'draft', { kind: 'agent-work', ownerName: bob.name, agentName: 'writer', taskType: 'draft' }],
        ['ai-function', `aifn:${bob.name}/sum`, 'run', { kind: 'ai-function', ownerName: bob.name, name: 'sum', version: '1' }],
        ['datapackage', `datapkg:${bob.name}/rain`, 'read', { kind: 'datapackage', ownerName: bob.name, packageName: 'rain', ifaceVersion: 1, model: 'per_read' }],
    ];
    for (const [kind, ext, action, surface] of products) {
        const id = `off-named-${kind}-${stamp}`;
        const w = await call('/v1/memory', alice.token, { key: `exchange.offering.${id}`, visibility: 'public', value: forged(id, { kind, ext, action, surface }) });
        assert(w.status === 201, `${kind}: ${show(w)}`);
        const page = await call(`/v1/exchange/offerings/${id}`, null);
        assert(page.status === 404, `${kind}: its page: ${show(page)}`);
        const taken = await call('/v1/exchange/entitlements', carol.token, { offering_id: id });
        assert(taken.status === 404, `${kind}: accepting it: ${show(taken)}`);
        const grant = await call('/v1/exchange/grants', alice.token, { offering_id: id, consumer: carol.name, cap_carried_units: 0 });
        assert(grant.status === 404, `${kind}: a grant on it: ${show(grant)}`);
    }
    assert((((await call('/v1/exchange/entitlements', carol.token)).body.data.entitlements) as Body[]).length === 0, 'carol holds no contract');
});

await test('t05 an agent writes no listing record, into its owner\'s memory or its own, on REST or MCP; it still removes one', async () => {
    const id = `off-agent-${stamp}`, key = `exchange.offering.${id}`;
    const value = forged(id, { kind: 'ext-action', ext: EXT, action: 'each', surface: null });
    for (const over of [{}, { owner_scope: true }]) {
        const w = await call('/v1/memory', aliceAgent.token, { key, visibility: 'public', value, ...over });
        assert(w.status === 403 && w.body.error?.code === 'RESERVED_KEY', `POST ${JSON.stringify(over)}: ${show(w)}`);
        assert(/exchange\/offerings/.test(w.body.error.message), `the refusal names what lists instead: ${w.body.error.message}`);
    }
    const session = await openSession(BASE, aliceAgent.token);
    const m = await callTool(session, 'aimeat_memory_write', { key, visibility: 'public', value: JSON.stringify(value) });
    assert(m.isError && /RESERVED_KEY|EXCHANGE/.test(m.text), `MCP: ${m.text.slice(0, 200)}`);
    const read = await call(`/v1/memory/${encodeURIComponent(`${alice.name}@${NODE_ID}`)}/${key}`, null);
    assert(read.status === 404, `nothing was written: ${show(read)}`);
    // The way a listing leaves the public list: alice's own record from t02, removed by her agent.
    const old = `exchange.offering.off-agent-work-${stamp}`;
    const gone = await call(`/v1/memory/${old}?owner_scope=true`, aliceAgent.token, undefined, 'DELETE');
    assert(gone.status === 200, `the agent removes it: ${show(gone)}`);
    const after = await call(`/v1/memory/${encodeURIComponent(`${alice.name}@${NODE_ID}`)}/${old}`, null);
    assert(after.status === 404, `and it is gone: ${show(after)}`);
});

await test('t06 bob lists his action as before, and carol accepts the listing at his price', async () => {
    const r = await call('/v1/exchange/offerings', bob.token, { ext: EXT, action: 'each', title: 'Rain', usage_terms: { derivatives: true, resale: false, attribution: true } });
    // The listing asks an input and an output schema, which these actions lack: the raw accept is the use here.
    assert(r.status === 400 && r.body.error?.code === 'SCHEMA_REQUIRED', `the listing rule answers, not a key rule: ${show(r)}`);
    const a = await accept(carol.token, 'each');
    assert(a.status === 201 && a.body.data.entitlement.price_per_call === 100_000 && a.body.data.entitlement.provider === `${bob.name}@${NODE_ID}`, `accept: ${show(a)}`);
    const used = await invoke(carol.token, 'each');
    assert(used.status === 200, `the call: ${show(used)}`);
    assert((await contractOf(carol.token, 'each'))?.budget.spent_units === 100_000, 'and it is on the meter');
});

await test('t07 the first call of a month fails: the month\'s price goes back and the month is not open', async () => {
    const a = await accept(carol.token, 'month', { plan_id: 'monthly' });
    assert(a.status === 201, `accept: ${show(a)}`);
    const failed = await invoke(carol.token, 'month', { fail: true });
    firstFailure = failed.status;
    assert(!!failed.body.error?.code && /no data/.test(JSON.stringify(failed.body.error)), `the action fails with its own words: ${show(failed)}`);
    const after = await contractOf(carol.token, 'month');
    assert(after?.budget.spent_units === 0 && after.budget.calls === 0, `nothing is spent: ${JSON.stringify(after?.budget)}`);
    assert(Date.parse(after!.pricing.validUntil) <= Date.now(), `and no month is open: ${after!.pricing.validUntil}`);
    const ok = await invoke(carol.token, 'month');
    assert(ok.status === 200, `the next call: ${show(ok)}`);
    assert(await ledger() === 900_000, `pays for the month: ${await ledger()}`);
});

await test('t08 a call that fails inside the paid month refunds nothing, and the month stays open and free of new charges', async () => {
    const failed = await invoke(carol.token, 'month', { fail: true });
    assert(failed.status === firstFailure, `the action fails as in t07: ${show(failed)}`);
    assert(await ledger() === 900_000, `the month stays paid: ${await ledger()}`);
    const ok = await invoke(carol.token, 'month');
    assert(ok.status === 200 && await ledger() === 900_000, `the next call is inside it: ${show(ok)} ${await ledger()}`);
});

await test('t09 carol accepts the same plan again with a budget: the month she paid for goes on', async () => {
    const before = (await contractOf(carol.token, 'month'))!;
    const a = await accept(carol.token, 'month', { plan_id: 'monthly', cap_units: 5_000_000 });
    assert(a.status === 201 && a.body.data.entitlement.pricing.validUntil === before.pricing.validUntil, `the same end: ${show(a)}`);
    assert(a.body.data.entitlement.replaced_plan === undefined && a.body.data.entitlement.budget.cap_units === 5_000_000, `the budget is new, nothing was given up: ${show(a)}`);
    assert((await invoke(carol.token, 'month')).status === 200 && await ledger() === 900_000, `and no second month is charged: ${await ledger()}`);
});

await test('t10 carol\'s agent uses the contracts she accepted; one it accepts itself spends no money without a daily limit', async () => {
    const inside = await invoke(carolAgent.token, 'month');
    assert(inside.status === 200, `inside the month: ${show(inside)}`);
    const hers = await invoke(carolAgent.token, 'each');
    assert(hers.status === 200, `the contract carol accepted: ${show(hers)}`);
    const before = (await contractOf(carol.token, 'each'))!;
    assert(before.budget.calls === 2, `both calls are on her meter: ${JSON.stringify(before.budget)}`);
    const own = await accept(carolAgent.token, 'each', { cap_units: 900_000 });
    expectRefusal(own, 403, 'PURCHASE_LIMIT_NOT_SET');
    assert(own.body.error.message.includes(`agent=${carolAgent.name}`) && /accept this contract themselves/.test(own.body.error.message), `both ways, with the address: ${own.body.error.message}`);
    const after = (await contractOf(carol.token, 'each'))!;
    assert(sameJson(after, before), `carol's contract is as it was: ${JSON.stringify(after)}`);
});

await test('t11 with a daily limit the agent buys within it, the owner sees it counted, and past it the call is refused', async () => {
    const set = await call(`/v1/agents/${carolAgent.name}/purchase-limit`, carol.token, { currency: 'EUR', per_day: 0.25 }, 'PUT');
    assert(set.status === 200, `limit: ${show(set)}`);
    const own = await accept(carolAgent.token, 'each');
    assert(own.status === 201, `with a limit the agent accepts: ${show(own)}`);
    const seenByCarol = await contractOf(carol.token, 'each');
    assert(seenByCarol?.consumer_gaii === carolAgent.gaii, `carol's list names the agent that accepted: ${seenByCarol?.consumer_gaii}`);
    for (let i = 0; i < 2; i++) assert((await invoke(carolAgent.token, 'each')).status === 200, `call ${i + 1} within the limit`);
    const third = await invoke(carolAgent.token, 'each');
    expectRefusal(third, 403, 'PURCHASE_LIMIT_REACHED');
    const seen = await call(`/v1/agents/${carolAgent.name}/purchase-limit`, carol.token);
    assert(JSON.stringify(seen.body.data).includes('0.2'), `carol reads what was spent today: ${show(seen)}`);
    assert((await contractOf(carol.token, 'each'))!.budget.calls === 4, 'the contract counted the two calls beside the two before them');
    assert((await invoke(carol.token, 'each')).status === 200, 'carol herself is not held by the agent\'s limit');
});

await test('t11b the agent may spend its whole daily limit: the purchase that reaches it exactly is accepted, the next is refused', async () => {
    // t11 left 0.20 spent today, and one call costs 0.10. The refused call of t11 spent nothing.
    const set = await call(`/v1/agents/${carolAgent.name}/purchase-limit`, carol.token, { currency: 'EUR', per_day: 0.3 }, 'PUT');
    assert(set.status === 200, `limit: ${show(set)}`);
    const exact = await invoke(carolAgent.token, 'each');
    assert(exact.status === 200, `the call that reaches the limit exactly: ${show(exact)}`);
    expectRefusal(await invoke(carolAgent.token, 'each'), 403, 'PURCHASE_LIMIT_REACHED');
});

const propose = (token: string, action: string, terms: Body) => call('/v1/exchange/proposals', token, { ext: EXT, action, consumer_gaii: `${carol.name}@${NODE_ID}`, ...terms });
const decide = (token: string, id: string, decision: string) => call(`/v1/exchange/proposals/${id}/${decision}`, token, {});

await test('t12 an agent without a daily limit raises no cap by proposing or accepting, on REST or MCP; carol accepts it herself and her month goes on', async () => {
    const agent = await makeAgent(BASE, carol, ['exchange:read', 'exchange:write']);
    expectRefusal(await propose(agent.token, 'month', { new_cap_units: 9_000_000 }), 403, 'PURCHASE_LIMIT_NOT_SET');
    const made = await propose(bob.token, 'month', { new_cap_units: 9_000_000 });
    assert(made.status === 201, `bob proposes: ${show(made)}`);
    const id = made.body.data.proposal.proposal_id as string;
    expectRefusal(await decide(agent.token, id, 'accept'), 403, 'PURCHASE_LIMIT_NOT_SET');
    const mcp = await callTool(await openSession(BASE, agent.token), 'aimeat_exchange_proposal_decide', { proposal_id: id, decision: 'accept' });
    assert(mcp.isError && mcp.text.startsWith('PURCHASE_LIMIT_NOT_SET'), `MCP: ${mcp.text.slice(0, 200)}`);
    const before = (await contractOf(carol.token, 'month'))!;
    assert(before.budget.cap_units === 5_000_000, `the cap is carol's: ${JSON.stringify(before.budget)}`);
    const ok = await decide(carol.token, id, 'accept');
    assert(ok.status === 200 && ok.body.data.entitlement.budget.cap_units === 9_000_000, `carol accepts: ${show(ok)}`);
    assert(ok.body.data.entitlement.pricing.validUntil === before.pricing.validUntil, `the same month: ${show(ok)}`);
    assert((await invoke(carol.token, 'month')).status === 200 && await ledger() === 0, `and it is not charged again: ${await ledger()}`);
});

await test('t13 a proposal bob made on the contract carol ended does not change the one she accepted after it; one decision ends it', async () => {
    const id = (await propose(bob.token, 'each', { new_price_per_call: 9_900_000 })).body.data.proposal.proposal_id as string;
    expectRefusal(await propose(alice.token, 'each', { new_price_per_call: 1 }), 404, 'NOT_FOUND');
    const off = await call('/v1/exchange/entitlements/off', carol.token, { ext: EXT, action: 'each', mode: 'revoke' });
    assert(off.status === 200, `carol ends it: ${show(off)}`);
    assert((await accept(carol.token, 'each')).status === 201, 'and accepts the action again');
    expectRefusal(await decide(carol.token, id, 'accept'), 409, 'CONTRACT_CHANGED');
    const session = await openSession(BASE, carolAgent.token);
    const mcp = await callTool(session, 'aimeat_exchange_proposal_decide', { proposal_id: id, decision: 'accept' });
    assert(mcp.isError && mcp.text.startsWith('CONTRACT_CHANGED'), `MCP: ${mcp.text.slice(0, 200)}`);
    assert((await contractOf(carol.token, 'each'))?.price_per_call === 100_000, 'the price she accepted stands');
    assert((await decide(bob.token, id, 'withdraw')).status === 200, 'bob withdraws it');
    expectRefusal(await decide(carol.token, id, 'accept'), 404, 'NOT_FOUND');
});

await test('t14 dave pays for a month and deletes his account; a new account of his name holds no contract and pays for its own month', async () => {
    const name = `davex${stamp}`;
    const month = async (token: string) => {
        const a = await accept(token, 'month', { plan_id: 'monthly' });
        assert(a.status === 201, `accept: ${show(a)}`);
        const used = await invoke(token, 'month');
        assert(used.status === 200, `the call: ${show(used)}`);
        return (await contractOf(token, 'month'))!.budget;
    };
    const dave = await registerOwner(BASE, name);
    assert((await month(dave.token)).spent_units === 900_000, 'dave pays for the month');
    const gone = await call(`/v1/owners/${name}`, dave.token, undefined, 'DELETE');
    assert(gone.status === 200, `the account is deleted: ${show(gone)}`);
    const next = await registerOwner(BASE, name);
    assert(await contractOf(next.token, 'month') === undefined, 'the new account lists no contract');
    const budget = await month(next.token);
    assert(budget.spent_units === 900_000 && budget.calls === 1, `it pays for its own month: ${JSON.stringify(budget)}`);
});

finish();
