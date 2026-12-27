/**
 * @file test/e2e-closed-account-market.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The market side of a closed account (moderation.hide_closed_content on): what belongs to an
 *   app beside its page (its layout, its draft preview, its screenshot, its sign-in, its tools, its record of
 *   how it was made), EXCHANGE, the agents' public cards, the shop feeds, packages and the gallery. All of it
 *   answers like a thing that never existed while the account is closed, and is back when it opens. New
 *   purchases, contracts, bids and installs are refused in the same words, and what somebody bought, has a
 *   contract for, installed, or shares in an organism keeps working.
 *
 *   Phase 1 is about an app the operator hid: with the setting off it keeps the rules it had before the setting
 *   existed, and with the setting on it is closed on the same paths as an app of a closed account.
 * @structure fixtures · app looks · market looks · package looks · phases 1 to 5
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-closed-account-market
 * @version-history
 *   2026-12-27 -- Initial (consumer accounts phase 5, rows 1 and 2).
 */
import { createHash } from 'node:crypto';
import { assert, BASE, finish, test, type JsonResponse } from './helpers/harness.js';
import { closeAccount, hideClosed, openAccount, proveClosing, proveDecided, type Look } from './helpers/closed-account.js';
import { openWorld } from './helpers/stranger/world.js';
import { callTool } from './helpers/mcp-session.js';
import { ownerToken } from './helpers/owner-login.js';

console.log('\n=== CLOSED ACCOUNT E2E (the market) ===\n');
const w = await openWorld('cm');
const { S, word, alice, bob, carol, dave, operator } = w;
type Answer = Pick<JsonResponse, 'status' | 'text'>;
type Row = Record<string, any>;

const FILE = `tide-${S}.html`, NONE = `none-${S}.html`;
const BARE = `bare-${S}.html`, PAID = `paid-${S}.html`, DRAFT = `only-draft-${S}.html`;
const appRef = (file: string) => `${alice.name}/${file}`;
/** How an answer names an app, and how its data map is keyed. */
const bareName = (file: string) => file.replace('.html', '');
/** An id of the same shape that names nothing. */
const other = (id: string) => id.slice(0, -4) + id.slice(-4).replace(/[0-9a-z]/g, c => (c === '7' ? '3' : '7'));

