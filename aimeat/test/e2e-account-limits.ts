/**
 * @file test/e2e-account-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits of one account on a node that is open to people who do not know each other
 *   (src/config/account-limits.ts), each over REST and over the node's MCP tools:
 *     - messages.new_people_per_day: how many people who have not accepted it one account writes to in a
 *       day, its agents counted with it, and a lower number while the account is new;
 *     - messages.one_until_accepted: one message waits with a person who has not accepted the sender,
 *       and the next one is refused before anything is stored, with an answer that is the same whether
 *       the person blocked the sender or has not answered;
 *     - quota.per_account: a person, their agents and their apps share one memory quota, one file quota
 *       and one key limit.
 *   With the settings off nothing changes. It starts its own node in this process (28751), so that a
 *   setting is changed at once and the stored count can be read.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-account-limits
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import { bootNode, type BootedNode } from './helpers/boot-node.js';
import { ownNodeDb, runBackend } from './helpers/own-node-db.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { assert, finish, jsonAt, test } from './helpers/harness.js';
import { NODE_MODE_DEFAULTS } from '../src/config/node-mode.js';
import { receiveFederatedMessage } from '../src/services/message/federated-intake.js';

const PORT = 28751;
const S = Date.now().toString(36).slice(-5);
const KB = 1024;
const MB = 1024 * KB;

type Answer = { status: number; body: any; headers: Headers };
interface Who { name: string; ghii: string; token: string }

let node!: BootedNode;
let json: ReturnType<typeof jsonAt>;
let op: Who;
let made = 0;

const send = (method: string, path: string, token: string, body?: unknown): Promise<Answer> =>
    json(path, { method, retry429: false, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const said = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 400)}`;
const codeOf = (r: { body: any }): string | undefined => r.body?.error?.code;

/** A new account; every scenario takes its own, so no count of another one reaches it. */
const person = async (what: string): Promise<Who> => registerOwner(node.baseUrl, `${what}${S}${++made}`);
const people = async (what: string, n: number): Promise<Who[]> => {
    const out: Who[] = [];
    for (let i = 0; i < n; i++) out.push(await person(what));
    return out;
};
const agentOf = async (who: Who, scopes: string[] = ['*']): Promise<{ agent: McpAgent; mcp: McpSession }> => {
    const agent = await makeAgent(node.baseUrl, who, scopes);
    return { agent, mcp: await openSession(node.baseUrl, agent.token, `limits-${agent.name}`) };
};

/** The settings of this suite, as the running node reads them. */
const settings = (values: Record<string, number | boolean>): void => { Object.assign(node.config, values); };
const OFF = {
    messagesNewPeoplePerDay: 0, messagesNewAccountPeoplePerDay: 0, messagesNewAccountDays: 7,
    messagesOneUntilAccepted: false, quotaPerAccount: false,
};
const QUOTAS = { memoryQuotaMb: 1, storageQuotaMb: 1 };

const write = (from: { token: string }, to: string, body: string, extra: Record<string, unknown> = {}) =>
    send('POST', '/v1/messages', from.token, { to, body, ...extra });
const accept = async (who: Who, contact: string): Promise<void> => {
    const r = await send('POST', `/v1/messages/requests/${encodeURIComponent(contact)}/accept`, who.token, {});
    assert(r.status === 200, `${who.name} accepts ${contact}: ${said(r)}`);
};
/** Every message stored under a mailbox whose text holds `word`, read from the storage itself. */
const copiesWith = async (owner: string, other: string, word: string): Promise<number> => {
    const { conversationIdFor } = await import('../src/utils/messaging.js');
    const { messages } = await node.storage.listConversation(owner, conversationIdFor(owner, other));
    return messages.filter(m => m.body.includes(word)).length;
};
const bells = async (who: Who): Promise<number> => {
    const r = await send('GET', '/v1/notifications?limit=100', who.token);
    assert(r.status === 200, `the notices of ${who.name}: ${said(r)}`);
    return ((r.body.data.notifications ?? r.body.data.items ?? []) as unknown[]).length;
};

console.log('\n=== THE LIMITS OF ONE ACCOUNT ===\n');

await test('fixture: a node with an operator', async () => {
    // On SQLite a file and not memory: a node whose database is in memory keeps no change of a setting.
    const file = runBackend() === 'sqlite' ? (await ownNodeDb('account_limits')).config : {};
    node = await bootNode({ port: PORT, nodeId: 'account-limits-001-test', dbTag: 'account_limits', configure: c => { Object.assign(c, file, { registrationMode: 'open' }); } });
    json = jsonAt(node.baseUrl);
    op = await setupOperator(node.baseUrl, node.adminPw, `alop${S}`);
});

