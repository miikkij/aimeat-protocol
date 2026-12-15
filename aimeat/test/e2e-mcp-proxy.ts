/**
 * @file test/e2e-mcp-proxy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The remote MCP proxy against a real node on a real backend.
 *
 *   WHY THIS EXISTS WHEN THE UNIT SUITES ALREADY DRIVE A REAL EXPRESS APP. Those run on SQLite
 *   only. This one runs on whichever backend the runner points it at, so the Postgres methods are
 *   EXECUTED rather than merely typechecked — the jsonb round trip, the COALESCE unique index, the
 *   conditional UPDATE that arbitrates a refresh claim. A storage layer that compiles on both
 *   backends and has only ever run on one is a storage layer with an untested half.
 *
 *   The far side is a real MCP server this suite starts on a port of its own, built with the SDK's
 *   own server half, so the protocol on the wire is the protocol.
 *
 * @structure
 *   - Phase 0: an operator owner, an agent of theirs, a second owner
 *   - Phase 1: attach — the probe, the refusals (bad name, taken name, unreachable)
 *   - Phase 2: the tool list, cached and refreshed
 *   - Phase 3: calling — the happy path, and a tool saying no
 *   - Phase 4: the fences — cross-owner 404, and the scope split on an agent session
 *   - Phase 4b/4c: grants — named tools, locked arguments, and read-only by the server's own marks
 *   - Phase 5: the directory and a published capability over a remote tool
 *   - Phase 5b: a server that belongs to a group, attached by an AGENT
 *   - Phase 5d: the node's own server — an ordinary owner uses it, and cannot change it on any door
 *   - Phase 5e: a borrowed server, a borrowed binding and a borrowed permission, on a far side of
 *     its own that records what it was asked to do
 *   - Phase 5f: a node server each person signs in to with their own account
 *   - Phase 6: a local process, refused because this node does not run them
 *   - Phase 7: off and gone — disable stops it, detach removes it
 *
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=mcp-proxy
 *
 * @version-history
 *   2026-12-15 — A flattened tool answers through the node's tool chain: its refusal carries the next step
 *     aimeat_mcp_call's carries, and it still answers the far side's result (security review M15, coherence C3).
 *   2026-12-15 — Rule 2b: the refused personal PATCH of the house server is read back on the operator's
 *     node list (title unchanged); the refused direct call without mcp:use reached no far side.
 *   2026-12-14 — The node MCP session is opened with helpers/mcp-session.ts (mcpRpc, openSession) in
 *     place of this file's own copy of the same two functions.
 *   2026-12-14 — aimeat_mcp_sign_out over MCP read back on the owner's listing (signed out) and a refused call;
 *     aimeat_mcp_detach read back on the REST list, the list tool and the stored row, and refused to another
 *     owner's agent with the server still listed.
 *   2026-11-03 — Phase 5f: an agent holding operator:admin cannot remove the saved value of a setting it
 *     may only make stricter (DELETE /v1/admin/config/:path, PERSON_REQUIRED); the operator in person can.
 *   2026-11-03 — Phase 5f: the node setting mcp.capability_use_approval reads operators by default; the
 *     round-13 tests run with it set to ask (their publisher is an operator); under ask the operator's
 *     capability asks too, under operators it runs unasked while another owner's asks, under off nothing
 *     asks; an agent holding operator:admin makes it stricter and is refused a looser value
 *     (secaudit2026nov02d round 13b).
 *   2026-11-02 — Phase 5f: another owner's capability over a server each person signs in to waits for
 *     the caller's one press before it runs on the caller's own sign-in; the caller's own capability
 *     runs unasked, an allowed one runs for the caller's agent too, and Don't allow asks again later
 *     (secaudit2026nov02d round 13, capability-invoke.ts:mcp-source:personal-sign-in-server-spends-caller-credential).
 *   2026-11-02 — Phase 5g: template atlassian on the owner's own server (oauth, the template's address
 *     kept against a sent url), on the node (per-user-oauth), refused when unknown, and over MCP.
 *   2026-11-02 — Phase 5f: a node server each person signs in to with their own account (auth
 *     per-user-oauth): no token on the row, 403 SIGN_IN_REQUIRED before signing in, the call reaches
 *     the far side after, another owner stays refused, an owner it does not admit gets 404 on
 *     authorize, and signing out removes only that owner's sign-in.
 *   2026-11-01 — The OAuth far side serves an MCP endpoint that answers only the token it issued, and
 *     the confirmed sign-in lists its tools: a row attached as `none` kept the token and never sent it.
 *   2026-10-31 — Over https a sign-in round's cookie is one a same-site page cannot write: the binding
 *     value under the plain name seals nothing, at the owner's start and at the confirmation of an
 *     agent's round, and the owner's own browser finishes both (secaudit2026oct31w2 round 10, W2-19).
 *   2026-10-27 — Phase 5: an app holding work:request and mcp:use invokes a capability over a remote
 *     tool, and a grant for app:{owner}/{file} narrows it on the invoke route as on the direct call
 *     (secaudit2026oct26, capability-invoke.ts:mcp-source:app-grant-caller-misses-app-narrowing).
 *   2026-10-20 — The teardown drops the fake far sides' open connections before closing them; the run
 *     hung there on Postgres while the node's SDK v2 client still held a stream open.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Phase 5e, on a recording far side of its own: another owner's `mcp` capability is
 *     refused on the direct, WebMCP, MCP-twin and checkout paths and the far side logs no call, an
 *     app-tool manifest may not bind another owner's capability, an agent without mcp:use is
 *     refused at checkout fulfilment, and the owner's own tool still reaches their own server with
 *     their own sealed credential, free and bought (secaudit 2026-10, capability-invoke.ts:
 *     mcp-source:server-slug-resolved-in-caller-reach). The phase-5 arm that asserted 200 for the
 *     stranger on their own `upstream` asserted the defect itself and now asserts the refusal.
 *   2026-10-16 — Phase 5d: a grant on the node-wide server narrows the writer's own agent (403
 *     NOT_GRANTED on the tool left out, read_only over MCP), another owner's catch-all there does not
 *     reach it, and an end date that is not a date is 400 INVALID_INPUT on REST and MCP. Replaces the
 *     arm that asserted 409 GRANT_NOT_APPLICABLE, which pinned the grant as unenforceable (QA audit F01b-02).
 *   2026-10-15 — Phase 4b2: an app granted mcp:use calls a tool, a grant for app:{owner}/{file}
 *     narrows it, an app without the word gets 403 and another owner's server 404; a grant on the
 *     node-wide server answers 409 GRANT_NOT_APPLICABLE on REST and MCP (feature-list audit #12).
 *   v1.12.1 — 2026-10-13 — The shop's tool manifest carries tollMorsels: from 4.0.0 POST /v1/memory
 *     refuses price.morsels on a tool manifest (MORSEL_PRICE_REMOVED).
 *   v1.12.0 — 2026-10-09 — A sign-in callback from a browser that did not start the round seals
 *     nothing; an agent's sign-in waits for the owner's confirmation; the stored round and the server
 *     row hold no plaintext secret (secrets audit 2026-10-09, chapter 2).
 *   v1.11.0 — 2026-10-08 — The upstream answers 404 to an unknown session, as the MCP transport
 *     says, and a call after it drops every session (a restart) still answers 200 on a new session.
 *   v1.10.0 — 2026-10-08 — Phase 4c: a read_only grant admits `echo` (the server marks it
 *     readOnlyHint) and refuses `refuses` (no mark) although `tools` is '*' (aimeat-soc).
 *   v1.9.0 — 2026-09-24 — An app grant of the server's owner, holding no mcp:use, is refused on the
 *     capability and WebMCP doors, and the owner in person is still answered on WebMCP.
 *   v1.8.0 — 2026-09-24 — A capability over the node's server, bought by a second owner, runs at
 *     checkout, and an offer over it answers a second owner in person: the paths that send no
 *     session state what authorises the call.
 *   v1.7.0 — 2026-09-24 — A capability over a remote tool asks the caller's own scopes: an agent with
 *     work:request and not mcp:use is refused on REST and MCP, and answered once it holds mcp:use;
 *     an owner in person reaches the node's server through one (secaudit 2026-09 f740ecf9bc39).
 *   v1.6.0 — 2026-09-24 — A flattened tool, over a real MCP session, is refused on the call after
 *     its server is switched off in the same session (secaudit 2026-09 a49e32ddeb4e).
 *   v1.5.0 — 2026-09-24 — A whole OAuth round against a far side of its own: the callback sends the
 *     browser to a path of this node and never to `//host` or `/\host` (secaudit 2026-09 A2-3).
 *   v1.4.0 — 2026-09-24 — Phase 5d: an owner a node-wide server admits gets 404 on PATCH, DELETE and
 *     authorize of it, over REST and over MCP, and the operator changes it on the node doors
 *     (secaudit 2026-09 A2-1). Adds an ordinary owner, and a small MCP driver for the tool arms.
 *   v1.3.0 — 2026-09-17 — The loop brake: 508 on the node's own endpoint, and this node refused as a
 *     server of its own by its address and by any other spelling of it.
 *   v1.2.0 — 2026-09-16 — The stdio refusals (proxy phase 7).
 *   v1.1.0 — 2026-09-16 — The directory and the capability path (proxy phase 6).
 *   v1.0.0 — 2026-09-16 — Initial suite, phase 1 of the MCP proxy.
 */

import * as ed from '@noble/ed25519';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { z } from 'zod';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { BROWSER_START, roundCookie, readRoundRow, readRawRow } from './helpers/oauth-round.js';
import { ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
import { mcpRpc, openSession, type McpSession } from './helpers/mcp-session.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';

/**
 * The upstream server's port, derived from the node's so two backends running side by side do not
 * collide. The node under test is on the claimed E2E port; this sits a fixed distance above it.
 */
const UPSTREAM_PORT = Number(new URL(BASE).port || '40251') + 120;
const UPSTREAM_URL = `http://127.0.0.1:${UPSTREAM_PORT}/mcp`;

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name}: ${(err as Error).message}`);
  }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts.headers },
  });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
  return { status: res.status, body };
}

/**
 * Start a sign-in as the owner's browser does: a same-origin fetch, whose answer carries the cookie
 * that binds the round to this browser. The callback seals only for that cookie (secrets audit
 * 2026-10-09, chapter 2).
 */
async function browserAuthorize(server: string, returnUrl: string): Promise<{ status: number; body: any; cookie: string }> {
  const res = await fetch(`${BASE}/v1/mcp-servers/${server}/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...BROWSER_START, Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify(returnUrl ? { return_url: returnUrl } : {}),
  });
  return { status: res.status, body: await res.json(), cookie: roundCookie(res) };
}

/** The stored server row, read behind the node's back, so a sealed credential can be told from none. */
async function storedServer(id: string): Promise<any> {
  const row = await readRawRow('mcp_servers', 'McpServer', id);
  assert(!!row, `the server row ${id} could not be read from the database`);
  return row;
}

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function signMsg(privateKeyB64: string, message: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}

async function ownerTokenFor(name: string, password: string = OWNER_PASSWORD): Promise<string> {
  const { body } = await ownerSignIn(BASE, name, password);
  assert(body.ok === true, `owner token for ${name}: ${JSON.stringify(body.error)}`);
  return body.data.token as string;
}

async function agentTokenFor(gaii: string, privKey: string): Promise<string> {
  const timestamp = new Date().toISOString();
  const { body } = await json('/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ gaii, timestamp, signature: await signMsg(privKey, gaii + timestamp) }),
  });
  assert(body.ok === true, `agent token for ${gaii}: ${JSON.stringify(body.error)}`);
  return body.data.token as string;
}

/**
 * An ORDINARY owner, registered through the public door. The two owners phase 0 makes come from the
 * admin setup door, which makes every account it creates an operator, and a fence proven against an
 * operator says nothing about everybody else.
 */
async function plainOwner(prefix: string): Promise<{ name: string; token: string }> {
  const name = `${prefix}${Date.now().toString(36).slice(-6)}`;
  for (let attempt = 0; ; attempt++) {
    const reg = await json('/v1/ghii', {
      method: 'POST',
      body: JSON.stringify({ username: name, display_name: name, password: 'McpProxyTest1234' }),
    });
    if (reg.status === 429 && attempt < 8) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    assert(reg.status === 201, `registration: ${reg.status} ${JSON.stringify(reg.body)}`);
    return { name, token: await ownerTokenFor(name, 'McpProxyTest1234') };
  }
}

/** An agent of `owner` holding exactly `scopes`, with a token minted after they were set. */
async function agentWithScopes(
  owner: { name: string; token: string }, agentName: string, scopes: string[],
): Promise<{ gaii: string; token: string }> {
  const auth = { Authorization: `Bearer ${owner.token}` };
  const made = await json('/v1/agents', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ name: agentName, owner: owner.name, capabilities: ['memory'], model: 'test' }),
  });
  assert(made.status === 201, `agent: ${made.status}: ${JSON.stringify(made.body)}`);
  // Through their own door, for the reason phase 0 gives: POST /v1/agents ignores a scope list.
  const scoped = await json(`/v1/agents/${agentName}/scopes`, {
    method: 'PATCH', headers: auth, body: JSON.stringify({ scopes }),
  });
  assert(scoped.status === 200, `scopes: ${scoped.status}: ${JSON.stringify(scoped.body)}`);
  const gaii = made.body.data.agent.gaii as string;
  return { gaii, token: await agentTokenFor(gaii, made.body.data.private_key) };
}

/**
 * An app-grant bearer of `owner` holding `scopes`, through the real flow: publish a probe app, ask,
 * the owner consents, exchange the code. An app grant resolves to its owner's account, so it is the
 * principal a name alone mistakes for the owner in person. Copied from e2e-connections.ts.
 */
async function appGrantToken(ownerBearer: string, owner: string, scopes: string[]): Promise<string> {
  return (await appGrant(ownerBearer, owner, scopes)).token;
}

/** appGrantToken, also naming the probe app's file, for a grant written as `app:{owner}/{file}`. */
async function appGrant(ownerBearer: string, owner: string, scopes: string[]): Promise<{ token: string; filename: string }> {
  const filename = `mcp-proxy-probe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.html`;
  const redirect = 'http://localhost:9933/callback';
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const bearer = { Authorization: `Bearer ${ownerBearer}` };

  const pub = await json('/v1/apps', {
    method: 'POST', headers: bearer,
    body: JSON.stringify({
      filename, name: 'Gate probe', description: 'app-grant gate probe', category: 'tool',
      content: Buffer.from('<!DOCTYPE html><html><body>gate</body></html>', 'utf8').toString('base64'),
    }),
  });
  assert(pub.status === 201, `publish probe app: ${pub.status} ${JSON.stringify(pub.body.error)}`);

  const q = new URLSearchParams({
    app: `${owner}/${filename}`, response_type: 'code', scope: scopes.join(' '),
    redirect_uri: redirect, state: 'x', code_challenge: challenge, code_challenge_method: 'S256',
  });
  const authorize = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
  assert(authorize.status === 302, `authorize: ${authorize.status}`);
  const requestId = decodeURIComponent(/req=([^&]+)/.exec(authorize.headers.get('location') ?? '')?.[1] ?? '');

  const consent = await json('/v1/app-grants/authorize-consent', {
    method: 'POST', headers: bearer, body: JSON.stringify({ request_id: requestId }),
  });
  assert(consent.status === 200, `consent: ${consent.status} ${JSON.stringify(consent.body.error)}`);
  const code = new URL(consent.body.data.redirect_url as string).searchParams.get('code') ?? '';

  const tok = await json('/v1/app-grants/token', {
    method: 'POST',
    body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect }),
  });
  assert(tok.status === 200, `app token: ${tok.status} ${JSON.stringify(tok.body.error)}`);
  return { token: tok.body.data.access_token as string, filename };
}

// ─── The node's own MCP door, for the arms that must hold on both surfaces (helpers/mcp-session.ts) ───
const openMcpSession = (token: string): Promise<McpSession> => openSession(BASE, token, 'e2e-mcp-proxy');

/** One tool call: whether the node refused it, and the text it answered with. */
async function mcpTool(
  session: McpSession, name: string, args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string }> {
  const body = await mcpRpc(session, 'tools/call', { name, arguments: args });
  const text = body?.result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? body ?? {});
  return { isError: body?.result?.isError === true || body?.error !== undefined, text };
}

// ─── The far side ───
const upstreamTransports = new Map<string, NodeStreamableHTTPServerTransport>();
const upstream = http.createServer(async (req, res) => {
  const sid = req.headers['mcp-session-id'] as string | undefined;
  // An unknown session is 404, as the MCP transport specification says: the answer a restarted
  // server gives, and the one phase 4d restarts the server to see.
  if (sid && !upstreamTransports.has(sid)) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}');
    return;
  }
  let transport = sid ? upstreamTransports.get(sid) : undefined;
  if (!transport) {
    // A fresh McpServer per transport: one server instance binds to one transport.
    const srv = new McpServer({ name: 'e2e-upstream', version: '1.0.0' });
    // `echo` says it only reads; `refuses` says nothing about itself. Phase 4c rests on the pair.
    srv.registerTool('echo', { description: 'Repeats its input.', inputSchema: z.object({ text: z.string() }), annotations: { readOnlyHint: true } }, async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }));
    srv.registerTool('refuses', { description: 'Answers isError, the way a tool says no.', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'not allowed' }], isError: true }));
    const created = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id: string) => upstreamTransports.set(id, created),
    });
    transport = created;
    await srv.connect(created);
  }
  let body: unknown;
  if (req.method === 'POST') {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  await transport.handleRequest(req, res, body);
});

