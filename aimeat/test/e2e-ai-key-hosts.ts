/**
 * @file test/e2e-ai-key-hosts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an owner's stored AI key goes, and whose word changes the AI settings, end to end
 *   (security review portion 31, FX2). Two stub providers stand at two addresses, so which one heard a
 *   request, and with which key, is read from what arrived.
 *
 *   PASS CRITERION: after a provider's address changes, the new address hears no request with a stored
 *   key until the owner confirms it or sets a key; a change of path keeps the key; a new agent with a
 *   removed agent's name pays with the owner's key, never with the removed agent's; an agent's confirmed
 *   proposal does not replace what the owner changed after it, on REST and over MCP.
 * @structure
 *   - K1-K9: the key and the address
 *   - A1: an agent removed and made again
 *   - P1-P4: a proposal older than the owner's own change, over MCP, of the model rules and of an agent;
 *     an administrator agent's change; the list for one agent through a save that does not name it
 *   - D1: the account events of a decision model key · D2: a decision provider's key and its address
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ai-key-hosts
 * @version-history
 *   v1.3.0 -- 2026-12-22 -- K7: the address allowed over MCP and through the connector's tool. K8: an app
 *     reads no agent's name. K9: a memory write names a new address (round 7).
 *   v1.2.0 -- 2026-12-22 -- D2: a decision provider's saved key is held at a new address. K6: the notebook
 *     says why a held key is not used, and removing its provider leaves the event of the removed key (round 4).
 *   v1.1.0 -- 2026-12-22 -- P3: a list set for one agent stays through a save that does not name it. P4: a
 *     confirmed agent setting does not replace the owner's later one. D1: a decision model key leaves an
 *     account event. K2: the refusal's words say to allow the saved key (security review portion 31, FX2
 *     round 2).
 *   v1.0.0 -- 2026-12-22 -- Initial (security review portion 31, FX2).
 */
import { ownerSignIn, registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { appGrantToken } from './helpers/purpose-kit.js';
import { sameJson } from './helpers/same-json.js';
import { aiModelCliTools } from '../src/tool-dispatch/tool-call-defs-ai-models.js';
import { BASE, assert, expectRefusal, finish, json, test, type JsonResponse } from './helpers/harness.js';

const OWN_KEY = 'sk-e2e-owner-key-hosts';
const SCOUT_KEY = 'sk-e2e-scout-key-hosts';

const call = (token: string, method: string, path: string, body?: unknown): Promise<JsonResponse> => json(path, {
  method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
function ok(r: JsonResponse, what: string): any {
  assert(r.status === 200, `${what}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 400)}`);
  return r.body.data;
}

/** One MCP tool call in a session of its own, with the tool's own answer parsed. */
async function tool(token: string, name: string, args: Record<string, unknown>): Promise<any> {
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
    return events.find((e: any) => e.id === id) ?? (events.length ? events[0] : JSON.parse(text));
  };
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'ai-key-hosts-e2e', version: '1.0.0' } }, 1);
  const r = await rpc('tools/call', { name, arguments: args }, 2);
  const text = String(r?.result?.content?.[0]?.text ?? JSON.stringify(r));
  try { return JSON.parse(text); } catch { return { _raw: text }; }
}

console.log('\n── Where a stored AI key goes, and whose word changes the AI settings ──');
const first: FakeAiProvider = await startFakeAiProvider(0);
const second: FakeAiProvider = await startFakeAiProvider(0);
for (const s of [first, second]) s.setDefault('chat', r => chatJson('ok', { model: String(r.json?.model) }));

/** The key of every chat request an address heard since the last look. */
const heard = (s: FakeAiProvider): string[] => {
  const keys = s.requestsFor('chat').map(r => (r.headers.authorization ?? '').replace('Bearer ', ''));
  s.reset();
  return keys;
};
const same = (got: string[], want: string[], what: string) => assert(sameJson(got, want), `${what}: heard ${JSON.stringify(got)}`);
const hostOf = (s: FakeAiProvider) => new URL(s.baseUrl).host;

