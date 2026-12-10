/**
 * @file e2e-home-welcome.ts
 * @description E2E for a new account's welcome (src/services/home/welcome.ts): GET /v1/home/state
 *   says it is open, the handbook an AI of the person reads asks it to acknowledge the welcome, and
 *   the record `home.welcome` that the AI writes in its own namespace ends it on the page and in the
 *   handbook.
 *
 *   Happy path: a new account's welcome is open; its agent reads the handbook section; the agent
 *   writes `{ acknowledged: true }`; the state says closed, names the agent and the time, and the
 *   handbook leaves the section out.
 *
 *   Failure modes covered:
 *     - a record that does not say `acknowledged: true` keeps the welcome open;
 *     - another owner's agent writing the same key does not end this owner's welcome;
 *     - an agent token cannot read its owner's home state.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-home-welcome
 * @version-history
 *   v1.0.0 — 2026-12-10 — Initial (wish-uuden-k-ytt-j-n-tervetuloviesti-kotin-kym-ss).
 */
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

const SECTION = 'This person has just started here';
const stamp = Date.now() % 100000;
const auth = (token: string): RequestInit => ({ headers: { Authorization: `Bearer ${token}` } });

async function welcomeOf(token: string) {
    const { status, body } = await json('/v1/home/state', auth(token));
    assert(status === 200, `home state ${status}: ${JSON.stringify(body?.error)}`);
    return body.data.state.welcome;
}
async function handbook(session: McpSession): Promise<string> {
    const r = await callTool(session, 'aimeat_handbook_get', {});
    assert(!r.isError, `handbook refused: ${r.text.slice(0, 200)}`);
    return r.text;
}
async function write(session: McpSession, value: unknown) {
    const r = await callTool(session, 'aimeat_memory_write', { key: 'home.welcome', value });
    assert(!r.isError, `write refused: ${r.text.slice(0, 300)}`);
}

console.log('\n=== Home welcome E2E (open until an AI of the person acknowledges it) ===\n');

const alice = await registerOwner(BASE, `welcomea${stamp}`);
const bob = await registerOwner(BASE, `welcomeb${stamp}`);
const aliceAi = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], `wa${stamp}`);
const bobAi = await makeAgent(BASE, bob, ['memory:read', 'memory:write'], `wb${stamp}`);
const aliceMcp = await openSession(BASE, aliceAi.token, 'welcome-e2e-alice');
const bobMcp = await openSession(BASE, bobAi.token, 'welcome-e2e-bob');

await test('1. a new account\'s welcome is open, and its AI\'s handbook asks it to acknowledge it', async () => {
    const w = await welcomeOf(alice.token);
    assert(w.open === true && w.acknowledgedAt === null && w.acknowledgedBy === null, `open with no acknowledgement: ${JSON.stringify(w)}`);
    const text = await handbook(aliceMcp);
    assert(text.includes(SECTION), 'the handbook carries the welcome section');
    assert(text.includes('`home.welcome`') && text.includes('"acknowledged": true'), 'and names the record and its value');
    assert(text.includes('/v1/home'), 'and the home address');
});

await test('2. a record that does not say acknowledged: true keeps it open', async () => {
    await write(aliceMcp, { acknowledged: false });
    assert((await welcomeOf(alice.token)).open === true, 'still open after acknowledged: false');
    await write(aliceMcp, { acknowledged: 'yes' });
    assert((await welcomeOf(alice.token)).open === true, 'still open after a string');
});

await test('3. another owner\'s agent acknowledging its own welcome does not end this one', async () => {
    await write(bobMcp, { acknowledged: true, acknowledged_at: new Date().toISOString() });
    assert((await welcomeOf(bob.token)).open === false, 'bob\'s own welcome closed');
    assert((await welcomeOf(alice.token)).open === true, 'alice\'s welcome is still open');
});

await test('4. the AI\'s acknowledgement ends the welcome on the page and in the handbook', async () => {
    const at = '2026-12-10T10:30:00.000Z';
    await write(aliceMcp, { acknowledged: true, acknowledged_at: at });
    const w = await welcomeOf(alice.token);
    assert(w.open === false, `closed: ${JSON.stringify(w)}`);
    assert(w.acknowledgedAt === at, `the time the AI gave: ${w.acknowledgedAt}`);
    assert(w.acknowledgedBy === aliceAi.gaii, `the agent that wrote it: ${w.acknowledgedBy}`);
    assert(!(await handbook(aliceMcp)).includes(SECTION), 'the handbook no longer carries the section');
});

await test('5. an agent token cannot read its owner\'s home state', async () => {
    const r = await json('/v1/home/state', auth(aliceAi.token));
    expectRefusal(r, 403);
});

finish();
