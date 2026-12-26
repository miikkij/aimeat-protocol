/**
 * @file test/e2e-app-catalogue-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lists of the app catalogue and of the app store, read by the people who need them
 *   (security review portion 60). An app restored from an edited backup without tags does not stop
 *   anybody's tag search, on GET /v1/apps, over MCP and in the list of apps somebody helps to build; a
 *   tag matches the entries of the tags list and nothing else of the manifest; a negative limit answers
 *   a page; and the purchase and sales lists carry every field and total they did, while the copy of the
 *   app is read from the one receipt.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-catalogue-reads
 * @version-history
 *   2026-12-26 — A receipt between two other accounts answers 404, as one that does not exist.
 *   v1.0.0 — 2026-12-25 — Initial. Red on the old code: the tag search answered 500 on PostgreSQL and
 *     listed apps for the word "description" on SQLite, and a limit of -1 answered limit -1.
 */
import { ZipArchive } from 'archiver';
import { BASE, assert, finish, json as request, test, expectHiddenFromOther } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const json = (path: string, token?: string, init: { method?: string; body?: unknown } = {}) => request(path, {
    method: init.method ?? 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
});

/** A backup of apps whose manifests are written as given, base64. */
async function backup(owner: string, apps: Array<{ filename: string; manifest: Record<string, unknown> }>): Promise<string> {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        archive.on('data', (c: Buffer) => chunks.push(c));
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        archive.on('error', reject);
    });
    const at = new Date().toISOString();
    archive.append(JSON.stringify({ aimeatAppsBackup: '1.0', exportedAt: at, source: { nodeId: 'elsewhere', owner }, apps: apps.map(a => ({ filename: a.filename })), extensions: [] }), { name: 'backup-manifest.json' });
    for (const a of apps) {
        const page = `<!doctype html><html lang="en"><body><h1>${a.filename}</h1></body></html>`;
        archive.append(JSON.stringify({ filename: a.filename, name: a.filename, versions: [{ version: 1, file: 'versions/v1.html', mimeType: 'text/html', size: page.length, createdAt: at, manifest: a.manifest }] }), { name: `apps/${a.filename}/app.json` });
        archive.append(page, { name: `apps/${a.filename}/versions/v1.html` });
    }
    void archive.finalize();
    return (await done).toString('base64');
}

console.log('\n=== The app catalogue and the store lists, as people read them ===\n');
const run = Date.now().toString(36);
const alice = await registerOwner(BASE, `alicecr${run}`);
const bob = await registerOwner(BASE, `bobcr${run}`);
const carol = await registerOwner(BASE, `carolcr${run}`);
const TAG = `garden${run}`;
const files = (r: { body: any }) => (r.body.data?.apps ?? []).map((a: any) => a.filename).sort();
const publish = (token: string, filename: string, more: Record<string, unknown> = {}) => json('/v1/apps', token, {
    method: 'POST', body: { filename, content: Buffer.from(`<h1>${filename}</h1>`).toString('base64'), name: filename, description: 'An app of the catalogue test.', category: 'utility', ...more },
});

await test('bob restores a backup whose apps have no list of tags; both are stored with an empty one', async () => {
    const base = { name: 'Old', description: 'restored', version: '1.0.0', category: 'tool', authorDisplay: 'x', usesCortex: [] };
    const zip = await backup(bob.name, [{ filename: `none${run}.html`, manifest: base }, { filename: `text${run}.html`, manifest: { ...base, tags: TAG } }]);
    const r = await json('/v1/apps/backup/restore', bob.token, { method: 'POST', body: { zip_base64: zip, selections: [{ filename: `none${run}.html` }, { filename: `text${run}.html` }] } });
    assert(r.status === 200 && r.body.data.apps_created.length === 2, `restore: ${r.status} ${JSON.stringify(r.body.data ?? r.body.error)}`);
    const own = await json('/v1/apps?own=true', bob.token);
    const tags = (own.body.data.apps as any[]).filter(a => a.filename.includes(run)).map(a => a.manifest?.tags ?? a.tags);
    assert(JSON.stringify(tags) === '[[],[]]', `the owner reads them with no tags: ${JSON.stringify(tags)}`);
});

await test('everybody finds alice\'s app by its tag: bob, a visitor, and bob\'s agent over MCP', async () => {
    const made = await publish(alice.token, `plants${run}.html`, { tags: ['green', TAG] });
    assert(made.status === 201, `publish: ${made.status} ${JSON.stringify(made.body.error)}`);
    for (const [who, token] of [['bob', bob.token], ['alice', alice.token], ['a visitor', undefined]] as const) {
        const r = await json(`/v1/apps?tag=${TAG}`, token);
        assert(r.status === 200, `${who}: ${r.status} ${JSON.stringify(r.body.error)}`);
        assert(JSON.stringify(files(r)) === JSON.stringify([`plants${run}.html`]) && r.body.data.total === 1, `${who} finds the one app: ${JSON.stringify(files(r))} of ${r.body.data.total}`);
    }
    const agent = await makeAgent(BASE, bob, ['app:read', 'app:write']);
    const s = await openSession(BASE, agent.token);
    const over = await callTool(s, 'aimeat_app_list', { tag: TAG });
    assert(!over.isError && over.data?.apps?.length === 1 && over.data.apps[0].filename === `plants${run}.html`, `the agent finds it too: ${over.text?.slice(0, 300)}`);
});

