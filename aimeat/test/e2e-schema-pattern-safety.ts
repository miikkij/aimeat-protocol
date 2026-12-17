/**
 * @file test/e2e-schema-pattern-safety.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A JSON schema's `pattern` cannot hold the node, and an ordinary pattern works as before
 *   (secaudit 2026-12, portion 25, F-266b9b6454 and the coherence review's C1).
 *
 *   The node checks every call of an app tool against the tool's published inputSchema, and every
 *   write under a locked key against the lock's schema, on its main thread. A pattern ran as a native
 *   RegExp with no limit, so a publisher whose pattern backtracks (or anyone sending input to such a
 *   pattern) held every request of every account. Now:
 *   - A tool manifest or a lock whose pattern has a shape that can take exponential time is refused
 *     where it is written, SCHEMA_PATTERN_UNSAFE naming the pattern, on the node MCP tool, its REST twin
 *     (and the CLI handler, in the CLI lane) and the plain memory write; nothing is stored.
 *   - A pattern the shape check passes but that is polynomial (`.*a.*a.*b`) runs under a time limit on a
 *     long input, so a hostile input is refused in bounded time and the node answers the next call.
 *   - An ordinary pattern (an e-mail) is enforced on REST and MCP as before: a good value is served, a
 *     bad one refused naming the pattern; a lock with it takes a good write and refuses a bad one.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=schema-pattern-safety
 * @version-history
 *   v1.1.0 — 2026-12-17 — A lock that forbids a word (`not: { pattern }`) keeps refusing it after long
 *     texts spent the time for pattern matches, on REST and MCP, and says the value could not be checked
 *     in time (security review portion 25, fix FY4).
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-266b9b6454).
 */
import { randomBytes } from 'node:crypto';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';

const stamp = randomBytes(4).toString('hex');
const EXT = `patsafe${stamp}`;
const FILE = `patsafe-${stamp}.html`;
const EMAIL = '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$';
const SLOW = '.*a.*a.*b';
/** The bound a hostile input is answered within; the unbounded match took over 15 s on 700 characters. */
const BOUND_MS = 4000;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const toolsKey = `apps.${FILE}.tools`;
const unsafeManifest = [{ name: 'lookup', action_id: `ext:${EXT}:echo`, inputSchema: { type: 'object', properties: { q: { type: 'string', pattern: '^(a+)+$' } } } }];
const goodManifest = [{
  name: 'invite', action_id: `ext:${EXT}:echo`,
  inputSchema: { type: 'object', properties: { email: { type: 'string', pattern: EMAIL }, probe: { type: 'string', pattern: SLOW } }, required: ['email'] },
}];

const owners: RegisteredOwner[] = [];
let seller: RegisteredOwner | undefined;

