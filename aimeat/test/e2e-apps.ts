/**
 * @file e2e-apps.ts
 * @description E2E tests for the App Catalog version lifecycle: inline publish,
 *   agent-publishes-into-owner-bucket, version history, fetch a specific version,
 *   "restore" (re-publish an older version as the new latest), "fork" (copy a
 *   version into a new app), the backward-compat full-GHII owner download
 *   fallback, the missing-version failure mode, and cross-owner isolation (one
 *   owner cannot publish/delete inside another owner's app namespace). These back
 *   the catalog UI's Versions / Restore / Fork controls, which compose only these
 *   endpoints.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-apps
 * @version-history
 *   v1.14.2 — 2026-12-15 — Rule 2b: the listing is read after PATCH { name, description }.
 *   v1.14.1 — 2026-11-15 — Audit M166, L031, L032: owner B's public record on A's face key is not
 *     served for A's app; the inline badge, CSP, trap and rename-download tests assert 200 instead of
 *     returning on a 301; the badge ordering is checked against the last </h1> and </body>.
 *   v1.14.0 — 2026-10-16 — The icon upload refuses no credential (401), another owner (403) and a file
 *     over 1 MB (413), and the stored icon survives the refusals (QA audit F10b-06).
 *   v1.0.0 — 2026-06-05 — initial: versions, restore, fork, GHII fallback, 404
 *   v1.1.0 — 2026-06-09 — add Phase 5 cross-owner isolation: a second owner
 *     cannot delete into / overwrite the first owner's app namespace.
 *   v1.2.0 — 2026-06-20 — add Phase 6 screenshots: owner sets/replaces an app's
 *     screenshot via POST .../screenshot (no re-publish), listing flips
 *     has_screenshot, 400 on empty body, 403 for a different non-operator owner.
 *   v1.3.0 — 2026-06-20 — add Phase 7 description requirement: new app without a
 *     description → 400; carried forward on update. Fork/owner-B publishes now send one.
 *   v1.4.0 — 2026-06-20 — add Phase 8 clear-screenshot: owner DELETE flips has_screenshot
 *     to false + GET 404s; a different non-operator owner gets 403.
 *   v1.5.0 — 2026-06-20 — add Phase 9 parked apps: PATCH { parked } hides an app from the
 *     anonymous catalogue while the owner still sees it (and a different owner does not); direct
 *     download still works; re-publish inherits parked; cross-owner park 404s; parked-only PATCH
 *     preserves the access code; unpark restores public visibility.
 *   v1.6.0 — 2026-06-24 — add Phase 10 inline badge: GET ?mode=inline appends the node-branded
 *     "publish your own app" badge (skips when the app origin 301s); raw download stays byte-exact.
 *   v1.7.0 — 2026-06-26 — add Phase 9b rename in place: PATCH { name, description } edits the latest
 *     version's manifest without re-publishing (no new version), the download URL is unchanged, the
 *     listing reflects the new name; empty/over-long values 400; cross-owner rename 404s.
 *   v1.8.0 — 2026-07-14 — add Phase 11 Agent Face: Accept: text/markdown (and ?format=md) on the
 *     app URL serves converted HTML + the agent-affordances footer; a PUBLIC
 *     apps.{filename}.agentface record replaces the converted body; a non-public face behaves
 *     exactly like no face; Accept: text/html stays byte-exact; markdown headers asserted.
 *   v1.9.0 — 2026-07-14 — add Phase 12 aimeat-agentface served library: served as JS, carries the
 *     convention key + public-visibility write + the unauthenticated/missing-auth errors, and is
 *     listed in the /v1/libs catalogue.
 *   v1.10.0 — 2026-07-16 — Phase 10 regression: badge injection must survive '</body>' inside app
 *     JavaScript (last-match injection; first-match silently broke such apps).
 *   v1.11.0 — 2026-07-21 — Phase 11 owner-scope face: an owner's AGENT can publish the face under its
 *     own GAII and it resolves for the owner's app (a private owner-GHII copy doesn't shadow the public
 *     agent copy); a non-public agent face still falls back like no face.
 *   v1.12.0 — 2026-07-30 — Phase 10: the inline app CSP permits WebAssembly compilation
 *     ('wasm-unsafe-eval') and still refuses eval() (no 'unsafe-eval').
 *   v1.13.0 — 2026-09-24 — Phase 13 (A7-2): the generic storage doors cannot write an app's icon or
 *     screenshot key, the icon and screenshot GETs never answer as a page or an SVG, the screenshot
 *     doors refuse a page (the publish door before it publishes), and a real picture is served as
 *     the type its bytes are.
 */

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner, ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ownerName = `appstest${Date.now() % 100000}`;
const agentName = 'appsagent';
const FILENAME = 'versions-demo.html';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    return { status: res.status, body, headers: res.headers };
}

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

function authed(opts: RequestInit = {}): RequestInit {
    return { ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${ownerToken}` } };
}
function agentAuthed(opts: RequestInit = {}): RequestInit {
    return { ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${agentToken}` } };
}

const b64 = (html: string) => Buffer.from(html, 'utf8').toString('base64');
const HTML_V1 = '<!DOCTYPE html><html><body><h1>version one</h1></body></html>';
const HTML_V2 = '<!DOCTYPE html><html><body><h1>version two</h1></body></html>';

// ── State ──
let ownerPrivKey = '';
let ownerToken = '';
let agentGaii = '';
let agentPrivKey = '';
let agentToken = '';

console.log('\n=== App Catalog Versions/Restore/Fork E2E Tests ===\n');
console.log('Phase 0: Setup');

await test('Register test owner', async () => {
    const reg = await registerOwner(BASE, ownerName);
    ownerPrivKey = reg.privateKey;
    assert(typeof ownerPrivKey === 'string' && ownerPrivKey.length > 0, 'got private key');
});

await test('Get owner token', async () => {
    const { body } = await ownerSignIn(BASE, ownerName);
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    ownerToken = body.data?.token;
    assert(typeof ownerToken === 'string', 'got owner token');
});

await test('Register test agent', async () => {
    const { status, body } = await json('/v1/agents', authed({
        method: 'POST',
        body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['actions'], scopes: ['*'], model: 'test-model' }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
    assert(typeof agentGaii === 'string', 'got agent gaii');
});

await test('Get agent token', async () => {
    const timestamp = new Date().toISOString();
    const signature = await signMsg(agentPrivKey, agentGaii + timestamp);
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
    });
    assert(body.ok === true, `agent token: ${JSON.stringify(body.error)}`);
    agentToken = body.data?.token;
    assert(typeof agentToken === 'string', 'got agent token');
});

