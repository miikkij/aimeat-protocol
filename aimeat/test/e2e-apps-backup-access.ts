/**
 * @file test/e2e-apps-backup-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A backup records who may open an app, and a restore keeps it (security review portion
 *   24, the owner's decision of 2026-12-18).
 *
 *   The backup's app.json carried no access setting, and a restore that creates the app took the
 *   node's new-app access, so an app only one organism's members could open came back open to anyone
 *   with the link. Now app.json records `access` ('signed-in' or 'organism:<id>'), and a restore keeps
 *   it while the owner may still set it, asked as the settings route asks. An owner who left the
 *   organism gets the app unlisted, named in the answer's `access_not_kept`.
 *     1  A restore of an organism-only app keeps organism access for a member owner, and signed-in
 *        access for a signed-in app. Red on the code before the change: both came back as 'anyone'.
 *     1b An app only its owner opens ('owner') is in the backup and keeps its access.
 *     2  After alice left the organism, its restore is stored unlisted and named in access_not_kept.
 *        Red before: open to anyone and listed as a new app is, with no access_not_kept.
 *     3  USE KEPT: a backup without the field (made before the change) restores as before: the
 *        node's new-app listing and access, and no access_not_kept.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-apps-backup-access
 * @version-history
 *   2026-12-26 — 1b: an app only its owner opens.
 *   2026-12-18 — Initial (security review portion 27, the decision on portion 24's backup access).
 */
import { ZipArchive } from 'archiver';
import { BASE, assert, expectHiddenFromOther, finish, json, test, type JsonResponse } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

const stamp = Date.now();

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, token?: string, body?: unknown): Promise<JsonResponse<Body>> {
    return json<Body>(path, {
        method,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
    });
}
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const page = (s: string) => `<!DOCTYPE html><html><head><title>${s}</title></head><body><p>${s}</p></body></html>`;
const publish = (who: RegisteredOwner, filename: string) =>
    call('POST', '/v1/apps', who.token, { filename, content: b64(page(`${filename} ${Date.now()}`)), mime_type: 'text/html', description: 'Backup access fixture' });

