/**
 * @file test/e2e-team-handovers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work goes from one team to another: the receiving lead writes the terms, the sender answers
 *   each one, the work comes back with a reason, is corrected and sent again, is taken by a named member,
 *   and the sender reads how it ended. Every step is read back by the person who needs it, over REST, the
 *   node MCP and the CLI handler; the refusals are followed by a read. The rules in detail are
 *   test/unit/team-handovers.test.ts.
 * @structure h01..h11 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=team-handovers
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
const TEAM_WORDS = ['organism:write', 'organism:read', 'organism:invite', 'memory:read', 'memory:write'];

console.log('\n=== Team handovers E2E (send, return, take, done) ===\n');

let alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, outsider!: RegisteredOwner;
let aliceAi!: McpSession, bobAi!: McpSession, carolAgent!: { token: string };
let sales = '', delivery = '', matter = '', work = '';
let contact = '', budget = '';

const base = (org: string) => `/v1/teams/${org}/handovers`;
const read = (org: string, who: { token: string }, tail = '') => json(`${base(org)}${tail}`, { headers: auth(who.token) });
const view = async (org: string, who: { token: string }, tail = '') => (await read(org, who, tail)).body.data;
const post = (org: string, tail: string, who: { token: string }, body: unknown) => json(`${base(org)}${tail}`, { method: 'POST', headers: auth(who.token), body: JSON.stringify(body) });
const code = (r: { status: number; body: any }) => `${r.status} ${r.body.error?.code}`;
const homeOf = async (who: { token: string }) => ((await json('/v1/home/waiting', { headers: auth(who.token) })).body.data.items as any[]).filter(i => i.kind === 'team_handover');
/** What the person's AI answers to "what waits for me": over the node's MCP, and through the CLI handler. */
const waitsFor = async (token: string) => {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_team_waiting')!;
    const viaCli = await tool.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, {} as never) as any;
    const viaMcp = await callTool(await openSession(BASE, token, 'waits'), 'aimeat_team_waiting', {});
    assert(!viaMcp.isError && sameJson(viaCli.data.to_decide, viaMcp.data.to_decide), `the two answers differ: ${JSON.stringify(viaCli).slice(0, 300)} / ${viaMcp.text.slice(0, 300)}`);
    return viaMcp.data.to_decide as any[];
};
const promptOf = async (org: string, who: { token: string }) => String((await json(`/v1/teams/${org}/prompt`, { headers: auth(who.token) })).body.data.prompt);
const told = async (who: { token: string }, kind: string) => JSON.stringify((await json('/v1/notifications', { headers: auth(who.token) })).body.data).includes(kind);
const cli = async (token: string, input: Record<string, unknown>) => {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_team_handover')!;
    return await tool.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input as never) as any;
};
const team = async (ai: McpSession, name: string, members: string[]) => {
    const r = await callTool(ai, 'aimeat_team_setup', { dry_run: false, teams: [{ name, language: 'en', members }] });
    assert(!r.isError && r.data.teams[0].problems.length === 0, `setup ${name}: ${r.text.slice(0, 200)}`);
    return r.data.teams[0].organism_id as string;
};
const checks = (state: 'met' | 'missing') => [{ term: contact, state: 'met', basis: 'The offer names Dana' }, { term: budget, state, basis: state === 'met' ? 'Signed on Monday' : 'Alice asks by Friday' }];