await test('the settings: each is off in the code, on in consumer mode, and the operator changes it on the Config page', async () => {
    const running = node.config as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(OFF)) assert(running[key] === value, `${key} starts as ${String(running[key])}, not ${String(value)}`);
    // The mode names only what it changes: an account is new for 7 days in both modes.
    const consumer: Record<string, unknown> = { messagesNewAccountDays: OFF.messagesNewAccountDays };
    Object.assign(consumer, Object.fromEntries(NODE_MODE_DEFAULTS.consumer.map(d => [d.key, d.value])));
    const wanted = { messagesNewPeoplePerDay: 20, messagesNewAccountPeoplePerDay: 5, messagesNewAccountDays: 7, messagesOneUntilAccepted: true, quotaPerAccount: true };
    for (const [key, value] of Object.entries(wanted)) assert(consumer[key] === value, `consumer mode gives ${key} ${String(consumer[key])}, not ${String(value)}`);
    const changes = [
        { path: 'messages.new_people_per_day', value: 3 }, { path: 'messages.new_account_people_per_day', value: 2 },
        { path: 'messages.new_account_days', value: 9 }, { path: 'messages.one_until_accepted', value: true }, { path: 'quota.per_account', value: true },
    ];
    const r = await send('PUT', '/v1/admin/config', op.token, { changes });
    assert(r.status === 200, `the operator sets them: ${said(r)}`);
    assert(running.messagesNewPeoplePerDay === 3 && running.quotaPerAccount === true, `the running node has them: ${JSON.stringify(running.messagesNewPeoplePerDay)}`);
    const back = await send('PUT', '/v1/admin/config', op.token, { changes: changes.map(c => ({ path: c.path, value: { 'messages.new_people_per_day': 0, 'messages.new_account_people_per_day': 0, 'messages.new_account_days': 7, 'messages.one_until_accepted': false, 'quota.per_account': false }[c.path] })) });
    assert(back.status === 200, `and sets them back: ${said(back)}`);
});

// ── 1. The settings off ──

await test('settings off: a person writes twice to somebody who has not answered, and to any number of people', async () => {
    settings(OFF);
    const alice = await person('offa');
    const [bob, ...others] = await people('offb', 4);
    for (const word of ['first', 'second']) assert((await write(alice, bob!.ghii, word)).status === 201, `the ${word} message to bob`);
    for (const o of others) assert((await write(alice, o.ghii, 'hello')).status === 201, `a message to ${o.name}`);
    assert(await copiesWith(bob!.ghii, alice.ghii, 'second') === 1, 'both messages are with bob');
});

await test('settings off: somebody blocked is told so, as before, and their copy says it did not arrive', async () => {
    const [alice, bob] = [await person('ofb1'), await person('ofb2')];
    assert((await send('POST', `/v1/messages/contacts/${encodeURIComponent(alice.ghii)}/block`, bob.token, {})).status === 200, 'bob blocks alice');
    const r = await write(alice, bob.ghii, 'blockedword');
    assert(r.status === 403 && codeOf(r) === 'BLOCKED', `the answer: ${said(r)}`);
    assert(await copiesWith(alice.ghii, bob.ghii, 'blockedword') === 1, 'the sender keeps an undelivered copy');
});

// ── 2. New people in a day ──

/** The refusal names the limit, the setting and when it opens again. */
function isDayLimit(r: Answer, what: string): void {
    assert(r.status === 429 && codeOf(r) === 'RATE_LIMITED', `${what}: ${said(r)}`);
    const wait = Number(r.headers.get('retry-after'));
    assert(wait > 0 && wait <= 86_400, `${what} says when it opens again: Retry-After ${String(r.headers.get('retry-after'))}`);
    assert(/messages\.new/.test(r.body.error.message) && /have not accepted/.test(r.body.error.message), `${what} names the limit: ${r.body.error.message}`);
}

await test('new people: the third person of the day is refused over REST, is in neither thread, and rings no bell', async () => {
    settings({ ...OFF, messagesNewPeoplePerDay: 2, messagesNewAccountDays: 0 });
    const alice = await person('npa');
    const [one, two, three] = await people('npb', 3);
    assert((await write(alice, one!.ghii, 'hello')).status === 201, 'the first person');
    assert((await write(alice, two!.ghii, 'hello')).status === 201, 'the second person');
    const before = await bells(three!);
    isDayLimit(await write(alice, three!.ghii, 'thirdword'), 'the third person');
    assert(await copiesWith(alice.ghii, three!.ghii, 'thirdword') === 0, 'alice has a copy of the refused message');
    assert(await copiesWith(three!.ghii, alice.ghii, 'thirdword') === 0, 'the third person has the refused message');
    assert(await bells(three!) === before, 'the refused message rang a bell');
    assert((await write(alice, one!.ghii, 'again')).status === 201, 'the first person again: the same person counts once');
});

await test('new people: an agent has no number of its own, over REST or over MCP', async () => {
    const alice = await person('agna');
    const [one, two, three] = await people('agnb', 3);
    const { agent, mcp } = await agentOf(alice);
    assert((await write(alice, one!.ghii, 'hello')).status === 201, 'the person writes to one');
    const byTool = await callTool(mcp, 'aimeat_dm_send', { to: two!.ghii, body: 'hello' });
    assert(!byTool.isError, `the agent writes to another over MCP: ${byTool.text.slice(0, 300)}`);
    isDayLimit(await write(agent, three!.ghii, 'agentword'), 'the agent over REST');
    const refused = await callTool(mcp, 'aimeat_dm_send', { to: three!.ghii, body: 'agentword' });
    assert(refused.isError && refused.text.includes('RATE_LIMITED') && refused.text.includes('messages.new'), `the agent over MCP: ${refused.text.slice(0, 300)}`);
    isDayLimit(await write(alice, three!.ghii, 'agentword'), 'and the person');
    assert(await copiesWith(three!.ghii, agent.gaii, 'agentword') === 0, 'the refused message is with nobody');
});

