/**
 * @file e2e-operator-service-reads.ts
 * @description E2E for the line a person's own feed gets when an operator service's agent reads their
 *   entries with memory:read-as-owner (services/operator-services/read-log.ts; security review, item 49.5).
 *
 *   The designed use: the operator gives a service the private read, its agent reads one entry, a list
 *   and a search over REST and MCP, and each call is one line in the person's GET /v1/account/events:
 *   the service, its agent and the key, or the count with a few keys. The person's own agent that holds
 *   the same word reads the same entries and writes nothing. The other cases: a refused read, a read of
 *   the agent's own namespace, the same call many times over (one line more, not one each), and what
 *   another account and the service itself see of the lines.
 * @structure helpers · setup · 1 REST key · 2 REST list · 3 search · 4 MCP · 5 own agent · 6 refused and
 *   own namespace · 6b refused readers · 7 repeats · 8 who reads the lines · 9 the home page and the tool
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=operator-service-reads
 * @version-history
 *   v1.0.1 — 2026-12-25 — added() waits for the line of a read made after the act, not for 6.5 seconds.
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 49.5).
 */
// suite-hygiene: tests the device flow — an operator service's agent is approved by the node itself, so
// the calls and the device-token poll are written out.
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { openSession, callTool } from './helpers/mcp-session.js';

const SVC = 'desk-reader';
const KIND = 'service_read_entries';
const AS_OWNER = 'memory:read-as-owner';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, msg: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}

const stamp = Date.now().toString(36);
async function setupOwner(label: string) {
    const name = `osr${label}${stamp}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: `Person ${label}`, password: 'OpSvc12345' }) });
    assert(reg.status === 201, `ghii ${label} ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'OpSvc12345');
    return { name, token: tok.body.data.token as string };
}
type Owner = Awaited<ReturnType<typeof setupOwner>>;

async function agentOf(owner: Owner, name: string, scopes: string[]) {
    const made = await json('/v1/agents', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ name, owner: owner.name, capabilities: ['memory'], model: 'gpt-4o', scopes }),
    });
    assert(made.status === 201, `agent ${name} ${made.status}: ${JSON.stringify(made.body.error)}`);
    const gaii = made.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(made.body.data.private_key, gaii + ts) }) });
    assert(tok.body.ok === true, `agent token ${name}: ${JSON.stringify(tok.body.error)}`);
    return { gaii, token: tok.body.data.token as string };
}

interface Line { kind: string; actor_gaii?: string; subject?: string; link?: string; data: Record<string, string> }
const isMark = (e: Line): boolean => (e.data.key ?? '').startsWith('mark.');
/** The person's lines about services' reads, oldest first, with the marks of added(). */
async function allLinesOf(token: string): Promise<Line[]> {
    const r = await json('/v1/account/events?limit=200', { headers: auth(token) });
    assert(r.status === 200, `events ${r.status}`);
    return (r.body.data.events as Line[]).filter((e) => e.kind === KIND).reverse();
}
const linesOf = async (token: string): Promise<Line[]> => (await allLinesOf(token)).filter((e) => !isMark(e));
let marks = 0;
/**
 * What `act` added to alice's lines. The node writes the waiting calls in the order they came, some
 * seconds later (WRITE_DELAY_MS), so the service reads one entry of its own after `act`: when the line
 * of that read is there, every line of `act` is, and no line is no line.
 */
async function added(act: () => Promise<void>): Promise<Line[]> {
    const mark = `mark.n${++marks}`;
    const w = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: mark, value: { n: marks }, visibility: 'private' }) });
    assert(w.status === 201, `entry ${mark} ${w.status}`);
    const before = (await linesOf(A.token)).length;
    await act();
    const r = await json(`/v1/memory/${mark}?owner_scope=true`, { headers: auth(service) });
    assert(r.status === 200, `the service reads ${mark}: ${r.status}`);
    for (const end = Date.now() + 30_000; ; await wait(250)) {
        const lines = await allLinesOf(A.token);
        if (lines.some((e) => e.data.key === mark)) return lines.filter((e) => !isMark(e)).slice(before);
        assert(Date.now() < end, `no line for the read of ${mark} in 30 s: ${JSON.stringify(lines).slice(0, 300)}`);
    }
}

console.log('\n=== AIMEAT Operator services: a service\'s reads in the person\'s own feed E2E ===\n');

let OP: Owner, A: Owner, B: Owner;
let service = '';
let serviceGaii = '';
let own: Awaited<ReturnType<typeof agentOf>>;

