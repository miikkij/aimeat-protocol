/**
 * @file test/e2e-home-account-third-server.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A home computer's call in the person's account on O never goes on to a third server and never
 *   pays there (Core FED-60). FOUR REAL NODES: K, the hub of a network O and X are in; O, the AIMEAT on the
 *   internet where alice has her account; X, a server where alice of O has a member account and a contract
 *   priced in money; H, the home computer connected to her account on O.
 * @usage cd aimeat && node --env-file=.env.test.sqlite --import tsx test/e2e-home-account-third-server.ts
 * @version-history
 *   v1.1.0 — 2026-12-28 — A search for material and a take stay on O too.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { mlDsaSign, deriveNodeMlDsaKey } from '../src/auth/node-pq-key.js';
import { PQ_SIGNATURE_HEADER, PQ_TIMESTAMP_HEADER, pqRequestMessage } from '../src/auth/pq-request.js';
import { actSignedFields, type ActBody } from '../src/services/federation/member-act/wire.js';
import { signRequestWithKey } from '../src/services/signed-node-request.js';
import { createStorage } from '../src/storage/storage-factory.js';
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const [K_ID, O_ID, X_ID, H_ID] = ['hub', 'online', 'third', 'home'].map(n => `aimeat-${n}-t-${stamp}`);
const NET = `acme-${stamp}`;
const EXT = `tsell${stamp}`;
const FILE = `third-${stamp}.html`;
const PRICE = 250_000;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: unknown }) => `${r.status} ${JSON.stringify(r.body).slice(0, 900)}`;
const FLAGS = { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: true, allowFederatedAuth: true };

let K!: NodeProcess;
let O!: NodeProcess;
let X!: NodeProcess;
let H!: NodeProcess;
let alice!: RegisteredOwner;
let aliceAi!: McpSession;
let orgOnX = '';
let ws = '';

async function until<T>(what: string, read: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await read();
    if (v) return v;
    await new Promise(r => { setTimeout(r, 200); });
  }
  throw new Error(`waited ${ms} ms for: ${what}`);
}

const post = (n: NodeProcess, path: string, token: string, body: unknown) => n.json(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const requestOf = (url: string) => new URL(url).searchParams.get('r')!;
const contractsOnX = async () => JSON.stringify((await callTool(aliceAi, 'aimeat_exchange_contracts', { node: X_ID })).data.result);

/** One forwarded call as the administrator of H sends it: signed with H's own node key. */
async function act(tool: string, input: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const storage = await createStorage({ provider: H.db.config.storageProvider, sqlitePath: H.db.config.sqlitePath, dbUrl: H.db.config.dbUrl ?? undefined } as never);
  const key = (await storage.getNodeKey())!.privateKey;
  const ghii = `${H.operator.name}@${H_ID}`;
  const body: ActBody = {
    request_id: `fa-${randomBytes(12).toString('hex')}`, ghii, agent: ghii, scopes: ['*'], tool, input,
    ghii_created_at: new Date((await storage.getGHII(ghii))!.createdAt).toISOString(),
  };
  const url = new URL(`${O.baseUrl}/v1/federation/act`);
  const text = JSON.stringify(body);
  const at = new Date().toISOString();
  return O.json('/v1/federation/act', { method: 'POST', body: text, headers: {
    ...await signRequestWithKey(key, H_ID, O_ID, actSignedFields(body)),
    [PQ_SIGNATURE_HEADER]: mlDsaSign(deriveNodeMlDsaKey(key), pqRequestMessage('POST', url.host, url.pathname, at, Buffer.from(text))), [PQ_TIMESTAMP_HEADER]: at,
  } });
}

console.log('\n=== A home computer\'s call stays in the person\'s account on O and pays nothing on a third server ===\n');