await test('new people: an answer to somebody who wrote first, and a message to an accepted contact, are not counted', async () => {
    const alice = await person('accs');
    const [one, two, three, four] = await people('accb', 4);
    for (const p of [one!, two!]) assert((await write(alice, p.ghii, 'hello')).status === 201, `a new person ${p.name}`);
    assert((await write(three!, alice.ghii, 'I write first')).status === 201, 'the third person writes to alice');
    assert((await write(alice, three!.ghii, 'an answer')).status === 201, 'alice answers them');
    const { agent } = await agentOf(four!);
    assert((await write(agent, alice.ghii, 'an agent writes first')).status === 201, 'an agent of the fourth person writes to alice');
    const answer = await write(alice, agent.gaii, 'an answer to the agent');
    assert(answer.status === 201, `alice answers the agent: ${said(answer)}`);
    isDayLimit(await write(alice, (await person('accx')).ghii, 'one more'), 'a new person after them');
    await accept(one!, alice.ghii);
    assert((await write(alice, one!.ghii, 'to a contact')).status === 201, 'an accepted contact');
});

await test('new people: another account has its own number', async () => {
    const [alice, zoe] = [await person('otha'), await person('othz')];
    const [one, two, three] = await people('othb', 3);
    for (const p of [one!, two!]) assert((await write(alice, p.ghii, 'hello')).status === 201, `alice to ${p.name}`);
    isDayLimit(await write(alice, three!.ghii, 'hello'), 'alice is at her number');
    assert((await write(zoe, three!.ghii, 'hello')).status === 201, 'zoe is not');
});

await test('new people: messages at the same moment do not pass the limit together', async () => {
    const alice = await person('raca');
    const crowd = await people('racb', 6);
    const { agent } = await agentOf(alice);
    const answers = await Promise.all(crowd.map((p, i) => write(i % 2 ? agent : alice, p.ghii, 'at once')));
    const sent = answers.filter(r => r.status === 201).length;
    assert(sent === 2, `${sent} of 6 went out, and the limit is 2: ${answers.map(r => r.status).join(' ')}`);
    assert(answers.filter(r => r.status === 429).length === 4, `the others are refused: ${answers.map(said).join(' | ')}`);
});

await test('new people: a broadcast counts each of them, and one that does not fit reaches nobody', async () => {
    const alice = await person('brda');
    const crowd = await people('brdb', 3);
    const { mcp } = await agentOf(alice);
    const big = await send('POST', '/v1/messages/broadcast', alice.token, { to: crowd.map(p => p.ghii), mode: 'broadcast', body: 'broadword' });
    isDayLimit(big, 'a broadcast to three');
    const byTool = await callTool(mcp, 'aimeat_dm_broadcast', { to: crowd.map(p => p.ghii), body: 'broadword' });
    assert(byTool.isError && byTool.text.includes('RATE_LIMITED'), `the same over MCP: ${byTool.text.slice(0, 300)}`);
    for (const p of crowd) assert(await copiesWith(p.ghii, alice.ghii, 'broadword') === 0, `${p.name} has the refused broadcast`);
    const fits = await send('POST', '/v1/messages/broadcast', alice.token, { to: crowd.slice(0, 2).map(p => p.ghii), mode: 'broadcast', body: 'fitword' });
    assert(fits.status === 201 && fits.body.data.sent === 2, `a broadcast to two: ${said(fits)}`);
    isDayLimit(await write(alice, crowd[2]!.ghii, 'after it'), 'and the number is used');
});

await test('new people: a group invitation counts, and who does not fit is named', async () => {
    const alice = await person('grpa');
    const crowd = await people('grpb', 3);
    const r = await send('POST', '/v1/messages/groups', alice.token, { members: crowd.map(p => p.ghii), subject: 'A trip', body: 'Shall we go?' });
    assert(r.status === 201, `the group opens with those who fit: ${said(r)}`);
    const members = r.body.data.members as Array<{ identity: string; result: string; code?: string; message?: string }>;
    assert(members.filter(m => m.result === 'invited').length === 2, `two are invited: ${JSON.stringify(members)}`);
    const left = members.find(m => m.result === 'refused');
    assert(left?.code === 'NEW_PEOPLE_LIMIT' && /messages\.new/.test(left.message ?? ''), `the third is named with the limit: ${JSON.stringify(left)}`);
    isDayLimit(await write(alice, (await person('grpx')).ghii, 'hello'), 'a message to a new person after the group');
});

