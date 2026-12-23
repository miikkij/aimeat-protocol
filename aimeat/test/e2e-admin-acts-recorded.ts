/**
 * @file test/e2e-admin-acts-recorded.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the admin routes and settings of security review portion 45, on REST, MCP and
 *   the CLI handler:
 *   - an operator's act in a person's account (origins, a reminder, a capability's fields, an
 *     organism's owner, a scheduled job, a read of the person's usage) is on that person's feed or in
 *     the operator's log, with the exact principal that acted;
 *   - an act on the node (maintenance mode, a hook, a prompt, an extension's files) is in the
 *     operator's log, and a prompt's history names the full address of who changed it;
 *   - a person who does not run the node is refused on each of them, and nothing changes;
 *   - an act in the operator's own account writes no line;
 *   - a schedule change the scheduler cannot carry out, and a setting the node does not know, are
 *     refused before anything is written, and a right one is written.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=admin-acts-recorded
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45: F-17a1c8c3a9, F-af41715cee,
 *     F-326d00fd1e, F-337154b7e4, F-8c3448485b, F-419b7b5afd, F-ce81faa3cd, F-1639105c76, F-469ef9da83,
 *     F-ba20e5646c).
 */
import { existsSync, rmSync } from 'node:fs';
import { basename } from 'node:path';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 500);
const enc = encodeURIComponent;
type Row = Record<string, any>;

