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
 *   R9 The defects the change prover found: a price set after the listing asks the permission; one charge
 *      bought by two agents at once counts once; an ended contract is bought again with a budget; a name that
 *      holds something the agent may not read is not replaced; shares at the same moment keep all works and files.
 *   R10 Material goes into a project: a package becomes a document of the workspace with its source and
 *      licence, over REST and MCP; a table at an address on the web becomes a data product, whole; a page, a
 *      workspace of somebody else and a package its members may not read are refused and leave nothing.
 *   R11 A table is looked at before it is taken, over REST, MCP and the CLI, and the look leaves no
 *      receipt; a receipt of something unused is removed and the maker's count goes down, a paid one and
 *      another account's stay; a part of a table past the row limit becomes a data product, packed or not.
 *   R12 A newer version: the daily round tells it once, a fetch keeps the receipt and the maker's count, a
 *      project that may fetch by itself does, and a changed licence waits until the caller accepts it.
 * @version-history
 *   v1.4.2 — 2026-12-28 — The node's operator is an account of its own, and a stranger at a private
 *     organism gets the answer of a missing one.
 *   v1.4.1 — 2026-12-25 — R10 and R12: the answer has the document's address.
 *   v1.4.0 — 2026-12-24 — R12.
 *   v1.3.0 — 2026-12-24 — R11.
 *   v1.2.0 — 2026-12-24 — R10.
 *   v1.1.0 — 2026-12-24 — R9.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=reuse

import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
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
let operator: Person, alice: Person, bob: Person, carol: Person, dave: Person;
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
    // The first account of an empty node is its operator, who may know of every organism. It registers alone
    // and first, so none of the four is the operator, whichever of them is written first.
    operator = await registerOwner(BASE, `reuop${stamp}`);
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
    assert(codeOf(await call(`/v1/reuse/find?where=here&country=finland&q=${WORD}`, { token: bob.token })) === 'INVALID_INPUT', 'a country is two letters');
    assert((await find(bob.token, WORD, '&country=fi')).status === 200, 'a country is accepted');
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
    assert(all.map(x => x.status).sort().join() === `${Array(9).fill(200).join()},201`, `one is the first and nine are repeats: ${all.map(show).join(' | ').slice(0, 600)}`);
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
    const imported = await json('/v1/reuse/imports', { method: 'POST', ...as(files.token, { id: `pkg:${alice.name}/${ALBUM}`, organism_id: 'x', ws: 'x', purpose: 'x' }) });
    expectRefusal(imported, 403);
    const looked = await json('/v1/reuse/material?id=x', { method: 'GET', ...as(words.token) });
    expectRefusal(looked, 403);
    const untaken = await json('/v1/reuse/uses/use-x', { method: 'DELETE', ...as(files.token) });
    expectRefusal(untaken, 403);
    const updated = await json('/v1/reuse/uses/use-x/update', { method: 'POST', ...as(files.token, {}) });
    expectRefusal(updated, 403);
    const automatic = await json('/v1/reuse/uses/use-x', { method: 'PATCH', ...as(files.token, { auto: true }) });
    expectRefusal(automatic, 403);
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
    const watches = await json('/v1/reuse/watches', { method: 'GET', ...as(files.token) });
    expectRefusal(watches, 403);
    const watched = await json('/v1/reuse/watches', { method: 'POST', ...as(files.token, { q: `refused${stamp}` }) });
    expectRefusal(watched, 403);
    const unwatched = await json('/v1/reuse/watches/w-x', { method: 'DELETE', ...as(files.token) });
    expectRefusal(unwatched, 403);
    assert(!(await call('/v1/reuse/watches', { token: carol.token })).text.includes(`refused${stamp}`), 'a refusal left a saved search');
    const rule = await call('/v1/reuse/rule', { token: carol.token });
    assert(rule.body.data.rule.max.amount === EUR && rule.body.data.asked === null, `the permission is as it was: ${show(rule)}`);
    assert((await call('/v1/reuse/uses', { token: carol.token })).body.data.total === 0, 'a refusal left a receipt');
    assert(!(await call('/v1/exchange/needs')).text.includes(`refused${stamp}`), 'a refusal left a request');
    assert((await call(`/v1/datapackages/${carol.name}/refused-${stamp}`, { token: carol.token })).status === 404, 'a refusal left a collection');
});

console.log('\nR9 money and collections, when things happen at once');
const EVERY = ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'exchange:write', 'exchange:read', 'ext:invoke'];
const contractsOf = async (who: Person, part: string): Promise<Body[]> =>
    ((await call('/v1/exchange/entitlements', { token: who.token })).body.data?.entitlements ?? []).filter((e: Body) => JSON.stringify([e.ext, e.surface]).includes(part));
