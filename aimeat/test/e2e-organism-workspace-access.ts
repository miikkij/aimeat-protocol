/**
 * @file e2e-organism-workspace-access.ts
 * @description E2E for per-workspace access control. An organism member can SEE the workspace list
 *   (discovery) but cannot read a workspace's CONTENT until its creator approves an access request,
 *   which creates a consent grant. Covers: discovery, denied-before-approval, request, list-requests,
 *   approve → read, and deny → revoke.
 * @version-history
 *   2026-12-15 — Rule 2b: the admin's record reads back; after the contributor's refused manifest and
 *     share writes B's own export holds neither.
 *   2026-12-06 — 17c: the organism holds the provisioned readme, so the creator's write is a copy of
 *     their own (201) and the workspace shows it.
 *   2026-11-15 — 17c (audit M109): a presigned upload bound to the workspace lands bound.
 *   2026-10-25 — 19d: a non-member holding the grant of a creator removed from the organism reads
 *     neither the records nor the page (404). Failed before the fix with records 200.
 *   2026-10-24 — 19-19c: a workspace creator removed from the organism no longer reads the member
 *     records read or the page routes (404); the creator while a member, a granted member, a
 *     non-member with the creator's grant and the organism's creator still read (secaudit2026oct22).
 *   2026-09-29 — 17b: a chunked upload bound to the workspace lands bound, and init refuses a
 *     workspace file that names no workspace.
 *   v1.0.0 — 2026-06-08 — Initial: workspace access request/approve/consent flow.
 *   v1.1.0 — 2026-07-15 — Org-admin auto-access: a promoted admin (D) reads + writes a workspace they
 *     did not create, with no per-workspace grant; a plain member (B) still cannot (regression guard).
 *   v1.2.0 — 2026-09-24 — The workspace's meta namespace (secaudit 2026-09, A6-9): a contributor
 *     writes the content and is refused the manifest and the share record; an admin and the
 *     workspace's own creator still write it.
 *   v1.3.0 — 2026-09-26 — 17d and 17e (A6-9): the import door and the public copy door ask the same
 *     organism rule. Failed on the code before the fix: B's manifest copy and C's key were stored
 *     (created: 1), and C's agent copied the organism key (200).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=organism-workspace-access

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0, failed = 0;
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

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, msg: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}

async function setupOwner(label: string) {
    const name = `wsacc${label}${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'WS Access', password: 'WsAcc1234' }) });
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'WsAcc1234');
    return { name, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== AIMEAT Organism Workspace Access E2E ===\n');

let A: Awaited<ReturnType<typeof setupOwner>>;
let B: Awaited<ReturnType<typeof setupOwner>>;
let C: Awaited<ReturnType<typeof setupOwner>> | undefined;
let D: Awaited<ReturnType<typeof setupOwner>> | undefined;
let orgId = '';
const WS = 'ws-acc1';
const root = () => `organism.${orgId}.w.${WS}`;

await test('Setup owners A (creator) + B (member)', async () => { A = await setupOwner('a'); B = await setupOwner('b'); });

await test('A creates an OPEN organism', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Access Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}`); orgId = o.body.data.organism.id;
});

await test('A creates a workspace (registry w/ createdBy + manifest + schema)', async () => {
    await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Coordination', createdAt: new Date().toISOString(), createdBy: A.name }] }, visibility: 'private' }) });
    const manifest = { manifestVersion: '1.0', id: orgId, name: 'Coordination', kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
    const mr = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: manifest, visibility: 'private' }) });
    assert(mr.status === 201 || mr.status === 200, `manifest ${mr.status}: ${JSON.stringify(mr.body.error)}`);
});

await test('B joins the organism', async () => {
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(j.status === 200 || j.status === 201, `join ${j.status}: ${JSON.stringify(j.body.error)}`);
});

await test('1. B can DISCOVER the workspace (list) but access is "none"', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspaces`, { headers: auth(B.token) });
    assert(r.status === 200, `list ${r.status}`);
    const ws = (r.body.data.workspaces || []).find((w: any) => w.id === WS);
    assert(ws && ws.name === 'Coordination', 'workspace listed for the member');
    assert(ws.created_by === A.name, 'shows the creator');
    assert(ws.access === 'none', `access should be none, got ${ws?.access}`);
});

await test('2. B CANNOT read the workspace content yet (manifest hidden)', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { headers: auth(B.token) });
    assert(r.status === 200, `read ${r.status}`);
    assert(r.body.data.manifest === null, 'manifest must be hidden before approval');
});

await test('3. B requests access', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ ws: WS, message: 'let me in' }) });
    assert(r.status === 201, `request ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.workspace_creator === A.name, 'request routes to the creator');
});

await test('4. A sees the pending request', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access?ws=${WS}`, { headers: auth(A.token) });
    assert(r.status === 200, `list-requests ${r.status}`);
    const req = (r.body.data.requests || []).find((x: any) => x.requester === B.name);
    assert(req && req.status === 'pending', 'B request is pending');
});

await test('5. B (not the creator) cannot list requests', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access?ws=${WS}`, { headers: auth(B.token) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
});

await test('6. A approves the request', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access/decision`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, requester: B.name, decision: 'approve' }) });
    assert(r.status === 200 && r.body.data.status === 'approved', `approve ${r.status}: ${JSON.stringify(r.body.error)}`);
});

await test('7. B can now READ the workspace content', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { headers: auth(B.token) });
    assert(r.status === 200, `read ${r.status}`);
    assert(r.body.data.manifest && r.body.data.manifest.name === 'Coordination', 'manifest readable after approval');
    const l = await json(`/v1/organisms/${orgId}/workspaces`, { headers: auth(B.token) });
    assert((l.body.data.workspaces || []).find((w: any) => w.id === WS)?.access === 'granted', 'access now granted');
});

await test('8. A denies (revokes) → B loses read access', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access/decision`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, requester: B.name, decision: 'deny' }) });
    assert(r.status === 200 && r.body.data.status === 'denied', `deny ${r.status}`);
    const read = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { headers: auth(B.token) });
    assert(read.body.data.manifest === null, 'manifest hidden again after deny');
});

await test('8b. the denial is written down — the request does not read as pending again', async () => {
    // The status used to be computed from the grant table, which has two values while the flow has
    // four: no grant is what "never asked" looks like, so a denied request returned to this panel as
    // pending for good. Denying it a second time changed nothing, because there was nothing to change.
    const r = await json(`/v1/organisms/${orgId}/workspace-access?ws=${WS}`, { headers: auth(A.token) });
    assert(r.status === 200, `list-requests ${r.status}`);
    const req = (r.body.data.requests || []).find((x: any) => x.requester === B.name);
    assert(!!req, 'the request record disappeared entirely');
    assert(req.status === 'denied', `expected denied, got "${req.status}"`);
});

await test('9. notifications: A got the request, B got the approval', async () => {
    const an = await json('/v1/notifications', { headers: auth(A.token) });
    assert(an.status === 200, `notif ${an.status}`);
    assert((an.body.data.notifications || []).some((n: any) => n.type === 'workspace_access_request'), 'A has a request notification');
    const bn = await json('/v1/notifications', { headers: auth(B.token) });
    assert((bn.body.data.notifications || []).some((n: any) => n.type === 'workspace_access_approved'), 'B has an approval notification');
    assert(bn.body.data.unread >= 1, 'B has unread');
});

await test('10. mark read clears the unread count', async () => {
    const r = await json('/v1/notifications/read', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ all: true }) });
    assert(r.status === 200, `read ${r.status}`);
    const bn = await json('/v1/notifications', { headers: auth(B.token) });
    assert(bn.body.data.unread === 0, `B unread should be 0, got ${bn.body.data.unread}`);
});

// ─── Phase 1b: ORG-ADMIN auto-access. An organism admin/creator has automatic read+write access to
//     EVERY workspace under the organism — no per-workspace grant. D joins, A promotes D to admin, and
//     D then reads + writes workspace WS (created by A) with no access request. A plain member (B, whose
//     access was revoked in test 8) still cannot — the admin bypass keys on role, not membership alone. ───
await test('10a. Plain member B (revoked in test 8) still cannot read WS — baseline', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { headers: auth(B.token) });
    assert(r.body.data.manifest === null, 'revoked member B must NOT read WS (regression guard for the admin bypass)');
});

await test('10b. D joins as a plain member — cannot read WS yet', async () => {
    D = await setupOwner('d');
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(D.token), body: '{}' });
    assert(j.status === 200 || j.status === 201, `join ${j.status}: ${JSON.stringify(j.body.error)}`);
    const r = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { headers: auth(D.token) });
    assert(r.body.data.manifest === null, 'plain member D must NOT read WS before promotion');
});

await test('10c. A promotes D to admin', async () => {
    const r = await json(`/v1/organisms/${orgId}/admins`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ target_ghii: D!.name }) });
    assert(r.status === 200 && r.body.data.role === 'admin', `promote ${r.status}: ${JSON.stringify(r.body.error)}`);
});

await test('10d. Admin D auto-READS WS content (no access request, no grant)', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { headers: auth(D!.token) });
    assert(r.status === 200, `read ${r.status}`);
    assert(r.body.data.manifest && r.body.data.manifest.name === 'Coordination', 'admin reads the manifest with no access request');
});

await test('10e. Admin D discovery list shows WS access "granted"', async () => {
    const l = await json(`/v1/organisms/${orgId}/workspaces`, { headers: auth(D!.token) });
    assert(l.status === 200, `list ${l.status}`);
    assert((l.body.data.workspaces || []).find((w: any) => w.id === WS)?.access === 'granted', 'admin sees access=granted');
});

await test('10f. Admin D auto-WRITES a record into WS (no contributor grant)', async () => {
    const key = `${root()}.shared.tasks.admin-${Date.now()}.draft`;
    const w = await json('/v1/memory', { method: 'POST', headers: auth(D!.token), body: JSON.stringify({ key, value: { title: 'admin-authored task' }, visibility: 'private' }) });
    assert(w.status === 201 || w.status === 200, `admin write ${w.status}: ${JSON.stringify(w.body.error)}`);
    const back = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(D!.token) });
    assert(back.body.data?.value?.title === 'admin-authored task', `the admin's record does not read back: ${back.status} ${JSON.stringify(back.body.data?.value)}`);
});

// ─── Phase 2: workspace-scoped FILE visibility. A file BOUND to this workspace (visibility:'workspace',
//     workspace_ref="org/ws") is readable by exactly the people who can read the workspace — the creator
//     and members WITH access — via GET /v1/pub, and nobody else. Same canReadWorkspace gate as the
//     manifest read above, now applied to storage files (files reached parity with memory). ───
const A_GHII = `${A.name}@${NODE_ID}`;
const wsFileKey = `wsfile-${Date.now()}`;
const wsFileB64 = Buffer.from('workspace-only bytes').toString('base64');
const pubUrl = () => `${BASE}/v1/pub/${encodeURIComponent(A_GHII)}/${encodeURIComponent(wsFileKey)}`;

await test('11. A uploads a workspace-visibility file bound to this org/ws', async () => {
    const r = await json('/v1/storage', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: wsFileKey, data: wsFileB64, mime_type: 'text/plain', visibility: 'workspace', workspace_ref: `${orgId}/${WS}` }) });
    assert(r.status === 201, `upload ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.visibility === 'workspace', `visibility ${r.body.data.visibility}`);
});

await test('12. A (creator) reads the workspace file via /v1/pub → 200 (not public)', async () => {
    const res = await fetch(pubUrl(), { headers: auth(A.token) });
    assert(res.status === 200, `creator expected 200, got ${res.status}`);
});

await test('13. Anonymous cannot read the workspace file → 404 (never public)', async () => {
    const res = await fetch(pubUrl());
    assert(res.status === 404, `anon expected 404, got ${res.status}`);
});

// 2026-12-11: the file read refusals in 14 to 17c were 403, the existence leak; now the 404 of a
// missing file (f-2026-11-26-public-memory-read-private-record-existence).
await test('14. Member B WITHOUT workspace access cannot read the file → 404', async () => {
    // B's access was revoked in test 8: a member who cannot read the workspace cannot read its files.
    const res = await fetch(pubUrl(), { headers: auth(B.token) });
    assert(res.status === 404, `revoked member expected 404, got ${res.status}`);
});

await test('15. A re-approves B → B (member WITH access) reads the file → 200', async () => {
    const ap = await json(`/v1/organisms/${orgId}/workspace-access/decision`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, requester: B.name, decision: 'approve' }) });
    assert(ap.status === 200, `approve ${ap.status}: ${JSON.stringify(ap.body.error)}`);
    const res = await fetch(pubUrl(), { headers: auth(B.token) });
    assert(res.status === 200, `member with access expected 200, got ${res.status}`);
});

await test('16. A non-member (fresh owner C) cannot read the workspace file → 404', async () => {
    C = await setupOwner('c');
    const res = await fetch(pubUrl(), { headers: auth(C.token) });
    assert(res.status === 404, `non-member expected 404, got ${res.status}`);
});

await test('17. A file bound to MULTIPLE workspaces is readable via ANY one the caller can read', async () => {
    // Bound to a workspace B canNOT read (bogus) AND the real WS (B has access from test 15). The loop
    // in authorizeRead allows if the caller can read ANY binding — so B reads it via the WS binding.
    const multiKey = `wsfile-multi-${Date.now()}`;
    const up = await json('/v1/storage', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: multiKey, data: wsFileB64, mime_type: 'text/plain', visibility: 'workspace', workspace_refs: [`${orgId}/ws-does-not-exist`, `${orgId}/${WS}`] }) });
    assert(up.status === 201, `multi upload ${up.status}: ${JSON.stringify(up.body.error)}`);
    const res = await fetch(`${BASE}/v1/pub/${encodeURIComponent(A_GHII)}/${encodeURIComponent(multiKey)}`, { headers: auth(B.token) });
    assert(res.status === 200, `member of one of the bound workspaces expected 200, got ${res.status}`);
    // C (member of NEITHER) is still denied.
    if (C) {
        const cres = await fetch(`${BASE}/v1/pub/${encodeURIComponent(A_GHII)}/${encodeURIComponent(multiKey)}`, { headers: auth(C.token) });
        assert(cres.status === 404, `non-member expected 404 on multi-bound file, got ${cres.status}`);
    }
});

await test('17b. A CHUNKED upload bound to the workspace lands bound: member B reads it, non-member C does not', async () => {
    // The chunked door took no binding and wrote the file itself, so a team file could only be sent
    // in one piece (aimeat-apps wish, 2026-09-29).
    const noWs = await json('/v1/storage/upload/init', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `wsfile-chunk-none-${Date.now()}`, mime_type: 'text/plain', chunk_size: 1024, visibility: 'workspace' }) });
    assert(noWs.status === 400 && noWs.body.error?.code === 'INVALID_INPUT', `a workspace file that names no workspace is refused at init: ${noWs.status} ${JSON.stringify(noWs.body.error)}`);

    const chunkKey = `wsfile-chunk-${Date.now()}`;
    const init = await json('/v1/storage/upload/init', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: chunkKey, mime_type: 'text/plain', chunk_size: 1024, total_chunks: 1, visibility: 'workspace', workspace_ref: `${orgId}/${WS}` }) });
    assert(init.status === 201, `init ${init.status}: ${JSON.stringify(init.body.error)}`);
    const uploadId = init.body.data.upload_id;
    const put = await fetch(`${BASE}/v1/storage/upload/${uploadId}/0`, { method: 'PUT', headers: { ...auth(A.token), 'Content-Type': 'application/octet-stream' }, body: Buffer.from('workspace chunk') });
    assert(put.status === 200, `chunk ${put.status}`);
    const done = await json(`/v1/storage/upload/${uploadId}/complete`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(done.status === 201 && done.body.data.visibility === 'workspace', `complete ${done.status}: ${JSON.stringify(done.body).slice(0, 300)}`);

    const url = `${BASE}/v1/pub/${encodeURIComponent(A_GHII)}/${encodeURIComponent(chunkKey)}`;
    const b = await fetch(url, { headers: auth(B.token) });
    assert(b.status === 200, `member with access expected 200, got ${b.status}`);
    if (C) {
        const c = await fetch(url, { headers: auth(C.token) });
        assert(c.status === 404, `non-member expected 404, got ${c.status}`);
    }
});

await test('17c. A PRESIGNED file upload carries visibility and workspace_refs in its token: member B reads it, C does not (audit M109)', async () => {
    // The presigned upload writes the file later, from the token meta; a binding dropped there lands a
    // workspace file nobody in the workspace can read, and the mint and the PUT both answer success.
    const key = `wsfile-presigned-${Date.now()}`;
    const mint = await json('/v1/memory/files', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key, mime_type: 'text/plain', mode: 'presigned', visibility: 'workspace', workspace_refs: [`${orgId}/${WS}`] }) });
    assert(mint.status === 200 && typeof mint.body.data?.upload_url === 'string', `mint ${mint.status}: ${JSON.stringify(mint.body.error)}`);
    const put = await fetch(mint.body.data.upload_url, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: Buffer.from('presigned workspace bytes') });
    assert(put.status === 200, `PUT ${put.status}`);
    const url = `${BASE}/v1/pub/${encodeURIComponent(A_GHII)}/${encodeURIComponent(key)}`;
    const b = await fetch(url, { headers: auth(B.token) });
    assert(b.status === 200, `member with access expected 200, got ${b.status}`);
    if (C) {
        const c = await fetch(url, { headers: auth(C.token) });
        assert(c.status === 404, `non-member expected 404, got ${c.status}`);
    }
});

// ─── The workspace's own meta namespace (secaudit 2026-09, A6-9). `organism.{id}.meta.*` has been
//     admin-only for as long as it has held the registry; one level down, `organism.{id}.w.{ws}.meta.*`
//     holds the workspace's manifest and its share record, and nothing kept a member out of it. A
//     memory key is unique per OWNER, so a member's write did not overwrite the creator's manifest:
//     it put a second copy beside it, and a reader took whichever copy the store returned first. B is
//     a contributor here (re-approved in test 15), which is the strongest ordinary member: allowed to
//     write the workspace's content, and still not its structure. ───
await test('17a. Contributor B writes WS content, and is refused WS meta: the manifest and the share record (403)', async () => {
    const content = await json('/v1/memory', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ key: `${root()}.shared.tasks.b-${Date.now()}.draft`, value: { title: 'contributor task' }, visibility: 'private' }) });
    assert(content.status === 201, `the contributor's content write ${content.status}: ${JSON.stringify(content.body.error)}`);

    const planted = { manifestVersion: '1.0', id: orgId, name: 'Coordination', kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
    const m = await json('/v1/memory', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: planted, visibility: 'private' }) });
    assert(m.status === 403, `a contributor's own copy of the workspace manifest must be refused, got ${m.status}: ${JSON.stringify(m.body.error ?? m.body.data)}`);

    const s = await json('/v1/memory', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ key: `${root()}.meta.share`, value: { public: true }, visibility: 'private' }) });
    assert(s.status === 403, `a contributor's own copy of the workspace share record must be refused, got ${s.status}: ${JSON.stringify(s.body.error ?? s.body.data)}`);
    const bMeta = await json(`/v1/memory/export?prefix=${encodeURIComponent(`${root()}.meta.`)}`, { headers: auth(B.token) });
    const bKeys = ((bMeta.body.data?.entries ?? []) as any[]).map(e => e.key);
    assert(bMeta.status === 200 && !bKeys.includes(`${root()}.meta.manifest`) && !bKeys.includes(`${root()}.meta.share`), `B holds a refused meta copy: ${JSON.stringify(bKeys)}`);
    const bTasks = await json(`/v1/memory/export?prefix=${encodeURIComponent(`${root()}.shared.tasks.b-`)}`, { headers: auth(B.token) });
    assert(((bTasks.body.data?.entries ?? []) as any[]).length > 0, `the contributor's content does not read back: ${bTasks.status}`);
});

await test('17b. Admin D, an organism manager, still writes WS meta', async () => {
    const r = await json('/v1/memory', { method: 'POST', headers: auth(D!.token), body: JSON.stringify({ key: `${root()}.meta.readme`, value: '# Coordination\n\nKept up by an admin.', visibility: 'private' }) });
    assert(r.status === 201, `admin meta write ${r.status}: ${JSON.stringify(r.body.error)}`);
});

await test('17c. A plain member who creates a workspace still writes that workspace\'s meta', async () => {
    const c = await json(`/v1/organisms/${orgId}/workspaces`, {
        method: 'POST', headers: auth(B.token),
        body: JSON.stringify({ name: 'B own', manifest: { objectTypes: [{ name: 'note', namespace: 'notes', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:note@1' }] } }),
    });
    assert(c.status === 201, `B creates a workspace ${c.status}: ${JSON.stringify(c.body.error)}`);
    const own = c.body.data.ws as string;
    // The organism holds the provisioned readme since 2026-12-05, so the creator's write is a new copy
    // under B's own name (201), which the workspace shows as the newer copy (services/workspace/meta-read.ts).
    const r = await json('/v1/memory', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ key: `organism.${orgId}.w.${own}.meta.readme`, value: '# B own\n\nWritten by the workspace\'s creator.', visibility: 'private' }) });
    assert(r.status === 200 || r.status === 201, `the creator's own meta write ${r.status}: ${JSON.stringify(r.body.error)}`);
    const read = await json(`/v1/organisms/${orgId}/workspace?ws=${own}`, { headers: auth(B.token) });
    assert(String(read.body.data?.readme ?? '').includes('Written by the workspace\'s creator.'), `the workspace shows the creator's readme: ${JSON.stringify(read.body.data?.readme ?? read.body.error)}`);
});

// ─── The same rule on the two doors that write a named key without the shared writer: the backup
//     import and the public copy (secaudit 2026-09, A6-9). The import let an organism key through with
//     only the declared-space check, so a member stored a copy of the manifest under their own name
//     and a non-member stored any organism key; the copy door asked nothing at all. ───
await test('17d. The import door asks the organism rule: B\'s manifest copy and C\'s key are refused and not stored; admin D still imports', async () => {
    const planted = { manifestVersion: '1.0', id: orgId, name: 'Coordination', kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }, { name: 'extra', schemaRef: 'schema:task@1', namespace: 'extra', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
    const manifestKey = `${root()}.meta.manifest`;
    const b = await json('/v1/memory/import', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ entries: [{ key: manifestKey, value: planted }], mode: 'overwrite' }) });
    assert(b.status === 200, `B's import answers ${b.status}: ${JSON.stringify(b.body.error)}`);
    assert(b.body.data.created === 0 && b.body.data.updated === 0, `B's manifest copy must not be stored: ${JSON.stringify(b.body.data)}`);
    const bFail = (b.body.data.failed as any[]).find(f => f.key === manifestKey);
    assert(!!bFail && /ACCESS_DENIED/.test(bFail.reason), `B's entry is listed as refused, with the code: ${JSON.stringify(b.body.data.failed)}`);
    const bOwn = await json(`/v1/memory/export?prefix=${encodeURIComponent(`${root()}.meta.`)}`, { headers: auth(B.token) });
    assert(!(bOwn.body.data.entries as any[]).some(e => e.key === manifestKey), `B holds no manifest copy: ${JSON.stringify(bOwn.body.data.entries)}`);

    const cKey = `organism.${orgId}.shared.notes.c-${Date.now()}`;
    const c = await json('/v1/memory/import', { method: 'POST', headers: auth(C!.token), body: JSON.stringify({ entries: [{ key: cKey, value: { note: 'not a member' } }] }) });
    assert(c.status === 200 && c.body.data.created === 0, `a non-member's organism key must not be stored: ${c.status} ${JSON.stringify(c.body.data ?? c.body.error)}`);
    assert((c.body.data.failed as any[]).some(f => f.key === cKey && /ACCESS_DENIED/.test(f.reason)), `C's entry is listed as refused: ${JSON.stringify(c.body.data.failed)}`);

    const d = await json('/v1/memory/import', { method: 'POST', headers: auth(D!.token), body: JSON.stringify({ entries: [{ key: `${root()}.meta.readme`, value: '# Coordination\n\nImported by an admin.' }], mode: 'overwrite' }) });
    assert(d.status === 200 && d.body.data.updated === 1 && d.body.data.failed.length === 0, `an organism manager still imports WS meta: ${JSON.stringify(d.body.data ?? d.body.error)}`);
});

await test('17e. The public copy door asks the same rule: C\'s agent cannot copy an organism key, and still copies an ordinary one', async () => {
    const ag = await json('/v1/agents', { method: 'POST', headers: auth(C!.token), body: JSON.stringify({ name: `copier${Date.now() % 100000}`, owner: C!.name, scopes: ['memory:read', 'memory:write'] }) });
    assert(ag.status === 201, `C's agent ${ag.status}: ${JSON.stringify(ag.body.error)}`);
    const gaii = ag.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(ag.body.data.private_key, gaii + ts) }) });
    assert(tok.status === 200, `C's agent token ${tok.status}`);
    const agentToken = tok.body.data.token as string;

    const orgKey = `organism.${orgId}.shared.pub-${Date.now()}`;
    const plainKey = `pubnote-${Date.now()}`;
    for (const key of [orgKey, plainKey]) {
        const w = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key, value: { text: 'public' }, visibility: 'public' }) });
        assert(w.status === 201, `A writes ${key} ${w.status}: ${JSON.stringify(w.body.error)}`);
    }
    const refused = await json('/v1/memory/copy', { method: 'POST', headers: auth(agentToken), body: JSON.stringify({ source_gaii: A_GHII, key: orgKey }) });
    assert(refused.status === 403, `a non-member's agent copying an organism key must be refused, got ${refused.status}: ${JSON.stringify(refused.body.data ?? refused.body.error)}`);
    const copied = await json('/v1/memory/copy', { method: 'POST', headers: auth(agentToken), body: JSON.stringify({ source_gaii: A_GHII, key: plainKey }) });
    assert(copied.status === 200, `an ordinary public key still copies: ${copied.status} ${JSON.stringify(copied.body.error)}`);
});

await test('17f. The decision door asks organism:invite, the word grant, revoke and the MCP decide path ask: an agent of A without it is refused, one with it decides', async () => {
    // Until 2026-10-02 this door was requireRole('agent'): any agent passed whatever its scopes, and an
    // app's own token (role app) was refused even when it held organism:invite, so the kit's
    // workspaceTeam Approve and Decline failed in every app.
    const ask = await json(`/v1/organisms/${orgId}/workspace-access`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ ws: WS, message: 'once more' }) });
    assert(ask.status === 201, `B asks ${ask.status}: ${JSON.stringify(ask.body.error)}`);
    const agentOf = async (scopes: string[]) => {
        const ag = await json('/v1/agents', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: `decider${Date.now() % 1000000}`, owner: A.name, scopes }) });
        assert(ag.status === 201, `A's agent ${ag.status}: ${JSON.stringify(ag.body.error)}`);
        const gaii = ag.body.data.agent.gaii as string;
        const ts = new Date().toISOString();
        const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(ag.body.data.private_key, gaii + ts) }) });
        assert(tok.status === 200, `agent token ${tok.status}`);
        return tok.body.data.token as string;
    };
    const plain = await agentOf(['memory:read']);
    const refused = await json(`/v1/organisms/${orgId}/workspace-access/decision`, { method: 'POST', headers: auth(plain), body: JSON.stringify({ ws: WS, requester: B.name, decision: 'approve' }) });
    assert(refused.status === 403, `an agent without organism:invite decided: ${refused.status} ${JSON.stringify(refused.body.data ?? refused.body.error)}`);
    const inviter = await agentOf(['memory:read', 'organism:invite']);
    const decided = await json(`/v1/organisms/${orgId}/workspace-access/decision`, { method: 'POST', headers: auth(inviter), body: JSON.stringify({ ws: WS, requester: B.name, decision: 'approve', role: 'viewer' }) });
    assert(decided.status === 200, `an agent with organism:invite decides: ${decided.status} ${JSON.stringify(decided.body.error)}`);
});

await test('18. removing a member closes the question they left open', async () => {
    // B asks again, so there is a genuinely pending request at the moment the membership ends. An open
    // request outlives the roster: it is a record in B's own namespace, and the reviewer's panel read
    // "no grant" as "waiting for you", so an ejected member kept asking from outside the organism.
    const revoke = await json(`/v1/organisms/${orgId}/workspace-access/decision`, {
        method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, requester: B.name, decision: 'deny' }),
    });
    assert(revoke.body.ok === true, `revoke before re-request: ${revoke.status}`);
    const again = await json(`/v1/organisms/${orgId}/workspace-access`, {
        method: 'POST', headers: auth(B.token), body: JSON.stringify({ ws: WS, message: 'let me back in' }),
    });
    assert(again.status === 201, `re-request ${again.status}: ${JSON.stringify(again.body.error)}`);
    const before = await json(`/v1/organisms/${orgId}/workspace-access?ws=${WS}`, { headers: auth(A.token) });
    assert((before.body.data.requests || []).find((x: any) => x.requester === B.name)?.status === 'pending',
        're-request should read as pending before the removal');

    const rm = await json(`/v1/organisms/${orgId}/members/${B.name}`, { method: 'DELETE', headers: auth(A.token) });
    assert(rm.body.ok === true, `remove B: ${rm.status} ${JSON.stringify(rm.body.error)}`);

    const after = await json(`/v1/organisms/${orgId}/workspace-access?ws=${WS}`, { headers: auth(A.token) });
    const req = (after.body.data.requests || []).find((x: any) => x.requester === B.name);
    assert(!!req, 'the request record vanished instead of being resolved');
    assert(req.status === 'withdrawn', `expected withdrawn, got "${req.status}"`);
});

// ─── Phase 4: the member read and the page routes ask membership ───
// secaudit2026oct22, routes/organisms/shared.ts canReadWsManifest no-membership-gate. The member read
// of a workspace's published records (GET …/workspace/records) and the page routes (…/frame,
// …/opened) decided on the manifest alone, which its creator owns. So a creator removed from the
// organism kept reading every member's published records. They ask canReadWorkspaceRecords now: the
// gate the workspace read answers to (an active member, then the manifest), or a non-member holding
// the grant of a creator who is still an active member (ruled by the developer on 2026-10-25).
let E: Awaited<ReturnType<typeof setupOwner>> | undefined;
let F: Awaited<ReturnType<typeof setupOwner>> | undefined;
let G: Awaited<ReturnType<typeof setupOwner>> | undefined;
let wsE = '';
let docE = '';

await test('19 fixture: E creates a workspace in A\'s organism, publishes a record and a page, and grants F (member) and G (not a member)', async () => {
    E = await setupOwner('e'); F = await setupOwner('f'); G = await setupOwner('g');
    for (const m of [E, F]) {
        const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(m.token), body: '{}' });
        assert(j.status === 200 || j.status === 201, `join ${j.status}: ${JSON.stringify(j.body.error)}`);
    }
    const w = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: auth(E.token), body: JSON.stringify({ name: 'Leaving', manifest: {
        manifestVersion: '1', name: 'Leaving', kind: 'project', objectTypes: [
            { name: 'item', namespace: 'shared.items', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:item@1' },
            { name: 'pages', namespace: 'shared.pages', mode: 'document', backing: 'memory', writeRole: 'member', schemaRef: 'schema:page@1' },
        ] } }) });
    assert(w.status === 201 && typeof w.body.data?.ws === 'string', `workspace ${w.status}: ${JSON.stringify(w.body.error)}`);
    wsE = w.body.data.ws;
    const p = await json(`/v1/organisms/${orgId}/workspace/records/publish`, { method: 'POST', headers: auth(E.token), body: JSON.stringify({ ws: wsE, namespace: 'shared.items', records: [{ id: 'i1', value: { name: 'item one' } }] }) });
    assert(p.status === 200 && p.body.data.published === 1, `publish ${p.status}: ${JSON.stringify(p.body.data ?? p.body.error)}`);
    const d = await json(`/v1/organisms/${orgId}/workspace/drafts`, { method: 'POST', headers: auth(E.token), body: JSON.stringify({ ws: wsE, space: 'pages', value: { title: 'Page', markdown: '# Page' } }) });
    assert(d.status === 200, `page draft ${d.status}: ${JSON.stringify(d.body.error)}`);
    docE = d.body.data.id;
    const dp = await json(`/v1/organisms/${orgId}/publish`, { method: 'POST', headers: auth(E.token), body: JSON.stringify({ ws: wsE, namespace: 'shared.pages', id: docE }) });
    assert(dp.status === 200, `page publish ${dp.status}: ${JSON.stringify(dp.body.error)}`);
    for (const m of [F, G]) {
        const g = await json(`/v1/organisms/${orgId}/workspace-access/grant`, { method: 'POST', headers: auth(E.token), body: JSON.stringify({ ws: wsE, grantee: m.name, role: 'viewer' }) });
        assert(g.status === 200, `grant ${m.name} ${g.status}: ${JSON.stringify(g.body.error)}`);
    }
});

const recordsAs = (t: string) => json(`/v1/organisms/${orgId}/workspace/records?ws=${wsE}&space=item`, { headers: auth(t) });
const openedAs = (t: string) => json(`/v1/organisms/${orgId}/workspace/documents/pages/${docE}/opened?ws=${wsE}`, { method: 'POST', headers: auth(t), body: '{}' });
const frameAs = (t: string) => json(`/v1/organisms/${orgId}/workspace/documents/pages/${docE}/frame?ws=${wsE}`, { method: 'POST', headers: auth(t), body: '{}' });

await test('19b. POSITIVE CONTROL: the creator, a member with the grant, a non-member with the grant and the organism\'s creator read the records', async () => {
    // G is not a member and holds E's grant: it reads while E is an active member
    // (e2e-workspace-member-records test 6 asserts the same use; 19d is the removal).
    for (const [who, t] of [['E', E!.token], ['F', F!.token], ['G', G!.token], ['A', A.token]] as const) {
        const r = await recordsAs(t);
        assert(r.status === 200 && (r.body.data.records as any[]).some(x => x.id === 'i1'), `${who}: ${r.status} ${JSON.stringify(r.body.data ?? r.body.error).slice(0, 200)}`);
    }
    const o = await openedAs(F!.token);
    assert(o.status === 200, `a member with the grant marks the page opened: ${o.status} ${JSON.stringify(o.body.error)}`);
});

await test('19c. The creator removed from the organism reads neither the records nor the page (404)', async () => {
    const rm = await json(`/v1/organisms/${orgId}/members/${E!.name}`, { method: 'DELETE', headers: auth(A.token) });
    assert(rm.body.ok === true, `remove E: ${rm.status} ${JSON.stringify(rm.body.error)}`);
    const r = await recordsAs(E!.token);
    assert(r.status === 404, `records: expected 404, got ${r.status} ${JSON.stringify(r.body.data ?? r.body.error).slice(0, 200)}`);
    const o = await openedAs(E!.token);
    assert(o.status === 404, `opened: expected 404, got ${o.status}`);
    const f = await frameAs(E!.token);
    assert(f.status === 404 && f.body.error?.code === 'NOT_FOUND', `frame: expected 404 NOT_FOUND, got ${f.status} ${f.body.error?.code}`);
    // The organism's creator still reads the workspace E left behind.
    const a = await recordsAs(A.token);
    assert(a.status === 200 && (a.body.data.records as any[]).some(x => x.id === 'i1'), `A after the removal: ${a.status}`);
});

await test('19d. A non-member holding the removed creator\'s grant reads neither the records nor the page (404)', async () => {
    // A grant opens these routes to a non-member only while the account that issued it is an active
    // member of the organism (ruled by the developer on 2026-10-25). E issued G's grant and was
    // removed in 19c; G was never a member.
    const r = await recordsAs(G!.token);
    assert(r.status === 404, `records: expected 404, got ${r.status} ${JSON.stringify(r.body.data ?? r.body.error).slice(0, 200)}`);
    const o = await openedAs(G!.token);
    assert(o.status === 404, `opened: expected 404, got ${o.status}`);
    const f = await frameAs(G!.token);
    assert(f.status === 404 && f.body.error?.code === 'NOT_FOUND', `frame: expected 404 NOT_FOUND, got ${f.status} ${f.body.error?.code}`);
    // F, a member holding the same creator's grant, is decided by the workspace read gate as before.
    const a = await recordsAs(A.token);
    assert(a.status === 200, `A still reads: ${a.status}`);
});

await test('Cleanup A + B + C + D', async () => {
    for (const m of [E, F, G]) if (m) await json(`/v1/owners/${m.name}`, { method: 'DELETE', headers: auth(m.token) });
    await json(`/v1/owners/${A.name}`, { method: 'DELETE', headers: auth(A.token) });
    await json(`/v1/owners/${B.name}`, { method: 'DELETE', headers: auth(B.token) });
    if (C) await json(`/v1/owners/${C.name}`, { method: 'DELETE', headers: auth(C.token) });
    if (D) await json(`/v1/owners/${D.name}`, { method: 'DELETE', headers: auth(D.token) });
});

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
process.exit(failed > 0 ? 1 : 0);
