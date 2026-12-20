/**
 * @file test/e2e-extension-script-paths.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One manifest installs through both install routes, and an extension's own refusal
 *   reaches the caller with its status (wish-extension-refusals-carry-status):
 *   - a manifest whose action says `script: scripts/echo.js` installs from a ZIP (the file at
 *     scripts/echo.js) and inline (the script keyed scripts/echo.js or echo.js), and each answers;
 *   - two scripts that are one file once a leading scripts/ is dropped are refused, and nothing is stored;
 *   - a refusal the script names answers EXTENSION_REFUSED with its reason and the status the reason
 *     implies: CLAIM_NOT_YOURS 403, INCIDENT_CLOSED 409, INVALID_PORT 400; an ordinary error stays 500;
 *   - another owner cannot read the extension's action script.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=extension-script-paths
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial.
 */
import { deflateRawSync, crc32 } from 'node:zlib';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

/** Minimal deflated ZIP writer (as test/e2e-extension-zip-lifecycle.ts), so the suite needs no dependency. */
function makeZip(files: Record<string, string>): Buffer {
    const locals: Buffer[] = []; const centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const nameBuf = Buffer.from(name, 'utf8');
        const raw = Buffer.from(content, 'utf8');
        const comp = deflateRawSync(raw);
        const crc = crc32(raw) >>> 0;
        const lf = Buffer.alloc(30);
        lf.writeUInt32LE(0x04034b50, 0); lf.writeUInt16LE(20, 4); lf.writeUInt16LE(0, 6);
        lf.writeUInt16LE(8, 8); lf.writeUInt16LE(0, 10); lf.writeUInt16LE(0, 12);
        lf.writeUInt32LE(crc, 14); lf.writeUInt32LE(comp.length, 18); lf.writeUInt32LE(raw.length, 22);
        lf.writeUInt16LE(nameBuf.length, 26); lf.writeUInt16LE(0, 28);
        const local = Buffer.concat([lf, nameBuf, comp]);
        locals.push(local);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0, 8); cd.writeUInt16LE(8, 10); cd.writeUInt16LE(0, 12); cd.writeUInt16LE(0, 14);
        cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(raw.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt16LE(0, 30); cd.writeUInt16LE(0, 32);
        cd.writeUInt16LE(0, 34); cd.writeUInt16LE(0, 36); cd.writeUInt32LE(0, 38);
        cd.writeUInt32LE(offset, 42);
        centrals.push(Buffer.concat([cd, nameBuf]));
        offset += local.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
    end.writeUInt16LE(centrals.length, 8); end.writeUInt16LE(centrals.length, 10);
    end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
    return Buffer.concat([...locals, cdBuf, end]);
}

const TAG = Date.now().toString(36);
const ECHO = 'export default async function(ctx, input){ return { echoed: input.word || null }; }';
const REFUSE = `export default async function(ctx, input){
    if (input.kind === 'mine') throw new Error('CLAIM_NOT_YOURS: another session holds this claim');
    if (input.kind === 'closed') throw new Error('INCIDENT_CLOSED: the incident was closed');
    if (input.kind === 'port') throw new Error('INVALID_PORT: the port is outside the range');
    throw new Error('something broke inside');
}`;
const manifest = (name: string) => [
    'metadata:',
    `  name: ${name}`,
    '  version: 1.0.0',
    '  description: "script path probe"',
    '  author: e2e',
    'actions:',
    '  - id: echo',
    '    method: POST',
    '    path: /echo',
    '    script: scripts/echo.js',
    '  - id: refuse',
    '    method: POST',
    '    path: /refuse',
    '    script: ./scripts/refuse.js',
].join('\n');

