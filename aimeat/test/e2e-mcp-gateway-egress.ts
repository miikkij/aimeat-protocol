/**
 * @file test/e2e-mcp-gateway-egress.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node as an MCP gateway (services/mcp-client/invoke.ts callRemoteTool), on a real
 *   node, on the run's backend, against a real MCP server this suite starts on a port of its own:
 *     1. content no rule matches goes through, and the call's usage row carries a keyed digest of the
 *        arguments and of the answer and the answer's size; the same arguments give the same digest,
 *        other arguments another, and the digest is not the plain SHA-256 of the arguments;
 *     2. an agent whose clearance is Internal sends arguments a detection rule classifies Highly
 *        confidential: 403 CLASSIFIED on REST and the same refusal over MCP, with the label and the
 *        rule's name and without the content; the far side is never asked; the stopped call is on
 *        the usage row and in the owner's trail and classification log. The owner in person sends
 *        the same content, an agent with no clearance sends it and the row names the label, and with
 *        the setting off the first agent sends it too;
 *     3. with mcp.remote_registry_only on an owner cannot attach a server (403 REGISTRY_ONLY, REST
 *        and MCP), a group cannot either, a server attached before is listed and not called (403
 *        REGISTRY_ONLY, the far side never asked), and a server of the operator's registry answers;
 *        an agent of the operator holding operator:admin switches the setting on and off and removes
 *        its saved value;
 *     4. another owner's server answers like an absent one with the setting on and off;
 *     5. what the pages read: the account's own calls (GET /v1/mcp-servers/calls, aimeat_mcp_list
 *        { calls }) with how each ended, the reason and the digests and no content, fenced to the
 *        account; the node's calls (GET /v1/admin/usage/calls?surface=mcp-remote `gateway`, one read
 *        beside its raw rows; aimeat_mcp_registry_list
 *        { calls }) for the operator only; and, while registry-only is on, the operator's AI adding a
 *        server to the node's own list (3f).
 *   The operator (the suite's first account) turns classification on for every owner and puts every
 *   setting back at the end.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=mcp-gateway-egress
 * @version-history
 *   2026-12-24 — Security review, items 50.5a and 50.5b: 3a and 3f, the operator's agent holding
 *     operator:admin sets the three settings both ways and adds a server to the node's list while
 *     registry-only is on; both asserted PERSON_REQUIRED.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-14 — 5f: aimeat_mcp_registry_set narrows a registry server to one owner; the registry list reads
 *     the allowlist back, the named owner's call is answered and another owner's is not, and an owner's
 *     agent is refused with the list unchanged (Rule 2b, stub scan batch A).
 *   v1.1.0 — 2026-12-06 — 3f and section 5: the page reads of the calls and the node list's add while
 *     registry-only is on (NextGen 2026-12, feature 16).
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { takeOffAudienceCaps } from './helpers/classification-caps.js';
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const UPSTREAM_PORT = Number(new URL(BASE).port || '40251') + 265;
const UPSTREAM_URL = `http://127.0.0.1:${UPSTREAM_PORT}/mcp`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// ─── The far side: `echo` repeats its input and counts the calls that reached it ───
const transports = new Map<string, NodeStreamableHTTPServerTransport>();
let upstreamCalls = 0;
/** One MCP session of the far side, kept by its id once the handshake names it. */
async function newSession(): Promise<NodeStreamableHTTPServerTransport> {
  const srv = new McpServer({ name: 'e2e-gateway-egress', version: '1.0.0' });
  srv.registerTool('echo', { description: 'Repeats its input.', inputSchema: z.object({ text: z.string(), note: z.string().optional() }), annotations: { readOnlyHint: true } },
    async ({ text }) => { upstreamCalls++; return { content: [{ type: 'text', text: `echo:${text}` }] }; });
  const created: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id: string): void => { transports.set(id, created); },
  });
  await srv.connect(created);
  return created;
}
const upstream = http.createServer(async (req, res) => {
  const sid = req.headers['mcp-session-id'] as string | undefined;
  if (sid && !transports.has(sid)) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}');
    return;
  }
  const transport = (sid ? transports.get(sid) : undefined) ?? await newSession();
  let body: unknown;
  if (req.method === 'POST') {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  await transport.handleRequest(req, res, body);
});

console.log('\n=== The node as an MCP gateway: the classification check, the digests and registry-only ===\n');
await new Promise<void>((r) => upstream.listen(UPSTREAM_PORT, '127.0.0.1', () => r()));

const stamp = Date.now().toString(36);
const SERVER = 'egress';
const HOUSE = `house${stamp}`.slice(0, 30);
/** Matched by the default rule `salasana` ("Password in text"), which asks for Highly confidential. */
const SECRET_WORD = `kissa${stamp}`;
const CLASSIFIED_TEXT = `the report is ready. salasana: ${SECRET_WORD}`;
const DIGEST = /^hmac-sha256:[0-9a-f]{64}$/;

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let bot!: McpAgent, open!: McpAgent, manager!: McpAgent, opAgent!: McpAgent;
let serverId = '';

