/**
 * @file test/e2e-seller-deactivated.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A paid contract waits while its seller's account is deactivated (Jouni, 2026-12-22).
 *
 *   The operator deactivates the seller. A buyer who holds a contract for a data package, an extension
 *   action or an app tool is refused 403 ACCOUNT_DISABLED on REST, OData, the file address, MCP and the
 *   CLI, with words that say nothing was charged, and neither the contract's meter nor the balance moves.
 *   After the account opens again the same contracts work and are charged as before.
 *   Kept meanwhile: a signed-in person reads a package the seller opened to everyone signed in here, and
 *   a person the seller carries with a grant calls the extension, both free of charge.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=seller-deactivated
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, decision 4).
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
interface Answer { status: number; body: Body }
const call = (path: string, opts: { token?: string; body?: unknown; method?: string } = {}): Promise<Answer> => json<Body>(path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;
const stamp = Date.now() % 10_000_000;

const PKG = `away${stamp}`, OPEN = `awayopen${stamp}`, EXT = `awayext${stamp}`, APP = `away${stamp}.html`;
let OP = { name: '', token: '' }, seller = { name: '', token: '' }, buyer = { name: '', token: '' }, guest = { name: '', token: '' };
let mcp!: McpSession;
let csvPath = '';

interface Meter { calls: number; spent: number }
/** The buyer's three contracts as the node counts them, and the buyer's balance. */
async function meters(): Promise<{ pkg: Meter; ext: Meter; tool: Meter; balance: number }> {
    const list = ((await call('/v1/exchange/entitlements', { token: buyer.token })).body.data?.entitlements ?? []) as Body[];
    const of = (ext: string, action: string): Meter => {
        const e = list.find(x => x.ext === ext && x.action === action);
        return { calls: Number(e?.budget?.calls ?? -1), spent: Number(e?.budget?.spent_units ?? -1) };
    };
    const w = (await call('/v1/wallet', { token: buyer.token })).body.data;
    return {
        pkg: of(`datapkg:${seller.name}/${PKG}`, 'read'), ext: of(`apptool:${seller.name}/${APP}`, 'raw'),
        tool: of(`apptool:${seller.name}/${APP}`, 'brief'), balance: Number(w?.balance ?? w?.total ?? 0),
    };
}

const invoke = (token: string, action = 'raw') => call(`/v1/ext/${EXT}/${action}`, { token, body: { q: 'hi' } });
const toolCall = (token: string) => call(`/v1/apps/${seller.name}/${APP}/webmcp/tools/brief`, { token, body: { input: { q: 'hi' } } });
/** Every way the buyer uses the three contracts: its name, and the refusal as "status CODE: words" or 'ok'. */
async function everyWay(): Promise<Array<[string, string]>> {
    const rest = async (what: string, r: Promise<Answer>): Promise<[string, string]> => {
        const a = await r;
        return [what, a.status === 200 ? 'ok' : `${a.status} ${a.body?.error?.code}: ${a.body?.error?.message}`];
    };
    const over = async (what: string, name: string, args: Body): Promise<[string, string]> => {
        const a = await callTool(mcp, name, args);
        return [what, a.isError ? a.text : 'ok'];
    };
    return [
        await rest('the package\'s rows', call(`/v1/datapackages/${seller.name}/${PKG}/rows/items`, { token: buyer.token })),
        await rest('the OData set', call(`/v1/odata/${seller.name}/${PKG}/items`, { token: buyer.token })),
        await rest('the CSV address', call(csvPath, { token: buyer.token })),
        await over('the package over MCP', 'aimeat_datapackage_export', { ref: `pkg:${seller.name}/${PKG}`, resource: 'items', format: 'json' }),
        await rest('the extension action', invoke(buyer.token)),
        await over('the extension action over MCP', 'aimeat_extension_invoke', { extension_name: EXT, action_id: 'raw', input: { q: 'hi' } }),
        await rest('the app tool', toolCall(buyer.token)),
        await over('the app tool over MCP', 'aimeat_app_tool_invoke', { owner: seller.name, app: APP, tool: 'brief', input: { q: 'hi' } }),
    ];
}

console.log('\n=== A paid contract while its seller\'s account is deactivated ===\n');

