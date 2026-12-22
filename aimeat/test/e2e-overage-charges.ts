/**
 * @file test/e2e-overage-charges.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Past a byte quota a write pays for what it adds, once (Jouni, 2026-12-22;
 *   services/quota/overage-units.ts), as the person reads it in their wallet.
 *
 *   The operator sets both quotas to 1 MB. A person writes memory over REST, their agent writes theirs
 *   over MCP, and they copy another person's public record: each started megabyte past the quota is
 *   charged once, and a write inside it, a replaced value and a copy over the same record cost nothing.
 *   Files the same, per started gigabyte. A person with nothing to pay is refused a write that starts a
 *   megabyte, and may still replace a value with one of the same size.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=overage-charges
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, decision 3).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

type Body = Record<string, any>;
interface Who { name: string; token: string }
const call = (path: string, opts: { token?: string; body?: unknown; method?: string } = {}) => json<Body>(path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: opts.token ? { Authorization: `Bearer ${opts.token}` } : {},
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const show = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
const stamp = Date.now() % 10_000_000;
const KB = 1024;
const PER_MB = 10, PER_GB = 100;

let op!: Who, alice!: Who, bob!: Who, carol!: Who;
const setting = (path: string, value: number) => call('/v1/admin/config', { token: op.token, method: 'PUT', body: { changes: [{ path, value }] } });
/** The overage charges the person reads in their wallet, oldest first. */
const charges = async (who: Who, type: 'memory_overage' | 'storage_overage'): Promise<number[]> => {
    const r = await call(`/v1/wallet/transactions?type=${type}&limit=100`, { token: who.token });
    assert(r.status === 200, `wallet: ${show(r)}`);
    return (r.body.data.transactions as Body[]).map(t => Number(t.amount)).reverse();
};
const text = (kb: number) => 'x'.repeat(kb * KB - 2);
const remember = (who: Who, key: string, kb: number, visibility = 'private') =>
    call('/v1/memory', { token: who.token, body: { key, value: text(kb), visibility } });
const sizeOf = async (who: Who, key: string): Promise<number> => {
    const r = await call(`/v1/memory/${key}`, { token: who.token });
    return r.status === 200 ? String(r.body.data.value).length + 2 : 0;
};

console.log('\n=== What a write past a quota costs ===\n');

await test('setup: an operator who sets both quotas to 1 MB, and three people', async () => {
    op = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw', `ovop${stamp}`);
    alice = await registerOwner(BASE, `ovalice${stamp}`);
    bob = await registerOwner(BASE, `ovbob${stamp}`);
    carol = await registerOwner(BASE, `ovcarol${stamp}`);
    assert([200, 201].includes((await remember(bob, 'shared.big', 600, 'public')).status), 'bob\'s public record');
    for (const path of ['quota.memory_mb', 'quota.storage_mb']) assert((await setting(path, 1)).status === 200, `set ${path}`);
});

await test('FAILURE: a person does not raise their own quota', async () => {
    // The charges below show that the quota stayed 1 MB.
    const raised = await call('/v1/admin/config', { token: alice.token, method: 'PUT', body: { changes: [{ path: 'quota.memory_mb', value: 1000 }] } });
    expectRefusal(raised, 403);
});

await test('memory: each megabyte past the quota is charged once, over REST, MCP and a copy', async () => {
    const step = async (what: string, status: number, expected: number[]) => {
        assert(status === 200 || status === 201, `${what}: ${status}`);
        const got = await charges(alice, 'memory_overage');
        assert(JSON.stringify(got) === JSON.stringify(expected), `${what}: ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
    };
    await step('900 kB, inside the quota', (await remember(alice, 'a', 900)).status, []);
    await step('900 kB more starts a megabyte', (await remember(alice, 'b', 900)).status, [-PER_MB]);
    await step('the same value again adds nothing', (await remember(alice, 'b', 900)).status, [-PER_MB]);
    const agent = await openSession(BASE, (await makeAgent(BASE, alice, ['*'])).token, 'overage-alice');
    const over = await callTool(agent, 'aimeat_memory_write', { key: 'c', value: text(100), owner_scope: true });
    assert(!over.isError, `over MCP: ${over.text.slice(0, 300)}`);
    await step('100 kB inside the started megabyte, over MCP', 200, [-PER_MB]);
    const copy = () => call('/v1/memory/copy', { token: alice.token, body: { source_gaii: `${bob.name}@${process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev'}`, key: 'shared.big' } });
    await step('a copy of 600 kB starts the next megabyte', (await copy()).status, [-PER_MB, -PER_MB]);
    await step('the copy again replaces itself', (await copy()).status, [-PER_MB, -PER_MB]);
    for (const [key, kb] of [['a', 900], ['b', 900], ['c', 100], ['shared.big', 600]] as const) assert(await sizeOf(alice, key) === kb * KB, `${key} is stored whole`);
});

await test('files: the gigabyte past the quota is charged once', async () => {
    // bob: his balance of 100 pays one gigabyte, and the old charge per file stopped him at the third.
    const put = async (key: string, kb: number) => (await call('/v1/storage', { token: bob.token, body: { key, data: Buffer.alloc(kb * KB, 7).toString('base64'), mime_type: 'image/png', visibility: 'private' } })).status;
    const seen: number[][] = [];
    for (const [key, kb] of [['one.png', 900], ['two.png', 900], ['three.png', 900], ['three.png', 800]] as const) {
        assert([200, 201].includes(await put(key, kb)), `store ${key}`);
        seen.push(await charges(bob, 'storage_overage'));
    }
    assert(JSON.stringify(seen) === JSON.stringify([[], [-PER_GB], [-PER_GB], [-PER_GB]]), `the charges after each file: ${JSON.stringify(seen)}`);
});

await test('with nothing to pay, a write that starts a megabyte is refused and stores nothing; one that adds nothing is stored', async () => {
    assert([200, 201].includes((await remember(carol, 'a', 900)).status), 'inside the quota');
    const had = Number((await call('/v1/wallet', { token: carol.token })).body.data.balance);
    for (let n = 1; n <= Math.floor(had / PER_MB); n++) {
        const r = await remember(carol, `fill${n}`, 1000);
        assert([200, 201].includes(r.status), `fill ${n}: ${show(r)}`);
    }
    // One more megabyte than the balance pays is refused; the values that are there can be written again.
    let refused = await remember(carol, 'last1', 1000);
    if (refused.status < 300) refused = await remember(carol, 'last2', 1000);
    expectRefusal(refused, 413, 'QUOTA_EXCEEDED');
    assert(await sizeOf(carol, 'last2') === 0, 'the refused value was stored');
    const again = await remember(carol, 'a', 900);
    assert([200, 201].includes(again.status), `the same size again: ${show(again)}`);
    assert((await charges(carol, 'memory_overage')).every(c => c === -PER_MB), 'a write paid more than the megabyte it started');
});

await test('cleanup: the quotas are the node\'s defaults again', async () => {
    assert((await setting('quota.memory_mb', 10)).status === 200 && (await setting('quota.storage_mb', 100)).status === 200, 'set the quotas back');
});

finish();