await test('Setup: a service with the private read in alice\'s account, alice\'s own agent with the same word, four entries', async () => {
    OP = await setupOwner('op'); A = await setupOwner('a'); B = await setupOwner('b');
    const cred = await agentOf(OP, 'desk-service', ['operator:service-provision']);
    own = await agentOf(A, 'my-helper', ['memory:read', 'memory:write', AS_OWNER]);
    for (const [key, text] of [['osr.one', 'quarry plans'], ['osr.two', 'quarry prices'], ['osr.three', 'quarry people'], ['osr.four', 'quarry dates']]) {
        const w = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key, value: { note: text }, visibility: 'private' }) });
        assert(w.status === 201, `entry ${key} ${w.status}`);
    }
    const set = await json('/v1/admin/config', {
        method: 'PUT', headers: auth(OP.token),
        body: JSON.stringify({ changes: [{ path: 'agents.operator_services', value: [{
            id: SVC, display_name: 'Desk Reader', description: 'Answers questions about the desk.', credential_agent: 'desk-service',
            scopes: ['memory:read', 'memory:write', AS_OWNER], private_read_reason: 'It reads your private notes to answer the questions you send to the desk.', enabled: true,
        }] }] }),
    });
    assert(set.status === 200 && (set.body.data.errors ?? []).length === 0, `setting ${set.status}: ${JSON.stringify(set.body).slice(0, 300)}`);
    const asked = await json('/v1/agents/device-authorize', { method: 'POST', headers: auth(cred.token), body: JSON.stringify({ agent_name: SVC, owner: A.name, display_name: SVC }) });
    assert(asked.status === 200 && asked.body.data.auto_approved === true, `provision ${asked.status}: ${JSON.stringify(asked.body.error ?? asked.body.data).slice(0, 300)}`);
    const got = await json('/v1/agents/device-token', {
        method: 'POST', body: JSON.stringify({ device_code: asked.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    });
    assert(got.status === 200 && got.body.scopes.includes(AS_OWNER), `the service's token ${got.status}`);
    service = got.body.token;
    serviceGaii = (await json('/v1/agents', { headers: auth(A.token) })).body.data.agents.find((x: { name: string }) => x.name === SVC).gaii;
});

await test('1. One entry read over REST is one line: the service, its agent and the key', async () => {
    const lines = await added(async () => {
        const r = await json('/v1/memory/osr.one?owner_scope=true', { headers: auth(service) });
        assert(r.status === 200 && r.body.data.value.note === 'quarry plans', `read ${r.status}`);
    });
    assert(lines.length === 1, `one line: ${JSON.stringify(lines)}`);
    const d = lines[0].data;
    assert(d.service === SVC && d.service_name === 'Desk Reader' && d.name === SVC && d.key === 'osr.one' && d.count === '1' && d.times === '1',
        `the line's facts: ${JSON.stringify(lines[0])}`);
    assert(JSON.stringify(lines[0]).includes(serviceGaii), `the line names the agent: ${JSON.stringify(lines[0])}`);
});

await test('2. A list is one line with the count and at most three keys', async () => {
    const lines = await added(async () => {
        const r = await json('/v1/memory?owner_scope=true&prefix=osr.', { headers: auth(service) });
        assert(r.status === 200, `list ${r.status}`);
        const text = JSON.stringify(r.body.data);
        assert(['osr.one', 'osr.two', 'osr.three', 'osr.four'].every((k) => text.includes(k)), `the four entries: ${text.slice(0, 300)}`);
    });
    assert(lines.length === 1 && lines[0].data.count === '4' && lines[0].data.key === undefined, `one line of four: ${JSON.stringify(lines)}`);
    const named = lines[0].data.keys.split(', ');
    assert(named.length === 3 && named.every((k) => k.startsWith('osr.')), `three keys: ${lines[0].data.keys}`);
});

await test('3. A search is one line with what it showed', async () => {
    let shown = 0;
    const lines = await added(async () => {
        const r = await json('/v1/librarian/search?q=prices', { headers: auth(service) });
        assert(r.status === 200 && JSON.stringify(r.body.data).includes('osr.two'), `search ${r.status}: ${JSON.stringify(r.body.data ?? r.body.error).slice(0, 300)}`);
        shown = (r.body.data.hits as unknown[]).length;
    });
    assert(shown === 1 && lines.length === 1 && lines[0].data.key === 'osr.two', `one line for ${shown} shown: ${JSON.stringify(lines)}`);
});

await test('4. Over MCP a read and a list are a line each, and the call is named', async () => {
    const lines = await added(async () => {
        const s = await openSession(BASE, service, 'osr-service');
        const one = await callTool(s, 'aimeat_memory_read', { key: 'osr.three', owner_scope: true });
        assert(!one.isError && one.text.includes('quarry people'), `MCP read: ${one.text.slice(0, 300)}`);
        const all = await callTool(s, 'aimeat_memory_list', { prefix: 'osr.t', owner_scope: true });
        assert(!all.isError && all.text.includes('osr.two') && all.text.includes('osr.three'), `MCP list: ${all.text.slice(0, 300)}`);
    });
    assert(lines.length === 2, `two lines: ${JSON.stringify(lines)}`);
    assert(lines[0].data.key === 'osr.three' && lines[1].data.count === '2', `the read, then the list: ${JSON.stringify(lines)}`);
});