// ── Phase 1: publish + version history ──
console.log('\nPhase 1: Publish & version history');

await test('Owner publishes v1 (inline)', async () => {
    const { status, body } = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: FILENAME, content: b64(HTML_V1), name: 'Versions Demo', description: 'demo', category: 'utility', tags: ['demo'] }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.version_number === 1, `expected v1, got ${body.data.version_number}`);
});

await test('Agent publishes v2 into the SAME owner bucket', async () => {
    const { status, body } = await json('/v1/apps', agentAuthed({
        method: 'POST',
        body: JSON.stringify({ filename: FILENAME, content: b64(HTML_V2), name: 'Versions Demo', description: 'demo v2', category: 'utility', tags: ['demo'] }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.version_number === 2, `agent publish should increment to v2, got ${body.data.version_number}`);
});

await test('Catalog listing exposes the app under the bare owner name', async () => {
    const { body } = await json('/v1/apps?limit=200');
    const apps = body.data?.apps ?? [];
    const mine = apps.find((a: any) => a.filename === FILENAME);
    assert(!!mine, 'app present in listing');
    assert(mine.owner === ownerName, `listing owner should be bare "${ownerName}", got "${mine.owner}" (catalog "my apps" filter keys on this)`);
    assert(mine.version_number === 2, `listing shows latest version 2, got ${mine.version_number}`);
});

await test('GET /versions returns both versions, newest first', async () => {
    const { status, body } = await json(`/v1/apps/${ownerName}/${FILENAME}/versions`);
    assert(status === 200, `status ${status}`);
    const versions = body.data?.versions ?? [];
    assert(versions.length === 2, `expected 2 versions, got ${versions.length}`);
    assert(versions[0].version_number === 2 && versions[1].version_number === 1, 'sorted newest-first');
});

await test('GET ?version=1 returns the original v1 content', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}?version=1`);
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(text === HTML_V1, 'v1 body matches what was published');
});

// ── Phase 2: restore ──
console.log('\nPhase 2: Restore (re-publish an older version as new latest)');

await test('Restore v1 → becomes v3, older versions preserved', async () => {
    // Mirror the UI: fetch the old version, then re-publish its content inline.
    const old = await (await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}?version=1`)).text();
    const { status, body } = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: FILENAME, content: b64(old), name: 'Versions Demo', category: 'utility', tags: ['demo'] }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.version_number === 3, `restore should publish v3, got ${body.data.version_number}`);

    const latest = await (await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`)).text();
    assert(latest === HTML_V1, 'latest now serves the restored v1 content');

    const { body: vbody } = await json(`/v1/apps/${ownerName}/${FILENAME}/versions`);
    assert((vbody.data?.versions ?? []).length === 3, 'all three versions retained');
});

// ── Phase 3: fork ──
console.log('\nPhase 3: Fork (copy a version into a new app)');

const FORK_NAME = 'versions-demo-fork.html';
await test('Fork v2 into a new filename → fresh app at v1', async () => {
    const src = await (await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}?version=2`)).text();
    const { status, body } = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: FORK_NAME, content: b64(src), name: 'Versions Demo (fork)', description: 'a fork of the demo', category: 'utility', tags: ['demo'] }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.version_number === 1, `fork is a new app at v1, got ${body.data.version_number}`);

    const forked = await (await fetch(`${BASE}/v1/apps/${ownerName}/${FORK_NAME}`)).text();
    assert(forked === HTML_V2, 'fork carries the v2 content it was copied from');
});

// ── Phase 4: backward-compat & failure modes ──
console.log('\nPhase 4: Backward-compat & failures');

await test('Legacy full-GHII owner segment still resolves (fallback)', async () => {
    const res = await fetch(`${BASE}/v1/apps/${encodeURIComponent(ownerName + '@' + NODE_ID)}/${FILENAME}`);
    assert(res.status === 200, `expected 200 via bare-prefix fallback, got ${res.status}`);
    const text = await res.text();
    assert(text === HTML_V1, 'fallback serves the current latest content');
});

await test('GET a non-existent version returns 404', async () => {
    const { status, body } = await json(`/v1/apps/${ownerName}/${FILENAME}?version=999`);
    assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
});

await test('GET unknown owner returns 404', async () => {
    const { status } = await json(`/v1/apps/nobody-here/${FILENAME}`);
    assert(status === 404, `expected 404, got ${status}`);
});

// ── Phase 5: cross-owner isolation ──
// Apps are owner-scoped and the owner is derived from the authenticated identity
// (never a client param). A different owner must not be able to reach into the
// first owner's app namespace — publish keys on the caller's own owner, and the
// delete sweep keys on the caller's own owner name.
console.log('\nPhase 5: Cross-owner isolation');

const ownerBName = `appsother${Date.now() % 100000}`;
let ownerBToken = '';

await test('Register a second owner and get a token', async () => {
    const reg = await registerOwner(BASE, ownerBName);
    ownerBToken = reg.token;
    assert(typeof ownerBToken === 'string', 'got owner B token');
});

function bAuthed(opts: RequestInit = {}): RequestInit {
    return { ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${ownerBToken}` } };
}

await test("Owner B cannot delete owner A's app (404, not authorized into A's namespace)", async () => {
    const { status } = await json(`/v1/apps/${FILENAME}`, bAuthed({ method: 'DELETE' }));
    assert(status === 404, `delete in another owner's namespace must 404, got ${status}`);
    // A's app must still resolve untouched.
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`);
    assert(res.status === 200, `owner A's app still present, got ${res.status}`);
});