console.log(`Schema pattern safety at ${BASE}`);
try {
  seller = await registerOwner(BASE, `pats${stamp}`); owners.push(seller);
  const buyer = await registerOwner(BASE, `patb${stamp}`); owners.push(buyer);
  const sellerOwner = { name: seller.name, token: seller.token };
  const publisher: McpAgent = await makeAgent(BASE, sellerOwner, ['commerce:sell', 'memory:write', 'memory:read']);
  const caller: McpAgent = await makeAgent(BASE, { name: buyer.name, token: buyer.token }, ['exchange:write', 'ext:invoke', 'social:read']);
  const publishSession: McpSession = await openSession(BASE, publisher.token, 'pattern-publish');
  const callSession: McpSession = await openSession(BASE, caller.token, 'pattern-call');

  const manifest = JSON.stringify({ metadata: { name: EXT, version: '1.0.0', description: 'Pattern safety fixture', author: 'e2e' },
    actions: [{ id: 'echo', method: 'POST', path: '/echo', script: 'echo' }],
    config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 } });
  const install = await json('/v1/extensions', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({ manifest,
    scripts: { echo: 'export default async function(ctx,input){return {input};}' } }) });
  assert(install.status === 201, `extension install ${install.status} ${JSON.stringify(install.body?.error)}`);
  assert((await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(seller.token) })).status === 200, 'activate');
  assert((await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(seller.token) })).status === 200, 'aggregate');

  const readManifest = () => json(`/v1/memory/${encodeURIComponent(toolsKey)}`, { headers: auth(seller!.token) });
  /** The seller's records under the manifest's key, read as the seller: none after a refused publish. */
  const storedManifests = async (): Promise<unknown[]> => {
    const listed = await json(`/v1/memory?prefix=${encodeURIComponent(toolsKey)}`, { headers: auth(seller!.token) });
    assert(listed.status === 200, `memory list ${listed.status}: ${JSON.stringify(listed.body?.error)}`);
    return (listed.body.data.items ?? listed.body.data.memories ?? []) as unknown[];
  };
  const restCall = (tool: string, input: Record<string, unknown>) => json(`/v1/apps/${seller!.name}/${FILE}/webmcp/tools/${tool}`,
    { method: 'POST', headers: auth(caller.token), body: JSON.stringify({ input }) });
  const mcpCall = (tool: string, input: Record<string, unknown>) => callTool(callSession, 'aimeat_app_tool_invoke', { owner: seller!.name, app: FILE, tool, input });

  await test('a tool manifest with a backtracking pattern is refused on the MCP tool, naming the pattern, and nothing is stored', async () => {
    const r = await callTool(publishSession, 'aimeat_app_tools_publish', { app_id: FILE, tools: unsafeManifest });
    assert(r.isError && r.text.startsWith('SCHEMA_PATTERN_UNSAFE:'), `MCP: ${r.text.slice(0, 300)}`);
    assert(r.text.includes('"^(a+)+$"') && r.text.includes('"lookup"'), `names the pattern and the tool: ${r.text.slice(0, 300)}`);
    const stored = await storedManifests();
    assert(stored.length === 0, `nothing stored: ${JSON.stringify(stored).slice(0, 200)}`);
  });

  await test('the same manifest is refused on the REST twin and the plain memory write, and nothing is stored', async () => {
    const rest = await json(`/v1/commerce/app-tools/${FILE}`, { method: 'PUT', headers: auth(publisher.token), body: JSON.stringify({ tools: unsafeManifest }) });
    expectRefusal(rest, 400, 'SCHEMA_PATTERN_UNSAFE');
    const plain = await json('/v1/memory', { method: 'POST', headers: auth(seller!.token),
      body: JSON.stringify({ key: toolsKey, visibility: 'public', value: { version: 1, tools: unsafeManifest } }) });
    expectRefusal(plain, 400, 'SCHEMA_PATTERN_UNSAFE');
    const stored = await storedManifests();
    assert(stored.length === 0, `nothing stored: ${JSON.stringify(stored).slice(0, 200)}`);
  });

  await test('a manifest with ordinary patterns is published and reads back as written', async () => {
    const r = await callTool(publishSession, 'aimeat_app_tools_publish', { app_id: FILE, tools: goodManifest });
    assert(!r.isError, `publish: ${r.text.slice(0, 300)}`);
    const read = await readManifest();
    assert(read.status === 200, `read ${read.status}`);
    const tool = (read.body.data.value.tools as any[]).find(t => t.name === 'invite');
    assert(tool?.inputSchema?.properties?.email?.pattern === EMAIL && tool?.inputSchema?.properties?.probe?.pattern === SLOW,
      `stored schema: ${JSON.stringify(tool?.inputSchema)}`);
  });

  await test('an ordinary call is served on REST and MCP, and a bad e-mail is refused naming the pattern on both', async () => {
    const http = await restCall('invite', { email: 'dave@example.com' });
    assert(http.status === 200, `REST ${http.status} ${JSON.stringify(http.body?.error)}`);
    const echoed = http.body.data?.result?.input ?? http.body.data?.result?.result?.input;
    assert(echoed?.email === 'dave@example.com', `REST echo: ${JSON.stringify(http.body.data).slice(0, 300)}`);
    const mcp = await mcpCall('invite', { email: 'erin@example.org' });
    assert(!mcp.isError && JSON.stringify(mcp.data).includes('erin@example.org'), `MCP: ${mcp.text.slice(0, 300)}`);
    const badRest = await restCall('invite', { email: 'dave' });
    expectRefusal(badRest, 400, 'INVALID_INPUT');
    assert(String(badRest.body.error.message).includes('must match pattern'), `REST names the pattern: ${badRest.body.error.message}`);
    const badMcp = await mcpCall('invite', { email: 'erin' });
    assert(badMcp.isError && badMcp.text.startsWith('INVALID_INPUT:') && badMcp.text.includes('must match pattern'), `MCP: ${badMcp.text.slice(0, 300)}`);
  });

  await test('a hostile input to a polynomial pattern is refused in bounded time, on REST and MCP, and the node answers the next call', async () => {
    const hostile = { email: 'carol@example.com', probe: 'a'.repeat(700) };
    let started = Date.now();
    const http = await restCall('invite', hostile);
    const restMs = Date.now() - started;
    expectRefusal(http, 400, 'INVALID_INPUT');
    assert(restMs < BOUND_MS, `REST took ${restMs} ms`);
    started = Date.now();
    const mcp = await mcpCall('invite', hostile);
    const mcpMs = Date.now() - started;
    assert(mcp.isError && mcp.text.startsWith('INVALID_INPUT:'), `MCP: ${mcp.text.slice(0, 200)}`);
    assert(mcpMs < BOUND_MS, `MCP took ${mcpMs} ms`);
    const next = await restCall('invite', { email: 'carol@example.com', probe: 'aab' });
    assert(next.status === 200, `the next call ${next.status} ${JSON.stringify(next.body?.error)}`);
  });

  const lockKey = `contacts.${stamp}`;
  const lockBody = (pattern: string) => JSON.stringify({ apply_to: 'prefix', schema: { type: 'object', properties: { email: { type: 'string', pattern }, note: { type: 'string', pattern: SLOW } } } });
  await test('a lock on a key with a backtracking pattern is refused, and no lock is set', async () => {
    const r = await json(`/v1/memory/${encodeURIComponent(lockKey)}/schema`, { method: 'PUT', headers: auth(seller!.token), body: lockBody('^(\\w+\\s?)*$') });
    expectRefusal(r, 400, 'INVALID_SCHEMA');
    assert(String(r.body.error.message).startsWith('SCHEMA_PATTERN_UNSAFE:'), `message: ${r.body.error.message}`);
    const read = await json(`/v1/memory/${encodeURIComponent(lockKey)}.x/schema`, { headers: auth(seller!.token) });
    assert(read.status === 200 && read.body.data.has_schema === false, `no lock: ${JSON.stringify(read.body.data)}`);
  });

  await test('a lock with ordinary patterns takes a good write, refuses a bad one and a hostile one in bounded time', async () => {
    const set = await json(`/v1/memory/${encodeURIComponent(lockKey)}/schema`, { method: 'PUT', headers: auth(seller!.token), body: lockBody(EMAIL) });
    assert(set.status === 200, `lock ${set.status} ${JSON.stringify(set.body?.error)}`);
    const write = (key: string, value: unknown) => json('/v1/memory', { method: 'POST', headers: auth(seller!.token), body: JSON.stringify({ key, value }) });
    const good = await write(`${lockKey}.1`, { email: 'alice@example.com' });
    assert(good.status === 201, `good write ${good.status} ${JSON.stringify(good.body?.error)}`);
    const bad = await write(`${lockKey}.2`, { email: 'alice' });
    expectRefusal(bad, 422, 'SCHEMA_VALIDATION_FAILED');
    const started = Date.now();
    const hostile = await write(`${lockKey}.3`, { email: 'bob@example.com', note: 'a'.repeat(700) });
    const ms = Date.now() - started;
    expectRefusal(hostile, 422, 'SCHEMA_VALIDATION_FAILED');
    assert(ms < BOUND_MS, `hostile write took ${ms} ms`);
    const kept = await json(`/v1/memory/${encodeURIComponent(`${lockKey}.1`)}`, { headers: auth(seller!.token) });
    assert(kept.status === 200 && kept.body.data.value.email === 'alice@example.com', `read back ${kept.status}`);
    for (const k of ['2', '3']) expectRefusal(await json(`/v1/memory/${encodeURIComponent(`${lockKey}.${k}`)}`, { headers: auth(seller!.token) }), 404);
  });

  await test('a lock that forbids a word keeps refusing it after long texts spent the time for pattern matches, on REST and MCP', async () => {
    const denyKey = `notes.${stamp}`;
    const schema = { type: 'object', properties: { pad: { type: 'array', items: { type: 'string', not: { pattern: SLOW } } }, text: { type: 'string', not: { pattern: 'secret' } } } };
    const set = await json(`/v1/memory/${encodeURIComponent(denyKey)}/schema`, { method: 'PUT', headers: auth(seller!.token), body: JSON.stringify({ apply_to: 'prefix', schema }) });
    assert(set.status === 200, `lock ${set.status} ${JSON.stringify(set.body?.error)}`);
    const value = { pad: Array.from({ length: 6 }, () => 'a'.repeat(1500)), text: `${'x'.repeat(5000)} secret` };
    const rest = await json('/v1/memory', { method: 'POST', headers: auth(seller!.token), body: JSON.stringify({ key: `${denyKey}.1`, value }) });
    expectRefusal(rest, 422, 'SCHEMA_VALIDATION_FAILED');
    const said = JSON.stringify(rest.body.error);
    assert(said.includes('could not be checked against') && said.includes('/pad/0') && !said.includes('must match pattern'), `REST says what happened: ${said.slice(0, 400)}`);
    const mcp = await callTool(publishSession, 'aimeat_memory_write', { key: `${denyKey}.2`, value });
    assert(mcp.isError && mcp.text.includes('SCHEMA_VALIDATION_FAILED'), `MCP: ${mcp.text.slice(0, 300)}`);
    const ordinary = await json('/v1/memory', { method: 'POST', headers: auth(seller!.token), body: JSON.stringify({ key: `${denyKey}.3`, value: { text: 'an ordinary note' } }) });
    assert(ordinary.status === 201, `ordinary write ${ordinary.status} ${JSON.stringify(ordinary.body?.error)}`);
    const kept = await json(`/v1/memory/${encodeURIComponent(`${denyKey}.3`)}`, { headers: auth(seller!.token) });
    assert(kept.status === 200 && kept.body.data.value.text === 'an ordinary note', `read back ${kept.status}`);
    expectRefusal(await json(`/v1/memory/${encodeURIComponent(`${denyKey}.1`)}`, { headers: auth(seller!.token) }), 404);
    expectRefusal(await json(`/v1/memory/${encodeURIComponent(`${denyKey}.2`)}`, { headers: auth(publisher.token) }), 404);
  });
} catch (err) {
  await test('fixture', () => { throw err; });
} finally {
  if (seller) await json(`/v1/extensions/${EXT}`, { method: 'DELETE', headers: auth(seller.token) });
  for (const o of owners.reverse()) await json(`/v1/owners/${o.name}`, { method: 'DELETE', headers: auth(o.token) });
}
finish();
