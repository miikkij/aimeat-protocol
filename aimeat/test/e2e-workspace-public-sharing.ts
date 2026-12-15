/**
 * @file e2e-workspace-public-sharing.ts
 * @description E2E tests for document-space public sharing: the meta.share record + GET/PUT
 *   /v1/organisms/:id/workspace/share and the NO-AUTH public read endpoints
 *   (/workspace/public/documents + /public/document, JSON and ?format=md). Verifies that only
 *   PUBLISHED docs the share meta marks public are served, that drafts never leak, that per-doc
 *   overrides win over the space flag, and that the share write is creator/admin-gated.
 * @version-history
 *   2026-12-15 — Rule 2b: a share refused to a stranger and a share refused for a non-boolean map
 *     leave GET share as it was.
 *   2026-12-14 — 21c (portion 5 C6): a share to the organism's members refuses an agent on the
 *     organism's agent list whose owner is not a member, and admits the member's own agent.
 *   2026-12-13 — 23, 24 (F-2fb3bb847e): a share names at most 5 000 pages and 500 spaces; a call past
 *     that is refused and stores nothing, and a call that adds no entry is stored at the limit.
 *   2026-10-25 — 14c: the search index holds no word of the share password hash, and the record is
 *     still found by its key (secaudit2026oct22, search-index-prefix-oracle-on-masked-fields).
 *   v1.5.0 — 2026-10-17 — 21b: a share for the organism's members: anonymous 401, a signed-in
 *     outsider 403 SHARE_MEMBERS_ONLY, a member 200 (plan doc-mvcn6c7e4e5q V3.4).
 *   v1.4.0 — 2026-10-09 — 19b: a password change ends the share tokens minted under the old
 *     password (secrets audit 2026-10-09, S-6).
 *   v1.3.0 — 2026-10-09 — 14b: the generic memory routes show has_password, never the share
 *     password's hash (secrets audit 2026-10-09, finding 1.7).
 *   v1.2.0 — 2026-08-16 — August 2026 test-quality audit (e2e-workspace-public-sharing:103): the
 *     share write has TWO gates — active membership, then creator/admin — and only a NON-MEMBER was
 *     ever refused, so the second one was covered by nothing. This organism is join_policy 'open', so
 *     the case that matters is somebody who simply joins: test 3b has owner B join and then be
 *     refused 403, with the public documents endpoint read back at 404. Measured with the
 *     creator/admin block deleted: the plain member publishes the whole workspace (200, spaces.page
 *     true) — every member's documents on the anonymous internet — while e2e-workspace-public-records
 *     and e2e-signage-agent-faced stay green, because they repeat the same non-member shape.
 *   v1.1.0 — 2026-07-10 — TARGET-025 share access modes: password mode (unlock → X-Share-Token,
 *     wrong password generic 401, per-IP rate limit 429, member bypass), account mode
 *     (anon → 401 SHARE_ACCOUNT_REQUIRED, any authenticated account → 200), hash redaction
 *     (has_password only — the scrypt hash never appears in any response), PUT validation.
 *   v1.0.0 — 2026-06-09 — Initial: slice 1 (backend) of the workspace public-sharing plan.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workspace-public-sharing

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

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
/** Raw fetch that returns status + text (for ?format=md / no-auth markdown). */
async function raw(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, opts);
    return { status: res.status, contentType: res.headers.get('content-type') ?? '', text: await res.text() };
}

import { ownerSignIn } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { pinnedSqlitePath, serverDbUrl } from './helpers/server-db.js';
import { createStorage, type StorageProvider } from '../src/storage/storage-factory.js';