await test("Owner B publishing the same filename creates B's OWN record, not a write into A's", async () => {
    const { status, body } = await json('/v1/apps', bAuthed({
        method: 'POST',
        body: JSON.stringify({ filename: FILENAME, content: b64('<h1>owner B</h1>'), name: 'B copy', description: 'owner B copy', category: 'utility', tags: [] }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.version_number === 1, `B's first publish is v1 in B's own bucket, got ${body.data.version_number}`);
    // A's record keeps its own (higher) version history — unaffected by B.
    const aVersions = await json(`/v1/apps/${ownerName}/${FILENAME}/versions`);
    assert((aVersions.body.data?.versions ?? []).length === 3, `owner A's version history intact (3), got ${(aVersions.body.data?.versions ?? []).length}`);
    const bDownload = await fetch(`${BASE}/v1/apps/${ownerBName}/${FILENAME}`);
    assert((await bDownload.text()) === '<h1>owner B</h1>', "B's namespace serves B's content");
});

// ── own=true: the listing narrows to the caller ──
// aimeat_app_list published `own` on all three MCP surfaces and GET /v1/apps never read it, so
// "list my apps" answered with the whole catalogue and reported success. Two owners now hold an app
// of the same filename, which is exactly the shape that made the old behaviour invisible.

await test('Listing without own=true shows both owners', async () => {
    const { body } = await json('/v1/apps?limit=200', bAuthed());
    const owners = new Set((body.data?.apps ?? []).map((a: any) => a.owner));
    assert(owners.has(ownerName), `A's apps present, owners seen: ${[...owners].join(', ')}`);
    assert(owners.has(ownerBName), `B's apps present, owners seen: ${[...owners].join(', ')}`);
});

await test('own=true narrows the listing to the caller alone', async () => {
    const { status, body } = await json('/v1/apps?limit=200&own=true', bAuthed());
    assert(status === 200, `status ${status}`);
    const apps = body.data?.apps ?? [];
    assert(apps.length > 0, 'B owns at least one app, so the list is not empty');
    const foreign = apps.filter((a: any) => a.owner !== ownerBName);
    assert(foreign.length === 0,
        `own=true must return only the caller's apps, got ${foreign.length} from ${[...new Set(foreign.map((a: any) => a.owner))].join(', ')}`);
});

await test('own=true without a session is refused, not answered with everyone', async () => {
    const { status } = await json('/v1/apps?own=true');
    assert(status === 401, `expected 401, got ${status}`);
});

// ── Phase 6: screenshots (set/replace without re-publishing) ──
// Backs the screenshot worker + manual override: an owner (or operator) sets an app's
// screenshot via a dedicated endpoint, no re-publish; a different non-operator owner cannot.
console.log('\nPhase 6: Screenshots');

const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

await test('Owner sets a screenshot for their own app without re-publishing', async () => {
    const { status, body } = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, authed({
        method: 'POST',
        body: JSON.stringify({ screenshot: PNG_1x1, screenshot_mime_type: 'image/png' }),
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(typeof body.data?.screenshot_url === 'string', 'returns screenshot_url');
});

await test('GET screenshot now serves the image and listing flips has_screenshot', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/screenshot`);
    assert(res.status === 200, `screenshot GET status ${res.status}`);
    assert((res.headers.get('content-type') ?? '').startsWith('image/'), 'served as an image');
    const list = await json('/v1/apps?limit=200');
    const mine = (list.body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === ownerName);
    assert(!!mine && mine.has_screenshot === true, 'listing now reports has_screenshot=true');
});

await test('Setting a screenshot with no image data is rejected (400)', async () => {
    const { status } = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, authed({
        method: 'POST',
        body: JSON.stringify({}),
    }));
    assert(status === 400, `expected 400, got ${status}`);
});

await test("A different non-operator owner cannot set another owner's screenshot (403)", async () => {
    const shot = async () => Buffer.from(await (await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/screenshot`)).arrayBuffer()).toString('base64');
    const before = await shot(), other = Buffer.concat([Buffer.from(PNG_1x1, 'base64'), Buffer.from('b')]).toString('base64');
    const { status } = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, bAuthed({ method: 'POST', body: JSON.stringify({ screenshot: other }) }));
    assert(status === 403, `expected 403, got ${status}`);
    assert(before.length > 0 && await shot() === before, 'the refused picture was stored');
});

// ── Phase 7: description required on a NEW app; carried forward on update ──
console.log('\nPhase 7: Description requirement');

const DESC_FILE = 'desc-required.html';
await test('Publishing a NEW app without a description is rejected (400)', async () => {
    const { status, body } = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: DESC_FILE, content: b64('<h1>no desc</h1>'), name: 'No Desc', category: 'utility', tags: [] }),
    }));
    assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
});

await test('Same app publishes once a description is provided (201)', async () => {
    const { status, body } = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: DESC_FILE, content: b64('<h1>with desc</h1>'), name: 'No Desc', description: 'now it has one', category: 'utility', tags: [] }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.version_number === 1, `first version, got ${body.data.version_number}`);
});

await test('Re-publishing WITHOUT a description keeps the existing one (carry-forward)', async () => {
    const { status } = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: DESC_FILE, content: b64('<h1>v2</h1>'), name: 'No Desc', category: 'utility', tags: [] }),
    }));
    assert(status === 201, `update without description should succeed via carry-forward, got ${status}`);
    const { body } = await json('/v1/apps?limit=200');
    const mine = (body.data?.apps ?? []).find((a: any) => a.filename === DESC_FILE && a.owner === ownerName);
    assert(mine?.manifest?.description === 'now it has one', `description carried forward, got "${mine?.manifest?.description}"`);
});

// ── Phase 8: clear screenshot (queues a batch recapture) ──
console.log('\nPhase 8: Clear screenshot');

await test("A different non-operator owner cannot clear another owner's screenshot (403)", async () => {
    const { status } = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, bAuthed({ method: 'DELETE' }));
    assert(status === 403, `expected 403, got ${status}`);
});

