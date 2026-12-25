/**
 * @file test/e2e-mcp-commerce.ts
 * @description E2E for the MCP commerce tools (TARGET-033/034 over MCP): scope-gated visibility
 *   (commerce:sell / commerce:buy vs a narrow agent), PSP credentials (masked status — the secret
 *   never appears in any response), app-tool manifest publish + discovery in the node catalog,
 *   offer money pricing in 6-decimal micro-units, and a cross-owner app-tool purchase completed
 *   end-to-end over the MCP surface (task-path fulfillment + fee arithmetic on the wallets).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=mcp-commerce
 * @version-history
 *   2026-12-14 — 5b2: the CLI handlers of aimeat_commerce_psp_set and _psp_delete run with the owner's session
 *     store and remove the card key, read back on GET /v1/commerce/payout and psp_status; the same handlers
 *     with the owner's agent token are refused and change nothing (Rule 2b, stub scan batch A).
 *   2026-11-28 — 11b: aimeat_checkout_delete removes an unfinished session, refuses the completed one and
 *     an agent without commerce:buy (secaudit2026nov26).
 *   2026-11-20 — 7b asserted that `mcpshop` is refused because the id must carry its extension; that
 *     was the old design. It now asserts the bare name reads the manifest and an unknown name is refused
 *     with a hint (services/app/app-ref.ts, wish-sovelluksen-nimi-ilman-html-p-tett-kaikkialla).
 *   2026-10-17 — 2, 5d: the narrow agent is offered checkout_open and invoice_set (permission ask,
 *     mcp/permission-ask-gate.ts), and each call is refused SCOPE_DENIED with the allow address;
 *     psp_set needs commerce:psp, outside every wildcard, and stays off the list.
 *   2026-10-16 — 5c, 5d: aimeat_commerce_invoice_set turns invoice credit on and off for the owner and
 *     keeps the other rails; an agent without commerce:sell is not offered it and changes nothing.
 *   v1.6.0 — 2026-10-16 — psp_delete is screen-only like psp_set (decision D5; QA audit D2-02): test 5
 *     asserts its refusal and that the key stays, and the owner removes it through DELETE
 *     /v1/commerce/payout/stripe; test 5b holds the merge on that route (the x402 address survives) and
 *     that the refused tool removes neither. The old tests asserted the agent's delete, the very
 *     difference from REST the finding named.
 *   v1.5.0 — 2026-10-12 — The seller manifest and the test 6 tool carry their morsel amounts as
 *     tollMorsels, and test 8 sets the offer's pacing with toll_morsels, instead of price.morsels and
 *     price_morsels, which node 4.0.0 refuses with MORSEL_PRICE_REMOVED; tests 7 to 11 had failed in a
 *     cascade from those writes. Test 8 asserts the deprecated `price` mirror on 3.x and its absence on
 *     4.0.0. New test 8b keeps the old price_morsels as its subject: read as pacing on 3.x, refused
 *     with MORSEL_PRICE_REMOVED and nothing written on 4.0.0.
 *   v1.4.0 — 2026-10-11 — 9 and 10 asserted the old model, where the tool's morsel amount was a price: the session is free with 3 morsels of pacing, and the receipt's `pacing` carries the split.
 *   v1.3.0 — 2026-10-01 — psp_set is screen-only (decision D5): test 3 asserts its refusal, and the
 *     tests that need card credentials set them through the owner's Wallet route.
 *   v1.2.0 — 2026-09-16 — Test 4b: psp_set takes webhook_secret, and both secrets are stored encrypted.
 *   v1.1.0 — 2026-08-11 — Test 5b: psp_delete clears the card credentials and leaves the seller's
 *     x402 payout address in the same record standing, which is what the REST delete has always done.
 *   v1.0.0 — 2026-07-14 — Initial MCP commerce suite
 */

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../src/config/pacing.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function signMsg(privB64: string, msg: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}

function parseSSE(text: string): any[] {
    const out: any[] = [];
    for (const evt of text.split('\n\n')) {
        let data = '';
        for (const line of evt.trim().split('\n')) if (line.startsWith('data: ')) data += line.slice(6);
        if (data) { try { out.push(JSON.parse(data)); } catch { /* skip */ } }
    }
    return out;
}

