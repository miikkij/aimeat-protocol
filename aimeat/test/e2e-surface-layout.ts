/**
 * @file test/e2e-surface-layout.ts
 * @description E2E for the surface layouts: which blocks this node's front page and its members'
 *   home are built from. Covers the built-in fallback, the block catalogue, every refusal on the
 *   write path, the free-form passages and where they are NOT readable, the reserved keys that stop
 *   the generic portal-memory doors reaching a layout, versions and restore, and the all-or-nothing
 *   rule on a multi-surface import.
 *
 *   Three of these matter more than the rest and are worth keeping even if the suite is ever
 *   trimmed: a refused write must leave the previous layout exactly as it was, a free-form passage
 *   must not appear in the unauthenticated /v1/site/sync feed, and the generic portal-memory doors
 *   must refuse a layout key — that last one is what stops an operator clearing their node's home by
 *   pressing the delete cross beside a JSON blob they did not recognise.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=surface-layout
 * @version-history
 *   v1.5.0 — 2026-12-31 — The feed gives the home layout to a mirror that proves itself and to no one else.
 *   v1.4.0 — 2026-12-26 — The sync feed, and the layout reads of a member and a visitor, say neither
 *     who changed a layout nor their message; the plain memory read answers a stored layout as absent
 *     (security review U9).
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.3.1 — 2026-12-15 — Rule 2b: the stored home layout is read after the refused unknown block, portal
 *     block and wrong-type setting, and is as GOOD_HOME stored it.
 *   v1.3.0 — 2026-11-14 — The home's contents menu (`contentsMenu`): stored and read by a member,
 *     kept when a write leaves it out, refused when not true or false and on the portal.
 *   v1.2.0 — 2026-09-15 — home.own-aimeat is offered on both homes with a store and built into neither.
 *   v1.1.0 — 2026-08-28 — The showroom: the portal catalogue offers the six new blocks and the
 *     config-gated store, the built-in portal layout is the showroom order, and /v1/pricing
 *     redirects to the store.
 *   v1.0.0 — 2026-08-26 — Initial suite.
 */
import { registerOwner as registerWithPassword } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
import { generateKeyPair } from '../src/auth/keypair.js';
import { signRequestWithKey } from '../src/services/signed-node-request.js';

async function registerOwner(name: string): Promise<string> {
    return (await registerWithPassword(BASE, name)).token;
}

// ─── State ───
let opToken = '';
let memberToken = '';
const opName = `testlayoutop${Date.now()}`;
const memberName = `testlayoutuser${Date.now()}`;

const op = (opts: RequestInit = {}): RequestInit => ({
    ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${opToken}` },
});
const member = (opts: RequestInit = {}): RequestInit => ({
    ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${memberToken}` },
});

/** A layout that is valid on the home surface, so each refusal test breaks exactly one thing. */
const GOOD_HOME = {
    v: 1,
    blocks: [
        { id: 'home.nameplate', key: 'home.nameplate' },
        { id: 'home.feed', key: 'home.feed', props: { limit: 4 } },
    ],
};

/** The block order GOOD_HOME stores; a refused PUT leaves it so (Rule 2b). */
const STORED_HOME = ['home.nameplate', 'home.feed'];

async function homeBlockIds(): Promise<string[]> {
    const { body } = await json('/v1/site/layout/home', op());
    return (body.data?.layout?.blocks ?? []).map((b: any) => b.id);
}

console.log('\n=== AIMEAT Surface Layout E2E Test ===\n');
console.log('Setup');

await test('Register operator owner (first owner is auto-operator)', async () => {
    opToken = await registerOwner(opName);
    assert(opToken.length > 0, 'got operator token');
});

await test('Register an ordinary member', async () => {
    memberToken = await registerOwner(memberName);
    assert(memberToken.length > 0, 'got member token');
});

// ─── The built-in layout ───
console.log('\nThe built-in layout');

await test('GET /v1/site/layout/portal — public, and answers before anything is configured', async () => {
    const { status, body } = await json('/v1/site/layout/portal');
    assert(status === 200, `status ${status}`);
    assert(body.ok === true, `ok: ${JSON.stringify(body.error)}`);
    assert(body.data.source === 'default', `source ${body.data.source}`);
    assert(body.data.degraded === false, 'a fresh node is not degraded');
    assert(Array.isArray(body.data.layout.blocks) && body.data.layout.blocks.length > 0,
        'the built-in portal layout is not empty');
});