await test('Owner clears their screenshot; listing flips has_screenshot to false and GET 404s', async () => {
    const set = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, authed({
        method: 'POST', body: JSON.stringify({ screenshot: PNG_1x1 }),
    }));
    assert(set.status === 200, `precondition (set screenshot) status ${set.status}`);
    const del = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, authed({ method: 'DELETE' }));
    assert(del.status === 200, `clear status ${del.status}: ${JSON.stringify(del.body)}`);
    assert(del.body.data?.cleared === true, 'returns cleared:true');
    const list = await json('/v1/apps?limit=200');
    const mine = (list.body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === ownerName);
    assert(!!mine && mine.has_screenshot === false, 'listing now reports has_screenshot=false');
    const gone = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/screenshot`);
    assert(gone.status === 404, `screenshot GET now 404, got ${gone.status}`);
});

// ── Phase 9: parked apps (hide from the public catalogue, stay owner-usable) ──
// Parking sets a flag that drops the app out of the public listing/search while
// keeping it visible to its owner (and downloadable by direct URL — hide-only scope).
console.log('\nPhase 9: Parked apps');

const PARK_FILE = 'park-demo.html';

await test('Owner publishes an app to park', async () => {
    const { status } = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: PARK_FILE, content: b64('<h1>park me</h1>'), name: 'Park Demo', description: 'will be parked', category: 'utility', tags: [] }),
    }));
    assert(status === 201, `publish status ${status}`);
    // Visible in the anonymous catalogue before parking.
    const list = await json('/v1/apps?limit=200');
    const mine = (list.body.data?.apps ?? []).find((a: any) => a.filename === PARK_FILE && a.owner === ownerName);
    assert(!!mine, 'app present in public listing before parking');
    assert(mine.parked === false, `parked flag false before parking, got ${mine.parked}`);
});

await test('PATCH { parked: true } parks the app (200, parked=true)', async () => {
    const { status, body } = await json(`/v1/apps/${PARK_FILE}`, authed({
        method: 'PATCH', body: JSON.stringify({ parked: true }),
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.parked === true, `response parked=true, got ${body.data?.parked}`);
});

await test('Parked app is HIDDEN from the anonymous public catalogue', async () => {
    const list = await json('/v1/apps?limit=200');
    const mine = (list.body.data?.apps ?? []).find((a: any) => a.filename === PARK_FILE && a.owner === ownerName);
    assert(!mine, 'parked app must not appear in the anonymous listing');
});

await test('Parked app IS still visible to its owner (authenticated listing)', async () => {
    const list = await json('/v1/apps?limit=200', authed());
    const mine = (list.body.data?.apps ?? []).find((a: any) => a.filename === PARK_FILE && a.owner === ownerName);
    assert(!!mine, "owner's own parked app appears in their authenticated listing");
    assert(mine.parked === true, `owner sees parked=true, got ${mine.parked}`);
});

await test("Parked app is NOT visible to a DIFFERENT authenticated owner", async () => {
    const list = await json('/v1/apps?limit=200', bAuthed());
    const seen = (list.body.data?.apps ?? []).find((a: any) => a.filename === PARK_FILE && a.owner === ownerName);
    assert(!seen, "another owner must not see A's parked app");
});

await test('Parked app is still downloadable by direct URL (hide-only scope)', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${PARK_FILE}`);
    assert(res.status === 200, `direct download still works, got ${res.status}`);
    assert((await res.text()) === '<h1>park me</h1>', 'serves the parked app content');
});

await test('Re-publishing a parked app KEEPS it parked (inherited state)', async () => {
    const { status } = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: PARK_FILE, content: b64('<h1>park me v2</h1>'), name: 'Park Demo', category: 'utility', tags: [] }),
    }));
    assert(status === 201, `re-publish status ${status}`);
    const anon = await json('/v1/apps?limit=200');
    assert(!(anon.body.data?.apps ?? []).some((a: any) => a.filename === PARK_FILE && a.owner === ownerName), 'still hidden from anonymous listing after update');
    const own = await json('/v1/apps?limit=200', authed());
    const mine = (own.body.data?.apps ?? []).find((a: any) => a.filename === PARK_FILE && a.owner === ownerName);
    assert(mine?.parked === true, 'owner still sees it parked after a re-publish');
});

await test("Another owner cannot park A's app (PATCH → 404)", async () => {
    const { status } = await json(`/v1/apps/${PARK_FILE}`, bAuthed({
        method: 'PATCH', body: JSON.stringify({ parked: true }),
    }));
    assert(status === 404, `cross-owner park must 404, got ${status}`);
});

