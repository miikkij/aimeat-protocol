/**
 * @file aimeat/test/e2e-library-packs.ts
 * @description Library-pack registry E2E — the anti-drift contract of the Library Acceleration
 *   Program. Asserts that (a) the /v1/library-packs index + detail endpoints serve every pack
 *   with a rendered include + ai_doc, (b) every include URL actually resolves 200 on this node,
 *   (c) every demoTemplateId exists in /v1/app-templates, (d) the /v1/libs catalogue is a
 *   subset of the registry's sdk packs, (e) the build-app prompt contains every stable pack id,
 *   (f) cortex-pack versions match the bundled cortex YAML spec.version, and the failure mode
 *   (unknown pack id → 404 NOT_FOUND).
 * @usage registered in test/run-e2e-ci.ts; run via the e2e harness
 *   (cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=library-packs).
 * @version-history
 *   2026-12-29 - aimeat-tour: served at a small part of the kit's size, with its look and its guide.
 *   2026-12-26 - aimeat-calendar is 1.1.0 (a file read in part, long repeats).
 *   2026-12-25 - The bundles are held to lines per kB, not to a size that every new feature passes.
 *   2026-12-24 - aimeat-data holds the data model (50 kB, 90 kB without minifying), and aimeat-print
 *     1.1.0 makes QR codes.
 *   2026-12-20 - aimeat-datafile: served, found by a need, a CSV written and read back with a problem
 *     in Finnish, and another app's backup refused.
 *   2026-12-19 - A served library answers no-cache with an ETag and a 304 to a browser that holds it,
 *     and the bundles ship without spacing, with their names kept.
 *   2026-11-19 - The Classic specification is retired: the pack ids are looked for in the Atelier text
 *     and its platform sections, the frontier caveats in its section `engines`.
 *   2026-11-15 - Audit M160, L067: each frontier pack's caveat is looked for in its own prompt
 *     entry, pixi must be listed, and the demoTemplateId check has a floor.
 *   v1.4.0 - 2026-10-05 - aimeat-validate: served, discoverable, a wrong check digit refused in Finnish.
 *   v1.3.0 - 2026-09-18 - Execute calendar and print APIs, including a malformed ICS refusal.
 *   v1.0.0 — 2026-07-16 — initial (Library Acceleration Program, Phase 1).
 *   v1.1.0 — 2026-07-30 — ffmpeg-core: the loader, its classic-script twin and the fetched 32 MB
 *     wasm are served with the right content-type and an immutable cache. The wasm is checked with
 *     HEAD (no 32 MB transfer) and the failure message names `pnpm vendor:libs`, since a missing
 *     vendored asset is the one way this pack breaks.
 *   v1.2.0 — 2026-09-03 — A deprecated pack names its successor; every pack carries used_by; showcaseUrl; the fi and es overlays.
 */
import { readFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

console.log('\n=== AIMEAT Library Packs E2E Test ===\n');
console.log(`Base: ${BASE}\n`);

let packs: any[] = [];

await test('GET /v1/library-packs returns the pack index', async () => {
  const { status, body } = await json('/v1/library-packs');
  assert(status === 200, `Expected 200, got ${status}`);
  assert(body.ok === true, 'Expected ok: true');
  packs = body.data?.packs ?? [];
  assert(packs.length >= 30, `Expected >= 30 packs, got ${packs.length}`);
  for (const p of packs) {
    assert(typeof p.id === 'string' && p.id.length > 0, 'pack missing id');
    assert(Array.isArray(p.include) && p.include.length > 0, `${p.id}: missing include lines`);
    assert(['sdk', 'cortex', 'vendored', 'bundle'].includes(p.kind), `${p.id}: bad kind ${p.kind}`);
    assert(['preview', 'stable', 'deprecated'].includes(p.status), `${p.id}: bad status ${p.status}`);
    assert(p.include.every((l: string) => !l.includes('{{BASE_URL}}')), `${p.id}: include not rendered`);
  }
});

await test('index filters work (?kind=vendored, ?status=stable)', async () => {
  const { body: v } = await json('/v1/library-packs?kind=vendored');
  assert(v.data.packs.length > 0 && v.data.packs.every((p: any) => p.kind === 'vendored'), 'kind filter broken');
  const { body: s } = await json('/v1/library-packs?status=stable');
  assert(s.data.packs.every((p: any) => p.status === 'stable'), 'status filter broken');
});

await test('?lang=fi localizes capability pack titles', async () => {
  const { body } = await json('/v1/library-packs?lang=fi');
  const styling = body.data.packs.find((p: any) => p.id === 'styling');
  assert(styling && /^Tyylit \(/.test(styling.title), `Expected Finnish title, got "${styling?.title}"`);
});

await test('GET /v1/library-packs/:id returns ai_doc + changelog (rendered)', async () => {
  const { status, body } = await json('/v1/library-packs/chartjs');
  assert(status === 200, `Expected 200, got ${status}`);
  const pack = body.data?.pack;
  assert(typeof pack?.ai_doc === 'string' && pack.ai_doc.length > 100, 'ai_doc missing/too short');
  assert(Array.isArray(pack?.changelog) && pack.changelog.length > 0, 'changelog missing');
  assert(!pack.ai_doc.includes('{{BASE_URL}}'), 'ai_doc not rendered');
  assert(pack.changelog.every((c: any) => c.version && c.date && c.summary), 'changelog entry missing fields');
});

// The ffmpeg core is the one pack whose binary is NOT in git — it is fetched by
// `pnpm vendor:libs` (public/lib/vendored-assets.json). A deploy that skips that step serves 404s
// here, which is indistinguishable from "the app is broken" until someone reads a CSP-free console.
// The include line carries no src="" attribute (it builds blob URLs at runtime), so the generic
// include-URL sweep below cannot see these paths — they are asserted by hand, and the wasm with
// HEAD so the suite does not pull 32 MB.
await test('ffmpeg-core: loader is served as JavaScript, immutable', async () => {
  const res = await fetch(`${BASE}/lib/ffmpeg-core@0.12.6/ffmpeg-core.js`);
  assert(res.status === 200, `ffmpeg-core.js → ${res.status} (run: pnpm vendor:libs)`);
  assert(/javascript/i.test(res.headers.get('content-type') ?? ''), `content-type ${res.headers.get('content-type')}`);
  assert((res.headers.get('cache-control') ?? '').includes('immutable'), `a fully version-pinned path should be immutable, got ${res.headers.get('cache-control')}`);
  const umd = await fetch(`${BASE}/lib/ffmpeg-core@0.12.6/ffmpeg-core.umd.js`, { method: 'HEAD' });
  assert(umd.status === 200, `the classic-script twin is missing → ${umd.status}`);
});

await test('ffmpeg-core: the 32 MB wasm is served as application/wasm, immutable', async () => {
  const res = await fetch(`${BASE}/lib/ffmpeg-core@0.12.6/ffmpeg-core.wasm`, { method: 'HEAD' });
  assert(res.status === 200, `ffmpeg-core.wasm → ${res.status}. It is fetched, not committed: run pnpm vendor:libs`);
  // A wrong type breaks WebAssembly.instantiateStreaming in some paths, and browsers do not guess.
  assert(res.headers.get('content-type') === 'application/wasm', `content-type ${res.headers.get('content-type')}`);
  assert(res.headers.get('content-length') === '32129114', `size ${res.headers.get('content-length')} — expected the pinned 32129114 bytes`);
  assert((res.headers.get('cache-control') ?? '').includes('immutable'), `32 MB must not be refetched per visit, got ${res.headers.get('cache-control')}`);
});

await test('unknown pack id → 404 NOT_FOUND', async () => {
  const { status, body } = await json('/v1/library-packs/no-such-pack');
  assert(status === 404, `Expected 404, got ${status}`);
  assert(body.error?.code === 'NOT_FOUND', `Expected NOT_FOUND, got ${body.error?.code}`);
});

// Since 2026-12-19 every guide starts with when to use the library, when not, and its smallest
// working example, and a long guide is also read as a core and parts (data/library-packs/guide.ts).
await test('a guide starts with when to use the library, and a long one is read as its core and one part', async () => {
  const whole = (await json('/v1/library-packs/aimeat-commerce')).body.data.pack;
  assert(whole.ai_doc.startsWith('USE IT WHEN '), `the guide starts with when to use it: ${whole.ai_doc.slice(0, 80)}`);
  assert(whole.ai_doc.includes('\nNOT WHEN ') && whole.ai_doc.includes('SMALLEST WORKING EXAMPLE:\n```html\n'), 'when not, and the example as a code block');
  assert(/<script src="https?:\/\/[^"]+\/v1\/libs\/aimeat-auth\.js"><\/script>\n<script src="https?:\/\/[^"]+\/v1\/libs\/aimeat-commerce\.js">/.test(whole.ai_doc) && !whole.ai_doc.includes('{{BASE_URL}}'),
    'the example loads what the library needs first, at this node\'s address');
  assert(typeof whole.useWhen === 'string' && typeof whole.notWhen === 'string' && typeof whole.need === 'string', 'the opening is also in fields');
  assert(Array.isArray(whole.guide_parts) && whole.guide_parts.length >= 3, `a long guide names its parts: ${JSON.stringify(whole.guide_parts)}`);

  const core = (await json('/v1/library-packs/aimeat-commerce?view=core')).body.data.pack;
  assert(core.ai_doc.startsWith('USE IT WHEN '), 'the core has the same opening');
  assert(core.ai_doc.length < whole.ai_doc.length / 2, `the core is a fraction of the whole: ${core.ai_doc.length} of ${whole.ai_doc.length}`);
  for (const p of whole.guide_parts) assert(core.ai_doc.includes('- `' + p.id + '`: ' + p.title), `the core lists part ${p.id}`);

  const first = whole.guide_parts[0];
  const part = await json(`/v1/library-packs/aimeat-commerce?part=${first.id}`);
  assert(part.status === 200, `one part: ${part.status}`);
  const text: string = part.body.data.pack.ai_doc;
  assert(text.length <= first.chars + 400 && text.length >= first.chars, `the part alone: ${text.length} for a part of ${first.chars}`);
  assert(whole.ai_doc.includes(text.slice(text.indexOf('\n\n') + 2)), 'the part is the guide\'s own text, unchanged');

  const short = (await json('/v1/library-packs/aimeat-print?view=core')).body.data.pack;
  assert(short.guide_parts.length === 0 && short.ai_doc.startsWith('USE IT WHEN '), 'a short guide is served whole, with the opening');
});

await test('a part the guide does not have → 404 NOT_FOUND that names the parts it has', async () => {
  const parts = (await json('/v1/library-packs/aimeat-commerce')).body.data.pack.guide_parts as Array<{ id: string }>;
  const r = await json('/v1/library-packs/aimeat-commerce?part=no-such-part');
  assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `expected 404 NOT_FOUND, got ${r.status} ${r.body.error?.code}`);
  assert(r.body.error.message.includes(parts[0].id), `the refusal names the parts: ${r.body.error.message}`);
  const none = await json('/v1/library-packs/aimeat-print?part=anything');
  assert(none.status === 404 && /no parts/.test(none.body.error?.message ?? ''), `a guide served whole says so: ${none.status} ${none.body.error?.message}`);
});

await test('every include URL resolves 200 on this node', async () => {
  const urls = new Set<string>();
  for (const p of packs) {
    for (const line of p.include) {
      for (const m of line.matchAll(/(?:src|href)="([^"]+)"/g)) {
        urls.add(m[1]);
      }
    }
  }
  assert(urls.size > 20, `Suspiciously few include URLs (${urls.size})`);
  // Cortex packs are seeded fire-and-forget at boot (service-init → seedBundledCortexes), so on a
  // slower backend (postgres-kysely) their /v1/cortex/... URLs can 404 for the first seconds after
  // the server reports ready. Retry misses briefly instead of racing the seeder.
  let misses: string[] = [];
  for (let attempt = 0; attempt < 15; attempt++) {
    misses = [];
    for (const url of urls) {
      const res = await fetch(url.startsWith('http') ? url : `${BASE}${url}`);
      if (res.status !== 200) misses.push(`${url} → ${res.status}`);
    }
    if (misses.length === 0) break;
    await new Promise(r => setTimeout(r, 1000));
  }
  assert(misses.length === 0, `Include URLs not served: ${misses.join(', ')}`);
});

