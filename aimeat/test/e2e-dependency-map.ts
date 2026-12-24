/**
 * @file aimeat/test/e2e-dependency-map.ts
 * @description The dependency map E2E: an app that loads a cortex and calls an extension gets its
 *   edges from its bytes at publish (bare and pinned addresses, plus the manifest's usesCortex); a
 *   cortex library that calls an extension gets its edge at install and again at upsert; the
 *   extension and cortex lists carry `used_by`, the app list carries `requires`, and
 *   GET /v1/dependencies answers all three ways; a republish replaces the edges; deleting the app
 *   and the cortex removes them; a parked app is counted for a stranger but not named.
 *   Failure modes: ?app= without a slash → 400; no token → 401.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=dependency-map
 * @version-history
 *   v1.0.0 — 2026-09-03 — Initial (dependency map, slice 1; brief doc-mtkr34qa1dg1).
 *   v1.1.0 — 2026-09-03 — A library pack an app includes is an edge: ?pack=, requires.packs, the pack index used_by, and the edge goes with the app.
 *   v1.2.0 — 2026-12-19 — aimeat-rows is a pack, and a pack loaded from an inline script or a built directory path is an edge; a page that names them in its text only gets none.
 *   v1.3.0 — 2026-12-19 — An app that does a library's job by hand is counted under the library as by_hand and never as a user, until it loads the library; the count goes with the app.
 *   v1.4.0 — 2026-12-24 — An app that loads a cortex by its full address counts for that cortex in every answer.
 */

import { registerOwner } from './helpers/owner-login.js';
import { expectHiddenFromOther } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const stamp = Date.now() % 100000;
const ownerA = `depowna${stamp}`;
const ownerB = `depownb${stamp}`;
const CORTEX = `depcx${stamp}`;
const EXT = `depext${stamp}`;
const APP = 'dep-app.html';
const PARKED_APP = 'dep-parked.html';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
async function makeOwner(name: string): Promise<string> {
    return (await registerOwner(BASE, name)).token;
}
const auth = (token: string, opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` } });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

const APP_V1 = `<!DOCTYPE html><html><head>
<script src="/v1/cortex/${CORTEX}/libs/dep.js"></script>
<script src="https://example.test/v1/cortex/aimeat-charts@1.1.2/libs/charts.js"></script>
</head><body><script>
fetch('/v1/ext/${EXT}/hello', { method: 'POST' });
fetch('/v1/ext/other-ext@2.0.0/run', { method: 'POST' });
</script></body></html>`;
const APP_V2 = `<!DOCTYPE html><html><body><script>fetch('/v1/ext/${EXT}@1.0.0/hello');</script></body></html>`;
const CORTEX_MANIFEST = (owner: string, version: string) => `
apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${CORTEX}
  namespace: ${owner}
spec:
  version: "${version}"
  components:
    - type: lib
      name: dep.js
      filename: dep.js
      exports: [ping]
`;
const LIB_V1 = `(function(A){ A.dep = { ping: () => fetch('/v1/ext/${EXT}/hello') }; })(window.AIMEAT = window.AIMEAT || {});`;
const LIB_V2 = `(function(A){ A.dep = { ping: () => 42 }; })(window.AIMEAT = window.AIMEAT || {});`;

console.log('\n=== AIMEAT Dependency Map E2E ===\n');
console.log(`Base: ${BASE}\n`);

let tokenA = '';
let tokenB = '';

await test('setup: two owners', async () => {
    tokenA = await makeOwner(ownerA);
    tokenB = await makeOwner(ownerB);
});

await test('GET /v1/dependencies needs a token', async () => {
    const { status } = await json('/v1/dependencies');
    assert(status === 401, `expected 401, got ${status}`);
});

await test('a cortex library that calls an extension gets its edge at install', async () => {
    const { status, body } = await json('/v1/cortex', auth(tokenA, { method: 'POST', body: JSON.stringify({ manifest: CORTEX_MANIFEST(ownerA, '1.0.0'), libs: { 'dep.js': LIB_V1 } }) }));
    assert(status === 201, `install ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    // The lib is served only from an active cortex, and the publish check below probes the path.
    const act = await json(`/v1/cortex/${CORTEX}/activate`, auth(tokenA, { method: 'POST' }));
    assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body).slice(0, 160)}`);
    const { body: d } = await json(`/v1/dependencies?extension=${EXT}`, auth(tokenA));
    assert(d.data.used_by.cortexes.some((c: any) => c.name === CORTEX && c.version === '1.0.0' && c.pinned === null), `cortex edge missing: ${JSON.stringify(d.data)}`);
});

await test('an app gets its edges from its bytes at publish: bare, pinned and declared', async () => {
    const { status, body } = await json('/v1/apps', auth(tokenA, { method: 'POST', body: JSON.stringify({ filename: APP, content: b64(APP_V1), name: 'Dep app', description: 'uses things', category: 'utility', uses_cortex: ['declared-cx'] }) }));
    assert(status === 201 || status === 200, `publish ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    const { body: d } = await json(`/v1/dependencies?app=${ownerA}/${APP}`, auth(tokenA));
    const r = d.data.requires;
    const cx = (n: string) => r.cortex.find((c: any) => c.name === n);
    const ex = (n: string) => r.extensions.find((e: any) => e.name === n);
    assert(cx(CORTEX) && cx(CORTEX).pinned === null && cx(CORTEX).via === 'source', `bare cortex edge: ${JSON.stringify(r)}`);
    assert(cx('aimeat-charts') && cx('aimeat-charts').pinned === '1.1.2', `pinned cortex edge: ${JSON.stringify(r)}`);
    assert(cx('declared-cx') && cx('declared-cx').via === 'manifest', `declared cortex edge: ${JSON.stringify(r)}`);
    assert(ex(EXT) && ex(EXT).pinned === null, `bare extension edge: ${JSON.stringify(r)}`);
    assert(ex('other-ext') && ex('other-ext').pinned === '2.0.0', `pinned extension edge: ${JSON.stringify(r)}`);
});

