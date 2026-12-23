/**
 * @file test/e2e-incident-operator-trail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what an operator does with a security incident, a notice and an event target
 *   (security review portion 45), on REST, MCP and the CLI handler:
 *   - a person's refused archive is kept with its incident, with its SHA-256; a refused body that is
 *     no archive is recorded and not kept;
 *   - downloading the kept file and deleting an incident over REST, and closing one over MCP, are in
 *     the operator's log with the exact principal, and the closed incident names who closed it;
 *   - a notice an operator sends is in the person's own account history and in the operator's log;
 *   - an OTLP target does not take its stored secret to another receiver, on any of the three
 *     surfaces, and does take a secret given with the new address; the log holds both addresses;
 *   - a person who does not run the node is refused on each of them, and nothing changes;
 *   - when the person deletes their account, the incident stays without their name and their file.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=incident-operator-trail
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45: F-7faba6bc5c, F-93e2c13678,
 *     F-ae54c9137a, F-156124664e, F-d3eeebaa40, F-be8aec3479).
 */
import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ZipArchive } from 'archiver';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 500);
type Row = Record<string, any>;

const call = (path: string, token: string, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: { Authorization: `Bearer ${token}` },
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});

/** A valid archive with an entry the workspace import does not take, so it is refused as a ZIP. */
function refusedZip(entry: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const a = new ZipArchive({ zlib: { level: 9 } });
    const chunks: Buffer[] = [];
    a.on('data', (c: Buffer) => chunks.push(c)); a.on('end', () => resolve(Buffer.concat(chunks))); a.on('error', reject);
    a.append('{}', { name: 'workspace.json' }); a.append('not a workspace file', { name: entry });
    a.finalize();
  });
}