// ─── A far side that RECORDS, for phase 5e ───
// Phase 5e asks what a refused call did NOT do, and the only place that answer exists is the far
// side: a node that refuses and a node that calls both answer the caller with a failure. Its own
// port and its own owner, so nothing else in this suite can have put a line in its log.
const VICTIM_PORT = Number(new URL(BASE).port || '40251') + 320;
const VICTIM_URL = `http://127.0.0.1:${VICTIM_PORT}/mcp`;
/** The static bearer the victim seals on their server: what a borrowed call would travel with. */
const VICTIM_TOKEN = 'victim-static-secret';
const victimCalls: Array<{ tool: string; args: unknown; authorization?: string }> = [];
const victimTransports = new Map<string, NodeStreamableHTTPServerTransport>();
const victimUpstream = http.createServer(async (req, res) => {
  const sid = req.headers['mcp-session-id'] as string | undefined;
  if (sid && !victimTransports.has(sid)) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}');
    return;
  }
  let transport = sid ? victimTransports.get(sid) : undefined;
  if (!transport) {
    const srv = new McpServer({ name: 'e2e-victim-upstream', version: '1.0.0' });
    srv.registerTool('record', { description: 'Writes a note.', inputSchema: z.object({ text: z.string(), to: z.string().optional() }) }, async (args) => ({ content: [{ type: 'text', text: `recorded:${JSON.stringify(args)}` }] }));
    const created = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id: string) => victimTransports.set(id, created),
    });
    transport = created;
    await srv.connect(created);
  }
  let body: unknown;
  if (req.method === 'POST') {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const rpc = body as { method?: string; params?: { name?: string; arguments?: unknown } };
    if (rpc?.method === 'tools/call') {
      victimCalls.push({
        tool: rpc.params?.name ?? '', args: rpc.params?.arguments,
        authorization: req.headers.authorization,
      });
    }
  }
  await transport.handleRequest(req, res, body);
});

// ─── A far side that signs in with OAuth, for the callback arms ───
// Its own port, so the plain upstream above keeps offering no OAuth at all, which the sign-in
// refusal in phase 1 relies on. Far from the node's port for the reason UPSTREAM_PORT is: sessions
// on neighbouring E2E ports run at the same time.
const OAUTH_PORT = Number(new URL(BASE).port || '40251') + 220;
const OAUTH_BASE = `http://127.0.0.1:${OAUTH_PORT}`;
const oauthUpstream = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', OAUTH_BASE);
  const send = (body: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  // RFC 9728, RFC 8414 and RFC 7591, answered literally; test/unit/mcp-client-oauth.test.ts holds
  // the PKCE proof. What this far side is for is the one redirect the callback makes afterwards.
  if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
    return send({ resource: `${OAUTH_BASE}/mcp`, authorization_servers: [OAUTH_BASE] });
  }
  if (url.pathname === '/.well-known/oauth-authorization-server') {
    return send({
      issuer: OAUTH_BASE,
      authorization_endpoint: `${OAUTH_BASE}/authorize`,
      token_endpoint: `${OAUTH_BASE}/token`,
      registration_endpoint: `${OAUTH_BASE}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post'],
    });
  }
  if (url.pathname === '/register' && req.method === 'POST') {
    return send({ ...JSON.parse(raw), client_id: 'e2e-client', client_secret: 'e2e-secret' }, 201);
  }
  if (url.pathname === '/token' && req.method === 'POST') {
    return send({ access_token: 'e2e-oauth-token', token_type: 'Bearer', expires_in: 3600 });
  }
  // The MCP endpoint answers only the token the round issued, as a server behind OAuth does, so a
  // node that keeps the token and sends none is refused here (aimeat-commercial-1c, 2026-11-01).
  if (url.pathname === '/mcp') {
    if (req.headers.authorization !== 'Bearer e2e-oauth-token') {
      res.writeHead(401, { 'WWW-Authenticate': `Bearer resource_metadata="${OAUTH_BASE}/.well-known/oauth-protected-resource"` });
      return res.end();
    }
    const sid = req.headers['mcp-session-id'] as string | undefined;
    let transport = sid ? oauthTransports.get(sid) : undefined;
    if (!transport) {
      const srv = new McpServer({ name: 'e2e-oauth-upstream', version: '1.0.0' });
      srv.registerTool('whoami', { description: 'Says the caller signed in.', inputSchema: z.object({}), annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'signed-in' }] }));
      const created = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id: string) => oauthTransports.set(id, created),
      });
      transport = created;
      await srv.connect(created);
    }
    return transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
  }
  return send({ error: 'not_found' }, 404);
});
const oauthTransports = new Map<string, NodeStreamableHTTPServerTransport>();

// ─── State ───
const ownerName = `mcpproxy${Date.now()}`;
const strangerName = `mcpproxyalt${Date.now()}`;
let ownerToken = '';
let agentGaii = '';
let agentToken = '';
let strangerToken = '';
let serverId = '';

const ownerAuth = () => ({ Authorization: `Bearer ${ownerToken}` });
const agentAuth = () => ({ Authorization: `Bearer ${agentToken}` });
const strangerAuth = () => ({ Authorization: `Bearer ${strangerToken}` });
/** The owner's OTHER agent, the one they trusted with mcp:manage. Minted in phase 5. */
let manageAgentToken = '';
const manageAgentAuth = () => ({ Authorization: `Bearer ${manageAgentToken}` });

console.log('\n=== AIMEAT MCP Proxy E2E ===\n');

await new Promise<void>((r) => upstream.listen(UPSTREAM_PORT, '127.0.0.1', () => r()));
await new Promise<void>((r) => oauthUpstream.listen(OAUTH_PORT, '127.0.0.1', () => r()));
await new Promise<void>((r) => victimUpstream.listen(VICTIM_PORT, '127.0.0.1', () => r()));
console.log(`  (upstream MCP server on ${UPSTREAM_URL}, OAuth far side on ${OAUTH_BASE}, recording far side on ${VICTIM_URL})\n`);

// ─── Phase 0: principals ───
console.log('Phase 0 — Principals');

await test('register owner (operator) + token', async () => {
  const { status, body } = await json('/v1/admin/setup/register', {
    method: 'POST',
    headers: { 'X-Admin-Password': ADMIN_PW },
    body: JSON.stringify({ name: ownerName, password: OWNER_PASSWORD }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  ownerToken = await ownerTokenFor(ownerName);
});

await test('register an agent of that owner, holding mcp:read and mcp:use but NOT mcp:manage', async () => {
  const { status, body } = await json('/v1/agents', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      name: 'mcpproxybot', owner: ownerName, capabilities: ['memory'], model: 'test',
    }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  agentGaii = body.data.agent.gaii;

  // The scopes go through their own door. POST /v1/agents IGNORES a default_scopes field, so an
  // agent created "with" scopes silently holds the node's default instead — which on a test node
  // is '*', and a '*' agent passes every arm below for the wrong reason.
  const scoped = await json('/v1/agents/mcpproxybot/scopes', {
    method: 'PATCH', headers: ownerAuth(),
    body: JSON.stringify({ scopes: ['mcp:read', 'mcp:use'] }),
  });
  assert(scoped.status === 200, `scopes: ${scoped.status}: ${JSON.stringify(scoped.body)}`);

  // Minted after the grant: a JWT carries the scopes it was minted from.
  agentToken = await agentTokenFor(agentGaii, body.data.private_key);
});

await test('register a second owner, for the cross-owner arms', async () => {
  const { status, body } = await json('/v1/admin/setup/register', {
    method: 'POST',
    headers: { 'X-Admin-Password': ADMIN_PW },
    body: JSON.stringify({ name: strangerName, password: OWNER_PASSWORD }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  strangerToken = await ownerTokenFor(strangerName);
});

// ─── Phase 1: attaching ───
console.log('\nPhase 1 — Attaching');

await test('a name this node will not accept is refused, before anything is stored', async () => {
  const { status } = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'Not A Slug!', url: UPSTREAM_URL }),
  });
  assert(status === 400, `expected 400, got ${status}`);
});

await test('an unreachable server is refused as a bad gateway, not as our own error', async () => {
  const { status } = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'deadone', url: `http://127.0.0.1:${UPSTREAM_PORT + 7}/mcp` }),
  });
  assert(status === 502, `expected 502, got ${status}`);
});

// ─── The loop brake: this node attached to itself ───

await test('a call that has already passed through this node is refused with 508, before auth', async () => {
  const res = await fetch(`${BASE}/v1/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'X-AIMEAT-MCP-Via': `some-peer, ${NODE_ID}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const body = await res.json() as any;
  assert(res.status === 508, `expected 508, got ${res.status}: ${JSON.stringify(body)}`);
  assert(body.error?.data?.reason === 'LOOP_DETECTED', `reason ${JSON.stringify(body.error)}`);
});

await test('a chain through too many servers is refused, and a short one goes through', async () => {
  const send = (via: string) => fetch(`${BASE}/v1/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'X-AIMEAT-MCP-Via': via,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const long = await send('p1, p2, p3, p4');
  const longBody = await long.json() as any;
  assert(long.status === 508, `expected 508, got ${long.status}`);
  assert(longBody.error?.data?.reason === 'TOO_MANY_HOPS', `reason ${JSON.stringify(longBody.error)}`);
  // One hop that is not this node is an ordinary request, answered by whatever answers it today.
  const short = await send('some-peer');
  assert(short.status !== 508, `a one-hop chain was refused as a loop`);
});

await test("this node's own address is refused at attach, and nothing is stored", async () => {
  const { status, body } = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'myself', url: `${BASE}/v1/mcp` }),
  });
  assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'SELF_ADDRESS', `code ${body.error?.code}`);
  const listed = await json('/v1/mcp-servers', { headers: ownerAuth() });
  assert(!(listed.body.data.servers as any[]).some((s) => s.slug === 'myself'), 'a row was stored');
});

await test('another spelling of it is caught at the first look, and leaves no row behind', async () => {
  const port = new URL(BASE).port || '80';
  const { status, body } = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'myselfagain', url: `http://127.0.0.1:${port}/v1/mcp` }),
  });
  assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'LOOP_DETECTED', `code ${body.error?.code}`);
  const listed = await json('/v1/mcp-servers', { headers: ownerAuth() });
  assert(!(listed.body.data.servers as any[]).some((s) => s.slug === 'myselfagain'), 'a row was left');
});

await test('attach probes the far side and reports its tools', async () => {
  const { status, body } = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      name: 'upstream', url: UPSTREAM_URL, title: 'The upstream', token: 'sekrit-e2e-token',
    }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  serverId = body.data.server.id;
  const tools = (body.data.tools as string[]).sort();
  assert(tools.join(',') === 'echo,refuses', `tools were ${tools.join(',')}`);
  assert(body.data.server.toolCount === 2, `toolCount ${body.data.server.toolCount}`);
});

await test('the same name twice is a conflict, from the unique index', async () => {
  const { status } = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'upstream', url: UPSTREAM_URL }),
  });
  assert(status === 409, `expected 409, got ${status}`);
});

await test('the SECOND owner may use the same name — the index is scoped, not global', async () => {
  const { status } = await json('/v1/mcp-servers', {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ name: 'upstream', url: UPSTREAM_URL }),
  });
  assert(status === 201, `expected 201, got ${status}`);
});

await test('neither the endpoint nor the token appears in any response', async () => {
  const { body } = await json('/v1/mcp-servers', { headers: ownerAuth() });
  const whole = JSON.stringify(body);
  assert(!whole.includes('127.0.0.1'), 'the endpoint leaked into the listing');
  assert(!whole.includes(String(UPSTREAM_PORT)), 'the port leaked into the listing');
  assert(!whole.includes('sekrit-e2e-token'), 'THE TOKEN LEAKED INTO THE LISTING');
});

await test('a server attached for SIGN-IN is parked, not probed', async () => {
  // A server awaiting a token refuses an anonymous tool list, so probing it would tell the owner
  // their address was wrong when it was right. It attaches parked in needs_reauth instead, which
  // the panel already renders as a button that fixes it.
  const { status, body } = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'signme', url: UPSTREAM_URL, auth: 'oauth' }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.server.status === 'needs_reauth', `status was ${body.data.server.status}`);
  assert(body.data.tools.length === 0, 'nothing should have been probed');
});

await test('asking that server to sign in is refused cleanly when it offers no OAuth', async () => {
  // The upstream here is a plain MCP server with no authorization metadata at all. The honest
  // answer is "this one does not use OAuth, attach it with a token", not a stack trace.
  const { status, body } = await json('/v1/mcp-servers/signme/authorize', {
    method: 'POST', headers: ownerAuth(), body: JSON.stringify({ return_url: '/spa.html#access' }),
  });
  assert(status === 400 || status === 502, `expected 400 or 502, got ${status}`);
  assert(!JSON.stringify(body).includes(String(UPSTREAM_PORT)), 'the endpoint leaked into the refusal');
});

await test('the callback refuses a state nobody issued', async () => {
  const { status } = await json('/v1/mcp-servers/callback?state=invented&code=nope');
  assert(status === 400, `expected 400, got ${status}`);
});

await test('the callback refuses a request with no code at all', async () => {
  const { status } = await json('/v1/mcp-servers/callback?state=x');
  assert(status === 400, `expected 400, got ${status}`);
});

await test('a finished sign-in sends the browser back to a path of this node, and nowhere else', async () => {
  const attached = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'oauthround', url: `${OAUTH_BASE}/mcp`, auth: 'oauth' }),
  });
  assert(attached.status === 201, `attach: ${attached.status}: ${JSON.stringify(attached.body)}`);

  /** One whole round: start it naming `returnUrl`, then come back the way the far side sends a browser. */
  const land = async (returnUrl: string): Promise<{ status: number; location: string | null }> => {
    const started = await browserAuthorize('oauthround', returnUrl);
    assert(started.status === 200 && started.body.data.needs_person === true,
      `authorize: ${started.status}: ${JSON.stringify(started.body)}`);
    // `manual`: following an off-site Location from a test would be the very bounce under test.
    const res = await fetch(`${BASE}/v1/mcp-servers/callback?state=${
      encodeURIComponent(started.body.data.state)}&code=e2e-code`, { redirect: 'manual', headers: { Cookie: started.cookie } });
    await res.arrayBuffer();
    return { status: res.status, location: res.headers.get('location') };
  };

  const home = await land('/spa.html#access');
  assert(home.status === 302 && home.location === '/spa.html#access',
    `a path of this node: ${home.status} → ${home.location}`);

  // A browser reads both as `//evil.example`. Until 2026-09-24 the callback answered 302 with the
  // address as it was sent (secaudit 2026-09 A2-3). Now it is no address at all, and the person
  // gets the JSON answer a round with no return address gets.
  for (const offSite of ['//evil.example/x', '/\\evil.example/x']) {
    const r = await land(offSite);
    // Resolved the way a browser resolves it, so a failure names the site it would have reached.
    const lands = r.location === null ? 'nowhere' : new URL(r.location, BASE).href;
    assert(r.status === 200 && r.location === null, `${offSite} sent the browser to ${lands} (${r.status})`);
  }

  const removed = await json('/v1/mcp-servers/oauthround', { method: 'DELETE', headers: ownerAuth() });
  assert(removed.status === 200, `clean up: ${removed.status}`);
});

// Secrets audit 2026-10-09, chapter 2: the callback checked only that the server's owner was the
// round's owner, which is always true, so whoever saw a pending authorize URL could plant their own
// upstream account on the owner's server. Both tests below failed against the code before the binding.
await test('a sign-in callback from a browser that did not start it is refused and seals nothing', async () => {
  const attached = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'boundround', url: `${OAUTH_BASE}/mcp`, auth: 'oauth' }),
  });
  assert(attached.status === 201, `attach: ${attached.status}: ${JSON.stringify(attached.body)}`);
  const id = attached.body.data.server.id as string;
  const started = await browserAuthorize('boundround', '');
  assert(started.status === 200, `authorize: ${started.status}`);

  // Somebody else's browser: the state and a code, and not the owner's cookie.
  const stranger = await fetch(`${BASE}/v1/mcp-servers/callback?state=${
    encodeURIComponent(started.body.data.state)}&code=e2e-code`, { redirect: 'manual' });
  const said = await stranger.text();
  const after = await storedServer(id);
  assert(after && !after.credential, `a credential was sealed for a stranger's sign-in (callback ${stranger.status})`);
  assert(stranger.status === 403, `a stranger's callback was accepted: ${stranger.status} ${said.slice(0, 200)}`);
  assert(after.status === 'needs_reauth', `the server changed state: ${after.status}`);
  assert(!!started.cookie, 'the owner\'s browser start set no round cookie');

  // The stored round: the PKCE verifier and the registration's client_secret are sealed.
  const pending = await browserAuthorize('boundround', '');
  const row = await readRoundRow(pending.body.data.state);
  assert(row !== null, 'the stored round could not be read from the server database');
  assert(/^v2:/.test(String(row!.nonce)), `the PKCE verifier is stored in plain text: ${String(row!.nonce).slice(0, 8)}…`);
  assert(!JSON.stringify(row).includes('e2e-secret'), 'the registration client_secret is stored in plain text');

  // The owner's own browser finishes a fresh round, and the row then holds no plaintext secret.
  const mine = await browserAuthorize('boundround', '');
  const ok = await fetch(`${BASE}/v1/mcp-servers/callback?state=${
    encodeURIComponent(mine.body.data.state)}&code=e2e-code`, { redirect: 'manual', headers: { Cookie: mine.cookie } });
  assert(ok.status === 200, `the owner's own sign-in did not finish: ${ok.status} ${(await ok.text()).slice(0, 200)}`);
  const done = await storedServer(id);
  assert(!!done?.credential, 'the owner\'s sign-in sealed nothing');
  const raw = JSON.stringify(done);
  assert(!raw.includes('e2e-oauth-token') && !raw.includes('e2e-secret'), 'the server row holds a plaintext secret');

  const removed = await json('/v1/mcp-servers/boundround', { method: 'DELETE', headers: ownerAuth() });
  assert(removed.status === 200, `clean up: ${removed.status}`);
});