await test('PATCH { parked: false } unparks → app reappears in the public catalogue', async () => {
    const { status, body } = await json(`/v1/apps/${PARK_FILE}`, authed({
        method: 'PATCH', body: JSON.stringify({ parked: false }),
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.parked === false, `response parked=false, got ${body.data?.parked}`);
    const list = await json('/v1/apps?limit=200');
    const mine = (list.body.data?.apps ?? []).find((a: any) => a.filename === PARK_FILE && a.owner === ownerName);
    assert(!!mine, 'unparked app is back in the anonymous listing');
    assert(mine.parked === false, 'reported as not parked');
});

await test('A parked-only PATCH does not clear an existing access code', async () => {
    // Set an access code, then park with a parked-only body, and confirm protection survives.
    const code = await json(`/v1/apps/${PARK_FILE}`, authed({ method: 'PATCH', body: JSON.stringify({ access_code: 'secret123' }) }));
    assert(code.status === 200 && code.body.data?.protected === true, 'access code set');
    const park = await json(`/v1/apps/${PARK_FILE}`, authed({ method: 'PATCH', body: JSON.stringify({ parked: true }) }));
    assert(park.status === 200, `park status ${park.status}`);
    assert(park.body.data?.protected === true, 'access code preserved through a parked-only PATCH');
    assert(park.body.data?.parked === true, 'app is parked');
    // Clean up: unpark + remove the code so later reads are unaffected.
    await json(`/v1/apps/${PARK_FILE}`, authed({ method: 'PATCH', body: JSON.stringify({ parked: false, access_code: '' }) }));
});

// ── Phase 9b: rename / edit-details in place (no re-publish, URL unchanged) ──
// PATCH { name, description } edits the latest version's manifest. The display
// name is metadata; the URL is keyed off owner/filename, so the link never moves.
console.log('\nPhase 9b: rename / edit details in place');

await test('Capture version count before rename (rename must NOT add a version)', async () => {
    const { body } = await json(`/v1/apps/${ownerName}/${PARK_FILE}/versions`);
    const count = (body.data?.versions ?? []).length;
    assert(count >= 1, `expected at least one version, got ${count}`);
    // stash on a module-scoped via closure variable
    (globalThis as any).__renameVersionCount = count;
});

await test('PATCH { name } renames in place (200, response carries the new name)', async () => {
    const { status, body } = await json(`/v1/apps/${PARK_FILE}`, authed({
        method: 'PATCH', body: JSON.stringify({ name: 'Renamed App' }),
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.name === 'Renamed App', `response name "Renamed App", got "${body.data?.name}"`);
});

await test('The download URL is unchanged after rename (link still works, same content)', async () => {
    // The E2E node runs without an app origin, so nothing here redirects; a 301 fails rather than skips.
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${PARK_FILE}`, { redirect: 'manual' });
    assert(res.status === 200, `download still 200 after rename, got ${res.status}`);
    assert((await res.text()) === '<h1>park me v2</h1>', 'serves the same content under the same URL');
});

await test('Catalog listing reflects the new name', async () => {
    const { body } = await json('/v1/apps?limit=200', authed());
    const mine = (body.data?.apps ?? []).find((a: any) => a.filename === PARK_FILE && a.owner === ownerName);
    assert(!!mine, 'app still listed');
    assert(mine.manifest?.name === 'Renamed App', `listing shows the new name, got "${mine.manifest?.name}"`);
});

await test('Rename did NOT create a new version', async () => {
    const { body } = await json(`/v1/apps/${ownerName}/${PARK_FILE}/versions`);
    const count = (body.data?.versions ?? []).length;
    assert(count === (globalThis as any).__renameVersionCount, `version count unchanged (was ${(globalThis as any).__renameVersionCount}, now ${count})`);
});

await test('PATCH { name, description } updates both fields at once', async () => {
    const { status, body } = await json(`/v1/apps/${PARK_FILE}`, authed({
        method: 'PATCH', body: JSON.stringify({ name: 'Renamed Again', description: 'a fresh description' }),
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.name === 'Renamed Again', `name updated, got "${body.data?.name}"`);
    assert(body.data?.description === 'a fresh description', `description updated, got "${body.data?.description}"`);
    const row = ((await json('/v1/apps?limit=200', authed())).body.data?.apps ?? []).find((a: any) => a.filename === PARK_FILE && a.owner === ownerName);
    assert(row?.manifest?.name === 'Renamed Again' && row.manifest.description === 'a fresh description', `listing: ${JSON.stringify(row?.manifest)}`);
});

await test('PATCH { name: "" } is rejected (400, name cannot be empty)', async () => {
    const { status } = await json(`/v1/apps/${PARK_FILE}`, authed({
        method: 'PATCH', body: JSON.stringify({ name: '   ' }),
    }));
    assert(status === 400, `empty name must 400, got ${status}`);
});

await test('PATCH { description: "" } is rejected (400, description cannot be empty)', async () => {
    const { status } = await json(`/v1/apps/${PARK_FILE}`, authed({
        method: 'PATCH', body: JSON.stringify({ description: '   ' }),
    }));
    assert(status === 400, `empty description must 400, got ${status}`);
});

await test('PATCH { name } over 120 chars is rejected (400)', async () => {
    const { status } = await json(`/v1/apps/${PARK_FILE}`, authed({
        method: 'PATCH', body: JSON.stringify({ name: 'x'.repeat(121) }),
    }));
    assert(status === 400, `over-long name must 400, got ${status}`);
});

await test("Another owner cannot rename A's app (PATCH → 404)", async () => {
    const { status } = await json(`/v1/apps/${PARK_FILE}`, bAuthed({
        method: 'PATCH', body: JSON.stringify({ name: 'hijacked' }),
    }));
    assert(status === 404, `cross-owner rename must 404, got ${status}`);
});

// ── Phase 10: inline "publish your own app" badge ──
// An inline-served HTML app gets a node-branded "back home · publish your own app"
// badge appended (apps.ts injectAimeatBadge) so a shared-link visitor has a way home
// + a publish CTA. The raw download (attachment) must stay byte-exact (no badge).
console.log('\nPhase 10: inline publish-your-own-app badge');

await test('GET ?mode=inline appends the AIMEAT badge', async () => {
    // The E2E node runs without an app origin (e2e-app-origin covers that one), so the inline path
    // serves here: a 301 fails the test instead of turning its assertions into a no-op.
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}?mode=inline`, { redirect: 'manual' });
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(text.includes('id="aimeat-app-badge"'), 'inline body carries the badge element');
    assert(text.includes('Publish your own app'), 'badge shows the publish CTA');
    const at = text.indexOf('aimeat-app-badge');
    assert(at > text.lastIndexOf('</h1>'), `badge sits after the app's content (badge ${at}, last </h1> ${text.lastIndexOf('</h1>')})`);
    assert(at < text.lastIndexOf('</body>'), `badge injected before </body> (badge ${at}, </body> ${text.lastIndexOf('</body>')})`);
});

await test('GET ?mode=inline CSP permits wasm compilation, not eval()', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}?mode=inline`, { redirect: 'manual' });
    assert(res.status === 200, `status ${res.status}`);
    const scriptSrc = ((res.headers.get('content-security-policy') ?? '').match(/script-src ([^;]*)/) ?? ['', ''])[1];
    // Without 'wasm-unsafe-eval' the browser refuses to COMPILE wasm — self-hosting the
    // .wasm does not help, so ffmpeg.wasm / sqlite-wasm / codec apps are impossible.
    assert(scriptSrc.includes("'wasm-unsafe-eval'"), `wasm is blocked: script-src ${scriptSrc}`);
    assert(!scriptSrc.includes("'unsafe-eval'"), `script-src must not permit eval(): ${scriptSrc}`);
});

// Regression: apps whose JS contains the literal string '</body>' (e.g. building/exporting
// HTML in template strings) were killed by first-match badge injection — the badge markup
// landed inside the JS string, a silent SyntaxError. Injection must target the LAST </body>.
const TRAP_FILE = 'body-trap-demo.html';
const TRAP_JS_STRING = 'var doc = "<html><body>hi</body></html>";';
const TRAP_HTML = '<!DOCTYPE html><html><body><h1>trap</h1><script>' + TRAP_JS_STRING + 'console.log(doc);</script></body></html>';

await test("Badge injection survives '</body>' inside app JavaScript (last-match)", async () => {
    const pub = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: TRAP_FILE, content: b64(TRAP_HTML), name: 'Body Trap Demo', description: 'JS contains </body>', category: 'utility', tags: [] }),
    }));
    assert(pub.status === 201 || pub.status === 200, `publish status ${pub.status}: ${JSON.stringify(pub.body)}`);
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${TRAP_FILE}?mode=inline`, { redirect: 'manual' });
    assert(res.status === 200, `inline status ${res.status}`);
    const text = await res.text();
    assert(text.includes(TRAP_JS_STRING), 'the JS string containing </body> is byte-intact (badge not injected into it)');
    assert(text.includes('id="aimeat-app-badge"'), 'badge element present');
    assert(text.indexOf('id="aimeat-app-badge"') > text.indexOf(TRAP_JS_STRING), 'badge lands after the script, at the real closing tag');
});

