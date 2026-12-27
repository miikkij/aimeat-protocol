/**
 * @file test/e2e-agent-acts-alone-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent that holds the permission of an area does the owner's acts there alone
 *   (Jouni, 2026-12-25): the acts on the account's secrets, outside apps, spending, balancing tests and
 *   memberships. Per item: the agent WITH the permission does the act on REST and over MCP, the change
 *   is read back as the owner, and the owner's feed names the agent; everyone the act is not for is
 *   refused with the exact code and the state is unchanged.
 *     1. a secret's address (secrets:manage): moved and removed; an app grant gives a first address only;
 *     2. the question of an extension that asks for a secret (secrets:manage): read, allowed, declined;
 *        never by the agent whose own call asked it;
 *     3. the question of another account's capability on the owner's outside app (account:security):
 *        read, allowed, declined, withdrawn; never by the agent whose own call asked it, by the outside
 *        app, or by the account that asks;
 *     4. another agent's daily purchase limit (commerce:buy and agent:permissions-add): up to the
 *        agent's own limit in that currency, never its own limit;
 *     5. the operator's two acts on one person's connector (operator:admin): on this node the switch
 *        agents.operator_anchors is off, so the agent meets the switch and an agent without the
 *        permission meets the permission. The acts themselves are in e2e-operator-anchor.ts;
 *     6. "only the owner approves this test" (compliance:write): switched on, never off;
 *     7. an invitation to an organism (organism:write): the owner becomes the member, not the agent.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-acts-alone-account
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, items E2.1 to E2.7).
 */
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { appGrantToken, installExtension } from './helpers/purpose-kit.js';
import { TunnelClient } from './helpers/tunnel-harness.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const stamp = String(Date.now()).slice(-8);
const enc = encodeURIComponent;

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: Method, path: string, token: string, body?: unknown): Promise<{ status: number; body: Body }> =>
  json(path, { method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const short = (v: unknown) => JSON.stringify(v)?.slice(0, 400);
/** The answer's data, or a failure that says which call was refused and how. */
async function ok(method: Method, path: string, token: string, body?: unknown, status = 200): Promise<Body> {
  const r = await call(method, path, token, body);
  assert(r.status === status, `${method} ${path}: ${r.status} ${short(r.body?.error ?? r.body)}`);
  return r.body.data;
}
async function tool(session: McpSession, name: string, args: Body): Promise<Body> {
  const r = await callTool(session, name, args);
  assert(!r.isError, `${name} ${short(args)}: ${r.text.slice(0, 300)}`);
  return r.data;
}
async function refusedTool(session: McpSession, name: string, args: Body, code: string): Promise<void> {
  const r = await callTool(session, name, args);
  assert(r.isError && r.text.includes(code), `${name} ${short(args)} is refused ${code}: ${r.text.slice(0, 300)}`);
}
/** The owner's feed says that `agent` did `act`, about `what`. */
async function onFeed(owner: RegisteredOwner, agent: McpAgent, act: string, what: string): Promise<void> {
  const events = (await ok('GET', '/v1/account/events?limit=200', owner.token)).events as Body[];
  const line = events.find(e => e.kind === 'agent_acted_for_you' && e.data?.by === agent.name && e.data?.act === act && String(e.data?.what ?? '').includes(what));
  assert(line?.data?.by === agent.name, `no feed line of ${agent.name} for ${act} ${what}: ${short(events.filter(e => e.kind === 'agent_acted_for_you').map(e => e.data))}`);
}

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
/** Alice's agents: `keeper` and `other` hold what item 1 to 3 ask, `plain` holds none of it. */
let keeper!: McpAgent, other!: McpAgent, plain!: McpAgent, bobs!: McpAgent;
let keeperMcp!: McpSession, plainMcp!: McpSession;
let appToken = '';

console.log('\n=== An agent does the owner\'s acts on the account alone ===\n');

await test('Setup: an operator, alice with three agents and an app, bob with one agent', async () => {
  op = await setupOperator(BASE, ADMIN_PW, `acop${stamp}`);
  alice = await registerOwner(BASE, `acalice${stamp}`);
  bob = await registerOwner(BASE, `acbob${stamp}`);
  const words = ['secrets:manage', 'account:security', 'ext:invoke', 'exchange:write', 'memory:read'];
  keeper = await makeAgent(BASE, alice, words, `keeper${stamp}`);
  other = await makeAgent(BASE, alice, words, `other${stamp}`);
  plain = await makeAgent(BASE, alice, ['ext:invoke', 'exchange:write', 'memory:read', 'memory:write'], `plain${stamp}`);
  bobs = await makeAgent(BASE, bob, words, `bobs${stamp}`);
  keeperMcp = await openSession(BASE, keeper.token, 'acts-alone-keeper');
  plainMcp = await openSession(BASE, plain.token, 'acts-alone-plain');
  const scope = 'secrets:manage memory:read';
  appToken = await appGrantToken(alice, `acapp${stamp}.html`, scope, `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="${scope}"></head><body>app</body></html>`);
});

// ─── 1. A secret's address ───
console.log('\n1. A secret\'s address');

const secretRow = async (name: string): Promise<Body> =>
  ((await ok('GET', '/v1/secrets', alice.token)).secrets as Body[]).find(s => s.name === name) as Body;
const hostOf = async (name: string) => (await secretRow(name)).hosts.join(',');

await test('1a. The agent moves a secret\'s address and removes it, on REST and over MCP; the owner reads who did it', async () => {
  await ok('PUT', '/v1/secrets/K_MOVE', alice.token, { value: 'zz-move-zz', host: 'one.example' });
  const moved = await call('PATCH', '/v1/secrets/K_MOVE', keeper.token, { host: 'two.example' });
  assert(moved.status === 200, `move on REST: ${moved.status} ${short(moved.body?.error)}`);
  assert(!JSON.stringify(moved.body).includes('zz-move-zz'), 'the answer shows the value');
  const row = await secretRow('K_MOVE');
  assert(row.hosts.join(',') === 'two.example' && row.hostBinding?.by === keeper.gaii, `read back: ${short(row)}`);
  await onFeed(alice, keeper, 'secret_address_set', 'two.example');
  const mcp = await callTool(keeperMcp, 'aimeat_secret_host_set', { name: 'K_MOVE', host: 'three.example' });
  assert(!mcp.isError && !mcp.text.includes('zz-move-zz'), `move over MCP: ${mcp.text.slice(0, 300)}`);
  assert(await hostOf('K_MOVE') === 'three.example', `after MCP: ${await hostOf('K_MOVE')}`);
  await tool(keeperMcp, 'aimeat_secret_host_set', { name: 'K_MOVE', host: '' });
  assert(await hostOf('K_MOVE') === '', `removed over MCP: ${await hostOf('K_MOVE')}`);
  await onFeed(alice, keeper, 'secret_address_removed', 'K_MOVE');
  await ok('PATCH', '/v1/secrets/K_MOVE', keeper.token, { host: 'one.example' });
  await ok('PATCH', '/v1/secrets/K_MOVE', keeper.token, { host: null });
  assert(await hostOf('K_MOVE') === '', 'removed on REST');
});

await test('1b. REFUSED: an agent without secrets:manage, another owner\'s agent, and an app past the first address', async () => {
  await ok('PATCH', '/v1/secrets/K_MOVE', alice.token, { host: 'one.example' });
  expectRefusal(await call('PATCH', '/v1/secrets/K_MOVE', plain.token, { host: 'two.example' }), 403, 'SCOPE_DENIED');
  await refusedTool(plainMcp, 'aimeat_secret_host_set', { name: 'K_MOVE', host: 'two.example' }, 'SCOPE_DENIED');
  expectRefusal(await call('PATCH', '/v1/secrets/K_MOVE', bobs.token, { host: 'two.example' }), 404, 'SECRET_NOT_FOUND');
  expectRefusal(await call('PATCH', '/v1/secrets/K_MOVE', appToken, { host: 'two.example' }), 403, 'IN_PERSON_ONLY');
  expectRefusal(await call('PATCH', '/v1/secrets/K_MOVE', appToken, { host: null }), 403, 'IN_PERSON_ONLY');
  assert(await hostOf('K_MOVE') === 'one.example', `the address moved: ${await hostOf('K_MOVE')}`);
});

await test('1c. KEPT: an app still gives a secret its first address', async () => {
  await ok('PUT', '/v1/secrets/K_FIRST', alice.token, { value: 'zz-first-zz' });
  await ok('PATCH', '/v1/secrets/K_FIRST', appToken, { host: 'first.example' });
  assert(await hostOf('K_FIRST') === 'first.example', `first address: ${await hostOf('K_FIRST')}`);
});

// ─── 2. An extension asks for a secret ───
console.log('\n2. An extension asks for a secret');

// Nothing listens there: a call that is let through fails on the connection, one that is not never leaves.
const HOST = '127.0.0.1:9';
const EXT = `acext${stamp}`;
const MANIFEST = `extension: "1.0"
metadata:
  name: "${EXT}"
  version: "1.0.0"
  description: "Sends a secret to a shop service."
  author: "test"
required_apis:
  - memory
uses_secrets:
  - name: "K_ASK"
    hosts: ["${HOST}"]
    why: "to read the shop's orders"
actions:
  - id: probe
    description: "Call the service."
    method: POST
    path: "/v1/ext/${EXT}/probe"
    auth: required
    script: "actions/probe.js"
limits:
  memory_mb: 16
  timeout_ms: 5000
  max_api_calls: 5
`;
const PROBE_JS = `export default async function (ctx) {
  try { await ctx.fetch('http://${HOST}/orders', { method: 'GET', headers: { 'X-Api-Key': '{{secret:K_ASK}}' } }); return { failed: null }; }
  catch (err) { return { failed: err && err.message ? err.message : String(err) }; }
}`;
/** Bob's extension runs as `token` and answers whether the secret was held back. */
const heldBack = async (token: string): Promise<boolean> => {
  const out = await ok('POST', `/v1/ext/${EXT}/probe`, token, {});
  return String((out.result ?? out).failed).startsWith('SECRET_HOST:');
};
const questionPath = `/v1/secrets/K_ASK/approval?extension=${EXT}&host=${enc(HOST)}`;
const asked = async (): Promise<Body[]> => (await secretRow('K_ASK')).approvals as Body[];
const Q = { extension: EXT, host: HOST };

await test('2a. The agent reads the question and allows it on REST; the extension\'s next call goes through', async () => {
  await installExtension(bob.token, EXT, MANIFEST, { 'actions/probe.js': PROBE_JS });
  await ok('PUT', '/v1/secrets/K_ASK', alice.token, { value: 'zz-ask-zz' });
  assert(await heldBack(alice.token), 'the first call is held back and asks');
  const view = await ok('GET', questionPath, keeper.token);
  assert(view.installer === bob.name && view.approved_at === null && String(view.why).includes('orders'), `the question: ${short(view)}`);
  await ok('POST', '/v1/secrets/K_ASK/approvals', keeper.token, Q);
  const [entry] = await asked();
  assert(entry?.approvedAt && entry.approvedBy === keeper.gaii, `read back: ${short(entry)}`);
  assert(!(await heldBack(alice.token)), 'the allowed call is held back');
  await onFeed(alice, keeper, 'secret_use_allowed', EXT);
});

await test('2b. Over MCP the agent reads a question, declines it, and allows the next one', async () => {
  await ok('PUT', '/v1/secrets/K_ASK', alice.token, { value: 'zz-ask-zz-2' });
  assert(await heldBack(alice.token), 'asked again');
  const args = { name: 'K_ASK', ...Q };
  const view = await tool(keeperMcp, 'aimeat_secret_approval_withdraw', { ...args, action: 'read' });
  assert(JSON.stringify(view).includes(bob.name), `the question over MCP: ${short(view)}`);
  await tool(keeperMcp, 'aimeat_secret_approval_withdraw', { ...args, action: 'decline' });
  assert((await asked()).length === 0, 'the question is gone after a no');
  await onFeed(alice, keeper, 'secret_use_declined', EXT);
  assert(await heldBack(alice.token), 'asked a third time');
  await tool(keeperMcp, 'aimeat_secret_approval_withdraw', { ...args, action: 'allow' });
  assert((await asked())[0]?.approvedBy === keeper.gaii, `allowed over MCP: ${short(await asked())}`);
});

await test('2c. REFUSED: the agent whose own call asked never answers; another agent of the owner does', async () => {
  await ok('PUT', '/v1/secrets/K_ASK', alice.token, { value: 'zz-ask-zz-3' });
  assert(await heldBack(keeper.token), 'the keeper\'s own call asks');
  expectRefusal(await call('POST', '/v1/secrets/K_ASK/approvals', keeper.token, Q), 403, 'OWN_QUESTION');
  expectRefusal(await call('POST', '/v1/secrets/K_ASK/approvals/decline', keeper.token, Q), 403, 'OWN_QUESTION');
  await refusedTool(keeperMcp, 'aimeat_secret_approval_withdraw', { name: 'K_ASK', ...Q, action: 'allow' }, 'OWN_QUESTION');
  const [waiting] = await asked();
  assert(waiting && !waiting.approvedAt, `the question still waits: ${short(waiting)}`);
  await ok('POST', '/v1/secrets/K_ASK/approvals', other.token, Q);
  assert((await asked())[0]?.approvedBy === other.gaii, 'the other agent allowed it');
});

await test('2d. REFUSED: an agent without secrets:manage, an app and another owner\'s agent; the question waits', async () => {
  await ok('PUT', '/v1/secrets/K_ASK', alice.token, { value: 'zz-ask-zz-4' });
  assert(await heldBack(alice.token), 'asked again');
  for (const path of ['/v1/secrets/K_ASK/approvals', '/v1/secrets/K_ASK/approvals/decline']) {
    expectRefusal(await call('POST', path, plain.token, Q), 403, 'SCOPE_DENIED');
    expectRefusal(await call('POST', path, appToken, Q), 403, 'IN_PERSON_ONLY');
  }
  expectRefusal(await call('GET', questionPath, appToken), 403, 'IN_PERSON_ONLY');
  expectRefusal(await call('POST', '/v1/secrets/K_ASK/approvals', bobs.token, Q), 404, 'APPROVAL_NOT_FOUND');
  await refusedTool(plainMcp, 'aimeat_secret_approval_withdraw', { name: 'K_ASK', ...Q, action: 'allow' }, 'SCOPE_DENIED');
  const [waiting] = await asked();
  assert(waiting && !waiting.approvedAt, `the question still waits: ${short(waiting)}`);
  await ok('POST', '/v1/secrets/K_ASK/approvals', alice.token, Q);
  assert((await asked())[0]?.approvedBy === alice.ghii, 'KEPT: the owner answers in person');
});

// ─── 3. Another account's capability on the owner's outside app ───
console.log('\n3. Another account\'s capability on the owner\'s outside app');

const DESK = `acdesk${stamp}`;
const TOOLS = `actools${stamp}.html`;
let desk: TunnelClient | null = null;
let deskToken = '';
let cap = '';
const capQuery = () => `/v1/ecosystem-apps/${DESK}/capability-approval?capability=${enc(cap)}`;
const answers = `/v1/ecosystem-apps/${DESK}/capability-approvals`;
const runTool = (token: string) => call('POST', `/v1/apps/${bob.name}/${TOOLS}/webmcp/tools/t`, token, { input: {} });
const capRow = async (): Promise<Body | undefined> =>
  (((await ok('GET', '/v1/ecosystem-apps', alice.token)).ecosystem_apps as Body[]).find(a => a.app === DESK)?.capability_approvals as Body[] ?? []).find(a => a.capability === cap);
const asks = async (token: string) => expectRefusal(await runTool(token), 403, 'ECOSYSTEM_CAPABILITY_NEEDS_APPROVAL');

await test('3a. The agent reads the question and allows it on REST; the capability runs on the owner\'s app', async () => {
  const manifest = { app: DESK, scopes: ['memory:read'], capabilities: [{ id: 'act' }] };
  const hello = await json('/v1/ecosystem-apps/hello', { method: 'POST', body: JSON.stringify({ owner: alice.name, app: DESK, public_key: Buffer.from(DESK).toString('base64'), scopes: ['memory:read'], manifest }) });
  assert(hello.body.ok === true, `hello: ${short(hello.body)}`);
  await ok('POST', `/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, alice.token, { action: 'approve', scopes: ['memory:read'] });
  const signedIn = await json('/v1/ecosystem-apps/token', { method: 'POST', body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
  deskToken = signedIn.body.access_token;
  desk = await TunnelClient.connect(BASE, deskToken);
  desk.onInvoke(f => ({ ok: true, result: { ran: f.capability } }));
  cap = (await ok('POST', '/v1/capabilities', bob.token, {
    name: 'Desk act', summary: 'acts on a desk', callable: true, visibility: 'private',
    source: { type: 'ecosystem', ref: `eco:${DESK}:act`, version: '1.0.0' }, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
  }, 201)).id;
  const kept = await call('POST', '/v1/memory', bob.token, { key: `apps.${TOOLS}.tools`, visibility: 'public', value: { version: 1, tools: [{ name: 't', description: 'Acts', action_id: cap }] } });
  assert(kept.status === 201, `bob's tool: ${kept.status} ${short(kept.body?.error)}`);
  await asks(alice.token);
  const view = await ok('GET', capQuery(), keeper.token);
  assert(view.registrant === bob.name && view.action === 'act' && view.approved_at === null, `the question: ${short(view)}`);
  await ok('POST', answers, keeper.token, { capability: cap });
  assert((await capRow())?.approvedBy === keeper.gaii, `read back: ${short(await capRow())}`);
  const ran = await runTool(alice.token);
  assert(ran.status === 200 && ran.body.data?.result?.ran === 'act', `it runs: ${ran.status} ${short(ran.body?.error ?? ran.body?.data)}`);
  await onFeed(alice, keeper, 'outside_app_use_allowed', DESK);
});

await test('3b. Over MCP the agent withdraws it, declines the next question and allows the one after', async () => {
  const args = { app: DESK, capability: cap };
  await tool(keeperMcp, 'aimeat_ecosystem_app_revoke', { ...args, answer: 'withdraw' });
  assert(await capRow() === undefined, `withdrawn: ${short(await capRow())}`);
  await onFeed(alice, keeper, 'outside_app_use_withdrawn', DESK);
  await asks(alice.token);
  const view = await tool(keeperMcp, 'aimeat_ecosystem_app_revoke', { ...args, answer: 'read' });
  assert(JSON.stringify(view).includes(bob.name), `the question over MCP: ${short(view)}`);
  await tool(keeperMcp, 'aimeat_ecosystem_app_revoke', { ...args, answer: 'decline' });
  assert(await capRow() === undefined, 'declined: the question is gone');
  await onFeed(alice, keeper, 'outside_app_use_declined', DESK);
  await asks(alice.token);
  await refusedTool(keeperMcp, 'aimeat_ecosystem_app_revoke', { ...args, answer: 'allow', action: 'another' }, 'APPROVAL_CHANGED');
  assert(!(await capRow())?.approvedBy, 'an answer to another action allowed this one');
  await tool(keeperMcp, 'aimeat_ecosystem_app_revoke', { ...args, answer: 'allow', action: 'act', registrant: bob.name });
  assert((await capRow())?.approvedBy === keeper.gaii, `allowed over MCP: ${short(await capRow())}`);
  assert(((await ok('GET', '/v1/ecosystem-apps', alice.token)).ecosystem_apps as Body[]).some(a => a.app === DESK), 'the outside app itself was removed');
  await refusedTool(keeperMcp, 'aimeat_ecosystem_app_revoke', { app: DESK, capability: cap }, 'INVALID_INPUT');
  assert(((await ok('GET', '/v1/ecosystem-apps', alice.token)).ecosystem_apps as Body[]).some(a => a.app === DESK), 'half a question removed the outside app');
});

await test('3c. REFUSED: the agent whose own call asked, one without account:security, the outside app, an app and the account that asks', async () => {
  await ok('DELETE', `${answers}?capability=${enc(cap)}`, alice.token);
  await asks(keeper.token);
  for (const path of [answers, `${answers}/decline`]) {
    expectRefusal(await call('POST', path, keeper.token, { capability: cap }), 403, 'OWN_QUESTION');
    expectRefusal(await call('POST', path, plain.token, { capability: cap }), 403, 'ACCESS_DENIED');
    expectRefusal(await call('POST', path, deskToken, { capability: cap }), 403, 'ACCESS_DENIED');
    expectRefusal(await call('POST', path, appToken, { capability: cap }), 403, 'ACCESS_DENIED');
  }
  await refusedTool(keeperMcp, 'aimeat_ecosystem_app_revoke', { app: DESK, capability: cap, answer: 'allow' }, 'OWN_QUESTION');
  // The CLI lane (test/cli-lane.env) calls the route, whose gate answers ACCESS_DENIED for a missing permission.
  const noWord = process.env.AIMEAT_E2E_TOOL_SURFACE === 'cli' ? 'ACCESS_DENIED' : 'SCOPE_DENIED';
  await refusedTool(plainMcp, 'aimeat_ecosystem_app_revoke', { app: DESK, capability: cap, answer: 'allow' }, noWord);
  expectRefusal(await call('POST', answers, bobs.token, { capability: cap }), 404, 'APPROVAL_NOT_FOUND');
  expectRefusal(await call('GET', capQuery(), deskToken), 403, 'ACCESS_DENIED');
  const row = await capRow();
  assert(row && !row.approvedAt, `the question still waits: ${short(row)}`);
  await ok('POST', answers, other.token, { capability: cap });
  assert((await capRow())?.approvedBy === other.gaii, 'another agent of the owner answers it');
});

// ─── 4. Another agent's daily purchase limit ───
console.log('\n4. Another agent\'s daily purchase limit');

let lead!: McpAgent, buyer!: McpAgent, spender!: McpAgent;
let leadMcp!: McpSession, spenderMcp!: McpSession;
const limitPath = (a: McpAgent) => `/v1/agents/${a.name}/purchase-limit`;
const limitOf = async (a: McpAgent, currency = 'EUR'): Promise<number | null> =>
  ((await ok('GET', limitPath(a), alice.token)).limits as Body[]).find(l => l.currency === currency)?.per_day ?? null;

await test('4a. An agent that may spend and hand out permissions sets a sibling\'s limit up to its own, on REST and over MCP', async () => {
  lead = await makeAgent(BASE, alice, ['commerce:buy', 'agent:permissions-add', 'agent:permissions', 'agent:write'], `lead${stamp}`);
  buyer = await makeAgent(BASE, alice, ['commerce:buy'], `buyer${stamp}`);
  spender = await makeAgent(BASE, alice, ['commerce:buy', 'agent:permissions', 'agent:write'], `spender${stamp}`);
  leadMcp = await openSession(BASE, lead.token, 'acts-alone-lead');
  spenderMcp = await openSession(BASE, spender.token, 'acts-alone-spender');
  await ok('PUT', limitPath(lead), alice.token, { currency: 'EUR', per_day: 20 });
  assert(await limitOf(buyer) === null, 'the buyer has no limit yet, so it buys nothing');
  await ok('PUT', limitPath(buyer), lead.token, { currency: 'EUR', per_day: 5 });
  assert(await limitOf(buyer) === 5, `on REST: ${await limitOf(buyer)}`);
  await onFeed(alice, lead, 'purchase_limit_set', '5 EUR');
  const set = await tool(leadMcp, 'aimeat_operator_agent_configure', { agent_name: buyer.name, purchase_limit: { currency: 'EUR', per_day: 20 } });
  assert(set.mode === 'applied' && await limitOf(buyer) === 20, `over MCP, its own limit exactly: ${short(set)}`);
  const read = await tool(leadMcp, 'aimeat_operator_agent_configure', { agent_name: buyer.name, purchase_limit: {} });
  assert(read.mode === 'read' && read.purchase_limit.limits[0]?.per_day === 20, `read over MCP: ${short(read)}`);
  await tool(leadMcp, 'aimeat_operator_agent_configure', { agent_name: buyer.name, purchase_limit: { currency: 'EUR', per_day: null } });
  assert(await limitOf(buyer) === null, 'removed over MCP');
  await onFeed(alice, lead, 'purchase_limit_removed', 'EUR');
});

await test('4b. REFUSED: its own limit, more than its own limit, a currency it has no limit in, and the words apart', async () => {
  await ok('PUT', limitPath(buyer), alice.token, { currency: 'EUR', per_day: 3 });
  expectRefusal(await call('PUT', limitPath(lead), lead.token, { currency: 'EUR', per_day: 50 }), 403, 'ACCESS_DENIED');
  await refusedTool(leadMcp, 'aimeat_operator_agent_configure', { agent_name: lead.name, purchase_limit: { currency: 'EUR', per_day: 50 } }, 'ACCESS_DENIED');
  expectRefusal(await call('PUT', limitPath(buyer), lead.token, { currency: 'EUR', per_day: 20.01 }), 403, 'PURCHASE_LIMIT_ABOVE_OWN');
  expectRefusal(await call('PUT', limitPath(buyer), lead.token, { currency: 'USD', per_day: 1 }), 403, 'PURCHASE_LIMIT_ABOVE_OWN');
  await refusedTool(leadMcp, 'aimeat_operator_agent_configure', { agent_name: buyer.name, purchase_limit: { currency: 'EUR', per_day: 21 } }, 'PURCHASE_LIMIT_ABOVE_OWN');
  expectRefusal(await call('PUT', limitPath(buyer), spender.token, { currency: 'EUR', per_day: 1 }), 403, 'ACCESS_DENIED');
  await refusedTool(spenderMcp, 'aimeat_operator_agent_configure', { agent_name: buyer.name, purchase_limit: { currency: 'EUR', per_day: 1 } }, 'SCOPE_DENIED');
  const granter = await makeAgent(BASE, alice, ['agent:permissions-add'], `granter${stamp}`);
  expectRefusal(await call('PUT', limitPath(buyer), granter.token, { currency: 'EUR', per_day: 1 }), 403, 'SCOPE_DENIED');
  expectRefusal(await call('PUT', `/v1/agents/${enc(buyer.gaii)}/purchase-limit`, bobs.token, { currency: 'EUR', per_day: 1 }), 404, 'AGENT_NOT_FOUND');
  assert(await limitOf(buyer) === 3 && await limitOf(buyer, 'USD') === null, `the buyer's limit moved: ${await limitOf(buyer)}`);
  assert(await limitOf(lead) === 20, 'an own limit moved');
  // Use kept: an agent holding account:security stands in for the owner, its own limit included.
  await ok('PUT', limitPath(keeper), keeper.token, { currency: 'EUR', per_day: 9 });
  assert(await limitOf(keeper) === 9, 'account:security sets it as before');
});

// ─── 5. The operator's two acts on one person's connector ───
console.log('\n5. The operator\'s acts on one person\'s connector');

await test('5. The operator\'s agent with operator:admin meets the node\'s switch, one without it meets the permission', async () => {
  const opAgent = await makeAgent(BASE, op, ['operator:admin'], `acopai${stamp}`);
  const opPlain = await makeAgent(BASE, op, ['*'], `acopplain${stamp}`);
  const opMcp = await openSession(BASE, opAgent.token, 'acts-alone-operator');
  const opPlainMcp = await openSession(BASE, opPlain.token, 'acts-alone-operator-plain');
  const key = Buffer.alloc(32, 7).toString('base64url');
  const before = ((await ok('GET', `/v1/agents?owner=${alice.name}`, alice.token)).agents as Body[]).length;
  expectRefusal(await call('POST', `/v1/admin/owners/${alice.name}/connector-anchor`, opAgent.token, { public_key: key }), 403, 'OPERATOR_ANCHORS_OFF');
  await refusedTool(opMcp, 'aimeat_admin_agents', { action: 'anchor', owner: alice.name, public_key: key }, 'OPERATOR_ANCHORS_OFF');
  await refusedTool(opMcp, 'aimeat_admin_agents', { action: 'move_to_key', owner: alice.name, agents: [plain.name] }, 'OPERATOR_ANCHORS_OFF');
  expectRefusal(await call('POST', `/v1/admin/owners/${alice.name}/connector-anchor`, opPlain.token, { public_key: key }), 403, 'SCOPE_DENIED');
  await refusedTool(opPlainMcp, 'aimeat_admin_agents', { action: 'anchor', owner: alice.name, public_key: key }, 'SCOPE_DENIED');
  assert(((await ok('GET', `/v1/agents?owner=${alice.name}`, alice.token)).agents as Body[]).length === before, 'an agent was made');
});

// ─── 6. "Only the owner approves this test" ───
console.log('\n6. Only the owner approves this test');

const CRM = `accrm${stamp}.html`;
const crmQ = `scope=app&app=${CRM}`;
let officer!: McpAgent;
let officerMcp!: McpSession;
let liaId = '';
const liaPath = () => `/v1/compliance/docs/lias/${liaId}?${crmQ}`;
const lia = async (): Promise<Body> => ((await ok('GET', `/v1/compliance/docs/lias?${crmQ}`, alice.token)).items as Body[])[0];

await test('6a. The agent switches it on, on REST and over MCP; its own approval then asks the owner', async () => {
  const org = await ok('POST', '/v1/organisms', alice.token, { name: `Acts Team ${stamp}`, type: 'project', join_policy: 'invite_only' }, 201);
  const page = '<!doctype html><html><head><meta name="aimeat-scopes" content="memory:read memory:write"><title>CRM</title></head><body>CRM</body></html>';
  await ok('POST', '/v1/apps', alice.token, { filename: CRM, content: Buffer.from(page).toString('base64'), mime_type: 'text/html', name: 'CRM', description: 'E2E' }, 201);
  await ok('PUT', `/v1/datamap/apps/${alice.name}/${CRM}`, alice.token, {
    spec: 'aimeat.datamap/2', what: 'Customers.', usedFor: 'Seeing the customers.', form: 'group', arrangement: 'One record per customer.', machinery: [], leaves: [], elsewhere: [],
    held: [{ what: 'customers.*', holds: 'names of customers', kind: 'metrics', usedFor: 'calculation-and-reporting', where: 'organism-workspace', owner: 'organism', readers: 'organism-members', writers: ['the-app-for-the-person'],
      shape: 'one-per-thing', keptFor: 'rolling-window', lossRisk: 'recomputable', personalData: 'yes', why: 'Kept with the team.', domains: [] }],
  });
  await ok('PUT', `/v1/compliance/docs/registers?${crmQ}`, alice.token, { items: [{
    id: 'customers', title: 'Customers', type: 'personal', purpose: 'customer', purposeText: 'Keep in touch with customers.', legalBasis: ['legitimate-interests'],
    retentionMonths: 12, reviewedAt: new Date().toISOString(), containers: [{ kind: 'organism', organism_id: org.organism.id }],
  }] });
  const draft = await ok('GET', `/v1/compliance/lia/draft?app=${CRM}`, alice.token);
  liaId = draft.items[0].id;
  const questions = (draft.questions as Body[]).flatMap(s => (s.questions as Body[]).map(x => x.id as string));
  await ok('PUT', `/v1/compliance/docs/lias?${crmQ}`, alice.token, { items: [{ id: liaId, registerId: 'customers', language: 'en', answers: Object.fromEntries(questions.map(id => [id, 'yes'])), outcome: { result: 'suitable', summary: 'A small effect.' } }] });
  officer = await makeAgent(BASE, alice, ['compliance:read', 'compliance:write'], `officer${stamp}`);
  officerMcp = await openSession(BASE, officer.token, 'acts-alone-officer');

  await ok('PATCH', liaPath(), officer.token, { set: { ownerApproves: true } });
  assert((await lia()).ownerApproves === true, `on REST: ${short(await lia())}`);
  await onFeed(alice, officer, 'lia_owner_choice', CRM);
  const asking = await call('PATCH', liaPath(), officer.token, { set: { status: 'approved' } });
  assert(asking.status === 202 && asking.body.data?.approval_request, `the agent's approval asks the owner: ${asking.status} ${short(asking.body?.error ?? asking.body?.data)}`);
  assert((await lia()).status !== 'approved', 'the agent approved a test the owner keeps');
  await ok('PATCH', liaPath(), alice.token, { set: { ownerApproves: false } });
  assert((await lia()).ownerApproves === undefined, 'KEPT: the owner takes it off');
  await tool(officerMcp, 'aimeat_compliance_register_write', { part: 'lias', app: CRM, item_id: liaId, set: { ownerApproves: true } });
  assert((await lia()).ownerApproves === true, 'over MCP');
});

await test('6b. REFUSED: the agent does not switch it off, and an agent without compliance:write or an app does not switch it at all', async () => {
  expectRefusal(await call('PATCH', liaPath(), officer.token, { set: { ownerApproves: false } }), 403, 'NOT_ALLOWED');
  await refusedTool(officerMcp, 'aimeat_compliance_register_write', { part: 'lias', app: CRM, item_id: liaId, set: { ownerApproves: false } }, 'NOT_ALLOWED');
  assert((await lia()).ownerApproves === true, 'an agent took the owner\'s choice off');
  await ok('PATCH', liaPath(), alice.token, { set: { ownerApproves: false } });
  expectRefusal(await call('PATCH', liaPath(), plain.token, { set: { ownerApproves: true } }), 403, 'SCOPE_DENIED');
  // No app can be granted compliance:write (services/app-record/grant-vocabulary.ts), so an app never holds the word.
  expectRefusal(await call('PATCH', liaPath(), appToken, { set: { ownerApproves: true } }), 403, 'SCOPE_DENIED');
  assert((await lia()).ownerApproves === undefined, 'a refused call switched it on');
});

// ─── 7. An invitation to an organism ───
console.log('\n7. An invitation to an organism');

let joiner!: McpAgent;
let joinerMcp!: McpSession;
const bobsPlace = async (name: string): Promise<string> => {
  const org = await ok('POST', '/v1/organisms', bob.token, { name: `${name} ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' }, 201);
  await ok('POST', `/v1/organisms/${org.organism.id}/invitations`, bob.token, { invitee: alice.name }, 201);
  return org.organism.id as string;
};
const members = async (id: string): Promise<Body[]> => (await ok('GET', `/v1/organisms/${id}/members`, bob.token)).members as Body[];
const isMember = async (id: string) => (await members(id)).some(m => String(m.ghii).split('@')[0] === alice.name && m.status === 'active');
const invited = async (id: string) => ((await ok('GET', '/v1/organisms/invitations/mine', alice.token)).invitations as Body[]).some(i => i.organism.id === id);

await test('7a. The agent accepts for the owner, on REST and over MCP: the owner is the member, the agent is not', async () => {
  joiner = await makeAgent(BASE, alice, ['organism:write', 'organism:read'], `joiner${stamp}`);
  joinerMcp = await openSession(BASE, joiner.token, 'acts-alone-joiner');
  const first = await bobsPlace('Garden');
  const joined = await ok('POST', `/v1/organisms/${first}/invitations/accept`, joiner.token, {});
  assert(joined.status === 'joined' && await isMember(first), `on REST: ${short(joined)}`);
  const second = await bobsPlace('Orchard');
  const mcp = await tool(joinerMcp, 'aimeat_organism_invitation_respond', { organism_id: second, decision: 'accept' });
  assert(mcp.status === 'joined' && await isMember(second), `over MCP: ${short(mcp)}`);
  for (const id of [first, second]) {
    const rows = await members(id);
    // Each row names its member's agents, as after a person's own yes; the MEMBERS are the two people.
    const who = rows.map(m => `${String(m.ghii).split('@')[0]}:${m.role}`).sort().join(',');
    assert(who === [`${alice.name}:member`, `${bob.name}:creator`].sort().join(','), `the members: ${who}`);
    const mine = (await ok('GET', `/v1/organisms/${id}`, alice.token)).organism;
    assert(mine?.id === id, `the owner opens it: ${short(mine)}`);
  }
  await onFeed(alice, joiner, 'organism_joined', 'Garden');
  await onFeed(alice, joiner, 'organism_joined', 'Orchard');
});

await test('7b. REFUSED: an agent without organism:write and an app; the invitation waits, and the owner accepts it', async () => {
  const id = await bobsPlace('Meadow');
  const reader = await makeAgent(BASE, alice, ['organism:read'], `reader${stamp}`);
  const readerMcp = await openSession(BASE, reader.token, 'acts-alone-reader');
  expectRefusal(await call('POST', `/v1/organisms/${id}/invitations/accept`, reader.token, {}), 403, 'SCOPE_DENIED');
  await refusedTool(readerMcp, 'aimeat_organism_invitation_respond', { organism_id: id, decision: 'accept' }, 'SCOPE_DENIED');
  const scope = 'organism:write organism:read';
  const app = await appGrantToken(alice, `acjoin${stamp}.html`, scope, `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="${scope}"></head><body>app</body></html>`);
  expectRefusal(await call('POST', `/v1/organisms/${id}/invitations/accept`, app, {}), 403, 'ACCESS_DENIED');
  expectRefusal(await call('POST', `/v1/organisms/${id}/invitations/accept`, bobs.token, {}), 403, 'SCOPE_DENIED');
  assert(!(await isMember(id)) && await invited(id), 'a refused accept changed the invitation');
  await ok('POST', `/v1/organisms/${id}/invitations/accept`, alice.token, {});
  assert(await isMember(id), 'KEPT: the owner accepts in person');
});

await (desk as TunnelClient | null)?.close();
finish();
