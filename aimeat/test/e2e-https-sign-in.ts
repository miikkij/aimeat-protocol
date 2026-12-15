/**
 * @file test/e2e-https-sign-in.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node whose base URL is https, a sign-in that arrives over plain http is refused with
 *   403 HTTPS_REQUIRED before the route reads anything (middleware/https-sign-in.ts; security audit lead
 *   u008). Such an answer set the refresh cookie under the old name with a token that carries no
 *   `__Host-` mark, which a same-site app origin could plant in another browser.
 *
 *   The suite runs a node in this process on the run's backend. Its accounts are made while the base
 *   URL is the loopback http address; then the base URL becomes https, as on a deployed node, and the
 *   requests name the node's public host. Plain http there is a request with that Host and no
 *   forwarding header. Use kept: a sign-in through a proxy that says https (X-Forwarded-Proto from the
 *   trusted loopback proxy) gets `__Host-aimeat_rt` and renews; a sign-in from the node's own machine
 *   (loopback socket and Host) and a node whose base URL is http work as before.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=https-sign-in
 * @version-history
 *   2026-12-15 — Every sign-in, refresh and refusal is read back from the session store (Rule 2b).
 *   2026-12-15 — Initial (security audit lead u008).
 */
import http from 'node:http';
import { bootNode } from './helpers/boot-node.js';
import { registerOwner, OWNER_PASSWORD } from './helpers/owner-login.js';
import { BASE as RUNNER_BASE, assert, finish, test } from './helpers/harness.js';

const PORT = Number(new URL(RUNNER_BASE).port || '40251') + 297;
const LOCAL = `http://127.0.0.1:${PORT}`;
const PUBLIC_HOST = 'node.example.test';
const PUBLIC = `https://${PUBLIC_HOST}`;
const NODE_ID = `httpssignin-${PORT}`;

type Answer = { status: number; body: any; cookies: string[] };

/**
 * One request to the node on its loopback port, with the Host and headers given. node:http, because
 * fetch does not let a caller name the Host.
 */
