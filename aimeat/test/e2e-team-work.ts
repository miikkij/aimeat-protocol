/**
 * @file test/e2e-team-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member's work reaches their team, driven the way their AI drives it: a proposal only
 *   the member sees, their yes that the lead then reads in the team, the no that holds, the direct mode;
 *   and the message a lead sends to start a team: the dry run, the message in the member's own inbox,
 *   one a week, and who may not. The rules in detail are test/unit/team-proposals.test.ts and
 *   test/unit/team-start-message.test.ts.
 * @structure w01..w09 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=team-work
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, test, assert, json, finish } from './helpers/harness.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
const TEAM_WORDS = ['organism:write', 'organism:read', 'organism:invite', 'memory:read', 'memory:write'];

console.log('\n=== Team work E2E (proposals from a member\'s work, the start message) ===\n');

let lead!: RegisteredOwner, bob!: RegisteredOwner, outsider!: RegisteredOwner;
let leadAi!: McpSession, bobAi!: McpSession;
let teamId = '';
const post = (path: string, who: { token: string }, body: unknown) => json(`/v1/teams/${teamId}${path}`, { method: 'POST', headers: auth(who.token), body: JSON.stringify(body) });
const proposalsOf = async (who: { token: string }) => (await json(`/v1/teams/${teamId}/proposals`, { headers: auth(who.token) })).body.data;
const promptOf = async (who: { token: string }) => String((await json(`/v1/teams/${teamId}/prompt`, { headers: auth(who.token) })).body.data.prompt);
const inboxOf = async (who: { token: string }) => {
    const r = await json('/v1/messages/inbox', { headers: auth(who.token) });
    assert(r.status === 200, `inbox: ${r.status}`);
    return (r.body.data.messages ?? []) as { subject?: string; body?: string }[];
};

await test('w01 a team with a lead and a member', async () => {
    lead = await registerOwner(BASE, `wl${stamp}`, { body: { locale: 'en' } });
    bob = await registerOwner(BASE, `wbob${stamp}`, { body: { locale: 'fi' } });
    outsider = await registerOwner(BASE, `wout${stamp}`);
    leadAi = await openSession(BASE, (await makeAgent(BASE, lead, [...TEAM_WORDS, 'messages:send-as-owner'])).token, 'lead-ai');
    bobAi = await openSession(BASE, (await makeAgent(BASE, bob, ['organism:read', 'organism:write', 'memory:read', 'memory:write'])).token, 'bob-ai');
    const made = await callTool(leadAi, 'aimeat_team_setup', { dry_run: false, teams: [{ name: 'Sales', language: 'en', members: [bob.name] }] });
    assert(!made.isError && made.data.teams[0].problems.length === 0, `setup: ${made.text.slice(0, 200)}`);
    teamId = made.data.teams[0].organism_id;
    const r = await json(`/v1/organisms/${teamId}/invitations/accept`, { method: 'POST', headers: auth(bob.token) });
    assert(r.status === 200, `bob accepts: ${r.status}`);
});

let ids: string[] = [];
await test('w02 Bob\'s AI proposes: Bob sees it on the page and on Home, the lead does not, the team has nothing yet', async () => {
    const r = await callTool(bobAi, 'aimeat_team_proposal', { action: 'propose', organism_id: teamId, items: [
        { kind: 'decision', title: 'Maintenance is priced by the month', detail: 'The customers asked for it', source: 'the call on Tuesday' },
        { kind: 'task', title: 'Write the tender', who: lead.name },
        { kind: 'open', title: 'Two references are missing' },
    ] });
    assert(!r.isError && r.data.proposed.length === 3 && r.data.written.length === 0, `propose: ${r.text.slice(0, 300)}`);
    ids = r.data.proposed.map((p: any) => p.id);
    assert((await proposalsOf(bob)).proposals.length === 3, 'Bob reads his three');
    assert((await proposalsOf(lead)).proposals.length === 0, 'the lead reads none of them');
    const home = (await json('/v1/home/waiting', { headers: auth(bob.token) })).body.data;
    const row = home.items.find((i: any) => i.kind === 'team_proposal');
    assert(row?.count === 3 && row.id === teamId, `Bob's Home: ${JSON.stringify(row)}`);
    assert(!(await promptOf(lead)).includes('Maintenance is priced by the month'), 'the team has it already');
});

await test('w03 Bob says yes to two, one with changed words, and the lead reads them in the team', async () => {
    const one = await callTool(bobAi, 'aimeat_team_proposal', { action: 'accept', organism_id: teamId, ids: [ids[0]], title: 'Maintenance costs a monthly fee' });
    assert(!one.isError && one.data.written.length === 1, `accept over MCP: ${one.text.slice(0, 300)}`);
    const two = await post('/proposals/accept', bob, { ids: [ids[1]] });
    assert(two.status === 200 && two.body.data.written.length === 1, `accept on the page: ${two.status} ${JSON.stringify(two.body.error)}`);
    const prompt = await promptOf(lead);
    assert(prompt.includes('Maintenance costs a monthly fee') && prompt.includes('Write the tender'), 'the lead reads both');
    const st = (await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(lead.token) })).body.data.teams[0];
    assert(st.week.from_work === 2, `from_work: ${JSON.stringify(st.week)}`);
});

await test('w04 a no holds: the same matter does not come back, and the team never gets it', async () => {
    const no = await callTool(bobAi, 'aimeat_team_proposal', { action: 'dismiss', organism_id: teamId, ids: [ids[2]] });
    assert(no.data.dismissed.length === 1, `dismiss: ${no.text}`);
    const again = await callTool(bobAi, 'aimeat_team_proposal', { action: 'propose', organism_id: teamId, items: [{ kind: 'open', title: 'Two references are missing' }, { kind: 'decision', title: 'maintenance costs a monthly fee.' }] });
    assert(again.data.left_out.map((l: any) => l.reason).sort().join() === 'dismissed,in_team', `left out: ${JSON.stringify(again.data.left_out)}`);
    assert((await proposalsOf(bob)).proposals.length === 0 && !(await promptOf(lead)).includes('Two references'), 'nothing waits and the team has not got it');
});

await test('w05 the direct mode is Bob\'s choice and writes at once', async () => {
    const m = await post('/proposals/mode', bob, { direct: true });
    assert(m.status === 200 && (await proposalsOf(bob)).direct === true && (await proposalsOf(lead)).direct === false, 'only Bob\'s own mode changed');
    const r = await callTool(bobAi, 'aimeat_team_proposal', { action: 'propose', organism_id: teamId, items: [{ kind: 'open', title: 'Book the trade fair stand' }] });
    assert(r.data.written.length === 1 && (await promptOf(lead)).includes('Book the trade fair stand'), `direct: ${r.text.slice(0, 200)}`);
});

await test('w06 the start message: a dry run shows the text and sends nothing', async () => {
    const r = await callTool(leadAi, 'aimeat_team_start_message', { organism_id: teamId, note: 'We start this week.' });
    const row = r.data?.people?.[0];
    assert(!r.isError && r.data.dry_run === true && row.account === bob.name && row.result === 'would_send', `dry: ${r.text.slice(0, 300)}`);
    assert(row.example?.title === 'Book the trade fair stand', `the free matter is the example: ${JSON.stringify(row.example)}`);
    assert(row.message.body.includes('We start this week.') && row.message.body.includes('Kopioi alla oleva kehote'), 'the lead\'s words, and Bob\'s language');
    assert(!(await inboxOf(bob)).some(m => m.subject?.includes('trade fair')), 'nothing was sent');
});

await test('w07 sent, it is in Bob\'s messages with the prompt, and a second one in the week is not', async () => {
    const r = await callTool(leadAi, 'aimeat_team_start_message', { organism_id: teamId, dry_run: false });
    assert(!r.isError && r.data.people[0].result === 'sent', `send: ${r.text.slice(0, 300)}`);
    const got = (await inboxOf(bob)).filter(m => m.subject?.includes('trade fair'));
    assert(got.length === 1 && got[0].body?.includes(teamId), `Bob's inbox: ${JSON.stringify(got).slice(0, 300)}`);
    const again = await post('/start-message', lead, { dry_run: false });
    assert(again.body.data.people[0].result === 'recently', `again: ${JSON.stringify(again.body.data)}`);
    assert((await inboxOf(bob)).filter(m => m.subject?.includes('trade fair')).length === 1, 'still one');
});

await test('w08 the weekly sending is the lead\'s choice, and only a lead sees it', async () => {
    const on = await callTool(leadAi, 'aimeat_team_start_message', { organism_id: teamId, weekly: true });
    assert(on.data.weekly === true, `weekly on: ${on.text}`);
    const status = async (who: RegisteredOwner) => (await json(`/v1/teams/status?organism_id=${teamId}`, { headers: auth(who.token) })).body.data.teams[0];
    assert((await status(lead)).start.weekly === true && (await status(bob)).start === undefined, 'the lead sees it, Bob does not');
    assert((await post('/start-message/weekly', lead, { on: false })).body.data.weekly === false && (await status(lead)).start.weekly === false, 'off again');
});

await test('w09 refusals: an outsider, a member who sends, an agent without the word, a bad body, no token', async () => {
    const codes = async (r: { status: number; body: any }) => `${r.status} ${r.body.error?.code}`;
    assert((await json(`/v1/teams/${teamId}/proposals`, { headers: auth(outsider.token) })).status === 404, 'an outsider reads');
    const item = { items: [{ kind: 'open', title: 'From outside' }], accept: true };
    assert((await post('/proposals', outsider, item)).status === 404, 'an outsider proposes');
    const sends = await codes(await post('/start-message', bob, { dry_run: false }));
    assert(sends === '403 LEADS_ONLY', `a member sends: ${sends}`);
    const reader = await makeAgent(BASE, bob, ['organism:read']);
    assert((await post('/proposals', reader, item)).status === 403, 'an agent without organism:write proposes');
    const noWord = await makeAgent(BASE, lead, TEAM_WORDS);
    const denied = await codes(await post('/start-message', noWord, { dry_run: false }));
    assert(denied === '403 SCOPE_DENIED', `an agent without messages:send-as-owner: ${denied}`);
    assert((await post('/proposals', bob, { items: [{ kind: 'gossip', title: 'x' }] })).status === 400, 'an unknown kind');
    assert((await json(`/v1/teams/${teamId}/proposals`)).status === 401, 'no token');
    assert(!(await promptOf(lead)).includes('From outside'), 'nothing of it reached the team');
});

finish();