// A served library is downloaded by every page load of every app. Until 2026-12-19 it answered
// Cache-Control: no-store, so a browser could not keep it and the largest one crossed the network
// whole each time. It now answers no-cache with an ETag: the browser keeps the file and asks whether
// it changed, which is what lets a deploy still reach the next page load.
// The conditional read goes through node:http, as a browser's cache sends it. fetch() cannot ask
// this question: given an If-None-Match of the caller's it adds Cache-Control: no-cache to the
// request (the Fetch standard's no-store mode), and a server rightly answers that with the whole file.
const conditionalGet = (path: string, etag: string) => new Promise<{ status: number; body: string }>((done, fail) => {
  httpGet(`${BASE}${path}`, { headers: { 'If-None-Match': etag } }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => done({ status: res.statusCode ?? 0, body }));
  }).on('error', fail);
});

await test('a served library is kept by the browser and re-read only when it changed', async () => {
  for (const lib of ['aimeat-atelier', 'aimeat-atelier-2', 'aimeat-auth', 'aimeat-header', 'portfolio-standalone']) {
    const first = await fetch(`${BASE}/v1/libs/${lib}.js`);
    assert(first.status === 200, `${lib}: ${first.status}`);
    const cache = first.headers.get('cache-control') ?? '';
    assert(cache === 'no-cache', `${lib}: a browser must be allowed to keep it and made to ask, got "${cache}"`);
    const etag = first.headers.get('etag') ?? '';
    assert(etag.length > 0, `${lib}: no ETag, so nothing to ask with`);
    const whole = await first.text();
    assert(whole.length > 1000, `${lib}: the first answer carries the library`);

    const again = await conditionalGet(`/v1/libs/${lib}.js`, etag);
    assert(again.status === 304, `${lib}: an unchanged library must answer 304, got ${again.status}`);
    assert(again.body.length === 0, `${lib}: a 304 carries no body`);

    const other = await conditionalGet(`/v1/libs/${lib}.js`, '"not-this-version"');
    assert(other.status === 200, `${lib}: a browser holding another version must get the file, got ${other.status}`);
    assert(other.body === whole, `${lib}: and it is the same file the first read gave`);
  }
});

