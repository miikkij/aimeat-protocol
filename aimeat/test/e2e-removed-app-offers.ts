/**
 * @file test/e2e-removed-app-offers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app that leaves with its package offers nothing to others any more: another account no
 *   longer reads its tool list, and its tool is off EXCHANGE. The owner keeps the list with its prices, and
 *   an app published under the same name gives both back.
 * @structure Setup · 1 on offer · 2 the package goes · 3 a tag gives nobody a public list · 4 the app comes back · Cleanup
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-removed-app-offers
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review follow-up).
 */
import { assert, BASE, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

const stamp = Date.now().toString(36).slice(-6);
const alice = await registerOwner(BASE, `rmoa${stamp}`);
const bob = await registerOwner(BASE, `rmob${stamp}`);
const as = (who: { token: string }) => ({ Authorization: `Bearer ${who.token}` });
const HTML = '<!DOCTYPE html><html><head><title>Shop</title></head><body>shop</body></html>';

let instance = '';
let app = '';
const listKey = () => `/v1/memory/${encodeURIComponent(`apps.${app}.tools`)}`;
const readTools = () => json(`/v1/commerce/app-tools/${encodeURIComponent(app)}?owner=${alice.name}`, { headers: as(bob) });
/** How many listings of the app the other account sees on the market. */
async function listings(): Promise<number> {
  const r = await json('/v1/exchange/offerings', { headers: as(bob) });
  assert(r.status === 200, `offerings ${r.status}: ${JSON.stringify(r.body.error)}`);
  return (r.body.data.offerings as Array<{ ext?: string }>).filter(o => o.ext === `apptool:${alice.name}/${app}`).length;
}

await test('Setup: Alice installs a package whose one part is an app, and prices a tool of it', async () => {
  const pkg = await json('/v1/packages', {
    method: 'POST', headers: as(alice),
    body: JSON.stringify({ name: `shop-kit-${stamp}`, description: 'A shop', category: 'utility', visibility: 'private',
      components: [{ id: 'shop.html', type: 'app', label: 'Shop', content: HTML, dependencies: [] }] }),
  });
  assert(pkg.status === 201, `package ${pkg.status}: ${JSON.stringify(pkg.body.error)}`);
  const inst = await json(`/v1/packages/${encodeURIComponent(pkg.body.data.packageGroupId)}/install`, { method: 'POST', headers: as(alice), body: JSON.stringify({ label: 'shop kit' }) });
  assert(inst.status === 201, `install ${inst.status}: ${JSON.stringify(inst.body.error)}`);
  instance = inst.body.data.id;
  app = inst.body.data.installedComponents[0].registeredAs;
  const schema = { type: 'object', properties: { q: { type: 'string' } } };
  const w = await json('/v1/memory', {
    method: 'POST', headers: as(alice),
    body: JSON.stringify({ key: `apps.${app}.tools`, visibility: 'public', value: { version: 1, tools: [{
      name: 'find', description: 'Finds an item', action_id: 'shop/find', inputSchema: schema, outputSchema: schema,
      usageTerms: { derivatives: true }, tollMorsels: 2, exchange: true,
    }] } }),
  });
  assert(w.status === 201, `tool list ${w.status}: ${JSON.stringify(w.body.error)}`);
});

await test('1. Usage: another account reads the tools, and the tool is on the market', async () => {
  const r = await readTools();
  assert(r.status === 200 && JSON.stringify(r.body.data).includes('"find"'), `tools ${r.status}: ${JSON.stringify(r.body)}`);
  assert(await listings() === 1, 'the tool is on the market');
});

await test('1b. Another account cannot take the package away: 404, and the tool stays on offer', async () => {
  const del = await json(`/v1/instances/${instance}`, { method: 'DELETE', headers: as(bob), body: JSON.stringify({ removeComponents: true }) });
  expectHiddenFromOther(del, 'the removal by another account');
  assert(await listings() === 1, 'the refused removal took the listing down');
});

await test('2. The package goes: the other account reads no tools, the market has none, and Alice keeps her list', async () => {
  const del = await json(`/v1/instances/${instance}`, { method: 'DELETE', headers: as(alice), body: JSON.stringify({ removeComponents: true }) });
  assert(del.status === 200, `uninstall ${del.status}: ${JSON.stringify(del.body.error)}`);
  const r = await readTools();
  expectHiddenFromOther(r, 'the tool list of the removed app');
  assert(await listings() === 0, 'the tool is still on the market');
  const own = await json(listKey(), { headers: as(alice) });
  assert(own.status === 200 && own.body.data.visibility === 'owner' && own.body.data.value.tools.length === 1, `Alice's list: ${own.status} ${JSON.stringify(own.body.data)}`);
});

await test('3. A tag in a request does not say who read a list: the mark it brings is the narrow one', async () => {
  const w = await json('/v1/memory', { method: 'POST', headers: as(alice), body: JSON.stringify({ key: 'apps.never.html.tools', visibility: 'owner', value: { version: 1, tools: [] }, tags: ['app-removed:public'] }) });
  assert(w.status === 201, `write ${w.status}: ${JSON.stringify(w.body.error)}`);
  const r = await json(`/v1/memory/${encodeURIComponent('apps.never.html.tools')}`, { headers: as(alice) });
  assert(JSON.stringify(r.body.data?.tags) === '["app-removed:owner"]', `the stored tags: ${JSON.stringify(r.body.data?.tags)}`);
});

await test('4. Usage: an app published under the name gives the list its readers and the tool its listing back', async () => {
  const p = await json('/v1/apps', { method: 'POST', headers: as(alice), body: JSON.stringify({ filename: app, content: Buffer.from(HTML).toString('base64'), name: 'Shop', description: 'A shop', category: 'utility' }) });
  assert(p.status === 201, `publish ${p.status}: ${JSON.stringify(p.body.error)}`);
  const r = await readTools();
  assert(r.status === 200 && JSON.stringify(r.body.data).includes('"find"'), `tools ${r.status}: ${JSON.stringify(r.body)}`);
  assert(await listings() === 1, 'the tool is on the market again');
});

await test('Cleanup: both accounts are deleted', async () => {
  for (const who of [alice, bob]) {
    const r = await json(`/v1/owners/${who.name}`, { method: 'DELETE', headers: as(who) });
    assert(r.status === 200, `delete ${who.name}: ${r.status}`);
  }
});

finish();