await test('the extension and cortex lists carry used_by, the app list carries requires', async () => {
    const { body: ext } = await json('/v1/extensions');
    // The extension itself need not be installed for the map to know who calls it; the list only
    // shows installed ones, so read the map's answer through the dependencies door as well.
    const { body: d } = await json(`/v1/dependencies?extension=${EXT}`, auth(tokenA));
    assert(d.data.used_by.apps_total === 1 && d.data.used_by.apps[0].owner === ownerA && d.data.used_by.apps[0].filename === APP, `extension used_by: ${JSON.stringify(d.data)}`);
    assert(d.data.used_by.cortexes.length === 1, 'cortex dependant missing');
    assert(Array.isArray(ext.data.extensions) && ext.data.extensions.every((e: any) => 'used_by' in e && 'installedBy' in e), 'extension list rows lack used_by/installedBy');
    const { body: cx } = await json('/v1/cortex', auth(tokenA));
    const row = cx.data.extensions.find((e: any) => e.name === CORTEX);
    assert(row && row.used_by.apps === 1 && row.used_by.app_names[0] === `${ownerA}/${APP}`, `cortex list used_by: ${JSON.stringify(row?.used_by)}`);
    const { body: apps } = await json(`/v1/apps?q=Dep%20app`, auth(tokenA));
    const app = apps.data.apps.find((a: any) => a.filename === APP && a.owner === ownerA);
    assert(app && app.requires.extensions.some((e: any) => e.name === EXT) && app.requires.cortex.some((c: any) => c.name === CORTEX), `app list requires: ${JSON.stringify(app?.requires)}`);
});

await test('the whole map lists what exists and who uses it', async () => {
    const { body } = await json('/v1/dependencies', auth(tokenA));
    const e = body.data.extensions.find((x: any) => x.name === EXT);
    assert(e && e.apps === 1 && e.cortexes === 1, `whole map extension row: ${JSON.stringify(e)}`);
    assert(body.data.apps.some((a: any) => a.app === `${ownerA}/${APP}`), 'whole map lacks the app');
});

