/**
 * @file test/e2e-exchange-contract-life.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What happens to an EXCHANGE contract from its acceptance to its end (security review portion
 *   36, coherence C3 to C6, C9, C10, C12 and F-f3ab27aead). bob sells an extension action and the work of his
 *   agent; carol buys, herself and with her agents. A price change says what it ends before it is accepted. A
 *   replaced contract stays in the past contracts of both, whichever of their principals made it. A contract
 *   that ends tells both parties once. Agent work goes on after its listing is taken down, and the seller has
 *   a way to end a contract in which nothing paid is left. No new contract that costs money is made with a
 *   closed account. A team's lead decides again when an agent raises what may be spent. A task is started
 *   only when its delivery can be paid.
 * @structure t01 setup · t02-t03 a new price and the paid period (C4) · t04 past contracts (C6, C9) ·
 *   t05 the end is told (C5) · t06-t08 the seller ends a contract (C3) · t09-t11 agent work: the listing,
 *   the open tasks and the agent's limit · t12 the closed seller (C10) · t13-t15 the team's lead (C12) ·
 *   t16 the seller ends a contract with its paid term
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=exchange-contract-life
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';
import { ownerToken, registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
interface Answer { status: number; body: Body }
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const stamp = Date.now().toString(36).slice(-6);
const EXT = `tide${stamp}`;

const call = (path: string, token: string | null, body?: unknown, method?: string): Promise<Answer> => json<Body>(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 500)}`;

console.log('\n=== EXCHANGE contract life E2E ===\n');

let op!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, dave!: RegisteredOwner;
let bobAgent!: McpAgent, writer!: McpAgent, carolAgent!: McpAgent, teamAgent!: McpAgent;
let bobMcp!: McpSession;
let workOffering = '', teamId = '';

const contracts = async (token: string): Promise<Body[]> => (await call('/v1/exchange/entitlements', token)).body.data.entitlements as Body[];
const contractOf = async (token: string, action: string, ext = EXT): Promise<Body | undefined> => (await contracts(token)).find(e => e.ext === ext && e.action === action);
const invoke = (token: string, action: string) => call(`/v1/ext/${EXT}/${action}`, token, {});
const accept = (token: string, action: string, over: Body = {}) => call('/v1/exchange/entitlements', token, { ext: EXT, action, contract_ref: `c-${action}`, ...over });
const propose = (token: string, buyer: string, action: string, terms: Body) =>
    call('/v1/exchange/proposals', token, { ext: EXT, action, consumer_gaii: `${buyer}@${NODE_ID}`, ...terms });
const decide = (token: string, id: string, decision: string) => call(`/v1/exchange/proposals/${id}/${decision}`, token, {});
const end = (token: string, consumer: string, action: string, ext = EXT) => call('/v1/exchange/provider/entitlements/end', token, { consumer, ext, action });
const messages = async (token: string): Promise<string> => JSON.stringify((await call('/v1/messages/inbox', token)).body.data);
const endedEvents = async (token: string, id: string): Promise<number> =>
    ((await call('/v1/account/events?limit=200', token)).body.data.events as Body[]).filter(e => e.kind === 'contract_ended' && e.subject === id).length;
const startWork = (token: string, note = '') => call('/v1/exchange/work', token, { offering_id: workOffering, input: { text: 'a' }, note });
const workOf = async (token: string, role: string): Promise<Body[]> => (await call(`/v1/exchange/work?role=${role}`, token)).body.data.work as Body[];
const WORK_EXT = () => `agentwork:${bob.name}/${writer.name}`;

await test('t01 setup: bob sells three actions and his agent\'s work; carol and dave buy', async () => {
    op = await registerOwner(BASE, `opl${stamp}`);
    bob = await registerOwner(BASE, `bobl${stamp}`);
    carol = await registerOwner(BASE, `caroll${stamp}`);
    dave = await registerOwner(BASE, `davel${stamp}`);
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'tide', author: 'bob' },
        actions: [
            { id: 'each', method: 'POST', path: '/each', script: 'tide', commercial: { payMoney: { amount: 100_000, currency: 'EUR' } } },
            { id: 'free', method: 'POST', path: '/free', script: 'tide', tollMorsels: 1 },
            {
                id: 'pack', method: 'POST', path: '/pack', script: 'tide',
                commercial: { payMoney: { amount: 100_000, currency: 'EUR' }, plans: [{ id: 'three', model: 'bundle', blockSize: 3, blockPrice: 300_000 }] },
            },
            {
                id: 'month', method: 'POST', path: '/month', script: 'tide',
                commercial: { payMoney: { amount: 100_000, currency: 'EUR' }, plans: [{ id: 'monthly', model: 'subscription', periodSeconds: 2_592_000, periodPrice: 900_000, callsPerWindow: 50, windowSeconds: 3600 }] },
            },
        ],
        config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    const inst = await call('/v1/extensions', bob.token, { manifest, scripts: { tide: 'export default async function(){ return { tide: 1 }; }' } });
    assert(inst.status === 201, `install ${show(inst)}`);
    assert((await call(`/v1/extensions/${EXT}/activate`, bob.token, {})).status === 200, 'activate');
    bobAgent = await makeAgent(BASE, bob, ['exchange:read', 'exchange:write']);
    writer = await makeAgent(BASE, bob, ['exchange:read', 'exchange:write'], `writer${stamp}`);
    carolAgent = await makeAgent(BASE, carol, ['exchange:read', 'exchange:write', 'exchange:invoke', 'ext:invoke']);
    teamAgent = await makeAgent(BASE, dave, ['exchange:read', 'exchange:write', 'exchange:invoke', 'ext:invoke']);
    bobMcp = await openSession(BASE, bobAgent.token, 'contract-life');
    for (const [owner, agent] of [[carol, carolAgent], [dave, teamAgent]] as const) {
        const set = await call(`/v1/agents/${agent.name}/purchase-limit`, owner.token, { currency: 'EUR', per_day: 5 }, 'PUT');
        assert(set.status === 200, `limit: ${show(set)}`);
    }
    const listed = await call('/v1/exchange/offerings', bob.token, {
        kind: 'agent-work', agent_name: writer.name, task_type: 'draft', title: 'A draft', price_money: { amount: 200_000, currency: 'EUR' },
        input_schema: { type: 'object', properties: { text: { type: 'string' } } }, output_schema: { type: 'object', properties: { draft: { type: 'string' } } },
        usage_terms: { derivatives: true, resale: false, attribution: true },
    });
    assert(listed.status === 201, `listing: ${show(listed)}`);
    workOffering = listed.body.data.offering.offeringId as string;
});

let priceProposal = '';
await test('t02 bob proposes a price per call on carol\'s paid month: the proposal and her message say that the month ends', async () => {
    assert((await accept(carol.token, 'month', { plan_id: 'monthly' })).status === 201, 'carol accepts the month');
    assert((await invoke(carol.token, 'month')).status === 200, 'and pays for it with her first call');
    const until = (await contractOf(carol.token, 'month'))!.pricing.validUntil as string;
    const made = await propose(bob.token, carol.name, 'month', { new_price_per_call: 50_000 });
    assert(made.status === 201, `proposed: ${show(made)}`);
    priceProposal = made.body.data.proposal.proposal_id as string;
    assert(made.body.data.proposal.gives_up?.valid_until === until, `bob reads what it ends: ${JSON.stringify(made.body.data.proposal)}`);
    const seen = ((await call('/v1/exchange/proposals', carol.token)).body.data.proposals as Body[]).find(p => p.proposal_id === priceProposal)!;
    assert(seen.gives_up?.valid_until === until, `carol reads the same: ${JSON.stringify(seen)}`);
    const told = await messages(carol.token);
    assert(told.includes(until.slice(0, 10)) && told.includes('nothing of it is paid back'), `her message names the date: ${told.slice(0, 600)}`);
    const cap = await propose(bob.token, carol.name, 'month', { new_cap_units: 8_000_000 });
    assert(cap.status === 201 && cap.body.data.proposal.gives_up === null, `a new budget ends nothing: ${show(cap)}`);
    assert((await decide(bob.token, cap.body.data.proposal.proposal_id, 'withdraw')).status === 200, 'withdrawn');
});

await test('t03 carol accepts it: the contract says which period ended, and the past contract keeps it', async () => {
    const until = (await contractOf(carol.token, 'month'))!.pricing.validUntil as string;
    const ok = await decide(carol.token, priceProposal, 'accept');
    assert(ok.status === 200 && ok.body.data.entitlement.replaced_plan?.valid_until === until, `the answer: ${show(ok)}`);
    const now = (await contractOf(carol.token, 'month'))!;
    assert(now.price_per_call === 50_000 && now.pricing.model === 'per_call' && now.replaced_plan?.valid_until === until, `her list: ${JSON.stringify(now)}`);
    const past = (await call('/v1/exchange/entitlements/history', carol.token)).body.data.history as Body[];
    assert(past.some(h => h.action === 'month' && h.pricing.validUntil === until), 'the past contract has the period she paid for');
});

await test('t04 other terms accepted on one contract leave the old ones in the past contracts, also those of an agent', async () => {
    // carol's agent accepts the same terms twice, and on another action a price per call and then the month.
    assert((await accept(carolAgent.token, 'each')).status === 201, 'the agent accepts a price per call');
    for (let i = 0; i < 2; i++) assert((await invoke(carolAgent.token, 'each')).status === 200, `call ${i + 1}`);
    const same = await accept(carolAgent.token, 'each');
    assert(same.status === 201, `the same terms again: ${show(same)}`);
    const past = async (token: string, side = 'entitlements') => ((await call(`/v1/exchange/${side}/history`, token)).body.data.history as Body[]).filter(h => h.action === 'month' && h.consumer_gaii === carolAgent.gaii);
    assert((await contractOf(carol.token, 'each'))!.budget.calls === 2, 'the same terms go on with the meter');
    assert((await accept(carolAgent.token, 'month')).status === 201, 'the agent accepts a price per call on the other action');
    assert((await invoke(carolAgent.token, 'month')).status === 200, 'and pays for one call');
    const other = await accept(carolAgent.token, 'month', { plan_id: 'monthly' });
    assert(other.status === 201 && other.body.data.entitlement.pricing.model === 'subscription', `and then the month: ${show(other)}`);
    for (const [who, rows] of [['the agent', await past(carolAgent.token)], ['carol', await past(carol.token)], ['bob', await past(bob.token, 'provider')], ['bob\'s agent', await past(bobAgent.token, 'provider')]] as const) {
        assert(rows.length === 1 && rows[0].pricing.model === 'per_call' && rows[0].price_per_call === 100_000 && rows[0].budget.calls >= 1, `${who} reads the contract that was replaced: ${JSON.stringify(rows).slice(0, 400)}`);
    }
    const each = ((await call('/v1/exchange/entitlements/history', carol.token)).body.data.history as Body[]).filter(h => h.action === 'each');
    assert(each.length === 0, `the same terms accepted again are no past contract: ${JSON.stringify(each).slice(0, 300)}`);
});

await test('t05 carol ends a contract: both have one event that says so, and a second time adds none', async () => {
    const id = (await contractOf(carol.token, 'month'))!.entitlement_id as string;
    for (let i = 0; i < 2; i++) {
        const off = await call('/v1/exchange/entitlements/off', carol.token, { ext: EXT, action: 'month', mode: 'revoke' });
        assert(off.status === 200, `off ${i + 1}: ${show(off)}`);
    }
    assert((await contractOf(carol.token, 'month'))!.state === 'revoked', 'it is ended');
    assert(await endedEvents(carol.token, id) === 1, `carol's events: ${await endedEvents(carol.token, id)}`);
    assert(await endedEvents(bob.token, id) === 1, `bob's events: ${await endedEvents(bob.token, id)}`);
});

await test('t06 bob cannot end a month that is paid: the answer says until when it runs, and the calls go on', async () => {
    assert((await accept(dave.token, 'month', { plan_id: 'monthly' })).status === 201, 'dave accepts the month');
    assert((await invoke(dave.token, 'month')).status === 200, 'and pays for it');
    const until = (await contractOf(dave.token, 'month'))!.pricing.validUntil as string;
    const no = await end(bob.token, `${dave.name}@${NODE_ID}`, 'month');
    expectRefusal(no, 409, 'CONTRACT_PAID');
    assert(no.body.error.details?.valid_until === until && no.body.error.message.includes(until.slice(0, 10)),`it names the end: ${show(no)}`);
    const mcp = await callTool(bobMcp, 'aimeat_exchange_contract_end', { consumer: `${dave.name}@${NODE_ID}`, ext: EXT, action: 'month' });
    assert(mcp.isError && mcp.text.startsWith('CONTRACT_PAID') && mcp.text.includes(until.slice(0, 10)),`MCP: ${mcp.text.slice(0, 300)}`);
    assert((await contractOf(dave.token, 'month'))!.state === 'active' && (await invoke(dave.token, 'month')).status === 200, 'dave goes on with his month');
});

await test('t07 bob ends a contract with a price per call: dave is told, his next call needs a contract, and he can make a new one', async () => {
    assert((await accept(dave.token, 'each')).status === 201, 'dave accepts a price per call');
    assert((await invoke(dave.token, 'each')).status === 200, 'one paid call');
    const id = (await contractOf(dave.token, 'each'))!.entitlement_id as string;
    const seen = await call('/v1/exchange/provider/entitlements', bob.token);
    const row = (seen.body.data.consumers as Body[]).find(c => c.action === 'each' && String(c.consumerGaii ?? c.consumer).startsWith(`${dave.name}@`));
    assert(seen.status === 200 && row, `bob's list of buyers has him: ${show(seen)}`);
    expectRefusal(await end(carol.token, `${dave.name}@${NODE_ID}`, 'each'), 404, 'NOT_FOUND');
    expectRefusal(await end(bob.token, 'someone@another-node', 'each'), 400, 'INVALID_CONSUMER');
    expectRefusal(await call('/v1/exchange/provider/entitlements/end', bob.token, { consumer: { a: 1 }, ext: EXT, action: 'each' }), 400, 'VALIDATION_ERROR');
    expectRefusal(await call('/v1/exchange/provider/entitlements/end', bob.token, { consumer: ' ', ext: EXT, action: 'each' }), 400, 'BAD_REQUEST');
    assert((await contractOf(dave.token, 'each'))!.state === 'active', 'none of these ended it');
    const done = await callTool(bobMcp, 'aimeat_exchange_contract_end', { consumer: dave.name, ext: EXT, action: 'each' });
    assert(!done.isError, `bob's agent ends it: ${done.text.slice(0, 300)}`);
    assert((await contractOf(dave.token, 'each'))!.state === 'revoked', 'it is ended');
    assert((await messages(dave.token)).includes('ended your contract'), 'dave has a message');
    assert(await endedEvents(dave.token, id) === 1 && await endedEvents(bob.token, id) === 1, 'and one event each');
    expectRefusal(await invoke(dave.token, 'each'), 402, 'ENTITLEMENT_INACTIVE');
    const again = await end(bob.token, dave.name, 'each');
    assert(again.status === 200 && again.body.data.already_ended === true, `ended already: ${show(again)}`);
    assert((await accept(dave.token, 'each')).status === 201 && (await invoke(dave.token, 'each')).status === 200, 'a new contract works');
});

await test('t08 the list of buyers comes a page at a time and only for the seller', async () => {
    const all = (await call('/v1/exchange/provider/entitlements', bob.token)).body.data as Body;
    assert(all.total >= 3 && all.consumers.length === all.total, `all: ${JSON.stringify(all).slice(0, 300)}`);
    const one = (await call('/v1/exchange/provider/entitlements?limit=1&offset=1', bobAgent.token)).body.data as Body;
    assert(one.consumers.length === 1 && one.total === all.total && one.next_offset === 2, `one: ${JSON.stringify(one).slice(0, 300)}`);
    const mcp = await callTool(bobMcp, 'aimeat_exchange_consumers', { limit: 1 });
    assert(!mcp.isError && mcp.data.total === all.total && mcp.data.consumers.length === 1, `his agent over MCP: ${mcp.text.slice(0, 300)}`);
    assert((await call('/v1/exchange/provider/entitlements', dave.token)).body.data.total === 0, 'dave sells nothing');
    // An agent of the seller that holds neither exchange word reads no buyers and ends no contract.
    const other = await makeAgent(BASE, bob, ['memory:read'], `other${stamp}`);
    const read = await call('/v1/exchange/provider/entitlements', other.token);
    expectRefusal(read, 403);
    const stopped = await call('/v1/exchange/provider/entitlements/end', other.token, { consumer: `${carol.name}@${NODE_ID}`, ext: EXT, action: 'pack' }, 'POST');
    expectRefusal(stopped, 403);
    assert((await call('/v1/exchange/provider/entitlements', bob.token)).body.data.total === all.total, 'every contract is still there');
});

await test('t09 agent work: a budget for two tasks starts two, the third is refused before the work is done, and both are paid on delivery', async () => {
    const a = await call('/v1/exchange/entitlements', carol.token, { offering_id: workOffering, cap_units: 400_000 });
    assert(a.status === 201, `carol's contract: ${show(a)}`);
    const first = await startWork(carol.token), second = await startWork(carol.token);
    assert(first.status === 201 && second.status === 201, `two tasks: ${show(first)} ${show(second)}`);
    const third = await startWork(carol.token);
    expectRefusal(third, 402, 'BUDGET_EXHAUSTED');
    assert((await workOf(carol.token, 'consumer')).length === 2, 'the third is not stored');
    for (const w of [first, second]) {
        const done = await call(`/v1/exchange/work/${w.body.data.work.work_id}/deliver`, writer.token, { output: { draft: 'a' } });
        assert(done.status === 200 && done.body.data.work.state === 'delivered', `delivery: ${show(done)}`);
    }
    assert((await contractOf(carol.token, 'draft', WORK_EXT()))!.budget.spent_units === 400_000, 'both are paid');
});

await test('t10 the listing is taken down: carol\'s contract goes on, a new buyer cannot sign, and only the parties read the listing', async () => {
    assert((await call('/v1/exchange/entitlements', carol.token, { offering_id: workOffering, cap_units: 2_000_000 })).status === 201, 'carol raises her budget');
    const down = await call(`/v1/exchange/offerings/${workOffering}`, bob.token, undefined, 'DELETE');
    assert(down.status === 200, `taken down: ${show(down)}`);
    const w = await startWork(carol.token);
    assert(w.status === 201, `carol starts a task: ${show(w)}`);
    const done = await call(`/v1/exchange/work/${w.body.data.work.work_id}/deliver`, bob.token, { output: { draft: 'b' } });
    assert(done.status === 200, `bob delivers it: ${show(done)}`);
    expectRefusal(await call('/v1/exchange/entitlements', dave.token, { offering_id: workOffering }), 404, 'NOT_FOUND');
    expectRefusal(await startWork(dave.token), 404, 'NOT_FOUND');
    const url = `/v1/exchange/offerings/${workOffering}`;
    for (const [who, token] of [['a visitor', null], ['dave', dave.token]] as const) {
        const seen = await call(url, token);
        assert(seen.status === 200 && sameJson(seen.body.data, { offering: { offeringId: workOffering, state: 'delisted' } }),
            `${who} reads that it is taken down and nothing more: ${show(seen)}`);
        for (const path of ['/odps', '/odps.yaml']) expectRefusal(await call(url + path, token), 404, 'NOT_FOUND');
    }
    for (const [who, token] of [['carol', carol.token], ['bob', bob.token]] as const) {
        const seen = await call(url, token);
        assert(seen.status === 200 && !!seen.body.data.call_recipe && !!seen.body.data.capability, `${who} reads how to use it: ${show(seen)}`);
    }
    const over = await end(bob.token, carol.name, 'draft', WORK_EXT());
    assert(over.status === 200, `bob ends the contract, nothing paid is left: ${show(over)}`);
    expectRefusal(await startWork(carol.token), 404, 'NOT_FOUND');
});

await test('t11 an agent whose owner took its daily limit away starts no task that costs money; its owner still does', async () => {
    const back = await call('/v1/exchange/offerings', bob.token, {
        kind: 'agent-work', agent_name: writer.name, task_type: 'draft', price_money: { amount: 200_000, currency: 'EUR' },
        input_schema: { type: 'object', properties: { text: { type: 'string' } } }, output_schema: { type: 'object', properties: { draft: { type: 'string' } } },
        usage_terms: { derivatives: true, resale: false, attribution: true },
    });
    assert(back.status === 201, `listed again: ${show(back)}`);
    workOffering = back.body.data.offering.offeringId as string;
    assert((await call('/v1/exchange/entitlements', carolAgent.token, { offering_id: workOffering })).status === 201, 'the agent accepts');
    const inside = await startWork(carolAgent.token);
    assert(inside.status === 201, `with a limit it starts: ${show(inside)}`);
    const none = await call(`/v1/agents/${carolAgent.name}/purchase-limit`, carol.token, { currency: 'EUR', per_day: null }, 'PUT');
    assert(none.status === 200, `the limit is taken away: ${show(none)}`);
    const before = (await workOf(carol.token, 'consumer')).length;
    expectRefusal(await startWork(carolAgent.token), 403, 'PURCHASE_LIMIT_NOT_SET');
    assert((await workOf(carol.token, 'consumer')).length === before, 'nothing was started');
});

await test('t12 bob\'s account is closed: no new contract that costs money, by an acceptance or a proposal; a free one is made', async () => {
    const paid = await propose(bob.token, dave.name, 'each', { new_price_per_call: 90_000 });
    assert(paid.status === 201, `a proposal from before: ${show(paid)}`);
    const off = await call(`/v1/admin/owners/${bob.name}/disable`, op.token, {});
    assert(off.status === 200, `closed: ${show(off)}`);
    try {
        const before = (await contracts(carol.token)).length;
        expectRefusal(await accept(carol.token, 'each'), 403, 'ACCOUNT_DISABLED');
        expectRefusal(await call('/v1/exchange/entitlements', dave.token, { offering_id: workOffering }), 403, 'ACCOUNT_DISABLED');
        expectRefusal(await decide(dave.token, paid.body.data.proposal.proposal_id, 'accept'), 403, 'ACCOUNT_DISABLED');
        assert((await contracts(carol.token)).length === before, 'no contract was written');
        assert((await contractOf(dave.token, 'each'))!.price_per_call === 100_000, 'dave\'s price is as it was');
        const open = ((await call('/v1/exchange/proposals', dave.token)).body.data.proposals as Body[]).find(p => p.proposal_id === paid.body.data.proposal.proposal_id)!;
        assert(open.status === 'pending', `the proposal stays open: ${open.status}`);
        const gratis = await accept(dave.token, 'free');
        assert(gratis.status === 201, `a free action is accepted: ${show(gratis)}`);
    } finally {
        const on = await call(`/v1/admin/owners/${bob.name}/enable`, op.token, {});
        assert(on.status === 200, `opened again: ${show(on)}`);
        bob = { ...bob, token: await ownerToken(BASE, bob.name) };
    }
    assert((await decide(dave.token, paid.body.data.proposal.proposal_id, 'accept')).status === 200, 'and the same acceptance passes');
});

const raise = (token: string, terms: Body) => call('/v1/exchange/proposals', token, { ext: EXT, action: 'free', consumer_gaii: teamAgent.gaii, ...terms });
await test('t13 dave\'s agent works for his team: a higher budget waits for a lead, a lower one does not, and dave is never held', async () => {
    const made = await call('/v1/teams/setup', dave.token, { dry_run: false, teams: [{ name: `Tide ${stamp}`, language: 'en', approval_gate: true }] });
    assert(made.status === 201, `team: ${show(made)}`);
    teamId = made.body.data.teams[0].organism_id as string;
    const status = (await call(`/v1/teams/status?organism_id=${teamId}`, dave.token)).body.data.teams[0] as Body;
    assert(status.approval_gate === true, `the gate is on: ${JSON.stringify(status).slice(0, 300)}`);
    assert((await call('/v1/exchange/entitlements', dave.token, { ext: EXT, action: 'free', contract_ref: 'c-free', cap_units: 50 })).status === 201, 'dave has a contract with a budget');
    const place = await call(`/v1/agents/${teamAgent.name}/workplace`, dave.token, { organism_id: teamId, workspace_id: status.workspaces.shared }, 'PUT');
    assert(place.status === 200, `workplace: ${show(place)}`);
    const held = await raise(teamAgent.token, { new_cap_units: 5_000 });
    expectRefusal(held, 403, 'TEAM_APPROVAL_REQUIRED');
    assert(!!held.body.error.details?.approval_id, `it names the approval: ${show(held)}`);
    assert(!((await call('/v1/exchange/proposals', bob.token)).body.data.proposals as Body[]).some(p => p.new_cap_units === 5_000), 'no proposal was made');
    const lower = await raise(teamAgent.token, { new_cap_units: 20 });
    assert(lower.status === 201, `a lower budget: ${show(lower)}`);
    const own = await raise(dave.token, { new_cap_units: 60 });
    assert(own.status === 201, `dave himself: ${show(own)}`);
    const yes = await call(`/v1/organisms/${teamId}/approvals/${held.body.error.details.approval_id}`, dave.token, { decision: 'approve' });
    assert(yes.status === 200, `approved: ${show(yes)}`);
    const now = await raise(teamAgent.token, { new_cap_units: 5_000 });
    assert(now.status === 201, `the same call then passes: ${show(now)}`);
    expectRefusal(await raise(teamAgent.token, { new_cap_units: 6_000 }), 403, 'TEAM_APPROVAL_REQUIRED');
});

await test('t14 bob proposes a higher price: dave\'s agent waits for the lead with the proposal still open, on REST and MCP', async () => {
    const made = await propose(bob.token, dave.name, 'each', { new_price_per_call: 300_000 });
    assert(made.status === 201, `bob proposes: ${show(made)}`);
    const id = made.body.data.proposal.proposal_id as string;
    const held = await decide(teamAgent.token, id, 'accept');
    expectRefusal(held, 403, 'TEAM_APPROVAL_REQUIRED');
    const mcp = await callTool(await openSession(BASE, teamAgent.token, 'contract-life-team'), 'aimeat_exchange_proposal_decide', { proposal_id: id, decision: 'accept' });
    assert(mcp.isError && mcp.text.startsWith('TEAM_APPROVAL_REQUIRED'), `MCP: ${mcp.text.slice(0, 200)}`);
    assert((await contractOf(dave.token, 'each'))!.price_per_call === 90_000, 'the price is as it was');
    const yes = await call(`/v1/organisms/${teamId}/approvals/${held.body.error.details.approval_id}`, dave.token, { decision: 'approve' });
    assert(yes.status === 200, `approved: ${show(yes)}`);
    const ok = await decide(teamAgent.token, id, 'accept');
    assert(ok.status === 200 && ok.body.data.entitlement.price_per_call === 300_000, `then it is accepted once: ${show(ok)}`);
});

await test('t15 bob proposes a lower price: dave\'s agent accepts it with no approval', async () => {
    const made = await propose(bob.token, teamAgent.gaii.split('@')[0], 'each', { new_price_per_call: 80_000 });
    assert(made.status === 201, `bob proposes: ${show(made)}`);
    const ok = await decide(teamAgent.token, made.body.data.proposal.proposal_id, 'accept');
    assert(ok.status === 200 && ok.body.data.entitlement.price_per_call === 80_000, `accepted: ${show(ok)}`);
    assert((await invoke(teamAgent.token, 'each')).status === 200, 'and the contract works');
});

await test('t16 bob ends carol\'s paid block with its term: she is told, uses it to the end, pays for no new one, and can start again', async () => {
    const at = { consumer: carol.name, ext: EXT, action: 'pack' };
    const endAt = (token: string, when: string) => call('/v1/exchange/provider/entitlements/end', token, { ...at, when });
    assert((await accept(carol.token, 'pack', { plan_id: 'three' })).status === 201, 'carol accepts the block');
    assert((await invoke(carol.token, 'pack')).status === 200, 'and pays for it with her first call');
    const spent = (await contractOf(carol.token, 'pack'))!.budget.spent_units as number;
    assert(spent === 300_000, `the block is paid: ${spent}`);
    expectRefusal(await endAt(bob.token, 'now'), 409, 'CONTRACT_PAID');
    expectRefusal(await endAt(bob.token, 'later'), 400, 'VALIDATION_ERROR');
    expectRefusal(await endAt(dave.token, 'term_ends'), 404, 'NOT_FOUND');
    assert((await contractOf(carol.token, 'pack'))!.ends_with_term === undefined, 'nothing of this set an end');
    // t12 closed bob's account and with it his agents' sessions: a new agent speaks for him here.
    const bobNow = await openSession(BASE, (await makeAgent(BASE, bob, ['exchange:read', 'exchange:write'], `ender${stamp}`)).token, 'contract-life-end');
    const set = await callTool(bobNow, 'aimeat_exchange_contract_end', { ...at, when: 'term_ends' });
    assert(!set.isError && set.data.state === 'active' && set.data.ends_with_term?.calls_remaining === 2, `bob's agent over MCP: ${set.text.slice(0, 300)}`);
    assert((await contractOf(carol.token, 'pack'))!.ends_with_term?.calls_remaining === 2, 'carol reads it in her contracts');
    assert((await messages(carol.token)).includes('you have 2 paid calls left'), 'and has a message');
    const kept = await endAt(bob.token, 'keep');
    assert(kept.status === 200 && kept.body.data.ends_with_term === null, `taken back: ${show(kept)}`);
    assert((await contractOf(carol.token, 'pack'))!.ends_with_term === undefined, 'and carol reads that too');
    assert((await endAt(bob.token, 'term_ends')).body.data.ends_with_term?.calls_remaining === 2, 'and set again');
    const row = ((await call('/v1/exchange/provider/entitlements', bob.token)).body.data.consumers as Body[]).find(c => c.action === 'pack')!;
    assert(row.endsWithTerm === true && row.paidLeft?.callsRemaining === 2, `bob's list: ${JSON.stringify(row).slice(0, 300)}`);
    for (let i = 0; i < 2; i++) assert((await invoke(carol.token, 'pack')).status === 200, `paid call ${i + 2} works`);
    expectRefusal(await invoke(carol.token, 'pack'), 402, 'ENTITLEMENT_INACTIVE');
    const over = (await contractOf(carol.token, 'pack'))!;
    assert(over.state === 'revoked' && over.budget.spent_units === spent, `ended, and charged for one block: ${JSON.stringify(over.budget)}`);
    expectRefusal(await endAt(bob.token, 'keep'), 409, 'CONTRACT_ENDED');
    assert((await endAt(bob.token, 'now')).body.data.already_ended === true, 'it has ended already');
    assert((await accept(carol.token, 'pack', { plan_id: 'three' })).status === 201 && (await invoke(carol.token, 'pack')).status === 200, 'a new contract works');
    assert((await contractOf(carol.token, 'pack'))!.ends_with_term === undefined, 'with no end on it');
});

finish();
