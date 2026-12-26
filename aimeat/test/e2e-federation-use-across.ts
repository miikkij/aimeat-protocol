/**
 * @file test/e2e-federation-use-across.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description All use across servers (federation phase A, plan Development doc-mxppy9mlkjmo), between two
 *   real nodes booted in this process: H, the person's home, and V, the node that holds their member
 *   account and an app whose tools pace.
 *
 *   WHAT IT ASSERTS:
 *     - A.1: the person's AI on H finds and calls a capability on V, and reads V's EXCHANGE offerings,
 *       through H with `node`; on V the call runs as the member account's relay agent.
 *     - A.2: a tool on V that paces is paid from the person's balance on H. H holds part of it with
 *       the call, V lends the hold to the member account for the call and takes back what is left, and
 *       V's signed receipt says what the call used. On the node MCP, the CLI handler and REST alike:
 *       the person's balance on H falls by the toll exactly, H's wallet holds the hold and the return,
 *       the member account on V ends at 0, V's app owner is credited, and both nodes' use counters
 *       agree on the morsels and the calls. A tool that does not pace leaves the balance as it was.
 *     - Refusals that move nothing: a day limit that leaves less than the toll (V refuses, H keeps the
 *       balance, V's counter and the app owner unchanged), and V's settlement ceiling for H (429).
 *   The two nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-use-across
 * @version-history
 *   v1.9.0 — 2026-12-17 — A.2 free: the owner's Overview counts the free call.
 *   v1.8.0 — 2026-12-17 — A.6 trial: V's action gives each caller one free call and all callers two a day, through H
 *     and on V; the feed names the trial, and the third caller is told the day's trial calls are used.
 *   v1.7.0 — 2026-12-16 — B.3: a group on V with the person's member account: the invitation and the messages reach home, the
 *     answer through H lands in the group, and a person with no member account is refused.
 *   v1.6.0 — 2026-12-16 — B.2: a subscription to V's board made through H brings each new post to the person at home.
 *   v1.5.0 — 2026-12-16 — B.1: a post to a public board on V through H, paced from the person's balance at home.
 *   v1.4.0 — 2026-12-16 — A.6: the money-priced action in V's feed, and a checkout opened by its sku; a free action is not sold.
 *   v1.3.0 — 2026-12-16 — A.4: the app owner's overview on V names H as the server its tools were used from.
 *   v1.2.0 — 2026-12-16 — A.5: a package shared with the person's home account reads through H as the member account, and
 *     one shared with nobody stays closed.
 *   v1.1.0 — 2026-12-16 — A.3: a money offering accepted through H, its charge signed and recorded on both nodes, V's payable
 *     naming H, and a money limit that refuses before anything is booked.
 *   v1.0.0 — 2026-12-16 — Initial (federation phase A.1 and A.2).
 */
