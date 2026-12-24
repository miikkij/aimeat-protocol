/**
 * @file test/e2e-usage-watch-steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E of the usage watch's steps (services/usage-watch/steps.ts) on a node of the suite's
 *   own in live mode, with the demo node's steps taken by itself (mark, slow, block_source; decision 2
 *   of 2026-12-17). Brief doc-mxrekv1s9tr8, E1 to E7 and F9; acceptance criterion 4. Simulated attacks
 *   (test/helpers/attack-sim.ts) trigger each step, and each step's effect is read back:
 *   - Password guessing from a network with no account behind it blocks the network at once: an
 *     unsigned request from it is refused, a signed-in person on the same network passes (E5), another
 *     network passes; lifting it lets the network in again (E4).
 *   - Scanning slows the network: a request from it waits about two seconds.
 *   - Probing other people's data with an account proposes to limit that account; nothing holds until
 *     the operator approves. Approved, the account's writes are refused on REST and MCP while its reads
 *     and its export stay open (E5); the person is told, reads the step and asks for a review; the
 *     operator hears of it and answers; lifting it restores the writes and the person is told (E6, E4).
 *   - An agent probing its permissions gets a proposal to stop it; approved, the agent is stopped, and
 *     lifted it starts again.
 *   - An outside tool's request (F9) holds at once only for a step the watch may take by itself; the
 *     same over the node MCP and the CLI handler. An operator's account is never a target, the node's
 *     own loopback is never blocked, and a person cannot read or ask about another person's step.
 *   - In shadow mode a finding lists what live mode would do and no step holds anyone.
 *   - A flag a moderator upholds tells the content's owner why and how to appeal (E6).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=usage-watch-steps
 * @version-history
 *   v1.0.2 — 2026-12-24 — The node's port is in the suites' fixed band; it was the runner's port plus 7002.
 *     1 waits for the mark, and 11 reads the steps of its own finding: each step is a background write,
 *     and on a loaded machine one of another finding landed between the two counts.
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 *   v1.0.1 — 2026-12-17 — 9b: an agent its owner stopped stays stopped when a stop step ends; 9c: a blocked act in another letter case, and an actor outside the step's account (change-prover findings).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { crossAccessProbing, hit, passwordGuessing, pathScanning, type Sim } from './helpers/attack-sim.js';
import { assert, expectRefusal, finish, test } from './helpers/harness.js';

// Its own port, in the suites' fixed band (scripts/check-suite-ports.ts).
const PORT = process.env.E2E_USAGE_WATCH_STEPS_PORT ?? '29203';
const BASE = `http://localhost:${PORT}`;
const NODE_ID = 'aimeat-local-001-dev';
const LOG = join(mkdtempSync(join(tmpdir(), 'aimeat-usage-watch-steps-')), 'auth-failures.log');
const stamp = Date.now().toString(36).slice(-5);
const sim: Sim = { base: BASE, ua: 'attack-sim/1.0' };

/** Whether a request was turned away by a network block. */
const blocked = (r: { body: any }) => r.body?.error?.code === 'SOURCE_BLOCKED';
const short = (v: unknown) => (JSON.stringify(v) ?? String(v)).slice(0, 600);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function api(path: string, token: string | null, opts: { method?: string; body?: unknown; ip?: string } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: {
      'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.ip ? { 'X-Forwarded-For': opts.ip } : {}),
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  let body: any; try { body = JSON.parse(text); } catch { body = { _raw: text }; }
  return { status: res.status, body };
}
const setConfig = (token: string, changes: Array<{ path: string; value: unknown }>) => api('/v1/admin/config', token, { method: 'PUT', body: { changes } });

async function waitFor<T>(read: () => Promise<T | undefined>, ms = 5000): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v !== undefined || Date.now() > end) return v;
    await sleep(150);
  }
}
const stepsNow = async (token: string, status?: string): Promise<any[]> =>
  (await api(`/v1/admin/usage-watch/steps${status ? `?status=${status}` : ''}`, token)).body.data?.steps ?? [];