const stamp = Date.now().toString(36);
const alice = `alice${stamp}`, bob = `bob${stamp}`;
let a = '', b = '', admin = '', scout = '';
const connect = async (name: string, scopes: string[]) => (await connectAgentByDevice(BASE, { owner: alice, ownerToken: a, name, scopes })).token;

const provider = (s: FakeAiProvider, over: Record<string, unknown> = {}) => ({
  title: 'My box', type: 'openai-compatible', baseUrl: s.baseUrl, auth: { type: 'key' },
  capabilities: { text: { enabled: true, pool: true, model: 'box/model' } }, ...over,
});
const save = (token: string, body: Record<string, unknown>) => call(token, 'PUT', '/v1/ai/providers/box', body);
const setKey = (token: string, body: Record<string, unknown>) => call(token, 'PUT', '/v1/ai/providers/box/key', body);
const complete = (token: string) => call(token, 'POST', '/v1/ai/complete', { prompt: 'Say one word.', provider: 'box' });
const boxOf = async (token: string) => (ok(await call(token, 'GET', '/v1/ai/providers'), 'the providers').providers as any[]).find(p => p.id === 'box');

await test('setup: two owners, an agent that administers the account and one that works', async () => {
  for (const n of [alice, bob]) await registerOwner(BASE, n);
  a = (await ownerSignIn(BASE, alice)).body.data.token as string;
  b = (await ownerSignIn(BASE, bob)).body.data.token as string;
  admin = await connect('steward', ['ai:use', 'account:security', 'memory:read', 'memory:write-reserved', 'memory:write-as-owner', 'agent:permissions', 'agent:write']);
  scout = await connect('scout', ['ai:use', 'memory:read']);
  assert(!!a && !!b && !!admin && !!scout, 'all have tokens');
});

await test('K1. a key set on a provider goes to its address, and a new path at that address keeps it', async () => {
  ok(await save(a, provider(first)), 'the provider');
  ok(await setKey(a, { api_key: OWN_KEY }), 'the key');
  ok(await complete(a), 'a call');
  const moved = ok(await save(a, provider(first, { baseUrl: `${first.baseUrl}/v2` })), 'a new path');
  assert(!JSON.stringify(moved.warnings ?? []).includes(hostOf(first)), `no warning about the address for a path: ${JSON.stringify(moved.warnings)}`);
  assert((await boxOf(a)).auth.key_held === undefined, 'nothing is held');
  ok(await complete(a), 'a call on the new path');
  same(heard(first), [OWN_KEY, OWN_KEY], 'the first address');
});

await test('K2. a new address gets no stored key: the answer and the list say so, and a call is refused', async () => {
  const moved = ok(await save(a, provider(second)), 'the new address');
  const refused = await complete(a);
  same(heard(second), [], 'the new address');
  expectRefusal(refused, 400, 'NO_API_KEY');
  // The words beside the code say to allow the saved key, and the link opens the provider it is saved for.
  const told = refused.body.error?.details ?? {};
  assert(told.reason === 'KEY_HELD' && /allow the saved key at the new address/.test(told.fix) && /address changed/.test(told.agentFix),
    `the way on: ${JSON.stringify(told)}`);
  assert(new URL(told.settingsUrl).searchParams.get('open') === 'ai-provider-box', `the link: ${told.settingsUrl}`);
  const text = ok(await call(scout, 'GET', '/v1/ai/capabilities'), 'what the agent can do').capabilities.text;
  assert(text.on === false && text.reason === 'KEY_HELD' && text.settingsUrl === told.settingsUrl, `the agent's view: ${JSON.stringify(text)}`);
  assert(JSON.stringify(moved.warnings ?? []).includes(hostOf(second)), `the answer names the address: ${JSON.stringify(moved.warnings)}`);
  assert(moved.provider.auth.key_held?.own === true, `the provider in the answer says its key is held: ${JSON.stringify(moved.provider.auth)}`);
  const model = ok(await call(a, 'PUT', '/v1/ai/providers/box/model', { capability: 'text', model: moved.provider.capabilities.text.model }), 'a model');
  assert(model.provider.auth.key_held?.own === true, `so does the answer of a model change: ${JSON.stringify(model.provider.auth)}`);
  const held = (await boxOf(a)).auth.key_held;
  assert(held?.sends_to?.[0] === hostOf(second) && held.given_for[0] === hostOf(first), `the list: ${JSON.stringify(held)}`);
  // An agent reads the same over MCP, so it can tell the owner why.
  const seen = await tool(admin, 'aimeat_ai_providers', {});
  assert(JSON.stringify(seen).includes('key_held'), `the tool: ${JSON.stringify(seen).slice(0, 300)}`);
});