const call = (path: string, token: string, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: { Authorization: `Bearer ${token}` },
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const ok = async (path: string, token: string, opts: { body?: unknown; method?: string } = {}, status = 200): Promise<any> => {
  const r = await call(path, token, opts);
  assert(r.status === status, `${opts.method ?? 'call'} ${path}: ${r.status} ${short(r.body)}`);
  return r.body.data;
};

console.log('\n=== What an operator does on the admin routes is recorded ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, agent!: McpAgent, helper!: McpAgent;
let opMcp!: McpSession, aliceMcp!: McpSession;
let orgId = '', jobId = '', promptId = '';
const capId = `trail-cap-${stamp}`;

/** The operator's own log. Reading it is recorded too, as `usage.calls`. */
const wholeLog = async () => (await ok('/v1/admin/usage/calls?surface=operator&limit=2000', operator.token)).calls as Row[];
const log = async (coordinate: string) => (await wholeLog()).filter(c => c.coordinate === coordinate);
/** What the person reads on their own feed about an operator's acts in one area. */
const feed = async (token: string, area: string) => ((await ok('/v1/account/events?limit=200', token)).events as Row[])
  .filter(e => e.kind === 'operator_acted' && e.data?.area === area);
const job = async () => ((await ok('/v1/schedules', alice.token)).managed as Row[]).find(s => s.id === jobId);

await test('Setup: an operator with an agent that runs the node, and a person with an agent, an organism, a capability and a job', async () => {
  operator = await setupOperator(BASE, ADMIN_PW, `aarop${stamp}`);
  alice = await registerOwner(BASE, `aaral${stamp}`);
  agent = await makeAgent(BASE, operator, ['operator:admin', 'operator:organism-repair'], `aaropa${stamp}`);
  helper = await makeAgent(BASE, alice, ['*'], `aarala${stamp}`);
  opMcp = await openSession(BASE, agent.token, 'admin-acts-op');
  aliceMcp = await openSession(BASE, helper.token, 'admin-acts-alice');
  orgId = (await ok('/v1/organisms', alice.token, { body: { name: `Aarorg ${stamp}`, type: 'project', join_policy: 'open', visibility: 'public' } }, 201)).organism.id;
  await ok('/v1/capabilities', helper.token, { body: { id: capId, name: 'Trail tool', summary: 'before', visibility: 'private' } }, 201);
  jobId = (await ok('/v1/schedules', alice.token, { body: { kind: 'ai', cron: '0 8 * * *', display_name: 'Morning', prompt: 'Summarise the input.', input_keys: ['news.raw'] } }, 201)).schedule.id;
  assert(orgId && jobId, `the organism ${orgId} and the job ${jobId}`);
});

await test('1. The origins of a person, set on REST, MCP and the CLI: the person reads each act and who did it', async () => {
  const path = `/v1/admin/ghii/${enc(alice.ghii)}/cors`;
  await ok(path, operator.token, { method: 'PUT', body: { allowed_origins: ['https://one.example'] } });
  const mcp = await callTool(opMcp, 'aimeat_admin_cors_set', { who: alice.ghii, origins: ['https://two.example'] });
  assert(!mcp.isError, `over MCP: ${mcp.text.slice(0, 300)}`);
  const cli = await callToolOnCli(opMcp, 'aimeat_admin_cors_set', { who: alice.ghii, origins: null });
  assert(cli && !cli.isError, `over the CLI: ${cli?.text.slice(0, 300)}`);
  // Each line names the person who runs the node, and the agent when it acted for them.
  const mine = (await feed(alice.token, 'cors')).map(e => `${e.data.action} ${e.data.operator} ${e.actorGaii}`).sort();
  const want = [`clear ${operator.ghii} ${agent.gaii}`, `set ${operator.ghii} ${agent.gaii}`, `set ${operator.ghii} ${operator.ghii}`].sort();
  assert(short(mine) === short(want), `the person's feed: ${short(mine)}`);
  assert((await log('cors.set')).length === 2 && (await log('cors.clear')).length === 1, 'the operator\'s log does not hold the three acts');
});

await test('2. A capability\'s fields set by the operator: the change holds, and the person reads who did it', async () => {
  await ok(`/v1/admin/capabilities/${capId}/override`, operator.token, { method: 'PUT', body: { summary: 'after' } });
  const now = JSON.stringify(await ok(`/v1/capabilities/${capId}`, helper.token));
  assert(now.includes('"after"'), `the capability kept its earlier summary: ${now.slice(0, 300)}`);
  const mine = await feed(alice.token, 'capability');
  assert(mine.length === 1 && mine[0]!.data.action === 'override' && mine[0]!.data.operator === operator.ghii, `the feed: ${short(mine)}`);
});

await test('3. The operator\'s agent gives an organism a second owner: its owner reads it, and is still an owner', async () => {
  await ok(`/v1/admin/organisms/${orgId}/ownership`, agent.token, { body: { ghii: operator.name } });
  const mine = await feed(alice.token, 'organism');
  assert(mine.length === 1 && mine[0]!.data.action === 'owner-add' && mine[0]!.actorGaii === agent.gaii && mine[0]!.data.added === operator.name, `the feed: ${short(mine)}`);
  const org = (await ok(`/v1/organisms/${orgId}`, alice.token)).organism as Row;
  const owners = JSON.stringify(org.owners ?? org);
  assert(owners.includes(alice.name) && owners.includes(operator.name), `the owners: ${owners.slice(0, 300)}`);
});

await test('4. A read of one person\'s usage summary and calls names the person in the operator\'s log', async () => {
  await ok(`/v1/admin/usage/summary?owner=${alice.name}`, agent.token);
  const summary = await log('usage.summary');
  assert(summary.length === 1 && summary[0]!.actorGaii === agent.gaii && summary[0]!.counterpartyGhii === alice.ghii, `the summary: ${short(summary)}`);
  await ok(`/v1/admin/usage/calls?actor=${enc(helper.gaii)}`, agent.token);
  const calls = (await log('usage.calls')).filter(c => c.actorGaii === agent.gaii);
  assert(calls.length === 1 && calls[0]!.meta?.inspected === alice.ghii, `the calls: ${short(calls)}`);
});

await test('5. Maintenance mode on and off, and a hook on MCP and the CLI, are in the operator\'s log', async () => {
  await ok('/v1/admin/maintenance', operator.token, { body: { enabled: true, message: `Break ${stamp}` } });
  const on = await ok('/v1/admin/maintenance', operator.token);
  await ok('/v1/admin/maintenance', operator.token, { body: { enabled: false } });
  assert(on.enabled === true && (await ok('/v1/admin/maintenance', operator.token)).enabled === false, `maintenance mode: ${short(on)}`);
  for (const act of ['maintenance.on', 'maintenance.off']) {
    const rows = await log(act);
    assert(rows.length === 1 && rows[0]!.actorGaii === operator.ghii, `${act}: ${short(rows)}`);
  }
  const set = await callTool(opMcp, 'aimeat_admin_hook_set', { hook: 'pre_owner_registration', when_missing: 'refuse' });
  assert(!set.isError, `hook over MCP: ${set.text.slice(0, 300)}`);
  const back = await callToolOnCli(opMcp, 'aimeat_admin_hook_set', { hook: 'pre_owner_registration', when_missing: 'pass' });
  assert(back && !back.isError, `hook over the CLI: ${back?.text.slice(0, 300)}`);
  const rows = (await log('hook.set')).map(c => `${c.actorGaii} ${c.meta?.hook} ${c.meta?.when_missing}`).sort();
  assert(short(rows) === short([`${agent.gaii} pre_owner_registration pass`, `${agent.gaii} pre_owner_registration refuse`]), `the log: ${short(rows)}`);
});

await test('6. A prompt changed by the operator\'s agent and set back by the operator: its history and the log name each', async () => {
  promptId = ((await ok('/v1/admin/prompts', operator.token)).prompts as Row[])[0]!.id;
  await ok(`/v1/admin/prompts/${enc(promptId)}`, agent.token, { method: 'PATCH', body: { content: `Changed ${stamp}` } });
  const versions = (await ok(`/v1/admin/prompts/${enc(promptId)}/versions`, operator.token)).versions as Row[];
  assert(versions.some(v => v.content === `Changed ${stamp}` && v.changedBy === agent.gaii), `the history: ${short(versions.map(v => [v.version, v.changedBy]))}`);
  await ok(`/v1/admin/prompts/${enc(promptId)}/reset`, operator.token, { body: {} });
  const edit = await log('prompt.edit'), reset = await log('prompt.reset');
  assert(edit.length === 1 && edit[0]!.actorGaii === agent.gaii && edit[0]!.meta?.prompt === promptId, `the edit: ${short(edit)}`);
  assert(reset.length === 1 && reset[0]!.actorGaii === operator.ghii, `the reset: ${short(reset)}`);
});

await test('7. An extension\'s files written on the server: the new extension, its script and its action are in the log', async () => {
  const name = `aarext${stamp}`;
  const made = await ok('/v1/admin/extensions/scaffold', operator.token, { body: { name, description: 'Written by e2e-admin-acts-recorded' } }, 201);
  try {
    assert(basename(made.directory) === name && existsSync(made.directory), `the directory: ${short(made)}`);
    const path = `/v1/admin/extensions/available/${name}`;
    await ok(`${path}/scripts/list`, operator.token, { method: 'PUT', body: { scriptContent: '// rewritten' } });
    assert(JSON.stringify(await ok(`${path}/scripts/list`, operator.token)).includes('// rewritten'), 'the script was not written');
    await ok(`${path}/actions`, operator.token, { body: { id: 'extra', method: 'GET', description: 'x' } });
    for (const act of ['extension.scaffold', 'extension.script-write', 'extension.action-add']) {
      const rows = await log(act);
      assert(rows.length === 1 && rows[0]!.actorGaii === operator.ghii && JSON.stringify(rows[0]!.meta).includes(name), `${act}: ${short(rows)}`);
    }
  } finally { if (basename(String(made.directory)) === name) rmSync(made.directory, { recursive: true, force: true }); }
});

await test('8. A schedule change the scheduler cannot carry out is refused, and the person\'s job keeps its time', async () => {
  const path = `/v1/admin/scheduler/jobs/${enc(jobId)}`;
  expectRefusal(await call(path, operator.token, { method: 'PATCH', body: { cron: 'every morning' } }), 400, 'INVALID_CRON');
  expectRefusal(await call(path, operator.token, { method: 'PATCH', body: { enabled: 'no', cron: '0 9 * * *' } }), 400, 'VALIDATION_ERROR');
  const same = await job();
  assert(same?.cron === '0 8 * * *' && same.enabled === true, `the job changed: ${short(same)}`);
  assert((await feed(alice.token, 'schedule')).length === 0, 'a refused change is on the person\'s feed');
  await ok(path, operator.token, { method: 'PATCH', body: { cron: '0 9 * * *' } });
  const moved = await job();
  assert(moved?.cron === '0 9 * * *' && moved.enabled === true, `the right time was not written: ${short(moved)}`);
  assert((await feed(alice.token, 'schedule')).length === 1, 'the change is not on the person\'s feed');
});

await test('9. A setting the node does not know, and a value of another type, are refused; a right one is saved and set back', async () => {
  const setting = async (path: string) => JSON.stringify((await ok('/v1/admin/config', operator.token))).includes(path);
  expectRefusal(await call('/v1/admin/config', operator.token, { method: 'PUT', body: { changes: [{ path: 'constructor', value: 1 }] } }), 400, 'INVALID_INPUT');
  expectRefusal(await call('/v1/admin/config/constructor', operator.token, { method: 'DELETE' }), 404, 'NOT_FOUND');
  expectRefusal(await call('/v1/admin/config', operator.token, { method: 'PUT', body: { changes: [{ path: 'usage.hot_days', value: 'many' }] } }), 400, 'INVALID_INPUT');
  assert(!(await log('config.set')).length, 'a refused setting is in the operator\'s log');
  assert(await setting('usage.hot_days'), 'the settings do not list usage.hot_days');
  const saved = await ok('/v1/admin/config', operator.token, { method: 'PUT', body: { changes: [{ path: 'usage.hot_days', value: 77 }] } });
  assert(JSON.stringify(saved).includes('usage.hot_days'), `the save: ${short(saved)}`);
  assert((await log('config.set')).length === 1, 'the saved setting is not in the operator\'s log');
  await ok('/v1/admin/config/usage.hot_days', operator.token, { method: 'DELETE' });
});

await test('10. A person who does not run the node is refused on each of them, and nothing is recorded', async () => {
  const acts = async () => (await wholeLog()).filter(c => c.coordinate !== 'usage.calls').length;
  const before = await acts();
  const refused: Array<[string, string, unknown?]> = [
    ['PUT', `/v1/admin/ghii/${enc(operator.ghii)}/cors`, { allowed_origins: ['https://x.example'] }],
    ['PUT', `/v1/admin/capabilities/${capId}/override`, { summary: 'x' }],
    ['POST', `/v1/admin/organisms/${orgId}/ownership`, { ghii: alice.name }],
    ['GET', `/v1/admin/usage/summary?owner=${operator.name}`],
    ['POST', '/v1/admin/maintenance', { enabled: true }],
    ['PATCH', `/v1/admin/prompts/${enc(promptId)}`, { content: 'x' }],
    ['POST', '/v1/admin/extensions/scaffold', { name: `aarno${stamp}` }],
    ['PATCH', `/v1/admin/scheduler/jobs/${enc(jobId)}`, { enabled: false }],
  ];
  for (const token of [alice.token, helper.token]) {
    for (const [method, path, body] of refused) expectRefusal(await call(path, token, { method, body }), 403);
  }
  const mcp = await callTool(aliceMcp, 'aimeat_admin_cors_set', { who: operator.ghii, origins: ['https://x.example'] }).catch((e: Error) => ({ isError: true, text: e.message }));
  assert(mcp.isError, `over MCP: ${mcp.text.slice(0, 200)}`);
  assert((await ok('/v1/admin/maintenance', operator.token)).enabled === false, 'maintenance mode is on');
  assert((await job())?.enabled === true, 'the job was switched off');
  const after = await acts();
  assert(after === before, `the operator's log grew by ${after - before}`);
});

await test('11. An act in the operator\'s own account writes no line on their feed', async () => {
  await ok(`/v1/admin/ghii/${enc(operator.ghii)}/cors`, operator.token, { method: 'PUT', body: { allowed_origins: ['https://own.example'] } });
  await ok(`/v1/admin/ghii/${enc(operator.ghii)}/cors`, operator.token, { method: 'PUT', body: { allowed_origins: null } });
  assert((await feed(operator.token, 'cors')).length === 0, 'an act in the operator\'s own account is on their feed');
  assert((await log('cors.set')).length === 2, 'an act in the operator\'s own account is in the log');
});

finish();
