/**
 * @file test/e2e-app-compliance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the law still asks of an owner's apps (services/app/internal/compliance-check.ts,
 *   wish-compliance-asiat-n-kyviin-app-catalogin-listaan-ja-sovelluks).
 *
 *   The designed use: an owner publishes a listed app with no legal pages and no data map, and the
 *   app's view names the missing pages as required (the privacy page) and the missing data map as
 *   recommended, each with the app page's section, a prompt for the owner's AI, and one prompt for
 *   all. Writing the pages and the map closes those matters. Declaring a product makes the app a shop:
 *   the sale pages and the sale check's lines appear. The owner's list counts the apps with a duty,
 *   and the MCP tool answers the same through aimeat_app_manage action compliance, with a filename
 *   and without one.
 *
 *   The refusals: both routes without a sign-in, another owner's app, an agent without app:write.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-compliance
 * @version-history
 *   v1.0.1 — 2026-12-21 — The written pages include the accessibility statement from facts, which an app
 *     listed for everyone is now recommended.
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { assert, finish, json, test } from './helpers/harness.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

type Body = Record<string, any>;
const auth = (token?: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
const call = (path: string, opts: { token?: string; body?: unknown; method?: string } = {}) =>
    json<Body>(BASE + path, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...auth(opts.token) },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const page = (text: string) => `<!DOCTYPE html><html><head><title>${text}</title></head><body><h1>${text}</h1></body></html>`;

const stamp = Date.now() % 100000;
const file = 'notes.html';
const shop = 'cards.html';
let A!: Awaited<ReturnType<typeof registerOwner>>;
let B!: Awaited<ReturnType<typeof registerOwner>>;
const view = (token: string, owner = A.name, f = file) => call(`/v1/apps/${owner}/${f}/compliance`, { token });
const ids = (v: Body) => (v.matters as Body[]).map(m => m.id);
const matterOf = (v: Body, id: string) => (v.matters as Body[]).find(m => m.id === id);

const MAP = {
    spec: 'aimeat.datamap/2', what: 'A notes page.', usedFor: 'Writing notes.', form: 'one-person',
    arrangement: 'It keeps the notes of the person who uses it.', machinery: [], leaves: [], elsewhere: [],
    held: [{
        what: 'notes', holds: 'the notes the person writes', kind: 'user-content', usedFor: 'user-returns-to-read',
        where: 'owner-memory-private', owner: 'person', readers: 'owner-and-their-agents', writers: ['the-person'],
        shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'no',
        why: 'The person reads their notes again.',
    }],
};

try {
    console.log('\n=== What the law still asks of an app ===\n');

    await test('setup: owner A publishes a listed notes app and a cards app, owner B one app', async () => {
        A = await registerOwner(BASE, `cpa${stamp}`);
        B = await registerOwner(BASE, `cpb${stamp}`);
        for (const [who, f] of [[A, file], [A, shop], [B, 'other.html']] as const) {
            const p = await call('/v1/apps', { token: who.token, body: { filename: f, content: b64(page(f)), name: f, description: 'd', category: 'utility', tags: [] } });
            assert(p.status === 201, `publish ${f}: ${p.status} ${JSON.stringify(p.body.error)}`);
        }
    });

    await test('a listed app with no legal pages and no data map: the privacy page is required, the map recommended', async () => {
        const r = await view(A.token);
        assert(r.status === 200, `${r.status} ${JSON.stringify(r.body.error)}`);
        const v = r.body.data;
        assert(v.app === `${A.name}/${file}` && v.audience === 'public' && v.sells === false, JSON.stringify({ app: v.app, audience: v.audience, sells: v.sells }));
        const legal = matterOf(v, 'legal_pages');
        assert(legal && legal.level === 'must' && legal.section === 'legal', `legal: ${JSON.stringify(legal)}`);
        assert(legal.facts.pages.includes('privacy') && legal.facts.pages.includes('terms'), `pages: ${JSON.stringify(legal.facts)}`);
        const map = matterOf(v, 'data_map');
        assert(map && map.level === 'should' && map.section === 'datamap', `map: ${JSON.stringify(map)}`);
        assert(v.must >= 1 && v.should >= 1 && v.must + v.should === v.matters.length, `counts: ${v.must} ${v.should} ${v.matters.length}`);
        assert(ids(v).indexOf('legal_pages') < ids(v).indexOf('data_map'), `the required first: ${ids(v)}`);
        for (const m of v.matters) assert(typeof m.prompt === 'string' && m.prompt.includes(v.app) && m.fix.includes('aimeat_'), `prompt of ${m.id}`);
        assert(v.prompt.includes('aimeat_app_manage') && v.prompt.includes('wait for my yes'), `prompt: ${v.prompt.slice(0, 200)}`);
    });

    await test('the pages and the map are written: those matters close', async () => {
        // An app listed for everyone is also recommended its accessibility statement, written from facts (2026-12-21).
        const legal = {
            terms: { format: 'markdown', content: '# Terms\n\nUse it kindly.' }, privacy: { format: 'markdown', content: '# Privacy\n\nThe notes stay yours.' },
            accessibility: { format: 'statement', conformance: 'full', checked: new Date().toISOString().slice(0, 10), contact: 'help@example.org' },
        };
        const p = await call(`/v1/apps/${file}`, { token: A.token, method: 'PATCH', body: { legal } });
        assert(p.status === 200, `legal: ${p.status} ${JSON.stringify(p.body.error)}`);
        const put = await call(`/v1/datamap/apps/${A.name}/${file}`, { token: A.token, method: 'PUT', body: MAP });
        assert(put.status === 200, `map: ${put.status} ${JSON.stringify(put.body.error)}`);
        const v = (await view(A.token)).body.data;
        assert(!ids(v).includes('legal_pages') && !ids(v).includes('data_map'), `still open: ${ids(v)}`);
    });

    await test('a product makes the app a shop: the seller\'s pages are required and the sale check speaks', async () => {
        const put = await call(`/v1/apps/${A.name}/${shop}/products`, { token: A.token, method: 'PUT', body: { products: [{ id: 'deck', title: 'A deck', amount: 3_000_000, currency: 'EUR' }] } });
        assert(put.status === 200, `products: ${put.status} ${JSON.stringify(put.body.error)}`);
        const v = (await view(A.token, A.name, shop)).body.data;
        assert(v.sells === true, `sells: ${v.sells}`);
        const legal = matterOf(v, 'legal_pages');
        assert(legal && legal.level === 'must' && legal.law === 'consumer' && legal.facts.pages.includes('refunds'), `legal: ${JSON.stringify(legal)}`);
        const sale = (v.matters as Body[]).filter(m => m.id === 'sale_blocked' || m.id === 'sale_unfinished');
        assert(sale.length >= 1 && sale.every(m => m.section === 'monetize' && m.facts.lines.length > 0), `sale: ${JSON.stringify(sale)}`);
    });

    await test('the owner\'s list counts the apps with a duty, the shop first, and leaves out a closed app', async () => {
        const r = await call('/v1/compliance/apps', { token: A.token });
        assert(r.status === 200, `${r.status} ${JSON.stringify(r.body.error)}`);
        const d = r.body.data;
        assert(d.total === 2 && d.read === 2, `total ${d.total} read ${d.read}`);
        assert(d.apps[0].app === `${A.name}/${shop}` && d.apps[0].must > 0, `first: ${JSON.stringify(d.apps[0])}`);
        assert(d.with_required >= 1 && typeof d.prompt === 'string' && d.prompt.length > 0, JSON.stringify({ req: d.with_required }));
        assert(d.apps.every((a: Body) => a.matters.every((m: Body) => m.says === undefined)), 'the list names the matters only');
        const full = (await call('/v1/compliance/apps?full=true', { token: A.token })).body.data;
        assert(full.apps[0].matters[0].says, 'full=true carries the sentences');
        const one = (await call('/v1/compliance/apps?limit=1', { token: A.token })).body.data;
        assert(one.shown === 1 && one.apps.length === 1 && one.next_offset === (d.apps.length > 1 ? 1 : null) && one.with_required === d.with_required,
            `a page of one: ${JSON.stringify({ shown: one.shown, next: one.next_offset })}`);
    });

    await test('MCP: aimeat_app_manage action compliance, with a filename and without', async () => {
        const agent = await makeAgent(BASE, A, ['app:write']);
        const s = await openSession(BASE, agent.token);
        const one = await callTool(s, 'aimeat_app_manage', { action: 'compliance', filename: shop });
        assert(!one.isError && one.data?.app === `${A.name}/${shop}` && Array.isArray(one.data?.matters), `one: ${one.text?.slice(0, 300)}`);
        const all = await callTool(s, 'aimeat_app_manage', { action: 'compliance' });
        assert(!all.isError && Array.isArray(all.data?.apps) && all.data.apps.length >= 1, `all: ${all.text?.slice(0, 300)}`);
    });

    await test('FAILURE: no sign-in, another owner\'s app, an agent without app:write', async () => {
        assert((await call(`/v1/apps/${A.name}/${file}/compliance`)).status === 401, 'GET one app refused with 401');
        assert((await call('/v1/compliance/apps')).status === 401, 'GET the list refused with 401');
        const other = await view(B.token);
        assert(other.status === 403 && other.body.error?.code === 'FORBIDDEN', `another owner: ${other.status} ${JSON.stringify(other.body.error)}`);
        const reader = await makeAgent(BASE, A, ['memory:read']);
        const r = await view(reader.token);
        assert(r.status === 403, `an agent without app:write: ${r.status} ${JSON.stringify(r.body.error)}`);
        const l = await call('/v1/compliance/apps', { token: reader.token });
        assert(l.status === 403, `the list for an agent without app:write: ${l.status}`);
    });
} finally {
    finish();
}
