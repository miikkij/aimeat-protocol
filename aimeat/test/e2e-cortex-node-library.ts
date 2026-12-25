/**
 * @file test/e2e-cortex-node-library.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A third-party library the operator adds to the running node (services/cortex/library.ts),
 *   run to the step that delivers: an app's own request for each file.
 *
 *   The operator installs a library with an entry script, a stylesheet and a WebAssembly module,
 *   its licence and its AI guide, on the node's own shelf. Each file is then fetched with no
 *   credential, as a script tag or a fetch from an app does, and must come back with the content
 *   type of its kind and the exact bytes. The pack index lists the library on the node's shelf with
 *   its licence facts, its files and the apps that load it. A new version serves at the bare address
 *   while the earlier one stays at its pinned address, and a kept version takes no other bytes.
 *
 *   The refusals: another owner asking for the node's shelf (403, and nothing installed), a file
 *   past the cortex size ceiling for an ordinary cortex (413) where the operator's shelf library of
 *   the same size installs, a binary file that is not base64 (400), and other bytes under a kept
 *   version (409), each followed by a read that shows nothing changed.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=cortex-node-library
 * @version-history
 *   2026-12-26 — A PUT to a name another account holds makes the caller's own `<account>/<name>`; it was 403.
 *   v1.1.0 — 2026-12-19 — The same manifest as a package part: refused to another owner with nothing
 *     installed, and installed for the operator (change-prover run of 2026-12-19).
 *   v1.0.0 — 2026-12-19 — Initial (wish-kirjastojen-hallinta-operaattorin-valikosta).
 */
import { ZipArchive } from 'archiver';
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

const stamp = Date.now() % 1000000;
const operatorName = `libop${stamp}`;
const makerName = `libmaker${stamp}`;
const LIB = `shelfdemo-v1-${stamp}`;
const OWN = `owndemo-${stamp}`;
const APP = 'shelf-reader.html';

let operatorToken = '';
let makerToken = '';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** The smallest WebAssembly module: the magic number and version 1. */
const WASM_V1 = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
/** The same module with one empty custom section, so a second version has other bytes. */
const WASM_V2 = Buffer.concat([WASM_V1, Buffer.from([0x00, 0x02, 0x01, 0x78])]);

const SCRIPT_V1 = 'window.ShelfDemo = { hello: function () { return "one"; } };';
const SCRIPT_V2 = 'window.ShelfDemo = { hello: function () { return "two"; } };';
const SHEET = '.shelf-demo { color: rebeccapurple; }';

/** The library's manifest. `shelf` is left out for an ordinary cortex. */
const manifest = (name: string, namespace: string, version: string, opts: { shelf?: boolean; assets?: boolean } = {}) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: ${namespace}
  description: A demo chart library, for the node library suite.
  author: Example Authors
  visibility: public
  tags: [visualization]
spec:
  version: "${version}"
  license: MIT
  copyright: Example Authors
  source: https://example.test/shelfdemo
${opts.shelf ? '  shelf: node\n' : ''}  components:
    - type: prompt
      name: guide
      content: |
        Load the script and call window.ShelfDemo.hello(). It returns a word.
    - type: lib
      name: shelfdemo
      filename: shelfdemo.js
      exports: [hello]
      api_surface: "ShelfDemo.hello() -> string"