await test('a republish replaces the edges; a cortex upsert replaces its own', async () => {
    const { status } = await json('/v1/apps', auth(tokenA, { method: 'POST', body: JSON.stringify({ filename: APP, content: b64(APP_V2), name: 'Dep app', description: 'uses less', category: 'utility', uses_cortex: [] }) }));
    assert(status === 201 || status === 200, `republish ${status}`);
    const { body: d } = await json(`/v1/dependencies?app=${ownerA}/${APP}`, auth(tokenA));
    assert(d.data.requires.cortex.length === 0, `stale cortex edges survived: ${JSON.stringify(d.data.requires)}`);
    assert(d.data.requires.extensions.length === 1 && d.data.requires.extensions[0].pinned === '1.0.0', `republished extension edge: ${JSON.stringify(d.data.requires)}`);
    const up = await json(`/v1/cortex/${CORTEX}`, auth(tokenA, { method: 'PUT', body: JSON.stringify({ manifest: CORTEX_MANIFEST(ownerA, '1.1.0'), libs: { 'dep.js': LIB_V2 } }) }));
    assert(up.status === 200, `upsert ${up.status}: ${JSON.stringify(up.body).slice(0, 200)}`);
    const { body: d2 } = await json(`/v1/dependencies?extension=${EXT}`, auth(tokenA));
    assert(d2.data.used_by.cortexes.length === 0, `cortex edge survived the upsert: ${JSON.stringify(d2.data.used_by)}`);
});

await test('a parked app is counted for a stranger and named only to its owner', async () => {
    const { status } = await json('/v1/apps', auth(tokenB, { method: 'POST', body: JSON.stringify({ filename: PARKED_APP, content: b64(APP_V1), name: 'Parked dep', description: 'private', category: 'utility', parked: true }) }));
    assert(status === 201 || status === 200, `publish parked ${status}`);
    const parkedNow = await json(`/v1/apps/${PARKED_APP}`, auth(tokenB, { method: 'PATCH', body: JSON.stringify({ parked: true }) }));
    assert(parkedNow.status === 200, `park ${parkedNow.status}: ${JSON.stringify(parkedNow.body).slice(0, 160)}`);
    const { body: mine } = await json(`/v1/dependencies?extension=${EXT}`, auth(tokenB));
    const { body: theirs } = await json(`/v1/dependencies?extension=${EXT}`, auth(tokenA));
    assert(mine.data.used_by.apps.some((a: any) => a.owner === ownerB), `owner cannot see own parked dependant: ${JSON.stringify(mine.data.used_by)}`);
    assert(theirs.data.used_by.apps_total >= 2, `stranger count lost the parked app: ${JSON.stringify(theirs.data.used_by)}`);
    assert(!theirs.data.used_by.apps.some((a: any) => a.owner === ownerB), `stranger was handed a parked app's name: ${JSON.stringify(theirs.data.used_by)}`);
    // Feature-list audit row 113: ?app= answered a parked app's requirements to anyone signed in.
    const strangerApp = await json(`/v1/dependencies?app=${ownerB}/${PARKED_APP}`, auth(tokenA));
    // Another owner's refused read answers as a missing record, and the owner's own read below is the positive control.
    expectHiddenFromOther(strangerApp, 'another owner reading a parked app\'s requirements');
    assert(!strangerApp.body?.data?.requires, `a stranger read a parked app's requirements: ${JSON.stringify(strangerApp.body?.data)}`);
    const ownerApp = await json(`/v1/dependencies?app=${ownerB}/${PARKED_APP}`, auth(tokenB));
    assert(ownerApp.status === 200 && typeof ownerApp.body?.data?.requires === 'object' && ownerApp.body.data.requires !== null, `the owner reads their parked app's requirements: ${ownerApp.status}`);
});

