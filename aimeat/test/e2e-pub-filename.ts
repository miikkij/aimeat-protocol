/**
 * @file test/e2e-pub-filename.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/pub/:gaii/{key} takes `?filename=`, the name the bytes are saved as. A
 *   browser ignores `<a download>` on another origin (MDN), so an app on its own subdomain could not
 *   name a download of a node file: it was saved under the key's last segment, and two apps saved
 *   files with no extension (appdev pitfalls, a CV saved as `cv.file.resume-json`). The name is
 *   cleaned as the handle mode cleans it. Without the parameter the key names the file, and a key
 *   with no extension gets the one its stored type implies.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-pub-filename
 * @version-history
 *   v1.2.0 -- 2026-12-21 -- Without ?filename= a key with no extension is saved with its type's
 *     extension (this suite's last case asserted the old behaviour, which the wish changes); a key that
 *     ends in one, and a type that implies none, keep their name.
 *   v1.1.0 -- 2026-12-16 -- ?filename= does not open a private file to another owner (404, no bytes).
 *   v1.0.0 -- 2026-12-16 -- Initial (pitfall review 2026-12-16, group A item 7; routes/storage-files.ts).
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';

const TAG = Date.now().toString(36).slice(-6);
const KEY = `cv-${TAG}.file.resume-json`;
const CONTENT = 'a public file whose key has no useful extension';

console.log('\nGET /v1/pub ?filename= names the saved file');

let owner: RegisteredOwner;
let url = '';

await test('setup: an owner stores a public file under a key that is no file name', async () => {
    owner = await registerOwner(BASE, `pubname${TAG}`);
    const put = await json('/v1/storage', {
        method: 'POST', headers: { Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ key: KEY, data: Buffer.from(CONTENT).toString('base64'), mime_type: 'application/json', visibility: 'public' }),
    });
    assert(put.status === 201, `upload ${put.status}: ${JSON.stringify(put.body?.error)}`);
    url = `${BASE}/v1/pub/${encodeURIComponent(owner.ghii)}/${encodeURIComponent(KEY)}`;
});

await test('a reader with no account gets the bytes saved under the name asked for, in both header forms', async () => {
    const name = 'Ansioluettelo – Äänekoski.json';
    const r = await fetch(`${url}?filename=${encodeURIComponent(name)}`);
    assert(r.status === 200, `named: ${r.status}`);
    const cd = r.headers.get('content-disposition') ?? '';
    assert(cd.includes(`filename*=UTF-8''${encodeURIComponent(name)}`), `the saved name is the one asked for, got: ${cd}`);
    assert(!cd.includes(KEY), `the key is not the saved name, got: ${cd}`);
    assert(await r.text() === CONTENT, 'the bytes are the stored file');
});

await test('FAILURE: a hostile name cannot add a header or a path', async () => {
    const r = await fetch(`${url}?filename=${encodeURIComponent('../../etc/passwd\r\nX-Injected: yes')}`);
    assert(r.status === 200, `hostile name: ${r.status}`);
    assert(r.headers.get('x-injected') === null, 'a newline in the name must not become a header');
    assert(!(r.headers.get('content-disposition') ?? '').includes('/'), `path separators do not survive: ${r.headers.get('content-disposition')}`);
});

await test('FAILURE: a name asked for does not open a private file to another owner', async () => {
    const privKey = `private-${TAG}.bin`;
    const put = await json('/v1/storage', {
        method: 'POST', headers: { Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ key: privKey, data: Buffer.from('private bytes').toString('base64'), mime_type: 'application/octet-stream', visibility: 'private' }),
    });
    assert(put.status === 201, `private upload ${put.status}: ${JSON.stringify(put.body?.error)}`);
    const other = await registerOwner(BASE, `pubother${TAG}`);
    const privUrl = `${BASE}/v1/pub/${encodeURIComponent(owner.ghii)}/${encodeURIComponent(privKey)}?filename=${encodeURIComponent('taken.bin')}`;
    const r = await fetch(privUrl, { headers: { Authorization: `Bearer ${other.token}` } });
    expectHiddenFromOther(r, 'another owner reading a private file by ?filename=');
    assert(!(r.headers.get('content-disposition') ?? '').includes('taken.bin') && !(await r.text()).includes('private bytes'), 'no bytes and no saved name reach the other owner');
    const own = await json(`/v1/storage/${encodeURIComponent(privKey)}`, { headers: { Authorization: `Bearer ${owner.token}` } });
    assert(own.status === 200, `the owner still reads the private file: ${own.status}`);
});

await test('without the parameter the key names the file, with the extension its type implies', async () => {
    const r = await fetch(url);
    assert(r.status === 200, `plain: ${r.status}`);
    assert((r.headers.get('content-disposition') ?? '').includes(`filename="${KEY}.json"`), `the key plus .json names the file: ${r.headers.get('content-disposition')}`);
    const head = await fetch(url, { method: 'HEAD' });
    assert((head.headers.get('content-disposition') ?? '').includes(`filename="${KEY}.json"`), `a HEAD names it the same: ${head.headers.get('content-disposition')}`);
});

await test('a key that ends in an extension, or a type that implies none, keeps its name', async () => {
    const own = { Authorization: `Bearer ${owner.token}` };
    for (const [key, type] of [[`report-${TAG}.txt`, 'application/pdf'], [`blob-${TAG}`, 'application/octet-stream']] as const) {
        const put = await json('/v1/storage', { method: 'POST', headers: own, body: JSON.stringify({ key, data: Buffer.from('x').toString('base64'), mime_type: type, visibility: 'public' }) });
        assert(put.status === 201, `upload ${key}: ${put.status} ${JSON.stringify(put.body?.error)}`);
        const r = await fetch(`${BASE}/v1/pub/${encodeURIComponent(owner.ghii)}/${encodeURIComponent(key)}`);
        assert(r.status === 200 && (r.headers.get('content-disposition') ?? '').includes(`filename="${key}"`), `${key} keeps its name: ${r.headers.get('content-disposition')}`);
    }
});

finish();
