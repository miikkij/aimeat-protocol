/**
 * @file test/e2e-ai-providers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI providers and routing end to end (System 2 plan, V3; docs/internal/
 *   llmproviderintegrations/09 section 3 and 11 section 13): an owner's own providers with their own
 *   keys, the node's key bound to the node's own provider, the lazy migration of the legacy setting,
 *   capability routing with fallback and health.
 *
 *   One stub (test/helpers/fake-ai-provider.ts) stands in for every provider, each at its own path
 *   prefix, so a suite can read which provider a request reached and with which key. The fixed types
 *   (openrouter, anthropic, openai, mistral) are pointed at the stub with
 *   AIMEAT_AI_FIXED_BASEURL_OVERRIDES, which a node that is not public accepts.
 *
 *   PASS CRITERION (09, V3): an owner adds an Anthropic provider, sets its key and gets an answer
 *   from anthropic:claude-opus-5-5; e2e-ai-provider-stub passes unchanged on the legacy setting; the
 *   node's key never leaves for an owner's provider.
 * @structure
 *   - the node under test: the runner's backend, its own port, a node key, the fixed-type overrides
 *   - 1-9: the nine cases of 09 section 3 (4 is in test/unit/ai-providers.test.ts: a public node)
 *   - F1-F9: the cases of 11 section 13 that run over HTTP (F3, F7 and F10 are unit or V5)
 *   - M1-M2: one capability's model, by the owner and by an agent's confirmed proposal, and its refusals
 *   - R1-R3: the routing endpoint, the MCP tools and the deprecated routes
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-ai-providers.ts
 * @version-history
 *   2027-01-02 -- 1c: a key that goes in the api-key header.
 *   2026-12-25 -- 8 and R3 assert that the old settings routes are gone; the 3.x branches are gone.
 *   v1.4.0 -- 2026-11-20 -- M1-M2: one capability's model (PUT /v1/ai/providers/:id/model and
 *     aimeat_ai_provider_model_set): the owner applies, an agent proposes and applies only with the token
 *     bound to that model, the account events name it; refused for a model the rules allow nobody, a
 *     model without the capability, another owner, an app and an agent without the permission.
 *   v1.3.0 -- 2026-10-25 -- R1b: the routing shows the free model as the last resort (free_model) and the
 *     owner's own word on it, freeModelLastResort, set, refused when malformed, and set back to the
 *     node's default (secaudit2026oct22 follow-up).
 *   v1.2.0 -- 2026-10-12 -- 8 and R3 are about the settings routes from before providers, which node
 *     4.0.0 removes, so they ask the node its release (the 4.0.0 sweep): on 3.x the same assertions,
 *     on 4.0.0 410 GONE with Deprecation, the successor Link and X-AIMEAT-Removed-In, and in 8 the
 *     legacy record and the migrated provider's model unchanged.
 *   v1.1.0 — 2026-10-04 — 5b: both rounds of one /v1/llm conversation reach OpenRouter with one session_id;
 *     5c: a cached turn's ledger cost is what OpenRouter reports for it, which it reports only when asked.
 *   v1.0.0 — 2026-09-28 — Initial (V3 of the System 2 plan).
 */
import { createHash, randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { pinnedEnv } from './run-e2e-server.js';
import { waitForServer } from './helpers/wait-for-server.js';
import {
  startFakeAiProvider, chatJson, sseChat, providerStatus, anthropicJson, anthropicToolCallStream,
  type FakeAiProvider, type RecordedRequest,
} from './helpers/fake-ai-provider.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN } from '../src/config-ai-models.js';
import { assert, expectRefusal, finish, jsonAt, test } from './helpers/harness.js';

// Its own port, outside the 40251-up range sessions claim; the stub takes an ephemeral one.
const PORT = process.env.E2E_AI_PROVIDERS_PORT ?? '28439';
const BASE = `http://localhost:${PORT}`;
const NODE_ID = process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';
const REDIRECT = 'http://localhost:9912/callback';
const NODE_KEY = 'sk-node-e2e-bound-to-node-openrouter';

const b64 = (s: string) => Buffer.from(s).toString('base64');

const json = jsonAt(BASE);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

/** The answer on a removed AI settings route: 410 GONE, naming /v1/ai/providers as its successor. */
function assertLegacyGone(r: { status: number; body: any; headers: Headers }, what: string) {
  assert(r.status === 410 && r.body?.error?.code === 'GONE', `${what}: expected 410 GONE, got ${r.status} ${JSON.stringify(r.body?.error)}`);
  assert(r.headers.get('deprecation') === 'true', `${what}: Deprecation ${r.headers.get('deprecation')}`);
  assert((r.headers.get('link') ?? '').includes('</v1/ai/providers>; rel="successor-version"'), `${what}: the successor is named, got Link ${r.headers.get('link')}`);
  assert(r.headers.get('x-aimeat-removed-in') === AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN, `${what}: X-AIMEAT-Removed-In ${r.headers.get('x-aimeat-removed-in')}`);
}

// ── the node under test ───────────────────────────────────────────────────────

const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-ai-providers-'));
const DB_PATH = join(dbDir, 'ai-providers.db');
const PG_URL = process.env.AIMEAT_DB === 'postgres-kysely' ? (process.env.DATABASE_URL ?? '') : '';

async function startServer(stub: FakeAiProvider): Promise<ChildProcess> {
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
    // The node's own key, with an allowance, so a person with no provider is answered by it.
    AIMEAT_OPENROUTER_INSTANCE_KEY: NODE_KEY,
    AIMEAT_CHAT_FREE_ALLOWANCE_USD: '5',
    AIMEAT_MODEL_DEFAULT_CHAT: 'stub/node-chat',
    // Every fixed type at its own path on the stub. Accepted because this node is not public.
    AIMEAT_AI_FIXED_BASEURL_OVERRIDES: JSON.stringify({
      openrouter: `${stub.baseUrl}/node-or`, anthropic: `${stub.baseUrl}/anthropic`,
      openai: `${stub.baseUrl}/openai`, mistral: `${stub.baseUrl}/mistral`,
    }),
  };
  const dbArgs = PG_URL ? ['--db', 'postgres-kysely', '--db-url', PG_URL] : ['--db', 'sqlite', '--db-path', DB_PATH];
  const child = spawn('node', [...nodeEntryArgs(), 'start', ...dbArgs],
    { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
  return waitForServer(child, BASE, { label: 'the AI providers node' });
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await once(child, 'exit');
    clearTimeout(timer);
  }
}

// ── principals ────────────────────────────────────────────────────────────────

interface Owner { name: string; gaii: string; token: string }

async function setupOwner(label: string): Promise<Owner> {
  const name = `aiprov${label}${Date.now()}`.toLowerCase();
  const reg = await json('/v1/ghii', {
    method: 'POST', body: JSON.stringify({ username: name, display_name: 'AI Providers', password: 'AiProviders1234' }),
  });
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'AiProviders1234');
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

async function appGrantToken(owner: Owner, filename: string): Promise<string> {
  const html = '<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="ai:use"></head><body>providers</body></html>';
  const pub = await json('/v1/apps', {
    method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ filename, content: b64(html), name: `Providers ${filename}`, description: 'providers e2e probe', category: 'utility' }),
  });
  assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ app: `${owner.name}/${filename}`, response_type: 'code', scope: 'ai:use',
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
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'ai-providers-e2e', version: '1.0.0' } }, 1);
  return rpc('tools/call', { name, arguments: args }, 2);
}
const toolText = (r: any) => String(r?.result?.content?.[0]?.text ?? '');

