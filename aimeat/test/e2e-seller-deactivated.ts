/**
 * @file test/e2e-seller-deactivated.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A paid contract runs to its end although its seller's account is closed (Jouni,
 *   2026-12-22).
 *
 *   The operator deactivates the seller. A buyer who has paid a month of a data package, and one who
 *   holds a paced contract for an extension action or an app tool, uses them on REST, OData, the file
 *   address and MCP as before, and an outside party reads the block of reads it bought. A call that would
 *   take new money for the seller (a price for each read) is a new sale: 403 ACCOUNT_DISABLED, with
 *   nothing counted or charged.
 *   The operator can stop those contracts too, over REST, MCP and the CLI: then every one of them answers
 *   ACCOUNT_DISABLED, nothing is counted or charged, and the buyer is told once. Opening the account ends
 *   the stop. What costs nobody anything is read through all of it: a package open to everyone signed in
 *   here, and a call the seller carries with a grant.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=seller-deactivated
 * @version-history
 *   v2.0.0 — 2026-12-22 — A paid contract runs to its end, a call that takes new money is refused, and the
 *     operator's stop on REST, MCP and the CLI (Jouni, 2026-12-22). In v1 every paid contract waited.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, decision 4).
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

type Body = Record<string, any>;
interface Answer { status: number; body: Body }
const call = (path: string, opts: { token?: string; basic?: string; body?: unknown; method?: string } = {}): Promise<Answer> => json<Body>(path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: {
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.basic ? { Authorization: `Basic ${Buffer.from(opts.basic, 'utf8').toString('base64')}` } : {}),
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;
const stamp = Date.now() % 10_000_000;

const PKG = `away${stamp}`, EACH = `awayeach${stamp}`, OPEN = `awayopen${stamp}`, EXT = `awayext${stamp}`, APP = `away${stamp}.html`;
let OP = { name: '', token: '' }, seller = { name: '', token: '' }, buyer = { name: '', token: '' }, guest = { name: '', token: '' };
let mcp!: McpSession, opMcp!: McpSession, buyerAdmin!: McpSession;
let opAgent = '';
let csvPath = '';
/** The outside party's credential: it bought four reads of EACH before the closing. */
let party = '';

interface Meter { calls: number; spent: number }
/** The buyer's contracts as the node counts them, and the buyer's balance. */
async function meters(): Promise<{ pkg: Meter; each: Meter; ext: Meter; tool: Meter; balance: number }> {
    const list = ((await call('/v1/exchange/entitlements', { token: buyer.token })).body.data?.entitlements ?? []) as Body[];
    const of = (ext: string, action: string): Meter => {
        const e = list.find(x => x.ext === ext && x.action === action);
        return { calls: Number(e?.budget?.calls ?? -1), spent: Number(e?.budget?.spent_units ?? -1) };
    };
    const w = (await call('/v1/wallet', { token: buyer.token })).body.data;
    return {
        pkg: of(`datapkg:${seller.name}/${PKG}`, 'read'), each: of(`datapkg:${seller.name}/${EACH}`, 'read'),
        ext: of(`apptool:${seller.name}/${APP}`, 'raw'), tool: of(`apptool:${seller.name}/${APP}`, 'brief'),
        balance: Number(w?.balance ?? w?.total ?? 0),
    };
}