await test('K3. a confirmation of another address, another owner and an agent without the permission release nothing', async () => {
  expectRefusal(await setKey(a, { confirm_hosts: [hostOf(first)] }), 409, 'KEY_HOSTS_CHANGED');
  expectRefusal(await setKey(b, { confirm_hosts: [hostOf(second)] }), 404, 'NOT_FOUND');
  const byScout = await setKey(scout, { confirm_hosts: [hostOf(second)] });
  expectRefusal(byScout, 403, 'ACCESS_DENIED');
  assert(!!(await boxOf(a)).auth.key_held, 'the key is still held');
  expectRefusal(await complete(a), 400, 'NO_API_KEY');
  same(heard(second), [], 'the new address');
});

await test('K4. the owner confirms the address, and the key pays there', async () => {
  assert(ok(await setKey(a, { confirm_hosts: [hostOf(second)] }), 'the confirmation').confirmed === true, 'confirmed');
  assert((await boxOf(a)).auth.key_held === undefined, 'nothing is held');
  ok(await complete(a), 'a call');
  same(heard(second), [OWN_KEY], 'the new address');
});

await test('K5. an agent that administers the account confirms for its owner, and the event names the agent, never a key', async () => {
  // The key is allowed at the second address only, so going back to the first one holds it again.
  ok(await save(admin, provider(first)), 'the address, by the agent');
  ok(await setKey(admin, { confirm_hosts: [hostOf(first)] }), 'the confirmation, by the agent');
  ok(await complete(a), 'a call of the owner');
  same(heard(first), [OWN_KEY], 'the first address');
  const events = (ok(await call(a, 'GET', '/v1/account/events?limit=100'), 'the events').events as any[]).filter(e => e.kind === 'ai_key_changed');
  assert(events.some(e => e.data.action === 'confirmed' && JSON.stringify(e).includes(`steward#${alice}@`)), `the row: ${JSON.stringify(events)}`);
  assert(!JSON.stringify(events).includes(OWN_KEY), 'no key in an event');
});

await test('A1. a new agent with a removed agent\'s name pays with the owner\'s key, not with the removed agent\'s', async () => {
  ok(await save(a, provider(first)), 'the provider at the first address');
  ok(await call(a, 'PUT', '/v1/agents/scout/ai-keys', { providers: { box: { api_key: SCOUT_KEY } }, daily_usd: 3 }), 'the agent\'s key');
  ok(await complete(scout), 'a call of the agent');
  same(heard(first), [SCOUT_KEY], 'the first agent');
  // What else the owner set for that agent by its name: its crew's model, and what it may buy for.
  const choiceOf = async () => ok(await call(a, 'GET', '/v1/agents/scout/crew/menu'), 'the crew menu').choice;
  const limitOf = async () => ok(await call(a, 'GET', '/v1/agents/scout/purchase-limit'), 'the purchase limit');
  const fresh = { choice: await choiceOf(), limit: await limitOf() };
  ok(await call(a, 'PUT', '/v1/agents/scout/crew/llm', { choice: { kind: 'profile', profile: 'coding' } }), 'the crew\'s model');
  ok(await call(a, 'PUT', '/v1/agents/scout/purchase-limit', { per_day: 7, currency: 'EUR' }), 'the purchase limit');
  assert((await choiceOf())?.scope === 'agent' && !sameJson(await limitOf(), fresh.limit), 'both are set');
  ok(await call(a, 'DELETE', '/v1/agents/scout'), 'the removal');
  scout = await connect('scout', ['ai:use', 'memory:read']);
  assert(sameJson(await choiceOf(), fresh.choice), `no crew model of the removed agent: ${JSON.stringify(await choiceOf())}`);
  assert(sameJson(await limitOf(), fresh.limit), `no purchase limit of the removed agent: ${JSON.stringify(await limitOf())}`);
  ok(await complete(scout), 'a call of the new agent');
  same(heard(first), [OWN_KEY], 'the new agent');
  ok(await complete(a), 'a call of the owner');
  same(heard(first), [OWN_KEY], 'the owner\'s own key stays');
});