await test('GET /v1/site/layout/home without a session → 401', async () => {
    const { status } = await json('/v1/site/layout/home');
    assert(status === 401, `expected 401, got ${status}`);
});

await test('GET /v1/site/layout/home — any member of this node may read their own page', async () => {
    const { status, body } = await json('/v1/site/layout/home', member());
    assert(status === 200, `status ${status}`);
    assert(body.data.layout.surface === 'home', 'surface named');
    assert(body.data.layout.blocks.length > 0, 'the built-in home layout is not empty');
});

await test('GET /v1/site/layout/nonsense → 404 rather than a guess', async () => {
    const { status, body } = await json('/v1/site/layout/nonsense', op());
    assert(status === 404, `expected 404, got ${status}`);
    assert(body.error?.code === 'SURFACE_NOT_FOUND', `code ${body.error?.code}`);
});

// ─── The block catalogue ───
console.log('\nThe block catalogue');

await test('GET /v1/site/blocks?surface=home — lists blocks with the settings they take', async () => {
    const { status, body } = await json('/v1/site/blocks?surface=home', op());
    assert(status === 200, `status ${status}`);
    const ids = body.data.blocks.map((b: any) => b.id);
    assert(ids.includes('home.feed'), 'home.feed is offered');
    assert(ids.includes('common.freeform'), 'the free-form block is offered');
    assert(!ids.includes('portal.gallery'), 'a portal block is not offered on home');
    const feed = body.data.blocks.find((b: any) => b.id === 'home.feed');
    assert(feed.props?.limit?.type === 'number', 'the feed declares its limit setting');
    assert(typeof feed.summary === 'string' && feed.summary.length > 10, 'each block says what it is');
    assert(feed.label_key === 'surface.blocks.home.feed.label', `label key ${feed.label_key}`);
});

// A demo site's "get your own AIMEAT" card (2026-09-15). The test env has a store, so the operator
// is offered it on both homes; neither built-in home carries it, because only the operator of a demo
// site should put a buy prompt in front of members. The no-store half is the unit suite's.
await test('home.own-aimeat — offered on both homes when this node has a store, in neither built-in home', async () => {
    for (const surface of ['home', 'home-onboarding']) {
        const offered = await json(`/v1/site/blocks?surface=${surface}`, op());
        assert(offered.status === 200, `blocks ${surface}: status ${offered.status}`);
        assert(offered.body.data.blocks.some((b: any) => b.id === 'home.own-aimeat'), `offered on ${surface}`);
        const built = await json(`/v1/site/layout/${surface}`, op());
        const ids = (built.body.data?.layout?.blocks ?? []).map((b: any) => b.id);
        assert(!ids.includes('home.own-aimeat'), `not in the built-in ${surface}`);
    }
});

// The store block is the first portal block gated on config: it exists only when the node has a
// store to send people to. The test env sets AIMEAT_SITE_STORE_URL, so it is offered here; the
// unset case is test/unit/surface-store-presence.test.ts. Written with the showroom (2026-08-28).
await test('GET /v1/site/blocks?surface=portal — the showroom blocks, and the store because this node has one', async () => {
    const { status, body } = await json('/v1/site/blocks?surface=portal', op());
    assert(status === 200, `status ${status}`);
    const ids = body.data.blocks.map((b: any) => b.id);
    for (const id of ['portal.showroom-hero', 'portal.wall-intro', 'portal.trust', 'portal.rooms', 'portal.close',
        'portal.frame-hero', 'portal.frame-ten', 'portal.frame-projector', 'portal.frame-signage', 'portal.frame-cards', 'portal.frame-wall', 'portal.frame-linux', 'portal.frame-close']) {
        assert(ids.includes(id), `${id} is offered`);
    }
    assert(ids.includes('portal.store'), 'portal.store is offered when AIMEAT_SITE_STORE_URL is set');
    const store = body.data.blocks.find((b: any) => b.id === 'portal.store');
    assert(store.props?.tiers?.type === 'string', 'the store declares its price ladder as a text setting');
    assert(typeof store.props?.tiers?.default === 'string' && store.props.tiers.default.includes('Solo: 19'),
        'and the ladder defaults to the store\'s own tiers');
    assert(ids.includes('portal.welcome-door') && ids.includes('portal.build-invite'),
        'the blocks the showroom order dropped are still in the catalogue');
});

