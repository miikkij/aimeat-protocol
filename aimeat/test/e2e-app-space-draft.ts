/**
 * @file test/e2e-app-space-draft.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the draft side of an app's own space, on a node of its own with app origins
 *   (`<sub>.<appHost>` and the draft origin `<sub>--draft.<appHost>`): an app token minted for the draft
 *   origin, by the silent bridge, by the code exchange or by a refresh from it, works on the draft
 *   side, and one of the app's own origin on the live side. The live app never reads the draft; a
 *   drafter's token from the draft origin writes the draft and one from the app's own origin is
 *   refused DRAFT_ONLY; a person who builds nothing reads nothing of the draft, whatever origin their
 *   token came from; a forged Origin on a refresh gains a person no build level. Seen red with the
 *   claim switched off: three of its four tests fail.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-space-draft
 * @version-history
 *   2026-12-25 — A draft's token renewed at the app's own address stays the draft's (Jouni, 2026-12-25;
 *     security review, decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { hostRequest } from './helpers/host-request.js';
import { test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { appConsent } from './helpers/purpose-kit.js';

const PORT = process.env.E2E_APP_SPACE_DRAFT_PORT ?? '28546';
const BASE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-space-draft.db');
const ORIGIN = `https://spc.${APP_HOST}`;
const DRAFT = `https://spc--draft.${APP_HOST}`;
const SCOPE = 'memory:read memory:write';

const at = (path: string) => `${BASE}${path}`;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

function cleanupDb() {
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) if (existsSync(f)) unlinkSync(f);
}

async function startServer(): Promise<ChildProcess> {
  cleanupDb();
  const db = await ownNodeDb(PORT, { sqlitePath: DB_PATH });
  const env = {
    ...process.env, ...db.env, AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: 'aimeat-local-001-dev',
    AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
    AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_ANONYMOUS_MODE: 'false',
  };
  const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
  return waitForServer(child, BASE, { label: 'the app space draft node' });
}

/** Register and sign in; the session cookie is the silent bridge's credential. */
async function register(username: string): Promise<{ name: string; rt: string; token: string }> {
  const pw = 'SpaceDraftPw#2026';
  const reg = await json(at('/v1/ghii'), { method: 'POST', body: JSON.stringify({ username, display_name: username, password: pw }) });
  assert(reg.status === 201, `register ${username}: ${reg.status} ${JSON.stringify(reg.body)}`);
  const res = await fetch(at('/v1/ghii/login'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: pw }) });
  const cookies = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const rt = cookies.map(c => /(?:^|;\s*)aimeat_rt=([^;]*)/.exec(c)?.[1]).find(Boolean);
  const body = await res.json() as { data: { token: string } };
  assert(res.status === 200 && !!rt, `login ${username}: ${res.status}`);
  return { name: username, rt: decodeURIComponent(rt!), token: body.data.token };
}

/** The silent bridge as the apex bridge page calls it, with the session cookie and the app's origin. */
async function silent(origin: string, rt: string) {
  const r = await json(at(`/v1/auth/app-grant-silent?origin=${encodeURIComponent(origin)}&scope=${encodeURIComponent(SCOPE)}`), {
    headers: { Cookie: `aimeat_rt=${encodeURIComponent(rt)}` },
  });
  return r.body.data as { ok: boolean; access_token?: string; error?: string };
}

