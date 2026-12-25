/**
 * @file test/e2e-storage-upload-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The upload paths of stored files keep their byte and count ceilings under load: parallel
 *   chunks of one chunked upload together stay within what one file may be, a chunk index has a ceiling,
 *   and a raw-body POST /v1/storage over the per-file ceiling is refused before its body is held in
 *   memory. Each case was red on the code before its fix (review in portions, unit M2).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-storage-upload-limits
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   2026-12-15 — Rule 2b: both completed chunked files read back at their size; the presigned URL is
 *     used (PUT) and the stored bytes read back.
 *   2026-12-14 — aimeat_storage_delete over MCP: the agent's file is gone from aimeat_storage_download,
 *     GET /v1/storage/:key and the list; another owner's agent is refused and the file stays (Rule 2b, stub scan
 *     batch A).
 *   v1.1.0 — 2026-12-13 — A presigned URL ends with the credential that minted it: refused after the
 *     minting session signs out, after the agent loses storage:write and after the PAT is revoked; a URL
 *     with nothing revoked still stores. The three refusal tests asserted the hole and were red (200)
 *     before the fix (f-portionm2-presign-after-revoke).
 *   v1.0.0 — 2026-12-13 — Initial (review in portions, unit M2 Stored files).
 */
import http from 'node:http';
import { ownerSignIn } from './helpers/owner-login.js';
import { openSession, callTool, makeAgent } from './helpers/mcp-session.js';
import { ON_CLI, onSurface } from './helpers/surface.js';
import { BASE, test, assert, json, finish } from './helpers/harness.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
/** The test node's per-file ceiling: AIMEAT_STORAGE_MAX_FILE_SIZE_MB, which run-e2e-server.ts sets to 10. */
const FILE_MAX = 10 * 1024 * 1024;

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
/** The byte length the owner reads back on GET /v1/storage/:key; -1 when the read is refused. */
const storedBytes = async (token: string, key: string): Promise<number> => {
    const r = await fetch(`${BASE}/v1/storage/${key.split('/').map(encodeURIComponent).join('/')}`, { headers: auth(token) });
    return r.status === 200 ? (await r.arrayBuffer()).byteLength : -1;
};

async function setupOwner(label: string) {
    const name = `uplim${label}${Date.now()}`.toLowerCase();
    const body = JSON.stringify({ username: name, display_name: 'Uplim', password: 'UploadLimits1234' });
    let reg = await json('/v1/ghii', { method: 'POST', body });
    for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await json('/v1/ghii', { method: 'POST', body }); }
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'UploadLimits1234');
    assert(tok.status === 200 && tok.body?.data?.token, `sign-in ${tok.status}: ${JSON.stringify(tok.body)}`);
    return { name, ghii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}

async function initChunked(token: string, key: string, chunkSize: number, totalChunks?: number) {
    const r = await json('/v1/storage/upload/init', {
        method: 'POST', headers: auth(token),
        body: JSON.stringify({ key, mime_type: 'application/octet-stream', chunk_size: chunkSize, visibility: 'private', ...(totalChunks ? { total_chunks: totalChunks } : {}) }),
    });
    assert(r.status === 201, `init ${r.status}: ${JSON.stringify(r.body.error)}`);
    return r.body.data.upload_id as string;
}

async function putChunk(token: string, uploadId: string, index: number, bytes: Buffer) {
    const res = await fetch(`${BASE}/v1/storage/upload/${uploadId}/${index}`, {
        method: 'PUT', headers: { ...auth(token), 'Content-Type': 'application/octet-stream' }, body: bytes,
    });
    const body = await res.json().catch(() => ({})) as any;
    return { status: res.status, body };
}

/**
 * PUT one chunk per index with every request open at once: each sends its first half, and the second
 * halves go only when all first halves are written. Resolves with each request's status.
 */
async function overlappingChunks(token: string, uploadId: string, indexes: number[], size: number): Promise<Array<{ status: number }>> {
    const half = Math.floor(size / 2);
    const opened = indexes.map((index) => {
        const url = new URL(`${BASE}/v1/storage/upload/${uploadId}/${index}`);
        const req = http.request({
            hostname: url.hostname, port: url.port, path: url.pathname, method: 'PUT', agent: false,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
        });
        const answered = new Promise<{ status: number }>((resolve) => {
            req.on('response', (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode ?? 0 })); });
            req.on('error', () => resolve({ status: 0 }));
        });
        return { req, answered, fill: index + 1 };
    });
    await Promise.all(opened.map(o => new Promise<void>(r => o.req.write(Buffer.alloc(half, o.fill), () => r()))));
    await new Promise(r => setTimeout(r, 300));
    for (const o of opened) o.req.end(Buffer.alloc(size - half, o.fill));
    return Promise.all(opened.map(o => o.answered));
}

