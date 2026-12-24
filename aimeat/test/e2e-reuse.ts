/**
 * @file e2e-reuse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for content reuse (/v1/reuse, aimeat_reuse): one newsletter from a search to its source
 *   list. Alice and Dave publish material, Bob and his agent use it, Carol has nothing to do with it.
 *
 *   R1 A search answers items with their terms; `uses` and `free` leave out what does not fit; a private
 *      package of another account is never found.
 *   R2 Taking an item writes one receipt, twice the same use is one; the credits are the work's source
 *      list; a use the licence refuses, or nobody stated, is refused and nothing is written.
 *   R3 The maker sees the count and the purpose, the name only when the user allows it; another account
 *      and an agent without the word see nothing.
 *   R4 A collection of works: shared with a licence, found, taken with an address per file that opens;
 *      a file outside the reader's rights cannot be shared; a private collection stays private.
 *   R5 Something with a price: an agent is refused without the person's permission and over its limit,
 *      buys within it once, and the month is counted; only the person sets the permission.
 *   R6 A search with no result becomes an open request, and its account is told when it is answered.
 *   R7 A withdrawal and a changed licence reach the people who used the material, and show in `now`.
 *   R8 Every endpoint refuses an agent without its word, and only the person changes the permission.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=reuse

import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
async function call(path: string, opts: { token?: string; body?: unknown; method?: string } = {}): Promise<Answer> {
    const res = await fetch(BASE + path, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
        headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let body: Body = { _raw: text };
    try { body = JSON.parse(text) as Body; } catch { /* a non-JSON body stays raw */ }
    return { status: res.status, body, text };
}
const show = (r: { status: number; text: string }) => `${r.status} ${r.text.slice(0, 500)}`;
const codeOf = (r: Answer) => r.body?.error?.code ?? r.body?.error;
async function until<T>(what: string, read: () => Promise<T | undefined | false>): Promise<T> {
    for (let i = 0; i < 40; i++) { const v = await read(); if (v) return v; await new Promise(r => setTimeout(r, 250)); }
    throw new Error(`waited for: ${what}`);
}

const stamp = Date.now() % 10_000_000;
type Person = { name: string; token: string };
let alice: Person, bob: Person, carol: Person, dave: Person;
let agent: McpAgent, reader: McpAgent, s: McpSession, r: McpSession;
const WEATHER = `sademaara${stamp}`, PRICES = `cityprices${stamp}`, NC = `ncprices${stamp}`, NONE = `bareprices${stamp}`, HIDDEN = `hiddenprices${stamp}`, SOLD = `soldrain${stamp}`;
const WORD = `kortteli${stamp}`;
const LETTER = 'City newsletter 52/2026';

const publish = (who: Person, name: string, title: string, license: string | null, visibility = 'public', rows: Body[] = [{ city: 'Turku', value: 7 }]) => call('/v1/datapackages', {
    token: who.token, body: {
        name, title, description: `${title} ${WORD}`, changes: 'first', visibility, resources: [{ name: 'items', rows }],
        ...(license ? { provenance: { license } } : {}),
    },
});
const find = (token: string, q: string, extra = '') => call(`/v1/reuse/find?where=here&limit=50&q=${encodeURIComponent(q)}${extra}`, { token });
const ids = (a: Answer): string[] => (a.body.data?.items ?? []).map((i: Body) => i.id);
const take = (token: string, body: Body) => call('/v1/reuse/uses', { token, body });
const tool = (session: McpSession, input: Body) => callTool(session, 'aimeat_reuse', input);
const noticesOf = async (who: Person): Promise<Body[]> => (await call('/v1/notifications?limit=50', { token: who.token })).body.data?.notifications ?? [];

console.log('\n=== AIMEAT content reuse E2E ===\n');

await test('Setup: four people, Bob\'s agent with the words it needs and one with memory:read alone', async () => {
    [alice, bob, carol, dave] = await Promise.all(['a', 'b', 'c', 'd'].map(l => registerOwner(BASE, `reu${l}${stamp}`)));
    agent = await makeAgent(BASE, bob, ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'exchange:write']);
    reader = await makeAgent(BASE, bob, ['memory:read']);
    s = await openSession(BASE, agent.token);
    r = await openSession(BASE, reader.token);
    for (const [who, name, title, licence, vis] of [
        [alice, WEATHER, 'Rain by city', 'CC-BY-4.0', 'public'], [dave, PRICES, 'City prices', 'CC0-1.0', 'public'],
        [dave, NC, 'City prices for home use', 'CC-BY-NC-4.0', 'public'], [dave, NONE, 'City prices without a licence', null, 'public'],
        [alice, HIDDEN, 'City prices nobody sees', 'CC-BY-4.0', 'private'],
    ] as const) {
        const p = await publish(who, name, title, licence, vis);
        assert(p.status === 201, `publish ${name}: ${show(p)}`);
    }
});