await test('a library pack an app includes is an edge too: ?pack=, requires.packs and the pack index used_by', async () => {
    const src = `<!DOCTYPE html><html><head><script src="/v1/libs/aimeat-auth.js"></script><script src="https://example.test/lib/chartjs@4.js"></script></head><body></body></html>`;
    const pub = await json('/v1/apps', auth(tokenA, { method: 'POST', body: JSON.stringify({ filename: 'dep-pack.html', content: b64(src), name: 'Dep pack app', description: 'includes packs', category: 'utility' }) }));
    assert(pub.status === 201 || pub.status === 200, `publish ${pub.status}: ${JSON.stringify(pub.body).slice(0, 200)}`);
    const { body: d } = await json(`/v1/dependencies?pack=aimeat-auth`, auth(tokenA));
    assert(d.data.pack === 'aimeat-auth' && d.data.used_by.apps.some((a: any) => a.owner === ownerA && a.filename === 'dep-pack.html'), `?pack= used_by: ${JSON.stringify(d.data)}`);
    const { body: r } = await json(`/v1/dependencies?app=${ownerA}/dep-pack.html`, auth(tokenA));
    const packs = r.data.requires.packs.map((p: any) => p.name).sort();
    assert(packs.join(',') === 'aimeat-auth,chartjs', `requires.packs: ${JSON.stringify(r.data.requires)}`);
    const { body: idx } = await json('/v1/library-packs');
    const chart = idx.data.packs.find((p: any) => p.id === 'chartjs');
    assert(chart && chart.used_by.apps >= 1 && chart.used_by.app_names.includes(`${ownerA}/dep-pack.html`), `pack index used_by: ${JSON.stringify(chart?.used_by)}`);
    const del = await json('/v1/apps/dep-pack.html', auth(tokenA, { method: 'DELETE' }));
    assert(del.status === 200, `delete ${del.status}`);
    const { body: after } = await json(`/v1/dependencies?pack=chartjs`, auth(tokenA));
    assert(!after.data.used_by.apps.some((a: any) => a.filename === 'dep-pack.html'), 'deleted app still listed under the pack');
});

// 2026-12-19: the row-space library had no pack, and the packs whose include line is an inline
// script (ffmpeg-core, pdfjs, yaml) had no path to match, so the pack index answered 0 apps for
// libraries that published apps load.
await test('aimeat-rows and a pack loaded from an inline script are edges, and a page that only names them in its text is not', async () => {
    const src = `<!DOCTYPE html><html><head><script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-rows.js"></script></head><body>
<script type="module">const su=\`0.12.6\`,cu=\`/lib/ffmpeg-core@\${su}\`;window.loadCore=()=>import(\`\${cu}/ffmpeg-core.js\`);</script>
<script type="module">window.readPdf=()=>import("/lib/pdfjs@6/pdf.min.mjs");</script></body></html>`;
    const pub = await json('/v1/apps', auth(tokenA, { method: 'POST', body: JSON.stringify({ filename: 'dep-rows.html', content: b64(src), name: 'Dep rows app', description: 'loads the row library and two packs from inline scripts', category: 'utility' }) }));
    assert(pub.status === 201 || pub.status === 200, `publish ${pub.status}: ${JSON.stringify(pub.body).slice(0, 200)}`);
    const { body: r } = await json(`/v1/dependencies?app=${ownerA}/dep-rows.html`, auth(tokenA));
    const packs = r.data.requires.packs.map((p: any) => p.name).sort();
    assert(packs.join(',') === 'aimeat-auth,aimeat-rows,ffmpeg-core,pdfjs', `requires.packs: ${JSON.stringify(r.data.requires)}`);
    const { body: idx } = await json('/v1/library-packs');
    for (const id of ['aimeat-rows', 'ffmpeg-core', 'pdfjs']) {
        const pack = idx.data.packs.find((p: any) => p.id === id);
        assert(pack && pack.used_by.apps >= 1 && pack.used_by.app_names.includes(`${ownerA}/dep-rows.html`), `pack index used_by of ${id}: ${JSON.stringify(pack?.used_by)}`);
    }
    const { body: libs } = await json('/v1/libs');
    assert(libs.libraries.some((l: any) => l.name === 'aimeat-rows' && l.url === '/v1/libs/aimeat-rows.js'), 'GET /v1/libs does not list aimeat-rows');

    // The failure mode: the names in a paragraph are not a load.
    const prose = `<!DOCTYPE html><html><head><script src="/v1/libs/aimeat-auth.js"></script></head><body><p>This page explains ffmpeg, pdf.js and the aimeat-rows library, and loads none of them.</p></body></html>`;
    const pub2 = await json('/v1/apps', auth(tokenA, { method: 'POST', body: JSON.stringify({ filename: 'dep-prose.html', content: b64(prose), name: 'Dep prose app', description: 'names libraries in its text only', category: 'utility' }) }));
    assert(pub2.status === 201 || pub2.status === 200, `publish prose ${pub2.status}: ${JSON.stringify(pub2.body).slice(0, 200)}`);
    const { body: r2 } = await json(`/v1/dependencies?app=${ownerA}/dep-prose.html`, auth(tokenA));
    assert(r2.data.requires.packs.map((p: any) => p.name).join(',') === 'aimeat-auth', `a page that loads only auth: ${JSON.stringify(r2.data.requires.packs)}`);

    for (const f of ['dep-rows.html', 'dep-prose.html']) {
        const del = await json(`/v1/apps/${f}`, auth(tokenA, { method: 'DELETE' }));
        assert(del.status === 200, `delete ${f} ${del.status}`);
    }
    const { body: after } = await json(`/v1/dependencies?pack=aimeat-rows`, auth(tokenA));
    assert(!after.data.used_by.apps.some((a: any) => a.filename === 'dep-rows.html'), 'deleted app still listed under aimeat-rows');
});