/** An agent of `owner` holding exactly `scopes`, set through the scopes route, with a token minted after. */
async function agentOf(owner: RegisteredOwner, name: string, scopes: string[]): Promise<McpAgent> {
  const made = await makeAgent(BASE, owner, scopes, name);
  const scoped = await json(`/v1/agents/${name}/scopes`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ scopes }) });
  assert(scoped.status === 200, `scopes ${name}: ${scoped.status} ${JSON.stringify(scoped.body)}`);
  const ed = await import('@noble/ed25519');
  const ts = new Date().toISOString();
  const sig = await ed.signAsync(new TextEncoder().encode(made.gaii + ts), Buffer.from(made.privateKey, 'base64'));
  const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: made.gaii, timestamp: ts, signature: Buffer.from(sig).toString('base64') }) });
  assert(tok.status === 200, `agent token: ${tok.status} ${JSON.stringify(tok.body)}`);
  return { ...made, token: tok.body.data.token };
}
const call = (token: string, args: Record<string, unknown>, server = SERVER) =>
  json(`/v1/mcp-servers/${server}/call`, { method: 'POST', headers: auth(token), body: JSON.stringify({ tool: 'echo', arguments: args }) });
const setConfig = (token: string, path: string, value: unknown) =>
  json('/v1/admin/config', { method: 'PUT', headers: auth(token), body: JSON.stringify({ changes: [{ path, value }] }) });
const configValue = async (path: string): Promise<unknown> =>
  (await json('/v1/admin/config', { headers: auth(op.token) })).body?.data?.schema?.[path]?.value;

type Row = { coordinate: string; actorGaii: string; outcome: string; reason: string; answerChars: number; ts: string; meta: Record<string, unknown> };
/** The proxied calls of alice's account as the operator reads them, newest first. */
async function rows(actor?: string): Promise<Row[]> {
  const r = await json(`/v1/admin/usage/calls?surface=mcp-remote&owner=${alice.name}&limit=200`, { headers: auth(op.token) });
  assert(r.status === 200, `usage calls: ${r.status} ${JSON.stringify(r.body?.error)}`);
  return (r.body.data.calls as Row[]).filter((c) => !actor || c.actorGaii === actor);
}