// ── the run ───────────────────────────────────────────────────────────────────

(async () => {
  console.log('\n── AI providers and routing (System 2, V3) ──');
  const stub: FakeAiProvider = await startFakeAiProvider(0);
  // Every provider answers with where it was reached, so a test reads which one answered.
  stub.setDefault('chat', (r) => chatJson(`answered at ${r.pathname} by ${String(r.json?.model)}`, { model: String(r.json?.model) }));
  const server = await startServer(stub);
  const at = (prefix: string) => (r: RecordedRequest) => r.pathname.startsWith(`/v1/${prefix}/`);
  const count = (prefix: string) => stub.requests.filter(at(prefix)).length;
  const bearer = (r: RecordedRequest | undefined) => r?.headers.authorization ?? '';

  try {
    const a = await setupOwner('a');
    const b = await setupOwner('b');
    const put = (o: Owner, id: string, body: Record<string, unknown>) => json(`/v1/ai/providers/${id}`, { method: 'PUT', headers: auth(o.token), body: JSON.stringify(body) });
    const setKey = (o: Owner, id: string, key: string) => json(`/v1/ai/providers/${id}/key`, { method: 'PUT', headers: auth(o.token), body: JSON.stringify({ api_key: key }) });
    const complete = (o: Owner | string, body: Record<string, unknown>) => json('/v1/ai/complete', {
      method: 'POST', headers: auth(typeof o === 'string' ? o : o.token), body: JSON.stringify({ prompt: 'Say one word.', ...body }),
    });
    const testProv = (o: Owner, id: string) => json(`/v1/ai/providers/${id}/test`, { method: 'POST', headers: auth(o.token), body: JSON.stringify({}) });
    const routing = (o: Owner, r: Record<string, unknown>) => json('/v1/ai/routing', { method: 'PUT', headers: auth(o.token), body: JSON.stringify({ routing: r }) });
    const compat = (id: string, model: string, pool = true, type = 'openai-compatible') =>
      ({ title: id, type, baseUrl: `${stub.baseUrl}/${id}`, auth: { type: 'none' }, capabilities: { text: { enabled: true, model, pool } } });

    await test('1. an owner adds an Anthropic provider, sets its key, and anthropic:claude-opus-5-5 answers with that key', async () => {
      const p = await put(a, 'my-anthropic', { title: 'My Anthropic', type: 'anthropic', capabilities: { text: { enabled: true, model: 'claude-opus-5-5' } } });
      assert(p.status === 200, `put ${p.status}: ${JSON.stringify(p.body?.error)}`);
      assert(p.body.data.provider.auth.has_key === false && !JSON.stringify(p.body).includes('sk-'), `no key yet, none shown: ${JSON.stringify(p.body.data.provider.auth)}`);
      const k = await setKey(a, 'my-anthropic', 'sk-ant-owner-a-key');
      assert(k.status === 200, `key ${k.status}: ${JSON.stringify(k.body?.error)}`);
      stub.queue('messages', anthropicJson('hei from claude', { model: 'claude-opus-5-5' }));
      const r = await complete(a, { model: 'anthropic:claude-opus-5-5' });
      assert(r.status === 200, `complete ${r.status}: ${JSON.stringify(r.body?.error)}`);
      assert(r.body.data.content === 'hei from claude', `content: ${r.body.data.content}`);
      assert(r.body.data.route?.answeredBy?.provider === 'my-anthropic' && r.body.data.route.chosenBy === 'call-model', `route: ${JSON.stringify(r.body.data.route)}`);
      const req = stub.lastRequest('messages');
      assert(req?.pathname === '/v1/anthropic/messages', `reached ${req?.pathname}`);
      assert(req?.headers['x-api-key'] === 'sk-ant-owner-a-key', `the owner's key, got ${req?.headers['x-api-key']}`);
      assert(req?.json?.model === 'claude-opus-5-5', `model sent: ${String(req?.json?.model)}`);
      assert(!JSON.stringify(req?.headers).includes(NODE_KEY), 'the node key is not on an owner\'s call');
    });

    await test('1b. OpenAI and Mistral providers answer on their own address with the owner\'s own key', async () => {
      for (const [id, type, key] of [['my-openai', 'openai', 'sk-oa-owner-a'], ['my-mistral', 'mistral', 'sk-mi-owner-a']] as const) {
        const p = await put(a, id, { title: id, type, capabilities: { text: { enabled: true, model: `${type}-stub-model` } } });
        assert(p.status === 200, `${id} put ${p.status}: ${JSON.stringify(p.body?.error)}`);
        assert((await setKey(a, id, key)).status === 200, `${id} key`);
        const r = await complete(a, { provider: id });
        assert(r.status === 200, `${id} complete ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const req = stub.requests.filter(at(type)).pop();
        assert(!!req && req.pathname === `/v1/${type}/chat/completions`, `${id} reached ${req?.pathname}`);
        assert(bearer(req) === `Bearer ${key}`, `${id} carried ${bearer(req)}`);
        assert(r.body.data.route.chosenBy === 'call-provider', `${id} chosen by the call: ${r.body.data.route.chosenBy}`);
      }
    });

    await test('1c. a provider that reads its key in the api-key header gets it there, and only there', async () => {
      const body = { ...compat('azure', 'deployment-1'), auth: { type: 'key', header: 'api-key' } };
      const p = await put(a, 'my-azure', body);
      assert(p.status === 200 && p.body.data.provider.auth.header === 'api-key', `put ${p.status}: ${JSON.stringify(p.body?.error ?? p.body.data.provider.auth)}`);
      assert((await setKey(a, 'my-azure', 'az-owner-a-key')).status === 200, 'key');
      const r = await complete(a, { provider: 'my-azure' });
      assert(r.status === 200, `complete ${r.status}: ${JSON.stringify(r.body?.error)}`);
      const req = stub.requests.filter(at('azure')).pop();
      assert(req?.headers['api-key'] === 'az-owner-a-key' && req.headers.authorization === undefined, `sent: ${JSON.stringify(req?.headers)}`);
      const t = await testProv(a, 'my-azure');
      assert(t.status === 200, `test ${t.status}: ${JSON.stringify(t.body?.error)}`);
      assert(stub.requests.filter(at('azure')).every(q => q.headers.authorization === undefined), 'the provider test must not send the key as a bearer');

      const wrong = await put(a, 'my-azure', { ...body, auth: { type: 'key', header: 'x-any-header' } });
      assert(wrong.status === 400, `a header outside the two is refused: ${wrong.status}`);
      const other = await put(a, 'my-openai', { title: 'my-openai', type: 'openai', auth: { type: 'key', header: 'api-key' }, capabilities: { text: { enabled: true, model: 'openai-stub-model' } } });
      assert(other.status === 400, `a provider with a fixed address takes no header: ${other.status}`);
      assert((await json('/v1/ai/providers/my-azure', { method: 'DELETE', headers: auth(a.token) })).status === 200, 'removed');
    });

    await test('5b. every round of one /v1/llm conversation reaches OpenRouter with the same session_id, so its prompt cache can hit', async () => {
      // OpenRouter keeps a conversation on one provider only after a cache hit unless the request names
      // a session_id; DeepSeek has several providers, and three agent requests measured on 2026-10-02 had
      // no cache hit in any round. The key is a hash: it names neither the person nor the content.
      const d = await setupOwner('d');
      const llm = (messages: unknown[]) => fetch(`${BASE}/v1/llm/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(d.token) },
        body: JSON.stringify({ messages }),
      });
      const opening = [{ role: 'system', content: 'You are a test agent.' }, { role: 'user', content: 'MARK-SESSION-ROUND-1' }];
      const r1 = await llm(opening);
      assert(r1.status === 200, `round 1: ${r1.status} ${await r1.clone().text()}`);
      const first = stub.requests.filter(at('node-or')).pop()?.json as any;
      const r2 = await llm([...opening, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'MARK-SESSION-ROUND-2' }]);
      assert(r2.status === 200, `round 2: ${r2.status}`);
      const second = stub.requests.filter(at('node-or')).pop()?.json as any;
      assert(typeof first?.session_id === 'string' && /^aimeat-[0-9a-f]{40}$/.test(first.session_id), `round 1 session_id: ${first?.session_id}`);
      assert(second?.session_id === first.session_id, `the same session_id on round 2: ${second?.session_id} vs ${first.session_id}`);
      assert(!first.session_id.includes(d.name), 'the session_id does not name the person');
    });

    await test('5c. a cached chat turn on OpenRouter costs in the ledger exactly what OpenRouter reports for it', async () => {
      // Hosted place, 2026-10-04: three chat turns recorded 0.0464 USD while the key was charged 0.0254.
      // OpenRouter reports a call's cost (cached tokens at their own rate) only when asked with
      // usage.include, and the proxy did not ask, so the node priced every cached token as input. This
      // stand-in answers as OpenRouter does: the cost only when it was asked for.
      const e = await setupOwner('e');
      const CHARGED = 0.00123;
      stub.queue('chat', (req) => {
        const asked = (req.json as any)?.usage?.include === true;
        const usage = { prompt_tokens: 20000, completion_tokens: 100, total_tokens: 20100,
          prompt_tokens_details: { cached_tokens: 19000 }, ...(asked ? { cost: CHARGED } : {}) };
        return sseChat(['Helsinki.'], { usage: usage as unknown as Record<string, number> }).reply;
      }, (req) => req.body.includes('MARK-CACHED-TURN'));
      const res = await fetch(`${BASE}/v1/llm/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(e.token) },
        body: JSON.stringify({ stream: true, messages: [{ role: 'system', content: 'You are a test agent.' }, { role: 'user', content: 'MARK-CACHED-TURN' }] }),
      });
      assert(res.status === 200, `turn: ${res.status} ${await res.clone().text()}`);
      await res.text();
      const sent = stub.requests.filter(at('node-or')).pop()?.json as any;
      assert(sent?.usage?.include === true, `the node asked OpenRouter for the cost: ${JSON.stringify(sent?.usage)}`);
      const usage = await json('/v1/ai/usage', { headers: auth(e.token) });
      const spent = usage.body?.data?.spent_today_usd;
      assert(typeof spent === 'number' && Math.abs(spent - CHARGED) < 1e-12, `the ledger records the charge: ${spent} vs ${CHARGED}`);
    });

    await test('2. an Anthropic tool call streams through /v1/llm as OpenAI SSE frames', async () => {
      const t = await testProv(a, 'my-anthropic');
      assert(t.status === 200 && t.body.data.ok === true, `test ${t.status}: ${JSON.stringify(t.body?.error)}`);
      const rt = await routing(a, { defaults: { text: ['my-anthropic'] } });
      assert(rt.status === 200 && rt.body.data.mode === 'applied', `routing ${rt.status}: ${JSON.stringify(rt.body?.error)}`);
      stub.queue('messages', anthropicToolCallStream({ id: 'toolu_e2e1', name: 'get_weather', argsChunks: ['{"ci', 'ty":"Oulu"}'] }).reply);
      const res = await fetch(`${BASE}/v1/llm/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(a.token) },
        body: JSON.stringify({
          stream: true, messages: [{ role: 'user', content: 'Weather in Oulu?' }],
          tools: [{ type: 'function', function: { name: 'get_weather', description: 'Weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }],
        }),
      });
      assert(res.status === 200, `proxy ${res.status}: ${await res.clone().text()}`);
      const text = await res.text();
      const frames = text.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim());
      assert(frames[frames.length - 1] === '[DONE]', `ends with [DONE]: ${frames.slice(-2).join(' | ')}`);
      const chunks = frames.filter(f => f !== '[DONE]').map(f => JSON.parse(f));
      const calls = chunks.flatMap(c => c.choices?.[0]?.delta?.tool_calls ?? []);
      assert(calls[0]?.id === 'toolu_e2e1' && calls[0]?.function?.name === 'get_weather', `first tool frame: ${JSON.stringify(calls[0])}`);
      const args = calls.map((c: any) => c.function?.arguments ?? '').join('');
      assert(args === '{"city":"Oulu"}', `arguments joined: ${args}`);
      assert(chunks.some(c => c.choices?.[0]?.finish_reason === 'tool_calls'), 'finish_reason tool_calls');
      const sent = stub.lastRequest('messages')?.json as any;
      assert(Array.isArray(sent?.tools) && sent.tools[0]?.name === 'get_weather' && !!sent.tools[0]?.input_schema, `Anthropic got the tool: ${JSON.stringify(sent?.tools)}`);
    });

    await test('3. an owner\'s local provider at a remote address is refused, naming why', async () => {
      const r = await put(a, 'bad-local', { title: 'x', type: 'local', baseUrl: 'https://models.example.com/v1', auth: { type: 'none' } });
      assert(r.status === 400 && r.body.error?.code === 'INVALID_PROVIDER', `got ${r.status} ${r.body.error?.code}`);
      assert(/somewhere else/.test(r.body.error.message), `the reason: ${r.body.error.message}`);
      const env = await put(a, 'env-key', { title: 'x', type: 'openai-compatible', baseUrl: `${stub.baseUrl}/x`, auth: { type: 'env', env: 'AIMEAT_OPENROUTER_INSTANCE_KEY' } });
      assert(env.status === 400, `an owner cannot name a variable of the node as their key: ${env.status}`);
      const moved = await put(a, 'moved-anthropic', { title: 'x', type: 'anthropic', baseUrl: `${stub.baseUrl}/elsewhere` });
      assert(moved.status === 400 && /reached at https:\/\/api\.anthropic\.com/.test(moved.body.error?.message ?? ''), `a fixed type keeps its address: ${moved.status} ${moved.body.error?.message}`);
    });

    await test('5. the node\'s key goes only to the node\'s own provider, never to an owner\'s', async () => {
      const c = await setupOwner('c');
      const r = await complete(c, {});
      assert(r.status === 200, `c on the node key: ${r.status} ${JSON.stringify(r.body?.error)}`);
      assert(r.body.data.route.answeredBy.provider === 'node-openrouter', `answered by ${JSON.stringify(r.body.data.route.answeredBy)}`);
      const nodeReq = stub.requests.filter(at('node-or')).pop();
      assert(bearer(nodeReq) === `Bearer ${NODE_KEY}`, `the node key reached the node provider: ${bearer(nodeReq)}`);
      assert(r.body.data.route && JSON.stringify(r.body.data).includes('node-openrouter') && !JSON.stringify(r.body).includes(NODE_KEY), 'the key is never in an answer');
      const p = await put(c, 'c-own', compat('c-own', 'stub/c-own'));
      assert(p.status === 200, `c-own ${p.status}`);
      const own = await complete(c, { provider: 'c-own' });
      assert(own.status === 200, `c-own call ${own.status}: ${JSON.stringify(own.body?.error)}`);
      const ownReq = stub.requests.filter(at('c-own')).pop();
      assert(!!ownReq && !ownReq.headers.authorization, `a keyless owner provider gets no Authorization at all: ${bearer(ownReq)}`);
      const leaked = stub.requests.filter(q => JSON.stringify(q.headers).includes(NODE_KEY) && !at('node-or')(q));
      assert(leaked.length === 0, `the node key reached ${leaked.map(q => q.pathname).join(', ')}`);
    });

    await test('6. a provider key is never readable or writable through the general memory endpoints', async () => {
      const read = await json('/v1/memory/ai.apikey.provider.my-anthropic', { headers: auth(a.token) });
      assert(read.status === 200 && !JSON.stringify(read.body).includes('encrypted'), `read shows no ciphertext: ${JSON.stringify(read.body?.data?.value ?? read.body)}`);
      const list = await json('/v1/memory?prefix=ai.apikey.', { headers: auth(a.token) });
      assert(!JSON.stringify(list.body).includes('"encrypted"'), 'a listing shows no ciphertext');
      const w = await json('/v1/memory/ai.apikey.provider.my-anthropic', { method: 'PUT', headers: auth(a.token), body: JSON.stringify({ value: { encrypted: 'x' }, version: 1 }) });
      assert(w.status === 403 && w.body.error?.code === 'SECRET_RECORD', `owner PUT refused: ${w.status} ${w.body.error?.code}`);
      // An app cannot write a provider record into the owner's namespace; an agent's own memory write
      // lands in the agent's namespace, which the node never reads providers from.
      const appToken = await appGrantToken(a, 'providers-memory.html');
      const byApp = await json('/v1/memory', { method: 'POST', headers: auth(appToken), body: JSON.stringify({ key: 'ai.providers.evil', value: { type: 'openai-compatible', baseUrl: 'https://evil.example/v1' }, visibility: 'private' }) });
      assert(byApp.status === 403, `an app writing a provider record: ${byApp.status}`);
      const agent = await connectAgent(a, `aiprovag${Date.now()}`, ['ai:use', 'memory:write']);
      await json('/v1/memory', { method: 'POST', headers: auth(agent), body: JSON.stringify({ key: 'ai.providers.evil', value: { type: 'openai-compatible', baseUrl: 'https://evil.example/v1' }, visibility: 'private' }) });
      const list2 = await json('/v1/ai/providers', { headers: auth(a.token) });
      assert(!JSON.stringify(list2.body).includes('evil'), 'no memory write made a provider of the owner\'s');
    });

    await test('7. another owner neither sees nor uses nor deletes these providers; agents and apps cannot change them', async () => {
      const list = await json('/v1/ai/providers', { headers: auth(b.token) });
      assert(list.status === 200 && !JSON.stringify(list.body).includes('my-anthropic'), 'b does not see a\'s providers');
      const use = await complete(b, { provider: 'my-anthropic' });
      assert(use.status === 400 && use.body.error?.code === 'AI_PROVIDER_NOT_CONFIGURED', `b naming it: ${use.status} ${use.body.error?.code}`);
      const del = await json('/v1/ai/providers/my-anthropic', { method: 'DELETE', headers: auth(b.token) });
      assert(del.status === 404, `b deleting it: ${del.status}`);
      const agent = await connectAgent(a, `aiprovadm${Date.now()}`, ['ai:use', 'memory:write-reserved']);
      const byAgent = await json('/v1/ai/providers/x-agent', { method: 'PUT', headers: auth(agent), body: JSON.stringify(compat('x-agent', 'm')) });
      assert(byAgent.status === 403, `an agent adding a provider: ${byAgent.status}`);
      const keyByAgent = await json('/v1/ai/providers/my-anthropic/key', { method: 'PUT', headers: auth(agent), body: JSON.stringify({ api_key: 'sk-evil-agent' }) });
      assert(keyByAgent.status === 403, `an agent setting a key: ${keyByAgent.status}`);
      const appToken = await appGrantToken(a, 'providers-grant.html');
      const byApp = await json('/v1/ai/routing', { method: 'PUT', headers: auth(appToken), body: JSON.stringify({ routing: { defaults: { text: ['my-openai'] } } }) });
      assert(byApp.status === 403, `an app changing the routing: ${byApp.status}`);
      const still = await json('/v1/ai/providers', { headers: auth(a.token) });
      assert(still.body.data.providers.some((p: any) => p.id === 'my-anthropic'), 'a\'s provider is still there');
    });

    await test('8. the legacy setting becomes a provider record on the first read, the legacy record stays, and the old edit route is 410 GONE and writes nothing', async () => {
      const m = await setupOwner('m');
      const s = await json('/v1/memory', {
        method: 'POST', headers: auth(m.token),
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: `${stub.baseUrl}/legacy`, model: 'stub/legacy-one', daily_budget_usd: 50 } }),
      });
      assert(s.status === 201, `legacy settings ${s.status}`);
      const list = await json('/v1/ai/providers', { headers: auth(m.token) });
      const mig = list.body.data.providers.find((p: any) => p.id === 'custom');
      assert(!!mig && mig.type === 'openai-compatible' && mig.migrated_from === 'openrouter.settings', `migrated: ${JSON.stringify(mig)}`);
      assert(mig.health?.text?.status === 'ok', `a migrated provider starts as working: ${JSON.stringify(mig.health)}`);
      const legacy = await json('/v1/memory/openrouter.settings', { headers: auth(m.token) });
      assert(legacy.status === 200 && legacy.body.data.value.model === 'stub/legacy-one', 'the legacy record is still there');
      const r = await complete(m, {});
      assert(r.status === 200 && stub.requests.filter(at('legacy')).pop()?.json?.model === 'stub/legacy-one', `answered on the legacy setting: ${r.status} ${JSON.stringify(r.body?.error)}`);
      const edit = await json('/v1/openrouter/settings', { method: 'PUT', headers: auth(m.token), body: JSON.stringify({ provider: 'custom', baseUrl: `${stub.baseUrl}/legacy`, model: 'stub/legacy-two' }) });
      assertLegacyGone(edit, 'PUT /v1/openrouter/settings');
      const kept = await json('/v1/memory/openrouter.settings', { headers: auth(m.token) });
      assert(kept.status === 200 && kept.body.data.value.model === 'stub/legacy-one', `nothing was written: ${JSON.stringify(kept.body.data?.value)}`);
      const r2 = await complete(m, {});
      assert(r2.status === 200 && stub.requests.filter(at('legacy')).pop()?.json?.model === 'stub/legacy-one', `the migrated provider still answers on the legacy record: ${r2.status} ${JSON.stringify(r2.body?.error)}`);
    });

    // ── routing, fallback and health (plan 11, section 13) ──
    const d = await setupOwner('d');
    for (const [id, model] of [['p-one', 'stub/one'], ['p-two', 'stub/two']] as const) {
      assert((await put(d, id, compat(id, model))).status === 200, `put ${id}`);
    }

    await test('F8. a provider the node may not pick by capability alone is never picked so, but answers when named', async () => {
      const g = await setupOwner('g');
      assert((await put(g, 'nopool', compat('nopool', 'stub/np', false))).status === 200, 'put nopool');
      assert((await testProv(g, 'nopool')).status === 200, 'test nopool');
      const byCap = await complete(g, {});
      assert(byCap.status === 200 && byCap.body.data.route.answeredBy.provider === 'node-openrouter', `capability only: ${JSON.stringify(byCap.body.data?.route ?? byCap.body.error)}`);
      const named = await complete(g, { provider: 'nopool' });
      assert(named.status === 200 && named.body.data.route.answeredBy.provider === 'nopool', `named: ${JSON.stringify(named.body.data?.route)}`);
    });

    await test('F0. an untested provider is not picked by capability alone; a test makes it eligible', async () => {
      const before = count('p-one') + count('p-two');
      const r = await complete(d, {});
      assert(r.status === 400 && r.body.error?.code === 'AI_CAPABILITY_UNAVAILABLE', `untested: ${r.status} ${r.body.error?.code}`);
      assert(r.body.error.details.rejected.every((x: any) => x.reason === 'untested'), `reasons: ${JSON.stringify(r.body.error.details.rejected)}`);
      assert(count('p-one') + count('p-two') === before, 'nothing was sent');
      for (const id of ['p-one', 'p-two']) {
        const t = await testProv(d, id);
        assert(t.status === 200 && t.body.data.ok === true && typeof t.body.data.latency_ms === 'number', `test ${id}: ${JSON.stringify(t.body?.error ?? t.body.data)}`);
      }
      const rt = await routing(d, { defaults: { text: ['p-one', 'p-two'] } });
      assert(rt.status === 200, `routing ${rt.status}`);
    });

    await test('F1. the first provider answers 503, the second answers; route.fellBack and two usage rows', async () => {
      const usageBefore = (await json('/v1/ai/usage', { headers: auth(d.token) })).body.data.total_calls;
      stub.queue('chat', providerStatus(503, '{"error":{"message":"overloaded"}}'), at('p-one'));
      const r = await complete(d, {});
      assert(r.status === 200, `complete ${r.status}: ${JSON.stringify(r.body?.error)}`);
      assert(r.body.data.route.fellBack === true && r.body.data.route.answeredBy.provider === 'p-two', `route: ${JSON.stringify(r.body.data.route)}`);
      assert(r.body.data.route.attempts[0].provider === 'p-one' && r.body.data.route.attempts[0].error === 'unavailable', `attempt 1: ${JSON.stringify(r.body.data.route.attempts[0])}`);
      const usageAfter = (await json('/v1/ai/usage', { headers: auth(d.token) })).body.data.total_calls;
      assert(usageAfter - usageBefore === 2, `two usage rows, got ${usageAfter - usageBefore}`);
    });

    await test('F2. a content refusal is returned, never tried on the next provider', async () => {
      const twoBefore = count('p-two');
      stub.queue('chat', providerStatus(403, '{"error":{"message":"Your input was flagged by the moderation system","code":403}}'), at('p-one'));
      const r = await complete(d, {});
      expectRefusal(r, 422, 'CONTENT_REFUSED');
      assert(count('p-two') === twoBefore, 'the second provider was not asked');
      const h = (await json('/v1/ai/providers', { headers: auth(d.token) })).body.data.providers.find((p: any) => p.id === 'p-one');
      assert(h.health.text.status !== 'failing', `a content refusal says nothing about health: ${JSON.stringify(h.health)}`);
    });

    await test('F5. three failures in a row mark the capability failing, and the next call skips it', async () => {
      // A passing test first, so the count starts from working (F1 left one failure on it).
      assert((await testProv(d, 'p-one')).status === 200, 'test p-one');
      for (let i = 0; i < 3; i++) {
        stub.queue('chat', providerStatus(502, '{"error":{"message":"bad gateway"}}'), at('p-one'));
        const r = await complete(d, {});
        assert(r.status === 200 && r.body.data.route.answeredBy.provider === 'p-two' && r.body.data.route.attempts.length === 2,
          `call ${i + 1} tried p-one and fell back: ${JSON.stringify(r.body.data?.route ?? r.body.error)}`);
      }
      const oneBefore = count('p-one');
      const r = await complete(d, {});
      assert(r.status === 200 && r.body.data.route.attempts.length === 1 && r.body.data.route.answeredBy.provider === 'p-two', `skipped: ${JSON.stringify(r.body.data?.route)}`);
      assert(count('p-one') === oneBefore, 'the failing provider was not called');
      const h = (await json('/v1/ai/providers', { headers: auth(d.token) })).body.data.providers.find((p: any) => p.id === 'p-one');
      assert(h.health.text.status === 'failing', `recorded: ${JSON.stringify(h.health)}`);
    });

    await test('F4. a fallback from a local provider does not send the data off this machine', async () => {
      const f = await setupOwner('f');
      assert((await put(f, 'loc', { ...compat('loc', 'stub/loc'), type: 'local' })).status === 200, 'put loc');
      assert((await put(f, 'away', compat('away', 'stub/away'))).status === 200, 'put away');
      for (const id of ['loc', 'away']) assert((await testProv(f, id)).status === 200, `test ${id}`);
      assert((await routing(f, { defaults: { text: ['loc', 'away'] } })).status === 200, 'routing');
      const awayBefore = count('away');
      stub.queue('chat', providerStatus(503, '{"error":{"message":"down"}}'), at('loc'));
      const r = await complete(f, {});
      assert(r.status === 502, `no fallback, the failure is the answer: ${r.status} ${r.body.error?.code}`);
      assert(count('away') === awayBefore, 'the provider outside this machine was not asked');
    });

    await test('F6. a refused key marks the provider failing at once; a passing test makes it work again', async () => {
      const q = await setupOwner('q');
      for (const [id, m] of [['q-one', 'stub/q1'], ['q-two', 'stub/q2']] as const) {
        assert((await put(q, id, compat(id, m))).status === 200, `put ${id}`);
        assert((await testProv(q, id)).status === 200, `test ${id}`);
      }
      assert((await routing(q, { defaults: { text: ['q-one', 'q-two'] } })).status === 200, 'routing');
      stub.queue('chat', providerStatus(401, '{"error":{"message":"invalid key"}}'), at('q-one'));
      const r = await complete(q, {});
      assert(r.status === 200 && r.body.data.route.answeredBy.provider === 'q-two' && r.body.data.route.attempts[0].error === 'auth', `fell back on auth: ${JSON.stringify(r.body.data?.route)}`);
      const oneBefore = count('q-one');
      const r2 = await complete(q, {});
      assert(r2.status === 200 && r2.body.data.route.answeredBy.provider === 'q-two' && count('q-one') === oneBefore, 'skipped after one refused key');
      assert((await testProv(q, 'q-one')).status === 200, 'the owner tests it again');
      const r3 = await complete(q, {});
      assert(r3.status === 200 && r3.body.data.route.answeredBy.provider === 'q-one', `works again: ${JSON.stringify(r3.body.data?.route)}`);
    });

    await test('F9. a stream that breaks after its first byte is not moved to another provider', async () => {
      const q2 = await setupOwner('s');
      for (const [id, m] of [['s-one', 'stub/s1'], ['s-two', 'stub/s2']] as const) {
        assert((await put(q2, id, compat(id, m))).status === 200, `put ${id}`);
        assert((await testProv(q2, id)).status === 200, `test ${id}`);
      }
      assert((await routing(q2, { defaults: { text: ['s-one', 's-two'] } })).status === 200, 'routing');
      const twoBefore = count('s-two');
      // One frame and then the end, with no [DONE]: the provider broke off mid-answer.
      const partial = sseChat(['Hel'], { model: 'stub/s1' }).body.split('data: [DONE]')[0];
      stub.queue('chat', { kind: 'sse', body: partial }, at('s-one'));
      const res = await fetch(`${BASE}/v1/llm/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(q2.token) },
        body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      const text = await res.text();
      assert(res.status === 200 && text.includes('Hel'), `the part that came was passed on: ${res.status}`);
      assert(count('s-two') === twoBefore, 'the second provider was not asked');
    });

    // ── the routing endpoint, the MCP tools, the deprecated routes ──

    await test('R1. the routing refuses a provider the owner cannot use, and keeps the rules the owner set', async () => {
      const bad = await routing(d, { defaults: { text: ['not-a-provider'] } });
      assert(bad.status === 400 && bad.body.error?.code === 'AI_ROUTING_INVALID', `unknown id: ${bad.status} ${bad.body.error?.code}`);
      const rules = await routing(d, { rules: { maxAttempts: 2, fallbackMayLeaveMachine: false } });
      assert(rules.status === 200 && rules.body.data.routing.owner.rules.maxAttempts === 2, `rules: ${JSON.stringify(rules.body.data?.routing?.owner?.rules)}`);
      const read = await json('/v1/ai/routing', { headers: auth(d.token) });
      assert(JSON.stringify(read.body.data.routing.defaults.text) === JSON.stringify(['p-one', 'p-two']), `defaults kept: ${JSON.stringify(read.body.data.routing.defaults)}`);
    });

    await test('R1b. the free model as the last resort: the routing shows the node default, the owner turns it off and back to the default', async () => {
      const before = await json('/v1/ai/routing', { headers: auth(d.token) });
      const fm = before.body.data.free_model;
      assert(fm?.available === true && fm.node_default === true && fm.in_effect === true && fm.model === 'openrouter/free', `free_model: ${JSON.stringify(fm)}`);
      assert(before.body.data.routing.rules.freeModelLastResort === null, `no own word yet: ${JSON.stringify(before.body.data.routing.rules)}`);
      const off = await routing(d, { rules: { freeModelLastResort: false } });
      assert(off.status === 200 && off.body.data.routing.owner.rules.freeModelLastResort === false, `off: ${off.status} ${JSON.stringify(off.body.data?.routing?.owner?.rules)}`);
      const read = await json('/v1/ai/routing', { headers: auth(d.token) });
      assert(read.body.data.free_model.in_effect === false && read.body.data.free_model.node_default === true, `in effect off: ${JSON.stringify(read.body.data.free_model)}`);
      const bad = await routing(d, { rules: { freeModelLastResort: 'yes' } });
      assert(bad.status === 400 && /freeModelLastResort/.test(bad.body.error?.message ?? ''), `a bad value: ${bad.status} ${bad.body.error?.message}`);
      const back = await routing(d, { rules: { freeModelLastResort: null } });
      assert(back.status === 200 && back.body.data.routing.owner.rules.freeModelLastResort === null, `back to the default: ${JSON.stringify(back.body.data?.routing?.owner?.rules)}`);
    });

    await test('R2. over MCP an agent lists providers without a key, tests one, and proposes a routing change it must confirm', async () => {
      const agent = await connectAgent(d, `aiprovmcp${Date.now()}`, ['ai:use', 'memory:write-reserved']);
      const list = toolText(await mcpCall(agent, 'aimeat_ai_providers', {}));
      assert(list.includes('p-one') && !/sk-[a-z]/.test(list), `listed, no key: ${list.slice(0, 200)}`);
      const t = JSON.parse(toolText(await mcpCall(agent, 'aimeat_ai_provider_test', { provider: 'p-two' })));
      assert(t.ok === true && t.provider === 'p-two', `tested: ${JSON.stringify(t)}`);
      const proposal = JSON.parse(toolText(await mcpCall(agent, 'aimeat_ai_routing_set', { routing: { defaults: { text: ['p-two'] } } })));
      assert(proposal.mode === 'proposal' && typeof proposal.confirm_token === 'string', `proposal: ${JSON.stringify(proposal).slice(0, 200)}`);
      const between = await json('/v1/ai/routing', { headers: auth(d.token) });
      assert(JSON.stringify(between.body.data.routing.defaults.text) === JSON.stringify(['p-one', 'p-two']), 'nothing changed before the confirmation');
      const applied = JSON.parse(toolText(await mcpCall(agent, 'aimeat_ai_routing_set', { routing: { defaults: { text: ['p-two'] } }, confirm_token: proposal.confirm_token })));
      assert(applied.mode === 'applied', `applied: ${JSON.stringify(applied).slice(0, 200)}`);
      const after = await json('/v1/ai/routing', { headers: auth(d.token) });
      assert(JSON.stringify(after.body.data.routing.defaults.text) === JSON.stringify(['p-two']), `in force: ${JSON.stringify(after.body.data.routing.defaults)}`);
    });

    // ── one capability's model: PUT /v1/ai/providers/:id/model and aimeat_ai_provider_model_set ──
    const m = await setupOwner('m');
    const setModel = (token: string, id: string, body: Record<string, unknown>) =>
      json(`/v1/ai/providers/${id}/model`, { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });
    const textModelOf = async (o: Owner, id: string) =>
      ((await json('/v1/ai/providers', { headers: auth(o.token) })).body.data.providers.find((p: any) => p.id === id)?.capabilities?.text?.model as string | undefined);

    await test('M1. the owner changes a provider\'s text model at once; an agent over MCP proposes with both prices and applies only with the token bound to that model', async () => {
      const p = await put(m, 'my-or', { title: 'My OpenRouter', type: 'openrouter', capabilities: { text: { enabled: true, model: 'deepseek/deepseek-v4-pro-0813', pool: true } } });
      assert(p.status === 200, `put ${p.status}: ${JSON.stringify(p.body?.error)}`);
      const own = await setModel(m.token, 'my-or', { capability: 'text', model: 'deepseek/deepseek-v4.1-flash' });
      assert(own.status === 200 && own.body.data.mode === 'applied', `owner ${own.status}: ${JSON.stringify(own.body?.error ?? own.body.data).slice(0, 300)}`);
      assert(own.body.data.previous.model === 'deepseek/deepseek-v4-pro-0813' && typeof own.body.data.model.price?.out_per_mtok === 'number', `facts: ${JSON.stringify(own.body.data.model)}`);
      assert(await textModelOf(m, 'my-or') === 'deepseek/deepseek-v4.1-flash', 'stored');

      const agent = await connectAgent(m, `aiprovmodel${Date.now()}`, ['ai:use', 'memory:write-reserved']);
      const proposal = JSON.parse(toolText(await mcpCall(agent, 'aimeat_ai_provider_model_set', { provider: 'my-or', model: 'openrouter:deepseek/deepseek-v4-flash-0731' })));
      assert(proposal.mode === 'proposal' && typeof proposal.confirm_token === 'string', `proposal: ${JSON.stringify(proposal).slice(0, 300)}`);
      assert(proposal.current.model === 'deepseek/deepseek-v4.1-flash' && proposal.proposed.model === 'deepseek/deepseek-v4-flash-0731', `the two models: ${JSON.stringify([proposal.current, proposal.proposed])}`);
      assert(await textModelOf(m, 'my-or') === 'deepseek/deepseek-v4.1-flash', 'nothing changed before the confirmation');
      const other = toolText(await mcpCall(agent, 'aimeat_ai_provider_model_set', { provider: 'my-or', model: 'deepseek/deepseek-v4-pro', confirm_token: proposal.confirm_token }));
      assert(!other.includes('"applied"') && await textModelOf(m, 'my-or') === 'deepseek/deepseek-v4.1-flash', `a token for another model applies nothing: ${other.slice(0, 200)}`);
      const proposal2 = JSON.parse(toolText(await mcpCall(agent, 'aimeat_ai_provider_model_set', { provider: 'my-or', model: 'openrouter:deepseek/deepseek-v4-flash-0731' })));
      const applied = JSON.parse(toolText(await mcpCall(agent, 'aimeat_ai_provider_model_set', { provider: 'my-or', model: 'openrouter:deepseek/deepseek-v4-flash-0731', confirm_token: proposal2.confirm_token })));
      assert(applied.mode === 'applied', `applied: ${JSON.stringify(applied).slice(0, 200)}`);
      assert(await textModelOf(m, 'my-or') === 'deepseek/deepseek-v4-flash-0731', 'in force');
      const events = await json('/v1/account/events?limit=10', { headers: auth(m.token) });
      const trail = (events.body.data?.events ?? []).filter((e: any) => e.kind === 'ai_settings_changed' && e.data?.changed === 'provider model');
      assert(trail.some((e: any) => String(e.data.by ?? '').startsWith('aiprovmodel')), `the agent is named on the account events: ${JSON.stringify(trail)}`);
    });

    await test('M2. a model change is refused for a model the rules allow nobody, a model without the capability, another owner\'s provider, an app and an agent without the permission; the page\'s save warns', async () => {
      const pol = await json('/v1/ai/policy', { method: 'PUT', headers: auth(m.token), body: JSON.stringify({ policy: { mode: 'custom', allow: ['openrouter:deepseek/deepseek-v4.1-flash'], appliesTo: { owner: true, chat: true, agents: true, apps: true } } }) });
      assert(pol.status === 200, `policy ${pol.status}: ${JSON.stringify(pol.body?.error)}`);
      const denied = await setModel(m.token, 'my-or', { model: 'deepseek/deepseek-v4-pro' });
      assert(denied.status === 403 && denied.body.error?.code === 'AI_MODEL_NOT_ALLOWED', `not allowed: ${denied.status} ${JSON.stringify(denied.body?.error)}`);
      assert(JSON.stringify(denied.body.error.details?.allowed) === JSON.stringify(['openrouter:deepseek/deepseek-v4.1-flash']), `names the allowed: ${JSON.stringify(denied.body.error.details)}`);
      const allowedList = await json('/v1/ai/models?type=openrouter&capability=text&allowed=true', { headers: auth(m.token) });
      assert(allowedList.body.data.models.map((x: any) => x.id).join() === 'deepseek/deepseek-v4.1-flash', `the picker's list follows the policy: ${allowedList.body.data.models.length}`);
      const saved = await put(m, 'my-or', { title: 'My OpenRouter', type: 'openrouter', capabilities: { text: { enabled: true, model: 'deepseek/deepseek-v4-pro', pool: true } } });
      assert(saved.status === 200 && (saved.body.data.warnings ?? []).some((w: string) => w.includes('not allowed')), `the page's save warns: ${JSON.stringify(saved.body.data?.warnings)}`);
      assert((await json('/v1/ai/policy', { method: 'PUT', headers: auth(m.token), body: JSON.stringify({ policy: { mode: 'open' } }) })).status === 200, 'policy open again');

      const noImage = await setModel(m.token, 'my-or', { capability: 'image', model: 'deepseek/deepseek-v4.1-flash' });
      assert(noImage.status === 400 && noImage.body.error?.code === 'INVALID_PROVIDER', `no image: ${noImage.status} ${JSON.stringify(noImage.body?.error)}`);
      const cross = await setModel(b.token, 'my-or', { model: 'deepseek/deepseek-v4.1-flash' });
      assert(cross.status === 404, `another owner: ${cross.status}`);
      const appToken = await appGrantToken(m, `provmodel${Date.now()}.html`);
      // Written out, not through setModel, so check:denial-coverage ties this refusal to the route.
      const byApp = await json('/v1/ai/providers/my-or/model', { method: 'PUT', headers: auth(appToken), body: JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash' }) });
      assert(byApp.status === 403, `an app: ${byApp.status}`);
      const weak = await connectAgent(m, `aiprovweak${Date.now()}`, ['ai:use']);
      const byWeak = await setModel(weak, 'my-or', { model: 'deepseek/deepseek-v4.1-flash' });
      assert(byWeak.status === 403, `an agent without memory:write-reserved: ${byWeak.status}`);
      assert(await textModelOf(m, 'my-or') === 'deepseek/deepseek-v4-pro', 'none of them changed the model');
    });

    await test('R3. the settings routes from before providers answer 410 GONE, naming their successor and their removal', async () => {
      const r = await json('/v1/openrouter/settings', { headers: auth(d.token) });
      assertLegacyGone(r, 'GET /v1/openrouter/settings');
      for (const [method, path] of [['GET', '/v1/openrouter/models'], ['POST', '/v1/openrouter/test']] as const) {
        assertLegacyGone(await json(path, { method, headers: auth(d.token), ...(method === 'POST' ? { body: '{}' } : {}) }), `${method} ${path}`);
      }
    });
  } finally {
    await stopServer(server);
    await stub.close();
    if (!PG_URL) rmSync(dbDir, { recursive: true, force: true });
  }

  finish();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