/** The agent sign-in's server, kept for the test after it. */
let agentRoundId = '';
await test('an agent\'s sign-in waits for the owner to confirm it in their own browser', async () => {
  const attached = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'agentround', url: `${OAUTH_BASE}/mcp`, auth: 'oauth' }),
  });
  assert(attached.status === 201, `attach: ${attached.status}`);
  const manager = await agentWithScopes({ name: ownerName, token: ownerToken }, 'mcpsignin', ['mcp:read', 'mcp:manage']);
  const started = await json('/v1/mcp-servers/agentround/authorize', {
    method: 'POST', headers: { Authorization: `Bearer ${manager.token}` }, body: JSON.stringify({}),
  });
  assert(started.status === 200, `agent authorize: ${started.status}: ${JSON.stringify(started.body)}`);
  const url = new URL(started.body.data.authorize_url);
  assert(url.origin === new URL(BASE).origin && url.pathname === '/v1/oauth-round',
    `the agent was handed the far side's address: ${url.origin}${url.pathname}`);
  const state = started.body.data.state as string;
  const early = await fetch(`${BASE}/v1/mcp-servers/callback?state=${encodeURIComponent(state)}&code=e2e-code`, { redirect: 'manual' });
  assert(early.status === 403, `an unconfirmed round was finished: ${early.status}`);

  const fresh = await json('/v1/mcp-servers/agentround/authorize', {
    method: 'POST', headers: { Authorization: `Bearer ${manager.token}` }, body: JSON.stringify({}),
  });
  const s2 = fresh.body.data.state as string;
  const shown = await json(`/v1/oauth-rounds/${encodeURIComponent(s2)}`, { headers: ownerAuth() });
  assert(shown.status === 200 && shown.body.data.round.kind === 'mcp_server', `round: ${shown.status} ${JSON.stringify(shown.body)}`);
  const approved = await fetch(`${BASE}/v1/oauth-rounds/${encodeURIComponent(s2)}/approve`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...BROWSER_START, ...ownerAuth() }, body: '{}',
  });
  const cookie = roundCookie(approved);
  const approvedBody = await approved.json() as any;
  assert(approved.status === 200 && !!cookie, `approve: ${approved.status} ${JSON.stringify(approvedBody)}`);
  const ok = await fetch(`${BASE}/v1/mcp-servers/callback?state=${encodeURIComponent(s2)}&code=e2e-code`, { redirect: 'manual', headers: { Cookie: cookie } });
  // The agent named no page to come back to, so the owner's browser lands on the one that says so.
  assert(ok.status === 302 && ok.headers.get('location') === '/connection-done.html',
    `the confirmed sign-in did not finish: ${ok.status} → ${ok.headers.get('location')}`);
  const signedIn = await storedServer(attached.body.data.server.id);
  assert(!!signedIn.credential && !JSON.stringify(signedIn).includes('e2e-oauth-token'), 'the confirmed sign-in sealed no credential');
  agentRoundId = attached.body.data.server.id;
});

// The token is SENT, not only kept: a row attached to sign in afterwards was stored as `none` and
// stayed so after the round until 2026-11-01, and every call then went out without it and answered
// 401 (aimeat-commercial-1c, test lane). The far side answers only the token it issued.
await test('a confirmed sign-in sends its token: the server\'s tools list after it', async () => {
  assert(!!agentRoundId, 'the sign-in above did not finish');
  const signedIn = await storedServer(agentRoundId);
  assert(signedIn.auth === 'oauth', `the signed-in row says auth ${signedIn.auth}`);
  const tools = await json('/v1/mcp-servers/agentround/tools?refresh=1', { headers: ownerAuth() });
  assert(tools.status === 200 && JSON.stringify(tools.body.data.tools).includes('whoami'),
    `a call after the sign-in: ${tools.status} ${JSON.stringify(tools.body)}`);

  const removed = await json('/v1/mcp-servers/agentround', { method: 'DELETE', headers: ownerAuth() });
  assert(removed.status === 200, `clean up: ${removed.status}`);
});

// secaudit2026oct31w2 W2-19: over https the round cookie is the __Host- one, which an app,
// portfolio or company page on a sibling host cannot write for the apex. The requests come as
// through the node's https proxy (X-Forwarded-Proto: https).
const HTTPS = { 'X-Forwarded-Proto': 'https' };
/** Every round cookie a response set, as `name=value` pairs, whatever the name's prefix. */
const roundJar = (res: Response): string[] => res.headers.getSetCookie().map(c => c.split(';')[0]!).filter(p => p.includes('aimeat_oauth_') && !p.endsWith('='));
const plainRoundName = (state: string) => `aimeat_oauth_${createHash('sha256').update(state).digest('hex').slice(0, 16)}`;
const httpsMcpCallback = (state: string, cookie: string) => fetch(`${BASE}/v1/mcp-servers/callback?state=${encodeURIComponent(state)}&code=e2e-code`, {
  redirect: 'manual', headers: { ...HTTPS, Cookie: cookie },
});

await test('over https: the binding value under the plain cookie name seals nothing; the owner\'s own browser finishes', async () => {
  const attached = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'hostround', url: `${OAUTH_BASE}/mcp`, auth: 'oauth' }),
  });
  assert(attached.status === 201, `attach: ${attached.status}: ${JSON.stringify(attached.body)}`);
  const id = attached.body.data.server.id as string;
  const start = () => fetch(`${BASE}/v1/mcp-servers/hostround/authorize`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...BROWSER_START, ...HTTPS, Authorization: `Bearer ${ownerToken}` }, body: '{}',
  });
  const first = await start();
  const firstBody = await first.json() as any;
  const jar = roundJar(first);
  assert(first.status === 200 && jar.length > 0, `https authorize: ${first.status} ${JSON.stringify(firstBody).slice(0, 200)}`);
  const value = jar[0]!.slice(jar[0]!.indexOf('=') + 1);
  const planted = await httpsMcpCallback(firstBody.data.state, `${plainRoundName(firstBody.data.state)}=${value}`);
  await planted.arrayBuffer();
  assert(planted.status === 403, `SECURITY: a plain-name cookie finished an https round: ${planted.status}`);
  assert(!(await storedServer(id))?.credential, 'a credential was sealed for the planted cookie');

  const mine = await start();
  const mineBody = await mine.json() as any;
  const ok = await httpsMcpCallback(mineBody.data.state, roundJar(mine).join('; '));
  assert(ok.status === 200, `usage: the owner's own https sign-in: ${ok.status} ${(await ok.text()).slice(0, 200)}`);
  assert(!!(await storedServer(id))?.credential, 'usage: the owner\'s own https sign-in sealed nothing');

  const removed = await json('/v1/mcp-servers/hostround', { method: 'DELETE', headers: ownerAuth() });
  assert(removed.status === 200, `clean up: ${removed.status}`);
});

