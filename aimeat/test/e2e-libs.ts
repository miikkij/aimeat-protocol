/**
 * @file test/e2e-libs.ts
 * @description E2E tests for the served browser helper libraries (data, storage, social, wallet,
 *   work, markdown, organism, editor, commerce): exercises the same API calls the libraries make
 *   plus the /v1/libs catalogue and the generated JS sources themselves.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=libs
 * @version-history
 *   2026-12-26 — Atelier's session relay is counted also when the bundler renamed its variable: the kit's calendar
 *     exports a function `session`, so the relay's own is session2 in the served file. The calendar library is
 *     the one library the kit may load by itself: its calendar parts add the script when the page has not
 *     (atelier/events-lib.js).
 *   2026-12-25 — withoutComments() reads 'image/*' as a text, so it no longer takes code away with it.
 *   2026-12-15 — Rule 2b: the memory update, stale refusal and delete, the file delete, the chunked
 *     upload, the reaction and the reply are read back after each call.
 *   v1.13.9 — 2026-11-15 — Audit M114: social.subscribe, data.set and work.request run from the served
 *     files through a stubbed session, and their method, path and body are asserted.
 *   v1.13.8 — 2026-11-04 — The five office and corporate looks are among the presets looks.css must carry.
 *   v1.13.7 — 2026-10-22 — The tdr look's block is among the presets the served looks.css must carry.
 *   v1.13.6 — 2026-10-19 — Atelier's boundary names six calls: the layout read goes through
 *     _core/public-fetch.js (f1296fe43), a plain read and, only on SIGN_IN_REQUIRED, the same read
 *     with the person's session.
 *   v1.13.5 — 2026-10-17 — The kirjapaino look's block is among the presets the served looks.css must carry.
 *   2026-10-15 — wallet.request: a second ask the same day is refused with ALREADY_GRANTED_TODAY; the two
 *     tests that asked repeatedly up to the cap pinned the defect (feature-list audit 135).
 *   v1.13.4 — 2026-10-12 — The work-test action is published with its pacing amount as
 *     pricing.toll_morsels; node 4.0.0 refuses pricing.base_morsels (MORSEL_PRICE_REMOVED), and the
 *     new field means the same on 3.x.
 *   v1.13.3 — 2026-10-11 — fmtUnit shows an amount in morsels as pacing ("pacing 10 morsels"); three
 *     assertions read the old price wording.
 *   v1.13.2 — 2026-10-03 — Atelier's boundary also names /v1/themes/fonts.css, exactly once: the
 *     kit links the added faces' sheet when a look names one (0.65.1, atelier/added-faces.js).
 *   v1.13.1 — 2026-10-03 — Atelier's network boundary names five calls: the card verbs' submit
 *     (0.64.0) joins the four, and it must send no cookie.
 *   v1.13.0 — 2026-09-28 —The workbench: its seven pieces asserted as exports, workbench.css
 *     among the fetched parts (it holds no animation, so the infinite count is unchanged), and
 *     the workbench look among the preset blocks.
 *   v1.12.0 — 2026-09-05 — The effects (wish-atelier-post-process-effects): fx and fxPlay
 *     asserted, effects.css among the fetched parts (its one keyframe runs once, so the
 *     infinite claim stays at exactly two), the defs element and the colour-space declaration
 *     asserted in the bundle.
 *   v1.11.0 — 2026-09-05 — The ambient (wish-atelier-ambient-visuals): the six new exports, the
 *     three contract tokens, lounge and dawn, ambient.css among the fetched parts, the layer's
 *     marker in the bundle — and the infinite-animation claim widened on purpose from one to
 *     exactly two, named: the hero drift and the ambient drift.
 *   v1.10.0 — 2026-09-03 — aimeat-phaser wave two: the twenty-three new exports asserted (fx,
 *     parallax, dayNight, sprites, world map, tile world, status, achievements, dialogue,
 *     chiptune, designers, boss, brain).
 *   v1.9.1 — 2026-09-02 — The assets version check reads a three-part version: the atlas packer's
 *     TexturePacker format field (version "1.0") sits earlier in the bundle.
 *   v1.10.0 — 2026-09-05 — aimeat-living.js coverage: the surface and the seven node types
 *     exported, the generated vocabulary riding in the bundle, the two refusals that matter (a
 *     circle, units that will not add), no CDN and no hardcoded colour, KaTeX served from THIS
 *     node with only its woff2 faces and the face its stylesheet names, the stylesheet on the
 *     kit's tokens with the reduced-motion block reaching all three switches, and the registry
 *     entry declaring the kit as its dependency.
 *   v1.9.0 — 2026-09-02 — aimeat-assets.js coverage: every part exported, the self-describing
 *     manifest spec, no CDN, the version pin.
 *   v1.8.0 — 2026-09-02 — aimeat-phaser.js coverage: every part exported, Phaser loaded from this
 *     node and never a CDN, one save key per player, the version pin.
 *   v1.7.0 — 2026-09-02 — The show (director, storyRail, the anime.js show pieces, the
 *     transitions) joins the export assertions (kit v0.45.0).
 *   v1.6.0 — 2026-09-02 — The kit's motion primitives (springFrames, spring, stagger, inView,
 *     scrollLink, drag, flipFrom) and the eleven parts that ride the motion libraries join the
 *     export assertions (kit v0.44.0).
 *   v1.5.0 — 2026-08-27 — aimeat-atelier.js coverage (TARGET-074 phase 1): every component
 *     exported, the NO-NETWORK and NO-HARDCODED-COLOUR boundary guards, the EN+FI+ES strings and
 *     platform-language wiring, the --ak-* theming contract (dark re-declaration, the flat
 *     preset, the chrome-bottom reserve, the finite shimmer), the JS↔CSS version pin, the
 *     /lib/aimeat-boot.js synchronous-safety guards, and the registry entry declaring no
 *     dependencies and no Classic-prompt presence.
 *   v1.4.0 — 2026-08-16 — August 2026 test-quality audit, three findings, and a setup bug the fix
 *     uncovered. wallet.request asked for 10 and asserted only that new_balance was a NUMBER, so an
 *     uncapped credit passed; it now measures the balance across each grant, shows the ask clamped
 *     to the same allowance twice, and drives the accumulation cap to QUOTA_EXCEEDED. The work
 *     phase drove accept/deliver/rate with the correct principal only, so the guards reserving them
 *     to the provider and the requester were never asked; each is now refused 403 first. THE SETUP
 *     BUG: the action was published by agent1 and the work ordered from agent2, and createWorkItem
 *     looks an action up by (id, providerGaii) — so it found none, priced the work at zero, and the
 *     settlement these tests claim to cover moved nothing. The action is now published by the
 *     provider and the delivery is asserted to pay it exactly the base price.
 *   v1.3.0 — 2026-07-28 — aimeat-game.js coverage: every component exported, the NO-NETWORK and
 *     NO-HARDCODED-COLOUR boundary guards (the two promises the library makes and the two an
 *     edit could quietly break), the EN+FI strings, the --ag-* theming contract and its imported
 *     stylesheet parts, and the registry entry declaring no dependencies.
 *   v1.2.0 — 2026-07-28 — aimeat-exchange.js coverage (served source, every wrapped group, the
 *     no-duplication-of-commerce guard, and the registry entry with both dependencies)
 *   v1.1.0 — 2026-07-14 — aimeat-commerce.js coverage (served source + catalogue entry)
 *   v1.0.0 — 2026-07-14 — Header added; file pre-dates header standard
 */

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
import { assert, BASE, finish, test } from './helpers/harness.js';

ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

async function api(path: string, opts: RequestInit = {}): Promise<any> {
    const url = `${BASE}${path}`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers as Record<string, string> ?? {}) };
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json() as any;
    return { ...data, _status: res.status };
}

async function authApi(path: string, jwt: string, opts: RequestInit = {}): Promise<any> {
    return api(path, { ...opts, headers: { ...(opts.headers as Record<string, string> ?? {}), Authorization: `Bearer ${jwt}` } });
}

async function rawFetch(path: string, jwt: string, opts: RequestInit = {}): Promise<Response> {
    return fetch(`${BASE}${path}`, {
        ...opts,
        headers: { Authorization: `Bearer ${jwt}`, ...(opts.headers as Record<string, string> ?? {}) },
    });
}

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

// ─── Setup: Register owner + agent ───

const username = `libtest${Date.now()}`;
let ownerJwt = '';
let agentGaii = '';
let agentPrivKey = '';
let agentJwt = '';

// Second owner for cross-owner work tests
const username2 = `libtest2${Date.now()}`;
let ownerJwt2 = '';

console.log(`\n=== AIMEAT Helper Libraries E2E Test ===\n`);
console.log(`Server: ${BASE}`);
console.log(`Username: ${username}\n`);

// Setup
console.log('Setup — Register owner & agent');

await test('Register owner via GHII', async () => {
    const data = await api('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username, display_name: 'Lib Test User', password: OWNER_PASSWORD }),
    });
    assert(data.ok === true, `Registration failed: ${data.error?.message}`);
});

await test('Get owner JWT', async () => {
    const { body: data } = await ownerSignIn(BASE, username);
    assert(data.ok === true, `Owner auth failed: ${data.error?.message}`);
    ownerJwt = data.data.token;
});

await test('Register agent', async () => {
    const data = await authApi('/v1/agents', ownerJwt, {
        method: 'POST',
        body: JSON.stringify({ name: 'app', owner: username, display_name: 'Test App' }),
    });
    assert(data.ok === true, `Agent registration failed: ${data.error?.message}`);
    agentGaii = data.data.agent.gaii;
    agentPrivKey = data.data.private_key;
});

await test('Get agent JWT', async () => {
    const timestamp = new Date().toISOString();
    const message = agentGaii + timestamp;
    const signature = await signMsg(agentPrivKey, message);
    const data = await api('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
    });
    assert(data.ok === true, `Agent auth failed: ${data.error?.message}`);
    agentJwt = data.data.token;
});

// ═══════════════════════════════════════════════
// Phase 1: aimeat-data.js (Memory + Micro-Memory)
// ═══════════════════════════════════════════════
console.log('\n─── Phase 1: aimeat-data.js ───');

await test('data.set — write memory entry', async () => {
    const data = await authApi('/v1/memory', agentJwt, {
        method: 'POST',
        body: JSON.stringify({ key: 'todo.list', value: [{ text: 'Buy milk', done: false }], visibility: 'private' }),
    });
    assert(data.ok === true, `Set failed: ${data.error?.message}`);
    assert(data.data.key === 'todo.list', 'key mismatch');
});