const spentBy = async (who: Person): Promise<number> => (await call('/v1/reuse/rule', { token: who.token })).body.data.rule?.spent_this_month ?? 0;
const permit = async (who: Person, max: number) => {
    const set = await call('/v1/reuse/rule', { token: who.token, method: 'PUT', body: { uses: [], max_month: max } });
    assert(set.status === 200, `permission: ${show(set)}`);
};
const sell = async (name: string) => {
    assert((await publish(alice, name, name, null, 'private')).status === 201, `publish ${name}`);
    const sale = await call(`/v1/datapackages/${alice.name}/${name}/exchange`, { token: alice.token, method: 'PUT', body: { model: 'per_read', prices_money: [{ amount: 2 * EUR, currency: 'EUR' }], usage_terms: { publish: true } } });
    assert(sale.status === 200, `sell ${name}: ${show(sale)}`);
};
const share = (token: string, body: Body) => call('/v1/reuse/share', { token, body });
/** The titles of a collection, each opened at its address, as the person reads it. */
const opened = async (who: Person, name: string): Promise<string> => {
    const t = await take(who.token, { id: `pkg:${who.name}/${name}`, purpose: 'look' });
    assert(t.status < 300, `take ${name}: ${show(t)}`);
    const works = t.body.data.read.works as Body[];
    for (const w of works) {
        const file = await call(new URL(w.url).pathname, { token: who.token });
        assert(file.status === 200, `the file of "${w.title}" in ${name} answers ${file.status}`);
    }
    return works.map(w => w.title).sort().join();
};

await test('R9 a price set after a free listing asks the permission, and the contract has the cap that was counted', async () => {
    const ext = `rain${stamp}`;
    const source = (terms: Body, version: string) => ({
        manifest: JSON.stringify({ metadata: { name: ext, version, description: 'rain', author: 'e2e' }, actions: [{ id: 'rows', method: 'POST', path: '/rows', script: 'echo', input: { type: 'object', properties: { q: { type: 'string' } } }, output: { type: 'object', properties: { echo: {} } }, ...terms }], config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 } }),
        scripts: { echo: 'export default async function(ctx, input){ return { echo: input }; }' },
    });
    assert((await call('/v1/extensions', { token: alice.token, body: source({ tollMorsels: 1 }, '1.0.0') })).status === 201, 'install');
    assert((await call(`/v1/extensions/${ext}/activate`, { token: alice.token, method: 'POST' })).status === 200, 'activate');
    const listed = await call('/v1/exchange/offerings', { token: alice.token, body: { ext, action: 'rows', usage_terms: { derivatives: true }, delivers_data: true } });
    assert(listed.status === 201, `list: ${show(listed)}`);
    const id = `offer:${listed.body.data.offering.offeringId}`;
    const up = await call(`/v1/extensions/${ext}`, { token: alice.token, method: 'PUT', body: source({ commercial: { payMoney: { amount: 5 * EUR, currency: 'EUR' } } }, '1.1.0') });
    assert(up.status === 200, `reprice: ${show(up)}`);
    const buyer = await makeAgent(BASE, dave, EVERY);
    const no = await take(buyer.token, { id, purpose: 'Rain' });
    assert(no.status === 403 && codeOf(no) === 'PERMISSION_NEEDED', `no permission: ${show(no)}`);
    assert((await contractsOf(dave, ext)).length === 0, 'a refusal signed a contract');
    await permit(dave, 7 * EUR);
    const yes = await take(buyer.token, { id, purpose: 'Rain' });
    assert(yes.status === 201 && yes.body.data.receipt.paid.price.amount === 5 * EUR, `within it: ${show(yes)}`);
    const [made] = await contractsOf(dave, ext);
    assert(made?.budget.cap_units === 5 * EUR && await spentBy(dave) === 5 * EUR, `the contract: ${JSON.stringify(made?.budget)}`);
});

await test('R9 one thing bought by two agents at the same moment costs the month one price', async () => {
    const two = await Promise.all([1, 2].map(() => makeAgent(BASE, dave, EVERY)));
    for (let i = 0; i < 4; i++) {
        const name = `race-sold-${i}-${stamp}`;
        await sell(name);
        await call('/v1/reuse/rule', { token: dave.token, method: 'DELETE' });
        await permit(dave, 100 * EUR);
        const all = await Promise.all(two.map((a, k) => take(a.token, { id: `pkg:${alice.name}/${name}`, purpose: `Rain ${k}` })));
        assert(all.every(a => a.status === 201), all.map(show).join(' | '));
        const [made] = await contractsOf(dave, name);
        assert(await spentBy(dave) === 2 * EUR && made?.budget.cap_units === 2 * EUR, `round ${i}: the month ${await spentBy(dave)}, the contract ${JSON.stringify(made?.budget)}`);
        assert(all.filter(a => a.body.data.receipt.paid).length === 1, `round ${i}: receipts that say paid`);
    }
});

