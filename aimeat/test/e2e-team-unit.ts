/**
 * @file test/e2e-team-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A team belongs to a unit: the lead asks and the unit's lead accepts, a blocker of the team
 *   is taken in the unit and its answer comes back, a decision of the unit is adopted or refused with a
 *   reason, and the link ends. Every step is read back by the person who needs it, over REST, the node
 *   MCP and the CLI handler; the refusals are followed by a read. The rules in detail are
 *   test/unit/team-unit.test.ts.
 * @structure u01..u10 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=team-unit
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
const TEAM_WORDS = ['organism:write', 'organism:read', 'organism:invite', 'memory:read', 'memory:write'];

console.log('\n=== Team unit E2E (blockers go up, decisions come down) ===\n');

let alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, outsider!: RegisteredOwner;
let aliceAi!: McpSession, bobAi!: McpSession, bobAgent!: { token: string };
let project = '', unit = '', blocker = '', decision = '', second = '';

const read = async (org: string, who: { token: string }) => json(`/v1/teams/${org}/unit`, { headers: auth(who.token) });
const view = async (org: string, who: { token: string }) => (await read(org, who)).body.data;
const post = (org: string, path: string, who: { token: string }, body: unknown) => json(`/v1/teams/${org}/unit${path}`, { method: 'POST', headers: auth(who.token), body: JSON.stringify(body) });
const code = (r: { status: number; body: any }) => `${r.status} ${r.body.error?.code}`;
const homeOf = async (who: { token: string }) => ((await json('/v1/home/waiting', { headers: auth(who.token) })).body.data.items as any[]).filter(i => i.kind === 'team_unit');
const promptOf = async (org: string, who: { token: string }) => String((await json(`/v1/teams/${org}/prompt`, { headers: auth(who.token) })).body.data.prompt);
const cli = async (input: Record<string, unknown>) => {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_team_unit')!;
    return await tool.handler({ client: new AimeatClient(BASE, bobAgent.token), config: {} as never, agentPath: 'e2e' }, input as never) as any;
};
const team = async (ai: McpSession, name: string, members: string[]) => {
    const r = await callTool(ai, 'aimeat_team_setup', { dry_run: false, teams: [{ name, language: 'en', members }] });
    assert(!r.isError && r.data.teams[0].problems.length === 0, `setup ${name}: ${r.text.slice(0, 200)}`);
    return r.data.teams[0].organism_id as string;
};
const propose = async (ai: McpSession, org: string, items: unknown[]) => {
    const r = await callTool(ai, 'aimeat_team_proposal', { action: 'propose', organism_id: org, items, accept: true });
    assert(!r.isError && r.data.written.length === items.length, `propose: ${r.text.slice(0, 300)}`);
    return r.data.written as { id: string; record: string }[];
};

await test('u01 a project that Alice leads and a unit that Bob leads', async () => {
    alice = await registerOwner(BASE, `ual${stamp}`, { body: { locale: 'en' } });
    bob = await registerOwner(BASE, `ubo${stamp}`, { body: { locale: 'en' } });
    carol = await registerOwner(BASE, `uca${stamp}`);
    outsider = await registerOwner(BASE, `uou${stamp}`);
    aliceAi = await openSession(BASE, (await makeAgent(BASE, alice, TEAM_WORDS)).token, 'alice-ai');
    bobAgent = await makeAgent(BASE, bob, TEAM_WORDS);
    bobAi = await openSession(BASE, bobAgent.token, 'bob-ai');
    project = await team(aliceAi, 'Harbour project', [carol.name]);
    unit = await team(bobAi, 'Projects unit', []);
    const r = await json(`/v1/organisms/${project}/invitations/accept`, { method: 'POST', headers: auth(carol.token) });
    assert(r.status === 200, `carol accepts: ${r.status}`);
    await propose(aliceAi, project, [{ kind: 'blocker', title: 'The test bench is broken', detail: 'Since Monday' }, { kind: 'open', title: 'Who writes the manual' }]);
});

await test('u02 Alice\'s AI asks; Bob reads the request on Home and on the page, and nothing of the project yet', async () => {
    const r = await callTool(aliceAi, 'aimeat_team_unit', { action: 'ask', organism_id: project, unit: `${BASE}/v1/profile?tab=organisms&org=${unit}#team-unit` });
    assert(!r.isError && r.data.state === 'asked', `ask: ${r.text.slice(0, 300)}`);
    const home = await homeOf(bob);
    assert(home.length === 1 && home[0].needs === 'ask' && home[0].id === `${unit}:ask` && home[0].count === 1, `Bob's Home: ${JSON.stringify(home)}`);
    const v = await view(unit, bob);
    assert(v.teams.length === 1 && v.teams[0].state === 'asked' && v.teams[0].blockers.length === 0, `the unit: ${JSON.stringify(v.teams)}`);
    const mine = await view(project, alice);
    assert(mine.unit.state === 'asked' && mine.unit.name === null, `Alice's page before the yes: ${JSON.stringify(mine.unit)}`);
});

await test('u03 Bob says yes with his AI and sees the blocker, and not the open matter', async () => {
    const r = await callTool(bobAi, 'aimeat_team_unit', { action: 'answer', organism_id: unit, team: project, accept: true });
    assert(!r.isError && r.data.state === 'active', `answer: ${r.text.slice(0, 300)}`);
    const v = await view(unit, bob);
    assert(v.teams[0].blockers.length === 1 && v.teams[0].blockers[0].title === 'The test bench is broken' && v.teams[0].blockers[0].taken === null, `blockers: ${JSON.stringify(v.teams[0])}`);
    assert(!JSON.stringify(v).includes('Who writes the manual'), 'the unit sees a matter it was not shown');
    blocker = v.teams[0].blockers[0].id;
    const home = await homeOf(bob);
    assert(home.length === 1 && home[0].needs === 'blocker' && home[0].count === 1, `Bob's Home: ${JSON.stringify(home)}`);
    const prompt = await json(`/v1/teams/${project}/prompt`, { headers: auth(bob.token) });
    assert(prompt.status === 404, `Bob reads the project's own page: ${prompt.status}`);
});

await test('u04 the CLI takes the blocker, and Carol sees who has it', async () => {
    const r = await cli({ action: 'take', organism_id: unit, team: project, item: blocker, note: 'Ask the supplier for a loan unit' });
    assert(r?.ok !== false && r?.data?.who === bob.name, `take: ${JSON.stringify(r).slice(0, 300)}`);
    const mine = await view(project, carol);
    assert(mine.unit.name && mine.unit.blockers[0].taken?.who === bob.name, `Carol's page: ${JSON.stringify(mine.unit)}`);
    assert((await homeOf(bob)).length === 0, 'nothing waits for Bob any more');
    assert((await promptOf(unit, bob)).includes('The test bench is broken'), 'the unit\'s own shared work has it');
});

await test('u05 the answer comes back to the project', async () => {
    const r = await post(unit, '/blockers', bob, { team: project, item: blocker, answer: 'A loan unit comes on Thursday' });
    assert(r.status === 200, `answer: ${code(r)}`);
    const mine = await view(project, alice);
    assert(mine.unit.blockers[0].taken?.answer === 'A loan unit comes on Thursday', `Alice reads: ${JSON.stringify(mine.unit.blockers)}`);
    const notes = await json('/v1/notifications', { headers: auth(alice.token) });
    assert(JSON.stringify(notes.body.data).includes('team_blocker_answered'), 'Alice is told');
});

await test('u06 a decision of the unit goes to its teams and is adopted', async () => {
    const [a, b] = await propose(bobAi, unit, [{ kind: 'decision', title: 'Every project keeps a risk list', detail: 'Two surprises this autumn' }, { kind: 'decision', title: 'Reports go out on Fridays' }]);
    decision = a.record; second = b.record;
    const offered = (await view(unit, bob)).unmarked as { id: string }[];
    assert(offered.some(d => d.id === decision), `the unit can choose it: ${JSON.stringify(offered)}`);
    for (const d of [decision, second]) {
        const r = await callTool(bobAi, 'aimeat_team_unit', { action: 'for_teams', organism_id: unit, decision: d, on: true });
        assert(!r.isError && r.data.teams === 1, `for_teams: ${r.text.slice(0, 300)}`);
    }
    const home = await homeOf(alice);
    assert(home.length === 1 && home[0].needs === 'decision' && home[0].id === `${project}:decision` && home[0].count === 2, `Alice's Home: ${JSON.stringify(home)}`);
    const yes = await callTool(aliceAi, 'aimeat_team_unit', { action: 'adopt', organism_id: project, decision, adopt: true });
    assert(!yes.isError && yes.data.state === 'adopted', `adopt: ${yes.text.slice(0, 300)}`);
    assert((await promptOf(project, carol)).includes('Every project keeps a risk list'), 'Carol reads it among the team\'s decisions');
});

await test('u07 a no needs its reason, and Bob reads the reason', async () => {
    const bare = await post(project, `/decisions/${second}`, alice, { adopt: false });
    assert(code(bare) === '400 INVALID_INPUT', `a no without a reason: ${code(bare)}`);
    const no = await post(project, `/decisions/${second}`, alice, { adopt: false, reason: 'The customer wants Mondays' });
    assert(no.status === 200, `no: ${code(no)}`);
    const rows = (await view(unit, bob)).for_teams as any[];
    const state = (id: string) => rows.find(r => r.id === id).teams[0];
    assert(state(decision).state === 'adopted' && state(second).state === 'not_adopted' && state(second).reason === 'The customer wants Mondays', `Bob reads: ${JSON.stringify(rows)}`);
    assert((await homeOf(alice)).length === 0, 'nothing waits for Alice');
});

await test('u08 what the team shows is the team\'s choice', async () => {
    assert((await view(unit, bob)).teams[0].decisions.length === 0, 'decisions are not shown until the team says so');
    const r = await post(project, '/shares', alice, { blockers: false, decisions: true });
    assert(r.status === 200, `shares: ${code(r)}`);
    const t = (await view(unit, bob)).teams[0];
    assert(t.blockers.length === 0 && t.decisions.some((d: any) => d.title === 'Every project keeps a risk list'), `the unit sees: ${JSON.stringify(t)}`);
    await post(project, '/shares', alice, { blockers: true, decisions: false });
});

await test('u09 refusals: an outsider, a member, the other lead, an agent without the word, no token', async () => {
    const before = JSON.stringify([(await view(unit, bob)).teams, (await view(project, alice)).unit]);
    assert((await read(unit, outsider)).status === 404 && (await read(project, outsider)).status === 404, 'an outsider reads');
    assert((await read(unit, alice)).status === 404, 'the project\'s lead reads the unit\'s page');
    assert((await post(unit, '/blockers', outsider, { team: project, item: blocker })).status === 404, 'an outsider takes');
    assert((await post(unit, `/teams/${project}`, alice, { accept: false, reason: 'x' })).status === 404, 'the project\'s lead answers for the unit');
    assert(code(await post(project, '/shares', carol, { decisions: true })) === '403 LEADS_ONLY', 'a member changes what is shown');
    assert(code(await post(project, `/decisions/${decision}`, carol, { adopt: false, reason: 'x' })) === '403 LEADS_ONLY', 'a member answers a decision');
    assert((await json(`/v1/teams/${project}/unit`, { method: 'DELETE', headers: auth(bob.token) })).status === 404, 'the unit\'s lead leaves for the project');
    const reader = await makeAgent(BASE, alice, ['organism:read']);
    assert((await read(project, reader)).status === 200, 'an agent that may read reads');
    assert((await post(project, '/shares', reader, { decisions: true })).status === 403, 'an agent without organism:write writes');
    assert(code(await post(unit, '', bob, { unit: project })) === '409 CIRCLE', 'a circle');
    assert((await json(`/v1/teams/${unit}/unit`)).status === 401, 'no token');
    assert(JSON.stringify([(await view(unit, bob)).teams, (await view(project, alice)).unit]) === before, 'a refusal changed something');
});

await test('u10 the team leaves: the unit sees nothing of it, and keeps what it took', async () => {
    const r = await callTool(aliceAi, 'aimeat_team_unit', { action: 'leave', organism_id: project });
    assert(!r.isError && r.data.left === true, `leave: ${r.text.slice(0, 200)}`);
    assert(((await view(unit, bob)).teams ?? []).length === 0 && (await view(project, alice)).unit === null, 'the link is gone on both pages');
    const late = await post(unit, '/blockers', bob, { team: project, item: blocker });
    assert(late.status === 404, `Bob takes after the end: ${code(late)}`);
});

finish();
