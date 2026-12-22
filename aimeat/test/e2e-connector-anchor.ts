/**
 * @file test/e2e-connector-anchor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A connector's anchor (services/agent/anchor.ts; crewfive recommendation 09), with the
 *   real connector: `aimeat connect anchor` makes it and keeps its key, `aimeat connect serve --http`
 *   starts with the anchor alone, and an agent the owner approves is taken on through it with no
 *   working agent holding agent:write. Covered, each read back: only the owner in person makes one
 *   (an agent and a malformed key are refused and nothing is made); the anchor's own token does only
 *   its two things (it reads the agent list, which leaves it out, and is refused a memory write);
 *   work for it is refused (a task, a message); the computer's row lists it under `anchors`; the
 *   owner deletes it like an agent.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-connector-anchor
 * @version-history
 *   2026-12-22 — The daemon's start is awaited with waitForDaemon (test/helpers/wait-for-daemon.ts) before its row is read.
 *   2026-12-21 — Initial (crewfive recommendation 09).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { waitForDaemon } from './helpers/wait-for-daemon.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { mintAgentToken } from '../src/cli/connect/agent-key.js';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const stamp = Date.now();
const home = resolve(process.cwd(), `test/.tmp-anchor-home-${stamp}`);
const ANCHOR = 'connector-anchor';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

let A: RegisteredOwner;
let daemon: ChildProcess | null = null;
let out = '';
let anchorToken = '';

/**
 * The anchor's token from its key, as the connector mints it. A network failure is tried again, as the
 * daemon tries again (cli/connect/agent-key.ts resolveToken throws and the tunnel retries): seen once
 * as "fetch failed" on lane 0 of a four-lane run on 2026-12-21, and never alone. A refusal is not retried.
 */
async function mintFromKey(key: Parameters<typeof mintAgentToken>[1]): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try { return (await mintAgentToken(BASE, key)).token; } catch (err) {
      if (attempt >= 3 || !String(err).includes('fetch failed')) throw err;
      await sleep(500);
    }
  }
}

const agentsOf = async (token: string) => ((await json(`/v1/agents?owner=${A.name}`, { headers: auth(token) })).body?.data?.agents ?? []) as any[];
const connectors = async () => ((await json('/v1/agents/v2/connectors', { headers: auth(A.token) })).body?.data?.connectors ?? []) as any[];

console.log('\n=== A connector\'s anchor ===\n');

let OP: RegisteredOwner;

await test('setup: an owner', async () => {
  OP = await registerOwner(BASE, `anop${stamp}`);   // the node's operator, so A is a plain owner
  A = await registerOwner(BASE, `ana${stamp}`);
});

await test('with agents.operator_anchors off (the default), the operator cannot make a person\'s anchor or move their agents', async () => {
  // The routes for the operator's side are proven with the switch on in e2e-operator-anchor.ts.
  const refused1 = await json(`/v1/admin/owners/${A.name}/connector-anchor`, { method: 'POST', headers: auth(OP.token), body: JSON.stringify({ public_key: 'A'.repeat(43) }) });
  expectRefusal(refused1, 403, 'OPERATOR_ANCHORS_OFF');
  const refused2 = await json(`/v1/admin/owners/${A.name}/agents/migrate`, { method: 'POST', headers: auth(OP.token), body: JSON.stringify({ agents: ['concierge'] }) });
  expectRefusal(refused2, 403, 'OPERATOR_ANCHORS_OFF');
  // With the switch off an admin password is not compared at all: any one gets the same refusal.
  const pwOff = { 'X-Admin-Password': `not-the-password-${stamp}` };
  const refused3 = await json(`/v1/admin/owners/${A.name}/connector-anchor`, { method: 'POST', headers: pwOff, body: JSON.stringify({ public_key: 'A'.repeat(43) }) });
  expectRefusal(refused3, 403, 'OPERATOR_ANCHORS_OFF');
  const refused4 = await json(`/v1/admin/owners/${A.name}/agents/migrate`, { method: 'POST', headers: pwOff, body: JSON.stringify({ agents: ['concierge'] }) });
  expectRefusal(refused4, 403, 'OPERATOR_ANCHORS_OFF');
  const all = await json('/v1/admin/agents?limit=500', { headers: auth(OP.token) });
  assert(all.status === 200, `the operator's agent list: ${all.status}`);
  assert(!((all.body?.data?.agents ?? []) as any[]).some((a) => String(a.gaii ?? '').includes(`#${A.name}@`)),
    `read back: no agent or anchor was made for the person: ${JSON.stringify((all.body?.data?.agents ?? []).map((a: any) => a.gaii)).slice(0, 300)}`);
});