/** Register owner + an owner JWT (no agent needed — sharing is owner/member-driven). */
async function setupOwner(label: string) {
    const ownerName = `wsshare${label}${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: ownerName, display_name: 'WS Share', password: 'WsShare1234' }) });
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, ownerName, 'WsShare1234');
    return { ownerName, ownerToken: tok.body.data.token as string };
}

console.log('\n=== AIMEAT Workspace Public Sharing E2E Test ===\n');

let A!: Awaited<ReturnType<typeof setupOwner>>;
let B!: Awaited<ReturnType<typeof setupOwner>>;
await test('Setup owner A (creator) + owner B (outsider)', async () => { A = await setupOwner('a'); B = await setupOwner('b'); });

let orgId = '';
const WS = 'ws1';
const root = () => `organism.${orgId}.w.${WS}`;
const AH = () => ({ Authorization: `Bearer ${A.ownerToken}` });

await test('Seed organism + workspace (registry + manifest with a document space) + two published pages + one draft', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: AH(), body: JSON.stringify({ name: 'Share Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}`); orgId = o.body.data.organism.id;

    await json('/v1/memory', { method: 'POST', headers: AH(), body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Handbook', createdAt: new Date().toISOString(), createdBy: A.ownerName }] }, visibility: 'private' }) });
    const manifest = {
        manifestVersion: '1.0', id: orgId, name: 'Handbook', kind: 'project', status: 'active',
        objectTypes: [
            { name: 'page', schemaRef: 'schema:page@1', namespace: 'shared.pages', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'document' },
        ],
    };
    const mr = await json('/v1/memory', { method: 'POST', headers: AH(), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: manifest, visibility: 'private' }) });
    assert(mr.status === 201 || mr.status === 200, `manifest ${mr.status}`);

    // Two PUBLISHED pages (.latest) and one DRAFT-only page (.draft, must never be served publicly).
    const pub = async (id: string, title: string, markdown: string) =>
        json('/v1/memory', { method: 'POST', headers: AH(), body: JSON.stringify({ key: `${root()}.shared.pages.${id}.latest`, value: { id, title, markdown }, visibility: 'private' }) });
    await pub('intro', 'Introduction', '# Introduction\n\nWelcome to the handbook.');
    await pub('rules', 'House Rules', '# House Rules\n\nBe kind.');
    await json('/v1/memory', { method: 'POST', headers: AH(), body: JSON.stringify({ key: `${root()}.shared.pages.secret.draft`, value: { id: 'secret', title: 'Secret Draft', markdown: '# Secret\n\nNot published.' }, visibility: 'private' }) });
});

// ── Before sharing: nothing is public ──
await test('1. public documents 404 before anything is shared (no disclosure)', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    assert(r.status === 404, `expected 404, got ${r.status}`);
});

await test('2. GET share returns the empty default for a member (owner A)', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { headers: AH() });
    assert(r.status === 200, `status ${r.status}`);
    assert(r.body.data.share.public === false, 'public=false by default');
});

await test('3. share write is gated: owner B (not a member/creator) gets 403', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: { Authorization: `Bearer ${B.ownerToken}` }, body: JSON.stringify({ spaces: { page: true } }) });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body.error || r.body)}`);
    const share = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { headers: AH() });
    assert(share.body.data?.share?.public === false && !share.body.data?.share?.spaces?.page, `a refused share changed the state: ${JSON.stringify(share.body.data?.share)}`);
});

// Test 3 refuses a NON-MEMBER, who is stopped by the first of the route's two gates. The second one
// — creator/admin — was exercised by nothing, and this organism is join_policy 'open': anyone on the
// node can join. A plain member publishing the workspace would put every member's documents on the
// anonymous internet, which is the one act this gate exists to reserve.
await test('3b. A plain MEMBER (not creator/admin) cannot publish the workspace → 403', async () => {
    const join = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: { Authorization: `Bearer ${B.ownerToken}` }, body: JSON.stringify({}) });
    assert(join.status === 200 || join.status === 201, `B joins the open organism: ${join.status} ${JSON.stringify(join.body?.error)}`);

    const r = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${B.ownerToken}` }, body: JSON.stringify({ spaces: { page: true } }),
    });
    assert(r.status === 403, `a plain member must be refused, got ${r.status}: ${JSON.stringify(r.body.error || r.body)}`);

    // …and nothing became public on the way.
    const pub = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    assert(pub.status === 404, `nothing may be public after the refusal, got ${pub.status}`);
});