await test('h01 a sales team that Alice leads and a delivery team that Bob leads, with Carol in it', async () => {
    alice = await registerOwner(BASE, `hal${stamp}`, { body: { locale: 'en' } });
    bob = await registerOwner(BASE, `hbo${stamp}`, { body: { locale: 'en' } });
    carol = await registerOwner(BASE, `hca${stamp}`, { body: { locale: 'en' } });
    outsider = await registerOwner(BASE, `hou${stamp}`);
    aliceAi = await openSession(BASE, (await makeAgent(BASE, alice, TEAM_WORDS)).token, 'alice-ai');
    bobAi = await openSession(BASE, (await makeAgent(BASE, bob, TEAM_WORDS)).token, 'bob-ai');
    carolAgent = await makeAgent(BASE, carol, TEAM_WORDS);
    sales = await team(aliceAi, 'Sales team', []);
    delivery = await team(bobAi, 'Delivery team', [carol.name]);
    const joined = await json(`/v1/organisms/${delivery}/invitations/accept`, { method: 'POST', headers: auth(carol.token) });
    assert(joined.status === 200, `carol accepts: ${joined.status}`);
    const p = await callTool(aliceAi, 'aimeat_team_proposal', { action: 'propose', organism_id: sales, accept: true,
        items: [{ kind: 'open', title: 'Web shop for the harbour', detail: 'Sold on Monday' }] });
    assert(!p.isError, `propose: ${p.text.slice(0, 300)}`);
    matter = p.data.written[0].record;
    assert(code(await read(sales, alice, `?to=${delivery}`)) === '404 NO_INTAKE', 'a team that takes nothing in answers so');
});

await test('h02 Bob\'s AI writes what the team needs, and Alice\'s AI reads it by the page\'s address', async () => {
    const r = await callTool(bobAi, 'aimeat_team_handover', { action: 'intake', organism_id: delivery, on: true, takes: 'Sold projects', terms: ['The contact person is named', 'The budget is agreed'], receivers: [carol.name] });
    assert(!r.isError, `intake: ${r.text.slice(0, 300)}`);
    const seen = await callTool(aliceAi, 'aimeat_team_handover', { organism_id: sales, to: `${BASE}/v1/profile?tab=organisms&org=${delivery}#team-handovers` });
    assert(!seen.isError && seen.data.team === 'Delivery team' && seen.data.takes === 'Sold projects' && seen.data.terms.length === 2, `terms: ${seen.text.slice(0, 300)}`);
    assert(!('receivers' in seen.data), 'the sender reads who receives');
    [contact, budget] = seen.data.terms.map((t: { id: string }) => t.id);
    const own = await view(sales, alice);
    assert(own.sendable.some((m: any) => m.id === matter), `the open matter can be sent: ${JSON.stringify(own.sendable)}`);
});

await test('h03 a point without an answer stops the sending, and nothing goes', async () => {
    const r = await callTool(aliceAi, 'aimeat_team_handover', { action: 'send', organism_id: sales, to: delivery, item: matter, checks: [{ term: contact, state: 'met', basis: 'The offer' }] });
    assert(r.isError && r.text.includes('TERMS_OPEN') && r.text.includes('The budget is agreed'), `open: ${r.text.slice(0, 300)}`);
    assert((await view(delivery, bob)).incoming.length === 0 && (await view(sales, alice)).outgoing.length === 0, 'something went');
    assert((await promptOf(sales, alice)).includes('Web shop for the harbour'), 'the matter left the team\'s open matters');
});

await test('h04 Alice\'s AI sends the matter; Carol is told, reads it whole, and Alice\'s team no longer has it open', async () => {
    const r = await callTool(aliceAi, 'aimeat_team_handover', { action: 'send', organism_id: sales, to: delivery, item: matter, text: 'Two languages. Must open in March.', refs: ['https://example.org/offer'], checks: checks('missing') });
    assert(!r.isError && r.data.missing.length === 1, `send: ${r.text.slice(0, 300)}`);
    work = r.data.id;
    assert(await told(carol, 'team_work_sent') && !(await told(bob, 'team_work_sent')), 'the named receiver is told, and only they');
    const home = await homeOf(carol);
    assert(home.length === 1 && home[0].needs === 'take' && home[0].count === 1, `Carol's Home: ${JSON.stringify(home)}`);
    const row = (await view(delivery, carol)).incoming[0];
    assert(row.id === work && row.state === 'sent' && row.title === 'Web shop for the harbour' && row.missing.join() === 'The budget is agreed' && row.team === 'Sales team', `row: ${JSON.stringify(row)}`);
    const whole = await view(delivery, carol, `/${work}`);
    assert(whole.text === 'Two languages. Must open in March.' && whole.refs[0] === 'https://example.org/offer' && whole.checks.find((c: any) => c.term === 'The budget is agreed')?.basis === 'Alice asks by Friday', `whole: ${JSON.stringify(whole)}`);
    assert(!(await promptOf(sales, alice)).includes('Web shop for the harbour'), 'the matter is still open in the sending team');
    assert((await view(sales, alice)).outgoing[0].state === 'sent', 'Alice sees it on its way');
});

