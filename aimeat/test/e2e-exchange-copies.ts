/**
 * @file test/e2e-exchange-copies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which copy of an EXCHANGE need or offering counts. Any account can store a row under
 *   someone else's need or offering id in its own memory and name itself as the party; the reader
 *   took the first such row in store order. The cast: B posts and lists (its name sorts last), A0
 *   stores the copies (its name sorts first, so on SQLite its rows come first).
 *   Finding: f-secaudit2026dec11-exchange-first-copy.
 * @structure t01..t04 in order.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=exchange-copies
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial (wish-tietoturva-markkinapaikan-tarjouksen-kopio-toisen-tilin-nimi).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
console.log('\n=== EXCHANGE copies E2E ===\n');

let seller!: RegisteredOwner, copier!: RegisteredOwner;
let needId = '';
const memWrite = (who: RegisteredOwner, key: string, value: unknown) =>
    json('/v1/memory', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ key, value, visibility: 'public' }) });

await test('t01 setup: B posts a need; A0 stores a row under the same need id naming itself', async () => {
    seller = await registerOwner(BASE, `zxcs${stamp}`);
    copier = await registerOwner(BASE, `a0xcc${stamp}`);
    const n = await json('/v1/exchange/needs', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({ description: `Weather data ${stamp}`, app_id: `${seller.name}/weather.html` }) });
    assert(n.status === 201, `need ${n.status} ${JSON.stringify(n.body.error ?? '')}`);
    needId = n.body.data.need.needId;
    const forged = await memWrite(copier, `exchange.need.${needId}`, { ...n.body.data.need, requesterGaii: `${copier.name}@${NODE_ID}`, requesterOwner: copier.name, description: 'COPY' });
    assert(forged.status === 201 || forged.status === 200, `the memory write itself: ${forged.status}`);
});

await test('t02 the need is B\'s: listed once under B, B closes it, A0 cannot', async () => {
    const list = await json('/v1/exchange/needs');
    const rows = (list.body.data.needs ?? []).filter((x: any) => x.needId === needId);
    assert(rows.length === 1 && rows[0].requesterOwner === seller.name, `the list for that id: ${JSON.stringify(rows.map((x: any) => x.requesterOwner))}`);
    const byCopier = await json(`/v1/exchange/needs/${needId}/close`, { method: 'POST', headers: auth(copier.token), body: '{}' });
    assert(byCopier.status === 404, `A0 closed B's need: ${byCopier.status}`);
    const bid = await json(`/v1/exchange/needs/${needId}/bids`, { method: 'POST', headers: auth(copier.token), body: JSON.stringify({ ext: 'none', action: 'none' }) });
    assert(bid.status === 403, `A0 bids with an extension it does not own: ${bid.status}`);
    const byOwner = await json(`/v1/exchange/needs/${needId}/close`, { method: 'POST', headers: auth(seller.token), body: '{}' });
    assert(byOwner.status === 200, `B closes its own need: ${byOwner.status} ${JSON.stringify(byOwner.body.error ?? '')}`);
});

await test('t03 after B rewrites its need (the close), the copy still does not take its place', async () => {
    const list = await json('/v1/exchange/needs');
    const rows = (list.body.data.needs ?? []).filter((x: any) => x.needId === needId);
    assert(rows.length === 1 && rows[0].requesterOwner === seller.name && rows[0].state === 'closed', `after the close: ${JSON.stringify(rows.map((x: any) => [x.requesterOwner, x.state]))}`);
});

await test('t04 an offering page shows B\'s listing, not a copy under the same id', async () => {
    const id = `off-xc${stamp}`;
    const offering = (who: RegisteredOwner, price: number) => ({
        offeringId: id, providerGhii: `${who.name}@${NODE_ID}`, providerOwner: who.name, kind: 'ext-action', ext: 'weather', action: 'forecast',
        surface: null, title: `Weather ${stamp}`, description: 'x', unit: 'money', basePrice: price, currency: 'EUR', plans: [], state: 'listed',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    assert([200, 201].includes((await memWrite(seller, `exchange.offering.${id}`, offering(seller, 1))).status), 'B\'s listing');
    assert([200, 201].includes((await memWrite(copier, `exchange.offering.${id}`, offering(copier, 500))).status), 'A0\'s copy');
    const page = await json(`/v1/exchange/offerings/${id}`);
    const o = page.body.data?.offering ?? page.body.data;
    const provider = o?.providerOwner ?? o?.provider_owner;
    assert(page.status === 200 && provider === seller.name, `the page names ${provider} (${o?.basePrice ?? o?.base_price})`);
    const listed = ((await json('/v1/exchange/offerings')).body.data?.offerings ?? []).filter((x: any) => (x.offeringId ?? x.offering_id) === id);
    assert(listed.length === 1, `listed ${listed.length} times`);
});

finish();