// The bundles ship without spacing and with shortened syntax since 2026-12-19
// (scripts/build-sdk-libs.ts). A bundle rebuilt without that is almost half again as large, and
// nothing else would notice. The names are kept, so a console error still names the library function.
// Lines per kB tell the two builds apart whatever the size: minified, a bundle has under one line per
// ten kB; with its spacing it has over twenty lines per kB. A ceiling in kB went red when a library grew.
await test('the served bundles ship without spacing, and keep their names', async () => {
  for (const lib of ['aimeat-atelier', 'aimeat-atelier-2', 'aimeat-auth', 'aimeat-data']) {
    const src = await (await fetch(`${BASE}/v1/libs/${lib}.js`)).text();
    const kb = Math.round(Buffer.byteLength(src, 'utf8') / 1024);
    const lines = src.split('\n').length;
    assert(kb > 20 && lines < kb, `${lib} has ${lines} lines in ${kb} kB: was it built without minifyWhitespace?`);
  }
  const data = await (await fetch(`${BASE}/v1/libs/aimeat-data.js`)).text();
  assert(/function \w{4,}\(/.test(data) && data.includes('authFetch'), 'the function names are kept in the bundle');
});

await test('every demoTemplateId exists in /v1/app-templates', async () => {
  const { body } = await json('/v1/app-templates');
  const templateIds = new Set((body.data?.templates ?? []).map((t: any) => t.id));
  // A floor first: with the field dropped from the index the check below runs over an empty set.
  const withDemo = packs.filter(p => p.demoTemplateId);
  assert(withDemo.length >= 10, `expected >= 10 packs with a demoTemplateId, got ${withDemo.length}`);
  const misses = packs.filter(p => p.demoTemplateId && !templateIds.has(p.demoTemplateId));
  assert(misses.length === 0, `Missing demo templates: ${misses.map(p => `${p.id}→${p.demoTemplateId}`).join(', ')}`);
});

await test('/v1/libs catalogue names ⊆ registry sdk pack ids (no drift)', async () => {
  const res = await fetch(`${BASE}/v1/libs`);
  const body = await res.json() as any;
  const sdkIds = new Set(packs.filter(p => p.kind === 'sdk').map(p => p.id));
  const strays = (body.libraries ?? []).filter((l: any) => !sdkIds.has(l.name));
  assert((body.libraries ?? []).length > 0, '/v1/libs returned no libraries');
  assert(strays.length === 0, `Catalogue entries not in registry: ${strays.map((l: any) => l.name).join(', ')}`);
  assert(body.packs_index === '/v1/library-packs', 'packs_index pointer missing');
});

// ?part=<id> on the whole-text address used to be ignored: the reader got the whole specification
// and took it for the part. It is now the same answer as …/sections/<id>.
await test('?part on the Atelier specification answers that one part, and an unknown part is a 404 naming the ids', async () => {
  const bySection = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/engines?format=txt`).then(r => r.text());
  const byQuery = await fetch(`${BASE}/v1/prompts/build-app-atelier?part=engines&format=txt`);
  assert(byQuery.status === 200, `?part=engines: ${byQuery.status}`);
  const text = await byQuery.text();
  assert(text === bySection, `?part=engines is ${text.length} characters, the section is ${bySection.length}`);
  const whole = await fetch(`${BASE}/v1/prompts/build-app-atelier?format=txt`).then(r => r.text());
  assert(text.length < whole.length / 2, `the part (${text.length}) is not the whole text (${whole.length})`);

  const asJson = await fetch(`${BASE}/v1/prompts/build-app-atelier?part=engines`).then(r => r.json()) as any;
  assert(asJson.data?.id === 'build-app-atelier/engines' && asJson.data?.prompt === bySection && asJson.data?.body === undefined,
    `the JSON answer is the part: ${JSON.stringify({ id: asJson.data?.id, body: typeof asJson.data?.body })}`);

  const unknown = await fetch(`${BASE}/v1/prompts/build-app-atelier?part=no-such-part`);
  const body = await unknown.json() as any;
  assert(unknown.status === 404 && String(body.error?.message).includes('engines'), `unknown part: ${unknown.status} ${body.error?.message}`);
  // Without the query the address still answers the whole text.
  const plain = await fetch(`${BASE}/v1/prompts/build-app-atelier`).then(r => r.json()) as any;
  assert(plain.data?.id === 'build-app-atelier' && typeof plain.data?.body === 'string', 'the whole text lost its shape');
});

// The Classic build specification carried the pack list until it was retired on 2026-11-19; the
// Atelier specification names the SDK libraries in its own list and the vendored engines in its
// platform section `engines`. The Classic styling pack (daisyUI) is in neither by design.
await test('the Atelier specification names every stable pack id (no drift)', async () => {
  const res = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/engines?format=txt`);
  assert(res.status === 200, `Expected 200 from the engines section, got ${res.status}`);
  // The whole text and every platform section: a library may be named where its use is taught
  // (aimeat-social in data-storage, beside the boards).
  let prompt = await fetch(`${BASE}/v1/prompts/build-app-atelier?format=txt`).then(r => r.text());
  const listed = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections`).then(r => r.json()) as any;
  for (const s of listed.data.sections) {
    prompt += '\n' + await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/${s.id}?format=txt`).then(r => r.text());
  }
  const misses = packs.filter(p => p.status === 'stable' && p.id !== 'styling' && p.kind !== 'cortex' && !prompt.includes(p.id));
  assert(misses.length === 0, `Stable packs missing from the build prompt: ${misses.map(p => p.id).join(', ')}`);
  // Capability-pack plumbing present:
  assert(prompt.includes('/v1/library-packs'), 'prompt does not point AIs at the pack docs endpoint');
});

await test('llms-full.txt carries the generated library table (token substituted)', async () => {
  // The {{LIBRARY_PACKS_TABLE}} token is in the manual; the index links to it rather than
  // reproducing it.
  const res = await fetch(`${BASE}/llms-full.txt`);
  const text = await res.text();
  assert(!text.includes('{{LIBRARY_PACKS_TABLE}}'), 'LIBRARY_PACKS_TABLE token not substituted');
  assert(text.includes('| aimeat-auth |'), 'generated table missing aimeat-auth row');
  assert(text.includes('/v1/library-packs'), 'llms-full.txt does not mention the packs endpoint');
});

await test('bootstrap sdk_libraries derives from the registry', async () => {
  const { body } = await json('/?format=json');
  const app = body.data?.for_ai_assistants?.paths?.build_an_app?.app_building;
  assert(Array.isArray(app?.sdk_libraries) && app.sdk_libraries.length >= 25, `sdk_libraries missing/short (${app?.sdk_libraries?.length})`);
  assert(app.library_packs_endpoint?.endsWith('/v1/library-packs'), 'library_packs_endpoint missing');
});

await test('cortex pack versions match the bundled cortex YAML spec.version', async () => {
  const bundledDir = resolve(__dirname, '../public/cortex-bundled');
  const mismatches: string[] = [];
  for (const p of packs.filter(x => x.kind === 'cortex')) {
    const yaml = readFileSync(resolve(bundledDir, `${p.id}.yaml`), 'utf-8');
    const m = yaml.match(/^\s*version:\s*"([^"]+)"/m);
    if (!m) { mismatches.push(`${p.id}: no version in YAML`); continue; }
    if (m[1] !== p.version) mismatches.push(`${p.id}: yaml ${m[1]} != registry ${p.version}`);
  }
  assert(mismatches.length === 0, mismatches.join(', '));
});

// ── AI-acceleration tier + per-model proof ledger (tools/aeb/acceleration-tiers.md) ──
await test('modelTier is a valid value; frontier packs carry an apiCaveat', async () => {
  const bad = packs.filter(p => p.modelTier && !['any', 'frontier', 'needs-doc'].includes(p.modelTier));
  assert(bad.length === 0, `Bad modelTier: ${bad.map(p => `${p.id}=${p.modelTier}`).join(', ')}`);
  // A frontier pack is a version-drift trap — it MUST inline the breaking idiom or the warning is toothless.
  const frontierNoCaveat = packs.filter(p => p.modelTier === 'frontier' && !(typeof p.apiCaveat === 'string' && p.apiCaveat.length > 20));
  assert(frontierNoCaveat.length === 0, `frontier packs missing apiCaveat: ${frontierNoCaveat.map(p => p.id).join(', ')}`);
});

