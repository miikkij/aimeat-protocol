/**
 * @file test/e2e-ai-app-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the list of apps that may use the owner's AI (`app_allowlist`) through
 *   aimeat_operator_ai_config, on its three surfaces: POST /v1/ai/config, the node MCP tool and the CLI
 *   handler (services/operator-ai/operator-ai-config.ts; security review portion 31, D3). A real provider on
 *   loopback answers the calls, so "the app may" is an answer and "it may not" is the refusal:
 *   - an app outside the list is refused, and the refusal names the page and the tool that change it;
 *   - the owner's agent reads the list, proposes it with the app added and applies it, and the app runs;
 *   - a list saved after the proposal is not replaced by the older proposal;
 *   - null removes the list, an empty list stops every app, and a wrong list is refused with nothing saved;
 *   - an agent without memory:write-reserved, and another owner's agent, change nothing;
 *   - the applied change is on the owner's account feed, by the agent's name.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ai-app-list
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 31, D3).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { chatJson, startFakeAiProvider, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const STAMP = Date.now().toString(36).slice(-6);
const TOOL = 'aimeat_operator_ai_config';
const WORDS = ['memory:read', 'memory:write', 'memory:write-reserved', 'memory:write-as-owner'];

type Body = Record<string, unknown>;
const send = (method: string, path: string, token: string, body?: Body) => json(path, {
  method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
});
/** Run the CLI dispatch handler of the tool as `token`. */
async function cli(token: string, input: Body): Promise<any> {
  const def = CONNECT_CLI_TOOLS.find(t => t.name === TOOL);
  assert(def?.name === TOOL, `${TOOL} is not in the CLI dispatch table`);
  return def.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input);
}

let provider: FakeAiProvider | null = null;
let alice: { name: string; token: string }, bob: { name: string; token: string };
let carol: McpAgent, dave: McpAgent, erin: McpAgent;
let mcp: McpSession;

