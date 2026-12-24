/**
 * @file test/e2e-refusals-teams.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of each team route (proposals, start message, unit, handovers) and of the
 *   permission to use AI (check:denial-coverage), asked with the principal the route's own check is about:
 *   - an agent of the team's lead that holds organism:read and not organism:write, on every write;
 *   - an agent of the lead without organism:read, on the read of one handover;
 *   - carol, a plain member, where the route is for a lead or a manager.
 *   Each refusal sits beside the rightful caller's same call being accepted, and a refused write is
 *   followed by a read that shows the stored state as it was. An outsider's 404 on the same routes is in
 *   the suites of the features (e2e-team-work, e2e-team-unit, e2e-team-handovers, e2e-ai-permission).
 *   The last test is about the organism's own list of agents: one that is not on it finds no team.
 * @structure 1..9 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-teams
 * @version-history
 *   v1.1.0 — 2026-12-24 — 9: an organism that admits listed agents only.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';

type Body = Record<string, any>;
interface Answer { status: number; code: string; body: Body }
const stamp = Date.now().toString(36).slice(-5);
const TEAM_WORDS = ['organism:write', 'organism:read', 'organism:invite', 'memory:read', 'memory:write'];

/** One call as `token`, answering the status, the error code and the parsed body. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<Answer> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body = {};
    try { parsed = JSON.parse(text) as Body; } catch { /* stays empty */ }
    return { status: res.status, code: String(parsed.error?.code ?? ''), body: parsed };
}
const show = (r: Answer) => `${r.status} ${r.code} ${JSON.stringify(r.body.error ?? '').slice(0, 200)}`;

console.log('\n=== Team routes and the permission to use AI: refusals ===\n');

let alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
/** Agents of the two leads that may read an organism and not write in it, and one that may not read it. */
let aliceReader!: McpAgent, bobReader!: McpAgent, bobBlind!: McpAgent;
let project = '', unit = '', work = '', blocker = '', decision = '';

/** What a read answers now, as text, so two reads can be compared. */
async function stateOf(path: string, who: { token: string }): Promise<string> {
    const r = await call('GET', path, who.token);
    assert(r.status === 200, `read ${path}: ${show(r)}`);
    return JSON.stringify(r.body.data);
}
const proposals = async () => (JSON.parse(await stateOf(`/v1/teams/${project}/proposals`, alice)) as Body);
const unitOf = async (org: string, who: { token: string }) => (JSON.parse(await stateOf(`/v1/teams/${org}/unit`, who)) as Body);
const written = async (org: string, who: { token: string }, item: Body): Promise<string> => {
    const r = await call('POST', `/v1/teams/${org}/proposals`, who.token, { items: [item], accept: true });
    assert(r.status === 201 && r.body.data.written.length === 1, `write ${item.title}: ${show(r)}`);
    return r.body.data.written[0].record as string;
};

await test('Setup: a project that alice leads with carol in it, and a unit that bob leads', async () => {
    alice = await registerOwner(BASE, `rta${stamp}`, { body: { locale: 'en' } });
    bob = await registerOwner(BASE, `rtb${stamp}`, { body: { locale: 'en' } });
    carol = await registerOwner(BASE, `rtc${stamp}`, { body: { locale: 'en' } });
    aliceReader = await makeAgent(BASE, alice, ['organism:read']);
    bobReader = await makeAgent(BASE, bob, ['organism:read']);
    bobBlind = await makeAgent(BASE, bob, ['memory:read']);
    const make = async (owner: RegisteredOwner, name: string, members: string[]) => {
        const ai = await openSession(BASE, (await makeAgent(BASE, owner, TEAM_WORDS)).token, `${name}-ai`);
        const r = await callTool(ai, 'aimeat_team_setup', { dry_run: false, teams: [{ name, language: 'en', members }] });
        assert(!r.isError && r.data.teams[0].problems.length === 0, `setup ${name}: ${r.text.slice(0, 200)}`);
        return r.data.teams[0].organism_id as string;
    };
    project = await make(alice, 'Harbour project', [carol.name]);
    unit = await make(bob, 'Projects unit', []);
    const joined = await call('POST', `/v1/organisms/${project}/invitations/accept`, carol.token);
    assert(joined.status === 200, `carol accepts: ${show(joined)}`);
});