const stepOf = (token: string, pred: (s: any) => boolean, status?: string) => waitFor(async () => (await stepsNow(token, status)).find(pred));
const notificationsOf = async (token: string) => JSON.stringify((await api('/v1/notifications?limit=100', token)).body);

async function startNode(): Promise<ChildProcess> {
  const db = await ownNodeDb(`usage-watch-steps-${PORT}`);
  const env = {
    ...process.env, ...db.env, AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: NODE_ID,
    AIMEAT_TRUST_PROXY: 'loopback', AIMEAT_AUTH_LOG_PATH: LOG,
    AIMEAT_LOGIN_TARPIT_ENABLED: 'true', AIMEAT_LOGIN_TARPIT_STEP_MS: '50', AIMEAT_LOGIN_TARPIT_MAX_DELAY_MS: '200',
    AIMEAT_LOGIN_TARPIT_BLOCK_AFTER: '40', AIMEAT_LOGIN_RATE_LIMIT_MAX: '30', AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '30',
    AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000',
    AIMEAT_USAGE_WATCH: 'live', AIMEAT_USAGE_WATCH_AUTO_STEPS: 'mark,slow,block_source',
    AIMEAT_IP_PRECISION_V4: '24', AIMEAT_IP_PRECISION_V6: '48', AIMEAT_SIEM_SYSLOG: '', AIMEAT_SIEM_WEBHOOK_URL: '',
  };
  const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
  return waitForServer(child, BASE, { label: 'the usage watch steps node' });
}

let operator!: RegisteredOwner, mallory!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let opAgent!: McpAgent, malloryAgent!: McpAgent;
let suspendId = '';