// ── Make the whole 'page' space public ──
await test('4. owner A makes the page space public (PUT share)', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ spaces: { page: true } }) });
    assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body.error || r.body)}`);
    assert(r.body.data.share.spaces.page === true, 'space flag set');
});

await test('5. public documents (NO AUTH) returns the two published pages, NOT the draft', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    assert(r.status === 200, `status ${r.status}`);
    const ids = (r.body.data.documents || []).map((d: any) => d.id).sort();
    assert(JSON.stringify(ids) === JSON.stringify(['intro', 'rules']), `expected intro+rules, got ${JSON.stringify(ids)}`);
    assert(!ids.includes('secret'), 'draft-only page must never be served');
});

await test('6. ?format=md returns concatenated markdown with both titles', async () => {
    const r = await raw(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}&format=md`);
    assert(r.status === 200, `status ${r.status}`);
    assert(r.contentType.includes('text/markdown'), `content-type ${r.contentType}`);
    assert(r.text.includes('## Introduction') && r.text.includes('## House Rules'), 'both page titles present');
    assert(r.text.includes('Welcome to the handbook') && !r.text.includes('Not published'), 'published body present, draft absent');
});

await test('7. single public document (NO AUTH) returns one page; ?format=md returns its markdown', async () => {
    const j = await json(`/v1/organisms/${orgId}/workspace/public/document?ws=${WS}&type=page&id=intro`);
    assert(j.status === 200 && j.body.data.document.title === 'Introduction', `single doc json: ${JSON.stringify(j.body)}`);
    const m = await raw(`/v1/organisms/${orgId}/workspace/public/document?ws=${WS}&type=page&id=intro&format=md`);
    assert(m.status === 200 && m.contentType.includes('text/markdown') && m.text.includes('# Introduction'), `single doc md: ${m.status} ${m.contentType}`);
});

// ── Per-doc override beats the space flag ──
await test('8. a per-doc override (rules:false) excludes that doc even though the space is public', async () => {
    const put = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ docs: { 'page/rules': false } }) });
    assert(put.status === 200, `put ${put.status}`);
    const r = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    const ids = (r.body.data.documents || []).map((d: any) => d.id).sort();
    assert(JSON.stringify(ids) === JSON.stringify(['intro']), `rules must be excluded, got ${JSON.stringify(ids)}`);
    // and the excluded doc 404s individually
    const one = await json(`/v1/organisms/${orgId}/workspace/public/document?ws=${WS}&type=page&id=rules`);
    assert(one.status === 404, `excluded doc must 404, got ${one.status}`);
});

await test('9. merge semantics: a later PUT with only docs keeps the earlier spaces flag', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { headers: AH() });
    assert(r.body.data.share.spaces.page === true, 'space flag survived the docs-only PUT');
    assert(r.body.data.share.docs['page/rules'] === false, 'doc override persisted');
});

// ── Per-doc opt-in while the space is private ──
await test('10. turning the space off but a single doc on serves only that doc', async () => {
    const put = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ spaces: { page: false }, docs: { 'page/rules': true, 'page/intro': false } }) });
    assert(put.status === 200, `put ${put.status}`);
    const r = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    const ids = (r.body.data.documents || []).map((d: any) => d.id).sort();
    assert(JSON.stringify(ids) === JSON.stringify(['rules']), `only rules should show, got ${JSON.stringify(ids)}`);
});