console.log('\nR1 the search');

await test('R1 Bob\'s agent finds the public material with its terms, and never the private one', async () => {
    const a = await tool(s, { action: 'find', q: WORD, where: ['here'], limit: 50 });
    assert(!a.isError, `find: ${a.text.slice(0, 400)}`);
    const items = a.data.items as Body[];
    const weather = items.find(i => i.id === `pkg:${alice.name}/${WEATHER}`);
    assert(weather?.terms.licence === 'CC-BY-4.0' && weather.terms.uses.commercial === 'yes' && weather.price === null && weather.maker === alice.name, `weather: ${JSON.stringify(weather)}`);
    assert(items.some(i => i.id === `pkg:${dave.name}/${NONE}`), 'the one without a licence is listed when no use is asked');
    assert(!a.text.includes(HIDDEN), 'the private package was found');
    assert(a.data.asked.length === 1 && a.data.unreached.length === 0, `places: ${JSON.stringify([a.data.asked, a.data.unreached])}`);
});

await test('R1 `uses` keeps only what gives every use; a word that is no use, and a place that is none, are 400', async () => {
    const f = await find(bob.token, WORD, '&uses=publish,commercial');
    assert(f.status === 200, show(f));
    assert(ids(f).includes(`pkg:${alice.name}/${WEATHER}`) && ids(f).includes(`pkg:${dave.name}/${PRICES}`), `kept: ${ids(f).join()}`);
    assert(!ids(f).includes(`pkg:${dave.name}/${NC}`) && !ids(f).includes(`pkg:${dave.name}/${NONE}`), `left out: ${ids(f).join()}`);
    assert(codeOf(await find(bob.token, WORD, '&uses=steal')) === 'INVALID_INPUT', 'unknown use');
    assert(codeOf(await call(`/v1/reuse/find?where=moon&q=${WORD}`, { token: bob.token })) === 'INVALID_INPUT', 'unknown place');
    assert((await call(`/v1/reuse/find?where=here&q=${WORD}`)).status === 401, 'no account');
});

console.log('\nR2 taking into use');

await test('R2 the agent takes the weather and the prices for one newsletter, and the credits are its source list', async () => {
    const w = await tool(s, { action: 'take', id: `pkg:${alice.name}/${WEATHER}`, purpose: 'The weather column', work: LETTER, uses: ['publish', 'commercial'] });
    assert(!w.isError && w.data.first === true, `weather: ${w.text.slice(0, 500)}`);
    assert(w.data.read.tool === 'aimeat_datapackage_export' && /^sha256:/.test(w.data.receipt.material.version), `read: ${JSON.stringify(w.data.read)}`);
    const rows = await callTool(s, 'aimeat_datapackage_export', w.data.read.input);
    assert(!rows.isError && rows.text.includes('Turku'), `the read it names works: ${rows.text.slice(0, 300)}`);
    const p = await tool(s, { action: 'take', id: `pkg:${dave.name}/${PRICES}`, purpose: 'The price table', work: LETTER, uses: ['publish'], name_visible: true });
    assert(!p.isError, `prices: ${p.text.slice(0, 500)}`);
    const u = await tool(s, { action: 'uses', work: LETTER });
    assert(u.data.total === 2 && u.data.credits.length === 2 && u.data.credits.some((c: string) => c.includes('Rain by city') && c.includes('CC-BY-4.0')), `uses: ${u.text.slice(0, 600)}`);
    assert(u.data.uses.every((x: Body) => x.now === 'available' && x.by === agent.gaii), `state and author: ${u.text.slice(0, 600)}`);
});