${opts.assets === false ? '' : `    - type: lib
      name: sheet
      filename: shelfdemo.css
      asset: true
    - type: lib
      name: core
      filename: core.wasm
      asset: true
`}`;

const libsOf = (script: string, wasm: Buffer) => ({ 'shelfdemo.js': script, 'shelfdemo.css': SHEET, 'core.wasm': wasm.toString('base64') });

/** One file as an app's page asks for it: no credential. */
async function fetchFile(name: string, file: string): Promise<{ status: number; type: string; cache: string; bytes: Buffer }> {
    const res = await fetch(`${BASE}/v1/cortex/${encodeURIComponent(name)}/libs/${file}`);
    return { status: res.status, type: res.headers.get('content-type') ?? '', cache: res.headers.get('cache-control') ?? '', bytes: Buffer.from(await res.arrayBuffer()) };
}

/** The names in an answer of GET /v1/cortex. */
const installedNames = (res: { body: any }): string[] => ((res.body?.data?.extensions ?? []) as any[]).map(e => e.name);

const packOf = async (id: string, query = '') => {
    const { body } = await json(`/v1/library-packs${query}`);
    return (body.data.packs as any[]).find(p => p.id === id);
};

function makeZip(entries: { name: string; data: string | Buffer }[]): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const a = new ZipArchive({ zlib: { level: 9 } });
        const chunks: Buffer[] = [];
        a.on('data', (c: Buffer) => chunks.push(c));
        a.on('end', () => resolve(Buffer.concat(chunks)));
        a.on('error', reject);
        for (const e of entries) a.append(e.data, { name: e.name });
        a.finalize();
    });
}

console.log('\n🧪 A library the operator adds to the running node\n');

await test('setup: the operator and another owner', async () => {
    operatorToken = (await registerOwner(BASE, operatorName)).token;
    makerToken = (await registerOwner(BASE, makerName)).token;
    const roles = (tok: string) => JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()).roles as string[];
    assert(roles(operatorToken).includes('operator'), 'the first owner is the operator');
    assert(!roles(makerToken).includes('operator'), 'the second is not');
});

await test('another owner asking for the node\'s shelf is refused, and nothing is installed', async () => {
    const res = await json('/v1/cortex', { method: 'POST', headers: auth(makerToken), body: JSON.stringify({ manifest: manifest(OWN, makerName, '1.0.0', { shelf: true }), libs: libsOf(SCRIPT_V1, WASM_V1) }) });
    expectRefusal(res, 403, 'FORBIDDEN');
    assert(/shelf/.test(res.body.error.message), `the refusal names the field: ${res.body.error.message}`);
    const list = await json('/v1/cortex', { headers: auth(makerToken) });
    assert(list.status === 200 && !installedNames(list).includes(OWN), `nothing was installed: ${list.status} ${installedNames(list).join(',')}`);
    assert((await fetchFile(OWN, 'shelfdemo.js')).status === 404, 'no file serves under the refused name');
});

await test('a binary file that is not base64 is refused by name, and nothing is installed', async () => {
    const res = await json('/v1/cortex', { method: 'POST', headers: auth(operatorToken), body: JSON.stringify({ manifest: manifest(LIB, operatorName, '1.0.0', { shelf: true }), libs: { ...libsOf(SCRIPT_V1, WASM_V1), 'core.wasm': 'not base64 at all!' } }) });
    expectRefusal(res, 400, 'INVALID_MANIFEST');
    assert(JSON.stringify(res.body.error).includes('core.wasm'), `the refusal names the file: ${JSON.stringify(res.body.error).slice(0, 300)}`);
    const list = await json('/v1/cortex', { headers: auth(operatorToken) });
    assert(list.status === 200 && !installedNames(list).includes(LIB), `nothing was installed: ${list.status}`);
});

await test('the operator adds the library: a script, a stylesheet and a WebAssembly module', async () => {
    const res = await json('/v1/cortex', { method: 'POST', headers: auth(operatorToken), body: JSON.stringify({ manifest: manifest(LIB, operatorName, '1.0.0', { shelf: true }), libs: libsOf(SCRIPT_V1, WASM_V1) }) });
    assert(res.status === 201, `install: ${res.status} ${JSON.stringify(res.body.error)}`);
    assert(res.body.data.visibility === 'public', `the operator in person installs it public: ${res.body.data.visibility}`);
    assert(Object.keys(res.body.data.lib_urls).length === 3, `three file addresses: ${JSON.stringify(res.body.data.lib_urls)}`);
    const act = await json(`/v1/cortex/${encodeURIComponent(LIB)}/activate`, { method: 'POST', headers: auth(operatorToken) });
    assert(act.status === 200, `activate: ${act.status} ${JSON.stringify(act.body.error)}`);
});

await test('each file comes back, with no credential, as its kind and with its exact bytes', async () => {
    const js = await fetchFile(LIB, 'shelfdemo.js');
    assert(js.status === 200 && js.type.startsWith('application/javascript'), `script: ${js.status} ${js.type}`);
    assert(js.bytes.toString('utf8') === SCRIPT_V1, 'the script is the one sent');
    const css = await fetchFile(LIB, 'shelfdemo.css');
    assert(css.status === 200 && css.type.startsWith('text/css'), `stylesheet: ${css.status} ${css.type}`);
    assert(css.bytes.toString('utf8') === SHEET, 'the stylesheet is the one sent');
    const wasm = await fetchFile(LIB, 'core.wasm');
    assert(wasm.status === 200 && wasm.type === 'application/wasm', `module: ${wasm.status} ${wasm.type}`);
    assert(wasm.bytes.equals(WASM_V1), `the module's bytes are the ones sent, not their base64 text: ${wasm.bytes.toString('hex')}`);
    // The bytes are a module a browser can compile.
    // (The test's type settings carry no WebAssembly value, so it is read off the global.)
    const wa = (globalThis as unknown as { WebAssembly: { validate(bytes: Uint8Array): boolean } }).WebAssembly;
    assert(wa.validate(wasm.bytes), 'the served bytes are a valid WebAssembly module');
});