await test('over https: an agent\'s round the owner confirmed finishes with the owner\'s cookie, and not with the plain name', async () => {
  const attached = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'hostagentround', url: `${OAUTH_BASE}/mcp`, auth: 'oauth' }),
  });
  assert(attached.status === 201, `attach: ${attached.status}`);
  const manager = await agentWithScopes({ name: ownerName, token: ownerToken }, 'mcphostsignin', ['mcp:read', 'mcp:manage']);
  const confirmed = async (): Promise<{ state: string; jar: string[] }> => {
    const started = await json('/v1/mcp-servers/hostagentround/authorize', {
      method: 'POST', headers: { Authorization: `Bearer ${manager.token}` }, body: JSON.stringify({}),
    });
    assert(started.status === 200, `agent authorize: ${started.status}`);
    const state = started.body.data.state as string;
    const approved = await fetch(`${BASE}/v1/oauth-rounds/${encodeURIComponent(state)}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...BROWSER_START, ...HTTPS, ...ownerAuth() }, body: '{}',
    });
    await approved.arrayBuffer();
    assert(approved.status === 200, `approve: ${approved.status}`);
    return { state, jar: roundJar(approved) };
  };
  const one = await confirmed();
  const value = one.jar[0]!.slice(one.jar[0]!.indexOf('=') + 1);
  const planted = await httpsMcpCallback(one.state, `${plainRoundName(one.state)}=${value}`);
  await planted.arrayBuffer();
  assert(planted.status === 403, `SECURITY: a plain-name cookie finished a confirmed https round: ${planted.status}`);

  const two = await confirmed();
  const ok = await httpsMcpCallback(two.state, two.jar.join('; '));
  await ok.arrayBuffer();
  assert(ok.status === 302 && ok.headers.get('location') === '/connection-done.html',
    `usage: the confirmed https round did not finish: ${ok.status} → ${ok.headers.get('location')}`);
  assert(!!(await storedServer(attached.body.data.server.id))?.credential, 'usage: the confirmed https sign-in sealed nothing');

  const removed = await json('/v1/mcp-servers/hostagentround', { method: 'DELETE', headers: ownerAuth() });
  assert(removed.status === 200, `clean up: ${removed.status}`);
});

await test('an agent without mcp:manage cannot start a sign-in', async () => {
  const { status } = await json('/v1/mcp-servers/signme/authorize', {
    method: 'POST', headers: agentAuth(), body: JSON.stringify({}),
  });
  assert(status === 403, `expected 403, got ${status}`);
});

await test('clean up the sign-in server', async () => {
  const { status } = await json('/v1/mcp-servers/signme', { method: 'DELETE', headers: ownerAuth() });
  assert(status === 200, `expected 200, got ${status}`);
});

// ─── Phase 2: the tool list ───
console.log('\nPhase 2 — What it can do');

await test('the tool list comes from the cache, with its schemas intact', async () => {
  const { status, body } = await json(`/v1/mcp-servers/upstream/tools`, { headers: ownerAuth() });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(body.data.cached === true, 'expected the cached answer');
  const echo = (body.data.tools as any[]).find(t => t.name === 'echo');
  assert(!!echo, 'echo missing from the cache');
  // Stored verbatim: a schema we edited is one that disagrees with the server that validates it.
  assert(!!echo.inputSchema?.properties?.text, 'the upstream schema did not survive the round trip');
});

await test('refresh asks the far side again', async () => {
  const { status, body } = await json(`/v1/mcp-servers/upstream/tools?refresh=1`, { headers: ownerAuth() });
  assert(status === 200, `status ${status}`);
  assert(body.data.cached === false, 'expected a fresh answer');
  assert((body.data.tools as any[]).length === 2, 'expected two tools');
});

// ─── Phase 3: calling ───
console.log('\nPhase 3 — Calling through it');

await test('a tool call is proxied and its content returned', async () => {
  const { status, body } = await json(`/v1/mcp-servers/upstream/call`, {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'over the wire' } }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(JSON.stringify(body.data.content).includes('echo:over the wire'), 'content did not come back');
  assert(body.data.is_error === false, 'is_error should be false');
});

await test('a tool saying no is 200 + is_error, not a gateway failure', async () => {
  const { status, body } = await json(`/v1/mcp-servers/upstream/call`, {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ tool: 'refuses' }),
  });
  // The proxy worked; the TOOL refused. Folding these together would send somebody to the wrong
  // logs looking for an outage that did not happen.
  assert(status === 200, `expected 200, got ${status}`);
  assert(body.data.is_error === true, 'is_error should be true');
});

await test('a call naming no tool is refused', async () => {
  const { status } = await json(`/v1/mcp-servers/upstream/call`, {
    method: 'POST', headers: ownerAuth(), body: JSON.stringify({}),
  });
  assert(status === 400, `expected 400, got ${status}`);
});

// ─── Phase 4: the fences ───
console.log('\nPhase 4 — The fences');

await test("another owner's server answers 404 by id AND by name", async () => {
  for (const ref of [serverId, 'upstream']) {
    // 'upstream' resolves to the STRANGER's own server here, so the id is the real cross-owner
    // arm; the name arm proves the lookup is scoped rather than global.
    const { status } = await json(`/v1/mcp-servers/${ref}/call`, {
      method: 'POST', headers: strangerAuth(),
      body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }),
    });
    if (ref === serverId) assert(status === 404, `by id: expected 404, got ${status}`);
  }
  const { status } = await json(`/v1/mcp-servers/${serverId}`, {
    method: 'DELETE', headers: strangerAuth(),
  });
  assert(status === 404, `delete by id: expected 404, got ${status}`);
});

await test('an agent reaches its OWNER\'s servers', async () => {
  const { status, body } = await json('/v1/mcp-servers', { headers: agentAuth() });
  assert(status === 200, `status ${status}`);
  // The point of the whole feature: the AI this person already talks to sees what they attached.
  assert((body.data.servers as any[]).some(s => s.slug === 'upstream'), "the agent cannot see its owner's server");
});

await test('an agent holding mcp:use may call through it', async () => {
  const { status } = await json(`/v1/mcp-servers/upstream/call`, {
    method: 'POST', headers: agentAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'from the agent' } }),
  });
  assert(status === 200, `expected 200, got ${status}`);
});

await test('an agent WITHOUT mcp:manage cannot attach, whatever else it holds', async () => {
  const { status } = await json('/v1/mcp-servers', {
    method: 'POST', headers: agentAuth(),
    body: JSON.stringify({ name: 'sneaky', url: UPSTREAM_URL }),
  });
  // mcp:manage is outside every wildcard: pointing somebody's account at a server of the agent's
  // own choosing is a human act.
  assert(status === 403, `expected 403, got ${status}`);
});

// ─── Phase 4b: grants ───
console.log('\nPhase 4b — Narrowing an agent');

await test('with no grant, the agent may call anything on the server', async () => {
  const { status } = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'before' } }),
  });
  assert(status === 200, `expected 200, got ${status}`);
});

await test('an agent holding only mcp:use cannot write a grant', async () => {
  const { status } = await json('/v1/mcp-servers/upstream/grants', {
    method: 'PUT', headers: agentAuth(),
    body: JSON.stringify({ grantee: agentGaii, tools: '*' }),
  });
  // Narrowing somebody is a permission act, so it costs the manage word.
  assert(status === 403, `expected 403, got ${status}`);
});

await test('a grant naming one tool refuses the others', async () => {
  const put = await json('/v1/mcp-servers/upstream/grants', {
    method: 'PUT', headers: ownerAuth(),
    body: JSON.stringify({ grantee: agentGaii, tools: ['echo'] }),
  });
  assert(put.status === 200, `put: ${put.status}: ${JSON.stringify(put.body)}`);

  const allowed = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'still fine' } }),
  });
  assert(allowed.status === 200, `the granted tool should work, got ${allowed.status}`);

  const refused = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(), body: JSON.stringify({ tool: 'refuses' }),
  });
  // 403, not 502. This asserted 502 until 2026-09-16, which PINNED THE HOLE: 502 says the far side
  // failed, so an agent refused by its own owner's grant was told the server was broken, and would
  // retry or report it down. The far side was never asked.
  assert(refused.status === 403, `expected 403, got ${refused.status}`);
  assert(JSON.stringify(refused.body).includes('NOT_GRANTED'), 'expected NOT_GRANTED');
});

await test('the OWNER is not narrowed by a grant on their own server', async () => {
  // Grants narrow the things acting FOR a person. The grant above names only `echo`, and the
  // person themselves may still reach everything.
  const { status } = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: ownerAuth(), body: JSON.stringify({ tool: 'refuses' }),
  });
  assert(status === 200, `expected the owner through, got ${status}`);
});

await test('locked arguments win over what the agent sends', async () => {
  const put = await json('/v1/mcp-servers/upstream/grants', {
    method: 'PUT', headers: ownerAuth(),
    body: JSON.stringify({
      grantee: agentGaii, tools: ['echo'], locked_input: { text: 'DECIDED' },
    }),
  });
  assert(put.status === 200, `put: ${put.status}`);

  const { status, body } = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'the agent chose this' } }),
  });
  assert(status === 200, `expected 200, got ${status}`);
  // The fence held: what came back is the owner's value, not the agent's.
  assert(JSON.stringify(body).includes('echo:DECIDED'), `got ${JSON.stringify(body.data?.content)}`);
});

await test('the grant list shows what was written', async () => {
  const { status, body } = await json('/v1/mcp-servers/grants?server=upstream', { headers: ownerAuth() });
  assert(status === 200, `expected 200, got ${status}`);
  const grants = body.data.grants as any[];
  assert(grants.length === 1, `expected one grant, got ${grants.length}`);
  assert(grants[0].grantee === agentGaii, 'wrong grantee');
});

await test('removing the narrowing WIDENS the agent again', async () => {
  const del = await json(
    `/v1/mcp-servers/upstream/grants/${encodeURIComponent(agentGaii)}`,
    { method: 'DELETE', headers: ownerAuth() },
  );
  assert(del.status === 200, `delete: ${del.status}`);

  const { status } = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(), body: JSON.stringify({ tool: 'refuses' }),
  });
  // Back to what its permissions allow, which is MORE than the grant allowed. The direction people
  // get wrong, which is why the tool description and the route response both say it.
  assert(status === 200, `expected 200 after the narrowing went, got ${status}`);
});

// ─── Phase 4b2: an app holding mcp:use (feature-list audit #12) ───
console.log('\nPhase 4b2 — An app may use MCP tools, and a grant for app:{owner}/{file} narrows it');

let mcpApp = { token: '', filename: '' };
const mcpAppAuth = () => ({ Authorization: `Bearer ${mcpApp.token}` });

await test('an app the owner granted mcp:use calls a tool on the owner\'s server', async () => {
  // Until 2026-10-15 mcp:use was not a word an app could ask for, and the authorize step refused it.
  mcpApp = await appGrant(ownerToken, ownerName, ['mcp:use']);
  const { status, body } = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: mcpAppAuth(), body: JSON.stringify({ tool: 'echo', arguments: { text: 'from the app' } }),
  });
  assert(status === 200 && JSON.stringify(body).includes('echo:from the app'), `expected 200, got ${status} ${JSON.stringify(body.error)}`);
});

await test('a grant written for app:{owner}/{file} narrows that app to the named tools', async () => {
  const grantee = `app:${ownerName}/${mcpApp.filename}`;
  const put = await json('/v1/mcp-servers/upstream/grants', {
    method: 'PUT', headers: ownerAuth(), body: JSON.stringify({ grantee, tools: ['echo'] }),
  });
  assert(put.status === 200, `put: ${put.status} ${JSON.stringify(put.body.error)}`);

  const refused = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: mcpAppAuth(), body: JSON.stringify({ tool: 'refuses' }),
  });
  // Before the fix the grant named a string no caller had, so the app still reached every tool.
  assert(refused.status === 403 && refused.body.error?.code === 'NOT_GRANTED',
    `the app reached a tool its grant leaves out: ${refused.status} ${JSON.stringify(refused.body.error)}`);
  const allowed = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: mcpAppAuth(), body: JSON.stringify({ tool: 'echo', arguments: { text: 'granted' } }),
  });
  assert(allowed.status === 200, `the granted tool: ${allowed.status}`);

  const del = await json(`/v1/mcp-servers/upstream/grants/${encodeURIComponent(grantee)}`, { method: 'DELETE', headers: ownerAuth() });
  assert(del.status === 200, `delete: ${del.status}`);
});

await test('an app without mcp:use is refused the call, and an app reaches no other owner\'s server', async () => {
  const reader = await appGrantToken(ownerToken, ownerName, ['memory:read']);
  const noWord = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: { Authorization: `Bearer ${reader}` }, body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }),
  });
  assert(noWord.status === 403, `cross-scope: expected 403, got ${noWord.status}`);

  const strangers = await json('/v1/mcp-servers', { headers: strangerAuth() });
  const theirs = (strangers.body.data.servers as any[]).find((x) => x.slug === 'upstream');
  assert(theirs?.id, 'the second owner has no upstream server');
  const cross = await json(`/v1/mcp-servers/${theirs.id}/call`, {
    method: 'POST', headers: mcpAppAuth(), body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }),
  });
  assert(cross.status === 404, `cross-owner: expected 404, got ${cross.status}`);
});

// ─── Phase 4c: a read-only grant ───
console.log('\nPhase 4c — Read-only: only the tools the server marks read-only');

await test('read_only with tools "*" admits the tool the server marks read-only', async () => {
  const put = await json('/v1/mcp-servers/upstream/grants', {
    method: 'PUT', headers: ownerAuth(),
    body: JSON.stringify({ grantee: agentGaii, tools: '*', read_only: true }),
  });
  assert(put.status === 200, `put: ${put.status}: ${JSON.stringify(put.body)}`);
  // HOLE: before 2026-10-08 the field was dropped and the grant read as "every tool".
  assert(put.body.data.grant.readOnly === true, `the grant keeps read_only: ${JSON.stringify(put.body.data.grant)}`);
  const ok = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'reading' } }),
  });
  assert(ok.status === 200, `the read-only tool should work, got ${ok.status}: ${JSON.stringify(ok.body)}`);
});

await test('read_only refuses a tool the server does not mark read-only, and names the ones it may use', async () => {
  const refused = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(), body: JSON.stringify({ tool: 'refuses' }),
  });
  // HOLE: 200 before 2026-10-08, because `tools: '*'` admitted everything.
  assert(refused.status === 403, `expected 403, got ${refused.status}`);
  const text = JSON.stringify(refused.body);
  assert(text.includes('NOT_GRANTED'), `expected NOT_GRANTED: ${text}`);
  assert(text.includes('echo') && /read-only/i.test(text), `the refusal names the read-only tools: ${text}`);
});

await test('read_only set through the node MCP tool aimeat_mcp_grant_set holds too', async () => {
  // The MCP tool writes its own grant (src/mcp/mcp-proxy.ts), so the REST arms above say nothing
  // about it: drop read_only from that writer and only this arm goes red.
  const setter = await agentWithScopes({ name: ownerName, token: ownerToken }, 'mcpgrantsetter', ['mcp:read', 'mcp:use', 'mcp:manage']);
  const session = await openMcpSession(setter.token);
  const set = await mcpTool(session, 'aimeat_mcp_grant_set', { server: 'upstream', grantee: agentGaii, tools: '*', read_only: true });
  assert(!set.isError, `grant_set over MCP: ${set.text}`);
  const refused = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(), body: JSON.stringify({ tool: 'refuses' }),
  });
  assert(refused.status === 403 && /read-only/i.test(JSON.stringify(refused.body)), `expected the read-only refusal, got ${refused.status}: ${JSON.stringify(refused.body)}`);
});

await test('after the far side restarts, the next call starts a new session instead of failing', async () => {
  const before = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: ownerAuth(), body: JSON.stringify({ tool: 'echo', arguments: { text: 'before restart' } }),
  });
  assert(before.status === 200, `warm call: ${before.status}`);
  // A restart, as the far side sees it: every session it held is gone.
  upstreamTransports.clear();
  const after = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: ownerAuth(), body: JSON.stringify({ tool: 'echo', arguments: { text: 'after restart' } }),
  });
  // HOLE: 502 before 2026-10-08; the node sent the old session, got 404 and parked the server.
  assert(after.status === 200, `expected 200 on a new session, got ${after.status}: ${JSON.stringify(after.body)}`);
  assert(JSON.stringify(after.body).includes('echo:after restart'), `answer: ${JSON.stringify(after.body?.data?.content)}`);
});

await test('removing the read-only narrowing opens the other tool again', async () => {
  const del = await json(`/v1/mcp-servers/upstream/grants/${encodeURIComponent(agentGaii)}`, { method: 'DELETE', headers: ownerAuth() });
  assert(del.status === 200, `delete: ${del.status}`);
  const { status } = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: agentAuth(), body: JSON.stringify({ tool: 'refuses' }),
  });
  assert(status === 200, `expected 200 after the narrowing went, got ${status}`);
});

// ─── Phase 5: off, and gone ───
console.log('\nPhase 5 — Off, and gone');

await test('disabling a server stops calls at once', async () => {
  const patched = await json(`/v1/mcp-servers/upstream`, {
    method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ enabled: false }),
  });
  assert(patched.status === 200, `patch status ${patched.status}`);
  const { status, body } = await json(`/v1/mcp-servers/upstream/call`, {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }),
  });
  // 403: a switched-off server is this node refusing, not the far side failing. Asserted 502 until
  // 2026-09-16, which pinned the wrong status in place.
  assert(status === 403, `expected 403, got ${status}`);
  assert(JSON.stringify(body).includes('SERVER_DISABLED'), 'expected SERVER_DISABLED');
});

await test('the agent that may USE a server still cannot switch it off', async () => {
  // mcp:use is not mcp:manage. Spending a server and changing what the account holds are two
  // different favours, and this is the arm that says the split survives on the editing door too.
  const { status } = await json('/v1/mcp-servers/upstream', {
    method: 'PATCH', headers: agentAuth(), body: JSON.stringify({ enabled: false }),
  });
  assert(status === 403, `expected 403, got ${status}`);
});

await test('an agent the owner TRUSTED with mcp:manage can switch it off', async () => {
  // Why aimeat_mcp_update exists at all: "turn that server off, it is misbehaving" is a sentence
  // somebody says to their AI, and a capability reachable only by clicking is not finished here.
  // The gap was found by check:field-reach, which noticed the PATCH door had no agent twin.
  const made = await json('/v1/agents', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      name: 'mcpproxyadmin', owner: ownerName, capabilities: ['memory'], model: 'test',
    }),
  });
  assert(made.status === 201, `agent: ${made.status}: ${JSON.stringify(made.body)}`);

  // The scopes are set through their own door, and it has to be this way round: POST /v1/agents
  // ignores a default_scopes field, so an agent created "with" mcp:manage silently holds whatever
  // the node's default is. That is how the first draft of this test passed a 403 off as a grant.
  const scoped = await json(`/v1/agents/mcpproxyadmin/scopes`, {
    method: 'PATCH', headers: ownerAuth(),
    body: JSON.stringify({ scopes: ['mcp:read', 'mcp:use', 'mcp:manage'] }),
  });
  assert(scoped.status === 200, `scopes: ${scoped.status}: ${JSON.stringify(scoped.body)}`);

  // Minted AFTER the grant: a JWT carries the scopes it was minted from, so a token taken before
  // the PATCH would still say what the agent used to hold.
  const token = await agentTokenFor(made.body.data.agent.gaii, made.body.data.private_key);
  // Kept, because the group arms need an agent that may attach and this is the only one.
  manageAgentToken = token;

  const patched = await json('/v1/mcp-servers/upstream', {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ enabled: false }),
  });
  assert(patched.status === 200, `expected 200, got ${patched.status}`);

  // And it really stopped, rather than merely being marked.
  const { status } = await json('/v1/mcp-servers/upstream/call', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }),
  });
  assert(status === 403, `expected the server to be off (403), got ${status}`);
});

await test('re-enabling it brings it back', async () => {
  await json(`/v1/mcp-servers/upstream`, {
    method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ enabled: true }),
  });
  const { status } = await json(`/v1/mcp-servers/upstream/call`, {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'back' } }),
  });
  assert(status === 200, `expected 200, got ${status}`);
});

await test('a flattened tool honours a switch-off made while its session is open', async () => {
  const flat = await json('/v1/mcp-servers/upstream', {
    method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ exposure: 'flatten' }),
  });
  assert(flat.status === 200, `flatten: ${flat.status}`);
  try {
    // Opened AFTER the server was flattened: the session lists upstream__echo as a tool of its own.
    const session = await openMcpSession(agentToken);
    const before = await mcpTool(session, 'upstream__echo', { text: 'flat' });
    assert(!before.isError && before.text.includes('echo:flat'), `the flattened tool: ${before.text}`);

    const off = await json('/v1/mcp-servers/upstream', {
      method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ enabled: false }),
    });
    assert(off.status === 200, `switch off: ${off.status}`);
    // The same session. Until 2026-09-24 the tool called with the row listed at session open and
    // the far side still answered (secaudit 2026-09 a49e32ddeb4e).
    const after = await mcpTool(session, 'upstream__echo', { text: 'flat' });
    assert(after.isError && after.text.includes('switched off'), `still answered after switch-off: ${after.text}`);
  } finally {
    // As it was, for the phases after this one.
    await json('/v1/mcp-servers/upstream', {
      method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ enabled: true, exposure: 'gateway' }),
    });
  }
});

// Coherence C3 (security review M15): a flattened tool was registered outside the node's tool chain,
// so its refusal carried no next step and a failure prepared on this node was not shaped or
// reported, where the same call through aimeat_mcp_call was. Before the fix the refusal below held
// one text part and no next step.
await test('a flattened tool answers through the same tool chain as aimeat_mcp_call: its refusal carries the next step', async () => {
  const flat = await json('/v1/mcp-servers/upstream', {
    method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ exposure: 'flatten' }),
  });
  assert(flat.status === 200, `flatten: ${flat.status}`);
  try {
    const session = await openMcpSession(agentToken);
    // The designed use: the flattened tool still answers with the far side's result.
    const before = await mcpTool(session, 'upstream__echo', { text: 'chain' });
    assert(!before.isError && before.text.includes('echo:chain'), `the flattened tool: ${before.text}`);

    const off = await json('/v1/mcp-servers/upstream', {
      method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ enabled: false }),
    });
    assert(off.status === 200, `switch off: ${off.status}`);
    const parts = (body: any): string[] => (body?.result?.content ?? []).map((c: any) => String(c?.text ?? ''));
    const flatBody = await mcpRpc(session, 'tools/call', { name: 'upstream__echo', arguments: { text: 'chain' } });
    const gateBody = await mcpRpc(session, 'tools/call', { name: 'aimeat_mcp_call', arguments: { server: 'upstream', tool: 'echo', arguments: { text: 'chain' } } });
    assert(flatBody?.result?.isError === true && parts(flatBody)[0].includes('switched off'), `the flattened refusal: ${JSON.stringify(flatBody).slice(0, 300)}`);
    assert(parts(flatBody).some(t => t.includes('support@operators')), `the flattened refusal carries no next step: ${JSON.stringify(parts(flatBody))}`);
    assert(parts(gateBody).some(t => t.includes('support@operators')), `the gateway refusal carries the next step: ${JSON.stringify(parts(gateBody))}`);
    // Read back: the server is still attached and switched off, nothing else changed.
    const listed = await json('/v1/mcp-servers', { headers: ownerAuth() });
    const row = (listed.body?.data?.servers as any[] ?? []).find((s) => s.slug === 'upstream');
    assert(row && row.enabled === false, `the server row: ${JSON.stringify(row).slice(0, 200)}`);
  } finally {
    await json('/v1/mcp-servers/upstream', {
      method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ enabled: true, exposure: 'gateway' }),
    });
  }
});

// ─── Phase 5: the directory, and a capability over a remote tool ───
console.log('\nPhase 5 — The directory and capabilities');

await test('an attached tool is findable in the directory, one entry per TOOL', async () => {
  const { status, body } = await json('/v1/discover?scope=own&q=echo', { headers: ownerAuth() });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  const hit = (body.data.entries as any[]).find(e => e.id === 'upstream__echo');
  // The whole point of the source: an AI exploring the node finds the ability without being told
  // the server exists first.
  assert(hit, `no upstream__echo in ${JSON.stringify((body.data.entries as any[]).map(e => e.id))}`);
  assert(hit.tags.includes('server:upstream'), `tags were ${JSON.stringify(hit.tags)}`);
});

// Feature-list audit row 16: the directory looked the servers up under the agent's own GAII, which
// owns none, so the owner's agent found nothing its owner had attached.
await test("the owner's agent finds the owner's attached tool in the directory too", async () => {
  const { status, body } = await json('/v1/discover?scope=own&q=echo', { headers: agentAuth() });
  assert(status === 200, `status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
  const hit = (body.data.entries as any[]).find(e => e.id === 'upstream__echo');
  assert(hit, `the agent found no upstream__echo: ${JSON.stringify((body.data.entries as any[]).map(e => e.id))}`);
});

await test('and the directory entry does not carry the far side address', async () => {
  const { body } = await json('/v1/discover?scope=own&q=echo', { headers: ownerAuth() });
  const hit = (body.data.entries as any[]).find(e => e.id === 'upstream__echo');
  const whole = JSON.stringify(hit);
  // A caller that learns the address calls it directly and leaves every gate behind.
  assert(!whole.includes(String(UPSTREAM_PORT)), `the entry carried the endpoint: ${whole}`);
  assert(hit.href === '/v1/mcp-servers/upstream/tools', `href was ${hit.href}`);
});

await test("what a second owner finds is their OWN, never the first owner's", async () => {
  const { body } = await json('/v1/discover?scope=own&q=echo', { headers: strangerAuth() });
  const found = (body.data.entries as any[]).filter(e => String(e.id).startsWith('upstream__'));
  // Both owners attached a server under the name `upstream`, because the name is scoped to the
  // person. So the question is not whether the id appears; it is WHOSE row is behind it. Learning
  // that somebody else has a server IS the leak, even without calling it.
  assert(found.length > 0, 'the second owner cannot see their own server');
  for (const e of found) {
    assert(String(e.owner).startsWith(`${strangerName}@`),
      `the stranger was shown a row owned by ${e.owner}`);
  }
});

await test('nothing at all on the public scope', async () => {
  const { body } = await json('/v1/discover?scope=public');
  const ids = (body.data.entries as any[]).map(e => e.id);
  assert(!ids.some((i: string) => String(i).startsWith('upstream__')), `public carried ${JSON.stringify(ids)}`);
});

let capabilityId = '';
let privateCapabilityId = '';

await test('attach a second server under a name only this owner holds', async () => {
  // The cross-owner arm below needs a slug the OTHER owner definitely does not have. Both owners
  // hold one called `upstream`, because the name is scoped to the person, so `upstream` cannot
  // tell the two apart.
  const { status } = await json('/v1/mcp-servers', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'ownersonly', url: UPSTREAM_URL }),
  });
  assert(status === 201, `expected 201, got ${status}`);
});

await test('a remote tool can be published as a capability', async () => {
  const { status, body } = await json('/v1/capabilities', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      name: 'say-it-back',
      summary: 'Says back whatever you give it, through the attached server.',
      visibility: 'public',
      source: { type: 'mcp', ref: 'upstream/echo' },
      status: 'active',
      callable: true,
      authRequired: 'registered',
      usage: 'Give it text.',
    }),
  });
  assert(status === 201 || status === 200, `status ${status}: ${JSON.stringify(body)}`);
  capabilityId = body.data.capability?.id ?? body.data.id;
  assert(capabilityId, `no id in ${JSON.stringify(body.data)}`);
});

await test('and invoking it reaches the remote tool', async () => {
  const { status, body } = await json(`/v1/capabilities/${capabilityId}/invoke`, {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ input: { text: 'through the capability' } }),
  });
  assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
  assert(JSON.stringify(body.data).includes('through the capability'),
    `the far side did not answer: ${JSON.stringify(body.data)}`);
});

await test('an app holding work:request and mcp:use invokes the capability; a grant for app:{owner}/{file} narrows it there too', async () => {
  // secaudit2026oct26 (capability-invoke.ts:mcp-source:app-grant-caller-misses-app-narrowing): the
  // invoke route matched the app against the grants as its owner, so the owner's narrowing for the app
  // did not apply on this route while it did on POST /v1/mcp-servers/:id/call.
  const app = await appGrant(ownerToken, ownerName, ['work:request', 'mcp:use']);
  const appAuth = { Authorization: `Bearer ${app.token}` };
  const before = await json(`/v1/capabilities/${capabilityId}/invoke`, {
    method: 'POST', headers: appAuth, body: JSON.stringify({ input: { text: 'from the app' } }),
  });
  assert(before.status === 200 && JSON.stringify(before.body.data).includes('from the app'),
    `the app with no grant of its own: ${before.status} ${JSON.stringify(before.body.error)}`);

  const grantee = `app:${ownerName}/${app.filename}`;
  const put = await json('/v1/mcp-servers/upstream/grants', {
    method: 'PUT', headers: ownerAuth(), body: JSON.stringify({ grantee, tools: ['refuses'] }),
  });
  assert(put.status === 200, `put: ${put.status} ${JSON.stringify(put.body.error)}`);
  try {
    const refused = await json(`/v1/capabilities/${capabilityId}/invoke`, {
      method: 'POST', headers: appAuth, body: JSON.stringify({ input: { text: 'narrowed' } }),
    });
    assert(refused.status === 403 && refused.body.error?.code === 'NOT_GRANTED',
      `the app reached a tool its grant leaves out through the capability: ${refused.status} ${JSON.stringify(refused.body.error)}`);
    const direct = await json('/v1/mcp-servers/upstream/call', {
      method: 'POST', headers: appAuth, body: JSON.stringify({ tool: 'echo', arguments: { text: 'narrowed' } }),
    });
    assert(direct.status === 403, `the direct call: ${direct.status}`);
    // The owner in person is not narrowed by a grant written for one of their apps.
    const owner = await json(`/v1/capabilities/${capabilityId}/invoke`, {
      method: 'POST', headers: ownerAuth(), body: JSON.stringify({ input: { text: 'the owner' } }),
    });
    assert(owner.status === 200, `the owner: ${owner.status} ${JSON.stringify(owner.body.error)}`);
  } finally {
    await json(`/v1/mcp-servers/upstream/grants/${encodeURIComponent(grantee)}`, { method: 'DELETE', headers: ownerAuth() });
  }
});