await test('R2 the same use twice is one receipt, and ten at once are one', async () => {
    const body = { id: `pkg:${alice.name}/${WEATHER}`, purpose: 'Ten at once', work: 'Race', uses: [] };
    const all = await Promise.all(Array.from({ length: 10 }, () => take(bob.token, body)));
    assert(all.every(x => x.status === 200 || x.status === 201), `answers: ${all.map(show).join(' | ').slice(0, 600)}`);
    assert(all.filter(x => x.status === 201).length === 1, `first ones: ${all.map(x => x.status).join()}`);
    const u = await call('/v1/reuse/uses?work=race', { token: bob.token });
    assert(u.body.data.total === 1, `receipts: ${show(u)}`);
    const mine = await call(`/v1/reuse/users?material=${encodeURIComponent(`pkg:${alice.name}/${WEATHER}`)}`, { token: alice.token });
    assert(mine.body.data.materials[0].uses.filter((x: Body) => x.purpose === 'Ten at once').length === 1, `counted once: ${show(mine)}`);
});

await test('R2 a use the licence refuses, one nobody stated, a missing purpose and an unseen package write nothing', async () => {
    const before = (await call('/v1/reuse/uses', { token: bob.token })).body.data.total;
    const nc = await take(bob.token, { id: `pkg:${dave.name}/${NC}`, purpose: 'x', uses: ['commercial'] });
    assert(nc.status === 403 && codeOf(nc) === 'LICENCE_FORBIDS', show(nc));
    const none = await take(bob.token, { id: `pkg:${dave.name}/${NONE}`, purpose: 'x', uses: ['publish'] });
    assert(none.status === 403 && codeOf(none) === 'TERMS_UNSTATED', show(none));
    const quiet = await tool(s, { action: 'take', id: `pkg:${dave.name}/${PRICES}` });
    assert(quiet.isError && quiet.text.includes('purpose'), quiet.text.slice(0, 300));
    const hidden = await take(bob.token, { id: `pkg:${alice.name}/${HIDDEN}`, purpose: 'x' });
    assert(hidden.status === 404, show(hidden));
    assert((await call('/v1/reuse/uses', { token: bob.token })).body.data.total === before, 'a refusal left a receipt');
});

await test('R2 an agent with memory:read alone finds and reads the receipts, and may not take', async () => {
    assert(!(await tool(r, { action: 'find', q: WORD, where: ['here'] })).isError, 'find needs no word');
    assert((await tool(r, { action: 'uses' })).data.total >= 2, 'uses');
    const t = await tool(r, { action: 'take', id: `pkg:${dave.name}/${PRICES}`, purpose: 'x' });
    assert(t.isError && t.text.includes('memory:write'), t.text.slice(0, 300));
    const rest = await take(reader.token, { id: `pkg:${dave.name}/${PRICES}`, purpose: 'x' });
    assert(rest.status === 403, show(rest));
    assert((await call('/v1/reuse/users', { token: reader.token })).status === 403, 'users needs storage:read');
});

console.log('\nR3 what the maker sees');

await test('R3 Alice sees the purpose without a name, Dave the name Bob allowed, Carol nothing', async () => {
    const a = await call('/v1/reuse/users', { token: alice.token });
    const w = a.body.data.materials.find((m: Body) => m.material === `pkg:${alice.name}/${WEATHER}`);
    assert(w?.total === 2 && w.accounts === 1 && w.uses.some((x: Body) => x.purpose === 'The weather column' && x.who === null), `alice: ${show(a)}`);
    assert(!a.text.includes(bob.name), `Bob's name reached Alice: ${show(a)}`);
    const d = await call('/v1/reuse/users', { token: dave.token });
    assert(d.body.data.materials[0].uses[0].who?.startsWith(`${bob.name}@`), `dave: ${show(d)}`);
    const c = await call(`/v1/reuse/users?material=${encodeURIComponent(`pkg:${alice.name}/${WEATHER}`)}`, { token: carol.token });
    assert(c.status === 200 && c.body.data.materials.length === 0, `carol: ${show(c)}`);
    assert((await call('/v1/reuse/uses', { token: carol.token })).body.data.total === 0, 'Carol sees no receipts');
});

console.log('\nR4 works');

