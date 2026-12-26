/**
 * @file test/e2e-package-dry-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the content checks on the package writes (aimeat-apps bundles/RELEASE.md V1,
 *   services/packages/compose/internal/package-validate.ts):
 *     - POST /v1/packages with dry_run and content the install refuses (an unknown dependency, an
 *       extension manifest that does not build) answers 200 ok:false naming each component, and writes
 *       nothing (GET answers 404). A component of type "bogus" is refused on the JSON routes by the
 *       openapi body check before the route runs, so the bogus type is tested on the ZIP import;
 *     - the same body without dry_run is 400 PACKAGE_INVALID with the problem in error.details.problems;
 *     - a valid body with dry_run answers ok:true and the record without component content, and writes nothing;
 *     - POST /v1/packages/:groupId/versions with dry_run lists a dependency cycle and writes no version;
 *       a second owner's dry run on that group is 403, the existing author check;
 *     - POST /v1/packages/import?dry_run=true lists a ZIP's bogus component and writes nothing, and the
 *       same ZIP without it is 400 PACKAGE_INVALID.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-package-dry-run
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (aimeat-apps RELEASE.md V1).
 */
import { BASE, test, assert, expectHiddenFromOther, finish } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { buildTestZip, uploadZipTo } from './helpers/package-zip.js';

const stamp = Date.now();

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
async function call(method: 'GET' | 'POST', path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body }> {
    const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    return { status: res.status, body: (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) as Body : { _raw: text } };
}

console.log('\n=== Package writes: content checks and dry_run (RELEASE.md V1) ===\n');

let alice!: RegisteredOwner, bob!: RegisteredOwner;
const bogusName = `dry-broken-${stamp}`;
const validName = `dry-valid-${stamp}`;
// Content the request schema admits and the install refuses: a dependency on a part the package does
// not have, and an extension whose manifest does not build. A component of an unknown type is refused
// on the JSON routes by the openapi body check (400 VALIDATION_ERROR) before the route runs, so it is
// tested on the ZIP import, which that check does not read.
const broken = [
    { id: 'csm-main', type: 'csm', label: 'Customers', content: '{}', dependencies: ['ghost'] },
    { id: 'ext-main', type: 'extension', label: 'Ext', content: JSON.stringify({ manifest: 'metadata: { name: x }\nactions: nope', scripts: {} }) },
];
const valid = [{ id: 'csm-main', type: 'csm', label: 'Customers', content: '{"fields":[]}' }];
const enc = (s: string) => encodeURIComponent(s);

await test('Setup: two owners', async () => {
    alice = await registerOwner(BASE, `dryalice${stamp}`);
    bob = await registerOwner(BASE, `drybob${stamp}`);
    assert(!!alice.token && !!bob.token, 'an owner has no session token');
});

await test('dry_run with content the install refuses answers 200 ok:false naming each component, and writes nothing', async () => {
    const r = await call('POST', '/v1/packages', alice.token, { name: bogusName, components: broken, dry_run: true });
    assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
    const d = r.body.data;
    assert(d?.dry_run === true && d.ok === false, `answer: ${JSON.stringify(d).slice(0, 300)}`);
    assert(Array.isArray(d.problems) && d.problems.length === 2, `problems: ${JSON.stringify(d.problems)}`);
    assert(d.problems.some((p: string) => p.includes('"csm-main"') && p.includes('"ghost"')), `no dependency problem: ${JSON.stringify(d.problems)}`);
    assert(d.problems.some((p: string) => p.includes('"ext-main"') && p.includes('manifest does not build')), `no manifest problem: ${JSON.stringify(d.problems)}`);
    const got = await call('GET', `/v1/packages/${enc(`${bogusName}::${alice.name}`)}`, alice.token);
    assert(got.status === 404, `the package was written: ${got.status}`);
});

await test('the same body without dry_run is 400 PACKAGE_INVALID with the problems listed', async () => {
    const r = await call('POST', '/v1/packages', alice.token, { name: bogusName, components: broken });
    assert(r.status === 400 && r.body.error?.code === 'PACKAGE_INVALID', `got ${r.status} ${JSON.stringify(r.body.error ?? r.body).slice(0, 300)}`);
    const problems = r.body.error?.details?.problems;
    assert(Array.isArray(problems) && problems.length === 2, `details: ${JSON.stringify(r.body.error?.details)}`);
    const got = await call('GET', `/v1/packages/${enc(`${bogusName}::${alice.name}`)}`, alice.token);
    assert(got.status === 404, `the package was written: ${got.status}`);
});