await test('1. what an AI proposes to its team: the agent without organism:write neither proposes, accepts, dismisses nor sets the mode', async () => {
    const items = [{ kind: 'open', title: 'Who writes the manual' }, { kind: 'open', title: 'Which paint is used' }];
    const propose = await call('POST', `/v1/teams/${project}/proposals`, aliceReader.token, { items });
    assert(propose.status === 403 && propose.code === 'SCOPE_DENIED', `the agent proposes: ${show(propose)}`);
    assert((await proposals()).proposals.length === 0, 'a refused proposal waits for alice');
    const own = await call('POST', `/v1/teams/${project}/proposals`, alice.token, { items });
    assert(own.status === 201 && own.body.data.proposed.length === 2, `alice proposes: ${show(own)}`);
    const [first, second] = own.body.data.proposed.map((p: Body) => p.id as string);

    const accept = await call('POST', `/v1/teams/${project}/proposals/accept`, aliceReader.token, { ids: [first] });
    assert(accept.status === 403 && accept.code === 'SCOPE_DENIED', `the agent accepts: ${show(accept)}`);
    const dismiss = await call('POST', `/v1/teams/${project}/proposals/dismiss`, aliceReader.token, { ids: [second] });
    assert(dismiss.status === 403 && dismiss.code === 'SCOPE_DENIED', `the agent dismisses: ${show(dismiss)}`);
    const mode = await call('POST', `/v1/teams/${project}/proposals/mode`, aliceReader.token, { direct: true });
    assert(mode.status === 403 && mode.code === 'SCOPE_DENIED', `the agent sets the mode: ${show(mode)}`);
    const kept = await proposals();
    assert(kept.proposals.length === 2 && kept.direct === false, `a refused call changed the proposals: ${JSON.stringify(kept)}`);

    const ownAccept = await call('POST', `/v1/teams/${project}/proposals/accept`, alice.token, { ids: [first] });
    assert(ownAccept.status === 200 && ownAccept.body.data.written.length === 1, `alice accepts: ${show(ownAccept)}`);
    const ownDismiss = await call('POST', `/v1/teams/${project}/proposals/dismiss`, alice.token, { ids: [second] });
    assert(ownDismiss.status === 200 && ownDismiss.body.data.dismissed.length === 1, `alice dismisses: ${show(ownDismiss)}`);
    const ownMode = await call('POST', `/v1/teams/${project}/proposals/mode`, alice.token, { direct: true });
    assert(ownMode.status === 200 && (await proposals()).direct === true, `alice sets the mode: ${show(ownMode)}`);
});

await test('2. the start message: the agent without organism:write and carol neither send it nor turn the weekly one on', async () => {
    const inbox = async () => ((JSON.parse(await stateOf('/v1/messages/inbox', carol)) as Body).messages ?? []).length as number;
    const weekly = async () => (JSON.parse(await stateOf(`/v1/teams/status?organism_id=${project}`, alice)) as Body).teams[0].start.weekly as boolean;
    const before = await inbox();
    const byAgent = await call('POST', `/v1/teams/${project}/start-message`, aliceReader.token, { dry_run: false });
    assert(byAgent.status === 403 && byAgent.code === 'SCOPE_DENIED', `the agent sends: ${show(byAgent)}`);
    const byCarol = await call('POST', `/v1/teams/${project}/start-message`, carol.token, { dry_run: false });
    assert(byCarol.status === 403 && byCarol.code === 'LEADS_ONLY', `carol sends: ${show(byCarol)}`);
    assert(await inbox() === before, 'a refused start message arrived');
    const agentWeekly = await call('POST', `/v1/teams/${project}/start-message/weekly`, aliceReader.token, { on: true });
    assert(agentWeekly.status === 403 && agentWeekly.code === 'SCOPE_DENIED', `the agent turns the weekly one on: ${show(agentWeekly)}`);
    const carolWeekly = await call('POST', `/v1/teams/${project}/start-message/weekly`, carol.token, { on: true });
    assert(carolWeekly.status === 403 && carolWeekly.code === 'LEADS_ONLY', `carol turns the weekly one on: ${show(carolWeekly)}`);
    assert(await weekly() === false, 'a refused call turned the weekly message on');

    const own = await call('POST', `/v1/teams/${project}/start-message`, alice.token, { dry_run: false });
    assert(own.status === 200 && own.body.data.people[0].result === 'sent' && await inbox() === before + 1, `alice sends: ${show(own)} ${JSON.stringify(own.body.data)}`);
    const ownWeekly = await call('POST', `/v1/teams/${project}/start-message/weekly`, alice.token, { on: true });
    assert(ownWeekly.status === 200 && await weekly() === true, `alice turns the weekly one on: ${show(ownWeekly)}`);
});