await test('data.get — read memory entry', async () => {
    const data = await authApi('/v1/memory/todo.list', agentJwt);
    assert(data.ok === true, `Get failed: ${data.error?.message}`);
    assert(Array.isArray(data.data.value), 'value should be array');
    assert(data.data.value[0].text === 'Buy milk', 'value mismatch');
});

await test('data.set — write public memory', async () => {
    const data = await authApi('/v1/memory', agentJwt, {
        method: 'POST',
        body: JSON.stringify({ key: 'profile.bio', value: 'Hello world', visibility: 'public' }),
    });
    assert(data.ok === true, `Set public failed: ${data.error?.message}`);
});

await test('data.getPublic — read public memory (no auth)', async () => {
    const data = await api(`/v1/memory/${encodeURIComponent(agentGaii)}/profile.bio`);
    assert(data.ok === true, `Public read failed: ${data.error?.message}`);
    assert(data.data.value === 'Hello world', 'public value mismatch');
});

await test('data.list — list memory keys', async () => {
    const data = await authApi('/v1/memory', agentJwt);
    assert(data.ok === true, `List failed: ${data.error?.message}`);
    assert(data.data.items.length >= 2, 'should have at least 2 items');
});

await test('data.search — search memory', async () => {
    const data = await authApi('/v1/memory/search?q=todo', agentJwt);
    assert(data.ok === true, `Search failed: ${data.error?.message}`);
    assert(data.data.results.length >= 1, 'should find at least 1 result');
});

await test('data.update — optimistic locking update', async () => {
    // Get current version
    const entry = await authApi('/v1/memory/todo.list', agentJwt);
    const version = entry.data.version;

    const data = await authApi('/v1/memory/todo.list', agentJwt, {
        method: 'PUT',
        body: JSON.stringify({ value: [{ text: 'Buy milk', done: true }], version }),
    });
    assert(data.ok === true, `Update failed: ${data.error?.message}`);
    const back = await authApi('/v1/memory/todo.list', agentJwt);
    assert(back.data?.value?.[0]?.done === true, `update read back: ${JSON.stringify(back.data?.value)}`);
});

await test('data.update — version conflict (409)', async () => {
    const data = await authApi('/v1/memory/todo.list', agentJwt, {
        method: 'PUT',
        body: JSON.stringify({ value: 'stale', version: 0 }),
    });
    assert(data.ok === false, 'should fail with version conflict');
    assert(data._status === 409, `expected 409, got ${data._status}`);
    const back = await authApi('/v1/memory/todo.list', agentJwt);
    assert(back.data?.value?.[0]?.done === true, `a refused stale write changed the value: ${JSON.stringify(back.data?.value)}`);
});

await test('data.delete — remove entry', async () => {
    const data = await authApi('/v1/memory/todo.list', agentJwt, { method: 'DELETE' });
    assert(data.ok === true, `Delete failed: ${data.error?.message}`);
    assert(data.data.deleted === true, 'should report deleted');
    const gone = await authApi('/v1/memory/todo.list', agentJwt);
    assert(gone._status === 404, `a deleted entry still reads: ${gone._status}`);
});

// ═══════════════════════════════════════════════
// Phase 2: aimeat-storage.js (File Upload/Download)
// ═══════════════════════════════════════════════
console.log('\n─── Phase 2: aimeat-storage.js ───');

await test('storage.upload — upload file (JSON base64)', async () => {
    const content = Buffer.from('Hello from storage test!').toString('base64');
    const data = await authApi('/v1/storage', agentJwt, {
        method: 'POST',
        body: JSON.stringify({ key: 'test-file.txt', data: content, mime_type: 'text/plain', visibility: 'private' }),
    });
    assert(data.ok === true, `Upload failed: ${data.error?.message}`);
    assert(data.data.key === 'test-file.txt', 'key mismatch');
    assert(data.data.size > 0, 'size should be > 0');
});

await test('storage.list — list files', async () => {
    const data = await authApi('/v1/storage', agentJwt);
    assert(data.ok === true, `List failed: ${data.error?.message}`);
    assert(data.data.files.length >= 1, 'should have at least 1 file');
    const found = data.data.files.find((f: any) => f.key === 'test-file.txt');
    assert(!!found, 'uploaded file should appear in list');
});

await test('storage.download — download file', async () => {
    const res = await rawFetch('/v1/storage/test-file.txt', agentJwt);
    assert(res.ok, `Download failed: ${res.status}`);
    const text = await res.text();
    assert(text === 'Hello from storage test!', `content mismatch: ${text}`);
});

await test('storage.metadata — HEAD file', async () => {
    const res = await rawFetch('/v1/storage/test-file.txt', agentJwt, { method: 'HEAD' });
    assert(res.ok, `HEAD failed: ${res.status}`);
    assert(res.headers.get('Content-Type')?.includes('text/plain'), 'content-type mismatch');
    assert(parseInt(res.headers.get('Content-Length') || '0') > 0, 'content-length should be > 0');
});

await test('storage.delete — delete file', async () => {
    const data = await authApi('/v1/storage/test-file.txt', agentJwt, { method: 'DELETE' });
    assert(data.ok === true, `Delete failed: ${data.error?.message}`);
    const gone = await rawFetch('/v1/storage/test-file.txt', agentJwt, { method: 'HEAD' });
    assert(gone.status === 404, `a deleted file still answers HEAD: ${gone.status}`);
});

await test('storage.upload+download — chunked upload lifecycle', async () => {
    // Init
    const initData = await authApi('/v1/storage/upload/init', agentJwt, {
        method: 'POST',
        body: JSON.stringify({ key: 'chunked-test.bin', mime_type: 'application/octet-stream', visibility: 'private', chunk_size: 1024, total_chunks: 2 }),
    });
    assert(initData.ok === true, `Init failed: ${initData.error?.message}`);
    const uploadId = initData.data.upload_id;

    // Upload 2 chunks
    const chunk0 = Buffer.alloc(1024, 0x41); // 'A' repeated
    const chunk1 = Buffer.alloc(512, 0x42);  // 'B' repeated
    for (const [i, chunk] of [chunk0, chunk1].entries()) {
        const res = await rawFetch(`/v1/storage/upload/${uploadId}/${i}`, agentJwt, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: chunk,
        });
        assert(res.ok, `Chunk ${i} upload failed: ${res.status}`);
    }

    // Complete
    const completeData = await authApi(`/v1/storage/upload/${uploadId}/complete`, agentJwt, { method: 'POST' });
    assert(completeData.ok === true, `Complete failed: ${completeData.error?.message}`);
    assert(completeData.data.key === 'chunked-test.bin', 'key mismatch');
    assert(completeData.data.size === 1536, `expected size 1536, got ${completeData.data.size}`);
    const stored = await rawFetch('/v1/storage/chunked-test.bin', agentJwt);
    assert(stored.ok && (await stored.arrayBuffer()).byteLength === 1536, `the assembled file does not read back: ${stored.status}`);
});

// ═══════════════════════════════════════════════
// Phase 3: aimeat-social.js (Boards, Posts)
// ═══════════════════════════════════════════════
console.log('\n─── Phase 3: aimeat-social.js ───');

let testBoardId = '';

await test('social.createBoard — create a board', async () => {
    const data = await authApi('/v1/boards', agentJwt, {
        method: 'POST',
        body: JSON.stringify({ name: `libtest-${Date.now()}`, visibility: 'private', description: 'Test board for lib E2E' }),
    });
    assert(data.ok === true, `Create board failed: ${data.error?.message}`);
    testBoardId = data.data.id;
    assert(typeof testBoardId === 'string', 'should have board id');
});

await test('social.boards — list boards', async () => {
    const data = await authApi('/v1/boards', agentJwt);
    assert(data.ok === true, `List boards failed: ${data.error?.message}`);
    assert(data.data.boards.length >= 1, 'should have at least 1 board');
});

let testPostId = '';

await test('social.post — post to board', async () => {
    const data = await authApi(`/v1/boards/${testBoardId}/posts`, agentJwt, {
        method: 'POST',
        body: JSON.stringify({ title: 'Hello from E2E test', body: 'Testing the social library!', category: 'test' }),
    });
    assert(data.ok === true, `Post failed: ${data.error?.message}`);
    testPostId = data.data.id;
    assert(typeof testPostId === 'string', 'should have post id');
});

await test('social.posts — list posts', async () => {
    const data = await authApi(`/v1/boards/${testBoardId}/posts`, agentJwt);
    assert(data.ok === true, `List posts failed: ${data.error?.message}`);
    assert(data.data.posts.length >= 1, 'should have at least 1 post');
});

await test('social.getPost — get single post', async () => {
    const data = await authApi(`/v1/boards/${testBoardId}/posts/${testPostId}`, agentJwt);
    assert(data.ok === true, `Get post failed: ${data.error?.message}`);
    assert(data.data.title === 'Hello from E2E test', 'title mismatch');
});

await test('social.react — react to post', async () => {
    const data = await authApi(`/v1/boards/${testBoardId}/posts/${testPostId}/react`, agentJwt, {
        method: 'POST',
        body: JSON.stringify({ reaction: '👍' }),
    });
    assert(data.ok === true, `React failed: ${data.error?.message}`);
    const post = await authApi(`/v1/boards/${testBoardId}/posts/${testPostId}`, agentJwt);
    assert(JSON.stringify(post.data?.reactions ?? {}).includes('👍'), `the reaction does not read back: ${JSON.stringify(post.data?.reactions)}`);
});

await test('social.reply — reply to post', async () => {
    const data = await authApi(`/v1/boards/${testBoardId}/posts/${testPostId}/replies`, agentJwt, {
        method: 'POST',
        body: JSON.stringify({ body: 'Great post!' }),
    });
    assert(data.ok === true, `Reply failed: ${data.error?.message}`);
    assert(typeof data.data.id === 'string', 'reply should have id');
    const replies = await authApi(`/v1/boards/${testBoardId}/posts/${testPostId}/replies`, agentJwt);
    assert(JSON.stringify(replies.data ?? {}).includes(data.data.id), `the reply does not read back: ${JSON.stringify(replies.data).slice(0, 200)}`);
});

await test('social.subscribe — subscribe to board', async () => {
    const data = await authApi(`/v1/boards/${testBoardId}/subscribe`, agentJwt, {
        method: 'POST',
        body: JSON.stringify({}),
    });
    assert(data.ok === true, `Subscribe failed: ${data.error?.message}`);
});

