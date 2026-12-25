/**
 * @file e2e-apps-moderation.ts
 * @description E2E tests for operator app moderation. An operator hides a published
 *   app from EVERY public surface: it drops out of the anonymous catalogue and 404s
 *   on direct download for non-owner/non-operator, while the owner still sees it
 *   (badged with operator_hidden) and can still download it — visibility decided
 *   purely by who is authenticated (a different owner never sees it). Covers: the
 *   operator-only admin listing + moderate endpoints (403 for non-operators), the
 *   re-publish cannot-escape invariant (the flag survives an update), and restore.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-apps-moderation
 * @version-history
 *   v1.0.0 — 2026-06-24 — initial: hide removes from public + download, owner still
 *     sees/downloads, non-op 403, re-publish keeps hidden, restore re-exposes.
 *   v1.1.0 — 2026-06-25 — add Phase 5 operator hard delete: non-op 403, operator
 *     200, app gone from admin+public+download, delete-missing 404.
 *   v1.2.0 — 2026-06-26 — add assertion that a DIFFERENT authenticated owner never sees another
 *     owner's hidden app (visibility is decided purely by who is authenticated; no client flag).
 *   2026-10-25 — A hidden app's public tools leave discover and the commerce catalog, a manifest for
 *     a file the node does not host keeps its listing, and the restore lists them again
 *     (secaudit2026oct22, app-tool-catalog-ignores-app-hidden-state).
 */

import { registerOwner } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

// The FIRST owner registered against a fresh node becomes the operator.
const operatorName = `modop${Date.now() % 100000}`;
const victimName = `modvictim${Date.now() % 100000}`;
const FILENAME = 'moderated-demo.html';
const HTML = '<!DOCTYPE html><html><body><h1>anonymous junk</h1></body></html>';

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

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

let operatorToken = '';
let victimToken = '';

function opAuthed(opts: RequestInit = {}): RequestInit {
    return { ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${operatorToken}` } };
}
function victimAuthed(opts: RequestInit = {}): RequestInit {
    return { ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${victimToken}` } };
}

console.log('\n=== App Moderation E2E Tests ===\n');
console.log('Phase 0: Setup');

await test('Register operator (first owner → auto-operator)', async () => {
    const op = await registerOwner(BASE, operatorName);
    operatorToken = op.token;
});

await test('Register victim owner (non-operator)', async () => {
    const victim = await registerOwner(BASE, victimName);
    victimToken = victim.token;
});

