/**
 * @file test/e2e-connections-waiting.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A post held for the owner of a connected account, from the app that asks to the provider
 *   that receives it: the owner is told, reads the whole post and its file, and publishes or refuses it
 *   over REST; an agent of the owner with the right to manage connections does the same with the tool
 *   aimeat_connection_waiting; anybody else gets a refusal, and a read after it shows that the post still
 *   waits (security review, decisions of portions 53 and 54; Jouni, 2026-12-25).
 *
 *   It boots the node in process on its own port and its own database on the run's backend, the pattern of
 *   e2e-connections-guards. Every outside service answers inside this process, so nothing leaves the
 *   machine. The rules that need a race, a clock or a full allowance are unit tests
 *   (test/unit/connections-waiting-posts.test.ts).
 * @structure boot · helpers · phases 0-4
 * @usage cd aimeat && node --import tsx test/e2e-connections-waiting.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { assert, finish, test } from './helpers/harness.js';
import { BROWSER_START, callbackAddress, roundCookie } from './helpers/oauth-round.js';
import { ownNodeDb } from './helpers/own-node-db.js';

// A fixed own port, like the other in-process suites: the runner takes it under its port lock.
const PORT = parseInt(process.env.E2E_CONNECTION_WAITING_PORT ?? '28331', 10);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = mkdtempSync(join(tmpdir(), 'aimeat-connection-waiting-e2e-'));

Object.assign(process.env, {
  AIMEAT_PORT: String(PORT),
  AIMEAT_BASE_URL: BASE,
  AIMEAT_NODE_ID: 'aimeat-local-001-dev',
  AIMEAT_DEV_MODE: 'true',
  AIMEAT_TEST_MODE: 'true',
  AIMEAT_ANONYMOUS: 'false',
  AIMEAT_LOG_LEVEL: 'error',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'error',
  AIMEAT_ALLOW_PRIVATE_EGRESS: 'true',
  AIMEAT_CONNECTIONS_ENABLED: 'true',
  AIMEAT_CONNECT_X_CLIENT_ID: 'x-client-id',
  AIMEAT_CONNECT_X_CLIENT_SECRET: 'x-client-secret',
  AIMEAT_CONNECT_FAKE_BASE_URL: '',
  AIMEAT_CONNECT_REDIRECT_URI: `${BASE}/v1/connections/callback`,
  AIMEAT_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  AIMEAT_ADMIN_PASSWORD: process.env.AIMEAT_ADMIN_PASSWORD ?? randomBytes(12).toString('base64url'),
  AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '200',
  AIMEAT_LOGIN_RATE_LIMIT_MAX: '200',
  AIMEAT_RL_GLOBAL: '10000',
  AIMEAT_RL_AUTH: '1000',
  AIMEAT_RL_MEMORY: '1000',
});

const { createServer } = await import('../src/server.js');
const { loadConfig } = await import('../src/config.js');
const { installSocialUpstreams } = await import('./helpers/fake-social-upstreams.js');
const { makeAgent, openSession, callTool } = await import('./helpers/mcp-session.js');
const { appConsent, appGrantToken } = await import('./helpers/purpose-kit.js');

const { config } = loadConfig({});
Object.assign(config, (await ownNodeDb(String(PORT), { sqlitePath: join(TMP, 'waiting.db') })).config);
config.port = PORT;
const { app, storage } = await createServer(config);
await (storage as { ready?: Promise<unknown> }).ready;
const server = await new Promise<Server>((resolve) => { const s = app.listen(PORT, '127.0.0.1', () => resolve(s)); });
const { up, restore } = installSocialUpstreams();

interface Call { status: number; data: any }
async function api(path: string, opts: { method?: string; body?: unknown; bearer?: string } = {}): Promise<Call> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${BASE}${path}`, { method: opts.method ?? 'POST', headers, body: opts.body ? JSON.stringify(opts.body) : undefined, redirect: 'manual' });
  let data: any;
  try { data = await res.json(); } catch { data = null; /* a file or a plain-text answer */ }
  return { status: res.status, data };
}
const get = (path: string, bearer: string): Promise<Call> => api(path, { method: 'GET', bearer });

