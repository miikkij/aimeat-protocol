// E2E Tests for the Connector Forward Tunnel — P1 workspace record push
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=connect-tunnel-records
//
// Covers: subscribe → record write → `deliver{workspace.record}` push (happy path, incl. the
// multi-segment namespace `shared.tasks`); created-vs-updated op; drafts/version writes do NOT push;
// a retired engagement stops the push and a member who owns neither side cannot retire it (403);
// and the SECURITY invariant — an agent that cannot READ the workspace (member but no read grant on a
// private workspace) is REJECTED at subscribe and receives NO record push (push == REST-read access).
// 8b-8d (secaudit 2026-10, r48): a cancel marker pushes task.cancelled only for a task of its own
// account; another account's marker pushes nothing, and a same-owner coordinator agent's still does.
// @version-history
//   2026-12-01 — Test 9: an identity re-attached on the same socket (a credential renewal) still receives the record push.
//   2026-11-15 — Audit M267: tests 3 and 6 end their silence window with a push that must arrive inside the same window.

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { TunnelClient } from './helpers/tunnel-harness.js';
import { registerOwner } from './helpers/owner-login.js';

ed.hashes.sha512 = (m: Uint8Array) =>
  new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() : { _raw: await res.text() };
  return { status: res.status, body };
}
async function signMsg(privB64: string, message: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}
async function agentToken(gaii: string, priv: string): Promise<string> {
  const ts = new Date().toISOString();
  const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(priv, gaii + ts) }) });
  assert(body.ok === true, `agent token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function setupOwner(prefix: string) {
  const name = `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const owner = await registerOwner(BASE, name);
  return { name, token: owner.token };
}
async function setupAgent(ownerName: string, ownerTok: string, agentName: string) {
  const reg = await json('/v1/agents', {
    method: 'POST', headers: auth(ownerTok),
    body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['memory'], scopes: ['*'] }),
  });
  assert(reg.status === 201, `register agent ${reg.status}: ${JSON.stringify(reg.body)}`);
  // The private key is kept so a suite that REVOKES this agent's token can mint a fresh one instead
  // of carrying on with the dead credential (A28: everything after Phase 3 used to reconnect with
  // the token test 7 had just revoked, which is why nothing noticed the tunnel accepting it).
  const priv = reg.body.data.private_key as string;
  const gaii = reg.body.data.agent.gaii as string;
  return { gaii, priv, token: await agentToken(gaii, priv) };
}

// ─── State ───
let A: Awaited<ReturnType<typeof setupOwner>>;
let B: Awaited<ReturnType<typeof setupOwner>>;
let aAgent: Awaited<ReturnType<typeof setupAgent>>;
let bAgent: Awaited<ReturnType<typeof setupAgent>>;
let orgId = '';
const WS = 'ws-rec1';
const SPACE = 'shared.tasks';  // multi-segment namespace — exercises prefix matching
const root = () => `organism.${orgId}.w.${WS}`;

async function writeRecord(tok: string, instanceSuffix: string, value: any): Promise<{ status: number; body: any }> {
  return json('/v1/memory', { method: 'POST', headers: auth(tok), body: JSON.stringify({ key: `${root()}.${SPACE}.${instanceSuffix}`, value, visibility: 'private' }) });
}

console.log('\n=== AIMEAT Connector Forward Tunnel — Workspace Record Push E2E (P1) ===\n');

console.log('Setup — Owners, agents, organism, workspace');
await test('Register owner A + agent, owner B + agent', async () => {
  A = await setupOwner('reca');
  B = await setupOwner('recb');
  aAgent = await setupAgent(A.name, A.token, 'recbota');
  bAgent = await setupAgent(B.name, B.token, 'recbotb');
});
await test('A creates an OPEN organism + a PRIVATE workspace (manifest gate)', async () => {
  const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Rec Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
  assert(o.status === 201, `org ${o.status}: ${JSON.stringify(o.body)}`);
  orgId = o.body.data.organism.id;
  await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Coordination', createdAt: new Date().toISOString(), createdBy: A.name }] }, visibility: 'private' }) });
  const manifest = { manifestVersion: '1.0', id: orgId, name: 'Coordination', kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: SPACE, backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
  const mr = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: manifest, visibility: 'private' }) });
  assert(mr.status === 201 || mr.status === 200, `manifest ${mr.status}: ${JSON.stringify(mr.body.error)}`);
});

// ─── Happy path: A's agent (same owner ⇒ may read the workspace) ───
console.log("\nPhase 1 — Record push to the workspace owner's agent");