await test('new people: a new account has the lower number, and an older one the other', async () => {
    settings({ ...OFF, messagesNewPeoplePerDay: 3, messagesNewAccountPeoplePerDay: 1, messagesNewAccountDays: 7 });
    const [young, old] = [await person('youa'), await person('olda')];
    const crowd = await people('youb', 4);
    assert((await write(young, crowd[0]!.ghii, 'hello')).status === 201, 'a new account writes to one');
    isDayLimit(await write(young, crowd[1]!.ghii, 'hello'), 'and not to two');
    // No write changes when an account was made, so the storage answers it as a month old here.
    const read = node.storage.getOwner.bind(node.storage);
    node.storage.getOwner = async name => {
        const rec = await read(name);
        return rec && name === old.name ? { ...rec, createdAt: new Date(Date.now() - 30 * 86_400_000).toISOString() } : rec;
    };
    try {
        for (const p of crowd.slice(0, 3)) assert((await write(old, p.ghii, 'hello')).status === 201, `an older account writes to ${p.name}`);
        isDayLimit(await write(old, crowd[3]!.ghii, 'hello'), 'an older account at its number');
    } finally { node.storage.getOwner = read; }
});

await test('new people: support takes a message past the limit, and the operator in person has none', async () => {
    settings({ ...OFF, messagesNewPeoplePerDay: 1, messagesNewAccountDays: 0 });
    const alice = await person('supa');
    const crowd = await people('supb', 3);
    assert((await write(alice, crowd[0]!.ghii, 'hello')).status === 201, 'the one person of the day');
    isDayLimit(await write(alice, crowd[1]!.ghii, 'hello'), 'the next one');
    const support = await write(alice, 'support@operators', 'help me');
    assert(support.status === 201, `support@operators: ${said(support)}`);
    for (const p of crowd) assert((await write(op, p.ghii, 'from the operator')).status === 201, `the operator writes to ${p.name}`);
});

await test('new people: the count is stored, survives the process, and goes with the account', async () => {
    const alice = await person('stoa');
    const one = await person('stob');
    assert((await write(alice, one.ghii, 'hello')).status === 201, 'one new person');
    const held = await node.storage.listMemory(`svc:${alice.ghii}`, { prefix: 'message-people.' });
    assert(held.length === 1, `one record of the day: ${JSON.stringify(held.map(r => r.key))}`);
    assert(typeof held[0]!.ttlHours === 'number' && held[0]!.ttlHours > 0, `the record ends by itself: ${String(held[0]!.ttlHours)}`);
    assert(!JSON.stringify(held[0]!.value).includes(one.name), 'the record does not name whom she wrote to');
    const gone = await send('DELETE', `/v1/owners/${alice.name}`, op.token, {});
    assert(gone.status === 200, `the operator erases the account: ${said(gone)}`);
    assert((await node.storage.listMemory(`svc:${alice.ghii}`, { prefix: 'message-people.' })).length === 0, 'the count outlived the account');
});

// ── 3. One message until accepted ──

/** The refusal of a second message: a stable code, and what to wait for. */
function isWaiting(r: Answer, what: string): void {
    assert(r.status === 409 && codeOf(r) === 'AWAITING_ACCEPTANCE', `${what}: ${said(r)}`);
}

await test('one until accepted: the second message is refused over REST and MCP, is in neither thread, and rings no bell', async () => {
    settings({ ...OFF, messagesOneUntilAccepted: true });
    const [alice, bob] = [await person('ona'), await person('onb')];
    const { agent, mcp } = await agentOf(alice);
    const first = await write(alice, bob.ghii, 'first');
    assert(first.status === 201 && first.body.data.awaiting_approval === true, `the first waits with bob: ${said(first)}`);
    const before = await bells(bob);
    isWaiting(await write(alice, bob.ghii, 'secondword'), 'the second');
    isWaiting(await write(alice, bob.ghii, 'secondword', { subject: 'Another thread' }), 'the second in a new thread');
    isWaiting(await write(agent, bob.ghii, 'secondword'), 'her agent over REST');
    const byTool = await callTool(mcp, 'aimeat_dm_send', { to: bob.ghii, body: 'secondword' });
    assert(byTool.isError && byTool.text.includes('AWAITING_ACCEPTANCE'), `her agent over MCP: ${byTool.text.slice(0, 300)}`);
    const asOwner = await callTool(mcp, 'aimeat_dm_send_as_owner', { to: bob.ghii, body: 'secondword' });
    assert(asOwner.isError, `her agent in her name: ${asOwner.text.slice(0, 300)}`);
    for (const who of [alice.ghii, agent.gaii]) {
        assert(await copiesWith(who, bob.ghii, 'secondword') === 0, `${who} has a copy of the refused message`);
        assert(await copiesWith(bob.ghii, who, 'secondword') === 0, `bob has the refused message of ${who}`);
    }
    assert(await bells(bob) === before, 'a refused message rang bob\'s bell');
});