async function registerAndLogin(username: string): Promise<{ name: string; token: string }> {
  const password = 'W4itingPw!x';
  const reg = await api('/v1/ghii', { body: { username, display_name: username, password } });
  assert(reg.status === 201, `register ${username}: ${reg.status}`);
  const login = await api('/v1/ghii/login', { body: { username, password } });
  assert(login.status === 200, `login ${username}: ${login.status}`);
  return { name: username, token: login.data.data.token as string };
}

const stamp = Date.now();
let n = 0;
const cap = (what: string): string => `${what} ${stamp}-${++n}`;
const PICTURE = Buffer.from('89504e470d0a1a0a-the-picture');
let alice = { name: '', token: '' }, bob = { name: '', token: '' };
let channel = '', inApp = '';
const waitingOf = async (bearer: string): Promise<any[]> => {
  const r = await get('/v1/connections/waiting', bearer);
  assert(r.status === 200, `the list: ${r.status} ${JSON.stringify(r.data?.error)}`);
  return r.data.data.posts as any[];
};
/** Bob asks for a post on Alice's channel in her app. Gives back the attempt's id. */
async function ask(caption: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await api('/v1/connections/publish', { bearer: inApp, body: { app_id: 'app:campaign', action: 'publish-post', caption, ...extra } });
  assert(r.status === 200 && r.data.data.attempt.status === 'held', `publish: ${r.status} ${JSON.stringify(r.data?.error ?? r.data?.data)}`);
  return r.data.data.attempt.id as string;
}
const answer = (id: string, bearer: string, decision: string, fingerprint: string): Promise<Call> =>
  api(`/v1/connections/waiting/${id}`, { bearer, body: { decision, fingerprint } });
const statusOf = async (id: string): Promise<string> =>
  ((await get('/v1/connections/attempts', bob.token)).data.data.attempts as any[]).find((a) => a.id === id)?.status;
const noticesOf = async (bearer: string): Promise<string[]> =>
  ((await get('/v1/notifications', bearer)).data.data.notifications as any[]).map((x) => x.type as string).filter((t) => t.startsWith('connection_post'));

console.log('\n=== AIMEAT CONNECTIONS — a post that waits for the owner of the account ===\n');