await test('h05 Carol returns it with the CLI, and Alice reads why', async () => {
    const asked = await waitsFor(carolAgent.token);
    assert(asked.length === 1 && asked[0].kind === 'handover' && asked[0].needs === 'take' && asked[0].organism_id === delivery && asked[0].first === 'Web shop for the harbour', `Carol's AI: ${JSON.stringify(asked)}`);
    const bare = await post(delivery, `/${work}`, carol, { action: 'return' });
    assert(code(bare) === '400 INVALID_INPUT', `a return without a reason: ${code(bare)}`);
    const r = await cli(carolAgent.token, { action: 'return', organism_id: delivery, id: work, reason: 'We cannot start before the budget is agreed', checks: [{ term: budget, state: 'missing' }] });
    assert(r?.ok !== false && r?.data?.returned === true, `return: ${JSON.stringify(r).slice(0, 300)}`);
    const row = (await view(sales, alice)).outgoing[0];
    assert(row.state === 'returned' && row.reason === 'We cannot start before the budget is agreed', `Alice reads: ${JSON.stringify(row)}`);
    const home = await homeOf(alice);
    assert(home.length === 1 && home[0].needs === 'fix' && home[0].id === `${sales}:fix`, `Alice's Home: ${JSON.stringify(home)}`);
    assert(await told(alice, 'team_work_returned') && (await homeOf(carol)).length === 0, 'Alice is told, and nothing waits for Carol');
    assert((await waitsFor(carolAgent.token)).length === 0, 'Carol\'s AI still names it');
    assert(code(await post(delivery, `/${work}`, carol, { action: 'take' })) === '409 RETURNED', 'a returned work is taken');
});

await test('h06 Alice corrects it and sends it again with the same id', async () => {
    const r = await post(sales, '', alice, { id: work, text: 'Two languages. Opens in March. 20 000 euros.', checks: checks('met') });
    assert(r.status === 200 && r.body.data.id === work && r.body.data.rev === 2, `again: ${code(r)} ${JSON.stringify(r.body.data)}`);
    const whole = await view(delivery, carol, `/${work}`);
    assert(whole.state === 'sent' && whole.text.includes('20 000 euros') && whole.returns.length === 1 && whole.missing.length === 0, `whole: ${JSON.stringify(whole)}`);
    assert((await homeOf(alice)).length === 0, 'nothing waits for Alice');
});

await test('h07 refusals before anybody takes it: an outsider, the wrong team, a member\'s intake, an agent without the word, no token', async () => {
    const both = async () => JSON.stringify([await view(delivery, bob), await view(sales, alice)]);
    const before = await both();
    assert((await read(delivery, outsider)).status === 404 && (await read(delivery, outsider, `/${work}`)).status === 404, 'an outsider reads');
    assert((await read(delivery, alice)).status === 404, 'the sender reads the receiving team\'s page');
    assert((await post(delivery, `/${work}`, outsider, { action: 'take' })).status === 404, 'an outsider takes');
    assert((await post(delivery, `/${work}`, alice, { action: 'take' })).status === 404, 'the sender takes it for the other team');
    assert((await post(sales, `/${work}`, bob, { action: 'withdraw' })).status === 404, 'the receiver withdraws for the sender');
    assert(code(await post(delivery, '/intake', carol, { on: false })) === '403 LEADS_ONLY', 'a member turns the intake off');
    assert(code(await post(delivery, `/${work}`, carol, { action: 'take', who: bob.name })) === '403 LEADS_ONLY', 'a member gives work to somebody else');
    assert(code(await post(delivery, `/${work}`, bob, { action: 'done' })) === '409 NOT_TAKEN', 'a work nobody has is done');
    const reader = await makeAgent(BASE, bob, ['organism:read']);
    assert((await read(delivery, reader)).status === 200, 'an agent that may read reads');
    assert((await post(delivery, `/${work}`, reader, { action: 'take' })).status === 403, 'an agent without organism:write takes');
    assert((await json(base(delivery))).status === 401, 'no token');
    assert(await both() === before, 'a refusal changed something');
});