await test('proof ledger entries are well-formed (model, verdict, evidence path)', async () => {
  const problems: string[] = [];
  for (const p of packs) {
    if (!p.proofs) continue;
    assert(Array.isArray(p.proofs), `${p.id}: proofs not an array`);
    for (const pr of p.proofs) {
      if (!pr.model || typeof pr.model !== 'string') problems.push(`${p.id}: proof missing model`);
      if (!['pass', 'fail'].includes(pr.verdict)) problems.push(`${p.id}: bad verdict ${pr.verdict}`);
      if (typeof pr.evidence !== 'string' || !pr.evidence.startsWith('tools/aeb/results/')) problems.push(`${p.id}: evidence not a results/ path`);
      if (!pr.date) problems.push(`${p.id}: proof missing date`);
    }
  }
  assert(problems.length === 0, problems.join('; '));
});

await test('detail endpoint exposes modelTier/proofs/apiCaveat for a proven pack', async () => {
  const { body } = await json('/v1/library-packs/pixi');
  const pack = body.data?.pack;
  assert(pack?.modelTier === 'frontier', `pixi modelTier expected frontier, got ${pack?.modelTier}`);
  assert(typeof pack?.apiCaveat === 'string' && /v8/i.test(pack.apiCaveat), 'pixi apiCaveat missing/wrong');
  assert(Array.isArray(pack?.proofs) && pack.proofs.some((pr: any) => pr.model && pr.verdict), 'pixi proofs missing');
});

await test('the engines section inlines the apiCaveat for frontier packs', async () => {
  const res = await fetch(`${BASE}/v1/prompts/build-app-atelier/sections/engines?format=txt`);
  const prompt = await res.text();
  const frontier = packs.filter(p => p.modelTier === 'frontier' && p.apiCaveat);
  // The prompt lists each capability pack as a line '- <id> [tier] — ...', followed by its '⚠ <caveat>'
  // line. The caveat is looked for inside that pack's own entry (up to the next '- ' line), so one
  // warning sign elsewhere in the prompt no longer satisfies every pack.
  const entryOf = (id: string): string | null => {
    const lines = prompt.split('\n');
    const at = lines.findIndex(l => l.startsWith(`- ${id} `));
    if (at < 0) return null;
    const rest = lines.slice(at + 1);
    const end = rest.findIndex(l => l.startsWith('- ') || l.trim() === '');
    return [lines[at], ...(end < 0 ? rest : rest.slice(0, end))].join('\n');
  };
  const listed = frontier.filter(p => entryOf(p.id) !== null);
  assert(listed.some(p => p.id === 'pixi'), `pixi (frontier) is not listed as a capability pack in the prompt; listed: ${listed.map(p => p.id).join(', ')}`);
  const misses = listed.filter(p => !entryOf(p.id)!.includes('⚠ ' + String(p.apiCaveat).slice(0, 40)));
  assert(misses.length === 0, `frontier caveat not inlined in its own prompt entry for: ${misses.map(p => p.id).join(', ')}`);
  // The reliability tier is surfaced to the building AI (not left as API-only metadata).
  assert(/\[frontier\]|\[any\]|\[needs-doc\]/.test(prompt), 'no modelTier tag surfaced in the build prompt');
  assert(/reliability tag from AEB testing/i.test(prompt), 'prompt does not explain the tier tags');
});

// ── Community packs: an ACTIVE + PUBLIC user cortex with a lib component appears in the
// index (scope 'community') and serves its type:prompt content as the ai_doc. ──
await test('community pack: active+public user cortex appears with ai_doc', async () => {
  // Register + login a throwaway owner
  const uname = 'packcomm' + Date.now().toString().slice(-6);
  await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: uname, password: 'PackComm1!', display_name: 'Pack Comm' }) });
  const { body: login } = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: uname, password: 'PackComm1!' }) });
  const tok = login.data?.token || login.data?.jwt;
  assert(!!tok, 'owner login failed');
  const auth = { Authorization: `Bearer ${tok}` };

  const extName = uname + '-greeter';
  const manifest = [
    'apiVersion: cortex.aimeat.org/v1',
    'kind: Extension',
    'metadata:',
    `  name: ${extName}`,
    `  namespace: ${uname}`,
    '  description: "Tiny community greeter lib for the pack test"',
    '  author: e2e',
    '  visibility: public',
    '  tags: [ui]',
    'spec:',
    '  version: "1.0.0"',
    '  license: MIT',
    '  components:',
    '    - type: prompt',
    '      name: greeter-doc',
    '      content: |',
    '        Include: <script src="{{node_url}}/v1/cortex/' + extName + '/libs/' + extName + '.js"></' + 'script>',
    '        API: AIMEAT.greeter.hello(name) -> string greeting.',
    '    - type: lib',
    `      name: ${extName}`,
    `      filename: ${extName}.js`,
    '      exports: [hello]',
    '      api_surface: |',
    '        AIMEAT.greeter.hello(name) -> string',
  ].join('\n');
  const libJs = '(function(A){A.greeter={hello:function(n){return "hello "+n;}};})(window.AIMEAT=window.AIMEAT||{});';

  const { status: inst, body: instBody } = await json('/v1/cortex', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ manifest, libs: { [extName + '.js']: libJs } }),
  });
  assert(inst === 201, `install expected 201, got ${inst}: ${JSON.stringify(instBody.error || instBody).slice(0, 150)}`);
  const { status: act, body: actBody } = await json(`/v1/cortex/${extName}/activate`, { method: 'POST', headers: auth });
  assert(act === 200, `activate expected 200, got ${act}: ${JSON.stringify(actBody.error || actBody).slice(0, 150)}`);

  // Appears in the index with scope community
  const { body: idx } = await json('/v1/library-packs?scope=community');
  const entry = (idx.data?.packs || []).find((p: any) => p.id === extName);
  assert(!!entry, 'community pack missing from index');
  assert(entry.scope === 'community' && entry.status === 'preview', `bad scope/status: ${entry.scope}/${entry.status}`);
  assert(entry.include[0].includes(`/v1/cortex/${extName}/libs/${extName}.js`), 'include line wrong');

  // Detail serves the type:prompt content as ai_doc, with {{node_url}} rendered
  const { status: ds, body: det } = await json(`/v1/library-packs/${extName}`);
  assert(ds === 200, `detail expected 200, got ${ds}`);
  const doc = det.data?.pack?.ai_doc || '';
  assert(doc.includes('AIMEAT.greeter.hello'), 'ai_doc missing prompt content');
  assert(!doc.includes('{{node_url}}'), 'ai_doc not rendered');
  // Node packs unaffected + carry scope node
  const { body: chart } = await json('/v1/library-packs/chartjs');
  assert(chart.data?.pack?.scope === 'node', 'static pack missing scope node');

  // Cleanup so repeated runs stay clean
  await json(`/v1/cortex/${extName}`, { method: 'DELETE', headers: auth });
});