await test('only the owner in person makes an anchor, with a well-formed key; a refusal makes nothing', async () => {
  const seat = await makeAgent(BASE, A, ['*'], `anseat${stamp}`);
  const byAgent = await json('/v1/agents/v2/anchor', { method: 'POST', headers: auth(seat.token), body: JSON.stringify({ name: 'by-agent', public_key: 'A'.repeat(43) }) });
  assert(byAgent.status === 403, `an agent made an anchor: ${byAgent.status} ${JSON.stringify(byAgent.body?.error)}`);
  const refused3 = await json('/v1/agents/v2/anchor', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'bad-key', public_key: 'not-a-key' }) });
  expectRefusal(refused3, 400, 'INVALID_INPUT');
  const names = (await agentsOf(A.token)).map((a) => a.name);
  assert(!names.includes('by-agent') && !names.includes('bad-key'), `nothing was made: ${names.join(',')}`);
});

await test('aimeat connect anchor makes it and keeps its key here; the agent list leaves it out', async () => {
  // The owner's token from a file, as the command takes it, so it is not on the command line.
  mkdirSync(home, { recursive: true });
  const tokenFile = join(home, 'owner-token.txt');
  writeFileSync(tokenFile, A.token, 'utf-8');
  // An async spawn, not spawnSync: a blocked event loop misses the node closing an idle keep-alive
  // socket, and the next fetch then fails on it ("fetch failed") when the command runs long.
  const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(process.execPath, [...nodeEntryArgs(), 'connect', 'anchor', '--url', BASE, '--owner', A.name, '--owner-token-file', tokenFile], {
      cwd: process.cwd(), env: { ...process.env, AIMEAT_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => { stdout += d; });
    child.stderr?.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on('close', (status) => { clearTimeout(timer); done({ status, stdout, stderr }); });
  });
  rmSync(tokenFile, { force: true });
  assert(r.status === 0, `connect anchor: ${r.status}\n${r.stdout}\n${r.stderr}`);
  const keyFile = join(home, 'keys', `${ANCHOR}@${A.name}.key`);
  assert(existsSync(keyFile), `no key file at ${keyFile}`);
  assert(!(await agentsOf(A.token)).some((a) => a.name === ANCHOR), 'the owner\'s agent list leaves the anchor out');
  const key = JSON.parse(readFileSync(keyFile, 'utf-8'));
  anchorToken = await mintFromKey(key);
  assert(anchorToken.length > 20, 'the anchor mints a token from its own key');
});