/** One MCP session (OAuth token + streamable HTTP session id) with a tools/call helper. */
class McpSession {
    token = ''; sessionId = ''; rpcId = 0;
    constructor(private path: string = '/v1/mcp') {}
    async rpc(method: string, params: Record<string, any> = {}) {
        const id = ++this.rpcId;
        const res = await fetch(`${BASE}${this.path}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
                ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
                ...(this.sessionId ? { 'mcp-session-id': this.sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        const sid = res.headers.get('mcp-session-id');
        if (sid) this.sessionId = sid;
        const ct = res.headers.get('content-type') ?? '';
        let body: any;
        if (ct.includes('text/event-stream')) {
            const messages = parseSSE(await res.text());
            body = messages.find(m => m.id === id) ?? messages[0] ?? {};
        } else body = await res.json();
        return { status: res.status, body };
    }
    async call(name: string, args: Record<string, any> = {}) {
        const { body } = await this.rpc('tools/call', { name, arguments: args });
        const text = body.result?.content?.[0]?.text ?? '';
        let data: any = null;
        try { data = JSON.parse(text); } catch { /* non-JSON tool text */ }
        return { isError: !!body.result?.isError, text, data };
    }
    async init(agentGaii: string, agentPrivKey: string) {
        const reg = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'MCP Commerce E2E', redirect_uris: [] }) });
        assert(reg.status === 201, `oauth register ${reg.status}`);
        const ts = new Date().toISOString();
        const pkce = mcpPkce(BASE);
        const params = new URLSearchParams({
            response_type: 'code', client_id: reg.body.client_id, gaii: agentGaii,
            signature: await signMsg(agentPrivKey, agentGaii + NODE_ID + ts), timestamp: ts,
            ...authorizeParams(pkce),
        });
        const auth = await json(`/v1/mcp/authorize?${params}`);
        assert(typeof auth.body.code === 'string', `authorize: ${JSON.stringify(auth.body)}`);
        const tok = await json('/v1/mcp/token', {
            method: 'POST',
            body: JSON.stringify({ grant_type: 'authorization_code', code: auth.body.code, client_id: reg.body.client_id, client_secret: reg.body.client_secret, ...tokenParams(pkce) }),
        });
        assert(tok.status === 200, `token ${tok.status}`);
        this.token = tok.body.access_token;
        const init = await this.rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'MCP Commerce E2E', version: '1.0.0' } });
        assert(init.status === 200 && init.body.result !== undefined, `initialize ${init.status}`);
        await fetch(`${BASE}${this.path}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
                Authorization: `Bearer ${this.token}`, 'mcp-session-id': this.sessionId, 'mcp-protocol-version': '2025-03-26',
            },
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        });
    }
}