function call(method: string, path: string, opts: { host?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Answer> {
  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: PORT, method, path,
      headers: {
        Host: opts.host ?? `127.0.0.1:${PORT}`,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
        ...opts.headers,
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let body: any;
        try { body = text ? JSON.parse(text) : null; } catch { body = { _raw: text.slice(0, 300) }; }
        const raw = res.headers['set-cookie'];
        resolve({ status: res.statusCode ?? 0, body, cookies: Array.isArray(raw) ? raw : raw ? [raw] : [] });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** The refresh cookie an answer set: its name and value, or null. */
function refreshCookieOf(a: Answer): { name: string; value: string } | null {
  for (const c of a.cookies) {
    const m = /^(__Host-aimeat_rt|aimeat_rt)=([^;]*)/.exec(c);
    if (m && m[2]) return { name: m[1], value: m[2] };
  }
  return null;
}

let client = 0;
/** A request a proxy on this machine handed on after taking it over https. */
const viaHttpsProxy = () => ({ 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': `203.0.113.${++client}` });
const login = (name: string, opts: { host?: string; headers?: Record<string, string> } = {}) =>
  call('POST', '/v1/ghii/login', { ...opts, body: { username: name, password: OWNER_PASSWORD } });

console.log('\n=== A sign-in over plain http on an https node ===\n');
const node = await bootNode({ port: PORT, nodeId: NODE_ID });
const stamp = Date.now().toString(36);
const alice = await registerOwner(LOCAL, `alice${stamp}`);
const bob = await registerOwner(LOCAL, `bob${stamp}`);
node.config.baseUrl = PUBLIC;

await test('1. a password sign-in over plain http is refused with the https address, and no session is made', async () => {
  const before = (await node.storage.listActiveSessions(alice.name)).length;
  const a = await login(alice.name, { host: PUBLIC_HOST });
  assert(a.status === 403 && a.body?.error?.code === 'HTTPS_REQUIRED', `refused: ${a.status} ${JSON.stringify(a.body?.error)}`);
  assert(String(a.body?.error?.message).includes(PUBLIC), `names the https address: ${a.body?.error?.message}`);
  assert(refreshCookieOf(a) === null, `no refresh cookie: ${a.cookies.join(' | ')}`);
  assert(!a.body?.data?.token, 'no access token');
  const after = (await node.storage.listActiveSessions(alice.name)).length;
  assert(after === before, `no session row: ${before} → ${after}`);
});

/** The person's live sign-in sessions, read from the node's store. */
const sessionsOf = async (name: string) => (await node.storage.listActiveSessions(name)).length;

await test('2. the emailed link and the refresh are refused over plain http too, and the session they name stays', async () => {
  const bobBefore = await sessionsOf(bob.name);
  const link = await call('POST', '/v1/ghii/magic-link/open', { host: PUBLIC_HOST, body: { token: 'x'.repeat(64), redirect: '' } });
  assert(link.status === 403 && link.body?.error?.code === 'HTTPS_REQUIRED', `link press: ${link.status} ${JSON.stringify(link.body?.error)}`);
  // Read after the refusal: the link press made no session.
  assert(await sessionsOf(bob.name) === bobBefore, 'the refused link press made no session');

  const signedIn = await login(bob.name, { host: PUBLIC_HOST, headers: viaHttpsProxy() });
  const rt = refreshCookieOf(signedIn);
  assert(signedIn.status === 200 && rt?.name === '__Host-aimeat_rt', `https sign-in: ${signedIn.status} ${rt?.name}`);
  // Read back: the sign-in is a live session in the store.
  assert(await sessionsOf(bob.name) === bobBefore + 1, 'the https sign-in is one more live session');
  // The https token presented under the old name over plain http: no rotation, no unmarked token.
  const plain = await call('POST', '/v1/auth/refresh', { host: PUBLIC_HOST, headers: { Cookie: `aimeat_rt=${rt!.value}`, 'X-Aimeat-Refresh': '1' } });
  assert(plain.status === 403 && plain.body?.error?.code === 'HTTPS_REQUIRED', `plain refresh: ${plain.status} ${JSON.stringify(plain.body?.error)}`);
  assert(refreshCookieOf(plain) === null, `no cookie from the refused refresh: ${plain.cookies.join(' | ')}`);
  // Read after the refusal: the session is still the one live session it was.
  assert(await sessionsOf(bob.name) === bobBefore + 1, 'the refused refresh ended no session');
  // The browser's own https refresh still works: the refused one rotated nothing.
  const again = await call('POST', '/v1/auth/refresh', { host: PUBLIC_HOST, headers: { ...viaHttpsProxy(), Cookie: `__Host-aimeat_rt=${rt!.value}`, 'X-Aimeat-Refresh': '1' } });
  assert(again.status === 200 && refreshCookieOf(again)?.name === '__Host-aimeat_rt', `https refresh after: ${again.status} ${JSON.stringify(again.body?.error)}`);
  // Read back: the renewed session is still live.
  assert(await sessionsOf(bob.name) === bobBefore + 1, 'the renewed session is live');
});

await test('3. use: a sign-in through a proxy that says https gets __Host-aimeat_rt, and it renews', async () => {
  const before = await sessionsOf(alice.name);
  const a = await login(alice.name, { host: PUBLIC_HOST, headers: viaHttpsProxy() });
  const rt = refreshCookieOf(a);
  assert(a.status === 200 && typeof a.body?.data?.token === 'string', `signed in: ${a.status} ${JSON.stringify(a.body?.error)}`);
  assert(rt?.name === '__Host-aimeat_rt' && rt.value.startsWith('h1.'), `marked cookie: ${rt?.name} ${rt?.value.slice(0, 3)}`);
  assert(await sessionsOf(alice.name) === before + 1, 'the sign-in is a live session');
  const renewed = await call('POST', '/v1/auth/refresh', { host: PUBLIC_HOST, headers: { ...viaHttpsProxy(), Cookie: `__Host-aimeat_rt=${rt!.value}`, 'X-Aimeat-Refresh': '1' } });
  assert(renewed.status === 200 && typeof renewed.body?.data?.token === 'string', `renewed: ${renewed.status} ${JSON.stringify(renewed.body?.error)}`);
  assert(await sessionsOf(alice.name) === before + 1, 'the renewed session is live');
});

await test('4. use: a sign-in from the node\'s own machine (loopback socket and Host) works as before', async () => {
  const before = await sessionsOf(alice.name);
  const a = await login(alice.name);
  assert(a.status === 200 && typeof a.body?.data?.token === 'string', `loopback sign-in: ${a.status} ${JSON.stringify(a.body?.error)}`);
  assert(refreshCookieOf(a)?.name === 'aimeat_rt', `the plain-http cookie name: ${a.cookies.join(' | ')}`);
  assert(await sessionsOf(alice.name) === before + 1, 'the loopback sign-in is a live session');
});

await test('5. use: a node whose base URL is http takes a plain-http sign-in as before', async () => {
  node.config.baseUrl = LOCAL;
  try {
    const before = await sessionsOf(bob.name);
    const a = await login(bob.name, { host: PUBLIC_HOST });
    assert(a.status === 200 && typeof a.body?.data?.token === 'string', `http node sign-in: ${a.status} ${JSON.stringify(a.body?.error)}`);
    assert(refreshCookieOf(a)?.name === 'aimeat_rt', `the plain-http cookie: ${a.cookies.join(' | ')}`);
    assert(await sessionsOf(bob.name) === before + 1, 'the http node sign-in is a live session');
  } finally {
    node.config.baseUrl = PUBLIC;
  }
});

await new Promise<void>((r) => node.server.close(() => r()));
finish();