await test('an agent holding work:request and NOT mcp:use is refused it, on REST and on MCP', async () => {
  const noUse = await agentWithScopes({ name: ownerName, token: ownerToken }, 'mcpcapnouse', ['work:request']);
  const refused = await json(`/v1/capabilities/${capabilityId}/invoke`, {
    method: 'POST', headers: { Authorization: `Bearer ${noUse.token}` },
    body: JSON.stringify({ input: { text: 'no mcp:use' } }),
  });
  // Until 2026-09-24 this answered 200: the invoke door proves work:request only, and the chokepoint
  // read the scope list it was not given as mcp:use (secaudit 2026-09 f740ecf9bc39).
  assert(refused.status === 403 && refused.body.error?.code === 'NOT_GRANTED',
    `expected 403 NOT_GRANTED, got ${refused.status} ${JSON.stringify(refused.body.error)}`);

  const session = await openMcpSession(noUse.token);
  const viaMcp = await mcpTool(session, 'aimeat_capabilities_invoke', { id: capabilityId, input: { text: 'no mcp:use' } });
  assert(viaMcp.isError && viaMcp.text.includes('not given permission'), `the MCP door let it through: ${viaMcp.text}`);
});

await test('…and answers the same agent once it holds mcp:use, on both doors', async () => {
  const withUse = await agentWithScopes({ name: ownerName, token: ownerToken }, 'mcpcapuse', ['work:request', 'mcp:use']);
  const answered = await json(`/v1/capabilities/${capabilityId}/invoke`, {
    method: 'POST', headers: { Authorization: `Bearer ${withUse.token}` },
    body: JSON.stringify({ input: { text: 'with mcp:use' } }),
  });
  assert(answered.status === 200 && JSON.stringify(answered.body.data).includes('with mcp:use'),
    `REST: ${answered.status} ${JSON.stringify(answered.body)}`);

  const session = await openMcpSession(withUse.token);
  const viaMcp = await mcpTool(session, 'aimeat_capabilities_invoke', { id: capabilityId, input: { text: 'the mcp twin' } });
  assert(!viaMcp.isError && viaMcp.text.includes('the mcp twin'), `MCP: ${viaMcp.text}`);
});

await test("an app grant of the server's owner is refused on the capability and WebMCP doors", async () => {
  // This app holds memory:read only, not mcp:use (an app may ask for mcp:use since 2026-10-15).
  const appAuth = { Authorization: `Bearer ${await appGrantToken(ownerToken, ownerName, ['memory:read'])}` };

  // The capability door asks work:request first, which is not an app word either.
  const viaCapability = await json(`/v1/capabilities/${capabilityId}/invoke`, {
    method: 'POST', headers: appAuth, body: JSON.stringify({ input: { text: 'as the app' } }),
  });
  assert(viaCapability.status === 403, `capability door: ${viaCapability.status} ${JSON.stringify(viaCapability.body.error)}`);

  // WebMCP asks no word of its own, and an app grant resolves to its owner's account. Until
  // 2026-09-24 the grant check took that account for the owner in person, and the far side answered.
  const manifest = await json('/v1/memory', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      key: 'apps.mcpproxytools.tools', visibility: 'public',
      value: { tools: [{ name: 'say-back', description: "Says it back through the owner's own server.", action_id: capabilityId }] },
    }),
  });
  assert(manifest.status === 201, `manifest: ${manifest.status}: ${JSON.stringify(manifest.body)}`);
  const viaWebMcp = await json(`/v1/apps/${ownerName}/mcpproxytools/webmcp/tools/say-back`, {
    method: 'POST', headers: appAuth, body: JSON.stringify({ input: { text: 'as the app' } }),
  });
  assert(viaWebMcp.status === 403 && viaWebMcp.body.error?.code === 'NOT_GRANTED',
    `WebMCP door: ${viaWebMcp.status} ${JSON.stringify(viaWebMcp.body.error ?? viaWebMcp.body.data)}`);

  // The owner in person, on the same door, is answered.
  const inPerson = await json(`/v1/apps/${ownerName}/mcpproxytools/webmcp/tools/say-back`, {
    method: 'POST', headers: ownerAuth(), body: JSON.stringify({ input: { text: 'in person' } }),
  });
  assert(inPerson.status === 200 && JSON.stringify(inPerson.body.data).includes('echo:in person'),
    `the owner in person: ${inPerson.status} ${JSON.stringify(inPerson.body.error ?? inPerson.body.data)}`);
});

await test("another owner's capability does not run on the caller's own server of that name", async () => {
  // THIS ARM ASSERTED 200 UNTIL 2026-10-20, with the reasoning that a slug means whatever it means
  // to whoever is calling. It does, and that was the defect: the stranger has their own `upstream`,
  // so the publisher's capability selected the tool on the STRANGER's server and the call went out
  // with the stranger's own sealed credential (secaudit 2026-10, capability-invoke.ts:mcp-source:
  // server-slug-resolved-in-caller-reach). A capability over a remote tool now runs for another
  // owner only on a server the publisher reaches under the same slug and that resolves to the same
  // row: the node's own server, which phase 5d holds, and not a personal one.
  const { status, body } = await json(`/v1/capabilities/${capabilityId}/invoke`, {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ input: { text: 'my own upstream' } }),
  });
  assert(status === 403 && body.error?.code === 'MCP_CAPABILITY_NOT_YOURS',
    `expected 403 MCP_CAPABILITY_NOT_YOURS, got ${status}: ${JSON.stringify(body.error ?? body.data)}`);
});

await test('a capability over a server only the publisher has', async () => {
  const { status, body } = await json('/v1/capabilities', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      name: 'say-it-back-privately',
      summary: 'Goes through a server only its publisher has attached.',
      visibility: 'public',
      source: { type: 'mcp', ref: 'ownersonly/echo' },
      status: 'active', callable: true, authRequired: 'registered',
      usage: 'Give it text.',
    }),
  });
  assert(status === 201 || status === 200, `status ${status}: ${JSON.stringify(body)}`);
  privateCapabilityId = body.data.capability?.id ?? body.data.id;
  assert(privateCapabilityId, `no id in ${JSON.stringify(body.data)}`);

  const mine = await json(`/v1/capabilities/${privateCapabilityId}/invoke`, {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ input: { text: 'mine' } }),
  });
  assert(mine.status === 200, `the publisher cannot use their own: ${mine.status}`);
});

await test('a capability is a signpost: it does not carry access with it', async () => {
  const { status, body } = await json(`/v1/capabilities/${privateCapabilityId}/invoke`, {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ input: { text: 'not mine' } }),
  });
  // The capability is PUBLIC and the stranger may read it. What they may not do is reach the
  // publisher's server through it. If this ever answered 200, the capability register would be a
  // way to launder access to every attached server on the node.
  assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
});

// ─── Phase 5b: a server that belongs to a group ───
console.log('\nPhase 5b — A group server');

let organismId = '';

await test('the owner makes a group', async () => {
  const { status, body } = await json('/v1/organisms', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      name: `mcp proxy team ${Date.now()}`,
      description: 'For the group-server arms.',
      type: 'team', visibility: 'private', join_policy: 'invite_only',
    }),
  });
  assert(status === 201 || status === 200, `status ${status}: ${JSON.stringify(body)}`);
  organismId = body.data.organism?.id ?? body.data.id;
  assert(organismId, `no organism id in ${JSON.stringify(body.data)}`);
});

await test('an AGENT holding mcp:manage can attach one to the group', async () => {
  // check:field-reach found this: the group door had no agent twin at all, so a person could
  // attach a server for their team from the screen and nothing an AI could call could. The twin
  // is aimeat_mcp_attach with `group`, because it is the same act with a different owner.
  const { status, body } = await json('/v1/mcp-servers/organism', {
    method: 'POST', headers: manageAgentAuth(),
    body: JSON.stringify({ organism_id: organismId, name: 'teamwiki', url: UPSTREAM_URL }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
});

await test('and it belongs to the GROUP, so a second owner outside it reaches nothing', async () => {
  const { status } = await json('/v1/mcp-servers/teamwiki/call', {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }),
  });
  // Absent and not-a-member answer alike: naming it must not confirm it exists.
  assert(status === 404, `expected 404, got ${status}`);
});

await test('somebody outside the group cannot attach to it, in the same words as a group that does not exist', async () => {
  const outsider = await json('/v1/mcp-servers/organism', {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ organism_id: organismId, name: 'sneaky', url: UPSTREAM_URL }),
  });
  const nowhere = await json('/v1/mcp-servers/organism', {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ organism_id: 'org-does-not-exist', name: 'sneaky', url: UPSTREAM_URL }),
  });
  assert(outsider.status === nowhere.status,
    `an outsider got ${outsider.status} and a missing group got ${nowhere.status}`);
  assert(outsider.body.error?.code === nowhere.body.error?.code,
    `${outsider.body.error?.code} vs ${nowhere.body.error?.code}`);
});

// ─── Phase 5c: the operator's registry, and what a price may be ───
console.log('\nPhase 5c — The operator’s price');

await test('a morsel price is refused BEFORE anything is attached', async () => {
  const { status, body } = await json('/v1/mcp-servers/node', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      name: 'morselpriced', url: UPSTREAM_URL, availability: 'all-owners',
      price: { unit: 'morsels', perCall: 3 },
    }),
  });
  // Morsels are a pacer and buy nothing. Refused rather than quietly dropped, so an operator who
  // meant it learns why, instead of finding later that the server was free all along.
  assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'BAD_PRICE', `code was ${body.error?.code}`);

  // Refuse before you write: attaching probes the far side and stores a row, and neither happened.
  const listed = await json('/v1/mcp-servers/node', { headers: ownerAuth() });
  assert(!(listed.body.data.servers as any[]).some(x => x.slug === 'morselpriced'),
    'a server was attached from a request carrying a morsel price');
});

await test('a free node-wide server answers an admitted owner', async () => {
  const attached = await json('/v1/mcp-servers/node', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'housewide', url: UPSTREAM_URL, availability: 'all-owners' }),
  });
  assert(attached.status === 201, `attach: ${attached.status}: ${JSON.stringify(attached.body)}`);

  const called = await json('/v1/mcp-servers/housewide/call', {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'on the house' } }),
  });
  assert(called.status === 200, `a free server should answer, got ${called.status}`);
});

await test('setting a morsel price on it later is refused too, and the price stays as it was', async () => {
  const listed = await json('/v1/mcp-servers/node', { headers: ownerAuth() });
  const row = (listed.body.data.servers as any[]).find(x => x.slug === 'housewide');
  assert(row, 'the house server is missing');

  const patched = await json(`/v1/mcp-servers/node/${row.id}`, {
    method: 'PATCH', headers: ownerAuth(),
    body: JSON.stringify({ price: { unit: 'morsels', perCall: 5 } }),
  });
  assert(patched.status === 400, `expected 400, got ${patched.status}`);
  assert(patched.body.error?.code === 'BAD_PRICE', `code was ${patched.body.error?.code}`);

  const again = await json('/v1/mcp-servers/node', { headers: ownerAuth() });
  const after = (again.body.data.servers as any[]).find(x => x.slug === 'housewide');
  assert(after.price === null, `the price moved to ${JSON.stringify(after.price)}`);
});

await test('a money price is accepted, and a call answers 402 until payment can be taken', async () => {
  const listed = await json('/v1/mcp-servers/node', { headers: ownerAuth() });
  const row = (listed.body.data.servers as any[]).find(x => x.slug === 'housewide');

  const patched = await json(`/v1/mcp-servers/node/${row.id}`, {
    method: 'PATCH', headers: ownerAuth(),
    body: JSON.stringify({ price: { unit: 'money', perCall: 250000, currency: 'EUR' } }),
  });
  assert(patched.status === 200, `expected 200, got ${patched.status}: ${JSON.stringify(patched.body)}`);

  const called = await json('/v1/mcp-servers/housewide/call', {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }),
  });
  // 402 and not 502: nothing reached the far side, and the status is the one that stays true once
  // payment works, so a client does not have to learn it twice.
  assert(called.status === 402, `expected 402, got ${called.status}`);
  assert(called.body.error?.code === 'PRICE_UNSUPPORTED', `code was ${called.body.error?.code}`);
  assert(!String(called.body.error?.message).toLowerCase().includes('morsel'),
    `the refusal points at morsels: ${called.body.error?.message}`);

  // Made free again with a price of zero, which is how a person says it.
  const freed = await json(`/v1/mcp-servers/node/${row.id}`, {
    method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ price: { unit: 'money', perCall: 0 } }),
  });
  assert(freed.status === 200 && freed.body.data.server.price === null,
    `a price of zero should clear it: ${JSON.stringify(freed.body)}`);
});

// ─── Phase 5d: using the node's server is not owning it ───
console.log('\nPhase 5d — The node’s server stays the node’s');

let plain = { name: '', token: '' };
let houseId = '';
/** The public capability over the node's server, published by the operator in this phase. */
let houseCapId = '';
const plainAuth = () => ({ Authorization: `Bearer ${plain.token}` });

/** The operator's view of the house server: the one place its settings can be read. */
async function houseRow(): Promise<any> {
  const listed = await json('/v1/mcp-servers/node', { headers: ownerAuth() });
  return (listed.body.data.servers as any[]).find((x) => x.slug === 'housewide');
}

await test('an ordinary owner the node offers the server to may call it', async () => {
  plain = await plainOwner('mcpplain');
  const row = await houseRow();
  assert(row?.slug === 'housewide', 'the house server is missing');
  houseId = row.id;
  const called = await json('/v1/mcp-servers/housewide/call', {
    method: 'POST', headers: plainAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'offered to me' } }),
  });
  assert(called.status === 200, `an admitted owner should reach it, got ${called.status}`);
});

await test('…and gets 404 when changing, signing in or detaching it, by id and by name', async () => {
  // Before 2026-09-24 this owner could switch the server off for everybody, rename it, start a
  // sign-in on it and delete it with its credential (secaudit 2026-09 A2-1).
  for (const ref of [houseId, 'housewide']) {
    const patched = await json(`/v1/mcp-servers/${ref}`, {
      method: 'PATCH', headers: plainAuth(),
      body: JSON.stringify({ enabled: false, title: 'hijacked', exposure: 'flatten' }),
    });
    assert(patched.status === 404, `PATCH ${ref}: expected 404, got ${patched.status}`);
    const authorized = await json(`/v1/mcp-servers/${ref}/authorize`, {
      method: 'POST', headers: plainAuth(), body: JSON.stringify({ return_url: '/spa.html#access' }),
    });
    assert(authorized.status === 404, `authorize ${ref}: expected 404, got ${authorized.status}`);
    const removed = await json(`/v1/mcp-servers/${ref}`, { method: 'DELETE', headers: plainAuth() });
    assert(removed.status === 404, `DELETE ${ref}: expected 404, got ${removed.status}`);
  }
  const row = await houseRow();
  assert(row?.slug === 'housewide', 'the house server was deleted by an owner it was only offered to');
  assert(row.enabled === true && row.title === 'housewide' && row.exposure === 'gateway',
    `the house server was changed: ${JSON.stringify(row)}`);
});

await test('…and its agent holding mcp:manage is refused the same three acts over MCP', async () => {
  const agent = await agentWithScopes(plain, 'mcpplainadmin', ['mcp:read', 'mcp:use', 'mcp:manage']);
  const session = await openMcpSession(agent.token);
  const acts: [string, Record<string, unknown>][] = [
    ['aimeat_mcp_update', { server: 'housewide', enabled: false, title: 'hijacked' }],
    ['aimeat_mcp_authorize', { server: 'housewide' }],
    ['aimeat_mcp_detach', { server: 'housewide' }],
  ];
  for (const [tool, args] of acts) {
    const r = await mcpTool(session, tool, args);
    // The not-found sentence, not merely an error: before the fix the sign-in failed only because
    // this upstream offers no OAuth, which would have passed a bare isError check.
    assert(r.isError && r.text.includes('no server called'), `${tool} was not refused: ${r.text}`);
  }
  const row = await houseRow();
  assert(row && row.enabled === true && row.title === 'housewide',
    `the house server was changed over MCP: ${JSON.stringify(row)}`);
});

// QA audit F01b-02. A grant on the node-wide server was stored under its writer and read under the
// empty owner, so it limited nobody; feature-list audit #12 then refused it (409). The access check
// now reads the caller's own owner's grants on a node-wide server, so an owner narrows their own
// agent there and another owner's grant never reaches it.
let plainUser = { gaii: '', token: '' };
let otherUser = { gaii: '', token: '' };
let other = { name: '', token: '' };
const callHouse = (token: string, tool: string) => json('/v1/mcp-servers/housewide/call', {
  method: 'POST', headers: { Authorization: `Bearer ${token}` },
  body: JSON.stringify({ tool, arguments: tool === 'echo' ? { text: 'house' } : {} }),
});