await test('community pack: PRIVATE user cortex does NOT leak into the public index', async () => {
  const uname = 'packpriv' + Date.now().toString().slice(-6);
  await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: uname, password: 'PackPriv1!', display_name: 'Pack Priv' }) });
  const { body: login } = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: uname, password: 'PackPriv1!' }) });
  const tok = login.data?.token || login.data?.jwt;
  const auth = { Authorization: `Bearer ${tok}` };
  const extName = uname + '-secret';
  const manifest = [
    'apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${extName}`,
    `  namespace: ${uname}`, '  description: "private lib"', '  author: e2e', '  visibility: private',
    'spec:', '  version: "1.0.0"', '  license: MIT', '  components:',
    '    - type: lib', `      name: ${extName}`, `      filename: ${extName}.js`,
    '      exports: [x]', '      api_surface: |', '        x()',
  ].join('\n');
  const { status: inst } = await json('/v1/cortex', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ manifest, libs: { [extName + '.js']: '(function(){})();' } }),
  });
  assert(inst === 201, `install expected 201, got ${inst}`);
  await json(`/v1/cortex/${extName}/activate`, { method: 'POST', headers: auth });
  const { body: idx } = await json('/v1/library-packs');
  assert(!(idx.data?.packs || []).some((p: any) => p.id === extName), 'PRIVATE cortex leaked into the public pack index');
  const { status: ds } = await json(`/v1/library-packs/${extName}`);
  assert(ds === 404, `private cortex detail should 404, got ${ds}`);
  await json(`/v1/cortex/${extName}`, { method: 'DELETE', headers: auth });
});

// A32 (E2E test-quality audit). `libpack.proofs.*` is an ordinary public memory prefix, so the
// question is not whether the pack OWNER can attach a proof — e2e-appdev-proofs already covers that
// door — but whether a STRANGER's public record with the same key is served as if it were the
// owner's ledger. It was: the read keyed the map on value.packId, so B's record landed on A's pack
// and, scanned last, replaced A's real ledger. Against the pre-fix source this test fails on the
// first assertion with proven_models ['forged-model-x'].
await test('community pack: a stranger cannot publish proofs onto another owner\'s pack', async () => {
  const aName = 'packown' + Date.now().toString().slice(-6);
  const bName = 'packimp' + Date.now().toString().slice(-6);
  const mk = async (u: string, pw: string) => {
    await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: u, password: pw, display_name: u }) });
    const { body: l } = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: u, password: pw }) });
    const t = l.data?.token || l.data?.jwt;
    assert(!!t, `${u} login failed`);
    return { Authorization: `Bearer ${t}` };
  };
  const aAuth = await mk(aName, 'PackOwn1!');
  const bAuth = await mk(bName, 'PackImp1!');

  const extName = aName + '-lib';
  const manifest = [
    'apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${extName}`,
    `  namespace: ${aName}`, '  description: "owner A community lib"', '  author: e2e',
    '  visibility: public', '  tags: [ui]', 'spec:', '  version: "1.0.0"', '  license: MIT',
    '  components:',
    '    - type: prompt', '      name: doc', '      content: |', '        API: AIMEAT.a.x()',
    '    - type: lib', `      name: ${extName}`, `      filename: ${extName}.js`,
    '      exports: [x]', '      api_surface: |', '        AIMEAT.a.x()',
  ].join('\n');
  const { status: inst } = await json('/v1/cortex', {
    method: 'POST', headers: aAuth,
    body: JSON.stringify({ manifest, libs: { [extName + '.js']: '(function(){})();' } }),
  });
  assert(inst === 201, `A install expected 201, got ${inst}`);
  await json(`/v1/cortex/${extName}/activate`, { method: 'POST', headers: aAuth });

  // B writes the pack's own proof key as a PUBLIC record of their own. The write itself is
  // legitimate — any owner may write their own public memory — which is exactly why the READ has
  // to decide whose ledger it is.
  const { status: wrote } = await json('/v1/memory', {
    method: 'POST', headers: bAuth,
    body: JSON.stringify({
      key: `libpack.proofs.${extName}`,
      value: { packId: extName, proofs: [{ model: 'forged-model-x', verdict: 'pass', evidence: 'none', date: '2026-08-15', selfReported: true }] },
      visibility: 'public',
    }),
  });
  assert(wrote === 201, `B memory write expected 2xx, got ${wrote}`);

  const { body: idx } = await json('/v1/library-packs?scope=community');
  const entry = (idx.data?.packs || []).find((p: any) => p.id === extName);
  assert(!!entry, 'A pack missing from the community index');
  assert(!(entry.proven_models || []).includes('forged-model-x'),
    `a stranger's proof was served on A's pack: proven_models=${JSON.stringify(entry.proven_models)}`);
  assert(!(entry.proofs || []).some((p: any) => p.model === 'forged-model-x'),
    'a stranger\'s proof was served in the pack proofs array');

  const { body: det } = await json(`/v1/library-packs/${extName}`);
  assert(!((det.data?.pack?.proven_models) || []).includes('forged-model-x'),
    'the detail endpoint served the stranger\'s proof');

  // Nor does B take A's pack out of the index.
  const taken = await json(`/v1/cortex/${extName}`, { method: 'DELETE', headers: bAuth });
  assert(taken.status === 403, `a stranger's delete of A's public pack: ${taken.status} ${JSON.stringify(taken.body?.error)}`);
  const { body: kept } = await json(`/v1/library-packs/${extName}`);
  assert(kept.data?.pack?.id === extName, 'the pack is gone after the refused delete');

  await json(`/v1/memory/libpack.proofs.${extName}`, { method: 'DELETE', headers: bAuth });
  await json(`/v1/cortex/${extName}`, { method: 'DELETE', headers: aAuth });
});