/** One AI call that says which app makes it. */
const askAs = (app: string) => send('POST', '/v1/ai/complete', alice.token, { prompt: 'hello', app_id: app });
const listOf = async (token = alice.token): Promise<unknown> => {
  const r = await send('GET', '/v1/ai/settings', token);
  assert(r.status === 200, `the settings: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data.app_allowlist;
};
const same = (got: unknown, want: unknown, what: string) => assert(sameJson(got, want), `${what}: ${JSON.stringify(got)}`);
const runs = async (app: string) => {
  const r = await askAs(app);
  assert(r.status === 200 && r.body.data.content === 'Good morning.', `${app}: ${r.status} ${JSON.stringify(r.body)}`);
};

console.log('\n=== The apps that may use the owner\'s AI E2E ===\n');

try {
  await test('Setup: alice with a provider on loopback, her agents carol and dave, and bob with his agent erin', async () => {
    provider = await startFakeAiProvider(0);
    provider.setDefault('chat', chatJson('Good morning.'));
    alice = await registerOwner(BASE, `alice${STAMP}`);
    bob = await registerOwner(BASE, `bob${STAMP}`);
    carol = await makeAgent(BASE, alice, WORDS, `carol${STAMP}`);
    dave = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], `dave${STAMP}`);
    erin = await makeAgent(BASE, bob, WORDS, `erin${STAMP}`);
    mcp = await openSession(BASE, carol.token, 'the ai app list');
    const own = await send('PUT', '/v1/ai/providers/mybox', alice.token, {
      title: 'My box', type: 'openai-compatible', baseUrl: provider.baseUrl, auth: { type: 'none' },
      capabilities: { text: { enabled: true, model: 'reply', pool: true } },
    });
    assert(own.status === 200, `the provider: ${own.status} ${JSON.stringify(own.body)}`);
    const routed = await send('PUT', '/v1/ai/routing', alice.token, { routing: { defaults: { text: ['mybox'] }, rules: { onlyTested: false } } });
    assert(routed.status === 200, `the routing: ${routed.status} ${JSON.stringify(routed.body)}`);
  });

  await test('1. Without a list every app may use the AI, and the tool says there is no list', async () => {
    await runs('notes');
    const read = await callTool(mcp, TOOL, {});
    assert(!read.isError && read.data.current.app_allowlist === null, `the tool: ${read.text}`);
  });

  await test('2. REST: the agent proposes a list, nothing changes; with the token it applies', async () => {
    const offered = await send('POST', '/v1/ai/config', carol.token, { app_allowlist: ['notes'] });
    assert(offered.status === 200 && offered.body.data.mode === 'proposal', `the proposal: ${offered.status} ${JSON.stringify(offered.body)}`);
    same(offered.body.data.diff, { app_allowlist: { from: null, to: ['notes'] } }, 'the diff');
    same(await listOf(), null, 'the list after a proposal');
    await runs('maps');
    const done = await send('POST', '/v1/ai/config', carol.token, { app_allowlist: ['notes'], confirm_token: offered.body.data.confirm_token });
    assert(done.status === 200 && done.body.data.mode === 'applied', `the apply: ${done.status} ${JSON.stringify(done.body)}`);
    same(await listOf(), ['notes'], 'the list');
    await runs('notes');
  });

  await test('3. An app outside the list is refused, and the refusal names the page and the tool', async () => {
    const no = await askAs('maps');
    expectRefusal(no, 403, 'APP_NOT_ALLOWED');
    const said = String(no.body.error.message);
    assert(said.includes('AI models page') && said.includes(TOOL), `the refusal: ${said}`);
  });

  await test('4. Node MCP: the agent reads the list, adds the refused app, and the app runs', async () => {
    const read = await callTool(mcp, TOOL, {});
    same(read.data.current?.app_allowlist, ['notes'], 'the list on the tool');
    const offered = await callTool(mcp, TOOL, { app_allowlist: ['notes', 'maps'] });
    assert(!offered.isError && offered.data.mode === 'proposal', `the proposal: ${offered.text}`);
    const done = await callTool(mcp, TOOL, { app_allowlist: ['notes', 'maps'], confirm_token: offered.data.confirm_token });
    assert(!done.isError && done.data.mode === 'applied', `the apply: ${done.text}`);
    same(await listOf(), ['notes', 'maps'], 'the list');
    await runs('maps');
  });

  await test('5. A list the owner saved after the proposal stays, and the answer is a new proposal', async () => {
    const offered = await callTool(mcp, TOOL, { app_allowlist: ['notes', 'maps', 'mail'] });
    assert(offered.data.mode === 'proposal', `the proposal: ${offered.text}`);
    const own = await send('POST', '/v1/ai/settings', alice.token, { app_allowlist: ['maps'] });
    assert(own.status === 200, `alice's save: ${own.status} ${JSON.stringify(own.body)}`);
    const late = await callTool(mcp, TOOL, { app_allowlist: ['notes', 'maps', 'mail'], confirm_token: offered.data.confirm_token });
    assert(late.data.refused?.code === 'CHANGED_SINCE_PROPOSAL' && late.data.mode === 'proposal', `the late apply: ${late.text}`);
    same(await listOf(), ['maps'], 'alice\'s list');
    expectRefusal(await askAs('notes'), 403, 'APP_NOT_ALLOWED');
  });

  await test('6. CLI: an empty list stops every app, and null removes the list', async () => {
    for (const [list, check] of [
      [[], async () => expectRefusal(await askAs('maps'), 403, 'APP_NOT_ALLOWED')],
      [null, () => runs('maps')],
    ] as const) {
      const offered = await cli(carol.token, { app_allowlist: list });
      assert(offered.ok === true && offered.data.mode === 'proposal', `the proposal of ${JSON.stringify(list)}: ${JSON.stringify(offered)}`);
      const done = await cli(carol.token, { app_allowlist: list, confirm_token: offered.data.confirm_token });
      assert(done.ok === true && done.data.mode === 'applied', `the apply of ${JSON.stringify(list)}: ${JSON.stringify(done)}`);
      same(await listOf(), list, 'the list');
      await check();
    }
  });

  await test('7. A wrong list is refused and nothing is saved', async () => {
    for (const wrong of ['notes', ['notes', 7], ['notes', '   ']]) {
      const r = await send('POST', '/v1/ai/config', carol.token, { app_allowlist: wrong });
      assert(r.status === 400, `${JSON.stringify(wrong)}: ${r.status} ${JSON.stringify(r.body)}`);
      same(await listOf(), null, `the list after ${JSON.stringify(wrong)}`);
    }
  });

  await test('8. An agent without memory:write-reserved, and another owner\'s agent, do not change alice\'s list', async () => {
    expectRefusal(await send('POST', '/v1/ai/config', dave.token, { app_allowlist: [] }), 403, 'SCOPE_DENIED');
    // erin's proposal is about bob's settings, which is all her token reaches.
    const offered = await send('POST', '/v1/ai/config', erin.token, { app_allowlist: ['mail'] });
    assert(offered.status === 200 && offered.body.data.mode === 'proposal', `erin: ${offered.status} ${JSON.stringify(offered.body)}`);
    const done = await send('POST', '/v1/ai/config', erin.token, { app_allowlist: ['mail'], confirm_token: offered.body.data.confirm_token });
    assert(done.status === 200 && done.body.data.mode === 'applied', `erin's apply: ${done.status} ${JSON.stringify(done.body)}`);
    same(await listOf(bob.token), ['mail'], 'bob\'s list');
    same(await listOf(), null, 'alice\'s list');
  });

  await test('9. The owner in person proposes and confirms the list on the route, and the page\'s save still works', async () => {
    const offered = await send('POST', '/v1/ai/config', alice.token, { app_allowlist: ['notes'], daily_budget_usd: 3 });
    assert(offered.status === 200 && offered.body.data.mode === 'proposal', `the proposal: ${offered.status} ${JSON.stringify(offered.body)}`);
    const done = await send('POST', '/v1/ai/config', alice.token, { app_allowlist: ['notes'], daily_budget_usd: 3, confirm_token: offered.body.data.confirm_token });
    assert(done.status === 200 && done.body.data.mode === 'applied', `the apply: ${done.status} ${JSON.stringify(done.body)}`);
    same(await listOf(), ['notes'], 'the list');
    const read = await send('GET', '/v1/ai/settings', alice.token);
    const saved = await send('POST', '/v1/ai/settings', alice.token, { app_allowlist: null, if_version: read.body.data.version });
    assert(saved.status === 200, `the page's save: ${saved.status} ${JSON.stringify(saved.body)}`);
    same(await listOf(), null, 'the list');
  });

  await test('10. Each applied change is on alice\'s account feed, and the agent\'s ones name the agent', async () => {
    const r = await send('GET', '/v1/account/events?limit=100', alice.token);
    assert(r.status === 200, `the feed: ${r.status} ${JSON.stringify(r.body)}`);
    const changes = (r.body.data.events as { kind: string; data?: { changed?: string; by?: string } }[]).filter(e => e.kind === 'ai_settings_changed');
    const byCarol = changes.filter(e => e.data?.by === carol.gaii);
    same(byCarol.map(e => e.data?.changed), ['allowlist', 'allowlist', 'allowlist', 'allowlist'], 'carol\'s changes');
    assert(changes.some(e => !e.data?.by && e.data?.changed === 'budget, allowlist'), `alice's own change: ${JSON.stringify(changes)}`);
  });
} finally {
  await (provider as FakeAiProvider | null)?.close();
}

finish();