await test('social.subscriptions — list subscriptions', async () => {
    const data = await authApi('/v1/boards/subscriptions', agentJwt);
    assert(data.ok === true, `List subs failed: ${data.error?.message}`);
    assert(data.data.subscriptions.length >= 1, 'should have at least 1 subscription');
});

await test('social.unsubscribe — unsubscribe from board', async () => {
    const data = await authApi(`/v1/boards/${testBoardId}/subscribe`, agentJwt, { method: 'DELETE' });
    assert(data.ok === true, `Unsubscribe failed: ${data.error?.message}`);
});

// ═══════════════════════════════════════════════
// Phase 4: aimeat-wallet.js (Morsel Economy)
// ═══════════════════════════════════════════════
console.log('\n─── Phase 4: aimeat-wallet.js ───');

await test('wallet.balance — check balance', async () => {
    const data = await authApi('/v1/wallet', agentJwt);
    assert(data.ok === true, `Balance failed: ${data.error?.message}`);
    assert(typeof data.data.balance === 'number', 'balance should be number');
    assert(typeof data.data.available === 'number', 'available should be number');
});

await test('wallet.transactions — list transactions', async () => {
    const data = await authApi('/v1/wallet/transactions', agentJwt);
    assert(data.ok === true, `Transactions failed: ${data.error?.message}`);
    assert(Array.isArray(data.data.transactions), 'transactions should be array');
});

await test('wallet.history — legacy history', async () => {
    const data = await authApi('/v1/wallet/history', agentJwt);
    assert(data.ok === true, `History failed: ${data.error?.message}`);
    assert(Array.isArray(data.data.transactions), 'transactions should be array');
});

// The allowance is money the node hands out, and the route clamps twice: per call to
// config.dailyAllowance, and in total to config.dailyAllowanceCap. The test used to ask for 10 and
// assert only that new_balance was a NUMBER, so an uncapped credit — or a credit landing on the
// agent's GAII instead of the owner's GHII — passed either way.
async function walletBalance(jwt: string): Promise<number> {
    const w = await authApi('/v1/wallet', jwt);
    assert(w.ok === true, `wallet read: ${w.error?.message}`);
    return Number(w.data.balance);
}

await test('wallet.request — the grant lands on the OWNER balance, exactly what was granted', async () => {
    const before = await walletBalance(agentJwt);
    const data = await authApi('/v1/wallet/request', agentJwt, {
        method: 'POST',
        body: JSON.stringify({ amount: 10, reason: 'E2E test request' }),
    });
    assert(data.ok === true, `Request failed: ${data.error?.message}`);
    assert(data.data.granted === 10, `asked for 10, granted ${data.data.granted}`);
    const after = await walletBalance(agentJwt);
    assert(after === before + data.data.granted, `balance must move by exactly what was granted: ${before} + ${data.data.granted} != ${after}`);
    assert(data.data.new_balance === after, `new_balance must be the balance: ${data.data.new_balance} != ${after}`);

    // The agent's OWN record stays at zero — one balance per human, and it is the owner's.
    const agents = await authApi('/v1/agents', ownerJwt);
    const mine = (agents.data.agents as any[]).find(a => a.gaii === agentGaii);
    assert(!!mine, 'the agent is listed');
    assert((mine.morsel_balance ?? 0) === 0, `an agent holds no morsels of its own, got ${mine.morsel_balance}`);
});

// The day's morsels come once a day, to the person (feature-list audit 135). Until 2026-10-15 these
// tests asked again and again, and every ask added the day's amount until the balance reached the
// cap: they pinned the defect. The clamp to the daily allowance and the cap are unit-tested in
// test/unit/daily-allowance.test.ts.
const MAX_ASK = 1000;

await test('wallet.request — a second ask the same day adds nothing (409 ALREADY_GRANTED_TODAY)', async () => {
    const before = await walletBalance(agentJwt);
    const again = await authApi('/v1/wallet/request', agentJwt, {
        method: 'POST', body: JSON.stringify({ amount: MAX_ASK, reason: 'E2E second ask today' }),
    });
    assert(again.ok !== true && again.error?.code === 'ALREADY_GRANTED_TODAY',
        `expected ALREADY_GRANTED_TODAY, got ${again.error?.code}: ${again.error?.message}`);
    assert(await walletBalance(agentJwt) === before, 'a refused allowance request must not move the balance');
});

// ═══════════════════════════════════════════════
// Phase 5: aimeat-work.js (Catalogue + Work)
// ═══════════════════════════════════════════════
console.log('\n─── Phase 5: aimeat-work.js ───');

await test('work.catalogue — browse catalogue (public)', async () => {
    const data = await api('/v1/catalogue');
    assert(data.ok === true, `Catalogue failed: ${data.error?.message}`);
    assert(Array.isArray(data.data.actions), 'actions should be array');
});

await test('work.agents — browse agents (public)', async () => {
    const data = await api('/v1/catalogue/agents');
    assert(data.ok === true, `Agents failed: ${data.error?.message}`);
    assert(Array.isArray(data.data.agents), 'agents should be array');
});

await test('work.stats — get node stats (public)', async () => {
    const data = await api('/v1/stats');
    assert(data.ok === true, `Stats failed: ${data.error?.message}`);
    assert(typeof data.data.node_id === 'string', 'node_id should be string');
});

await test('work.hash — catalogue hash (public)', async () => {
    const data = await api('/v1/catalogue/hash');
    assert(data.ok === true, `Hash failed: ${data.error?.message}`);
    assert(typeof data.data.hash === 'string', 'hash should be string');
});

// Publish an action so we can test work requests
let testActionId = '';

// Register a second owner + agent for cross-owner work tests
let agent2Gaii = '';
let agent2Jwt = '';

await test('Register second owner via GHII', async () => {
    const data = await api('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: username2, display_name: 'Lib Test Provider Owner', password: OWNER_PASSWORD }),
    });
    assert(data.ok === true, `Second owner registration failed: ${data.error?.message}`);
});

await test('Get second owner JWT', async () => {
    const { body: data } = await ownerSignIn(BASE, username2);
    assert(data.ok === true, `Second owner auth failed: ${data.error?.message}`);
    ownerJwt2 = data.data.token;
});

await test('Register provider agent under second owner', async () => {
    const data = await authApi('/v1/agents', ownerJwt2, {
        method: 'POST',
        body: JSON.stringify({ name: 'provider', owner: username2, display_name: 'Test Provider' }),
    });
    assert(data.ok === true, `Provider registration failed: ${data.error?.message}`);
    agent2Gaii = data.data.agent.gaii;
    const agent2PrivKey = data.data.private_key;

    // Get provider JWT
    const timestamp = new Date().toISOString();
    const message = agent2Gaii + timestamp;
    const signature = await signMsg(agent2PrivKey, message);
    const tokenData = await api('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agent2Gaii, timestamp, signature }),
    });
    assert(tokenData.ok === true, `Provider auth failed: ${tokenData.error?.message}`);
    agent2Jwt = tokenData.data.token;
});

// The action must be published BY THE PROVIDER: createWorkItem looks it up by (id, providerGaii),
// so an action owned by the requester is not found and the work is priced at zero. It used to be
// published as agent1 and ordered from agent2, so every work item in this suite was free and the
// settlement the tests claimed to exercise moved nothing.
await test('Publish action for work test', async () => {
    testActionId = `e2e-test-${Date.now()}`;
    const data = await authApi('/v1/actions', agent2Jwt, {
        method: 'POST',
        body: JSON.stringify({
            id: testActionId,
            display_name: 'E2E Test Action',
            description: 'Test action for work library E2E',
            category: 'utility',
            input_schema: { type: 'object', properties: { prompt: { type: 'string' } } },
            output_schema: { type: 'object', properties: { result: { type: 'string' } } },
            pricing: { toll_morsels: 1 },
        }),
    });
    assert(data.ok === true, `Publish failed: ${data.error?.message}`);
});

await test('work.getAction — action detail (public)', async () => {
    const data = await api(`/v1/catalogue/${testActionId}`);
    assert(data.ok === true, `Get action failed: ${data.error?.message}`);
    assert(data.data.display_name === 'E2E Test Action', 'display_name mismatch');
});

let trackingCode = '';

await test('work.request — submit work request', async () => {
    const data = await authApi('/v1/work/request', agentJwt, {
        method: 'POST',
        body: JSON.stringify({
            action_id: testActionId,
            provider_gaii: agent2Gaii,
            input: { prompt: 'Hello from test' },
        }),
    });
    assert(data.ok === true, `Work request failed: ${data.error?.message}`);
    trackingCode = data.data.tracking_code;
    assert(typeof trackingCode === 'string', 'should have tracking code');
    assert(data.data.status === 'pending', `expected pending, got ${data.data.status}`);
});

await test('work.inbox — provider inbox', async () => {
    const data = await authApi('/v1/work/inbox', agent2Jwt);
    assert(data.ok === true, `Inbox failed: ${data.error?.message}`);
    assert(data.data.items.length >= 1, 'should have at least 1 item');
});

await test('work.status — check work status', async () => {
    const data = await authApi(`/v1/work/${trackingCode}`, agentJwt);
    assert(data.ok === true, `Status failed: ${data.error?.message}`);
    assert(data.data.tracking_code === trackingCode, 'tracking code mismatch');
});

// Every call in this phase is made by the correct principal, so the guards that reserve these doors
// to the provider and the requester were never asked for anything. A tracking code is all they take.
await test('work.accept — the REQUESTER cannot accept their own request → 403', async () => {
    const data = await authApi(`/v1/work/${trackingCode}/accept`, agentJwt, { method: 'POST' });
    assert(data._status === 403, `the requester must not be able to accept work they ordered, got ${data._status}`);
    assert(data.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${data.error?.code}: ${data.error?.message}`);
});

await test('work.accept — accept work', async () => {
    const data = await authApi(`/v1/work/${trackingCode}/accept`, agent2Jwt, { method: 'POST' });
    assert(data.ok === true, `Accept failed: ${data.error?.message}`);
});

await test('work.deliver — the REQUESTER cannot deliver on the provider\'s behalf → 403', async () => {
    const data = await authApi(`/v1/work/${trackingCode}/deliver`, agentJwt, {
        method: 'POST', body: JSON.stringify({ output: { result: 'not mine to deliver' } }),
    });
    assert(data._status === 403, `only the provider delivers, got ${data._status}`);
    assert(data.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${data.error?.code}: ${data.error?.message}`);
});