import type { Server } from 'node:http';
import { sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { HOME_SIGN_IN_PEER_FROM } from '../src/config/federation.js';
import { memberAccountName } from '../src/services/federation/member-account/account.js';
import { relayAgentName } from '../src/services/federation/member-act/relay-agent.js';
import { useOnDay, utcDayOf } from '../src/services/federation/member-act/use-counter.js';
import { listPayables } from '../src/commerce/payable-book.js';
import { USE_BUDGET_KEY } from '../src/services/federation/member-act/internal/pacing.js';
import { bootNode, setupOperator, addPeer, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession, type McpAgent } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const stamp = Date.now().toString(36);
const H_ID = `aimeat-home-ua-${stamp}`;
const V_ID = `aimeat-visit-ua-${stamp}`;
const EXT = `usetool${stamp}`;
const FILE = `use-${stamp}.html`;
const TOLL = 5;
/** The money price of the tool `sold`, in micro-units: 0.25 EUR. */
const PRICE = 250_000;

let H!: NodeState;
let V!: NodeState;
let person = { name: '', token: '' };
let personGhii = '';
let memberGhii = '';
let agent!: McpAgent;
let offeringId = '';
let boardOnV = '';
let groupId = '';
let session!: McpSession;

async function heartbeat(from: NodeState, to: NodeState): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: HOME_SIGN_IN_PEER_FROM, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', { method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }) });
    assert(r.status === 200, `signed heartbeat ${from.nodeId} → ${to.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
}

const balanceOn = async (n: NodeState, ghii: string): Promise<number> => (await n.storage.getGHII(ghii))?.morselBalance ?? 0;
const vOwner = () => `${V.ownerName}@${V_ID}`;
const today = () => utcDayOf();

/** The person's wallet rows on H of one type for one request. */
async function walletRows(type: string): Promise<Array<{ amount: number; trackingCode?: string; counterpartyGaii?: string }>> {
    const rows = await H.storage.getTransactions(personGhii, 500);
    return rows.filter(r => r.type === type);
}

const cli = (tool: string, token: string, input: Record<string, unknown>): Promise<any> => {
    const def = CONNECT_CLI_TOOLS.find(t => t.name === tool);
    assert(def !== undefined, `${tool} is not in the CLI dispatch table`);
    return def!.handler({ client: new AimeatClient(H.baseUrl, token), config: { node_url: H.baseUrl, agent: 'e2e', owner: person.name }, agentPath: 'e2e' }, input);
};

/** Both nodes' counters of use between them today: what V lent to H's people, and what H's people used on V. */
async function counters(): Promise<{ vIn: number; vCalls: number; hOut: number; hCalls: number }> {
    const v = (await useOnDay(V.storage, today()))[H_ID];
    const h = (await useOnDay(H.storage, today()))[V_ID];
    return { vIn: v?.in ?? 0, vCalls: v?.calls_in ?? 0, hOut: h?.out ?? 0, hCalls: h?.calls_out ?? 0 };
}

/** The counters moved by `morsels` and `calls` on both nodes since `before`. */
async function countersMoved(before: Awaited<ReturnType<typeof counters>>, morsels: number, calls: number): Promise<void> {
    const now = await counters();
    assert(now.vIn - before.vIn === morsels && now.hOut - before.hOut === morsels && now.vCalls - before.vCalls === calls && now.hCalls - before.hCalls === calls,
        `counters moved by ${morsels} morsels and ${calls} calls on both nodes: before ${JSON.stringify(before)}, now ${JSON.stringify(now)}`);
}

const invokeInput = (tool: string) => ({ owner: V.ownerName, app: FILE, tool, input: { query: `q-${stamp}` }, node: V_ID });

console.log('\n=== All use across servers: capabilities, offerings and paced app tools through the home ===\n');

const servers: Server[] = [];
try {
    await test('H and V boot as member peers; the person signs in on V once and gets a member account, and lets H act there', async () => {
        // The blocks of e2e-federation-member-act, which this suite shares: a lane runs one at a time.
        H = await bootNode(suitePort(31500, RUNNER_BASE), H_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(H.server);
        V = await bootNode(suitePort(31600, RUNNER_BASE), V_ID, { federationAuthPolicy: 'all_peers', federationMemberAccounts: true });
        servers.push(V.server);
        await setupOperator(H, `uahomeop${stamp}`);
        await setupOperator(V, `uavisitop${stamp}`);
        await addPeer(H, V_ID, V.baseUrl, V.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await addPeer(V, H_ID, H.baseUrl, H.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await heartbeat(H, V);
        await heartbeat(V, H);
        const p = await registerOwner(H.baseUrl, `uahome${stamp}`);
        person = { name: p.name, token: p.token };
        personGhii = `${p.name}@${H_ID}`;
        memberGhii = `${memberAccountName(personGhii)}@${V_ID}`;
        const signIn = await H.json('/v1/consent', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' }) });
        assert(signIn.status === 201, `sign-in consent: ${signIn.status} ${JSON.stringify(signIn.body?.error)}`);
        const a = await H.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ audience: V_ID }) });
        assert(a.status === 200, `attest: ${a.status} ${JSON.stringify(a.body)}`);
        const s = await V.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
        assert(s.status === 200 && s.body.data.member_account === true, `member account sign-in: ${s.status} ${JSON.stringify(s.body?.data ?? s.body)}`);
        const act = await H.json('/v1/consent', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_act', purpose: 'federation_act' }) });
        assert(act.status === 201, `act consent: ${act.status} ${JSON.stringify(act.body?.error)}`);
        assert(await balanceOn(V, memberGhii) === 0, 'the member account holds no morsels of its own');
        agent = await makeAgent(H.baseUrl, person, ['exchange:read', 'exchange:write', 'ext:invoke', 'work:request', 'social:read', 'memory:read', 'storage:read', 'social:write', 'messages:send', 'messages:read'], `uaagent${stamp}`.slice(0, 30));
        session = await openSession(H.baseUrl, agent.token, 'ua-agent');
    });

    await test('V\'s owner publishes an extension and an app whose tool `paced` paces 5 morsels and `free` none', async () => {
        const manifest = JSON.stringify({
            metadata: { name: EXT, version: '1.0.0', description: 'Use across servers fixture', author: 'e2e' },
            // `sell` is the action the money-priced tool sells; `echo` stays free to call as a capability.
            actions: [{ id: 'echo', method: 'POST', path: '/echo', script: 'echo' }, { id: 'sell', method: 'POST', path: '/sell', script: 'echo' },
                // A raw call sold for money to anyone who finds it in the feed (phase A.6).
                { id: 'paid', method: 'POST', path: '/paid', script: 'echo', commercial: { payMoney: { amount: 100_000, currency: 'EUR' } } },
                // The same with a free trial: one call per caller, two a day for all callers (phase A.6).
                { id: 'tried', method: 'POST', path: '/tried', script: 'echo', commercial: { payMoney: { amount: 100_000, currency: 'EUR' }, trial: { calls: 1, perDay: 2 } } }],
            config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
        });
        const install = await V.json('/v1/extensions', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ manifest, scripts: { echo: 'export default async function(ctx,input){return {input,caller:ctx.caller.gaii,owner:ctx.caller.owner};}' } }) });
        assert(install.status === 201, `install: ${install.status} ${JSON.stringify(install.body?.error)}`);
        assert((await V.json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(V.ownerToken) })).status === 200, 'activate');
        assert((await V.json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(V.ownerToken) })).status === 200, 'aggregate');
        const base = { action_id: `ext:${EXT}:echo`, inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } };
        const saved = await V.json('/v1/memory', {
            method: 'POST', headers: auth(V.ownerToken),
            body: JSON.stringify({ key: `apps.${FILE}.tools`, visibility: 'public', value: { version: 1, tools: [
                { ...base, name: 'paced', tollMorsels: TOLL }, { ...base, name: 'free' },
                { ...base, name: 'sold', action_id: `ext:${EXT}:sell`, outputSchema: { type: 'object', properties: { caller: { type: 'string' } } }, pricesMoney: [{ amount: PRICE, currency: 'EUR' }] },
            ] } }),
        });
        assert(saved.status === 201, `tool manifest: ${saved.status} ${JSON.stringify(saved.body?.error)}`);
        const app = await V.json('/v1/apps', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({
            filename: FILE, name: 'Use across', description: 'Use across servers fixture app.', category: 'tool',
            content: Buffer.from('<!DOCTYPE html><html><body>use across</body></html>', 'utf8').toString('base64') }) });
        assert(app.status === 201, `app: ${app.status} ${JSON.stringify(app.body?.error)}`);
        const listed = await V.json('/v1/exchange/offerings', { method: 'POST', headers: auth(V.ownerToken),
            body: JSON.stringify({ kind: 'app-tool', app_id: FILE, tool: 'sold', title: 'Sold across', usage_terms: { derivatives: true, resale: false, attribution: true } }) });
        assert(listed.status === 201, `offering: ${listed.status} ${JSON.stringify(listed.body?.error)}`);
        offeringId = listed.body.data.offering.offeringId;
    });

    await test('A.1: the agent on H lists V\'s capabilities and calls the extension\'s one through H; on V it ran as the member account\'s relay agent', async () => {
        const list = await callTool(session, 'aimeat_capabilities_list', { node: V_ID, callable: true });
        assert(!list.isError && list.data.node === V_ID && JSON.stringify(list.data.result).includes(`ext:${EXT}:echo`), `list: ${list.text.slice(0, 400)}`);
        const before = await balanceOn(H, personGhii);
        const was = await counters();
        const run = await callTool(session, 'aimeat_capabilities_invoke', { node: V_ID, id: `ext:${EXT}:echo`, input: { query: 'cap' } });
        const relay = `${relayAgentName(agent.gaii)}#${memberAccountName(personGhii)}@${V_ID}`;
        assert(!run.isError && run.data.node === V_ID && JSON.stringify(run.data.result).includes(relay), `invoke ran as the relay agent: ${run.text.slice(0, 400)}`);
        // The action is sold by the paced tool, so calling it straight paces the same: from the person's balance at home.
        const paced = run.data.paced as number;
        assert(paced === TOLL && await balanceOn(H, personGhii) === before - paced, `the capability paced ${paced} from the home balance`);
        await countersMoved(was, paced, 1);
        const offers = await callTool(session, 'aimeat_exchange_offerings', { node: V_ID });
        assert(!offers.isError && offers.data.node === V_ID, `offerings: ${offers.text.slice(0, 400)}`);
    });

    let providerBefore = 0;
    await test('A.2 MCP: the paced tool on V costs the person on H the toll exactly; the hold comes back less what was used', async () => {
        const before = await balanceOn(H, personGhii);
        const was = await counters();
        providerBefore = await balanceOn(V, vOwner());
        const r = await callTool(session, 'aimeat_app_tool_invoke', invokeInput('paced'));
        assert(!r.isError && r.data.node === V_ID && r.data.paced === TOLL, `paced call: ${r.text.slice(0, 400)}`);
        assert(await balanceOn(H, personGhii) === before - TOLL, `H balance ${before} → ${await balanceOn(H, personGhii)}, expected −${TOLL}`);
        const held = (await walletRows('federation_use_hold')).find(x => x.counterpartyGaii === V_ID);
        const back = (await walletRows('federation_use_return')).find(x => x.trackingCode === held?.trackingCode);
        assert(!!held && !!back && -held.amount - back.amount === TOLL, `hold ${JSON.stringify(held)} and return ${JSON.stringify(back)} differ by the toll`);
        assert(await balanceOn(V, memberGhii) === 0, 'the member account ends at 0 on V');
        assert(await balanceOn(V, vOwner()) > providerBefore, 'V\'s app owner is credited for the use');
        await countersMoved(was, TOLL, 1);
    });

    await test('A.2 CLI and REST: the same call over the CLI handler and POST /v1/federation/forward paces the same, and the counters follow', async () => {
        const before = await balanceOn(H, personGhii);
        const was = await counters();
        const c = await cli('aimeat_app_tool_invoke', agent.token, invokeInput('paced'));
        assert(c.ok === true && c.data.node === V_ID && c.data.paced === TOLL, `CLI: ${JSON.stringify(c).slice(0, 400)}`);
        const { node: _n, ...input } = invokeInput('paced');
        void _n;
        const r = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_app_tool_invoke', input }) });
        assert(r.status === 200 && r.body.data.paced === TOLL, `REST: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
        assert(await balanceOn(H, personGhii) === before - 2 * TOLL, 'H balance falls by two tolls');
        assert(await balanceOn(V, memberGhii) === 0, 'the member account ends at 0 on V');
        await countersMoved(was, 2 * TOLL, 2);
    });

    await test('A.4: V\'s app owner reads in the overview that the app\'s tools were used from H, with the calls', async () => {
        const r = await V.json('/v1/overview?range=24h', { headers: auth(V.ownerToken) });
        assert(r.status === 200, `overview: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const item = (r.body.data.items as any[]).find(i => i.id === `tools:${FILE}`);
        const fromH = (item?.from_servers as any[] | undefined)?.find(x => x.node === H_ID);
        assert(!!fromH && fromH.calls >= 3 && Array.isArray(fromH.networks), `the app's row names H: ${JSON.stringify(item)}`);
        // The person's own server, which offers nothing of this app, shows no such row.
        const own = await H.json('/v1/overview?range=24h', { headers: auth(person.token) });
        assert(own.status === 200 && !(own.body.data.items as any[]).some(i => i.id === `tools:${FILE}`), 'H has no row for V\'s app');
    });

    await test('A.2: a tool that does not pace leaves the person\'s balance and the counters as they were', async () => {
        const before = await balanceOn(H, personGhii);
        const was = await counters();
        const useOf = async () => ((await V.json('/v1/overview?range=24h', { headers: auth(V.ownerToken) })).body.data.items as any[]).find(i => i.id === `tools:${FILE}`)?.use ?? 0;
        const used = await useOf();
        const r = await callTool(session, 'aimeat_app_tool_invoke', invokeInput('free'));
        assert(!r.isError && r.data.paced === 0, `free call: ${r.text.slice(0, 400)}`);
        assert(await balanceOn(H, personGhii) === before, 'balance unchanged');
        await countersMoved(was, 0, 0);
        // The free call is use all the same: the owner's Overview counts it.
        const now = await useOf();
        assert(now === used + 1, `the Overview counts the free call: ${used} → ${now}`);
    });

    await test('refusal: a day limit that leaves less than the toll is refused on V, and nothing moves on either node', async () => {
        const spent = (await counters()).hOut;
        const limit = await H.json('/v1/memory', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ key: USE_BUDGET_KEY, value: { morsels_per_day: spent + 3 } }) });
        assert(limit.status === 201, `day limit (a new record): ${limit.status} ${JSON.stringify(limit.body?.error)}`);
        const before = await balanceOn(H, personGhii);
        const provider = await balanceOn(V, vOwner());
        const was = await counters();
        const r = await callTool(session, 'aimeat_app_tool_invoke', invokeInput('paced'));
        assert(r.isError && r.text.startsWith('INSUFFICIENT_MORSELS'), `refused on V: ${r.text.slice(0, 400)}`);
        assert(await balanceOn(H, personGhii) === before, 'H balance unchanged');
        assert(await balanceOn(V, memberGhii) === 0 && await balanceOn(V, vOwner()) === provider, 'V moved nothing');
        await countersMoved(was, 0, 0);
        // The person lifts the limit: a record without a number sets none.
        const lifted = await H.json('/v1/memory', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ key: USE_BUDGET_KEY, value: {} }) });
        assert(lifted.status === 200, `limit lifted (the record updated): ${lifted.status}`);
    });

    await test('refusal: V\'s settlement ceiling for H leaves no room, the call is refused 429, and nothing moves', async () => {
        const was = await counters();
        const set = await V.json(`/v1/federation/peers/${H_ID}/settlement-ceiling`, { method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ settlement_ceiling: was.vIn + 1 }) });
        assert(set.status === 200, `ceiling: ${set.status} ${JSON.stringify(set.body?.error)}`);
        const before = await balanceOn(H, personGhii);
        const r = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_app_tool_invoke', input: { owner: V.ownerName, app: FILE, tool: 'paced', input: { query: 'x' } } }) });
        assert(r.status === 429 && r.body.error?.code === 'QUOTA_EXCEEDED', `ceiling refusal: ${r.status} ${JSON.stringify(r.body?.error)}`);
        assert(await balanceOn(H, personGhii) === before && await balanceOn(V, memberGhii) === 0, 'nothing moved');
        await countersMoved(was, 0, 0);
        await V.json(`/v1/federation/peers/${H_ID}/settlement-ceiling`, { method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ settlement_ceiling: 'none' }) });
    });

    /** The person's tally of money charged on other servers today, per currency (micro-units). */
    const tally = async (): Promise<Record<string, number>> => ((await H.storage.getMemory(personGhii, `federation.work.money.${today()}`))?.value ?? {}) as Record<string, number>;
    const moneyCounters = async () => ({
        vIn: (await useOnDay(V.storage, today()))[H_ID]?.money_in?.EUR ?? 0,
        hOut: (await useOnDay(H.storage, today()))[V_ID]?.money_out?.EUR ?? 0,
    });

    await test('A.3: the agent on H accepts V\'s money offering for the member account through H, and reads the contract back there', async () => {
        const offers = await callTool(session, 'aimeat_exchange_offerings', { node: V_ID });
        assert(!offers.isError && JSON.stringify(offers.data.result).includes(offeringId), `the offering is listed on V: ${offers.text.slice(0, 400)}`);
        const acc = await callTool(session, 'aimeat_exchange_accept', { node: V_ID, offering_id: offeringId, cap_units: 10 * PRICE });
        assert(!acc.isError && acc.data.node === V_ID, `accept: ${acc.text.slice(0, 400)}`);
        const mine = await callTool(session, 'aimeat_exchange_contracts', { node: V_ID });
        assert(!mine.isError && JSON.stringify(mine.data.result).includes('sold'), `the contract reads back on V: ${mine.text.slice(0, 400)}`);
    });

    await test('A.3: the money tool is charged on V, the receipt signs the charge, and both nodes, the tally and V\'s payable agree; V bills H, not the member account', async () => {
        const was = await moneyCounters();
        const before = (await tally()).EUR ?? 0;
        const r = await callTool(session, 'aimeat_app_tool_invoke', invokeInput('sold'));
        assert(!r.isError && Array.isArray(r.data.money) && r.data.money.length === 1 && r.data.money[0].amount === PRICE && r.data.money[0].currency === 'EUR', `charged call: ${r.text.slice(0, 400)}`);
        assert(((await tally()).EUR ?? 0) === before + PRICE, `the person's tally grows by the price: ${JSON.stringify(await tally())}`);
        const now = await moneyCounters();
        assert(now.vIn - was.vIn === PRICE && now.hOut - was.hOut === PRICE, `both counters: before ${JSON.stringify(was)}, now ${JSON.stringify(now)}`);
        const payable = (await listPayables(V.storage, vOwner())).find(p => p.trackingCode === r.data.money[0].id);
        assert(!!payable && payable.billedVia === H_ID && payable.amount > 0, `V's payable names H: ${JSON.stringify(payable)}`);
    });

    await test('refusal: a money limit that leaves less than the price is refused on V before anything is booked', async () => {
        const spent = (await tally()).EUR ?? 0;
        const limit = await H.json('/v1/memory', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ key: USE_BUDGET_KEY, value: { money_per_day: { EUR: spent + PRICE - 1 } } }) });
        assert(limit.status === 200, `money limit (the record updated): ${limit.status} ${JSON.stringify(limit.body?.error)}`);
        const was = await moneyCounters();
        const payables = (await listPayables(V.storage, vOwner())).length;
        const r = await callTool(session, 'aimeat_app_tool_invoke', invokeInput('sold'));
        assert(r.isError, `refused: ${r.text.slice(0, 300)}`);
        assert(((await tally()).EUR ?? 0) === spent, 'the tally is unchanged');
        const now = await moneyCounters();
        assert(now.vIn === was.vIn && now.hOut === was.hOut && (await listPayables(V.storage, vOwner())).length === payables, 'nothing booked on V');
        await H.json('/v1/memory', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ key: USE_BUDGET_KEY, value: {} }) });
    });

    await test('A.5: a private data package V\'s owner shared with the person\'s home account reads through H as the member account; one shared with nobody stays closed', async () => {
        const pkg = `ua-towns-${stamp}`;
        const closed = `ua-closed-${stamp}`;
        const mem = await V.json('/v1/memory', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ key: 'ua.towns', value: [{ town: 'Oulu', n: 1 }, { town: 'Kemi', n: 2 }], visibility: 'private' }) });
        assert(mem.status === 201, `memory: ${mem.status}`);
        for (const name of [pkg, closed]) {
            const d = await V.json(`/v1/dataproducts/${name}`, { method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ title: 'Towns', sources: [{ kind: 'memory', key: 'ua.towns' }], visibility: 'private' }) });
            assert(d.status === 201, `define ${name}: ${d.status} ${JSON.stringify(d.body?.error)}`);
            const r = await V.json(`/v1/dataproducts/${name}/run`, { method: 'POST', headers: auth(V.ownerToken), body: '{}' });
            assert(r.status === 201, `run ${name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        }
        const share = await V.json('/v1/parties/share', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ recipient: personGhii, display_name: 'Person', package: pkg, purpose: 'Planning', days: 30 }) });
        assert(share.status === 201, `share to the home account: ${share.status} ${JSON.stringify(share.body?.error)}`);
        const read = await callTool(session, 'aimeat_datapackage_export', { node: V_ID, ref: `pkg:${V.ownerName}/${pkg}`, resource: 'rows', format: 'json' });
        assert(!read.isError && read.data.node === V_ID && JSON.stringify(read.data.result).includes('Kemi'), `the rows read through H: ${read.text.slice(0, 400)}`);
        const refused = await callTool(session, 'aimeat_datapackage_export', { node: V_ID, ref: `pkg:${V.ownerName}/${closed}`, resource: 'rows', format: 'json' });
        assert(refused.isError && !refused.text.includes('Kemi'), `the package shared with nobody stays closed: ${refused.text.slice(0, 300)}`);
    });

    await test('A.6: V\'s product feed lists the money-priced action, and a buyer opens a checkout for it by that sku', async () => {
        const feed = await V.json('/v1/commerce/feed');
        assert(feed.status === 200, `feed: ${feed.status}`);
        const sku = `ext-call:${EXT}:paid`;
        const p = (feed.body.products as any[]).find(x => x.id === sku);
        assert(!!p && p.price?.amount === 100_000 && p.price?.currency === 'EUR', `the action is in the feed: ${JSON.stringify(p)}`);
        assert(!(feed.body.products as any[]).some(x => x.id === `ext-call:${EXT}:echo`), 'a free action is not in the feed');
        const buyer = await registerOwner(V.baseUrl, `uabuyer${stamp}`);
        const open = await V.json('/acp/v1/checkout_sessions', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ items: [{ id: sku, quantity: 1 }] }) });
        assert(open.status === 201 && open.body.line_items?.[0]?.id === sku && open.body.line_items[0].unit_price === 100_000, `checkout: ${open.status} ${JSON.stringify(open.body).slice(0, 400)}`);
        const bad = await V.json('/acp/v1/checkout_sessions', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ items: [{ id: `ext-call:${EXT}:echo`, quantity: 1 }] }) });
        assert(bad.status === 422, `a free action is not sold: ${bad.status} ${JSON.stringify(bad.body).slice(0, 200)}`);
    });

    await test('A.6 trial: each caller runs V\'s priced action once free, all callers twice a day; the feed names the trial', async () => {
        const sku = `ext-call:${EXT}:tried`;
        const p = ((await V.json('/v1/commerce/feed')).body.products as any[]).find(x => x.id === sku);
        assert(p?.trial?.calls === 1 && p.trial.per_day === 2 && p.trial.account === 'required', `the feed names the trial: ${JSON.stringify(p)}`);
        const before = await balanceOn(H, personGhii);
        const first = await callTool(session, 'aimeat_capabilities_invoke', { node: V_ID, id: `ext:${EXT}:tried`, input: { query: 'first try' } });
        assert(!first.isError && JSON.stringify(first.data?.result).includes('first try'), `the person's first call through H runs free: ${first.text.slice(0, 300)}`);
        assert(await balanceOn(H, personGhii) === before, 'the trial call paced nothing at home');
        const again = await callTool(session, 'aimeat_capabilities_invoke', { node: V_ID, id: `ext:${EXT}:tried`, input: { query: 'again' } });
        assert(again.isError && again.text.includes('PAYMENT_REQUIRED') && again.text.includes('free trial calls are used'), `the second asks for payment: ${again.text.slice(0, 300)}`);
        const run = (token: string, query: string) => V.json(`/v1/ext/${EXT}/tried`, { method: 'POST', headers: auth(token), body: JSON.stringify({ query }) });
        const second = await registerOwner(V.baseUrl, `uatry${stamp}`);
        const ok = await run(second.token, 'second caller');
        assert(ok.status === 200 && JSON.stringify(ok.body).includes('second caller'), `another caller on V runs free: ${ok.status} ${JSON.stringify(ok.body).slice(0, 200)}`);
        const third = await registerOwner(V.baseUrl, `uatryb${stamp}`);
        const late = await run(third.token, 'third caller');
        assert(late.status === 402 && String(late.body?.error?.message).includes('used for today'), `the third is past the day's trial calls: ${late.status} ${JSON.stringify(late.body?.error)}`);
        const rec = await V.json(`/v1/memory/${encodeURIComponent(`ext.trial.${EXT}.tried`)}`, { headers: auth(V.ownerToken) });
        const v = rec.body?.data?.value;
        assert(v?.dayCalls === 2 && Object.keys(v.callers).length === 2 && !JSON.stringify(v).includes(third.name), `V's owner reads two trial calls of two callers, kept as digests: ${JSON.stringify(v)}`);
    });

    await test('B.1: the agent on H posts to a public board on V through H; V shows the post, and its pacing came from the person\'s balance at home', async () => {
        const made = await V.json('/v1/boards', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ name: `UA public ${stamp}`, visibility: 'public' }) });
        assert(made.status === 201, `board: ${made.status} ${JSON.stringify(made.body?.error)}`);
        const boardId = made.body.data.id;
        const before = await balanceOn(H, personGhii);
        const r = await callTool(session, 'aimeat_board_post', { node: V_ID, board_id: boardId, title: `From home ${stamp}`, body: 'Posted through the home.' });
        assert(!r.isError && r.data.node === V_ID && typeof r.data.paced === 'number' && r.data.paced > 0, `post: ${r.text.slice(0, 400)}`);
        assert(await balanceOn(H, personGhii) === before - r.data.paced, 'the person paid the pacing at home');
        assert(await balanceOn(V, memberGhii) === 0, 'the member account ends at 0 on V');
        const read = await V.json(`/v1/boards/${boardId}/posts`, { headers: auth(V.ownerToken) });
        assert(read.status === 200 && JSON.stringify(read.body).includes(`From home ${stamp}`), `V shows the post: ${read.status} ${JSON.stringify(read.body).slice(0, 300)}`);
        boardOnV = boardId;
    });

    await test('B.2: the agent on H subscribes to the board on V through H; a new post there reaches the person at home', async () => {
        const sub = await callTool(session, 'aimeat_board_subscribe', { node: V_ID, board_id: boardOnV });
        assert(!sub.isError && sub.data.node === V_ID, `subscribe: ${sub.text.slice(0, 300)}`);
        const title = `Fresh notice ${stamp}`;
        const post = await V.json(`/v1/boards/${boardOnV}/posts`, { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ title, body: 'Something new on V.' }) });
        assert(post.status === 201, `V's owner posts: ${post.status} ${JSON.stringify(post.body?.error)}`);
        let seen = '';
        for (let i = 0; i < 120 && !seen.includes(title); i++) {
            const asks = await H.json('/v1/messages/requests', { headers: auth(person.token) });
            const inbox = await H.json('/v1/messages/inbox', { headers: auth(person.token) });
            seen = JSON.stringify({ asks: asks.body?.data, inbox: inbox.body?.data });
            if (!seen.includes(title)) await new Promise(r => setTimeout(r, 50));
        }
        assert(seen.includes(title), `the notice reached the person at home: ${seen.slice(0, 400)}`);
    });

    /** Wait until the person's inbox or requests at home hold `text`; answers what was seen. */
    async function homeHolds(text: string): Promise<string> {
        // The person takes V's owner as a contact first, so the copies land in the inbox, not in one waiting request.
        await H.json(`/v1/messages/requests/${encodeURIComponent(vOwner())}/accept`, { method: 'POST', headers: auth(person.token) });
        let seen = '';
        for (let i = 0; i < 120 && !seen.includes(text); i++) {
            const asks = await H.json('/v1/messages/requests', { headers: auth(person.token) });
            const inbox = await H.json('/v1/messages/inbox', { headers: auth(person.token) });
            seen = JSON.stringify({ asks: asks.body?.data, inbox: inbox.body?.data });
            if (!seen.includes(text)) await new Promise(r => setTimeout(r, 50));
        }
        return seen;
    }

    await test('B.3: V\'s owner starts a group with the person by their home account; their member account takes part, and the first message reaches home', async () => {
        const subject = `Harvest team ${stamp}`;
        const g = await V.json('/v1/messages/groups', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ members: [personGhii], subject, body: 'Welcome to the team.' }) });
        assert(g.status === 201, `group: ${g.status} ${JSON.stringify(g.body).slice(0, 400)}`);
        groupId = g.body.data.id ?? g.body.data.conversation_id;
        assert(typeof groupId === 'string' && JSON.stringify(g.body.data).includes(memberGhii), `the member account is in the group: ${JSON.stringify(g.body.data).slice(0, 400)}`);
        // A person added directly (their member account takes V's owner) is told by the group's first message.
        assert(['added', 'invited'].includes(g.body.data.members?.[0]?.result), `the member account's outcome: ${JSON.stringify(g.body.data.members)}`);
        assert((await homeHolds('Welcome to the team.')).includes('Welcome to the team.'), 'the group\'s first message reached the person at home');
        if (g.body.data.members[0].result === 'invited') {
            const ans = await callTool(session, 'aimeat_dm_group_answer', { node: V_ID, conversation_id: groupId, accept: true, as_owner: true });
            assert(!ans.isError && ans.data.node === V_ID, `accept: ${ans.text.slice(0, 300)}`);
        }
    });

    await test('B.3: a message in the group reaches the person at home, and the agent\'s answer through H lands in the group on V', async () => {
        const text = `Pick them on Friday ${stamp}`;
        const sent = await V.json('/v1/messages', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ conversation_id: groupId, body: text }) });
        assert(sent.status === 201, `V's owner writes in the group: ${sent.status} ${JSON.stringify(sent.body?.error)}`);
        assert((await homeHolds(text)).includes(text), 'the group message reached the person at home');
        const reply = `Friday works ${stamp}`;
        const r = await callTool(session, 'aimeat_dm_send', { node: V_ID, to: `group:${groupId}`, conversation_id: groupId, body: reply });
        assert(!r.isError && r.data.node === V_ID, `the answer through H: ${r.text.slice(0, 300)}`);
        const thread = await V.json(`/v1/messages/conversations/${groupId}`, { headers: auth(V.ownerToken) });
        assert(thread.status === 200 && JSON.stringify(thread.body).includes(reply), `V's owner reads the answer in the group: ${thread.status} ${JSON.stringify(thread.body).slice(0, 300)}`);
    });

    await test('B.3 refusal: a person of another server with no member account here is refused from a group, and no group is made', async () => {
        const stranger = `nobody${stamp}@${H_ID}`;
        const g = await V.json('/v1/messages/groups', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ members: [stranger], subject: `Nobody ${stamp}`, body: 'Hello.' }) });
        expectRefusal(g, 400, 'NO_MEMBERS');
        assert(JSON.stringify(g.body).includes('CROSS_NODE_UNSUPPORTED') && JSON.stringify(g.body).includes('member account'), `the reason names the member account: ${JSON.stringify(g.body).slice(0, 300)}`);
        const list = await V.json('/v1/messages/conversations', { headers: auth(V.ownerToken) });
        assert(list.status === 200 && !JSON.stringify(list.body).includes(`Nobody ${stamp}`), `no group was made: ${list.status} ${JSON.stringify(list.body).slice(0, 300)}`);
    });
} finally {
    for (const s of servers) s.close();
}

finish();
