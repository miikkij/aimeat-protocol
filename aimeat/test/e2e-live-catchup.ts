/**
 * @file test/e2e-live-catchup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A page whose live stream was cut reloads only what changed while it was away. Each
 *   stream opens with `event: hello` carrying the journal's position (`at`); reopened with
 *   `since=<position>`, it sends one `event: catchup` frame with the domains that changed after it,
 *   through the same owner and scope tests a live frame passes: another owner's change is not in it.
 *   A position the node cannot answer for gives `domains: null`, which makes the page reload
 *   everything, as every reopen did before (performance work 2026-11, architecture item 6).
 * @version-history
 *   v1.1.0 — 2026-12-19 — A spend (a paced board post) comes back as the wallet domain for the
 *     spender and not for another owner.
 *   v1.0.1 — 2026-12-13 — Another owner's read of a private key answers as a missing key (404).
 *   v1.0.0 — 2026-11-10 — Initial.
 */
import { expectHiddenFromOther } from './helpers/harness.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ❌ ${name}: ${err.message}`);
  }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
  return { status: res.status, body };
}

const stamp = Date.now();
const A = { name: `lcowner${stamp}`, token: '' };
const B = { name: `lcother${stamp}`, token: '' };
const password = 'LiveCatchup123!';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * Open a stream for `token` (with `since` when given), read until `until` names a frame or `ms`
 * passes, and close it. Returns the frames as { event, data } with data parsed.
 */
async function openStream(token: string, since: string | null, until: (f: { event: string; data: any }) => boolean, ms = 4000) {
  const t = await json('/v1/events/ticket', { method: 'POST', headers: auth(token) });
  assert(t.status === 200, `ticket ${t.status}`);
  const ac = new AbortController();
  const res = await fetch(`${BASE}/v1/events?ticket=${encodeURIComponent(t.body.data.ticket)}${since ? `&since=${encodeURIComponent(since)}` : ''}`, { signal: ac.signal });
  assert(res.status === 200, `stream ${res.status}`);
  const frames: Array<{ event: string; data: any }> = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      let hit = false;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (!block.trim() || block.startsWith(':') || block.startsWith('retry:')) continue;
        const event = (block.match(/^event: (.*)$/m)?.[1] ?? 'message').trim();
        const raw = block.match(/^data: (.*)$/m)?.[1] ?? '';
        let data: any = raw;
        try { data = JSON.parse(raw); } catch { /* not JSON */ }
        const f = { event, data };
        frames.push(f);
        if (until(f)) hit = true;
      }
      if (hit) break;
    }
  } catch { /* aborted at the end of the window */ }
  clearTimeout(timer);
  ac.abort();
  return frames;
}

const helloAt = (frames: Array<{ event: string; data: any }>) => frames.find(f => f.event === 'hello')?.data?.at as string | undefined;
const catchupOf = (frames: Array<{ event: string; data: any }>) => frames.find(f => f.event === 'catchup')?.data;

console.log(`\n=== Live catch-up E2E ===\n`);
console.log(`Server: ${BASE}`);

await test('Two owners register and log in', async () => {
  for (const who of [A, B]) {
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: who.name, display_name: who.name, password }) });
    assert(reg.body.ok === true, `registration failed: ${JSON.stringify(reg.body.error)}`);
    const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: who.name, password }) });
    who.token = login.body.data?.token;
    assert(typeof who.token === 'string' && who.token.length > 0, 'missing token');
  }
});

let at = '';

await test('A stream opens with hello carrying the position, and without since it sends no catch-up', async () => {
  const frames = await openStream(A.token, null, f => f.event === 'hello', 3000);
  at = helloAt(frames) ?? '';
  assert(/^[^.]+\.\d+$/.test(at), `hello.at ${JSON.stringify(frames.map(f => f.event))} ${at}`);
  assert(!catchupOf(frames), 'no catch-up without since');
});

await test("Another owner's change while the stream is away is not in the catch-up", async () => {
  const w = await json('/v1/memory', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ key: `lc.other.${stamp}`, value: 1, visibility: 'private' }) });
  assert(w.status === 201, `B write ${w.status}`);
  await sleep(300);
  const frames = await openStream(A.token, at, f => f.event === 'catchup');
  const c = catchupOf(frames);
  assert(c && Array.isArray(c.domains) && !c.domains.includes('memory'), `catch-up after another owner's write: ${JSON.stringify(c)}`);
});