await test('1. Subscribe accepted for a readable space', async () => {
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }]);
  const ack = await t.waitForSubscribed(2000);
  assert(ack !== null, 'received a subscribed ack');
  assert((ack!.payload as any)?.accepted?.length === 1, `accepted 1, got ${JSON.stringify(ack!.payload)}`);
  assert(((ack!.payload as any)?.rejected ?? []).length === 0, 'nothing rejected');
  await t.close();
});

await test('2. A record CREATE pushes deliver{workspace.record, op:created}', async () => {
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }]);
  assert((await t.waitForSubscribed(2000)) !== null, 'subscribed');
  const w = await writeRecord(A.token, 'rec1', { id: 'rec1', title: 'First' });
  assert(w.status === 201, `record write ${w.status}: ${JSON.stringify(w.body.error)}`);
  const d = await t.waitForDeliver(2000);
  assert(d !== null, 'received a record deliver');
  assert(d!.kind === 'workspace.record', `kind ${d!.kind}`);
  const p = d!.payload as any;
  assert(p?.type === 'workspace.record', 'payload type');
  assert(p?.organism_id === orgId && p?.ws === WS && p?.space === SPACE, `coords ${JSON.stringify(p)}`);
  assert(p?.id === 'rec1', `instance id ${p?.id}`);
  assert(p?.op === 'created', `op ${p?.op}`);
  await t.close();
});

await test('3. A record UPDATE pushes op:updated; a DRAFT write pushes nothing', async () => {
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }]);
  assert((await t.waitForSubscribed(2000)) !== null, 'subscribed');

  // Update the existing record → op:updated.
  const u = await writeRecord(A.token, 'rec1', { id: 'rec1', title: 'First (edited)' });
  assert(u.status === 200, `update status ${u.status}`);
  const d = await t.waitForDeliver(2000);
  assert(d !== null && (d!.payload as any)?.op === 'updated', `expected op:updated, got ${JSON.stringify(d?.payload)}`);

  // A DRAFT write must NOT push (drafts are working copies, not contract triggers).
  const dr = await writeRecord(A.token, 'rec2.draft', { id: 'rec2', title: 'Draft only' });
  assert(dr.status === 201, `draft write ${dr.status}`);
  const none = await t.waitForDeliver(800);
  assert(none === null, `draft must not push, but got ${JSON.stringify(none?.payload)}`);
  // The silence counts only if a push arrives within the same 800 ms on this socket, and it is the
  // published record, not a late draft push.
  const pub = await writeRecord(A.token, 'rec2b', { id: 'rec2b', title: 'Published after the draft' });
  assert(pub.status === 201, `published write ${pub.status}`);
  const alive = await t.waitForDeliver(800);
  assert((alive?.payload as any)?.id === 'rec2b', `no push of the published record within the silence window: ${JSON.stringify(alive?.payload)}`);
  await t.close();
});

// ─── A retired engagement: the node sends the agent no record of that workspace ───
console.log('\nPhase 1b — A retired engagement stops the push');

const engagement = (path: '' | '/retire', contract?: string) => json(`/v1/organisms/${orgId}/workspace/engagements${path}`, {
  method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, agent: aAgent.gaii, ...(contract ? { contract } : {}) }),
});

await test('3b. An agent whose only engagement in the workspace is retired gets no record push, and gets it again once the engagement is active', async () => {
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }]);
  assert((await t.waitForSubscribed(2000)) !== null, 'subscribed');

  const active = await engagement('');
  assert(active.status === 200 && active.body.data.engagement.state === 'active', `activate ${active.status}: ${JSON.stringify(active.body.error)}`);
  const w0 = await writeRecord(A.token, 'eng0', { id: 'eng0', title: 'While active' });
  assert(w0.status === 201, `write ${w0.status}`);
  const sent = await t.waitForDeliver(2000);
  assert(sent !== null && (sent!.payload as any)?.id === 'eng0', `an active engagement is sent the record, got ${JSON.stringify(sent?.payload)}`);

  const retired = await engagement('/retire');
  assert(retired.status === 200 && retired.body.data.engagement.state === 'retired', `retire ${retired.status}: ${JSON.stringify(retired.body.error)}`);
  const w1 = await writeRecord(A.token, 'eng1', { id: 'eng1', title: 'While retired' });
  assert(w1.status === 201, `write ${w1.status}`);
  const none = await t.waitForDeliver(1000);
  assert(none === null, `a retired engagement must get no record push, but got ${JSON.stringify(none?.payload)}`);

  // The subscription was kept: nothing has to subscribe again for the push to come back.
  const again = await engagement('');
  assert(again.status === 200 && again.body.data.engagement.state === 'active', `re-activate ${again.status}`);
  const w2 = await writeRecord(A.token, 'eng2', { id: 'eng2', title: 'Active again' });
  assert(w2.status === 201, `write ${w2.status}`);
  const back = await t.waitForDeliver(2000);
  assert(back !== null && (back!.payload as any)?.id === 'eng2', `the push is back after re-activation, got ${JSON.stringify(back?.payload)}`);
  await t.close();
});