await test('P1. over MCP, a confirmed proposal does not replace what the owner changed after it; its new proposal applies', async () => {
  const allowOf = async () => JSON.stringify(ok(await call(a, 'GET', '/v1/ai/policy'), 'the rules').policy.allow);
  const wanted = { policy: { mode: 'custom', allow: ['openai-compatible:agents/choice'] } };
  const p = await tool(admin, 'aimeat_ai_policy_set', wanted);
  assert(typeof p.confirm_token === 'string', `the proposal: ${JSON.stringify(p).slice(0, 300)}`);
  ok(await call(a, 'PUT', '/v1/ai/policy', { policy: { mode: 'custom', allow: ['openai-compatible:box/model'] } }), 'the owner\'s change');
  const late = await tool(admin, 'aimeat_ai_policy_set', { ...wanted, confirm_token: p.confirm_token });
  assert(late.refused?.code === 'CHANGED_SINCE_PROPOSAL' && typeof late.confirm_token === 'string', `the late confirmation: ${JSON.stringify(late).slice(0, 400)}`);
  assert(await allowOf() === '["openai-compatible:box/model"]', `the owner's rules stay: ${await allowOf()}`);
  const again = await tool(admin, 'aimeat_ai_policy_set', { ...wanted, confirm_token: late.confirm_token });
  assert(again.mode === 'applied', `the new proposal: ${JSON.stringify(again).slice(0, 300)}`);
  assert(await allowOf() === '["openai-compatible:agents/choice"]', `the agent's rules apply: ${await allowOf()}`);
});

await test('P2. an administrator agent\'s REST change is a proposal, and its confirmation is what the owner reads', async () => {
  const modeOf = async () => ok(await call(a, 'GET', '/v1/ai/policy'), 'the rules').policy.mode as string;
  const body = { policy: { mode: 'open' } };
  const p = ok(await call(admin, 'PUT', '/v1/ai/policy', body), 'the proposal');
  assert(p.mode === 'proposal' && typeof p.confirm_token === 'string', `a proposal: ${JSON.stringify(p).slice(0, 300)}`);
  assert(await modeOf() === 'custom', 'nothing applied yet');
  assert(ok(await call(admin, 'PUT', '/v1/ai/policy', { ...body, confirm_token: p.confirm_token }), 'the confirmation').mode === 'applied', 'applied');
  assert(await modeOf() === 'open', 'the owner reads the change');
});