// The message frame's page (2026-09-14, TARGET-075): the hero leads, the counters sit directly
// under it as its evidence, the answer ("ten seconds under the hood") comes before the projector,
// the store is there because this node has one, and the closing line is last.
await test('GET /v1/site/layout/portal — the built-in front page is the message frame\'s order', async () => {
    const { body } = await json('/v1/site/layout/portal');
    const ids = (body.data?.layout?.blocks ?? []).map((b: any) => b.id);
    assert(ids[0] === 'portal.frame-hero', `the hero leads, got ${ids[0]}`);
    assert(ids.indexOf('portal.totals') === ids.indexOf('portal.frame-hero') + 1, 'the counters sit directly under the hero');
    assert(ids.indexOf('portal.frame-ten') < ids.indexOf('portal.frame-projector'), 'the answer comes before the projector');
    assert(ids.includes('portal.store'), 'the store is in the default because this node has one');
    assert(ids[ids.length - 1] === 'portal.frame-close', 'the closing line is last');
    for (const id of ['portal.showroom-hero', 'portal.wall-intro', 'portal.gallery', 'portal.rooms', 'portal.close']) {
        assert(!ids.includes(id), `${id} left the default (it stays in the catalogue)`);
    }
});

// The store's ladder comes from the store itself, through the node. The test store address does
// not resolve, so the honest answer is the empty ladder and the front page's fallback: the route
// answers 200, names the store it asked, and never hands the browser an error to render.
await test('GET /v1/site/store-tiers — asks the store, and answers an empty ladder when it does not', async () => {
    const { status, body } = await json('/v1/site/store-tiers');
    assert(status === 200, `status ${status}`);
    assert(body.ok === true, 'envelope ok');
    assert(typeof body.data.store === 'string' && body.data.store.startsWith('https://store.example.test'), `store ${body.data.store}`);
    assert(Array.isArray(body.data.tiers) && body.data.tiers.length === 0, 'no ladder from a store that does not answer');
    assert(body.data.from === null, 'and no "from" price either');
});

await test('GET /v1/pricing → redirects to the store (the page is gone)', async () => {
    const res = await fetch(`${BASE}/v1/pricing`, { redirect: 'manual' });
    assert(res.status === 301, `status ${res.status}`);
    assert((res.headers.get('location') ?? '').startsWith('https://store.example.test'), `location ${res.headers.get('location')}`);
});

await test('GET /v1/site/blocks?surface=bogus → 422', async () => {
    const { status } = await json('/v1/site/blocks?surface=bogus', op());
    assert(status === 422, `expected 422, got ${status}`);
});

await test('GET /v1/site/blocks with a non-operator token → 403', async () => {
    const { status } = await json('/v1/site/blocks?surface=home', member());
    assert(status === 403, `expected 403, got ${status}`);
});

await test('GET /v1/site/layout-prompt — carries the real block names and the real layout', async () => {
    const res = await fetch(`${BASE}/v1/site/layout-prompt?surface=home`, { headers: { Authorization: `Bearer ${opToken}` } });
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    // The two generated halves. If either were written into the prompt by hand it would drift the
    // first time a block was added, and the operator would read the refusal as "the AI is broken".
    assert(text.includes('home.feed'), 'the catalogue names a real block');
    assert(text.includes('common.freeform'), 'the catalogue names the free-form block');
    assert(!text.includes('portal.gallery'), 'and only blocks that belong on this page');
    assert(text.includes('{{block_catalog}}') === false, 'every variable was filled in');
    assert(text.includes('{{surface}}') === false, 'including the page name');
    assert(text.includes('home-onboarding'), 'the prompt explains what the three pages are');
});

await test('GET /v1/site/layout-prompt with a non-operator token → 403', async () => {
    const res = await fetch(`${BASE}/v1/site/layout-prompt?surface=home`, { headers: { Authorization: `Bearer ${memberToken}` } });
    assert(res.status === 403, `expected 403, got ${res.status}`);
});

await test('GET /v1/site/layout-prompt without naming a page → 422', async () => {
    const { status } = await json('/v1/site/layout-prompt', op());
    assert(status === 422, `expected 422, got ${status}`);
});

// ─── Writing ───
console.log('\nWriting a layout');

await test('PUT /v1/site/layout/home — stores it, and reads back in order', async () => {
    const put = await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify(GOOD_HOME) }));
    assert(put.status === 200, `status ${put.status}: ${JSON.stringify(put.body.error)}`);
    const { body } = await json('/v1/site/layout/home', op());
    assert(body.data.source === 'stored', `source ${body.data.source}`);
    assert(body.data.degraded === false, 'not degraded');
    const ids = body.data.layout.blocks.map((b: any) => b.id);
    assert(JSON.stringify(ids) === JSON.stringify(['home.nameplate', 'home.feed']), `order ${ids}`);
    assert(body.data.layout.blocks[1].props.limit === 4, 'the setting survived');
});