await test('3. a team asks to belong to a unit, and the unit answers: neither the agents without organism:write nor carol', async () => {
    const byAgent = await call('POST', `/v1/teams/${project}/unit`, aliceReader.token, { unit });
    assert(byAgent.status === 403 && byAgent.code === 'SCOPE_DENIED', `the agent asks: ${show(byAgent)}`);
    const byCarol = await call('POST', `/v1/teams/${project}/unit`, carol.token, { unit });
    assert(byCarol.status === 403 && byCarol.code === 'LEADS_ONLY', `carol asks: ${show(byCarol)}`);
    assert((await unitOf(project, alice)).unit === null, 'a refused request reached the unit');
    const own = await call('POST', `/v1/teams/${project}/unit`, alice.token, { unit });
    assert(own.status === 200 && own.body.data.state === 'asked', `alice asks: ${show(own)}`);

    const answer = await call('POST', `/v1/teams/${unit}/unit/teams/${project}`, bobReader.token, { accept: true });
    assert(answer.status === 403 && answer.code === 'SCOPE_DENIED', `the unit's agent answers: ${show(answer)}`);
    assert((await unitOf(project, alice)).unit.state === 'asked', 'a refused answer made the team a part of the unit');
    const ownAnswer = await call('POST', `/v1/teams/${unit}/unit/teams/${project}`, bob.token, { accept: true });
    assert(ownAnswer.status === 200 && (await unitOf(project, alice)).unit.state === 'active', `bob answers: ${show(ownAnswer)}`);
});

await test('4. what the team shows, and the unit\'s hold of a blocker', async () => {
    await written(project, alice, { kind: 'blocker', title: 'The test bench is broken' });
    const before = await stateOf(`/v1/teams/${unit}/unit`, bob);
    blocker = (JSON.parse(before) as Body).teams[0].blockers[0].id as string;
    const shares = await call('POST', `/v1/teams/${project}/unit/shares`, aliceReader.token, { blockers: false });
    assert(shares.status === 403 && shares.code === 'SCOPE_DENIED', `the agent changes what is shown: ${show(shares)}`);
    const byCarol = await call('POST', `/v1/teams/${project}/unit/shares`, carol.token, { blockers: false });
    assert(byCarol.status === 403 && byCarol.code === 'LEADS_ONLY', `carol changes what is shown: ${show(byCarol)}`);
    const take = await call('POST', `/v1/teams/${unit}/unit/blockers`, bobReader.token, { team: project, item: blocker });
    assert(take.status === 403 && take.code === 'SCOPE_DENIED', `the unit's agent takes the blocker: ${show(take)}`);
    const kept = await unitOf(unit, bob);
    assert(kept.teams[0].blockers.length === 1 && kept.teams[0].blockers[0].taken === null, `a refused call changed the unit's page: ${JSON.stringify(kept.teams)}`);

    const ownTake = await call('POST', `/v1/teams/${unit}/unit/blockers`, bob.token, { team: project, item: blocker });
    assert(ownTake.status === 200 && (await unitOf(unit, bob)).teams[0].blockers[0].taken?.who === bob.name, `bob takes the blocker: ${show(ownTake)}`);
    const ownShares = await call('POST', `/v1/teams/${project}/unit/shares`, alice.token, { blockers: false });
    assert(ownShares.status === 200 && (await unitOf(unit, bob)).teams[0].blockers.length === 0, `alice changes what is shown: ${show(ownShares)}`);
});