await test('R9 a contract that was used and ended is bought again, and the new one can be read', async () => {
    const name = `again-${stamp}`;
    await sell(name);
    const buyer = await makeAgent(BASE, dave, EVERY);
    const session = await openSession(BASE, buyer.token);
    const readIt = async (t: Answer) => callTool(session, t.body.data.read.tool, t.body.data.read.input);
    const first = await take(buyer.token, { id: `pkg:${alice.name}/${name}`, purpose: 'Rain' });
    assert(first.status === 201 && !(await readIt(first)).isError, `first: ${show(first)}`);
    const [made] = await contractsOf(dave, name);
    const end = await call('/v1/exchange/entitlements/off', { token: dave.token, body: { ext: made!.ext, action: made!.action, mode: 'revoke' } });
    assert(end.status === 200, `end: ${show(end)}`);
    const before = await spentBy(dave);
    const second = await take(buyer.token, { id: `pkg:${alice.name}/${name}`, purpose: 'Rain again' });
    assert(second.status === 201 && second.body.data.receipt.paid, `second: ${show(second)}`);
    const read = await readIt(second);
    assert(!read.isError && read.text.includes('Turku'), `the second one is readable: ${read.text.slice(0, 300)}`);
    assert(await spentBy(dave) === before + 2 * EUR, 'the month counts the second price');
});

await test('R9 an agent that may not read a collection or a data package does not replace it', async () => {
    const blind = await makeAgent(BASE, bob, ['memory:write', 'storage:write']);
    const album = `diary-${stamp}`, tables = `tables-${stamp}`;
    assert((await share(bob.token, { name: album, license: 'CC-BY-4.0', visibility: 'private', works: [{ title: 'One', text: '1' }, { title: 'Two', text: '2' }] })).status === 201, 'album');
    for (const v of [1, 2, 3]) assert((await publish(bob, tables, 'T', null, 'private', [{ v }])).status === 201, 'tables');
    for (const name of [album, tables]) {
        const no = await share(blind.token, { name, license: 'CC0-1.0', visibility: 'private', works: [{ title: 'Three', text: '3' }] });
        assert(no.status === 409 && codeOf(no) === 'NAME_TAKEN', `${name}: ${show(no)}`);
    }
    assert(await opened(bob, album) === 'One,Two', 'the works stay');
    const versions = await call(`/v1/datapackages/${bob.name}/${tables}/versions`, { token: bob.token });
    assert(versions.body.data.versions.length === 3, `the versions stay: ${show(versions)}`);
    const free = await share(blind.token, { name: `own-${stamp}`, license: 'CC0-1.0', visibility: 'private', works: [{ title: 'Three', text: '3' }] });
    assert(free.status === 201, `a free name: ${show(free)}`);
});

await test('R9 a withdrawn or deleted collection comes back under its name; withdrawn tables are not replaced', async () => {
    const album = `back-${stamp}`, gone = `gone-${stamp}`, tables = `oldtables-${stamp}`;
    for (const name of [album, gone]) assert((await share(bob.token, { name, license: 'CC-BY-4.0', visibility: 'private', works: [{ title: 'Old', text: 'o' }] })).status === 201, name);
    assert((await publish(bob, tables, 'T', null, 'private')).status === 201, 'tables');
    for (const [name, query] of [[album, ''], [gone, '?purge=true'], [tables, '']] as const) {
        const w = await call(`/v1/datapackages/${bob.name}/${name}${query}`, { token: bob.token, method: 'DELETE' });
        assert(w.status === 200, `withdraw ${name}: ${show(w)}`);
    }
    for (const name of [album, gone]) {
        const back = await share(bob.token, { name, license: 'CC-BY-4.0', visibility: 'private', works: [{ title: 'New', text: 'n' }] });
        assert(back.status === 201, `${name} comes back: ${show(back)}`);
        assert(await opened(bob, name) === 'New', `${name} has the new work`);
    }
    const no = await share(bob.token, { name: tables, license: 'CC0-1.0', works: [{ title: 'x', text: 'y' }] });
    assert(no.status === 409 && codeOf(no) === 'NAME_TAKEN', `tables: ${show(no)}`);
});