await test('3c. One retired contract beside an active one in the same workspace is still sent the record', async () => {
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }]);
  assert((await t.waitForSubscribed(2000)) !== null, 'subscribed');
  // The bare engagement is active from 3b; a second, named contract of the same agent is retired.
  const other = await engagement('/retire', 'old-contract');
  assert(other.status === 200 && other.body.data.engagement.state === 'retired', `retire the named contract ${other.status}`);
  const w = await writeRecord(A.token, 'eng3', { id: 'eng3', title: 'One of two retired' });
  assert(w.status === 201, `write ${w.status}`);
  const d = await t.waitForDeliver(2000);
  assert(d !== null && (d!.payload as any)?.id === 'eng3', `still sent while one engagement is active, got ${JSON.stringify(d?.payload)}`);
  await t.close();
});

// ─── Security: B's agent is a member but cannot READ the private workspace ───
console.log('\nPhase 2 — Read-consent parity (no read ⇒ no push)');

await test('4. B joins the org (member, but no workspace read grant)', async () => {
  const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(B.token), body: '{}' });
  assert(j.status === 200 || j.status === 201, `join ${j.status}: ${JSON.stringify(j.body)}`);
});

// Retiring an engagement switches the push off, so who may retire is who may silence an agent.
await test("4b. B, a member who owns neither the agent nor the workspace, cannot retire or activate A's agent's engagement, and the push still arrives", async () => {
  const asB = (path: '' | '/retire') => json(`/v1/organisms/${orgId}/workspace/engagements${path}`, {
    method: 'POST', headers: auth(B.token), body: JSON.stringify({ ws: WS, agent: aAgent.gaii }),
  });
  const retire = await asB('/retire');
  assert(retire.status === 403 && retire.body.error?.code === 'ACCESS_DENIED', `B retiring A's agent: ${retire.status} ${retire.body.error?.code}`);
  const adopt = await asB('');
  assert(adopt.status === 403 && adopt.body.error?.code === 'ACCESS_DENIED', `B activating for A's agent: ${adopt.status} ${adopt.body.error?.code}`);

  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }]);
  assert((await t.waitForSubscribed(2000)) !== null, 'subscribed');
  const w = await writeRecord(A.token, 'eng4', { id: 'eng4', title: 'After a refused retire' });
  assert(w.status === 201, `write ${w.status}`);
  const d = await t.waitForDeliver(2000);
  assert(d !== null && (d!.payload as any)?.id === 'eng4', `the refused retire changed nothing, got ${JSON.stringify(d?.payload)}`);
  await t.close();
});

await test("5. B's agent subscribe is REJECTED (access_denied) for the private workspace", async () => {
  const t = await TunnelClient.connect(BASE, bAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }]);
  const ack = await t.waitForSubscribed(2000);
  assert(ack !== null, 'received a subscribed ack');
  assert(((ack!.payload as any)?.accepted ?? []).length === 0, `expected 0 accepted, got ${JSON.stringify(ack!.payload)}`);
  const rejected = (ack!.payload as any)?.rejected ?? [];
  assert(rejected.length === 1 && rejected[0]?.reason === 'access_denied', `expected access_denied, got ${JSON.stringify(rejected)}`);
  await t.close();
});