async function setupOwner(label: string) {
    const name = `mcpcom${label}${Date.now().toString(36)}`;
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'MCP Commerce', password: 'McpCom1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'MCP Commerce', password: 'McpCom1234' }) }); }
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'McpCom1234');
    return { name, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
async function balance(token: string): Promise<number> {
    const r = await json('/v1/wallet', { headers: auth(token) });
    return Number(r.body.data.balance ?? r.body.data.total ?? 0);
}

console.log('\n=== AIMEAT MCP Commerce E2E ===\n');

// ─── Setup: neutral operator-catcher, buyer owner + MCP agents, seller owner (REST side) ───

let buyerOwner: Awaited<ReturnType<typeof setupOwner>>;
let sellerOwner: Awaited<ReturnType<typeof setupOwner>>;
const mcp = new McpSession();       // commerce-scoped agent
const narrow = new McpSession();    // memory-only agent (scope filter check)
let sellerAppRef = '';
let traderGaii = '', traderKey = ''; // reused for the /v2/mcp/commerce session

await test('Setup: owners + commerce-scoped and narrow MCP agents + seller manifest', async () => {
    await setupOwner('o'); // fresh-DB operator self-heal catcher (fee neutrality)
    buyerOwner = await setupOwner('b');
    sellerOwner = await setupOwner('s');

    // Commerce-scoped agent: granular scopes, NOT '*', to prove the gates open exactly right.
    const a1 = await json('/v1/agents', {
        method: 'POST', headers: auth(buyerOwner.token),
        body: JSON.stringify({ name: 'trader', owner: buyerOwner.name, capabilities: ['commerce'], scopes: ['commerce:buy', 'commerce:sell', 'commerce:psp', 'memory:read', 'memory:write'] }),
    });
    assert(a1.status === 201, `trader ${a1.status}: ${JSON.stringify(a1.body.error)}`);
    traderGaii = a1.body.data.agent.gaii;
    traderKey = a1.body.data.private_key;
    await mcp.init(traderGaii, traderKey);

    // Narrow agent: memory scopes only — commerce tools must be filtered from its surface.
    const a2 = await json('/v1/agents', {
        method: 'POST', headers: auth(buyerOwner.token),
        body: JSON.stringify({ name: 'narrowbot', owner: buyerOwner.name, capabilities: ['memory'], scopes: ['memory:read', 'memory:write'] }),
    });
    assert(a2.status === 201, `narrowbot ${a2.status}`);
    await narrow.init(a2.body.data.agent.gaii, a2.body.data.private_key);

    // Seller side over REST (the cross-owner counterparty): an agent + a priced task-path app-tool.
    const vendor = await json('/v1/agents', {
        method: 'POST', headers: auth(sellerOwner.token),
        body: JSON.stringify({ name: 'vendor', owner: sellerOwner.name, capabilities: ['social'] }),
    });
    assert(vendor.status === 201, `vendor ${vendor.status}`);
    sellerAppRef = `${sellerOwner.name}/shop.html`;
    const manifest = { tools: [{ name: 'concierge', description: 'White-glove run (task path)', tollMorsels: 3, agent: 'vendor' }] };
    const w = await json('/v1/memory', { method: 'POST', headers: auth(sellerOwner.token), body: JSON.stringify({ key: 'apps.shop.html.tools', value: manifest, visibility: 'public' }) });
    assert(w.status === 200 || w.status === 201, `seller manifest ${w.status}`);
});

// ─── Phase 1: scope-gated tool surface ───
console.log('\nPhase 1 — Scope-gated surface');

await test('1. Commerce agent sees all 9 commerce tools', async () => {
    const { body } = await mcp.rpc('tools/list', {});
    const names = new Set(body.result.tools.map((t: any) => t.name));
    for (const n of ['aimeat_commerce_psp_set', 'aimeat_commerce_psp_status', 'aimeat_commerce_psp_delete',
        'aimeat_app_tools_publish', 'aimeat_app_tools_get', 'aimeat_offer_price_set',
        'aimeat_checkout_open', 'aimeat_checkout_complete', 'aimeat_checkout_list']) {
        assert(names.has(n), `missing ${n}`);
    }
});

await test('2. Narrow agent (memory-only): psp_set is filtered, checkout_open is listed and refused with the allow address', async () => {
    const { body } = await narrow.rpc('tools/list', {});
    const names = new Set(body.result.tools.map((t: any) => t.name));
    assert(!names.has('aimeat_commerce_psp_set'), 'psp_set must be filtered (commerce:psp, outside every wildcard)');
    // Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool on the list and the call is refused with the allow address.
    assert(names.has('aimeat_checkout_open'), 'checkout_open is listed (commerce:buy is one-press)');
    const r = await narrow.call('aimeat_checkout_open', {});
    assert(r.isError && r.text.startsWith('SCOPE_DENIED') && r.text.includes('/v1/allow?'), `checkout_open is refused with the allow address: ${r.text.slice(0, 200)}`);
    assert(names.has('aimeat_app_tools_get'), 'app_tools_get is ungated (public manifests)');
});

// ─── Phase 2: PSP credentials (masked, never echoed) ───
console.log('\nPhase 2 — PSP credentials');

const SECRET = 'sk_test_mcp_secret_9x8y7z_TAIL';

/** The owner sets the card credentials on the Wallet page; this is the route that page calls. */
const setPsp = (body: Record<string, string>) => json('/v1/commerce/payout/stripe', {
    method: 'PUT', headers: auth(buyerOwner.token), body: JSON.stringify(body),
});

await test('3. FAILURE: psp_set is screen-only: it refuses an agent, stores nothing, and gives the Wallet link', async () => {
    // Since 2026-10-01 (decision D5): a key that moves money is entered by the owner on the screen,
    // as PUT /v1/commerce/payout/stripe already required. This tool stored it for an agent before.
    const r = await mcp.call('aimeat_commerce_psp_set', { provider: 'stripe', secret_key: SECRET });
    assert(r.isError && /^SCREEN_ONLY/.test(r.text) && /tab=wallet/.test(r.text), `refusal: ${r.text}`);
    assert(!r.text.includes(SECRET), 'the secret must never appear in the response');
    const st = await mcp.call('aimeat_commerce_psp_status', {});
    assert(st.data.configured === false, `nothing was stored: ${st.text}`);
    const set = await setPsp({ provider: 'stripe', secret_key: SECRET });
    assert(set.status === 200, `owner sets it on the Wallet route: ${set.status} ${JSON.stringify(set.body.error)}`);
});

await test('4. psp_status is masked; the raw record is private to the owner', async () => {
    const r = await mcp.call('aimeat_commerce_psp_status', {});
    assert(!r.isError && r.data.configured === true, `status: ${r.text}`);
    assert(!r.text.includes(SECRET), 'status must not leak the secret');
    // Cross-owner public read of the record must not exist (visibility private).
    const pub = await json(`/v1/memory/${encodeURIComponent(`${buyerOwner.name}@${NODE_ID}`)}/commerce.psp`);
    assert(pub.status === 404 && pub.body.error?.code === 'NOT_FOUND' && !JSON.stringify(pub.body).includes(SECRET), `commerce.psp must not be publicly readable: ${pub.status}`);
});

await test('4b. The webhook signing secret is stored encrypted beside the key, and psp_status never shows it', async () => {
    const HOOK = 'whsec_mcp_hook_secret_5c3e';
    const r = await setPsp({ provider: 'stripe', secret_key: SECRET, webhook_secret: HOOK });
    assert(r.status === 200, `owner sets both: ${r.status} ${JSON.stringify(r.body.error)}`);
    const st = await mcp.call('aimeat_commerce_psp_status', {});
    assert(!st.text.includes(HOOK) && !st.text.includes(SECRET), 'status must not leak either secret');
    const raw = await json('/v1/memory/commerce.psp', { headers: auth(buyerOwner.token) });
    const text = JSON.stringify(raw.body);
    assert(raw.status === 200 && !text.includes(HOOK) && !text.includes(SECRET), `stored in the clear: ${text.slice(0, 200)}`);
    // The memory door shows the stored secret as configured with its last four characters.
    assert(raw.body.data?.value?.webhookSecret?.configured === true && raw.body.data.value.webhookSecret.hint === '…5c3e',
        `the webhook secret was not stored: ${text.slice(0, 300)}`);
});

await test('5. FAILURE: psp_delete is screen-only: it refuses an agent, the key stays, and the owner removes it', async () => {
    const del = await mcp.call('aimeat_commerce_psp_delete', {});
    assert(del.isError && /^SCREEN_ONLY/.test(del.text) && /tab=wallet/.test(del.text), `refusal: ${del.text}`);
    const kept = await mcp.call('aimeat_commerce_psp_status', {});
    assert(kept.data.configured === true, `the refused delete removed the key: ${kept.text}`);
    const own = await json('/v1/commerce/payout/stripe', { method: 'DELETE', headers: auth(buyerOwner.token) });
    assert(own.status === 200, `the owner's removal: ${own.status} ${JSON.stringify(own.body.error)}`);
    const st = await mcp.call('aimeat_commerce_psp_status', {});
    assert(st.data.configured === false, `status after the owner's removal: ${st.text}`);
});

await test('5b. removing the card key on the Wallet route leaves the stablecoin payout address standing', async () => {
    // commerce.psp holds BOTH rails: the card credentials and the seller's x402 payout address.
    // The tool used to drop the whole record, so removing a Stripe key also erased a hand-typed
    // on-chain address that four validation steps guard on the way in. DELETE
    // /v1/commerce/payout/stripe has always merged instead; this is the same act, so it merges too.
    const ADDRESS = '0x1111111111111111111111111111111111111111';
    const put = await json('/v1/commerce/payout/x402', {
        method: 'PUT', headers: auth(buyerOwner.token), body: JSON.stringify({ address: ADDRESS }),
    });
    assert(put.status === 200, `x402 address ${put.status}: ${JSON.stringify(put.body.error)}`);

    const set = await setPsp({ provider: 'stripe', secret_key: SECRET });
    assert(set.status === 200, `owner sets the key: ${set.status}`);
    const refused = await mcp.call('aimeat_commerce_psp_delete', {});
    assert(refused.isError, `the agent's delete: ${refused.text}`);
    const before = await json('/v1/commerce/payout', { headers: auth(buyerOwner.token) });
    assert(before.body.data.stripe.configured === true && String(before.body.data.x402.address).toLowerCase() === ADDRESS,
        `the refused tool changed the record: ${JSON.stringify(before.body.data)}`);
    const del = await json('/v1/commerce/payout/stripe', { method: 'DELETE', headers: auth(buyerOwner.token) });
    assert(del.status === 200, `the owner's removal: ${del.status}`);

    const payout = await json('/v1/commerce/payout', { headers: auth(buyerOwner.token) });
    assert(payout.status === 200, `payout read ${payout.status}`);
    assert(payout.body.data.stripe.configured === false, `card credentials should be gone: ${JSON.stringify(payout.body.data.stripe)}`);
    assert(String(payout.body.data.x402.address).toLowerCase() === ADDRESS,
        `the payout address must survive: ${JSON.stringify(payout.body.data.x402)}`);
});

// Rule 2b, stub scan 2026-12-14: the node MCP tools are screen-only by design (decision D5), so the
// success path of aimeat_commerce_psp_set and _psp_delete is the CLI dispatch handler run with the
// owner's own session; the same handler run with the owner's agent token is refused and changes nothing.
await test('5b2. The CLI handlers of psp_set and psp_delete: the owner\'s session stores and removes the key, the owner reads both on the payout route, an agent token is refused', async () => {
    const cli = (tool: string, token: string, input: Record<string, unknown>) => {
        const def = CONNECT_CLI_TOOLS.find(t => t.name === tool);
        assert(!!def, `${tool} is not in the CLI dispatch table`);
        return def!.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input) as Promise<any>;
    };
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: traderGaii, timestamp: ts, signature: await signMsg(traderKey, traderGaii + ts) }) });
    assert(tok.status === 200, `trader token ${tok.status}`);
    const agentToken = tok.body.data.token as string;
    const payout = async () => (await json('/v1/commerce/payout', { headers: auth(buyerOwner.token) })).body.data;
    const ADDRESS = '0x1111111111111111111111111111111111111111';
    assert((await payout()).stripe.configured === false, 'no card key before');

    const refusedSet = await cli('aimeat_commerce_psp_set', agentToken, { provider: 'stripe', secret_key: SECRET });
    assert(refusedSet.ok === false, `the agent's CLI set: ${JSON.stringify(refusedSet).slice(0, 200)}`);
    assert((await payout()).stripe.configured === false, 'the refused set stored nothing');

    const set = await cli('aimeat_commerce_psp_set', buyerOwner.token, { provider: 'stripe', secret_key: SECRET });
    assert(set.ok === true && !JSON.stringify(set).includes(SECRET), `the owner's CLI set: ${JSON.stringify(set).slice(0, 200)}`);
    const stored = await payout();
    assert(stored.stripe.configured === true && stored.stripe.provider === 'stripe' && String(stored.stripe.keyHint).endsWith('TAIL'),
        `the owner reads the key stored: ${JSON.stringify(stored.stripe)}`);
    const st = await mcp.call('aimeat_commerce_psp_status', {});
    assert(st.data.configured === true && !st.text.includes(SECRET), `the agent's status reads it too: ${st.text.slice(0, 200)}`);

    const refusedDel = await cli('aimeat_commerce_psp_delete', agentToken, {});
    assert(refusedDel.ok === false, `the agent's CLI delete: ${JSON.stringify(refusedDel).slice(0, 200)}`);
    assert((await payout()).stripe.configured === true, 'the refused delete removed nothing');

    const del = await cli('aimeat_commerce_psp_delete', buyerOwner.token, {});
    assert(del.ok === true, `the owner's CLI delete: ${JSON.stringify(del).slice(0, 200)}`);
    const after = await payout();
    assert(after.stripe.configured === false && after.stripe.keyHint == null, `the owner reads the key gone: ${JSON.stringify(after.stripe)}`);
    assert(String(after.x402.address).toLowerCase() === ADDRESS, `the stablecoin address stays: ${JSON.stringify(after.x402)}`);
    const st2 = await mcp.call('aimeat_commerce_psp_status', {});
    assert(st2.data.configured === false, `the agent's status reads it gone: ${st2.text.slice(0, 200)}`);
});