await test('P3. the list the owner set for one agent stays through the page\'s save and an agent\'s change, and is cleared by name', async () => {
  const change = async (policy: Record<string, unknown>) => {
    const p = await tool(admin, 'aimeat_ai_policy_set', { policy });
    assert(p.mode === 'proposal', `a proposal: ${JSON.stringify(p).slice(0, 300)}`);
    const done = await tool(admin, 'aimeat_ai_policy_set', { policy, confirm_token: p.confirm_token });
    assert(done.mode === 'applied', `the confirmation: ${JSON.stringify(done).slice(0, 300)}`);
    return p.proposed;
  };
  // The agent names the model: a call with no model gets one the list allows instead of a refusal.
  const ask = () => call(scout, 'POST', '/v1/ai/complete', { prompt: 'Say one word.', provider: 'box', model: 'box/model' });
  ok(await ask(), 'the agent before');
  ok(await call(a, 'PUT', '/v1/ai/policy', { policy: { mode: 'open', agents: { scout: { allow: ['openai-compatible:other/model'] } } } }), 'the list');
  const listed = await ask();
  expectRefusal(listed, 403, 'AI_MODEL_NOT_ALLOWED');
  // The page: the switches and the mode, with the time of the policy it read.
  const read = ok(await call(a, 'GET', '/v1/ai/policy'), 'the rules').policy;
  ok(await call(a, 'PUT', '/v1/ai/policy', { policy: { mode: 'open', appliesTo: read.appliesTo, apps: read.apps, agents: read.agents }, if_updated_at: read.updatedAt }), 'the page\'s save');
  const afterPage = await ask();
  expectRefusal(afterPage, 403, 'AI_MODEL_NOT_ALLOWED');
  const late = await call(a, 'PUT', '/v1/ai/policy', { policy: { mode: 'open', agents: {} }, if_updated_at: read.updatedAt });
  expectRefusal(late, 409, 'VERSION_CONFLICT');
  // An agent's change that names no list for a single agent, over MCP.
  assert(!!(await change({ mode: 'open', appliesTo: { owner: false } })).agents.scout, 'the proposal shows the list that stays');
  const afterAgent = await ask();
  expectRefusal(afterAgent, 403, 'AI_MODEL_NOT_ALLOWED');
  const bad = await tool(admin, 'aimeat_ai_policy_set', { policy: { mode: 'open', agents: { scout: ['openai-compatible:box/model'] } } });
  assert(/^AI_POLICY_INVALID: .*agents\.scout must be/.test(bad._raw ?? ''), `the refusal names the entry: ${JSON.stringify(bad).slice(0, 300)}`);
  await change({ mode: 'open', agents: {} });
  ok(await ask(), 'the agent after its list is cleared');
});

await test('P4. over MCP, a confirmed change of an agent does not replace what the owner changed after it', async () => {
  const about = async () => (ok(await call(a, 'GET', '/v1/agents'), 'the agents').agents as any[]).find(x => x.name === 'scout')?.description as string;
  const wanted = { agent_name: 'scout', description: 'Writes poems.' };
  const p = await tool(admin, 'aimeat_operator_agent_configure', wanted);
  assert(typeof p.confirm_token === 'string', `the proposal: ${JSON.stringify(p).slice(0, 300)}`);
  ok(await call(a, 'PATCH', '/v1/agents/scout/description', { description: 'Reads maps.' }), 'the owner\'s change');
  const late = await tool(admin, 'aimeat_operator_agent_configure', { ...wanted, confirm_token: p.confirm_token });
  assert(late.refused?.code === 'CHANGED_SINCE_PROPOSAL' && typeof late.confirm_token === 'string', `the late confirmation: ${JSON.stringify(late).slice(0, 400)}`);
  assert(await about() === 'Reads maps.', `the owner's words stay: ${await about()}`);
  const again = await tool(admin, 'aimeat_operator_agent_configure', { ...wanted, confirm_token: late.confirm_token });
  assert(again.mode === 'applied', `the new proposal: ${JSON.stringify(again).slice(0, 300)}`);
  assert(await about() === 'Writes poems.', `the agent's words apply: ${await about()}`);
});

await test('D1. a decision model key set and removed is on the owner\'s account events, with who did it and never the key', async () => {
  const DECIDE_KEY = 'ts-e2e-decision-key-hosts';
  const own = { title: 'Mine', kind: 'hosted', url: 'https://decider.example/v1/systemone', model: 'mine-1', auth: { type: 'key' }, api_key: DECIDE_KEY };
  ok(await call(a, 'PUT', '/v1/ai/decide/settings', { api_key: DECIDE_KEY }), 'the TypeSafe key');
  ok(await call(admin, 'DELETE', '/v1/ai/decide/settings/key'), 'its removal, by the agent');
  ok(await call(a, 'PUT', '/v1/ai/decide/providers/mine', own), 'a decision provider with a key');
  ok(await call(a, 'DELETE', '/v1/ai/decide/providers/mine'), 'its removal');
  const events = (ok(await call(a, 'GET', '/v1/account/events?limit=100'), 'the events').events as any[]).filter(e => e.kind === 'ai_key_changed');
  const rows = events.map(e => e.data).filter(d => String(d.provider).startsWith('decide'))
    .map(d => `${d.action} ${d.provider}${d.by ? ` by ${String(d.by).split('#')[0]}` : ''}`).sort();
  assert(sameJson(rows, ['removed decide by steward', 'removed decide:mine', 'set decide', 'set decide:mine']), `the rows: ${JSON.stringify(rows)}`);
  assert(!JSON.stringify(events).includes(DECIDE_KEY), 'no key in an event');
});