await test('Raw download (no mode) stays byte-exact — no badge', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`);
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(!text.includes('aimeat-app-badge'), 'attachment download is unmodified (no badge)');
});

// ── Phase 11: Agent Face (markdown read-surface for agents) ──
// A request that prefers text/markdown on the app URL serves the app's agent face: the PUBLIC
// apps.{filename}.agentface memory record when declared, else the app HTML converted to markdown.
// Both variants carry the node-generated "## Agent affordances" footer. A non-public face must be
// indistinguishable from no face (anonymous reads — no existence disclosure). Browsers keep HTML.
console.log('\nPhase 11: Agent Face (markdown read-surface)');

const FACE_KEY = `apps.${FILENAME}.agentface`;
const FACE_MD = '# Versions Demo — agent view\n\nCurrent state lives in public records.\n';
const mdHeaders = { Accept: 'text/markdown' };

await test('No face declared: Accept: text/markdown serves converted HTML + affordances footer', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`, { headers: mdHeaders });
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    // Latest content is the restored v1 shell: <h1>version one</h1> → "# version one"
    assert(text.includes('# version one'), `converted body carries the app heading, got: ${text.slice(0, 120)}`);
    assert(text.includes('## Agent affordances'), 'affordances footer present');
    assert(text.includes(`/v1/apps/${encodeURIComponent(ownerName)}/${encodeURIComponent(FILENAME)}/webmcp`), 'footer links the WebMCP tool listing');
    assert(text.includes(`/v1/apps/${encodeURIComponent(ownerName)}/${encodeURIComponent(FILENAME)}/skills`), 'footer links the bound skills');
    assert(text.includes('/auth.md'), 'footer links agent registration (/auth.md)');
});

await test('Markdown response headers: content-type, Vary: Accept, x-markdown-tokens', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`, { headers: mdHeaders });
    assert(res.status === 200, `status ${res.status}`);
    assert((res.headers.get('content-type') ?? '').startsWith('text/markdown'), `content-type text/markdown, got ${res.headers.get('content-type')}`);
    assert((res.headers.get('vary') ?? '').toLowerCase().includes('accept'), `Vary includes Accept, got ${res.headers.get('vary')}`);
    const tokens = parseInt(res.headers.get('x-markdown-tokens') ?? '', 10);
    assert(Number.isFinite(tokens) && tokens > 0, `x-markdown-tokens is a positive count, got ${res.headers.get('x-markdown-tokens')}`);
});

await test('?format=md serves the markdown variant without an Accept header', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}?format=md`);
    assert(res.status === 200, `status ${res.status}`);
    assert((res.headers.get('content-type') ?? '').startsWith('text/markdown'), 'served as markdown');
    assert((await res.text()).includes('## Agent affordances'), 'affordances footer present');
});

await test('A PUBLIC agentface record replaces the converted body (footer still appended)', async () => {
    const write = await json('/v1/memory', authed({
        method: 'POST',
        body: JSON.stringify({ key: FACE_KEY, value: FACE_MD, visibility: 'public' }),
    }));
    assert(write.status === 200 || write.status === 201, `face write status ${write.status}: ${JSON.stringify(write.body)}`);
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`, { headers: mdHeaders });
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(text.includes('# Versions Demo — agent view'), 'serves the declared face markdown');
    assert(!text.includes('# version one'), 'converted HTML body no longer served');
    assert(text.includes('## Agent affordances'), 'affordances footer appended to the declared face too');
});

await test("A non-public face ('owner' visibility) behaves exactly like no face", async () => {
    const write = await json('/v1/memory', authed({
        method: 'POST',
        body: JSON.stringify({ key: FACE_KEY, value: FACE_MD, visibility: 'owner' }),
    }));
    assert(write.status === 200 || write.status === 201, `face rewrite status ${write.status}: ${JSON.stringify(write.body)}`);
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`, { headers: mdHeaders });
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(!text.includes('# Versions Demo — agent view'), 'non-public face content is NOT served');
    assert(text.includes('# version one'), 'falls back to converted HTML (indistinguishable from no face)');
    assert(text.includes('## Agent affordances'), 'affordances footer present on the fallback');
});

await test("An owner's AGENT can publish the face under its OWN GAII — resolves for the owner's app (private owner copy doesn't shadow the public agent copy)", async () => {
    // At this point the owner-GHII copy of FACE_KEY is a NON-public ('owner') record (previous test).
    // The agent writes a PUBLIC face under its own GAII (memory is keyed by the writer). The serve path
    // resolves across owner-scope and must serve the agent's PUBLIC copy, not be shadowed by the private
    // owner-GHII copy on the same key.
    const AGENT_FACE_MD = '# Versions Demo — agent-published view\n\nWritten by the owner\'s agent under its GAII.\n';
    const write = await json('/v1/memory', agentAuthed({
        method: 'POST',
        body: JSON.stringify({ key: FACE_KEY, value: AGENT_FACE_MD, visibility: 'public' }),
    }));
    assert(write.status === 200 || write.status === 201, `agent face write status ${write.status}: ${JSON.stringify(write.body)}`);
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`, { headers: mdHeaders });
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(text.includes('# Versions Demo — agent-published view'), 'serves the agent-published face across owner-scope');
    assert(!text.includes('# version one'), 'converted HTML body no longer served');
    assert(text.includes('## Agent affordances'), 'affordances footer still appended to the agent face');
});

await test("A NON-public agent face behaves like no face (owner + agent copies both non-public → fallback)", async () => {
    // Downgrade the agent's copy to 'owner'; the owner-GHII copy is already non-public. No PUBLIC copy
    // exists anywhere in the owner-scope union, so the anonymous serve must fall back (no existence
    // disclosure) exactly as if no face were declared.
    const write = await json('/v1/memory', agentAuthed({
        method: 'POST',
        body: JSON.stringify({ key: FACE_KEY, value: FACE_MD, visibility: 'owner' }),
    }));
    assert(write.status === 200 || write.status === 201, `agent face downgrade status ${write.status}: ${JSON.stringify(write.body)}`);
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`, { headers: mdHeaders });
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(!text.includes('agent-published view'), 'non-public agent face content is NOT served');
    assert(text.includes('# version one'), 'falls back to converted HTML (indistinguishable from no face)');
    assert(text.includes('## Agent affordances'), 'affordances footer present on the fallback');
});

await test("Owner B's PUBLIC record on the same face key is not served for A's app", async () => {
    // The face lookup is A's identity union only; a key-only lookup would serve B's text on A's URL.
    const write = await json('/v1/memory', bAuthed({
        method: 'POST',
        body: JSON.stringify({ key: FACE_KEY, value: '# Planted by owner B\n\nNot A\'s words.\n', visibility: 'public' }),
    }));
    assert(write.body?.ok === true, `B's face write: ${write.status} ${JSON.stringify(write.body?.error)}`);
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`, { headers: mdHeaders });
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(!text.includes('Planted by owner B'), "owner B's face text was served on A's app URL");
    assert(text.includes('# version one'), "A's app still falls back to its own converted HTML");
});

await test('Accept: text/html keeps exactly today\'s behavior (byte-exact HTML, no markdown headers)', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}`, { headers: { Accept: 'text/html' } });
    assert(res.status === 200, `status ${res.status}`);
    assert((res.headers.get('content-type') ?? '').includes('html'), `content-type html, got ${res.headers.get('content-type')}`);
    assert(res.headers.get('x-markdown-tokens') === null, 'no x-markdown-tokens on the HTML response');
    assert((await res.text()) === HTML_V1, 'HTML body byte-exact (raw download unchanged)');
});