await test('one until accepted: accepting, or answering, opens the way', async () => {
    const alice = await person('opa');
    const [bob, carol] = await people('opb', 2);
    for (const p of [bob!, carol!]) assert((await write(alice, p.ghii, 'first')).status === 201, `the first to ${p.name}`);
    await accept(bob!, alice.ghii);
    assert((await write(carol!, alice.ghii, 'an answer')).status === 201, 'carol answers');
    for (const p of [bob!, carol!]) {
        for (const word of ['two', 'three']) {
            const r = await write(alice, p.ghii, word);
            assert(r.status === 201, `message ${word} to ${p.name}: ${said(r)}`);
        }
    }
    const dave = await person('opd');
    isWaiting(await (async () => { await write(dave, bob!.ghii, 'first'); return write(dave, bob!.ghii, 'second'); })(), 'another account still waits');
});

await test('one until accepted: a block, a request that waits and one that is left alone get the same answer', async () => {
    const [bob, carol] = await people('blb', 2);
    const alice = await person('bla');
    for (const p of [bob!, carol!]) assert((await write(alice, p.ghii, 'first')).status === 201, `the first to ${p.name}`);
    assert((await send('POST', `/v1/messages/contacts/${encodeURIComponent(alice.ghii)}/block`, bob!.token, {})).status === 200, 'bob blocks alice');
    const [blocked, waiting] = [await write(alice, bob!.ghii, 'blockword'), await write(alice, carol!.ghii, 'blockword')];
    isWaiting(blocked, 'to somebody who blocked her');
    isWaiting(waiting, 'to somebody who has not answered');
    const plain = (r: Answer, p: Who) => r.body.error.message.split(p.name).join('NAME');
    assert(plain(blocked, bob!) === plain(waiting, carol!), `the two answers differ: ${plain(blocked, bob!)} / ${plain(waiting, carol!)}`);
    for (const p of [bob!, carol!]) assert(await copiesWith(alice.ghii, p.ghii, 'blockword') === 0, `alice has a copy of the one to ${p.name}`);
});

await test('one until accepted: two messages at the same moment, one arrives', async () => {
    const [alice, bob] = [await person('raa'), await person('rab')];
    const { agent } = await agentOf(alice);
    const answers = await Promise.all([alice, agent, alice, agent].map(from => write(from, bob.ghii, 'at once')));
    assert(answers.filter(r => r.status === 201).length === 1, `one goes out: ${answers.map(r => r.status).join(' ')}`);
    assert(answers.filter(r => r.status === 409).length === 3, `three are refused: ${answers.map(said).join(' | ')}`);
    const arrived = await copiesWith(bob.ghii, alice.ghii, 'at once') + await copiesWith(bob.ghii, agent.gaii, 'at once');
    assert(arrived === 1, `bob has ${arrived}`);
});

await test('one until accepted: a broadcast names who it did not reach, and a group invitation waits too', async () => {
    const alice = await person('bga');
    const [bob, carol] = await people('bgb', 2);
    assert((await write(alice, bob!.ghii, 'first')).status === 201, 'the first to bob');
    const r = await send('POST', '/v1/messages/broadcast', alice.token, { to: [bob!.ghii, carol!.ghii], mode: 'broadcast', body: 'castword' });
    assert(r.status === 201 && r.body.data.sent === 1, `the broadcast reaches carol: ${said(r)}`);
    assert(r.body.data.failed.length === 1 && r.body.data.failed[0].code === 'AWAITING_ACCEPTANCE', `and names bob: ${JSON.stringify(r.body.data.failed)}`);
    assert(await copiesWith(bob!.ghii, alice.ghii, 'castword') === 0, 'bob has the broadcast');
    const group = await send('POST', '/v1/messages/groups', alice.token, { members: [bob!.ghii], subject: 'A trip', body: 'Shall we go?' });
    assert(group.status === 400 && group.body.error.details?.members?.[0]?.code === 'AWAITING_ACCEPTANCE', `an invitation to bob: ${said(group)}`);
});

await test('one until accepted: support and the operator in person always get through', async () => {
    const [alice, bob] = [await person('spa'), await person('spb')];
    for (const word of ['one', 'two', 'three']) {
        assert((await write(alice, 'support@operators', word)).status === 201, `support: ${word}`);
        assert((await write(op, bob.ghii, word)).status === 201, `the operator: ${word}`);
    }
});

await test('one until accepted: a message from another server meets the same limit, and a repeat of one that arrived does not', async () => {
    const bob = await person('fdb');
    const far = 'far-away-001-test';
    const arrive = (id: string, body: string) => receiveFederatedMessage(
        { config: node.config, storage: node.storage, peers: new Map() },
        { sourceNode: far, message: { id, senderGhii: `zoe@${far}`, recipientGhii: bob.ghii, body, createdAt: new Date().toISOString() }, peer: null },
    );
    const [one, two] = [crypto.randomUUID(), crypto.randomUUID()];
    assert((await arrive(one, 'first')).status === 200, 'the first arrives');
    const second = await arrive(two, 'farword') as { status: number; body: any };
    assert(second.status === 409 && second.body.error.code === 'AWAITING_ACCEPTANCE', `the second: ${said(second)}`);
    assert(await copiesWith(bob.ghii, `zoe@${far}`, 'farword') === 0, 'bob has the refused message');
    assert((await arrive(one, 'first')).status === 200, 'the first sent again is answered as before');
    assert(await copiesWith(bob.ghii, `zoe@${far}`, 'first') === 1, 'and is stored once');
    assert((await write(bob, `zoe@${far}`, 'an answer')).status === 201, 'bob answers');
    assert((await arrive(two, 'farword')).status === 200, 'and the next one arrives');
});