await test('11. unknown ws / unknown org → 404 (no disclosure)', async () => {
    const a = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=nope`);
    const b = await json(`/v1/organisms/no-such-org/workspace/public/documents?ws=${WS}`);
    assert(a.status === 404 && b.status === 404, `expected 404/404, got ${a.status}/${b.status}`);
});

await test('12. PUT validation: a non-boolean spaces map is rejected (400)', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ spaces: { page: 'yes' } }) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
    const share = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { headers: AH() });
    assert(share.body.data?.share?.spaces?.page === false && share.body.data?.share?.docs?.['page/rules'] === true, `a refused PUT changed the share: ${JSON.stringify(share.body.data?.share)}`);
});

// ── TARGET-025: access modes (open / password / account) ──
const SHARE_PW = 'sesame-4242';

await test('13. PUT validation: bad access value → 400; access password without a password → 400', async () => {
    const bad = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'vip' }) });
    assert(bad.status === 400, `bad access expected 400, got ${bad.status}`);
    const noPw = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'password' }) });
    assert(noPw.status === 400, `password mode without password expected 400, got ${noPw.status}`);
    const shortPw = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'password', password: 'ab' }) });
    assert(shortPw.status === 400, `too-short password expected 400, got ${shortPw.status}`);
});

await test('14. set access password + password; response/GET carry has_password, NEVER the hash', async () => {
    const put = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'password', password: SHARE_PW }) });
    assert(put.status === 200, `put ${put.status}: ${JSON.stringify(put.body.error || put.body)}`);
    assert(put.body.data.share.access === 'password' && put.body.data.share.has_password === true, `redacted share state: ${JSON.stringify(put.body.data.share)}`);
    const get = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { headers: AH() });
    assert(get.body.data.share.access === 'password' && get.body.data.share.has_password === true, 'GET reflects access + has_password');
    const dumped = JSON.stringify(put.body) + JSON.stringify(get.body);
    assert(!dumped.includes('passwordHash') && !dumped.includes('v2:'), 'the scrypt hash must never appear in any response');
});

await test('14b. the generic memory routes show has_password, never the hash, of the share record', async () => {
    // HOLE (secrets audit 2026-10-09, finding 1.7): the share record is an ordinary memory record, and
    // GET /v1/memory/:key, the list and the search returned its scrypt hash to the creator and to
    // every agent or app reading the creator's memory.
    const key = `${root()}.meta.share`;
    const one = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: AH() });
    assert(one.status === 200, `read ${one.status}`);
    assert(one.body.data.value.has_password === true, `has_password shown: ${JSON.stringify(one.body.data.value)}`);
    const list = await json(`/v1/memory?prefix=${encodeURIComponent(`organism.${orgId}.`)}&limit=500`, { headers: AH() });
    const search = await json('/v1/memory/search?q=share', { headers: AH() });
    for (const [door, body] of [['read', one.body], ['list', list.body], ['search', search.body]] as const) {
        const text = JSON.stringify(body);
        assert(!text.includes('passwordHash'), `${door} carries the passwordHash field`);
        assert(!/\$scrypt|v2:[0-9a-f]{16,}/.test(text), `${door} carries the hash value: ${text.slice(0, 200)}`);
    }
});

await test('14c. the search index holds no word of the share password hash; the record is still found by its key', async () => {
    // secaudit2026oct22 (search-index-prefix-oracle-on-masked-fields). Search matches a word at its
    // start, so a hit or a miss on a hex prefix of an indexed hash recovers it character by character.
    // The masked fields are left out of the search text the index is built from.
    const key = `${root()}.meta.share`;
    const provider = (process.env.AIMEAT_DB ?? '') as StorageProvider;
    const dbUrl = serverDbUrl();
    const sqlitePath = pinnedSqlitePath();
    assert((provider === 'sqlite' && !!sqlitePath) || (provider === 'postgres-kysely' && !!dbUrl), `backend "${provider}" is not reachable from this process`);
    const storage = await createStorage({ provider, sqlitePath, dbUrl });
    const { items } = await storage.listAllMemory({ prefix: key, limit: 5 });
    const hash = String((items.find(r => r.key === key)?.value as { passwordHash?: string } | undefined)?.passwordHash ?? '');
    const [, salt, derived] = hash.split(':');
    assert(!!salt && !!derived, `the stored share record carries a v2 hash: ${hash.slice(0, 3)}`);
    const hits = async (q: string) => {
        const r = await json(`/v1/memory/search?prefix=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}`, { headers: AH() });
        assert(r.status === 200, `search ${r.status}`);
        return JSON.stringify(r.body.data).includes(key);
    };
    assert(!(await hits(salt.slice(0, 6))), 'a prefix of the stored salt finds the share record');
    assert(!(await hits(derived.slice(0, 6))), 'a prefix of the stored key finds the share record');
    assert(await hits('share'), 'the share record is no longer found by its key');
});

await test('15. password mode: anonymous public reads → 401 SHARE_PASSWORD_REQUIRED (list, single, md)', async () => {
    const list = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    assert(list.status === 401 && list.body.error.code === 'SHARE_PASSWORD_REQUIRED', `list: ${list.status} ${JSON.stringify(list.body.error)}`);
    const one = await json(`/v1/organisms/${orgId}/workspace/public/document?ws=${WS}&type=page&id=rules`);
    assert(one.status === 401 && one.body.error.code === 'SHARE_PASSWORD_REQUIRED', `single: ${one.status}`);
    const md = await raw(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}&format=md`);
    assert(md.status === 401, `md: ${md.status}`);
});

