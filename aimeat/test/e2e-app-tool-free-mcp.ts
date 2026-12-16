/**
 * @file test/e2e-app-tool-free-mcp.ts
 * @description Real HTTP/MCP parity for unpriced cross-owner app tools, with paid and private refusals.
 * @structure Authenticated fixtures; free calls and caller identity; refusal paths; cleanup.
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-tool-free-mcp
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-10-17 — The raw route runs an action that only a free paced tool sells (`paced-only`), where
 *     it answered 402; an action a money-priced tool sells still answers 402.
 *   2026-10-13 — From 4.0.0 POST /v1/memory refuses a manifest with price.morsels, so the `priced` tool
 *     is written with tollMorsels there and keeps its 3.x figure on 3.x; `zero` is tollMorsels 0.
 *   2026-10-12 — Both agents hold ext:invoke, the word node 4.0.0 asks on the extension action route
 *     behind an app tool (REST scope gates). Without it every call there was refused at the route, so
 *     the pacing and the action money price were never reached, and the limited agent's refusal was
 *     not only for exchange:write.
 *   2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-
 *     kaksi-arvoa): the `priced` tool (price.morsels 5) is free with 5 morsels of pacing on both
 *     surfaces; only the money-priced `usd` tool still needs a contract.
 *   2026-10-06 — Regression: the MCP adapter refused an unpriced public tool that REST could invoke.
 */
import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../src/config/pacing.js';
import { sameJson } from './helpers/same-json.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const stamp = randomBytes(5).toString('hex'), EXT = 'freetool' + stamp, FILE = 'free-' + stamp + '.html';
const PRIVATE_FILE = 'private-' + stamp + '.html';
let passed = 0, failed = 0, rpcId = 0;
type Owner = { owner: string; token: string };
type Agent = { gaii: string; token: string };
type Session = { token: string; sessionId?: string };
const owners: Owner[] = [], sessions: Session[] = [];
ed.hashes.sha512 = message => new Uint8Array(createHash('sha512').update(message).digest());

function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + ': ' + (error as Error).message); }
}
const auth = (token: string) => ({ Authorization: 'Bearer ' + token });
async function json(path: string, options: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(BASE + path, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  const text = await response.text();
  let body: any; try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body };
}
async function signed(privateKey: string, message: string): Promise<string> {
  return Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKey, 'base64'))).toString('base64');
}
async function makeOwner(prefix: string): Promise<Owner> {
  const owner = prefix + stamp;
  const registration = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: owner, password: 'FreeToolTest1234' }) });
  assert(registration.status === 201, 'register ' + registration.status);
  const login = await ownerSignIn(BASE, owner, 'FreeToolTest1234');
  assert(login.status === 200, 'owner login ' + login.status);
  const result = { owner, token: login.body.data.token as string }; owners.push(result); return result;
}
async function makeAgent(owner: Owner, scopes: string[]): Promise<Agent> {
  const registration = await json('/v1/agents', { method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ name: 'helper' + randomBytes(3).toString('hex'), owner: owner.owner, scopes }) });
  assert(registration.status === 201, 'agent register ' + registration.status);
  const gaii = registration.body.data.agent.gaii as string, timestamp = new Date().toISOString();
  const login = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp,
    signature: await signed(registration.body.data.private_key, gaii + timestamp) }) });
  assert(login.status === 200, 'agent login ' + login.status); return { gaii, token: login.body.data.token };
}
async function rpc(session: Session, method: string, params: Record<string, unknown>): Promise<any> {
  const id = ++rpcId;
  const response = await fetch(BASE + '/v1/mcp', { method: 'POST', headers: {
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...auth(session.token),
    ...(session.sessionId ? { 'mcp-session-id': session.sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
  }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  const sid = response.headers.get('mcp-session-id'); if (sid) session.sessionId = sid;
  const text = await response.text();
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const messages = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    return messages.find(message => message.id === id) ?? messages[0];
  }
  return JSON.parse(text);
}
async function session(token: string): Promise<Session> {
  const result: Session = { token }; sessions.push(result);
  const initialized = await rpc(result, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'free-app-tools-e2e', version: '1' } });
  assert(initialized.result, 'MCP initialized'); return result;
}
async function invoke(session: Session, owner: Owner, name: string, input: Record<string, unknown> = {}, app = FILE) {
  const body = await rpc(session, 'tools/call', { name: 'aimeat_app_tool_invoke', arguments: { owner: owner.owner, app, tool: name, input } });
  const text = body?.result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? body);
  let data: any; try { data = JSON.parse(text); } catch { data = null; }
  return { isError: body?.result?.isError === true || !!body?.error, text, data };
}
const echo = (response: any) => response?.result?.result ?? response?.result;
async function deleteExtension(owner: Owner): Promise<void> {
  await test('fixture extension cleanup', async () => {
    const result = await json('/v1/extensions/' + EXT, { method: 'DELETE', headers: auth(owner.token) });
    assert(result.status === 200, 'extension delete ' + result.status);
  });
}