(async () => {
    console.log('\n── One manifest through both install routes, and an extension\'s refusal with its status ──');
    const alice = await registerOwner(BASE, `sptha${TAG}`);
    const bob = await registerOwner(BASE, `spthb${TAG}`);
    const A = { Authorization: `Bearer ${alice.token}` };
    const activate = (name: string) => json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: A });
    const invoke = (name: string, action: string, input: Record<string, unknown>) =>
        json(`/v1/ext/${name}/${action}`, { method: 'POST', headers: A, body: JSON.stringify(input) });

    const ZIP_EXT = `sp-zip-${TAG}`;
    await test('a ZIP whose manifest names scripts/echo.js installs and answers', async () => {
        const m = await json('/v1/extensions', { method: 'POST', headers: A, body: JSON.stringify({ mode: 'presigned', activate: true }) });
        assert(m.status === 200 && typeof m.body.data?.upload_url === 'string', `mint ${m.status}: ${JSON.stringify(m.body?.error)}`);
        const zip = makeZip({ 'manifest.yaml': manifest(ZIP_EXT), 'scripts/echo.js': ECHO, 'scripts/refuse.js': REFUSE });
        const put = await fetch(m.body.data.upload_url, { method: 'PUT', headers: { 'Content-Type': 'application/zip' }, body: new Uint8Array(zip) });
        const body = await put.json() as any;
        assert(put.status === 200, `ZIP install: ${put.status} ${JSON.stringify(body)}`);
        const r = await invoke(ZIP_EXT, 'echo', { word: 'zip' });
        assert(r.status === 200 && r.body.data?.echoed === 'zip', `the ZIP install answers: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    });

    for (const [label, scripts] of [
        ['keyed scripts/echo.js', { 'scripts/echo.js': ECHO, 'scripts/refuse.js': REFUSE }],
        ['keyed echo.js', { 'echo.js': ECHO, 'refuse.js': REFUSE }],
    ] as const) {
        await test(`the same manifest installs inline with the scripts ${label}, and answers`, async () => {
            const name = `sp-in-${label.includes('scripts/') ? 'a' : 'b'}-${TAG}`;
            const inst = await json('/v1/extensions', { method: 'POST', headers: A, body: JSON.stringify({ manifest: manifest(name), scripts }) });
            assert(inst.status === 201, `inline install: ${inst.status} ${JSON.stringify(inst.body?.error)}`);
            assert((await activate(name)).status === 200, 'activate');
            const r = await invoke(name, 'echo', { word: 'inline' });
            assert(r.status === 200 && r.body.data?.echoed === 'inline', `the inline install answers: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        });
    }

    await test('two scripts that are one file are refused, and nothing is stored', async () => {
        const name = `sp-dup-${TAG}`;
        const r = await json('/v1/extensions', { method: 'POST', headers: A, body: JSON.stringify({ manifest: manifest(name), scripts: { 'echo.js': ECHO, 'scripts/echo.js': ECHO, 'refuse.js': REFUSE } }) });
        expectRefusal(r, 400, 'INVALID_MANIFEST');
        assert(/same file "echo\.js"/.test(String(r.body.error?.message)), `the refusal names the file: ${r.body.error?.message}`);
        const listed = await json('/v1/extensions', { headers: A });
        const names = JSON.stringify(listed.body?.data ?? {});
        assert(listed.status === 200 && names.includes(ZIP_EXT) && !names.includes(name), `nothing stored: ${listed.status} ${names.slice(0, 200)}`);
    });

    await test('a refusal the script names keeps its reason and the status it implies; an ordinary error stays 500', async () => {
        for (const [kind, status, reason] of [['mine', 403, 'CLAIM_NOT_YOURS'], ['closed', 409, 'INCIDENT_CLOSED'], ['port', 400, 'INVALID_PORT']] as const) {
            const r = await invoke(ZIP_EXT, 'refuse', { kind });
            assert(r.status === status && r.body.error?.code === 'EXTENSION_REFUSED' && r.body.error?.details?.reason === reason,
                `${reason}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        }
        const broke = await invoke(ZIP_EXT, 'refuse', { kind: 'other' });
        assert(broke.status === 500 && broke.body.error?.code === 'EXTENSION_ERROR', `an ordinary error: ${broke.status} ${JSON.stringify(broke.body?.error)}`);
    });

    await test('another owner cannot read the extension\'s action script', async () => {
        const r = await json(`/v1/extensions/${ZIP_EXT}/actions/echo`, { headers: { Authorization: `Bearer ${bob.token}` } });
        expectRefusal(r, 403);
        assert(!JSON.stringify(r.body).includes('echoed'), 'no script text reaches the other owner');
    });

    finish();
})();