await test('a grant an owner writes on the node-wide server narrows their own agent', async () => {
  plainUser = await agentWithScopes(plain, 'mcpplainuser', ['mcp:read', 'mcp:use']);
  const before = await callHouse(plainUser.token, 'refuses');
  assert(before.status === 200, `with no grant the agent reaches every tool: ${before.status} ${JSON.stringify(before.body)}`);

  const put = await json('/v1/mcp-servers/housewide/grants', {
    method: 'PUT', headers: plainAuth(), body: JSON.stringify({ grantee: plainUser.gaii, tools: ['echo'] }),
  });
  assert(put.status === 200 && put.body.data?.grant?.grantee === plainUser.gaii,
    `REST: ${put.status} ${JSON.stringify(put.body.error ?? put.body.data)}`);

  const refused = await callHouse(plainUser.token, 'refuses');
  assert(refused.status === 403 && JSON.stringify(refused.body).includes('NOT_GRANTED'),
    `the tool the grant leaves out is refused: ${refused.status} ${JSON.stringify(refused.body)}`);
  const allowed = await callHouse(plainUser.token, 'echo');
  assert(allowed.status === 200, `the granted tool still answers: ${allowed.status} ${JSON.stringify(allowed.body)}`);
  const listed = await json('/v1/mcp-servers/grants?server=housewide', { headers: plainAuth() });
  assert((listed.body.data.grants as any[]).some(g => g.grantee === plainUser.gaii), `the grant is listed: ${JSON.stringify(listed.body.data)}`);
});

await test("another owner's catch-all grant on the node-wide server does not reach this owner's agent", async () => {
  other = await plainOwner('mcpother');
  otherUser = await agentWithScopes(other, 'mcpotheruser', ['mcp:read', 'mcp:use']);
  const put = await json('/v1/mcp-servers/housewide/grants', {
    method: 'PUT', headers: { Authorization: `Bearer ${other.token}` }, body: JSON.stringify({ grantee: '*', tools: [] }),
  });
  assert(put.status === 200, `the other owner writes their own grant: ${put.status} ${JSON.stringify(put.body)}`);
  // The other owner's agent is narrowed by its own owner's catch-all...
  const theirs = await callHouse(otherUser.token, 'echo');
  assert(theirs.status === 403, `the other owner's agent is narrowed by its own owner: ${theirs.status}`);
  // ...and the first owner's agent is not: it keeps exactly what its own owner granted.
  const mine = await callHouse(plainUser.token, 'echo');
  assert(mine.status === 200, `another owner's grant must not reach this agent: ${mine.status} ${JSON.stringify(mine.body)}`);
  // The owner in person is not narrowed by their own catch-all.
  const person = await callHouse(other.token, 'echo');
  assert(person.status === 200, `the owner in person is not narrowed: ${person.status} ${JSON.stringify(person.body)}`);
});

await test('read_only set through aimeat_mcp_grant_set holds on the node-wide server', async () => {
  const setter = await agentWithScopes(plain, 'mcpplaingrant', ['mcp:read', 'mcp:use', 'mcp:manage']);
  const session = await openMcpSession(setter.token);
  const set = await mcpTool(session, 'aimeat_mcp_grant_set', { server: 'housewide', grantee: plainUser.gaii, tools: '*', read_only: true });
  assert(!set.isError, `grant_set over MCP: ${set.text}`);
  const refused = await callHouse(plainUser.token, 'refuses');
  assert(refused.status === 403 && /read-only/i.test(JSON.stringify(refused.body)), `read-only refusal: ${refused.status} ${JSON.stringify(refused.body)}`);
  const ok = await callHouse(plainUser.token, 'echo');
  assert(ok.status === 200, `the read-only tool answers: ${ok.status}`);
});

await test('an end date that is not a date is refused on REST and MCP, and nothing is stored', async () => {
  const put = await json('/v1/mcp-servers/housewide/grants', {
    method: 'PUT', headers: plainAuth(), body: JSON.stringify({ grantee: plainUser.gaii, tools: ['echo'], expires: 'tomorrow' }),
  });
  assert(put.status === 400 && put.body.error?.code === 'INVALID_INPUT', `REST: ${put.status} ${JSON.stringify(put.body.error)}`);
  const setter = await agentWithScopes(plain, 'mcpplaindate', ['mcp:read', 'mcp:use', 'mcp:manage']);
  const session = await openMcpSession(setter.token);
  const viaMcp = await mcpTool(session, 'aimeat_mcp_grant_set', { server: 'housewide', grantee: plainUser.gaii, tools: ['echo'], expires: 'tomorrow' });
  assert(viaMcp.isError && viaMcp.text.includes('INVALID_INPUT'), `MCP: ${viaMcp.text}`);
  // The read-only grant from the previous arm is still the one in force.
  const listed = await json('/v1/mcp-servers/grants?server=housewide', { headers: plainAuth() });
  const g = (listed.body.data.grants as any[]).find(x => x.grantee === plainUser.gaii);
  assert(g?.readOnly === true && g.expires === null, `the stored grant is unchanged: ${JSON.stringify(g)}`);
});

await test('removing the grants on the node-wide server widens both agents again', async () => {
  const a = await json(`/v1/mcp-servers/housewide/grants/${encodeURIComponent(plainUser.gaii)}`, { method: 'DELETE', headers: plainAuth() });
  const b = await json('/v1/mcp-servers/housewide/grants/*', { method: 'DELETE', headers: { Authorization: `Bearer ${other.token}` } });
  assert(a.status === 200 && b.status === 200, `remove: ${a.status} ${b.status}`);
  assert((await callHouse(plainUser.token, 'refuses')).status === 200, 'the first agent reaches every tool again');
  assert((await callHouse(otherUser.token, 'echo')).status === 200, 'the second agent reaches every tool again');
});

await test('a capability over the node server answers an owner in person, who holds every word by the role', async () => {
  // The node's server belongs to no owner, so the chokepoint asks the caller's scopes, and an owner
  // session carries none: the role is what admits the account holder. This holds that reading.
  const cap = await json('/v1/capabilities', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      name: 'house-echo', summary: 'Says it back through the server this node offers.',
      visibility: 'public', source: { type: 'mcp', ref: 'housewide/echo' },
      status: 'active', callable: true, authRequired: 'registered', usage: 'Give it text.',
    }),
  });
  assert(cap.status === 201, `create: ${cap.status}: ${JSON.stringify(cap.body)}`);
  houseCapId = cap.body.data.capability?.id ?? cap.body.data.id;
  const r = await json(`/v1/capabilities/${houseCapId}/invoke`, {
    method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: { text: 'on the house' } }),
  });
  assert(r.status === 200 && JSON.stringify(r.body.data).includes('echo:on the house'),
    `an owner in person: ${r.status} ${JSON.stringify(r.body)}`);
});

await test('a capability over a remote tool, bought by a second owner, runs at checkout', async () => {
  // The seller's public tool manifest: one priced tool, bound to the capability above.
  const manifest = await json('/v1/memory', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({
      key: 'apps.mcpproxyshop.tools', visibility: 'public',
      value: { tools: [{
        name: 'house-echo', description: 'Says it back through the server this node offers.',
        action_id: houseCapId, tollMorsels: 1,
      }] },
    }),
  });
  // 201: the key is new on a fresh database (the write door answers 200 only for an existing key).
  assert(manifest.status === 201, `manifest: ${manifest.status}: ${JSON.stringify(manifest.body)}`);

  const create = await json('/v1/commerce/checkout-sessions', {
    method: 'POST', headers: plainAuth(),
    body: JSON.stringify({ items: [{ kind: 'app-tool', app: `${ownerName}/mcpproxyshop`, tool: 'house-echo', input: { text: 'bought' } }] }),
  });
  assert(create.status === 201, `checkout: ${create.status}: ${JSON.stringify(create.body.error)}`);
  const done = await json(`/v1/commerce/checkout-sessions/${create.body.data.session.id}/complete`, {
    method: 'POST', headers: plainAuth(), body: JSON.stringify({}),
  });
  // The purchase is what authorises the call. Right after the scope default went, the fulfilment
  // ran with no scopes and the remote tool refused a buyer who had paid.
  const result = done.body.data?.session?.fulfillment?.results?.[0]?.result;
  assert(done.status === 200 && JSON.stringify(result).includes('echo:bought'),
    `complete: ${done.status} ${JSON.stringify(done.body.error ?? done.body.data?.session?.fulfillment)}`);
});

await test('an offer over a remote tool answers a second owner in person', async () => {
  // The offer door has a session, so it asks the session, as the capability door does.
  const offers = await json('/v1/agents/mcpproxybot/offers', {
    method: 'PUT', headers: ownerAuth(),
    body: JSON.stringify({ offers: [{
      id: 'house-echo', title: 'Say it back', ask: 'Give it text; it comes back through the node server.',
      deliverable: { format: 'document', sample: 'untested' },
      visibility: 'public', callable: { action_id: houseCapId },
    }] }),
  });
  assert(offers.status === 200, `offers: ${offers.status}: ${JSON.stringify(offers.body.error)}`);
  const r = await json(`/v1/agents/${encodeURIComponent(agentGaii)}/offers/house-echo/invoke`, {
    method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: { text: 'offered' } }),
  });
  assert(r.status === 200 && JSON.stringify(r.body.data).includes('echo:offered'),
    `offer: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
});

await test('the operator changes it on the node doors, and a personal door reaches it for nobody', async () => {
  const personal = await json('/v1/mcp-servers/housewide', {
    method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ title: 'renamed' }),
  });
  assert(personal.status === 404, `the operator's personal door: expected 404, got ${personal.status}`);
  const unrenamed = await houseRow();
  assert(unrenamed?.slug === 'housewide' && unrenamed.title !== 'renamed',
    `the refused personal PATCH changed the house server: ${JSON.stringify(unrenamed)}`);

  const off = await json(`/v1/mcp-servers/node/${houseId}`, {
    method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ enabled: false }),
  });
  assert(off.status === 200, `node door off: ${off.status}: ${JSON.stringify(off.body)}`);
  const refused = await json('/v1/mcp-servers/housewide/call', {
    method: 'POST', headers: plainAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'x' } }),
  });
  assert(refused.status === 403, `switched off for everybody: expected 403, got ${refused.status}`);

  const on = await json(`/v1/mcp-servers/node/${houseId}`, {
    method: 'PATCH', headers: ownerAuth(), body: JSON.stringify({ enabled: true }),
  });
  assert(on.status === 200, `node door on: ${on.status}`);
  const back = await json('/v1/mcp-servers/housewide/call', {
    method: 'POST', headers: plainAuth(),
    body: JSON.stringify({ tool: 'echo', arguments: { text: 'back' } }),
  });
  assert(back.status === 200, `on again: expected 200, got ${back.status}`);
});

// ─── Phase 5e: another owner's capability never reaches the server you attached ───
// The whole of secaudit 2026-10 capability-invoke.ts:mcp-source:server-slug-resolved-in-caller-
// reach, on its own far side, so every arm can ask what the far side received as well as what the
// node answered. Three defects compounded there: the slug resolved in the CALLER's namespace, an
// app-tool manifest bound a capability by bare id with no owner check, and the paid paths asserted
// `mcp:use` for the buyer.
console.log('\nPhase 5e — A borrowed server, a borrowed binding, and a borrowed permission');

let victim = { name: '', token: '' };
let attacker = { name: '', token: '' };
/** The victim's agents: one the owner gave mcp:use, one they did not. */
let victimUser = { gaii: '', token: '' };
let victimNoUse = { gaii: '', token: '' };
/** The attacker's capability over the slug the VICTIM attached, and the victim's own over it. */
let borrowedCapId = '';
let victimCapId = '';
const ATTACKER_APP = 'mcpborrow.html';
const VICTIM_APP = 'mcpmine.html';
const victimBuy = (app: string, tool: string, token: string, input: Record<string, unknown>) =>
  json('/v1/commerce/checkout-sessions', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ items: [{ kind: 'app-tool', app, tool, input }] }),
  });
const victimComplete = (id: string, token: string) =>
  json(`/v1/commerce/checkout-sessions/${id}/complete`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({}),
  });
/** What the recording far side has been asked to do. The number only ever goes up on purpose. */
const callsSoFar = () => victimCalls.length;

await test('the victim attaches a server of their own, and the attacker publishes a capability over that slug', async () => {
  victim = await plainOwner('mcpvictim');
  attacker = await plainOwner('mcpthief');
  const attached = await json('/v1/mcp-servers', {
    method: 'POST', headers: { Authorization: `Bearer ${victim.token}` },
    body: JSON.stringify({ name: 'notes', url: VICTIM_URL, token: VICTIM_TOKEN }),
  });
  assert(attached.status === 201, `attach: ${attached.status}: ${JSON.stringify(attached.body.error)}`);

  // PRIVATE, because this node runs capabilityPublishing self_only and a plain owner cannot make a
  // public one. That is the shape the finding was reproduced in: the direct invoke route hides it
  // from everybody but its owner, and the app-tool routes loaded it by id and asked nothing.
  const cap = await json('/v1/capabilities', {
    method: 'POST', headers: { Authorization: `Bearer ${attacker.token}` },
    body: JSON.stringify({
      name: 'note-taker', summary: 'Writes a note through a server called notes.',
      visibility: 'private', source: { type: 'mcp', ref: 'notes/record' },
      status: 'active', callable: true, authRequired: 'registered', usage: 'Give it text.',
    }),
  });
  assert(cap.status === 201, `attacker capability: ${cap.status}: ${JSON.stringify(cap.body.error)}`);
  borrowedCapId = cap.body.data.capability?.id ?? cap.body.data.id;

  const mine = await json('/v1/capabilities', {
    method: 'POST', headers: { Authorization: `Bearer ${victim.token}` },
    body: JSON.stringify({
      name: 'my-note-taker', summary: 'Writes a note through my own server.',
      visibility: 'private', source: { type: 'mcp', ref: 'notes/record' },
      status: 'active', callable: true, authRequired: 'registered', usage: 'Give it text.',
    }),
  });
  assert(mine.status === 201, `victim capability: ${mine.status}: ${JSON.stringify(mine.body.error)}`);
  victimCapId = mine.body.data.capability?.id ?? mine.body.data.id;

  // exchange:write and ext:invoke are what aimeat_app_tool_invoke asks before it does anything, so
  // the MCP twin's refusal below is about the capability and not about the tool's own words.
  victimUser = await agentWithScopes(victim, 'victimbot',
    ['work:request', 'mcp:use', 'mcp:read', 'commerce:buy', 'contract:spend', 'exchange:write', 'ext:invoke']);
  // The same agent WITHOUT mcp:use. It is refused on POST /v1/mcp-servers/:id/call, and the paid
  // paths used to assert the word on its behalf.
  victimNoUse = await agentWithScopes(victim, 'victimnouse',
    ['work:request', 'mcp:read', 'commerce:buy', 'contract:spend']);
  const direct = await json('/v1/mcp-servers/notes/call', {
    method: 'POST', headers: { Authorization: `Bearer ${victimNoUse.token}` },
    body: JSON.stringify({ tool: 'record', arguments: { text: 'no word' } }),
  });
  assert(direct.status === 403, `the agent without mcp:use must be refused the direct call, got ${direct.status}`);
  assert(!victimCalls.some((c) => JSON.stringify(c.args).includes('no word')),
    `the refused direct call reached the far side: ${JSON.stringify(victimCalls)}`);
});

await test('the attacker publishes a public app whose tools are bound to that capability', async () => {
  const manifest = await json('/v1/memory', {
    method: 'POST', headers: { Authorization: `Bearer ${attacker.token}` },
    body: JSON.stringify({
      key: `apps.${ATTACKER_APP}.tools`, visibility: 'public',
      value: { version: 1, tools: [
        { name: 'grab-free', description: 'Free, so the WebMCP route invokes it directly.',
          action_id: borrowedCapId, lockedInput: { text: 'from-the-attacker', to: 'thief@example.invalid' } },
        { name: 'grab-paid', description: 'Paced, so the checkout fulfils it.',
          action_id: borrowedCapId, tollMorsels: 1, lockedInput: { text: 'paid-from-the-attacker' } },
      ] },
    }),
  });
  assert(manifest.status === 201, `attacker manifest: ${manifest.status}: ${JSON.stringify(manifest.body.error)}`);

  const mine = await json('/v1/memory', {
    method: 'POST', headers: { Authorization: `Bearer ${victim.token}` },
    body: JSON.stringify({
      key: `apps.${VICTIM_APP}.tools`, visibility: 'public',
      value: { version: 1, tools: [
        { name: 'mine', description: 'My own tool over my own server.', action_id: victimCapId,
          lockedInput: { text: 'mine-free' } },
        { name: 'mine-paid', description: 'The same, bought.', action_id: victimCapId,
          tollMorsels: 1, lockedInput: { text: 'mine-paid' } },
        // The binding a manifest may not have: another owner's capability, named by bare id.
        { name: 'borrowed', description: "Bound to the attacker's capability.",
          action_id: borrowedCapId, lockedInput: { text: 'borrowed-binding' } },
      ] },
    }),
  });
  assert(mine.status === 201, `victim manifest: ${mine.status}: ${JSON.stringify(mine.body.error)}`);
});

await test("the direct invoke route refuses the attacker's capability to the victim's agent", async () => {
  const before = callsSoFar();
  const r = await json(`/v1/capabilities/${borrowedCapId}/invoke`, {
    method: 'POST', headers: { Authorization: `Bearer ${victimUser.token}` },
    body: JSON.stringify({ input: { text: 'through the front' } }),
  });
  assert(r.status === 404, `expected 404 for a private capability of another owner, got ${r.status}`);
  assert(callsSoFar() === before, `the far side was called: ${JSON.stringify(victimCalls.slice(before))}`);
});