try {
  await test('setup: O and X in one network; alice of O has a member account, a team and a money contract on X', async () => {
    const policy = { AIMEAT_FEDERATION_AUTH_POLICY: 'all_peers' };
    [K, O, X, H] = await Promise.all([
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: K_ID, operatorName: `tkop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(30800, RUNNER_BASE), nodeId: O_ID, operatorName: `toop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: X_ID, operatorName: `txop${stamp}`, env: { ...policy, AIMEAT_FEDERATION_MEMBER_ACCOUNTS: 'true' } }),
      startNodeProcess({ port: suitePort(30200, RUNNER_BASE), nodeId: H_ID, operatorName: `thome${stamp}` }),
    ]);
    const net = await post(K, '/v1/federation/networks', K.operator.token, { id: NET, name: 'Acme', roles: [{ id: 'sisainen', name: 'Internal', tier: 'member', ttl_days: 30, connects_to: '*', flags: FLAGS }] });
    assert(net.status === 201, `network: ${show(net)}`);
    for (const n of [O, X]) {
      const code = await post(K, `/v1/federation/networks/${NET}/invites`, K.operator.token, { role: 'sisainen' });
      const joined = await post(n, '/v1/federation/network/join', n.operator.token, { hub_url: K.baseUrl, code: code.body.data.code });
      assert(joined.status === 201, `join: ${show(joined)}`);
    }
    const linked = await post(O, '/v1/federation/network/connect-to', O.operator.token, { network: NET, member_url: X.baseUrl });
    assert(linked.status === 200, `O links to X: ${show(linked)}`);

    alice = await registerOwner(O.baseUrl, `talice${stamp}`);
    for (const [pattern, purpose] of [['_identity', 'federation_login'], ['_act', 'federation_act']]) {
      const c = await post(O, '/v1/consent', alice.token, { recipient: `node:${X_ID}`, scope: 'auth', data_pattern: pattern, purpose });
      assert(c.status === 201, `consent ${pattern}: ${show(c)}`);
    }
    const a = await post(O, '/v1/federation/auth/attest', alice.token, { audience: X_ID });
    const s = await X.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
    assert(s.status === 200 && s.body.data.member_account === true, `member account on X: ${show(s)}`);

    const org = await post(X, '/v1/organisms', X.operator.token, { name: `Team ${stamp}`, description: 'x', type: 'team', visibility: 'private' });
    orgOnX = org.body.data.organism.id;
    const xAi = await openSession(X.baseUrl, (await makeAgent(X.baseUrl, X.operator as never, ['*'], 'xadmin')).token, 't-x');
    const w = await callTool(xAi, 'aimeat_workspace_create', { organism_id: orgOnX, name: 'Notes', manifest: { objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', writeRole: 'member' }] } });
    ws = w.data.ws;
    await callTool(xAi, 'aimeat_workspace_write', { organism_id: orgOnX, ws, space: 'notes', id: 'plan', value: { title: 'Plan', markdown: `Only on X ${stamp}` } });
    await callTool(xAi, 'aimeat_workspace_publish', { organism_id: orgOnX, ws, namespace: 'shared.notes', id: 'plan' });
    const add = await post(X, `/v1/organisms/${orgOnX}/members`, X.operator.token, { ghii: alice.ghii, role: 'member' });
    assert(add.status === 201, `alice in the team: ${show(add)}`);
    const member = (await X.json('/v1/admin/owners', { headers: auth(X.operator.token) })).body.data.owners.find((o: any) => o.home_ghii === alice.ghii);
    const grant = await callTool(xAi, 'aimeat_workspace_member_grant', { organism_id: orgOnX, ws, grantee: member.name, role: 'contributor' });
    assert(!grant.isError, `workspace grant: ${grant.text.slice(0, 300)}`);

    const manifest = JSON.stringify({ metadata: { name: EXT, version: '1.0.0', description: 'x', author: 'e2e' }, actions: [{ id: 'sell', method: 'POST', path: '/sell', script: 'echo' }], config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 } });
    const ext = await post(X, '/v1/extensions', X.operator.token, { manifest, scripts: { echo: 'export default async function(ctx,input){return {input,caller:ctx.caller.gaii};}' } });
    assert(ext.status === 201, `extension: ${show(ext)}`);
    await post(X, `/v1/extensions/${EXT}/activate`, X.operator.token, {});
    await post(X, '/v1/admin/capabilities/aggregate', X.operator.token, {});
    const tools = await post(X, '/v1/memory', X.operator.token, { key: `apps.${FILE}.tools`, visibility: 'public', value: { version: 1, tools: [
      { name: 'sold', action_id: `ext:${EXT}:sell`, inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, outputSchema: { type: 'object', properties: { caller: { type: 'string' } } }, pricesMoney: [{ amount: PRICE, currency: 'EUR' }] }] } });
    assert(tools.status === 201, `tools: ${show(tools)}`);
    const app = await post(X, '/v1/apps', X.operator.token, { filename: FILE, name: 'Third', description: 'Fixture app.', category: 'tool', content: Buffer.from('<!DOCTYPE html><html><body>x</body></html>').toString('base64') });
    assert(app.status === 201, `app: ${show(app)}`);
    const offer = await post(X, '/v1/exchange/offerings', X.operator.token, { kind: 'app-tool', app_id: FILE, tool: 'sold', title: 'Sold', usage_terms: { derivatives: true, resale: false, attribution: true } });
    assert(offer.status === 201, `offering: ${show(offer)}`);
    aliceAi = await openSession(O.baseUrl, (await makeAgent(O.baseUrl, alice, ['*'], 'own')).token, 't-o');
    const acc = await callTool(aliceAi, 'aimeat_exchange_accept', { node: X_ID, offering_id: offer.body.data.offering.offeringId, cap_units: 10 * PRICE });
    assert(!acc.isError, `alice's own agent accepts on X: ${acc.text.slice(0, 500)}`);
  });

  await test('setup: H is joined to alice\'s account on O and connected to it, with the rights as they start', async () => {
    const asked = await post(H, '/v1/home-link', H.operator.token, { url: O.baseUrl, name: 'Alice\'s laptop' });
    assert(asked.status === 201, `join: ${show(asked)}`);
    const joined = await post(O, '/v1/home-computers', alice.token, { request: requestOf(asked.body.data.link.approve_url) });
    assert(joined.status === 201, `allow: ${show(joined)}`);
    const link = async () => (await H.json('/v1/home-link', { headers: auth(H.operator.token) })).body?.data?.link;
    await until('connected', async () => (await link())?.connected === true);
    await until('O shows it', async () => (await O.json('/v1/home-computers', { headers: auth(alice.token) })).body?.data?.computers?.[0]?.connected === true);
    const c = await post(H, '/v1/home-link/account', H.operator.token, {});
    assert(c.status === 201, `connect: ${show(c)}`);
    const ok = await post(O, '/v1/home-computers/account', alice.token, { request: requestOf(c.body.data.account.approve_url), rights: { write: true, notes: true, messages: true } });
    assert(ok.status === 201, `allow the account: ${show(ok)}`);
    await until('linked', async () => (await link())?.account_link?.state === 'linked');
  });

  await test('money: the home computer\'s call spends nothing of alice\'s contract on the third server', async () => {
    const before = await contractsOnX();
    assert(/"spent_units": ?0\b/.test(before), `the contract starts unspent: ${before.slice(0, 600)}`);
    const input = { owner: X.operator.name, app: FILE, tool: 'sold', input: { query: 'q' } };
    const r = await act('aimeat_app_tool_invoke', { ...input, node: X_ID });
    // The answer is signed inside O's 200: O refused the call and X never saw it.
    const answer = { status: r.body.data.status, body: r.body.data };
    expectRefusal(answer, 403, 'NOT_FORWARDED');
    assert(await contractsOnX() === before, 'the contract on X is as it was');
    // The same call by alice's own agent on O is what the contract is for.
    const own = await callTool(aliceAi, 'aimeat_app_tool_invoke', { ...input, node: X_ID });
    assert(!own.isError && own.text.includes(`"amount":${PRICE}`), `her own agent buys on X: ${own.text.slice(0, 500)}`);
  });

  await test('reach: an ordinary call from H to O does not read a team alice has on the third server', async () => {
    const r = await post(H, '/v1/federation/forward', H.operator.token, { node: O_ID, tool: 'aimeat_workspace_read', input: { organism_id: orgOnX, ws, ids: ['plan'] } });
    expectRefusal(r, 404, 'NOT_FOUND');
    const own = await callTool(aliceAi, 'aimeat_workspace_read', { organism_id: orgOnX, ws, ids: ['plan'] });
    assert(own.text.includes(`Only on X ${stamp}`), `her own agent on O reads it: ${own.text.slice(0, 500)}`);
  });

  await test('material: a search and a take from H stay on O, which says so; alice\'s own agent on O still searches X', async () => {
    const found = (await act('aimeat_reuse', { action: 'find', where: ['here', 'nodes'] })).body.data;
    assert(found.ok === true && found.result.asked.map((a: any) => a.where).join() === O_ID, `only O was searched: ${JSON.stringify(found).slice(0, 700)}`);
    assert(found.result.unreached.length === 1 && found.result.unreached[0].code === 'NOT_FORWARDED', `it says that no other server was asked: ${JSON.stringify(found.result.unreached)}`);
    const taken = (await act('aimeat_reuse', { action: 'take', id: `pkg:${X.operator.name}@${X_ID}/prices`, purpose: 'The letter' })).body.data;
    expectRefusal({ status: taken.status, body: taken }, 403, 'NOT_FORWARDED');
    const own = await callTool(aliceAi, 'aimeat_reuse', { action: 'find', where: ['nodes'] });
    assert(own.data.asked.map((a: any) => a.where).join() === X_ID, `her own agent on O searches X: ${own.text.slice(0, 500)}`);
    const uses = await O.json('/v1/reuse/uses', { headers: auth(alice.token) });
    assert(uses.status === 200 && uses.body.data.total === 0, `no receipt of the take in her account: ${show(uses)}`);
  });
} finally {
  await Promise.all([K, O, X, H].map(n => stopNodeProcess(n)));
}
finish();
