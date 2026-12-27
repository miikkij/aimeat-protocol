/**
 * @file test/e2e-agent-dm-new-agent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent that has the name of a removed one reads the 1:1 direct messages that arrived
 *   when it existed, and none of its predecessor's (Jouni, 2026-12-23; services/agent-record/dm-since.ts).
 *     1. Alice's agent scout exchanges messages with bob, is asked a question, sends a broadcast. Alice
 *        removes it and connects a new scout.
 *     2. The new scout's inbox, thread, broadcast result, reaction and answer hold nothing of the old
 *        one: REST, the node MCP and the CLI handlers.
 *     3. A new message in the same conversation reaches it, and only what is new shows beside it.
 *     4. Alice still reads the whole conversation, and so does an agent she lets read her mailbox.
 *     5. The SAME agent approved again on a new device keeps its messages. The thread with the operators
 *        is a group thread and is read as before, by the new agent too.
 *     6. Another account's agent reads none of it.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-dm-new-agent
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 31, D6).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { sameJson } from './helpers/same-json.js';
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';

type Body = Record<string, any>;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string) => json<Body>(path, { headers: auth(token) });
const post = (path: string, token: string, body: unknown) => json<Body>(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const show = (r: { status: number; body: unknown }) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const stamp = Date.now() % 10_000_000;
const OLD_IN = `The old plan ${stamp} from bob`;
const OLD_OUT = `The old answer ${stamp} from scout`;
const OLD_ASK = `The old question ${stamp} from bob`;
const OLD_SUPPORT = `The old report ${stamp} from scout`;
const OLD_CAST = `The old broadcast ${stamp} from scout`;
const NEW_IN = `The new plan ${stamp} from bob`;
const NEW_OUT = `The new answer ${stamp} from scout`;
const SCOPES = ['messages:read', 'messages:send'];
const QUESTIONS = [{ id: 'q1', header: 'Day', prompt: 'Which day?', multiSelect: false, allowOther: false, required: true, options: [{ id: 'mon', label: 'Monday' }, { id: 'tue', label: 'Tuesday' }] }];

console.log('\n=== AIMEAT a new agent with a removed agent\'s name: its direct messages ===\n');

let alice = { name: '', ghii: '', token: '' };
let bob = { name: '', ghii: '', token: '' };
let dave = { name: '', ghii: '', token: '' };
let scout: McpAgent;
let conversationId = '';
let oldInId = '';
let oldAskId = '';
let oldAskConversation = '';
let broadcastId = '';
let supportConversation = '';

const sent = async (token: string, body: Body): Promise<Body> => {
    const r = await post('/v1/messages', token, body);
    assert(r.status === 201, `send: ${show(r)}`);
    return r.body.data.message;
};
const inboxOf = async (token: string): Promise<Body[]> => {
    const r = await get('/v1/messages/agent-inbox?per_page=100', token);
    assert(r.status === 200, `agent-inbox: ${show(r)}`);
    return r.body.data.messages;
};
const threadOf = async (token: string, id: string): Promise<Body[]> => {
    const r = await get(`/v1/messages/agent-thread/${encodeURIComponent(id)}`, token);
    assert(r.status === 200, `agent-thread: ${show(r)}`);
    return r.body.data.messages;
};
const bodies = (ms: Body[]) => ms.map(m => String(m.body)).sort();
const same = (got: string[], want: string[]) => sameJson(got, [...want].sort());

await test('Setup: alice\'s agent scout and bob write to each other; scout is asked a question and sends a broadcast', async () => {
    await registerOwner(BASE, `dnop${stamp}`);
    const a = await registerOwner(BASE, `dnalice${stamp}`);
    const b = await registerOwner(BASE, `dnbob${stamp}`);
    const d = await registerOwner(BASE, `dndave${stamp}`);
    alice = { name: a.name, ghii: a.ghii, token: a.token };
    bob = { name: b.name, ghii: b.ghii, token: b.token };
    dave = { name: d.name, ghii: d.ghii, token: d.token };
    scout = await makeAgent(BASE, alice, SCOPES, 'scout');
    const first = await sent(bob.token, { to: scout.gaii, body: OLD_IN });
    conversationId = first.conversationId;
    oldInId = first.id;
    await sent(scout.token, { to: bob.ghii, body: OLD_OUT, conversation_id: conversationId });
    const ask = await sent(bob.token, { to: scout.gaii, body: OLD_ASK, subject: `Old question ${stamp}`, interactive: { role: 'questions', v: 1, questions: QUESTIONS, submitLabel: 'Send' } });
    oldAskId = ask.id;
    oldAskConversation = ask.conversationId;
    const cast = await post('/v1/messages/broadcast', scout.token, { to: [bob.ghii], mode: 'broadcast', body: OLD_CAST });
    assert(cast.status === 201, `broadcast: ${show(cast)}`);
    broadcastId = cast.body.data.broadcast_id;
    const report = await post('/v1/messages', scout.token, { to: 'support@operators', subject: `Old report ${stamp}`, body: OLD_SUPPORT });
    assert(report.status === 201 && !!report.body.data.conversation_id, `support: ${show(report)}`);
    supportConversation = report.body.data.conversation_id;
    // Read back, as the agent that is there now.
    const inbox = bodies(await inboxOf(scout.token));
    assert(same(inbox, [OLD_IN, OLD_ASK]), `scout reads what bob sent it: ${JSON.stringify(inbox)}`);
    const results = await get(`/v1/messages/broadcast/${broadcastId}`, scout.token);
    assert(results.status === 200 && results.body.data.total === 1, `scout reads its broadcast: ${show(results)}`);
});

await test('1. The same agent approved again on a new device keeps its inbox and its thread', async () => {
    const again = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'scout', scopes: SCOPES });
    const inbox = bodies(await inboxOf(again.token));
    assert(same(inbox, [OLD_IN, OLD_ASK]), `the inbox after the new approval: ${JSON.stringify(inbox)}`);
    const thread = bodies(await threadOf(again.token, conversationId)).filter(t => t === OLD_IN || t === OLD_OUT);
    assert(same(thread, [OLD_IN, OLD_OUT]), `the thread after the new approval: ${JSON.stringify(thread)}`);
});

await test('2. Alice removes scout and connects a new agent of the same name', async () => {
    const gone = await json<Body>('/v1/agents/scout', { method: 'DELETE', headers: auth(alice.token) });
    assert(gone.status === 200, `delete scout: ${show(gone)}`);
    await sleep(20);
    const old = scout.gaii;
    scout = await makeAgent(BASE, alice, SCOPES, 'scout');
    assert(scout.gaii === old, `the new agent has the same identity: ${scout.gaii}`);
});

await test('3. The new scout\'s inbox and the old threads are empty over REST, MCP and the CLI', async () => {
    const inbox = await get('/v1/messages/agent-inbox?per_page=100', scout.token);
    assert(inbox.status === 200, `agent-inbox: ${show(inbox)}`);
    assert(inbox.body.data.messages.length === 0, `no message of the removed agent: ${JSON.stringify(bodies(inbox.body.data.messages))}`);
    assert(!JSON.stringify(inbox.body).includes(OLD_IN), 'the answer names no old message');
    for (const id of [conversationId, oldAskConversation]) {
        const thread = await threadOf(scout.token, id);
        assert(thread.length === 0, `the old thread is not the new agent's: ${JSON.stringify(bodies(thread))}`);
    }
    const session = await openSession(BASE, scout.token);
    for (const [tool, args] of [['aimeat_dm_inbox', {}], ['aimeat_dm_thread', { conversation_id: conversationId }]] as const) {
        const viaMcp = await callTool(session, tool, args);
        assert(!viaMcp.isError && viaMcp.offered, `${tool} over MCP: ${viaMcp.text.slice(0, 300)}`);
        assert(!viaMcp.text.includes(OLD_IN) && !viaMcp.text.includes(OLD_OUT) && !viaMcp.text.includes(OLD_ASK), `${tool} over MCP holds an old message: ${viaMcp.text.slice(0, 300)}`);
        const viaCli = await callToolOnCli(session, tool, args);
        assert(!!viaCli && !viaCli.isError, `${tool} on the CLI: ${viaCli?.text.slice(0, 300)}`);
        assert(Array.isArray(viaCli.data.messages) && viaCli.data.messages.length === 0, `${tool} on the CLI holds an old message: ${viaCli.text.slice(0, 300)}`);
    }
});

await test('4. It cannot answer, mark or read the results of what the removed agent held', async () => {
    const answer = await post('/v1/messages', scout.token, {
        to: bob.ghii, body: 'Monday', conversation_id: oldAskConversation,
        interactive: { role: 'answers', v: 1, answersFor: oldAskId, answers: { q1: { selected: ['mon'] } } },
    });
    expectRefusal(answer, 400, 'INVALID_INPUT');
    const mark = await post(`/v1/messages/${encodeURIComponent(oldInId)}/reactions`, scout.token, { reaction: '✓' });
    expectRefusal(mark, 404, 'NOT_FOUND');
    const results = await get(`/v1/messages/broadcast/${broadcastId}`, scout.token);
    expectRefusal(results, 404, 'NOT_FOUND');
    // Nothing was written: bob's copies carry no answer and no mark.
    const bobs = await get(`/v1/messages/conversations/${encodeURIComponent(conversationId)}`, bob.token);
    const mine = bobs.body.data.messages.find((m: Body) => m.id === oldInId);
    assert(bobs.status === 200 && !!mine && !(mine.reactions?.length), `bob's message has no mark: ${JSON.stringify(mine?.reactions)}`);
    const asked = await get(`/v1/messages/conversations/${encodeURIComponent(oldAskConversation)}`, bob.token);
    assert(asked.status === 200 && !asked.body.data.messages.some((m: Body) => m.interactive?.role === 'answers'), `bob got no answer: ${show(asked)}`);
});

await test('5. A new message in the same conversation reaches it, it answers, and the thread holds only the two', async () => {
    await sleep(20);
    const next = await sent(bob.token, { to: scout.gaii, body: NEW_IN, conversation_id: conversationId });
    assert(next.conversationId === conversationId, 'bob writes into the same conversation');
    const inbox = bodies(await inboxOf(scout.token));
    assert(same(inbox, [NEW_IN]), `the inbox holds the new message alone: ${JSON.stringify(inbox)}`);
    await sent(scout.token, { to: bob.ghii, body: NEW_OUT, conversation_id: conversationId });
    const thread = bodies(await threadOf(scout.token, conversationId));
    assert(same(thread, [NEW_IN, NEW_OUT]), `the thread holds what is new: ${JSON.stringify(thread)}`);
    const mark = await post(`/v1/messages/${encodeURIComponent(next.id)}/reactions`, scout.token, { reaction: '✓' });
    assert(mark.status === 201, `a mark on a message of its own: ${show(mark)}`);
    const seen = await get(`/v1/messages/conversations/${encodeURIComponent(conversationId)}`, bob.token);
    const marked = seen.body.data.messages.find((m: Body) => m.id === next.id);
    assert(marked?.reactions?.length === 1, `bob sees the mark: ${JSON.stringify(marked?.reactions)}`);
});

await test('6. Alice still reads the whole conversation, and so does her agent that reads her mailbox', async () => {
    const whole = await get(`/v1/messages/conversations/${encodeURIComponent(conversationId)}?agent=${encodeURIComponent(scout.gaii)}`, alice.token);
    assert(whole.status === 200, `alice reads her agent's thread: ${show(whole)}`);
    const all = bodies(whole.body.data.messages);
    for (const text of [OLD_IN, OLD_OUT, NEW_IN, NEW_OUT]) assert(all.includes(text), `alice sees "${text}": ${JSON.stringify(all)}`);
    const reader = await makeAgent(BASE, alice, ['messages:read', 'messages:read-as-owner'], 'reader');
    const mailbox = await callTool(await openSession(BASE, reader.token), 'aimeat_dm_thread_as_owner', { conversation_id: conversationId });
    assert(!mailbox.isError && mailbox.text.includes(OLD_IN) && mailbox.text.includes(NEW_IN), `alice's mailbox is whole for the agent she lets read it: ${mailbox.text.slice(0, 400)}`);
});

await test('7. The thread with the operators is read as before by the new agent', async () => {
    const support = bodies(await threadOf(scout.token, supportConversation));
    assert(support.includes(OLD_SUPPORT), `the support thread stays as it is: ${JSON.stringify(support)}`);
});

await test('8. Another account\'s agent of the same name reads none of it', async () => {
    const stranger = await makeAgent(BASE, dave, SCOPES, 'scout');
    assert((await inboxOf(stranger.token)).length === 0, 'dave\'s scout has an empty inbox');
    assert((await threadOf(stranger.token, conversationId)).length === 0, 'dave\'s scout reads no thread of alice\'s');
    const asked = await get(`/v1/messages/conversations/${encodeURIComponent(conversationId)}?agent=${encodeURIComponent(scout.gaii)}`, dave.token);
    expectRefusal(asked, 403, 'FORBIDDEN');
});

finish();