const page = (line: string) => Buffer.from([
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<title>${word}</title><meta name="aimeat-app" content="${FILE}"><meta name="aimeat-track" content="atelier"><meta name="aimeat-register" content="genre-nightfloor">`,
    `<link rel="stylesheet" href="/lib/aimeat-atelier.css"></head><body>${line} ${word}<script src="/v1/libs/aimeat-atelier.js"></`, 'script></body></html>',
].join('')).toString('base64');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SCHEMA = { type: 'object', properties: { place: { type: 'string' } } };
const EUR = (amount: number) => ({ amount: amount * 1_000_000, currency: 'EUR' });

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────
const EXT = `tides${S}`, capId = `ext:${EXT}:free`;
const publish = (token: string, file: string, line: string, more: Row = {}) => w.post('/v1/apps', token, {
    filename: file, content: page(line), mime_type: 'text/html', listing: 'listed', open_to: 'anyone',
    name: `Tide ${word}`, description: `A tide table ${word}`, category: 'utility', ...more,
});
const appTool = (name: string) => ({
    name, description: `Tide lookup ${word}`, action_id: capId, inputSchema: SCHEMA, outputSchema: { type: 'object' },
    usageTerms: { derivatives: true, resale: false, attribution: true, note: 'e2e' }, tollMorsels: 1, priceMoney: { amount: 20_000, currency: 'EUR' }, exchange: true,
});
const writeTools = (token: string, file: string) => w.post('/v1/memory', token, { key: `apps.${file}.tools`, visibility: 'public', value: { version: 1, tools: [appTool('lookup')] } });
const memoryPart = (key: string) => ({ id: 'seed', type: 'memory', label: 'Seed', dependencies: [],
    content: JSON.stringify({ entries: [{ key: `${key}.${S}`, value: { note: word }, visibility: 'private' }] }) });
const catalogOf = (line: string) => ({
    spec: 'aimeat-apps.catalog/1', name: { en: `Tide pack ${line}` }, summary: { en: 'Tides in one place.' }, about: { en: '## What you get\nA tide table.' },
    guide: { en: '1. Open the tide table.' }, screenshots: [{ src: 'https://example.org/tide.png', form: 'phone' }], audience: ['person'], category: 'business', requires: [],
});
const versionOf = new Map<string, string>();
/** `line` stands in every public text of the package: alice's search word, unless the package is another's. */
const makePackage = async (token: string, name: string, visibility: string, line = word): Promise<string> => {
    const p = await w.post('/v1/packages', token, {
        name: `${name}-${S}`, description: `Tides ${line}`, category: 'utility', visibility, status: 'published', components: [memoryPart(name)], catalog: catalogOf(line),
    });
    versionOf.set(p.packageGroupId, p.version);
    return p.packageGroupId;
};
const at = (group: string) => `/v1/packages/${encodeURIComponent(group)}`;
const install = (token: string, group: string) => w.send(`${at(group)}/install`, token, { label: `Mine ${S}` });
const buyPackage = async (token: string, group: string): Promise<JsonResponse> => {
    const open = await w.send('/v1/commerce/checkout-sessions', token, { currency: 'EUR', items: [{ kind: 'package-account', app: group }] });
    if (open.status >= 300) return open;
    return w.send(`/v1/commerce/checkout-sessions/${open.body.data.session.id}/complete`, token, { payment: { handler: 'test.money', instrument: 'card-ok' } });
};

const f: Row = {};
await test('fixture: alice\'s app with a layout, a screenshot, a draft and tools', async () => {
    await publish(alice.token, FILE, 'first');
    await w.post(`/v1/apps/${appRef(FILE)}/screenshot`, alice.token, { screenshot: PNG, screenshot_mime_type: 'image/png' });
    const layout = { v: 1, look: 'vivid', nav: 'tabs', blocks: [{ id: 'top', component: 'hero', props: { title: `Layout ${word}`, sub: 'Kept moving' } }] };
    await w.post(`/v1/apps/${appRef(FILE)}/ui`, alice.token, { layout }, 'PUT');
    await w.post(`/v1/apps/${appRef(FILE)}/draft`, alice.token, { content: page('draft of'), name: `Tide ${word}`, description: `A tide table ${word}` }, 'PUT');
    f.preview = (await w.post(`/v1/apps/${appRef(FILE)}/draft/preview-token`, alice.token, {})).token;
    await w.post(`/v1/apps/${appRef(DRAFT)}/draft`, alice.token, { content: page('never published'), name: `Tide ${word}`, description: `A tide table ${word}` }, 'PUT');
    f.draftPreview = (await w.post(`/v1/apps/${appRef(DRAFT)}/draft/preview-token`, alice.token, {})).token;
});
await test('fixture: an extension, and tools for the app and for a name with no app', async () => {
    await w.post('/v1/extensions', alice.token, {
        manifest: JSON.stringify({
            metadata: { name: EXT, version: '1.0.0', description: `Tide work ${word}`, author: 'e2e' },
            actions: [
                { id: 'free', method: 'POST', path: `/${EXT}/free`, script: 'free.js', input: SCHEMA, output: { type: 'object' } },
                { id: 'priced', method: 'POST', path: `/${EXT}/priced`, script: 'free.js', input: SCHEMA, output: { type: 'object' }, description: `Priced ${word}`,
                    commercial: { payMoney: { amount: 100_000, currency: 'EUR' } } },
            ],
            config: { public_access: { default: true } },
        }),
        scripts: { 'free.js': 'export default async function(ctx, input){ return { echo: input }; }' },
    });
    await w.post(`/v1/extensions/${EXT}/activate`, alice.token, {});
    await w.post('/v1/admin/capabilities/aggregate', operator.token, {});
    await writeTools(alice.token, FILE);
    await writeTools(alice.token, BARE);
    const mine = (await w.get('/v1/exchange/offerings', alice.token)).body.data.offerings as Row[];
    f.toolOffer = mine.find(o => o.ext === `apptool:${appRef(FILE)}`)?.offeringId;
    assert(!!f.toolOffer, `the app's tool is on EXCHANGE: ${JSON.stringify(mine).slice(0, 400)}`);
});
await test('fixture: the shop: a payment account, agent work, offers and the merchant feed', async () => {
    await w.post('/v1/commerce/payout/stripe', alice.token, { secret_key: `sk_test_closed_${S}` }, 'PUT');
    const work = { kind: 'agent-work', agent_name: w.aliceAgent.name, task_type: 'tide-report', title: `Tide report ${word}`, description: `Tide report ${word}`,
        toll_morsels: 1, input_schema: SCHEMA, output_schema: { type: 'object' }, usage_terms: { derivatives: true, resale: false, attribution: false } };
    f.work = (await w.post('/v1/exchange/offerings', alice.token, work)).offering.offeringId;
    await w.post(`/v1/agents/${w.aliceAgent.name}/offers`, alice.token, { offers: [{
        id: 'audit', title: `Tide audit ${word}`, ask: `Audit the tide ${word}.`, deliverable: { format: 'document', sample: 'untested' }, visibility: 'public', priceMoney: EUR(19),
    }] }, 'PUT');
    await w.post('/v1/visibility/feed', alice.token, { enabled: true, currency: 'EUR', country: 'FI', feeds: { google: true, openai: true } }, 'PUT');
});
await test('fixture: needs and bids both ways', async () => {
    f.need = (await w.post('/v1/exchange/needs', alice.token, { description: `Wanted by alice ${word}` })).need.needId;
    f.bobNeed = (await w.post('/v1/exchange/needs', bob.token, { description: `Wanted by bob ${S}` })).need.needId;
    f.bid = (await w.post(`/v1/exchange/needs/${f.bobNeed}/bids`, alice.token, { ext: EXT, action: 'free', note: `Bid ${word}` })).bid.bidId;
});
await test('fixture: packages: public, for members, on sale, in the gallery and in an organism', async () => {
    f.pub = await makePackage(alice.token, 'pub', 'public');
    f.members = await makePackage(alice.token, 'mem', 'members');
    f.sale = await makePackage(alice.token, 'sale', 'private');
    await w.post(`${at(f.sale)}/price`, alice.token, { price: EUR(12), preview: ['seed'] }, 'PUT');
    f.listing = (await w.post('/v1/templates', alice.token, { packageGroupId: f.pub, title: `Tide pack ${word}`, description: `Tide pack ${word}`, category: 'utility', tags: ['tide'] })).listing.id;
    await w.post(`/v1/templates/${f.listing}/approve`, operator.token, {});
    // Carol's own listing, with a review and a remark of alice's.
    const carolPack = await makePackage(carol.token, 'carols', 'public', 'of carol');
    f.carolListing = (await w.post('/v1/templates', carol.token, { packageGroupId: carolPack, title: `Carol pack ${S}`, description: 'Of carol', category: 'utility', tags: ['tide'] })).listing.id;
    await w.post(`/v1/templates/${f.carolListing}/approve`, operator.token, {});
    await w.post(`/v1/templates/${f.carolListing}/review`, alice.token, { rating: 5, comment: `Review by alice ${word}` });
    await w.post(`/v1/templates/${f.carolListing}/discussion`, alice.token, { message: `Remark by alice ${word}` });
    const org = (await w.post('/v1/organisms', alice.token, { name: `Reef ${S}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' })).organism.id;
    await w.post(`/v1/organisms/${org}/members`, alice.token, { ghii: dave.name });
    f.orgPack = await makePackage(alice.token, 'org', `organism:${org}`);
});
await test('fixture: dave buys the package and the paced app, installs one, and has a contract and work', async () => {
    const bought = await buyPackage(dave.token, f.sale);
    assert(bought.status < 300, `dave buys: ${bought.status} ${JSON.stringify(bought.body?.error)}`);
    const inst = await install(dave.token, f.pub);
    assert(inst.status < 300, `dave installs: ${inst.status} ${JSON.stringify(inst.body?.error)}`);
    f.instance = inst.body.data.instance?.id ?? inst.body.data.instanceId ?? inst.body.data.id;
    await publish(alice.token, PAID, 'paid', { toll_morsels: 1, license_type: 'lifetime' });
    await w.post('/v1/app-store/purchase', dave.token, { app_filename: PAID, app_owner: alice.name });
    await w.post('/v1/exchange/entitlements', dave.token, { offering_id: f.toolOffer });
    await w.post('/v1/exchange/entitlements', dave.token, { offering_id: f.work });
});
await test('fixture: a page an agent of alice\'s wrote, with a public record of how it was made', async () => {
    const text = `Agent page ${word}`;
    f.noteRecord = (await w.post('/v1/memory', w.aliceAgent.token, { key: `notes.tide.${S}`, value: text, visibility: 'public', ai_provenance: { level: 'ai-generated', human_involvement: 'none', model: 'e2e/model' } })).ai_provenance_id;
    assert(!!f.noteRecord, 'the page has a record');
    await publish(w.aliceAgent.token, `made-${S}.html`, 'made', { ai_provenance: { level: 'ai-generated', human_involvement: 'none', model: 'e2e/model' } });
    f.appHash = createHash('sha256').update(Buffer.from(page('made'), 'base64')).digest('hex');
    const found = (await w.get(`/v1/provenance/by-hash/${f.appHash}`)).body?.data;
    f.appRecord = found?.records?.[0]?.id;
    assert(!!f.appRecord, `the app has a public record: ${JSON.stringify(found).slice(0, 300)}`);
});

// ── The looks ───────────────────────────────────────────────────────────────────────────────────
const tool = (name: string, args: Row) => async (): Promise<Answer> => ({ status: 200, text: JSON.stringify(await callTool(w.carolMcp, name, args)) });
const list = (name: string, path: string, token?: string, shows?: string): Look => ({ name, ask: () => w.get(path, token), ...(shows ? { shows } : {}) });
/** One address asked signed out and as bob, beside the same address of a thing that never was. */
const address = (name: string, path: (id: string) => string, id: string, made: string, more: Partial<Look> = {}, who: 'both' | 'bob' = 'both'): Look[] =>
    (who === 'both' ? [undefined, bob.token] : [bob.token]).map(token => ({
        name: `${name}${token ? ', to another account' : ', signed out'}`, ask: () => w.get(path(id), token), missing: () => w.get(path(made), token),
        names: [[id, made], [encodeURIComponent(id), encodeURIComponent(made)]], ...more,
    }));
const toolAt = (name: string, args: (id: string) => Row, id: string, made: string, more: Partial<Look> = {}): Look =>
    ({ name, ask: tool(name, args(id)), missing: tool(name, args(made)), names: [[id, made]], ...more });

/** The answer of the app sign-in: a redirect to the consent page for an app that can be signed in to. */
const authorize = async (file: string): Promise<Answer> => {
    const q = new URLSearchParams({ app: appRef(file), response_type: 'code', scope: 'memory:read', redirect_uri: `${BASE}/v1/apps/${appRef(file)}`,
        code_challenge: 'A'.repeat(43), code_challenge_method: 'S256' });
    const r = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    return { status: r.status, text: `${/req=/.test(r.headers.get('location') ?? '') ? 'asks-consent ' : ''}${await r.text()}` };
};
/** The screenshot address a listing gave bob for an app that opens for signed-in people: it carries a grant, good without a session. */
let shot = '';
await test('fixture: bob holds the address of a screenshot, with its grant', async () => {
    await w.post(`/v1/apps/${FILE}`, alice.token, { open_to: 'signed-in' }, 'PATCH');
    const rows = (await w.get(`/v1/apps?q=${word}`, bob.token)).body?.data?.apps as Row[];
    shot = rows.find(a => a.filename === FILE)?.screenshot_url as string;
    assert(!!shot && shot.includes('shot='), `the address carries a grant: ${shot}`);
    await w.post(`/v1/apps/${FILE}`, alice.token, { open_to: 'anyone' }, 'PATCH');
});
const shotOf = async (path: string): Promise<Answer> => { const r = await fetch(`${BASE}${path}`); return { status: r.status, text: `${r.headers.get('content-type')} ${(await r.text()).slice(0, 300)}` }; };

/** What an app answers beside its page. */
const appPaths: Look[] = [
    ...address('the layout', id => `/v1/apps/${alice.name}/${id}/ui?catalogue=none`, FILE, NONE),
    ...address('the tool listing', id => `/v1/apps/${alice.name}/${id}/webmcp`, FILE, NONE),
    { name: 'the screenshot', ask: () => shotOf(shot), shows: 'image/png', missing: () => shotOf(shot.split(encodeURIComponent(FILE)).join(encodeURIComponent(NONE))), names: [[FILE, NONE]] },
    { name: 'the app sign-in', ask: () => authorize(FILE), shows: 'asks-consent', missing: () => authorize(NONE), names: [[FILE, NONE]] },
    toolAt('aimeat_app_tools_get', id => ({ app_id: id, owner: alice.name }), FILE, NONE, { names: [[bareName(FILE), bareName(NONE)]] }),
    list('EXCHANGE, the app\'s tool', `/v1/exchange/offerings?q=${word}`, undefined, f.toolOffer),
    list('EXCHANGE, the app\'s tool, to another account', `/v1/exchange/offerings?q=${word}`, bob.token, f.toolOffer),
    { name: 'aimeat_exchange_offerings, the app\'s tool', ask: tool('aimeat_exchange_offerings', { q: word }), shows: f.toolOffer },
    ...address('the offering of the app\'s tool', id => `/v1/exchange/offerings/${id}`, f.toolOffer, other(f.toolOffer)),
    ...address('its ODPS document', id => `/v1/exchange/offerings/${id}/odps`, f.toolOffer, other(f.toolOffer)),
    toolAt('aimeat_exchange_offering_get', id => ({ offering_id: id }), f.toolOffer, other(f.toolOffer)),
];
/** A preview link is no address of an app that never was: its closed answer is the 404 of a draft that was discarded. */
const draftLook = (name: string, file: string, token: string): Look => ({
    name, ask: () => w.get(`/v1/apps/${appRef(file)}?mode=inline&preview=${encodeURIComponent(token)}`), missing: async () => ({ status: 404, text: '' }),
});

const marketLooks: Look[] = [
    ...address('the tool listing of a name with no app', id => `/v1/apps/${alice.name}/${id}/webmcp`, BARE, NONE),
    list('EXCHANGE', `/v1/exchange/offerings?q=${word}`), list('EXCHANGE, to another account', `/v1/exchange/offerings?q=${word}`, bob.token),
    list('EXCHANGE with statistics', `/v1/exchange/offerings?q=${word}&stats=1`),
    ...address('the offering of agent work', id => `/v1/exchange/offerings/${id}`, f.work, other(f.work)),
    toolAt('aimeat_exchange_offering_get, agent work', id => ({ offering_id: id }), f.work, other(f.work), { ask: tool('aimeat_exchange_offering_get', { offering_id: f.work }), missing: tool('aimeat_exchange_offering_get', { offering_id: other(f.work) }) }),
    { name: 'the offerings that match a need', ask: () => w.send('/v1/exchange/needs', bob.token, { description: `Match ${S}`, ext: `apptool:${appRef(FILE)}`, action: 'lookup' }), shows: f.toolOffer },
    list('the open needs', '/v1/exchange/needs?open=1'), list('the needs, to another account', '/v1/exchange/needs', bob.token),
    { name: 'aimeat_exchange_needs', ask: tool('aimeat_exchange_needs', {}) },
    list('the bids on bob\'s need', `/v1/exchange/needs/${f.bobNeed}/bids`, bob.token),
    list('the node\'s agent directory', '/.well-known/agent-card.json', undefined, w.aliceAgent.name),
    ...address('the A2A card', id => `/v1/a2a/${alice.name}/${id}/agent-card.json`, w.aliceAgent.name, `none${S}`, { shows: '"skills"' }),
    ...address('the OASF record', id => `/v1/oasf/${alice.name}/${id}`, w.aliceAgent.name, `none${S}`, { shows: '"skills"' }),
    ...address('the offers of an agent', id => `/v1/agents/${encodeURIComponent(id)}/offers`, w.aliceAgent.gaii, w.aliceAgent.gaii.replace(w.aliceAgent.name, `none${S}`), {}, 'bob'),
    list('the ARD manifest', '/.well-known/ard.json', undefined, w.aliceAgent.name),
    list('the product feed', '/v1/commerce/feed?limit=200'), list('the payable tools', '/v1/commerce/tools?limit=200'),
    ...['merchant-center.txt', 'google-merchant.txt', 'openai-products.jsonl'].map((file): Look => ({
        name: `the shop feed ${file}`, ask: () => w.get(`/v1/visibility/feeds/${alice.name}/${file}`), missing: () => w.get(`/v1/visibility/feeds/none${S}/${file}`), names: [[alice.name, `none${S}`]],
    })),
];
const provenanceLooks: Look[] = [
    list('the records of the app\'s bytes', `/v1/provenance/by-hash/${f.appHash}`, undefined, f.appRecord),
    ...address('the record of how the app was made', id => `/v1/provenance/${id}`, f.appRecord, other(f.appRecord), { shows: f.appRecord }),
];
const noteLooks = address('the record of how a public memory page was made', id => `/v1/provenance/${id}`, f.noteRecord, other(f.noteRecord), { shows: f.noteRecord });

const PUB_NONE = f.pub.replace(`pub-${S}`, `nob-${S}`), SALE_NONE = f.sale.replace(`sale-${S}`, `gone-${S}`), MEM_NONE = f.members.replace(`mem-${S}`, `nem-${S}`);
const packNames = (real: string, made: string): Partial<Look> => ({ names: [[real, made], [encodeURIComponent(real), encodeURIComponent(made)]] });
const packageLooks: Look[] = [
    list('the packages', `/v1/packages?search=${word}`), list('the packages, to another account', `/v1/packages?search=${word}`, bob.token),
    list('the packages for sale', '/v1/packages?for_sale=true', bob.token, f.sale), list('the packages of its author', `/v1/packages?author=${alice.name}`),
    list('the package catalogue', '/v1/packages/catalogue'), list('Get apps', '/v1/package-catalogue', bob.token), list('the Packages page', '/v1/packages/tab', bob.token),
    ...address('a package', id => `/v1/packages/${encodeURIComponent(id)}`, f.pub, PUB_NONE),
    ...address('its versions', id => `/v1/packages/${encodeURIComponent(id)}/versions`, f.pub, PUB_NONE, { shows: versionOf.get(f.pub)! }),
    ...address('its export', id => `/v1/packages/${encodeURIComponent(id)}/export`, f.pub, PUB_NONE, { shows: 'manifest.yaml' }),
    ...address('its attestation', id => `/v1/federation/packages/${encodeURIComponent(id)}/attestation`, f.pub, PUB_NONE, { shows: 'aimeat-package-attestation' }),
    ...address('a package for the node\'s accounts', id => `/v1/packages/${encodeURIComponent(id)}`, f.members, MEM_NONE, {}, 'bob'),
    ...address('a package on sale', id => `/v1/packages/${encodeURIComponent(id)}`, f.sale, SALE_NONE, { shows: '12000000' }, 'bob'),
    { name: 'aimeat_package_list', ask: tool('aimeat_package_list', { search: word }) },
    toolAt('aimeat_package_get', id => ({ group_id: id }), f.pub, PUB_NONE, packNames(f.pub, PUB_NONE)),
    list('the gallery', '/v1/templates'), list('the gallery by a word', `/v1/templates?search=${word}`, bob.token),
    ...address('a gallery listing', id => `/v1/templates/${id}`, f.listing, other(f.listing)),
    list('the reviews of carol\'s listing', `/v1/templates/${f.carolListing}/reviews`), list('the remarks on carol\'s listing', `/v1/templates/${f.carolListing}/discussions`),
];

// ── Phase 1: an app the operator hid ────────────────────────────────────────────────────────────
console.log('\nPhase 1 — an app the operator hides, with the setting off and on');
const moderate = (file: string, hidden: boolean) => w.post(`/v1/admin/apps/${appRef(file)}/moderate`, operator.token, { hidden, reason: 'e2e' });
const FORKED = `fork-${S}.html`;
const forkOwn = (token: string, file = FILE) => w.send(`/v1/apps/${appRef(file)}/fork`, token, { new_filename: FORKED });
async function shownNow(looks: Look[], when: string): Promise<void> {
    for (const l of looks) {
        await test(`${when}: ${l.name} is shown`, async () => {
            const r = await l.ask();
            assert(r.status < 400 && r.text.includes(l.shows ?? word), `not shown: ${r.status} ${r.text.slice(0, 220)}`);
        });
    }
}
async function goneNow(looks: Look[], when: string): Promise<void> {
    for (const l of looks) {
        await test(`${when}: ${l.name} is gone`, async () => {
            const r = await l.ask();
            assert(r.status < 500 && !r.text.includes(l.shows ?? word), `still shown: ${r.status} ${r.text.slice(0, 220)}`);
            if (l.missing) { const m = await l.missing(); assert(m.status === r.status, `not the status of a missing one: ${r.status} / ${m.status} ${r.text.slice(0, 200)}`); }
        });
    }
}
const drafts = [draftLook('the draft behind a preview link', FILE, f.preview), draftLook('the draft of an app never published', DRAFT, f.draftPreview)];

await shownNow([...appPaths, drafts[0]], 'not hidden');
/** Whether the tool of the hidden app is off EXCHANGE for another account: what the setting changes at once. */
const toolGone = async () => (await w.get(`/v1/exchange/offerings/${f.toolOffer}`, bob.token)).status === 404;
/** The node reads the setting within five seconds. */
async function toolBecomes(gone: boolean): Promise<void> {
    const end = Date.now() + 15_000;
    while (await toolGone() !== gone) {
        assert(Date.now() < end, `the tool is ${gone ? 'still shown' : 'still gone'} 15 seconds after the setting changed`);
        await new Promise(r => setTimeout(r, 250));
    }
}
await test('the setting is off: a hidden app keeps the rules it had, its page and its layout are gone and its tool stays listed', async () => {
    await moderate(FILE, true);
    const layout = await w.get(`/v1/apps/${appRef(FILE)}/ui?catalogue=none`, bob.token);
    assert(!layout.text.includes(word), `the layout of a hidden app: ${layout.status} ${layout.text.slice(0, 200)}`);
    const page = await w.get(`/v1/apps/${appRef(FILE)}`, bob.token);
    assert(page.status === 404, `the app itself: ${page.status}`);
    const offer = await w.get(`/v1/exchange/offerings/${f.toolOffer}`, bob.token);
    assert(offer.status === 200, `its tool: ${offer.status} ${JSON.stringify(offer.body?.error)}`);
    const link = await w.send(`/v1/apps/${appRef(FILE)}/draft/preview-token`, alice.token, {});
    assert(link.status < 300, `its owner's preview link: ${link.status} ${JSON.stringify(link.body?.error)}`);
});
await test('the setting is turned on while the app is hidden', async () => { await hideClosed(w, true); await toolBecomes(true); });
await goneNow(appPaths, 'hidden');
await goneNow([drafts[0]], 'hidden');
await test('hidden: its record of how it was made goes with the app it describes', async () => {
    await moderate(`made-${S}.html`, true);
    for (const l of provenanceLooks) { const r = await l.ask(); assert(!r.text.includes(l.shows ?? word) || r.status === 404, `${l.name}: ${r.status} ${r.text.slice(0, 200)}`); }
    await moderate(`made-${S}.html`, false);
});
await test('hidden: its owner still reads the layout, and so does the operator', async () => {
    for (const token of [alice.token, operator.token]) {
        const r = await w.get(`/v1/apps/${appRef(FILE)}/ui?catalogue=none`, token);
        assert(r.status === 200 && r.text.includes(word), `the layout: ${r.status} ${r.text.slice(0, 200)}`);
    }
});
await test('hidden: its owner cannot fork it to a name that is not hidden, and hears why; bob gets the 404 of a missing app', async () => {
    const own = await forkOwn(alice.token);
    assert(own.status === 403 && /operator/i.test(own.body?.error?.message ?? ''), `the owner's fork: ${own.status} ${JSON.stringify(own.body?.error)}`);
    const gone = await w.get(`/v1/apps/${appRef(FORKED)}`, alice.token);
    assert(gone.status === 404, `no fork was made: ${gone.status}`);
    const his = await forkOwn(bob.token), none = await forkOwn(bob.token, NONE);
    assert(his.status === none.status && his.body?.error?.code === none.body?.error?.code, `bob's fork: ${his.status} ${his.body?.error?.code} / ${none.status} ${none.body?.error?.code}`);
});
await test('hidden: its owner cannot make a preview link or list its tool by hand', async () => {
    const link = await w.send(`/v1/apps/${appRef(FILE)}/draft/preview-token`, alice.token, {});
    assert(link.status === 409 && /operator/i.test(link.body?.error?.message ?? ''), `a preview link: ${link.status} ${JSON.stringify(link.body?.error)}`);
    const hand = await w.send('/v1/exchange/offerings', alice.token, { kind: 'app-tool', app_id: FILE, tool: 'lookup', title: `By hand ${word}`, usage_terms: { derivatives: true, resale: false, attribution: true } });
    assert(hand.status === 409 && /operator/i.test(hand.body?.error?.message ?? ''), `listed by hand: ${hand.status} ${JSON.stringify(hand.body?.error ?? hand.body?.data).slice(0, 300)}`);
});
await test('hidden: a new contract for its tool is refused as for an offering that does not exist, and dave\'s stays', async () => {
    const real = await w.send('/v1/exchange/entitlements', bob.token, { offering_id: f.toolOffer });
    const made = await w.send('/v1/exchange/entitlements', bob.token, { offering_id: other(f.toolOffer) });
    assert(real.status === made.status && real.body?.error?.message === made.body?.error?.message, `${real.status} ${JSON.stringify(real.body?.error)} / ${made.status} ${JSON.stringify(made.body?.error)}`);
    const detail = await w.get(`/v1/exchange/offerings/${f.toolOffer}`, dave.token);
    assert(detail.status === 200, `dave reads what he has a contract for: ${detail.status}`);
});
await test('the operator shows the app again', async () => { await moderate(FILE, false); });
await shownNow([...appPaths, drafts[0]], 'shown again');
await test('the setting is turned off again', async () => {
    await moderate(FILE, true); await hideClosed(w, false); await toolBecomes(false); await moderate(FILE, false);
});

await test('the setting is off: a closed account\'s listings stay as they were', async () => {
    await closeAccount(w, alice.name);
    for (const path of [`/v1/packages?search=${word}`, `/v1/exchange/offerings?q=${word}`, '/v1/templates', `/v1/apps/${appRef(FILE)}/webmcp`]) {
        const r = await w.get(path);
        assert(r.status === 200 && r.text.includes(word), `${path} went with the account: ${r.status} ${r.text.slice(0, 200)}`);
    }
    await openAccount(w, alice.name);
});

// ── Phase 2: every look, open and closed ────────────────────────────────────────────────────────
console.log('\nPhase 2 — the setting is on: the account closes and opens');
await hideClosed(w, true);
await proveClosing(w, [...appPaths, ...provenanceLooks, ...noteLooks, ...marketLooks, ...packageLooks]);

// ── Phase 3: new purchases while closed, and what stays ─────────────────────────────────────────
console.log('\nPhase 3 — closed: nothing new is sold, and what was bought keeps working');
await closeAccount(w, alice.name);
await goneNow(drafts, 'closed');

/** The same request for the real thing and for one that never was: refused, in the same words. */
async function refusedAsMissing(name: string, send: (id: string) => Promise<JsonResponse>, real: string, made: string, status = 404): Promise<void> {
    await test(`closed: ${name} is refused as for a thing that does not exist`, async () => {
        const [r, m] = [await send(real), await send(made)];
        const say = (x: JsonResponse) => JSON.stringify([x.status, x.body?.error?.code, x.body?.error?.message]).split(real).join(made);
        assert(r.status === status && say(r) === say(m), `${say(r)} / ${say(m)}`);
    });
}
await refusedAsMissing('a contract for a tool', id => w.send('/v1/exchange/entitlements', bob.token, { offering_id: id }), f.toolOffer, other(f.toolOffer));
await refusedAsMissing('a contract for an extension\'s action', id => w.send('/v1/exchange/entitlements', bob.token, { ext: id, action: 'free', contract_ref: `ref-${S}` }), EXT, `none${S}`);
await refusedAsMissing('work of an agent', id => w.send('/v1/exchange/work', bob.token, { offering_id: id, input: {}, note: 'x' }), f.work, other(f.work));
await refusedAsMissing('a paid contract', id => w.send(`/v1/exchange/offerings/${id}/buy`, bob.token, {}), f.toolOffer, other(f.toolOffer), 409);
await refusedAsMissing('a bid on her need', id => w.send(`/v1/exchange/needs/${id}/bids`, bob.token, { ext: EXT, action: 'free', note: 'x' }), f.need, other(f.need));
await refusedAsMissing('her bid on bob\'s need', id => w.send(`/v1/exchange/needs/${f.bobNeed}/bids/${id}/accept`, bob.token, {}), f.bid, other(f.bid));
await refusedAsMissing('an install', id => install(bob.token, id), f.pub, PUB_NONE);
await refusedAsMissing('an install of a members package', id => install(bob.token, id), f.members, MEM_NONE);
await refusedAsMissing('a package on sale', id => buyPackage(bob.token, id), f.sale, SALE_NONE);
await refusedAsMissing('a paced app', id => w.send('/v1/app-store/purchase', bob.token, { app_filename: id, app_owner: alice.name }), PAID, NONE);
await refusedAsMissing('a checkout of an app\'s tool', id => w.send('/v1/commerce/checkout-sessions', bob.token, { currency: 'EUR', items: [{ kind: 'app-tool', app: appRef(id), tool: 'lookup', input: {} }] }), FILE, NONE);
await refusedAsMissing('a checkout of an agent\'s offer', id => w.send('/v1/commerce/checkout-sessions', bob.token, { currency: 'EUR', items: [{ kind: 'offer', agent: id, offer_id: 'audit' }] }), w.aliceAgent.gaii, w.aliceAgent.gaii.replace(w.aliceAgent.name, `none${S}`));
await refusedAsMissing('a checkout of an extension\'s action', id => w.send('/v1/commerce/checkout-sessions', bob.token, { currency: 'EUR', items: [{ kind: 'ext-call', app: id, tool: 'priced', input: {} }] }), EXT, `none${S}`);
await refusedAsMissing('a plan of an extension', id => w.send('/v1/commerce/checkout-sessions', bob.token, { currency: 'EUR', items: [{ kind: 'subscription', app: id, tool: 'monthly', input: {} }] }), EXT, `none${S}`);
await refusedAsMissing('a call of an agent\'s offer', id => w.send(`/v1/agents/${encodeURIComponent(id)}/offers/audit/invoke`, bob.token, {}), w.aliceAgent.gaii, w.aliceAgent.gaii.replace(w.aliceAgent.name, `none${S}`));
await refusedAsMissing('a review of her listing', id => w.send(`/v1/templates/${id}/review`, bob.token, { rating: 1, comment: 'x' }), f.listing, other(f.listing));
await refusedAsMissing('the bids on her need', id => w.get(`/v1/exchange/needs/${id}/bids`, bob.token).then(r => ({ ...r, status: r.body?.data?.count ? 200 : 404 })), f.need, other(f.need));

const stays = (name: string, ask: () => Promise<JsonResponse>, shows = word) => test(`closed: ${name} stays`, async () => {
    const r = await ask();
    assert(r.status < 400 && r.text.includes(shows), `${r.status} ${r.text.slice(0, 240)}`);
});
await stays('the package dave bought', () => w.get(at(f.sale), dave.token));
await stays('the export of the package dave bought', () => w.get(`${at(f.sale)}/export`, dave.token), 'manifest.yaml');
await stays('the version dave installed', () => w.get(`${at(f.pub)}/versions/${encodeURIComponent(versionOf.get(f.pub)!)}`, dave.token));
await stays('dave\'s installed copy', () => w.get(`/v1/instances/${f.instance}`, dave.token), f.instance);
await stays('the package of the organism, for its member', () => w.get(at(f.orgPack), dave.token));
await stays('the paced app dave took', () => w.get(`/v1/apps/${appRef(PAID)}`, dave.token));
await stays('dave\'s contracts', () => w.get('/v1/exchange/entitlements', dave.token), appRef(FILE));
await stays('the offering dave has a contract for', () => w.get(`/v1/exchange/offerings/${f.toolOffer}`, dave.token));
await test('closed: a call dave pays for each time is refused as for any deactivated seller, and bob gets the answer of a missing tool', async () => {
    const call = (token: string, file: string) => w.send(`/v1/apps/${appRef(file)}/webmcp/tools/lookup`, token, { input: { place: 'Hanko' } });
    const r = await call(dave.token, FILE);
    assert(r.status === 403 && r.body?.error?.code === 'ACCOUNT_DISABLED', `dave's call: ${r.status} ${r.text.slice(0, 200)}`);
    const [his, none] = [await call(bob.token, FILE), await call(bob.token, NONE)];
    assert(his.status === none.status && his.body?.error?.code === none.body?.error?.code, `bob's call: ${his.status} ${his.text.slice(0, 160)} / ${none.status}`);
});
await test('closed: the operator still counts her listings', async () => {
    const r = await w.get('/v1/templates/pending', operator.token);
    assert(r.status === 200, `the gallery's queue: ${r.status}`);
});
await openAccount(w, alice.name);
alice.token = await ownerToken(BASE, alice.name);

// ── Phase 4: a decision against the app ─────────────────────────────────────────────────────────
console.log('\nPhase 4 — a decision against one app');
await proveDecided(w, 'app', appRef(FILE), appPaths);
await test('a decision against the agent takes its cards away, and turning it over brings them back', async () => {
    const card = () => w.get(`/v1/a2a/${alice.name}/${w.aliceAgent.name}/agent-card.json`);
    const id = (await w.post('/v1/flags', bob.token, { targetType: 'agent', targetId: w.aliceAgent.gaii, reason: 'inappropriate' })).id;
    await w.post(`/v1/flags/${id}`, operator.token, { status: 'actioned' }, 'PUT');
    const [r, dir] = [await card(), await w.get('/.well-known/agent-card.json')];
    assert(r.status === 404 && !dir.text.includes(w.aliceAgent.name), `the card ${r.status}, the directory ${dir.text.includes(w.aliceAgent.name)}`);
    await w.post(`/v1/flags/${id}`, operator.token, { status: 'dismissed' }, 'PUT');
    assert((await card()).status === 200, 'the card is back');
});
await proveDecided(w, 'app', appRef(`made-${S}.html`), provenanceLooks);
await proveDecided(w, 'ai_provenance', f.appRecord, provenanceLooks);
await proveDecided(w, 'memory', `${w.aliceAgent.gaii}::notes.tide.${S}`, noteLooks);

console.log('\nPhase 5 — the app\'s data map, and an update of a decided app');
await test('an app decided against keeps its owner\'s reads, takes an update, and its data map reads as before after', async () => {
    await w.post(`/v1/datamap/apps/${appRef(FILE)}`, alice.token, {
        spec: 'aimeat.datamap/2', what: `Tides ${word}.`, usedFor: 'Seeing the tides.', form: 'single', arrangement: 'One record per day.', machinery: [], leaves: [], elsewhere: [], held: [],
    }, 'PUT');
    // The stored record itself: public for an app anyone opens, and stored private for one that is closed.
    const map = async () => (await w.get(`/v1/memory/${encodeURIComponent(`apps.${bareName(FILE)}.datamap`)}`, alice.token)).body?.data?.visibility;
    const before = await map();
    const id = (await w.post('/v1/flags', dave.token,{ targetType: 'app', targetId: appRef(FILE), reason: 'inappropriate' })).id;
    await w.post(`/v1/flags/${id}`, operator.token, { status: 'actioned' }, 'PUT');
    const own = await w.get(`/v1/apps/${appRef(FILE)}/ui?catalogue=none`, alice.token);
    assert(own.status === 200 && own.text.includes(word), `the owner reads the layout: ${own.status}`);
    await publish(alice.token, FILE, 'second');
    await w.post(`/v1/flags/${id}`, operator.token, { status: 'dismissed' }, 'PUT');
    const after = await map();
    assert(before === 'public' && after === 'public', `the data map: ${before} before, ${after} after`);
    const layout = await w.get(`/v1/apps/${appRef(FILE)}/ui?catalogue=none`);
    assert(layout.text.includes(word), `the layout is back for a stranger: ${layout.status}`);
});

finish();