await test('5c. invoice_set turns invoice credit on and off for the owner from chat, and keeps the other rails', async () => {
    // The chat path for PUT /v1/commerce/payout/invoice (QA audit S8-03): the same function writes
    // the owner's commerce.psp, so the stablecoin address set in 5b stays.
    const on = await mcp.call('aimeat_commerce_invoice_set', { accept_immediate: true });
    assert(!on.isError && on.data.invoice_accept_immediate === true, `turn on: ${on.text}`);
    const st = await mcp.call('aimeat_commerce_psp_status', {});
    assert(st.data.invoice_accept_immediate === true, `psp_status reports it: ${st.text}`);
    const payout = await json('/v1/commerce/payout', { headers: auth(buyerOwner.token) });
    assert(payout.body.data.invoice?.accept_immediate === true, `the owner's payout page reads it: ${JSON.stringify(payout.body.data.invoice)}`);
    assert(String(payout.body.data.x402.address).toLowerCase() === '0x1111111111111111111111111111111111111111',
        `the stablecoin address survives the merge: ${JSON.stringify(payout.body.data.x402)}`);
    const off = await mcp.call('aimeat_commerce_invoice_set', { accept_immediate: false });
    assert(!off.isError && off.data.invoice_accept_immediate === false, `turn off: ${off.text}`);
});