await test('the anchor\'s token reads the agent list and nothing more: a memory write is refused', async () => {
  const list = await json(`/v1/agents?owner=${A.name}`, { headers: auth(anchorToken) });
  assert(list.status === 200 && !(list.body.data.agents as any[]).some((a) => a.name === ANCHOR), `agent:read: ${list.status} ${JSON.stringify(list.body?.error)}`);
  const write = await json('/v1/memory', { method: 'POST', headers: auth(anchorToken), body: JSON.stringify({ key: 'anchor.probe', value: { x: 1 } }) });
  assert(write.status === 403, `the anchor wrote memory: ${write.status} ${JSON.stringify(write.body?.error)}`);
  const node = A.ghii.split('@')[1];
  const read = await json(`/v1/memory/${encodeURIComponent(`${ANCHOR}#${A.name}@${node}`)}/anchor.probe`, { headers: auth(A.token) });
  assert(read.status === 404, `read back: nothing was written (${read.status})`);
});

await test('work for the anchor is refused: a task and a message', async () => {
  const refused4 = await json(`/v1/agents/${ANCHOR}/tasks`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ title: 'Do something', description: 'Anything at all.' }) });
  expectRefusal(refused4, 409, 'AGENT_IS_ANCHOR');
  const refused5 = await json(`/v1/agents/${ANCHOR}/messages`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ direction: 'inbound', content: 'Hello' }) });
  expectRefusal(refused5, 409, 'AGENT_IS_ANCHOR');
  const tasks = await json(`/v1/agents/${ANCHOR}/tasks`, { headers: auth(A.token) });
  assert(((tasks.body?.data?.tasks ?? []) as any[]).length === 0, `read back: no task was filed (${JSON.stringify(tasks.body?.data)?.slice(0, 120)})`);
});

await test('no agent can tag itself an anchor or untag one: the tag is the anchor route\'s alone', async () => {
  // Found by the change prover on 2026-12-21: an agent tagged itself, left its owner's list and could
  // not be narrowed. Its own tags and the owner's both refuse the tag now.
  const seat = await makeAgent(BASE, A, ['*'], `antag${stamp}`.slice(0, 30));
  const refused6 = await json(`/v1/agents/${seat.name}/tags`, { method: 'PATCH', headers: auth(seat.token), body: JSON.stringify({ tags: ['connector.anchor'] }) });
  expectRefusal(refused6, 409, 'ANCHOR_TAG_RESERVED');
  const refused7 = await json(`/v1/agents/${ANCHOR}/tags`, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ tags: [] }) });
  expectRefusal(refused7, 409, 'ANCHOR_TAG_RESERVED');
  assert((await agentsOf(A.token)).some((a) => a.name === seat.name), 'read back: the agent is still on its owner\'s list');
});

await test('the anchor\'s permission list does not change on any route: configure is refused too', async () => {
  const seat = await makeAgent(BASE, A, ['*', 'agent:permissions', 'agent:permissions-add'], `ancfg${stamp}`.slice(0, 30));
  const refused8 = await json(`/v1/agents/${ANCHOR}/configure`, { method: 'POST', headers: auth(seat.token), body: JSON.stringify({ scopes: ['agent:enrol', 'agent:read', 'memory:read'] }) });
  expectRefusal(refused8, 409, 'AGENT_IS_ANCHOR');
  const minted = await mintFromKey(JSON.parse(readFileSync(join(home, 'keys', `${ANCHOR}@${A.name}.key`), 'utf-8')));
  // Read back: the node signs a fresh token's scopes from the anchor's record, so they are the record's.
  const claims = JSON.parse(Buffer.from(minted.split('.')[1] ?? '', 'base64url').toString('utf8'));
  assert(JSON.stringify(claims.scopes) === JSON.stringify(['agent:enrol', 'agent:read']), `read back: the anchor's record still holds its two words (${JSON.stringify(claims.scopes)})`);
  const read = await json('/v1/memory', { headers: auth(minted) });
  assert(read.status === 403, `and a fresh anchor token still cannot read memory (${read.status})`);
});

await test('the anchor keeps its two permissions: widening them is refused', async () => {
  const refused9 = await json(`/v1/agents/${ANCHOR}/allow`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ scopes: ['memory:write'] }) });
  expectRefusal(refused9, 409, 'AGENT_IS_ANCHOR');
  const minted = await mintFromKey(JSON.parse(readFileSync(join(home, 'keys', `${ANCHOR}@${A.name}.key`), 'utf-8')));
  const write = await json('/v1/memory', { method: 'POST', headers: auth(minted), body: JSON.stringify({ key: 'anchor.probe2', value: { x: 1 } }) });
  assert(write.status === 403, `read back: a fresh anchor token still cannot write memory (${write.status})`);
});