await test('a deprecated pack names its successor and every pack says who uses it', async () => {
  const { body } = await json('/v1/library-packs');
  const packs = body.data.packs as any[];
  const three = packs.find(p => p.id === 'three');
  assert(three && three.status === 'deprecated' && three.supersededBy === 'three-world', `three: ${JSON.stringify({ status: three?.status, supersededBy: three?.supersededBy })}`);
  assert(packs.every(p => p.used_by && typeof p.used_by.apps === 'number' && Array.isArray(p.used_by.app_names)), 'a pack lacks used_by');
  const showcased = packs.filter(p => typeof p.showcaseUrl === 'string');
  assert(showcased.length >= 5 && showcased.every(p => /^https:\/\//.test(p.showcaseUrl)), `showcaseUrl: ${showcased.length}`);
  const { body: fi } = await json('/v1/library-packs?lang=fi');
  const auth = (fi.data.packs as any[]).find(p => p.id === 'aimeat-auth');
  assert(auth && /Kirjautuminen/.test(auth.description) && auth.title === 'Auth & session', `fi overlay: ${JSON.stringify({ title: auth?.title, description: auth?.description?.slice(0, 40) })}`);
  const { body: es } = await json('/v1/library-packs?lang=es');
  assert((es.data.packs as any[]).find(p => p.id === 'pixi')?.title === 'PixiJS 8 (2D WebGL)', 'es overlay missing');
});

await test('installing a community pack refuses an anonymous caller', async () => {
  // The pack index and /v1/libs are public reads, and this suite proves that. The write door that
  // PUTS a pack into that index is not public: a community pack is a user cortex installed under
  // an owner's namespace, and the suite above reaches it with a token. Nothing here asked what
  // happens without one, so an index anyone could write to would have passed every assertion.
  const { status } = await json('/v1/cortex', {
    method: 'POST',
    body: JSON.stringify({ manifest: 'apiVersion: cortex.aimeat.org/v1\nkind: Extension\n', libs: {} }),
  });
  assert(status === 401, `anonymous cortex install answered ${status}`);
});

console.log('\n' + '─'.repeat(40));
await test('calendar and print bundles are served, discoverable and callable without a session', async () => {
  const apis: Record<string, any> = {};
  for (const name of ['calendar', 'print']) {
    const res = await fetch(`${BASE}/v1/libs/aimeat-${name}.js`);
    assert(res.status === 200, `${name} bundle status ${res.status}`);
    assert((res.headers.get('content-type') || '').includes('javascript'), `${name} MIME type`);
    const window: Record<string, any> = {};
    runInNewContext(await res.text(), { window, Intl, Date, console, TextEncoder }, { timeout: 5000 });
    const api = window.AIMEAT?.[name];
    apis[name] = api;
    assert(api?.version === { calendar: '1.1.0', print: '1.1.0' }[name], `${name} did not attach its API, or another version: ${api?.version}`);
    const { body } = await json(`/v1/library-packs/aimeat-${name}`);
    assert(body.data?.pack?.ai_doc?.includes(`AIMEAT.${name}`), `${name} has no AI usage guide`);
  }
  const rows = apis.calendar.occurrences([{ id: 'dst', start: '2026-03-23T09:00:00', end: '2026-03-23T10:00:00', timeZone: 'Europe/Helsinki', rrule: 'FREQ=WEEKLY;COUNT=2' }], { from: '2026-03-01T00:00:00Z', to: '2026-04-01T00:00:00Z' });
  assert(rows.length === 2 && rows[1].start === '2026-03-30T06:00:00Z', 'served recurrence lost its timezone');
  let refused = false;
  try { apis.calendar.fromICS('not a calendar'); } catch { refused = true; }
  assert(refused === true, 'invalid ICS was silently accepted');
  assert(typeof apis.print.preview === 'function' && typeof apis.print.prepare === 'function' && typeof apis.print.qr === 'function', 'print methods missing');
  assert(apis.print.templates().includes('calendar'), 'calendar print preset missing');
});
await test('aimeat-validate is served, discoverable and answers per field in the asked language', async () => {
  const res = await fetch(`${BASE}/v1/libs/aimeat-validate.js`);
  assert(res.status === 200, `validate bundle status ${res.status}`);
  assert((res.headers.get('content-type') || '').includes('javascript'), 'validate MIME type');
  const window: Record<string, any> = {};
  runInNewContext(await res.text(), { window, URL, console }, { timeout: 5000 });
  const v = window.AIMEAT?.validate;
  assert(v?.version === '1.0.0', 'validate did not attach its API');
  const { body } = await json('/v1/library-packs/aimeat-validate');
  assert(body.data?.pack?.ai_doc?.includes('AIMEAT.validate'), 'validate has no AI usage guide');
  const schema = { type: 'object', required: ['ytunnus'], properties: { ytunnus: { type: 'string', title: 'Y-tunnus', format: 'fi-business-id' } } };
  const wrong = v.check(schema, { ytunnus: '0737546-3' }, { lang: 'fi' });
  assert(wrong.valid === false && wrong.fields.ytunnus?.params?.reason === 'check', `a wrong check digit was not refused: ${JSON.stringify(wrong)}`);
  assert(/tarkistusnumero/.test(wrong.fields.ytunnus.message), `the Finnish message: ${wrong.fields.ytunnus.message}`);
  assert(v.check(schema, { ytunnus: '0737546-2' }).valid === true, 'a right Business ID was refused');
  assert(v.compile(schema).ready({ ytunnus: '' }, ['ytunnus']) === false, 'an empty required field read as ready');
});
await test('aimeat-datafile is served, found by a need, and writes and reads a CSV the way a spreadsheet does', async () => {
  const res = await fetch(`${BASE}/v1/libs/aimeat-datafile.js`);
  assert(res.status === 200, `datafile bundle status ${res.status}`);
  const window: Record<string, any> = {};
  runInNewContext(await res.text(), { window, URL, console, Intl, TextDecoder, navigator: { language: 'en-US' } }, { timeout: 5000 });
  const f = window.AIMEAT?.datafile;
  assert(f?.version === '1.0.0', 'datafile did not attach its API');
  const { body } = await json('/v1/library-packs/aimeat-datafile');
  assert(body.data?.pack?.ai_doc?.includes('AIMEAT.datafile'), 'datafile has no AI usage guide');
  const need = await json(`/v1/library-packs?need=${encodeURIComponent('export my expenses to Excel as a CSV file')}`);
  assert(need.body.data?.items?.[0]?.id === 'aimeat-datafile', `the need search answered ${JSON.stringify(need.body.data?.items?.map((i: any) => i.id))}`);
  const csv = f.toCsv([{ item: 'Kahvi', price: 1.5, note: '=1+1' }], { separator: ';' });
  assert(csv === 'item;price;note\r\nKahvi;1,5;\'=1+1\r\n', `the CSV: ${JSON.stringify(csv)}`);
  const back = f.parse('\uFEFF' + csv + 'Tee;x;\r\n', { columns: { price: 'number' }, lang: 'fi' });
  assert(back.rows[0].price === 1.5 && back.good.length === 1, `the read-back: ${JSON.stringify(back.rows)}`);
  assert(back.errors[0]?.message === 'Rivi 3: price ei ole luku (x).', `the Finnish problem: ${JSON.stringify(back.errors)}`);
  const other = f.parse(f.toJson([], { app: 'notes' }), { app: 'expenses' });
  assert(other.ok === false && other.errors[0].code === 'wrongApp', 'a backup of another app was taken in');
});
await test('aimeat-tour is served a small part of the kit\'s size, with its look and its guide', async () => {
  // The node's own pages load it for their guided tours: the whole kit kept a slow phone waiting over four seconds.
  const [tour, kit, css] = await Promise.all([
    fetch(`${BASE}/v1/libs/aimeat-tour.js`), fetch(`${BASE}/v1/libs/aimeat-atelier.js`), fetch(`${BASE}/lib/aimeat-atelier/tour.css`),
  ]);
  assert(tour.status === 200 && kit.status === 200 && css.status === 200, `status: tour ${tour.status}, kit ${kit.status}, css ${css.status}`);
  const [tourText, kitText] = await Promise.all([tour.text(), kit.text()]);
  assert(tourText.length * 10 < kitText.length, `the tour (${tourText.length}) is not a small part of the kit (${kitText.length})`);
  const store: Record<string, string> = {};
  const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } };
  const document = { documentElement: { lang: 'en', getAttribute: () => null }, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, cookie: '' };
  const location = { search: '', pathname: '/', hostname: 'node.example' };
  const navigator = { language: 'en-US', languages: ['en-US'] };
  const window: Record<string, any> = { localStorage, document, location, navigator, addEventListener: () => {} };
  runInNewContext(tourText, { window, console, URL, Intl, navigator, localStorage, document, location, addEventListener: () => {}, setTimeout, clearTimeout }, { timeout: 5000 });
  assert(window.AIMEAT?.tour?.version === '1.0.0' && typeof window.AIMEAT.tour.tour === 'function', 'the tour library attached no AIMEAT.tour');
  assert(typeof window.AIMEAT.tour.i18n?.setLang === 'function', 'the tour library gives no way to set its language');
  const { body } = await json('/v1/library-packs/aimeat-tour');
  assert(body.data?.pack?.ai_doc?.includes('AIMEAT.tour'), 'aimeat-tour has no AI usage guide');
  const missing = await fetch(`${BASE}/v1/libs/aimeat-tours.js`);
  assert(missing.status === 404, `a library that does not exist answered ${missing.status}`);
});
finish();