await test("6. A write produces NO record push to B's agent (no read ⇒ no push)", async () => {
  // A second workspace B may read, so the same socket proves the push path is alive within the window.
  const WS2 = 'ws-rec2';
  const reg = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [WS, WS2].map(id => ({ id, name: id, createdAt: new Date().toISOString(), createdBy: A.name })) }, visibility: 'private' }) });
  assert(reg.status === 200 || reg.status === 201, `registry ${reg.status}: ${JSON.stringify(reg.body.error)}`);
  const man = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.w.${WS2}.meta.manifest`, value: { manifestVersion: '1.0', id: orgId, name: WS2, kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: SPACE, backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] }, visibility: 'private' }) });
  assert(man.status === 200 || man.status === 201, `manifest ${man.status}: ${JSON.stringify(man.body.error)}`);
  const g = await json(`/v1/organisms/${orgId}/workspace-access/grant`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS2, grantee: B.name, role: 'viewer' }) });
  assert(g.status === 200, `grant ${g.status}: ${JSON.stringify(g.body.error)}`);

  const t = await TunnelClient.connect(BASE, bAgent.token);
  await t.waitForBacklog(1000);
  t.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }, { organism_id: orgId, ws: WS2, space: SPACE }]);
  const ack = await t.waitForSubscribed(2000);
  assert(((ack?.payload as any)?.accepted ?? []).length === 1, `only ${WS2} is accepted: ${JSON.stringify(ack?.payload)}`);
  const w = await writeRecord(A.token, 'rec3', { id: 'rec3', title: 'Owner-only' });
  assert(w.status === 201, `write ${w.status}`);
  const leaked = await t.waitForDeliver(1000);
  assert(leaked === null, `B's agent must receive NO record push, but got ${JSON.stringify(leaked?.payload)}`);
  const w2 = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.w.${WS2}.${SPACE}.rec3b`, value: { id: 'rec3b' }, visibility: 'private' }) });
  assert(w2.status === 201, `write in ${WS2}: ${w2.status} ${JSON.stringify(w2.body.error)}`);
  const alive = await t.waitForDeliver(1000);
  const p = alive?.payload as any;
  assert(p?.ws === WS2 && p?.id === 'rec3b', `no push from the readable workspace within the silence window: ${JSON.stringify(p)}`);
  await t.close();
});

// ─── P2: token-revocation push ───
console.log('\nPhase 3 — Token-revocation push (P2)');

await test("7. Revoking an agent's token pushes auth_revoked + closes its tunnel", async () => {
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  // Revoke the very token this socket is pinned to.
  const r = await json('/v1/auth/revoke', { method: 'POST', headers: auth(aAgent.token), body: '{}' });
  assert(r.status === 200, `revoke status ${r.status}: ${JSON.stringify(r.body)}`);
  const rev = await t.waitForAuthRevoked(2000);
  assert(rev !== null, 'received an auth_revoked frame');
  assert(rev!.type === 'auth_revoked', `frame type ${rev!.type}`);
  await t.close();
});

// A28 (E2E test-quality audit). Test 7 proves the OPEN socket is told and closed. Nothing asked the
// obvious next question, and the suite itself answered it by accident: every test after this point
// used to reconnect with this very token and succeed. The upgrade handler verified the JWT
// signature by hand — a raw socket cannot run middleware — and asked nothing about revocation, so a
// bearer refused on every HTTP route still opened a tunnel and received the on-connect backlog
// (queued and active tasks, pending messages) plus live pushes until its own exp. Against the
// pre-fix source this test fails: the connect resolves and a welcome frame arrives.
await test('7b. The revoked token cannot open a NEW tunnel', async () => {
  let opened = false;
  try {
    const dead = await TunnelClient.connect(BASE, aAgent.token);
    opened = true;
    await dead.close();
  } catch { /* refused at the upgrade, which is the point */ }
  assert(!opened, 'a revoked token opened a new tunnel and received its backlog');

  // The rest of this suite needs a live credential. Minting one here is the repair for the lifecycle
  // mistake the finding named: a suite must not keep using a credential it deliberately killed.
  aAgent.token = await agentToken(aAgent.gaii, aAgent.priv);
  const live = await TunnelClient.connect(BASE, aAgent.token);
  await live.waitForBacklog(1000);
  await live.close();
});

// ─── P3: task-cancellation push ───
console.log('\nPhase 4 — Task-cancellation push (P3)');

await test('8. Writing a cancel marker pushes task.cancelled to the task\'s agent', async () => {
  // A task owned by A's agent (name "recbota", from setupAgent above).
  const ct = await json('/v1/agents/recbota/tasks', {
    method: 'POST', headers: auth(A.token),
    body: JSON.stringify({ title: 'Cancellable', description: 'x', status: 'queued' }),
  });
  assert(ct.status === 201, `create task ${ct.status}: ${JSON.stringify(ct.body)}`);
  const taskId = ct.body.data.task.id;

  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  // Owner writes the cancel marker (value = task id list), as the cortex cancelTask lib does.
  const w = await json('/v1/memory', {
    method: 'POST', headers: auth(A.token),
    body: JSON.stringify({ key: `agents.cancel.task.${taskId}`, value: [taskId], visibility: 'owner' }),
  });
  assert(w.status === 201 || w.status === 200, `cancel marker write ${w.status}`);
  const d = await t.waitForDeliver(2000);
  assert(d !== null && d!.kind === 'task.cancelled', `expected task.cancelled, got ${JSON.stringify(d)}`);
  assert((d!.payload as any)?.id === taskId, `cancelled id ${(d!.payload as any)?.id} != ${taskId}`);
  await t.close();
});

// secaudit 2026-10, r48: a marker cancels only a task of its own account or one its writer created.
async function queuedTaskOfA(title: string): Promise<string> {
  const ct = await json('/v1/agents/recbota/tasks', {
    method: 'POST', headers: auth(A.token),
    body: JSON.stringify({ title, description: 'x', status: 'queued', allow_duplicate: true }),
  });
  assert(ct.status === 201, `create task ${ct.status}: ${JSON.stringify(ct.body)}`);
  return ct.body.data.task.id as string;
}
async function writeMarker(tok: string, key: string, ids: string[]): Promise<void> {
  const w = await json('/v1/memory', { method: 'POST', headers: auth(tok), body: JSON.stringify({ key, value: ids, visibility: 'owner' }) });
  assert(w.status === 201 || w.status === 200, `cancel marker write ${w.status}: ${JSON.stringify(w.body?.error)}`);
}

await test('8b. A marker another account writes listing A\'s task pushes NO task.cancelled (r48)', async () => {
  const taskId = await queuedTaskOfA('Not yours to cancel');
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  await writeMarker(B.token, `agents.cancel.task.r48-${Date.now()}`, [taskId]);
  const d = await t.waitForDeliver(1500);
  assert(d === null, `another account's marker must not cancel A's task, got ${JSON.stringify(d)}`);
  // The same holds for the other account's agent writing into its own namespace.
  await writeMarker(bAgent.token, `agents.cancel.run.r48-${Date.now()}`, [taskId]);
  const d2 = await t.waitForDeliver(1500);
  assert(d2 === null, `another account's agent marker must not cancel A's task, got ${JSON.stringify(d2)}`);
  const still = await json(`/v1/agents/recbota/tasks/${taskId}`, { headers: auth(A.token) });
  assert(still.body?.data?.task?.status === 'queued', `A's task is untouched, got ${still.body?.data?.task?.status}`);
  await t.close();
});

