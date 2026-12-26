/**
 * @file test/e2e-agent-presence-choice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's presence follows its owner's choice (GET/PUT /v1/presence/me) on every surface
 *   that shows when an agent was last active: GET /v1/presence, the public agent page, the agent
 *   directory on REST and MCP, an organism's member list on REST and MCP, and what two contacts have in
 *   common.
 *
 *   Alice has two agents and shares an organism with bob and carol. Carol is her contact, bob is not,
 *   and a visitor is not signed in. Each step sets alice's choice and reads every surface as each of
 *   them. Alice and her own agents see her agents' real state in every step. The first step is the
 *   upgrade case: an account that never made the choice, which holds no presence record, and whose
 *   agents everybody sees as before.
 * @structure setup · everyone (no record) · nobody · contacts · invisible · back to everyone
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-agent-presence-choice
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { assert, BASE, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';

const stamp = Date.now().toString(36);
const as = (token: string | null) => (token ? { headers: { Authorization: `Bearer ${token}` } } : {});
const send = (method: string, path: string, token: string, body: unknown) => json(path, { method, ...as(token), body: JSON.stringify(body) });

let alice: RegisteredOwner, bob: RegisteredOwner, carol: RegisteredOwner;
let worker: McpAgent, sibling: McpAgent;
let siblingAi: McpSession, bobAi: McpSession;
let organismId = '';

/** What one viewer is shown of alice's agent `worker`, per surface: a time, or null when it is hidden. */
interface Shown { [surface: string]: string | null }

async function shownTo(token: string | null, ai?: McpSession): Promise<Shown> {
    const out: Shown = {};
    const page = await json(`/v1/agents/${encodeURIComponent(worker.gaii)}`, as(token));
    assert(page.status === 200 && 'last_seen' in page.body.data, `the agent page: ${page.status} ${JSON.stringify(page.body.error ?? '')}`);
    out.page = page.body.data.last_seen;
    const directory = await json(`/v1/catalogue/agents?search=${encodeURIComponent(worker.gaii)}`, as(token));
    const row = directory.body.data?.agents?.find((a: any) => a.gaii === worker.gaii);
    assert(row, `the directory lists the agent: ${JSON.stringify(directory.body).slice(0, 300)}`);
    out.directory = row.last_seen;
    if (token) {
        const members = await json(`/v1/organisms/${organismId}/members`, as(token));
        const mine = members.body.data?.members?.flatMap((m: any) => m.agents ?? []).find((a: any) => a.gaii === worker.gaii);
        assert(mine, `the member list names the agent: ${JSON.stringify(members.body).slice(0, 400)}`);
        assert(mine.mcp_connected === true, 'the member list still says that the AI has been connected');
        out.members = mine.mcp_last_seen;
    }
    if (ai) {
        const listed = await callTool(ai, 'aimeat_catalogue_agents', { search: worker.gaii });
        const entry = (listed.data?.agents ?? listed.data)?.find?.((a: any) => a.gaii === worker.gaii);
        assert(!listed.isError && entry, `aimeat_catalogue_agents: ${listed.text.slice(0, 300)}`);
        out.directoryTool = entry.last_seen;
        const roster = await callTool(ai, 'aimeat_organism_members', { organism_id: organismId });
        const agent = (roster.data?.members ?? roster.data)?.flatMap?.((m: any) => m.agents ?? []).find((a: any) => a.gaii === worker.gaii);
        assert(!roster.isError && agent, `aimeat_organism_members: ${roster.text.slice(0, 300)}`);
        assert(agent.mcp_connected === true, 'the roster still says that the AI has been connected');
        out.membersTool = agent.mcp_last_seen;
    }
    return out;
}

