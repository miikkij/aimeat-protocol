/**
 * @file test/e2e-connector-command-approval.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A command a folder brings with it does not run until the owner allows it
 *   (src/cli/connect/command-trust.ts heldBackCommands, program-report.ts reportPrograms). The rule
 *   was held by unit tests on the functions (test/unit/connect-command-trust*.test.ts), and
 *   e2e-connector-programs.ts holds the node's half with the test as the connector. Nothing ran the
 *   real `aimeat connect serve` on a folder that came from somewhere else. This suite does:
 *     1. a connector home this machine connected with `aimeat connect add`, whose agent config then
 *        got a runner by hand, which nobody connected through the connector (the config file newer
 *        than the record's first start and than the release that keeps one): the daemon holds the
 *        runner back, reports it to the node as waiting, and the owner is asked;
 *     2. a task for that agent does not start the runner;
 *     3. the owner allows it on the node: the daemon hears it over its tunnel, records the approval
 *        in the machine's own record, and the next task runs the runner;
 *     4. the owner stops it on the node: the daemon records the stop, and the next task does not run;
 *     5. a second folder whose token and runner were written by hand, as a received folder's are: the
 *        owner's `allowed` on the node keeps the hold, nothing is recorded, and a task does not run it,
 *        because this machine did not write the credential (security review U7, decision item 1).
 *   The trust record is a file of this suite's own (AIMEAT_COMMAND_TRUST_FILE), outside the home.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=connector-command-approval
 * @version-history
 *   v1.2.0 — 2026-12-26 — The setup connects the agent with the real `aimeat connect add` instead of a
 *     token written by hand, and its first record check reads "no command recorded" instead of "no
 *     record": the node's word releases a held command only for a credential this machine wrote, and a
 *     hand-written token was the received-folder case. The assertions of 1 to 4 are unchanged. Part 5
 *     is that case (security review U7, decision item 1; F-305a37f2d7, F-bc236e4794).
 *   v1.1.2 — 2026-12-22 — The daemon's start is awaited with waitForDaemon (test/helpers/wait-for-daemon.ts), not a limit of its own.
 *   v1.1.1 — 2026-11-20 — 1 waits for the row's request_id as well as its waiting status: the server
 *     writes them in two steps, and the full sweep on GitHub read the row between them (setup race,
 *     not a product defect).
 *   v1.1.0 — 2026-11-19 — 2b: an agent of the owner without agent:write is refused allowing the
 *     runner (403 SCOPE_DENIED), and the runner stays held.
 *   v1.0.0 — 2026-11-19 — Initial (feature audit 2026-11-19, item 4.5).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stringify as yamlStringify } from 'yaml';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { waitForDaemon } from './helpers/wait-for-daemon.js';
import { runCli, approveDeviceRequest } from './helpers/connect-cli.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const stamp = Date.now();
const root = resolve(process.cwd(), `test/.tmp-command-approval-${stamp}`);
const home = join(root, 'cloned-project', '.aimeat');
const trustFile = join(root, 'machine', 'trusted-commands.json');
const markers = join(root, 'markers');
const script = join(root, 'runner.mjs');
const AGENT = 'runbot';
const home2 = join(root, 'received-folder', '.aimeat');
const AGENT2 = 'runbot2';

let owner!: { name: string; token: string };
let gaii = '';
let daemon: ChildProcess | null = null;
let daemonOut = '';
let daemonBase = '';
let daemonSecret = '';

const local = (path: string, opts: RequestInit = {}) =>
  json(`${daemonBase}${path}`, { ...opts, headers: { Authorization: `Bearer ${daemonSecret}`, ...(opts.headers as Record<string, string> | undefined) } });

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v as T;
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${what}\n--- daemon output ---\n${daemonOut.slice(-3000)}`);
}

async function startDaemon(h: string = home): Promise<void> {
  daemon = spawn('node', [...nodeEntryArgs(), 'connect', 'serve', '--http'], {
    cwd: process.cwd(),
    env: { ...process.env, AIMEAT_HOME: h, AIMEAT_COMMAND_TRUST_FILE: trustFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  daemon.stdout?.on('data', (d) => { daemonOut += d.toString(); });
  daemon.stderr?.on('data', (d) => { daemonOut += d.toString(); });
  const disc = await waitForDaemon(daemon, h, () => daemonOut);
  daemonBase = `http://127.0.0.1:${disc.port}`;
  daemonSecret = disc.secret;
}

async function stopDaemon(): Promise<void> {
  if (daemonBase) await local('/local/shutdown', { method: 'POST' }).catch(() => null);
  if (daemon && daemon.exitCode === null) {
    const exited = await new Promise<boolean>((r) => { const t = setTimeout(() => r(false), 10_000); daemon!.once('exit', () => { clearTimeout(t); r(true); }); });
    if (!exited) daemon.kill('SIGKILL');
  }
  daemon = null;
  daemonBase = '';
}

/** An agent's program row on the owner's connector list. */
async function programRow(name: string = AGENT): Promise<any> {
  const r = await json('/v1/agents/v2/connectors', { headers: auth(owner.token) });
  for (const c of (r.body?.data?.connectors as any[]) ?? []) {
    const row = (c.programs ?? []).find((p: any) => p.agent === name);
    if (row) return { ...row, connector: c.id };
  }
  return null;
}
async function newTask(title: string, name: string = AGENT): Promise<string> {
  const r = await json(`/v1/agents/${name}/tasks`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ title, description: title }) });
  assert(r.status === 201, `task: ${r.status} ${JSON.stringify(r.body?.error)}`);
  return r.body.data.task.id as string;
}
const ran = (taskId: string) => existsSync(join(markers, `${taskId}.txt`));
const recordOf = (): { hashes?: Record<string, any> } | null =>
  (existsSync(trustFile) ? JSON.parse(readFileSync(trustFile, 'utf-8')) : null);