// 2026-12-19: the pack index counted the apps that load a library and never the apps that do the
// same in their own code, which is the number that says whether a builder finds the library.
await test('an app that prints by hand is counted under aimeat-print as by hand, never as a user, until it loads the library', async () => {
    const page = (libs: string) => `<!DOCTYPE html><html><head><script src="/v1/libs/aimeat-auth.js"></script>${libs}</head><body><button id="p">Print</button>
<script>document.getElementById('p').onclick = function () { window.print(); };</script></body></html>`;
    const publish = (html: string) => json('/v1/apps', auth(tokenA, { method: 'POST', body: JSON.stringify({ filename: 'dep-hand.html', content: b64(html), name: 'Dep hand app', description: 'prints with the browser call', category: 'utility' }) }));
    const printPack = async () => (await json('/v1/library-packs')).body.data.packs.find((p: any) => p.id === 'aimeat-print');
    const mine = `${ownerA}/dep-hand.html`;

    const before = await printPack();
    const pub = await publish(page(''));
    assert(pub.status === 201 || pub.status === 200, `publish ${pub.status}: ${JSON.stringify(pub.body).slice(0, 200)}`);
    const byHand = await printPack();
    assert(byHand.by_hand.apps === before.by_hand.apps + 1 && byHand.by_hand.app_names.includes(mine), `counted as by hand: ${JSON.stringify(byHand.by_hand)}`);
    assert(!byHand.used_by.app_names.includes(mine) && byHand.used_by.apps === before.used_by.apps, `never as a user: ${JSON.stringify(byHand.used_by)}`);
    const one = (await json('/v1/library-packs/aimeat-print')).body.data.pack;
    assert(one.by_hand.app_names.includes(mine), `the library's own answer names it: ${JSON.stringify(one.by_hand)}`);
    // It is not a requirement of the app: the app loads auth and nothing else.
    const { body: r } = await json(`/v1/dependencies?app=${mine}`, auth(tokenA));
    assert(r.data.requires.packs.map((p: any) => p.name).join(',') === 'aimeat-auth', `requires: ${JSON.stringify(r.data.requires.packs)}`);

    // The same app with the library loaded is a user, and no longer by hand.
    const again = await publish(page('<script src="/v1/libs/aimeat-print.js"></script>'));
    assert(again.status === 201 || again.status === 200, `republish ${again.status}`);
    const loaded = await printPack();
    assert(loaded.by_hand.apps === before.by_hand.apps && !loaded.by_hand.app_names.includes(mine), `by hand is gone: ${JSON.stringify(loaded.by_hand)}`);
    assert(loaded.used_by.app_names.includes(mine), `now a user: ${JSON.stringify(loaded.used_by)}`);

    const del = await json('/v1/apps/dep-hand.html', auth(tokenA, { method: 'DELETE' }));
    assert(del.status === 200, `delete ${del.status}`);
    const after = await printPack();
    assert(!after.used_by.app_names.includes(mine) && !after.by_hand.app_names.includes(mine), 'the deleted app is still counted');
});