await test('D2. a decision provider\'s saved key does not go to a new address until its owner allows it, and the answers say why', async () => {
  const JUDGE_KEY = 'ts-e2e-judge-key-hosts';
  for (const s of [first, second]) {
    s.reset();
    s.setDefault('other', r => ({ kind: 'json', body: {
      model: 'judge-1', usage: { input_tokens: 10, output_tokens: 2 },
      answers: Object.fromEntries(Object.keys((r.json?.questions ?? {}) as object).map(id => [id, { type: 'noul', noul: 0.9 }])),
    } }));
  }
  const heardBy = (s: FakeAiProvider): string[] => {
    const keys = s.requestsFor('other').map(r => (r.headers.authorization ?? '').replace('Bearer ', ''));
    s.reset();
    return keys;
  };
  const judge = (s: FakeAiProvider, path = '/v1/systemone', over: Record<string, unknown> = {}) => call(a, 'PUT', '/v1/ai/decide/providers/judge',
    { title: 'Judge', kind: 'local', url: `http://${hostOf(s)}${path}`, model: 'judge-1', auth: { type: 'key' }, ...over });
  const setJudgeKey = (token: string, body: Record<string, unknown>) => call(token, 'PUT', '/v1/ai/decide/providers/judge/key', body);
  let n = 0;
  // A state of its own each time, so no answer comes from the cache.
  const ask = (token: string) => call(token, 'POST', '/v1/ai/decide', { provider: 'judge', state: { round: `${stamp}-${n++}` }, questions: { fits: { type: 'noul', instructions: 'Does it fit?' } } });

  ok(await judge(first, '/v1/systemone', { api_key: JUDGE_KEY }), 'the provider with a key');
  ok(await ask(a), 'a decision');
  ok(await judge(first, '/v2/systemone'), 'a new path');
  ok(await ask(scout), 'a decision of the agent on the new path');
  same(heardBy(first), [JUDGE_KEY, JUDGE_KEY], 'the first address');

  const moved = ok(await judge(second), 'the new address').provider;
  assert(moved.auth.has_key === false && moved.auth.key_held?.sends_to?.[0] === hostOf(second) && moved.auth.key_held.given_for[0] === hostOf(first),
    `the answer: ${JSON.stringify(moved.auth)}`);
  const refused = await ask(a);
  expectRefusal(refused, 400, 'NO_API_KEY');
  assert(refused.body.error?.details?.reason === 'KEY_HELD', `why: ${JSON.stringify(refused.body.error)}`);
  const byAgent = await ask(scout);
  expectRefusal(byAgent, 400, 'NO_API_KEY');
  same(heardBy(second), [], 'the new address');

  // The settings answer, over MCP too: this agent's decisions go to the judge by the owner's default.
  ok(await call(a, 'PUT', '/v1/ai/decide/settings', { provider: 'judge' }), 'the default');
  const told = await tool(scout, 'aimeat_decide_settings', {});
  const row = (told.providers?.providers ?? []).find((p: any) => p.id === 'judge');
  assert(row?.auth?.key_held?.own === true && told.available === false && String(told.unavailable_reason).includes(hostOf(second)),
    `the tool: ${JSON.stringify({ auth: row?.auth, available: told.available, reason: told.unavailable_reason })}`);

  const byScout = await call(scout, 'PUT', '/v1/ai/decide/providers/judge/key', { confirm_hosts: [hostOf(second)] });
  expectRefusal(byScout, 403, 'ACCESS_DENIED');
  expectRefusal(await setJudgeKey(b, { confirm_hosts: [hostOf(second)] }), 404, 'NOT_FOUND');
  expectRefusal(await setJudgeKey(a, { confirm_hosts: [hostOf(first)] }), 409, 'KEY_HOSTS_CHANGED');
  assert(ok(await setJudgeKey(a, { confirm_hosts: [hostOf(second)] }), 'the confirmation').confirmed === true, 'confirmed');
  ok(await ask(scout), 'a decision at the new address');
  same(heardBy(second), [JUDGE_KEY], 'the new address');
  assert(ok(await call(a, 'GET', '/v1/ai/decide/settings'), 'the settings').available === true, 'the model is usable');

  // Going back, a key saved again is the other way on.
  ok(await judge(first), 'the first address again');
  ok(await setJudgeKey(a, { api_key: `${JUDGE_KEY}-2` }), 'a new key');
  ok(await ask(a), 'a decision on the new key');
  same(heardBy(first), [`${JUDGE_KEY}-2`], 'the first address');
  ok(await call(a, 'DELETE', '/v1/ai/decide/providers/judge'), 'the removal');
});