await test('work.deliver — deliver output, and the escrow settles to the PROVIDER', async () => {
    // The action was published at toll_morsels 1, so real morsels are in flight. The requester was
    // debited at request time (escrow); delivery is when the provider is paid.
    const providerBefore = await walletBalance(agent2Jwt);
    const data = await authApi(`/v1/work/${trackingCode}/deliver`, agent2Jwt, {
        method: 'POST',
        body: JSON.stringify({ output: { result: 'Done!' } }),
    });
    assert(data.ok === true, `Deliver failed: ${data.error?.message}`);
    const providerAfter = await walletBalance(agent2Jwt);
    assert(providerAfter - providerBefore === 1, `the provider is paid the action's base price: ${providerBefore} → ${providerAfter}`);

    // …and the row that EXPLAINS the payment is on the provider's wallet. settlePayment writes it
    // with work.providerGaii — an agent — while every wallet surface reads the owner's GHII, so
    // until the ledger resolved the principal the balance moved with nothing to account for it.
    const tx = await authApi('/v1/wallet/transactions', agent2Jwt);
    assert(tx.ok === true, `transactions: ${tx.error?.message}`);
    const rows = tx.data.transactions as any[];
    const earned = rows.find(r => r.tracking_code === trackingCode && r.type === 'earned');
    assert(!!earned, `an 'earned' row for ${trackingCode} must be on the provider's ledger: ${JSON.stringify(rows.map(r => [r.type, r.tracking_code]))}`);
    assert(earned.amount === 1, `the row carries the amount paid, got ${earned.amount}`);
    // Filed under the human, but it still says which agent did the work.
    assert(typeof earned.initiator_gaii === 'string' && earned.initiator_gaii.includes('#'),
        `the row names the acting agent: ${JSON.stringify(earned.initiator_gaii)}`);

    // The requester's side is the mirror: the escrow debit is on THEIR ledger, not the provider's.
    const reqTx = await authApi('/v1/wallet/transactions', agentJwt);
    const reqRows = reqTx.data.transactions as any[];
    assert(reqRows.some(r => r.tracking_code === trackingCode && r.type === 'escrow_hold'),
        `the requester's escrow_hold row for ${trackingCode} must be on the requester's ledger: ${JSON.stringify(reqRows.map(r => [r.type, r.tracking_code]))}`);
    assert(!reqRows.some(r => r.tracking_code === trackingCode && r.type === 'earned'),
        'the requester must not carry the provider\'s earning');
});

await test('work.rate — the PROVIDER cannot rate their own delivery → 403', async () => {
    const data = await authApi(`/v1/work/${trackingCode}/rate`, agent2Jwt, {
        method: 'POST', body: JSON.stringify({ rating: 'positive', comment: 'rating myself' }),
    });
    assert(data._status === 403, `only the requester rates, got ${data._status}`);
    assert(data.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${data.error?.code}: ${data.error?.message}`);
});

await test('work.rate — rate delivery', async () => {
    const data = await authApi(`/v1/work/${trackingCode}/rate`, agentJwt, {
        method: 'POST',
        body: JSON.stringify({ rating: 'positive', comment: 'Great work!' }),
    });
    assert(data.ok === true, `Rate failed: ${data.error?.message}`);
});

// ═══════════════════════════════════════════════
// Phase 6: Library endpoints
// ═══════════════════════════════════════════════
console.log('\n─── Phase 6: Library Endpoints ───');

await test('GET /v1/libs — list all libraries', async () => {
    const data = await api('/v1/libs');
    assert(data.ok === true, `Libs list failed: ${data.error?.message}`);
    assert(data.libraries.length >= 6, `expected >= 6 libraries, got ${data.libraries.length}`);
    const names = data.libraries.map((l: any) => l.name);
    assert(names.includes('aimeat-auth'), 'missing aimeat-auth');
    assert(names.includes('aimeat-data'), 'missing aimeat-data');
    assert(names.includes('aimeat-storage'), 'missing aimeat-storage');
    assert(names.includes('aimeat-social'), 'missing aimeat-social');
    assert(names.includes('aimeat-wallet'), 'missing aimeat-wallet');
    assert(names.includes('aimeat-work'), 'missing aimeat-work');
});

await test('GET /v1/libs/aimeat-data.js — serves JavaScript', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-data.js`);
    assert(res.ok, `data lib failed: ${res.status}`);
    const text = await res.text();
    // The lib is componentized (SDK-libs migration): it attaches via _core `attach('data', …)`
    // rather than a literal `AIMEAT.data =`, so assert on stable data-surface markers instead.
    assert(text.includes('getPublic'), 'should expose the memory API (getPublic)');
    assert(res.headers.get('Content-Type')?.includes('javascript'), 'should be javascript');
});

await test('GET /v1/libs/aimeat-storage.js — serves JavaScript', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-storage.js`);
    assert(res.ok, `storage lib failed: ${res.status}`);
    const text = await res.text();
    assert(text.includes('upload'), 'should expose the storage API (upload)'); // componentized: attaches via _core attach()
    assert(text.includes('enableDropZone'), 'should include drop zone helper');
});

await test('GET /v1/libs/aimeat-social.js — serves JavaScript', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-social.js`);
    assert(res.ok, `social lib failed: ${res.status}`);
    const text = await res.text();
    assert(text.includes('createBoard'), 'should expose the social API (createBoard)'); // componentized: attaches via _core attach()
    assert(text.includes('subscribe'), 'should include subscriptions');
});

await test('GET /v1/libs/aimeat-wallet.js — serves JavaScript', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-wallet.js`);
    assert(res.ok, `wallet lib failed: ${res.status}`);
    const text = await res.text();
    // Componentized (SDK-libs migration): attaches via _core `attach('wallet', …)` rather than a
    // literal `AIMEAT.wallet =`, so assert on stable wallet-surface markers instead.
    assert(text.includes('balance'), 'should expose the wallet API (balance)');
    assert(text.includes('mountBadge'), 'should include badge UI');
});

await test('GET /v1/libs/aimeat-work.js — serves JavaScript', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-work.js`);
    assert(res.ok, `work lib failed: ${res.status}`);
    const text = await res.text();
    assert(text.includes('catalogue'), 'should expose the work API (catalogue)'); // componentized: attaches via _core attach()
    assert(text.includes('waitFor'), 'should include polling helper');
});

await test('GET /v1/libs/aimeat-markdown.js — serves render + renderRich + renderToString', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-markdown.js`);
    assert(res.ok, `markdown lib failed: ${res.status}`);
    const text = await res.text();
    // Componentized (SDK-libs migration): attaches via _core `attach('md', …)` rather than a literal
    // `AIMEAT.md =`, so assert on a stable md-surface marker (sanitizeHref) instead.
    assert(text.includes('sanitizeHref'), 'should expose the markdown surface (sanitizeHref)');
    assert(text.includes('renderRich'), 'should include the rich pipeline');
    assert(text.includes('renderToString'), 'should include the string form');
    assert(text.includes('suppressErrorRendering'), 'mermaid init must suppress error-bomb rendering');
    assert(text.includes('md-mem-src'), 'should mark aimeat-memory fences for the live-embed post-pass');
    assert(text.includes('renderMemoryEmbeds'), 'should include the live memory-embed renderer');
});

await test('GET /v1/libs/aimeat-organism.js — serves normalized workspace client', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-organism.js`);
    assert(res.ok, `organism lib failed: ${res.status}`);
    const text = await res.text();
    // Componentized (SDK-libs migration): attaches via _core `attach('organism', …)` rather than a
    // literal `AIMEAT.organism =`, so assert on stable organism-surface markers instead.
    assert(text.includes('createWorkspace'), 'should expose the organism API (createWorkspace)');
    assert(text.includes('normalizeWorkspace'), 'should include the objects+drafts normalizer');
    assert(text.includes('writeDraft'), 'should include draft writes');
    assert(text.includes('/publish'), 'should include the publish call');
    assert(text.includes('stripMeta'), 'should strip _-prefixed read metadata before writes');
});

await test('GET /v1/libs/aimeat-editor.js — serves CM6 editor with fallback', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-editor.js`);
    assert(res.ok, `editor lib failed: ${res.status}`);
    const text = await res.text();
    // Componentized (SDK-libs migration): attaches via _core `attach('editor', …)` rather than a
    // literal `AIMEAT.editor =`, so assert on the stable editor-surface marker (split) instead.
    assert(text.includes('split'), 'should expose the editor API (split)');
    assert(text.includes('/lib/codemirror-md@1.min.js') && !/esm\.sh|cdn\.jsdelivr/.test(text), 'CodeMirror must come from the node (/lib/), not from a CDN');
    assert(text.includes('textarea'), 'should include the textarea fallback');
    assert(text.includes('toolbar'), 'should include the toolbar builder');
});

await test('GET /v1/libs/aimeat-commerce.js — serves checkout + money-formatting client', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-commerce.js`);
    assert(res.ok, `commerce lib failed: ${res.status}`);
    const text = await res.text();
    assert(text.includes('fmtMoney'), 'should expose the commerce API (fmtMoney)'); // componentized: attaches via _core attach()
    assert(text.includes('buyOffer'), 'should include the one-call purchase');
    assert(text.includes('/v1/commerce/checkout-sessions'), 'should call the checkout API');
    assert(text.includes('paymentRequired'), 'should surface the x402-style 402 accepts block');
    assert(text.includes('fmtMoney'), 'should include micro-unit money formatting');
    assert(text.includes('getAppTools'), 'should include the app-tool manifest read (TARGET-034 draft)');
    assert(res.headers.get('Content-Type')?.includes('javascript'), 'should be javascript');
});

await test('GET /v1/libs/aimeat-exchange.js — serves the market client (listings, contracts, earnings)', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-exchange.js`);
    assert(res.ok, `exchange lib failed: ${res.status}`);
    const text = await res.text();
    assert(res.headers.get('Content-Type')?.includes('javascript'), 'should be javascript');
    // Browsing + selling + contracts + earnings + demand — one endpoint per group, so a group that
    // silently stops being wired fails here rather than in an app.
    assert(text.includes('/v1/exchange/offerings'), 'should read the offerings surface');
    assert(text.includes('/v1/exchange/offerings/'), 'should reach one offering (detail/odps/consumers)');
    assert(text.includes('/odps.yaml'), 'should expose the ODPS YAML projection');
    assert(text.includes('/v1/exchange/reconcile'), 'should expose reconcile');
    assert(text.includes('/v1/exchange/entitlements'), 'should read the caller’s contracts');
    assert(text.includes('/v1/exchange/earnings'), 'should read the seller’s accrued earnings');
    assert(text.includes('/v1/exchange/needs'), 'should cover the demand side (needs + bids)');
    assert(text.includes('odpsCompleteness'), 'should ship the ODPS completeness meter');
    assert(text.includes('fmtUnit'), 'should ship the unit formatter');
    // Money formatting is aimeat-commerce's job — this library must DELEGATE, never restate it.
    assert(!/function fmtMoney|fmtMoney\s*\(micros/.test(text), 'must not re-implement fmtMoney (delegate to AIMEAT.commerce)');
    // esbuild emits 1000000 as 1e6, so the literal-only form of this guard could never fail.
    assert(!/\b(1000000|1e6)\b/.test(text), 'must not restate the money micro-unit constant (use AIMEAT.commerce.MONEY_UNIT)');
});

/** Strip comments, so prose does not decide a claim about the CODE. A mark inside a text ('image/*') starts no comment. */
function withoutComments(src: string): string {
    return src.replace(/(?<![\w'"`*])\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/**
 * Load a served IIFE library and return the `AIMEAT` surface it attached, so a test can CALL the
 * thing rather than grep its source. A text assertion cannot tell "formats money" from "mentions
 * money", and the bug this exists for produced a perfectly plausible-looking string.
 */
