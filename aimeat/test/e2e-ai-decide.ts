/**
 * @file test/e2e-ai-decide.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The decision provider (TARGET-080, AIMEAT.decide) end to end, against a local stub
 *   that stands in for TypeSafe and for nothing else.
 *
 *   WHAT THIS PROVES, AND HOW. The stub records every request it receives, so each claim about what
 *   leaves the node is checked on the bytes that ARRIVED, not on what the node says it sent:
 *   - personal data is gone from the state, the instructions and the choice option names, and the
 *     real option name comes back in the answer;
 *   - the owner's policy lets a class through when, and only when, the owner says so;
 *   - the node's key is used until the owner sets their own, and neither is ever shown;
 *   - a decision is recorded with the pinned model, the thresholds and the provider's request id,
 *     metered into the owner's usage, reused from the cache without a second provider call, readable
 *     by its owner and a 404 to anyone else, and reviewable;
 *   - an app is refused until its data map names TypeSafe, and served once it does;
 *   - a request over the limits never reaches the provider;
 *   - a run over several records finishes and records each one.
 *
 *   WHY IT OWNS ITS SERVER. The endpoint, the node key and loopback egress are boot-time settings.
 *   It follows the runner's backend: Postgres when the env file names it, a temporary SQLite file
 *   otherwise.
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-ai-decide.ts
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/e2e-ai-decide.ts
 * @version-history
 *   2026-12-24 — The probe app holds memory:read beside ai:use, which a run over stored records asks of an
 *     app; an app with ai:use alone is refused it and runs over rows of its own (F-a2e515a103).
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — 13a: the memory route refuses the scoped agent 403 READ_AS_OWNER_REQUIRED with no value,
 *     not 404 (seventh chat walk).
 *   v1.9.0 — 2026-10-22 — Phase 13 (secaudit 2026-10, v83 and v84): a run started by an agent without
 *     memory:read-as-owner does not read the owner's private records by keys or prefix, and that agent
 *     does not list, read, resume or stop a run the owner started; the owner, an app grant and an
 *     agent holding the word keep every use, and the agent keeps its own runs. 13b to 13d and 13f
 *     failed on the code before the fix.
 *   v1.8.0 — 2026-09-26 — 4e2: a provider's answer past 4 MB is PROVIDER_ERROR on REST and on MCP
 *     with one sentence naming the limit, and is neither recorded nor metered (secaudit 2026-09, N3).
 *   v1.7.0 — 2026-09-25 — 9f: the agent the gate stopped is refused a review of its own decision on
 *     REST and on MCP, and the owner's item waits; another agent of the owner and the owner in person
 *     review, the review names who did, and the list says an agent's close was the AI's.
 *   v1.6.0 — 2026-09-24 — 4f: a settings call refused for its policy, its class or its provider
 *     stores neither the key nor the choice (273435328c90). 11a2: a provider id is trimmed once, so a
 *     space before a node's id is the node's id, and a padded id of your own is deleted by its id
 *     (fb2dacf3f593). Both failed on the old code first.
 *   v1.5.0 — 2026-09-23 — Phase 12: with private egress off, the operator's listed local model
 *     answers; an unlisted origin and an owner's provider at the listed address are refused unsent.
 *   v1.4.1 — 2026-09-23 — 11e: the refusal names the provider as the page does, and carries the
 *     fields a page writes it from in its own language.
 *   v1.4.0 — 2026-09-23 — Phase 11, decision providers: an owner's own provider is written and read
 *     and its key never shown; an agent or app cannot write one; a local provider sends no key,
 *     costs nothing and meters nothing; the record and the list name the provider; what a provider
 *     cannot carry is refused by name at the call and at the rule; the choice order; stats by provider.
 *   v1.3.0 — 2026-09-20 — 9d/9e: a person's review answers the gate's item and the row goes; a rule
 *     whose answers carry no certainty asks instead of stopping (the stub can now omit one). 7b also
 *     reads the refusal an agent gets on a rule door.
 *   v1.1.0 — 2026-09-19 — 3c/3d: one app has one name in the register, the spend and the cap.
 *   v1.0.0 — 2026-09-19 — Initial (TARGET-080).
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { pinnedEnv } from './run-e2e-server.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { takeOffAudienceCaps } from './helpers/classification-caps.js';
import { sameJson } from './helpers/same-json.js';

// Its own port, outside the 40251-up range sessions claim; the stub takes an ephemeral one.
const PORT = process.env.E2E_AI_DECIDE_PORT ?? '28436';
const BASE = `http://localhost:${PORT}`;
const NODE_ID = process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';
const NODE_KEY = 'ts-node-key-e2e-0001';
const OWN_KEY = 'ts-own-key-e2e-0002';
const REDIRECT = 'http://localhost:9911/callback';
const FILENAME = 'decide-probe.html';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const b64 = (s: string) => Buffer.from(s).toString('base64');

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
  return { status: res.status, body, headers: res.headers };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

// ── the TypeSafe stand-in ─────────────────────────────────────────────────────

interface Seen { auth: string; body: any }
const seen: Seen[] = [];
let stubStatus = 200;
/** When set, a valid answer followed by spaces to ten times the node's 4 MB read ceiling. */
let stubOversize = false;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', c => { s += c; });
    req.on('end', () => resolve(s));
  });
}

/** Answers every question by its type, the way the real service shapes an answer. A state that
 *  carries the word UNSURE gets a middling yes/no, and one with HOPELESS a low one, so a rule's
 *  bands have something to cut. */
function answerFor(q: any, state: string): any {
  if (q.type === 'noul') return { type: 'noul', noul: state.includes('HOPELESS') ? 0.2 : state.includes('UNSURE') ? 0.6 : 0.91 };
  if (q.type === 'choice') {
    const opts = Object.keys(q.criteria);
    const probs = Object.fromEntries(opts.map((o, i) => [o, i === 0 ? 0.9 : 0.1 / (opts.length - 1)]));
    return { type: 'choice', choice: opts[0], probabilities: probs, confidence: 0.88 };
  }
  // Levels are numbered from 0, as the live model answers (its documentation says 1). A state marked
  // NOCONF comes back WITHOUT a confidence, which the provider's contract allows and which the
  // evaluator used to read as zero certainty.
  const levels = q.criteria as unknown[];
  if (state.includes('NOCONF')) {
    return {
      type: 'score', score: 2,
      legend: Object.fromEntries(levels.map((l, i) => [String(i), l])),
      probabilities: Object.fromEntries(levels.map((_, i) => [String(i), i === 2 ? 1 : 0])),
    };
  }
  return {
    type: 'score', score: 2, confidence: 0.7,
    legend: Object.fromEntries(levels.map((l, i) => [String(i), l])),
    probabilities: Object.fromEntries(levels.map((_, i) => [String(i), i === 2 ? 1 : 0])),
  };
}

async function startStub(): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const body = JSON.parse(raw || '{}');
    seen.push({ auth: String(req.headers.authorization ?? ''), body });
    if (stubStatus !== 200) {
      res.writeHead(stubStatus, { 'content-type': 'application/json', 'x-typesafe-request-id': 'req-err' });
      res.end(JSON.stringify({ detail: 'refused by the stub' }));
      return;
    }
    const stateText = JSON.stringify(body.state ?? '');
    const answers = Object.fromEntries(Object.entries(body.questions ?? {}).map(([id, q]) => [id, answerFor(q, stateText)]));
    res.writeHead(200, { 'content-type': 'application/json', 'x-typesafe-request-id': `req-${seen.length}` });
    if (stubOversize) {
      // No Content-Length. The node stops reading at its ceiling and closes the connection, which
      // is what ends this loop early; the padding keeps the whole answer valid JSON.
      res.on('error', () => { /* the node closed the connection at its ceiling */ });
      res.write(JSON.stringify({ model: body.model, answers, usage: { input_tokens: 1200, output_tokens: 40 } }));
      const pad = Buffer.alloc(64 * 1024, 0x20);
      let left = 640;
      const pump = (): void => {
        while (left > 0 && !res.destroyed) {
          left--;
          if (!res.write(pad)) { res.once('drain', pump); return; }
        }
        if (!res.destroyed) res.end();
      };
      pump();
      return;
    }
    res.end(JSON.stringify({ model: body.model, answers, usage: { input_tokens: 1200, output_tokens: 40 } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  return { server, url: `http://127.0.0.1:${port}/v1/systemone` };
}

// ── the node under test ───────────────────────────────────────────────────────

const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-decide-'));
const DB_PATH = join(dbDir, 'decide.db');

// The runner's backend when it names Postgres (the production store, where the decision table's
// jsonb review update and cache lookup run), a temporary SQLite file otherwise.
const PG_URL = process.env.AIMEAT_DB === 'postgres-kysely' ? (process.env.DATABASE_URL ?? '') : '';

async function startServer(stubUrl: string, extra: Record<string, string> = {}): Promise<ChildProcess> {
  const target = PG_URL
    ? { port: PORT, baseUrl: BASE, dbType: 'postgres-kysely', dbPath: '', dbUrl: PG_URL, external: false }
    : { port: PORT, baseUrl: BASE, dbType: 'sqlite', dbPath: DB_PATH, dbUrl: '', external: false };
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...pinnedEnv(target),
    AIMEAT_DEV_MODE: 'true',
    AIMEAT_TEST_MODE: 'true',
    AIMEAT_ALLOW_PRIVATE_EGRESS: 'true',
    AIMEAT_RL_OPENROUTER: '1000', AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000',
    AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
    AIMEAT_DEFAULT_AGENT_SCOPES: '*',
    AIMEAT_DECIDE_ENABLED: 'true',
    AIMEAT_DECIDE_BASE_URL: stubUrl,
    AIMEAT_TYPESAFE_INSTANCE_KEY: NODE_KEY,
    AIMEAT_CHAT_FREE_ALLOWANCE_USD: '5',
    ...extra,
  };
  const dbArgs = PG_URL ? ['--db', 'postgres-kysely', '--db-url', PG_URL] : ['--db', 'sqlite', '--db-path', DB_PATH];
  const child = spawn('node', [...nodeEntryArgs(), 'start', ...dbArgs],
    { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
  return waitForServer(child, BASE, { label: 'the decide node' });
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await once(child, 'exit');
    clearTimeout(timer);
  }
}

interface Owner { name: string; gaii: string; token: string }

async function setupOwner(label: string): Promise<Owner> {
  const name = `decide${label}${Date.now()}`.toLowerCase();
  const reg = await json('/v1/ghii', {
    method: 'POST', body: JSON.stringify({ username: name, display_name: 'Decide Test', password: 'DecideTest1234' }),
  });
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'DecideTest1234');
  assert(tok.status === 200, `auth/token ${tok.status}`);
  return { name, gaii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}

async function connectAgent(owner: Owner, agentName: string, scopes: string[]): Promise<string> {
  const da = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: agentName, owner: owner.name }) });
  assert(da.status === 200, `device-authorize ${da.status}`);
  const v = await json('/v1/agents/verify', {
    method: 'POST', body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes, owner_token: owner.token }),
  });
  assert(v.status === 200, `verify ${v.status}: ${JSON.stringify(v.body?.error)}`);
  const t = await json('/v1/agents/device-token', {
    method: 'POST', body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
  });
  assert(t.status === 200, `device-token ${t.status}`);
  return t.body.token as string;
}

async function appGrantToken(owner: Owner, scope = 'ai:use memory:read', filename = FILENAME): Promise<string> {
  const pub = await json('/v1/apps', {
    method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ filename, content: b64('<!DOCTYPE html><html><body>decide</body></html>'),
      name: 'Decide Probe', description: 'decide e2e probe app', category: 'utility' }),
  });
  assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ app: `${owner.name}/${filename}`, response_type: 'code', scope,
    redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
  const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
  const m = /req=([^&]+)/.exec(res.headers.get('location') ?? '');
  assert(!!m, `consent redirect expected, got ${res.status}`);
  const con = await json('/v1/app-grants/authorize-consent', {
    method: 'POST', headers: auth(owner.token), body: JSON.stringify({ request_id: decodeURIComponent(m![1]) }),
  });
  const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
  const tok = await json('/v1/app-grants/token', {
    method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }),
  });
  assert(tok.body.ok === true, `app token: ${JSON.stringify(tok.body.error)}`);
  return tok.body.data.access_token as string;
}