await test('setup: a seller with a paid package, an open one, a paid extension action and a paid app tool; a buyer with a contract for each', async () => {
    const op = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw', `swop${stamp}`); OP = { name: op.name, token: op.token };
    const s = await registerOwner(BASE, `swsell${stamp}`); seller = { name: s.name, token: s.token };
    const b = await registerOwner(BASE, `swbuy${stamp}`); buyer = { name: b.name, token: b.token };
    const g = await registerOwner(BASE, `swguest${stamp}`); guest = { name: g.name, token: g.token };

    const rows = [{ id: 1, label: 'one' }, { id: 2, label: 'two' }];
    for (const [name, visibility] of [[PKG, 'private'], [OPEN, 'members']] as const) {
        const p = await call('/v1/datapackages', { token: seller.token, body: { name, changes: 'first', visibility, resources: [{ name: 'items', rows }] } });
        assert(p.status === 201, `publish ${name}: ${show(p)}`);
        if (name === PKG) csvPath = new URL(p.body.data.resources[0].url).pathname;
        const sold = await call(`/v1/datapackages/${seller.name}/${name}/exchange`, { token: seller.token, method: 'PUT', body: {
            model: 'per_read', prices_money: [{ amount: 10_000, currency: 'EUR' }], usage_terms: { derivatives: true, resale: false, attribution: true },
        } });
        assert(sold.status === 200, `sell ${name}: ${show(sold)}`);
    }

    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'seller deactivated e2e', author: 'e2e' },
        actions: [{ id: 'raw', method: 'POST', path: '/raw', script: 'work' }, { id: 'tooled', method: 'POST', path: '/tooled', script: 'work' }],
        config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    const inst = await call('/v1/extensions', { token: seller.token, body: { manifest, scripts: { work: 'export default async function(ctx, input){ return { echo: input }; }' } } });
    assert([200, 201].includes(inst.status), `install: ${show(inst)}`);
    assert((await call(`/v1/extensions/${EXT}/activate`, { token: seller.token, method: 'POST' })).status === 200, 'activate');
    assert((await call('/v1/admin/capabilities/aggregate', { token: OP.token, method: 'POST' })).status === 200, 'aggregate');
    const tool = (name: string, action: string) => ({
        name, description: 'A paced product', action_id: `ext:${EXT}:${action}`, tollMorsels: 4, exchange: true,
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, outputSchema: { type: 'object', properties: { echo: {} } },
        usageTerms: { derivatives: true, resale: false, attribution: true },
    });
    const put = await call('/v1/memory', { token: seller.token, body: { key: `apps.${APP}.tools`, visibility: 'public', value: { version: 1, tools: [tool('raw', 'raw'), tool('brief', 'tooled')] } } });
    assert([200, 201].includes(put.status), `tool manifest: ${show(put)}`);

    const listed = ((await call('/v1/exchange/offerings', { token: buyer.token })).body.data.offerings as Body[]).filter(o => o.providerOwner === seller.name);
    const offeringOf = (ext: string, action: string) => listed.find(o => o.ext === ext && o.action === action)?.offeringId as string;
    for (const [ext, action] of [[`datapkg:${seller.name}/${PKG}`, 'read'], [`apptool:${seller.name}/${APP}`, 'raw'], [`apptool:${seller.name}/${APP}`, 'brief']] as const) {
        const acc = await call('/v1/exchange/entitlements', { token: buyer.token, body: { offering_id: offeringOf(ext, action) } });
        assert(acc.status === 201, `accept ${ext}/${action}: ${show(acc)}`);
    }
    const grant = await call('/v1/exchange/grants', { token: seller.token, body: { consumer: guest.name, offering_id: offeringOf(`apptool:${seller.name}/${APP}`, 'raw'), note: 'carried by the seller' } });
    assert(grant.status === 201, `grant: ${show(grant)}`);
    mcp = await openSession(BASE, (await makeAgent(BASE, buyer, ['*'])).token, 'seller-deactivated');
});

let before!: Awaited<ReturnType<typeof meters>>;

await test('USE: the contracts work on every surface, and each call is counted once', async () => {
    const start = await meters();
    for (const [what, answer] of await everyWay()) assert(answer === 'ok', `${what}: ${answer}`);
    before = await meters();
    assert(before.pkg.calls === start.pkg.calls + 4 && before.pkg.spent === start.pkg.spent + 40_000, `four paid reads: ${JSON.stringify([start.pkg, before.pkg])}`);
    assert(before.ext.calls === start.ext.calls + 2 && before.tool.calls === start.tool.calls + 2, `two calls of each: ${JSON.stringify([start, before])}`);
    assert(before.balance === start.balance - 16, `4 calls of 4 morsels: ${start.balance} → ${before.balance}`);
});

await test('while the seller is deactivated every paid use is refused with one code, and nothing is counted or charged', async () => {
    const off = await call(`/v1/admin/owners/${seller.name}/disable`, { token: OP.token, method: 'POST', body: {} });
    assert(off.status === 200, `disable: ${show(off)}`);
    for (const [what, answer] of await everyWay()) {
        assert(answer.includes('ACCOUNT_DISABLED'), `${what}: ${answer}`);
        assert(/seller is not available now/.test(answer) && /Nothing was charged/.test(answer) && /Your contract stays/.test(answer), `${what} does not say it: ${answer}`);
    }
    const rest = await invoke(buyer.token);
    assert(rest.status === 403, `the REST status: ${show(rest)}`);
    const after = await meters();
    assert(JSON.stringify(after) === JSON.stringify(before), `counted or charged: ${JSON.stringify([before, after])}`);
});

await test('USE: what the seller opened for free is read meanwhile, by a signed-in person and by one the seller carries', async () => {
    const open = await call(`/v1/datapackages/${seller.name}/${OPEN}/rows/items`, { token: guest.token });
    assert(open.status === 200 && open.body.data.rows.length === 2, `the package open to everyone signed in: ${show(open)}`);
    const had = Number((await call('/v1/wallet', { token: guest.token })).body.data.balance);
    const carried = await invoke(guest.token);
    assert(carried.status === 200, `the carried call: ${show(carried)}`);
    assert(Number((await call('/v1/wallet', { token: guest.token })).body.data.balance) === had, 'the carried person paid');
});

await test('USE: the account opens again, and the same contracts work and are charged as before', async () => {
    const on = await call(`/v1/admin/owners/${seller.name}/enable`, { token: OP.token, method: 'POST', body: {} });
    assert(on.status === 200, `enable: ${show(on)}`);
    for (const [what, answer] of await everyWay()) assert(answer === 'ok', `${what} after the account opened: ${answer}`);
    const after = await meters();
    assert(after.pkg.calls === before.pkg.calls + 4 && after.ext.calls === before.ext.calls + 2 && after.tool.calls === before.tool.calls + 2,
        `counted again: ${JSON.stringify([before, after])}`);
});

finish();