await test('5. a decision of the unit for its teams, and a team\'s answer to it', async () => {
    decision = await written(unit, bob, { kind: 'decision', title: 'Every project keeps a risk list' });
    const mark = await call('POST', `/v1/teams/${unit}/unit/for-teams`, bobReader.token, { decision, on: true });
    assert(mark.status === 403 && mark.code === 'SCOPE_DENIED', `the unit's agent marks the decision: ${show(mark)}`);
    assert(((await unitOf(unit, bob)).for_teams ?? []).length === 0, 'a refused call sent the decision to the teams');
    const ownMark = await call('POST', `/v1/teams/${unit}/unit/for-teams`, bob.token, { decision, on: true });
    assert(ownMark.status === 200 && ownMark.body.data.teams === 1, `bob marks the decision: ${show(ownMark)}`);

    const answered = async () => (await unitOf(unit, bob)).for_teams.find((d: Body) => d.id === decision).teams[0]?.state as string | undefined;
    const before = await answered();
    const adopt = await call('POST', `/v1/teams/${project}/unit/decisions/${decision}`, aliceReader.token, { adopt: true });
    assert(adopt.status === 403 && adopt.code === 'SCOPE_DENIED', `the agent adopts: ${show(adopt)}`);
    const byCarol = await call('POST', `/v1/teams/${project}/unit/decisions/${decision}`, carol.token, { adopt: true });
    assert(byCarol.status === 403 && byCarol.code === 'LEADS_ONLY', `carol adopts: ${show(byCarol)}`);
    assert(await answered() === before && before !== 'adopted', `a refused answer was kept: ${await answered()}`);
    const own = await call('POST', `/v1/teams/${project}/unit/decisions/${decision}`, alice.token, { adopt: true });
    assert(own.status === 200 && await answered() === 'adopted', `alice adopts: ${show(own)}`);
});

await test('6. what a team takes in: the agent without organism:write may not write it', async () => {
    const intake = { on: true, takes: 'Sold projects', terms: ['The budget is agreed'] };
    const byAgent = await call('POST', `/v1/teams/${unit}/handovers/intake`, bobReader.token, intake);
    assert(byAgent.status === 403 && byAgent.code === 'SCOPE_DENIED', `the agent writes the intake: ${show(byAgent)}`);
    const none = await call('GET', `/v1/teams/${project}/handovers?to=${unit}`, alice.token);
    assert(none.status === 404 && none.code === 'NO_INTAKE', `a refused intake is open: ${show(none)}`);
    const own = await call('POST', `/v1/teams/${unit}/handovers/intake`, bob.token, intake);
    assert(own.status === 200, `bob writes the intake: ${show(own)}`);
});

await test('7. a work on its way: sent, read and taken by nobody without the permission', async () => {
    const terms = (JSON.parse(await stateOf(`/v1/teams/${project}/handovers?to=${unit}`, alice)) as Body).terms as { id: string }[];
    const body = { to: unit, title: 'Web shop for the harbour', text: 'Opens in March', checks: terms.map(t => ({ term: t.id, state: 'met', basis: 'Signed on Monday' })) };
    const incoming = async () => (JSON.parse(await stateOf(`/v1/teams/${unit}/handovers`, bob)) as Body).incoming as Body[];
    const send = await call('POST', `/v1/teams/${project}/handovers`, aliceReader.token, body);
    assert(send.status === 403 && send.code === 'SCOPE_DENIED', `the agent sends: ${show(send)}`);
    assert((await incoming()).length === 0, 'a refused work arrived');
    const own = await call('POST', `/v1/teams/${project}/handovers`, alice.token, body);
    assert(own.status === 200 && typeof own.body.data.id === 'string', `alice sends: ${show(own)}`);
    work = own.body.data.id;

    const blind = await call('GET', `/v1/teams/${unit}/handovers/${work}`, bobBlind.token);
    assert(blind.status === 403 && blind.code === 'SCOPE_DENIED' && !JSON.stringify(blind.body).includes('Opens in March'), `the agent without organism:read reads the work: ${show(blind)}`);
    const reads = await call('GET', `/v1/teams/${unit}/handovers/${work}`, bobReader.token);
    assert(reads.status === 200 && reads.body.data.text === 'Opens in March', `the agent with organism:read reads the work: ${show(reads)}`);

    const take = await call('POST', `/v1/teams/${unit}/handovers/${work}`, bobReader.token, { action: 'take' });
    assert(take.status === 403 && take.code === 'SCOPE_DENIED', `the agent takes the work: ${show(take)}`);
    assert((await incoming())[0]!.state === 'sent', 'a refused call took the work');
    const ownTake = await call('POST', `/v1/teams/${unit}/handovers/${work}`, bob.token, { action: 'take' });
    assert(ownTake.status === 200 && (await incoming())[0]!.state === 'taken', `bob takes the work: ${show(ownTake)}`);
});

