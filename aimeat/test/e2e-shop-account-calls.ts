/**
 * @file test/e2e-shop-account-calls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls a program that sells accounts sends, on a node in consumer mode (consumer
 *   accounts phase 7): make, limit, read only, open, export, close, delete. The program is an agent of the
 *   operator that holds operator:admin and memory:write. Each call is sent twice, because a program that got
 *   no answer sends it again: the second one changes nothing and says so, or names what is already there.
 *
 *   A read-only account signs in, reads, exports and ends a subscription, and nothing that acts in its name
 *   writes: the person, their agent over REST and over MCP, their schedule. The neighbour's account is read
 *   at the start and at the end and is the same.
 *
 *   It starts its own node in this process (28755).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-shop-account-calls
 * @version-history
 *   v1.2.0 — 2026-12-29 — A read-only account removes a computer, which ends the keys on it.
 *   v1.1.0 — 2026-12-29 — What a read-only account ends and takes away, an upload address made before it, a new
 *     agent's approval, and the refusal an app reads (security reading of the read-only account).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import { setActiveEmailService, type EmailService } from '../src/services/email.js';
import { NODE_MODE_DEFAULTS } from '../src/config/node-mode.js';
import { bootNode, type BootedNode } from './helpers/boot-node.js';
import { setupOperator } from './helpers/owner-login.js';
import { openInBrowser } from './helpers/open-sign-in-link.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { appTokenByGrant } from './helpers/app-grant.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { assert, expectRefusal, finish, jsonAt, test } from './helpers/harness.js';

const PORT = 28755;
const S = Date.now().toString(36).slice(-5);
type Person = { name: string; ghii: string; token: string };
type Answer = { status: number; body: any };

const mails: { to: string; text: string }[] = [];
const captureMail = new Proxy({ enabled: true } as Record<string | symbol, unknown>, {
    get: (target, prop) => {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return async (to: string, ...args: unknown[]) => { mails.push({ to, text: args.map(String).join('\n') }); return true; };
    },
}) as unknown as EmailService;

let node!: BootedNode;
let json: ReturnType<typeof jsonAt>;
let op: Person, alice: Person, bob: Person;
let shop: McpAgent, helper: McpAgent;
let shopMcp: McpSession, helperMcp: McpSession;
let bundle = '';
let appToken = '', lateUpload = '', bobUpload = '';
let before = '';

const send = (method: string, path: string, token: string | undefined, body?: unknown): Promise<Answer> =>
    json(path, { method, retry429: false, headers: token ? { Authorization: `Bearer ${token}` } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const said = (r: Answer) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 400)}`;
const ok = (r: Answer, what: string, status = 200): any => { assert(r.status === status, `${what}: ${said(r)}`); return r.body.data; };
const refused = (r: Answer, status: number, code: string, what: string): any => {
    assert(r.status === status && r.body?.error?.code === code, `${what}: ${said(r)}`);
    return r.body.error;
};
/** The shop's call, sent twice. */
const twice = async (method: string, path: string, body?: unknown): Promise<[Answer, Answer]> =>
    [await send(method, path, shop.token, body), await send(method, path, shop.token, body)];
const account = (who: { name: string }, rest: string) => `/v1/admin/owners/${who.name}${rest}`;
const stateOf = async (who: { name: string }) => ok(await send('GET', account(who, '/state'), shop.token), `the state of ${who.name}`);
const remember = (token: string, key: string, value: unknown) => send('POST', '/v1/memory', token, { key, value });
const recall = (token: string, key: string) => send('GET', `/v1/memory/${key}`, token);
const events = async (who: Person, action: string): Promise<any[]> =>
    (ok(await send('GET', '/v1/account/events?limit=100', who.token), 'the account history').events as any[]).filter(e => e.kind === 'operator_acted' && e.data?.action === action);

const setFor = (name: string) => ({
    install_set: { spec: 'aimeat.install-set/1', bundle: { group_id: bundle }, owner: { name, email: `${name}@example.org`, display_name: name } },
});