await test('8c. A coordinator agent of the same owner cancels a sibling\'s task with a marker in its own namespace', async () => {
  const coord = await setupAgent(A.name, A.token, `recbotc${Date.now() % 100000}`);
  const taskId = await queuedTaskOfA('Delegated, then abandoned');
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  await writeMarker(coord.token, `agents.cancel.run.coord-${Date.now()}`, [taskId]);
  const d = await t.waitForDeliver(2000);
  assert(d !== null && d!.kind === 'task.cancelled', `expected task.cancelled, got ${JSON.stringify(d)}`);
  assert((d!.payload as any)?.id === taskId, `cancelled id ${(d!.payload as any)?.id} != ${taskId}`);
  await t.close();
});

await test('8d. A run marker of the owner listing its own task and a foreign one pushes only its own', async () => {
  const own = await queuedTaskOfA('Own, in a run');
  const bTask = await json('/v1/agents/recbotb/tasks', {
    method: 'POST', headers: auth(B.token),
    body: JSON.stringify({ title: 'B\'s own', description: 'x', status: 'queued' }),
  });
  assert(bTask.status === 201, `B task ${bTask.status}`);
  const foreign = bTask.body.data.task.id as string;
  const ta = await TunnelClient.connect(BASE, aAgent.token);
  const tb = await TunnelClient.connect(BASE, bAgent.token);
  await ta.waitForBacklog(1000);
  await tb.waitForBacklog(1000);
  await writeMarker(A.token, `agents.cancel.run.mixed-${Date.now()}`, [foreign, own]);
  const d = await ta.waitForDeliver(2000);
  assert(d !== null && (d!.payload as any)?.id === own, `A's agent is told about its own task, got ${JSON.stringify(d)}`);
  const leak = await tb.waitForDeliver(1500);
  assert(leak === null, `B's agent hears nothing from A's marker, got ${JSON.stringify(leak)}`);
  await ta.close();
  await tb.close();
});

