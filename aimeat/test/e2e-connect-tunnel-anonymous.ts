/**
 * @file test/e2e-connect-tunnel-anonymous.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connector tunnel does not carry the node's shared anonymous agent (security review
 *   portion 21, F-be0c725465).
 *
 *   Every visitor of anonymous mode holds a token for the one agent `shared#anonymous@<node>`. The tunnel
 *   upgrade and the attach frame took that token for an ordinary agent, so the last visitor to connect
 *   held the shared agent's live delivery channel: its backlog, and every task, message and record wake
 *   addressed to it, and each new visitor's connection closed the one before. Both gates now ask one
 *   rule (tunnelHolderRefusal, services/connect-tunnel/connection.ts), the same question the shared
 *   webhook was closed with on 2026-10-25.
 *
 *   Designed uses kept: a member's agent opens the tunnel and attaches a second agent of another owner
 *   on the same socket; the anonymous token still reads and writes its own `anonymous.*` record on REST.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-connect-tunnel-anonymous
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 21).
 */
import { TunnelClient } from './helpers/tunnel-harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

let anonToken = '';
let anonGaii = '';
let alicesAgent: McpAgent;
let bobsAgent: McpAgent;
let socket: TunnelClient | null = null;

console.log('\n=== The connector tunnel and the shared anonymous agent ===\n');

await test('0. setup: an anonymous token and one agent each for alice and bob', async () => {
  const r = await json('/v1/auth/anonymous', { method: 'POST' });
  assert(r.status === 200 && typeof r.body.data?.token === 'string', `anonymous token: ${r.status} (anonymous mode must be on)`);
  anonToken = r.body.data.token as string;
  anonGaii = String(r.body.data.gaii ?? r.body.data.agent?.gaii ?? '');
  const alice = await registerOwner(BASE, `tan${stamp}a`);
  const bob = await registerOwner(BASE, `tan${stamp}b`);
  alicesAgent = await makeAgent(BASE, alice, ['memory:read'], `tunnel${stamp}`);
  bobsAgent = await makeAgent(BASE, bob, ['memory:read'], `tunnel${stamp}`);
});

await test('1. the anonymous token opens no tunnel: 403 at the upgrade', async () => {
  let refusal = '';
  try {
    const t = await TunnelClient.connect(BASE, anonToken);
    await t.close();
  } catch (err) { refusal = (err as Error).message; }
  assert(refusal.startsWith('HTTP 403 FORBIDDEN'), `the anonymous token held the shared agent's tunnel: "${refusal || 'welcome received'}"`);
});

await test('2. a member\'s agent opens the tunnel, and its socket attaches bob\'s agent (use kept)', async () => {
  socket = await TunnelClient.connect(BASE, alicesAgent.token);
  assert(socket.welcome?.type === 'welcome', `alice's agent: no welcome: ${JSON.stringify(socket.welcome)}`);
  const reply = await socket.attach(bobsAgent.gaii, bobsAgent.token);
  assert(reply.type === 'attached' && reply.agent === bobsAgent.gaii, `bob's agent: ${JSON.stringify(reply)}`);
  const own = await socket.request('GET', '/v1/memory', { agent: bobsAgent.gaii });
  assert(own.status === 200, `bob's agent through the shared socket: ${own.status} ${JSON.stringify(own.body?.error)}`);
});

await test('3. the anonymous token is refused on an attach frame, and the socket keeps only its own identities', async () => {
  assert(socket !== null, 'no socket from test 2');
  const reply = await socket.attach(anonGaii || 'shared#anonymous', anonToken);
  assert(reply.type === 'error' && reply.code === 'ATTACH_FORBIDDEN', `the anonymous token was attached: ${JSON.stringify(reply)}`);
  // Read back: no `attached` frame names the shared agent, and the socket's own identity still answers.
  assert(!socket.attacheds.some(f => String(f.agent ?? '').startsWith('shared#anonymous')), `attached frames: ${JSON.stringify(socket.attacheds)}`);
  const stillAlice = await socket.request('GET', '/v1/memory');
  assert(stillAlice.status === 200, `alice's agent after the refusal: ${stillAlice.status}`);
  await socket.close();
});

await test('4. the anonymous token still writes and reads back its own anonymous.* record on REST (use kept)', async () => {
  const key = `anonymous.tunnel-${stamp}`;
  const w = await json('/v1/memory', { method: 'POST', headers: auth(anonToken), body: JSON.stringify({ key, value: { note: 'visitor note' } }) });
  assert(w.status === 201, `anonymous write: ${w.status} ${JSON.stringify(w.body?.error)}`);
  const r = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(anonToken) });
  assert(r.status === 200 && JSON.stringify(r.body).includes('visitor note'), `anonymous read-back: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
});

finish();