await test('the pack index lists it on the node\'s shelf with its licence, its files and its guide', async () => {
    const pack = await packOf(LIB);
    assert(!!pack, 'the library is in GET /v1/library-packs');
    assert(pack.scope === 'node' && pack.added === true, `on the node's shelf, marked added: ${pack.scope} ${pack.added}`);
    assert(pack.license === 'MIT' && pack.copyright === 'Example Authors' && pack.source_url === 'https://example.test/shelfdemo' && pack.licence_status === 'declared',
        `licence facts: ${JSON.stringify({ l: pack.license, c: pack.copyright, s: pack.source_url, st: pack.licence_status })}`);
    assert(pack.files.length === 3 && pack.files[0].filename === 'shelfdemo.js' && pack.files[0].asset === false, `the entry script first: ${JSON.stringify(pack.files)}`);
    assert(pack.files.some((f: any) => f.filename === 'core.wasm' && f.asset === true && f.content_type === 'application/wasm'), 'the module is listed as an asset');
    assert(pack.include.length === 2 && pack.include[0].includes('rel="stylesheet"') && pack.include[0].includes('shelfdemo.css') && pack.include[1].includes('shelfdemo.js'),
        `the include lines link the stylesheet, then the script: ${JSON.stringify(pack.include)}`);
    assert(pack.exports.join() === 'hello' && pack.apiSurface === 'hello', `the row names what the script adds to the page: ${JSON.stringify({ e: pack.exports, a: pack.apiSurface })}`);
    assert(!(await packOf(LIB, '?scope=community')), 'it is not listed as a community pack');

    const { status, body } = await json(`/v1/library-packs/${encodeURIComponent(LIB)}`);
    assert(status === 200 && body.data.pack.ai_doc.includes('ShelfDemo.hello()'), `the detail carries the AI guide: ${status}`);
    assert(body.data.pack.versions.length === 1 && body.data.pack.versions[0].version === '1.0.0', `one kept version: ${JSON.stringify(body.data.pack.versions)}`);
});

