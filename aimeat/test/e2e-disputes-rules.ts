/**
 * @file test/e2e-disputes-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two parties of a work dispute, each through REST, the MCP tool aimeat_work_dispute and
 *   its CLI handler (security review portion 43): a person reads and answers a dispute about their own
 *   agent's work; an escalated dispute stays with the operator when the provider answers it; a new
 *   delivery keeps the output it replaces; an acceptance names the offer; the operator's list comes in
 *   pages, oldest first; the provider is told. Every write is read back by the party who needs it, and a
 *   refusal is followed by a read that shows nothing changed. The same rules at the size of a busy node and
 *   on both databases are test/unit/dispute-rules.test.ts.
 * @structure setup (operator, requester, provider and a third person, each with an agent) · dispute() · tests · finish()
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=disputes-rules
 * @version-history
 *   2026-12-26 — A third person and their agent are answered as for a code that names nothing (consumer accounts phase 3).
 *   2026-12-24 — The delivered work says until when it can be disputed (Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
 */
import { assert, expectRefusal, finish, json, test, BASE } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const STAMP = Date.now().toString(36);
const ACTION = 'disp-rules-action';
const TOOL = 'aimeat_work_dispute';
const TOLL = 10;
let op: RegisteredOwner;
let alice: RegisteredOwner;      // asks for the work, through her agent
let bob: RegisteredOwner;        // his agent does it
let carol: RegisteredOwner;      // nobody in it
let asker: McpAgent;
let worker: McpAgent;
let helper: McpAgent;            // another agent of bob
let stranger: McpAgent;          // carol's agent
let reader: McpAgent;            // bob's agent that may only read work
let helperMcp: McpSession;
let askerMcp: McpSession;
let strangerMcp: McpSession;
let readerMcp: McpSession;
let opMcp: McpSession;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string) => json(path, { headers: auth(token) });
const post = (path: string, token: string, body?: unknown) => json(path, { method: 'POST', headers: auth(token), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const balance = async (token: string) => Number((await get('/v1/wallet', token)).body.data.balance);
const show = (v: unknown) => JSON.stringify(v).slice(0, 400);
const cli = (agent: McpAgent, args: Record<string, unknown>) => {
    const def = CONNECT_CLI_TOOLS.find(t => t.name === TOOL);
    assert(def?.name === TOOL, `${TOOL} is not in the CLI dispatch table`);
    return def!.handler({ client: new AimeatClient(BASE, agent.token), config: {} as never, agentPath: 'e2e' }, args as never) as Promise<any>;
};
const thread = async (tc: string, token: string) => {
    const r = await get(`/v1/work/${tc}/dispute`, token);
    assert(r.status === 200, `thread: ${r.status} ${show(r.body)}`);
    return r.body.data;
};

/** Work alice's agent asked for and bob's agent delivered, disputed by alice's agent. */
async function dispute(reason = 'The output is wrong'): Promise<{ tc: string; id: string }> {
    const sub = await post('/v1/work', asker.token, { action_id: ACTION, provider_gaii: worker.gaii, input: { text: 'x' } });
    assert(sub.status === 201, `work: ${sub.status} ${show(sub.body)}`);
    const tc = sub.body.data.tracking_code as string;
    for (const [step, body] of [['accept', undefined], ['deliver', { output: { result: 'first' } }]] as const) {
        const r = await post(`/v1/work/${tc}/${step}`, worker.token, body);
        assert(r.status === 200, `${step}: ${r.status} ${show(r.body)}`);
    }
    // Both parties read until when it can be disputed; the refusal after that day is test/unit/dispute-window.test.ts.
    for (const token of [asker.token, worker.token]) {
        const { delivered_at: from, dispute_until: until } = (await get(`/v1/work/${tc}`, token)).body.data;
        assert(Date.parse(until) - Date.parse(from) === 30 * 86_400_000, `delivered ${from}, disputable until ${until}`);
    }
    const open = await post(`/v1/work/${tc}/dispute`, asker.token, { reason });
    assert(open.status === 201, `dispute: ${open.status} ${show(open.body)}`);
    return { tc, id: open.body.data.dispute_id as string };
}

console.log('\n=== The parties of a dispute: REST, MCP and CLI ===\n');

await test('Setup: the operator, a requester, a provider and a third person, each with an agent', async () => {
    op = await registerOwner(BASE, `drop${STAMP}`);
    assert(op.roles.includes('operator'), `the first owner must be the operator, roles ${op.roles.join(',')}`);
    alice = await registerOwner(BASE, `dralice${STAMP}`);
    bob = await registerOwner(BASE, `drbob${STAMP}`);
    carol = await registerOwner(BASE, `drcarol${STAMP}`);
    asker = await makeAgent(BASE, alice, ['*'], 'asker');
    worker = await makeAgent(BASE, bob, ['*'], 'worker');
    helper = await makeAgent(BASE, bob, ['work:read', 'work:request', 'work:accept'], 'helper');
    reader = await makeAgent(BASE, bob, ['work:read'], 'reader');
    stranger = await makeAgent(BASE, carol, ['*'], 'stranger');
    askerMcp = await openSession(BASE, asker.token, 'asker');
    helperMcp = await openSession(BASE, helper.token, 'helper');
    readerMcp = await openSession(BASE, reader.token, 'reader');
    strangerMcp = await openSession(BASE, stranger.token, 'stranger');
    opMcp = await openSession(BASE, (await makeAgent(BASE, op, ['operator:admin'])).token, 'op-admin');
    const act = await post('/v1/actions', worker.token, {
        id: ACTION, display_name: 'Dispute rules action', description: 'For the dispute rules suite',
        input_schema: { type: 'object', properties: { text: { type: 'string' } } },
        output_schema: { type: 'object', properties: { result: { type: 'string' } } },
        pricing: { toll_morsels: TOLL },
    });
    assert(act.status === 201, `action: ${act.status} ${show(act.body)}`);
    // Every work item of this suite holds 11 of the requester's morsels.
    const mint = await post('/v1/admin/mint', op.token, { gaii: asker.gaii, amount: 200 });
    assert(mint.status === 200, `mint: ${mint.status} ${show(mint.body)}`);
});

await test('The provider\'s person, signed in, is told of the dispute, reads it and answers it over REST; the requester reads the answer', async () => {
    const { tc } = await dispute('Half of it is missing');
    const notes = await get('/v1/notifications', bob.token);
    assert(notes.status === 200, `notifications: ${notes.status}`);
    const mine = JSON.stringify(notes.body.data);
    assert(mine.includes('dispute_opened') && mine.includes(tc), `no notice about ${tc}: ${mine.slice(0, 400)}`);
    assert((await thread(tc, bob.token)).messages[0].data.reason === 'Half of it is missing', 'the person does not read the reason');
    const answer = await post(`/v1/work/${tc}/counter-dispute`, bob.token, { reason: 'The order asked for this half.' });
    assert(answer.status === 200 && answer.body.data.status === 'contested', `counter: ${answer.status} ${show(answer.body)}`);
    const seen = (await thread(tc, asker.token)).messages.find((m: any) => m.event === 'counter_dispute');
    assert(seen?.data.reason === 'The order asked for this half.', `the requester reads: ${show(seen)}`);
});

await test('Another agent of the provider reads and answers over MCP; a third person\'s agent and a person are refused, and nothing changes', async () => {
    const { tc } = await dispute();
    const read = await callTool(helperMcp, TOOL, { action: 'read', tracking_code: tc });
    assert(!read.isError && read.data.status === 'open', `read: ${read.text.slice(0, 300)}`);
    const said = await callTool(helperMcp, 'aimeat_work_dispute', { action: 'counter', tracking_code: tc, reason: 'Said over MCP.' });
    assert(!said.isError, `counter: ${said.text.slice(0, 300)}`);
    const before = await thread(tc, alice.token);
    assert(before.messages.some((m: any) => m.event === 'counter_dispute' && m.data.reason === 'Said over MCP.'), `alice reads: ${show(before)}`);
    for (const action of ['read', 'accept_fault', 'escalate']) {
        const no = await callTool(strangerMcp, TOOL, { action, tracking_code: tc });
        assert(no.isError && /NOT_FOUND/.test(no.text), `${action} as a stranger: ${no.text.slice(0, 200)}`);
    }
    expectRefusal(await get(`/v1/work/${tc}/dispute`, carol.token), 404, 'NOT_FOUND');
    expectRefusal(await post(`/v1/work/${tc}/accept-fault`, carol.token), 404, 'NOT_FOUND');
    // The other party cannot make the provider's move either.
    const wrongSide = await callTool(askerMcp, TOOL, { action: 'accept_fault', tracking_code: tc });
    assert(wrongSide.isError && /ACCESS_DENIED/.test(wrongSide.text), `accept_fault as the requester: ${wrongSide.text.slice(0, 200)}`);
    const after = await thread(tc, alice.token);
    assert(after.status === 'contested' && after.messages.length === before.messages.length, `changed: ${show(after)}`);
});

await test('An agent that may only read work reads the dispute and cannot answer it; missing and foreign fields are named', async () => {
    const { tc } = await dispute();
    const read = await callTool(readerMcp, TOOL, { action: 'read', tracking_code: tc });
    assert(!read.isError && read.data.tracking_code === tc, `read: ${read.text.slice(0, 300)}`);
    const write = await callTool(readerMcp, TOOL, { action: 'escalate', tracking_code: tc });
    assert(write.isError, `escalate with work:read alone: ${write.text.slice(0, 200)}`);
    for (const [args, word] of [[{ action: 'counter', tracking_code: tc }, 'reason'], [{ action: 'withdraw', tracking_code: tc, offer: 1 }, 'offer']] as const) {
        const no = await callTool(askerMcp, TOOL, args);
        assert(no.isError && /INVALID_INPUT/.test(no.text) && no.text.includes(word), `${show(args)}: ${no.text.slice(0, 300)}`);
    }
    const t = await thread(tc, alice.token);
    assert(t.status === 'open' && t.messages.length === 1, `changed: ${show(t)}`);
});

await test('The CLI handler: the provider delivers again and the requester reads both outputs, then accepts the new one', async () => {
    const { tc } = await dispute();
    const again = await cli(helper, { action: 'redeliver', tracking_code: tc, output: { result: 'second' } });
    assert(again.ok === true, `redeliver: ${show(again)}`);
    const read = await cli(asker, { action: 'read', tracking_code: tc });
    const entry = read.data?.messages?.find((m: any) => m.event === 're_delivery');
    assert(entry?.data.replaced_output?.result === 'first', `the replaced output: ${show(read)}`);
    const work = await get(`/v1/work/${tc}`, asker.token);
    assert(work.body.data.output?.result === 'second', `the work's output: ${show(work.body.data)}`);
    const opSees = (await thread(tc, op.token)).messages.find((m: any) => m.event === 're_delivery');
    assert(opSees?.data.replaced_output?.result === 'first', `the operator reads: ${show(opSees)}`);
    const taken = await cli(asker, { action: 'accept_redelivery', tracking_code: tc });
    assert(taken.ok === true, `accept_redelivery: ${show(taken)}`);
    // The dispute ended: a delivery after it is refused, and the accepted output stays.
    const late = await cli(helper, { action: 'redeliver', tracking_code: tc, output: { result: 'third' } });
    assert(late.ok === false && late.error.code === 'DISPUTE_CLOSED', `a late delivery: ${show(late)}`);
    assert((await get(`/v1/work/${tc}`, asker.token)).body.data.output?.result === 'second', 'a refused delivery changed the output');
    const bad = await cli(asker, { action: 'counter', tracking_code: tc });
    assert(bad.ok === false && bad.error.code === 'INVALID_INPUT', `a missing reason: ${show(bad)}`);
});

await test('An acceptance names the offer: a lowered offer is refused over MCP, and the one that is read is taken once', async () => {
    const { tc } = await dispute();
    const a0 = await balance(asker.token);
    const w0 = await balance(bob.token);
    const high = await callTool(helperMcp, TOOL, { action: 'offer_partial', tracking_code: tc, refund_morsels: 8 });
    assert(!high.isError && typeof high.data.offer.number === 'number', `offer: ${high.text.slice(0, 300)}`);
    const low = await callTool(helperMcp, TOOL, { action: 'offer_partial', tracking_code: tc, refund_morsels: 2 });
    assert(!low.isError, `offer: ${low.text.slice(0, 300)}`);
    const old = await callTool(askerMcp, TOOL, { action: 'accept_partial', tracking_code: tc, offer: high.data.offer.number });
    assert(old.isError && /OFFER_CHANGED/.test(old.text), `the first offer: ${old.text.slice(0, 200)}`);
    expectRefusal(await post(`/v1/work/${tc}/accept-partial`, asker.token), 409, 'OFFER_CHANGED');
    assert(await balance(asker.token) === a0, 'a refused acceptance moved morsels');
    const read = await callTool(askerMcp, TOOL, { action: 'read', tracking_code: tc });
    assert(read.data.open_offer?.number === low.data.offer.number && read.data.open_offer.refund_morsels === 2, `open offer: ${show(read.data.open_offer)}`);
    const taken = await callTool(askerMcp, TOOL, { action: 'accept_partial', tracking_code: tc, offer: read.data.open_offer.number });
    assert(!taken.isError && taken.data.refund_morsels === 2, `accept: ${taken.text.slice(0, 300)}`);
    assert(await balance(asker.token) - a0 === 2 && w0 - await balance(bob.token) === 2, 'the balances do not show the 2 that were accepted');
    expectRefusal(await post(`/v1/work/${tc}/accept-partial`, asker.token, { offer: low.data.offer.number }), 404, 'DISPUTE_CLOSED');
    assert(await balance(asker.token) - a0 === 2, 'a second acceptance moved morsels');
});

await test('Use kept: one offer that did not change is accepted without its number, and an offer that is not a number is refused', async () => {
    const { tc } = await dispute();
    const a0 = await balance(asker.token);
    const offer = await post(`/v1/work/${tc}/offer-partial`, worker.token, { refund_morsels: 3 });
    assert(offer.status === 200, `offer: ${offer.status} ${show(offer.body)}`);
    expectRefusal(await post(`/v1/work/${tc}/accept-partial`, asker.token, { offer: 'the last' }), 400, 'VALIDATION_ERROR');
    assert((await thread(tc, asker.token)).status !== 'resolved', 'a refused acceptance closed the dispute');
    const taken = await post(`/v1/work/${tc}/accept-partial`, asker.token);
    assert(taken.status === 200 && taken.body.data.refund_morsels === 3, `accept: ${taken.status} ${show(taken.body)}`);
    assert(await balance(asker.token) - a0 === 3, 'the 3 morsels did not come back');
});

await test('An escalated dispute stays with the operator when the provider answers it, and the operator reads the answer and rules', async () => {
    const { tc, id } = await dispute();
    const up = await callTool(askerMcp, TOOL, { action: 'escalate', tracking_code: tc });
    assert(!up.isError && up.data.status === 'escalated', `escalate: ${up.text.slice(0, 300)}`);
    const said = await post(`/v1/work/${tc}/counter-dispute`, bob.token, { reason: 'I followed the order.' });
    assert(said.status === 200 && said.body.data.status === 'escalated', `counter: ${said.status} ${show(said.body)}`);
    const list = await get('/v1/admin/disputes?limit=200', op.token);
    assert(list.body.data.disputes.some((d: any) => d.id === id), 'the dispute left the operator\'s list');
    const one = await get(`/v1/admin/disputes/${id}`, op.token);
    assert(one.body.data.entries.some((e: any) => e.event === 'counter_dispute' && e.data.reason === 'I followed the order.'), `entries: ${show(one.body.data.entries)}`);
    assert(one.body.data.chain.whole === true, `chain: ${show(one.body.data.chain)}`);
    const told = JSON.stringify((await get('/v1/notifications', bob.token)).body.data);
    assert(told.includes('dispute_escalated'), 'the provider was not told of the escalation');
    const b0 = await balance(bob.token);
    const ruled = await post(`/v1/admin/disputes/${id}/rule`, op.token, { ruling: 'provider_wins', distribution: {}, reason: 'As ordered' });
    assert(ruled.status === 200, `rule: ${ruled.status} ${show(ruled.body)}`);
    assert(await balance(bob.token) === b0 && (await thread(tc, bob.token)).status === 'resolved', 'a ruling for the provider moved morsels, or the provider does not see it');
});

await test('The operator\'s list in pages over REST and MCP: oldest first, each dispute once, and a wrong cursor is refused', async () => {
    const made: string[] = [];
    for (let i = 0; i < 3; i++) {
        const d = await dispute();
        made.push(d.id);
        assert((await post(`/v1/work/${d.tc}/escalate`, asker.token)).status === 200, `escalate ${i}`);
    }
    const viaRest: any[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
        const page: any = await get(`/v1/admin/disputes?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, op.token);
        assert(page.status === 200 && page.body.data.disputes.length <= 2, `page: ${page.status} ${show(page.body)}`);
        viaRest.push(...page.body.data.disputes);
        cursor = page.body.data.next_cursor ?? null;
        assert(viaRest.length < 500, 'the pages do not end');
    }
    const ids = viaRest.map(d => d.id);
    assert(new Set(ids).size === ids.length, 'a dispute is on two pages');
    assert(sameJson(ids.filter(x => made.includes(x)), made), `order: ${show(ids)}`);
    const viaMcp: string[] = [];
    let next: string | undefined;
    do {
        const page = await callTool(opMcp, 'aimeat_admin_disputes', { limit: 2, ...(next ? { cursor: next } : {}) });
        assert(!page.isError, `page over MCP: ${page.text.slice(0, 300)}`);
        viaMcp.push(...page.data.disputes.map((d: any) => d.id));
        next = page.data.next_cursor ?? undefined;
    } while (next && viaMcp.length < 500);
    assert(sameJson(viaMcp, ids), `REST and MCP differ: ${show(viaMcp)}`);
    for (const q of ['limit=0', 'limit=201', 'cursor=nonsense']) expectRefusal(await get(`/v1/admin/disputes?${q}`, op.token), 400, 'INVALID_INPUT');
});

finish();
