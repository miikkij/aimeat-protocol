/**
 * @file test/e2e-reuse-nodes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Content reuse between two real nodes booted in this process: H, the person's home, and V,
 *   where the person has a member account and a maker shares a data package. The person's agent is
 *   connected to H only. It proves the network half of the search: without the person's leave V is named
 *   as unreached with the address that allows it; with it, V's package is found with its terms, taken
 *   into use, read, counted for its maker on V without the person's name, and recorded on H.
 *
 *   The two nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-reuse-nodes
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import type { Server } from 'node:http';
import { sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { HOME_SIGN_IN_PEER_FROM } from '../src/config/federation.js';
import { invalidateDatasetFacts } from '../src/services/datapackage/catalogue-facts.js';
import { MEMBERSHIPS_KEY } from '../src/services/federation/member-act/memberships.js';
import { bootNode, setupOperator, addPeer, auth, sleep, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const H_ID = `aimeat-home-ru-${stamp}`;
const V_ID = `aimeat-visit-ru-${stamp}`;
const WORD = `cloudberries${stamp}`;
const PKG = `harvest-${stamp}`;
const SOLD = `forecast-${stamp}`;

let H!: NodeState;
let V!: NodeState;
let person = { name: '', token: '' };
let maker = { name: '', token: '' };
let s!: McpSession;
let found: any;

async function heartbeat(from: NodeState, to: NodeState): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: HOME_SIGN_IN_PEER_FROM, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', { method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }) });
    assert(r.status === 200, `signed heartbeat: ${r.status} ${JSON.stringify(r.body)}`);
}
const reuse = (input: Record<string, unknown>) => callTool(s, 'aimeat_reuse', input);
// The other nodes only: both nodes run in this process and share its cache of a node's packages
// (catalogue-facts.ts), so a search of H itself would leave H's empty list to be read as V's.
const findThere = (input: Record<string, unknown> = {}) => reuse({ action: 'find', q: WORD, where: ['nodes'], ...input });
const consent = (scope: Record<string, unknown>) => H.json('/v1/consent', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ recipient: `node:${V_ID}`, ...scope }) });
const usersOf = async () => (await V.json('/v1/reuse/users', { headers: auth(maker.token) })).body.data.materials as any[];

console.log('\n=== Content reuse between two nodes ===\n');
const servers: Server[] = [];
try {
    await test('Setup: the person has a member account on V, where a maker shares one package and sells another', async () => {
        H = await bootNode(suitePort(31500, RUNNER_BASE), H_ID, { federationAuthPolicy: 'all_peers', reuseCatalogues: [] });
        servers.push(H.server);
        V = await bootNode(suitePort(31600, RUNNER_BASE), V_ID, { federationAuthPolicy: 'all_peers', federationMemberAccounts: true, reuseCatalogues: [] });
        servers.push(V.server);
        await setupOperator(H, `ruhomeop${stamp}`);
        await setupOperator(V, `ruvisitop${stamp}`);
        await addPeer(H, V_ID, V.baseUrl, V.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await addPeer(V, H_ID, H.baseUrl, H.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await heartbeat(H, V);
        await heartbeat(V, H);
        const p = await registerOwner(H.baseUrl, `ruhome${stamp}`);
        person = { name: p.name, token: p.token };
        const m = await registerOwner(V.baseUrl, `rumaker${stamp}`);
        maker = { name: m.name, token: m.token };
        const c = await consent({ scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' });
        assert(c.status === 201, `sign-in consent: ${c.status}`);
        const a = await H.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ audience: V_ID }) });
        const l = await V.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
        assert(l.status === 200 && l.body.data.member_account === true, `member account: ${l.status} ${JSON.stringify(l.body)}`);
        const publish = (name: string, visibility: string, license?: string) => V.json('/v1/datapackages', { method: 'POST', headers: auth(maker.token), body: JSON.stringify({
            name, title: `${WORD} ${visibility}`, description: 'Harvest by area', changes: 'first', visibility, keywords: [],
            resources: [{ name: 'items', rows: [{ area: 'Lapland', kilos: 77 }] }], ...(license ? { provenance: { license } } : {}),
        }) });
        const one = await publish(PKG, 'public', 'CC-BY-NC-4.0');
        assert(one.status === 201, `publish: ${one.status} ${JSON.stringify(one.body)}`);
        assert((await publish(SOLD, 'private')).status === 201, 'publish the sold one');
        const sale = await V.json(`/v1/datapackages/${maker.name}/${SOLD}/exchange`, { method: 'PUT', headers: auth(maker.token), body: JSON.stringify({
            model: 'per_read', prices_money: [{ amount: 1_000_000, currency: 'EUR' }], title: `${WORD} forecast`, usage_terms: { derivatives: true, resale: false, attribution: true, publish: true },
        }) });
        assert(sale.status === 200, `sale: ${sale.status} ${JSON.stringify(sale.body)}`);
        for (let i = 0; i < 120 && !((await H.storage.getMemory(`${person.name}@${H_ID}`, MEMBERSHIPS_KEY))?.value as any)?.nodes?.[V_ID]; i++) await sleep(50);
        const agent = await makeAgent(H.baseUrl, person, ['memory:read', 'memory:write', 'storage:read', 'exchange:read', 'exchange:write'], `rubot${stamp}`.slice(0, 30));
        s = await openSession(H.baseUrl, agent.token, 'reuse-nodes');
        invalidateDatasetFacts();
    });

    await test('without the person\'s leave V is unreached, with the address that allows it, and nothing of V is shown', async () => {
        const r = await findThere();
        const v = r.data.unreached.find((u: any) => u.where === V_ID);
        assert(!r.isError && r.data.items.length === 0 && v?.code === 'CONSENT_REQUIRED', r.text.slice(0, 600));
        assert(String(v.allow_url).includes(`act_node=${V_ID}`), `the address: ${JSON.stringify(v)}`);
        const c = await consent({ scope: 'auth', data_pattern: '_act', purpose: 'federation_act' });
        assert(c.status === 201, `act consent: ${c.status}`);
    });

    await test('with it, the package on V is found with its licence, and `uses` filters it', async () => {
        const r = await findThere({ uses: ['publish'] });
        found = r.data.items.find((i: any) => i.id === `pkg:${maker.name}@${V_ID}/${PKG}`);
        assert(!!found && found.where === V_ID && found.terms.licence === 'CC-BY-NC-4.0' && found.maker === maker.name, r.text.slice(0, 900));
        const business = await findThere({ uses: ['commercial'] });
        assert(!business.data.items.some((i: any) => i.id === found.id), `NC for business: ${business.text.slice(0, 400)}`);
    });

    await test('a use the licence refuses writes nothing on either node', async () => {
        const r = await reuse({ action: 'take', id: found.id, purpose: 'Shop page', uses: ['commercial'] });
        assert(r.isError && r.text.includes('LICENCE_FORBIDS'), r.text.slice(0, 400));
        assert((await reuse({ action: 'uses' })).data.total === 0, 'a receipt at home');
        assert((await usersOf()).length === 0, 'a use on V');
    });

    await test('taken into use: the rows are read from V, the receipt is at home, the maker sees the purpose and no name', async () => {
        const r = await reuse({ action: 'take', id: found.id, purpose: 'The berry table', work: 'Forest letter', uses: ['publish'] });
        assert(!r.isError && r.data.receipt.material.where === V_ID && r.data.credit.includes(maker.name) && r.data.credit.includes('CC-BY-NC-4.0'), r.text.slice(0, 900));
        const rows = await callTool(s, r.data.read.tool, r.data.read.input);
        assert(!rows.isError && rows.text.includes('Lapland') && rows.text.includes('77'), `the rows: ${rows.text.slice(0, 500)}`);
        const mine = await reuse({ action: 'uses', work: 'Forest letter' });
        assert(mine.data.total === 1 && mine.data.uses[0].terms.licence === 'CC-BY-NC-4.0', mine.text.slice(0, 500));
        const [seen] = await usersOf();
        assert(seen.total === 1 && seen.uses[0].purpose === 'The berry table' && seen.uses[0].who === null, JSON.stringify(seen));
        assert(!JSON.stringify(await usersOf()).includes(person.name), 'the maker sees the name');
    });

    await test('the same use again is one receipt and one count', async () => {
        const r = await reuse({ action: 'take', id: found.id, purpose: 'The berry table', work: 'Forest letter', uses: ['publish'] });
        assert(!r.isError && r.data.first === false, r.text.slice(0, 400));
        assert((await usersOf())[0].total === 1, 'counted twice');
    });

    await test('something on sale on V is not bought with the permission given at home', async () => {
        await H.json('/v1/reuse/rule', { method: 'PUT', headers: auth(person.token), body: JSON.stringify({ uses: [], max_month: 50_000_000 }) });
        const item = (await findThere()).data.items.find((i: any) => i.price && i.where === V_ID);
        assert(item?.price.amount === 1_000_000, `the sold one is found: ${JSON.stringify(item)}`);
        const r = await reuse({ action: 'take', id: item.id, purpose: 'Forecast', uses: ['publish'] });
        assert(r.isError && r.text.includes('ACCEPT_THERE_FIRST'), r.text.slice(0, 500));
        const rule = await H.json('/v1/reuse/rule', { headers: auth(person.token) });
        assert(rule.body.data.rule.spent_this_month === 0, `money was counted: ${JSON.stringify(rule.body.data)}`);
    });
} finally {
    for (const server of servers) server.close();
}

finish();