const ALBUM = `album-${stamp}`;
await test('R4 a collection needs a licence, is found by its uses, and its files open', async () => {
    const noLicence = await call('/v1/reuse/share', { token: alice.token, body: { name: ALBUM, visibility: 'public', works: [{ title: 'Poem', text: 'Rain on the roof.' }] } });
    assert(noLicence.status === 400 && codeOf(noLicence) === 'LICENCE_REQUIRED', show(noLicence));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const up = await call('/v1/storage', { token: alice.token, body: { key: `roof-${stamp}.png`, visibility: 'private', data: png.toString('base64'), mime_type: 'image/png' } });
    assert(up.status === 201, `upload: ${show(up)}`);
    const made = await call('/v1/reuse/share', { token: alice.token, body: {
        name: ALBUM, title: `Roofs ${WORD}`, license: 'CC-BY-4.0', visibility: 'public',
        works: [{ title: 'Poem', text: 'Rain on the roof.' }, { title: 'Roof', file: `roof-${stamp}.png`, credit: 'Alice A.' }],
    } });
    assert(made.status === 201 && made.body.data.works === 2, show(made));
    const f = await find(bob.token, WORD, '&uses=modify,publish');
    const item = f.body.data.items.find((i: Body) => i.id === `pkg:${alice.name}/${ALBUM}`);
    assert(item?.kind === 'content', `found: ${show(f)}`);
    const t = await take(bob.token, { id: item.id, purpose: 'The cover picture', work: LETTER, uses: ['modify', 'publish'] });
    assert(t.status === 201 && t.body.data.read.works.length === 2, show(t));
    const pic = t.body.data.read.works.find((w: Body) => w.title === 'Roof');
    const got = await fetch(BASE + new URL(pic.url).pathname, { headers: { Authorization: `Bearer ${bob.token}` } });
    assert(got.status === 200 && Buffer.from(await got.arrayBuffer()).equals(png), `the file: ${got.status}`);
});

await test('R4 works are added and removed, a stranger\'s file is not shared, a private collection stays private', async () => {
    const more = await call('/v1/reuse/share', { token: alice.token, body: { name: ALBUM, works: [{ title: 'Second poem', text: 'Sun.' }], remove: ['Poem'] } });
    assert(more.status === 201 && more.body.data.works === 2 && more.body.data.terms.licence === 'CC-BY-4.0', show(more));
    const theirs = await call('/v1/reuse/share', { token: carol.token, body: { name: `steal-${stamp}`, license: 'CC0-1.0', works: [{ title: 'Roof', file: `roof-${stamp}.png` }] } });
    assert(theirs.status === 404 && codeOf(theirs) === 'FILE_NOT_FOUND', show(theirs));
    const taken = await call('/v1/reuse/share', { token: alice.token, body: { name: WEATHER, license: 'CC0-1.0', works: [{ title: 'x', text: 'y' }] } });
    assert(taken.status === 409 && codeOf(taken) === 'NAME_TAKEN', show(taken));
    const secret = await call('/v1/reuse/share', { token: alice.token, body: { name: `secret-${stamp}`, title: `Secret ${WORD}`, license: 'CC-BY-4.0', visibility: 'private', works: [{ title: 'Diary', text: 'Mine.' }] } });
    assert(secret.status === 201, show(secret));
    const own = await take(alice.token, { id: `pkg:${alice.name}/secret-${stamp}`, purpose: 'my own' });
    const url = own.body.data.read.works[0].url as string;
    assert((await fetch(BASE + new URL(url).pathname, { headers: { Authorization: `Bearer ${bob.token}` } })).status >= 403, 'Bob opened a private work');
    assert(!ids(await find(bob.token, WORD)).includes(`pkg:${alice.name}/secret-${stamp}`), 'found by Bob');
});

console.log('\nR5 something with a price');

const EUR = 1_000_000;
await test('R5 without the person\'s permission the agent buys nothing; it may ask, and only the person sets it', async () => {
    assert((await publish(alice, SOLD, `Sold rain ${WORD}`, null, 'private')).status === 201, 'publish sold');
    const sale = await call(`/v1/datapackages/${alice.name}/${SOLD}/exchange`, { token: alice.token, method: 'PUT', body: {
        model: 'per_read', prices_money: [{ amount: 2 * EUR, currency: 'EUR' }], title: `Sold rain ${WORD}`,
        usage_terms: { derivatives: true, resale: false, attribution: true, publish: true, commercial: true },
    } });
    assert(sale.status === 200, `sale: ${show(sale)}`);
    const f = await find(bob.token, WORD, '&uses=publish,commercial');
    const item = f.body.data.items.find((i: Body) => i.price);
    assert(item?.price.amount === 2 * EUR && item.price.currency === 'EUR', `priced item: ${show(f)}`);
    assert(!(await find(bob.token, WORD, '&free=1')).body.data.items.some((i: Body) => i.price), 'free=1 answered a priced item');
    const no = await tool(s, { action: 'take', id: item.id, purpose: 'Rain', work: LETTER, uses: ['publish'] });
    assert(no.isError && no.text.includes('PERMISSION_NEEDED'), no.text.slice(0, 400));
    const ask = await tool(s, { action: 'rule', uses: ['publish'], max_month: 3 * EUR, why: 'The newsletter needs rain data.' });
    assert(!ask.isError && ask.data.rule === null && ask.data.asked.why.includes('newsletter'), ask.text.slice(0, 400));
    const own = await call('/v1/reuse/rule', { token: agent.token, method: 'PUT', body: { uses: [], max_month: 100 * EUR } });
    assert(own.status === 403, `the agent set its own permission: ${show(own)}`);
    assert((await tool(s, { action: 'take', id: item.id, purpose: 'Rain', work: LETTER, uses: ['publish'] })).isError, 'asking allowed the purchase');
    await until('the person is told', async () => (await noticesOf(bob)).find(n => n.type === 'reuse_rule_asked'));
});