const invoke = (token: string, action = 'raw') => call(`/v1/ext/${EXT}/${action}`, { token, body: { q: 'hi' } });
const toolCall = (token: string) => call(`/v1/apps/${seller.name}/${APP}/webmcp/tools/brief`, { token, body: { input: { q: 'hi' } } });
const rest = async (what: string, r: Promise<Answer>): Promise<[string, string]> => {
    const a = await r;
    return [what, a.status === 200 ? 'ok' : `${a.status} ${a.body?.error?.code}: ${a.body?.error?.message}`];
};
/** Every way the buyer uses what is paid for: its name, and the refusal as "status CODE: words" or 'ok'. */
async function everyWay(): Promise<Array<[string, string]>> {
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
/** The package with a price for each read, on REST and MCP. */
const eachWay = async (): Promise<Array<[string, string]>> => {
    const a = await callTool(mcp, 'aimeat_datapackage_export', { ref: `pkg:${seller.name}/${EACH}`, resource: 'items', format: 'json' });
    return [
        await rest('a read with a price', call(`/v1/datapackages/${seller.name}/${EACH}/rows/items`, { token: buyer.token })),
        ['a read with a price over MCP', a.isError ? a.text : 'ok'],
    ];
};
const partyRead = () => rest('the outside party\'s read', call(`/v1/datapackages/${seller.name}/${EACH}/rows/items`, { basic: party }));
const allOk = (answers: Array<[string, string]>, when: string) => { for (const [what, a] of answers) assert(a === 'ok', `${what} ${when}: ${a}`); };
const allRefused = (answers: Array<[string, string]>, words: RegExp) => {
    for (const [what, a] of answers) {
        assert(a.includes('ACCOUNT_DISABLED'), `${what}: ${a}`);
        assert(/seller is not available now/.test(a) && /Nothing was charged/.test(a) && /Your contract stays/.test(a) && words.test(a), `${what} does not say it: ${a}`);
    }
};
const listed = async (): Promise<Body> => ((await call('/v1/admin/owners', { token: OP.token })).body.data.owners as Body[]).find(o => o.name === seller.name)!;
const notices = async (): Promise<Body[]> =>
    ((await call('/v1/notifications?limit=100', { token: buyer.token })).body.data.notifications as Body[]).filter(n => n.type === 'exchange_seller_stopped');
const disable = (token: string, body: Body) => call(`/v1/admin/owners/${seller.name}/disable`, { token, body });

console.log('\n=== A paid contract while its seller\'s account is closed ===\n');

await test('setup: a seller with packages, a paced extension action and a paced app tool; a buyer with a contract for each, and an outside party with four reads', async () => {
    const op = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw', `swop${stamp}`); OP = { name: op.name, token: op.token };
    const s = await registerOwner(BASE, `swsell${stamp}`); seller = { name: s.name, token: s.token };
    const b = await registerOwner(BASE, `swbuy${stamp}`); buyer = { name: b.name, token: b.token };
    const g = await registerOwner(BASE, `swguest${stamp}`); guest = { name: g.name, token: g.token };

    const rows = [{ id: 1, label: 'one' }, { id: 2, label: 'two' }];
    for (const [name, visibility, model, amount] of [
        [PKG, 'private', 'per_month', 5_000_000], [EACH, 'private', 'per_read', 100_000], [OPEN, 'members', 'per_read', 10_000],
    ] as const) {
        const p = await call('/v1/datapackages', { token: seller.token, body: { name, changes: 'first', visibility, resources: [{ name: 'items', rows }] } });
        assert(p.status === 201, `publish ${name}: ${show(p)}`);
        if (name === PKG) csvPath = new URL(p.body.data.resources[0].url).pathname;
        const sold = await call(`/v1/datapackages/${seller.name}/${name}/exchange`, { token: seller.token, method: 'PUT', body: {
            model, prices_money: [{ amount, currency: 'EUR' }], usage_terms: { derivatives: true, resale: false, attribution: true },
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

    const offers = ((await call('/v1/exchange/offerings', { token: buyer.token })).body.data.offerings as Body[]).filter(o => o.providerOwner === seller.name);
    const offeringOf = (ext: string, action: string) => offers.find(o => o.ext === ext && o.action === action)?.offeringId as string;
    for (const [ext, action] of [
        [`datapkg:${seller.name}/${PKG}`, 'read'], [`datapkg:${seller.name}/${EACH}`, 'read'],
        [`apptool:${seller.name}/${APP}`, 'raw'], [`apptool:${seller.name}/${APP}`, 'brief'],
    ] as const) {
        const acc = await call('/v1/exchange/entitlements', { token: buyer.token, body: { offering_id: offeringOf(ext, action) } });
        assert(acc.status === 201, `accept ${ext}/${action}: ${show(acc)}`);
    }
    const grant = await call('/v1/exchange/grants', { token: seller.token, body: { consumer: guest.name, offering_id: offeringOf(`apptool:${seller.name}/${APP}`, 'raw'), note: 'carried by the seller' } });
    assert(grant.status === 201, `grant: ${show(grant)}`);

    const open = await call(`/v1/exchange/offerings/${offeringOf(`datapkg:${seller.name}/${EACH}`, 'read')}/buy`, { body: { party: { display_name: 'Reading Room', kind: 'program' }, reads: 4, handler: 'test.money' } });
    assert(open.status === 201, `the outside party opens a purchase: ${show(open)}`);
    const done = await call(`/v1/exchange/purchases/${open.body.data.purchase.id}/complete`, { body: { handler: 'test.money', instrument: 'card' } });
    assert(done.status === 200 && done.body.data.connection?.key, `and pays: ${show(done)}`);
    party = `${done.body.data.connection.authentication.basic.user}:${done.body.data.connection.key}`;

    const buying = await makeAgent(BASE, buyer, ['*']);
    // An agent spends money on a contract only within the daily limit its owner set.
    const limit = await call(`/v1/agents/${buying.name}/purchase-limit`, { token: buyer.token, method: 'PUT', body: { currency: 'EUR', per_day: 5 } });
    assert(limit.status === 200, `the agent's daily limit: ${show(limit)}`);
    mcp = await openSession(BASE, buying.token, 'seller-deactivated');
    opAgent = (await makeAgent(BASE, OP, ['operator:admin'])).token;
    opMcp = await openSession(BASE, opAgent, 'seller-deactivated-op');
    buyerAdmin = await openSession(BASE, (await makeAgent(BASE, buyer, ['operator:admin'])).token, 'seller-deactivated-buyer-admin');
});

let before!: Awaited<ReturnType<typeof meters>>;

await test('USE: the contracts work on every surface, and each call is counted once', async () => {
    const start = await meters();
    allOk([...await everyWay(), ...await eachWay(), await partyRead()], 'before the closing');
    before = await meters();
    assert(before.pkg.calls === start.pkg.calls + 4, `four reads of the paid month: ${JSON.stringify([start.pkg, before.pkg])}`);
    assert(before.each.calls === start.each.calls + 2 && before.each.spent === start.each.spent + 200_000, `two reads with a price: ${JSON.stringify([start.each, before.each])}`);
    assert(before.ext.calls === start.ext.calls + 2 && before.tool.calls === start.tool.calls + 2, `two calls of each: ${JSON.stringify([start, before])}`);
    assert(before.balance === start.balance - 16, `4 calls of 4 morsels: ${start.balance} → ${before.balance}`);
});

await test('USE: the seller\'s account is closed, and what the buyers have paid for works to its end on every surface', async () => {
    const off = await disable(OP.token, {});
    assert(off.status === 200 && off.body.data.paid_contracts_stopped === false && off.body.data.buyers_told === 0, `disable: ${show(off)}`);
    assert((await listed()).paid_contracts_stopped === false, `the operator's list: ${JSON.stringify(await listed())}`);
    allOk([...await everyWay(), await partyRead()], 'after the closing');
    const after = await meters();
    assert(after.pkg.calls === before.pkg.calls + 4 && after.pkg.spent === before.pkg.spent, `the paid month is counted and costs nothing more: ${JSON.stringify([before.pkg, after.pkg])}`);
    assert(after.ext.calls === before.ext.calls + 2 && after.tool.calls === before.tool.calls + 2, `counted: ${JSON.stringify([before, after])}`);
    assert((await notices()).length === 0, 'nobody is told about a stop that is not there');
    before = after;
});

await test('while the account is closed a call that would take new money is refused with one code, and nothing is counted or charged', async () => {
    const answers = await eachWay();
    allRefused(answers, /this call would be a new purchase/);
    assert(answers[0]![1].startsWith('403 '), `the REST status: ${answers[0]![1]}`);
    const after = await meters();
    assert(sameJson(after, before), `counted or charged: ${JSON.stringify([before, after])}`);
    const shares = await call('/v1/parties/me', { basic: party });
    assert(shares.status === 403 && shares.body.error?.code === 'ACCOUNT_DISABLED', `the outside party reaches what it bought and nothing else: ${show(shares)}`);
});

await test('the operator stops the paid contracts too: every use is refused, nothing is counted or charged, and the buyer is told once', async () => {
    const foreign = await disable(buyer.token, { stop_paid_contracts: true });
    assert(foreign.status === 403, `a person who is not an operator: ${show(foreign)}`);
    const wrong = await disable(OP.token, { stop_paid_contracts: 'yes' });
    assert(wrong.status === 400, `not a true or false: ${show(wrong)}`);
    allOk([await partyRead()], 'after the refused tries');

    const on = await disable(OP.token, { stop_paid_contracts: true });
    assert(on.status === 200 && on.body.data.paid_contracts_stopped === true && on.body.data.buyers_told === 1, `stop: ${show(on)}`);
    assert((await listed()).paid_contracts_stopped === true, 'the operator\'s list shows it');
    allRefused([...await everyWay(), ...await eachWay()], /operator of this server stopped its contracts/);
    const [, read] = await partyRead();
    assert(read.startsWith('403 ACCOUNT_DISABLED'), `the outside party: ${read}`);
    const after = await meters();
    assert(sameJson(after, before), `counted or charged: ${JSON.stringify([before, after])}`);
    const [notice] = await notices();
    assert(notice?.title?.includes(seller.name) && notice.body.includes(PKG) && notice.i18n?.key === 'exchange_seller_stopped', `the buyer's notice: ${JSON.stringify(notice)}`);
});

await test('USE: what costs nobody anything is read under the stop, by a signed-in person and by one the seller carries', async () => {
    const open = await call(`/v1/datapackages/${seller.name}/${OPEN}/rows/items`, { token: guest.token });
    assert(open.status === 200 && open.body.data.rows.length === 2, `the package open to everyone signed in: ${show(open)}`);
    const had = Number((await call('/v1/wallet', { token: guest.token })).body.data.balance);
    const carried = await invoke(guest.token);
    assert(carried.status === 200, `the carried call: ${show(carried)}`);
    assert(Number((await call('/v1/wallet', { token: guest.token })).body.data.balance) === had, 'the carried person paid');
});

await test('the stop is lifted over MCP and set again over the CLI while the account is closed; the buyer is not told twice', async () => {
    const no = await callTool(buyerAdmin, 'aimeat_admin_owner_disable', { name: seller.name, stop_paid_contracts: false });
    // The MCP tool's sentence, or the route's when the CLI lane calls the tool's REST handler.
    assert(no.isError && /node operator's own agent|Node operator required/.test(no.text), `the buyer's agent: ${no.text.slice(0, 300)}`);
    const lifted = await callTool(opMcp, 'aimeat_admin_owner_disable', { name: seller.name, stop_paid_contracts: false });
    assert(!lifted.isError && lifted.data.disabled === true && lifted.data.paid_contracts_stopped === false, `lift over MCP: ${lifted.text.slice(0, 300)}`);
    allOk([...await everyWay()].slice(0, 5), 'after the stop was lifted');
    assert((await listed()).disabled_at, 'the account stays closed');

    const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_admin_owner_disable')!;
    const again = await cli.handler({ client: new AimeatClient(BASE, opAgent), config: {} as never, agentPath: 'e2e' }, { name: seller.name, stop_paid_contracts: true } as never) as Body;
    assert((again.data ?? again).paid_contracts_stopped === true, `stop over the CLI: ${JSON.stringify(again).slice(0, 300)}`);
    allRefused([await rest('the app tool', toolCall(buyer.token))], /stopped its contracts/);
    assert((await notices()).length === 1, `told ${(await notices()).length} times`);
    before = await meters();
});

await test('USE: the account opens again: the stop is gone, and the same contracts work and are charged as before', async () => {
    const on = await call(`/v1/admin/owners/${seller.name}/enable`, { token: OP.token, method: 'POST', body: {} });
    assert(on.status === 200, `enable: ${show(on)}`);
    assert((await listed()).paid_contracts_stopped === false, 'the operator\'s list');
    allOk([...await everyWay(), ...await eachWay(), await partyRead()], 'after the account opened');
    const after = await meters();
    assert(after.pkg.calls === before.pkg.calls + 4 && after.ext.calls === before.ext.calls + 2 && after.tool.calls === before.tool.calls + 2,
        `counted again: ${JSON.stringify([before, after])}`);
    assert(after.each.spent === before.each.spent + 200_000, `the price for each read is charged again: ${JSON.stringify([before.each, after.each])}`);
});

finish();