await test('the apps somebody helps to build are found by tag the same way', async () => {
    const r = await json(`/v1/apps?building=true&tag=${TAG}`, bob.token);
    assert(r.status === 200 && r.body.data.total === 0, `bob builds none of them: ${r.status} ${JSON.stringify(r.body.data?.total)}`);
});

await test('a tag is compared with the tags and with nothing else of the manifest', async () => {
    for (const word of ['description', 'category', 'name', 'utility']) {
        const r = await json(`/v1/apps?tag=${word}`, bob.token);
        const ours = files(r).filter((f: string) => f.includes(run));
        assert(r.status === 200 && ours.length === 0, `"${word}" is no tag of these apps: ${r.status} ${JSON.stringify(ours)}`);
    }
});

await test('a limit below 1 answers one row and says so; no limit is 50 and more than 200 is 200', async () => {
    const page = async (q: string) => { const r = await json(`/v1/apps?${q}`, bob.token); return { status: r.status, rows: r.body.data?.apps?.length, limit: r.body.data?.limit, offset: r.body.data?.offset, total: r.body.data?.total }; };
    const low = await page('limit=-1&offset=-5&own=true');
    assert(low.status === 200 && low.rows === 1 && low.limit === 1 && low.offset === 0 && low.total === 2, `limit=-1: ${JSON.stringify(low)}`);
    const none = await page('own=true');
    assert(none.rows === 2 && none.limit === 50, `no limit: ${JSON.stringify(none)}`);
    const second = await page('own=true&limit=1&offset=1');
    assert(second.rows === 1 && second.limit === 1 && second.offset === 1 && second.total === 2, `a second page: ${JSON.stringify(second)}`);
    const high = await page('limit=5000');
    assert(high.status === 200 && high.limit === 200, `limit=5000: ${JSON.stringify(high)}`);
});

await test('the purchase and the sales lists keep their fields and their total, and the one receipt has the app', async () => {
    const file = `paid${run}.html`;
    const made = await publish(alice.token, file, { toll_morsels: 5, license_type: 'lifetime', tags: [] });
    assert(made.status === 201, `publish: ${made.status} ${JSON.stringify(made.body.error)}`);
    const buy = await json('/v1/app-store/purchase', bob.token, { method: 'POST', body: { app_filename: file, app_owner: alice.name } });
    assert(buy.status === 201,`purchase: ${buy.status} ${JSON.stringify(buy.body.error)}`);
    const bought = await json('/v1/app-store/purchases', bob.token);
    const p = bought.body.data?.purchases?.[0];
    assert(bought.status === 200 && bought.body.data.total === 1 && bought.body.data.purchases.length === 1, `bob's list: ${bought.status} ${JSON.stringify(bought.body.data)}`);
    assert(p.app_filename === file && p.app_name === file && p.app_version_number === 1 && p.license_type === 'lifetime' && p.toll_morsels === 5
        && p.seller_owner === alice.name && !Number.isNaN(Date.parse(p.purchased_at)) && p.transaction_id === buy.body.data.transaction_id, `bob's row: ${JSON.stringify(p)}`);
    const sold = await json('/v1/app-store/sales', alice.token);
    const q = sold.body.data?.sales?.[0];
    assert(sold.status === 200 && sold.body.data.total === 1 && q.transaction_id === p.transaction_id && q.buyer_owner === bob.name && q.toll_morsels === 5
        && typeof q.operator_share_morsels === 'number', `alice's row: ${JSON.stringify(sold.body.data)}`);
    const receipt = await json(`/v1/app-store/purchases/${p.transaction_id}`, bob.token);
    assert(receipt.status === 200 && Buffer.from(receipt.body.data.app_content, 'base64').toString().includes(file), `the receipt holds the app: ${receipt.status}`);
    const other = await json(`/v1/app-store/purchases/${p.transaction_id}`, carol.token);
    expectHiddenFromOther(other, 'another account');
    assert(!JSON.stringify(other.body).includes('app_content'), `carol does not read bob's receipt: ${other.status} ${JSON.stringify(other.body.error)}`);
    const none = await json('/v1/app-store/sales', bob.token);
    assert(none.status === 200 && none.body.data.total === 0, `bob sold nothing: ${JSON.stringify(none.body.data)}`);
});

finish();