await test('16. unlock with the wrong password → generic 401 INVALID_PASSWORD', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/share/unlock`, { method: 'POST', body: JSON.stringify({ ws: WS, password: 'wrong-password' }) });
    assert(r.status === 401 && r.body.error.code === 'INVALID_PASSWORD', `${r.status} ${JSON.stringify(r.body.error)}`);
});

let shareToken = '';
await test('17. unlock with the right password → share token; X-Share-Token opens the reads', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/share/unlock`, { method: 'POST', body: JSON.stringify({ ws: WS, password: SHARE_PW }) });
    assert(r.status === 200 && typeof r.body.data.share_token === 'string', `unlock: ${r.status} ${JSON.stringify(r.body.error || {})}`);
    shareToken = r.body.data.share_token;
    const list = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { 'X-Share-Token': shareToken } });
    assert(list.status === 200, `tokened list: ${list.status}`);
    const ids = (list.body.data.documents || []).map((d: any) => d.id);
    assert(JSON.stringify(ids) === JSON.stringify(['rules']), `share flags still apply under token, got ${JSON.stringify(ids)}`);
    const md = await raw(`/v1/organisms/${orgId}/workspace/public/document?ws=${WS}&type=page&id=rules&format=md`, { headers: { 'X-Share-Token': shareToken } });
    assert(md.status === 200 && md.text.includes('# House Rules'), `tokened md: ${md.status}`);
});

await test('18. a tampered/garbage token does not open the reads', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { 'X-Share-Token': shareToken.slice(0, -4) + 'AAAA' } });
    assert(r.status === 401 && r.body.error.code === 'SHARE_PASSWORD_REQUIRED', `${r.status} ${JSON.stringify(r.body.error)}`);
});

await test('19. an authenticated org member (creator A) passes the password gate without a token', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: AH() });
    assert(r.status === 200, `member read: ${r.status}`);
});

await test('19b. changing the password ends every share token minted under the old one', async () => {
    // HOLE (secrets audit 2026-10-09, S-6): the share token named only the organism and the
    // workspace, so a token unlocked with the old password kept opening the reads for its whole
    // 24 hours after the owner changed the password to shut that person out.
    const before = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { 'X-Share-Token': shareToken } });
    assert(before.status === 200, `the token opens the reads before the change: ${before.status}`);
    const put = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'password', password: `${SHARE_PW}-new` }) });
    assert(put.status === 200, `password change ${put.status}`);
    const after = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { 'X-Share-Token': shareToken } });
    assert(after.status === 401 && after.body.error.code === 'SHARE_PASSWORD_REQUIRED', `the old token still opens the reads: ${after.status}`);
    const unlock = await json(`/v1/organisms/${orgId}/workspace/share/unlock`, { method: 'POST', body: JSON.stringify({ ws: WS, password: `${SHARE_PW}-new` }) });
    assert(unlock.status === 200, `unlock with the new password: ${unlock.status}`);
    const fresh = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { 'X-Share-Token': unlock.body.data.share_token } });
    assert(fresh.status === 200, `a token under the new password opens the reads: ${fresh.status}`);
});