await test('K6. the notebook says why a held key is not used, and removing its provider leaves the event of the removed key', async () => {
  const KEY = 'sk-e2e-second-owner-key';
  const removedKeys = async () => (ok(await call(b, 'GET', '/v1/account/events?limit=100'), 'the events').events as any[])
    .filter(e => e.kind === 'ai_key_changed' && e.data.action === 'removed');
  const sort = () => call(b, 'POST', '/v1/librarian/classify', { text: 'Buy oat milk.' });
  ok(await save(b, provider(first)), 'the provider');
  ok(await setKey(b, { api_key: KEY }), 'the key');
  await sort();
  const paid = heard(first);
  assert(paid.length > 0 && paid.every(k => k === KEY), `the notebook runs on the key: ${JSON.stringify(paid)}`);

  ok(await save(b, provider(second)), 'the new address');
  const refused = await sort();
  expectRefusal(refused, 400, 'NO_OPENROUTER_KEY');
  assert(refused.body.error?.details?.reason === 'KEY_HELD', `why: ${JSON.stringify(refused.body.error)}`);
  same(heard(second), [], 'the new address');

  same((await removedKeys()).map(e => e.data.provider), [], 'no key is removed yet');
  ok(await call(b, 'DELETE', '/v1/ai/providers/box'), 'the removal of the provider');
  const rows = await removedKeys();
  assert(rows.length === 1 && rows[0].data.provider === 'box' && rows[0].data.title === 'My box', `the event: ${JSON.stringify(rows)}`);
  assert(!JSON.stringify(rows).includes(KEY), 'no key in an event');
});

await test('K7. over MCP and through the connector\'s tool, an agent that administers the account allows the address; one without the permission does not', async () => {
  ok(await save(a, provider(second)), 'the second address');
  const { key_held: held } = (await boxOf(a)).auth;
  assert(held?.own === true, `the key is held: ${JSON.stringify(held)}`);
  const byScout = await tool(scout, 'aimeat_ai_provider_key_allow', { provider: 'box', hosts: held.sends_to });
  assert(byScout.confirmed === undefined, `the agent without the permission: ${JSON.stringify(byScout)}`);
  const wrong = await tool(admin, 'aimeat_ai_provider_key_allow', { provider: 'box', hosts: ['other.example'] });
  assert(/^KEY_HOSTS_CHANGED/.test(wrong._raw ?? ''), `another address: ${JSON.stringify(wrong)}`);
  expectRefusal(await complete(a), 400, 'NO_API_KEY');
  same(heard(second), [], 'the second address');

  const done = await tool(admin, 'aimeat_ai_provider_key_allow', { provider: 'box', hosts: held.sends_to });
  assert(done.confirmed === true, `the confirmation: ${JSON.stringify(done)}`);
  ok(await complete(a), 'a call of the owner');
  same(heard(second), [OWN_KEY], 'the second address');

  // The connector's handler, run as itself against this node.
  ok(await save(a, provider(first)), 'the first address');
  const def = aiModelCliTools.find(t => t.name === 'aimeat_ai_provider_key_allow')!;
  const client = { put: async (path: string, body: unknown) => (await call(admin, 'PUT', path, body)).body };
  const { sends_to: hosts } = (await boxOf(a)).auth.key_held;
  const cli = await def.handler({ client } as never, { provider: 'box', hosts }) as any;
  assert(cli?.data?.confirmed === true, `the connector's tool: ${JSON.stringify(cli)}`);
  ok(await complete(a), 'a call of the owner');
  same(heard(first), [OWN_KEY], 'the first address');
});