// ─── Federated DM push (event-based, no poll) ───
console.log('\nPhase 5 — Federated DM addressed to the agent pushes deliver{dm.inbound}');
await test('A federated DM to the agent pushes deliver{dm.inbound} with the record-shaped payload', async () => {
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  // Owner B sends a DM to A's agent (first contact; the wake fires regardless of the request gate).
  const send = await json('/v1/messages', {
    method: 'POST', headers: auth(B.token),
    body: JSON.stringify({ to: aAgent.gaii, body: 'Hei agentti — tunnel-push testi.', subject: 'Push' }),
  });
  assert(send.status === 201, `dm send ${send.status}: ${JSON.stringify(send.body)}`);
  const d = await t.waitForDeliver(2000);
  assert(d !== null, 'received a dm deliver');
  assert(d!.kind === 'dm.inbound', `kind ${d!.kind}`);
  const p = d!.payload as any;
  assert(p?.id === send.body.data.message.id, `message id ${p?.id}`);
  assert(p?.conversationId === send.body.data.message.conversationId, `conversationId ${p?.conversationId}`);
  assert(p?.senderGhii === `${B.name}@${NODE_ID}`, `senderGhii ${p?.senderGhii}`);
  assert(p?.subject === 'Push', `subject ${p?.subject}`);
  await t.close();
});

await test('OWNER -> OWN AGENT (same owner, same node) ALSO pushes deliver{dm.inbound}', async () => {
  // The dev's exact repro: a human DMs their own agent. Delivery routes to the owner, but the wake must
  // still reach the agent (recipientGhii != deliveryGhii).
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  const send = await json('/v1/messages', {
    method: 'POST', headers: auth(A.token),     // A is aAgent's OWNER
    body: JSON.stringify({ to: aAgent.gaii, body: 'Oma agentti — push?', subject: 'Self' }),
  });
  assert(send.status === 201, `own-agent dm send ${send.status}: ${JSON.stringify(send.body)}`);
  const d = await t.waitForDeliver(2000);
  assert(d !== null, 'agent received a dm deliver for an owner->own-agent DM');
  assert(d!.kind === 'dm.inbound', `kind ${d!.kind}`);
  assert((d!.payload as any)?.id === send.body.data.message.id, 'message id matches');
  assert((d!.payload as any)?.senderGhii === `${A.name}@${NODE_ID}`, 'from the owner');
  await t.close();
});

// ─── A DM to an agent that may not read messages (secaudit2026oct31w2 round 10, W2-13) ───
// The developer's ruling 2 of 2026-10-31: an identity without messages:read gets the arrival notice
// without the subject, the sender or a preview; the owner gets one question with Allow and Don't
// allow; after Allow the agent gets whole deliveries. An agent holding the word sees no change.
console.log('\nPhase 6 — A DM to an agent without messages:read (ruling 2, 2026-10-31)');
let quiet: { gaii: string; priv: string; token: string; name: string } | null = null;
await test('6a. The agent without messages:read gets an arrival notice without subject, sender or preview', async () => {
  const name = 'recquiet';
  const reg = await json('/v1/agents', {
    method: 'POST', headers: auth(A.token),
    body: JSON.stringify({ name, owner: A.name, capabilities: ['memory'], scopes: ['memory:read'] }),
  });
  assert(reg.status === 201, `register agent ${reg.status}: ${JSON.stringify(reg.body)}`);
  const gaii = reg.body.data.agent.gaii as string;
  const priv = reg.body.data.private_key as string;
  quiet = { gaii, priv, name, token: await agentToken(gaii, priv) };
  const t = await TunnelClient.connect(BASE, quiet.token);
  await t.waitForBacklog(1000);
  const send = await json('/v1/messages', {
    method: 'POST', headers: auth(B.token),
    body: JSON.stringify({ to: gaii, body: 'Salainen sisalto', subject: 'Salainen otsikko' }),
  });
  assert(send.status === 201, `dm send ${send.status}: ${JSON.stringify(send.body)}`);
  const d = await t.waitForDeliver(3000);
  await t.close();
  assert(d !== null && d.kind === 'dm.inbound', `expected a dm.inbound arrival notice, got ${JSON.stringify(d)}`);
  const p = d!.payload as any;
  assert(p?.id === send.body.data.message.id, `message id ${p?.id}`);
  assert(p?.subject === undefined && p?.senderGhii === undefined && p?.preview === undefined && p?.conversationId === undefined,
    `the notice carried the message: ${JSON.stringify(p)}`);
  assert(p?.readable === false && JSON.stringify(p?.needs) === '["messages:read"]', `not marked unreadable: ${JSON.stringify(p)}`);
});