/**
 * Send headers that declare `declared` bytes, then only `sent` of them, and wait `waitMs` for an
 * answer. A route that reads the whole body before it decides never answers inside the wait.
 */
function rawPostPartial(token: string, key: string, declared: number, sent: number, waitMs: number): Promise<number | 'no answer'> {
    return new Promise((resolve) => {
        const url = new URL(`${BASE}/v1/storage?key=${encodeURIComponent(key)}&visibility=private`);
        const req = http.request({
            hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'Content-Length': String(declared) },
        });
        const timer = setTimeout(() => { req.destroy(); resolve('no answer'); }, waitMs);
        req.on('response', (res) => { clearTimeout(timer); res.resume(); resolve(res.statusCode ?? 0); req.destroy(); });
        req.on('error', () => { /* destroyed by the timer or by the server closing after its answer */ });
        req.write(Buffer.alloc(sent, 7));
    });
}

(async () => {
    console.log('\n── Stored file uploads keep their ceilings (unit M2) ──');
    const a = await setupOwner('a');

    await test('parallel chunks of one upload together stay within one file\'s ceiling (one is refused with 413)', async () => {
        // Each chunk alone is within the session; three at once are 1.8 times what one file may be.
        // Before the fix each PUT compared itself with the chunks already stored, so all three passed.
        // The three bodies are sent in two halves, the second halves only after every first half is out,
        // so all three requests are open at once the way a client's parallel uploads are.
        const part = Math.floor(FILE_MAX * 0.6);
        const id = await initChunked(a.token, `uplim-par-${Date.now()}.bin`, FILE_MAX);
        const answers = await overlappingChunks(a.token, id, [0, 1, 2], part);
        const ok = answers.filter(r => r.status === 200).length;
        const refused = answers.filter(r => r.status === 413).length;
        assert(ok <= 1 && refused >= 2, `three parallel chunks of ${part} bytes: ${answers.map(r => r.status).join(', ')}`);
        await json(`/v1/storage/upload/${id}`, { method: 'DELETE', headers: auth(a.token) });
    });

    await test('parallel chunks within the ceiling all land and complete into one file (the designed use)', async () => {
        const part = Math.floor(FILE_MAX * 0.3);
        const id = await initChunked(a.token, `uplim-par-ok-${Date.now()}.bin`, part);
        const answers = await overlappingChunks(a.token, id, [0, 1, 2], part);
        assert(answers.every(r => r.status === 200), `three parallel chunks of ${part} bytes: ${answers.map(r => r.status).join(', ')}`);
        const done = await json(`/v1/storage/upload/${id}/complete`, { method: 'POST', headers: auth(a.token), body: '{}' });
        assert(done.status === 201 && done.body.data.size === part * 3, `complete ${done.status}: ${JSON.stringify(done.body.error ?? done.body.data)}`);
        assert(await storedBytes(a.token, done.body.data.key) === part * 3, 'the completed file does not read back at its size');
    });

    await test('chunks in sequence still fill one file up to the ceiling and complete (the designed use)', async () => {
        const part = Math.floor(FILE_MAX / 4);
        const id = await initChunked(a.token, `uplim-seq-${Date.now()}.bin`, part);
        for (let i = 0; i < 3; i++) {
            const r = await putChunk(a.token, id, i, Buffer.alloc(part, i + 1));
            assert(r.status === 200, `chunk ${i}: ${r.status} ${JSON.stringify(r.body.error)}`);
        }
        const done = await json(`/v1/storage/upload/${id}/complete`, { method: 'POST', headers: auth(a.token), body: '{}' });
        assert(done.status === 201 && done.body.data.size === part * 3, `complete ${done.status}: ${JSON.stringify(done.body.error ?? done.body.data)}`);
        assert(await storedBytes(a.token, done.body.data.key) === part * 3, 'the completed file does not read back at its size');
    });

    await test('a chunk index past what any upload may have is refused (400) and an empty chunk is refused', async () => {
        const id = await initChunked(a.token, `uplim-idx-${Date.now()}.bin`, 1024 * 1024);
        const far = await putChunk(a.token, id, 10_000_000, Buffer.from('x'));
        assert(far.status === 400, `chunk 10 000 000 of an upload without total_chunks: ${far.status}`);
        const empty = await putChunk(a.token, id, 0, Buffer.alloc(0));
        assert(empty.status === 400, `an empty chunk: ${empty.status}`);
        const one = await putChunk(a.token, id, 0, Buffer.from('hello'));
        assert(one.status === 200, `a real chunk 0: ${one.status}`);
        await json(`/v1/storage/upload/${id}`, { method: 'DELETE', headers: auth(a.token) });
    });

    await test('a raw-body POST /v1/storage that declares more than the per-file ceiling is refused (413) before its body is read', async () => {
        const got = await rawPostPartial(a.token, `uplim-raw-${Date.now()}.bin`, FILE_MAX * 4, 64 * 1024, 4000);
        assert(got === 413, `declared ${FILE_MAX * 4} bytes, sent 64 kB: ${got}`);
    });

    await test('a raw-body POST /v1/storage within the ceiling is stored (the designed use)', async () => {
        const res = await fetch(`${BASE}/v1/storage?key=uplim-raw-ok-${Date.now()}.bin&visibility=private`, {
            method: 'POST', headers: { ...auth(a.token), 'Content-Type': 'application/octet-stream' }, body: Buffer.alloc(256 * 1024, 3),
        });
        const body = await res.json() as any;
        assert(res.status === 201 && body.data.size === 256 * 1024, `raw upload ${res.status}: ${JSON.stringify(body.error ?? body.data)}`);
    });

    await test('POST /v1/storage refuses a visibility word the column does not hold (400); a known word is stored', async () => {
        // A JSON body is held to the contract's word list before the route. A raw body names its level in
        // the address, which no schema reads: before the fix the file was stored with the word, answered
        // 201, and opened to its owner alone.
        const raw = (word: string) => fetch(`${BASE}/v1/storage?key=uplim-word-${word}-${Date.now()}.txt&visibility=${word}`, {
            method: 'POST', headers: { ...auth(a.token), 'Content-Type': 'text/plain' }, body: 'level words',
        }).then(async r => ({ status: r.status, body: await r.json() as any }));
        const odd = await raw('everyone');
        assert(odd.status === 400 && odd.body.error?.code === 'INVALID_INPUT', `?visibility=everyone: ${odd.status} ${JSON.stringify(odd.body.error ?? odd.body.data?.visibility)}`);
        const fine = await raw('owner');
        assert(fine.status === 201 && fine.body.data.visibility === 'owner', `?visibility=owner: ${fine.status} ${JSON.stringify(fine.body.error)}`);
        const data = Buffer.from('level words').toString('base64');
        const json400 = await json('/v1/storage', { method: 'POST', headers: auth(a.token), body: JSON.stringify({ key: `uplim-word-j-${Date.now()}.txt`, data, mime_type: 'text/plain', visibility: 'everyone' }) });
        assert(json400.status === 400, `a JSON body with visibility "everyone": ${json400.status}`);
        const list = JSON.stringify((await json('/v1/storage', { headers: auth(a.token) })).body.data);
        assert(!list.includes('uplim-word-j-') && !list.includes('uplim-word-everyone-') && list.includes('uplim-word-owner-'), 'a refused visibility word left a file listed');
    });

    await test('a presigned upload of a workspace file that names no workspace gets no URL (400), as the write refuses it', async () => {
        const r = await json('/v1/storage', { method: 'POST', headers: auth(a.token), body: JSON.stringify({ key: `uplim-ws-${Date.now()}.txt`, mode: 'presigned', mime_type: 'text/plain', visibility: 'workspace' }) });
        assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `presigned workspace with no workspace: ${r.status} ${JSON.stringify(r.body.error ?? Object.keys(r.body.data ?? {}))}`);
        const ok = await json('/v1/storage', { method: 'POST', headers: auth(a.token), body: JSON.stringify({ key: `uplim-ps-${Date.now()}.txt`, mode: 'presigned', mime_type: 'text/plain', visibility: 'private' }) });
        assert(ok.status === 200 && typeof ok.body.data.upload_url === 'string', `presigned private: ${ok.status} ${JSON.stringify(ok.body.error)}`);
        const put = await fetch((ok.body.data.upload_url as string).replace(/^(?!http)/, BASE), { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'presigned bytes' });
        const putKey = put.status === 200 ? String(((await put.json()) as { key?: string }).key) : '';
        assert(put.status === 200 && await storedBytes(a.token, putKey) === 'presigned bytes'.length, `the presigned PUT does not read back: ${put.status} ${putKey}`);
    });

    await test('another account reading a file by reference gets one answer whether the file exists or not; the owner\'s own agent still hears which', async () => {
        // Before the fix a private file answered "denied" and a missing one "missing", so any account
        // could test which keys another account holds (aimeat_storage_download, resolveFileRef).
        const b = await setupOwner('b');
        const key = `uplim-ref-${Date.now()}.txt`;
        const up = await json('/v1/storage', { method: 'POST', headers: auth(a.token), body: JSON.stringify({ key, data: Buffer.from('private').toString('base64'), mime_type: 'text/plain', visibility: 'private' }) });
        assert(up.status === 201, `upload ${up.status}`);
        const bAgent = await makeAgent(BASE, { name: b.name, token: b.token }, ['storage:read'], 'uplimother');
        const bs = await openSession(BASE, bAgent.token, 'e2e-uplim-ref');
        const there = await callTool(bs, 'aimeat_storage_download', { key, owner: a.ghii });
        const absent = await callTool(bs, 'aimeat_storage_download', { key: `${key}.nothing`, owner: a.ghii });
        assert(there.isError && absent.isError, 'a refusal was expected for both');
        assert(there.data?.access === absent.data?.access && there.data?.reason === absent.data?.reason,
            `existing: ${there.data?.access}/${there.data?.reason}; missing: ${absent.data?.access}/${absent.data?.reason}`);
        if (ON_CLI) assert(there.text === absent.text && /^NOT_FOUND: /.test(there.text), `existing: ${there.text.slice(0, 200)}; missing: ${absent.text.slice(0, 200)}`);
        const agent = await makeAgent(BASE, { name: a.name, token: a.token }, ['storage:read'], 'uplimreader');
        const as = await openSession(BASE, agent.token, 'e2e-uplim-ref-own');
        const ownMissing = await callTool(as, 'aimeat_storage_download', { key: `${key}.nothing`, owner: a.ghii });
        assert(ownMissing.isError && onSurface({ mcp: ownMissing.data?.access === 'missing', cli: /^NOT_FOUND: /.test(ownMissing.text) }), `the owner's agent on a missing file: ${ownMissing.text.slice(0, 200)}`);
    });

    // ── A presigned URL ends with the credential that minted it (f-portionm2-presign-after-revoke) ──
    // Before the fix the token carried no session, grant or PAT id, so each URL below kept storing
    // for up to its hour after the sign-out, the scope removal or the PAT revoke.

    /** Mint a presigned private storage upload with `token`; answers the upload URL. */
    const mintUrl = async (token: string, label: string): Promise<string> => {
        const r = await json('/v1/storage', { method: 'POST', headers: auth(token), body: JSON.stringify({ key: `uplim-rev-${label}-${Date.now()}.txt`, mode: 'presigned', mime_type: 'text/plain', visibility: 'private' }) });
        assert(r.status === 200 && typeof r.body.data?.upload_url === 'string', `mint (${label}): ${r.status} ${JSON.stringify(r.body.error)}`);
        return r.body.data.upload_url as string;
    };
    const putTo = async (url: string) => {
        const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'presigned bytes' });
        return { status: res.status, body: await res.json().catch(() => ({})) as any };
    };
    /** PUT /v1/upload/:token answers 200 when a storage upload is stored. */
    const stored = (s: number) => s === 200;

    await test('a presigned URL minted and used with nothing revoked stores the file (the designed use)', async () => {
        const put = await putTo(await mintUrl(a.token, 'use'));
        assert(stored(put.status), `PUT: ${put.status} ${JSON.stringify(put.body)}`);
    });

    await test('a presigned URL minted by a session that then signed out is refused (401); the other session\'s URL still stores', async () => {
        const one = await ownerSignIn(BASE, a.name, 'UploadLimits1234');
        const two = await ownerSignIn(BASE, a.name, 'UploadLimits1234');
        const t1 = one.body.data.token as string;
        const t2 = two.body.data.token as string;
        const url1 = await mintUrl(t1, 's1');
        const url2 = await mintUrl(t2, 's2');
        const out = await json('/v1/auth/revoke', { method: 'POST', headers: auth(t1), body: '{}' });
        assert(out.status === 200, `sign out session 1: ${out.status}`);
        const put1 = await putTo(url1);
        assert(put1.status === 401, `PUT with the signed-out session's URL: ${put1.status} ${JSON.stringify(put1.body)}`);
        const put2 = await putTo(url2);
        assert(stored(put2.status), `PUT with the live session's URL: ${put2.status} ${JSON.stringify(put2.body)}`);
    });

    await test('a presigned URL an agent minted is refused (401, naming storage:write) once the owner removed storage:write from it; a URL of an agent that keeps it stores', async () => {
        const agent = await makeAgent(BASE, { name: a.name, token: a.token }, ['storage:write', 'storage:read'], `uplimrev${Date.now().toString(36).slice(-5)}`);
        const keeper = await makeAgent(BASE, { name: a.name, token: a.token }, ['storage:write', 'storage:read'], `uplimkeep${Date.now().toString(36).slice(-5)}`);
        const url = await mintUrl(agent.token, 'agent');
        const kept = await mintUrl(keeper.token, 'keeper');
        const narrowed = await json(`/v1/agents/${agent.name}/scopes`, { method: 'PATCH', headers: auth(a.token), body: JSON.stringify({ scopes: ['storage:read'] }) });
        assert(narrowed.status === 200, `remove storage:write: ${narrowed.status} ${JSON.stringify(narrowed.body.error)}`);
        const put = await putTo(url);
        assert(put.status === 401 && /storage:write/.test(String(put.body.message)), `PUT after storage:write was removed: ${put.status} ${JSON.stringify(put.body)}`);
        const putKept = await putTo(kept);
        assert(stored(putKept.status), `PUT by the agent that keeps storage:write: ${putKept.status} ${JSON.stringify(putKept.body)}`);
    });

    await test('a presigned URL a personal access token minted is refused once the token is revoked (401)', async () => {
        const made = await json('/v1/access/tokens', { method: 'POST', headers: auth(a.token), body: JSON.stringify({ label: 'uplim revoke', scopes: ['storage:write', 'storage:read'] }) });
        assert(made.status === 201, `create PAT: ${made.status} ${JSON.stringify(made.body.error)}`);
        const url = await mintUrl(made.body.data.token as string, 'pat');
        const gone = await json(`/v1/access/tokens/${made.body.data.id}`, { method: 'DELETE', headers: auth(a.token) });
        assert(gone.status === 200, `revoke PAT: ${gone.status}`);
        const put = await putTo(url);
        assert(put.status === 401, `PUT after the PAT was revoked: ${put.status} ${JSON.stringify(put.body)}`);
    });

    // Rule 2b, stub scan 2026-12-14: aimeat_storage_delete runs to its result over the node MCP; the file is gone
    // from the download tool, the REST read and the list; another owner's agent is refused and the file stays.
    await test('aimeat_storage_delete removes the agent\'s file: gone from the download, the REST read and the list; another owner\'s agent is refused first', async () => {
        const key = `uplim-del-${Date.now().toString(36)}.txt`;
        const agent = await makeAgent(BASE, { name: a.name, token: a.token }, ['storage:write', 'storage:read'], `uplimdel${Date.now().toString(36).slice(-5)}`);
        const s = await openSession(BASE, agent.token, 'e2e-uplim-delete');
        const up = await callTool(s, 'aimeat_storage_upload', { key, data_base64: Buffer.from('a file to delete').toString('base64'), mime_type: 'text/plain' });
        assert(!up.isError, `upload: ${up.text.slice(0, 200)}`);
        const listed = async () => {
            const l = await json('/v1/storage', { headers: auth(agent.token) });
            assert(l.status === 200, `list ${l.status}`);
            return JSON.stringify(l.body.data).includes(key);
        };
        assert(await listed(), 'the uploaded file is listed');

        const stranger = await setupOwner('d');
        const other = await makeAgent(BASE, { name: stranger.name, token: stranger.token }, ['storage:write', 'storage:read'], `uplimdelo${Date.now().toString(36).slice(-5)}`);
        const refused = await callTool(await openSession(BASE, other.token, 'e2e-uplim-delete-other'), 'aimeat_storage_delete', { key });
        assert(refused.isError, `another owner's agent deleted the file: ${refused.text.slice(0, 200)}`);
        const kept = await callTool(s, 'aimeat_storage_download', { key });
        assert(!kept.isError, `the file is still there: ${kept.text.slice(0, 200)}`);
        assert(await listed(), 'the refused delete left the file listed');

        const del = await callTool(s, 'aimeat_storage_delete', { key });
        assert(!del.isError && del.data.deleted === true && del.data.key === key, `delete: ${del.text.slice(0, 200)}`);
        const gone = await callTool(s, 'aimeat_storage_download', { key });
        assert(gone.isError, `the download still answers: ${gone.text.slice(0, 200)}`);
        const rest = await json(`/v1/storage/${key}`, { headers: auth(agent.token) });
        assert(rest.status === 404, `the REST read still answers: ${rest.status}`);
        assert(!(await listed()), 'the list still names the file');
        const again = await callTool(s, 'aimeat_storage_delete', { key });
        assert(again.isError, `a second delete answered: ${again.text.slice(0, 200)}`);
    });

    finish();
})();