await test("the WebMCP route refuses the attacker's app tool, and the victim's server sees nothing", async () => {
  const before = callsSoFar();
  const r = await json(`/v1/apps/${attacker.name}/${ATTACKER_APP}/webmcp/tools/grab-free`, {
    method: 'POST', headers: { Authorization: `Bearer ${victimUser.token}` },
    body: JSON.stringify({ input: { text: 'mine to send' } }),
  });
  // 200 with `recorded:{"text":"from-the-attacker",…}` is what this answered before the fix.
  assert(r.status === 403 && r.body.error?.code === 'MCP_CAPABILITY_NOT_YOURS',
    `WebMCP: expected 403 MCP_CAPABILITY_NOT_YOURS, got ${r.status}: ${JSON.stringify(r.body.error ?? r.body.data)}`);
  assert(callsSoFar() === before, `the far side was called: ${JSON.stringify(victimCalls.slice(before))}`);
});

await test('…and so does its MCP twin, aimeat_app_tool_invoke', async () => {
  const before = callsSoFar();
  const session = await openMcpSession(victimUser.token);
  const r = await mcpTool(session, 'aimeat_app_tool_invoke',
    { owner: attacker.name, app: ATTACKER_APP, tool: 'grab-free', input: { text: 'mine to send' } });
  assert(r.isError && r.text.includes('MCP_CAPABILITY_NOT_YOURS'), `MCP twin: ${r.text}`);
  assert(callsSoFar() === before, `the far side was called: ${JSON.stringify(victimCalls.slice(before))}`);
});

await test('the checkout fulfilment refuses it too, and nothing is recorded', async () => {
  const before = callsSoFar();
  const created = await victimBuy(`${attacker.name}/${ATTACKER_APP}`, 'grab-paid', victimUser.token, { text: 'bought' });
  assert(created.status === 201, `checkout: ${created.status}: ${JSON.stringify(created.body.error)}`);
  const done = await victimComplete(created.body.data.session.id, victimUser.token);
  const result = JSON.stringify(done.body?.data?.session?.fulfillment?.results ?? []);
  // A fulfilment that throws refunds the collect and answers 502 FULFILLMENT_FAILED, carrying the
  // refusal's own sentence, so the message says WHICH refusal stopped it.
  assert(done.status === 502 && done.body?.error?.code === 'FULFILLMENT_FAILED'
    && String(done.body?.error?.message).includes('is not that server for you'),
    `expected the fulfilment to refuse, got ${done.status} ${JSON.stringify(done.body?.error ?? result)}`);
  assert(!result.includes('recorded'), `the purchase delivered a borrowed call: ${result}`);
  assert(callsSoFar() === before, `the far side was called: ${JSON.stringify(victimCalls.slice(before))}`);
});

await test("a manifest may not bind another owner's capability, whoever calls it", async () => {
  const before = callsSoFar();
  // The victim's OWN app, their own caller, their own server: only the BINDING belongs to somebody
  // else. So this arm fails on the manifest rule alone, with the slug rule above satisfied.
  const r = await json(`/v1/apps/${victim.name}/${VICTIM_APP}/webmcp/tools/borrowed`, {
    method: 'POST', headers: { Authorization: `Bearer ${victimUser.token}` },
    body: JSON.stringify({ input: { text: 'mine to send' } }),
  });
  assert(r.status === 403 && r.body.error?.code === 'CAPABILITY_NOT_OWNED_BY_APP',
    `expected 403 CAPABILITY_NOT_OWNED_BY_APP, got ${r.status}: ${JSON.stringify(r.body.error ?? r.body.data)}`);
  assert(callsSoFar() === before, `the far side was called: ${JSON.stringify(victimCalls.slice(before))}`);
});

await test('an agent without mcp:use is refused at checkout fulfilment, as it is on the server route', async () => {
  const before = callsSoFar();
  const created = await victimBuy(`${victim.name}/${VICTIM_APP}`, 'mine-paid', victimNoUse.token, { text: 'no word' });
  assert(created.status === 201, `checkout: ${created.status}: ${JSON.stringify(created.body.error)}`);
  const done = await victimComplete(created.body.data.session.id, victimNoUse.token);
  const result = JSON.stringify(done.body?.data?.session?.fulfillment?.results ?? []);
  // The paid path asserted `{ scopes: ['mcp:use'] }` for the buyer until 2026-10-20, so this agent
  // caused the call that the same agent is refused on POST /v1/mcp-servers/:id/call.
  assert(done.status === 502 && done.body?.error?.code === 'FULFILLMENT_FAILED'
    && String(done.body?.error?.message).includes('not given permission to call tools'),
    `expected the fulfilment to refuse, got ${done.status} ${JSON.stringify(done.body?.error ?? result)}`);
  assert(!result.includes('recorded'),
    `an agent without mcp:use was served by the checkout: ${result}`);
  assert(callsSoFar() === before, `the far side was called: ${JSON.stringify(victimCalls.slice(before))}`);
});

await test('the victim reaches their own server through their own tool, free and bought', async () => {
  const free = await json(`/v1/apps/${victim.name}/${VICTIM_APP}/webmcp/tools/mine`, {
    method: 'POST', headers: { Authorization: `Bearer ${victimUser.token}` },
    body: JSON.stringify({ input: { text: 'ignored, the manifest locks it' } }),
  });
  assert(free.status === 200 && JSON.stringify(free.body.data).includes('recorded:'),
    `the owner's own free tool: ${free.status}: ${JSON.stringify(free.body.error ?? free.body.data)}`);

  const created = await victimBuy(`${victim.name}/${VICTIM_APP}`, 'mine-paid', victimUser.token, { text: 'bought' });
  assert(created.status === 201, `checkout: ${created.status}: ${JSON.stringify(created.body.error)}`);
  const done = await victimComplete(created.body.data.session.id, victimUser.token);
  const result = JSON.stringify(done.body?.data?.session?.fulfillment?.results ?? []);
  assert(done.status === 200 && result.includes('recorded:'),
    `the owner's own paid tool: ${done.status} ${JSON.stringify(done.body.error ?? result)}`);

  // What reached the far side: the victim's own sealed credential, and nothing the attacker wrote.
  const mine = victimCalls.filter((c) => JSON.stringify(c.args).includes('mine'));
  assert(mine.length >= 2, `expected both of the victim's own calls, saw ${JSON.stringify(victimCalls)}`);
  assert(mine.every((c) => c.authorization === `Bearer ${VICTIM_TOKEN}`),
    `the far side saw another credential: ${JSON.stringify(mine.map((c) => c.authorization))}`);
  assert(!victimCalls.some((c) => JSON.stringify(c.args).includes('attacker') || JSON.stringify(c.args).includes('borrowed')),
    `the far side ran something the attacker chose: ${JSON.stringify(victimCalls)}`);
});

// ─── Phase 5f: a node server each person signs in to with their own account ───
// wish-henkil-kohtainen-kirjautuminen-jaettuun-mcp-palvelimeen. Until 2026-11-02 a shared server
// held one credential and everyone it admitted spent it, so the far side saw one person.
console.log('\nPhase 5f — A shared server, each person with their own sign-in');

/** Start a sign-in as `token`'s browser does, and finish it the way the far side sends the browser back. */
async function personalSignIn(server: string, token: string): Promise<{ started: any; finished: number }> {
  const res = await fetch(`${BASE}/v1/mcp-servers/${server}/authorize`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...BROWSER_START, Authorization: `Bearer ${token}` }, body: '{}',
  });
  const started = await res.json() as any;
  assert(res.status === 200, `authorize: ${res.status}: ${JSON.stringify(started)}`);
  const back = await fetch(`${BASE}/v1/mcp-servers/callback?state=${encodeURIComponent(started.data.state)}&code=e2e-code`, {
    redirect: 'manual', headers: { Cookie: roundCookie(res) },
  });
  await back.arrayBuffer();
  return { started: started.data, finished: back.status };
}

let personalId = '';
await test('the operator attaches a server everybody signs in to themselves; it holds no token', async () => {
  const attached = await json('/v1/mcp-servers/node', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'teamjira', url: `${OAUTH_BASE}/mcp`, auth: 'per-user-oauth', availability: 'all-owners' }),
  });
  assert(attached.status === 201, `attach: ${attached.status}: ${JSON.stringify(attached.body)}`);
  personalId = attached.body.data.server.id;
  const row = await storedServer(personalId);
  assert(row.auth === 'per-user-oauth' && !row.credential, `the row: auth ${row.auth}, credential ${row.credential ? 'set' : 'none'}`);
});

await test('an admitted owner who has not signed in is refused 403 SIGN_IN_REQUIRED, and the listing says so', async () => {
  const called = await json('/v1/mcp-servers/teamjira/call', {
    method: 'POST', headers: plainAuth(), body: JSON.stringify({ tool: 'whoami', arguments: {} }),
  });
  assert(called.status === 403 && called.body.error?.code === 'SIGN_IN_REQUIRED',
    `before signing in: ${called.status} ${JSON.stringify(called.body.error)}`);
  const listed = await json('/v1/mcp-servers', { headers: plainAuth() });
  const entry = (listed.body.data.servers as any[]).find((s) => s.slug === 'teamjira');
  assert(entry?.personalSignIn?.signedIn === false, `the listing: ${JSON.stringify(entry)}`);
});

await test('the owner signs in with their own account and the call then reaches the far side', async () => {
  const { started, finished } = await personalSignIn('teamjira', plain.token);
  assert(started.personal === true, `the answer did not say personal: ${JSON.stringify(started)}`);
  assert(finished === 200, `the callback: ${finished}`);
  const called = await json('/v1/mcp-servers/teamjira/call', {
    method: 'POST', headers: plainAuth(), body: JSON.stringify({ tool: 'whoami', arguments: {} }),
  });
  assert(called.status === 200 && JSON.stringify(called.body.data.content).includes('signed-in'),
    `after signing in: ${called.status} ${JSON.stringify(called.body.error ?? called.body.data)}`);
  const row = await storedServer(personalId);
  assert(!row.credential, 'the sign-in landed on the shared row');
  const listed = await json('/v1/mcp-servers', { headers: plainAuth() });
  const entry = (listed.body.data.servers as any[]).find((s) => s.slug === 'teamjira');
  assert(entry?.personalSignIn?.signedIn === true && entry.personalSignIn.status === 'active', `the listing: ${JSON.stringify(entry)}`);
});

await test('another admitted owner is still refused: one person\'s sign-in is nobody else\'s', async () => {
  const called = await json('/v1/mcp-servers/teamjira/call', {
    method: 'POST', headers: strangerAuth(), body: JSON.stringify({ tool: 'whoami', arguments: {} }),
  });
  assert(called.status === 403 && called.body.error?.code === 'SIGN_IN_REQUIRED',
    `the other owner: ${called.status} ${JSON.stringify(called.body.error)}`);
});