await test('PUT without a token → 401', async () => {
    const { status } = await json('/v1/site/layout/home', { method: 'PUT', body: JSON.stringify(GOOD_HOME) });
    assert(status === 401, `expected 401, got ${status}`);
});

await test('PUT with a non-operator token → 403', async () => {
    const { status } = await json('/v1/site/layout/home', member({ method: 'PUT', body: JSON.stringify(GOOD_HOME) }));
    assert(status === 403, `expected 403, got ${status}`);
});

await test('PUT an unknown block → 422, and the message names it', async () => {
    const { status, body } = await json('/v1/site/layout/home', op({
        method: 'PUT', body: JSON.stringify({ v: 1, blocks: [{ id: 'home.nope', key: 'x' }] }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
    assert(String(body.error?.message).includes('home.nope'), `message: ${body.error?.message}`);
    assert(sameJson(await homeBlockIds(), STORED_HOME), 'the stored layout changed');
});

await test('PUT a portal block onto home → 422, and the message names the surface', async () => {
    const { status, body } = await json('/v1/site/layout/home', op({
        method: 'PUT', body: JSON.stringify({ v: 1, blocks: [{ id: 'portal.gallery', key: 'g' }] }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
    assert(String(body.error?.message).includes('home surface'), `message: ${body.error?.message}`);
    assert(sameJson(await homeBlockIds(), STORED_HOME), 'the stored layout changed');
});

await test('PUT two blocks sharing a key → 422', async () => {
    const { status } = await json('/v1/site/layout/home', op({
        method: 'PUT',
        body: JSON.stringify({ v: 1, blocks: [{ id: 'home.feed', key: 's' }, { id: 'home.trust', key: 's' }] }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
});

await test('PUT a setting of the wrong type → 422, and the message names the setting', async () => {
    const { status, body } = await json('/v1/site/layout/home', op({
        method: 'PUT',
        body: JSON.stringify({ v: 1, blocks: [{ id: 'home.feed', key: 'f', props: { limit: 'lots' } }] }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
    assert(String(body.error?.message).includes('limit'), `message: ${body.error?.message}`);
    const { body: after } = await json('/v1/site/layout/home', op());
    assert(after.data.layout.blocks[1]?.props?.limit === 4, `the stored setting changed: ${JSON.stringify(after.data.layout.blocks)}`);
});

await test('PUT an empty layout → 422 rather than storing a blank page', async () => {
    const { status } = await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify({ v: 1, blocks: [] }) }));
    assert(status === 422, `expected 422, got ${status}`);
});

await test('A refused write leaves the previous layout exactly as it was', async () => {
    const before = await homeBlockIds();
    await json('/v1/site/layout/home', op({
        method: 'PUT',
        body: JSON.stringify({ v: 1, blocks: [{ id: 'home.trust', key: 't' }, { id: 'home.nope', key: 'n' }] }),
    }));
    const after = await homeBlockIds();
    assert(sameJson(before, after), `layout changed: ${before} → ${after}`);
});

// ─── The home's contents menu ───
console.log('\nThe home\'s contents menu');

const homeContentsMenu = async (token: (o?: RequestInit) => RequestInit = op) =>
    (await json('/v1/site/layout/home', token())).body.data?.layout?.contentsMenu;

await test('PUT home with contentsMenu false → stored, and a member reads it on their own home', async () => {
    const { status } = await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify({ ...GOOD_HOME, contentsMenu: false }) }));
    assert(status === 200, `expected 200, got ${status}`);
    assert(await homeContentsMenu() === false, 'operator does not read contentsMenu false');
    assert(await homeContentsMenu(member) === false, 'member does not read contentsMenu false');
});

await test('PUT home without contentsMenu keeps the stored choice (moving a block does not turn the menu back on)', async () => {
    const { status } = await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify(GOOD_HOME) }));
    assert(status === 200, `expected 200, got ${status}`);
    assert(await homeContentsMenu() === false, `contentsMenu is ${await homeContentsMenu()} after a write that left it out`);
});

await test('PUT home with contentsMenu that is not true or false → 422, and the stored choice stays', async () => {
    const { status, body } = await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify({ ...GOOD_HOME, contentsMenu: 'no' }) }));
    assert(status === 422, `expected 422, got ${status}`);
    assert(String(body.error?.message).includes('contentsMenu'), `message: ${body.error?.message}`);
    assert(await homeContentsMenu() === false, 'a refused write changed contentsMenu');
});

await test('PUT a portal layout with contentsMenu → 422, and the message names the home', async () => {
    const { status, body } = await json('/v1/site/layout/portal', op({
        method: 'PUT',
        body: JSON.stringify({ v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }], contentsMenu: true }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
    assert(String(body.error?.message).includes('home page only'), `message: ${body.error?.message}`);
});

await test('POST /v1/site/layout-import without contentsMenu keeps the stored choice too', async () => {
    const { status } = await json('/v1/site/layout-import', op({ method: 'POST', body: JSON.stringify({ layout: { home: GOOD_HOME } }) }));
    assert(status === 200, `expected 200, got ${status}`);
    assert(await homeContentsMenu() === false, `contentsMenu is ${await homeContentsMenu()} after an import that left it out`);
});

await test('PUT home with contentsMenu true → the menu is on again', async () => {
    const { status } = await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify({ ...GOOD_HOME, contentsMenu: true }) }));
    assert(status === 200, `expected 200, got ${status}`);
    assert(await homeContentsMenu() === true, `contentsMenu is ${await homeContentsMenu()}`);
});

// ─── Free-form passages ───
console.log('\nFree-form passages');

const WITH_PASSAGE = {
    layout: {
        home: {
            v: 1,
            blocks: [
                { id: 'home.nameplate', key: 'home.nameplate' },
                {
                    id: 'common.freeform', key: 'freeform.helpdesk',
                    titles: { en: 'Who to ask' },
                    body: '## Who to ask\n\nPayroll questions go to **Anna Virtanen**.',
                },
            ],
            meta: { note: 'Department home' },
        },
    },
};

await test('POST /v1/site/layout-import — one paste, with the words inline on the block', async () => {
    const { status, body } = await json('/v1/site/layout-import', op({ method: 'POST', body: JSON.stringify(WITH_PASSAGE) }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body.error)}`);
    assert(body.data.surfaces_written.includes('home'), 'home was written');
});

await test('The passage comes back with the layout, and the layout itself does not carry the prose', async () => {
    const { body } = await json('/v1/site/layout/home', op());
    assert(body.data.freeform['freeform.helpdesk']?.includes('Anna Virtanen'), 'the words came back');
    assert(!JSON.stringify(body.data.layout).includes('Anna Virtanen'), 'the layout holds a reference, not the prose');
    const block = body.data.layout.blocks.find((b: any) => b.key === 'freeform.helpdesk');
    assert(block?.titles?.en === 'Who to ask', 'the operator heading survived');
});

await test('The passage is NOT in the unauthenticated /v1/site/sync feed', async () => {
    const { status, body } = await json('/v1/site/sync');
    assert(status === 200, `status ${status}`);
    const dumped = JSON.stringify(body.data.memory_keys ?? []);
    assert(!dumped.includes('Anna Virtanen'), 'a department passage must not be readable without a session');
    assert(!dumped.includes('site/free.'), 'the passage key is outside the mirrored prefix');
});

await test('The home layout is not in the feed of a caller that proves nothing', async () => {
    const { status, body } = await json('/v1/site/sync');
    assert(status === 200, `status ${status}`);
    assert(!(body.data.memory_keys ?? []).some((k: any) => k.key === 'portal/layout.home'), 'a page of the members needs a session here, and a proof in the feed');
    assert(!JSON.stringify(body).includes('freeform.helpdesk'), 'nor anything of it');
});

await test('The sync feed carries the layout to a mirror without who changed it and without their message', async () => {
    // A mirror: a peer whose key this suite holds, linked by the operator, that signs its request.
    const mirror = await generateKeyPair();
    const mirrorId = `aimeat-layout-mirror-${Date.now()}`;
    const add = await json('/v1/federation/peers', op({ method: 'POST', body: JSON.stringify({ node_id: mirrorId, url: 'http://localhost:9983', public_key: mirror.publicKey, tier: 'member' }) }));
    assert(add.status === 201, `add the mirror: ${add.status} ${JSON.stringify(add.body.error)}`);
    const on = await json(`/v1/federation/peers/${mirrorId}`, op({ method: 'PUT', body: JSON.stringify({ status: 'active', tier: 'member' }) }));
    assert(on.status === 200, `activate the mirror: ${on.status} ${JSON.stringify(on.body.error)}`);
    const nodeId = (await json('/v1/site')).body.node;
    const { body } = await json('/v1/site/sync', { headers: await signRequestWithKey(mirror.privateKey, mirrorId, nodeId, { purpose: 'site-mirror', since: '' }) });
    const gone = await json(`/v1/federation/peers/${mirrorId}?emergency=true`, op({ method: 'DELETE' }));
    assert(gone.status === 200, `remove the mirror: ${gone.status} ${JSON.stringify(gone.body.error)}`);
    const layout = (body.data.memory_keys ?? []).find((k: any) => k.key === 'portal/layout.home');
    assert(layout, `the home layout is in the feed: ${JSON.stringify(body.data.member_pages)}`);
    const value = typeof layout.value === 'string' ? JSON.parse(layout.value) : layout.value;
    assert(value.blocks.some((b: any) => b.key === 'freeform.helpdesk'), `the blocks came: ${JSON.stringify(value.blocks)}`);
    assert(value.meta.updatedAt && !('updatedBy' in value.meta) && !('note' in value.meta), `meta: ${JSON.stringify(value.meta)}`);
    const own = await json('/v1/site/layout/home', op());
    assert(own.body.data.layout.meta.note === 'Department home' && own.body.data.layout.meta.updatedBy, `the operator reads both here: ${JSON.stringify(own.body.data.layout.meta)}`);
});

await test('The layout reads tell a member and a visitor neither who changed it nor their message', async () => {
    const asMember = await json('/v1/site/layout/home', member());
    assert(asMember.status === 200, `status ${asMember.status}`);
    const data = asMember.body.data;
    assert(data.freeform['freeform.helpdesk']?.includes('Anna Virtanen'), 'the member still reads the passage');
    assert(data.layout.meta.updatedAt && !('updatedBy' in data.layout.meta) && !('note' in data.layout.meta), `member: ${JSON.stringify(data.layout.meta)}`);

    // The public front page: stored with a message, read by all three, and put back to the built-in one.
    const built = (await json('/v1/site/layout/portal')).body.data.layout.blocks;
    const put = await json('/v1/site/layout/portal', op({ method: 'PUT', body: JSON.stringify({ v: 1, blocks: built, meta: { note: 'Front page for the spring' } }) }));
    assert(put.status === 200, `status ${put.status}: ${JSON.stringify(put.body.error)}`);
    const seen = await Promise.all([{}, member(), op()].map(async o => (await json('/v1/site/layout/portal', o)).body.data.layout));
    const back = await json('/v1/site/layout/portal', op({ method: 'DELETE' }));
    assert(back.status === 200, `the built-in front page is back: ${back.status}`);
    for (const [who, layout] of [['visitor', seen[0]], ['member', seen[1]]] as const) {
        assert(!('updatedBy' in layout.meta) && !('note' in layout.meta), `${who}: ${JSON.stringify(layout.meta)}`);
        assert(sameJson(layout.blocks, seen[2].blocks), `${who} reads the same blocks`);
    }
    assert(seen[2].meta.note === 'Front page for the spring' && seen[2].meta.updatedBy, `operator: ${JSON.stringify(seen[2].meta)}`);
});

await test('GET /v1/memory/__site__/:key answers a stored layout as a record that does not exist', async () => {
    const read = (key: string, o: RequestInit = {}) => json(`/v1/memory/__site__/${encodeURIComponent(key)}`, o);
    for (const [who, o] of [['visitor', {}], ['member', member()]] as const) {
        const none = await read('portal/layout.no-such-page', o);
        const layout = await read('portal/layout.home', o);
        assert(layout.status === 404 && none.status === 404, `${who}: ${layout.status} beside ${none.status}`);
        assert(layout.body.error?.code === none.body.error?.code, `${who}: ${layout.body.error?.code} beside ${none.body.error?.code}`);
    }
    // The operator reads the whole record among the portal records, and the member's page is as it was.
    const keys = await json('/v1/site/memory-keys', op());
    const kept = (keys.body.data?.keys ?? []).find((k: any) => k.key === 'portal/layout.home');
    assert(kept && JSON.stringify(kept.value).includes('Department home'), `the operator reads it: ${keys.status}`);
    const page = await json('/v1/site/layout/home', member());
    assert(page.body.data.source === 'stored' && page.body.data.layout.blocks.some((b: any) => b.key === 'freeform.helpdesk'), 'the member page has the same blocks');
});

await test('A passage carrying a script tag → 422, named, and nothing stored', async () => {
    const before = await homeBlockIds();
    const { status, body } = await json('/v1/site/layout-import', op({
        method: 'POST',
        body: JSON.stringify({
            layout: {
                home: {
                    v: 1,
                    blocks: [
                        { id: 'home.nameplate', key: 'home.nameplate' },
                        { id: 'common.freeform', key: 'freeform.bad', body: 'hello <script>steal()</script>' },
                    ],
                },
            },
        }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
    assert(String(body.error?.message).includes('<script>'), `message: ${body.error?.message}`);
    assert(sameJson(await homeBlockIds(), before), 'the layout was left alone');
});

await test('POST /v1/site/freeform with an unusable name → 422', async () => {
    const { status } = await json('/v1/site/freeform', op({
        method: 'POST', body: JSON.stringify({ key: 'Not A Slug', body: 'hello' }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
});

await test('POST /v1/site/freeform with a non-operator token → 403', async () => {
    const stored = async () => JSON.stringify((await json('/v1/site/layout/home', op())).body.data);
    const before = await stored();
    const { status } = await json('/v1/site/freeform', member({
        method: 'POST', body: JSON.stringify({ key: 'note', body: 'hello' }),
    }));
    assert(status === 403, `expected 403, got ${status}`);
    assert(await stored() === before, 'the refused text was stored');
});

// ─── The reserved keys ───
console.log('\nThe reserved keys');

await test('POST /v1/site/memory cannot overwrite a layout → 422 MEMORY_RESERVED', async () => {
    const { status, body } = await json('/v1/site/memory', op({
        method: 'POST', body: JSON.stringify({ key: 'portal/layout.home', value: 'junk' }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
    assert(body.error?.code === 'MEMORY_RESERVED', `code ${body.error?.code}`);
});

await test('DELETE /v1/site/memory cannot delete a layout → 422, and the layout is still there', async () => {
    const { status } = await json('/v1/site/memory/' + encodeURIComponent('portal/layout.home'), op({ method: 'DELETE' }));
    assert(status === 422, `expected 422, got ${status}`);
    const { body } = await json('/v1/site/layout/home', op());
    assert(body.data.source === 'stored', 'the layout survived the delete attempt');
});

await test('POST /v1/site/import cannot smuggle a layout past the validator → 422', async () => {
    const { status, body } = await json('/v1/site/import', op({
        method: 'POST', body: JSON.stringify({ memory: { 'portal/layout.home': 'junk' } }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
    assert(body.error?.code === 'MEMORY_RESERVED', `code ${body.error?.code}`);
});

await test('An ordinary portal record still goes through both doors', async () => {
    const set = await json('/v1/site/memory', op({
        method: 'POST', body: JSON.stringify({ key: 'portal/about', value: 'We are a department.' }),
    }));
    assert(set.status === 200, `set status ${set.status}`);
    const del = await json('/v1/site/memory/' + encodeURIComponent('portal/about'), op({ method: 'DELETE' }));
    assert(del.status === 200, `delete status ${del.status}`);
});

// ─── Versions ───
console.log('\nVersions and restore');

await test('GET versions — every write leaves the one it replaced', async () => {
    const { status, body } = await json('/v1/site/layout/home/versions', op());
    assert(status === 200, `status ${status}`);
    assert(Array.isArray(body.data.versions) && body.data.versions.length > 0, 'there is history');
});

await test('POST restore — an earlier layout comes back', async () => {
    await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify(GOOD_HOME) }));
    const marker = { v: 1, blocks: [{ id: 'home.trust', key: 'only-trust' }] };
    await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify(marker) }));
    assert(JSON.stringify(await homeBlockIds()) === JSON.stringify(['home.trust']), 'the marker layout is live');

    const { body } = await json('/v1/site/layout/home/versions', op());
    const versions = body.data.versions.map((v: any) => v.version).sort((a: number, b: number) => b - a);
    // The newest archived version is the one the marker replaced: GOOD_HOME.
    const restore = await json('/v1/site/layout/home/restore', op({
        method: 'POST', body: JSON.stringify({ version: versions[0] }),
    }));
    assert(restore.status === 200, `restore status ${restore.status}: ${JSON.stringify(restore.body.error)}`);
    const ids = await homeBlockIds();
    assert(JSON.stringify(ids) === JSON.stringify(['home.nameplate', 'home.feed']), `restored to ${ids}`);
});

await test('PUT answers the version it replaced: two writers at one moment each get their own, and restoring it brings that layout back', async () => {
    const put = (blocks: unknown[]) => json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify({ v: 1, blocks }) }));
    await put([{ id: 'home.nameplate', key: 'before' }]);
    const [a, b] = await Promise.all([put([{ id: 'home.feed', key: 'writer-a' }]), put([{ id: 'home.trust', key: 'writer-b' }])]);
    assert(a.status === 200 && b.status === 200, `both writes: ${a.status} ${b.status}`);
    const got = [a.body.data.replaced_version, b.body.data.replaced_version] as number[];
    assert(got.every(Number.isInteger) && got[0] !== got[1], `each writer has a number of its own: ${JSON.stringify(got)}`);
    // The first of the two replaced the layout that stood before them.
    const restore = await json('/v1/site/layout/home/restore', op({ method: 'POST', body: JSON.stringify({ version: Math.min(...got) }) }));
    assert(restore.status === 200, `restore ${restore.status}: ${JSON.stringify(restore.body.error)}`);
    assert(JSON.stringify(await homeBlockIds()) === JSON.stringify(['home.nameplate']), `restored to ${await homeBlockIds()}`);
});

await test('PUT answers null for the replaced version when the built-in layout was showing', async () => {
    const del = await json('/v1/site/layout/home', op({ method: 'DELETE' }));
    assert(del.status === 200, `delete ${del.status}`);
    const first = await json('/v1/site/layout/home', op({ method: 'PUT', body: JSON.stringify(GOOD_HOME) }));
    assert(first.status === 200 && first.body.data.replaced_version === null, `nothing stored was replaced: ${first.status} ${first.body.data?.replaced_version}`);
});

await test('POST restore of a version that does not exist → 404', async () => {
    const { status } = await json('/v1/site/layout/home/restore', op({ method: 'POST', body: JSON.stringify({ version: 99999 }) }));
    assert(status === 404, `expected 404, got ${status}`);
});

await test('POST restore without naming a version → 422', async () => {
    const { status } = await json('/v1/site/layout/home/restore', op({ method: 'POST', body: JSON.stringify({}) }));
    assert(status === 422, `expected 422, got ${status}`);
});

// ─── Import is all or nothing ───
console.log('\nImport is all or nothing');

await test('One bad surface in a paste leaves the other one untouched', async () => {
    const beforePortal = await json('/v1/site/layout/portal');
    const beforeSource = beforePortal.body.data.source;
    const { status } = await json('/v1/site/layout-import', op({
        method: 'POST',
        body: JSON.stringify({
            layout: {
                portal: { v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }] },
                home: { v: 1, blocks: [{ id: 'home.nope', key: 'x' }] },
            },
        }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
    const afterPortal = await json('/v1/site/layout/portal');
    assert(afterPortal.body.data.source === beforeSource,
        `the portal was written despite the refusal (${beforeSource} → ${afterPortal.body.data.source})`);
});

await test('POST /v1/site/layout-import naming a surface this node lacks → 422', async () => {
    const { status } = await json('/v1/site/layout-import', op({
        method: 'POST', body: JSON.stringify({ layout: { basement: { v: 1, blocks: [] } } }),
    }));
    assert(status === 422, `expected 422, got ${status}`);
});

// ─── Back to the built-in one ───
console.log('\nBack to the built-in one');

await test('POST reset — the built-in layout becomes a stored one to edit', async () => {
    const { status, body } = await json('/v1/site/layout/home/reset', op({ method: 'POST' }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body.error)}`);
    assert(body.data.source === 'stored', 'reset leaves something to edit');
    assert(body.data.layout.blocks.length > 2, 'and it is the full built-in layout');
});

await test('DELETE — the surface goes back to having no stored layout at all', async () => {
    const { status } = await json('/v1/site/layout/home', op({ method: 'DELETE' }));
    assert(status === 200, `status ${status}`);
    const { body } = await json('/v1/site/layout/home', op());
    assert(body.data.source === 'default', `source ${body.data.source}`);
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Leave both surfaces on their built-in layouts', async () => {
    for (const surface of ['home', 'home-onboarding', 'portal']) {
        await json(`/v1/site/layout/${surface}`, op({ method: 'DELETE' }));
    }
    const { body } = await json('/v1/site/layout/portal');
    assert(body.data.source === 'default', 'portal is back to the built-in layout');
});

// ─── Summary ───
finish();
