/**
 * @file test/e2e-purpose-reuse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PURPOSE: a person's agent finds data and content others offer and takes it into use on its
 *   own. No person answers a question between the search and the finished source list: the licence
 *   decides for free material, and the person's permission, given once, decides for a price. What is
 *   missing is asked for in public, and the person hears when somebody publishes it.
 *
 *   The refusals of the same paths are in test/e2e-reuse.ts; this suite holds the use.
 *
 *   FAIL FIRST, 2026-12-24, SQLite: with services/reuse/take.ts refusing every agent, tests 1 and 2 are
 *   red; with services/reuse/internal/rule.ts refusing every purchase of an agent, test 2 is red; with
 *   services/reuse/internal/notices.ts telling no asker, test 3 is red; restored byte for byte.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-purpose-reuse
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial (content reuse).
 */
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { BASE, assert, auth, harness, json, sleep } from './helpers/purpose-kit.js';

const h = harness('Purpose: an agent finds material others offer and uses it on its own');
const STAMP = Date.now().toString(36);
const WORD = `purposeprices${STAMP}`;
const WORK = `Newsletter ${STAMP}`;
const EUR = 1_000_000;

const maker = await registerOwner(BASE, `reusemaker${STAMP}`);
const person = await registerOwner(BASE, `reuseuser${STAMP}`);
const agent = await makeAgent(BASE, person, ['memory:read', 'memory:write', 'storage:read', 'exchange:write']);
const session = await openSession(BASE, agent.token, 'purpose-reuse');
const reuse = (input: Record<string, unknown>) => callTool(session, 'aimeat_reuse', input);

const publish = async (name: string, title: string, license: string | null) => {
    const r = await json('/v1/datapackages', {
        method: 'POST', headers: auth(maker.token),
        body: JSON.stringify({
            name, title, description: title, changes: 'first', visibility: license ? 'public' : 'private',
            resources: [{ name: 'items', rows: [{ city: 'Turku', value: 7 }] }], ...(license ? { provenance: { license } } : {}),
        }),
    });
    assert(r.status === 201, `publish ${name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
};

await h.test('1. FREE MATERIAL: the agent finds it by the use it needs, takes it, reads it, and the person has the source list', async () => {
    await publish(`free${STAMP}`, `City prices ${WORD}`, 'CC-BY-4.0');
    const found = await reuse({ action: 'find', q: WORD, where: ['here'], uses: ['publish', 'commercial'] });
    const id = found.data?.items?.[0]?.id as string;
    assert(!found.isError && id === `pkg:${maker.name}/free${STAMP}`, `find: ${found.text.slice(0, 300)}`);
    const taken = await callTool(session, 'aimeat_reuse', { action: 'take', id, purpose: 'The price table', work: WORK, uses: ['publish', 'commercial'] });
    assert(!taken.isError, `take, with nobody asked: ${taken.text.slice(0, 300)}`);
    const rows = await callTool(session, taken.data.read.tool, taken.data.read.input);
    assert(!rows.isError && rows.text.includes('Turku'), `the rows: ${rows.text.slice(0, 300)}`);
    const list = await json(`/v1/reuse/uses?work=${encodeURIComponent(WORK)}`, { headers: auth(person.token) });
    assert(list.body?.data?.credits?.length === 1 && list.body.data.uses[0].purpose === 'The price table', `the person's source list: ${list.status} ${JSON.stringify(list.body).slice(0, 300)}`);
});

await h.test('2. A PRICE: inside the permission the person gave once, the agent buys and reads without a question', async () => {
    const name = `sold${STAMP}`;
    await publish(name, `Exact prices ${WORD}`, null);
    const sale = await json(`/v1/datapackages/${maker.name}/${name}/exchange`, {
        method: 'PUT', headers: auth(maker.token),
        body: JSON.stringify({ model: 'per_read', prices_money: [{ amount: EUR, currency: 'EUR' }], usage_terms: { publish: true, commercial: true } }),
    });
    assert(sale.status === 200, `on sale: ${sale.status} ${JSON.stringify(sale.body?.error)}`);
    const own = await json('/v1/reuse/rule', { method: 'PUT', headers: auth(agent.token), body: JSON.stringify({ uses: [], max_month: 100 * EUR }) });
    assert(own.status === 403, `an agent never gives itself the permission: ${own.status}`);
    const rule = await json('/v1/reuse/rule', { method: 'PUT', headers: auth(person.token), body: JSON.stringify({ uses: ['publish'], max_month: 5 * EUR }) });
    assert(rule.status === 200, `the person's permission: ${rule.status} ${JSON.stringify(rule.body?.error)}`);
    const found = await reuse({ action: 'find', q: WORD, where: ['here'], uses: ['publish'] });
    const priced = (found.data?.items ?? []).find((i: { price: unknown }) => i.price) as { id: string } | undefined;
    assert(priced, `the priced one is found: ${found.text.slice(0, 300)}`);
    const taken = await reuse({ action: 'take', id: priced.id, purpose: 'Exact prices', work: WORK, uses: ['publish'] });
    assert(!taken.isError && taken.data.receipt.paid.price.amount === EUR, `the agent buys: ${taken.text.slice(0, 300)}`);
    const rows = await callTool(session, taken.data.read.tool, taken.data.read.input);
    assert(!rows.isError && rows.text.includes('Turku'), `what it paid for: ${rows.text.slice(0, 300)}`);
});

await h.test('3. NOTHING FOUND: the agent asks for it in public, and the person hears when somebody publishes it', async () => {
    const missing = `purposesnow${STAMP}`;
    const asked = await reuse({ action: 'want', q: `${missing} resorts`, purpose: 'The ski page', uses: ['publish'] });
    assert(!asked.isError, `ask: ${asked.text.slice(0, 300)}`);
    await publish(`snow${STAMP}`, `${missing} resorts`, 'CC-BY-4.0');
    let told = false;
    for (let i = 0; i < 40 && !told; i++) {
        const n = await json('/v1/notifications?limit=50', { headers: auth(person.token) });
        told = (n.body?.data?.notifications ?? []).some((x: { type: string }) => x.type === 'reuse_found');
        if (!told) await sleep(250);
    }
    assert(told, 'the person was not told');
});

h.finish();
