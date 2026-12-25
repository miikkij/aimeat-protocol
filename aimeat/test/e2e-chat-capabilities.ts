// E2E Tests for Agent Capabilities in Chat (inbox Phase A commands + Phase B schedule)
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=chat-capabilities
//
// The inbox composer surfaces two agent capabilities. This suite locks the data contracts they rely on
// (the frontend that renders them is verified by driving the browser, Rule 1b):
//   Phase A — an agent self-describes fill-in chat commands under its PUBLIC `chat.commands` memory key;
//             anyone (no auth) can read it via GET /v1/memory/:gaii/:key, and a NON-public key is hidden.
//   Phase B — the human creates/lists a recurring agent_task on their OWN agent via the agent-scoped
//             scheduler routes (POST/GET /v1/agents/:name/schedules), which resolve under the caller's owner.

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner as registerWithPassword } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

async function getToken(ownerOrGaii: string, privKey: string, isAgent: boolean): Promise<string> {
    const timestamp = new Date().toISOString();
    // Agents only: an owner signs in with the password (helpers/owner-login.ts).
    assert(isAgent, 'an owner signs in with the password, not here');
    const signature = await signMsg(privKey, ownerOrGaii + timestamp);
    const payload = { gaii: ownerOrGaii, timestamp, signature };
    const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify(payload) });
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    return body.data.token;
}

async function registerOwner(name: string): Promise<{ token: string; ghii: string; name: string }> {
    const token = (await registerWithPassword(BASE, name)).token;
    return { token, ghii: `${name}@${NODE_ID}`, name };
}

async function createAgent(ownerName: string, ownerToken: string, agentName: string, scopes: string[]): Promise<{ gaii: string; token: string; name: string }> {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['memory'], scopes }),
    });
    assert(status === 201, `create agent ${agentName}: ${status} ${JSON.stringify(body)}`);
    return { gaii: body.data.agent.gaii, token: await getToken(body.data.agent.gaii, body.data.private_key, true), name: agentName };
}

// ─── State ───
const stamp = Date.now();
const ownerName = `capowner${stamp}`;
let owner = { token: '', ghii: '', name: '' };
let bot = { gaii: '', token: '', name: '' };

const COMMANDS = {
    v: 1,
    commands: [
        {
            id: 'search_web',
            label: 'Search the web',
            description: 'Find the best links and send them',
            template: 'Search the web for {{query}} and send me the top {{count}} links.',
            params: [
                { name: 'query', type: 'text', required: true, placeholder: 'e.g. AI agents' },
                { name: 'count', type: 'number', required: false, placeholder: '5', default: '5' },
            ],
        },
    ],
};

console.log('\n=== AIMEAT Agent Capabilities in Chat E2E ===\n');

console.log('Setup — owner + agent');
await test('Register owner + create agent (memory:write)', async () => {
    owner = await registerOwner(ownerName);
    bot = await createAgent(ownerName, owner.token, 'capbot', ['memory:write']);
    assert(bot.gaii.startsWith('capbot#'), `agent gaii: ${bot.gaii}`);
});

console.log('\nPhase A — chat commands via public memory');
await test('1. Agent publishes chat.commands as a PUBLIC memory key', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST', headers: { Authorization: `Bearer ${bot.token}` },
        body: JSON.stringify({ key: 'chat.commands', value: COMMANDS, visibility: 'public' }),
    });
    assert(status === 201 || status === 200, `write chat.commands: ${status} ${JSON.stringify(body)}`);
});

await test('2. Anyone (no auth) reads the agent chat.commands via GET /v1/memory/:gaii/:key', async () => {
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(bot.gaii)}/${encodeURIComponent('chat.commands')}`);
    assert(status === 200, `public read: ${status} ${JSON.stringify(body)}`);
    const val = body.data?.value;
    assert(Array.isArray(val?.commands) && val.commands.length === 1, 'one command returned');
    assert(val.commands[0].id === 'search_web', `command id preserved, got ${val.commands[0]?.id}`);
    assert(val.commands[0].params[0].name === 'query', 'param shape preserved');
});

await test('3. A NON-public memory key is NOT exposed by the public read (404)', async () => {
    await json('/v1/memory', {
        method: 'POST', headers: { Authorization: `Bearer ${bot.token}` },
        body: JSON.stringify({ key: 'chat.secret', value: { x: 1 }, visibility: 'private' }),
    });
    const { status } = await json(`/v1/memory/${encodeURIComponent(bot.gaii)}/${encodeURIComponent('chat.secret')}`);
    // The public read exposes only public keys; a non-public key is denied (403) or absent (404) — either
    // way it never returns the value to an unauthenticated reader.
    assert(status === 403 || status === 404, `private key must be hidden from the public read, got ${status}`);
});

console.log('\nPhase B — agent-scoped schedule (own agent)');
let scheduleId = '';
await test('4. Owner schedules a recurring agent_task on their own agent (201)', async () => {
    const { status, body } = await json(`/v1/agents/${encodeURIComponent(bot.name)}/schedules`, {
        method: 'POST', headers: { Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ kind: 'agent_task', cron: '0 9 * * *', task_title: 'Daily standup digest', display_name: 'Daily standup digest' }),
    });
    assert(status === 201, `create schedule: ${status} ${JSON.stringify(body)}`);
    scheduleId = body.data?.schedule?.id || body.data?.id || '';
    assert(!!scheduleId, `schedule id returned: ${JSON.stringify(body.data)}`);
});

await test('5. The schedule appears in the agent-scoped list', async () => {
    const { status, body } = await json(`/v1/agents/${encodeURIComponent(bot.name)}/schedules`, {
        headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert(status === 200, `list: ${status}`);
    const managed = body.data?.managed || [];
    assert(managed.some((j: any) => j.id === scheduleId), 'created schedule is listed for the agent');
});

await test('6. agent_task without a task_title is rejected (400)', async () => {
    const { status } = await json(`/v1/agents/${encodeURIComponent(bot.name)}/schedules`, {
        method: 'POST', headers: { Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ kind: 'agent_task', cron: '0 9 * * *' }),
    });
    assert(status === 400, `expected 400 for missing task_title, got ${status}`);
});

finish();
