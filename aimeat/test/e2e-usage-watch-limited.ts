/**
 * @file test/e2e-usage-watch-limited.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E of what a person keeps while a step of the usage watch holds them
 *   (services/usage-watch/open-routes.ts), on a node of the suite's own in live mode.
 *   - A limited account reads over REST and over MCP alike, a read sent as a POST included, and writes on
 *     neither: a table named `query` takes no row, a board gets no member, no notification is sent. Each
 *     refusal is followed by a read that shows nothing changed.
 *   - The person gets their export and may erase the account while it is limited. The name is then free,
 *     and the new person who takes it is not limited.
 *   - A blocked network keeps the sign-in: a person signs in with their password and works, an agent asks
 *     for its device sign-in, and reading or registering without a sign-in stays closed.
 *   - A step whose agent does not exist is refused and holds nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=usage-watch-limited
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49, F-08ef677591, F-321ad9ae7a, F-7f5bf55523, F-d4b464b9bb).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { OWNER_PASSWORD, registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { assert, expectRefusal, finish, test } from './helpers/harness.js';

const RUNNER_PORT = Number(new URL(process.env.E2E_BASE ?? 'http://localhost:40251').port) || 40251;
const PORT = String(process.env.E2E_USAGE_WATCH_LIMITED_PORT ?? RUNNER_PORT + 7003);
const BASE = `http://localhost:${PORT}`;
const stamp = Date.now().toString(36).slice(-5);
const short = (v: unknown) => (JSON.stringify(v) ?? String(v)).slice(0, 500);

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
  let body: any; try { body = JSON.parse(text); } catch { body = { _raw: text.slice(0, 200) }; }
  return { status: res.status, body };
}

async function startNode(): Promise<ChildProcess> {
  const db = await ownNodeDb(`usage-watch-limited-${PORT}`);
  const env = {
    ...process.env, ...db.env, AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: 'aimeat-local-001-dev',
    AIMEAT_TRUST_PROXY: 'loopback', AIMEAT_LOGIN_RATE_LIMIT_MAX: '30', AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '30',
    AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_USAGE_WATCH: 'live', AIMEAT_USAGE_WATCH_AUTO_STEPS: '',
    AIMEAT_SIEM_SYSLOG: '', AIMEAT_SIEM_WEBHOOK_URL: '',
  };
  const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
  return waitForServer(child, BASE, { label: 'the usage watch limited node' });
}

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let agent!: McpAgent, mcp!: McpSession;
let org = '', ws = '', boardId = '', stepId = '';
const rowsUrl = (suffix = '') => `/v1/organisms/${org}/workspace/rows/query${suffix}?ws=${ws}`;
const take = (kind: string, target: Record<string, string>) =>
  api('/v1/admin/usage-watch/steps', operator.token, { body: { kind, target, reason: 'The suite holds this.', hours: 1 } });
const lift = (id: string) => api(`/v1/admin/usage-watch/steps/${id}/decide`, operator.token, { body: { decision: 'lift' } });
/** The members of the board, as its owner reads them on the list of boards. */
const membersOf = async (): Promise<string[] | undefined> =>
  ((await api('/v1/boards', alice.token)).body.data?.boards as any[] | undefined)?.find(b => b.id === boardId)?.allowed_gaiis;