await test('R5 within the permission it buys once, the month is counted, and past the limit it is refused', async () => {
    const set = await call('/v1/reuse/rule', { token: bob.token, method: 'PUT', body: { uses: ['publish'], max_month: 3 * EUR } });
    assert(set.status === 200 && set.body.data.rule.left_this_month === 3 * EUR && set.body.data.asked === null, show(set));
    const id = (await find(bob.token, WORD)).body.data.items.find((i: Body) => i.price).id as string;
    const t = await tool(s, { action: 'take', id, purpose: 'Rain', work: LETTER, uses: ['publish'] });
    assert(!t.isError && t.data.receipt.paid.price.amount === 2 * EUR, t.text.slice(0, 600));
    const read = await callTool(s, t.data.read.tool, t.data.read.input);
    assert(!read.isError && read.text.includes('Turku'), `the bought data: ${read.text.slice(0, 300)}`);
    const twice = await tool(s, { action: 'take', id, purpose: 'Rain in another place', work: 'Another letter', uses: ['publish'] });
    // The read above used the one charge that was bought, so this needs a second one, and 2 + 2 is over 3.
    assert(twice.isError && twice.text.includes('PERMISSION_NEEDED'), `bought past the limit: ${twice.text.slice(0, 400)}`);
    const rule = await call('/v1/reuse/rule', { token: bob.token });
    assert(rule.body.data.rule.spent_this_month === 2 * EUR, `spent: ${show(rule)}`);
    const u = await call('/v1/reuse/users', { token: alice.token });
    assert(u.body.data.materials.some((m: Body) => m.uses.some((x: Body) => x.paid && x.who?.startsWith(`${bob.name}@`))), `the buyer's name shows: ${show(u)}`);
    const carolAsPerson = await take(carol.token, { id, purpose: 'Rain' });
    assert(carolAsPerson.status === 409 && codeOf(carolAsPerson) === 'PRICE_NOT_STATED', `a person states the price: ${show(carolAsPerson)}`);
    const other = `soldmore${stamp}`;
    assert((await publish(alice, other, 'More', null, 'private')).status === 201, 'publish more');
    assert((await call(`/v1/datapackages/${alice.name}/${other}/exchange`, { token: alice.token, method: 'PUT', body: { model: 'per_read', prices_money: [{ amount: 2 * EUR, currency: 'EUR' }], usage_terms: { publish: true } } })).status === 200, 'sell more');
    const over = await tool(s, { action: 'take', id: `pkg:${alice.name}/${other}`, purpose: 'Rain', uses: ['publish'] });
    assert(over.isError && over.text.includes('PERMISSION_NEEDED'), `over the limit: ${over.text.slice(0, 400)}`);
    assert((await call('/v1/reuse/rule', { token: bob.token })).body.data.rule.spent_this_month === 2 * EUR, 'a refusal was counted');
    const off = await call('/v1/reuse/rule', { token: bob.token, method: 'DELETE' });
    assert(off.status === 200 && off.body.data.rule === null, show(off));
});

console.log('\nR6 a request for what is missing');