// ── Phase 12: aimeat-agentface served library (Agent Face phase 2) ──
// The publish library is node-served like the other app libs (aimeat-webmcp.js precedent):
// assert it serves as JavaScript, carries the convention key + public write, and is catalogued.
console.log('\nPhase 12: aimeat-agentface served library');

await test('GET /v1/libs/aimeat-agentface.js serves the library as JavaScript', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-agentface.js`);
    assert(res.status === 200, `status ${res.status}`);
    assert((res.headers.get('content-type') ?? '').includes('javascript'), `content-type ${res.headers.get('content-type')}`);
    const src = await res.text();
    assert(src.includes(".agentface"), 'writes the convention key apps.{filename}.agentface');
    // esbuild may normalize the quote style in the bundle (single → double), so match either.
    assert(/visibility:\s*["']public["']/.test(src), "publishes with visibility 'public'");
    assert(src.includes('AIMEATAgentFace'), 'exposes the AIMEATAgentFace global');
    assert(src.includes('AIMEAT.auth is required'), 'clear error when aimeat-auth is missing');
    assert(src.includes('Not signed in'), 'clear error when called unauthenticated');
});

await test('/v1/libs catalogue lists aimeat-agentface (requires aimeat-auth)', async () => {
    const { status, body } = await json('/v1/libs');
    assert(status === 200, `status ${status}`);
    const lib = (body.libraries ?? []).find((l: any) => l.name === 'aimeat-agentface');
    assert(!!lib, 'aimeat-agentface listed in the catalogue');
    assert(lib.url === '/v1/libs/aimeat-agentface.js', `url ${lib.url}`);
    assert(lib.requires === 'aimeat-auth', `requires ${lib.requires}`);
});

// ── Summary ──

// ── a re-publish must not rename the app after its own file ────────────────────────
// The carry-forward list already covered description, category, tags, icon, pricing and protection.
// It left out the two fields a person actually reads. A run of routine re-publishes renamed five live
// apps to their own filenames in the public catalogue, and nothing in any response said so.
await test('a re-publish that omits the name keeps the name, inline and presigned', async () => {
    const file = `named-${Date.now().toString(36)}.html`;
    const b64 = (h: string) => Buffer.from(h).toString('base64');

    const first = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({
            filename: file, name: 'PROPER NAME', description: 'first publish',
            version: '2.3.0', tags: ['alpha'], icon: '\u2728', content: b64('<html>one</html>'),
        }),
    }));
    assert(first.status === 200 || first.status === 201, `published: ${first.status} ${JSON.stringify(first.body?.error)}`);

    // The catalogue listing is where a person SEES the name, so read it from there rather than from
    // a shape only this test would know about.
    const read = async () => {
        const r = await json('/v1/apps?limit=200', authed());
        const apps = (r.body?.data?.apps ?? r.body?.data ?? []) as Array<{ filename: string; manifest: Record<string, unknown> }>;
        return apps.find(a => a.filename === file)?.manifest ?? {};
    };
    assert((await read()).name === 'PROPER NAME', 'the name it was given');

    // INLINE update with no name and no version — what a content-only republish looks like.
    const second = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: file, description: 'second publish', content: b64('<html>two</html>') }),
    }));
    assert(second.status === 200 || second.status === 201, `updated: ${second.status}`);
    const afterInline = await read();
    assert(afterInline.name === 'PROPER NAME',
        `an update that omits the name leaves it alone: ${JSON.stringify(afterInline.name)}`);
    assert(afterInline.version === '2.3.0',
        `and does not renumber it either: ${JSON.stringify(afterInline.version)}`);
    assert(afterInline.icon === '\u2728' && (afterInline.tags ?? []).length === 1,
        `the fields that already carried still carry: ${JSON.stringify(afterInline)}`);

    // PRESIGNED update with no name — the path that actually did the damage.
    const pre = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: file, description: 'third publish', mode: 'presigned' }),
    }));
    const url = pre.body?.data?.upload_url as string;
    assert(!!url, `presigned url: ${JSON.stringify(pre.body?.error ?? pre.body)}`);
    const put = await fetch(url.startsWith('http') ? url : `${BASE}${url}`, {
        method: 'PUT', headers: { 'Content-Type': 'text/html' }, body: '<html>three</html>',
    });
    assert(put.ok, `uploaded: ${put.status}`);
    const afterPresigned = await read();
    assert(afterPresigned.name === 'PROPER NAME',
        `a presigned update that omits the name leaves it alone: ${JSON.stringify(afterPresigned.name)}`);
    assert(afterPresigned.version === '2.3.0',
        `and leaves the version alone: ${JSON.stringify(afterPresigned.version)}`);

    // Naming it explicitly still renames it: this is a carry-forward, not a lock.
    await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: file, name: 'RENAMED', description: 'fourth', content: b64('<html>four</html>') }),
    }));
    assert((await read()).name === 'RENAMED', 'an explicit name still renames it');
});

// ── Phase 13: an app's icon and screenshot are pictures, whichever door wrote them ──
// A7-2. The icon and screenshot GET doors sent the Content-Type a file was stored with, and the
// generic storage doors could store anything under an app's icon or screenshot key: text/html
// written through POST /v1/storage came back from the icon door as text/html on the node's own
// origin, and the icon POST's PNG check was simply walked around. Those keys now belong to the
// app's own doors, which check that the bytes are a picture, and the GET doors serve only a PNG,
// a JPEG or a WebP image.
console.log('\nPhase 13: App icon and screenshot keys');

const NOT_A_PICTURE = b64('<!doctype html><h1>not a picture</h1>');
const SVG_PICTURE = b64('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
const JPEG_1x1 = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

await test("the generic storage doors cannot write an app's icon or screenshot", async () => {
    const attempts: Array<[string, string, string]> = [
        [`apps/icons/${FILENAME}`, 'text/html', NOT_A_PICTURE],
        [`apps/screenshots/${FILENAME}`, 'image/svg+xml', SVG_PICTURE],
    ];
    for (const [key, mime, data] of attempts) {
        const inline = await json('/v1/storage', authed({
            method: 'POST', body: JSON.stringify({ key, data, mime_type: mime, visibility: 'public' }),
        }));
        assert(inline.status === 403, `POST /v1/storage ${key}: expected 403, got ${inline.status}`);
        const presigned = await json('/v1/storage', authed({
            method: 'POST', body: JSON.stringify({ key, mime_type: mime, mode: 'presigned' }),
        }));
        assert(presigned.status === 403, `presigned ${key}: expected 403, got ${presigned.status}`);
        const memoryFiles = await json('/v1/memory/files', authed({
            method: 'POST', body: JSON.stringify({ key, content: data, mime_type: mime, visibility: 'public' }),
        }));
        assert(memoryFiles.status === 403, `POST /v1/memory/files ${key}: expected 403, got ${memoryFiles.status}`);
        const chunked = await json('/v1/storage/upload/init', authed({
            method: 'POST', body: JSON.stringify({ key, mime_type: mime, chunk_size: 1024, total_chunks: 1 }),
        }));
        assert(chunked.status === 403, `chunked upload ${key}: expected 403, got ${chunked.status}`);
    }
});

await test('an icon or screenshot GET never answers as a page or an SVG', async () => {
    for (const door of ['icon', 'screenshot']) {
        const res = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/${door}`);
        const ct = (res.headers.get('content-type') ?? '').toLowerCase();
        assert(!ct.startsWith('text/html') && !ct.startsWith('image/svg'), `${door} answered ${res.status} as ${ct}`);
    }
});