await test('5d. FAILURE: invoice_set is refused to an agent without commerce:sell, and its call changes nothing', async () => {
    const { body } = await narrow.rpc('tools/list', {});
    // Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool on the list and the call is refused with the allow address.
    assert(body.result.tools.some((t: any) => t.name === 'aimeat_commerce_invoice_set'), 'invoice_set is listed (commerce:sell is one-press)');
    const r = await narrow.call('aimeat_commerce_invoice_set', { accept_immediate: true });
    assert(r.isError && r.text.startsWith('SCOPE_DENIED') && r.text.includes('/v1/allow?'), `the narrow agent's call: ${r.text}`);
    const payout = await json('/v1/commerce/payout', { headers: auth(buyerOwner.token) });
    assert(payout.body.data.invoice?.accept_immediate === false, `the refused call changed the setting: ${JSON.stringify(payout.body.data.invoice)}`);
});

// ─── Phase 3: app-tool manifest + offer pricing (seller side, own owner) ───
console.log('\nPhase 3 — Selling config');

await test('6. app_tools_publish declares a priced tool; it lands in the node catalog', async () => {
    const r = await mcp.call('aimeat_app_tools_publish', {
        app_id: 'mcpshop.html',
        tools: [{ name: 'summarize', description: 'Paid summary (task path)', tollMorsels: 2, priceMoney: { amount: 2000, currency: 'EUR' } }],
    });
    assert(!r.isError, `publish: ${r.text}`);
    assert(r.data.tools[0].sku === `app-tool:${buyerOwner.name}/mcpshop.html:summarize`, `sku: ${r.text}`);
    assert(r.data.tools[0].fulfillment === 'task' && r.data.tools[0].priced === true, `entry: ${r.text}`);
    const cat = await json('/v1/commerce/tools');
    const entry = (cat.body.tools || []).find((t: any) => t.sku === r.data.tools[0].sku);
    assert(!!entry && entry.priceMoney?.amount === 2000 && entry.priceMoney?.currency === 'EUR', `catalog: ${JSON.stringify(entry)}`);
});