async function main() {
  const server = await startNode();
  console.log('\n=== The usage watch: what a held person keeps ===\n');
  try {
    await test('Setup: a person with an agent, a table named query, a shared board and a record', async () => {
      operator = await registerOwner(BASE, `ulop${stamp}`);
      assert(operator.roles.includes('operator'), 'the first account is the operator');
      alice = await registerOwner(BASE, `ulal${stamp}`);
      bob = await registerOwner(BASE, `ulbo${stamp}`);
      agent = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'social:read', 'social:write', 'social:members', 'help:ask', 'notifications:send'], `ulag${stamp}`);
      const o = await api('/v1/organisms', alice.token, { body: { name: `Tables ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' } });
      assert(o.status === 201, `organism: ${o.status} ${short(o.body)}`);
      org = o.body.data.organism.id;
      const w = await api(`/v1/organisms/${org}/workspaces`, alice.token, { body: { name: 'T', manifest: { objectTypes: [
        { name: 'query', schemaRef: 'schema:query@1', namespace: 'ops.query', backing: 'rows', writeRole: 'member', mode: 'records' },
      ] } } });
      assert(w.status === 201, `workspace: ${w.status} ${short(w.body)}`);
      ws = w.body.data.ws;
      const row = await api(rowsUrl(), alice.token, { body: { rows: [{ row_id: 'r-1', body: { n: 1 } }] } });
      assert(row.status === 200 && row.body.data.written === 1, `a row before: ${row.status} ${short(row.body)}`);
      mcp = await openSession(BASE, agent.token, 'e2e-usage-watch-limited');
      const board = await callTool(mcp, 'aimeat_board_create', { name: `B ${stamp}`, visibility: 'shared' });
      assert(!board.isError, `board: ${board.text.slice(0, 300)}`);
      boardId = board.data.id ?? board.data.board?.id;
      assert(typeof boardId === 'string' && boardId.length > 0, `the board's id: ${short(board.data)}`);
      const rec = await api('/v1/memory', alice.token, { body: { key: `mine.${stamp}`, value: { n: 1 } } });
      assert(rec.status === 201, `record: ${rec.status}`);
      const s = await take('suspend', { account: alice.ghii });
      assert(s.status === 200 && s.body.data.step.status === 'active', `the limit holds: ${s.status} ${short(s.body)}`);
      stepId = s.body.data.step.id;
    });

    console.log('\nA limited account');
    await test('1. Reads, a read sent as a POST included, with the same answer over MCP', async () => {
      const rec = await api(`/v1/memory/mine.${stamp}`, alice.token);
      assert(rec.status === 200 && rec.body.data.value?.n === 1, `the record: ${rec.status} ${short(rec.body)}`);
      const rest = await api('/v1/help/find', agent.token, { body: { question: 'Entra', topics: ['Entra'] } });
      assert(rest.status === 200, `help/find over REST: ${rest.status} ${short(rest.body)}`);
      const tool = await callTool(mcp, 'aimeat_help_find', { question: 'Entra', topics: ['Entra'] });
      assert(!tool.isError, `help/find over MCP: ${tool.text.slice(0, 200)}`);
    });

    await test('2. Writes no row into a table whose name is a word of reading', async () => {
      expectRefusal(await api(rowsUrl(), alice.token, { body: { rows: [{ row_id: 'r-2', body: { n: 2 } }] } }), 403, 'ACCOUNT_LIMITED');
      const rows = await api(rowsUrl('/stats'), alice.token);
      assert(rows.status === 200 && rows.body.data.stats?.rows === 1, `one row, as before: ${rows.status} ${short(rows.body)}`);
      assert((await api(rowsUrl('/r-2'), alice.token)).status === 404, 'the refused row is not there');
    });

    await test('3. Changes no board member over MCP or REST, and sends no notification', async () => {
      const add = await callTool(mcp, 'aimeat_board_members', { board_id: boardId, add: [`helper#${bob.ghii}`] });
      assert(add.isError && /^ACCOUNT_LIMITED: /.test(add.text), `members over MCP: ${add.text.slice(0, 200)}`);
      expectRefusal(await api(`/v1/boards/${boardId}/members`, alice.token, { method: 'PATCH', body: { add: [`helper#${bob.ghii}`] } }), 403, 'ACCOUNT_LIMITED');
      const now = await membersOf();
      assert(Array.isArray(now) && now.length === 0, `the board has no new member: ${short(now)}`);
      expectRefusal(await api('/v1/notifications', agent.token, { body: { title: `n-${stamp}`, body: 'x' } }), 403, 'ACCOUNT_LIMITED');
      const list = await api('/v1/notifications?limit=100', alice.token);
      assert(list.status === 200 && !JSON.stringify(list.body).includes(`n-${stamp}`), 'no notification came');
    });

    await test('4. Gets the export of the account', async () => {
      const exp = await api(`/v1/owners/${alice.name}/exports`, alice.token, { body: {} });
      assert(exp.status === 202, `the export starts: ${exp.status} ${short(exp.body)}`);
      const trail = await callTool(mcp, 'aimeat_account_export', {});
      assert(!/^ACCOUNT_LIMITED: /.test(trail.text), `and over MCP the limit does not refuse it: ${trail.text.slice(0, 200)}`);
    });

    await test('5. May erase the account, and the new person with the name is not limited', async () => {
      const del = await api(`/v1/owners/${alice.name}`, alice.token, { method: 'DELETE' });
      assert(del.status === 200, `erased: ${del.status} ${short(del.body)}`);
      const steps = (await api('/v1/admin/usage-watch/steps', operator.token)).body.data.steps as any[];
      const kept = steps.find(s => s.id === stepId);
      assert(kept && kept.status === 'expired', `the step ended: ${short(kept)}`);
      assert(!JSON.stringify(steps).includes(alice.name), `and names nobody: ${short(kept)}`);
      const next = await registerOwner(BASE, alice.name);
      const write = await api('/v1/memory', next.token, { body: { key: `new.${stamp}`, value: { n: 9 } } });
      assert(write.status === 201, `the new person writes: ${write.status} ${short(write.body)}`);
      const read = await api(`/v1/memory/new.${stamp}`, next.token);
      assert(read.status === 200 && read.body.data.value?.n === 9, `and reads it: ${read.status}`);
    });

    console.log('\nA blocked network');
    await test('6. Keeps the sign-in of a person and of an agent, and shows and registers nothing without one', async () => {
      const ip = '203.0.113.40';
      const s = await take('block_source', { source: '203.0.113.0/24' });
      assert(s.status === 200 && s.body.data.step.status === 'active', `the block holds: ${s.status} ${short(s.body)}`);
      try {
        expectRefusal(await api('/v1/boards', null, { ip }), 403, 'SOURCE_BLOCKED');
        const login = await api('/v1/ghii/login', null, { ip, body: { username: bob.name, password: OWNER_PASSWORD } });
        assert(login.status === 200 && typeof login.body.data?.token === 'string', `bob signs in: ${login.status} ${short(login.body)}`);
        const write = await api('/v1/memory', login.body.data.token, { ip, body: { key: `net.${stamp}`, value: { n: 5 } } });
        assert(write.status === 201, `and works: ${write.status} ${short(write.body)}`);
        const back = await api(`/v1/memory/net.${stamp}`, bob.token);
        assert(back.status === 200 && back.body.data.value?.n === 5, `the record is there: ${back.status}`);
        const wrong = await api('/v1/ghii/login', null, { ip, body: { username: bob.name, password: 'not the password' } });
        assert(wrong.status === 401, `a wrong password meets the sign-in's own answer: ${wrong.status} ${short(wrong.body)}`);
        const device = await api('/v1/agents/device-authorize', null, { ip, body: { owner: bob.name, agent_name: `uldev${stamp}` } });
        assert(device.status === 200 && typeof device.body.data?.device_code === 'string', `an agent asks for its sign-in: ${device.status} ${short(device.body)}`);
        const name = `ulno${stamp}`;
        expectRefusal(await api('/v1/ghii', null, { ip, body: { username: name, display_name: name, password: OWNER_PASSWORD } }), 403, 'SOURCE_BLOCKED');
        expectRefusal(await api('/v1/auth/anonymous', null, { ip, body: {} }), 403, 'SOURCE_BLOCKED');
        const none = await api('/v1/ghii/login', null, { body: { username: name, password: OWNER_PASSWORD } });
        assert(none.status === 401, `no account was made: ${none.status}`);
      } finally {
        await lift(s.body.data.step.id);
      }
      const after = await api('/v1/boards', null, { ip });
      assert(after.status === 200, `lifted, the network passes: ${after.status} ${short(after.body)}`);
    });

    await test('7. A stop of an agent that does not exist is refused and holds nothing', async () => {
      const before = (await api('/v1/admin/usage-watch/steps?status=active', operator.token)).body.data.steps.length;
      const r = await take('stop_agent', { actor: `nobody${stamp}#${bob.ghii}` });
      expectRefusal(r, 400, 'INVALID_INPUT');
      const after = (await api('/v1/admin/usage-watch/steps?status=active', operator.token)).body.data.steps.length;
      assert(after === before, `no step holds: ${before} and ${after}`);
    });
  } finally {
    server.kill('SIGTERM');
  }
  finish();
}

await main().catch(err => { console.error(err); process.exit(1); });
