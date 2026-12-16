/**
 * @file test/e2e-connect-tunnel-subscribe-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace record subscriptions one connector tunnel identity holds are bounded
 *   (security review portion 21, F-e7add2c4c8). A subscribe frame took any number of spaces of any
 *   length, frame after frame, each kept for the socket's life and scanned on every workspace record
 *   write of the node. An identity now holds at most SPACE_SUBSCRIPTIONS_MAX spaces, a reference field
 *   is at most SPACE_REF_MAX_CHARS long, and the rest is answered in the `subscribed` frame's rejected
 *   list with its reason.
 *
 *   Designed uses kept: a space already subscribed is accepted again (a reconnect re-subscribes), and a
 *   record written in a subscribed space is still pushed.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-connect-tunnel-subscribe-limits
 * @version-history
 *   v1.1.0 — 2026-12-16 — Test 4: another account's agent is refused the space and its owner's write is
 *     refused 403, followed by alice's read.
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 21).
 */
import { TunnelClient } from './helpers/tunnel-harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const WS = 'ws-sublim';
const SPACE = 'shared.notes';

let alice: RegisteredOwner;
let agent: McpAgent;
let orgId = '';
let socket: TunnelClient | null = null;

type Subscribed = { accepted: unknown[]; rejected: Array<{ space: string; reason: string }> };
async function subscribe(spaces: string[]): Promise<Subscribed> {
  socket!.subscribe(spaces.map(space => ({ organism_id: orgId, ws: WS, space })));
  const ack = await socket!.waitForSubscribed(5000);
  assert(ack !== null, 'no subscribed frame');
  return ack!.payload as Subscribed;
}

console.log('\n=== The connector tunnel: bounded record subscriptions ===\n');

await test('0. setup: alice, her agent, an organism with a workspace, and a tunnel', async () => {
  alice = await registerOwner(BASE, `sub${stamp}`);
  agent = await makeAgent(BASE, alice, ['*'], `subbot${stamp}`);
  const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Sub Org ${stamp}`, description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
  assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
  orgId = o.body.data.organism.id;
  const w = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Notes', createdAt: new Date().toISOString(), createdBy: alice.name }] }, visibility: 'private' }) });
  assert(w.status === 201, `workspaces: ${w.status}`);
  const manifest = { manifestVersion: '1.0', id: orgId, name: 'Notes', kind: 'project', status: 'active', objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: SPACE, backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
  const m = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: `organism.${orgId}.w.${WS}.meta.manifest`, value: manifest, visibility: 'private' }) });
  assert(m.status === 201, `manifest: ${m.status}`);
  socket = await TunnelClient.connect(BASE, agent.token);
  await socket.waitForBacklog(1000);
});

await test('1. a space name past the length limit is rejected too_long, and a readable one is accepted', async () => {
  const out = await subscribe(['x'.repeat(5000), SPACE]);
  assert(out.accepted.length === 1, `accepted: ${JSON.stringify(out.accepted).slice(0, 200)}`);
  assert(out.rejected.length === 1 && out.rejected[0].reason === 'too_long', `rejected: ${JSON.stringify(out.rejected).slice(0, 200)}`);
});

await test('2. past the per-identity limit the rest is rejected limit_reached', async () => {
  const spaces = Array.from({ length: 300 }, (_, i) => `extra.s${i}`);
  const out = await subscribe(spaces);
  // One space (SPACE) is already held, so 255 more fit under a limit of 256.
  assert(out.accepted.length === 255, `accepted ${out.accepted.length} of 300`);
  assert(out.rejected.length === 45 && out.rejected.every(r => r.reason === 'limit_reached'), `rejected: ${out.rejected.length} ${JSON.stringify(out.rejected[0])}`);
});

await test('3. at the limit, a space already held is accepted again, and a record written there is pushed (use kept)', async () => {
  const again = await subscribe([SPACE]);
  assert(again.accepted.length === 1 && again.rejected.length === 0, `re-subscribe: ${JSON.stringify(again)}`);
  const key = `organism.${orgId}.w.${WS}.${SPACE}.n1`;
  const write = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key, value: { text: 'pushed' }, visibility: 'private' }) });
  assert(write.status === 201, `record write: ${write.status} ${JSON.stringify(write.body?.error)}`);
  const read = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(alice.token) });
  assert(read.status === 200 && JSON.stringify(read.body).includes('pushed'), `alice's read of the record: ${read.status}`);
  let pushed = null;
  for (let i = 0; i < 10 && !pushed; i++) {
    const d = await socket!.waitForDeliver(1000);
    if (d?.kind === 'workspace.record') pushed = d;
  }
  assert(pushed !== null && String(pushed.id ?? '').includes(`${WS}|${SPACE}/n1`), `no workspace.record push for the subscribed space: ${JSON.stringify(pushed).slice(0, 200)}`);
  await socket!.close();
});

await test('4. another account: its agent is refused the space (access_denied) and its owner\'s write there is refused 403; alice reads nothing new', async () => {
  const bob = await registerOwner(BASE, `subb${stamp}`);
  const bobAgent = await makeAgent(BASE, bob, ['*'], `subbbot${stamp}`);
  const t = await TunnelClient.connect(BASE, bobAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }]);
  const ack = await t.waitForSubscribed(5000);
  await t.close();
  const rejected = (ack?.payload as Subscribed | undefined)?.rejected ?? [];
  assert(rejected.length === 1 && rejected[0].reason === 'access_denied', `bob's agent: ${JSON.stringify(ack?.payload)}`);
  const key = `organism.${orgId}.w.${WS}.${SPACE}.bob1`;
  const write = await json('/v1/memory', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ key, value: { text: 'from bob' }, visibility: 'private' }) });
  assert(write.status === 403, `bob's write into alice's workspace: ${write.status} ${JSON.stringify(write.body?.error)}`);
  const read = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(alice.token) });
  assert(read.status === 404, `alice reads no record bob wrote: ${read.status}`);
  const listed = await json(`/v1/memory?prefix=${encodeURIComponent(`organism.${orgId}.w.${WS}.${SPACE}.`)}`, { headers: auth(alice.token) });
  const keys = JSON.stringify(listed.body?.data ?? null);
  assert(listed.status === 200 && keys.includes(`${SPACE}.n1`) && !keys.includes('bob1'), `alice's list of the space: ${listed.status} ${keys.slice(0, 300)}`);
});

finish();