await test('R9 shares sent at the same moment keep every work, and every file opens', async () => {
    for (let i = 0; i < 4; i++) {
        const same = `same-${i}-${stamp}`, many = `many-${i}-${stamp}`;
        assert((await share(bob.token, { name: same, license: 'CC-BY-4.0', visibility: 'private', works: [{ title: 'Base', text: `b${i}` }] })).status === 201, 'base');
        const twice = await Promise.all([1, 2, 3, 4].map(() => share(bob.token, { name: same, works: [{ title: 'Added', text: `new ${i} ${stamp}` }] })));
        assert(twice.every(a => a.status < 300), `round ${i}, the same share: ${twice.map(show).join(' | ')}`);
        assert(await opened(bob, same) === 'Added,Base', `round ${i}: the works of the same share`);
        // Nobody has made this one yet, so four first versions meet.
        const each = await Promise.all(['A', 'B', 'C', 'D'].map(title => share(bob.token, { name: many, license: 'CC-BY-4.0', visibility: 'private', works: [{ title, text: `${title}${i}` }] })));
        assert(each.every(a => a.status < 300), `round ${i}, four works: ${each.map(show).join(' | ')}`);
        assert(await opened(bob, many) === 'A,B,C,D', `round ${i}: a work of a first share is gone`);
        assert((await share(bob.token, { name: many, works: [{ title: 'Later', text: 'l' }] })).status < 300, 'a later share');
    }
});

console.log('\nR10 into a project');