await test('R6 a request is public, and Bob is told once when Dave publishes what he asked for', async () => {
    const w = await tool(s, { action: 'want', q: `lumensyvyys${stamp} hiihtokeskukset`, purpose: 'The ski page', uses: ['publish'] });
    assert(!w.isError && w.data.need.appId === null, w.text.slice(0, 400));
    const pub = await call('/v1/exchange/needs');
    assert(pub.text.includes(`lumensyvyys${stamp}`), 'the public list');
    assert((await publish(dave, `snow${stamp}`, `lumensyvyys${stamp} hiihtokeskukset`, 'CC-BY-4.0')).status === 201, 'publish snow');
    const told = await until('Bob is told', async () => (await noticesOf(bob)).find(n => n.type === 'reuse_found'));
    assert(JSON.stringify(told).includes(dave.name), `who published: ${JSON.stringify(told)}`);
    assert((await publish(dave, `snow${stamp}`, `lumensyvyys${stamp} hiihtokeskukset`, 'CC-BY-4.0', 'public', [{ city: 'Levi', value: 9 }])).status === 201, 'second version');
    await new Promise(res => setTimeout(res, 1500));
    assert((await noticesOf(bob)).filter(n => n.type === 'reuse_found').length === 1, 'told twice');
});

console.log('\nR7 what changes afterwards');

await test('R7 a changed licence and a withdrawal are told to Bob, and his receipt says so', async () => {
    const p = await publish(alice, WEATHER, 'Rain by city', 'CC-BY-NC-4.0', 'public', [{ city: 'Turku', value: 8 }]);
    assert(p.status === 201, show(p));
    await until('licence notice', async () => (await noticesOf(bob)).find(n => n.type === 'reuse_licence_changed'));
    const nowOf = async (material: string) => ((await call('/v1/reuse/uses?limit=100', { token: bob.token })).body.data.uses as Body[]).find(x => x.material.id === material)?.now;
    assert(await nowOf(`pkg:${alice.name}/${WEATHER}`) === 'licence_changed', 'the receipt says it');
    const gone = await callTool(await openSession(BASE, (await makeAgent(BASE, dave, ['storage:write', 'storage:read'])).token), 'aimeat_datapackage_withdraw', { ref: `pkg:${dave.name}/${PRICES}` });
    assert(!gone.isError, gone.text.slice(0, 300));
    await until('withdrawal notice', async () => (await noticesOf(bob)).find(n => n.type === 'reuse_withdrawn'));
    assert(await nowOf(`pkg:${dave.name}/${PRICES}`) === 'gone', 'the receipt says it is gone');
    assert(!(await noticesOf(carol)).some(n => String(n.type).startsWith('reuse_')), 'Carol was told');
});

console.log('\nR8 who is refused');

await test('R8 each endpoint refuses an agent without its word, and the permission is the person\'s alone; nothing changes', async () => {
    const files = await makeAgent(BASE, carol, ['storage:read']);
    const words = await makeAgent(BASE, carol, ['memory:read', 'memory:write']);
    const as = (token: string, body?: Body) => ({ headers: { Authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const set = await json('/v1/reuse/rule', { method: 'PUT', ...as(carol.token, { uses: ['publish'], max_month: EUR }) });
    assert(set.status === 200, `Carol's permission: ${set.status}`);
    const taken = await json('/v1/reuse/uses', { method: 'POST', ...as(files.token, { id: `pkg:${alice.name}/${ALBUM}`, purpose: 'x' }) });
    expectRefusal(taken, 403);
    const wanted = await json('/v1/reuse/wants', { method: 'POST', ...as(words.token, { q: `refused${stamp}` }) });
    expectRefusal(wanted, 403);
    const shared = await json('/v1/reuse/share', { method: 'POST', ...as(words.token, { name: `refused-${stamp}`, license: 'CC0-1.0', works: [{ title: 'x', text: 'y' }] }) });
    expectRefusal(shared, 403);
    const read = await json('/v1/reuse/rule', { method: 'GET', ...as(files.token) });
    expectRefusal(read, 403);
    const asked = await json('/v1/reuse/rule/ask', { method: 'POST', ...as(files.token, { uses: ['publish'], max_month: EUR, why: 'x' }) });
    expectRefusal(asked, 403);
    const cleared = await json('/v1/reuse/rule', { method: 'DELETE', ...as(words.token) });
    expectRefusal(cleared, 403);
    const rule = await call('/v1/reuse/rule', { token: carol.token });
    assert(rule.body.data.rule.max.amount === EUR && rule.body.data.asked === null, `the permission is as it was: ${show(rule)}`);
    assert((await call('/v1/reuse/uses', { token: carol.token })).body.data.total === 0, 'a refusal left a receipt');
    assert(!(await call('/v1/exchange/needs')).text.includes(`refused${stamp}`), 'a refusal left a request');
    assert((await call(`/v1/datapackages/${carol.name}/refused-${stamp}`, { token: carol.token })).status === 404, 'a refusal left a collection');
});

finish();