await test('?app= without a slash → 400', async () => {
    const { status, body } = await json('/v1/dependencies?app=nope', auth(tokenA));
    assert(status === 400 && body.error?.code === 'INVALID_INPUT', `expected 400 INVALID_INPUT, got ${status}`);
});

await test('an app that loads a cortex by its full address counts for that cortex, on its row, on the map and in the question by either name', async () => {
    const FULL_APP = 'dep-full.html';
    const page = `<!DOCTYPE html><html><head><script src="/v1/cortex/${ownerA}/${CORTEX}/libs/dep.js"></script></head><body></body></html>`;
    const usersNow = async () => {
        const { body: cx } = await json('/v1/cortex', auth(tokenA));
        const { body: map } = await json('/v1/dependencies', auth(tokenA));
        const asked = async (n: string) => (await json(`/v1/dependencies?cortex=${encodeURIComponent(n)}`, auth(tokenA))).body.data.used_by.apps_total;
        return [
            cx.data.extensions.find((e: any) => e.name === CORTEX)?.used_by.apps ?? 0,
            map.data.cortexes.find((c: any) => c.name === CORTEX)?.apps ?? 0,
            await asked(CORTEX), await asked(`${ownerA}/${CORTEX}`),
        ];
    };
    const before = await usersNow();
    const pub = await json('/v1/apps', auth(tokenA, { method: 'POST', body: JSON.stringify({ filename: FULL_APP, content: b64(page), name: 'Dep full', description: 'full address', category: 'utility' }) }));
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body).slice(0, 200)}`);
    const during = await usersNow();
    assert(new Set(before).size === 1 && during.every((n, i) => n === before[i] + 1), `one more user in each answer: ${JSON.stringify({ before, during })}`);
    const del = await json(`/v1/apps/${FULL_APP}`, auth(tokenA, { method: 'DELETE' }));
    assert(del.status === 200, `delete ${del.status}`);
    assert(sameJson(await usersNow(), before), 'the count goes with the app');
});

await test('deleting the app and the cortex removes their edges', async () => {
    const del = await json(`/v1/apps/${APP}`, auth(tokenA, { method: 'DELETE' }));
    assert(del.status === 200, `delete app ${del.status}`);
    // The other owner's app goes first: a cortex a published app still loads is refused
    // (409 CORTEX_IN_USE, services/cortex/lifecycle.ts).
    await json(`/v1/apps/${PARKED_APP}`, auth(tokenB, { method: 'DELETE' }));
    const cdel = await json(`/v1/cortex/${CORTEX}`, auth(tokenA, { method: 'DELETE' }));
    assert(cdel.status === 200, `delete cortex ${cdel.status} ${JSON.stringify(cdel.body?.error)}`);
    const { body } = await json(`/v1/dependencies?extension=${EXT}`, auth(tokenA));
    assert(body.data.used_by.apps_total === 0 && body.data.used_by.cortexes.length === 0, `edges survived deletion: ${JSON.stringify(body.data.used_by)}`);
});

console.log('\n' + '─'.repeat(40));
console.log(`Dependency map E2E: ${passed} passed, ${failed} failed of ${passed + failed}`);
if (failed > 0) process.exit(1);
console.log('✅ All dependency-map tests passed!\n');