await test('h08 Bob\'s AI gives it to Carol: it is the team\'s open matter, and Alice sees who has it', async () => {
    const r = await callTool(bobAi, 'aimeat_team_handover', { action: 'take', organism_id: delivery, id: work, who: carol.name });
    assert(!r.isError && r.data.who === carol.name, `take: ${r.text.slice(0, 300)}`);
    assert((await promptOf(delivery, carol)).includes('Web shop for the harbour'), 'the work is not in the receiving team\'s shared work');
    const row = (await view(sales, alice)).outgoing[0];
    assert(row.state === 'taken' && row.who === carol.name, `Alice reads: ${JSON.stringify(row)}`);
    assert(await told(alice, 'team_work_taken') && await told(carol, 'team_work_given'), 'both are told');
    assert(code(await post(delivery, `/${work}`, bob, { action: 'take' })) === '409 TAKEN', 'taken twice');
    assert(code(await post(sales, `/${work}`, alice, { action: 'withdraw' })) === '409 TAKEN', 'withdrawn after it was taken');
    assert((await view(sales, alice)).outgoing[0].state === 'taken', 'a refusal changed it');
});

await test('h09 Carol finishes it, and Alice reads how it ended', async () => {
    const r = await cli(carolAgent.token, { action: 'done', organism_id: delivery, id: work, answer: 'The shop opened on 3 March' });
    assert(r?.ok !== false && r?.data?.done === true, `done: ${JSON.stringify(r).slice(0, 300)}`);
    const row = (await view(sales, alice)).outgoing[0];
    assert(row.state === 'done' && row.answer === 'The shop opened on 3 March', `Alice reads: ${JSON.stringify(row)}`);
    assert(await told(alice, 'team_work_done'), 'Alice is told');
    assert(!(await promptOf(delivery, carol)).includes('Web shop for the harbour'), 'a finished work is still open');
});

await test('h10 new work that is withdrawn is the sending team\'s own open matter again', async () => {
    const sent = await cli((await makeAgent(BASE, alice, TEAM_WORDS)).token, { action: 'send', organism_id: sales, to: delivery, title: 'Maintenance of the shop', text: 'From April on', checks: checks('met') });
    assert(sent?.ok !== false && sent?.data?.id, `send: ${JSON.stringify(sent).slice(0, 300)}`);
    assert((await homeOf(carol)).length === 1, 'it waits for Carol');
    const r = await callTool(aliceAi, 'aimeat_team_handover', { action: 'withdraw', organism_id: sales, id: sent.data.id });
    assert(!r.isError && r.data.withdrawn === true, `withdraw: ${r.text.slice(0, 300)}`);
    assert((await promptOf(sales, alice)).includes('Maintenance of the shop'), 'it is not among Alice\'s open matters');
    assert(!(await view(delivery, bob)).incoming.some((x: any) => x.id === sent.data.id) && (await homeOf(carol)).length === 0, 'it still waits in the other team');
});

await test('h11 when the receiving team is deleted, work it had not finished comes back to the sender', async () => {
    const sent = await post(sales, '', alice, { to: delivery, title: 'A second shop', text: 'For the marina', checks: checks('met') });
    assert(sent.status === 200, `send: ${code(sent)}`);
    assert((await post(delivery, `/${sent.body.data.id}`, carol, { action: 'take' })).status === 200, 'Carol takes it');
    assert(!(await promptOf(sales, alice)).includes('A second shop'), 'it is open in both teams');
    const gone = await json(`/v1/organisms/${delivery}`, { method: 'DELETE', headers: auth(bob.token) });
    assert(gone.status === 200, `delete: ${code(gone)}`);
    assert((await promptOf(sales, alice)).includes('A second shop'), 'the work is lost with the team');
    assert((await view(sales, alice)).outgoing.length === 0, 'the page still names the deleted team');
});

finish();