/** The owner's own catalogue row of the app. */
async function ownRow(who: RegisteredOwner, filename: string): Promise<Body> {
    const r = await call('GET', '/v1/apps?own=true&limit=200', who.token);
    assert(r.status === 200, `own list: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const row = (r.body.data.apps as Body[]).find(a => a.filename === filename);
    assert(row !== undefined && row.filename === filename, `${filename} is not on ${who.name}'s own list`);
    return row;
}
async function exportZip(who: RegisteredOwner): Promise<string> {
    const res = await fetch(`${BASE}/v1/apps/backup`, { headers: { Authorization: `Bearer ${who.token}` }, signal: AbortSignal.timeout(60_000) });
    assert(res.status === 200, `export: ${res.status}`);
    return Buffer.from(await res.arrayBuffer()).toString('base64');
}
async function remove(who: RegisteredOwner, filename: string): Promise<void> {
    const del = await call('DELETE', `/v1/apps/${encodeURIComponent(filename)}`, who.token);
    assert(del.status === 200, `delete ${filename}: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const gone = await call('GET', '/v1/apps?own=true&limit=200', who.token);
    assert(!(gone.body.data.apps as Body[]).some(a => a.filename === filename), `${filename} is still listed after the delete`);
}
/** A backup as a node made it before app.json recorded `access`. */
function oldBackup(owner: string, filename: string): Promise<Buffer> {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        archive.on('data', (c: Buffer) => chunks.push(c));
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        archive.on('error', reject);
    });
    const html = page(filename);
    const manifest = { name: filename, description: 'old', version: '1.0.0', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [] };
    archive.append(JSON.stringify({
        aimeatAppsBackup: '1.0', exportedAt: '2026-11-01T00:00:00.000Z', source: { nodeId: 'old-node', owner },
        apps: [{ filename, name: filename, folder: `apps/${filename}`, versions: [1] }], extensions: [],
    }), { name: 'backup-manifest.json' });
    archive.append(JSON.stringify({
        filename, name: filename, mimeType: 'text/html', downloads: 0, protected: false, subdomain: null,
        versions: [{ version: 1, file: 'versions/v1.html', mimeType: 'text/html', size: html.length, createdAt: '2026-11-01T00:00:00.000Z', manifest }],
    }), { name: `apps/${filename}/app.json` });
    archive.append(html, { name: `apps/${filename}/versions/v1.html` });
    void archive.finalize();
    return done;
}

let alice!: RegisteredOwner, bob!: RegisteredOwner;
let orgId = '';
let control: Body = {};
const orgApp = `bkaorg${stamp}.html`;
const signedApp = `bkasig${stamp}.html`;
const ownApp = `bkaown${stamp}.html`;

console.log('\n=== A backup records who may open an app, and a restore keeps it ===\n');

await test('Setup: bob\'s organism with alice as a member; alice\'s organism-only app and signed-in app; a control app', async () => {
    alice = await registerOwner(BASE, `bkaalice${stamp}`);
    bob = await registerOwner(BASE, `bkabob${stamp}`);
    const o = await call('POST', '/v1/organisms', bob.token, { name: `Backup Team ${stamp}`, type: 'team', join_policy: 'open', visibility: 'private' });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    orgId = o.body.data.organism.id;
    const j = await call('POST', `/v1/organisms/${orgId}/join`, alice.token, {});
    assert(j.status === 201, `join: ${j.status} ${JSON.stringify(j.body?.error)}`);
    for (const f of [orgApp, signedApp, ownApp]) assert((await publish(alice, f)).status === 201, `publish ${f}`);
    const w = await call('PATCH', `/v1/apps/${encodeURIComponent(ownApp)}`, alice.token, { open_to: 'owner' });
    assert(w.status === 200, `open_to owner: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const a = await call('PATCH', `/v1/apps/${encodeURIComponent(orgApp)}`, alice.token, { open_to: `organism:${orgId}` });
    assert(a.status === 200, `open_to organism: ${a.status} ${JSON.stringify(a.body?.error)}`);
    const s = await call('PATCH', `/v1/apps/${encodeURIComponent(signedApp)}`, alice.token, { open_to: 'signed-in' });
    assert(s.status === 200, `open_to signed-in: ${s.status} ${JSON.stringify(s.body?.error)}`);
    assert((await ownRow(alice, orgApp)).open_to === `organism:${orgId}`, 'the organism access did not stick');
    assert((await ownRow(alice, signedApp)).open_to === 'signed-in', 'the signed-in access did not stick');
    // What a new app gets on this node: the reference for the restores that keep nothing.
    const ctl = `bkactl${stamp}.html`;
    assert((await publish(alice, ctl)).status === 201, 'publish the control app');
    const row = await ownRow(alice, ctl);
    control = { open_to: row.open_to, listing: row.listing };
});

let zip = '';
await test('1. A member owner\'s restore keeps organism access, and signed-in access', async () => {
    zip = await exportZip(alice);
    for (const f of [orgApp, signedApp]) await remove(alice, f);
    const r = await call('POST', '/v1/apps/backup/restore', alice.token, { zip_base64: zip, selections: [{ filename: orgApp }, { filename: signedApp }] });
    assert(r.status === 200 && r.body.data.apps_created.includes(orgApp) && r.body.data.apps_created.includes(signedApp), `restore: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const org = await ownRow(alice, orgApp);
    assert(org.open_to === `organism:${orgId}`, `the restored organism app opens to: ${JSON.stringify(org.open_to)}`);
    assert((await ownRow(alice, signedApp)).open_to === 'signed-in', 'the restored signed-in app lost its access');
    assert(Array.isArray(r.body.data.access_not_kept) && r.body.data.access_not_kept.length === 0, `access_not_kept: ${JSON.stringify(r.body.data.access_not_kept)}`);
});

await test('1b. An app only its owner opens is in the backup, and its restore opens for nobody else', async () => {
    await remove(alice, ownApp);
    const r = await call('POST', '/v1/apps/backup/restore', alice.token, { zip_base64: zip, selections: [{ filename: ownApp }] });
    assert(r.status === 200 && r.body.data.apps_created.includes(ownApp), `restore: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    assert(Array.isArray(r.body.data.access_not_kept) && r.body.data.access_not_kept.length === 0, `access_not_kept: ${JSON.stringify(r.body.data.access_not_kept)}`);
    assert((await ownRow(alice, ownApp)).open_to === 'owner', 'the restored app lost its access');
    expectHiddenFromOther(await call('GET', `/v1/apps/${alice.name}/${ownApp}`, bob.token), 'the restored app');
});

await test('2. After alice left the organism, its restore is unlisted and named in access_not_kept', async () => {
    const l = await call('POST', `/v1/organisms/${orgId}/leave`, alice.token, {});
    assert(l.status === 200, `leave: ${l.status} ${JSON.stringify(l.body?.error)}`);
    await remove(alice, orgApp);
    const r = await call('POST', '/v1/apps/backup/restore', alice.token, { zip_base64: zip, selections: [{ filename: orgApp }] });
    assert(r.status === 200 && r.body.data.apps_created.includes(orgApp), `restore: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const row = await ownRow(alice, orgApp);
    assert(row.listing === 'unlisted', `the app is listed as ${JSON.stringify(row.listing)}`);
    assert(row.open_to === control.open_to, `the app opens to ${JSON.stringify(row.open_to)}, a new app to ${JSON.stringify(control.open_to)}`);
    const named = (r.body.data.access_not_kept as Body[] | undefined)?.find(a => a.filename === orgApp);
    assert(named?.access === `organism:${orgId}` && typeof named.reason === 'string' && named.reason.includes('member'), `access_not_kept: ${JSON.stringify(r.body.data.access_not_kept)}`);
});

await test('2b. A restore is the owner\'s own act: alice\'s agent is refused and nothing is restored', async () => {
    const agent = await makeAgent(BASE, alice, ['app:write']);
    const gone = `bkagone${stamp}.html`;
    const r = await call('POST', '/v1/apps/backup/restore', agent.token, { zip_base64: (await oldBackup(alice.name, gone)).toString('base64'), selections: [{ filename: gone }] });
    assert(r.status === 403, `the agent restores: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const own = await call('GET', '/v1/apps?own=true&limit=200', alice.token);
    assert(own.status === 200 && !(own.body.data.apps as Body[]).some(a => a.filename === gone), 'the agent\'s restore created the app');
});

await test('3. USE KEPT: a backup without the field restores as before, with a new app\'s listing and access', async () => {
    const old = `bkaold${stamp}.html`;
    const r = await call('POST', '/v1/apps/backup/restore', alice.token, { zip_base64: (await oldBackup(alice.name, old)).toString('base64'), selections: [{ filename: old }] });
    assert(r.status === 200 && r.body.data.apps_created.includes(old), `restore: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    assert(Array.isArray(r.body.data.access_not_kept) && r.body.data.access_not_kept.length === 0, `access_not_kept: ${JSON.stringify(r.body.data.access_not_kept)}`);
    const row = await ownRow(alice, old);
    assert(row.open_to === control.open_to && row.listing === control.listing,
        `the old backup's app: ${JSON.stringify({ open_to: row.open_to, listing: row.listing })}, a new app: ${JSON.stringify(control)}`);
});

await test('Cleanup: the accounts erased', async () => {
    for (const who of [alice, bob]) {
        const d = await call('DELETE', `/v1/owners/${encodeURIComponent(who.name)}`, who.token);
        assert(d.status === 200, `erase ${who.name}: ${d.status} ${JSON.stringify(d.body?.error)}`);
    }
});

finish();