await test('7. app_tools_get reads own manifest; invalid manifest is rejected loudly', async () => {
    const r = await mcp.call('aimeat_app_tools_get', { app_id: 'mcpshop.html' });
    assert(!r.isError && r.data.manifest.tools[0].name === 'summarize', `get: ${r.text}`);
    const bad = await mcp.call('aimeat_app_tools_publish', { app_id: 'mcpshop.html', tools: [{ name: 'BAD NAME WITH SPACES' }] });
    assert(bad.isError && bad.text.includes('INVALID_TOOL_MANIFEST'), `invalid manifest: ${bad.text}`);
});

await test('7c. A manifest past the memory value ceiling is refused, and the good one survives', async () => {
    // The manifest is a memory record, and it used to be written straight to storage — so none of
    // memory's ceilings applied to it. The schema allows 200 tools and a 10 000-character
    // description each, which is 2 MB against a 1024 kB per-value budget, so the only thing that
    // would ever have bounded this record was the check that was missing. Every later read of that
    // key would have paid for it.
    const fat = Array.from({ length: 200 }, (_, i) => ({
        name: `bloat${i}`, description: 'x'.repeat(10_000),
    }));
    const r = await mcp.call('aimeat_app_tools_publish', { app_id: 'mcpfat.html', tools: fat });
    assert(r.isError, `a 2 MB manifest was accepted: ${r.text.slice(0, 200)}`);
    assert(/QUOTA_EXCEEDED|exceeds limit/i.test(r.text), `expected a size refusal, got: ${r.text.slice(0, 200)}`);

    // The positive control, and the "nothing was half-written" check in one: the manifest published
    // in test 6 is still readable and unchanged.
    const still = await mcp.call('aimeat_app_tools_get', { app_id: 'mcpshop.html' });
    assert(!still.isError && still.data.manifest.tools[0].name === 'summarize',
        `the earlier manifest did not survive: ${still.text.slice(0, 200)}`);
});

await test('7b. The name without ".html" reads the manifest; a missed name NAMES the manifests this owner does publish', async () => {
    // An agent that read `mcpshop.apps.…` asked for "mcpshop". That was refused until 2026-11-20; the
    // name without the extension now names the same manifest (services/app/app-ref.ts), even before
    // the app is published.
    const bare = await mcp.call('aimeat_app_tools_get', { app_id: 'mcpshop' });
    assert(!bare.isError && bare.data.manifest?.tools?.[0]?.name === 'summarize', `the bare name reads the manifest: ${bare.text.slice(0, 200)}`);
    // A name that matches nothing still fails, and names what is actually there, without `.html`.
    const r = await mcp.call('aimeat_app_tools_get', { app_id: 'mcpshoq' });
    assert(r.isError, `a wrong id must still fail: ${r.text}`);
    assert(r.text.includes('APP_TOOLS_NOT_FOUND'), `keeps its code: ${r.text}`);
    assert(r.text.includes('mcpshop'), `names the real app, got: ${r.text}`);
});