/** A collector of the suite's own: the key header, the address and the body of every request. */
async function collector() {
  const got: Array<{ key?: string; body: string }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => { got.push({ key: req.headers['x-api-key'] as string | undefined, body }); res.end('{}'); });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  return { server, got, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

console.log('\n=== Security incidents, notices and event targets in the operator trail ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, agent!: McpAgent;
let opMcp!: McpSession, aliceMcp!: McpSession;
let orgId = '', first!: Buffer;
let keptId = '', secondId = '', plainId = '', targetId = '';
const incidents = async () => (await call('/v1/admin/security/incidents', operator.token)).body.data.incidents as Row[];
const incident = async (id: string) => (await incidents()).find(i => i.id === id);
const log = async (coordinate: string) => ((await call('/v1/admin/usage/calls?surface=operator&limit=200', operator.token)).body.data.calls as Row[]).filter(c => c.coordinate === coordinate);
const target = async () => ((await call('/v1/admin/event-targets', operator.token)).body.data.targets as Row[]).find(t => t.id === targetId);
/** Send a body to the workspace import as alice, and answer the incident it opened. */
async function refuse(body: Buffer): Promise<Row> {
  const before = new Set((await incidents()).map(i => i.id));
  const res = await fetch(`${BASE}/v1/organisms/${orgId}/workspace/import`, {
    method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/zip' }, body: new Uint8Array(body),
  });
  assert(res.status === 422, `the import: ${res.status} ${(await res.text()).slice(0, 300)}`);
  const opened = (await incidents()).filter(i => !before.has(i.id));
  assert(opened.length === 1, `one incident, got ${short(opened)}`);
  return opened[0]!;
}

const one = await collector(); const other = await collector();
try {
  await test('Setup: an operator with an agent that runs the node, and a person with an organism', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `itop${stamp}`);
    alice = await registerOwner(BASE, `ital${stamp}`);
    agent = await makeAgent(BASE, operator, ['operator:admin'], `itopa${stamp}`);
    opMcp = await openSession(BASE, agent.token, 'incident-trail-op');
    aliceMcp = await openSession(BASE, (await makeAgent(BASE, alice, ['*'], `itala${stamp}`)).token, 'incident-trail-alice');
    const o = await call('/v1/organisms', alice.token, { body: { name: `Itorg ${stamp}`, type: 'project', join_policy: 'open', visibility: 'public' } });
    assert(o.status === 201, `organism: ${o.status} ${short(o.body)}`);
    orgId = o.body.data.organism.id;
  });

  await test('1. A refused archive is kept with its SHA-256, and a refused body that is no archive is recorded without a file', async () => {
    first = await refusedZip(`first-${stamp}.exe`);
    const kept = await refuse(first);
    keptId = kept.id;
    assert(!!kept.quarantine_key && kept.sha256 === createHash('sha256').update(first).digest('hex'), `the kept one: ${short(kept)}`);
    secondId = (await refuse(await refusedZip(`second-${stamp}.exe`))).id;
    const plain = await refuse(Buffer.from('this is definitely not a zip archive'));
    plainId = plain.id;
    assert(plain.quarantine_key === null && plain.file_not_kept === 'not_zip' && plain.size_bytes === 36, `the plain body: ${short(plain)}`);
    const none = await call(`/v1/admin/security/incidents/${plainId}/quarantine`, operator.token);
    expectRefusal(none, 404, 'NOT_FOUND');
  });

  await test('2. The operator downloads the kept file whole, and the download is in the operator\'s log', async () => {
    const res = await fetch(`${BASE}/v1/admin/security/incidents/${keptId}/quarantine`, { headers: { Authorization: `Bearer ${operator.token}` } });
    assert(res.status === 200, `download: ${res.status}`);
    assert(Buffer.from(await res.arrayBuffer()).equals(first), 'the downloaded file is not the refused one');
    const rows = await log('incident.download');
    assert(rows.length === 1 && rows[0]!.actorGaii === operator.ghii && rows[0]!.meta?.incident === keptId, `the log: ${short(rows)}`);
  });

  await test('3. The operator\'s agent closes an incident over MCP: the incident and the log name the agent', async () => {
    const r = await callTool(opMcp, 'aimeat_admin_incident_resolve', { id: plainId });
    assert(!r.isError, `resolve: ${r.text.slice(0, 300)}`);
    const now = await incident(plainId);
    assert(now?.status === 'resolved' && now.resolvedBy === agent.gaii, `the incident: ${short(now)}`);
    const rows = (await log('incident.resolve')).filter(c => c.meta?.incident === plainId);
    assert(rows.length === 1 && rows[0]!.actorGaii === agent.gaii, `the log: ${short(rows)}`);
  });

  await test('4. A person who does not run the node reads, downloads, closes and deletes nothing', async () => {
    expectRefusal(await call('/v1/admin/security/incidents', alice.token), 403);
    expectRefusal(await call(`/v1/admin/security/incidents/${keptId}/quarantine`, alice.token), 403);
    expectRefusal(await call(`/v1/admin/security/incidents/${keptId}/resolve`, alice.token, { body: {} }), 403);
    expectRefusal(await call(`/v1/admin/security/incidents/${keptId}`, alice.token, { method: 'DELETE' }), 403);
    const mcp = await callTool(aliceMcp, 'aimeat_admin_incident_resolve', { id: keptId }).catch((e: Error) => ({ isError: true, text: e.message }));
    assert(mcp.isError, `over MCP: ${mcp.text.slice(0, 200)}`);
    const now = await incident(keptId);
    assert(now?.status === 'open' && !!now.quarantine_key, `the incident changed: ${short(now)}`);
    assert((await log('incident.download')).length === 1, 'a refused download is in the operator\'s log');
  });

  await test('5. The operator deletes an incident: it and its file are gone, and the deletion is in the log', async () => {
    const del = await call(`/v1/admin/security/incidents/${secondId}`, operator.token, { method: 'DELETE' });
    assert(del.status === 200 && del.body.data.deleted === true, `delete: ${del.status} ${short(del.body)}`);
    assert(!(await incident(secondId)), 'the incident is still listed');
    expectRefusal(await call(`/v1/admin/security/incidents/${secondId}/quarantine`, operator.token), 404, 'NOT_FOUND');
    const rows = await log('incident.delete');
    assert(rows.length === 1 && rows[0]!.actorGaii === operator.ghii && rows[0]!.meta?.incident === secondId && rows[0]!.meta?.file === 'deleted', `the log: ${short(rows)}`);
  });

  await test('6. A notice an operator sends arrives, and the person reads in their own history who sent it', async () => {
    const send = () => call('/v1/operator/notify-owner', operator.token, { body: { code: `it.notice-${stamp}`, title: `Notice ${stamp}`, body: 'One thing to know.', owner: alice.name } });
    const sent = await send();
    assert(sent.status === 201 && sent.body.data.told?.[0] === alice.name, `send: ${sent.status} ${short(sent.body)}`);
    assert((await send()).body.data.already === true, 'the same code told the person again');
    const bell = await call('/v1/notifications', alice.token);
    assert(JSON.stringify(bell.body.data).includes(`Notice ${stamp}`), `the bell: ${short(bell.body.data)}`);
    const mine = ((await call('/v1/account/events?limit=200', alice.token)).body.data.events as Row[]).filter(e => e.kind === 'operator_acted' && e.data?.area === 'notice');
    assert(mine.length === 1 && mine[0]!.data.operator === operator.ghii && mine[0]!.data.title === `Notice ${stamp}`, `the person's history: ${short(mine)}`);
    const rows = await log('notice.send');
    assert(rows.length === 1 && rows[0]!.actorGaii === operator.ghii, `the log: ${short(rows)}`);
    expectRefusal(await call('/v1/operator/notify-owner', alice.token, { body: { code: 'it.x', title: 'x', owner: operator.name } }), 403);
  });

  await test('7. An OTLP target does not take its stored secret to another receiver, on REST, MCP and the CLI', async () => {
    const add = await call('/v1/admin/event-targets', operator.token, { body: { name: `logs-${stamp}`, type: 'otlp', address: `${one.origin}/v1/logs?tenant=quiet-query`, header: 'x-api-key', secret: 'key-one', kinds: ['operator'] } });
    assert(add.status === 201, `add: ${add.status} ${short(add.body)}`);
    targetId = add.body.data.target.id;
    const rest = await call(`/v1/admin/event-targets/${targetId}`, operator.token, { method: 'PUT', body: { address: `${other.origin}/v1/logs` } });
    expectRefusal(rest, 400, 'INVALID_INPUT');
    assert(String(rest.body.error.message).includes('secret'), `the refusal says what to give: ${short(rest.body.error)}`);
    const mcp = await callTool(opMcp, 'aimeat_admin_event_target_set', { id: targetId, address: `${other.origin}/v1/logs` });
    assert(mcp.isError && mcp.text.includes('secret'), `over MCP: ${mcp.text.slice(0, 300)}`);
    const cli = await callToolOnCli(opMcp, 'aimeat_admin_event_target_set', { id: targetId, address: `${other.origin}/v1/logs` });
    assert(cli?.isError && cli.text.includes('secret'), `over the CLI: ${cli?.text.slice(0, 300)}`);
    assert(String((await target())?.address).startsWith(one.origin), `the target moved: ${short(await target())}`);
    // The test send still goes to the first receiver with its secret, and the other one got nothing.
    const sent = await call(`/v1/admin/event-targets/${targetId}/test`, operator.token, { body: {} });
    assert(sent.status === 200 && sent.body.data.ok === true, `test send: ${short(sent.body)}`);
    assert(one.got.some(g => g.key === 'key-one' && g.body.includes('event_target.test')), 'the first receiver got no test event with its secret');
    assert(other.got.length === 0, `the other receiver got ${short(other.got)}`);
  });

  await test('8. With the secret given again the target moves, the log holds both addresses, and the former receiver is told', async () => {
    const moved = await callTool(opMcp, 'aimeat_admin_event_target_set', { id: targetId, address: `${other.origin}/v1/logs`, secret: 'key-two' });
    assert(!moved.isError, `move: ${moved.text.slice(0, 300)}`);
    assert((await target())?.address === `${other.origin}/v1/logs`, `the target: ${short(await target())}`);
    const sent = await call(`/v1/admin/event-targets/${targetId}/test`, operator.token, { body: {} });
    assert(sent.status === 200 && sent.body.data.ok === true, `test send: ${short(sent.body)}`);
    assert(other.got.some(g => g.key === 'key-two' && g.body.includes('event_target.test')), 'the new receiver got no test event with the new secret');
    assert(other.got.every(g => g.key !== 'key-one'), 'the new receiver got the former secret');
    const rows = (await log('event_target.set')).filter(c => c.meta?.previous_address);
    assert(rows.length === 1 && rows[0]!.actorGaii === agent.gaii && rows[0]!.meta.previous_address === one.origin && rows[0]!.meta.address === other.origin, `the log: ${short(rows)}`);
    assert(!JSON.stringify(rows).includes('quiet-query'), 'the log holds the address\'s query');
    const end = Date.now() + 5000;
    while (!one.got.some(g => g.body.includes('event_target.set')) && Date.now() < end) await new Promise(r => setTimeout(r, 100));
    assert(one.got.some(g => g.key === 'key-one' && g.body.includes('event_target.set')), 'the former receiver was not told');
    const del = await call(`/v1/admin/event-targets/${targetId}`, operator.token, { method: 'DELETE' });
    assert(del.status === 200, `delete: ${del.status}`);
  });

  await test('9. The person deletes their account: the incident stays without their name, and their file is gone', async () => {
    const del = await call(`/v1/owners/${alice.name}`, alice.token, { method: 'DELETE' });
    assert(del.status === 200, `erasure: ${del.status} ${short(del.body)}`);
    const end = Date.now() + 10_000;
    let now = await incident(keptId);
    while (now && JSON.stringify(now).includes(alice.name) && Date.now() < end) { await new Promise(r => setTimeout(r, 200)); now = await incident(keptId); }
    assert(now?.status === 'open' && now.code && String(now.actor).startsWith('erased:'), `the incident: ${short(now)}`);
    assert(now.file_not_kept === 'erased' && now.quarantine_key === null, `the file's place: ${short(now)}`);
    assert(!JSON.stringify(await incidents()).includes(alice.name), `the list still names the person: ${short((await incidents()).filter(i => JSON.stringify(i).includes(alice.name)))}`);
    expectRefusal(await call(`/v1/admin/security/incidents/${keptId}/quarantine`, operator.token), 404, 'NOT_FOUND');
  });
} finally {
  one.server.closeAllConnections(); one.server.close();
  other.server.closeAllConnections(); other.server.close();
}

finish();