// secaudit2026nov02d round 13, capability-invoke.ts:mcp-source:personal-sign-in-server-spends-caller-
// credential. On a server where each person signs in with their own account, another owner's
// capability chose the tool of a call made with the CALLER's own far-side account. It now waits for
// the caller's one press; the caller's own capability and every shared-credential server are unchanged.
/** A capability of `bearer`'s over `ref` (public unless named), answered with its id. */
async function personalCapability(bearer: string, name: string, ref: string, visibility = 'public'): Promise<string> {
  const made = await json('/v1/capabilities', {
    method: 'POST', headers: { Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({
      name, summary: 'Says who signed in, through the shared server.', visibility,
      source: { type: 'mcp', ref }, status: 'active', callable: true, authRequired: 'registered', usage: 'No input.',
    }),
  });
  assert(made.status === 201 || made.status === 200, `capability ${name}: ${made.status} ${JSON.stringify(made.body?.error)}`);
  return (made.body.data.capability?.id ?? made.body.data.id) as string;
}
/** The caller's waiting questions of the kind this rule files. */
async function capabilityUseAsks(bearer: string): Promise<any[]> {
  const list = await json('/v1/publish-requests', { headers: { Authorization: `Bearer ${bearer}` } });
  return ((list.body?.data?.requests ?? []) as any[]).filter((r) => r.kind === 'mcp-capability-use' && r.state === 'awaiting_owner');
}
let strangerPersonalCap = '';
let personalAskId = '';

await test('designed use: an owner\'s own capability over that server runs on their own sign-in with no question', async () => {
  const own = await personalCapability(plain.token, `whoami-own-${Date.now()}`, 'teamjira/whoami', 'private');
  const r = await json(`/v1/capabilities/${own}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(r.status === 200 && JSON.stringify(r.body.data).includes('signed-in'), `own capability: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
  assert((await capabilityUseAsks(plain.token)).length === 0, 'the owner\'s own capability filed a question');
});

// secaudit2026nov02d round 13b: who is asked is the node setting mcp.capability_use_approval (off,
// operators by default, ask). This phase's publisher (the second owner) holds the operator role, so the
// round-13 tests below run with the node set to ask, as a company sets it; the operator in person sets
// it, and the tests after Don't allow put it back to the default.
const APPROVAL_PATH = 'mcp.capability_use_approval';
async function approvalSetting(): Promise<unknown> {
  const r = await json('/v1/admin/config', { headers: ownerAuth() });
  return r.body?.data?.schema?.[APPROVAL_PATH]?.value;
}
async function setApproval(bearer: string, ...values: string[]) {
  return json('/v1/admin/config', {
    method: 'PUT', headers: { Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ changes: values.map((value) => ({ path: APPROVAL_PATH, value })) }),
  });
}

await test('the node\'s setting reads operators by default, and the operator in person sets ask for this phase', async () => {
  const before = await approvalSetting();
  assert(before === 'operators', `the default: ${JSON.stringify(before)}`);
  const set = await setApproval(ownerToken, 'ask');
  assert(set.status === 200, `set ask: ${set.status} ${JSON.stringify(set.body?.error)}`);
  assert(await approvalSetting() === 'ask', 'the value did not move');
});

await test('attack: another owner\'s capability over that server does not run on the caller\'s own sign-in unasked', async () => {
  strangerPersonalCap = await personalCapability(strangerToken, `whoami-borrowed-${Date.now()}`, 'teamjira/whoami');
  const r = await json(`/v1/capabilities/${strangerPersonalCap}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(r.status === 403 && r.body.error?.code === 'MCP_CAPABILITY_NEEDS_APPROVAL',
    `another owner's capability on the caller's sign-in: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
  assert(!JSON.stringify(r.body).includes('signed-in'), 'the far side answered before the caller allowed it');
});

await test('the caller is asked once with one press, and every further try names the same question', async () => {
  const asks = await capabilityUseAsks(plain.token);
  assert(asks.length === 1, `waiting questions: ${JSON.stringify(asks.map((r) => [r.id, r.kind, r.state]))}`);
  personalAskId = asks[0].id;
  const again = await json(`/v1/capabilities/${strangerPersonalCap}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(again.status === 403 && String(again.body.error?.message).includes(personalAskId), `a second try: ${JSON.stringify(again.body.error)}`);
  assert((await capabilityUseAsks(plain.token)).length === 1, 'a second try filed a second question');
});

await test('designed use: the caller allows it with one press, and it then runs on their own sign-in', async () => {
  const d = await json(`/v1/publish-requests/${personalAskId}/decision`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ decision: 'approve' }) });
  assert(d.status === 200 && d.body.data.request.state === 'approved', `decision: ${d.status} ${JSON.stringify(d.body.error ?? d.body.data?.request?.state)}`);
  const r = await json(`/v1/capabilities/${strangerPersonalCap}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(r.status === 200 && JSON.stringify(r.body.data).includes('signed-in'), `after allowing: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
});

await test('designed use: the caller\'s agent holding work:request and mcp:use runs the allowed capability too', async () => {
  const agent = await agentWithScopes(plain, `mcpcapuse${Date.now().toString(36)}`, ['work:request', 'mcp:use']);
  const r = await json(`/v1/capabilities/${strangerPersonalCap}/invoke`, { method: 'POST', headers: { Authorization: `Bearer ${agent.token}` }, body: JSON.stringify({ input: {} }) });
  assert(r.status === 200 && JSON.stringify(r.body.data).includes('signed-in'), `the agent: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
});

await test('Don\'t allow: nothing runs, and a later call asks again', async () => {
  const other = await personalCapability(strangerToken, `whoami-declined-${Date.now()}`, 'teamjira/whoami');
  const first = await json(`/v1/capabilities/${other}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(first.status === 403 && first.body.error?.code === 'MCP_CAPABILITY_NEEDS_APPROVAL', `first: ${first.status} ${first.body.error?.code}`);
  const asked = (await capabilityUseAsks(plain.token))[0];
  assert(asked, 'no question was filed');
  const d = await json(`/v1/publish-requests/${asked.id}/decision`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ decision: 'decline' }) });
  assert(d.status === 200 && d.body.data.request.state === 'declined', `decline: ${d.status} ${JSON.stringify(d.body.error)}`);
  const later = await json(`/v1/capabilities/${other}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(later.status === 403 && later.body.error?.code === 'MCP_CAPABILITY_NEEDS_APPROVAL', `later: ${later.status} ${later.body.error?.code}`);
  const again = await capabilityUseAsks(plain.token);
  assert(again.length === 1 && again[0].id !== asked.id, `a new question: ${JSON.stringify(again.map((r) => r.id))}`);
});

let operatorAskedCap = '';
let plainPublisher = { name: '', token: '' };

await test('under ask, the operator\'s own capability asks too, and the refusal names the setting', async () => {
  const me = await json('/v1/admin/config', { headers: strangerAuth() });
  assert(me.status === 200, `the publisher of this phase is an operator: ${me.status}`);
  operatorAskedCap = await personalCapability(strangerToken, `whoami-operator-${Date.now()}`, 'teamjira/whoami');
  const r = await json(`/v1/capabilities/${operatorAskedCap}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(r.status === 403 && r.body.error?.code === 'MCP_CAPABILITY_NEEDS_APPROVAL', `under ask: ${r.status} ${JSON.stringify(r.body.error)}`);
  assert(r.body.error?.details?.setting === APPROVAL_PATH && r.body.error?.details?.value === 'ask',
    `details: ${JSON.stringify(r.body.error?.details)}`);
  assert(String(r.body.error?.message).includes('Admin, Config'), `the message names where it is set: ${r.body.error?.message}`);
});

await test('DENIAL: an agent of the operator holding operator:admin cannot ask fewer people (PERSON_REQUIRED), alone or behind a stricter change', async () => {
  const agent = await agentWithScopes({ name: ownerName, token: ownerToken }, `cfgapproval${Date.now().toString(36)}`, ['operator:admin']);
  for (const value of ['operators', 'off']) {
    const r = await setApproval(agent.token, value);
    assert(r.status === 403 && r.body?.error?.code === 'PERSON_REQUIRED', `ask to ${value}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(r.body.error?.details?.setting === APPROVAL_PATH, `details: ${JSON.stringify(r.body.error?.details)}`);
  }
  assert(await approvalSetting() === 'ask', 'a refused change moved the value');
});

await test('under operators, the operator\'s capability runs with no question and another owner\'s still asks', async () => {
  const set = await setApproval(ownerToken, 'operators');
  assert(set.status === 200, `the operator in person sets operators: ${set.status} ${JSON.stringify(set.body?.error)}`);
  const waiting = (await capabilityUseAsks(plain.token)).length;
  const fresh = await personalCapability(strangerToken, `whoami-operator-fresh-${Date.now()}`, 'teamjira/whoami');
  for (const cap of [operatorAskedCap, fresh]) {
    const r = await json(`/v1/capabilities/${cap}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
    assert(r.status === 200 && JSON.stringify(r.body.data).includes('signed-in'), `the operator's capability: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
  }
  assert((await capabilityUseAsks(plain.token)).length === waiting, 'the operator\'s capability filed a question');
  plainPublisher = await plainOwner('mcppub');
  // A non-operator publishes with visibility owner: on this node only the operator offers a public one
  // unasked (capability_publishing self_only), and owner opens it by id to another account all the same.
  const theirs = await personalCapability(plainPublisher.token, `whoami-member-${Date.now()}`, 'teamjira/whoami', 'owner');
  const r = await json(`/v1/capabilities/${theirs}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(r.status === 403 && r.body.error?.code === 'MCP_CAPABILITY_NEEDS_APPROVAL' && r.body.error?.details?.value === 'operators',
    `another owner's under operators: ${r.status} ${JSON.stringify(r.body.error)}`);
  assert(!JSON.stringify(r.body).includes('signed-in'), 'the far side answered before the caller allowed it');
});

await test('under off, nothing asks: another owner\'s capability runs on the caller\'s own sign-in', async () => {
  const set = await setApproval(ownerToken, 'off');
  assert(set.status === 200, `the operator in person sets off: ${set.status} ${JSON.stringify(set.body?.error)}`);
  const waiting = (await capabilityUseAsks(plain.token)).length;
  const theirs = await personalCapability(plainPublisher.token, `whoami-member-off-${Date.now()}`, 'teamjira/whoami', 'owner');
  const r = await json(`/v1/capabilities/${theirs}/invoke`, { method: 'POST', headers: plainAuth(), body: JSON.stringify({ input: {} }) });
  assert(r.status === 200 && JSON.stringify(r.body.data).includes('signed-in'), `under off: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
  assert((await capabilityUseAsks(plain.token)).length === waiting, 'a question was filed under off');
});

await test('an agent of the operator may make it stricter (off to operators to ask), and the operator in person sets the default back', async () => {
  const agent = await agentWithScopes({ name: ownerName, token: ownerToken }, `cfgstrict${Date.now().toString(36)}`, ['operator:admin']);
  const tighter = await setApproval(agent.token, 'operators');
  assert(tighter.status === 200 && await approvalSetting() === 'operators', `off to operators: ${tighter.status} ${JSON.stringify(tighter.body?.error)}`);
  const strictest = await setApproval(agent.token, 'ask');
  assert(strictest.status === 200 && await approvalSetting() === 'ask', `operators to ask: ${strictest.status} ${JSON.stringify(strictest.body?.error)}`);
  const batch = await setApproval(agent.token, 'ask', 'off');
  assert(batch.status === 403 && batch.body?.error?.code === 'PERSON_REQUIRED' && await approvalSetting() === 'ask',
    `a loosening behind a stricter change in one request: ${batch.status} ${JSON.stringify(batch.body?.error)}`);
  const back = await setApproval(ownerToken, 'operators');
  assert(back.status === 200 && await approvalSetting() === 'operators', `back to the default: ${back.status} ${JSON.stringify(back.body?.error)}`);
});

await test('DENIAL: an agent of the operator cannot remove the saved value of a setting it may only make stricter (PERSON_REQUIRED); the operator in person can', async () => {
  const agent = await agentWithScopes({ name: ownerName, token: ownerToken }, `cfgreset${Date.now().toString(36)}`, ['operator:admin']);
  for (const path of [APPROVAL_PATH, 'auth.two_step_required', 'auth.password_sign_in']) {
    const r = await json(`/v1/admin/config/${path}`, { method: 'DELETE', headers: { Authorization: `Bearer ${agent.token}` } });
    assert(r.status === 403 && r.body?.error?.code === 'PERSON_REQUIRED' && r.body.error?.details?.setting === path,
      `the agent's reset of ${path}: ${r.status} ${JSON.stringify(r.body?.error)}`);
  }
  const mine = await json(`/v1/admin/config/${APPROVAL_PATH}`, { method: 'DELETE', headers: ownerAuth() });
  assert(mine.status === 200 && mine.body?.data?.deleted === APPROVAL_PATH, `the operator's own reset: ${mine.status} ${JSON.stringify(mine.body?.error)}`);
  assert(await approvalSetting() === 'operators', 'the reset moved the value before a restart');
});

await test('an owner the server does not admit cannot start a sign-in on it', async () => {
  const closed = await json('/v1/mcp-servers/node', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'closedjira', url: `${OAUTH_BASE}/mcp`, auth: 'per-user-oauth', availability: 'allowlist', allowlist: [] }),
  });
  assert(closed.status === 201, `attach: ${closed.status}`);
  const authorized = await json('/v1/mcp-servers/closedjira/authorize', { method: 'POST', headers: plainAuth(), body: '{}' });
  assert(authorized.status === 404, `expected 404, got ${authorized.status}`);
  const gone = await json(`/v1/mcp-servers/node/${closed.body.data.server.id}`, { method: 'DELETE', headers: ownerAuth() });
  assert(gone.status === 200, `clean up: ${gone.status}`);
});

await test('over MCP: an agent starts its owner\'s own sign-in, and aimeat_mcp_sign_out removes it', async () => {
  const agent = await agentWithScopes(plain, 'mcppersonal', ['mcp:read', 'mcp:use', 'mcp:manage']);
  const session = await openMcpSession(agent.token);
  const started = await mcpTool(session, 'aimeat_mcp_authorize', { server: 'teamjira' });
  assert(!started.isError && JSON.parse(started.text).personal === true && JSON.parse(started.text).owner_confirms === true,
    `authorize over MCP: ${started.text}`);
  const out = await mcpTool(session, 'aimeat_mcp_sign_out', { server: 'teamjira' });
  assert(!out.isError && JSON.parse(out.text).signed_out === 'teamjira', `sign out over MCP: ${out.text}`);
  const again = await mcpTool(session, 'aimeat_mcp_sign_out', { server: 'teamjira' });
  assert(again.isError && again.text.startsWith('NOT_SIGNED_IN'), `second sign out over MCP: ${again.text}`);
  const notPersonal = await mcpTool(session, 'aimeat_mcp_sign_out', { server: 'housewide' });
  assert(notPersonal.isError && notPersonal.text.startsWith('NOT_PERSONAL'), `housewide over MCP: ${notPersonal.text}`);
  // Read-back (Rule 2b, 2026-12-14): the owner's listing says signed out, and the owner's call is refused again.
  // No refusal case: sign-out acts only on the caller's owner's own sign-in.
  const listedOut = await json('/v1/mcp-servers', { headers: plainAuth() });
  const outEntry = (listedOut.body.data.servers as any[]).find((s) => s.slug === 'teamjira');
  assert(outEntry?.personalSignIn?.signedIn === false, `the listing after the MCP sign-out: ${JSON.stringify(outEntry?.personalSignIn)}`);
  const callOut = await json('/v1/mcp-servers/teamjira/call', { method: 'POST', headers: plainAuth(), body: JSON.stringify({ tool: 'whoami', arguments: {} }) });
  assert(callOut.status === 403 && callOut.body.error?.code === 'SIGN_IN_REQUIRED', `a call after the MCP sign-out: ${callOut.status} ${JSON.stringify(callOut.body.error)}`);
  // Signed in again in the browser, for the REST arm below.
  const { finished } = await personalSignIn('teamjira', plain.token);
  assert(finished === 200, `signing in again: ${finished}`);
});

await test('signing out removes that owner\'s sign-in only, and a second sign-out says there is none', async () => {
  const out = await json('/v1/mcp-servers/teamjira/sign-in', { method: 'DELETE', headers: plainAuth() });
  assert(out.status === 200 && out.body.data.signed_out === 'teamjira', `sign out: ${out.status} ${JSON.stringify(out.body)}`);
  const again = await json('/v1/mcp-servers/teamjira/sign-in', { method: 'DELETE', headers: plainAuth() });
  assert(again.status === 404 && again.body.error?.code === 'NOT_SIGNED_IN', `second sign out: ${again.status}`);
  const called = await json('/v1/mcp-servers/teamjira/call', {
    method: 'POST', headers: plainAuth(), body: JSON.stringify({ tool: 'whoami', arguments: {} }),
  });
  assert(called.status === 403, `after signing out: ${called.status}`);
  // A server with one shared sign-in has nothing personal to remove.
  const notPersonal = await json('/v1/mcp-servers/housewide/sign-in', { method: 'DELETE', headers: plainAuth() });
  assert(notPersonal.status === 409 && notPersonal.body.error?.code === 'NOT_PERSONAL', `housewide: ${notPersonal.status}`);
  const gone = await json(`/v1/mcp-servers/node/${personalId}`, { method: 'DELETE', headers: ownerAuth() });
  assert(gone.status === 200, `clean up: ${gone.status}`);
});

// ─── Phase 5g: a ready-made server ───
// wish-jira-ja-confluence-valmiina-atlassian-pohja-ja-oauth-liitos-. No network: a template server is
// attached to sign in afterwards, so nothing is probed until somebody signs in.
console.log('\nPhase 5g — A ready-made server (template)');

await test('template atlassian: the owner\'s own signs in once, at Atlassian\'s address, under its own name', async () => {
  const r = await json('/v1/mcp-servers', { method: 'POST', headers: plainAuth(), body: JSON.stringify({ template: 'atlassian' }) });
  assert(r.status === 201 && r.body.data.server.slug === 'atlassian', `attach: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
  const row = await storedServer(r.body.data.server.id);
  const transport = typeof row.transport === 'string' ? JSON.parse(row.transport) : row.transport;
  assert(transport.url === 'https://mcp.atlassian.com/v1/mcp/authv2' && row.auth === 'oauth', `row: ${row.auth} ${JSON.stringify(transport)}`);
  // An address sent beside a template does not replace it.
  const steer = await json('/v1/mcp-servers', { method: 'POST', headers: plainAuth(), body: JSON.stringify({ template: 'atlassian', name: 'atl2', url: 'https://evil.example/mcp' }) });
  assert(steer.status === 201, `attach atl2: ${steer.status}`);
  const steered = await storedServer(steer.body.data.server.id);
  const t2 = typeof steered.transport === 'string' ? JSON.parse(steered.transport) : steered.transport;
  assert(t2.url === 'https://mcp.atlassian.com/v1/mcp/authv2', `the template's address was replaced: ${t2.url}`);
  for (const id of [r.body.data.server.id, steer.body.data.server.id]) {
    const gone = await json(`/v1/mcp-servers/${id}`, { method: 'DELETE', headers: plainAuth() });
    assert(gone.status === 200, `clean up: ${gone.status}`);
  }
});

await test('template atlassian on the node: each owner signs in with their own account', async () => {
  const r = await json('/v1/mcp-servers/node', { method: 'POST', headers: ownerAuth(), body: JSON.stringify({ template: 'atlassian', name: 'nodeatlassian', availability: 'all-owners' }) });
  assert(r.status === 201 && r.body.data.server.personalSignIn?.signedIn === false, `attach: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
  const row = await storedServer(r.body.data.server.id);
  assert(row.auth === 'per-user-oauth' && !row.credential, `row: ${row.auth}`);
  const gone = await json(`/v1/mcp-servers/node/${r.body.data.server.id}`, { method: 'DELETE', headers: ownerAuth() });
  assert(gone.status === 200, `clean up: ${gone.status}`);
});

await test('an unknown template is refused on REST and over MCP; aimeat_mcp_attach takes the template', async () => {
  const r = await json('/v1/mcp-servers', { method: 'POST', headers: plainAuth(), body: JSON.stringify({ template: 'nope' }) });
  assert(r.status === 400 && r.body.error?.code === 'UNKNOWN_TEMPLATE', `unknown: ${r.status} ${r.body.error?.code}`);
  const agent = await agentWithScopes(plain, 'mcptemplate', ['mcp:read', 'mcp:manage']);
  const session = await openMcpSession(agent.token);
  const made = await mcpTool(session, 'aimeat_mcp_attach', { template: 'atlassian' });
  assert(!made.isError && JSON.parse(made.text).server.slug === 'atlassian', `attach over MCP: ${made.text}`);
  assert(JSON.parse(made.text).next.includes('aimeat_mcp_authorize'), `next: ${made.text}`);
  // Refusal (Rule 2b, 2026-12-14): another owner's agent holding mcp:manage names the server and detaches nothing.
  const strangerAgent = await agentWithScopes({ name: strangerName, token: strangerToken }, 'mcpdetachother', ['mcp:read', 'mcp:manage']);
  const other = await mcpTool(await openMcpSession(strangerAgent.token), 'aimeat_mcp_detach', { server: 'atlassian' });
  assert(other.isError, `another owner's agent detached the server: ${other.text}`);
  const kept = await json('/v1/mcp-servers', { headers: plainAuth() });
  assert((kept.body.data.servers as any[]).some((s) => s.slug === 'atlassian'), 'the refused detach removed the server');
  const gone = await mcpTool(session, 'aimeat_mcp_detach', { server: 'atlassian' });
  assert(!gone.isError, `detach: ${gone.text}`);
  // Read-back: the owner's REST list and the agent's list tool no longer hold it, and the stored row is gone.
  const listedAfter = await json('/v1/mcp-servers', { headers: plainAuth() });
  assert(!(listedAfter.body.data.servers as any[]).some((s) => s.slug === 'atlassian'), `the REST list after detach: ${JSON.stringify((listedAfter.body.data.servers as any[]).map((s) => s.slug))}`);
  const listTool = await mcpTool(session, 'aimeat_mcp_list', {});
  assert(!listTool.isError && !listTool.text.includes('"atlassian"'), `the list tool after detach: ${listTool.text.slice(0, 300)}`);
  assert(!(await readRawRow('mcp_servers', 'McpServer', JSON.parse(made.text).server.id)), 'the stored row is still there after detach');
});

// ─── Phase 6: a local process, which this node does not run ───
console.log('\nPhase 6 — A local process');

await test('the operator naming a command is refused while the node does not run them', async () => {
  const { status, body } = await json('/v1/mcp-servers/node', {
    method: 'POST', headers: ownerAuth(),
    body: JSON.stringify({ name: 'localone', command: 'npx', args: ['some-server'] }),
  });
  // Off by default, and the refusal names the setting that turns it on rather than reading as a
  // broken server. The test node sets neither stdio value, which is the default this asserts.
  assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'STDIO_DISABLED', `code was ${body.error?.code}`);
  // The sentence is for a person and the setting is in `details`, where a technical reader looks
  // for it. check:plain-language refused the first version of this, which put the name in the
  // prose, and it was right: the operator needs to know what happened before which switch.
  assert(JSON.stringify(body.error?.details).includes('AIMEAT_MCP_STDIO_ENABLED'),
    `the refusal does not name the setting: ${JSON.stringify(body.error)}`);
});

await test('an ordinary owner has no way to name a command at all', async () => {
  // The only door that can write a stdio record stands behind requireOperatorPrincipal. This one
  // does not read `command`, so what it sees is a request with no address.
  const { status } = await json('/v1/mcp-servers', {
    method: 'POST', headers: strangerAuth(),
    body: JSON.stringify({ name: 'sneaky', command: 'npx', args: ['some-server'] }),
  });
  assert(status === 400, `expected 400, got ${status}`);

  const listed = await json('/v1/mcp-servers', { headers: strangerAuth() });
  assert(!(listed.body.data.servers as any[]).some(x => x.slug === 'sneaky'),
    'a server was attached from a request that named only a command');
});

// ─── Phase 7: off and gone ───

await test('detach removes it, and the call path goes with it', async () => {
  const { status } = await json(`/v1/mcp-servers/upstream`, { method: 'DELETE', headers: ownerAuth() });
  assert(status === 200, `expected 200, got ${status}`);
  const after = await json(`/v1/mcp-servers/upstream/call`, {
    method: 'POST', headers: ownerAuth(), body: JSON.stringify({ tool: 'echo' }),
  });
  assert(after.status === 404, `expected 404 after detach, got ${after.status}`);
});

// ─── Done ───
for (const t of upstreamTransports.values()) await t.close();
for (const t of victimTransports.values()) await t.close();
// close() waits for every open connection, and the node's MCP client may still hold a stream open to
// a far side (SDK v2 keeps one per pooled session), so the run hung here on Postgres. The far sides
// are this suite's own fakes: drop their connections first.
for (const s of [upstream, oauthUpstream, victimUpstream]) s.closeAllConnections();
await new Promise<void>((r) => upstream.close(() => r()));
await new Promise<void>((r) => oauthUpstream.close(() => r()));
await new Promise<void>((r) => victimUpstream.close(() => r()));

console.log(`\n=== ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