/** One MCP tools/call as the holder of `token`: a session, then the call. */
async function mcpCall(token: string, name: string, args: Record<string, unknown>): Promise<any> {
  let session = '';
  const rpc = async (method: string, params: Record<string, unknown>, id: number) => {
    const res = await fetch(`${BASE}/v1/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
        ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-03-26' } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    session = res.headers.get('mcp-session-id') ?? session;
    const text = await res.text();
    const events = text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5).trim()));
    return (events.find((e: any) => e.id === id) ?? (events.length ? events[0] : JSON.parse(text))) as any;
  };
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'decide-e2e', version: '1.0.0' } }, 1);
  return rpc('tools/call', { name, arguments: args }, 2);
}

// A record shaped like a CRM contact and a mail, in Finnish, with English questions.
const EMAIL = 'anna.virtanen@esimerkki.fi';
const HETU = '131052-308T';
const STATE = {
  contact: { name: 'Anna Virtanen', email: EMAIL, company: 'Overscale Solutions Oy', businessId: '3323553-5' },
  message: `Hei, Anna tässä. Tarvitsen laskun tänään. Henkilötunnukseni on ${HETU}. Soita 040 123 4567.`,
};
const QUESTIONS = {
  urgent: { type: 'noul', instructions: 'The sender needs an answer today.' },
  next: { type: 'choice', instructions: 'What should happen next?', criteria: { 'Call Anna Virtanen': 'Phone the sender', 'Send the invoice': null, 'Nothing': null } },
  tone: { type: 'score', instructions: 'How polite is the message?', criteria: ['Rude', 'Neutral', 'Polite'] },
};

(async () => {
  const stub = await startStub();
  let server = await startServer(stub.url);
  const A = await setupOwner('a');
  const B = await setupOwner('b');
  const agentAi = await connectAgent(A, 'deciderbot', ['ai:use', 'memory:read']);
  const agentNoAi = await connectAgent(A, 'readerbot', ['memory:read']);

  console.log('\nPhase 1: the doors refuse before anything is sent');

  await test('1a. unauthenticated is 401', async () => {
    const r = await json('/v1/ai/decide', { method: 'POST', body: JSON.stringify({ state: 'x', questions: QUESTIONS }) });
    assert(r.status === 401, `got ${r.status}`);
  });
  await test('1b. an agent without ai:use is 403', async () => {
    const r = await json('/v1/ai/decide', { method: 'POST', headers: auth(agentNoAi), body: JSON.stringify({ state: 'x', questions: QUESTIONS }) });
    assert(r.status === 403, `got ${r.status}`);
  });
  await test('1c. eleven score levels are refused and never reach the provider', async () => {
    const before = seen.length;
    const r = await json('/v1/ai/decide', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ state: 'x', questions: { s: { type: 'score', instructions: 'Rate it.', criteria: Array.from({ length: 11 }, (_, i) => `level ${i}`) } } }),
    });
    assert(r.status === 400 && r.body.error?.code === 'INVALID_REQUEST', `got ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(Array.isArray(r.body.error?.details?.violations), 'the violations are listed');
    assert(seen.length === before, 'the stub was not called');
  });

  console.log('\nPhase 2: a decision, scrubbed, answered, metered and recorded');

  let decisionId = '';
  await test('2a. the owner asks and gets typed answers with the real option name back', async () => {
    const r = await json('/v1/ai/decide', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ state: STATE, questions: QUESTIONS, subject: 'crm.contacts.anna', gates: 'who handles the mail', thresholds: { urgent: 0.8 }, app_id: 'decide-e2e' }),
    });
    assert(r.status === 200, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    const d = r.body.data;
    decisionId = d.decision_id;
    assert(d.model === 'jev-1.13.0', `pinned model answered, got ${d.model}`);
    assert(d.answers.urgent.value === 0.91, 'noul value');
    assert(d.answers.next.value === 'Call Anna Virtanen', `real option name restored, got ${d.answers.next.value}`);
    assert('Call Anna Virtanen' in d.answers.next.probabilities, 'probability keys restored');
    assert(d.answers.tone.value === 2, 'score value');
    assert(d.scrub.total >= 3, `scrubbed something, total ${d.scrub.total}`);
    assert(d.key_source === 'node', `the node key paid, got ${d.key_source}`);
    assert(d.cached === false, 'first call is not cached');
  });

  await test('2b. what ARRIVED at the provider carries no personal data, only placeholders', async () => {
    const last = seen[seen.length - 1];
    const raw = JSON.stringify(last.body);
    for (const bad of [EMAIL, HETU, 'Anna Virtanen', '040 123 4567']) {
      assert(!raw.includes(bad), `"${bad}" left the node`);
    }
    assert(raw.includes('[PERSON_'), 'a person placeholder was sent');
    assert(raw.includes('3323553-5'), 'the public business id is left alone');
    assert(last.auth === `Bearer ${NODE_KEY}`, 'the node key was used');
    assert(last.body.model === 'jev-1.13.0', 'the pinned model was requested');
  });

  await test('2c. the decision is on the register with thresholds, subject and request id', async () => {
    const r = await json(`/v1/ai/decisions/${decisionId}`, { headers: auth(A.token) });
    assert(r.status === 200, `got ${r.status}`);
    const rec = r.body.data.record;
    assert(rec.spec === 'aimeat.decision/v1', 'spec');
    assert(rec.thresholds?.urgent === 0.8, 'threshold in force recorded');
    assert(rec.subject === 'crm.contacts.anna' && rec.gates === 'who handles the mail', 'subject and gate');
    assert(typeof rec.requestId === 'string' && rec.requestId.startsWith('req-'), `request id, got ${rec.requestId}`);
    assert(/^sha256:[0-9a-f]{64}$/.test(rec.stateHash), 'a hash of the state, not the state');
    assert(rec.scrubbedState === undefined, 'no copy of the state by default');
  });

  await test('2d. the call is metered in the owner\'s usage', async () => {
    const r = await json('/v1/ai/usage', { headers: auth(A.token) });
    assert(r.status === 200, `got ${r.status}`);
    assert(r.body.data.total_calls >= 1, `calls ${r.body.data.total_calls}`);
    assert(r.body.data.per_app['decide-e2e']?.calls >= 1, 'attributed to the app id');
  });

  await test('2e. the same question again is answered from the record without a provider call', async () => {
    const before = seen.length;
    const r = await json('/v1/ai/decide', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ state: STATE, questions: QUESTIONS, subject: 'crm.contacts.anna', app_id: 'decide-e2e' }),
    });
    assert(r.status === 200 && r.body.data.cached === true, `cached, got ${JSON.stringify(r.body.data?.cached)}`);
    assert(seen.length === before, 'no second provider call');
    assert(r.body.data.decision_id !== decisionId, 'the reuse is its own record');
  });

  await test('2f. another owner cannot read it', async () => {
    const r = await json(`/v1/ai/decisions/${decisionId}`, { headers: auth(B.token) });
    assert(r.status === 404, `got ${r.status}`);
    const l = await json('/v1/ai/decisions?subject=crm.contacts.anna', { headers: auth(B.token) });
    assert(l.status === 200 && l.body.data.total === 0, 'nothing in their list');
  });

  await test('2g. a person\'s review is recorded', async () => {
    const r = await json(`/v1/ai/decisions/${decisionId}/review`, {
      method: 'POST', headers: auth(A.token), body: JSON.stringify({ outcome: 'overridden', note: 'Anna is on holiday' }),
    });
    assert(r.status === 200 && r.body.data.record.review?.outcome === 'overridden', `got ${r.status}`);
    const other = await json(`/v1/ai/decisions/${decisionId}/review`, {
      method: 'POST', headers: auth(B.token), body: JSON.stringify({ outcome: 'confirmed' }),
    });
    assert(other.status === 404, `another owner's review is 404, got ${other.status}`);
  });

  await test('2h. an agent with ai:use decides in its owner\'s name', async () => {
    const r = await json('/v1/ai/decide', {
      method: 'POST', headers: auth(agentAi),
      body: JSON.stringify({ state: { text: 'Invoice 42 is overdue.' }, questions: { overdue: { type: 'noul', instructions: 'An invoice is overdue.' } }, subject: 'inv.42' }),
    });
    assert(r.status === 200, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    const l = await json('/v1/ai/decisions?subject=inv.42', { headers: auth(A.token) });
    assert(l.body.data.total === 1, 'the owner sees it');
    assert(String(l.body.data.decisions[0].principal).includes('deciderbot'), 'the agent is named as the principal');
  });

  console.log('\nPhase 3: an app must name TypeSafe in its data map');

  const appToken = await appGrantToken(A);
  await test('3a. an app with no data map is refused, and nothing is sent', async () => {
    const before = seen.length;
    const r = await json('/v1/ai/decide', { method: 'POST', headers: auth(appToken), body: JSON.stringify({ state: 'x', questions: { q: QUESTIONS.urgent } }) });
    assert(r.status === 403 && r.body.error?.code === 'DATAMAP_REQUIRED', `got ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(seen.length === before, 'the stub was not called');
  });
  await test('3b. once the map says what goes to TypeSafe, the app is served', async () => {
    const w = await json(`/v1/datamap/apps/${A.name}/${FILENAME}`, {
      method: 'PUT', headers: auth(A.token),
      body: JSON.stringify({ spec: 'aimeat.datamap/2', what: 'Probe', usedFor: 'Testing decisions', form: 'one-person',
        leaves: [{ what: 'scrubbed text of the record being judged', to: 'TypeSafe (decision model, USA)', recallable: false }] }),
    });
    assert(w.status === 200, `datamap ${w.status}: ${JSON.stringify(w.body.error)}`);
    const r = await json('/v1/ai/decide', { method: 'POST', headers: auth(appToken), body: JSON.stringify({ state: 'Pay today.', questions: { q: QUESTIONS.urgent } }) });
    assert(r.status === 200, `got ${r.status} ${JSON.stringify(r.body.error)}`);
  });

  // One app, one name (services/ai/app-id.ts). The app token names the app by its file
  // (`decide-probe.html`), an owner session by what the app says (`decide-probe`); Päätöspaja was
  // recorded under both on aimeat.io on 2026-09-19, with the daily cap split between them.
  const APP_NAME = FILENAME.replace(/\.html$/, '');
  await test('3c. the app token and the owner naming the app land under ONE name', async () => {
    const r = await json('/v1/ai/decide', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ state: 'Pay tomorrow.', questions: { q: QUESTIONS.urgent }, app_id: APP_NAME }),
    });
    assert(r.status === 200, `owner call ${r.status} ${JSON.stringify(r.body.error)}`);
    const byName = await json(`/v1/ai/decisions?app_id=${APP_NAME}`, { headers: auth(A.token) });
    const byFile = await json(`/v1/ai/decisions?app_id=${FILENAME}`, { headers: auth(A.token) });
    assert(byName.body.data.total === 2, `both calls under "${APP_NAME}", got ${byName.body.data.total}`);
    assert(byFile.body.data.total === 2, `the file name finds the same two, got ${byFile.body.data.total}`);
    const u = await json('/v1/ai/usage', { headers: auth(A.token) });
    assert(u.body.data.per_app[APP_NAME]?.calls === 2, `one spend row with both calls: ${JSON.stringify(u.body.data.per_app)}`);
    assert(u.body.data.per_app[FILENAME] === undefined, 'no second row under the file name');
  });
  await test('3d. a cap saved under the app\'s full reference holds for every name', async () => {
    const set = await json('/v1/ai/settings', {
      method: 'POST', headers: auth(A.token), body: JSON.stringify({ app_quotas: { [`${A.name}/${FILENAME}`]: { daily_usd: 0 } } }),
    });
    assert(set.status === 200, `settings ${set.status}`);
    const before = seen.length;
    const r = await json('/v1/ai/decide', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ state: 'Pay next week.', questions: { q: QUESTIONS.urgent }, app_id: APP_NAME }),
    });
    assert(r.status === 402 && r.body.error?.code === 'APP_QUOTA_EXHAUSTED', `got ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(seen.length === before, 'the stub was not called');
    await json('/v1/ai/settings', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ app_quotas: {} }) });
  });

  /** Hello, the owner's approval with these scopes, and the token: an outside app's session. */
  async function connectEcoApp(app: string, scopes: string[]): Promise<string> {
    const hello = await json('/v1/ecosystem-apps/hello', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: A.name, app, public_key: Buffer.from(`vk-${app}`).toString('base64'), scopes }) });
    const { user_code, device_code } = hello.body.data ?? {};
    const ok = await json(`/v1/ecosystem-apps/${user_code}/approve`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ action: 'approve', scopes }) });
    assert(ok.body.data?.status === 'approved', `approve ${app}: ${JSON.stringify(ok.body)}`);
    const tok = await json('/v1/ecosystem-apps/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
    assert(typeof tok.body.access_token === 'string', `token ${app}: ${JSON.stringify(tok.body)}`);
    return tok.body.access_token;
  }
  const ECO = 'shop-desk';
  const ecoMap = `/v1/datamap/apps/${A.name}/eco:${ECO}`;
  const ecoAsks = (token: string) => json('/v1/ai/decide', { method: 'POST', headers: auth(token), body: JSON.stringify({ state: 'An outside note.', questions: { q: QUESTIONS.urgent }, cache: false }) });
  await test('3e. an outside app is refused until its own token has named TypeSafe in its data map, and then served', async () => {
    const eco = await connectEcoApp(ECO, ['ai:use']);
    const before = seen.length;
    const no = await ecoAsks(eco);
    assert(no.status === 403 && no.body.error?.code === 'DATAMAP_REQUIRED', `got ${no.status} ${JSON.stringify(no.body.error)}`);
    assert(String(no.body.error.message).includes(ecoMap), `the refusal names the address: ${no.body.error.message}`);
    assert(seen.length === before, 'the stub was not called');
    const body = JSON.stringify({ spec: 'aimeat.datamap/2', what: 'Shop desk', usedFor: 'Answering customers', form: 'private',
      leaves: [{ what: 'scrubbed text of the message', to: 'TypeSafe (decision model, USA)', recallable: false }] });
    const w = await json(ecoMap, { method: 'PUT', headers: auth(eco), body });
    assert(w.status === 200, `the app states its map: ${w.status} ${JSON.stringify(w.body.error)}`);
    const yes = await ecoAsks(eco);
    assert(yes.status === 200, `got ${yes.status} ${JSON.stringify(yes.body.error)}`);
    assert(seen.length === before + 1, 'the stub was called once');
    const list = await json('/v1/ecosystem-apps', { headers: auth(A.token) });
    const row = list.body.data.ecosystem_apps.find((a: any) => a.app === ECO);
    assert(row?.data_map?.leaves?.[0]?.to.includes('TypeSafe'), `the owner reads it with the app: ${JSON.stringify(row?.data_map)}`);
  });
  await test('3f. nobody else states or reads the outside app\'s map, and it goes with the app', async () => {
    const body = JSON.stringify({ spec: 'aimeat.datamap/2', what: 'Changed', usedFor: 'x', form: 'private', leaves: [] });
    const other = await json(ecoMap, { method: 'PUT', headers: auth(B.token), body });
    const read = await json(ecoMap, { headers: auth(B.token) });
    const second = await connectEcoApp('other-desk', ['ai:use', 'memory:write']);
    const sibling = await json(ecoMap, { method: 'PUT', headers: auth(second), body });
    const agent = await json(ecoMap, { method: 'PUT', headers: auth(agentAi), body });
    assert(other.status === 403 && read.status === 404 && sibling.status === 403 && agent.status === 403,
      `got ${other.status} ${read.status} ${sibling.status} ${agent.status}`);
    const mine = await json(ecoMap, { headers: auth(A.token) });
    assert(mine.body.data?.data_map?.what === 'Shop desk', 'the map is as the app wrote it');
    const del = await json(`/v1/ecosystem-apps/${ECO}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200, `remove ${del.status}`);
    const again = await ecoAsks(await connectEcoApp(ECO, ['ai:use']));
    assert(again.status === 403 && again.body.error?.code === 'DATAMAP_REQUIRED', `a new app of the name states its own, got ${again.status}`);
  });

  console.log('\nPhase 4: the owner\'s settings');

  await test('4a. the settings show who pays and never a key', async () => {
    const r = await json('/v1/ai/decide/settings', { headers: auth(A.token) });
    assert(r.status === 200 && r.body.data.node_key_available === true && r.body.data.has_own_key === false, JSON.stringify(r.body.data));
    assert(!JSON.stringify(r.body).includes(NODE_KEY), 'the node key is not shown');
    assert(r.body.data.available === true && r.body.data.unavailable_reason === null, 'available, because the node has a key');
    const ov = await json('/v1/appdev/overview?sections=apps', { headers: auth(A.token) });
    assert(ov.status === 200, `appdev overview ${ov.status}`);
    assert(ov.body.data.decision_model?.available === true && ov.body.data.decision_model?.skill === 'node:aimeat-decide',
      `the appdev overview says the builder may use it, got ${JSON.stringify(ov.body.data.decision_model)}`);
  });
  await test('4b. an agent cannot change them', async () => {
    const r = await json('/v1/ai/decide/settings', { method: 'PUT', headers: auth(agentAi), body: JSON.stringify({ policy: { allow: ['email'] } }) });
    assert(r.status === 403, `got ${r.status}`);
  });
  await test('4c. the owner lets e-mail through, and only e-mail goes out unscrubbed', async () => {
    const p = await json('/v1/ai/decide/settings', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ policy: { allow: ['email'] } }) });
    assert(p.status === 200 && p.body.data.policy.allow.includes('email'), `put ${p.status}`);
    const r = await json('/v1/ai/decide', {
      method: 'POST', headers: auth(A.token), body: JSON.stringify({ state: { note: `Mail ${EMAIL}, hetu ${HETU}` }, questions: { q: QUESTIONS.urgent }, cache: false }),
    });
    assert(r.status === 200, `decide ${r.status}`);
    const raw = JSON.stringify(seen[seen.length - 1].body);
    assert(raw.includes(EMAIL), 'the allowed class went through');
    assert(!raw.includes(HETU), 'the rest is still scrubbed');
    await json('/v1/ai/decide/settings', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ policy: { allow: [] } }) });
  });
  await test('4d. with their own key set, their key pays and is never shown', async () => {
    const p = await json('/v1/ai/decide/settings', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ api_key: OWN_KEY }) });
    assert(p.status === 200 && p.body.data.has_own_key === true, `put ${p.status}`);
    assert(!JSON.stringify(p.body).includes(OWN_KEY), 'the key is not echoed');
    const r = await json('/v1/ai/decide', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ state: 'Own key test.', questions: { q: QUESTIONS.urgent } }) });
    assert(r.status === 200 && r.body.data.key_source === 'own', `got ${r.status} ${r.body.data?.key_source}`);
    assert(seen[seen.length - 1].auth === `Bearer ${OWN_KEY}`, 'their key was sent');
  });
  await test('4d2. the key test makes one tiny call on the owner\'s key and says it works', async () => {
    const before = seen.length;
    const r = await json('/v1/ai/decide/settings/test', { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(r.status === 200 && r.body.data.ok === true && r.body.data.key_source === 'own', `got ${r.status} ${JSON.stringify(r.body.data ?? r.body.error)}`);
    assert(seen.length === before + 1 && seen[seen.length - 1].auth === `Bearer ${OWN_KEY}`, 'exactly one call, on their key');
    const agentTry = await json('/v1/ai/decide/settings/test', { method: 'POST', headers: auth(agentAi), body: '{}' });
    assert(agentTry.status === 403, `an agent may not run the owner's key test, got ${agentTry.status}`);
    // B, not A: on this node the first owner registered is the operator.
    const adminTry = await json('/v1/admin/decide/test', { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(adminTry.status === 403, `a non-operator may not test the node key, got ${adminTry.status}`);
    const adminOk = await json('/v1/admin/decide/test', { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(adminOk.status === 200 && adminOk.body.data.ok === true && adminOk.body.data.key_source === 'node', `operator test, got ${JSON.stringify(adminOk.body.data)}`);
    assert(seen[seen.length - 1].auth === `Bearer ${NODE_KEY}`, 'the operator test used the node key');
  });

  // 424, not 401: a 401 says the CALLER'S credential failed, so a connector detached a healthy agent
  // on it and the browser SDK refreshed the session and repeated the call. Not 502 either: clients
  // retry 5xx, so a refused key would be sent three times (Jouni, 2026-10-07).
  await test('4e. a key the provider refuses is the owner\'s to fix: 424 INVALID_API_KEY', async () => {
    stubStatus = 401;
    const r = await json('/v1/ai/decide', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ state: 'Refused.', questions: { q: QUESTIONS.urgent }, cache: false }) });
    stubStatus = 200;
    assert(r.status === 424 && r.body.error?.code === 'INVALID_API_KEY', `got ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(!JSON.stringify(r.body).includes(OWN_KEY), 'the key is not in the error');
    stubStatus = 401;
    const t = await json('/v1/ai/decide/settings/test', { method: 'POST', headers: auth(A.token), body: '{}' });
    stubStatus = 200;
    assert(t.status === 200 && t.body.data.ok === false && t.body.data.code === 'INVALID_API_KEY', `key test on a refused key, got ${JSON.stringify(t.body.data)}`);
    const d = await json('/v1/ai/decide/settings/key', { method: 'DELETE', headers: auth(A.token) });
    assert(d.status === 200 && d.body.data.has_own_key === false, 'the key is forgotten');
  });

  // The node's own key falls under the same ruling: "the AI routes answer a provider's key refusal with
  // 424 Failed Dependency, keeping the code INVALID_API_KEY and the message" (Jouni, 2026-10-07). It was
  // 502 PROVIDER_ERROR until then, which a client that retries 5xx sends three times.
  await test('4e3. a refusal of the NODE\'s key is 424 INVALID_API_KEY too, and the key is not shown', async () => {
    stubStatus = 401;
    const r = await json('/v1/ai/decide', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ state: 'Node key refused.', questions: { q: QUESTIONS.urgent }, cache: false }) });
    stubStatus = 200;
    assert(r.status === 424 && r.body.error?.code === 'INVALID_API_KEY', `got ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(seen[seen.length - 1].auth === `Bearer ${NODE_KEY}`, 'the node key was the one refused');
    assert(!JSON.stringify(r.body).includes(NODE_KEY), 'the node key is not in the error');
  });

  // secaudit 2026-09, N3: the node reads a provider's answer up to 4 MB, the same way on every road.
  await test('4e2. an answer past 4 MB is PROVIDER_ERROR on REST and on MCP with one sentence naming the limit, and nothing is recorded or metered', async () => {
    const calls = async () => (await json('/v1/ai/usage', { headers: auth(A.token) })).body.data?.total_calls ?? 0;
    const recorded = async () => (await json('/v1/ai/decisions', { headers: auth(A.token) })).body.data?.total ?? 0;
    const callsBefore = await calls();
    const recordedBefore = await recorded();
    stubOversize = true;
    const r = await json('/v1/ai/decide', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ state: 'Oversized.', questions: { q: QUESTIONS.urgent }, cache: false }) });
    const viaTool = await mcpCall(agentAi, 'aimeat_decide', { state: 'Oversized, asked by a tool.', questions: { q: QUESTIONS.urgent }, cache: false });
    stubOversize = false;
    assert(r.status === 502 && r.body.error?.code === 'PROVIDER_ERROR', `REST: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data?.decision_id)}`);
    const sentence = String(r.body.error?.message ?? '');
    assert(sentence.includes('4 MB'), `the sentence names the limit: ${sentence}`);
    const toolText = String(viaTool.result?.content?.[0]?.text ?? '');
    assert(viaTool.result?.isError === true && toolText.startsWith('PROVIDER_ERROR: ') && toolText.includes(sentence),
      `MCP: ${toolText.slice(0, 300)}`);
    assert(await calls() === callsBefore, 'nothing was metered');
    assert(await recorded() === recordedBefore, 'nothing was recorded');
  });

  // 273435328c90: the door stored the key and the provider choice, and only THEN read the policy,
  // so a request refused for its policy had already replaced the owner's key.
  await test('4f. a refused settings call stores nothing: every field is checked before any is written', async () => {
    const put = (body: unknown) => json('/v1/ai/decide/settings', { method: 'PUT', headers: auth(A.token), body: JSON.stringify(body) });
    const before = await json('/v1/ai/decide/settings', { headers: auth(A.token) });
    assert(before.body.data?.has_own_key === false, 'no key to start from');
    const notObject = await put({ api_key: OWN_KEY, agent_providers: { deciderbot: 'typesafe' }, policy: 'not-an-object' });
    assert(notObject.status === 400 && notObject.body.error?.code === 'INVALID_BODY', `a policy that is not an object is refused, got ${notObject.status} ${notObject.body.error?.code}`);
    const unknownClass = await put({ api_key: OWN_KEY, policy: { allow: ['no-such-class'] } });
    assert(unknownClass.status === 400 && unknownClass.body.error?.code === 'INVALID_BODY', `a class nobody knows is refused, got ${unknownClass.status} ${unknownClass.body.error?.code}`);
    const unknownProvider = await put({ api_key: OWN_KEY, provider: 'no-such' });
    assert(unknownProvider.status === 400 && unknownProvider.body.error?.code === 'UNKNOWN_PROVIDER', `a provider nobody has is refused, got ${unknownProvider.status} ${unknownProvider.body.error?.code}`);
    const after = await json('/v1/ai/decide/settings', { headers: auth(A.token) });
    assert(after.body.data?.has_own_key === false, 'no refused call stored the key');
    assert(Object.keys(after.body.data?.providers?.agents ?? {}).length === 0, `no refused call stored a provider choice, got ${JSON.stringify(after.body.data?.providers?.agents)}`);
  });

  console.log('\nPhase 5: one decision over many records');

  await test('5a. a run over three items finishes and records each', async () => {
    const r = await json('/v1/ai/decide/runs', {
      method: 'POST', headers: auth(A.token),
      body: JSON.stringify({ questions: { q: QUESTIONS.urgent }, items: [
        { subject: 'run.1', state: 'Pay now.' }, { subject: 'run.2', state: 'No hurry.' }, { subject: 'run.3', state: 'Today please.' },
      ] }),
    });
    assert(r.status === 202, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    const id = r.body.data.id;
    let run: any;
    for (let i = 0; i < 40; i++) {
      run = (await json(`/v1/ai/decide/runs/${id}`, { headers: auth(A.token) })).body.data;
      if (run.state !== 'running') break;
      await sleep(250);
    }
    assert(run.state === 'done', `state ${run.state}`);
    assert(run.counts.done === 3 && run.counts.failed === 0, JSON.stringify(run.counts));
    assert(Object.values(run.results).every((x: any) => typeof x.decision_id === 'string'), 'each item has a decision');
    const l = await json('/v1/ai/decisions?subject=run.2', { headers: auth(A.token) });
    assert(l.body.data.total === 1, 'the item decision is on the register');
  });

  console.log('\nPhase 6: the key stays on the node');

  await test('6a. the served library carries no key', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-decide.js`);
    const src = await res.text();
    assert(res.status === 200 && src.includes('decide'), `lib ${res.status}`);
    assert(!src.includes(NODE_KEY) && !src.includes(OWN_KEY), 'no key in the served library');
  });

  console.log('\nPhase 7: a decision rule, written once and run by name');

  const RULE = {
    title: 'Send the reply without a person reading it',
    decides: 'whether the drafted reply goes out on its own',
    sends: ['draft', 'question'],
    questions: { good: { type: 'noul', instructions: 'The draft answers the question fully and politely.' } },
    thresholds: { good: 0.5 },
    bands: { act: 0.85, ask: 0.5 },
    use: 'agent',
    gate: false,
    sample: { draft: 'Thank you, the invoice is attached.', question: 'Where is my invoice?' },
  };
  const put = (id: string, body: unknown, token = A.token) =>
    json(`/v1/ai/decide/rules/${id}`, { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });
  const runRule = (token: string, rule: string, state: unknown, extra: Record<string, unknown> = {}) =>
    json('/v1/ai/decide', { method: 'POST', headers: auth(token), body: JSON.stringify({ rule, state, cache: false, ...extra }) });

  await test('7a. a rule with bands out of order, or a threshold naming no question, is refused with every problem', async () => {
    const r = await put('send-reply', { ...RULE, bands: { act: 0.4, ask: 0.6 }, thresholds: { nosuch: 0.5 } });
    assert(r.status === 400 && r.body.error?.code === 'INVALID_RULE', `got ${r.status} ${JSON.stringify(r.body.error)}`);
    const codes = (r.body.error.details?.problems ?? []).map((p: any) => p.code);
    assert(codes.includes('BANDS_NOT_ORDERED') && codes.includes('UNKNOWN_QUESTION'), `both problems named, got ${codes}`);
  });
  await test('7b. the owner writes a rule; an agent and another owner cannot', async () => {
    const asAgent = await put('send-reply', RULE, agentAi);
    assert(asAgent.status === 403, `an agent may not write a rule, got ${asAgent.status}`);
    // The refusal is the agent's instruction, not the sign-in gate's sentence. It used to answer
    // "this changes how the account is signed into" and point at the account:security permission,
    // which describes another door and sends the agent the wrong way.
    const said = String(asAgent.body.error?.message ?? '');
    assert(said.includes('propose'), `it says what an agent's own way in is, got: ${said}`);
    assert(!said.includes('signed into'), `and not the sign-in door's words, got: ${said}`);
    const r = await put('send-reply', RULE);
    assert(r.status === 201 && r.body.data.rule.version === 1, `got ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
    const other = await json('/v1/ai/decide/rules/send-reply', { headers: auth(B.token) });
    assert(other.status === 404, `another owner does not see it, got ${other.status}`);
  });
  await test('7c. the version is bumped by a question change, and not by tuning a threshold', async () => {
    const tuned = await put('send-reply', { ...RULE, thresholds: { good: 0.55 } });
    assert(tuned.status === 200 && tuned.body.data.rule.version === 1, `tuning keeps the version, got ${tuned.body.data?.rule?.version}`);
    const reworded = await put('send-reply', { ...RULE, questions: { good: { type: 'noul', instructions: 'The draft fully answers the question and is polite.' } } });
    assert(reworded.body.data.rule.version === 2, `a new wording is version 2, got ${reworded.body.data?.rule?.version}`);
  });
  let ruleDecision = '';
  await test('7d. an agent runs it by name: the record carries the rule, its version and the outcome', async () => {
    const r = await runRule(agentAi, 'send-reply', RULE.sample, { subject: 'ticket.1' });
    assert(r.status === 200, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    const d = r.body.data;
    ruleDecision = d.decision_id;
    assert(d.rule?.id === 'send-reply' && d.rule?.version === 2, `rule on the answer, got ${JSON.stringify(d.rule)}`);
    assert(d.outcome === 'act' && d.proceed === true && d.passed?.good === true, `0.91 is in the act band, got ${d.outcome}`);
    assert(JSON.stringify(seen[seen.length - 1].body.questions) === JSON.stringify(RULE.questions).replace('answers the question fully and politely', 'fully answers the question and is polite'),
      'the questions that left the node are the rule\'s own');
    const rec = (await json(`/v1/ai/decisions/${ruleDecision}`, { headers: auth(A.token) })).body.data;
    assert(rec.rule === 'send-reply' && rec.ruleVersion === 2 && rec.outcome === 'act', `columns, got ${rec.rule} ${rec.ruleVersion} ${rec.outcome}`);
    assert(rec.record.thresholds?.good === 0.5 && rec.record.bands?.act === 0.85 && rec.record.gates === RULE.decides, 'thresholds, bands and what it gates are the rule\'s');
  });
  await test('7e. a caller may not override the rule: questions, thresholds or bands beside it are refused unsent', async () => {
    const before = seen.length;
    for (const extra of [{ questions: QUESTIONS }, { thresholds: { good: 0.01 } }, { bands: { act: 0, ask: 0 } }]) {
      const r = await runRule(agentAi, 'send-reply', RULE.sample, extra);
      assert(r.status === 400 && r.body.error?.code === 'RULE_FIXES_QUESTIONS', `${Object.keys(extra)[0]}: got ${r.status} ${r.body.error?.code}`);
    }
    const outside = await runRule(agentAi, 'send-reply', { ...RULE.sample, customerEmail: EMAIL });
    assert(outside.status === 400 && outside.body.error?.code === 'STATE_OUTSIDE_RULE', `a field the rule does not send, got ${outside.status} ${outside.body.error?.code}`);
    assert(seen.length === before, 'nothing reached the provider');
  });
  await test('7f. the use lock: a rule for agents refuses an app, and a rule for apps refuses an agent', async () => {
    const before = seen.length;
    const app = await runRule(appToken, 'send-reply', RULE.sample);
    assert(app.status === 403 && app.body.error?.code === 'RULE_NOT_FOR_CALLER', `app on an agent rule, got ${app.status} ${app.body.error?.code}`);
    const mk = await put('app-only', { ...RULE, title: 'App only', use: 'app' });
    assert(mk.status === 201, `put app-only ${mk.status}`);
    const agent = await runRule(agentAi, 'app-only', RULE.sample);
    assert(agent.status === 403 && agent.body.error?.code === 'RULE_NOT_FOR_CALLER', `agent on an app rule, got ${agent.status} ${agent.body.error?.code}`);
    assert(seen.length === before, 'neither reached the provider');
    const okApp = await runRule(appToken, 'app-only', RULE.sample);
    assert(okApp.status === 200 && okApp.body.data.outcome === 'act', `the app runs its own kind, got ${okApp.status} ${JSON.stringify(okApp.body.error)}`);
    const list = await json('/v1/ai/decide/rules', { headers: auth(agentAi) });
    const ids = (list.body.data.rules ?? []).map((x: any) => x.id);
    assert(ids.includes('send-reply') && !ids.includes('app-only'), `an agent is shown only what it may run, got ${ids}`);
    const missing = await runRule(agentAi, 'no-such-rule', RULE.sample);
    assert(missing.status === 404 && missing.body.error?.code === 'RULE_NOT_FOUND', `got ${missing.status}`);
  });
  await test('7g. the owner tries a rule on its sample, and a try is not counted as the rule\'s decision', async () => {
    const before = (await json('/v1/ai/decisions?rule=send-reply', { headers: auth(A.token) })).body.data.total;
    const r = await json('/v1/ai/decide/rules/send-reply/try', { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(r.status === 200 && r.body.data.outcome === 'act', `got ${r.status} ${JSON.stringify(r.body.error ?? r.body.data?.outcome)}`);
    const after = (await json('/v1/ai/decisions?rule=send-reply', { headers: auth(A.token) })).body.data.total;
    assert(after === before, `the try is not among the rule's decisions (${before} then ${after})`);
    const agentTry = await json('/v1/ai/decide/rules/send-reply/try', { method: 'POST', headers: auth(agentAi), body: '{}' });
    assert(agentTry.status === 403, `an agent may not run the owner's try, got ${agentTry.status}`);
  });

  console.log('\nPhase 8: an agent proposes a rule, and nothing exists until the owner approves');

  let proposalId = '';
  await test('8a. a proposal creates no rule and lands on the owner\'s open-items list', async () => {
    const r = await json('/v1/ai/decide/rule-proposals', {
      method: 'POST', headers: auth(agentAi),
      body: JSON.stringify({ rule: { ...RULE, id: 'refund-ok', title: 'Refund without asking', use: 'agent' }, reason: 'Small refunds wait a day for a person today.' }),
    });
    assert(r.status === 202, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    proposalId = r.body.data.proposal_id;
    const rule = await json('/v1/ai/decide/rules/refund-ok', { headers: auth(A.token) });
    assert(rule.status === 404, `no rule was created, got ${rule.status}`);
    const run = await runRule(agentAi, 'refund-ok', RULE.sample);
    assert(run.status === 404, `and it cannot be run, got ${run.status}`);
    const items = await json('/v1/open-items', { headers: auth(A.token) });
    assert((items.body.data.items ?? []).some((i: any) => i.object?.type === 'decision-rule-proposal' && i.object?.id === proposalId),
      'the owner\'s list carries the proposal');
    const bad = await json('/v1/ai/decide/rule-proposals', {
      method: 'POST', headers: auth(agentAi), body: JSON.stringify({ rule: { ...RULE, id: 'bad', bands: { act: 0.1, ask: 0.9 } }, reason: 'A rule the node would refuse.' }),
    });
    assert(bad.status === 400 && bad.body.error?.code === 'INVALID_RULE', `an invalid proposal never reaches the owner, got ${bad.status}`);
    const asApp = await json('/v1/ai/decide/rule-proposals', {
      method: 'POST', headers: auth(appToken), body: JSON.stringify({ rule: { ...RULE, id: 'from-app' }, reason: 'An app has no business proposing rules.' }),
    });
    assert(asApp.status === 403, `an app may not propose, got ${asApp.status}`);
  });
  await test('8b. the agent cannot approve its own proposal; the owner\'s press creates the rule', async () => {
    const self = await json(`/v1/ai/decide/rule-proposals/${proposalId}/approve`, { method: 'POST', headers: auth(agentAi), body: '{}' });
    assert(self.status === 403, `got ${self.status}`);
    const other = await json(`/v1/ai/decide/rule-proposals/${proposalId}/approve`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(other.status === 404, `another owner, got ${other.status}`);
    const ok = await json(`/v1/ai/decide/rule-proposals/${proposalId}/approve`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(ok.status === 201 && ok.body.data.rule.id === 'refund-ok', `got ${ok.status} ${JSON.stringify(ok.body.error)}`);
    const run = await runRule(agentAi, 'refund-ok', RULE.sample);
    assert(run.status === 200, `now it runs, got ${run.status}`);
    const items = await json('/v1/open-items', { headers: auth(A.token) });
    assert(!(items.body.data.items ?? []).some((i: any) => i.object?.id === proposalId), 'the item is closed');
  });

  console.log('\nPhase 9: the gate, per agent, off by default');

  const gateItems = async () => ((await json('/v1/open-items', { headers: auth(A.token) })).body.data.items ?? [])
    .filter((i: any) => i.object?.type === 'ai-decision');
  await test('9a. switched off, a sub-threshold answer is recorded and the agent may proceed; nothing lands on the list', async () => {
    const r = await runRule(agentAi, 'send-reply', { draft: 'UNSURE draft', question: 'q' });
    assert(r.status === 200 && r.body.data.outcome === 'ask', `0.6 is in the ask band, got ${r.body.data?.outcome}`);
    assert(r.body.data.proceed === true && r.body.data.gate?.on === false, `ungated, got ${JSON.stringify(r.body.data.gate)}`);
    const rec = (await json(`/v1/ai/decisions/${r.body.data.decision_id}`, { headers: auth(A.token) })).body.data;
    assert(rec.outcome === 'ask' && rec.record.gate === undefined, 'recorded, with no gate');
    assert((await gateItems()).length === 0, 'no task for the owner');
  });
  await test('9b. only the owner switches it; switched on, the same answer becomes a task and the agent is told not to proceed', async () => {
    const byAgent = await json('/v1/agents/deciderbot/ai-keys', { method: 'PUT', headers: auth(agentAi), body: JSON.stringify({ gate: 'on' }) });
    assert(byAgent.status === 403, `an agent may not open its own gate, got ${byAgent.status}`);
    const on = await json('/v1/agents/deciderbot/ai-keys', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ gate: 'on' }) });
    assert(on.status === 200 && on.body.data.gate === 'on', `got ${on.status} ${JSON.stringify(on.body.error ?? on.body.data)}`);
    const r = await runRule(agentAi, 'send-reply', { draft: 'UNSURE second draft', question: 'q' }, { subject: 'ticket.2' });
    assert(r.status === 200 && r.body.data.outcome === 'ask' && r.body.data.proceed === false, `got ${JSON.stringify(r.body.data)}`);
    assert(r.body.data.gate?.on === true && r.body.data.gate?.stopped === true && typeof r.body.data.gate?.task === 'string', 'the gate stopped it and names the task');
    const items = await gateItems();
    assert(items.length === 1 && items[0].object.id === r.body.data.decision_id, `one task, about this decision, got ${items.length}`);
    // AND THE OWNER IS TOLD. The item alone is silent: without this the person learns that an agent
    // is standing still only when they next happen to open the home.
    const notes = await json('/v1/notifications', { headers: auth(A.token) });
    const said = (notes.body.data?.notifications ?? notes.body.data?.items ?? [])
      .filter((n: any) => n.type === 'decision_gate_stopped');
    assert(said.length === 1, `one notice about the stop, got ${said.length}: ${JSON.stringify(notes.body.data)?.slice(0, 200)}`);
    assert(String(said[0].title).includes('deciderbot'), `it names the agent, got ${said[0].title}`);
    const low = await runRule(agentAi, 'send-reply', { draft: 'HOPELESS draft', question: 'q' });
    assert(low.body.data.outcome === 'stop' && low.body.data.proceed === false, `under its floor is stop, got ${low.body.data?.outcome}`);
    const fine = await runRule(agentAi, 'send-reply', { draft: 'A good draft', question: 'q' });
    assert(fine.body.data.outcome === 'act' && fine.body.data.proceed === true && fine.body.data.gate?.stopped === false, 'an answer in the act band passes the gate');
  });
  await test('9c. the quality numbers count decisions, gate stops and overrides, per rule and per agent', async () => {
    await json(`/v1/ai/decisions/${ruleDecision}/review`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ outcome: 'overridden' }) });
    const s = await json('/v1/ai/decisions/stats?group_by=rule&rule=send-reply', { headers: auth(A.token) });
    assert(s.status === 200, `got ${s.status} ${JSON.stringify(s.body.error)}`);
    const g = s.body.data.groups[0];
    assert(g.key === 'send-reply' && g.decisions === 5, `five decisions by the rule, got ${JSON.stringify(g)}`);
    assert(g.gateStops === 2 && g.overridden === 1 && g.outcomes.ask === 2 && g.outcomes.stop === 1, `counts, got ${JSON.stringify(g)}`);
    const agentGaii = `deciderbot#${A.gaii}`;
    const pa = await json(`/v1/ai/decisions/stats?group_by=principal&principal=${encodeURIComponent(agentGaii)}`, { headers: auth(A.token) });
    assert(pa.body.data.groups[0]?.gateStops === 2, `the agent's own numbers, got ${JSON.stringify(pa.body.data.groups)}`);
    const theirs = await json('/v1/ai/decisions/stats?group_by=rule', { headers: auth(B.token) });
    assert(theirs.body.data.groups.length === 0, 'another owner counts nothing of this');
  });
  // The gate's whole point is that a PERSON answers. Until 2026-09-20 they could only take the row
  // off, which recorded nothing, so "overridden" could never rise above zero from the web.
  await test('9d. a person\'s review answers the gate\'s item, and the row goes by itself', async () => {
    const stopped = (await gateItems())[0];
    assert(stopped, 'the gate left an item to answer');
    const r = await json(`/v1/ai/decisions/${stopped.object.id}/review`, {
      method: 'POST', headers: auth(A.token), body: JSON.stringify({ outcome: 'overridden', note: 'I sent it myself' }),
    });
    assert(r.status === 200 && r.body.data.record.review?.outcome === 'overridden', `the review is on the record, got ${r.status}`);
    const left = (await gateItems()).filter((i: any) => i.object.id === stopped.object.id);
    assert(left.length === 0, `the answered row is off the list, ${left.length} left`);
  });
  // A pick-one and a scale carry `confidence`, and the provider's contract makes it OPTIONAL. Read as
  // zero, a rule thresholding only those answered `stop` whatever the model said.
  await test('9e. a rule whose answers carry no certainty asks a person instead of stopping', async () => {
    const scaleRule = {
      title: 'How urgent is this message', decides: 'whether it goes to the urgent queue',
      sends: ['text'], questions: { tone: { type: 'score', instructions: 'How urgent is the message?', criteria: ['Not', 'Somewhat', 'Very'] } },
      thresholds: { tone: 1 }, bands: { act: 0.85, ask: 0.5 }, use: 'agent', gate: false,
      sample: { text: 'NOCONF please look at this' },
    };
    assert((await put('urgency', scaleRule)).status === 201, 'the rule is written');
    const r = await runRule(agentAi, 'urgency', { text: 'NOCONF please look at this' }, { subject: 'ticket.noconf' });
    assert(r.status === 200, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.outcome === 'ask', `no certainty is a person's call, got ${r.body.data.outcome}`);
    assert(r.body.data.result === null, `and no number is invented, got ${JSON.stringify(r.body.data.result)}`);
    assert(r.body.data.passed?.tone === true, 'the floor it could measure still passed');
  });
  // The gate asks a PERSON. The agent it stopped could review its own decision, on either door, and
  // the owner's item then closed as answered by a person.
  await test('9f. the agent the gate stopped cannot review its own decision; another agent of the owner and the owner in person can, and the review names who', async () => {
    const stopped = async (draft: string): Promise<{ decision: string; item: string }> => {
      const r = await runRule(agentAi, 'send-reply', { draft, question: 'q' });
      assert(r.status === 200 && r.body.data.gate?.stopped === true, `the gate stopped it: ${JSON.stringify(r.body.data?.gate ?? r.body.error)}`);
      const item = (await gateItems()).find((i: any) => i.object.id === r.body.data.decision_id);
      assert(!!item?.id, 'the stop put an item on the owner\'s list');
      return { decision: r.body.data.decision_id as string, item: item.id as string };
    };
    const mine = await stopped('UNSURE draft the agent may not wave through');
    const theirs = await stopped('UNSURE draft the owner answers');
    const review = (token: string, id: string, outcome: string) => json(`/v1/ai/decisions/${id}/review`, {
      method: 'POST', headers: auth(token), body: JSON.stringify({ outcome }),
    });

    const self = await review(agentAi, mine.decision, 'confirmed');
    assert(self.status === 403 && self.body.error?.code === 'OWN_DECISION', `REST: ${self.status} ${JSON.stringify(self.body.error ?? self.body.data?.record?.review)}`);
    const viaTool = await mcpCall(agentAi, 'aimeat_decision_review', { decision_id: mine.decision, outcome: 'confirmed' });
    assert(viaTool.result?.isError === true && String(viaTool.result?.content?.[0]?.text).startsWith('OWN_DECISION'),
      `MCP: ${JSON.stringify(viaTool.result ?? viaTool.error).slice(0, 200)}`);
    const untouched = (await json(`/v1/ai/decisions/${mine.decision}`, { headers: auth(A.token) })).body.data;
    assert(untouched.record.review === undefined, `a review was recorded: ${JSON.stringify(untouched.record.review)}`);
    assert((await gateItems()).some((i: any) => i.id === mine.item), 'the owner\'s item is still waiting');

    // The owner's chat is an agent too: another agent of the owner holding ai:use answers it.
    const reviewer = await connectAgent(A, 'reviewerbot', ['ai:use']);
    const byOther = await review(reviewer, mine.decision, 'confirmed');
    assert(byOther.status === 200 && byOther.body.data.record.review?.by === `reviewerbot#${A.gaii}`,
      `another agent: ${byOther.status} ${JSON.stringify(byOther.body.error ?? byOther.body.data?.record?.review)}`);
    const byOwner = await review(A.token, theirs.decision, 'overridden');
    assert(byOwner.status === 200 && byOwner.body.data.record.review?.by === A.gaii,
      `the owner in person: ${byOwner.status} ${JSON.stringify(byOwner.body.error ?? byOwner.body.data?.record?.review)}`);
    assert(!(await gateItems()).some((i: any) => i.id === mine.item || i.id === theirs.item), 'both items are answered');

    // The list says who closed each: an agent's review is the AI acting for the person.
    const list = (await json('/v1/memory/open-items.list', { headers: auth(A.token) })).body.data?.value;
    const closedBy = (id: string) => (list?.closed ?? []).find((c: any) => c.id === id)?.closedBy;
    assert(closedBy(mine.item) === 'ai' && closedBy(theirs.item) === 'person',
      `closed by ${closedBy(mine.item)} and ${closedBy(theirs.item)}`);
  });

  console.log('\nPhase 10: a key per agent');

  const AGENT_KEY = 'ts-agent-key-e2e-0003';
  await test('10a. the agent\'s own key pays, the record says so, and no door returns it', async () => {
    const set = await json('/v1/agents/deciderbot/ai-keys', {
      method: 'PUT', headers: auth(A.token), body: JSON.stringify({ decide: { api_key: AGENT_KEY, key_env: 'TYPESAFE_API_KEY' } }),
    });
    assert(set.status === 200 && set.body.data.decide.has_key === true && set.body.data.decide.key_env === 'TYPESAFE_API_KEY', `got ${set.status} ${JSON.stringify(set.body.error ?? set.body.data)}`);
    assert(!JSON.stringify(set.body).includes(AGENT_KEY), 'the key is not echoed');
    const r = await runRule(agentAi, 'send-reply', { draft: 'Paid by the agent', question: 'q' });
    assert(r.status === 200 && r.body.data.key_source === 'agent', `got ${r.status} ${r.body.data?.key_source}`);
    assert(seen[seen.length - 1].auth === `Bearer ${AGENT_KEY}`, 'the agent\'s key was sent to the provider');
    const rec = (await json(`/v1/ai/decisions/${r.body.data.decision_id}`, { headers: auth(A.token) })).body.data;
    assert(rec.keyScope === 'agent' && rec.record.keyScope === 'agent', `key_scope on the record, got ${rec.keyScope}`);
    const ownerCall = await runRule(A.token, 'send-reply', { draft: 'Asked by the owner', question: 'q' });
    assert(ownerCall.body.data.key_source === 'node', `the owner's own call does not use an agent's key, got ${ownerCall.body.data?.key_source}`);
    const otherAgent = await json('/v1/ai/decide', { method: 'POST', headers: auth(agentNoAi), body: JSON.stringify({ state: 'x', questions: { q: QUESTIONS.urgent } }) });
    assert(otherAgent.status === 403, 'another agent still needs ai:use');
  });
  await test('10b. the key is unreadable through every door: its own view, the memory doors, search and export', async () => {
    const recKey = 'decide.apikey.agent.deciderbot';
    const doors = [
      await json('/v1/agents/deciderbot/ai-keys', { headers: auth(A.token) }),
      await json('/v1/agents/deciderbot/ai-keys', { headers: auth(agentAi) }),
      await json(`/v1/memory/${recKey}`, { headers: auth(A.token) }),
      await json(`/v1/memory?prefix=decide.apikey`, { headers: auth(A.token) }),
      await json(`/v1/memory/search?q=${encodeURIComponent('decide.apikey')}`, { headers: auth(A.token) }),
      await json('/v1/memory/export', { headers: auth(A.token) }),
      await json('/v1/ai/decide/settings', { headers: auth(agentAi) }),
    ];
    for (const [i, d] of doors.entries()) {
      const raw = JSON.stringify(d.body);
      assert(!raw.includes(AGENT_KEY), `door ${i} returned the key`);
      assert(!/"encrypted"\s*:/.test(raw), `door ${i} returned the ciphertext`);
    }
    assert(doors[1].status === 200 && doors[1].body.data.decide.key_env === 'TYPESAFE_API_KEY', 'the agent is told the NAME of the variable, never the key');
    const write = await json(`/v1/memory/${recKey}`, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ value: { encrypted: 'x' }, version: 1 }) });
    assert(write.status === 403 && write.body.error?.code === 'SECRET_RECORD', `the generic memory door refuses to write it, got ${write.status}`);
    const sibling = await json('/v1/agents/deciderbot/ai-keys', { headers: auth(agentNoAi) });
    assert(sibling.status === 403, `a sibling agent may not read another agent's settings, got ${sibling.status}`);
    const stranger = await json('/v1/agents/deciderbot/ai-keys', { headers: auth(B.token) });
    assert(stranger.status === 404, `another owner, got ${stranger.status}`);
  });
  await test('10c. a key name that is a key is refused, and the owner tests the agent\'s key', async () => {
    const bad = await json('/v1/agents/deciderbot/ai-keys', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ decide: { key_env: 'ts-live-abcdef123456' } }) });
    assert(bad.status === 400, `got ${bad.status}`);
    const before = seen.length;
    const t = await json('/v1/agents/deciderbot/ai-keys/decide/test', { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(t.status === 200 && t.body.data.ok === true && t.body.data.key_source === 'agent', `got ${t.status} ${JSON.stringify(t.body.data ?? t.body.error)}`);
    assert(seen.length === before + 1 && seen[seen.length - 1].auth === `Bearer ${AGENT_KEY}`, 'one call, on the agent\'s key');
  });
  await test('10d. the per-agent daily cap refuses the agent and nobody else, before anything is sent', async () => {
    const cap = await json('/v1/agents/deciderbot/ai-keys', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ daily_usd: 0 }) });
    assert(cap.status === 200 && cap.body.data.daily_usd === 0, `got ${cap.status}`);
    const before = seen.length;
    const r = await runRule(agentAi, 'send-reply', { draft: 'Over the cap', question: 'q' });
    assert(r.status === 402 && r.body.error?.code === 'AGENT_QUOTA_EXHAUSTED', `got ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(seen.length === before, 'the stub was not called');
    const owner = await runRule(A.token, 'send-reply', { draft: 'The owner is not capped by it', question: 'q' });
    assert(owner.status === 200, `got ${owner.status}`);
    await json('/v1/agents/deciderbot/ai-keys', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ daily_usd: null }) });
  });
  await test('10e. forgetting the agent\'s key moves the next call down the order, to the node\'s key', async () => {
    const del = await json('/v1/agents/deciderbot/ai-keys/decide', { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200 && del.body.data.decide.has_key === false, `got ${del.status}`);
    const r = await runRule(agentAi, 'send-reply', { draft: 'Back on the node key', question: 'q' });
    assert(r.status === 200 && r.body.data.key_source === 'node', `falls back to the node's key, got ${r.body.data?.key_source}`);
  });

  console.log('\nPhase 11: decision providers');
  // The owner's own local provider is the same stub on the same address: what arrives there says
  // whether a key went with it. It carries three options, so four is over its limit.
  const LOCAL = {
    title: 'My local model', kind: 'local', url: stub.url, model: 'tiny-local-1', auth: { type: 'none' },
    limits: { context_tokens: 4000, max_choice_options: 3 },
  };
  const HOSTED_KEY = 'owner-provider-key-e2e-0004';
  const putProvider = (id: string, body: unknown, token = A.token) =>
    json(`/v1/ai/decide/providers/${id}`, { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });
  const ask = (token: string, extra: Record<string, unknown>) =>
    json('/v1/ai/decide', { method: 'POST', headers: auth(token), body: JSON.stringify({ state: 'Please send the March invoice.', questions: { urgent: QUESTIONS.urgent }, cache: false, ...extra }) });
  const FOUR = { type: 'choice', instructions: 'Which team?', criteria: { billing: null, support: null, sales: null, other: null } };

  await test('11a. the owner writes a provider of their own, reads it back, and its key is never shown', async () => {
    const local = await putProvider('mine-local', LOCAL);
    assert(local.status === 200 && local.body.data.provider.kind === 'local' && local.body.data.provider.leaves === false,
      `got ${local.status} ${JSON.stringify(local.body.error ?? local.body.data?.provider)}`);
    const hosted = await putProvider('mine-hosted', {
      title: 'My hosted model', kind: 'hosted', url: 'https://decide.example.com/v1/systemone', model: 'm-1',
      auth: { type: 'key' }, api_key: HOSTED_KEY,
    });
    assert(hosted.status === 200 && hosted.body.data.provider.auth.has_key === true, `got ${hosted.status} ${JSON.stringify(hosted.body.error)}`);
    const list = await json('/v1/ai/decide/providers', { headers: auth(A.token) });
    const ids = (list.body.data?.providers ?? []).map((p: any) => p.id);
    assert(list.status === 200 && ids.includes('typesafe') && ids.includes('mine-local') && ids.includes('mine-hosted'), `got ${ids}`);
    assert(list.body.data.default === 'typesafe', `an owner who chose nothing has the node's, got ${list.body.data.default}`);
    const mem = await json('/v1/memory/decide.apikey.provider.mine-hosted', { headers: auth(A.token) });
    for (const [i, raw] of [JSON.stringify(hosted.body), JSON.stringify(list.body), JSON.stringify(mem.body)].entries()) {
      assert(!raw.includes(HOSTED_KEY), `door ${i} returned the key`);
    }
    const taken = await putProvider('typesafe', LOCAL);
    assert(taken.status === 409 && taken.body.error?.code === 'PROVIDER_ID_TAKEN', `a node provider's id is refused, got ${taken.status}`);
    const other = await json('/v1/ai/decide/providers', { headers: auth(B.token) });
    assert(!(other.body.data?.providers ?? []).some((p: any) => p.id === 'mine-local'), 'another owner does not see it');
  });

  // fb2dacf3f593: the taken-id guard read the path id as sent and the record stored it trimmed, so
  // " typesafe" passed the guard and became an owner provider under the node's own id, which the
  // delete door (reading the id as sent) could never find again.
  await test('11a2. a provider id is read once, trimmed, by the guard, the record and delete alike', async () => {
    const padded = await putProvider('%20typesafe', LOCAL);
    assert(padded.status === 409 && padded.body.error?.code === 'PROVIDER_ID_TAKEN', `a node id with a space before it is the node's id, got ${padded.status} ${padded.body.error?.code}`);
    const mine = await putProvider('%20mine-padded', LOCAL);
    assert(mine.status === 200 && mine.body.data.provider.id === 'mine-padded', `got ${mine.status} ${JSON.stringify(mine.body.error)}`);
    const del = await json('/v1/ai/decide/providers/mine-padded', { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200, `delete finds it under the id it answers to, got ${del.status}`);
    const list = await json('/v1/ai/decide/providers', { headers: auth(A.token) });
    const rows = (list.body.data?.providers ?? []).filter((p: any) => p.id === 'typesafe' || p.id === 'mine-padded');
    assert(rows.length === 1 && rows[0].source === 'node', `one typesafe, the node's, and no mine-padded, got ${JSON.stringify(rows.map((p: any) => `${p.id}/${p.source}`))}`);
  });

  await test('11b. an agent or an app cannot write one, by the provider door or the memory door', async () => {
    const asAgent = await putProvider('agent-made', LOCAL, agentAi);
    assert(asAgent.status === 403, `an agent may not write a provider, got ${asAgent.status}`);
    const asApp = await putProvider('app-made', LOCAL, appToken);
    assert(asApp.status === 403, `an app may not write a provider, got ${asApp.status}`);
    const record = { spec: 'aimeat.decision-provider/v1', id: 'app-made', ...LOCAL };
    const byMemory = await json('/v1/memory/decide.providers.app-made', { method: 'PUT', headers: auth(appToken), body: JSON.stringify({ value: record }) });
    // Refused either for want of memory:write or, with it, by the reserved `decide.` prefix.
    assert(byMemory.status === 403 && ['RESERVED_KEY', 'SCOPE_DENIED'].includes(byMemory.body.error?.code), `the memory door refuses it, got ${byMemory.status} ${byMemory.body.error?.code}`);
    await json('/v1/memory/decide.providers.agent-made', { method: 'PUT', headers: auth(agentAi), body: JSON.stringify({ value: record }) });
    const list = await json('/v1/ai/decide/providers', { headers: auth(A.token) });
    const ids = (list.body.data?.providers ?? []).map((p: any) => p.id);
    assert(!ids.includes('agent-made') && !ids.includes('app-made'), `nothing an agent or app wrote became a provider, got ${ids}`);
  });

  let localDecision = '';
  await test('11c. a local provider needs no key: nothing is sent as one, it costs nothing, and the ledger does not move', async () => {
    const usage = async () => (await json('/v1/ai/usage', { headers: auth(A.token) })).body.data?.total_calls ?? 0;
    const callsBefore = await usage();
    const before = seen.length;
    const r = await ask(A.token, { provider: 'mine-local' });
    assert(r.status === 200, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.key_source === 'none' && r.body.data.usage.cost_usd === 0, `got ${r.body.data.key_source} ${r.body.data.usage?.cost_usd}`);
    assert(r.body.data.provider?.id === 'mine-local' && r.body.data.provider.kind === 'local' && r.body.data.provider.chosen_by === 'call',
      `got ${JSON.stringify(r.body.data.provider)}`);
    assert(seen.length === before + 1 && seen[seen.length - 1].auth === '', `one call and no key sent, got "${seen[seen.length - 1]?.auth}"`);
    assert(seen[seen.length - 1].body.model === 'tiny-local-1', 'the provider\'s own model name was sent');
    assert(await usage() === callsBefore, 'a local decision is not a metered call');
    localDecision = r.body.data.decision_id;
  });

  await test('11d. the record carries the provider, and the list filters by it', async () => {
    const one = await json(`/v1/ai/decisions/${localDecision}`, { headers: auth(A.token) });
    assert(one.body.data?.provider === 'mine-local' && one.body.data.providerKind === 'local' && one.body.data.record.provider === 'mine-local',
      `got ${one.body.data?.provider} ${one.body.data?.providerKind}`);
    const def = await ask(A.token, {});
    const hosted = await json(`/v1/ai/decisions/${def.body.data.decision_id}`, { headers: auth(A.token) });
    assert(hosted.body.data?.provider === 'typesafe' && hosted.body.data.providerKind === 'hosted' && def.body.data.provider.chosen_by === 'node',
      `a call that names nothing is the node's provider, as before: ${hosted.body.data?.provider} ${def.body.data.provider?.chosen_by}`);
    const filtered = await json('/v1/ai/decisions?provider=mine-local', { headers: auth(A.token) });
    assert(filtered.body.data.total === 1 && filtered.body.data.decisions[0].id === localDecision, `got ${filtered.body.data.total}`);
  });

  await test('11e. what a provider cannot carry is refused by name before anything is sent, at the call and at the rule', async () => {
    const before = seen.length;
    const r = await ask(A.token, { provider: 'mine-local', questions: { team: FOUR } });
    const msg = String(r.body.error?.message ?? '');
    assert(r.status === 400 && r.body.error?.code === 'PROVIDER_CANNOT_CARRY', `got ${r.status} ${r.body.error?.code}`);
    assert(msg.includes('"My local model" takes 3 options') && msg.includes('has 4'), `named as the page names it, in its own numbers, got: ${msg}`);
    const v = r.body.error?.details?.violations?.[0];
    assert(v?.what === 'options' && v.limit === 3 && v.count === 4 && v.provider === 'mine-local' && v.providerTitle === 'My local model',
      `the fields a page writes it from in its own language, got: ${JSON.stringify(v)}`);
    assert(seen.length === before, 'the stub was not called');
    const onNode = await ask(A.token, { questions: { team: FOUR } });
    assert(onNode.status === 200, `the node's provider carries four, got ${onNode.status}`);
    const ruleBody = { ...RULE, sends: [], questions: { team: FOUR }, thresholds: { team: 0.5 }, provider: 'mine-local' };
    const refused = await put('team-local', ruleBody);
    assert(refused.status === 400 && refused.body.error?.code === 'PROVIDER_CANNOT_CARRY', `the rule is refused at write time, got ${refused.status} ${refused.body.error?.code}`);
    const fits = await put('team-local', { ...ruleBody, questions: { team: { ...FOUR, criteria: { billing: null, support: null, other: null } } } });
    assert(fits.status === 201, `three options fit, got ${fits.status} ${JSON.stringify(fits.body.error)}`);
    const ran = await runRule(agentAi, 'team-local', 'Where is my invoice?');
    assert(ran.status === 200 && ran.body.data.provider.id === 'mine-local' && ran.body.data.provider.chosen_by === 'rule', `got ${JSON.stringify(ran.body.data?.provider ?? ran.body.error)}`);
    const override = await runRule(agentAi, 'team-local', 'Where is my invoice?', { provider: 'typesafe' });
    assert(override.status === 400 && override.body.error?.code === 'RULE_FIXES_QUESTIONS', `a rule's provider is not overridden by the call, got ${override.status}`);
  });

  await test('11f. the agent\'s provider, then the owner\'s default, then the node\'s', async () => {
    const setAs = (token: string, body: unknown) => json('/v1/ai/decide/settings', { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });
    const byAgent = await setAs(agentAi, { provider: 'mine-local' });
    assert(byAgent.status === 403, `an agent does not choose, got ${byAgent.status}`);
    const unknown = await setAs(A.token, { provider: 'no-such' });
    assert(unknown.status === 400 && unknown.body.error?.code === 'UNKNOWN_PROVIDER', `got ${unknown.status}`);
    await setAs(A.token, { provider: 'mine-local', agent_providers: { deciderbot: 'typesafe' } });
    const owner = await ask(A.token, {});
    assert(owner.body.data?.provider?.id === 'mine-local' && owner.body.data.provider.chosen_by === 'owner', `got ${JSON.stringify(owner.body.data?.provider)}`);
    const agent = await ask(agentAi, {});
    assert(agent.body.data?.provider?.id === 'typesafe' && agent.body.data.provider.chosen_by === 'agent', `got ${JSON.stringify(agent.body.data?.provider)}`);
    const view = await json('/v1/ai/decide/settings', { headers: auth(agentAi) });
    assert(view.body.data?.providers?.this_agent === 'typesafe', `the agent reads its own, got ${view.body.data?.providers?.this_agent}`);
    await setAs(A.token, { provider: null, agent_providers: { deciderbot: null } });
    const back = await ask(A.token, {});
    assert(back.body.data?.provider?.chosen_by === 'node', `cleared, the node's again, got ${back.body.data?.provider?.chosen_by}`);
  });

  await test('11g. the quality numbers group by provider', async () => {
    const r = await json('/v1/ai/decisions/stats?group_by=provider', { headers: auth(A.token) });
    assert(r.status === 200, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    const by = Object.fromEntries((r.body.data.groups as any[]).map(g => [g.key, g]));
    assert(by['mine-local']?.decisions >= 3 && by['mine-local'].costUsd === 0, `local: ${JSON.stringify(by['mine-local'])}`);
    assert(by.typesafe?.decisions >= 1 && by.typesafe.costUsd > 0, `typesafe: ${JSON.stringify(by.typesafe)}`);
  });

  console.log('\nPhase 13: a run reads and shows only what its caller may read (secaudit 2026-10, v83, v84)');
  // An agent without memory:read-as-owner gets 404 for the owner's private record on the memory
  // route. A decision run read the same record by keys or prefix, and the run store showed that agent
  // every run the owner, an app or a sibling agent started. Both now answer it as the memory route
  // does, and name the permission the owner can tick. The owner in person, an app grant and an agent
  // holding memory:read-as-owner see and run everything, as before.
  const SECRET = 'vis13.secret.note';
  const SHARED = 'vis13.shared.note';
  const SECRET_TEXT = 'sell-the-boat';
  const scoped = await connectAgent(A, 'scopedbot', ['ai:use', 'memory:read']);
  const trusted = await connectAgent(A, 'trustedbot', ['ai:use', 'memory:read', 'memory:read-as-owner']);
  const putRecord = (key: string, value: unknown, visibility: string) =>
    json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key, value, visibility }) });
  const startRun = (token: string, body: Record<string, unknown>) =>
    json('/v1/ai/decide/runs', { method: 'POST', headers: auth(token), body: JSON.stringify({ questions: { q: QUESTIONS.urgent }, ...body }) });
  // A run reads as `interrupted` for the moment between leaving the process's active set and its
  // final save (runs.ts work()), which Postgres makes long enough to see: wait for a final state.
  const FINAL = new Set(['done', 'stopped']);
  const settled = async (token: string, id: string): Promise<any> => {
    let run: any;
    for (let i = 0; i < 60; i++) {
      const r = await json(`/v1/ai/decide/runs/${id}`, { headers: auth(token) });
      run = r.body.data;
      if (r.status !== 200 || FINAL.has(run?.state)) return run;
      await sleep(250);
    }
    return run;
  };
  const toolText = (r: any) => String(r.result?.content?.[0]?.text ?? r.error?.message ?? '');
  const toolData = (r: any) => { try { return JSON.parse(toolText(r)); } catch { return null; } };
  const mcpSettled = async (token: string, id: string): Promise<any> => {
    let run: any;
    for (let i = 0; i < 60; i++) {
      run = toolData(await mcpCall(token, 'aimeat_decide_run', { action: 'get', run_id: id }));
      if (!run || FINAL.has(run.state)) return run;
      await sleep(250);
    }
    return run;
  };
  const w1 = await putRecord(SECRET, { plan: SECRET_TEXT, topic: 'boat' }, 'private');
  const w2 = await putRecord(SHARED, { plan: 'buy-a-car', topic: 'car' }, 'owner');
  assert(w1.status === 201 && w2.status === 201, `records written: ${w1.status} ${w2.status} ${JSON.stringify(w1.body.error ?? w2.body.error)}`);

  await test('13a. control: the memory route hides the private record from the agent without memory:read-as-owner, and shows it to the one with it', async () => {
    const hidden = await json(`/v1/memory/${SECRET}?owner_scope=true`, { headers: auth(scoped) });
    assert(hidden.status === 403 && hidden.body?.error?.code === 'READ_AS_OWNER_REQUIRED' && !JSON.stringify(hidden.body).includes(SECRET_TEXT), `scoped agent, got ${hidden.status}`);
    const shown = await json(`/v1/memory/${SECRET}?owner_scope=true`, { headers: auth(trusted) });
    assert(shown.status === 200 && shown.body.data?.value?.plan === SECRET_TEXT, `agent with memory:read-as-owner, got ${shown.status}`);
  });

  let scopedRun = '';
  await test('13b. v83 REST keys: the private record is NOT_FOUND with the permission note, nothing of it reaches the model, and the owner-visible record is decided', async () => {
    const before = seen.length;
    const r = await startRun(scoped, { keys: [SECRET, SHARED], fields: ['plan'] });
    assert(r.status === 202, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    scopedRun = r.body.data.id;
    const run = await settled(scoped, scopedRun);
    const hidden = run?.results?.[SECRET];
    assert(hidden?.error?.code === 'NOT_FOUND' && String(hidden.error.message).includes('memory:read-as-owner'),
      `private record: ${JSON.stringify(hidden)}`);
    assert(hidden.values === undefined && hidden.decision_id === undefined, 'no answer about the private record');
    assert(typeof run.results?.[SHARED]?.decision_id === 'string', `owner-visible record: ${JSON.stringify(run?.results?.[SHARED])}`);
    assert(!JSON.stringify(seen.slice(before)).includes(SECRET_TEXT), 'the private value reached the decision model');
  });

  await test('13c. v83 REST prefix: the private key is not among the items, and a prefix that covers only it says what to ask for', async () => {
    const r = await startRun(scoped, { prefix: 'vis13.' });
    assert(r.status === 202, `got ${r.status} ${JSON.stringify(r.body.error)}`);
    const run = await settled(scoped, r.body.data.id);
    const subjects = (run?.items ?? []).map((i: any) => i.subject);
    assert(!subjects.includes(SECRET), `the private key is listed: ${subjects}`);
    assert(subjects.includes(SHARED), `the owner-visible key is listed: ${subjects}`);
    const only = await startRun(scoped, { prefix: 'vis13.secret' });
    assert(only.status === 400 && only.body.error?.code === 'INVALID_BODY' && String(only.body.error?.message).includes('memory:read-as-owner'),
      `got ${only.status} ${JSON.stringify(only.body.error ?? only.body.data?.id)}`);
  });

  await test('13d. v83 MCP keys: the same refusal, and an absent key answers exactly as the hidden one', async () => {
    const before = seen.length;
    const started = toolData(await mcpCall(scoped, 'aimeat_decide_run', {
      action: 'start', keys: [SECRET, 'vis13.absent.note'], fields: ['plan'], questions: { q: QUESTIONS.urgent },
    }));
    assert(typeof started?.id === 'string', `started: ${JSON.stringify(started)}`);
    const run = await mcpSettled(scoped, started.id);
    const hidden = run?.results?.[SECRET];
    const absent = run?.results?.['vis13.absent.note'];
    assert(hidden?.error?.code === 'NOT_FOUND' && String(hidden.error.message).includes('memory:read-as-owner'), `private record: ${JSON.stringify(hidden)}`);
    assert(sameJson(absent?.error, hidden?.error), `absent ${JSON.stringify(absent)} vs hidden ${JSON.stringify(hidden)}`);
    assert(!JSON.stringify(seen.slice(before)).includes(SECRET_TEXT), 'the private value reached the decision model');
  });

  await test('13e. v83 kept: the owner in person, an app grant and an agent with memory:read-as-owner (REST and MCP) decide the private record; the scoped agent runs what it sends', async () => {
    for (const [who, token] of [['owner', A.token], ['app', appToken], ['trusted', trusted]] as const) {
      const r = await startRun(token, { keys: [SECRET], fields: ['plan'] });
      assert(r.status === 202, `${who}: got ${r.status} ${JSON.stringify(r.body.error)}`);
      const run = await settled(token, r.body.data.id);
      assert(typeof run?.results?.[SECRET]?.decision_id === 'string', `${who}: ${JSON.stringify(run?.results?.[SECRET])}`);
    }
    const viaTool = toolData(await mcpCall(trusted, 'aimeat_decide_run', { action: 'start', keys: [SECRET], questions: { q: QUESTIONS.urgent } }));
    const toolRun = await mcpSettled(trusted, viaTool?.id);
    assert(typeof toolRun?.results?.[SECRET]?.decision_id === 'string', `trusted over MCP: ${JSON.stringify(toolRun?.results)}`);
    const sent = await startRun(scoped, { items: [{ subject: 'vis13.sent', state: 'Pay the invoice today.' }] });
    assert(sent.status === 202, `items run: ${sent.status}`);
    const sentRun = await settled(scoped, sent.body.data.id);
    assert(typeof sentRun?.results?.['vis13.sent']?.decision_id === 'string', `items run: ${JSON.stringify(sentRun?.results)}`);
  });

  let ownerRun = '';
  await test('13f. v84: the agent without memory:read-as-owner neither lists, reads, resumes nor stops a run the owner started', async () => {
    const r = await startRun(A.token, { items: [{ subject: 'vis13.lead', state: { note: 'v84 private text' } }] });
    assert(r.status === 202, `owner start: ${r.status}`);
    ownerRun = r.body.data.id;
    await settled(A.token, ownerRun);
    const list = await json('/v1/ai/decide/runs', { headers: auth(scoped) });
    const ids = (list.body.data?.runs ?? []).map((x: any) => x.id);
    assert(list.status === 200 && !ids.includes(ownerRun), `the list shows the owner's run: ${ids}`);
    assert(list.body.data.omitted >= 1 && String(list.body.data.note).includes('memory:read-as-owner'), `the list says runs were left out: ${JSON.stringify(list.body.data.omitted)}`);
    const get = await json(`/v1/ai/decide/runs/${ownerRun}`, { headers: auth(scoped) });
    assert(get.status === 404 && String(get.body.error?.message).includes('memory:read-as-owner'), `get: ${get.status} ${JSON.stringify(get.body.data?.items ?? get.body.error)}`);
    const resume = await json(`/v1/ai/decide/runs/${ownerRun}/resume`, { method: 'POST', headers: auth(scoped), body: '{}' });
    const stop = await json(`/v1/ai/decide/runs/${ownerRun}/stop`, { method: 'POST', headers: auth(scoped), body: '{}' });
    assert(resume.status === 404 && stop.status === 404, `resume ${resume.status}, stop ${stop.status}`);
    const toolGet = await mcpCall(scoped, 'aimeat_decide_run', { action: 'get', run_id: ownerRun });
    assert(toolGet.result?.isError === true && toolText(toolGet).includes('No such run.') && !toolText(toolGet).includes('v84 private text'),
      `MCP get: ${toolText(toolGet).slice(0, 200)}`);
    const toolList = toolData(await mcpCall(scoped, 'aimeat_decide_run', { action: 'list' }));
    assert(!(toolList?.runs ?? []).some((x: any) => x.id === ownerRun), 'the MCP list shows the owner\'s run');
    for (const action of ['resume', 'stop']) {
      const t = await mcpCall(scoped, 'aimeat_decide_run', { action, run_id: ownerRun });
      assert(t.result?.isError === true && toolText(t).includes('No such run.'), `MCP ${action}: ${toolText(t).slice(0, 200)}`);
    }
  });

  await test('13g. v84 kept: the owner, an app grant and an agent with memory:read-as-owner see every run; the scoped agent follows, stops and resumes its own', async () => {
    const owners = await json('/v1/ai/decide/runs', { headers: auth(A.token) });
    const ownerIds = (owners.body.data?.runs ?? []).map((x: any) => x.id);
    assert(ownerIds.includes(ownerRun) && ownerIds.includes(scopedRun), 'the owner lists every run');
    assert(owners.body.data.omitted === undefined, 'nothing is left out for the owner');
    for (const [who, token] of [['owner', A.token], ['app', appToken], ['trusted', trusted]] as const) {
      const g = await json(`/v1/ai/decide/runs/${ownerRun}`, { headers: auth(token) });
      assert(g.status === 200 && g.body.data?.items?.[0]?.state?.note === 'v84 private text', `${who}: ${g.status}`);
    }
    const toolGet = toolData(await mcpCall(trusted, 'aimeat_decide_run', { action: 'get', run_id: ownerRun }));
    assert(toolGet?.id === ownerRun, `trusted over MCP: ${JSON.stringify(toolGet)?.slice(0, 200)}`);
    const mine = await json('/v1/ai/decide/runs', { headers: auth(scoped) });
    assert((mine.body.data?.runs ?? []).some((x: any) => x.id === scopedRun), 'the scoped agent lists its own run');
    const own = await json(`/v1/ai/decide/runs/${scopedRun}`, { headers: auth(scoped) });
    assert(own.status === 200 && own.body.data.id === scopedRun, `its own run: ${own.status}`);
    const stop = await json(`/v1/ai/decide/runs/${scopedRun}/stop`, { method: 'POST', headers: auth(scoped), body: '{}' });
    const resume = await json(`/v1/ai/decide/runs/${scopedRun}/resume`, { method: 'POST', headers: auth(scoped), body: '{}' });
    assert(stop.status === 200 && resume.status === 202, `stop ${stop.status}, resume ${resume.status} ${JSON.stringify(resume.body.error)}`);
    for (const action of ['get', 'stop', 'resume']) {
      const t = await mcpCall(scoped, 'aimeat_decide_run', { action, run_id: scopedRun });
      assert(t.result?.isError !== true && toolData(t)?.id === scopedRun, `MCP ${action} of its own run: ${toolText(t).slice(0, 200)}`);
    }
  });

  // secaudit2026oct22: a run started by an agent reads the owner's records as that agent, so the
  // clearance the owner gave it applies as it does on an AI job's input_keys. The run read them with
  // the node's own reader, which no clearance limits.
  await test('13i. REFUSED (F-a2e515a103): an app with ai:use alone starts no run over stored records, and runs the rows it sends', async () => {
    const only = await appGrantToken(A, 'ai:use', 'decide-only.html');
    const map = await json(`/v1/datamap/apps/${A.name}/decide-only.html`, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({
      spec: 'aimeat.datamap/2', what: 'Probe', usedFor: 'Testing decisions', form: 'one-person',
      leaves: [{ what: 'text of the row being judged', to: 'TypeSafe (decision model, USA)', recallable: false }] }) });
    assert(map.status === 200, `datamap ${map.status}`);
    const before = seen.length;
    for (const input of [{ keys: [SECRET] }, { prefix: 'vis13.' }, { keys: ['vis13.never.was'] }]) {
      const r = await startRun(only, input);
      assert(r.status === 403 && r.body.error?.code === 'SCOPE_DENIED' && JSON.stringify(r.body.error.details?.required_scopes) === '["memory:read"]',
        `${JSON.stringify(input)}: ${r.status} ${JSON.stringify(r.body.error)}`);
    }
    assert(!JSON.stringify(seen.slice(before)).includes(SECRET_TEXT), 'the private value reached the decision model');
    const sent = await startRun(only, { items: [{ subject: 'vis13.own', state: 'Pay the rent today.' }] });
    assert(sent.status === 202, `items run: ${sent.status} ${JSON.stringify(sent.body.error)}`);
    const run = await settled(only, sent.body.data.id);
    assert(typeof run?.results?.['vis13.own']?.decision_id === 'string', `its own rows: ${JSON.stringify(run?.results)}`);
  });

  await test('13h. an agent\'s clearance holds on a run\'s keys; the owner in person still decides the record', async () => {
    const LABELLED = 'vis13.labelled.note';
    const LABELLED_TEXT = 'merge-with-rival';
    const config = (changes: unknown[]) => json('/v1/admin/config', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ changes }) });
    const on = await config([{ path: 'classification.mode', value: 'all' }]);
    assert(on.status === 200, `classification on: ${on.status} ${JSON.stringify(on.body.error)}`);
    try {
      await takeOffAudienceCaps(BASE, A.token);
      const w = await putRecord(LABELLED, { plan: LABELLED_TEXT, topic: 'merger' }, 'owner');
      assert(w.status === 201 || w.status === 200, `record: ${w.status} ${JSON.stringify(w.body.error)}`);
      const l = await json('/v1/classification/label', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ kind: 'memory', key: LABELLED, label: 'luottamuksellinen' }) });
      assert(l.status === 200 && l.body.data.applied === true, `label: ${l.status} ${JSON.stringify(l.body.error ?? l.body.data)}`);
      const c = await json('/v1/agents/trustedbot/clearance', { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ clearance: 'sisainen' }) });
      assert(c.status === 200 && c.body.data.clearance === 'sisainen', `clearance: ${c.status} ${JSON.stringify(c.body.error ?? c.body.data)}`);

      const before = seen.length;
      const r = await startRun(trusted, { keys: [LABELLED], fields: ['plan'] });
      assert(r.status === 202, `start: ${r.status} ${JSON.stringify(r.body.error)}`);
      const run = await settled(trusted, r.body.data.id);
      const item = run?.results?.[LABELLED];
      assert(item?.error && item.decision_id === undefined && item.values === undefined, `the agent's run decided a record above its clearance: ${JSON.stringify(item)}`);
      assert(!JSON.stringify(seen.slice(before)).includes(LABELLED_TEXT), 'the record reached the decision model');

      const mine = await startRun(A.token, { keys: [LABELLED], fields: ['plan'] });
      assert(mine.status === 202, `owner start: ${mine.status}`);
      const ownerRun13h = await settled(A.token, mine.body.data.id);
      assert(typeof ownerRun13h?.results?.[LABELLED]?.decision_id === 'string', `owner: ${JSON.stringify(ownerRun13h?.results?.[LABELLED])}`);
    } finally {
      await json('/v1/agents/trustedbot/clearance', { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ clearance: null }) });
      await config([{ path: 'classification.mode', value: 'off' }]);
    }
  });

  // ── Phase 12: a public node reaches its own local models by the operator's list, and nothing else ──
  // The node restarts as a public one would run: private egress OFF. The stub stands in for a model
  // container. `listed` is at the stub's origin, which the operator listed; `unlisted` is the same
  // stub under another name (localhost), so another origin, which they did not.
  await stopServer(server);
  const stubOrigin = new URL(stub.url).origin;
  const port = new URL(stub.url).port;
  const localRecord = (id: string, url: string) => ({
    id, title: id, kind: 'local', url, model: 'tiny-local-1', auth: { type: 'none' },
    limits: { context_tokens: 4000, max_choice_options: 10 },
  });
  server = await startServer(stub.url, {
    AIMEAT_DEV_MODE: 'false',
    AIMEAT_ALLOW_PRIVATE_EGRESS: 'false',
    AIMEAT_DECIDE_PROVIDER_EGRESS: stubOrigin,
    AIMEAT_DECIDE_PROVIDERS: JSON.stringify([
      localRecord('listed', stub.url),
      localRecord('unlisted', `http://localhost:${port}/v1/systemone`),
    ]),
  });
  const C = await setupOwner('c');
  const askC = (extra: Record<string, unknown>) => json('/v1/ai/decide', {
    method: 'POST', headers: auth(C.token),
    body: JSON.stringify({ state: 'Please send the March invoice.', questions: { urgent: QUESTIONS.urgent }, cache: false, ...extra }),
  });

  await test('12a. with private egress off, the operator\'s listed local model answers', async () => {
    const before = seen.length;
    const r = await askC({ provider: 'listed' });
    assert(r.status === 200 && r.body.data.provider?.id === 'listed' && r.body.data.provider.kind === 'local',
      `got ${r.status} ${JSON.stringify(r.body.error ?? r.body.data?.provider)}`);
    assert(seen.length === before + 1, 'the model was called once');
  });

  await test('12b. an operator provider at an origin not on the list is refused by name, and nothing is sent', async () => {
    const before = seen.length;
    const r = await askC({ provider: 'unlisted' });
    assert(r.status === 503 && r.body.error?.code === 'PRIVATE_EGRESS_REQUIRED', `got ${r.status} ${r.body.error?.code}`);
    assert(String(r.body.error?.message).includes('AIMEAT_DECIDE_PROVIDER_EGRESS'), `the refusal names the setting: ${r.body.error?.message}`);
    assert(seen.length === before, 'the stub was not called');
  });

  await test('12c. an owner\'s own provider at the very same listed address is refused: the list is the operator\'s', async () => {
    const put = await json('/v1/ai/decide/providers/mine-near', {
      method: 'PUT', headers: auth(C.token), body: JSON.stringify(localRecord('mine-near', stub.url)),
    });
    assert(put.status === 200, `the owner may keep the record, got ${put.status} ${JSON.stringify(put.body.error)}`);
    const before = seen.length;
    const r = await askC({ provider: 'mine-near' });
    assert(r.status === 503 && r.body.error?.code === 'PRIVATE_EGRESS_REQUIRED', `got ${r.status} ${r.body.error?.code}`);
    assert(seen.length === before, 'the stub was not called');
  });

  await stopServer(server);
  stub.server.close();
  try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* the OS will collect it */ }
  console.log(`\n  ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})().catch(err => {
  console.error('SUITE CRASHED:', err);
  process.exit(1);
});