// ── 4. One quota for the account ──

const text = (kb: number) => 'x'.repeat(kb * KB - 2);
const remember = (who: { token: string }, key: string, kb: number) => send('POST', '/v1/memory', who.token, { key, value: text(kb), visibility: 'private' });
const putFile = (who: { token: string }, key: string, kb: number) =>
    send('POST', '/v1/storage', who.token, { key, data: Buffer.alloc(kb * KB, 7).toString('base64'), mime_type: 'image/png', visibility: 'private' });
const stored = (r: Answer, what: string, status = 201) => assert(r.status === status, `${what}: ${said(r)}`);
const readBack = (who: { token: string }, path: string) => send('GET', path, who.token);
function isFull(r: Answer, what: string): void {
    assert(r.status === 413 && codeOf(r) === 'QUOTA_EXCEEDED', `${what}: ${said(r)}`);
    assert(/account/i.test(r.body.error.message) && r.body.error.message.includes('/v1/profile#memory'), `${what} says that the account is full and where to look: ${r.body.error.message}`);
}

await test('settings off: a person and each agent have a quota of their own', async () => {
    settings({ ...OFF, ...QUOTAS });
    const alice = await person('qof');
    const { agent } = await agentOf(alice);
    stored(await remember(alice, 'mine', 700), 'the person');
    stored(await remember(agent, 'its', 700), 'the agent');
    const over = await remember(agent, 'more', 400);
    assert(over.status === 413 && !/account's memory/.test(over.body.error.message), `the agent past its own quota: ${said(over)}`);
    stored(await putFile(alice, 'a.png', 700), 'a file of the person');
    stored(await putFile(agent, 'b.png', 700), 'a file of the agent');
    settings({ quotaPerAccount: true });
    isFull(await remember(alice, 'new', 5), 'the same account when the setting is turned on');
    isFull(await remember(agent, 'new', 5), 'and its agent');
    assert(String((await send('GET', '/v1/memory/its', agent.token)).body.data.value).length === text(700).length, 'what is there stays');
    stored(await remember(agent, 'its', 600), 'a smaller value under a key that is there', 200);
    assert((await send('DELETE', '/v1/memory/mine', alice.token)).status === 200, 'the person deletes');
    stored(await remember(agent, 'new', 5), 'and there is room again');
});

await test('per account: an agent has no memory quota of its own, over REST, MCP, a bulk write and a patch', async () => {
    settings({ ...OFF, ...QUOTAS, quotaPerAccount: true });
    const [alice, zoe] = [await person('qma'), await person('qmz')];
    const { agent, mcp } = await agentOf(alice);
    const second = await agentOf(alice);
    stored(await remember(alice, 'mine', 600), 'the person');
    stored(await remember(agent, 'its', 300), 'the agent, within what is left');
    isFull(await remember(agent, 'more', 200), 'the agent past the account');
    isFull(await remember(second.agent, 'more', 200), 'another agent');
    isFull(await remember(alice, 'more', 200), 'the person');
    const byTool = await callTool(mcp, 'aimeat_memory_write', { key: 'more', value: text(200) });
    assert(byTool.isError && byTool.text.includes('QUOTA_EXCEEDED') && byTool.text.includes('/v1/profile#memory'), `the agent over MCP: ${byTool.text.slice(0, 400)}`);
    const bulk = await send('POST', '/v1/memory/bulk', agent.token, { entries: [{ key: 'more', value: text(200) }, { key: 'small', value: text(5) }] });
    assert(bulk.status === 200 && bulk.body.data.created === 1 && bulk.body.data.failed.length === 1, `a bulk write stores what fits: ${said(bulk)}`);
    assert(bulk.body.data.quota.used_bytes > 900 * KB, `and says how full the account is: ${JSON.stringify(bulk.body.data.quota)}`);
    stored(await send('POST', '/v1/memory', agent.token, { key: 'notes', value: { n: 1 }, visibility: 'private' }), 'a small record');
    isFull(await send('PATCH', '/v1/memory/notes', agent.token, { patch: { more: text(200) } }), 'a patch');
    stored(await remember(zoe, 'hers', 900), 'another account');
});

await test('per account: files count together, over REST and MCP', async () => {
    const [alice, zoe] = [await person('qfa'), await person('qfz')];
    const { agent, mcp } = await agentOf(alice);
    stored(await putFile(alice, 'a.png', 600), 'a file of the person');
    stored(await putFile(agent, 'b.png', 300), 'a file of the agent');
    isFull(await putFile(agent, 'c.png', 200), 'the agent past the account');
    isFull(await putFile(alice, 'c.png', 200), 'the person');
    const byTool = await callTool(mcp, 'aimeat_storage_upload', { key: 'c.png', data_base64: Buffer.alloc(200 * KB, 7).toString('base64'), mime_type: 'image/png' });
    assert(byTool.isError && byTool.text.includes('Storage quota exceeded') && byTool.text.includes('/v1/profile#memory'), `the agent over MCP: ${byTool.text.slice(0, 600)}`);
    const address = JSON.parse((await callTool(mcp, 'aimeat_storage_upload', { key: 'c.png', mime_type: 'image/png' })).text) as { upload_url: string };
    const put = await fetch(address.upload_url, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: Buffer.alloc(200 * KB, 7) });
    const answer = await put.text();
    assert(put.status === 413 && answer.includes('QUOTA_EXCEEDED'), `and at the address the tool gives: ${put.status} ${answer.slice(0, 300)}`);
    assert(!(await node.storage.getStorageFileMeta(agent.gaii, 'c.png')), 'nothing was stored');
    stored(await putFile(agent, 'b.png', 250), 'a smaller version of the agent\'s file');
    assert((await send('DELETE', '/v1/storage/a.png', alice.token)).status === 200, 'the person deletes a file');
    stored(await putFile(agent, 'c.png', 200), 'and there is room again');
    stored(await putFile(zoe, 'z.png', 900), 'another account');
});