await test('a valid body with dry_run answers ok:true and the record without content, and writes nothing', async () => {
    const r = await call('POST', '/v1/packages', alice.token, { name: validName, components: valid, dry_run: true });
    assert(r.status === 200 && r.body.data?.ok === true, `got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const pkg = r.body.data.package;
    assert(pkg?.packageGroupId === `${validName}::${alice.name}` && pkg.components?.[0]?.id === 'csm-main', `package: ${JSON.stringify(pkg).slice(0, 300)}`);
    assert(!('content' in pkg.components[0]) && typeof pkg.components[0].contentHash === 'string', 'the component carries its content');
    const got = await call('GET', `/v1/packages/${enc(`${validName}::${alice.name}`)}`, alice.token);
    assert(got.status === 404, `the package was written: ${got.status}`);
});

// An extension may carry its common code once as `shared` (B10); a `shared` that is not one text is named.
await test('an extension component whose `shared` is not one text is a problem of the dry run', async () => {
    const ext = [{ id: 'ext-main', type: 'extension', label: 'Ext', content: JSON.stringify({ manifest: 'metadata: { name: x }', shared: 42, scripts: {} }) }];
    const r = await call('POST', '/v1/packages', alice.token, { name: `${validName}-shared`, components: ext, dry_run: true });
    assert(r.status === 200 && r.body.data?.ok === false, `got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    assert((r.body.data.problems as string[]).some(p => p.includes('"ext-main"') && p.includes('`shared`')), `problems: ${JSON.stringify(r.body.data.problems)}`);
});

await test('a new version: dry_run lists a dependency cycle and writes no version', async () => {
    const created = await call('POST', '/v1/packages', alice.token, { name: validName, components: valid });
    assert(created.status === 201, `create: ${created.status} ${JSON.stringify(created.body).slice(0, 300)}`);
    const groupId = `${validName}::${alice.name}`;
    const cyclic = [
        { id: 'a', type: 'csm', label: 'A', content: '{}', dependencies: ['b'] },
        { id: 'b', type: 'csm', label: 'B', content: '{}', dependencies: ['a'] },
    ];
    const r = await call('POST', `/v1/packages/${enc(groupId)}/versions`, alice.token, { components: cyclic, dry_run: true });
    assert(r.status === 200 && r.body.data?.ok === false, `got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    assert(r.body.data.problems.some((p: string) => p.includes('cycle')), `problems: ${JSON.stringify(r.body.data.problems)}`);
    const real = await call('POST', `/v1/packages/${enc(groupId)}/versions`, alice.token, { components: cyclic });
    assert(real.status === 400 && real.body.error?.code === 'PACKAGE_INVALID', `real write: ${real.status}`);
    const versions = await call('GET', `/v1/packages/${enc(groupId)}/versions`, alice.token);
    const list = versions.body.data?.versions ?? versions.body.data;
    assert(Array.isArray(list) && list.length === 1, `versions: ${JSON.stringify(versions.body.data).slice(0, 300)}`);
});

await test('a second owner cannot dry-run a version of the first owner\'s group (404)', async () => {
    const r = await call('POST', `/v1/packages/${enc(`${validName}::${alice.name}`)}/versions`, bob.token, { components: valid, dry_run: true });
    expectHiddenFromOther(r, 'another owner dry-runs a version');
    assert(r.body.error?.code === 'NOT_FOUND', `got ${JSON.stringify(r.body.error ?? r.body).slice(0, 200)}`);
});

await test('import: ?dry_run=true lists a ZIP\'s bogus component and writes nothing; without it, 400 PACKAGE_INVALID', async () => {
    const name = `dry-zip-${stamp}`;
    const zip = await buildTestZip({
        'aimeat-package': '1.0', name, author: alice.name, description: 'd', category: 'other', tags: [], version: '1.0.0',
        components: [{ id: 'x', type: 'bogus', label: 'X', file: 'components/x.txt', dependencies: [] }],
    }, [{ name: 'components/x.txt', content: 'hi' }]);
    const dry = await uploadZipTo(BASE, '/v1/packages/import?dry_run=true', zip, alice.token);
    assert(dry.status === 200 && dry.body.data?.dry_run === true && dry.body.data.ok === false, `dry: ${dry.status} ${JSON.stringify(dry.body).slice(0, 300)}`);
    assert(dry.body.data.problems.some((p: string) => p.includes('"x"')), `problems: ${JSON.stringify(dry.body.data.problems)}`);
    const real = await uploadZipTo(BASE, '/v1/packages/import', zip, alice.token);
    assert(real.status === 400 && real.body.error?.code === 'PACKAGE_INVALID', `real: ${real.status} ${JSON.stringify(real.body).slice(0, 300)}`);
    const got = await call('GET', `/v1/packages/${enc(`${name}::${alice.name}`)}`, alice.token);
    assert(got.status === 404, `the package was written: ${got.status}`);
});

finish();