async function openWelcome(name: string): Promise<Person> {
    const url = /(http:\/\/\S+\/v1\/ghii\/magic-link\/open\?token=[a-f0-9]{64})/.exec(mails.filter(m => m.to === `${name}@example.org`).map(m => m.text).join('\n'))?.[1];
    assert(!!url, `a sign-in link was mailed to ${name}`);
    const opened = await openInBrowser(url!);
    const refresh = await json('/v1/auth/refresh', { method: 'POST', headers: { Cookie: `aimeat_rt=${encodeURIComponent(opened.rt!)}`, 'X-AIMEAT-Refresh': '1' } });
    return { name, ghii: `${name}@${node.nodeId}`, token: ok(refresh, 'the session').token };
}

/** Everything of bob's a call for alice could reach. */
async function neighbour(): Promise<string> {
    const row = await node.storage.getOwner(bob.name);
    const file = await send('GET', '/v1/storage', bob.token);
    return JSON.stringify([
        row, await recall(bob.token, 'notes.first').then(r => r.body.data?.value), file.status, JSON.stringify(file.body.data).includes('own/bob.txt'),
        (await node.storage.getAgentsByOwner(bob.name)).map(a => [a.gaii, a.stoppedAt ?? null]),
        ok(await send('GET', account(bob, '/limits'), shop.token), 'his limits').limits.agents,
    ]);
}