await test('an ordinary cortex stays a community pack, and keeps the cortex size ceiling the shelf library is not held to', async () => {
    const big = 'window.Big = "' + 'x'.repeat(600 * 1024) + '";';
    const tooBig = await json('/v1/cortex', { method: 'POST', headers: auth(makerToken), body: JSON.stringify({ manifest: manifest(OWN, makerName, '1.0.0', { assets: false }), libs: { 'shelfdemo.js': big } }) });
    expectRefusal(tooBig, 413, 'QUOTA_EXCEEDED');
    assert((await json(`/v1/cortex/${encodeURIComponent(OWN)}`, { headers: auth(makerToken) })).status === 404, 'the refused cortex is not there');

    const own = await json('/v1/cortex', { method: 'POST', headers: auth(makerToken), body: JSON.stringify({ manifest: manifest(OWN, makerName, '1.0.0', { assets: false }), libs: { 'shelfdemo.js': SCRIPT_V1 } }) });
    assert(own.status === 201, `an ordinary cortex installs: ${own.status} ${JSON.stringify(own.body.error)}`);
    await json(`/v1/cortex/${encodeURIComponent(OWN)}/activate`, { method: 'POST', headers: auth(makerToken) });
    const pack = await packOf(OWN);
    assert(!!pack && pack.scope === 'community' && pack.added === undefined, `a community pack, not the node's shelf: ${JSON.stringify({ s: pack?.scope, a: pack?.added })}`);

    // The same 600 kB as a new version of the operator's shelf library: the node's file size bounds it.
    const up = await json(`/v1/cortex/${encodeURIComponent(LIB)}`, { method: 'PUT', headers: auth(operatorToken), body: JSON.stringify({ manifest: manifest(LIB, operatorName, '1.0.1', { shelf: true }), libs: { ...libsOf(SCRIPT_V1, WASM_V1), 'shelfdemo.js': big } }) });
    assert(up.status === 200, `the shelf library takes the larger file: ${up.status} ${JSON.stringify(up.body.error)}`);
    assert((await fetchFile(LIB, 'shelfdemo.js')).bytes.length === big.length, 'and serves it whole');
});

await test('a new version serves at the bare address, and the earlier one stays at its pinned address', async () => {
    const up = await json(`/v1/cortex/${encodeURIComponent(LIB)}`, { method: 'PUT', headers: auth(operatorToken), body: JSON.stringify({ manifest: manifest(LIB, operatorName, '1.1.0', { shelf: true }), libs: libsOf(SCRIPT_V2, WASM_V2) }) });
    assert(up.status === 200, `update: ${up.status} ${JSON.stringify(up.body.error)}`);
    assert((await fetchFile(LIB, 'shelfdemo.js')).bytes.toString('utf8') === SCRIPT_V2, 'the bare address serves the new script');
    assert((await fetchFile(LIB, 'core.wasm')).bytes.equals(WASM_V2), 'and the new module');
    const pinnedJs = await fetchFile(`${LIB}@1.0.0`, 'shelfdemo.js');
    assert(pinnedJs.status === 200 && pinnedJs.bytes.toString('utf8') === SCRIPT_V1 && /immutable/.test(pinnedJs.cache), `the pinned address serves the first script for good: ${pinnedJs.status} ${pinnedJs.cache}`);
    const pinnedWasm = await fetchFile(`${LIB}@1.0.0`, 'core.wasm');
    assert(pinnedWasm.type === 'application/wasm' && pinnedWasm.bytes.equals(WASM_V1), 'and the first module, as bytes');
    const { body } = await json(`/v1/library-packs/${encodeURIComponent(LIB)}`);
    assert(body.data.pack.version === '1.1.0' && body.data.pack.versions.map((v: any) => v.version).includes('1.0.0'), `the index names the new version and keeps the old: ${JSON.stringify(body.data.pack.versions)}`);
});

await test('a kept version takes no other bytes, and still serves what it held', async () => {
    const again = await json(`/v1/cortex/${encodeURIComponent(LIB)}`, { method: 'PUT', headers: auth(operatorToken), body: JSON.stringify({ manifest: manifest(LIB, operatorName, '1.1.0', { shelf: true }), libs: libsOf(SCRIPT_V1, WASM_V1) }) });
    expectRefusal(again, 409, 'VERSION_EXISTS');
    assert((await fetchFile(LIB, 'shelfdemo.js')).bytes.toString('utf8') === SCRIPT_V2, 'the bare address still serves version 1.1.0');
    assert((await fetchFile(LIB, 'core.wasm')).bytes.equals(WASM_V2), 'and its module');
});