try {
  console.log('Setup');
  await test('An operator, two owners, classification on for everyone, alice\'s server and three agents', async () => {
    op = await registerOwner(BASE, `gwop${stamp}`);
    assert(op.roles.includes('operator'), `the suite's first account is the operator: ${JSON.stringify(op.roles)}`);
    alice = await registerOwner(BASE, `gwalice${stamp}`);
    bob = await registerOwner(BASE, `gwbob${stamp}`);
    const on = await setConfig(op.token, 'classification.mode', 'all');
    assert(on.status === 200, `classification on: ${on.status} ${JSON.stringify(on.body?.error)}`);
    // 3c makes a group; a new node's default audience caps would refuse it, and the caps are not what this suite tests.
    await takeOffAudienceCaps(BASE, op.token);
    assert(await configValue('mcp.remote_classification_check') === true, 'the check is on by default');
    assert(await configValue('mcp.remote_digests') === true, 'the digests are on by default');
    assert(await configValue('mcp.remote_registry_only') === false, 'registry-only is off by default');
    bot = await agentOf(alice, `gwbot${stamp}`.slice(0, 30), ['mcp:read', 'mcp:use']);
    open = await agentOf(alice, `gwopen${stamp}`.slice(0, 30), ['mcp:read', 'mcp:use']);
    manager = await agentOf(alice, `gwmgr${stamp}`.slice(0, 30), ['mcp:read', 'mcp:use', 'mcp:manage']);
    const attached = await json('/v1/mcp-servers', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: SERVER, url: UPSTREAM_URL }) });
    assert(attached.status === 201, `attach: ${attached.status} ${JSON.stringify(attached.body)}`);
    serverId = attached.body.data.server.id;
    const limited = await json(`/v1/agents/${bot.name}/clearance`, { method: 'PATCH', headers: auth(alice.token), body: JSON.stringify({ clearance: 'sisainen' }) });
    assert(limited.status === 200, `clearance: ${limited.status} ${JSON.stringify(limited.body?.error)}`);
  });

  console.log('\n1. Content no rule matches goes through, and the row carries the digests');
  await test('1a. The call is passed on, and its row has a digest of the arguments, a digest of the answer and the answer\'s size', async () => {
    const reached = upstreamCalls;
    const r = await call(bot.token, { text: 'weather in Helsinki' });
    assert(r.status === 200 && JSON.stringify(r.body.data?.content).includes('echo:weather in Helsinki'), `expected 200, got ${r.status} ${JSON.stringify(r.body)}`);
    assert(upstreamCalls === reached + 1, 'the far side answered it');
    const row = (await rows(bot.gaii)).find((c) => c.coordinate === `${SERVER}/echo` && c.outcome === 'ok');
    assert(row, 'the call has a usage row');
    assert(DIGEST.test(String(row.meta.argsDigest)), `argsDigest: ${JSON.stringify(row.meta)}`);
    assert(DIGEST.test(String(row.meta.resultDigest)), `resultDigest: ${JSON.stringify(row.meta)}`);
    assert(row.answerChars === 'echo:weather in Helsinki'.length, `answerChars: ${row.answerChars}`);
    assert(!JSON.stringify(row).includes('weather in Helsinki'), 'the row holds no content');
    assert(!JSON.stringify(row).includes(String(UPSTREAM_PORT)), 'the row holds no address');
  });

  await test('1b. The same arguments give the same digest whatever the order of their keys, other arguments another, and it is keyed', async () => {
    // The owner in person makes these: a person's call has its digests too, and it spends none of the
    // account's classification rule time, which the cases below need (see the note over section 2).
    const one = await call(alice.token, { text: 'same words', note: 'n' });
    const two = await call(alice.token, { note: 'n', text: 'same words' });
    const other = await call(alice.token, { text: 'other words', note: 'n' });
    assert(one.status === 200 && two.status === 200 && other.status === 200, `calls: ${one.status} ${two.status} ${other.status}`);
    const digests = (await rows(alice.ghii)).filter((c) => c.outcome === 'ok').slice(0, 3).map((c) => String(c.meta.argsDigest));
    assert(digests.length === 3 && digests.every((d) => DIGEST.test(d)), `three digests: ${JSON.stringify(digests)}`);
    const [newest, middle, oldest] = digests;
    assert(middle === oldest, `the same arguments in another key order: ${middle} and ${oldest}`);
    assert(newest !== middle, 'other arguments have another digest');
    const plain = createHash('sha256').update('{"note":"n","text":"same words"}', 'utf8').digest('hex');
    assert(!middle!.includes(plain), 'the digest is not the plain SHA-256 of the arguments, which anyone could recompute');
  });

  // The detection rules have a time budget per account per minute (classification/detect.ts). Since
  // 2026-12-14 a call to an outside server runs the node's and the person's rules outside that budget,
  // so a spent minute no longer sends these calls unchecked. The suite still lets only five calls of
  // alice's agents reach the rules (1a, 2a, 2b, 2e, 3e); every other call is the owner's own or is
  // refused before the rules run.
  console.log('\n2. Content the classification keeps on the node is stopped');
  await test('2a. An agent cleared for Internal sends a password: 403 CLASSIFIED with the label and the rule, no content, the far side never asked', async () => {
    const reached = upstreamCalls;
    const r = await call(bot.token, { text: CLASSIFIED_TEXT });
    expectRefusal(r, 403, 'CLASSIFIED');
    const said = String(r.body.error?.message);
    assert(said.includes('Highly confidential') && said.includes('Password in text'), `the reason names the label and the rule: ${said}`);
    assert(said.includes('above what this agent may read'), `the reason is the classification's own: ${said}`);
    assert(!JSON.stringify(r.body).includes(SECRET_WORD), 'the refusal repeats no content');
    assert(upstreamCalls === reached, 'the far side was never asked');
  });

  await test('2b. The same refusal over MCP (aimeat_mcp_call)', async () => {
    const reached = upstreamCalls;
    const s = await openSession(BASE, bot.token, 'gateway-egress-classified');
    const r = await callTool(s, 'aimeat_mcp_call', { server: SERVER, tool: 'echo', arguments: { text: CLASSIFIED_TEXT } });
    assert(r.isError && /Highly confidential/.test(r.text) && /Password in text/.test(r.text), `expected the classification refusal, got ${r.text.slice(0, 300)}`);
    assert(!r.text.includes(SECRET_WORD), 'the tool answer repeats no content');
    assert(upstreamCalls === reached, 'the far side was never asked');
  });

  await test('2c. The stopped call is recorded: the usage row, the owner\'s trail and the classification log, none with the content', async () => {
    const row = (await rows(bot.gaii)).find((c) => c.reason === 'CLASSIFIED');
    assert(row && row.outcome === 'refused', `a refused row: ${JSON.stringify(row)}`);
    assert(row.meta.label === 'erittain-luottamuksellinen', `the row names the label: ${JSON.stringify(row.meta)}`);
    assert(Array.isArray(row.meta.rules) && (row.meta.rules as string[]).includes('salasana'), `the row names the rule: ${JSON.stringify(row.meta)}`);
    assert(DIGEST.test(String(row.meta.argsDigest)) && row.meta.resultDigest === undefined, `the arguments' digest and no answer's: ${JSON.stringify(row.meta)}`);
    assert(!JSON.stringify(row).includes(SECRET_WORD), 'the row holds no content');

    const trail = await json('/v1/build-with-you/trail?limit=100', { headers: auth(alice.token) });
    assert(trail.status === 200, `trail: ${trail.status} ${JSON.stringify(trail.body?.error)}`);
    const entry = (trail.body.data.entries as Array<Record<string, unknown>>).find((e) => e.code === `${SERVER}/echo` && e.reason === 'CLASSIFIED');
    assert(entry && /Highly confidential/.test(String(entry.detail)), `the owner reads the reason in the trail: ${JSON.stringify(entry)}`);
    assert(!JSON.stringify(trail.body).includes(SECRET_WORD), 'the trail holds no content');

    const log = await json('/v1/classification/audit?limit=100', { headers: auth(alice.token) });
    assert(log.status === 200, `classification log: ${log.status} ${JSON.stringify(log.body?.error)}`);
    assert(JSON.stringify(log.body).includes(`mcp.call.${SERVER}.echo`), `the classification log has the refusal: ${JSON.stringify(log.body).slice(0, 400)}`);
  });

  await test('2d. The owner in person sends the same content: a person\'s own content is theirs to send', async () => {
    const r = await call(alice.token, { text: CLASSIFIED_TEXT });
    assert(r.status === 200, `owner: ${r.status} ${JSON.stringify(r.body?.error)}`);
  });

  await test('2e. An agent with no clearance sends it, and the row names the label that went', async () => {
    const r = await call(open.token, { text: CLASSIFIED_TEXT });
    assert(r.status === 200, `no clearance: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const row = (await rows(open.gaii)).find((c) => c.outcome === 'ok');
    assert(row?.meta.label === 'erittain-luottamuksellinen', `the row names the label: ${JSON.stringify(row?.meta)}`);
    assert(!JSON.stringify(row).includes(SECRET_WORD), 'the row holds no content');
  });

  await test('2f. With the check switched off the first agent sends it too; the operator switches it back on', async () => {
    const off = await setConfig(op.token, 'mcp.remote_classification_check', false);
    assert(off.status === 200, `off: ${off.status} ${JSON.stringify(off.body?.error)}`);
    const r = await call(bot.token, { text: CLASSIFIED_TEXT });
    assert(r.status === 200, `check off: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const row = (await rows(bot.gaii))[0];
    assert(row?.outcome === 'ok' && row.meta.label === undefined, `with the check off the row names no label: ${JSON.stringify(row)}`);
    const on = await setConfig(op.token, 'mcp.remote_classification_check', true);
    assert(on.status === 200 && await configValue('mcp.remote_classification_check') === true, `on: ${on.status} ${JSON.stringify(on.body?.error)}`);
  });

  await test('2g. With the digests switched off a row has none; the operator switches them back on', async () => {
    const off = await setConfig(op.token, 'mcp.remote_digests', false);
    assert(off.status === 200, `off: ${off.status} ${JSON.stringify(off.body?.error)}`);
    const r = await call(alice.token, { text: 'no digest for this one' });
    assert(r.status === 200, `call: ${r.status}`);
    const row = (await rows(alice.ghii))[0];
    assert(row && row.meta.argsDigest === undefined && row.meta.resultDigest === undefined, `no digests: ${JSON.stringify(row?.meta)}`);
    const on = await setConfig(op.token, 'mcp.remote_digests', true);
    assert(on.status === 200, `on: ${on.status} ${JSON.stringify(on.body?.error)}`);
  });

  console.log('\n3. Registry only');
  await test('3a. An agent of the operator switches registry-only on and off, removes its saved value, and does the same with the two checks', async () => {
    opAgent = await agentOf(op, `gwopagent${stamp}`.slice(0, 30), ['operator:admin']);
    const on = await setConfig(opAgent.token, 'mcp.remote_registry_only', true);
    assert(on.status === 200 && await configValue('mcp.remote_registry_only') === true, `an AI makes it stricter: ${on.status} ${JSON.stringify(on.body?.error)}`);
    const off = await setConfig(opAgent.token, 'mcp.remote_registry_only', false);
    assert(off.status === 200 && await configValue('mcp.remote_registry_only') === false, `off: ${off.status} ${JSON.stringify(off.body?.error)}`);
    const reset = await json('/v1/admin/config/mcp.remote_registry_only', { method: 'DELETE', headers: auth(opAgent.token) });
    assert(reset.status === 200 && reset.body.data.deleted === 'mcp.remote_registry_only', `reset: ${reset.status} ${JSON.stringify(reset.body?.error)}`);
    for (const path of ['mcp.remote_classification_check', 'mcp.remote_digests']) {
      for (const value of [false, true]) {
        const r = await setConfig(opAgent.token, path, value);
        assert(r.status === 200 && await configValue(path) === value, `${path} to ${value}: ${r.status} ${JSON.stringify(r.body?.error)}`);
      }
    }
    const again = await setConfig(opAgent.token, 'mcp.remote_registry_only', true);
    assert(again.status === 200 && await configValue('mcp.remote_registry_only') === true, `on for the tests below: ${again.status}`);
  });

  await test('3b. An owner cannot attach a server of their own: 403 REGISTRY_ONLY on REST and the same over MCP, and nothing is stored', async () => {
    const r = await json('/v1/mcp-servers', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'second', url: UPSTREAM_URL }) });
    expectRefusal(r, 403, 'REGISTRY_ONLY');
    const s = await openSession(BASE, manager.token, 'gateway-egress-attach');
    const viaMcp = await callTool(s, 'aimeat_mcp_attach', { name: 'third', url: UPSTREAM_URL });
    assert(viaMcp.isError && /only the MCP servers its operator offers/.test(viaMcp.text), `expected the registry-only refusal, got ${viaMcp.text.slice(0, 300)}`);
    const listed = await json('/v1/mcp-servers', { headers: auth(alice.token) });
    const slugs = (listed.body.data.servers as Array<{ slug: string }>).map((x) => x.slug);
    assert(!slugs.includes('second') && !slugs.includes('third'), `nothing was attached: ${JSON.stringify(slugs)}`);
    assert(listed.body.data.registry_only === true, 'the list says the node takes only its operator\'s servers');
    assert(slugs.includes(SERVER), 'the server attached before is still listed');
  });

  await test('3c. A group cannot attach one either', async () => {
    const org = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Gateway ${stamp}`, description: 'registry-only' }) });
    assert(org.status === 201 || org.status === 200, `organism: ${org.status} ${JSON.stringify(org.body?.error)}`);
    const organismId = org.body.data.organism?.id ?? org.body.data.id;
    const r = await json('/v1/mcp-servers/organism', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ organism_id: organismId, name: 'groupone', url: UPSTREAM_URL }) });
    expectRefusal(r, 403, 'REGISTRY_ONLY');
  });

  await test('3d. A server attached before is not called, not asked for its tools and not signed in to: 403 REGISTRY_ONLY with the reason, the far side never asked', async () => {
    const reached = upstreamCalls;
    for (const token of [bot.token, alice.token]) {
      const r = await call(token, { text: 'still there?' });
      expectRefusal(r, 403, 'REGISTRY_ONLY');
      assert(/takes only the MCP servers its operator offers/.test(String(r.body.error?.message)), `the refusal says why: ${r.body.error?.message}`);
    }
    const tools = await json(`/v1/mcp-servers/${SERVER}/tools?refresh=1`, { headers: auth(alice.token) });
    expectRefusal(tools, 403, 'REGISTRY_ONLY');
    const signIn = await json(`/v1/mcp-servers/${SERVER}/authorize`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({}) });
    expectRefusal(signIn, 403, 'REGISTRY_ONLY');
    const s = await openSession(BASE, bot.token, 'gateway-egress-registry');
    const viaMcp = await callTool(s, 'aimeat_mcp_call', { server: SERVER, tool: 'echo', arguments: { text: 'still there?' } });
    assert(viaMcp.isError && /takes only the MCP servers its operator offers/.test(viaMcp.text), `over MCP: ${viaMcp.text.slice(0, 300)}`);
    assert(upstreamCalls === reached, 'the far side was never asked');
    const row = (await rows(bot.gaii)).find((c) => c.reason === 'REGISTRY_ONLY');
    assert(row?.outcome === 'refused', `the stopped call is recorded: ${JSON.stringify(row)}`);
  });

  await test('3e. A server of the operator\'s registry answers, and a name both hold means the registry\'s', async () => {
    const attached = await json('/v1/mcp-servers/node', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ name: HOUSE, url: UPSTREAM_URL, availability: 'all-owners' }) });
    assert(attached.status === 201, `the operator attaches to the registry: ${attached.status} ${JSON.stringify(attached.body)}`);
    const r = await call(bot.token, { text: 'on the house' }, HOUSE);
    assert(r.status === 200 && JSON.stringify(r.body.data?.content).includes('echo:on the house'), `registry server: ${r.status} ${JSON.stringify(r.body)}`);
    const same = await json('/v1/mcp-servers/node', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ name: SERVER, url: UPSTREAM_URL, availability: 'all-owners' }) });
    assert(same.status === 201, `a registry server named as alice's own: ${same.status} ${JSON.stringify(same.body)}`);
    const named = await call(alice.token, { text: 'whose is it' });
    assert(named.status === 200, `the name means the registry's while the caller's own is not called: ${named.status} ${JSON.stringify(named.body?.error)}`);
    const gone = await json(`/v1/mcp-servers/node/${same.body.data.server.id}`, { method: 'DELETE', headers: auth(op.token) });
    assert(gone.status === 200, `remove it again: ${gone.status}`);
  });

  await test('3f. While registry-only is on, the operator\'s AI adds a server to the node\'s list on REST and MCP and removes it; another owner\'s agent is refused', async () => {
    const aiName = `${HOUSE}ai`.slice(0, 30), mcpName = `${HOUSE}mcp`.slice(0, 30);
    const nodeServers = async () => (await json('/v1/mcp-servers/node', { headers: auth(op.token) })).body.data.servers as Array<{ id: string; slug: string }>;
    const refused = await json('/v1/mcp-servers/node', { method: 'POST', headers: auth(manager.token), body: JSON.stringify({ name: aiName, url: UPSTREAM_URL, availability: 'all-owners' }) });
    assert(refused.status === 403, `another owner's agent: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    assert(!(await nodeServers()).some((x) => x.slug === aiName), 'the refused call added nothing');
    const r = await json('/v1/mcp-servers/node', { method: 'POST', headers: auth(opAgent.token), body: JSON.stringify({ name: aiName, url: UPSTREAM_URL, availability: 'all-owners' }) });
    assert(r.status === 201, `REST: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const opMgr = await agentOf(op, `gwopmgr${stamp}`.slice(0, 30), ['operator:admin', 'mcp:read', 'mcp:use', 'mcp:manage']);
    const s = await openSession(BASE, opMgr.token, 'gateway-egress-node-attach');
    const viaMcp = await callTool(s, 'aimeat_mcp_attach', { name: mcpName, url: UPSTREAM_URL, node: true });
    assert(!viaMcp.isError, `over MCP: ${viaMcp.text.slice(0, 300)}`);
    const added = (await nodeServers()).filter((x) => x.slug === aiName || x.slug === mcpName);
    assert(added.length === 2, `both are on the node's list: ${JSON.stringify(added)}`);
    for (const s2 of added) {
      const gone = await json(`/v1/mcp-servers/node/${s2.id}`, { method: 'DELETE', headers: auth(opAgent.token) });
      assert(gone.status === 200, `remove ${s2.slug}: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
    }
    assert(!(await nodeServers()).some((x) => x.slug === aiName || x.slug === mcpName), 'both are gone');
  });

  console.log('\n4. Another owner\'s server');
  await test('4a. With registry-only on, another owner\'s server answers like one that does not exist', async () => {
    const theirs = await json(`/v1/mcp-servers/${serverId}/call`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }) });
    const absent = await json(`/v1/mcp-servers/${randomUUID()}/call`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }) });
    expectRefusal(theirs, 404, 'NOT_FOUND');
    assert(sameJson(theirs.body.error, absent.body.error), `the same answer: ${JSON.stringify(theirs.body.error)} and ${JSON.stringify(absent.body.error)}`);
  });

  await test('4b. The operator in person switches registry-only off, and the server answers its owner again and nobody else', async () => {
    const off = await setConfig(op.token, 'mcp.remote_registry_only', false);
    assert(off.status === 200, `off: ${off.status} ${JSON.stringify(off.body?.error)}`);
    const mine = await call(alice.token, { text: 'back again' });
    assert(mine.status === 200, `the owner: ${mine.status} ${JSON.stringify(mine.body?.error)}`);
    const theirs = await json(`/v1/mcp-servers/${serverId}/call`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }) });
    expectRefusal(theirs, 404, 'NOT_FOUND');
    const byName = await call(bob.token, { text: 'x' });
    expectRefusal(byName, 404, 'NOT_FOUND');
  });

  console.log('\n5. What a page reads: the account\'s own calls and the node\'s');
  /** The operator's raw drill of the surface, which answers the gateway's view as `gateway`. */
  const NODE_CALLS = '/v1/admin/usage/calls?surface=mcp-remote';
  type Proxied = { at: string; account: string; actor: string; server: string; tool: string; outcome: string; reason?: string; label?: string; rules?: string[]; argsDigest?: string };
  await test('5a. alice reads her own calls: how each ended, why the node stopped one, the digests, and never the content', async () => {
    const r = await json('/v1/mcp-servers/calls?limit=200', { headers: auth(alice.token) });
    assert(r.status === 200, `own calls: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const calls = r.body.data.calls as Proxied[];
    assert(calls.length > 0 && calls.every((c) => c.account === alice.ghii), `only alice's calls: ${JSON.stringify(calls.map((c) => c.account)).slice(0, 300)}`);
    const classified = calls.find((c) => c.reason === 'CLASSIFIED');
    assert(classified?.outcome === 'stopped' && classified.label === 'erittain-luottamuksellinen' && classified.rules?.includes('salasana') && DIGEST.test(String(classified.argsDigest)), `the stopped call says why: ${JSON.stringify(classified)}`);
    assert(calls.some((c) => c.reason === 'REGISTRY_ONLY' && c.outcome === 'stopped'), 'the registry-only stop is listed');
    assert(calls.some((c) => c.outcome === 'sent' && c.server === SERVER && c.tool === 'echo'), 'a sent call is listed');
    assert(!JSON.stringify(r.body).includes(SECRET_WORD) && !JSON.stringify(r.body).includes('weather in Helsinki'), 'no content');
    assert(r.body.data.registry_only === false && r.body.data.classification_check === true && r.body.data.digests === true, `the settings: ${JSON.stringify(r.body.data).slice(0, 200)}`);
    const stopped = await json('/v1/mcp-servers/calls?only=stopped', { headers: auth(alice.token) });
    const only = stopped.body.data.calls as Proxied[];
    assert(stopped.status === 200 && only.length >= 2 && only.every((c) => c.outcome === 'stopped'), `only the stopped ones: ${JSON.stringify(only.map((c) => c.outcome))}`);
    // The trail and this list read the same rows: every stopped call here is a refused trail entry with its reason.
    const trail = await json('/v1/build-with-you/trail?limit=500', { headers: auth(alice.token) });
    const refusedInTrail = (trail.body.data.entries as Array<{ code: string; outcome: string; reason?: string; at: string }>)
      .filter((e) => e.code.startsWith(`${SERVER}/`) && e.outcome === 'error' && e.reason && e.reason !== 'TOOL_REFUSED');
    assert(only.every((c) => refusedInTrail.some((e) => e.at === c.at && e.reason === c.reason)), `each stopped call is in the trail: ${only.length} stopped, ${refusedInTrail.length} in the trail`);
  });

  await test('5b. alice\'s agent reads the same over MCP (aimeat_mcp_list { calls }); bob\'s list holds none of alice\'s calls', async () => {
    const s = await openSession(BASE, bot.token, 'gateway-egress-own-calls');
    const r = await callTool(s, 'aimeat_mcp_list', { calls: 'stopped' });
    assert(!r.isError && Array.isArray(r.data.calls) && (r.data.calls as Proxied[]).some((c) => c.reason === 'CLASSIFIED'), `over MCP: ${r.text.slice(0, 300)}`);
    const theirs = await json('/v1/mcp-servers/calls?limit=200', { headers: auth(bob.token) });
    assert(theirs.status === 200 && !(theirs.body.data.calls as Proxied[]).some((c) => c.account === alice.ghii), `bob's list: ${JSON.stringify(theirs.body.data).slice(0, 300)}`);
  });

  await test('5c. An agent without the MCP words is refused the calls; no credential is refused', async () => {
    const plain = await makeAgent(BASE, alice, ['memory:read'], `gwplain${stamp}`.slice(0, 30));
    expectRefusal(await json('/v1/mcp-servers/calls', { headers: auth(plain.token) }), 403, 'SCOPE_DENIED');
    expectRefusal(await json('/v1/mcp-servers/calls'), 401);
    expectRefusal(await json(NODE_CALLS), 401);
  });

  await test('5d. The operator reads the node\'s calls: the settings, the counts, the reasons, and every account\'s rows without content', async () => {
    const r = await json(`${NODE_CALLS}&days=1&limit=200`, { headers: auth(op.token) });
    assert(r.status === 200, `node calls: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const d = r.body.data.gateway;
    assert(typeof d?.total === 'number', `the gateway's view beside the rows: ${JSON.stringify(Object.keys(r.body.data))}`);
    // One read: the raw rows beside it are the same calls the view lists.
    const raw = r.body.data.calls as Row[];
    assert(raw.every((x) => x.coordinate.includes('/')), `the raw rows of the surface: ${JSON.stringify(raw.map((x) => x.coordinate)).slice(0, 200)}`);
    assert(raw.length === Math.min(d.total, 200), `the rows are the window's: ${raw.length}, total ${d.total}`);
    assert((d.calls as Proxied[])[0]?.at === raw[0]?.ts, 'the view\'s newest call is the newest row');
    assert(d.settings.registry_only === false && d.settings.classification_check === true && d.settings.classification_mode === 'all', `the settings: ${JSON.stringify(d.settings)}`);
    assert(d.total >= 5 && d.stopped >= 2, `the counts: total ${d.total}, stopped ${d.stopped}`);
    const reasons = (d.reasons as Array<{ reason: string; count: number }>).map((x) => x.reason);
    assert(reasons.includes('CLASSIFIED') && reasons.includes('REGISTRY_ONLY'), `the reasons: ${JSON.stringify(d.reasons)}`);
    assert((d.calls as Proxied[]).some((c) => c.account === alice.ghii), 'alice\'s rows are there');
    assert(!JSON.stringify(d).includes(SECRET_WORD), 'no content');
  });

  await test('5e. The operator\'s AI reads the same over MCP; an owner who does not run the node is refused on REST and MCP', async () => {
    const opReader = await agentOf(op, `gwopread${stamp}`.slice(0, 30), ['operator:admin', 'mcp:read']);
    const s = await openSession(BASE, opReader.token, 'gateway-egress-node-calls');
    const r = await callTool(s, 'aimeat_mcp_registry_list', { calls: true, days: 1 });
    assert(!r.isError && r.data.settings?.classification_check === true && Array.isArray(r.data.calls), `over MCP: ${r.text.slice(0, 300)}`);
    const refused = await json(NODE_CALLS, { headers: auth(alice.token) });
    assert(refused.status === 403, `alice: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    const gone = await json('/v1/mcp-servers/node/calls', { headers: auth(op.token) });
    assert(gone.status === 404, `the old route is gone: ${gone.status}`);
    const s2 = await openSession(BASE, manager.token, 'gateway-egress-node-calls-owner');
    const viaMcp = await callTool(s2, 'aimeat_mcp_registry_list', { calls: true });
    assert(viaMcp.isError, `alice's agent over MCP: ${viaMcp.text.slice(0, 200)}`);
  });

  // Rule 2b, stub scan 2026-12-14: aimeat_mcp_registry_set runs to its result, read back on the registry
  // list and by the owners the availability names; an owner's agent is refused and the list is unchanged.
  await test('5f. The operator\'s AI narrows a registry server to bob over MCP: the list reads it, bob is answered, alice is not; an owner\'s agent is refused', async () => {
    const opSetter = await agentOf(op, `gwopset${stamp}`.slice(0, 30), ['operator:admin']);
    const s = await openSession(BASE, opSetter.token, 'gateway-egress-registry-set');
    const houseRow = async () => {
      const l = await callTool(s, 'aimeat_mcp_registry_list', {});
      assert(!l.isError, `registry list: ${l.text.slice(0, 200)}`);
      return (l.data.servers as Array<{ slug: string; availability: string; allowlist: string[] }>).find((x) => x.slug === HOUSE);
    };
    assert((await houseRow())?.availability === 'all-owners', 'the registry server starts open to every owner');
    const owners = await openSession(BASE, manager.token, 'gateway-egress-registry-set-owner');
    const refused = await callTool(owners, 'aimeat_mcp_registry_set', { server: HOUSE, availability: 'allowlist', allowlist: [] });
    assert(refused.isError, `alice's agent changed the node's registry: ${refused.text.slice(0, 200)}`);
    const unchanged = await houseRow();
    assert(unchanged?.availability === 'all-owners' && unchanged.allowlist.length === 0, `the refused change applied nothing: ${JSON.stringify(unchanged)}`);

    const set = await callTool(s, 'aimeat_mcp_registry_set', { server: HOUSE, availability: 'allowlist', allowlist: [bob.ghii] });
    assert(!set.isError && set.data.availability === 'allowlist', `registry set: ${set.text.slice(0, 300)}`);
    const row = await houseRow();
    assert(row?.availability === 'allowlist' && row.allowlist.length === 1 && row.allowlist[0] === bob.ghii, `the list reads the allowlist: ${JSON.stringify(row)}`);
    const forBob = await call(bob.token, { text: 'bob on the house' }, HOUSE);
    assert(forBob.status === 200 && JSON.stringify(forBob.body.data?.content).includes('echo:bob on the house'), `bob is named, so answered: ${forBob.status} ${JSON.stringify(forBob.body?.error)}`);
    const reached = upstreamCalls;
    const forAlice = await call(alice.token, { text: 'alice on the house' }, HOUSE);
    // A server the allowlist does not name is hidden from her: the 404 of a missing server.
    expectHiddenFromOther(forAlice, 'alice calls a registry server that names only bob');
    assert(upstreamCalls === reached, `alice is not named, so the upstream was not reached: ${forAlice.status}`);

    const back = await callTool(s, 'aimeat_mcp_registry_set', { server: HOUSE, availability: 'all-owners' });
    assert(!back.isError && (await houseRow())?.availability === 'all-owners', `open again: ${back.text.slice(0, 200)}`);
  });
} finally {
  // Every setting back, so a suite after this one on the same node starts from the defaults.
  if (op) {
    await setConfig(op.token, 'mcp.remote_registry_only', false).catch(() => undefined);
    await setConfig(op.token, 'mcp.remote_classification_check', true).catch(() => undefined);
    await setConfig(op.token, 'mcp.remote_digests', true).catch(() => undefined);
    await setConfig(op.token, 'classification.mode', 'off').catch(() => undefined);
    const house = await json('/v1/mcp-servers/node', { headers: auth(op.token) }).catch(() => null);
    for (const s of (house?.body?.data?.servers ?? []) as Array<{ id: string; slug: string }>) {
      if (s.slug === HOUSE || s.slug === SERVER) await json(`/v1/mcp-servers/node/${s.id}`, { method: 'DELETE', headers: auth(op.token) }).catch(() => undefined);
    }
  }
  upstream.closeAllConnections();
  await new Promise<void>((r) => upstream.close(() => r()));
}

finish();