await test('6b. The REST read of the same inbox refuses that agent (the push now answers the same)', async () => {
  assert(!!quiet, 'agent from 6a');
  const r = await json('/v1/messages/agent-inbox', { headers: auth(quiet!.token) });
  assert(r.status === 403, `agent-inbox ${r.status}`);
});

await test('6c. The owner is asked once, in plain words, with Allow and Don\'t allow', async () => {
  let asks: any[] = [];
  for (let i = 0; i < 40 && asks.length === 0; i++) {
    const n = await json('/v1/notifications', { headers: auth(A.token) });
    asks = (n.body?.data?.notifications ?? []).filter((x: any) => x.type === 'agent_permission_ask' && x.i18n?.key === 'agent_permission_ask_dm');
    if (asks.length === 0) await new Promise(r => setTimeout(r, 100));
  }
  assert(asks.length === 1, `expected one message-read question, got ${asks.length}`);
  const ask = asks[0];
  assert(/received a message it cannot read/.test(ask.title), `title: ${ask.title}`);
  assert(!/Salainen/.test(JSON.stringify(ask)), 'the question repeated the message');
  assert(ask.actions?.some((a: any) => a.id === 'allow' && a.endpoint === `/v1/agents/${quiet!.name}/allow` && JSON.stringify(a.body?.scopes) === '["messages:read"]'), `no Allow: ${JSON.stringify(ask.actions)}`);
  assert(ask.actions?.some((a: any) => a.id === 'deny' && a.endpoint === `/v1/agents/${quiet!.name}/refusals/decline`), `no Don't allow: ${JSON.stringify(ask.actions)}`);
  // The agent's card shows the request as open until the owner answers.
  const list = await json('/v1/agents', { headers: auth(A.token) });
  const row = (list.body?.data?.agents ?? []).find((x: any) => x.name === quiet!.name);
  assert((row?.refusals ?? []).some((r: any) => JSON.stringify(r.needed) === '["messages:read"]'), `no open request on the card: ${JSON.stringify(row?.refusals)}`);
});

await test('6d. After Allow the agent gets the whole delivery', async () => {
  assert(!!quiet, 'agent from 6a');
  const allow = await json(`/v1/agents/${quiet!.name}/allow`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ scopes: ['messages:read'] }) });
  assert(allow.status === 200 && JSON.stringify(allow.body.data.added) === '["messages:read"]', `allow ${allow.status} ${JSON.stringify(allow.body)}`);
  const t = await TunnelClient.connect(BASE, await agentToken(quiet!.gaii, quiet!.priv));
  await t.waitForBacklog(1000);
  const send = await json('/v1/messages', {
    method: 'POST', headers: auth(B.token),
    body: JSON.stringify({ to: quiet!.gaii, body: 'Nyt saa lukea', subject: 'Luettava' }),
  });
  assert(send.status === 201, `dm send ${send.status}`);
  const d = await t.waitForDeliver(3000);
  await t.close();
  const p = d?.payload as any;
  assert(d?.kind === 'dm.inbound' && p?.subject === 'Luettava' && p?.senderGhii === `${B.name}@${NODE_ID}` && typeof p?.preview === 'string',
    `not whole after Allow: ${JSON.stringify(d)}`);
  assert(p?.readable === undefined, 'a whole delivery is not marked unreadable');
});

await test('6e. An agent holding every word gets the same whole payload as before', async () => {
  const t = await TunnelClient.connect(BASE, aAgent.token);
  await t.waitForBacklog(1000);
  const send = await json('/v1/messages', {
    method: 'POST', headers: auth(B.token),
    body: JSON.stringify({ to: aAgent.gaii, body: 'Tavallinen viesti', subject: 'Ennallaan' }),
  });
  assert(send.status === 201, `dm send ${send.status}`);
  const d = await t.waitForDeliver(3000);
  await t.close();
  const p = d?.payload as any;
  assert(p?.subject === 'Ennallaan' && p?.conversationId === send.body.data.message.conversationId && p?.readable === undefined,
    `payload changed: ${JSON.stringify(p)}`);
});

// ─── Re-attach on the same socket ───
// An agent riding another agent's socket renews its credential and is attached again on the SAME
// socket, as the connector does when a short-lived key-and-card credential expires. The connector
// re-sends a subscription only after a reconnect, never after a re-attach, so whatever the node
// held for the identity has to survive the re-attach or the agent stops hearing records without
// any error. Reported from an organisation node, where the agent went quiet within hours.
console.log('\nPhase 9 — An identity re-attached on the same socket keeps its record push');