await test('another owner cannot update the operator\'s library, and it serves as before', async () => {
    const res = await json(`/v1/cortex/${encodeURIComponent(LIB)}`, { method: 'PUT', headers: auth(makerToken), body: JSON.stringify({ manifest: manifest(LIB, makerName, '9.0.0', { assets: false }), libs: { 'shelfdemo.js': 'window.Evil = 1;' } }) });
    // The other owner gets a cortex of their own under their account's name, off the node's shelf.
    const own = `${makerName}/${LIB}`;
    assert(res.status === 201 && res.body.data.name === own, `the other owner's PUT: ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
    assert((await fetchFile(LIB, 'shelfdemo.js')).bytes.toString('utf8') === SCRIPT_V2, 'the operator\'s script is still the one served');
    // Removed again, so the app published below loads the operator's library.
    const del = await json(`/v1/cortex/${encodeURIComponent(own)}`, { method: 'DELETE', headers: auth(makerToken) });
    assert(del.status === 200, `the other owner's own is removed: ${del.status}`);
});

await test('a ZIP upload takes the module as it is, and an operator\'s address takes a larger ZIP', async () => {
    const offerOf = async (token: string) => (await json('/v1/cortex', { method: 'POST', headers: auth(token), body: JSON.stringify({ mode: 'presigned' }) })).body.data;
    const mine = await offerOf(operatorToken);
    const theirs = await offerOf(makerToken);
    assert(typeof mine.upload_url === 'string' && mine.max_size_bytes > theirs.max_size_bytes, `the operator's address is larger: ${mine.max_size_bytes} against ${theirs.max_size_bytes}`);
    const zip = await makeZip([
        { name: 'manifest.yaml', data: manifest(LIB, operatorName, '1.2.0', { shelf: true }) },
        { name: 'libs/shelfdemo.js', data: SCRIPT_V1 },
        { name: 'libs/shelfdemo.css', data: SHEET },
        { name: 'libs/core.wasm', data: WASM_V1 },
    ]);
    const put = await fetch(mine.upload_url, { method: 'PUT', headers: { 'Content-Type': 'application/zip' }, body: zip });
    assert(put.status === 200 || put.status === 201, `the ZIP installs as version 1.2.0: ${put.status} ${(await put.text()).slice(0, 300)}`);
    const wasm = await fetchFile(LIB, 'core.wasm');
    assert(wasm.type === 'application/wasm' && wasm.bytes.equals(WASM_V1), `the module from the ZIP serves as its bytes: ${wasm.bytes.toString('hex')}`);
    assert((await packOf(LIB)).version === '1.2.0', 'and the index names version 1.2.0');
});

await test('an app that loads the library is counted as its user', async () => {
    const src = `<!DOCTYPE html><html><head><link rel="stylesheet" href="/v1/cortex/${LIB}/libs/shelfdemo.css"><script src="/v1/cortex/${LIB}/libs/shelfdemo.js"></script></head><body></body></html>`;
    const pub = await json('/v1/apps', { method: 'POST', headers: auth(makerToken), body: JSON.stringify({ filename: APP, content: b64(src), name: 'Shelf reader', description: 'loads the operator\'s library', category: 'utility' }) });
    assert(pub.status === 201 || pub.status === 200, `publish ${pub.status}: ${JSON.stringify(pub.body).slice(0, 200)}`);
    const pack = await packOf(LIB);
    assert(pack.used_by.apps === 1 && pack.used_by.app_names.includes(`${makerName}/${APP}`), `the index counts the app: ${JSON.stringify(pack.used_by)}`);
    const del = await json(`/v1/apps/${APP}`, { method: 'DELETE', headers: auth(makerToken) });
    assert(del.status === 200, `delete app ${del.status}`);
});

// The same manifest as a package part. A package install stores the manifest as a direct install
// does, so it asks the same question: on 2026-12-19 it did not, and a caller refused by
// POST /v1/cortex put the library on the shelf by installing it as a package.
await test('a package part that asks for the node\'s shelf is refused to another owner, and installs nothing', async () => {
    const part = `pkglib-v1-${stamp}`;
    const pkg = await json('/v1/packages', { method: 'POST', headers: auth(makerToken), body: JSON.stringify({
        name: `${part}-pkg`, description: 'a library as a package part', category: 'tools', visibility: 'private',
        components: [{ id: 'cx', type: 'cortex', label: 'library', dependencies: [], content: JSON.stringify({ manifest: manifest(part, makerName, '1.0.0', { shelf: true, assets: false }), libs: { 'shelfdemo.js': SCRIPT_V1 } }) }],
    }) });
    assert(pkg.status === 201, `the package is made: ${pkg.status} ${JSON.stringify(pkg.body.error)}`);
    const group = pkg.body.data.packageGroupId as string;
    const inst = await json(`/v1/packages/${encodeURIComponent(group)}/install`, { method: 'POST', headers: auth(makerToken), body: JSON.stringify({ label: 'library' }) });
    expectRefusal(inst, 403, 'FORBIDDEN');
    assert(String(inst.body.error.message).includes('spec.shelf'), `the refusal names the field: ${inst.body.error.message}`);
    const list = await json('/v1/cortex', { headers: auth(operatorToken) });
    const rows = (list.body.data.extensions as any[]).filter(e => String(e.name).includes(part));
    assert(list.status === 200 && rows.length === 0, `no cortex was installed from the package: ${JSON.stringify(rows.map(e => e.name))}`);
    assert(!(list.body.data.extensions as any[]).some(e => e.node_library && e.installed_by === makerName), 'and nothing of that owner is a library of the node');
    await json(`/v1/packages/${encodeURIComponent(group)}`, { method: 'DELETE', headers: auth(makerToken) });
});

await test('the operator installs the same kind of package, and its library is the node\'s', async () => {
    const part = `oplib-v1-${stamp}`;
    const pkg = await json('/v1/packages', { method: 'POST', headers: auth(operatorToken), body: JSON.stringify({
        name: `${part}-pkg`, description: 'a library as a package part', category: 'tools', visibility: 'private',
        components: [{ id: 'cx', type: 'cortex', label: 'library', dependencies: [], content: JSON.stringify({ manifest: manifest(part, operatorName, '1.0.0', { shelf: true, assets: false }), libs: { 'shelfdemo.js': SCRIPT_V1 } }) }],
    }) });
    assert(pkg.status === 201, `the package is made: ${pkg.status} ${JSON.stringify(pkg.body.error)}`);
    const group = pkg.body.data.packageGroupId as string;
    const inst = await json(`/v1/packages/${encodeURIComponent(group)}/install`, { method: 'POST', headers: auth(operatorToken), body: JSON.stringify({ label: 'library' }) });
    assert(inst.status === 201, `the operator's install goes through: ${inst.status} ${JSON.stringify(inst.body).slice(0, 300)}`);
    const list = await json('/v1/cortex', { headers: auth(operatorToken) });
    const row = (list.body.data.extensions as any[]).find(e => String(e.name).includes(part));
    assert(list.status === 200 && row?.node_library === true, `its cortex is a library of the node: ${JSON.stringify(row).slice(0, 300)}`);
    const served = await fetchFile(row.name, 'shelfdemo.js');
    assert(served.status === 200 && served.bytes.toString('utf8') === SCRIPT_V1, `and its script is served: ${served.status}`);
    const del = await json(`/v1/cortex/${encodeURIComponent(row.name)}`, { method: 'DELETE', headers: auth(operatorToken) });
    assert(del.status === 200, `cleanup: ${del.status} ${JSON.stringify(del.body.error)}`);
    await json(`/v1/packages/${encodeURIComponent(group)}`, { method: 'DELETE', headers: auth(operatorToken) });
});

await test('removing the library takes it off the shelf and stops its files', async () => {
    const del = await json(`/v1/cortex/${encodeURIComponent(LIB)}`, { method: 'DELETE', headers: auth(operatorToken) });
    assert(del.status === 200, `delete: ${del.status} ${JSON.stringify(del.body.error)}`);
    assert(!(await packOf(LIB)), 'it left the index');
    assert((await fetchFile(LIB, 'shelfdemo.js')).status === 404, 'its script no longer serves');
    assert((await fetchFile(LIB, 'core.wasm')).status === 404, 'nor its module');
    await json(`/v1/cortex/${encodeURIComponent(OWN)}`, { method: 'DELETE', headers: auth(makerToken) });
});

finish();
