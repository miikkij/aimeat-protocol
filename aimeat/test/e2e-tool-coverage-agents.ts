/**
 * @file test/e2e-tool-coverage-agents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent tools on the node MCP, run to their result and read back by the reader who needs it
 *   (Rule 2b, stub scan 2026-12-14). e2e-agent-v2-primitives.ts and e2e-operator-service-phase2.ts run
 *   aimeat_agent_mode_set only to a refusal.
 *     1. aimeat_agent_mode_set: alice's agent holding agent:write sets her other agent's mode; alice reads the
 *        mode in her agent list (GET /v1/agents; the public read by GAII carries no mode). Bob's agent holding agent:write names alice's
 *        agent and is refused, and the mode is read unchanged; alice's agent without agent:write is refused.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-tool-coverage-agents
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (stub scan batch B: aimeat_agent_mode_set).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE, assert, auth, harness, json } from './helpers/purpose-kit.js';

const h = harness('Agent tools run to their result');
const STAMP = Date.now().toString(36);

const alice = await registerOwner(BASE, `tcagalice${STAMP}`);
const bob = await registerOwner(BASE, `tcagbob${STAMP}`);
const target = await makeAgent(BASE, alice, ['memory:read'], `tcagtarget${STAMP}`);
const aliceWriter = await makeAgent(BASE, alice, ['agent:write', 'memory:read'], `tcagwriter${STAMP}`);
const aliceReader = await makeAgent(BASE, alice, ['memory:read'], `tcagreader${STAMP}`);
const bobWriter = await makeAgent(BASE, bob, ['agent:write', 'memory:read'], `tcagbobw${STAMP}`);

const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 400);
/** The target agent's mode as alice reads it on REST. */
const modeOf = async (): Promise<string | undefined> => {
    const r = await json('/v1/agents', { headers: auth(alice.token) });
    assert(r.status === 200, `agent list ${err(r)}`);
    const a = ((r.body.data?.agents ?? []) as any[]).find(x => x.name === target.name);
    assert(!!a, `the target is not on alice's list: ${JSON.stringify(r.body.data).slice(0, 300)}`);
    if (!('mode' in a)) throw new Error(`the list row carries no mode: ${Object.keys(a).join(',')}`);
    return a.mode ?? 'interactive';
};

await h.test('1. aimeat_agent_mode_set: alice reads the new mode on REST and in her list; bob\'s agent and an agent without agent:write change nothing', async () => {
    const before = await modeOf();
    const NEW = before === 'task-runner' ? 'coordinator' : 'task-runner';
    const bobs = await callTool(await openSession(BASE, bobWriter.token, 'tc-ag-bob'), 'aimeat_agent_mode_set', { target_agent_name: target.name, mode: NEW });
    assert(bobs.isError, `bob's agent set alice's agent's mode: ${bobs.text.slice(0, 200)}`);
    const narrow = await callTool(await openSession(BASE, aliceReader.token, 'tc-ag-reader'), 'aimeat_agent_mode_set', { target_agent_name: target.name, mode: NEW });
    assert(narrow.isError, `an agent without agent:write set the mode: ${narrow.text.slice(0, 200)}`);
    assert(await modeOf() === before, 'a refused call changed the mode');

    const set = await callTool(await openSession(BASE, aliceWriter.token, 'tc-ag-writer'), 'aimeat_agent_mode_set', { target_agent_name: target.name, mode: NEW });
    assert(!set.isError, `mode_set: ${set.text.slice(0, 300)}`);
    assert(await modeOf() === NEW, `alice reads ${await modeOf()} after the tool set ${NEW}`);
    const list = await json('/v1/agents', { headers: auth(alice.token) });
    const row = ((list.body.data?.agents ?? []) as any[]).find(a => a.name === target.name);
    assert(list.status === 200 && (row?.mode ?? row?.agentMode ?? row?.agent_mode) === NEW, `alice's agent list: ${JSON.stringify(row)?.slice(0, 300)}`);
});

h.finish();