await test('20. unlock brute force hits the per-IP rate limit (429)', async () => {
    let got429 = false;
    for (let i = 0; i < 12; i++) {
        const r = await json(`/v1/organisms/${orgId}/workspace/share/unlock`, { method: 'POST', body: JSON.stringify({ ws: WS, password: `nope-${i}` }) });
        if (r.status === 429) { got429 = true; break; }
        assert(r.status === 401, `attempt ${i}: expected 401/429, got ${r.status}`);
    }
    assert(got429, 'expected a 429 within 12 rapid attempts (limit 10 / 15 min per IP)');
});

await test('21. account mode: anonymous → 401 SHARE_ACCOUNT_REQUIRED; any signed-in account (non-member B) → 200', async () => {
    const put = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'account' }) });
    assert(put.status === 200 && put.body.data.share.access === 'account', `put ${put.status}`);
    const anon = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    assert(anon.status === 401 && anon.body.error.code === 'SHARE_ACCOUNT_REQUIRED', `anon: ${anon.status} ${JSON.stringify(anon.body.error)}`);
    const b = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { Authorization: `Bearer ${B.ownerToken}` } });
    assert(b.status === 200, `signed-in non-member: ${b.status}`);
});

await test('21b. organism mode: anonymous → 401, a signed-in outsider → 403 SHARE_MEMBERS_ONLY, a member → 200', async () => {
    // Only the members of the workspace's own organism (plan doc-mvcn6c7e4e5q V3.4). B joined in 3b.
    const put = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'organism' }) });
    assert(put.status === 200 && put.body.data.share.access === 'organism', `put ${put.status} ${JSON.stringify(put.body.error)}`);
    const anon = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    assert(anon.status === 401, `anon: ${anon.status}`);
    const outsider = await setupOwner('c');
    const out = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { Authorization: `Bearer ${outsider.ownerToken}` } });
    assert(out.status === 403 && out.body.error.code === 'SHARE_MEMBERS_ONLY', `outsider: ${out.status} ${JSON.stringify(out.body.error)}`);
    const member = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { Authorization: `Bearer ${B.ownerToken}` } });
    assert(member.status === 200, `member: ${member.status}`);
    await json(`/v1/owners/${outsider.ownerName}`, { method: 'DELETE', headers: { Authorization: `Bearer ${outsider.ownerToken}` } });
});

await test('21c. organism mode: an agent on the organism\'s agent list whose owner is not a member → 403; the member\'s own agent → 200', async () => {
    // Portion 5 C6 (security review 2026-12, decided 2026-12-14): a share to the organism's members
    // admits an agent only when its owner is an active member, the rule of the organism's audience
    // (services/audience.ts isOrganismMember). The list entry is planted in storage: attaching it
    // needs the owner's membership, and a departure takes the owner's agents off the list.
    const outsider = await setupOwner('d');
    const stray = await connectAgentByDevice(BASE, { owner: outsider.ownerName, ownerToken: outsider.ownerToken, name: 'stray', scopes: ['memory:read'] });
    const memberAgent = await connectAgentByDevice(BASE, { owner: B.ownerName, ownerToken: B.ownerToken, name: 'helper', scopes: ['memory:read'] });
    const provider = (process.env.AIMEAT_DB ?? '') as StorageProvider;
    const storage = await createStorage({ provider, sqlitePath: pinnedSqlitePath(), dbUrl: serverDbUrl() });
    const org = await storage.getOrganism(orgId);
    assert(!!org, 'the organism is read');
    const strayGaii = String(stray.answer.gaii ?? '');
    assert(strayGaii.startsWith('stray#'), `the device answer names the agent: ${strayGaii}`);
    const listed = await storage.updateOrganism(orgId, { agentGaiis: [...org!.agentGaiis, strayGaii] });
    assert(!!listed?.agentGaiis.includes(strayGaii), `the stray agent is listed: ${strayGaii}`);
    try {
        const put = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'organism' }) });
        assert(put.status === 200, `put ${put.status}`);
        const s = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { Authorization: `Bearer ${stray.token}` } });
        assert(s.status === 403 && s.body.error?.code === 'SHARE_MEMBERS_ONLY', `listed agent of a non-member: ${s.status} ${JSON.stringify(s.body.error)}`);
        const m = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { Authorization: `Bearer ${memberAgent.token}` } });
        assert(m.status === 200, `the member's agent: ${m.status} ${JSON.stringify(m.body.error)}`);
    } finally {
        const now = await storage.getOrganism(orgId);
        if (now) await storage.updateOrganism(orgId, { agentGaiis: now.agentGaiis.filter(g => g !== strayGaii) });
        await json(`/v1/owners/${outsider.ownerName}`, { method: 'DELETE', headers: { Authorization: `Bearer ${outsider.ownerToken}` } });
    }
});

