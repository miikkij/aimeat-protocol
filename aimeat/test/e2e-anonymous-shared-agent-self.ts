/**
 * @file test/e2e-anonymous-shared-agent-self.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's shared anonymous agent is not "the agent itself" on the agent's own routes
 *   (security review portion 20, F-f52e89ead2 and coherence C2).
 *
 *   Every visitor of anonymous mode holds a token for the one agent `shared#anonymous@<node>`, so its
 *   own routes were one visitor writing what every other visitor read: messages to itself (REST and
 *   aimeat_message_send), telemetry, Hello Integration steps, and a task created on itself without
 *   task:write through the self waiver, which aimeat_task_create never gave it. mayActOnAgent
 *   (utils/gaii.ts) now refuses it as "self", and isSelfAgentTarget asks that rule; the MCP message and
 *   onboarding tools refuse it as PUT capabilities and its MCP twin already did.
 *
 *   Designed uses kept: the anonymous token writes and reads back its own `anonymous.*` record; a
 *   member's agent still writes its own messages and creates a task on itself without task:write.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-anonymous-shared-agent-self
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 20).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { refusedWith } from './helpers/surface.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

let tokenOne = '';
let tokenTwo = '';
let visitorOne: McpSession;
let alice: RegisteredOwner;
let member: McpAgent;

const mint = async (): Promise<string> => {
    const r = await json('/v1/auth/anonymous', { method: 'POST' });
    assert(r.status === 200 && typeof r.body.data?.token === 'string', `anonymous token: ${r.status} (anonymous mode must be on)`);
    return r.body.data.token as string;
};

/** The second visitor's reads of the shared agent's messages: every one refused, none with `content`. */
async function secondVisitorReadsNone(content: string): Promise<void> {
    for (const path of ['/v1/agents/shared/messages', '/v1/agents/shared/messages/inbox', '/v1/agents/shared/messages/threads', '/v1/agents/shared/inbox']) {
        const read = await json(path, { headers: auth(tokenTwo) });
        expectRefusal(read, 403, 'ACCESS_DENIED');
        assert(!JSON.stringify(read.body).includes(content), `${path} carried the first visitor's words`);
    }
}

console.log('\n=== The shared anonymous agent on its own routes ===\n');

await test('0. setup: two anonymous visitors and a member agent with no task word', async () => {
    tokenOne = await mint();
    tokenTwo = await mint();
    visitorOne = await openSession(BASE, tokenOne, 'e2e-anon-self-one');
    alice = await registerOwner(BASE, `ass${stamp}`);
    member = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], `member${stamp}`);
});

await test('1. a visitor creates a task on the shared agent: refused on REST as on MCP, and the second visitor lists none', async () => {
    const title = `Visitor note ${stamp}`;
    const r = await json('/v1/agents/shared/tasks', { method: 'POST', headers: auth(tokenOne), body: JSON.stringify({ title, description: 'read me, next visitor' }) });
    expectRefusal(r, 403, 'SCOPE_DENIED');
    const mcp = await callTool(visitorOne, 'aimeat_task_create', { title });
    assert(mcp.isError, `MCP create: ${mcp.text.slice(0, 200)}`);
    const list = await json('/v1/agents/shared/tasks', { headers: auth(tokenTwo) });
    assert(list.status === 200, `the second visitor's list: ${list.status} ${JSON.stringify(list.body?.error)}`);
    assert(!(list.body.data.tasks as Array<{ title: string }>).some(t => t.title === title), `the second visitor read the task: ${JSON.stringify(list.body).slice(0, 300)}`);
});