await test('8. offer_price_set sets an own offer\'s pacing amount in morsels + a price in EUR micro-units', async () => {
    // Base offer doc via REST (owner token passes requireRole("agent") for own agents).
    const pub = await json('/v1/agents/trader/offers', {
        method: 'PUT', headers: auth(buyerOwner.token),
        body: JSON.stringify({ offers: [{ id: 'research', title: 'Research run', ask: 'I research a topic.', deliverable: { format: 'document', sample: 'untested' } }] }),
    });
    assert(pub.status === 200, `offers publish ${pub.status}: ${JSON.stringify(pub.body.error)}`);
    const r = await mcp.call('aimeat_offer_price_set', {
        agent_name: 'trader', offer_id: 'research',
        toll_morsels: 7, money_amount_micros: 1500000, money_currency: 'EUR', visibility: 'public',
    });
    assert(!r.isError, `price_set: ${r.text}`);
    assert(r.data.tollMorsels === 7 && r.data.priceMoney.amount === 1500000 && r.data.priceMoney.currency === 'EUR', `priced: ${r.text}`);
    // On 3.x the answer also carries the old `price` as a deprecated mirror of the pacing amount; 4.0.0 drops it.
    if (await removedOn(BASE, MORSEL_PRICE_FIELDS_REMOVED_IN)) {
        assert(r.data.price === undefined, `4.0.0 answers no deprecated price mirror: ${r.text}`);
    } else {
        assert(r.data.price?.morsels === 7 && typeof r.data.price?.deprecated === 'string', `deprecated price mirror: ${r.text}`);
    }
    const back = await json('/v1/agents/trader/offers', { headers: auth(buyerOwner.token) });
    const offer = (back.body.data.offers || []).find((o: any) => o.id === 'research');
    assert(offer?.priceMoney?.amount === 1500000 && offer?.visibility === 'public' && offer?.tollMorsels === 7, `persisted: ${JSON.stringify(offer)}`);
    // Foreign agent names never resolve (GAII is built from the SESSION owner).
    const foreign = await mcp.call('aimeat_offer_price_set', { agent_name: 'vendor', offer_id: 'x', toll_morsels: 1 });
    assert(foreign.isError && foreign.text.includes('AGENT_NOT_FOUND'), `foreign agent: ${foreign.text}`);
});

await test('8b. offer_price_set with the old price_morsels: 3.x reads it as the pacing amount, 4.0.0 refuses it with MORSEL_PRICE_REMOVED and writes nothing', async () => {
    const r = await mcp.call('aimeat_offer_price_set', { agent_name: 'trader', offer_id: 'research', price_morsels: 4 });
    const back = async () => ((await json('/v1/agents/trader/offers', { headers: auth(buyerOwner.token) })).body.data.offers || [])
        .find((o: any) => o.id === 'research');
    if (await removedOn(BASE, MORSEL_PRICE_FIELDS_REMOVED_IN)) {
        assert(r.isError && r.text.startsWith('MORSEL_PRICE_REMOVED'), `4.0.0 refuses price_morsels: ${r.text}`);
        const offer = await back();
        assert(offer?.tollMorsels === 7, `nothing was written: ${JSON.stringify(offer)}`);
    } else {
        assert(!r.isError && r.data.tollMorsels === 4, `3.x reads price_morsels as the pacing amount: ${r.text}`);
        const offer = await back();
        assert(offer?.tollMorsels === 4, `stored as the pacing amount: ${JSON.stringify(offer)}`);
    }
});

// ─── Phase 4: buying over MCP (cross-owner app-tool, task-path fulfillment) ───
console.log('\nPhase 4 — Buying over MCP');

let boughtSessionId = '';

await test('9. checkout_open quotes the seller app-tool', async () => {
    const r = await mcp.call('aimeat_checkout_open', {
        items: [{ kind: 'app-tool', app: sellerAppRef, tool: 'concierge', input: { brief: 'mcp purchase' } }],
        note: 'bought over MCP',
    });
    assert(!r.isError, `open: ${r.text}`);
    boughtSessionId = r.data.session.id;
    // The tool's old morsel price is its pacing amount (2026-10-11): free in money, 3 morsels of pacing.
    assert(r.data.session.total === 0 && r.data.session.pacingMorsels === 3 && r.data.session.sellerOwner === sellerOwner.name, `quote: ${JSON.stringify(r.data.session)}`);
});