await test('5. Kept: alice\'s own agent with the same word reads the same entries, and no line is written', async () => {
    const lines = await added(async () => {
        const one = await json('/v1/memory/osr.one?owner_scope=true', { headers: auth(own.token) });
        assert(one.status === 200 && one.body.data.value.note === 'quarry plans', `own agent read ${one.status}`);
        const all = await json('/v1/memory?owner_scope=true&prefix=osr.', { headers: auth(own.token) });
        assert(all.status === 200 && JSON.stringify(all.body.data).includes('osr.four'), `own agent list ${all.status}`);
        const s = await openSession(BASE, own.token, 'osr-own');
        const m = await callTool(s, 'aimeat_memory_read', { key: 'osr.two', owner_scope: true });
        assert(!m.isError && m.text.includes('quarry prices'), `own agent MCP read: ${m.text.slice(0, 200)}`);
        const self = await json('/v1/memory/osr.one', { headers: auth(A.token) });
        assert(self.status === 200, `alice's own read ${self.status}`);
    });
    assert(lines.length === 0, `no line: ${JSON.stringify(lines)}`);
});

await test('6. An entry that is not there, and the service\'s own namespace, write no line', async () => {
    const lines = await added(async () => {
        const none = await json('/v1/memory/osr.absent?owner_scope=true', { headers: auth(service) });
        assert(none.status === 404, `absent ${none.status}`);
        const w = await json('/v1/memory', { method: 'POST', headers: auth(service), body: JSON.stringify({ key: 'svc.state', value: { n: 1 }, visibility: 'private' }) });
        assert(w.status === 201, `the service's own entry ${w.status}`);
        const mine = await json('/v1/memory/svc.state?owner_scope=true', { headers: auth(service) });
        assert(mine.status === 200 && mine.body.data.value.n === 1, `its own entry ${mine.status}`);
    });
    assert(lines.length === 0, `no line: ${JSON.stringify(lines)}`);
});

await test('6b. Refused readers write no line: alice\'s agent without the word, and bob\'s agent that holds it for bob\'s data', async () => {
    const plain = await agentOf(A, 'plain-helper', ['memory:read']);
    const bobs = await agentOf(B, 'bob-helper', ['memory:read', AS_OWNER]);
    const lines = await added(async () => {
        const mine = await json('/v1/memory/osr.one?owner_scope=true', { headers: auth(plain.token) });
        expectRefusal(mine, 403, 'READ_AS_OWNER_REQUIRED');
        assert(!JSON.stringify(mine.body).includes('quarry plans'), `the refusal shows the entry: ${JSON.stringify(mine.body).slice(0, 300)}`);
        const other = await json(`/v1/memory/osr.one?agent=${encodeURIComponent(serviceGaii)}`, { headers: auth(bobs.token) });
        assert(other.status === 403, `bob's agent on alice's agent: ${other.status} ${JSON.stringify(other.body.error ?? other.body.data)}`);
        const s = await openSession(BASE, bobs.token, 'osr-bob');
        const r = await callTool(s, 'aimeat_memory_read', { key: 'osr.one', owner_scope: true });
        assert(r.isError && !r.text.includes('quarry plans'), `bob's agent over MCP: ${r.text.slice(0, 300)}`);
    });
    assert(lines.length === 0, `no line for alice: ${JSON.stringify(lines)}`);
    assert((await linesOf(B.token)).length === 0, 'no line for bob');
});

await test('7. The same entry read thirty times is one line at once, and the repeats wait to be counted together', async () => {
    const lines = await added(async () => {
        for (let i = 0; i < 30; i++) {
            const r = await json('/v1/memory/osr.four?owner_scope=true', { headers: auth(service) });
            assert(r.status === 200, `read ${i} ${r.status}`);
        }
    });
    assert(lines.length === 1 && lines[0].data.key === 'osr.four', `one line: ${JSON.stringify(lines)}`);
});

await test('8. The lines are alice\'s alone: bob has none, the operator has none, and a request with no sign-in is refused', async () => {
    assert((await linesOf(B.token)).length === 0, 'bob has none');
    assert((await linesOf(OP.token)).length === 0, 'the operator has none');
    expectRefusal(await json('/v1/account/events'), 401, 'AUTH_REQUIRED');
    assert((await linesOf(A.token)).length === 6, `alice has them all: ${(await linesOf(A.token)).length}`);
});

await test('9. Alice\'s home page and her own AI read the same lines', async () => {
    const page = await json('/v1/home/feed', { headers: auth(A.token) });
    assert(page.status === 200 && JSON.stringify(page.body.data).includes(KIND), `GET /v1/home/feed ${page.status}: ${JSON.stringify(page.body.data ?? page.body.error).slice(0, 300)}`);
    const s = await openSession(BASE, own.token, 'osr-own-feed');
    const feed = await callTool(s, 'aimeat_home_feed', {});
    assert(!feed.isError && feed.text.includes(KIND) && feed.text.includes('osr.four') && feed.text.includes('Desk Reader'), `aimeat_home_feed: ${feed.text.slice(0, 400)}`);
});

finish();