await test('per account: the key limit is one for the account', async () => {
    const usual = node.config.memoryMaxKeysPerAgent;
    try {
        const [alice, zoe] = [await person('qka'), await person('qkz')];
        const { agent, mcp } = await agentOf(alice);
        for (const key of ['a', 'b']) stored(await remember(alice, key, 1), `the person's key ${key}`);
        for (const key of ['c', 'd']) stored(await remember(agent, key, 1), `the agent's key ${key}`);
        // The node writes notices of its own into a new account, so the limit is set to what is there now.
        const [hers, its] = [(await node.storage.getMemoryTotals(alice.ghii)).keys, (await node.storage.getMemoryTotals(agent.gaii)).keys];
        assert(hers >= 2 && its >= 2, `each holds some of them: ${hers} and ${its}`);
        settings({ memoryMaxKeysPerAgent: hers + its });
        for (const [who, what] of [[alice, 'the person'], [agent, 'the agent']] as const) {
            const r = await remember(who, 'e', 1);
            assert(r.status === 413 && codeOf(r) === 'QUOTA_EXCEEDED' && /key limit/i.test(r.body.error.message) && /together/.test(r.body.error.message), `${what} past the limit: ${said(r)}`);
        }
        const patched = await send('PATCH', '/v1/memory/fresh', agent.token, { patch: { n: 1 } });
        assert(patched.status === 413, `a patch that makes a new key: ${said(patched)}`);
        const byTool = await callTool(mcp, 'aimeat_memory_write', { key: 'e', value: 'x' });
        assert(byTool.isError && byTool.text.includes('QUOTA_EXCEEDED'), `over MCP: ${byTool.text.slice(0, 300)}`);
        const bulk = await send('POST', '/v1/memory/bulk', agent.token, { entries: [{ key: 'c', value: 1 }, { key: 'e', value: 1 }] });
        assert(bulk.status === 200 && bulk.body.data.updated === 1 && bulk.body.data.created === 0, `a bulk write: ${said(bulk)}`);
        for (const key of ['fresh', 'e']) assert((await readBack(agent, `/v1/memory/${key}`)).status === 404, `${key} was stored`);
        const c = await readBack(agent, '/v1/memory/c');
        assert(c.body.data.value === 1, `the bulk write did not change c: ${said(c)}`);
        stored(await remember(agent, 'c', 1), 'a key that is there', 200);
        stored(await remember(zoe, 'z', 1), 'another account');
    } finally { settings({ memoryMaxKeysPerAgent: usual }); }
});

await test('per account: a person and an agent writing at the same moment do not both take the last room', async () => {
    const alice = await person('qra');
    const { agent } = await agentOf(alice);
    const second = await agentOf(alice);
    stored(await remember(alice, 'base', 500), 'half of the quota');
    const memory = await Promise.all([alice, agent, second.agent].map((who, i) => remember(who, `last${i}`, 400)));
    assert(memory.filter(r => r.status === 201).length === 1, `one memory write of three fits: ${memory.map(r => r.status).join(' ')}`);
    const kept = await Promise.all([alice, agent, second.agent].map((who, i) => readBack(who, `/v1/memory/last${i}`)));
    assert(kept.filter(r => r.status === 200).length === 1, `one of the three is there: ${kept.map(r => r.status).join(' ')}`);
    stored(await putFile(alice, 'base.png', 500), 'half of the file quota');
    const files = await Promise.all([alice, agent, second.agent].map((who, i) => putFile(who, `last${i}.png`, 400)));
    assert(files.filter(r => r.status === 201).length === 1, `one file of three fits: ${files.map(r => r.status).join(' ')}`);
    const there = (await Promise.all([alice.ghii, agent.gaii, second.agent.gaii].map((who, i) => node.storage.getStorageFileMeta(who, `last${i}.png`)))).filter(Boolean);
    assert(there.length === 1, `${there.length} of the three files are there`);
});