async function together(token: string): Promise<string | null> {
    const r = await json(`/v1/contacts/${encodeURIComponent(alice.ghii)}/together`, as(token));
    const agent = r.body.data?.agents?.find((a: any) => a.gaii === worker.gaii);
    assert(r.status === 200 && agent, `in common with alice: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return agent.last_seen;
}

async function presenceOf(target: string, token: string): Promise<{ status: string; since: string | null }> {
    const r = await json(`/v1/presence/${encodeURIComponent(target)}`, as(token));
    assert(r.status === 200, `presence ${target}: ${r.status}`);
    return r.body.data;
}

const allSeen = (s: Shown, who: string): void => assert(Object.values(s).every(v => typeof v === 'string'), `${who} sees when the agent was active: ${JSON.stringify(s)}`);
const allHidden = (s: Shown, who: string): void => assert(Object.values(s).every(v => v === null), `${who} sees no time of the agent: ${JSON.stringify(s)}`);

async function choose(choice: Record<string, string>): Promise<void> {
    const r = await send('PUT', '/v1/presence/me', alice.token, choice);
    assert(r.status === 200, `alice chooses ${JSON.stringify(choice)}: ${r.status} ${JSON.stringify(r.body.error ?? '')}`);
}

/** Alice in person and her other agent: what they see never depends on the choice. */
async function ownSideSeesAll(): Promise<void> {
    allSeen(await shownTo(alice.token), 'alice');
    allSeen(await shownTo(sibling.token, siblingAi), 'her other agent');
    const status = (await presenceOf(worker.gaii, alice.token)).status;
    assert(['available', 'away'].includes(status), `alice sees her agent's state: ${status}`);
    assert((await presenceOf(worker.gaii, sibling.token)).status === status, 'and so does her other agent');
}

await test('setup: alice with two agents, bob and carol in her organism, carol her contact', async () => {
    // The node's first account runs the node and writes a welcome message to every later one, so it has a
    // conversation with everybody. Alice is a later account.
    await registerOwner(BASE, `apco${stamp}`);
    alice = await registerOwner(BASE, `apca${stamp}`);
    bob = await registerOwner(BASE, `apcb${stamp}`);
    carol = await registerOwner(BASE, `apcc${stamp}`);
    const scopes = ['memory:read', 'organism:read', 'social:read', 'catalogue:read', 'agent:read'];
    worker = await makeAgent(BASE, alice, scopes);
    sibling = await makeAgent(BASE, alice, scopes);
    const bobs = await makeAgent(BASE, bob, scopes);
    await openSession(BASE, worker.token, 'presence-worker');
    siblingAi = await openSession(BASE, sibling.token, 'presence-sibling');
    bobAi = await openSession(BASE, bobs.token, 'presence-bob');
    const org = await send('POST', '/v1/organisms', alice.token, { name: `Presence ${stamp}`, description: 'x', join_policy: 'open' });
    assert(org.status === 201, `organism: ${org.status} ${JSON.stringify(org.body.error ?? '')}`);
    organismId = org.body.data.organism?.id ?? org.body.data.id;
    for (const who of [bob, carol]) {
        const j = await send('POST', `/v1/organisms/${organismId}/join`, who.token, {});
        assert(j.status < 300, `join: ${j.status} ${JSON.stringify(j.body.error ?? '')}`);
    }
    const dm = await send('POST', '/v1/messages', alice.token, { to: carol.ghii, body: 'Hello' });
    assert(dm.status === 201, `alice writes to carol: ${dm.status} ${JSON.stringify(dm.body.error ?? '')}`);
    const threads = await json('/v1/messages/conversations', as(alice.token));
    const text = JSON.stringify(threads.body.data);
    assert(text.includes(carol.ghii) && !text.includes(bob.ghii), `alice has a conversation with carol and none with bob: ${text.slice(0, 1500)}`);
});

await test('an account that never chose: everybody sees the agent as before', async () => {
    const record = await json('/v1/memory/presence.config', as(alice.token));
    assert(record.status === 404, `alice holds no presence record: ${record.status}`);
    allSeen(await shownTo(bob.token, bobAi), 'bob');
    allSeen(await shownTo(null), 'a visitor');
    assert(await together(carol.token) !== null, 'carol sees it among what they have in common');
    assert((await presenceOf(worker.gaii, bob.token)).status !== 'unknown', 'bob sees its state');
    await ownSideSeesAll();
});

await test('nobody: no other account sees the agent\'s state or time on any surface; the agent stays listed', async () => {
    await choose({ visibility: 'nobody' });
    allHidden(await shownTo(bob.token, bobAi), 'bob');
    allHidden(await shownTo(carol.token), 'carol');
    allHidden(await shownTo(null), 'a visitor');
    assert(await together(carol.token) === null, 'and not among what carol has in common with her');
    for (const target of [worker.gaii, alice.ghii]) {
        const seen = await presenceOf(target, bob.token);
        assert(seen.status === 'unknown' && seen.since === null, `bob asks for ${target}: ${JSON.stringify(seen)}`);
    }
    // What she chose is hers to read.
    const choice = `/v1/memory/${encodeURIComponent(alice.ghii)}/presence.config`;
    assert((await json(choice, as(alice.token))).status === 200, 'alice reads her choice');
    expectHiddenFromOther(await json(choice, as(bob.token)), 'bob at alice\'s choice');
    await ownSideSeesAll();
});

await test('contacts: carol sees the agent, bob and a visitor do not', async () => {
    await choose({ visibility: 'contacts' });
    allSeen(await shownTo(carol.token), 'carol');
    assert(await together(carol.token) !== null, 'carol sees it among what they have in common');
    assert((await presenceOf(worker.gaii, carol.token)).status !== 'unknown', 'carol sees its state');
    allHidden(await shownTo(bob.token, bobAi), 'bob');
    allHidden(await shownTo(null), 'a visitor');
    assert((await presenceOf(worker.gaii, bob.token)).status === 'unknown', 'bob does not');
    await ownSideSeesAll();
});

await test('invisible: the agent looks offline to others, as alice herself does', async () => {
    await choose({ visibility: 'everyone', status: 'invisible' });
    for (const target of [worker.gaii, alice.ghii]) {
        const seen = await presenceOf(target, bob.token);
        assert(seen.status === 'offline', `bob asks for ${target}: ${JSON.stringify(seen)}`);
    }
    assert((await presenceOf(worker.gaii, bob.token)).since === null, 'and the agent has no time');
    allHidden(await shownTo(bob.token, bobAi), 'bob');
    await ownSideSeesAll();
});

await test('back to everyone: everybody sees the agent again', async () => {
    await choose({ status: 'available' });
    allSeen(await shownTo(bob.token, bobAi), 'bob');
    allSeen(await shownTo(null), 'a visitor');
});

finish();
