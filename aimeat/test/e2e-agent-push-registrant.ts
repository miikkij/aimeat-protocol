/**
 * @file test/e2e-agent-push-registrant.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A delivery target (Agent v2 push target) records who registered it, and a key rotation
 *   or a migration ends only the targets the agent's old credentials registered
 *   (services/agent/credential-cut.ts endTargetsItRegistered; services/agent/v2-messaging-ops.ts
 *   registrantOf). Lifecycle Central decision of 2026-12-16; security review portion 19.
 *
 *   WHAT THIS PROVES.
 *   - The list answers `registered_by`: the agent, the owner's GHII, the sibling agent.
 *   - After a rekey, the target the agent registered with its old key (over REST and over the node
 *     MCP) and the one it registered for a sibling are gone, and a turn no longer reaches their
 *     address; the owner's and the sibling's targets for the agent stay and hear the next turn. Before,
 *     every target stayed, so a leaked key's holder went on receiving the agent's turns.
 *   - After a migration of a v1 agent, the target its v1 bearer registered is gone and the owner's stays.
 *   - Another owner cannot register a target for alice's agent, and her list is unchanged.
 *   USE KEPT. The new key and the migrated agent's new key register a target at once, and it hears the
 *   next turn. A target stored before the registrant was recorded stays (test/unit/push-target-registrant.test.ts,
 *   which writes such a row into the store directly).
 *
 *   THIS SUITE OPENS A REAL TUNNEL, as e2e-agent-holder-change does: the test is the connector.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-push-registrant
 * @version-history
 *   2026-12-26 — The waits that prove nothing comes, or how soon it does, keep their time (helpers/whole-wait.ts).
 *   2026-12-16 — The unchanged-list read compares with sameJson, not JSON text (check:json-text-compare).
 *   2026-12-16 — Initial (security review portion 19).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { wholeWait } from './helpers/whole-wait.js';
import { sameJson } from './helpers/same-json.js';
import { openDaemon, keysByAgent, keyFromBase64, mintWith, tokenOf, until, mcpInitialize, mcpCall, startWebhook } from './helpers/enrol-daemon.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const INSTALL = 'pr-always';
const SCOPES = ['memory:read', 'agent:write', 'messages:read'];
const DEF = {
    agent_name: 'placeholder',
    agents: [{ role: 'Keeper', goal: 'keep', backstory: 'You keep notes.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'keep', description: 'Keep this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Keeper' }],
};

console.log('\n=== A rekey or a migration ends the delivery targets the old credential registered, and keeps the others ===\n');

const daemons: { close(): void }[] = [];
const hook = await startWebhook();
let alice!: { name: string; token: string };
let seat!: { gaii: string; token: string };
const authA = () => ({ Authorization: `Bearer ${alice.token}` });
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const gaiiOf = (name: string) => `${name}#${alice.name}@${NODE_ID}`;
const enc = encodeURIComponent;
const targetsOf = async (gaii: string) => (await json(`/v1/agents/v2/push-config?principal=${enc(gaii)}`, { headers: authA() })).body?.data?.push_configs as any[] ?? [];
const labelsOf = async (gaii: string) => (await targetsOf(gaii)).map(t => t.token as string).sort();
const addTarget = (token: string, label: string, principal?: string) => json('/v1/agents/v2/push-config', {
    method: 'PUT', headers: bearer(token), body: JSON.stringify({ url: hook.url, token: label, ...(principal ? { principal } : {}) }),
});
/** The seat agent sends `text` to `to`; answers how many deliveries carrying `label` arrived. */
async function sendAndCount(to: string, text: string, label: string, waitMs: number): Promise<number> {
    const sent = await json('/v1/agents/v2/messages', { method: 'POST', headers: bearer(seat.token), body: JSON.stringify({ to, parts: [{ kind: 'text', text }] }) });
    assert(sent.status === 201, `send ${sent.status}: ${JSON.stringify(sent.body?.error)}`);
    const count = () => hook.received.filter(r => r.body?.token === label && r.body?.message?.parts?.[0]?.text === text).length;
    const end = Date.now() + waitMs;
    while (Date.now() < end && count() === 0) await new Promise(r => setTimeout(r, 100));
    return count();
}