await test('The owner\'s own change while away comes back as its domain', async () => {
  const w = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `lc.mine.${stamp}`, value: 1, visibility: 'private' }) });
  assert(w.status === 201, `A write ${w.status}`);
  await sleep(300);
  const frames = await openStream(A.token, at, f => f.event === 'catchup');
  const c = catchupOf(frames);
  assert(c && Array.isArray(c.domains) && c.domains.includes('memory'), `catch-up after the owner's write: ${JSON.stringify(c)}`);
});

// Until 2026-12-19 a spend fired no event: the wallet domain was fired for an allowance and a mint,
// and an open balance view asked the node again on a timer to learn of anything else.
await test('A spend comes back as the wallet domain for the spender, and not for another owner', async () => {
  const positionOf = async (token: string) => helloAt(await openStream(token, null, f => f.event === 'hello', 3000)) ?? '';
  const balanceOf = async () => { const w = await json('/v1/wallet', { headers: auth(A.token) }); return Number(w.body.data?.available ?? w.body.data?.balance); };
  const board = await json('/v1/boards', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: `Catch-up board ${stamp}`, visibility: 'public' }) });
  assert(board.status === 201, `board ${board.status}: ${JSON.stringify(board.body.error)}`);
  const before = await balanceOf();
  const [atA, atB] = [await positionOf(A.token), await positionOf(B.token)];

  // A post on a public board is paced: it costs the author morsels.
  const post = await json(`/v1/boards/${board.body.data.id}/posts`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ title: 'A paced post', body: 'This post costs its author morsels.' }) });
  assert(post.status === 201, `post ${post.status}: ${JSON.stringify(post.body.error)}`);
  const after = await balanceOf();
  assert(after < before, `the post was a spend: ${before} → ${after}`);
  await sleep(300);

  const mine = catchupOf(await openStream(A.token, atA, f => f.event === 'catchup'));
  assert(mine && Array.isArray(mine.domains) && mine.domains.includes('wallet'), `the spender's catch-up names the wallet: ${JSON.stringify(mine)}`);
  const theirs = catchupOf(await openStream(B.token, atB, f => f.event === 'catchup'));
  assert(theirs && Array.isArray(theirs.domains) && !theirs.domains.includes('wallet'), `another owner hears nothing of it: ${JSON.stringify(theirs)}`);

  const del = await json(`/v1/boards/${board.body.data.id}`, { method: 'DELETE', headers: auth(A.token) });
  assert(del.status === 200, `board delete ${del.status}`);
  const left = await json('/v1/boards', { headers: auth(A.token) });
  assert(left.status === 200 && !(left.body.data.boards as any[]).some(b => b.id === board.body.data.id), 'the deleted board is still in the list');
  assert(await balanceOf() === after, 'the balance stays where the post left it');
});

await test('A position the node cannot answer for says reload everything (domains null)', async () => {
  for (const since of ['someotherboot.5', `${at.split('.')[0]}.999999999`, 'garbage']) {
    const frames = await openStream(A.token, since, f => f.event === 'catchup');
    const c = catchupOf(frames);
    assert(c && c.domains === null, `since=${since}: ${JSON.stringify(c)}`);
  }
});

await test("Another owner cannot read the owner's private key (404, as a missing key)", async () => {
  const r = await json(`/v1/memory/${encodeURIComponent(`${A.name}@${NODE_ID}`)}/${encodeURIComponent(`lc.mine.${stamp}`)}`, { headers: auth(B.token) });
  // 2026-12-13: was 403; a refused read is the 404 of a missing key (f-2026-11-26-public-memory-read-private-record-existence).
  expectHiddenFromOther(r, 'another owner read the private key');
});

await test('Clean up', async () => {
  const a = await json(`/v1/memory/${encodeURIComponent(`lc.mine.${stamp}`)}`, { method: 'DELETE', headers: auth(A.token) });
  const b = await json(`/v1/memory/${encodeURIComponent(`lc.other.${stamp}`)}`, { method: 'DELETE', headers: auth(B.token) });
  assert(a.status === 200 && b.status === 200, `deletes ${a.status} ${b.status}`);
});

console.log(`\n=== Live catch-up: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