await test('per account: what a removed app stored is still counted', async () => {
    const alice = await person('qea');
    const { agent } = await agentOf(alice);
    const at = new Date().toISOString();
    const geai = `eco:drum-news#${alice.ghii}`;
    await node.storage.createEcosystemApp({ app: 'drum-news', owner: alice.name, geai, publicKey: 'pk', scopes: [], status: 'active', morselBalance: 0, createdAt: at, lastSeen: at });
    await node.storage.setMemory({ ownerGaii: geai, key: 'news', value: text(900), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    isFull(await remember(alice, 'more', 200), 'the person beside a full app');
    await node.storage.deleteEcosystemApp(geai);
    isFull(await remember(alice, 'more', 200), 'the person after the app was removed');
    isFull(await remember(agent, 'more', 200), 'and an agent');
});

await test('per account: the bin is one too: a restore meets the account, and an agent ends the time of no deleted record of the person', async () => {
    const alice = await person('qba');
    const { agent } = await agentOf(alice, ['memory:read', 'memory:write', 'memory:delete', 'memory:purge']);
    // The quota is 1 MB, so live records and the bin hold 2 MB together: 900 + 300 + 800 kB stay under it.
    const throwAway = async (key: string, kb: number) => {
        stored(await remember(alice, key, kb), `${key} is written`);
        assert((await send('DELETE', `/v1/memory/${key}`, alice.token)).status === 200, `${key} is deleted`);
    };
    const inBin = async () => (await node.storage.listBinnedMemory(alice.ghii, { limit: 100 })).filter(r => r.byteSize > 500 * KB).map(r => r.key).join(' ');
    await throwAway('one', 900);
    stored(await remember(agent, 'its', 300), 'the agent, in the room the delete made');
    const back = await send('POST', '/v1/memory/one/restore', alice.token, {});
    isFull(back, 'putting it back');
    assert(await inBin() === 'one', 'it stays in the bin');
    assert((await send('DELETE', '/v1/memory/its', agent.token)).status === 200, 'the agent deletes its own');
    await throwAway('two', 800);
    const more = await remember(agent, 'more', 600);
    assert(more.status === 413 && /can still be put back/.test(more.body.error.message), `the agent, which may remove for good only its own: ${said(more)}`);
    assert(await inBin() === 'one two', `the person's deleted records are there: ${await inBin()}`);
    stored(await remember(alice, 'more', 600), 'the person writes');
    assert(await inBin() === 'two', `and the oldest of hers went: ${await inBin()}`);
});

await test('per account: the figures the person and the operator read are the check\'s', async () => {
    const alice = await person('qua');
    const { agent } = await agentOf(alice);
    stored(await remember(alice, 'mine', 300), 'the person');
    stored(await remember(alice, 'thrown', 100), 'a record that is deleted');
    assert((await send('DELETE', '/v1/memory/thrown', alice.token)).status === 200, 'the person deletes it');
    stored(await remember(agent, 'its', 400), 'the agent');
    stored(await putFile(alice, 'a.png', 300), 'a file of the person');
    stored(await putFile(agent, 'b.png', 400), 'a file of the agent');
    const usage = (await send('GET', '/v1/owner/usage', alice.token)).body.data;
    const refused = await remember(agent, 'more', 900);
    isFull(refused, 'a write that does not fit');
    const said2 = refused.body.error.details.quota.used_bytes as number;
    assert(Math.abs(usage.memory.used_bytes - said2) < 0.006 * MB, `usage says ${usage.memory.used_bytes}, the refusal ${said2}`);
    assert(usage.storage.used_bytes === 700 * KB && usage.storage.max_bytes === MB, `files: ${JSON.stringify(usage.storage)}`);
    settings({ quotaPerAccount: false });
    stored(await remember(agent, 'over', 500), 'the account goes over while the setting is off');
    settings({ quotaPerAccount: true });
    const stats = (await send('GET', '/v1/admin/storage-stats', op.token)).body.data;
    const found = JSON.stringify(stats.over_quota ?? stats);
    assert(found.includes(`"principal":"${alice.ghii}"`) && !found.includes(agent.gaii), `the operator reads the account, once: ${found.slice(0, 400)}`);
});

await test('the whole of a consumer node: an ordinary conversation is not in the way', async () => {
    settings({ messagesNewPeoplePerDay: 20, messagesNewAccountPeoplePerDay: 5, messagesNewAccountDays: 7, messagesOneUntilAccepted: true, quotaPerAccount: true, memoryQuotaMb: 10, storageQuotaMb: 100 });
    const [alice, bob] = [await person('ena'), await person('enb')];
    assert((await write(alice, bob.ghii, 'hello')).status === 201, 'alice writes');
    assert((await write(bob, alice.ghii, 'hello to you')).status === 201, 'bob answers');
    for (let i = 0; i < 6; i++) {
        assert((await write(alice, bob.ghii, `line ${i}`)).status === 201, `alice's line ${i}`);
        assert((await write(bob, alice.ghii, `line ${i}`)).status === 201, `bob's line ${i}`);
    }
});

node?.server.close();
node?.scheduler?.stop?.();
finish();