async function loadServedLib(name: string, extraGlobals: Record<string, unknown> = {}): Promise<any> {
    const res = await fetch(`${BASE}/v1/libs/${name}`);
    assert(res.ok, `${name} failed to serve: ${res.status}`);
    const src = await res.text();
    // Just enough DOM for a library to finish loading. Anything that actually needs a browser is
    // out of scope here; this exists to reach the PURE functions, which is where the unit bugs are.
    const stubEl = () => ({
        style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        setAttribute() {}, getAttribute: () => null, removeAttribute() {}, appendChild() {},
        addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    });
    const doc: any = {
        documentElement: stubEl(), head: stubEl(), body: stubEl(),
        createElement: stubEl, createTextNode: stubEl,
        querySelector: () => null, querySelectorAll: () => [],
        addEventListener() {}, removeEventListener() {},
    };
    const win: any = {
        AIMEAT: {}, location: { origin: BASE, href: BASE + '/' }, document: doc,
        navigator: { language: 'en' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        addEventListener() {}, removeEventListener() {}, fetch: () => Promise.reject(new Error('no network in this harness')),
        setTimeout, clearTimeout, console,
        ...extraGlobals,
    };
    win.window = win;
    win.globalThis = win;
    win.self = win;
    const vm = await import('node:vm');
    const ctx = vm.createContext(win);
    vm.runInContext(src, ctx);
    return win.AIMEAT;
}

await test('served social.subscribe, data.set and work.request send the right method, path and body', async () => {
    // Executed through a stubbed session, not grepped: a wrong path or payload in the wrapper fails here (audit M114).
    const calls: { path: string; method?: string; body: any }[] = [];
    const auth = { getSession: () => ({ fetch: async (path: string, opts: any = {}) => {
        calls.push({ path, method: opts.method, body: opts.body ? JSON.parse(opts.body) : undefined });
        return { ok: true, data: {} };
    } }) };
    const load = async (name: string) => { const A = await loadServedLib(name); A.auth = auth; return A; };
    await (await load('aimeat-social.js')).social.subscribe('b1');
    await (await load('aimeat-data.js')).data.set('k1', { v: 1 });
    await (await load('aimeat-work.js')).work.request('act1', 'bot#p@n', { q: 1 });
    const [sub, set, work] = calls;
    assert(sub?.method === 'POST' && sub.path === '/v1/boards/b1/subscribe', `subscribe: ${JSON.stringify(sub)}`);
    assert(set?.method === 'POST' && set.path === '/v1/memory' && set.body.key === 'k1' && set.body.value.v === 1, `data.set: ${JSON.stringify(set)}`);
    assert(work?.method === 'POST' && work.path === '/v1/work/request' && work.body.action_id === 'act1'
        && work.body.provider_gaii === 'bot#p@n' && work.body.input.q === 1, `work.request: ${JSON.stringify(work)}`);
});

await test('aimeat-exchange fmtUnit — money is money, morsels are morsels, and a bad unit THROWS', async () => {
    // aimeat-commerce owns money formatting; this library must delegate to it. The stub is that
    // contract, so a change that stopped delegating would fail here too.
    let delegated: any = null;
    const AIMEAT = await loadServedLib('aimeat-exchange.js');
    AIMEAT.commerce = {
        MONEY_UNIT: 1000000,
        fmtMoney: (micros: number, currency?: string) => {
            delegated = { micros, currency };
            return `${(micros / 1000000).toFixed(2)} ${currency ?? ''}`.trim();
        },
    };
    const { fmtUnit, fmtMorsels } = AIMEAT.exchange;

    // The two units, each in its own shape.
    assert(fmtUnit(1500000, 'money', 'EUR') === '1.50 EUR', `money: got "${fmtUnit(1500000, 'money', 'EUR')}"`);
    assert(delegated?.micros === 1500000 && delegated?.currency === 'EUR', 'money must delegate to AIMEAT.commerce.fmtMoney');
    // A morsel amount where a price stands reads as pacing (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
    assert(fmtUnit(10, 'morsels') === 'pacing 10 morsels', `morsels: got "${fmtUnit(10, 'morsels')}"`);
    assert(fmtUnit(1, 'morsels') === 'pacing 1 morsel', `singular morsel: got "${fmtUnit(1, 'morsels')}"`);
    assert(fmtMorsels(3) === '3 morsels', 'fmtMorsels stays plain integers');

    // The documented shorthand: omit the unit and pass a currency.
    assert(fmtUnit(1500000, undefined, 'EUR') === '1.50 EUR', 'omitted unit + currency must format as money');
    // Nothing at all still means morsels, which is the meter and the sensible default.
    assert(fmtUnit(7) === 'pacing 7 morsels', 'no unit and no currency is morsels, shown as pacing');

    // ── The regression this test exists for ──────────────────────────────────────────────────
    // `fmtUnit(17793800, 'EUR')` put the CURRENCY in the UNIT slot. The old implementation
    // evaluated isMoney as false and rendered 17.79 EUR as "17793800 morsels": right explanation,
    // wrong unit, wrong number by a factor of a million. Silently degrading to the other unit is
    // not a fallback, it is a wrong figure with a confident face on it (R-S8).
    let threw = false;
    let message = '';
    try { fmtUnit(17793800, 'EUR'); } catch (e: any) { threw = true; message = e.message; }
    assert(threw, 'fmtUnit(amount, "EUR") must THROW: a currency in the unit slot silently became morsels');
    assert(/EUR/.test(message) && /unit/i.test(message),
        `the error must name the offending unit and say what a unit is, got "${message}"`);
    assert(/money/.test(message), `the error must say how to spell it correctly, got "${message}"`);

    // Any other unknown unit, same treatment.
    let threw2 = false;
    try { fmtUnit(5, 'bananas'); } catch { threw2 = true; }
    assert(threw2, 'an unrecognised unit must throw rather than fall through to morsels');
});

await test('GET /v1/libs/aimeat-assets.js — serves the asset manager with every part', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-assets.js`);
    assert(res.ok, `assets lib failed: ${res.status}`);
    const text = await res.text();
    assert(res.headers.get('Content-Type')?.includes('javascript'), 'should be javascript');
    for (const part of ['manifest', 'library', 'upload', 'packAtlas', 'sound', 'preview']) {
        assert(text.includes(part), `should export ${part}`);
    }
    // The memory shape: ONE manifest per app, self-describing.
    assert(text.includes('aimeat.assets.manifest/v1'), 'the manifest must carry its spec');
    assert(!/cdn\.jsdelivr|cdnjs\.cloudflare|unpkg\.com/.test(text), 'must not name a CDN');
});

await test('GET /v1/libs/aimeat-assets.js — the version an app prints moves with the library', async () => {
    const [js, css] = await Promise.all([
        fetch(`${BASE}/v1/libs/aimeat-assets.js`).then((r) => r.text()),
        fetch(`${BASE}/lib/aimeat-assets.css`).then((r) => r.text()),
    ]);
    // Three parts on purpose: the atlas packer writes TexturePacker's format field, version: '1.0',
    // and that string sits earlier in the bundle than the library's own.
    const shipped = js.match(/version:\s*["'](\d+\.\d+\.\d+)["']/)?.[1];
    const newest = css.match(/@version-history\s*\n\s*\*\s*v([\d.]+)/)?.[1];
    assert(shipped && newest && shipped === newest,
        `AIMEAT.assets.version (${shipped}) must match the newest stylesheet version (${newest})`);
});

await test('GET /v1/libs/aimeat-phaser.js — serves the Phaser 4 base with every part', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-phaser.js`);
    assert(res.ok, `phaser lib failed: ${res.status}`);
    const text = await res.text();
    assert(res.headers.get('Content-Type')?.includes('javascript'), 'should be javascript');
    for (const part of [
        'ensurePhaser', 'theme', 'game', 'pack', 'preloadPack', 'textures', 'audio',
        'saves', 'controls', 'hud', 'toast', 'menuItems', 'titleScene', 'pauseMenu', 'transition',
        'platformer', 'parseMap', 'settingsPanel',
        'juice', 'net', 'mobile', 'fromLibrary', 'levelEditor',
        // Wave two (wish-phaser-fx-sprites-parallax-worldmap)
        'fx', 'parallax', 'dayNight', 'spriteSheet', 'animations', 'actor', 'spriteFromLibrary',
        'worldMap', 'worldMapScene', 'tileWorld', 'minimap', 'status', 'achievements', 'trophyRoom',
        'dialogue', 'cutscene', 'chiptune', 'fxDesigner', 'parallaxDesigner', 'boss', 'brain',
        'behaviours', 'pathfind', 'safeTop',
    ]) {
        assert(text.includes(part), `should export ${part}`);
    }
    // Phaser comes from THIS node, never a CDN: the one script the library loads is the vendored
    // build, and the app CSP would refuse a CDN anyway.
    assert(text.includes('/lib/phaser@4.min.js'), 'must load the vendored Phaser 4 build');
    assert(!/cdn\.jsdelivr|cdnjs\.cloudflare|unpkg\.com/.test(text), 'must not name a CDN');
    // The memory shape rule: ONE key per player, never one per score.
    assert(text.includes('.save'), 'saves must write one key per player');
});