await test('8. the permission to use AI: neither the agent without organism:write nor carol writes it or takes it away', async () => {
    const rule = async () => (JSON.parse(await stateOf(`/v1/organisms/${project}/ai-permission`, alice)) as Body).rule as Body | null;
    const set = { action: 'set', allow: 'named', programs: ['claude'], given_by: 'Ann, Harbour Ltd' };
    const byAgent = await call('POST', `/v1/organisms/${project}/ai-permission`, aliceReader.token, set);
    assert(byAgent.status === 403 && byAgent.code === 'SCOPE_DENIED', `the agent writes the permission: ${show(byAgent)}`);
    const byCarol = await call('POST', `/v1/organisms/${project}/ai-permission`, carol.token, set);
    assert(byCarol.status === 403 && byCarol.code === 'MANAGERS_ONLY', `carol writes the permission: ${show(byCarol)}`);
    assert(await rule() === null, 'a refused permission is in force');
    const own = await call('POST', `/v1/organisms/${project}/ai-permission`, alice.token, set);
    assert(own.status === 200 && (await rule())?.allow === 'named', `alice writes the permission: ${show(own)}`);
    const clear = await call('POST', `/v1/organisms/${project}/ai-permission`, carol.token, { action: 'clear' });
    assert(clear.status === 403 && clear.code === 'MANAGERS_ONLY', `carol takes the permission away: ${show(clear)}`);
    assert((await rule())?.allow === 'named', 'a refused call took the permission away');
    const ownClear = await call('POST', `/v1/organisms/${project}/ai-permission`, alice.token, { action: 'clear' });
    assert(ownClear.status === 200, `alice takes the permission away: ${show(ownClear)}`);
});

await test('9. an organism that admits listed agents only: the lead\'s other agent finds no team', async () => {
    const other = await makeAgent(BASE, alice, TEAM_WORDS);
    const listed = await makeAgent(BASE, alice, TEAM_WORDS);
    const set = await call('PUT', `/v1/organisms/${project}`, alice.token, { agent_access: 'listed' });
    assert(set.status === 200, `alice admits listed agents only: ${show(set)}`);
    const attach = await call('POST', `/v1/organisms/${project}/agents`, alice.token, { agent_gaii: listed.gaii });
    assert(attach.status === 201, `alice lists one agent: ${show(attach)}`);
    for (const path of ['proposals', 'unit', 'handovers', 'tools']) {
        const refused = await call('GET', `/v1/teams/${project}/${path}`, other.token);
        assert(refused.status === 404 && refused.code === 'NOT_FOUND', `the agent off the list reads ${path}: ${show(refused)}`);
        for (const [who, token] of [['alice', alice.token], ['the listed agent', listed.token]]) {
            const own = await call('GET', `/v1/teams/${project}/${path}`, token!);
            assert(own.status === 200, `${who} reads ${path}: ${show(own)}`);
        }
    }
    const item = { items: [{ kind: 'open', title: 'Written from outside the list' }], accept: true };
    const write = await call('POST', `/v1/teams/${project}/proposals`, other.token, item);
    assert(write.status === 404 && write.code === 'NOT_FOUND', `the agent off the list writes: ${show(write)}`);
    const status = await call('GET', `/v1/teams/status?organism_id=${project}`, other.token);
    assert(!JSON.stringify(status.body).includes('Harbour project'), `the agent off the list reads the status: ${show(status)}`);
    const all = await call('GET', '/v1/teams/status', other.token);
    assert(!JSON.stringify(all.body).includes('Harbour project'), 'the agent off the list finds the team in its list');
});

finish();
