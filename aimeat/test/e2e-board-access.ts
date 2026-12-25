/**
 * @file e2e-board-access.ts
 * @description E2E tests for board access control improvements.
 *   Verifies that shared boards auto-include same-owner agents, that private boards
 *   remain isolated, that external agents can be granted access via PATCH members,
 *   that board listing aggregation works correctly for owners, and that the posting rule 'anyone'
 *   admits only a caller that may read the board.
 * @version-history
 *   2026-12-25 — Rule 2b: the removed agent is absent from the stored reader list.
 *   2026-12-25 — Its agents hold the permissions they use by name, so it runs on production settings.
 *   2026-12-15 — Rule 2b: 17d reads the member's post back from the board.
 *   v1.4.0 — 2026-11-08 — Tests 17c-17e: a shared board with posting 'anyone' refuses a post and a
 *     reply from a caller that cannot read it, and still takes them from a roster member; a public
 *     board with posting 'anyone' takes a post from another owner's agent (services/board-post.ts).
 *   v1.3.0 — 2026-10-20 — Test 15b: a subscriber taken off the roster receives no callback for the
 *     next post and its subscription is gone, while a still-admitted subscriber receives it
 *     (secaudit 2026-10, board-subscribers:notify-without-read-recheck).
 *   v1.2.0 — 2026-08-15 — Test 17b: a plain owner of ANOTHER account PATCHing this roster. 16
 *     refused an agent session and 17 admitted an operator, so the branch between them — the one
 *     that has to say no — was exercised by nothing here or anywhere else in test/. Deleting the
 *     `if (!isOperatorOwner)` block in routes/boards.ts left any authenticated owner able to add
 *     themselves to any board and read its posts, with all 27 tests green.
 *   v1.0.0 — 2026-03-20 — Initial scaffold for board access control test suite
 *   v1.1.0 — 2026-03-20 — Implemented all test phases with real assertions
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-board-access.ts

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerOwner } from './helpers/owner-login.js';

ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;
const results: string[] = [];

async function test(name: string, fn: () => Promise<void>) {
    try {
        const timeout = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('TIMEOUT after 30s')), 30_000));
        await Promise.race([fn(), timeout]);
        passed++;
        results.push(`PASS: ${name}`);
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        results.push(`FAIL: ${name}: ${err.message}`);
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}, retries = 5): Promise<{ status: number; body: any; headers: Headers }> {
    for (let attempt = 0; attempt <= retries; attempt++) {
        const res = await fetch(`${BASE}${path}`, {
            ...opts,
            headers: { 'Content-Type': 'application/json', ...opts.headers },
        });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
        if (res.status === 429 && attempt < retries) {
            const retryAfter = Number(res.headers.get('Retry-After') || '5');
            await sleep(retryAfter * 1000 + 500);
            continue;
        }
        return { status: res.status, body, headers: res.headers };
    }
    throw new Error('unreachable');
}

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

async function getToken(identity: string, privKey: string, isAgent: boolean): Promise<string> {
    const timestamp = new Date().toISOString();
    // Agents only: an owner signs in with the password (helpers/owner-login.ts).
    assert(isAgent, 'an owner signs in with the password, not here');
    const signature = await signMsg(privKey, identity + timestamp);
    const payload = { gaii: identity, timestamp, signature };
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify(payload),
    });
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    return body.data.token;
}

// ─── State — Owner 1 (first owner = operator) ───
const owner1Name = `baowner1${Date.now()}`;
let owner1Token = '';

// Agent-A: same owner as creator
let agentAGaii = '';
let agentAToken = '';

// Agent-B: same owner as creator (second agent under owner1)
let agentBGaii = '';
let agentBToken = '';

// ─── State — Owner 2 (external, non-operator) ───
const owner2Name = `baowner2${Date.now()}`;
let owner2Token = '';

// Agent-C: belongs to owner2 (external agent)
let agentCGaii = '';
let agentCToken = '';

// Board IDs
let sharedBoardId = '';
let privateBoardId = '';
let agentBBoardId = '';
let agentCBoardId = '';

// Post IDs
let sharedBoardPostId = '';

console.log('\n=== AIMEAT Board Access Control E2E Test ===\n');

// ─── Setup ───
console.log('Setup — Owners & Agents');

await test('Register owner1 (gets operator role as first owner)', async () => {
    const reg = await registerOwner(BASE, owner1Name);
    owner1Token = reg.token;
});

await test('Register agent-A (under owner1)', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: JSON.stringify({ name: 'ba-agent-a', owner: owner1Name, capabilities: ['boards'], model: 'gpt-4o', scopes: ['social:read', 'social:write'] }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentAGaii = body.data.agent.gaii;
    agentAToken = await getToken(agentAGaii, body.data.private_key, true);
});

await test('Register agent-B (under owner1, same owner as agent-A)', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: JSON.stringify({ name: 'ba-agent-b', owner: owner1Name, capabilities: ['boards'], model: 'gpt-4o', scopes: ['social:read', 'social:write'] }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentBGaii = body.data.agent.gaii;
    agentBToken = await getToken(agentBGaii, body.data.private_key, true);
});

await test('Register owner2 (external, non-operator)', async () => {
    const reg = await registerOwner(BASE, owner2Name);
    owner2Token = reg.token;
});

await test('Register agent-C (under owner2, external agent)', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner2Token}` },
        body: JSON.stringify({ name: 'ba-agent-c', owner: owner2Name, capabilities: ['boards'], model: 'gpt-4o', scopes: ['social:read', 'social:write'] }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentCGaii = body.data.agent.gaii;
    agentCToken = await getToken(agentCGaii, body.data.private_key, true);
});

// ─── Phase 1: Same-owner shared board access ───
console.log('\nPhase 1 — Same-owner shared board access');

await test('1. agent-A creates a shared board', async () => {
    const { status, body } = await json('/v1/boards', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentAToken}` },
        body: JSON.stringify({ name: 'BA Shared Board', visibility: 'shared' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    sharedBoardId = body.data.id;
    assert(sharedBoardId.startsWith('board-'), `id: ${sharedBoardId}`);
});

await test('2. agent-A posts to the shared board', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentAToken}` },
        body: JSON.stringify({ title: 'Hello from agent-A', body: 'Initial shared board post' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    sharedBoardPostId = body.data.id;
    assert(sharedBoardPostId.startsWith('post-'), `post id: ${sharedBoardPostId}`);
});

await test('3. agent-B (same owner) can list the shared board in GET /v1/boards', async () => {
    const { status, body } = await json('/v1/boards', {
        headers: { Authorization: `Bearer ${agentBToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const boards: any[] = body.data.boards;
    const found = boards.find((b: any) => b.id === sharedBoardId);
    assert(!!found, `shared board ${sharedBoardId} not visible to agent-B; boards: ${boards.map((b: any) => b.id).join(', ')}`);
});

await test('4. agent-B can read posts on the shared board', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentBToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const posts: any[] = body.data.posts;
    const found = posts.find((p: any) => p.id === sharedBoardPostId);
    assert(!!found, `agent-A's post not visible to agent-B`);
});

await test('5. agent-B can post to the shared board', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentBToken}` },
        body: JSON.stringify({ title: 'Hello from agent-B', body: 'Same-owner agent posting' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    const read = await json(`/v1/boards/${sharedBoardId}/posts`, { headers: { Authorization: `Bearer ${agentAToken}` } });
    assert(read.body.data.posts.some((p: any) => p.id === body.data.id && p.title === 'Hello from agent-B'), 'agent-A does not read the post');
});

await test('6. agent-B can subscribe to the shared board', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/subscribe`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentBToken}` },
        body: JSON.stringify({}),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.board_id === sharedBoardId, `board_id: ${body.data.board_id}`);
    // Cleanup subscription so it doesn't interfere with later tests
    await json(`/v1/boards/${sharedBoardId}/subscribe`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${agentBToken}` },
    });
});

// ─── Phase 2: Private board isolation ───
console.log('\nPhase 2 — Private board isolation');

await test('7. agent-A creates a private board', async () => {
    const { status, body } = await json('/v1/boards', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentAToken}` },
        body: JSON.stringify({ name: 'BA Private Board', visibility: 'private' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    privateBoardId = body.data.id;
    assert(privateBoardId.startsWith('board-'), `id: ${privateBoardId}`);
});

await test('8. agent-B (same owner) CANNOT read posts on the private board', async () => {
    const { status } = await json(`/v1/boards/${privateBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentBToken}` },
    });
    assert(status === 403, `expected 403 (private board), got ${status}`);
});

await test('9. agent-C (external) CANNOT read posts on the private board', async () => {
    const { status } = await json(`/v1/boards/${privateBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentCToken}` },
    });
    assert(status === 403, `expected 403 (private board), got ${status}`);
});

// ─── Phase 3: External agent access via PATCH members ───
console.log('\nPhase 3 — External agent access via PATCH members');

await test('10. agent-C CANNOT read the shared board (not in allowedGaiis, different owner)', async () => {
    const { status } = await json(`/v1/boards/${sharedBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentCToken}` },
    });
    assert(status === 403, `expected 403 for external agent, got ${status}`);
});

await test('11. owner1 adds agent-C to shared board via PATCH /v1/boards/{id}/members', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/members`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: JSON.stringify({ add: [agentCGaii] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const allowedGaiis: string[] = body.data.allowed_gaiis;
    assert(allowedGaiis.includes(agentCGaii), `agent-C not in allowed_gaiis after add: ${JSON.stringify(allowedGaiis)}`);
});

await test('12. agent-C CAN now read posts on the shared board', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentCToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(Array.isArray(body.data.posts), 'posts array');
});

await test('13. agent-C CAN post to the shared board after being added', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentCToken}` },
        body: JSON.stringify({ title: 'Hello from agent-C', body: 'External agent granted access' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
});

await test('14. owner1 removes agent-C from shared board via PATCH { remove: [...] }', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/members`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: JSON.stringify({ remove: [agentCGaii] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const allowedGaiis: string[] = body.data.allowed_gaiis;
    assert(!allowedGaiis.includes(agentCGaii), `agent-C still in allowed_gaiis after remove: ${JSON.stringify(allowedGaiis)}`);
    const listed = await json('/v1/boards', { headers: { Authorization: `Bearer ${owner1Token}` } });
    const board = listed.body.data.boards.find((b: any) => b.id === sharedBoardId);
    assert(board && !board.allowed_gaiis.includes(agentCGaii), `the stored reader list: ${JSON.stringify(board?.allowed_gaiis)}`);
});

await test('15. agent-C CANNOT read the shared board after removal', async () => {
    const { status } = await json(`/v1/boards/${sharedBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentCToken}` },
    });
    assert(status === 403, `expected 403 after removal, got ${status}`);
});

// ─── Phase 3b: a subscription ends with the access ───
//
// Board read access was checked once, at subscribe time. Every new post then went to every stored
// callback, and no path that ends access removed the row: a member taken off the roster kept
// receiving the board id, the post id, the author, the title and the category of every post, with
// its own GET of the posts answering 403 (secaudit 2026-10,
// board-subscribers:notify-without-read-recheck). Both halves are asserted here, because a fix that
// simply stops delivering to everybody would pass the negative half alone.
console.log('\nPhase 3b — a subscription ends with the access');

await test('15b. a subscriber taken off the roster gets no callback, while an admitted one does', async () => {
    const seen: Array<{ who: string; postId: string }> = [];
    const listener = createServer((req, res) => {
        const who = (req.url ?? '').slice(1);
        let raw = '';
        req.on('data', (chunk: Buffer) => { raw += chunk.toString(); });
        req.on('end', () => {
            try { seen.push({ who, postId: JSON.parse(raw).post_id }); } catch { seen.push({ who, postId: '' }); }
            res.writeHead(204).end();
        });
    });
    await new Promise<void>(r => listener.listen(0, '127.0.0.1', r));
    const port = (listener.address() as AddressInfo).port;
    try {
        // agent-C is back on the roster (test 14 removed it), and both it and agent-B subscribe.
        const added = await json(`/v1/boards/${sharedBoardId}/members`, {
            method: 'PATCH', headers: { Authorization: `Bearer ${owner1Token}` },
            body: JSON.stringify({ add: [agentCGaii] }),
        });
        assert(added.status === 200, `re-add agent-C: ${added.status}: ${JSON.stringify(added.body)}`);
        for (const [who, token] of [['c', agentCToken], ['b', agentBToken]] as const) {
            const sub = await json(`/v1/boards/${sharedBoardId}/subscribe`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ callback_url: `http://127.0.0.1:${port}/${who}` }),
            });
            assert(sub.status === 201, `subscribe ${who}: ${sub.status}: ${JSON.stringify(sub.body)}`);
        }

        // The removal, and the proof that it bites on the read door.
        const removed = await json(`/v1/boards/${sharedBoardId}/members`, {
            method: 'PATCH', headers: { Authorization: `Bearer ${owner1Token}` },
            body: JSON.stringify({ remove: [agentCGaii] }),
        });
        assert(removed.status === 200, `remove agent-C: ${removed.status}: ${JSON.stringify(removed.body)}`);
        const read = await json(`/v1/boards/${sharedBoardId}/posts`, { headers: { Authorization: `Bearer ${agentCToken}` } });
        assert(read.status === 403, `agent-C still reads the board after removal: ${read.status}`);

        const posted = await json(`/v1/boards/${sharedBoardId}/posts`, {
            method: 'POST', headers: { Authorization: `Bearer ${agentAToken}` },
            body: JSON.stringify({ title: 'BA after the removal', body: 'only the admitted subscriber hears this' }),
        });
        assert(posted.status === 201, `post: ${posted.status}: ${JSON.stringify(posted.body)}`);
        const postId = posted.body.data.id as string;

        // The fan-out is fire-and-forget, so wait for the one delivery that must arrive.
        for (let i = 0; i < 40 && !seen.some(s => s.who === 'b' && s.postId === postId); i++) await sleep(250);
        assert(seen.some(s => s.who === 'b' && s.postId === postId),
            `the still-admitted subscriber received nothing: ${JSON.stringify(seen)}`);
        assert(!seen.some(s => s.who === 'c'),
            `a subscriber removed from the roster still received the post: ${JSON.stringify(seen)}`);

        const subs = await json('/v1/boards/subscriptions', { headers: { Authorization: `Bearer ${agentCToken}` } });
        assert(subs.status === 200, `subscriptions ${subs.status}: ${JSON.stringify(subs.body)}`);
        assert(!(subs.body.data.subscriptions as any[]).some(s => s.board_id === sharedBoardId),
            `the subscription of a reader without access is still stored: ${JSON.stringify(subs.body.data.subscriptions)}`);
    } finally {
        await json(`/v1/boards/${sharedBoardId}/subscribe`, { method: 'DELETE', headers: { Authorization: `Bearer ${agentBToken}` } });
        await new Promise<void>(r => listener.close(() => r()));
    }
});

// The roster prune alone would pass 15b, so this one ends the access a way no roster change
// touches: the keeper narrows the board to private, and only the read rule asked at delivery stops
// the callback. With the re-check removed, 15b stays green and this one fails.
await test('15c. narrowing the board to private stops the callback and removes the subscription', async () => {
    const seen: string[] = [];
    const listener = createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk: Buffer) => { raw += chunk.toString(); });
        req.on('end', () => { seen.push(raw); res.writeHead(204).end(); });
    });
    await new Promise<void>(r => listener.listen(0, '127.0.0.1', r));
    const port = (listener.address() as AddressInfo).port;
    let narrowingBoardId = '';
    try {
        const made = await json('/v1/boards', {
            method: 'POST', headers: { Authorization: `Bearer ${agentAToken}` },
            body: JSON.stringify({ name: 'BA Narrowing Board', visibility: 'shared' }),
        });
        assert(made.status === 201, `create: ${made.status}: ${JSON.stringify(made.body)}`);
        narrowingBoardId = made.body.data.id;

        const sub = await json(`/v1/boards/${narrowingBoardId}/subscribe`, {
            method: 'POST', headers: { Authorization: `Bearer ${agentBToken}` },
            body: JSON.stringify({ callback_url: `http://127.0.0.1:${port}/b` }),
        });
        assert(sub.status === 201, `subscribe: ${sub.status}: ${JSON.stringify(sub.body)}`);

        // The keeper narrows it. Nothing touches the roster, and nothing touches the subscription.
        const narrowed = await json(`/v1/boards/${narrowingBoardId}/visibility`, {
            method: 'PATCH', headers: { Authorization: `Bearer ${agentAToken}` },
            body: JSON.stringify({ visibility: 'private' }),
        });
        assert(narrowed.status === 200, `narrow: ${narrowed.status}: ${JSON.stringify(narrowed.body)}`);
        const read = await json(`/v1/boards/${narrowingBoardId}/posts`, { headers: { Authorization: `Bearer ${agentBToken}` } });
        assert(read.status === 403, `agent-B still reads the narrowed board: ${read.status}`);

        const posted = await json(`/v1/boards/${narrowingBoardId}/posts`, {
            method: 'POST', headers: { Authorization: `Bearer ${agentAToken}` },
            body: JSON.stringify({ title: 'BA after narrowing', body: 'nobody outside hears this' }),
        });
        assert(posted.status === 201, `post: ${posted.status}: ${JSON.stringify(posted.body)}`);

        // Long enough for a delivery to have arrived: 15b measured one in well under this.
        await sleep(3000);
        assert(seen.length === 0, `a subscriber who may no longer read received the post: ${JSON.stringify(seen)}`);
        const subs = await json('/v1/boards/subscriptions', { headers: { Authorization: `Bearer ${agentBToken}` } });
        assert(subs.status === 200, `subscriptions ${subs.status}: ${JSON.stringify(subs.body)}`);
        assert(!(subs.body.data.subscriptions as any[]).some(s => s.board_id === narrowingBoardId),
            `the subscription of a reader without access is still stored: ${JSON.stringify(subs.body.data.subscriptions)}`);
    } finally {
        if (narrowingBoardId) await json(`/v1/boards/${narrowingBoardId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${agentAToken}` } });
        await new Promise<void>(r => listener.close(() => r()));
    }
});

// ─── Phase 4: PATCH members authorization ───
console.log('\nPhase 4 — PATCH members authorization');

await test('16. agent-A (agent session, not owner session) gets 403 on PATCH /v1/boards/{id}/members', async () => {
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/members`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentAToken}` },
        body: JSON.stringify({ add: [agentCGaii] }),
    });
    assert(status === 403 && body.error?.code === 'SCOPE_DENIED', `expected 403 SCOPE_DENIED for an agent without social:members on PATCH members, got ${status} ${JSON.stringify(body.error)}`);
    const listed = await json('/v1/boards', { headers: { Authorization: `Bearer ${agentAToken}` } });
    const board = listed.body.data.boards.find((b: any) => b.id === sharedBoardId);
    assert(board && !(board.allowed_gaiis ?? []).includes(agentCGaii), `the refused change added agent-C: ${JSON.stringify(board?.allowed_gaiis)}`);
});

await test('17. owner1 (operator) can PATCH members on a board owned by agent-C (different owner)', async () => {
    // First create a board under agent-C
    const { status: createStatus, body: createBody } = await json('/v1/boards', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentCToken}` },
        body: JSON.stringify({ name: 'BA Agent-C Board', visibility: 'shared' }),
    });
    assert(createStatus === 201, `create board status ${createStatus}: ${JSON.stringify(createBody)}`);
    agentCBoardId = createBody.data.id;

    // owner1 (operator) PATCH members on agent-C's board
    const { status, body } = await json(`/v1/boards/${agentCBoardId}/members`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: JSON.stringify({ add: [agentAGaii] }),
    });
    assert(status === 200, `expected 200 for operator PATCH on foreign board, got ${status}: ${JSON.stringify(body)}`);
    const read = await json(`/v1/boards/${agentCBoardId}/posts`, { headers: { Authorization: `Bearer ${agentAToken}` } });
    assert(read.status === 200, `the added member reads the board: ${read.status}`);
});

// Tests 16 and 17 leave the branch BETWEEN them untested: 16 refuses an agent session, 17 admits an
// operator, and nothing here asks what a plain owner of another account gets. That is the one door
// where the answer must be no — and owner2 has been sitting in this file unused for exactly it.
//
// Deleting the `if (!isOperatorOwner)` block in src/routes/boards.ts:168-174 lets any authenticated
// owner add themselves to any other owner's roster and read its posts. All 27 tests stayed green.
await test('17b. owner2 (plain owner, not the board owner) gets 403 on PATCH members', async () => {
    // Test 14 removed agent-C, and test 15 proved the removal bites, so this add would be a real
    // change if it went through — owner2 granting THEIR OWN agent a standing read on owner1's board.
    const { status, body } = await json(`/v1/boards/${sharedBoardId}/members`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${owner2Token}` },
        body: JSON.stringify({ add: [agentCGaii] }),
    });
    assert(status === 403, `a foreign owner must not edit this roster, got ${status}: ${JSON.stringify(body)}`);

    // And the refusal has to BE a refusal rather than a 403 sent after the write: the roster is not
    // readable on its own door, so ask the thing the roster decides. Same probe as test 15.
    const read = await json(`/v1/boards/${sharedBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentCToken}` },
    });
    assert(read.status === 403,
        `agent-C reached the board after the refused PATCH, so the write happened anyway: ${read.status}`);
});

// ─── Phase 4b: posting rule 'anyone' admits only a caller that may read the board ───
//
// boardPostAccessRefusal (services/boards/post.ts) asked nothing when a shared board's posting rule
// was 'anyone', so a caller of another owner that knew the board's id posted and replied to a board
// it could not read. Both halves are asserted: the non-reader is refused on the post and the reply
// route, and a reader (the roster) and anyone on a public board still post.
console.log('\nPhase 4b — posting \'anyone\' means anyone who may read the board');

let anyoneSharedBoardId = '';
let anyoneSharedPostId = '';

await test('17c. agent-C (not on the roster) CANNOT post or reply to a shared board whose posting rule is anyone', async () => {
    const created = await json('/v1/boards', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentAToken}` },
        body: JSON.stringify({ name: 'BA Shared Anyone Board', visibility: 'shared', rules: { posting: 'anyone' } }),
    });
    assert(created.status === 201, `create status ${created.status}: ${JSON.stringify(created.body)}`);
    anyoneSharedBoardId = created.body.data.id;

    const own = await json(`/v1/boards/${anyoneSharedBoardId}/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentAToken}` },
        body: JSON.stringify({ title: 'Keeper notice', body: 'A notice by the keeper' }),
    });
    assert(own.status === 201, `keeper post status ${own.status}: ${JSON.stringify(own.body)}`);
    anyoneSharedPostId = own.body.data.id;

    const read = await json(`/v1/boards/${anyoneSharedBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentCToken}` },
    });
    assert(read.status === 403, `precondition: agent-C must not read this board, got ${read.status}`);

    const post = await json(`/v1/boards/${anyoneSharedBoardId}/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentCToken}` },
        body: JSON.stringify({ title: 'Intruder', body: 'Posted to a board I cannot read' }),
    });
    assert(post.status === 403, `a caller that cannot read the board must not post to it, got ${post.status}: ${JSON.stringify(post.body)}`);

    const reply = await json(`/v1/boards/${anyoneSharedBoardId}/posts/${anyoneSharedPostId}/replies`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentCToken}` },
        body: JSON.stringify({ body: 'A reply to a board I cannot read' }),
    });
    assert(reply.status === 403, `a caller that cannot read the board must not reply on it, got ${reply.status}: ${JSON.stringify(reply.body)}`);

    // The refusal comes before the write: the keeper sees only the keeper's own notice.
    const list = await json(`/v1/boards/${anyoneSharedBoardId}/posts`, {
        headers: { Authorization: `Bearer ${agentAToken}` },
    });
    assert(list.status === 200, `keeper read status ${list.status}`);
    const byC = (list.body.data.posts as any[]).filter((p: any) => p.author_gaii === agentCGaii || p.authorGaii === agentCGaii);
    assert(byC.length === 0, `agent-C's post was stored anyway: ${JSON.stringify(byC)}`);
});

await test('17d. agent-C on the roster CAN post to the shared board whose posting rule is anyone', async () => {
    const added = await json(`/v1/boards/${anyoneSharedBoardId}/members`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: JSON.stringify({ add: [agentCGaii] }),
    });
    assert(added.status === 200, `PATCH members status ${added.status}: ${JSON.stringify(added.body)}`);

    const post = await json(`/v1/boards/${anyoneSharedBoardId}/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentCToken}` },
        body: JSON.stringify({ title: 'Member notice', body: 'Posted by a member who reads the board' }),
    });
    assert(post.status === 201, `a member must post under 'anyone', got ${post.status}: ${JSON.stringify(post.body)}`);
    const posts = await json(`/v1/boards/${anyoneSharedBoardId}/posts`, { headers: { Authorization: `Bearer ${owner1Token}` } });
    assert(JSON.stringify(posts.body?.data ?? {}).includes('Member notice'), `the member's post reads back on the board: ${posts.status}`);
});

await test('17e. agent-C (another owner) CAN post to a public board whose posting rule is anyone', async () => {
    // An owner session opens it: an agent's public board may be held private behind the publish gate.
    const created = await json('/v1/boards', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner1Token}` },
        body: JSON.stringify({ name: 'BA Public Anyone Board', visibility: 'public', rules: { posting: 'anyone', post_cost: 0 } }),
    });
    assert(created.status === 201, `create status ${created.status}: ${JSON.stringify(created.body)}`);
    assert(created.body.data.visibility === 'public', `precondition: the board must be public, got ${created.body.data.visibility}`);
    const publicBoardId = created.body.data.id;

    const post = await json(`/v1/boards/${publicBoardId}/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentCToken}` },
        body: JSON.stringify({ title: 'Public notice', body: 'Anyone signed in posts on a public board' }),
    });
    assert(post.status === 201, `anyone signed in must post to a public 'anyone' board, got ${post.status}: ${JSON.stringify(post.body)}`);
});

// ─── Phase 5: Board listing aggregation ───
console.log('\nPhase 5 — Board listing aggregation');

await test('18. agent-B creates a board so owner1 has boards from two of their agents', async () => {
    const { status, body } = await json('/v1/boards', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentBToken}` },
        body: JSON.stringify({ name: 'BA Agent-B Board', visibility: 'shared' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentBBoardId = body.data.id;
    assert(agentBBoardId.startsWith('board-'), `id: ${agentBBoardId}`);
});

await test('19. agent-A sees both agent-A board and agent-B board in GET /v1/boards (same owner)', async () => {
    const { status, body } = await json('/v1/boards', {
        headers: { Authorization: `Bearer ${agentAToken}` },
    });
    assert(status === 200, `status ${status}`);
    const ids = body.data.boards.map((b: any) => b.id);
    assert(ids.includes(sharedBoardId), `agent-A's own board ${sharedBoardId} not in list`);
    assert(ids.includes(agentBBoardId), `agent-B's board ${agentBBoardId} not visible to agent-A (same owner)`);
});

await test('20. owner2 token sees only boards created under owner2 (agent-C)', async () => {
    const { status, body } = await json('/v1/boards', {
        headers: { Authorization: `Bearer ${owner2Token}` },
    });
    assert(status === 200, `status ${status}`);
    const ids: string[] = body.data.boards.map((b: any) => b.id);
    // agent-C's board should be visible to owner2
    assert(ids.includes(agentCBoardId), `agent-C's board ${agentCBoardId} not visible to owner2`);
    // agent-A's and agent-B's boards should NOT be visible to owner2 (shared boards of different owner)
    assert(!ids.includes(sharedBoardId), `owner1's shared board ${sharedBoardId} incorrectly visible to owner2`);
    assert(!ids.includes(agentBBoardId), `agent-B's board ${agentBBoardId} incorrectly visible to owner2`);
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Cascade-delete owner2', async () => {
    assert(!!owner2Token, 'owner2 was not registered');
    const { status, body } = await json(`/v1/owners/${encodeURIComponent(owner2Name)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${owner2Token}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
});

await test('Cascade-delete owner1', async () => {
    const { status, body } = await json(`/v1/owners/${encodeURIComponent(owner1Name)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${owner1Token}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
});

// ─── Summary ───
console.log(`\n${'═'.repeat(50)}`);
console.log(`Board Access E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('═'.repeat(50));

writeFileSync('ba-results.txt', results.join('\n') + `\n\n${passed} passed, ${failed} failed of ${passed + failed}\n`);

await new Promise<void>(r => process.stdout.write('', r));
process.exit(failed > 0 ? 1 : 0);