await test('10. checkout_complete charges the buyer owner the pacing + queues the seller task (pacing arithmetic)', async () => {
    const buyerBefore = await balance(buyerOwner.token);
    const sellerBefore = await balance(sellerOwner.token);
    const r = await mcp.call('aimeat_checkout_complete', { session_id: boughtSessionId });
    assert(!r.isError, `complete: ${r.text}`);
    const s = r.data.session;
    const p = s.receipt?.pacing ?? {};
    assert(s.status === 'completed' && s.receipt.charged === 0 && p.morsels === 3, `receipt: ${JSON.stringify(s.receipt)}`);
    assert(p.morsels === p.burned + p.fee + p.providerEarned, 'pacing arithmetic');
    assert((s.fulfillment?.taskIds || []).length === 1, `taskIds: ${JSON.stringify(s.fulfillment)}`);
    assert(await balance(buyerOwner.token) === buyerBefore - 3, 'buyer owner debited the pacing');
    assert(await balance(sellerOwner.token) === sellerBefore + p.providerEarned, 'seller owner credited the rest of the pacing');
    const tasks = await json('/v1/agents/vendor/tasks', { headers: auth(sellerOwner.token) });
    const task = (tasks.body.data.tasks || []).find((t: any) => t.id === s.fulfillment.taskIds[0]);
    assert(!!task && String(task.description).includes('mcp purchase'), 'seller task carries the buyer input');
});

await test('11. checkout_list shows the purchase; unknown session errors cleanly', async () => {
    const r = await mcp.call('aimeat_checkout_list', { limit: 10 });
    assert(!r.isError, `list: ${r.text}`);
    assert((r.data || []).some((s: any) => s.id === boughtSessionId), 'purchase in the list');
    const ghost = await mcp.call('aimeat_checkout_complete', { session_id: 'cs_no-such-session' });
    assert(ghost.isError && ghost.text.includes('SESSION_NOT_FOUND'), `ghost: ${ghost.text}`);
});

// secaudit2026nov26: nobody could remove a checkout session. The buyer's AI removes an unfinished
// one; a completed one is the purchase record and is refused with the reason.
await test('11b. checkout_delete removes an unfinished session and refuses the completed one (SESSION_COMPLETED)', async () => {
    const opened = await mcp.call('aimeat_checkout_open', {
        items: [{ kind: 'app-tool', app: sellerAppRef, tool: 'concierge', input: { brief: 'opened to be removed' } }],
    });
    assert(!opened.isError, `open: ${opened.text}`);
    const id = opened.data.session.id as string;
    const removed = await mcp.call('aimeat_checkout_delete', { session_id: id });
    assert(!removed.isError && removed.data.removed === true, `delete an open session: ${removed.text}`);
    const gone = await mcp.call('aimeat_checkout_list', { limit: 50 });
    assert(!(gone.data || []).some((s: any) => s.id === id), 'the removed session is not listed');
    const kept = await mcp.call('aimeat_checkout_delete', { session_id: boughtSessionId });
    assert(kept.isError && kept.text.includes('SESSION_COMPLETED'), `delete the completed purchase: ${kept.text}`);
    const still = await mcp.call('aimeat_checkout_list', { limit: 50 });
    assert((still.data || []).some((s: any) => s.id === boughtSessionId && s.status === 'completed'), 'the completed purchase stays');
    const narrowed = await narrow.call('aimeat_checkout_delete', { session_id: boughtSessionId });
    assert(narrowed.isError && narrowed.text.startsWith('SCOPE_DENIED'), `an agent without commerce:buy: ${narrowed.text.slice(0, 200)}`);
});

// ─── Phase 5: the /v2/mcp/commerce surface ───
console.log('\nPhase 5 — Commerce surface');

await test('12. /v2/mcp/commerce serves the selling baseline and nothing else', async () => {
    const ent = new McpSession('/v2/mcp/commerce');
    await ent.init(traderGaii, traderKey);
    const { body } = await ent.rpc('tools/list', {});
    const names = new Set(body.result.tools.map((t: any) => t.name));
    // Baseline present (scope-permitting): commerce + the memory a listing lives in.
    for (const n of ['aimeat_commerce_psp_status', 'aimeat_app_tools_publish', 'aimeat_checkout_open', 'aimeat_app_tools_get', 'aimeat_memory_read']) {
        assert(names.has(n), `commerce baseline missing ${n}`);
    }
    // Surface discipline: unrelated core tools stay off this surface.
    assert(!names.has('aimeat_board_post') && !names.has('aimeat_admin_mint'), 'non-commerce tools stay off the commerce surface');
    // The surface is fully usable, not just listable.
    const st = await ent.call('aimeat_commerce_psp_status', {});
    assert(!st.isError && st.data.configured === false, `psp status over commerce surface: ${st.text}`);
});

await test('13. Unknown v2 role still rejects cleanly', async () => {
    const res = await fetch(`${BASE}/v2/mcp/nonsense`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    const body = await res.json() as any;
    assert(res.status === 400 && String(body.error?.message).includes('commerce'), `unknown role: ${res.status} ${JSON.stringify(body.error)}`);
});

console.log(`\n${'═'.repeat(50)}`);
console.log(`MCP Commerce E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('═'.repeat(50));
await new Promise<void>(r => process.stdout.write('', r));
process.exit(failed > 0 ? 1 : 0);