try {
    await test('setup: alice, her connector, a sibling agent and a key-and-card agent', async () => {
        const a = await registerOwner(BASE, `alicepr${Date.now().toString(36)}`);
        alice = { name: a.name, token: a.token };
        const s = await makeAgent(BASE, alice, ['*'], 'pr-seat');
        seat = { gaii: s.gaii, token: s.token };
        daemons.push(await openDaemon(BASE, seat.token, { owner: alice.name, nodeId: NODE_ID, installId: INSTALL, installName: 'Kone', runModes: 'spawn,resident' }));
        await until('the connector to be listed', async () => ((await json('/v1/agents/v2/connectors', { headers: authA() })).body?.data?.connectors as any[] ?? []).some(c => c.id === INSTALL));
        const p = await json('/v1/agents/v2/agent-proposals', {
            method: 'POST', headers: authA(),
            body: JSON.stringify({ name: 'pr-rotor', purpose: 'Keeps notes for the person.', scopes: SCOPES, crew_def: DEF, connector: INSTALL, run_mode: 'spawn' }),
        });
        assert(p.status === 201, `propose ${p.status}: ${JSON.stringify(p.body?.error)}`);
        const r = await json(`/v1/agents/v2/agent-proposals/${p.body.data.proposal.id}/approve`, { method: 'POST', headers: authA(), body: '{}' });
        assert(r.status === 200 && r.body.data.attached === true, `approve ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        assert(keysByAgent.has('pr-rotor'), 'the connector enrolled pr-rotor with a key of its own');
    });

    await test('each target records who registered it: the agent (REST and MCP), the owner, the sibling', async () => {
        const rotor = gaiiOf('pr-rotor');
        const token = tokenOf(await mintWith(BASE, NODE_ID, rotor, keysByAgent.get('pr-rotor')!))!;
        assert((await addTarget(token, 'rotor-own')).status === 201, 'the agent registers its own target');
        assert((await addTarget(token, 'rotor-for-seat', seat.gaii)).status === 201, 'the agent registers one for its sibling');
        assert((await addTarget(alice.token, 'owner-for-rotor', rotor)).status === 201, 'the owner registers one for the agent');
        assert((await addTarget(seat.token, 'seat-for-rotor', rotor)).status === 201, 'the sibling registers one for the agent');
        const init = await mcpInitialize(BASE, token, 'pr-mcp');
        assert(init.status === 200 && typeof init.sessionId === 'string', `the agent opens an MCP session: ${init.status}`);
        const set = await mcpCall(BASE, token, 'tools/call', { name: 'aimeat_v2_push_set', arguments: { url: hook.url, token: 'rotor-mcp' } }, init.sessionId!);
        assert(set.status === 200 && set.body?.result?.isError !== true, `aimeat_v2_push_set: ${JSON.stringify(set.body?.result ?? set.body)}`);
        const by = Object.fromEntries((await targetsOf(rotor)).map(t => [t.token, t.registered_by]));
        assert(by['rotor-own'] === rotor && by['rotor-mcp'] === rotor, `the agent is recorded: ${JSON.stringify(by)}`);
        assert(by['owner-for-rotor'] === `${alice.name}@${NODE_ID}`, `the owner is recorded by GHII: ${JSON.stringify(by)}`);
        assert(by['seat-for-rotor'] === seat.gaii, `the sibling is recorded: ${JSON.stringify(by)}`);
        assert(await sendAndCount(rotor, 'before the rekey', 'rotor-own', 5000) === 1, 'a turn reaches the agent\'s own address before the rekey');
    });

    await test('another owner cannot register a target for alice\'s agent, and her list stays as it is', async () => {
        const rotor = gaiiOf('pr-rotor');
        const before = await labelsOf(rotor);
        const bob = await registerOwner(BASE, `bobpr${Date.now().toString(36)}`);
        expectRefusal(await addTarget(bob.token, 'bob-for-rotor', rotor), 403, 'ACCESS_DENIED');
        assert(sameJson(await labelsOf(rotor), before), `alice's list is unchanged: ${JSON.stringify(await labelsOf(rotor))}`);
    });

    await test('a rekey ends the targets the old key registered, for itself and for the sibling, and keeps the owner\'s and the sibling\'s', async () => {
        const rotor = gaiiOf('pr-rotor');
        const r = await json(`/v1/agents/${enc(rotor)}/rekey`, { method: 'POST', headers: authA(), body: '{}' });
        assert(r.status === 200, `rekey ${r.status}: ${JSON.stringify(r.body?.error)}`);
        keysByAgent.set('pr-rotor', await keyFromBase64(r.body.data.private_key, r.body.data.public_key));
        const left = await labelsOf(rotor);
        assert(JSON.stringify(left) === JSON.stringify(['owner-for-rotor', 'seat-for-rotor']), `only the owner's and the sibling's targets stay, got ${JSON.stringify(left)}`);
        assert(!(await labelsOf(seat.gaii)).includes('rotor-for-seat'), `the old key's target for the sibling is gone: ${JSON.stringify(await labelsOf(seat.gaii))}`);
        assert(await wholeWait(() => sendAndCount(rotor, 'after the rekey', 'rotor-own', 1500)) === 0, 'a turn no longer reaches the old key\'s address');
        assert(hook.received.some(x => x.body?.token === 'owner-for-rotor' && x.body?.message?.parts?.[0]?.text === 'after the rekey'), 'the owner\'s target hears the turn');
    });

    await test('use kept: the new key registers a target at once, and it hears the next turn', async () => {
        const rotor = gaiiOf('pr-rotor');
        const minted = await mintWith(BASE, NODE_ID, rotor, keysByAgent.get('pr-rotor')!);
        assert(minted.status === 200, `the new key mints: ${minted.status} ${JSON.stringify(minted.body?.error)}`);
        assert((await addTarget(tokenOf(minted)!, 'rotor-new')).status === 201, 'the new holder registers a target');
        assert((await labelsOf(rotor)).includes('rotor-new'), 'the owner sees it');
        assert(await sendAndCount(rotor, 'to the new key', 'rotor-new', 5000) === 1, 'a turn reaches the new holder\'s address');
    });

    let veteran!: { gaii: string; token: string };
    await test('a migration ends the target the v1 bearer registered and keeps the owner\'s', async () => {
        const v = await makeAgent(BASE, alice, SCOPES, 'pr-veteran');
        veteran = { gaii: v.gaii, token: v.token };
        assert((await addTarget(v.token, 'vet-own')).status === 201, 'the v1 agent registers its own target');
        assert((await addTarget(alice.token, 'owner-for-vet', v.gaii)).status === 201, 'the owner registers one for it');
        const r = await json('/v1/agents/v2/migrate', { method: 'POST', headers: authA(), body: JSON.stringify({ agents: ['pr-veteran'], install_id: INSTALL }) });
        assert(r.status === 200 && (r.body.data.moved as string[]).includes('pr-veteran'), `migrate ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        const left = await labelsOf(v.gaii);
        assert(JSON.stringify(left) === JSON.stringify(['owner-for-vet']), `only the owner's target stays, got ${JSON.stringify(left)}`);
    });

    await test('use kept: the migrated agent registers a target with its new key, and it hears the next turn', async () => {
        const minted = await mintWith(BASE, NODE_ID, veteran.gaii, keysByAgent.get('pr-veteran')!);
        assert(minted.status === 200, `the new key mints: ${minted.status} ${JSON.stringify(minted.body?.error)}`);
        assert((await addTarget(tokenOf(minted)!, 'vet-new')).status === 201, 'the migrated agent registers a target');
        assert(JSON.stringify(await labelsOf(veteran.gaii)) === JSON.stringify(['owner-for-vet', 'vet-new']), 'the owner sees both');
        assert(await sendAndCount(veteran.gaii, 'to the migrated agent', 'vet-new', 5000) === 1, 'a turn reaches the new address');
    });
} finally {
    for (const d of daemons) d.close();
    await hook.stop();
}

finish();