await test('Victim publishes an app', async () => {
    const { status, body } = await json('/v1/apps', victimAuthed({
        method: 'POST',
        body: JSON.stringify({ filename: FILENAME, content: b64(HTML), name: 'Junk App', description: 'demo', category: 'utility', tags: ['demo'] }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
});

await test('App is visible in the anonymous catalogue before moderation', async () => {
    const { body } = await json('/v1/apps?limit=200');
    const found = (body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(!!found, 'app present pre-moderation');
    assert(found.operator_hidden === false, 'operator_hidden false pre-moderation');
});

console.log('\nPhase 1: Admin listing + auth guards');

await test('GET /v1/admin/apps without token → 401', async () => {
    const { status } = await json('/v1/admin/apps');
    assert(status === 401, `expected 401, got ${status}`);
});

await test('GET /v1/admin/apps with non-operator token → 403', async () => {
    const { status } = await json('/v1/admin/apps', victimAuthed());
    assert(status === 403, `expected 403, got ${status}`);
});

await test('GET /v1/admin/apps (operator) lists the app', async () => {
    const { status, body } = await json('/v1/admin/apps', opAuthed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const found = (body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(!!found, 'app present in admin listing');
    assert(found.operator_hidden === false, 'not yet hidden');
});

await test('POST moderate with non-operator token → 403', async () => {
    const { status } = await json(`/v1/admin/apps/${victimName}/${FILENAME}/moderate`, victimAuthed({
        method: 'POST',
        body: JSON.stringify({ hidden: true }),
    }));
    assert(status === 403, `expected 403, got ${status}`);
    const listed = await json('/v1/admin/apps', opAuthed());
    const kept = (listed.body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(kept?.operator_hidden === false, 'the refused moderation hid the app');
});

console.log('\nPhase 2: Hide removes from every public surface');

await test('Operator hides the app (with reason)', async () => {
    const { status, body } = await json(`/v1/admin/apps/${victimName}/${FILENAME}/moderate`, opAuthed({
        method: 'POST',
        body: JSON.stringify({ hidden: true, reason: 'Anonymous / policy violation' }),
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.operator_hidden === true, 'response says hidden');
});

await test('App is GONE from the anonymous catalogue', async () => {
    const { body } = await json('/v1/apps?limit=200');
    const found = (body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(!found, 'app absent for anonymous viewer');
});

// secaudit2026oct22 (app-tool-catalog-ignores-app-hidden-state). The app's public tool manifest is
// read by one scanner that feeds discover, the commerce feeds, the .well-known card and the merchant
// files. The hide takes its tools out of all of them; a manifest for a file the node does not host
// keeps its listing, and the restore below brings the tools back.
const TOOL_ID = `${victimName}/${FILENAME}#modtool`;
const ORPHAN_ID = `${victimName}/not-hosted-${FILENAME}#orphantool`;
const toolIds = async () => (((await json('/v1/discover?scope=public&type=tool&per_page=100')).body.data?.entries ?? []) as any[]).map(e => e.id);
const commerceSkus = async (): Promise<string[] | null> => {
    const r = await json('/v1/commerce/tools');
    return r.status === 200 ? (r.body.tools ?? []).map((t: any) => t.sku) : null;
};
await test('A hidden app\'s tools leave discover and the commerce catalog; a manifest for a file the node does not host stays', async () => {
    const tools = { tools: [{ name: 'modtool', description: 'A tool of a moderated app', priceMoney: { amount: 500_000, currency: 'EUR' }, action_id: 'ext:demo:modtool' }] };
    const orphan = { tools: [{ name: 'orphantool', description: 'A tool of a file the node does not host', priceMoney: { amount: 500_000, currency: 'EUR' }, action_id: 'ext:demo:orphan' }] };
    for (const [key, value] of [[`apps.${FILENAME}.tools`, tools], [`apps.not-hosted-${FILENAME}.tools`, orphan]] as const) {
        const w = await json('/v1/memory', victimAuthed({ method: 'POST', body: JSON.stringify({ key, value, visibility: 'public' }) }));
        assert(w.status === 200 || w.status === 201, `manifest ${key}: ${w.status} ${JSON.stringify(w.body?.error)}`);
    }
    const ids = await toolIds();
    assert(!ids.includes(TOOL_ID), `the hidden app's tool is still in public discover: ${JSON.stringify(ids)}`);
    assert(ids.includes(ORPHAN_ID), `a manifest for a file the node does not host lost its listing: ${JSON.stringify(ids)}`);
    const skus = await commerceSkus();
    if (skus) {
        assert(!skus.some(s => s.includes(`${victimName}/${FILENAME}:`)), `the hidden app's tool is still for sale: ${JSON.stringify(skus)}`);
        assert(skus.some(s => s.includes(`not-hosted-${FILENAME}`)), `the orphan manifest left the commerce catalog: ${JSON.stringify(skus)}`);
    }
});

await test('Owner STILL sees the app, badged operator_hidden + reason', async () => {
    const { body } = await json('/v1/apps?limit=200', victimAuthed());
    const found = (body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(!!found, 'owner still sees their own hidden app (decided by identity)');
    assert(found.operator_hidden === true, 'flag is true for owner');
    assert(found.operator_hide_reason === 'Anonymous / policy violation', `reason carried, got ${found.operator_hide_reason}`);
});

await test("A DIFFERENT owner never sees someone else's hidden app", async () => {
    // The operator is a different owner; their authed listing must not include the victim's hidden app.
    const { body } = await json('/v1/apps?limit=200', opAuthed());
    const found = (body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(!found, "an authenticated non-owner never sees another owner's hidden app");
});

await test('Anonymous direct download → 404 (not reachable by link)', async () => {
    const res = await fetch(`${BASE}/v1/apps/${victimName}/${FILENAME}`);
    assert(res.status === 404, `expected 404, got ${res.status}`);
});

await test('Owner can still download their own hidden app', async () => {
    const res = await fetch(`${BASE}/v1/apps/${victimName}/${FILENAME}`, victimAuthed());
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const text = await res.text();
    assert(text.includes('anonymous junk'), 'owner gets the real content');
});

await test('Operator can still download a hidden app', async () => {
    const res = await fetch(`${BASE}/v1/apps/${victimName}/${FILENAME}`, opAuthed());
    assert(res.status === 200, `expected 200, got ${res.status}`);
});

console.log('\nPhase 3: Owner cannot re-publish to escape moderation');

await test('Victim re-publishes the app → still operator_hidden', async () => {
    const { status } = await json('/v1/apps', victimAuthed({
        method: 'POST',
        body: JSON.stringify({ filename: FILENAME, content: b64(HTML + '<!--v2-->'), name: 'Junk App', description: 'demo2', category: 'utility', tags: ['demo'] }),
    }));
    assert(status === 201, `re-publish status ${status}`);

    // Still gone for anonymous, still hidden (badged) for the owner.
    const { body: anon } = await json('/v1/apps?limit=200');
    assert(!(anon.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName), 'still absent for anonymous after re-publish');

    const { body: own } = await json('/v1/apps?limit=200', victimAuthed());
    const found = (own.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(!!found && found.operator_hidden === true, 're-publish did not escape moderation');
});

console.log('\nPhase 4: Restore');

await test('Operator restores the app', async () => {
    const { status, body } = await json(`/v1/admin/apps/${victimName}/${FILENAME}/moderate`, opAuthed({
        method: 'POST',
        body: JSON.stringify({ hidden: false }),
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.operator_hidden === false, 'response says restored');
});

await test('App is visible again in the anonymous catalogue, reason cleared', async () => {
    const { body } = await json('/v1/apps?limit=200');
    const found = (body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(!!found, 'app present again');
    assert(found.operator_hidden === false, 'flag cleared');
    assert(!found.operator_hide_reason, 'reason cleared on restore');
});

await test('Anonymous direct download works again', async () => {
    const res = await fetch(`${BASE}/v1/apps/${victimName}/${FILENAME}`);
    assert(res.status === 200, `expected 200, got ${res.status}`);
});

await test('The restored app\'s tools are listed again in discover and the commerce catalog', async () => {
    const ids = await toolIds();
    assert(ids.includes(TOOL_ID), `the restored app's tool is missing from public discover: ${JSON.stringify(ids)}`);
    const skus = await commerceSkus();
    if (skus) assert(skus.some(s => s.includes(`${victimName}/${FILENAME}:`)), `the restored app's tool is not for sale: ${JSON.stringify(skus)}`);
});

console.log('\nPhase 5: Operator hard delete');

await test('Non-operator cannot hard-delete (403)', async () => {
    const { status } = await json(`/v1/admin/apps/${victimName}/${FILENAME}`, victimAuthed({ method: 'DELETE' }));
    assert(status === 403, `expected 403, got ${status}`);
    const listed = await json('/v1/admin/apps', opAuthed());
    const kept = (listed.body.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName);
    assert(kept?.operator_hidden === false, 'the refused delete removed the app');
});

await test('Operator hard-deletes the app (200)', async () => {
    const { status, body } = await json(`/v1/admin/apps/${victimName}/${FILENAME}`, opAuthed({ method: 'DELETE' }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.deleted === true, 'response says deleted');
});

await test('Deleted app is gone everywhere', async () => {
    // Admin listing (operator sees everything) no longer has it.
    const { body: adminBody } = await json('/v1/admin/apps', opAuthed());
    assert(!(adminBody.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName), 'absent from admin listing');
    // Public catalogue no longer has it.
    const { body: anon } = await json('/v1/apps?limit=200');
    assert(!(anon.data?.apps ?? []).find((a: any) => a.filename === FILENAME && a.owner === victimName), 'absent from public catalogue');
    // Direct download 404s.
    const res = await fetch(`${BASE}/v1/apps/${victimName}/${FILENAME}`);
    assert(res.status === 404, `expected 404 after delete, got ${res.status}`);
});

await test('Deleting a non-existent app → 404', async () => {
    const { status } = await json(`/v1/admin/apps/${victimName}/does-not-exist.html`, opAuthed({ method: 'DELETE' }));
    assert(status === 404, `expected 404, got ${status}`);
});

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