let org = '', ws = '';
let project: McpSession;
const mcpOf = async (who: Person) => openSession(BASE, (await makeAgent(BASE, who, ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'organism:read', 'organism:write'])).token);
/** The material documents of the workspace, by id. */
const materialsIn = async (): Promise<string> => {
    const index = await callTool(project, 'aimeat_workspace_read', { organism_id: org, ws, space: 'Materials' });
    assert(!index.isError, `the workspace's index: ${index.text.slice(0, 400)}`);
    return [...new Set([...index.text.matchAll(/"id":\s*"([^"]+)"/g)].map(m => m[1]!))].filter(id => id !== org).sort().join();
};

await test('R10 a package found by the search becomes a document of the workspace, with its source, over REST and MCP', async () => {
    const o = await call('/v1/organisms', { token: bob.token, body: { name: `Letter ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' } });
    assert(o.status === 201, `organism: ${show(o)}`);
    org = o.body.data.organism.id;
    const session = project = await mcpOf(bob);
    const made = await callTool(session, 'aimeat_workspace_create', { organism_id: org, name: 'Letter', manifest: { objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'document' }] } });
    assert(!made.isError, `workspace: ${made.text.slice(0, 400)}`);
    ws = made.data.ws ?? made.data.workspace?.id ?? made.data.id;
    const weather = `pkg:${alice.name}/${WEATHER}`;
    const rest = await call('/v1/reuse/imports', { token: bob.token, body: { id: weather, organism_id: org, ws, purpose: 'The weather column', work: 'Letter 53', uses: ['publish'] } });
    assert(rest.status === 201 && rest.body.data.package === weather && rest.body.data.rows === 1, `import: ${show(rest)}`);
    assert(rest.body.data.document?.published === true, `the document: ${show(rest)}`);
    const written = rest.body.data.document;
    assert(new URL(written.url).searchParams.get('doc') === [org, ws, written.space, written.id].join(':'), `the document's address: ${show(rest)}`);
    const mcp = await callTool(session, 'aimeat_reuse', { action: 'import', id: `pkg:${dave.name}/${NC}`, organism_id: org, ws, purpose: 'The price table', work: 'Letter 53', uses: ['publish'] });
    assert(!mcp.isError && mcp.data.document?.published === true && mcp.data.document.url.includes('?doc='), `import over MCP: ${mcp.text.slice(0, 500)}`);
    const rows = await callTool(session, 'aimeat_datapackage_export', mcp.data.read.input);
    assert(!rows.isError && rows.text.includes('Turku'), `the read it names works: ${rows.text.slice(0, 300)}`);
    const inside = await callTool(session, 'aimeat_workspace_read', { organism_id: org, ws, ids: [rest.body.data.document.id] });
    // R7 changed the licence of the weather, and the document states the one of today.
    assert(!inside.isError && ['CC-BY-NC-4.0', weather, alice.name].every(x => inside.text.includes(x)), `the document says its source: ${inside.text.slice(0, 600)}`);
    const used = await call(`/v1/reuse/uses?work=${encodeURIComponent('Letter 53')}`, { token: bob.token });
    assert(used.body.data.total === 2 && used.body.data.credits.length === 2, `the source list: ${show(used)}`);
});

await test('R10 another account, a package the members may not read, and something on sale are refused and leave nothing', async () => {
    const before = await materialsIn();
    assert(before.split(',').length === 2, `two documents stand: ${before}`);
    const body = { id: `pkg:${alice.name}/${WEATHER}`, organism_id: org, ws, purpose: 'x' };
    const carolTry = await call('/v1/reuse/imports', { token: carol.token, body });
    assert(carolTry.status === 404 && codeOf(carolTry) === 'NOT_FOUND', `carol: ${show(carolTry)}`);
    const missing = await call('/v1/reuse/imports', { token: carol.token, body: { ...body, organism_id: crypto.randomUUID() } });
    assert(missing.status === 404 && missing.body.error.message === carolTry.body.error.message, `a private organism reads as a missing one: ${show(missing)}`);
    assert((await call('/v1/reuse/uses', { token: carol.token })).body.data.total === 0, 'the refusal left a receipt');
    const own = `mine-${stamp}`;
    assert((await publish(bob, own, 'Only mine', 'CC0-1.0', 'private')).status === 201, 'own');
    const narrow = await call('/v1/reuse/imports', { token: bob.token, body: { ...body, id: `pkg:${bob.name}/${own}` } });
    assert(narrow.status === 409 && codeOf(narrow) === 'NOT_OPEN_TO_PROJECT', `narrow: ${show(narrow)}`);
    // The pointer file is an ordinary stored file: what an app writes into it widens nothing.
    const { contentHash } = (await call(`/v1/datapackages/${bob.name}/${own}`, { token: bob.token })).body.data.descriptor.aimeat;
    const pointer = { packageId: `pkg:${bob.name}/${own}`, name: own, contentHash, descriptorUrl: '', updatedAt: new Date().toISOString(), visibility: 'members' };
    const forged = await call('/v1/storage', { token: bob.token, body: { key: `datapkg/${own}/latest.json`, data: Buffer.from(JSON.stringify(pointer)).toString('base64'), mime_type: 'application/json', visibility: 'private' } });
    assert(forged.status === 201, `the pointer is rewritten: ${show(forged)}`);
    const still = await call('/v1/reuse/imports', { token: bob.token, body: { ...body, id: `pkg:${bob.name}/${own}` } });
    assert(still.status === 409 && codeOf(still) === 'NOT_OPEN_TO_PROJECT', `a rewritten pointer: ${show(still)}`);
    const weak = await call('/v1/reuse/imports', { token: reader.token, body });
    assert(weak.status === 403, `an agent without the word: ${show(weak)}`);
    // It publishes in the workspace, so it asks the word the workspace's own publish asks, on both surfaces.
    const noOrg = await makeAgent(BASE, bob, ['memory:read', 'memory:write', 'storage:read', 'storage:write']);
    const unscoped = await call('/v1/reuse/imports', { token: noOrg.token, body });
    assert(unscoped.status === 403 && codeOf(unscoped) === 'SCOPE_DENIED', `an agent without organism:write: ${show(unscoped)}`);
    const overMcp = await callTool(await openSession(BASE, noOrg.token), 'aimeat_reuse', { action: 'import', ...body });
    assert(overMcp.isError && overMcp.text.includes('organism:write'), `the same over MCP: ${overMcp.text.slice(0, 400)}`);
    assert(await materialsIn() === before, 'a refusal changed the workspace');
});

await test('R10 a table at an address on the web becomes a data product, whole; a page and a dead address do not', async () => {
    const csv = `city;price\n${Array.from({ length: 5000 }, (_, i) => `City ${i};${i},5`).join('\n')}\n`;
    const server = http.createServer((req, res) => {
        if (req.url === '/prices.csv') { res.setHeader('Content-Type', 'text/plain'); res.end(csv); return; }
        if (req.url === '/page') { res.end('<!doctype html><p>Prices</p>'); return; }
        res.statusCode = 404; res.end();
    });
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
    try {
        const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const product = (name: string, url: string) => call(`/v1/dataproducts/${name}`, { token: bob.token, method: 'PUT', body: { sources: [{ kind: 'url', url }] } });
        const name = `webprices${stamp}`;
        assert((await product(name, `${at}/prices.csv`)).status === 201, 'define');
        const run = await call(`/v1/dataproducts/${name}/run`, { token: bob.token, body: {} });
        assert(run.status === 201 && run.body.data.rows === 5000, `run: ${show(run)}`);
        const last = await call(`/v1/datapackages/${bob.name}/${name}/rows/rows?limit=1&offset=4999`, { token: bob.token });
        assert(last.body.data?.total === 5000 && last.body.data.rows[0].price === 4999.5, `last row: ${show(last)}`);
        for (const [path, code, status] of [['/page', 'NOT_ROWS', 400], ['/gone.csv', 'SOURCE_UNREACHABLE', 502]] as const) {
            const no = await product(`bad${stamp}`, at + path);
            const answer = no.status < 300 ? await call(`/v1/dataproducts/bad${stamp}/run`, { token: bob.token, body: {} }) : no;
            assert(answer.status === status && codeOf(answer) === code, `${path}: ${show(answer)}`);
        }
        const kept = await call(`/v1/datapackages/${bob.name}/bad${stamp}`, { token: bob.token });
        assert(kept.status === 404, `nothing was published: ${show(kept)}`);
    } finally { server.close(); }
});

console.log('\nR11 look first, take a part, and take a use back');
/** aimeat_reuse as the CLI runs it: its own handler with its own client, against this node. */
const cli = async (token: string, input: Body): Promise<Body> => {
    const handler = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_reuse')!.handler;
    return await handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input) as Body;
};
const LOOKED = `rents${stamp}`;
const material = () => `pkg:${alice.name}/${LOOKED}`;
/** What Alice sees of her material: how many uses there are. */
const countOf = async (): Promise<number> => {
    const u = await call('/v1/reuse/users', { token: alice.token });
    assert(u.status === 200, `users: ${show(u)}`);
    return (u.body.data.materials as Body[]).find(x => x.material === material())?.total ?? 0;
};

await test('R11 a look shows what the table holds, the same on each surface, and leaves no receipt', async () => {
    const rows = [{ city: 'Turku', year: 2026, rent: 15 }, { city: 'Oulu', year: 2026, rent: 12 }, { city: 'Yhteensä', year: 2026, rent: 27 }];
    assert((await publish(alice, LOOKED, 'Rents', 'CC-BY-4.0', 'public', rows)).status === 201, 'publish');
    const before = (await call('/v1/reuse/uses', { token: bob.token })).body.data.total;
    const rest = await call(`/v1/reuse/material?id=${encodeURIComponent(material())}`, { token: bob.token });
    const mcp = await tool(s, { action: 'look', id: material() });
    const viaCli = await cli(agent.token, { action: 'look', id: material() });
    for (const [name, data] of [['REST', rest.body.data], ['MCP', mcp.data], ['CLI', viaCli.data]] as Array<[string, Body]>) {
        const city = data?.table?.columns.find((c: Body) => c.name === 'city');
        assert(data?.table?.rows === 3 && city.values.includes('Turku') && city.totals?.join() === 'Yhteensä' && data.terms.licence === 'CC-BY-4.0', `${name}: ${JSON.stringify(data).slice(0, 500)}`);
    }
    assert((await call('/v1/reuse/uses', { token: bob.token })).body.data.total === before && await countOf() === 0, 'a look left a receipt or a use');
});

await test('R11 what the caller may not read, and who may not look, is refused', async () => {
    const hidden = await call(`/v1/reuse/material?id=${encodeURIComponent(`pkg:${alice.name}/${HIDDEN}`)}`, { token: bob.token });
    assert(hidden.status === 404 && !hidden.text.includes('nobody sees'), `a private package: ${show(hidden)}`);
    const weak = await call(`/v1/reuse/material?id=${encodeURIComponent(material())}`, { token: reader.token });
    assert(weak.status === 403, `an agent without storage:read: ${show(weak)}`);
    assert((await call(`/v1/reuse/material?id=${encodeURIComponent(material())}`)).status === 401, 'no account');
});

await test('R11 a use that was none is removed by its person alone, and the maker counts one less', async () => {
    const work = 'Letter 54';
    const got = await take(bob.token, { id: material(), purpose: 'The rent table', work });
    const kept = await take(bob.token, { id: material(), purpose: 'The rent chart', work });
    assert(got.status < 300 && kept.status < 300 && await countOf() === 2, `two uses: ${show(got)}`);
    const id = got.body.data.receipt.id as string;
    const remove = (token: string | undefined, receipt = id) => call(`/v1/reuse/uses/${receipt}`, { token, method: 'DELETE' });
    assert((await remove(carol.token)).status === 404, 'another account');
    assert((await remove(reader.token)).status === 403, 'an agent without memory:write');
    assert((await remove(undefined)).status === 401, 'no account');
    assert(await countOf() === 2, 'a refusal changed the count');
    const gone = await tool(s, { action: 'untake', receipt: id });
    assert(!gone.isError && gone.data.maker_count === 'lowered', `untake: ${gone.text.slice(0, 300)}`);
    const left = await call(`/v1/reuse/uses?work=${encodeURIComponent(work)}`, { token: bob.token });
    assert(left.body.data.total === 1 && left.body.data.uses[0].id === kept.body.data.receipt.id && await countOf() === 1, `one is left: ${show(left)}`);
    assert((await remove(bob.token)).status === 404 && await countOf() === 1, 'the second time removes nothing');
    const viaCli = await cli(agent.token, { action: 'untake', receipt: kept.body.data.receipt.id });
    assert(viaCli.data?.maker_count === 'lowered' && await countOf() === 0, `the CLI: ${JSON.stringify(viaCli).slice(0, 300)}`);
    const paid = ((await call('/v1/reuse/uses?limit=500', { token: bob.token })).body.data.uses as Body[]).find(u => u.paid);
    assert(!!paid, 'R5 left a purchase');
    const no = await remove(bob.token, paid!.id);
    assert(no.status === 409 && codeOf(no) === 'PAID_RECEIPT', `a purchase: ${show(no)}`);
});

await test('R11 a long CSV and a part of it become a data product, from a packed file too', async () => {
    const csv = `year,city,price\n${Array.from({ length: 60_000 }, (_, i) => `${2000 + (i % 20)},City ${i % 7},${i}`).join('\n')}\n`;
    const server = http.createServer((req, res) => res.end(req.url === '/packed' ? gzipSync(csv) : csv));
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
    try {
        const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const name = `part${stamp}`;
        const run = async (source: Body): Promise<Answer> => {
            const put = await call(`/v1/dataproducts/${name}`, { token: bob.token, method: 'PUT', body: { sources: [{ kind: 'url', ...source }] } });
            return put.status < 300 ? call(`/v1/dataproducts/${name}/run`, { token: bob.token, body: {} }) : put;
        };
        const whole = await run({ url: `${at}/a.csv` });
        assert(whole.status < 300 && whole.body.data.rows === 60_000, `the whole table: ${show(whole)}`);
        for (const path of ['/a.csv', '/packed']) {
            const part = await run({ url: at + path, filter: "year eq 2019 and city eq 'City 3'" });
            assert(part.status < 300 && part.body.data.rows === Array.from({ length: 60_000 }, (_, i) => i).filter(i => i % 20 === 19 && i % 7 === 3).length, `${path}: ${show(part)}`);
            const read = await call(`/v1/datapackages/${bob.name}/${name}/rows/rows?limit=1000`, { token: bob.token });
            assert(read.body.data.rows.every((x: Body) => x.year === 2019 && x.city === 'City 3'), `${path}, the rows: ${show(read)}`);
        }
        const wrong = await run({ url: `${at}/a.csv`, filter: 'yaer eq 2019' });
        assert(codeOf(wrong) === 'BAD_FILTER', `a column that is not there: ${show(wrong)}`);
    } finally { server.close(); }
});

console.log('\nR12 a new version of material in use');
const TRAMS = `trams${stamp}`;
const trams = () => `pkg:${alice.name}/${TRAMS}`;
const newTrams = async (value: number, licence = 'CC-BY-4.0') => {
    const p = await publish(alice, TRAMS, 'Tram lines', licence, 'public', [{ city: 'Turku', value }]);
    assert(p.status === 201, `publish ${value}: ${show(p)}`);
};
/** Bob's receipts of the trams, the newest first. */
const myTrams = async (): Promise<Body[]> => ((await call('/v1/reuse/uses?limit=500', { token: bob.token })).body.data.uses as Body[]).filter(u => u.material.id === trams());
const tramUses = async (): Promise<Body> => ((await call('/v1/reuse/users', { token: alice.token })).body.data.materials as Body[]).find(x => x.material === trams())!;
const versionNotices = async () => (await noticesOf(bob)).filter(n => n.type === 'reuse_new_version' && JSON.stringify(n).includes('Tram lines'));
/** The daily round, started by the operator. */
const dailyRound = async () => {
    const run = await call('/v1/admin/scheduler/jobs/core:reuse-daily/trigger', { token: operator.token, method: 'POST' });
    assert(run.status === 200, `the daily round: ${show(run)}`);
};
let tramReceipt = '';

await test('R12 the daily round marks a newer version and tells its user once', async () => {
    await newTrams(1);
    const got = await call('/v1/reuse/imports', { token: bob.token, body: { id: trams(), organism_id: org, ws, purpose: 'The tram table', work: 'Letter 55', uses: ['publish'] } });
    assert(got.status === 201 && got.body.data.receipt.projects?.[0]?.ws === ws, `import: ${show(got)}`);
    tramReceipt = got.body.data.receipt.id;
    await dailyRound();
    assert((await myTrams())[0]!.newer === undefined, 'nothing is newer yet');
    await newTrams(2);
    await dailyRound();
    await until('the mark', async () => (await myTrams())[0]!.newer?.version);
    await dailyRound();
    assert((await versionNotices()).length === 1, `one notice: ${(await versionNotices()).length}`);
});

await test('R12 who may not fetch it is refused, and nothing changes', async () => {
    const before = JSON.stringify([await myTrams(), await tramUses()]);
    const weak = await makeAgent(BASE, bob, ['memory:read', 'memory:write']);
    const at = `/v1/reuse/uses/${tramReceipt}`;
    for (const [who, token, status] of [['another account', carol.token, 404], ['an agent without memory:write', reader.token, 403], ['an agent without organism:write', weak.token, 403], ['no account', undefined, 401]] as Array<[string, string | undefined, number]>) {
        const fetched = await call(`${at}/update`, { token, body: {} });
        assert(fetched.status === status, `${who} fetches: ${show(fetched)}`);
        const auto = await call(at, { token, method: 'PATCH', body: { auto: true } });
        assert(auto.status === status, `${who} turns it on: ${show(auto)}`);
    }
    const paid = ((await call('/v1/reuse/uses?limit=500', { token: bob.token })).body.data.uses as Body[]).find(u => u.paid)!;
    const no = await call(`/v1/reuse/uses/${paid.id}/update`, { token: bob.token, body: {} });
    assert(no.status === 409 && codeOf(no) === 'PAID_RECEIPT', `a purchase: ${show(no)}`);
    assert(JSON.stringify([await myTrams(), await tramUses()]) === before, 'a refusal changed a receipt or a count');
});

await test('R12 the new version comes on the same receipt, and the maker counts no new use', async () => {
    const got = await tool(project, { action: 'update', receipt: tramReceipt });
    assert(!got.isError && got.data.changed === true && got.data.projects[0]?.document?.published === true && got.data.projects[0].document.url.includes('?doc='), `update: ${got.text.slice(0, 500)}`);
    const all = await myTrams();
    assert(all.length === 1 && all[0]!.id === tramReceipt && !all[0]!.newer && all[0]!.versions?.length === 1, `the receipt: ${JSON.stringify(all)}`);
    const uses = await tramUses();
    assert(uses.total === 1 && uses.uses[0].version === all[0]!.material.version, `the maker's side: ${JSON.stringify(uses)}`);
    const same = await call(`/v1/reuse/uses/${tramReceipt}/update`, { token: bob.token, body: {} });
    assert(same.status === 200 && same.body.data.changed === false, `the second time: ${show(same)}`);
});

await test('R12 a project fetches by itself while it may, and a changed licence waits for the person', async () => {
    const on = await call(`/v1/reuse/uses/${tramReceipt}`, { token: bob.token, method: 'PATCH', body: { auto: true } });
    assert(on.status === 200 && on.body.data.receipt.projects[0].auto, `on: ${show(on)}`);
    await newTrams(3);
    await dailyRound();
    await until('the fetched version', async () => (await myTrams())[0]!.versions?.length === 2);
    assert((await versionNotices()).length === 1, 'a fetched version was told as well');
    await newTrams(4, 'CC-BY-SA-4.0');
    await dailyRound();
    await until('the end of the fetching', async () => !(await myTrams())[0]!.projects[0].auto);
    assert((await noticesOf(bob)).some(n => n.type === 'reuse_auto_licence'), 'the person is told why');
    const no = await call(`/v1/reuse/uses/${tramReceipt}/update`, { token: bob.token, body: {} });
    assert(no.status === 409 && codeOf(no) === 'NEW_LICENCE' && no.body.error.details.after === 'CC-BY-SA-4.0', `refused: ${show(no)}`);
    assert((await myTrams()).length === 1 && (await tramUses()).total === 1, 'a refusal wrote a use');
    const yes = await cli((await makeAgent(BASE, bob, ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'organism:read', 'organism:write'])).token, { action: 'update', receipt: tramReceipt, accept_licence: 'CC-BY-SA-4.0' });
    assert(yes.data?.changed === true, `accepted: ${JSON.stringify(yes).slice(0, 400)}`);
    const all = await myTrams();
    assert(all.length === 2 && all.find(r => r.id === tramReceipt)!.terms.licence === 'CC-BY-4.0' && (await tramUses()).total === 2, `two uses under two licences: ${JSON.stringify(all.map(r => r.terms.licence))}`);
});

finish();