await test('2. a visitor writes a message to the shared agent: 403 on REST and MCP, and the second visitor reads none', async () => {
    const content = `Hello next visitor ${stamp}`;
    const r = await json('/v1/agents/shared/messages', { method: 'POST', headers: auth(tokenOne), body: JSON.stringify({ direction: 'outbound', content }) });
    expectRefusal(r, 403, 'ACCESS_DENIED');
    await secondVisitorReadsNone(content);
    const mcp = await callTool(visitorOne, 'aimeat_message_send', { content });
    refusedWith(mcp, { mcp: 'AUTH_REQUIRED', cli: 'ACCESS_DENIED' }, 'MCP send');
    await secondVisitorReadsNone(content);
    const inbox = await callTool(visitorOne, 'aimeat_message_inbox', {});
    refusedWith(inbox, { mcp: 'AUTH_REQUIRED', cli: 'ACCESS_DENIED' }, 'MCP inbox');
});

await test('3. a visitor reports telemetry and an onboarding step for the shared agent: refused on REST and MCP', async () => {
    const tel = await json('/v1/agents/shared/telemetry', { method: 'POST', headers: auth(tokenOne), body: JSON.stringify({ type: 'agent_report', data: { status: 'ok' } }) });
    expectRefusal(tel, 403, 'ACCESS_DENIED');
    const telMcp = await callTool(visitorOne, 'aimeat_agent_telemetry_report', { type: 'agent_report', data: { status: 'ok' } });
    assert(telMcp.isError, `MCP telemetry: ${telMcp.text.slice(0, 200)}`);
    const readTel = await json('/v1/agents/shared/telemetry', { headers: auth(tokenTwo) });
    expectRefusal(readTel, 403, 'ACCESS_DENIED');
    const step = await json('/v1/agents/shared/onboarding/step/identify_platform', { method: 'POST', headers: auth(tokenOne), body: JSON.stringify({ platform: 'forged', model: 'forged-1' }) });
    expectRefusal(step, 403, 'FORBIDDEN');
    const stepMcp = await callTool(visitorOne, 'aimeat_onboarding_identify_platform', { platform: 'forged', model: 'forged-1' });
    refusedWith(stepMcp, { mcp: 'AUTH_REQUIRED', cli: 'FORBIDDEN' }, 'MCP step');
    const readOnb = await json('/v1/agents/shared/onboarding', { headers: auth(tokenTwo) });
    expectRefusal(readOnb, 403);
    assert(!JSON.stringify(readOnb.body).includes('forged'), 'the onboarding read carried the forged platform');
});

await test('4. use kept: the anonymous token writes its own anonymous.* record and the second visitor reads it', async () => {
    const key = `anonymous.self.${stamp}`;
    const w = await json('/v1/memory', { method: 'POST', headers: auth(tokenOne), body: JSON.stringify({ key, value: { text: 'hi' } }) });
    assert(w.status === 201, `anonymous write: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const r = await json(`/v1/memory/${key}`, { headers: auth(tokenTwo) });
    assert(r.status === 200 && r.body.data?.value?.text === 'hi', `read back: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error).slice(0, 200)}`);
});

await test('5. use kept: a member\'s agent writes its own message and creates a task on itself without task:write', async () => {
    const m = await json(`/v1/agents/${member.name}/messages`, { method: 'POST', headers: auth(member.token), body: JSON.stringify({ direction: 'outbound', content: `Mine ${stamp}` }) });
    assert(m.status === 201, `own message: ${m.status} ${JSON.stringify(m.body?.error)}`);
    const hist = await json(`/v1/agents/${member.name}/messages`, { headers: auth(alice.token) });
    assert((hist.body.data.messages as Array<{ content: string }>).some(x => x.content === `Mine ${stamp}`), 'alice reads her agent\'s message');
    const t = await json(`/v1/agents/${member.name}/tasks`, { method: 'POST', headers: auth(member.token), body: JSON.stringify({ title: `Self task ${stamp}` }) });
    assert(t.status === 201, `self task: ${t.status} ${JSON.stringify(t.body?.error)}`);
    const read = await json(`/v1/agents/${member.name}/tasks/${t.body.data.task.id}`, { headers: auth(alice.token) });
    assert(read.status === 200 && read.body.data.task.title === `Self task ${stamp}`, `alice reads the task: ${read.status}`);
});

finish();