async function main() {
    console.log('\n=== THE CALLS OF A PROGRAM THAT SELLS ACCOUNTS ===\n');
    const kept = Object.fromEntries(NODE_MODE_DEFAULTS.consumer.map(d => [d.variable, process.env[d.variable]]));
    for (const d of NODE_MODE_DEFAULTS.consumer) delete process.env[d.variable];
    process.env.AIMEAT_NODE_MODE = 'consumer';
    process.env.AIMEAT_ANONYMOUS = 'false';

    await test('fixture: a consumer node, its operator, and the program as the operator\'s agent', async () => {
        node = await bootNode({ port: PORT, nodeId: `aimeat-test-001-shop${S}`, dbTag: 'shop_calls', configure: c => { c.testMode = false; c.devMode = false; } });
        json = jsonAt(node.baseUrl);
        setActiveEmailService(captureMail);
        const made = await setupOperator(node.baseUrl, node.adminPw, `keeper${S}`);
        op = { name: made.name, token: made.token, ghii: `${made.name}@${node.nodeId}` };
        shop = await makeAgent(node.baseUrl, op, ['operator:admin', 'memory:read', 'memory:write']);
        shopMcp = await openSession(node.baseUrl, shop.token, 'shop');
    });

    await test('make: the base package stays private, and a set sent twice makes one account', async () => {
        const pkg = ok(await send('POST', '/v1/packages', op.token, {
            name: 'customer-account', description: 'What every account starts with', category: 'utility', visibility: 'private',
            components: [{ id: 'install-bundle', type: 'memory', label: 'Install bundle', dependencies: [], content: JSON.stringify({ spec: 'aimeat.install-bundle/1', name: 'Customer account', packages: [], organisms: [], agents: [] }) }],
        }), 'the base package', 201);
        bundle = pkg.packageGroupId ?? pkg.package?.packageGroupId;
        assert(!!bundle, `the package id: ${JSON.stringify(pkg).slice(0, 200)}`);
        for (const name of [`alma${S}`, `bert${S}`]) {
            const [a, b] = await twice('POST', '/v1/install-sets/apply', setFor(name));
            ok(a, `the set for ${name}`, 201);
            ok(b, `the same set again for ${name}`, 201);
        }
        assert((await node.storage.listOwners()).filter(o => o.name === `alma${S}` || o.name === `bert${S}`).length === 2, 'two accounts');
        assert(mails.filter(m => m.to === `alma${S}@example.org`).length === 1, 'one welcome mail each');
        alice = await openWelcome(`alma${S}`);
        bob = await openWelcome(`bert${S}`);
        const read = await send('GET', `/v1/packages/${encodeURIComponent(bundle)}`, alice.token);
        assert(read.status === 404, `alice does not read the base package: ${said(read)}`);
        assert((await stateOf(alice)).state === 'active', 'the account is open');
    });

    await test('fixture: both have records, a file and an agent', async () => {
        for (const who of [alice, bob]) {
            ok(await remember(who.token, 'notes.first', { text: who.name }), 'a record', 201);
            ok(await send('POST', '/v1/storage', who.token, { key: `own/${who === bob ? 'bob' : 'alice'}.txt`, data: Buffer.from(who.name).toString('base64'), mime_type: 'text/plain' }), 'a file', 201);
        }
        helper = await makeAgent(node.baseUrl, alice, ['*'], 'helper');
        helperMcp = await openSession(node.baseUrl, helper.token, 'shop-helper');
        await makeAgent(node.baseUrl, bob, ['*'], 'helper');
        await makeAgent(node.baseUrl, alice, ['memory:read'], 'spare');
        ok(await send('POST', '/v1/access/tokens', alice.token, { label: 'laptop', scopes: ['memory:read'] }), 'an access token', 201);
        appToken = await appTokenByGrant(node.baseUrl, { owner: alice.name, ownerToken: alice.token, filename: 'probe.html', scope: 'memory:read memory:write' });
        const address = async (who: Person) => ok(await send('POST', '/v1/apps', who.token, { filename: 'late.html', name: 'Late', description: 'Sent later', mode: 'presigned' }), 'an upload address').upload_url as string;
        [lateUpload, bobUpload] = [await address(alice), await address(bob)];
        before = await neighbour();
    });

    await test('limit: the same limits twice are the same limits', async () => {
        const [a, b] = await twice('PUT', account(alice, '/limits'), { limits: { agents: 7 } });
        assert(ok(a, 'the limits').limits.agents.own === 7 && ok(b, 'again').limits.agents.own === 7, 'seven agents');
    });

    await test('only the operator reads or sets the state: not the person, not their agent with every permission', async () => {
        for (const token of [alice.token, helper.token, bob.token]) {
            const read = await send('GET', `/v1/admin/owners/${alice.name}/state`, token);
            expectRefusal(read, 403, 'ACCESS_DENIED');
            const set = await send('PUT', `/v1/admin/owners/${alice.name}/read-only`, token, { on: true });
            expectRefusal(set, 403, 'ACCESS_DENIED');
        }
        for (const [tool, args] of [['aimeat_admin_account_state', { name: bob.name }], ['aimeat_admin_account_read_only', { name: bob.name, on: true }]] as const) {
            const r = await callTool(helperMcp, tool, args);
            assert(r.isError && /FORBIDDEN|SCOPE_DENIED|ACCESS_DENIED|not found/i.test(r.text), `${tool}: ${r.text.slice(0, 200)}`);
        }
        assert((await stateOf(bob)).state === 'active', 'nothing was set');
    });

    await test('read only: nothing in the account\'s name writes, over REST or MCP, and the reason is in the refusal', async () => {
        const [a, b] = await twice('PUT', account(alice, '/read-only'), { on: true, reason: 'Lasku on maksamatta.' });
        const [first, second] = [ok(a, 'read only'), ok(b, 'again')];
        assert(first.state === 'read_only' && first.changed === true && second.changed === false && second.read_only_at === first.read_only_at, `the second changes nothing: ${JSON.stringify([first, second])}`);
        assert((await events(alice, 'read_only')).length === 1, 'one line in her history');
        for (const [what, r] of [
            ['alice', await remember(alice.token, 'notes.second', { a: 1 })], ['her agent', await remember(helper.token, 'notes.second', { a: 1 })],
            ['a delete', await send('DELETE', '/v1/memory/notes.first', alice.token)], ['an app', await send('POST', '/v1/apps', alice.token, { filename: 'x.html', content: 'eA==' })],
            ['a schedule', await send('POST', '/v1/schedules', alice.token, { kind: 'ai', cron: '0 7 * * *', display_name: 'x', prompt: 'x' })],
        ] as const) {
            const e = refused(r, 403, 'ACCOUNT_READ_ONLY', what);
            assert(/Lasku on maksamatta\./.test(e.message) && e.details?.operator_reason === 'Lasku on maksamatta.', `${what} reads the reason: ${JSON.stringify(e)}`);
        }
        const tool = await callTool(helperMcp, 'aimeat_memory_write', { key: 'notes.second', value: 'x', owner_scope: true });
        assert(tool.isError && /ACCOUNT_READ_ONLY/.test(tool.text), `the MCP tool: ${tool.text.slice(0, 300)}`);
        assert((await recall(alice.token, 'notes.second')).status === 404, 'nothing was written');
    });

    await test('read only: an upload address made before it stores nothing, and a new agent is not approved', async () => {
        const put = async (url: string) => (await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'text/html' }, body: '<html><body>late</body></html>' })).status;
        assert(await put(lateUpload) === 401 && !await node.storage.getApp(alice.ghii, 'late.html'), 'her address stores nothing');
        assert(await put(bobUpload) < 300 && !!await node.storage.getApp(bob.ghii, 'late.html'), 'bob\'s address stores his app');
        let why = '';
        try { await connectAgentByDevice(node.baseUrl, { owner: alice.name, ownerToken: alice.token, name: 'fresh', scopes: ['memory:read'] }); } catch (err) { why = String(err); }
        assert(/verify \(approve\) 403.*ACCOUNT_READ_ONLY/.test(why) && !await node.storage.getAgent(`fresh#${alice.ghii}`), `no new agent: ${why}`);
        const back = await connectAgentByDevice(node.baseUrl, { owner: alice.name, ownerToken: alice.token, name: 'spare', scopes: ['memory:read'] });
        assert((await send('GET', '/v1/memory?limit=1', back.token)).status === 200, 'an agent she has connects again and reads');
    });

    await test('read only: an app is refused without the operator\'s reason', async () => {
        const e = refused(await send('POST', '/v1/memory', appToken, { key: 'notes.app', value: 1 }), 403, 'ACCOUNT_READ_ONLY', 'the app');
        assert(!JSON.stringify(e).includes('maksamatta'), `no reason for the app's maker: ${JSON.stringify(e)}`);
    });

    await test('read only: she takes away what she gave, and gives nothing new', async () => {
        const tokens = ok(await send('GET', '/v1/access/tokens', alice.token), 'her tokens').tokens as any[];
        ok(await send('DELETE', `/v1/access/tokens/${tokens[0].id}`, alice.token), 'an access token revoked');
        // It holds two words and not all of them, so the route itself says there is nothing to narrow.
        expectRefusal(await send('POST', '/v1/agents/spare/scope-narrowing', alice.token, {}), 409, 'NOT_WILDCARD');
        const stop = await callTool(helperMcp, 'aimeat_agent_delete', { target_agent_name: 'spare' });
        // The tool answers with its own rule: an agent removes only the agents it registered.
        assert(/only delete agents you registered/.test(stop.text), `the tool itself answers: ${stop.text.slice(0, 300)}`);
        ok(await send('DELETE', '/v1/agents/spare', alice.token), 'an agent removed');
        assert(!await node.storage.getAgent(`spare#${alice.ghii}`), 'and it is gone');
        // Removing a computer ends the keys on it, so it stays open too: the route and the tool answer themselves.
        const absent = await send('DELETE', '/v1/agents/v2/connectors/none-such', alice.token);
        refused(absent, 404, 'NOT_FOUND', 'a computer she does not have');
        assert(/no such connector/.test(JSON.stringify(absent.body)), `the route's own answer: ${JSON.stringify(absent.body).slice(0, 300)}`);
        const computer = await callTool(helperMcp, 'aimeat_connector_remove', { connector: 'none-such' });
        assert(!/ACCOUNT_READ_ONLY/.test(computer.text), `the tool answers itself: ${computer.text.slice(0, 300)}`);
        const grant = (await node.storage.listAppGrantsByOwner(alice.name)).find(g => g.app.endsWith('probe.html'))!;
        ok(await send('DELETE', `/v1/app-grants/${grant.grantId}`, alice.token), 'an app\'s permission taken away');
        assert((await send('GET', '/v1/memory?limit=1', appToken)).status === 401, 'and the app is out');
        for (const [method, path, body] of [
            ['POST', '/v1/access/tokens', { label: 'new', scopes: ['memory:read'] }], ['POST', '/v1/agents', { name: 'fresh', owner: alice.name, scopes: ['memory:read'] }],
            ['POST', '/v1/agent-stop/start', {}], ['POST', '/v1/consent', {}],
        ] as const) refused(await send(method, path, alice.token, body), 403, 'ACCOUNT_READ_ONLY', `${method} ${path}`);
    });

    await test('read only: a renewal goes off and not on', async () => {
        for (const [method, path, more, own] of [['PUT', '/v1/package-sales/subscriptions/auto-renew', { repository: 'none-such', group_id: 'none', node_id: 'none' }, 'NOT_FOUND'], ['POST', '/v1/package-catalogue/auto-renew', { group_id: 'none' }, 'NO_REPOSITORY']] as const) {
            const off = await send(method, path, alice.token, { ...more, auto_renew: false });
            refused(off, 404, own, `${path} answers itself: there is nothing to renew`);
            refused(await send(method, path, alice.token, { ...more, auto_renew: true }), 403, 'ACCOUNT_READ_ONLY', `${path} on`);
        }
        const tool = (action: string, on: boolean) => callTool(helperMcp, 'aimeat_package_buy', { action, group_id: 'none', auto_renew: on });
        assert(!/ACCOUNT_READ_ONLY/.test((await tool('catalogue_auto_renew', false)).text), 'off over MCP');
        const held = await callTool(helperMcp, 'aimeat_package_buy', { action: 'purchases' });
        assert(!held.isError, `she reads what she bought: ${held.text.slice(0, 200)}`);
        assert(/ACCOUNT_READ_ONLY/.test((await tool('catalogue_auto_renew', true)).text), 'not on');
        // The command line's handler reads the package before it opens a checkout, so there the missing package answers first.
        const bought = await tool('checkout', false);
        assert(bought.isError && /ACCOUNT_READ_ONLY|NOT_FOUND/.test(bought.text), `and no purchase that names it: ${bought.text.slice(0, 200)}`);
    });

    await test('read only: she signs in, reads, lists, exports and ends a subscription', async () => {
        assert(ok(await recall(alice.token, 'notes.first'), 'her record').value.text === alice.name, 'she reads her record');
        ok(await send('GET', '/v1/storage', alice.token), 'her files');
        const read = await callTool(helperMcp, 'aimeat_memory_list', { owner_scope: true });
        assert(!read.isError, `her agent reads over MCP: ${read.text.slice(0, 200)}`);
        const link = await send('POST', '/v1/ghii/magic-link', undefined, { email: `${alice.name}@example.org` });
        assert(link.status < 300, `she may ask for a sign-in link: ${said(link)}`);
        const cancel = await send('POST', '/v1/commerce/subscriptions/none/none/cancel', alice.token, {});
        expectRefusal(cancel, 404, 'NOT_FOUND'); // the route answered: ending a subscription is open
        const own = await send('POST', `/v1/owners/${alice.name}/exports`, alice.token, {});
        ok(own, 'she exports', 202);
        // Bob's account is not hers: he writes on.
        ok(await remember(bob.token, 'notes.other', { a: 1 }), 'bob writes', 201);
        ok(await send('DELETE', '/v1/memory/notes.other', bob.token), 'and deletes');
    });

    await test('read only: her background work waits, and an operator\'s account is not taken', async () => {
        const { pausedAccountSkip } = await import('../src/services/account/paused.js');
        assert(/has been read only since/.test(await pausedAccountSkip(node.storage, alice.ghii) ?? ''), 'her schedules wait');
        assert(await pausedAccountSkip(node.storage, bob.ghii) === null, 'bob\'s go on');
        refused(await send('PUT', account(op, '/read-only'), shop.token, { on: true }), 409, 'CONFLICT', 'the operator');
        refused(await send('PUT', account({ name: `nobody${S}` }, '/read-only'), shop.token, { on: true }), 404, 'NOT_FOUND', 'a missing account');
        refused(await send('PUT', account(alice, '/read-only'), shop.token, { on: true, reason: 'x'.repeat(301) }), 400, 'VALIDATION_ERROR', 'a long reason');
        refused(await send('PUT', account(alice, '/read-only'), shop.token, {}), 400, 'VALIDATION_ERROR', 'no choice');
    });

    await test('open: writing works again, a second open changes nothing, and MCP gives the same answers', async () => {
        const off = await callTool(shopMcp, 'aimeat_admin_account_read_only', { name: alice.name, on: false });
        assert(!off.isError && off.data.state === 'active' && off.data.changed === true, `over MCP: ${off.text.slice(0, 300)}`);
        const again = ok(await send('PUT', account(alice, '/read-only'), shop.token, { on: false }), 'again over REST');
        assert(again.state === 'active' && again.changed === false && again.read_only_at === null && again.read_only_reason === null, JSON.stringify(again));
        const state = await callTool(shopMcp, 'aimeat_admin_account_state', { name: alice.name });
        assert(state.data.state === 'active', `the state over MCP: ${state.text.slice(0, 300)}`);
        ok(await remember(alice.token, 'notes.second', { a: 1 }), 'alice writes', 201);
        assert((await events(alice, 'writable')).length === 1, 'one line in her history');
    });

    await test('export: a second start names the export there is, and the links stay with the person', async () => {
        const path = `/v1/owners/${bob.name}/exports`;
        // At one moment, so the first is not finished before the second is read.
        const both = await Promise.all([send('POST', path, shop.token, {}), send('POST', path, shop.token, {})]);
        const [a, b] = both.sort((x, y) => x.status - y.status);
        const id = ok(a!, 'the export', 202).export.id;
        const e = refused(b!, 409, 'EXPORT_RUNNING', 'a second one');
        assert(e.details?.export?.id === id && e.message.includes(id), `it names the first: ${JSON.stringify(e)}`);
        const now = ok(await send('GET', `${path}/current`, shop.token), 'the export now');
        assert(!JSON.stringify(now).includes('/v1/exports/download/'), 'no download link for the program');
        ok(await send('DELETE', `${path}/current`, shop.token), 'removed');
    });

    await test('close: twice is one close, a set applied again opens nothing, and read only outlives the closing', async () => {
        ok(await send('PUT', account(alice, '/read-only'), shop.token, { on: true, reason: 'Lasku on maksamatta.' }), 'read only');
        const [a, b] = await twice('POST', account(alice, '/disable'), {});
        ok(a, 'closed'); const closedAt = (await stateOf(alice)).closed_at;
        ok(b, 'closed again');
        const state = await stateOf(alice);
        assert(state.state === 'closed' && state.closed_at === closedAt && !!state.read_only_at, JSON.stringify(state));
        assert((await recall(alice.token, 'notes.first')).status === 401, 'nobody signs in');
        await send('POST', '/v1/install-sets/apply', shop.token, setFor(alice.name));
        assert((await stateOf(alice)).state === 'closed', 'the set opened nothing');
        const [c, d] = await twice('POST', account(alice, '/enable'));
        ok(c, 'opened'); ok(d, 'opened again');
        assert((await stateOf(alice)).state === 'read_only', 'it is read only as before');
    });

    await test('delete: an open account is not deleted, a second delete says it is done, and the name is not given again', async () => {
        refused(await send('DELETE', account(alice, ''), shop.token), 409, 'ACCOUNT_ACTIVE', 'open');
        ok(await send('POST', account(alice, '/disable'), shop.token, {}), 'closed');
        const [a, b] = await twice('DELETE', account(alice, ''));
        assert(ok(a, 'deleted').deleted === true && a.body.data.already_deleted === undefined, said(a));
        assert(ok(b, 'deleted again').deleted === true && b.body.data.already_deleted === true, said(b));
        const mcp = await callTool(shopMcp, 'aimeat_admin_owner_delete', { name: alice.name });
        assert(!mcp.isError && mcp.data.already_deleted === true, `over MCP: ${mcp.text.slice(0, 300)}`);
        assert((await stateOf(alice)).state === 'deleted', 'the state says deleted');
        refused(await send('DELETE', account({ name: `nobody${S}` }, ''), shop.token), 404, 'NOT_FOUND', 'a name nobody had');
        refused(await send('GET', account({ name: `nobody${S}` }, '/state'), shop.token), 404, 'NOT_FOUND', 'and its state');
        const again = await send('POST', '/v1/install-sets/apply', shop.token, setFor(alice.name));
        expectRefusal(again, 400, 'INVALID_INPUT');
        assert(!(await node.storage.getOwner(alice.name)), 'the set makes no account of the name');
    });

    await test('the neighbour\'s account is what it was before the first call', async () => {
        const after = await neighbour();
        assert(after === before, `bob before: ${before}\nbob after: ${after}`);
    });

    node.server.close();
    node.scheduler?.stop?.();
    for (const [k, v] of Object.entries(kept)) if (v !== undefined) process.env[k] = v;
}

await main();
finish();