await test('GET /v1/libs/aimeat-phaser.js — the version an app prints moves with the library', async () => {
    const [js, css] = await Promise.all([
        fetch(`${BASE}/v1/libs/aimeat-phaser.js`).then((r) => r.text()),
        fetch(`${BASE}/lib/aimeat-phaser.css`).then((r) => r.text()),
    ]);
    const shipped = js.match(/version:\s*["']([\d.]+)["']/)?.[1];
    const newest = css.match(/@version-history\s*\n\s*\*\s*v([\d.]+)/)?.[1];
    assert(shipped, 'the library must expose a version');
    assert(newest, 'the stylesheet must carry a version history');
    assert(shipped === newest,
        `AIMEAT.phaser.version (${shipped}) must match the newest stylesheet version (${newest})`);
});

await test('GET /v1/libs/aimeat-game.js — serves the gamification kit with every component', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-game.js`);
    assert(res.ok, `game lib failed: ${res.status}`);
    const text = await res.text();
    assert(res.headers.get('Content-Type')?.includes('javascript'), 'should be javascript');
    // One assertion per component: a component that silently stops being exported fails here
    // rather than as a missing screen in somebody's app.
    for (const part of [
        'menu', 'screen', 'modal', 'toast', 'confirm',
        'rail', 'meter', 'scoreBreakdown', 'badge', 'comingSoon', 'counter', 'streak',
        'leaderboard', 'statGrid', 'dataTable', 'card',
        'money', 'morsels', 'injectStyle', 'guardButtons', 'whileBusy',
    ]) {
        assert(text.includes(part), `should export ${part}`);
    }
    // The state machine an app depends on: a locked entry is readable and still reports its pick.
    assert(text.includes('lockReason'), 'a locked entry must be able to say why it is locked');
    assert(text.includes('ag-menu__item--locked'), 'a locked entry must be styled as locked, not disabled');
    // Money is integer micro-units, morsels are integers, and the meat emoji is never a unit.
    // esbuild normalises 1000000 to 1e6, so accept either spelling of the same constant.
    assert(/MONEY_UNIT\s*=\s*(1000000|1e6)\b/.test(text), 'money must use the 6-decimal micro-unit constant');
    assert(!text.includes('🥩'), 'morsels are plain integers — never the meat emoji');
});

await test('GET /v1/libs/aimeat-game.js — the version an app prints moves with the library', async () => {
    const [js, css] = await Promise.all([
        fetch(`${BASE}/v1/libs/aimeat-game.js`).then((r) => r.text()),
        fetch(`${BASE}/lib/aimeat-game.css`).then((r) => r.text()),
    ]);
    // EXCHANGE LAB puts AIMEAT.game.version on screen. It sat at 1.0.0 through three shipped
    // changes, which is worse than showing nothing — so the constant is pinned to the artefact
    // that actually carries a changelog, and this fails the moment the two drift.
    const shipped = js.match(/version:\s*["']([\d.]+)["']/)?.[1];
    const newest = css.match(/@version-history\s*\n\s*\*\s*v([\d.]+)/)?.[1];
    assert(shipped, 'the library must expose a version');
    assert(newest, 'the stylesheet must carry a version history');
    assert(shipped === newest,
        `AIMEAT.game.version (${shipped}) must match the newest stylesheet version (${newest})`);
});

await test('GET /v1/libs/aimeat-game.js — makes no network calls and hardcodes no colour', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-game.js`);
    const code = withoutComments(await res.text());
    // THE BOUNDARY. This library renders; the host supplies the data. A component that fetches has
    // the wrong boundary, and the whole "requires: []" registration is a lie the moment it does.
    assert(!/\bfetch\s*\(/.test(code), 'must not call fetch — the host supplies the data');
    assert(!/XMLHttpRequest|EventSource|WebSocket/.test(code), 'must not open any other transport either');
    assert(!code.includes('/v1/'), 'must not reference a node API path');
    // THE THEMING CONTRACT. Every colour is a CSS variable; a hex in the JS cannot be re-skinned.
    assert(!/#[0-9a-fA-F]{6}\b/.test(code), 'must not hardcode a colour in JavaScript');
    assert(!/rgba?\s*\(\s*\d/.test(code), 'must not hardcode a colour in JavaScript');
});

await test('GET /v1/libs/aimeat-game.js — ships English and Finnish for its own words', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-game.js`);
    const text = await res.text();
    // The kit's own strings, in both languages. Finnish written as Finnish, ä/ö intact.
    for (const word of ['Coming soon', 'Tulossa', 'Locked', 'Lukossa', 'morsels', 'murusta', 'Myöhemmin']) {
        assert(text.includes(word), `should ship the string "${word}"`);
    }
    // It follows the platform language control instead of inventing a second one.
    assert(text.includes('aimeat-lang'), 'should read the platform language key');
    assert(text.includes('aimeat-lang-change'), 'should react to the platform language event');
});

await test('GET /lib/aimeat-game.css — serves the theming contract, light and dark', async () => {
    const res = await fetch(`${BASE}/lib/aimeat-game.css`);
    assert(res.ok, `game stylesheet failed: ${res.status}`);
    const text = await res.text();
    const css = withoutComments(text);
    // The contract itself. A skin sets these and nothing else, so a token that disappears silently
    // breaks every skin an author has already written.
    for (const token of [
        '--ag-bg', '--ag-scene', '--ag-surface', '--ag-surface-image', '--ag-ink', '--ag-ink-dim',
        '--ag-line', '--ag-accent', '--ag-accent-2', '--ag-accent-ink', '--ag-accent-text',
        '--ag-ok', '--ag-warn', '--ag-err', '--ag-info', '--ag-locked', '--ag-focus',
        '--ag-radius', '--ag-radius-pill', '--ag-radius-round', '--ag-shadow', '--ag-glow', '--ag-tilt',
        '--ag-font', '--ag-font-display', '--ag-font-ui', '--ag-font-mono',
        '--ag-display-shadow', '--ag-label-caps', '--ag-touch', '--ag-menu-col', '--ag-menu-max',
        '--ag-screen-max', '--ag-actions-align', '--ag-select-w', '--ag-motion', '--ag-juice',
    ]) {
        assert(css.includes(token), `the theming contract must declare ${token}`);
    }
    // Light is the default and dark is a re-declaration of the same names.
    assert(css.includes(':root[data-theme=\'dark\']'), 'dark mode must re-declare the same tokens');
    // The parts the entry imports must actually be reachable, or the kit renders unstyled — and
    // the rules that matter live in THEM, not in the entry, so assert against what they serve.
    let parts = '';
    for (const part of ['shell.css', 'progress.css', 'board.css']) {
        assert(css.includes(part), `should import ${part}`);
        const partRes = await fetch(`${BASE}/lib/aimeat-game/${part}`);
        assert(partRes.ok, `/lib/aimeat-game/${part} failed: ${partRes.status}`);
        parts += withoutComments(await partRes.text());
    }
    // The rail's connectors are ::before/::after on the STEP, and ::after paints after the step's
    // children — so without an explicit lift the line is drawn straight across the step number.
    assert(/\.ag-rail__dot\s*\{[^}]*z-index:\s*1/.test(parts),
        'the rail node must paint above its connectors (z-index on .ag-rail__dot)');
    // A menu entry must contain its own text: each row sizes to its entry instead of stretching it.
    assert(parts.includes('grid-auto-rows: min-content'),
        'menu rows must size to their own entry, or a two-line label spills over its border');
    // A dark-theme-only wash breaks every light skin, in the entry and in the parts alike.
    assert(!/rgba\(\s*255\s*,\s*255\s*,\s*255/.test(css + parts), 'must not use rgba(255,255,255,…)');
});

await test('GET /v1/libs — catalogue lists markdown, organism, editor, commerce, exchange and game', async () => {
    const res = await fetch(`${BASE}/v1/libs`);
    assert(res.ok, `libs catalogue failed: ${res.status}`);
    const data = await res.json() as any;
    const names = (data.libraries ?? []).map((l: any) => l.name);
    for (const expected of ['aimeat-markdown', 'aimeat-organism', 'aimeat-editor', 'aimeat-commerce', 'aimeat-exchange', 'aimeat-game']) {
        assert(names.includes(expected), `catalogue should list ${expected} (got: ${names.join(', ')})`);
    }
    const commerce = (data.libraries ?? []).find((l: any) => l.name === 'aimeat-commerce');
    assert(commerce?.requires === 'aimeat-auth', 'aimeat-commerce must declare requires: aimeat-auth');
    const game = (data.libraries ?? []).find((l: any) => l.name === 'aimeat-game');
    // It depends on nothing, and saying otherwise would make an app load libraries it never uses.
    assert(!game?.requires, `aimeat-game must declare no dependencies, got "${game?.requires}"`);
    assert(game?.include?.includes('/lib/aimeat-game.css'),
        'aimeat-game must include its stylesheet — the JS alone renders unstyled');
    const exchange = (data.libraries ?? []).find((l: any) => l.name === 'aimeat-exchange');
    // Registered wrong = invisible to every AI-facing surface, which is the failure this catches.
    assert(exchange?.requires?.includes('aimeat-auth') && exchange?.requires?.includes('aimeat-commerce'),
        `aimeat-exchange must declare both dependencies, got "${exchange?.requires}"`);
});

await test('GET /v1/libs/aimeat-atelier.js — serves the Atelier kit with every component', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-atelier.js`);
    assert(res.ok, `atelier lib failed: ${res.status}`);
    const text = await res.text();
    assert(res.headers.get('Content-Type')?.includes('javascript'), 'should be javascript');
    // One assertion per component: a component that silently stops being exported fails here
    // rather than as a missing screen in somebody's app.
    for (const part of [
        'app', 'section', 'tabs', 'bottomNav',
        'sideNav', 'statusBand', 'checkGrid', 'choiceCards', 'settingsGroup', 'progressFigure', 'callout',
        'promptPanel', 'queueRow',
        'hero', 'statRow', 'figure', 'emptyState', 'skeleton',
        'list', 'listDetail', 'cardGrid', 'mediaCard', 'timeline', 'chart', 'matrix', 'graph', 'waveform', 'scene3d',
        'health', 'queue', 'gauge', 'atlas', 'konsole',
        'kanban', 'plan', 'schedule', 'steps', 'rating',
        'reveal', 'drawer', 'dialog', 'confirm', 'prompt', 'sheet',
        'form', 'table', 'searchBar',
        'mosaic', 'appRef',
        'injectStyle', 'guardButtons', 'whileBusy', 'enter', 'kinetic', 'countUp', 'attention',
        'flapify', 'ransom', 'vu', 'typeout', 'dealIn',
        'spotlight', 'tilt', 'sheen', 'odometer', 'thumb', 'deal',
        'ring', 'crew', 'poll', 'keys', 'dropzone', 'toast', 'palette', 'compare', 'tour',
        'springFrames', 'spring', 'stagger', 'inView', 'scrollLink', 'drag', 'flipFrom',
        'carousel', 'lightbox', 'calendar', 'priceTable', 'thread', 'checkout',
        'sortable', 'cart', 'notices', 'facets',
        'director', 'storyRail', 'textReveal', 'drawPath', 'gridWave', 'sequence', 'orbit',
        'screenTransition', 'panelTransition', 'curtain',
        'morph', 'draggable', 'burst', 'scrub', 'layoutMove', 'swipeStack', 'micro',
        'parallax', 'readingRail', 'intro', 'setMotion',
        'ambient', 'ambientStage', 'weather', 'attract', 'setWeather', 'weatherLevel',
        'fx', 'fxPlay',
    ]) {
        assert(text.includes(part), `should export ${part}`);
    }
    // The effects' SVG graphs live in one hidden defs element and say sRGB out loud: the SVG
    // default is linearRGB, and the matrix that proved the colour effects models sRGB.
    assert(text.includes('ak-fx-defs'), 'the effects must keep their filters in one ak-fx-defs element');
    assert(text.includes('color-interpolation-filters'), 'every effect filter must declare its colour space');
    // The imagery rule is enforced at the component boundary, not just at publish time.
    assert(text.includes('data: URIs are refused'),
        'a hero image data: URI must be refused with words, not painted');
    // The look is one attribute the preset blocks key on.
    assert(text.includes('data-ak-look'), 'the look must be selected via data-ak-look');
    // The ambient layer is one attribute the sheet and the bench key on.
    assert(text.includes('data-ak-ambient'), 'the ambient layer must carry data-ak-ambient');
});

await test('GET /v1/libs/aimeat-atelier.js — the version an app prints moves with the library', async () => {
    const [js, css] = await Promise.all([
        fetch(`${BASE}/v1/libs/aimeat-atelier.js`).then((r) => r.text()),
        fetch(`${BASE}/lib/aimeat-atelier.css`).then((r) => r.text()),
    ]);
    // Same pin as aimeat-game: the constant follows the artefact that carries a changelog, and
    // this fails the moment the two drift.
    const shipped = js.match(/version:\s*["']([\d.]+)["']/)?.[1];
    const newest = css.match(/@version-history\s*\n\s*\*\s*v([\d.]+)/)?.[1];
    assert(shipped, 'the library must expose a version');
    assert(newest, 'the stylesheet must carry a version history');
    assert(shipped === newest,
        `AIMEAT.atelier.version (${shipped}) must match the newest stylesheet version (${newest})`);
});

await test('GET /v1/libs/aimeat-atelier.js — one named network call, and no hardcoded colour', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-atelier.js`);
    const code = withoutComments(await res.text());
    // THE BOUNDARY, narrowed on 2026-08-27 (TARGET-074 phase 2) from "no fetch at all",
    // widened on 2026-08-29 and again on 2026-08-30 (the commercial side): the kit makes
    // exactly FOUR matched calls, all to this node — the mosaic's sessionless GET of the app's
    // OWN public layout record (as public as the app itself), the atlas component's lazy GET
    // of the node's own static geometry file (/lib/aimeat-atlas@1.json — vendored Natural
    // Earth shapes, no external host), the commercial module's sessionless GET of the app's
    // OWN public legal surface (pre-contract information, served without the access code), and
    // the marks switches' relay through the SESSION the shell handed the app (session.fetch —
    // the credential lives in the auth library, never here). A FIFTH since 2026-10-02 (0.64.0,
    // the card verbs): `submit` posts a card's fields to the address the card names, with no
    // session and no cookie (credentials: 'omit'), as a public form would. Everything else still
    // renders what the host supplies, so the assertion stays "exactly these", never "some calls
    // are fine now". Since 2026-10-03 (0.65.1, the font manager) the kit also LINKS one
    // stylesheet, not a fetch: /v1/themes/fonts.css of the app's own origin, and only when the
    // look names a face the operator added (atelier/added-faces.js). It is the one other node
    // path the bundle may name. Since 2026-10-19 (f1296fe43) the layout read goes through
    // _core/public-fetch.js, which is two calls of the same read: the plain one, and, only when a
    // signed-in-only node answers SIGN_IN_REQUIRED, the same read with the session the auth library
    // holds. So six matched calls, and the second layout call is bound to that refusal.
    const fetches = code.match(/\bfetch\s*\(/g) || [];
    assert(fetches.length === 6,
        `exactly six matched calls — layout and its signed-in retry, atlas geometry, legal surface, session relay, card submit — found ${fetches.length}`);
    assert(code.includes('SIGN_IN_REQUIRED'), 'the layout read retries with the session only on SIGN_IN_REQUIRED');
    assert(/credentials:\s*["']omit["']/.test(code), 'the card submit sends no session and no cookie');
    assert(code.includes('/lib/aimeat-atlas@1.json'), 'one call targets the vendored atlas geometry');
    assert(code.includes('/legal'), 'one call targets the app\'s own public legal surface');
    assert((code.match(/\bsession\d*\.fetch\s*\(/g) || []).length === 1,
        'exactly one call is the session relay (session2 when the bundler renamed it), and the kit itself holds no credential');
    assert(!/XMLHttpRequest|EventSource|WebSocket/.test(code), 'must not open any other transport');
    // Every API-path reference is the layout read, and once each the added faces' sheet and the calendar library.
    const paths = code.match(/\/v1\/[a-z-]+/g) || [];
    assert(paths.length > 0 && paths.every((p) => p === '/v1/apps' || p === '/v1/themes' || p === '/v1/libs'),
        `the only node API paths are the layout read under /v1/apps, the added faces' sheet and the calendar library — found: ${[...new Set(paths)].join(', ')}`);
    const loaded = (code.match(/\/v1\/(?:libs|themes)[^"'`\s]*/g) || []).sort();
    assert(loaded.join(' ') === '/v1/libs/aimeat-calendar.js /v1/themes/fonts.css',
        `the kit loads the calendar library and the added faces' sheet, each named once — found: ${loaded.join(', ')}`);
    // `/ui` and whatever follows it in the same string: the read asks for the arrangement alone
    // now (`/ui?catalogue=none`), so the path stopped being a string of its own. What is asserted
    // is still the same thing — the one API call goes to the layout record.
    assert(/["']\/ui(\?[^"']*)?["']/.test(code), 'the one API call targets the /ui layout record');
    // THE THEMING CONTRACT. Every colour is a CSS variable; a hex in the JS cannot be re-skinned.
    assert(!/#[0-9a-fA-F]{6}\b/.test(code), 'must not hardcode a colour in JavaScript');
    assert(!/rgba?\s*\(\s*\d/.test(code), 'must not hardcode a colour in JavaScript');
});

await test('GET /v1/libs/aimeat-atelier.js — ships EN, FI and ES for its own words', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-atelier.js`);
    const text = await res.text();
    // The kit's own strings, in all three languages. Finnish written as Finnish, ä/ö intact.
    for (const word of ['Loading', 'Ladataan', 'Cargando', 'Yritä uudelleen',
        'Täällä ei ole vielä mitään', 'Aquí todavía no hay nada']) {
        assert(text.includes(word), `should ship the string "${word}"`);
    }
    // It follows the platform language control instead of inventing a second one.
    assert(text.includes('aimeat-lang'), 'should read the platform language key');
    assert(text.includes('aimeat-lang-change'), 'should react to the platform language event');
});

await test('GET /lib/aimeat-atelier.css — serves the theming contract, light, dark and flat', async () => {
    const res = await fetch(`${BASE}/lib/aimeat-atelier.css`);
    assert(res.ok, `atelier stylesheet failed: ${res.status}`);
    const text = await res.text();
    const css = withoutComments(text);
    // The contract itself. A look sets these and nothing else, so a token that disappears
    // silently breaks every look an author has already written.
    for (const token of [
        '--ak-bg', '--ak-surface', '--ak-surface-2', '--ak-surface-image', '--ak-ink', '--ak-ink-dim',
        '--ak-line', '--ak-line-w', '--ak-accent', '--ak-accent-2', '--ak-accent-ink', '--ak-accent-text',
        '--ak-ok', '--ak-warn', '--ak-err', '--ak-focus', '--ak-grad', '--ak-scrim', '--ak-hero-image',
        '--ak-radius', '--ak-radius-sm', '--ak-radius-pill', '--ak-elev-1', '--ak-elev-2',
        '--ak-font', '--ak-font-display', '--ak-font-mono',
        '--ak-text-hero', '--ak-text-title', '--ak-text-body', '--ak-text-fine', '--ak-weight-display',
        '--ak-display-shadow', '--ak-display-stroke', '--ak-tilt',
        '--ak-gap', '--ak-pad', '--ak-touch', '--ak-motion', '--ak-ease',
        '--ak-enter-distance', '--ak-enter-stagger', '--ak-chrome-bottom', '--ak-main-max', '--ak-hero-min',
        '--ak-ambient', '--ak-ambient-alpha', '--ak-ambient-speed',
    ]) {
        assert(css.includes(token), `the theming contract must declare ${token}`);
    }
    // Light is the default and dark is a re-declaration of the same names.
    assert(css.includes(':root[data-theme=\'dark\']'), 'dark mode must re-declare the same tokens');
    // The presets live in the GENERATED looks.css (the look factory, 2026-08-27): each a tagged
    // block check:atelier verifies arithmetically. Vivid is the base contract; a preset that
    // loses its tag falls out of the matrix, which is the failure this catches.
    const looksRes = await fetch(`${BASE}/lib/aimeat-atelier/looks.css`);
    assert(looksRes.ok, 'the generated looks.css must be served');
    const looksText = await looksRes.text();
    const looksCss = withoutComments(looksText);
    for (const preset of ['flat', 'calm-card', 'editorial', 'sticker', 'neon-dense', 'poster',
        'broadsheet', 'gallery', 'brutalist', 'terminal', 'aurora', 'carnival', 'billboard',
        'riso', 'stage', 'broadcast', 'lounge', 'dawn', 'workbench', 'kirjapaino', 'tdr', 'mappi', 'korostus', 'komento', 'vuosikertomus', 'konserni', 'clean']) {
        assert(looksCss.includes(`[data-ak-look='${preset}']`), `the ${preset} preset block must exist`);
        assert(looksText.includes(`@preset-block ${preset}`), `the ${preset} preset must carry its @preset-block tag`);
    }
    assert(text.includes('@preset-block vivid'), 'the base contract must carry the vivid @preset-block tag');
    // The parts the entry imports must actually be reachable, or the kit renders unstyled.
    let parts = '';
    for (const part of ['shell.css', 'content.css', 'data.css', 'scenics.css', 'patterns.css', 'ambient.css', 'effects.css', 'workbench.css']) {
        assert(css.includes(part), `should import ${part}`);
        const partRes = await fetch(`${BASE}/lib/aimeat-atelier/${part}`);
        assert(partRes.ok, `/lib/aimeat-atelier/${part} failed: ${partRes.status}`);
        parts += withoutComments(await partRes.text());
    }
    // The node's injected bottom controls: both the scroller and the fixed bar reserve the strip.
    assert(/padding-bottom:\s*calc\(var\(--ak-chrome-bottom\)/.test(parts),
        'the main region must reserve the bottom chrome strip');
    assert(/bottom:\s*var\(--ak-chrome-bottom\)/.test(parts),
        'the bottom navigation must sit above the chrome strip, never under it');
    // Motion is finite — with ONE named exception, decided 2026-08-27 on the developer's
    // direction: the hero's aurora drift (a compositor background tween that mutates no DOM,
    // so the idle-mutation measurement still reads zero, and reduced-motion collapses it).
    // The claim narrows, it does not vanish: exactly one infinite animation, and it is the drift.
    // Widened to TWO on 2026-09-05 (wish-atelier-ambient-visuals): the ambient layer is the one
    // declared exception to "nothing loops idle", and its CSS preset (the aurora drift on
    // ambient.css) is a compositor transform tween that pauses under the layer's own gates and
    // the kit's less-motion switch. The claim stays exact and named: two, and these two.
    const infinites = (css + parts).match(/animation[^;]*infinite/g) || [];
    assert(infinites.length === 2
        && infinites.some((a) => /ak-hero-drift/.test(a)) && infinites.some((a) => /ak-ambient-drift/.test(a)),
        `exactly two infinite animations (the hero drift, the ambient drift) — found ${infinites.length}: ${infinites.join(' | ')}`);
    // A dark-theme-only wash breaks every light look, in the entry and in the parts alike.
    assert(!/rgba\(\s*255\s*,\s*255\s*,\s*255/.test(css + parts), 'must not use rgba(255,255,255,…)');
});

await test('GET /lib/aimeat-boot.js — the first-paint restore is synchronous-safe and self-contained', async () => {
    const res = await fetch(`${BASE}/lib/aimeat-boot.js`);
    assert(res.ok, `boot script failed: ${res.status}`);
    const text = await res.text();
    const code = withoutComments(text);
    // It restores BOTH axes before first paint and follows other tabs afterwards.
    for (const marker of ['data-theme', 'data-palette', 'aimeat-theme', 'aimeat-palette',
        'prefers-color-scheme', "addEventListener('storage'"]) {
        assert(text.includes(marker), `boot must carry ${marker}`);
    }
    // Loaded synchronously in <head>: a module, an import or an await would defer it and flash.
    assert(!/\bimport\b/.test(code), 'must not import — it loads as a plain synchronous script');
    assert(!/\bawait\b/.test(code), 'must not await — the restore happens before first paint');
    // No gate lints public/lib JavaScript, so the no-network discipline is asserted here.
    assert(!/\bfetch\s*\(/.test(code) && !/XMLHttpRequest/.test(code), 'must not touch the network');
});

await test('GET /v1/libs — catalogue lists aimeat-atelier with no dependencies', async () => {
    const res = await fetch(`${BASE}/v1/libs`);
    assert(res.ok, `libs catalogue failed: ${res.status}`);
    const data = await res.json() as any;
    const names = (data.libraries ?? []).map((l: any) => l.name);
    assert(names.includes('aimeat-atelier'), `catalogue should list aimeat-atelier (got: ${names.join(', ')})`);
    const atelier = (data.libraries ?? []).find((l: any) => l.name === 'aimeat-atelier');
    // It depends on nothing, and saying otherwise would make an app load libraries it never uses.
    assert(!atelier?.requires, `aimeat-atelier must declare no dependencies, got "${atelier?.requires}"`);
    assert(atelier?.include?.includes('/lib/aimeat-atelier.css'),
        'aimeat-atelier must include its stylesheet — the JS alone renders unstyled');
});

await test('GET /v1/libs/aimeat-atelier-2.js — the second Atelier has its own library, stylesheet and catalogue row', async () => {
    const [two, one, css, cat] = await Promise.all([
        fetch(`${BASE}/v1/libs/aimeat-atelier-2.js`), fetch(`${BASE}/v1/libs/aimeat-atelier.js`), fetch(`${BASE}/lib/aimeat-atelier-2.css`), fetch(`${BASE}/v1/libs`)]);
    assert(two.ok && css.ok, `served: ${two.status} and ${css.status}`);
    const [src, first] = [await two.text(), await one.text()];
    for (const name of ['modelApp', 'projectsPage', 'aiPage', 'eventsOf', 'records']) assert(new RegExp(`function ${name}\\d*\\(`).test(src), `the second one has ${name}()`);
    // A published app that calls the first form of modelApp() from the first library goes on working.
    assert(/function modelApp\d*\(/.test(first) && !/function projectsPage\d*\(/.test(first), 'the first one keeps modelApp() for the apps that call it, and has none of what is new');
    const row = ((await cat.json() as any).libraries ?? []).find((l: any) => l.name === 'aimeat-atelier-2');
    assert(row?.include?.includes('/lib/aimeat-atelier-2.css') && row.requires?.includes('aimeat-data'), `the catalogue row: ${JSON.stringify(row)?.slice(0, 300)}`);
});

await test('GET /v1/libs/aimeat-living.js — serves the living document with every part', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-living.js`);
    assert(res.ok, `living lib failed: ${res.status}`);
    assert(res.headers.get('Content-Type')?.includes('javascript'), 'should be javascript');
    const text = await res.text();
    // The surface an app and an AI actually call.
    for (const part of ['mount', 'validate', 'describe', 'chain', 'types']) {
        assert(text.includes(part), `should export ${part}`);
    }
    // The seven node types, and the vocabulary generated from their own JSDoc — a type that
    // silently stops being registered fails here rather than as a document that will not mount.
    for (const type of ['value', 'formula', 'control', 'binding', 'text', 'machine', 'source']) {
        assert(text.includes(`"${type}"`) || text.includes(`'${type}'`), `should carry the node type ${type}`);
    }
    assert(text.includes('A named quantity'), 'the generated describe() vocabulary must ride in the bundle');
    // The two refusals that are the whole point: a circle, and units that will not add.
    assert(text.includes('stand in a circle'), 'a cycle must be refused in words');
    assert(text.includes('measure different things'), 'incompatible units must be refused in words');
});

await test('GET /v1/libs/aimeat-living.js — it computes here, and KaTeX comes from this node', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-living.js`);
    const code = withoutComments(await res.text());
    // No route of its own: the library reaches the node for exactly one file, the typesetter.
    assert(!/cdn\.|unpkg|jsdelivr|cdnjs/i.test(code), 'must not name a CDN');
    assert(code.includes('/lib/katex@0/katex.min.js'), 'KaTeX must be loaded from this node');
    assert(code.includes('/lib/katex@0/katex.min.css'),
        'the KaTeX stylesheet must be loaded too — the script alone renders unspaced glyphs');
    // The colours are the kit's contract, never written into the library.
    assert(!/#[0-9a-fA-F]{6}\b/.test(code), 'must not carry a hardcoded colour');

    // And the typesetter it names is actually served, with the faces its stylesheet asks for.
    const [js, css] = await Promise.all([
        fetch(`${BASE}/lib/katex@0/katex.min.js`),
        fetch(`${BASE}/lib/katex@0/katex.min.css`),
    ]);
    assert(js.ok, `katex script failed: ${js.status}`);
    assert(css.ok, `katex stylesheet failed: ${css.status}`);
    const sheet = await css.text();
    assert(!/format\(["']?(woff|truetype)["']?\)/.test(sheet),
        'only the woff2 faces are carried — the other two formats were removed as 876 kB nobody requests');
    const face = sheet.match(/url\((fonts\/[^)]+\.woff2)\)/);
    assert(!!face, 'the stylesheet must name at least one woff2 face');
    const fontRes = await fetch(`${BASE}/lib/katex@0/${face![1]}`);
    assert(fontRes.ok, `the face the stylesheet names must be served: ${face![1]} → ${fontRes.status}`);
});

await test('GET /lib/aimeat-living.css — every value comes off the kit\'s own tokens', async () => {
    const res = await fetch(`${BASE}/lib/aimeat-living.css`);
    assert(res.ok, `living stylesheet failed: ${res.status}`);
    const css = await res.text();
    for (const part of ['ak-living__control', 'ak-living__formula', 'ak-living__text',
        'ak-living__machine', 'ak-living__chain']) {
        assert(css.includes(part), `the stylesheet must dress ${part}`);
    }
    // Its own tokens exist and each falls back to the kit token it descends from.
    assert(/--ak-living-gap:\s*var\(--ak-gap/.test(css), 'each --ak-living-* token must fall back to the kit\'s');
    assert(!/rgba\(\s*255\s*,\s*255\s*,\s*255/.test(css), 'must not use rgba(255,255,255,…)');
    // The switch reaches the stylesheet as well as the scripts.
    assert(css.includes('prefers-reduced-motion'), 'must carry the reduced-motion block');
    assert(css.includes("html[data-ak-motion='less']"), 'the kit\'s own Less-motion switch must reach it too');
    assert(css.includes("[data-ak-motion-defaults='off']"), 'the per-surface opt-out must reach it too');
    // Nothing loops: the chain's flash is one finite pulse.
    assert(!/animation[^;]*infinite/.test(css), 'nothing in a living document may animate forever');
});

await test('GET /v1/libs — catalogue lists aimeat-living, and it needs the kit', async () => {
    const res = await fetch(`${BASE}/v1/libs`);
    const data = await res.json() as any;
    const names = (data.libraries ?? []).map((l: any) => l.name);
    assert(names.includes('aimeat-living'), `catalogue should list aimeat-living (got: ${names.join(', ')})`);
    const living = (data.libraries ?? []).find((l: any) => l.name === 'aimeat-living');
    // It draws through the mosaic and the kit's components, so saying otherwise would ship an
    // app that mounts nothing and says so only in the console.
    assert(living?.requires?.includes('aimeat-atelier'),
        `aimeat-living must declare aimeat-atelier, got "${living?.requires}"`);
    assert(living?.include?.includes('/lib/aimeat-living.css'),
        'aimeat-living must include its stylesheet');
});

// ─── Results ───
finish();