const server = await startServer();
try {
  const stamp = Date.now() % 100000;
  const A = await register(`spda${stamp}`);   // the first account: the operator, and the app's owner
  const D = await register(`spdd${stamp}`);   // a drafter
  const S = await register(`spds${stamp}`);   // builds nothing
  const FILE = 'game.html';
  const APP = `${A.name}/${FILE}`;
  let appId = '';
  const keyPath = (k: string) => at(`/v1/apps/${appId}/space/keys/${encodeURIComponent(k)}`);
  const readAs = (token: string, k: string) => json(keyPath(k), { headers: auth(token) });
  const writeAs = (token: string, k: string, value: unknown, side?: string) =>
    json(keyPath(k), { method: 'PUT', headers: auth(token), body: JSON.stringify({ value, ...(side ? { side } : {}) }) });
  const consented = async (redirect: string, token: string) => {
    const c = await appConsent(APP, token, SCOPE, BASE, redirect);
    assert(c.status === 200 && !!c.token, `consent at ${redirect}: ${c.status} ${JSON.stringify(c.error)}`);
    return c;
  };

  console.log('\n── The draft side of an app space ──');

  await test('setup: the owner publishes an app on its own origin, saves a draft and gives a drafter the drafter level', async () => {
    const html = '<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="memory:read memory:write"></head><body>live</body></html>';
    const pub = await json(at('/v1/apps'), { method: 'POST', headers: auth(A.token), body: JSON.stringify({ filename: FILE, content: b64(html), name: 'Game', description: 'd', category: 'utility' }) });
    assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    const sub = await json(at('/v1/admin/subdomains'), { method: 'POST', headers: auth(A.token), body: JSON.stringify({ subdomain: 'spc', kind: 'app', target: APP }) });
    assert(sub.status === 201, `subdomain: ${sub.status} ${JSON.stringify(sub.body?.error)}`);
    const draft = await json(at(`/v1/apps/${A.name}/${FILE}/draft`), { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ content: b64(html.replace('live', 'draft')), name: 'Game' }) });
    assert(draft.status === 200, `draft: ${draft.status} ${JSON.stringify(draft.body?.error)}`);
    const g = await json(at(`/v1/apps/${A.name}/${FILE}/dev-grants/${D.name}`), { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ level: 'drafter' }) });
    assert(g.status === 200, `dev grant: ${g.status} ${JSON.stringify(g.body?.error)}`);
    // The app as its own origin serves it: its #aimeat-app-ref block names the stable id.
    const page = await hostRequest(BASE, '/', `spc.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', 'x-subdomain': 'spc' } });
    const ref = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(page.body);
    appId = ref ? (JSON.parse(ref[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(appId), `no stable id: ${appId}`);
    assert((await writeAs(A.token, 'levels.one', 'live')).status === 200, 'live write');
    assert((await writeAs(A.token, 'levels.one', 'draft', 'draft')).status === 200, 'draft write');
  });

  await test('the owner\'s silent sign-in on the draft origin reads the draft side, and on the app\'s own origin the live side', async () => {
    const own = await silent(ORIGIN, A.rt);
    assert(own.ok && !!own.access_token, `own origin: ${JSON.stringify(own)}`);
    const draft = await silent(DRAFT, A.rt);
    assert(draft.ok && !!draft.access_token, `draft origin: ${JSON.stringify({ ...draft, access_token: !!draft.access_token })}`);
    const live = await readAs(own.access_token!, 'levels.one');
    assert(live.status === 200 && live.body.data.value === 'live' && live.body.data.side === 'live', `own origin read: ${JSON.stringify(live.body)}`);
    const d = await readAs(draft.access_token!, 'levels.one');
    assert(d.status === 200 && d.body.data.value === 'draft' && d.body.data.side === 'draft', `draft origin read: ${JSON.stringify(d.body)}`);
    // The side a request asks for does not move an app token off its own side.
    const asked = await json(`${keyPath('levels.one')}?side=draft`, { headers: auth(own.access_token!) });
    assert(asked.body?.data?.value === 'live', `the live token read the draft by asking: ${JSON.stringify(asked.body)}`);
  });

  await test('a drafter\'s token from the draft origin writes the draft side; one from the app\'s own origin is refused DRAFT_ONLY', async () => {
    const fromDraft = await consented(`${DRAFT}/callback`, D.token);
    const w = await writeAs(fromDraft.token, 'levels.two', 'from the drafter');
    assert(w.status === 200 && w.body.data.side === 'draft', `draft write: ${w.status} ${JSON.stringify(w.body)}`);
    expectRefusal(await json(keyPath('levels.two'), { headers: auth(A.token) }), 404);
    const fromOwn = await consented(`${ORIGIN}/callback`, D.token);
    const live = await writeAs(fromOwn.token, 'levels.two', 'x');
    expectRefusal(live, 403, 'DRAFT_ONLY');
  });

  await test('a refresh keeps the draft side from every address, and a forged Origin gives a person nothing they lack', async () => {
    const refresh = (rt: string, origin: string) => json(at('/v1/app-grants/token'), { method: 'POST', headers: { Origin: origin }, body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: rt }) });
    // One live grant per person and app: each consent rotates the refresh token, so this one is new.
    const fromDraft = await consented(`${DRAFT}/callback`, D.token);
    const again = await refresh(fromDraft.refresh, DRAFT);
    assert(again.status === 200, `refresh: ${again.status}`);
    assert((await writeAs(again.body.data.access_token, 'levels.three', 1)).status === 200, 'the refreshed draft token writes the draft');
    const moved = await refresh(again.body.data.refresh_token, ORIGIN);
    assert(moved.status === 200, `refresh from own origin: ${moved.status}`);
    // Until 2026-12-25 this token moved to the live side and was refused DRAFT_ONLY there. A token issued
    // to a draft stays the draft's now, whatever address the refresh names (Jouni, 2026-12-25), so the
    // write lands on the draft side and the live side gets nothing.
    const fromOwn = await writeAs(moved.body.data.access_token, 'levels.three', 2);
    assert(fromOwn.status === 200 && fromOwn.body.data.side === 'draft', `the draft's token renewed at the app's own address: ${fromOwn.status} ${JSON.stringify(fromOwn.body)}`);
    const readBack = await readAs(moved.body.data.access_token, 'levels.three');
    assert(readBack.status === 200 && readBack.body.data.value === 2 && readBack.body.data.side === 'draft', `read back: ${JSON.stringify(readBack.body)}`);
    const readLive = await readAs(moved.body.data.access_token, 'levels.one');
    assert(readLive.status === 200 && readLive.body.data.value === 'draft', `it reads the draft's data, not the live app's: ${JSON.stringify(readLive.body)}`);
    expectRefusal(await json(keyPath('levels.three'), { headers: auth(A.token) }), 404);
    // Use kept: a sign-in at the app's own address, and its refresh, act on the live side.
    const ownRefresh = await refresh((await consented(`${ORIGIN}/callback`, D.token)).refresh, ORIGIN);
    assert(ownRefresh.status === 200, `refresh of an own-address sign-in: ${ownRefresh.status}`);
    expectRefusal(await writeAs(ownRefresh.body.data.access_token, 'levels.three', 3), 403, 'DRAFT_ONLY');
    const stranger = await consented(`${ORIGIN}/callback`, S.token);
    const forged = await refresh(stranger.refresh, DRAFT);
    assert(forged.status === 200, `stranger refresh: ${forged.status}`);
    const strangerRead = await readAs(forged.body.data.access_token, 'levels.one');
    expectRefusal(strangerRead, 403);
  });
} finally {
  server.kill('SIGTERM');
  setTimeout(() => { if (!server.killed) server.kill('SIGKILL'); }, 3000);
  await new Promise(r => setTimeout(r, 500));
  cleanupDb();
}
finish();