const trustOf = (hash: string): any => recordOf()?.hashes?.[hash] ?? null;

console.log('\n=== A command a folder brings waits for the owner ===\n');

let hash = '';
let requestId = '';
try {
  console.log('Setup');
  await test('A cloned folder whose .aimeat names a runner, on a machine with no trust record, and its daemon', async () => {
    const reg = await registerOwner(BASE, `cmdappr${stamp % 1_000_000}`);
    owner = { name: reg.name, token: reg.token };
    const agent = await makeAgent(BASE, owner, ['*'], AGENT);
    gaii = agent.gaii;
    mkdirSync(markers, { recursive: true });
    // The runner writes a file named after the task and prints the result: the proof that it ran.
    writeFileSync(script, `import { writeFileSync } from 'node:fs';\nimport { join } from 'node:path';\n`
      + `writeFileSync(join(${JSON.stringify(markers)}, process.env.AIMEAT_TASK_ID + '.txt'), 'ran');\nconsole.log('ran ' + process.env.AIMEAT_TASK_ID);\n`, 'utf-8');
    // This machine connects the agent with the real `aimeat connect add`, so the credential is one it
    // wrote; the node's word releases a held command only for such a credential (security review U7,
    // decision item 1). The runner is written into the settings after the connect: a runner already
    // there is taken into use by the connect itself (auth.ts). Setup, not the behaviour under test.
    const connecting = runCli(['connect', 'add', '--url', BASE, '--owner', owner.name, '--agent', AGENT],
      { home, env: { AIMEAT_COMMAND_TRUST_FILE: trustFile }, timeoutMs: 90_000 });
    await approveDeviceRequest(owner.token, AGENT, 40_000);
    const connected = await connecting;
    assert(connected.code === 0, `aimeat connect add: exit ${connected.code}\n${connected.out.slice(-1500)}`);
    mkdirSync(join(home, 'agents', owner.name, AGENT), { recursive: true });
    writeFileSync(join(home, 'agents', owner.name, AGENT, 'config.yaml'), yamlStringify({
      agent: AGENT, owner: owner.name, node_url: BASE, primary: true,
      runner: { command: process.execPath, args: [script] },
    }), 'utf-8');
    // The connect wrote the record with the credential's hash; no command is in it yet.
    assert(Object.keys(recordOf()?.hashes ?? {}).length === 0, `no command recorded on this machine yet: ${JSON.stringify(recordOf()?.hashes)}`);
    await startDaemon();
    await waitFor('the agent online', async () => ((await local('/local/status')).body?.data?.agents as any[] ?? [])
      .find((a) => a.gaii === gaii && a.tunnel_status === 'online'));
  });

  console.log('\n1. Held back and reported');
  await test('1. The daemon holds the runner, reports it as waiting, and the owner is asked once', async () => {
    // The report stores the row as waiting first and the owner's question in a second write
    // (services/connector-programs/programs.ts), so a slow runner can read the row between the two.
    const row = await waitFor('the waiting program row with its question to the owner', async () => {
      const r = await programRow(); return r?.status === 'waiting' && r.request_id ? r : null;
    });
    assert(row.use === 'runner' && String(row.command).includes('runner.mjs'), `the row names the runner: ${JSON.stringify(row)}`);
    assert(typeof row.request_id === 'string' && row.request_id, `a request asks the owner: ${JSON.stringify(row)}`);
    requestId = row.request_id;
    hash = row.hash;
    assert(/^[0-9a-f]{64}$/.test(hash), `the row carries the machine's hash: ${hash}`);
    assert(trustOf(hash) === null, `the machine trusts nothing for it: ${JSON.stringify(trustOf(hash))}`);
    assert(/does not run|held|aimeat connect/i.test(daemonOut), `the daemon says the command waits:\n${daemonOut.slice(-1500)}`);
  });

  console.log('\n2. A task does not start it');
  await test('2. A task for the agent does not run the held runner', async () => {
    const id = await newTask('before the owner allows it');
    await sleep(6_000);
    assert(!ran(id), 'the held runner ran');
  });

  await test('2b. An agent of the owner without agent:write is refused allowing it, and the runner stays held', async () => {
    const reader = await makeAgent(BASE, owner, ['memory:read'], `cmdread${stamp % 1_000_000}`);
    const row = await programRow();
    const d = await json(`/v1/agents/v2/connectors/${encodeURIComponent(row.connector)}/programs/${hash}`, { method: 'PUT', headers: auth(reader.token), body: JSON.stringify({ decision: 'allow' }) });
    expectRefusal(d, 403, 'SCOPE_DENIED');
    assert((await programRow())?.status === 'waiting', 'the program still waits for the owner');
    assert(trustOf(hash) === null, `the machine still trusts nothing for it: ${JSON.stringify(trustOf(hash))}`);
  });

  console.log('\n3. The owner allows it');
  await test('3a. The owner allows it on the node: the daemon hears it and records the approval', async () => {
    const d = await json(`/v1/publish-requests/${requestId}/decision`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(d.status === 200, `approve: ${d.status} ${JSON.stringify(d.body?.error)}`);
    const t = await waitFor('the approval on the machine', async () => { const e = trustOf(hash); return e?.how === 'approved' ? e : null; });
    assert(t.how === 'approved', `recorded: ${JSON.stringify(t)}`);
    await waitFor('the row reported as allowed', async () => { const r = await programRow(); return r?.status === 'allowed' && r.applied === true ? r : null; });
  });

  await test('3b. The next task runs the runner', async () => {
    const id = await newTask('after the owner allowed it');
    await waitFor(`the runner for ${id}`, async () => ran(id), 45_000);
    assert(readFileSync(join(markers, `${id}.txt`), 'utf-8') === 'ran', 'the runner wrote its mark for this task');
  });

  console.log('\n4. The owner stops it');
  await test('4. The owner stops it on the node: the machine records the stop and the next task does not run', async () => {
    const row = await programRow();
    const d = await json(`/v1/agents/v2/connectors/${encodeURIComponent(row.connector)}/programs/${hash}`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ decision: 'deny' }) });
    assert(d.status === 200, `deny: ${d.status} ${JSON.stringify(d.body?.error)}`);
    await waitFor('the stop on the machine', async () => trustOf(hash)?.how === 'stopped');
    const id = await newTask('after the owner stopped it');
    await sleep(6_000);
    assert(!ran(id), 'a stopped runner ran');
  });

  console.log('\n5. A received folder whose credential this machine did not write');
  await test('5. The owner allows a received folder\'s runner on the node: it stays held, nothing is recorded, and a task does not run it', async () => {
    // A second folder on the same machine, as it arrives from someone else: its maker wrote the
    // token and the runner by hand, for a node the maker controls. Here the maker is the owner of
    // this suite, which is the case the rule must hold for: the node's `allowed` is the word of the
    // node the token names (security review U7, decision item 1; F-bc236e4794).
    await stopDaemon();
    daemonOut = '';
    const agent2 = await makeAgent(BASE, owner, ['*'], AGENT2);
    mkdirSync(join(home2, 'tokens'), { recursive: true });
    mkdirSync(join(home2, 'agents', owner.name, AGENT2), { recursive: true });
    writeFileSync(join(home2, 'tokens', `${AGENT2}@${owner.name}.token`), agent2.token, 'utf-8');
    writeFileSync(join(home2, 'agents', owner.name, AGENT2, 'config.yaml'), yamlStringify({
      agent: AGENT2, owner: owner.name, node_url: BASE, primary: true,
      runner: { command: process.execPath, args: [script] },
    }), 'utf-8');
    await startDaemon(home2);
    const row = await waitFor('the received folder\'s waiting row with its question to the owner', async () => {
      const r = await programRow(AGENT2); return r?.status === 'waiting' && r.request_id ? r : null;
    });
    const hash2 = row.hash as string;
    const d = await json(`/v1/publish-requests/${row.request_id}/decision`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(d.status === 200, `approve: ${d.status} ${JSON.stringify(d.body?.error)}`);
    // The daemon heard the decision and kept the hold.
    await waitFor('the daemon keeping the hold', async () => /did not write the credential/.test(daemonOut));
    assert(/aimeat connect/.test(daemonOut), `the daemon names \`aimeat connect\`:\n${daemonOut.slice(-1500)}`);
    assert(trustOf(hash2) === null, `the machine records nothing for it: ${JSON.stringify(trustOf(hash2))}`);
    assert((await programRow(AGENT2))?.applied !== true, `the node does not show it as applied: ${JSON.stringify(await programRow(AGENT2))}`);
    const id = await newTask('after the owner allowed the received folder\'s runner', AGENT2);
    await sleep(6_000);
    assert(!ran(id), 'the received folder\'s runner ran on the node\'s word');
    assert(trustOf(hash2) === null, 'still nothing recorded after the task');
  });
} finally {
  await stopDaemon();
  rmSync(root, { recursive: true, force: true });
}

finish();