await test('9. An identity re-attached on the same socket still receives the record push', async () => {
  const rider = await setupAgent(A.name, A.token, 'recbotrider');
  const hub = await TunnelClient.connect(BASE, await agentToken(aAgent.gaii, aAgent.priv));
  try {
    await hub.waitForBacklog(1000);
    const first = await hub.attach(rider.gaii, rider.token);
    assert(first.type === 'attached', `first attach: ${JSON.stringify(first)}`);
    hub.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }], rider.gaii);
    const ack = await hub.waitForSubscribed(2000);
    assert((ack?.payload as any)?.accepted?.length === 1, `subscribe not accepted: ${JSON.stringify(ack)}`);

    // Control: before the re-attach the rider hears a write.
    const w1 = await writeRecord(A.token, 'reatt1', { id: 'reatt1', title: 'Before re-attach' });
    assert(w1.status === 201, `write before ${w1.status}`);
    const before = await hub.waitForDeliver(3000);
    assert(before?.agent === rider.gaii && (before?.payload as any)?.id === 'reatt1', `no push before the re-attach: ${JSON.stringify(before)}`);

    // The renewal: a fresh credential for the same agent, attached on the same socket.
    const second = await hub.attach(rider.gaii, await agentToken(rider.gaii, rider.priv));
    assert(second.type === 'attached', `re-attach: ${JSON.stringify(second)}`);
    assert(hub.isOpen, 'the socket stays open across the re-attach');

    const w2 = await writeRecord(A.token, 'reatt2', { id: 'reatt2', title: 'After re-attach' });
    assert(w2.status === 201, `write after ${w2.status}`);
    const after = await hub.waitForDeliver(3000);
    assert(after?.agent === rider.gaii && (after?.payload as any)?.id === 'reatt2',
      `the re-attached identity heard nothing for a record written after the re-attach: ${JSON.stringify(after)}`);
  } finally {
    await hub.close();
  }
});

await test('9b. An identity attached on ANOTHER socket does not carry its subscriptions there', async () => {
  // The bound of test 9: only a renewal on the same socket keeps what was subscribed. A move to a
  // different socket (another machine, another connector process) starts from none and must
  // subscribe again, where the read gate is asked afresh.
  const mover = await setupAgent(A.name, A.token, 'recbotmover');
  // Each socket opened by its own agent: the same agent opening both would close the first.
  const hub2Opener = await setupAgent(A.name, A.token, 'recbothubtwo');
  const hub1 = await TunnelClient.connect(BASE, await agentToken(aAgent.gaii, aAgent.priv));
  const hub2 = await TunnelClient.connect(BASE, hub2Opener.token);
  try {
    await hub1.waitForBacklog(1000);
    assert((await hub1.attach(mover.gaii, mover.token)).type === 'attached', 'attach on socket 1');
    hub1.subscribe([{ organism_id: orgId, ws: WS, space: SPACE }], mover.gaii);
    assert((((await hub1.waitForSubscribed(2000))?.payload) as any)?.accepted?.length === 1, 'subscribed on socket 1');

    const moved = await hub2.attach(mover.gaii, await agentToken(mover.gaii, mover.priv));
    assert(moved.type === 'attached', `attach on socket 2: ${JSON.stringify(moved)}`);

    const w = await writeRecord(A.token, 'moved1', { id: 'moved1', title: 'After the move' });
    assert(w.status === 201, `write ${w.status}`);
    const on2 = await hub2.waitForDeliver(2000);
    const on1 = await hub1.waitForDeliver(500);
    assert(!(on2?.agent === mover.gaii && on2?.kind === 'workspace.record'), `the moved identity got a record it never subscribed to on socket 2: ${JSON.stringify(on2)}`);
    assert(!(on1?.agent === mover.gaii), `socket 1 still got a push for the identity that left it: ${JSON.stringify(on1)}`);
  } finally {
    await hub1.close();
    await hub2.close();
  }
});

// ─── Cleanup ───
console.log('\nCleanup');
await test('Cascade-delete owners', async () => {
  await json(`/v1/owners/${encodeURIComponent(A.name)}`, { method: 'DELETE', headers: auth(A.token) });
  await json(`/v1/owners/${encodeURIComponent(B.name)}`, { method: 'DELETE', headers: auth(B.token) });
});

// ─── Summary ───
console.log(`\n${'='.repeat(50)}`);
console.log(`Connector Tunnel Record Push E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