try {
  console.log('Phase 0 — a shared channel, an app that may ask for posts on it, and its user');
  await test('Alice connects a channel and gives her app posts that wait for her', async () => {
    alice = await registerAndLogin(`walice${stamp}`);
    bob = await registerAndLogin(`wbob${stamp}`);
    const res = await fetch(`${BASE}/v1/connections/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}`, ...BROWSER_START },
      body: JSON.stringify({ provider: 'x', mode: 'shared', return_url: '/profile#access' }),
    });
    const start = await res.json() as any;
    assert(res.status === 200, `start: ${res.status} ${start?.error?.message}`);
    const cb = await fetch(callbackAddress(start.data.authorize_url, { state: start.data.state, code: 'code-x' }), { redirect: 'manual', headers: { Cookie: roundCookie(res) } });
    assert(cb.status === 302, `callback: ${cb.status}`);
    channel = (await get('/v1/connections', alice.token)).data.data.connections[0].id as string;
    const made = await api(`/v1/connections/${channel}/delegations`, { bearer: alice.token, body: { app_id: 'app:campaign', action: 'publish-post', moderation: 'hold' } });
    assert(made.status === 201, `delegation: ${made.status} ${made.data?.error?.message}`);
    await appGrantToken(alice, 'campaign.html', 'connections:use storage:write', '<!doctype html><html><head><title>a</title></head><body>a</body></html>', BASE);
    const consent = await appConsent(`${alice.name}/campaign.html`, bob.token, 'connections:use storage:write', BASE);
    assert(consent.status === 200 && consent.token, `Bob in the app: ${consent.status} ${JSON.stringify(consent.error)}`);
    inApp = consent.token;
  });

  console.log('\nPhase 1 — the owner reads it and publishes it');
  await test('the owner is told, reads the whole post, and it goes out as it was read', async () => {
    up.xTweets = [];
    const text = cap('A new season starts. Hyvää päivää!');
    const id = await ask(text);
    assert(JSON.stringify(up.xTweets) === '[]', 'it went out before the answer');
    assert((await noticesOf(alice.token)).join() === 'connection_post_waiting', `alice's notices: ${await noticesOf(alice.token)}`);
    const home = await get('/v1/home/waiting', alice.token);
    const row = (home.data.data.items as any[]).find((i) => i.kind === 'publish_request' && i.detail === 'connection-post');
    assert(row?.count === 1, `what waits for Alice: ${JSON.stringify(home.data.data.items)}`);
    const page = await get('/v1/access/overview', alice.token);
    assert(page.data.data.connections.waiting_posts === 1, `the Access page: ${JSON.stringify(page.data.data.connections.waiting_posts)}`);

    const [post, ...more] = await waitingOf(alice.token);
    assert(more.length === 0 && post.id === id && post.text === text && post.waits_for === 'owner' && post.can_be_sent === true, JSON.stringify(post));
    assert(post.asked_by.principal.startsWith(`${bob.name}@`) && post.app === `${alice.name}/campaign.html` && post.connection_id === channel && post.asked_at, JSON.stringify(post));
    const one = await get(`/v1/connections/waiting/${id}`, alice.token);
    assert(one.status === 200 && one.data.data.post.fingerprint === post.fingerprint, `${one.status} ${JSON.stringify(one.data)}`);

    const yes = await answer(id, alice.token, 'approve', post.fingerprint);
    assert(yes.status === 200 && yes.data.data.result === 'sent' && /^https:\/\/x\.com\//.test(yes.data.data.url), `${yes.status} ${JSON.stringify(yes.data?.error ?? yes.data?.data)}`);
    assert(up.xTweets.length === 1 && JSON.stringify(up.xTweets[0]).includes(text), `sent: ${JSON.stringify(up.xTweets)}`);
    assert(await statusOf(id) === 'done' && (await waitingOf(alice.token)).length === 0, `after: ${await statusOf(id)}`);
    assert((await noticesOf(bob.token)).join() === 'connection_post_sent', `bob's notices: ${await noticesOf(bob.token)}`);
    const twice = await answer(id, alice.token, 'approve', post.fingerprint);
    assert(twice.status === 409 && twice.data.error.code === 'ALREADY_ANSWERED' && up.xTweets.length === 1, `${twice.status} ${twice.data?.error?.code} ${up.xTweets.length} sent`);
  });

  await test('a file that changed after it was read is refused and shown again, then published', async () => {
    up.xTweets = [];
    const store = (bytes: Buffer): Promise<Call> => api('/v1/storage', { bearer: bob.token, body: { key: 'ad.png', visibility: 'private', mime_type: 'image/png', data: bytes.toString('base64') } });
    assert((await store(PICTURE)).status === 201, 'the picture was not stored');
    const id = await ask(cap('with a picture'), { storage_key: 'ad.png' });
    const read = (await waitingOf(alice.token))[0];
    assert(read.file.name === 'ad.png' && read.file.mime_type === 'image/png' && read.file_url === `/v1/connections/waiting/${id}/file`, JSON.stringify(read));
    const shown = async (): Promise<string> => {
      const r = await fetch(`${BASE}${read.file_url}`, { headers: { Authorization: `Bearer ${alice.token}` } });
      return `${r.status} ${Buffer.from(await r.arrayBuffer()).toString()}`;
    };
    assert(await shown() === `200 ${PICTURE.toString()}`, `the file: ${await shown()}`);
    const again = await store(Buffer.from('another picture'));
    assert(again.status === 201, `the second picture: ${again.status}`);
    const old = await answer(id, alice.token, 'approve', read.fingerprint);
    assert(old.status === 409 && old.data.error.code === 'POST_CHANGED', `${old.status} ${old.data?.error?.code}`);
    const now = old.data.error.details.post;
    assert(now.id === id && now.fingerprint !== read.fingerprint && await statusOf(id) === 'held' && up.xTweets.length === 0, `after the refusal: ${JSON.stringify(now)}`);
    assert(await shown() === '200 another picture', `the file now: ${await shown()}`);
    const no = await answer(id, alice.token, 'refuse', now.fingerprint);
    assert(no.status === 200 && no.data.data.result === 'refused' && await statusOf(id) === 'refused', `${no.status} ${await statusOf(id)}`);
    const gone = await get(`/v1/connections/waiting/${id}`, alice.token);
    assert(gone.status === 404 && (await noticesOf(bob.token)).includes('connection_post_refused'), `${gone.status} ${await noticesOf(bob.token)}`);
  });

  console.log('\nPhase 2 — an agent of the owner');
  await test('an agent that may manage connections reads and publishes it with the tool', async () => {
    up.xTweets = [];
    const text = cap('for the agent');
    const id = await ask(text), other = await ask(cap('for the agent too'));
    const agent = await makeAgent(BASE, alice, ['connections:use', 'connections:write']);
    const tool = await openSession(BASE, agent.token);
    const list = await callTool(tool, 'aimeat_connection_waiting', { limit: 1 });
    assert(!list.isError && list.data.posts.length === 1 && typeof list.data.next_cursor === 'string', `first page: ${list.text}`);
    const next = await callTool(tool, 'aimeat_connection_waiting', { limit: 1, cursor: list.data.next_cursor });
    // Two posts of one millisecond stand in the order of their ids, so the pages are compared as a set.
    const pages = [...list.data.posts, ...next.data.posts] as any[];
    assert(!next.isError && pages.map((p) => p.id).sort().join() === [id, other].sort().join(), `the pages: ${list.text} ${next.text}`);
    const one = await callTool(tool, 'aimeat_connection_waiting', { attempt_id: id });
    assert(!one.isError && one.data.post.text === text, `one: ${one.text}`);
    const half = await callTool(tool, 'aimeat_connection_waiting', { attempt_id: id, decision: 'approve' });
    // MCP says it in the tool's words, the CLI in those of the route it calls (VALIDATION_ERROR).
    assert(half.isError && /^(INVALID_INPUT|VALIDATION_ERROR)\b.*fingerprint/s.test(half.text) && await statusOf(id) === 'held', `without a fingerprint: ${half.text}`);
    const yes = await callTool(tool, 'aimeat_connection_waiting', { attempt_id: id, decision: 'approve', fingerprint: one.data.post.fingerprint });
    assert(!yes.isError && yes.data.result === 'sent' && up.xTweets.length === 1, `approve: ${yes.text}`);
    const no = await callTool(tool, 'aimeat_connection_waiting', { attempt_id: other, decision: 'refuse', fingerprint: pages.find((p) => p.id === other).fingerprint });
    assert(!no.isError && no.data.result === 'refused' && up.xTweets.length === 1, `refuse: ${no.text}`);
    assert(await statusOf(id) === 'done' && await statusOf(other) === 'refused', `${await statusOf(id)} ${await statusOf(other)}`);
  });
  await test('the agent that made a post does not answer it, and the person does', async () => {
    const agent = await makeAgent(BASE, alice, ['connections:use', 'connections:write']);
    const made = await api('/v1/connections/publish', { bearer: agent.token, body: { app_id: 'app:campaign', action: 'publish-post', caption: cap('by the agent') } });
    assert(made.status === 200 && made.data.data.attempt.status === 'held', `${made.status} ${JSON.stringify(made.data?.error ?? made.data?.data)}`);
    const [post] = await waitingOf(agent.token);
    const own = await answer(post.id, agent.token, 'approve', post.fingerprint);
    assert(own.status === 403 && own.data.error.code === 'OWN_POST', `${own.status} ${own.data?.error?.code}`);
    const tool = await openSession(BASE, agent.token);
    const viaTool = await callTool(tool, 'aimeat_connection_waiting', { attempt_id: post.id, decision: 'approve', fingerprint: post.fingerprint });
    assert(viaTool.isError && viaTool.text.includes('OWN_POST'), `tool: ${viaTool.text}`);
    assert((await waitingOf(alice.token)).map((p) => p.id).join() === post.id, 'the post does not wait any more');
    const yes = await answer(post.id, alice.token, 'approve', post.fingerprint);
    assert(yes.status === 200 && yes.data.data.result === 'sent', `${yes.status} ${JSON.stringify(yes.data?.error)}`);
  });

  console.log('\nPhase 3 — nobody else');
  await test('an agent without the right, the app, the maker and another owner answer nothing', async () => {
    up.xTweets = [];
    const id = await ask(cap('not for others'));
    const [post] = await waitingOf(alice.token);
    const weak = await makeAgent(BASE, alice, ['connections:use']);
    const read = await get('/v1/connections/waiting', weak.token);
    const said = await api(`/v1/connections/waiting/${id}`, { method: 'POST', bearer: weak.token, body: { decision: 'approve', fingerprint: post.fingerprint } });
    assert(read.status === 403 && read.data.error.code === 'SCOPE_DENIED', `list: ${read.status} ${read.data?.error?.code}`);
    assert(said.status === 403 && said.data.error.code === 'SCOPE_DENIED', `answer: ${said.status} ${said.data?.error?.code}`);
    const tool = await callTool(await openSession(BASE, weak.token), 'aimeat_connection_waiting', {});
    assert(tool.isError && !tool.text.includes(post.text), `tool: ${tool.text}`);
    const fromApp = await answer(id, inApp, 'approve', post.fingerprint);
    assert(fromApp.status === 403 && fromApp.data.error.code === 'SCOPE_DENIED', `the app: ${fromApp.status} ${fromApp.data?.error?.code}`);
    // Bob made it, and it is not on an account of his: to him no such post waits.
    assert((await waitingOf(bob.token)).length === 0, 'Bob sees it');
    for (const r of [await get(`/v1/connections/waiting/${id}`, bob.token), await get(`/v1/connections/waiting/${id}/file`, bob.token), await answer(id, bob.token, 'approve', post.fingerprint)]) {
      assert(r.status === 404 && r.data.error.code === 'NOT_FOUND', `Bob: ${r.status} ${r.data?.error?.code}`);
    }
    const left = await waitingOf(alice.token);
    assert(left.length === 1 && left[0].fingerprint === post.fingerprint && up.xTweets.length === 0, `after the refusals: ${JSON.stringify(left)} ${up.xTweets.length} sent`);
  });

  console.log('\nPhase 4 — the permission it waited under is gone');
  await test('a post on a disconnected account is never sent', async () => {
    const [post] = await waitingOf(alice.token);
    const off = await api(`/v1/connections/${channel}`, { method: 'DELETE', bearer: alice.token });
    assert(off.status === 200, `disconnect: ${off.status} ${JSON.stringify(off.data?.error)}`);
    const late = await answer(post.id, alice.token, 'approve', post.fingerprint);
    assert(late.status === 404 && late.data.error.code === 'NOT_FOUND', `${late.status} ${late.data?.error?.code}`);
    assert((await waitingOf(alice.token)).length === 0 && up.xTweets.length === 0, `${up.xTweets.length} sent`);
  });
} finally {
  restore();
  server.close();
  await (storage as { disconnect?: () => Promise<void> }).disconnect?.();
  try { rmSync(TMP, { recursive: true, force: true }); } catch { /* Windows may still hold the SQLite file */ }
}

finish();