console.log('Free app-tool MCP parity at ' + BASE);
let seller: Owner | undefined;
try {
  seller = await makeOwner('fts'); const buyer = await makeOwner('ftb');
  // Both hold ext:invoke, the word the backing extension action route asks from 4.0.0, so the
  // limited agent's refusal is for exchange:write alone.
  const actor = await makeAgent(buyer, ['exchange:write', 'social:read', 'ext:invoke']);
  const limited = await makeAgent(buyer, ['exchange:read', 'social:read', 'ext:invoke']);
  const agentSession = await session(actor.token), limitedSession = await session(limited.token);
  const manifest = JSON.stringify({ metadata: { name: EXT, version: '1.0.0', description: 'Free app tool parity fixture', author: 'e2e' },
    actions: [{ id: 'echo', method: 'POST', path: '/echo', script: 'echo' },
      // Sold only by a free tool with a pacing amount: the shape of Kehitysputki's own tools.
      { id: 'paced', method: 'POST', path: '/paced', script: 'echo' },
      { id: 'paid', method: 'POST', path: '/paid', script: 'echo', commercial: { payMoney: { amount: 1000, currency: 'EUR' } } },
      // A refusal the script names, for the code an app tool's caller reads (2026-11-08).
      { id: 'refuse', method: 'POST', path: '/refuse', script: 'refuse' }],
    config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 } });
  const install = await json('/v1/extensions', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({ manifest,
    scripts: { echo: 'export default async function(ctx,input){return {input,caller:ctx.caller.gaii,owner:ctx.caller.owner,roles:ctx.caller.roles,scopes:ctx.caller.scopes};}',
      refuse: 'export default async function(ctx,input){throw new Error("ITEM_NOT_FOUND: no item " + input.query);}' } }) });
  assert(install.status === 201, 'fresh extension install ' + install.status + ' ' + JSON.stringify(install.body.error));
  assert((await json('/v1/extensions/' + EXT + '/activate', { method: 'POST', headers: auth(seller.token) })).status === 200, 'activate');
  assert((await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(seller.token) })).status === 200, 'aggregate');
  const baseTool = { action_id: 'ext:' + EXT + ':echo', lockedInput: { op: 'get' },
    inputSchema: { type: 'object', properties: { op: { type: 'string' }, query: { type: 'string' } }, required: ['query'] } };
  // `priced` is the 3.x morsel figure where the node still takes it; from 4.0.0 the memory routes
  // refuse price.morsels (MORSEL_PRICE_REMOVED), so the same pacing is written as tollMorsels there.
  const legacyPrice = !(await removedOn(BASE, MORSEL_PRICE_FIELDS_REMOVED_IN));
  const tools = [{ ...baseTool, name: 'free' }, { ...baseTool, name: 'zero', tollMorsels: 0 },
    { ...baseTool, name: 'priced', ...(legacyPrice ? { price: { morsels: 5 } } : { tollMorsels: 5 }) },
    { ...baseTool, name: 'usd', pricesMoney: [{ amount: 1000, currency: 'USD' }] },
    { ...baseTool, name: 'action-paid', action_id: 'ext:' + EXT + ':paid' },
    { ...baseTool, name: 'refuse', action_id: 'ext:' + EXT + ':refuse' },
    { ...baseTool, name: 'paced-only', action_id: 'ext:' + EXT + ':paced', ...(legacyPrice ? { price: { morsels: 5 } } : { tollMorsels: 5 }) }];
  for (const [filename, visibility] of [[FILE, 'public'], [PRIVATE_FILE, 'private']]) {
    const saved = await json('/v1/memory', { method: 'POST', headers: auth(seller.token),
      body: JSON.stringify({ key: 'apps.' + filename + '.tools', visibility, value: { version: 1, tools } }) });
    assert(saved.status === 201, 'fresh manifest ' + saved.status);
  }
  const rest = (name: string, input: Record<string, unknown>, filename = FILE) => json('/v1/apps/' + seller!.owner + '/' + filename + '/webmcp/tools/' + name,
    { method: 'POST', headers: auth(actor.token), body: JSON.stringify({ input }) });

  await test('REST and MCP invoke an unpriced sibling of a paid tool as the real agent', async () => {
    const input = { query: 'visible', op: 'forged' };
    const http = await rest('free', input), mcp = await invoke(agentSession, seller!, 'free', input);
    assert(http.status === 200, 'REST ' + http.status + ' ' + JSON.stringify(http.body.error));
    assert(!mcp.isError, 'MCP ' + mcp.text);
    const httpResult = echo(http.body.data), mcpResult = echo(mcp.data);
    assert(sameJson(httpResult, mcpResult), 'identical results from both surfaces');
    assert(mcpResult.caller === actor.gaii && mcpResult.owner === buyer.owner, 'consumer agent identity survives loopback');
    assert(mcpResult.roles.includes('agent') && !mcpResult.roles.includes('owner'), 'agent never becomes provider or owner');
    assert(mcpResult.scopes.includes('social:read') && !mcpResult.scopes.includes('memory:write'), 'scopes preserved');
    assert(mcpResult.input.op === 'get', 'locked input wins'); assert(mcp.data.metered === false, 'unpriced result is not metered');
  });
  await test('an explicit zero price also remains free', async () => {
    const result = await invoke(agentSession, seller!, 'zero', { query: 'zero' });
    assert(!result.isError && echo(result.data).input.query === 'zero', result.text);
  });
  await test('a private manifest is absent on both surfaces', async () => {
    const http = await rest('free', { query: 'secret' }, PRIVATE_FILE);
    const mcp = await invoke(agentSession, seller!, 'free', { query: 'secret' }, PRIVATE_FILE);
    assert(http.status === 404 && http.body.error.code === 'APP_TOOLS_NOT_FOUND', 'REST private refusal');
    assert(mcp.isError && mcp.text.startsWith('APP_TOOLS_NOT_FOUND:'), 'MCP private refusal: ' + mcp.text);
  });
  await test('missing input is refused before invocation on both surfaces', async () => {
    const http = await rest('free', {}), mcp = await invoke(agentSession, seller!, 'free');
    assert(http.status === 400 && http.body.error.code === 'INVALID_INPUT', 'REST input refusal');
    assert(mcp.isError && mcp.text.startsWith('INVALID_INPUT:'), 'MCP input refusal: ' + mcp.text);
  });
  await test('MCP caller without exchange:write cannot invoke even a free tool', async () => {
    const result = await invoke(limitedSession, seller!, 'free', { query: 'limited' });
    assert(result.isError && !result.data?.result, 'scope-limited agent must be refused');
  });
  // Only a MONEY price needs a contract. `priced` carries a 3.x `price.morsels: 5`, which is pacing
  // (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa): the tool is free with 5
  // morsels of pacing per use, charged on both surfaces. It asserted 402 / NO_CONTRACT before, the old
  // morsel-price model.
  await test('usd still requires a contract', async () => {
    const http = await rest('usd', { query: 'paid' }), mcp = await invoke(agentSession, seller!, 'usd', { query: 'paid' });
    assert(http.status === 402, 'REST paid refusal ' + http.status);
    assert(mcp.isError && mcp.text.startsWith('NO_CONTRACT:'), 'MCP paid refusal ' + mcp.text);
  });
  await test('priced (a 3.x morsel figure) is free with pacing, charged on both surfaces', async () => {
    const http = await rest('priced', { query: 'paced' }), mcp = await invoke(agentSession, seller!, 'priced', { query: 'paced' });
    assert(http.status === 200 && http.body.data?.pacing?.morsels === 5, 'REST paced run ' + http.status + ' ' + JSON.stringify(http.body.data?.pacing ?? http.body.error));
    assert(!mcp.isError && mcp.data?.pacing?.morsels === 5, 'MCP paced run: ' + mcp.text);
  });
  // 2026-10-17: the raw route answered 402 "take a contract" for an action that only a FREE tool sells
  // (a pacing amount, no money price), so a person could not acknowledge a test in Kehitysputki. It is
  // paced at the tool's amount and runs; a money price still answers 402 (the echo action, sold by `usd`).
  await test('the raw route runs an action sold only by a free paced tool, and paces it', async () => {
    const raw = await json('/v1/ext/' + EXT + '/paced', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ query: 'acknowledge' }) });
    assert(raw.status === 200, 'raw paced action ' + raw.status + ' ' + JSON.stringify(raw.body.error));
    const echoed = await json('/v1/ext/' + EXT + '/echo', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ query: 'sold for money' }) });
    assert(echoed.status === 402, 'an action a money-priced tool sells still asks for a contract ' + echoed.status);
  });
  await test('a free tool cannot remove the backing action money price', async () => {
    const http = await rest('action-paid', { query: 'paid' }), mcp = await invoke(agentSession, seller!, 'action-paid', { query: 'paid' });
    assert(http.status === 402 && !http.body.data?.result, 'REST action price survives');
    // PAYMENT_REQUIRED since 2026-11-08 (the route's code reaches the caller); EXTENSION_ERROR before.
    assert(mcp.isError && mcp.text.startsWith('PAYMENT_REQUIRED:') && !mcp.data?.result, 'MCP action price survives: ' + mcp.text);
  });
  // HOLE (2026-11-08): the app tool path wrote EXTENSION_ERROR over every failure, so Lifecycle
  // Central's CLAIM_CONFLICT read as a node fault. The script's named refusal now reaches the caller
  // as the node's EXTENSION_REFUSED, with the script's code as the reason and its status.
  await test('a refusal the script names reaches the app tool caller with its reason, on both surfaces', async () => {
    const http = await rest('refuse', { query: 'x1' }), mcp = await invoke(agentSession, seller!, 'refuse', { query: 'x1' });
    assert(http.status === 404 && http.body?.error?.code === 'EXTENSION_REFUSED' && http.body?.error?.details?.reason === 'ITEM_NOT_FOUND',
      'REST ' + http.status + ' ' + JSON.stringify(http.body?.error));
    assert(mcp.isError && mcp.text.startsWith('EXTENSION_REFUSED:') && mcp.text.includes('ITEM_NOT_FOUND: no item x1'), 'MCP: ' + mcp.text);
  });
  await test('deactivated extension is not reached through the free path', async () => {
    assert((await json('/v1/extensions/' + EXT + '/deactivate', { method: 'POST', headers: auth(seller!.token) })).status === 200, 'deactivate');
    const result = await invoke(agentSession, seller!, 'free', { query: 'inactive' });
    assert(result.isError && !result.data?.result, 'inactive extension refused');
  });
} catch (error) { failed++; console.error('Fixture failed: ' + (error as Error).message); }
finally {
  for (const current of sessions) if (current.sessionId) {
    await fetch(BASE + '/v1/mcp', { method: 'DELETE', headers: { ...auth(current.token), 'mcp-session-id': current.sessionId } }).catch(() => undefined);
  }
  if (seller) await deleteExtension(seller);
  for (const current of owners.reverse()) await test('fixture owner cleanup ' + current.owner, async () => {
    assert((await json('/v1/owners/' + current.owner, { method: 'DELETE', headers: auth(current.token) })).status === 200, 'owner cleanup');
  });
}
console.log(passed + ' passed, ' + failed + ' failed out of ' + (passed + failed));
process.exitCode = failed ? 1 : 0;
