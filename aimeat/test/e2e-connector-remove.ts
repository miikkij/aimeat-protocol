/**
 * @file test/e2e-connector-remove.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing a computer from the owner's list ends the keys of the agents on it
 *   (services/agents/remove-computer.ts, DELETE /v1/agents/v2/connectors/:id and the MCP tool
 *   aimeat_connector_remove).
 *
 *   WHAT THIS PROVES.
 *   - A computer that was given away or lost kept the keys of its agents after it left the list, and
 *     each went on working until it expired. Now each key and each older token on it is refused.
 *   - No other agent is touched: the one on the owner's other computer keeps its key.
 *   - A connected computer is removed only when the caller says so, and is then cut off.
 *   - The owner's removal sends the agents to the next computer; an agent's removal does not, because
 *     moving an agent to a computer is the owner in person.
 *   - The MCP tool answers the same, needs agent:write, and says nothing about another account.
 *
 *   THIS SUITE OPENS REAL TUNNELS, as e2e-agent-connectors does.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=connector-remove
 * @version-history
 *   2026-12-29 — Initial (consumer accounts phase 8).
 */
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { wholeWait } from './helpers/whole-wait.js';
import { keysByAgent, mintWith, openDaemon, until, type TestDaemon, type TestKey } from './helpers/enrol-daemon.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const DEF = {
    agent_name: 'placeholder',
    agents: [{ role: 'Watcher', goal: 'watch', backstory: 'You watch.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'watch', description: 'Watch this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Watcher' }],
};

console.log('\n=== Removing a computer ends the keys of its agents ===\n');

const stamp = Date.now().toString(36);
const alice = await registerOwner(BASE, `alicerm${stamp}`);
const bob = await registerOwner(BASE, `bobrm${stamp}`);
const authA = { Authorization: `Bearer ${alice.token}` };
const gaiiOf = (name: string) => `${name}#${alice.name}@${NODE_ID}`;
const connectorOf = async (id: string) => ((await json('/v1/agents/v2/connectors', { headers: authA })).body?.data?.connectors as any[] ?? []).find(c => c.id === id);
const recordOf = async (name: string) => ((await json(`/v1/agents?owner=${alice.name}`, { headers: authA })).body.data.agents as any[]).find(x => x.name === name);
const keyWorks = async (name: string, key: TestKey) => (await mintWith(BASE, NODE_ID, gaiiOf(name), key)).status === 200;
const tokenStatus = async (token: string) => (await json('/v1/agents/v2/connectors', { headers: { Authorization: `Bearer ${token}` } })).status;
const remove = (auth: Record<string, string>, id: string, query = '') => json(`/v1/agents/v2/connectors/${encodeURIComponent(id)}${query}`, { method: 'DELETE', headers: auth });
const daemonOf = (token: string, id: string) => openDaemon(BASE, token, { owner: alice.name, nodeId: NODE_ID, installId: id, installName: `Kone ${id}`, runModes: 'spawn' });

/** One computer of alice's with its own older agent and one key-and-card agent enrolled on it. */
async function machineWithAgent(id: string, agent: string, opts: { lateAnswer?: boolean } = {}) {
    const seat = await makeAgent(BASE, alice, ['*'], `seat-${id}`);
    const d = await daemonOf(seat.token, id);
    d.lateAnswer = opts.lateAnswer === true;
    await until(`${id} to be listed`, async () => !!(await connectorOf(id)));
    const p = await json('/v1/agents/v2/agent-proposals', {
        method: 'POST', headers: authA,
        body: JSON.stringify({ name: agent, purpose: 'Watches the sources and reports what changed.', scopes: ['memory:read'], crew_def: DEF, connector: id }),
    });
    assert(p.status === 201, `setup: propose ${p.status}: ${JSON.stringify(p.body?.error)}`);
    const ok = await json(`/v1/agents/v2/agent-proposals/${p.body.data.proposal.id}/approve`, { method: 'POST', headers: authA, body: '{}' });
    assert(opts.lateAnswer ? ok.body?.data?.attached === false : ok.body?.data?.attached === true, `setup: ${agent} is enrolled on ${id}: ${JSON.stringify(ok.body?.data?.attach_problem ?? ok.body?.error)}`);
    await until(`${id} to hold ${agent}`, async () => ((await connectorOf(id))?.agents as string[] ?? []).includes(agent));
    return { seat, d, key: keysByAgent.get(agent)! };
}
/** The node writes a computer down about two seconds after it connected (connector/registry.ts SETTLE_MS); closed before that, it leaves no row. */
async function stored(id: string) {
    await until(`${id} to be listed`, async () => !!(await connectorOf(id)));
    await wholeWait(() => new Promise(res => setTimeout(res, 3000)));
}
async function away(id: string, d: TestDaemon) {
    d.close();
    await until(`${id} to read as away`, async () => (await connectorOf(id))?.online === false);
}

await test('removing a computer ends the keys of the agents on it, and of no other agent', async () => {
    const [gone, kept] = [await machineWithAgent('old-pc', 'old-pc-watcher'), await machineWithAgent('kept-pc', 'kept-pc-watcher')];
    await away('old-pc', gone.d);
    assert(await keyWorks('old-pc-watcher', gone.key), 'setup: the key works while the computer is only switched off');
    assert(await tokenStatus(gone.seat.token) === 200, 'setup: and so does the older agent\'s token');
    const r = await remove(authA, 'old-pc');
    assert(r.status === 200, `remove ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(!(await connectorOf('old-pc')), 'it has left the list');
    assert(!(await keyWorks('old-pc-watcher', gone.key)), 'the key of the agent on it gives no credential any more');
    const seat = await tokenStatus(gone.seat.token);
    assert(seat === 401, `the token of the older agent on it is refused, got ${seat}`);
    assert([...(r.body.data.keys_ended ?? [])].sort().join() === 'old-pc-watcher,seat-old-pc', `the answer names whose keys ended, got ${JSON.stringify(r.body.data)}`);
    assert(await keyWorks('kept-pc-watcher', kept.key), 'the agent on the other computer keeps its key');
    assert(await tokenStatus(kept.seat.token) === 200, 'and so does the older agent there');
    await away('kept-pc', kept.d);
});

await test('an agent whose computer the owner removed gets a new key from the next computer', async () => {
    assert(!(await recordOf('old-pc-watcher'))?.enrolled_at, 'it waits for a computer');
    const seat = await makeAgent(BASE, alice, ['*'], 'seat-new-pc');
    const d = await daemonOf(seat.token, 'new-pc');
    await until('the new computer to be offered the agent', () => d.offered.includes('old-pc-watcher'));
    await until('the agent to hold a key again', async () => !!(await recordOf('old-pc-watcher'))?.enrolled_at);
    assert(await keyWorks('old-pc-watcher', keysByAgent.get('old-pc-watcher')!), 'and that key works');
    await away('new-pc', d);
});

await test('an agent that removes a computer ends its keys and cannot draw its agents to another one', async () => {
    const gone = await machineWithAgent('lent-pc', 'lent-pc-watcher');
    await away('lent-pc', gone.d);
    const mover = await makeAgent(BASE, alice, ['memory:read', 'agent:write'], 'seat-mover');
    const r = await remove({ Authorization: `Bearer ${mover.token}` }, 'lent-pc');
    assert(r.status === 200, `remove by the agent ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(!(await connectorOf('lent-pc')), 'it has left the list');
    assert(!(await keyWorks('lent-pc-watcher', gone.key)), 'the key ended');
    const d = await daemonOf(mover.token, 'mover-pc');
    // The offer comes about two seconds after the first socket; twice that is enough to see none.
    await wholeWait(() => new Promise(res => setTimeout(res, 5000)));
    assert(!d.offered.includes('lent-pc-watcher'), `the agent is offered to nobody, got ${JSON.stringify(d.offered)}`);
    const moved = await json('/v1/agents/v2/agents/lent-pc-watcher/move', { method: 'POST', headers: authA, body: JSON.stringify({ install_id: 'mover-pc' }) });
    assert(moved.status === 200 && moved.body.data.attached === true, `the owner sends it on in person: ${moved.status} ${JSON.stringify(moved.body?.error)}`);
    assert(await keyWorks('lent-pc-watcher', keysByAgent.get('lent-pc-watcher')!), 'and its new key works');
    await away('mover-pc', d);
});

await test('an agent that waited for the removed computer is not drawn to another one by the agent that removed it', async () => {
    const seat = await makeAgent(BASE, alice, ['*'], 'seat-wait-pc');
    const d = await daemonOf(seat.token, 'wait-pc');
    await stored('wait-pc');
    await away('wait-pc', d);
    const p = await json('/v1/agents/v2/agent-proposals', { method: 'POST', headers: authA, body: JSON.stringify({ name: 'waiting-one', purpose: 'Watches the sources and reports what changed.', scopes: ['memory:read'], crew_def: DEF, connector: 'wait-pc' }) });
    assert((await json(`/v1/agents/v2/agent-proposals/${p.body?.data?.proposal?.id}/approve`, { method: 'POST', headers: authA, body: '{}' })).status === 200, 'setup: approved');
    assert((await connectorOf('wait-pc'))?.waiting?.includes('waiting-one'), 'setup: it waits for that computer');
    const mover = await makeAgent(BASE, alice, ['memory:read', 'agent:write'], 'seat-mover-2');
    const r = await remove({ Authorization: `Bearer ${mover.token}` }, 'wait-pc');
    assert(r.status === 200 && r.body.data.owner_moves.includes('waiting-one'), `the answer leaves it to the owner: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    const own = await daemonOf(mover.token, 'mover-pc-2');
    await wholeWait(() => new Promise(res => setTimeout(res, 5000)));
    assert(!own.offered.includes('waiting-one'), `offered to nobody, got ${JSON.stringify(own.offered)}`);
    await away('mover-pc-2', own);
});

await test('an older agent that works on another computer now loses the sign-in it left on the removed one', async () => {
    const seat = await makeAgent(BASE, alice, ['*'], 'seat-two-pcs');
    const first = await daemonOf(seat.token, 'first-pc');
    await until('first-pc to hold it', async () => ((await connectorOf('first-pc'))?.agents ?? []).includes('seat-two-pcs'));
    await stored('first-pc');
    await away('first-pc', first);
    const second = await daemonOf(seat.token, 'second-pc');
    await until('first-pc to say that it was there', async () => ((await connectorOf('first-pc'))?.signed_in_before ?? []).includes('seat-two-pcs'));
    const r = await remove(authA, 'first-pc');
    assert(r.status === 200 && r.body.data.sign_in_again.includes('seat-two-pcs'), `the answer names it: ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    assert(await tokenStatus(seat.token) === 401, 'and its token is refused');
    second.close();
});

await test('an id that is another computer\'s name removes neither', async () => {
    const seat = await makeAgent(BASE, alice, ['*'], 'seat-twin');
    const a = await daemonOf(seat.token, 'twin-pc');
    await stored('twin-pc');
    await away('twin-pc', a);
    const b = await daemonOf(seat.token, 'twin-other');
    await stored('twin-other');
    await away('twin-other', b);
    const named = await json('/v1/agents/v2/connectors/twin-other', { method: 'PATCH', headers: authA, body: JSON.stringify({ name: 'twin-pc' }) });
    assert(named.status === 200, `setup: name ${named.status}: ${JSON.stringify(named.body?.error)}`);
    const r = await remove(authA, 'twin-pc');
    assert(r.status === 409 && r.body?.error?.code === 'AMBIGUOUS_CONNECTOR', `asked which one, got ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(!!(await connectorOf('twin-pc')) && !!(await connectorOf('twin-other')), 'both are still there');
});

await test('an agent that a slow computer took after the offer was over loses its key with the computer', async () => {
    const quiet = await machineWithAgent('quiet-pc', 'quiet-pc-watcher', { lateAnswer: true });
    await away('quiet-pc', quiet.d);
    assert(await keyWorks('quiet-pc-watcher', quiet.key), 'setup: the key works');
    assert((await remove(authA, 'quiet-pc')).status === 200, 'removed');
    assert(!(await keyWorks('quiet-pc-watcher', quiet.key)), 'and the key ended');
});

await test('a computer that is still connected is removed when the caller says so, and is cut off', async () => {
    const lost = await machineWithAgent('lost-pc', 'lost-pc-watcher');
    const plain = await remove(authA, 'lost-pc');
    assert(plain.status === 409 && plain.body?.error?.code === 'CONNECTOR_ONLINE', `without saying so it is refused as before, got ${plain.status}`);
    assert(await keyWorks('lost-pc-watcher', lost.key), 'and nothing ended');
    const r = await remove(authA, 'lost-pc', '?connected=true');
    assert(r.status === 200, `remove a connected computer ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(!(await keyWorks('lost-pc-watcher', lost.key)), 'its agent\'s key ended');
    assert(await tokenStatus(lost.seat.token) === 401, 'its older agent\'s token is refused');
    await until('the node to cut the socket off', () => lost.d.cutOff);
    await wholeWait(() => new Promise(res => setTimeout(res, 2500)));
    assert(!(await connectorOf('lost-pc')), 'and it does not come back to the list');
    lost.d.close();
});

await test('an AI removes a computer over MCP with agent:write, and is refused without it', async () => {
    const gone = await machineWithAgent('mcp-pc', 'mcp-pc-watcher');
    await away('mcp-pc', gone.d);
    const named = await json('/v1/agents/v2/connectors/mcp-pc', { method: 'PATCH', headers: authA, body: JSON.stringify({ name: 'Mökin kone' }) });
    assert(named.status === 200 && (await connectorOf('mcp-pc'))?.name === 'Mökin kone', `setup: name ${named.status}`);
    const reader = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], 'plain-reader');
    const without = await callTool(await openSession(BASE, reader.token), 'aimeat_connector_remove', { connector: 'mcp-pc' });
    assert(without.isError && !!(await connectorOf('mcp-pc')), `an agent without agent:write is refused, got ${without.text}`);
    const stranger = await makeAgent(BASE, bob, ['*'], 'seat-bob');
    const other = await callTool(await openSession(BASE, stranger.token), 'aimeat_connector_remove', { connector: 'mcp-pc' });
    assert(other.isError && /NOT_FOUND/.test(other.text), `another account's agent learns nothing, got ${other.text}`);
    assert(!!(await connectorOf('mcp-pc')) && await keyWorks('mcp-pc-watcher', gone.key), 'and the computer and its key are as they were');
    const writer = await makeAgent(BASE, alice, ['*'], 'seat-writer');
    const withWord = await callTool(await openSession(BASE, writer.token), 'aimeat_connector_remove', { connector: 'Mökin kone' });
    assert(!withWord.isError && (withWord.data?.keys_ended ?? []).includes('mcp-pc-watcher'), `by the computer's name, got ${withWord.text}`);
    assert(!(await connectorOf('mcp-pc')), 'it has left the list');
    assert(!(await keyWorks('mcp-pc-watcher', gone.key)), 'and the key ended');
});

finish();