await test('22. back to open + password cleared: anonymous reads work again, has_password=false', async () => {
    const put = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ access: 'open', password: null }) });
    assert(put.status === 200 && put.body.data.share.access === 'open' && put.body.data.share.has_password === false, `put: ${JSON.stringify(put.body.data?.share)}`);
    const r = await json(`/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`);
    assert(r.status === 200, `open read: ${r.status}`);
});

// F-2fb3bb847e: the docs and spaces maps had no entry limit, so one call could store a share record of
// any size the request body allowed, which every public read of the workspace resolves. A share names
// at most 5 000 pages (the most published pages one space hands out) and 500 spaces; a call that adds
// no entry is never refused, so a share at the limit can still be changed and closed.
const manyDocs = (n: number, from = 0, v = false) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`page/bulk${from + i}`, v]));
const shareOf = async () => (await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { headers: AH() })).body.data.share;

await test('23. FAIL: a share call that would leave more than 5 000 pages in the share is refused, and nothing is stored', async () => {
    const before = Object.keys((await shareOf()).docs ?? {}).length;
    const r = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ docs: manyDocs(5001) }) });
    assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `5 001 pages: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data?.share?.public)}`);
    assert(Object.keys((await shareOf()).docs ?? {}).length === before, 'the refused call stored entries');
    const sp = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ spaces: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`space${i}`, false])) }) });
    assert(sp.status === 400 && sp.body.error?.code === 'INVALID_INPUT', `501 spaces: ${sp.status} ${JSON.stringify(sp.body.error)}`);
});

await test('24. use kept: pages up to the limit are stored, a call that adds no page is stored at the limit, and one more page is refused', async () => {
    const have = Object.keys((await shareOf()).docs ?? {}).length;
    const fill = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ docs: manyDocs(5000 - have) }) });
    assert(fill.status === 200, `fill to the limit: ${fill.status} ${JSON.stringify(fill.body.error)}`);
    assert(Object.keys((await shareOf()).docs ?? {}).length === 5000, 'the share holds 5 000 pages');
    const change = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ docs: { 'page/intro': true, 'page/bulk0': false } }) });
    assert(change.status === 200, `a change at the limit: ${change.status} ${JSON.stringify(change.body.error)}`);
    const more = await json(`/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { method: 'PUT', headers: AH(), body: JSON.stringify({ docs: { 'page/onemore': true } }) });
    assert(more.status === 400 && more.body.error?.code === 'INVALID_INPUT', `one more page: ${more.status} ${JSON.stringify(more.body.error)}`);
    const r = await json(`/v1/organisms/${orgId}/workspace/public/document?ws=${WS}&type=page&id=intro`);
    assert(r.status === 200, `the shared page is read: ${r.status}`);
});

await test('Cleanup owner A', async () => { const r = await json(`/v1/owners/${A.ownerName}`, { method: 'DELETE', headers: AH() }); assert(r.status === 200, `del ${r.status}`); });
await test('Cleanup owner B', async () => { const r = await json(`/v1/owners/${B.ownerName}`, { method: 'DELETE', headers: { Authorization: `Bearer ${B.ownerToken}` } }); assert(r.status === 200, `del ${r.status}`); });

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
process.exit(failed > 0 ? 1 : 0);