await test('the connector starts with the anchor alone, and its row lists it under anchors', async () => {
  daemon = spawn(process.execPath, [...nodeEntryArgs(), 'connect', 'serve', '--http'], { cwd: process.cwd(), env: { ...process.env, AIMEAT_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  daemon.stdout?.on('data', (d) => { out += d; });
  daemon.stderr?.on('data', (d) => { out += d; });
  await waitForDaemon(daemon, home, () => out);
  let row: any = null;
  for (let i = 0; i < 200 && !row; i++) {
    await sleep(150);
    row = (await connectors()).find((c) => c.online && (c.anchors ?? []).includes(ANCHOR)) ?? null;
  }
  assert(!!row, `no connector online holding the anchor\n${out.slice(-1500)}`);
  assert(!(row.agents as string[]).includes(ANCHOR), `the anchor is not one of its agents: ${JSON.stringify(row.agents)}`);
  // The local copy a runtime reads with no node call: its config says so, and its serve.json row does.
  assert(/^anchor: true$/m.test(readFileSync(join(home, 'agents', A.name, ANCHOR, 'config.yaml'), 'utf-8')), 'the anchor\'s config says anchor: true');
  const served = JSON.parse(readFileSync(join(home, 'serve.json'), 'utf-8'));
  const mine = (served.agents as any[]).find((a) => a.agent === ANCHOR);
  assert(mine?.anchor === true, `serve.json marks the anchor's row: ${JSON.stringify(mine)}`);
});

await test('an agent the owner approves is taken on through the anchor, with no working agent holding agent:write', async () => {
  const name = `taken${stamp}`.slice(0, 30);
  const p = await json('/v1/agents/v2/agent-proposals', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name, purpose: 'Taken on through the anchor.', scopes: ['memory:read'], crew_file: true }) });
  assert(p.status === 201, `propose: ${p.status} ${JSON.stringify(p.body?.error)}`);
  const ok = await json(`/v1/agents/v2/agent-proposals/${p.body.data.proposal.id}/approve`, { method: 'POST', headers: auth(A.token), body: '{}' });
  assert(ok.status === 200 && ok.body.data.attached === true, `approve: ${ok.status} ${JSON.stringify(ok.body?.data?.attach_problem ?? ok.body?.error)}`);
  assert(existsSync(join(home, 'keys', `${name}@${A.name}.key`)), 'the connector keeps the new agent\'s key');
  const row = (await connectors()).find((c) => (c.anchors ?? []).includes(ANCHOR));
  assert((row?.agents ?? []).includes(name), `read back: the computer holds the new agent (${JSON.stringify(row?.agents)})`);
  // The agent taken on is a worker: its serve.json row carries no anchor mark.
  let taken: any = null;
  for (let i = 0; i < 40 && !taken; i++) {
    taken = (JSON.parse(readFileSync(join(home, 'serve.json'), 'utf-8')).agents as any[]).find((a) => a.agent === name) ?? null;
    if (!taken) await sleep(150);
  }
  assert(taken && taken.anchor === undefined, `the new agent's serve.json row is not marked an anchor: ${JSON.stringify(taken)}`);
});

await test('the owner deletes the anchor like an agent, and the row no longer lists it', async () => {
  const del = await json(`/v1/agents/${ANCHOR}`, { method: 'DELETE', headers: auth(A.token) });
  assert(del.status === 200 || del.status === 204, `delete: ${del.status} ${JSON.stringify(del.body?.error)}`);
  let still = true;
  for (let i = 0; i < 40 && still; i++) {
    await sleep(150);
    still = (await connectors()).some((c) => (c.anchors ?? []).includes(ANCHOR));
  }
  assert(!still, 'the anchor is still listed on a computer');
});

// The cast: the compiler cannot see the assignment inside a test callback and narrows to null.
(daemon as ChildProcess | null)?.kill();
await sleep(300);
try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
finish();