async function main() {
  const server = await startNode();
  console.log('\n=== The usage watch: steps on simulated attacks ===\n');
  try {
    await test('Setup: the operator, an attacker with an account, two other people, and agents', async () => {
      operator = await registerOwner(BASE, `usop${stamp}`);
      assert(operator.roles.includes('operator'), 'the first account is the operator');
      mallory = await registerOwner(BASE, `usma${stamp}`);
      bob = await registerOwner(BASE, `usbo${stamp}`);
      carol = await registerOwner(BASE, `usca${stamp}`);
      opAgent = await makeAgent(BASE, operator, ['operator:admin'], `usopa${stamp}`);
      malloryAgent = await makeAgent(BASE, mallory, ['memory:read', 'memory:write'], `usmaa${stamp}`);
    });

    console.log('\nA network with no account behind it (taken by itself)');
    await test('1. Password guessing blocks its network at once: unsigned requests refused, a signed-in person passes, another network passes', async () => {
      await passwordGuessing(sim, '203.0.113.9', `ghost${stamp}`, 9);
      const s = await stepOf(operator.token, x => x.kind === 'block_source' && x.target.source === '203.0.113.0/24' && x.status === 'active');
      assert(s && s.via === 'policy' && s.until, `the block holds: ${short(await stepsNow(operator.token))}`);
      // Each step of a finding is its own background write, so the mark can land after the block.
      const mark = await stepOf(operator.token, x => x.kind === 'mark' && x.finding === s.finding && x.status === 'active');
      assert(mark?.status === 'active', `the finding is marked too: ${short(mark)}`);
      const unsigned = await hit(sim, '/v1/catalogue/search?q=x', { ip: '203.0.113.50' });
      expectRefusal(unsigned, 403, 'SOURCE_BLOCKED');
      const signedIn = await api('/v1/memory?limit=1', bob.token, { ip: '203.0.113.50' });
      assert(signedIn.status === 200, `a signed-in person on the same network reads their data: ${signedIn.status}`);
      const other = await hit(sim, '/v1/catalogue/search?q=x', { ip: '198.51.100.77' });
      assert(!blocked(other), 'another network passes');
      // The finding names the steps it got.
      const f = (await api(`/v1/admin/usage-watch/findings/${s.finding}`, operator.token)).body.data.finding;
      assert(f.steps?.some((p: any) => p.kind === 'block_source' && p.auto && p.step === s.id), `the finding lists its steps: ${short(f.steps)}`);
    });

    await test('2. Lifting the block lets the network in again (E4)', async () => {
      const s = (await stepsNow(operator.token, 'active')).find(x => x.kind === 'block_source' && x.target.source === '203.0.113.0/24');
      const r = await api(`/v1/admin/usage-watch/steps/${s.id}/decide`, operator.token, { body: { decision: 'lift' } });
      assert(r.status === 200 && r.body.data.step.status === 'lifted', `lift: ${r.status} ${short(r.body)}`);
      const again = await hit(sim, '/v1/catalogue/search?q=x', { ip: '203.0.113.51' });
      assert(!blocked(again), `the network passes: ${again.status}`);
      const twice = await api(`/v1/admin/usage-watch/steps/${s.id}/decide`, operator.token, { body: { decision: 'lift' } });
      assert(twice.status === 409, `a lifted step cannot be lifted again: ${twice.status}`);
    });

    await test('3. Scanning slows its network: a request from it waits about two seconds', async () => {
      await pathScanning(sim, '45.33.1.9', 25);
      const s = await stepOf(operator.token, x => x.kind === 'slow' && x.target.source === '45.33.1.0/24' && x.status === 'active');
      assert(s && s.delay_ms === 2000, `the slow step holds: ${short(s)}`);
      const t0 = Date.now();
      await hit(sim, '/v1/catalogue/search?q=x', { ip: '45.33.1.20' });
      const waited = Date.now() - t0;
      const t1 = Date.now();
      await hit(sim, '/v1/catalogue/search?q=x', { ip: '192.0.2.20' });
      const normal = Date.now() - t1;
      assert(waited >= 1800 && normal < 1500, `waited ${waited} ms on the network, ${normal} ms elsewhere`);
      await api(`/v1/admin/usage-watch/steps/${s.id}/decide`, operator.token, { body: { decision: 'lift' } });
    });

    console.log('\nAn account: proposed, approved by a person, and its reading kept');
    await test('4. Probing other people\'s data proposes to limit the account; nothing holds before approval', async () => {
      await crossAccessProbing(sim, mallory.token);
      const s = await stepOf(operator.token, x => x.kind === 'suspend' && x.target.account === mallory.ghii);
      assert(s && s.status === 'proposed', `a proposal: ${short(s)}`);
      suspendId = s.id;
      const write = await api('/v1/memory', mallory.token, { body: { key: `before.${stamp}`, value: { n: 1 } } });
      assert(write.status === 201, `a proposal holds nothing: ${write.status} ${short(write.body)}`);
      assert((await notificationsOf(operator.token)).includes('usage_watch_step_proposed'), 'the operator is told of the proposal');
    });

    await test('5. Approved, the account cannot write on REST or MCP, and keeps reading and its export (E5)', async () => {
      const r = await api(`/v1/admin/usage-watch/steps/${suspendId}/decide`, operator.token, { body: { decision: 'approve' } });
      assert(r.status === 200 && r.body.data.step.status === 'active' && r.body.data.step.until, `approve: ${r.status} ${short(r.body)}`);
      const write = await api('/v1/memory', mallory.token, { body: { key: `after.${stamp}`, value: { n: 2 } } });
      expectRefusal(write, 403, 'ACCOUNT_LIMITED');
      const read = await api(`/v1/memory/before.${stamp}`, mallory.token);
      assert(read.status === 200, `the person reads their data: ${read.status}`);
      const exp = await api(`/v1/owners/${mallory.name}/exports`, mallory.token, { body: {} });
      // The export route answers its own words (a plan, a job, or a reason it cannot start now), never the limit.
      const expCode: string | undefined = exp.body?.error?.code;
      assert(expCode !== 'ACCOUNT_LIMITED', `the export stays open: ${exp.status} ${short(exp.body)}`);
      const s = await openSession(BASE, malloryAgent.token, 'e2e-usage-watch-steps');
      const mcpWrite = await callTool(s, 'aimeat_memory_write', { key: `mcp.${stamp}`, value: { n: 3 } });
      assert(mcpWrite.isError && /^ACCOUNT_LIMITED: /.test(mcpWrite.text), `an MCP write is refused: ${mcpWrite.text.slice(0, 200)}`);
      // A read-only tool stays open (the agent's own list; reading the owner's private record is a
      // separate permission this agent does not hold).
      const mcpRead = await callTool(s, 'aimeat_memory_list', {});
      assert(!mcpRead.isError, `an MCP read works: ${mcpRead.text.slice(0, 200)}`);
      // Nothing was written by the refused calls.
      assert((await api(`/v1/memory/after.${stamp}`, mallory.token)).status === 404, 'the refused write left nothing');
    });

    await test('6. The person is told, reads the step on REST and MCP, and asks for a review; the operator hears and answers (E6)', async () => {
      assert((await notificationsOf(mallory.token)).includes('usage_watch_step_started'), 'the person is told');
      const mine = await api('/v1/usage-watch/mine', mallory.token);
      assert(mine.status === 200 && mine.body.data.steps.some((x: any) => x.id === suspendId && x.kind === 'suspend' && x.status === 'active'), `the person reads the step: ${short(mine.body)}`);
      // And what the watch recorded about the account (G6), without evidence or anyone else's address.
      const probing = mine.body.data.findings.find((x: any) => x.title && x.reason && x.class === 'attack');
      assert(probing && !('evidence' in probing) && !('source' in probing) && !('related' in probing), `the person's own findings: ${short(mine.body.data.findings)}`);
      assert(!JSON.stringify((await api('/v1/usage-watch/mine', carol.token)).body.data.findings).includes(probing.id), 'another person does not see them');
      const s = await openSession(BASE, malloryAgent.token, 'e2e-usage-watch-steps-mine');
      const viaMcp = await callTool(s, 'aimeat_usage_watch_mine', {});
      assert(!viaMcp.isError && viaMcp.data.steps.some((x: any) => x.id === suspendId), `and over MCP: ${viaMcp.text.slice(0, 200)}`);
      const ask = await callTool(s, 'aimeat_usage_watch_mine', { action: 'review', id: suspendId, note: 'I was testing my own app and hit the wrong paths.' });
      assert(!ask.isError && ask.data.step.review.note.startsWith('I was testing'), `review over MCP: ${ask.text.slice(0, 200)}`);
      const twice = await api(`/v1/usage-watch/mine/${suspendId}/review`, mallory.token, { body: { note: 'again' } });
      assert(twice.status === 409, `one open request at a time: ${twice.status}`);
      assert((await notificationsOf(operator.token)).includes('usage_watch_review_requested'), 'the operator hears of the request');
      const ans = await api(`/v1/admin/usage-watch/steps/${suspendId}/decide`, operator.token, { body: { decision: 'answer', answer: 'Thank you; we lift the limit today.' } });
      assert(ans.status === 200 && ans.body.data.step.review.answer.startsWith('Thank you'), `answer: ${short(ans.body)}`);
      assert((await notificationsOf(mallory.token)).includes('usage_watch_step_answered'), 'the person reads the answer');
    });

    await test('7. Another person cannot read or ask about the step, and an operator account is never a target', async () => {
      const other = await api(`/v1/usage-watch/mine/${suspendId}/review`, carol.token, { body: { note: 'not mine' } });
      assert(other.status === 404, `another person: ${other.status}`);
      assert(!JSON.stringify((await api('/v1/usage-watch/mine', carol.token)).body).includes(suspendId), 'and does not see it');
      const op = await api('/v1/admin/usage-watch/steps', operator.token, { body: { kind: 'suspend', target: { account: operator.ghii }, reason: 'test', hours: 1 } });
      assert(op.status === 400 && /operator/.test(op.body.error.message), `an operator account: ${op.status} ${short(op.body)}`);
      const loop = await api('/v1/admin/usage-watch/steps', operator.token, { body: { kind: 'block_source', target: { source: '127.0.0.0/24' }, reason: 'test', hours: 1 } });
      assert(loop.status === 400 && /loopback/.test(loop.body.error.message), `the node's own loopback is never blocked: ${loop.status} ${short(loop.body)}`);
      const notOp = await api('/v1/admin/usage-watch/steps', carol.token);
      assert(notOp.status === 403, `a non-operator lists no steps: ${notOp.status}`);
      const notOpTake = await api('/v1/admin/usage-watch/steps', carol.token, { body: { kind: 'mark', target: { source: '192.0.2.0/24' }, reason: 'x' } });
      assert(notOpTake.status === 403, `a non-operator takes no step: ${notOpTake.status}`);
      assert(!(await stepsNow(operator.token)).some(x => x.target.source === '192.0.2.0/24'), 'and nothing was written');
    });

    await test('8. Lifting the limit restores the writes, and the person is told (E4)', async () => {
      const r = await api(`/v1/admin/usage-watch/steps/${suspendId}/decide`, operator.token, { body: { decision: 'lift' } });
      assert(r.status === 200 && r.body.data.step.status === 'lifted', `lift: ${short(r.body)}`);
      const write = await api('/v1/memory', mallory.token, { body: { key: `lifted.${stamp}`, value: { n: 4 } } });
      assert(write.status === 201, `writes work again: ${write.status} ${short(write.body)}`);
      assert((await notificationsOf(mallory.token)).includes('usage_watch_step_ended'), 'the person is told it ended');
    });

    console.log('\nAn agent, and an outside tool');
    await test('9. An agent probing its permissions gets a proposal to stop it; approved it stops, lifted it starts again', async () => {
      const probe = await makeAgent(BASE, bob, ['memory:read'], `usprobe${stamp}`);
      const calls: Array<[string, string, unknown?]> = [
        ['POST', '/v1/memory', { key: 'x', value: 1 }], ['POST', '/v1/organisms', { name: 'x', description: 'x', type: 'community' }],
        ['GET', '/v1/outbound/contacts'], ['POST', '/v1/outbound/contacts', { name: 'x', email: 'x@example.com' }],
        ['GET', '/v1/contacts'], ['POST', '/v1/agents', { name: 'x', owner: bob.name, scopes: [] }],
        ['POST', '/v1/messages', { to: carol.ghii, body: 'x' }], ['POST', '/v1/schedules', { name: 'x' }], ['DELETE', `/v1/agents/no-such-agent${stamp}`],
      ];
      for (const [method, path, body] of calls) await api(path, probe.token, { method, ...(body ? { body } : {}) });
      const s = await stepOf(operator.token, x => x.kind === 'stop_agent' && x.target.actor === probe.gaii);
      assert(s && s.status === 'proposed', `a proposal to stop the agent: ${short(await stepsNow(operator.token))}`);
      const ok = await api(`/v1/admin/usage-watch/steps/${s.id}/decide`, operator.token, { body: { decision: 'approve' } });
      assert(ok.status === 200, `approve: ${short(ok.body)}`);
      // The owner's agent list says whether it is stopped (GET /v1/agents: stopped, stopped_by).
      const agent = async () => {
        const body = (await api('/v1/agents', bob.token)).body.data;
        const list: any[] = Array.isArray(body) ? body : body?.agents ?? body?.items ?? [];
        return list.find(a => a.gaii === probe.gaii || a.name === probe.name);
      };
      const stopped = await agent();
      assert(stopped?.stopped === true && stopped.stopped_by === operator.ghii, `the agent is stopped, by the operator who approved: ${short({ stopped: stopped?.stopped, by: stopped?.stopped_by })}`);
      await api(`/v1/admin/usage-watch/steps/${s.id}/decide`, operator.token, { body: { decision: 'lift' } });
      const started = await agent();
      assert(started && started.stopped !== true, `the agent runs again: ${short(started)}`);
    });

    await test('9b. An agent its owner stopped stays stopped when a stop step on it ends: starting it is the owner\'s own press', async () => {
      const held = await makeAgent(BASE, bob, ['memory:read'], `usheld${stamp}`);
      const own = await api(`/v1/agents/${held.name}/stop`, bob.token, { body: {} });
      assert(own.status === 200, `the owner stops the agent: ${own.status} ${short(own.body)}`);
      const take = await api('/v1/admin/usage-watch/steps', operator.token, { body: { kind: 'stop_agent', target: { actor: held.gaii }, reason: 'test', hours: 1 } });
      assert(take.status === 200 && take.body.data.step.status === 'active', `the step holds: ${take.status} ${short(take.body)}`);
      const lift = await api(`/v1/admin/usage-watch/steps/${take.body.data.step.id}/decide`, operator.token, { body: { decision: 'lift' } });
      assert(lift.status === 200 && lift.body.data.step.status === 'lifted', `lift: ${short(lift.body)}`);
      const body = (await api('/v1/agents', bob.token)).body.data;
      const list: any[] = Array.isArray(body) ? body : body?.agents ?? body?.items ?? [];
      const after = list.find(a => a.gaii === held.gaii || a.name === held.name);
      assert(after?.stopped === true && after.stopped_by === bob.ghii, `still stopped by its owner: ${short({ stopped: after?.stopped, by: after?.stopped_by })}`);
    });

    await test('9c. A blocked act holds in any letter case, and a step cannot name an agent outside its account', async () => {
      const take = await api('/v1/admin/usage-watch/steps', operator.token, { body: { kind: 'block_action', target: { account: carol.ghii, act: 'POST /v1/memory' }, reason: 'test', hours: 1 } });
      assert(take.status === 200 && take.body.data.step.status === 'active', `the block holds: ${take.status} ${short(take.body)}`);
      try {
        expectRefusal(await api('/v1/memory', carol.token, { body: { key: `low.${stamp}`, value: 1 } }), 403, 'ACTION_BLOCKED');
        expectRefusal(await api('/V1/Memory', carol.token, { body: { key: `up.${stamp}`, value: 1 } }), 403, 'ACTION_BLOCKED');
        assert((await api(`/v1/memory/up.${stamp}`, carol.token)).status === 404, 'the refused write left nothing');
      } finally {
        // Lifted whatever happened, so the later tests find carol free to write.
        await api(`/v1/admin/usage-watch/steps/${take.body.data.step.id}/decide`, operator.token, { body: { decision: 'lift' } });
      }
      const across = await api('/v1/admin/usage-watch/steps', operator.token, { body: { kind: 'block_action', target: { account: carol.ghii, actor: malloryAgent.gaii, act: 'POST /v1/memory' }, reason: 'test', hours: 1 } });
      assert(across.status === 400 && /not an agent of target.account/.test(across.body.error.message), `an agent of another account: ${across.status} ${short(across.body)}`);
      const mw = await api('/v1/memory', malloryAgent.token, { body: { key: `across.${stamp}`, value: 1 } });
      assert(mw.status === 201, `and nothing holds the other account's agent: ${mw.status} ${short(mw.body)}`);
    });

    await test('10. An outside tool\'s request holds at once only for a step the watch may take itself (F9), over MCP and the CLI', async () => {
      const s = await openSession(BASE, opAgent.token, 'e2e-usage-watch-steps-op');
      const block = await callTool(s, 'aimeat_admin_usage_watch_steps', { action: 'request', kind: 'block_source', target: { source: '198.18.0.0/24' }, reason: 'A SOC tool saw this network attack another service.', hours: 1 });
      assert(!block.isError && block.data.step.status === 'active' && block.data.step.via === 'external', `an allowed step holds: ${block.text.slice(0, 300)}`);
      const limit = await callTool(s, 'aimeat_admin_usage_watch_steps', { action: 'request', kind: 'suspend', target: { account: carol.ghii }, reason: 'A SOC tool asks to limit this account.', hours: 1 });
      assert(!limit.isError && limit.data.step.status === 'proposed', `a limit waits for a person: ${limit.text.slice(0, 300)}`);
      const carolWrite = await api('/v1/memory', carol.token, { body: { key: `carol.${stamp}`, value: 1 } });
      assert(carolWrite.status === 201, `the proposal holds nothing: ${carolWrite.status}`);
      const session = { base: BASE, token: opAgent.token, label: 'e2e-usage-watch-steps-cli' } as unknown as McpSession;
      const decline = await callToolOnCli(session, 'aimeat_admin_usage_watch_steps', { action: 'decline', id: limit.data.step.id });
      assert(decline && !decline.isError && decline.data.step.status === 'declined', `decline on the CLI: ${decline?.text.slice(0, 300)}`);
      const list = await callToolOnCli(session, 'aimeat_admin_usage_watch_steps', { action: 'list', status: 'declined' });
      assert(list && !list.isError && list.data.steps.some((x: any) => x.id === limit.data.step.id), 'the CLI lists it');
      const lift = await callTool(s, 'aimeat_admin_usage_watch_steps', { action: 'lift', id: block.data.step.id });
      assert(!lift.isError && lift.data.step.status === 'lifted', `lift over MCP: ${lift.text.slice(0, 200)}`);
    });

    await test('10b. Every operator endpoint of the watch refuses another account with 403, and a person\'s endpoint refuses no sign-in with 401', async () => {
      const finding = (await api('/v1/admin/usage-watch/findings?limit=1', operator.token)).body.data.items[0];
      const step = (await stepsNow(operator.token))[0];
      const fid = finding.id, sid = step.id;
      const coll = '4f1c6d2e-9a3b-5c7d-8e1f-a0b2c4d6e8f0';
      const refusals: Array<[string, number]> = [];
      refusals.push(['rules', (await api('/v1/admin/usage-watch/rules', carol.token, { method: 'GET' })).status]);
      refusals.push(['taxii2', (await api('/v1/admin/usage-watch/taxii2', carol.token, { method: 'GET' })).status]);
      refusals.push(['taxii2/api', (await api('/v1/admin/usage-watch/taxii2/api', carol.token, { method: 'GET' })).status]);
      refusals.push(['collections', (await api('/v1/admin/usage-watch/taxii2/api/collections', carol.token, { method: 'GET' })).status]);
      refusals.push(['collection', (await api(`/v1/admin/usage-watch/taxii2/api/collections/${coll}`, carol.token, { method: 'GET' })).status]);
      refusals.push(['objects', (await api(`/v1/admin/usage-watch/taxii2/api/collections/${coll}/objects`, carol.token, { method: 'GET' })).status]);
      refusals.push(['finding decide', (await api(`/v1/admin/usage-watch/findings/${fid}/decide`, carol.token, { method: 'POST', body: { decision: 'dismiss' } })).status]);
      refusals.push(['rules import', (await api('/v1/admin/usage-watch/rules/import', carol.token, { method: 'POST', body: { sigma: 'title: x' } })).status]);
      refusals.push(['steps', (await api('/v1/admin/usage-watch/steps', carol.token, { method: 'POST', body: { kind: 'mark', target: { source: '192.0.2.0/24' }, reason: 'x' } })).status]);
      refusals.push(['step decide', (await api(`/v1/admin/usage-watch/steps/${sid}/decide`, carol.token, { method: 'POST', body: { decision: 'lift' } })).status]);
      assert(refusals.every(([, s]) => s === 403), `every operator endpoint refuses another account: ${short(refusals)}`);
      const anon = await api(`/v1/usage-watch/mine/${sid}/review`, null, { method: 'POST', body: { note: 'x' } });
      assert(anon.status === 401, `the review endpoint refuses no sign-in: ${anon.status}`);
      // Nothing changed: the finding and the step are as they were.
      const after = (await api(`/v1/admin/usage-watch/findings/${fid}`, operator.token)).body.data.finding;
      assert(after.status === finding.status && (await stepsNow(operator.token)).find(x => x.id === sid)?.status === step.status, 'nothing changed');
    });

    console.log('\nShadow mode, and a moderator\'s decision');
    await test('11. In shadow mode a finding lists what live mode would do, and no step holds anyone', async () => {
      const held = await api('/v1/admin/usage-watch/steps', operator.token, { body: { kind: 'block_source', target: { source: '198.19.0.0/24' }, reason: 'held before shadow', hours: 1 } });
      assert(held.status === 200 && held.body.data.step.status === 'active', 'a block holds in live mode');
      assert((await hit(sim, '/v1/catalogue/search?q=x', { ip: '198.19.0.5' })).body?.error?.code === 'SOURCE_BLOCKED', 'and refuses');
      const set = await setConfig(operator.token, [{ path: 'usage_watch.mode', value: 'shadow' }]);
      assert(set.status === 200, `shadow: ${set.status}`);
      assert(!blocked(await hit(sim, '/v1/catalogue/search?q=x', { ip: '198.19.0.6' })), 'in shadow mode nothing holds');
      await passwordGuessing(sim, '192.0.2.9', `ghost2${stamp}`, 9);
      const f = await waitFor(async () => {
        const items = (await api('/v1/admin/usage-watch/findings?rule=uw-password-guessing&limit=50', operator.token)).body.data.items;
        return items.find((x: any) => x.source === '192.0.2.0/24');
      });
      assert(f && f.mode === 'shadow' && f.steps?.some((p: any) => p.kind === 'block_source' && !p.step), `the finding lists what would be done: ${short(f)}`);
      // Read by this finding and network: the refusals of 10b are a finding of their own in live mode,
      // and its steps can still be landing now.
      const taken = (await stepsNow(operator.token)).filter(x => x.finding === f.id || x.target.source === '192.0.2.0/24');
      assert(taken.length === 0, `and no step was taken: ${short(taken)}`);
    });

    await test('12. A flag a moderator upholds tells the content\'s owner why and how to appeal (E6)', async () => {
      const w = await api('/v1/memory', bob.token, { body: { key: `note.${stamp}`, value: { text: 'x' }, visibility: 'public' } });
      assert(w.status === 201, `bob's record: ${w.status}`);
      const flag = await api('/v1/flags', carol.token, { body: { targetType: 'memory', targetId: `${bob.ghii}::note.${stamp}`, reason: 'spam', description: 'the steps suite' } });
      assert(flag.status === 201, `flag: ${flag.status} ${short(flag.body)}`);
      assert(!(await notificationsOf(bob.token)).includes('flag_actioned'), 'nothing before a decision');
      const d = await api(`/v1/flags/${flag.body.data.id}`, operator.token, { method: 'PUT', body: { status: 'actioned' } });
      assert(d.status === 200, `uphold: ${d.status} ${short(d.body)}`);
      const n = await waitFor(async () => { const all = await notificationsOf(bob.token); return all.includes('flag_actioned') ? all : undefined; });
      assert(n && n.includes(flag.body.data.id), 'the owner is told, with the flag to appeal');
    });
  } finally {
    server.kill('SIGTERM');
  }
  finish();
}

await main().catch(err => { console.error(err); process.exit(1); });