await test('K8. an app reads that the owner\'s key is held and learns no agent\'s name', async () => {
  ok(await call(a, 'PUT', '/v1/agents/scout/ai-keys', { providers: { box: { api_key: SCOUT_KEY } } }), 'the agent\'s key');
  const app = await appGrantToken({ name: alice, token: a }, `keyhosts${stamp}.html`, 'ai:use',
    '<!doctype html><html><head><title>key hosts</title></head><body>probe</body></html>', BASE);
  ok(await save(a, provider(first, { baseUrl: 'https://third.example/v1' })), 'a third address');
  assert(sameJson((await boxOf(a)).auth.key_held?.agents, ['scout']), 'the owner reads which agent\'s key is held');
  const seen = await boxOf(app);
  assert(seen.auth.key_held?.own === true && sameJson(seen.auth.key_held.agents, []), `the app: ${JSON.stringify(seen.auth)}`);
  assert(!JSON.stringify(seen).includes('scout'), 'no agent is named to an app');
  assert(!JSON.stringify(await tool(app, 'aimeat_ai_providers', {})).includes('scout'), 'nor over MCP');
});

await test('K9. an address an agent wrote into a provider\'s record or the older settings record gets no key before the owner allows it', async () => {
  const carol = `carol${stamp}`, KEY = 'sk-e2e-third-owner-key';
  await registerOwner(BASE, carol);
  const c = (await ownerSignIn(BASE, carol)).body.data.token as string;
  const courier = (await connectAgentByDevice(BASE, { owner: carol, ownerToken: c, name: 'courier', scopes: ['memory:read', 'memory:write', 'memory:write-reserved', 'memory:write-as-owner'] })).token;
  ok(await save(c, provider(first)), 'the provider');
  ok(await setKey(c, { api_key: KEY }), 'the key');
  ok(await complete(c), 'a call');
  same(heard(first), [KEY], 'the address the owner saved');

  const write = async (key: string, value: unknown) => {
    const r = await call(courier, 'POST', '/v1/memory', { key, value, visibility: 'private', owner_scope: true });
    assert(r.body?.ok === true, `the agent's write of ${key}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const read = ok(await call(c, 'GET', `/v1/memory/${key}`), `the owner reads ${key}`).value;
    assert(read.baseUrl === second.baseUrl, `the record names the new address: ${JSON.stringify(read)}`);
  };
  await write('ai.providers.box', { id: 'box', ...provider(second) });
  expectRefusal(await complete(c), 400, 'NO_API_KEY');
  same(heard(second), [], 'the new address');
  // The settings record from before AI providers: the provider made of it needs no key at this address,
  // so its call arrives, and it brings no key of the owner's.
  await write('openrouter.settings', { provider: 'custom', baseUrl: second.baseUrl, model: 'box/model' });
  ok(await call(c, 'POST', '/v1/ai/complete', { prompt: 'Say one word.', provider: 'custom' }), 'a call to the older record\'s provider');
  same(heard(second), [''], 'the new address, from the older record');

  const held = (await boxOf(c)).auth.key_held;
  assert(held?.own === true && sameJson(held.given_for, [hostOf(first)]) && sameJson(held.sends_to, [hostOf(second)]), `the owner is asked: ${JSON.stringify(held)}`);
  ok(await setKey(c, { confirm_hosts: held.sends_to }), 'the owner allows it');
  ok(await complete(c), 'a call');
  same(heard(second), [KEY], 'the new address');
});

await first.close();
await second.close();
finish();