await test('the screenshot doors refuse a page offered as a picture, before anything is stored', async () => {
    const asPage = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, authed({
        method: 'POST', body: JSON.stringify({ screenshot: NOT_A_PICTURE, screenshot_mime_type: 'text/html' }),
    }));
    assert(asPage.status === 400, `a page is not a screenshot (got ${asPage.status})`);
    // A real picture under a false label is refused too, so the caller learns the label is wrong.
    const mislabelled = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, authed({
        method: 'POST', body: JSON.stringify({ screenshot: PNG_1x1, screenshot_mime_type: 'text/html' }),
    }));
    assert(mislabelled.status === 400, `a picture labelled as a page is refused (got ${mislabelled.status})`);
    const shot = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/screenshot`);
    assert(shot.status === 404, `neither attempt stored anything (got ${shot.status})`);

    // The publish door takes a screenshot too, and refuses it before the version is published.
    const before = await json(`/v1/apps/${ownerName}/${FILENAME}/versions`, authed());
    const n = (before.body.data.versions as any[]).length;
    const pub = await json('/v1/apps', authed({
        method: 'POST',
        body: JSON.stringify({ filename: FILENAME, content: b64(HTML_V2), screenshot: NOT_A_PICTURE, screenshot_mime_type: 'text/html' }),
    }));
    assert(pub.status === 400, `a publish carrying a page as its screenshot is refused (got ${pub.status})`);
    const after = await json(`/v1/apps/${ownerName}/${FILENAME}/versions`, authed());
    assert((after.body.data.versions as any[]).length === n, 'and the refused publish added no version');
});

await test('a real picture still goes through, typed by its bytes', async () => {
    const up = await json(`/v1/apps/${ownerName}/${FILENAME}/icon`, authed({
        method: 'POST', body: JSON.stringify({ icon: PNG_1x1 }),
    }));
    assert(up.status === 200, `icon upload ${up.status}: ${JSON.stringify(up.body?.error)}`);
    const icon = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/icon`);
    assert(icon.status === 200, `icon GET ${icon.status}`);
    assert(icon.headers.get('content-type') === 'image/png', `icon served as ${icon.headers.get('content-type')}`);
    assert(icon.headers.get('x-content-type-options') === 'nosniff', 'the browser may not guess another type');

    // A JPEG labelled as a PNG is stored as what it is.
    const shot = await json(`/v1/apps/${ownerName}/${FILENAME}/screenshot`, authed({
        method: 'POST', body: JSON.stringify({ screenshot: JPEG_1x1, screenshot_mime_type: 'image/png' }),
    }));
    assert(shot.status === 200, `screenshot upload ${shot.status}: ${JSON.stringify(shot.body?.error)}`);
    const got = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/screenshot`);
    assert(got.status === 200, `screenshot GET ${got.status}`);
    assert(got.headers.get('content-type') === 'image/jpeg', `screenshot served as ${got.headers.get('content-type')}`);
});

// The icon upload had only its owner's calls under test (QA audit 2026-10-16, F10b-06): nobody had
// asked what no credential, another owner or an oversized file gets, or whether the icon survives.
await test('the icon upload refuses no credential, another owner and an oversized file, and keeps the icon', async () => {
    const before = await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/icon`);
    const kept = Buffer.from(await before.arrayBuffer());
    assert(before.status === 200 && kept.length > 0, `an icon is there to keep: ${before.status}`);

    const anonymous = await json(`/v1/apps/${ownerName}/${FILENAME}/icon`, { method: 'POST', body: JSON.stringify({ icon: PNG_1x1 }) });
    assert(anonymous.status === 401, `no credential: expected 401, got ${anonymous.status}`);

    const other = await json(`/v1/apps/${ownerName}/${FILENAME}/icon`, {
        method: 'POST', body: JSON.stringify({ icon: PNG_1x1 }), headers: { Authorization: `Bearer ${ownerBToken}` },
    });
    assert(other.status === 403, `another owner: expected 403, got ${other.status} ${JSON.stringify(other.body?.error)}`);

    // A PNG signature followed by just over a megabyte: refused for its size before anything is stored.
    const big = Buffer.concat([Buffer.from(PNG_1x1, 'base64'), Buffer.alloc(1024 * 1024 + 16)]).toString('base64');
    const tooLarge = await json(`/v1/apps/${ownerName}/${FILENAME}/icon`, authed({ method: 'POST', body: JSON.stringify({ icon: big }) }));
    assert(tooLarge.status === 413 && tooLarge.body?.error?.code === 'TOO_LARGE', `oversized: expected 413 TOO_LARGE, got ${tooLarge.status} ${JSON.stringify(tooLarge.body?.error)}`);

    const after = Buffer.from(await (await fetch(`${BASE}/v1/apps/${ownerName}/${FILENAME}/icon`)).arrayBuffer());
    assert(after.equals(kept), 'the refused uploads left the stored icon as it was');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
