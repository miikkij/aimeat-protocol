/**
 * @file test/e2e-account-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator brings one account's content back from a backup of the whole server while it runs
 *   (consumer accounts phase 7). Alice and Bob have the same kinds of content. A backup is made, alice loses
 *   and changes some of hers, and both write something new. The restore brings back what is gone, replaces
 *   only what the operator chose, says what it leaves out, and sent again brings nothing twice. Bob's account
 *   is read before and after and is the same.
 *
 *   Refused: another person and an agent without operator:admin, a deleted account, a name that was taken
 *   again, an account made after the backup, a file another server made, a wrong password.
 *
 *   It starts its own node in this process (28786), with its database and its backups on the disk, and a file
 *   store beside it (28787) that takes the files of a megabyte and more.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-account-restore
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackup } from '../src/services/node-backup/create.js';
import { backupFileName } from '../src/services/node-backup/folder.js';
import { adminAccountCliTools } from '../src/tool-dispatch/tool-call-defs-admin-accounts.js';
import { startFakeS3, type FakeS3 } from './helpers/fake-s3.js';
import { bootNode, type BootedNode } from './helpers/boot-node.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { assert, expectRefusal, finish, jsonAt, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const PORT = 28786;
const STORE_PORT = 28787;
const BUCKET = 'restore-files';
const BIG = 'x'.repeat(1_200_000);
const S = Date.now().toString(36).slice(-5);
type Person = { name: string; ghii: string; token: string };
type Answer = { status: number; body: any };

let node!: BootedNode;
let store!: FakeS3;
let json: ReturnType<typeof jsonAt>;
let op: Person, alice: Person, bob: Person, carol: Person;
let shop: McpAgent, helper: McpAgent, gone: McpAgent;
let shopMcp: McpSession;
let backup = '';
let before = '';
let place = '', shared = '', ws = '', lostWs = '';
let appId = '', pantryId = '', companyId = '';
const T = new Date().toISOString();
const appRow = (rowId: string, author: Person, words: string, app = appId) => ({
    id: `${rowId}-${S}`, appId: app, side: 'live' as const, space: 'guestbook', rowId, author: author.ghii, writtenBy: author.ghii, k1: '', k2: '', k3: '', rank: null,
    occurredAt: T, createdAt: T, updatedAt: T, body: { words }, bytes: 20,
});
const wsRow = (org: string, w: string, rowId: string, who: Person, words: string) => ({
    id: `${rowId}-${S}`, organismId: org, wsId: w, namespace: 'log', rowId, k1: '', k2: '', k3: '', occurredAt: T, createdAt: T, updatedAt: T, createdBy: who.ghii, body: { words }, bytes: 20,
});
const appRowNow = async (rowId: string, app = appId) => (await node.storage.getAppRowsByIds(app, 'live', 'guestbook', [rowId]))[0]?.body.words ?? null;
const wsRowNow = async (org: string, w: string, rowId: string) => (await node.storage.getWorkspaceRow(org, w, 'log', rowId))?.body.words ?? null;
const dir = mkdtempSync(join(tmpdir(), 'aimeat-account-restore-'));

const send = (method: string, path: string, token: string | undefined, body?: unknown): Promise<Answer> =>
    json(path, { method, retry429: false, headers: token ? { Authorization: `Bearer ${token}` } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const said = (r: Answer) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 400)}`;
const ok = (r: Answer, what: string, status = 200): any => { assert(r.status === status, `${what}: ${said(r)}`); return r.body.data; };
const refused = (r: Answer, status: number, code: string, what: string) => assert(r.status === status && r.body?.error?.code === code, `${what}: ${said(r)}`);

const remember = (token: string, key: string, value: unknown, more: object = {}) => send('POST', '/v1/memory', token, { key, value, ...more });
const recall = async (token: string, key: string) => { const r = await send('GET', `/v1/memory/${encodeURIComponent(key)}`, token); return r.status === 200 ? r.body.data.value : null; };
const upload = (token: string, key: string, words: string, mime_type = 'text/plain') => send('POST', '/v1/storage', token, { key, data: Buffer.from(words).toString('base64'), mime_type });
const fileOf = async (who: Person, key: string) => (await node.storage.getStorageFile(who.ghii, key))?.data.toString() ?? null;

const at = (name: string, rest = '') => `/v1/admin/owners/${name}/restore${rest}`;
const view = async (name = alice.name, q = '') => ok(await send('GET', at(name, q), shop.token), 'the view');
async function done(name = alice.name): Promise<any> {
    for (let i = 0; i < 300; i++) {
        const v = await view(name, '?limit=500');
        if (!v.running) return v;
        await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('the job did not end');
}
const compare = async (name = alice.name, body: object = {}) => {
    ok(await send('POST', at(name, '/compare'), shop.token, { backup, ...body }), 'compare', 202);
    return done(name);
};
const restore = async (body: object = {}, name = alice.name) => {
    ok(await send('POST', at(name), shop.token, { backup, ...body }), 'restore', 202);
    const v = await done(name);
    assert(!v.last_problem, `no problem: ${JSON.stringify(v.last_problem)}`);
    return v.last_restore;
};
const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);

const APP = `<!doctype html><html><head><title>Garden</title></head><body>garden</body></html>`;
const publish = (who: Person, filename: string) =>
    send('POST', '/v1/apps', who.token, { filename, mime_type: 'text/html', content: Buffer.from(APP).toString('base64'), name: 'Garden', description: 'An app with rows.' });
const pageOf = async (who: Person, app = 'garden.html') => (await fetch(`${node.baseUrl}/v1/apps/${who.name}/${app}?mode=inline`)).text();
const makeWs = async (who: Person, org: string, name: string) => ok(await send('POST', `/v1/organisms/${org}/workspaces`, who.token, {
    name, manifest: { objectTypes: [{ name: 'notes', schemaRef: 'schema:notes@1', namespace: 'notes', backing: 'memory', writeRole: 'member', mode: 'records' }] },
    schemas: { notes: { type: 'object', properties: { text: { type: 'string' } } } },
}), 'a workspace', 201).ws as string;
const note = (who: Person, org: string, w: string, id: string, words: string) =>
    send('POST', `/v1/organisms/${org}/workspace/records/publish`, who.token, { ws: w, namespace: 'notes', records: [{ id, value: { text: words } }] });
const notesOf = async (who: Person, org: string, w: string) => JSON.stringify((await send('GET', `/v1/organisms/${org}/workspace/records?ws=${w}`, who.token)).body?.data ?? null);

const messagesOf = async (who: Person) => {
    const all = [];
    for (const c of await node.storage.listConversations(who.ghii)) all.push(...(await node.storage.listConversation(who.ghii, c.conversationId)).messages);
    return all;
};

/** Everything a restore of alice's account could reach of bob's. */
async function neighbour(): Promise<string> {
    const memory = await node.storage.listAllMemory({ limit: 1000 });
    return JSON.stringify([
        memory.items.filter(r => r.ownerGaii.includes(bob.name) && !r.key.startsWith('contentclass.')).map(r => [r.ownerGaii, r.key, r.version, r.value, r.updatedAt]).sort(),
        await fileOf(bob, 'own/a.txt'), await fileOf(bob, 'own/later.txt'),
        await messagesOf(bob),
        await notesOf(bob, shared, ws), await node.storage.getOwner(bob.name),
        (await node.storage.getApp(bob.ghii, 'garden.html'))?.versionNumber ?? null,
    ]);
}

async function main() {
    console.log('\n=== ONE ACCOUNT BACK FROM A BACKUP OF THE SERVER ===\n');
    process.env.AIMEAT_ANONYMOUS = 'false';
    store = await startFakeS3({ port: STORE_PORT, buckets: [BUCKET], accessKeyId: 'AKRESTORETEST', secretAccessKey: 'restore-test-secret' });
    Object.assign(process.env, {
        AIMEAT_FILE_STORE: 's3', AIMEAT_FILE_STORE_MIN_MB: '1', AIMEAT_FILE_STORE_S3_ENDPOINT: store.url, AIMEAT_FILE_STORE_S3_BUCKET: BUCKET,
        AIMEAT_FILE_STORE_S3_ACCESS_KEY_ID: 'AKRESTORETEST', AIMEAT_FILE_STORE_S3_SECRET_ACCESS_KEY: 'restore-test-secret',
    });

    await test('fixture: a node, its operator with a shop agent, and three people', async () => {
        node = await bootNode({
            port: PORT, nodeId: `aimeat-test-001-restore${S}`, dbTag: 'account_restore',
            configure: c => {
                c.testMode = false; c.devMode = false; c.backupDir = join(dir, 'backups');
                if (c.storageProvider === 'sqlite') c.sqlitePath = join(dir, 'node.db');
            },
        });
        json = jsonAt(node.baseUrl);
        const made = await setupOperator(node.baseUrl, node.adminPw, `keeper${S}`);
        op = { name: made.name, token: made.token, ghii: `${made.name}@${node.nodeId}` };
        shop = await makeAgent(node.baseUrl, op, ['operator:admin', 'memory:read', 'memory:write']);
        shopMcp = await openSession(node.baseUrl, shop.token, 'shop');
        const person = async (n: string): Promise<Person> => { const p = await registerOwner(node.baseUrl, `${n}${S}`); return { name: p.name, token: p.token, ghii: `${p.name}@${node.nodeId}` }; };
        [alice, bob, carol] = [await person('alma'), await person('bert'), await person('cleo')];
    });

    await test('fixture: alice and bob have the same kinds of content', async () => {
        helper = await makeAgent(node.baseUrl, alice, ['*'], 'helper');
        gone = await makeAgent(node.baseUrl, alice, ['*'], 'gone');
        for (const who of [alice, bob]) {
            for (const [key, value] of [['notes.kept', 'the same'], ['notes.purged', { deep: ['ä', 1] }], ['notes.binned', 'in the bin'], ['notes.changed', 'as it was']] as const) {
                ok(await remember(who.token, key, value), key, 201);
            }
            ok(await remember(who.token, 'notes.public', 'for everybody', { visibility: 'public' }), 'a public record', 201);
            ok(await upload(who.token, 'own/a.txt', `the file of ${who.name}`), 'a file', 201);
            ok(await upload(who.token, 'own/b.txt', 'first words'), 'a second file', 201);
            ok(await publish(who, 'garden.html'), 'an app', 201);
            ok(await upload(who.token, 'own/big.bin', BIG, 'application/octet-stream'), 'a file for the file store', 201);
        }
        assert(store.objects(BUCKET).length === 2, `both large files are in the store: ${store.objects(BUCKET).length}`);
        companyId = ok(await send('POST', '/v1/companies', alice.token, { name: `Alma ${S}` }), 'a company', 201).company.id;
        ok(await remember(helper.token, 'agent.note', 'by the helper'), 'the agent\'s record', 201);
        ok(await remember(gone.token, 'agent.note', 'by the agent that goes'), 'the other agent\'s record', 201);
        for (const value of [1, 2]) {
            const t = new Date().toISOString();
            await node.storage.setMemory({ key: 'notes.versions', ownerGaii: alice.ghii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: t, updatedAt: t, trackable: true });
        }
        assert((await node.storage.listMemoryHistory(alice.ghii, 'notes.versions')).length === 1, 'one earlier version is kept');
        ok(await send('POST', '/v1/messages', alice.token, { to: bob.ghii, body: 'Hello from the backup' }), 'a message', 201);
        appId = /"stable_id"\s*:\s*"(app_[^"]+)"/.exec(await pageOf(alice))?.[1] ?? '';
        ok(await publish(alice, 'pantry.html'), 'an app she keeps', 201);
        pantryId = /"stable_id"\s*:\s*"(app_[^"]+)"/.exec(await pageOf(alice, 'pantry.html'))?.[1] ?? '';
        assert(!!appId && !!pantryId && appId !== pantryId, 'the apps have ids');
        place = ok(await send('POST', '/v1/organisms', alice.token, { name: `own-${S}`, description: 'her own', type: 'team', visibility: 'private' }), 'her own place', 201).organism.id;
        lostWs = await makeWs(alice, place, 'Plans');
        ok(await note(alice, place, lostWs, 'n1', 'a plan of her own'), 'a note there');
        shared = ok(await send('POST', '/v1/organisms', bob.token, { name: `both-${S}`, description: 'shared', type: 'team', visibility: 'private' }), 'a shared place', 201).organism.id;
        ws = await makeWs(bob, shared, 'Together');
        ok(await send('POST', `/v1/organisms/${shared}/members`, bob.token, { ghii: alice.name }), 'alice is a member', 201);
        ok(await note(bob, shared, ws, 'b1', 'written by bob'), 'a note of bob\'s');
        await node.storage.appendAppRows([appRow('gone', alice, 'hers'), appRow('later', alice, 'hers, first', pantryId), appRow('bobs', bob, 'his')]);
        await node.storage.appendWorkspaceRows([wsRow(place, lostWs, 'r1', alice, 'in her place'), wsRow(shared, ws, 'hers', alice, 'her row'), wsRow(shared, ws, 'edited', alice, 'her words'), wsRow(shared, ws, 'his', bob, 'his row')]);
    });

    await test('the backup is made by the shop\'s agent', async () => {
        backup = ok(await send('POST', '/v1/admin/backups', shop.token), 'make', 202).id;
        for (let i = 0; i < 300 && ok(await send('GET', '/v1/admin/backups', shop.token), 'the list').running; i++) await new Promise(r => setTimeout(r, 100));
        const list = ok(await send('GET', '/v1/admin/backups', shop.token), 'the list');
        assert(list.backups.some((b: any) => b.id === backup) && !list.last_problem, `it is there: ${JSON.stringify(list.last_problem)}`);
    });

    await test('nothing is gone: the comparison is empty, and a restore writes nothing', async () => {
        const v = await compare();
        assert(!v.last_problem, JSON.stringify(v.last_problem));
        assert(v.comparison.total === 0, `nothing differs: ${JSON.stringify(v.comparison).slice(0, 900)}`);
        const r = await restore();
        assert(total(r.added) === 0 && total(r.replaced) === 0, `nothing was written: ${JSON.stringify(r)}`);
    });

    await test('fixture: alice loses and changes some of hers, and both write something new', async () => {
        ok(await send('DELETE', '/v1/memory/notes.binned', alice.token), 'one into the bin');
        ok(await remember(alice.token, 'notes.changed', 'as she wrote it later'), 'one changed');
        await node.storage.bulkDeleteMemory([
            { ownerGaii: alice.ghii, key: 'notes.purged' }, { ownerGaii: alice.ghii, key: 'notes.public' },
            { ownerGaii: alice.ghii, key: 'notes.versions' }, { ownerGaii: helper.gaii, key: 'agent.note' },
        ]);
        ok(await send('DELETE', `/v1/storage/${encodeURIComponent('own/a.txt')}`, alice.token), 'a file deleted');
        ok(await send('DELETE', `/v1/storage/${encodeURIComponent('own/big.bin')}`, alice.token), 'the large file deleted');
        assert(store.objects(BUCKET).length === 1, 'its bytes are gone from the store');
        await node.storage.deleteCompany(companyId);
        for (const rowId of ['gone', 'bobs']) await node.storage.deleteAppRow(appId, 'live', 'guestbook', rowId);
        await node.storage.appendAppRows([{ ...appRow('later', alice, 'hers, later', pantryId), updatedAt: new Date().toISOString() }]);
        for (const rowId of ['hers', 'his', 'edited']) await node.storage.deleteWorkspaceRow(shared, ws, 'log', rowId);
        await node.storage.appendWorkspaceRows([{ ...wsRow(shared, ws, 'edited', alice, 'her later words'), updatedAt: new Date().toISOString() }]);
        ok(await upload(alice.token, 'own/b.txt', 'later words'), 'a file changed', 201);
        ok(await send('DELETE', '/v1/apps/garden.html', alice.token), 'the app deleted');
        ok(await send('DELETE', `/v1/agents/${encodeURIComponent(gone.gaii.split('#')[0]!)}`, alice.token), 'an agent removed');
        for (const m of await messagesOf(alice)) await node.storage.deleteDirectMessage(m.id, alice.ghii);
        ok(await send('DELETE', `/v1/organisms/${place}/workspace?ws=${lostWs}`, alice.token), 'her workspace deleted');
        for (const who of [alice, bob]) {
            ok(await remember(who.token, 'notes.new', 'after the backup'), 'a new record', 201);
            ok(await upload(who.token, 'own/later.txt', 'after the backup'), 'a new file', 201);
        }
        assert(await recall(alice.token, 'notes.purged') === null && await fileOf(alice, 'own/a.txt') === null, 'they are gone');
        before = await neighbour();
    });

    await test('only the operator: not the person, not an agent with every permission of its owner', async () => {
        for (const token of [alice.token, helper.token, bob.token]) {
            const read = await send('GET', `/v1/admin/owners/${alice.name}/restore`, token);
            expectRefusal(read, 403, 'ACCESS_DENIED');
            const compared = await send('POST', `/v1/admin/owners/${alice.name}/restore/compare`, token, { backup });
            expectRefusal(compared, 403, 'ACCESS_DENIED');
            const started = await send('POST', `/v1/admin/owners/${alice.name}/restore`, token, { backup });
            expectRefusal(started, 403, 'ACCESS_DENIED');
        }
        const mcp = await openSession(node.baseUrl, helper.token, 'restore-helper');
        const r = await callTool(mcp, 'aimeat_admin_account_restore', { name: alice.name, action: 'restore', backup });
        assert(r.isError && /FORBIDDEN|SCOPE_DENIED|ACCESS_DENIED|not found/i.test(r.text), `the tool: ${r.text.slice(0, 200)}`);
        assert(await recall(alice.token, 'notes.purged') === null, 'nothing came back');
    });

    let changed: any[] = [];
    await test('the comparison names what is gone and what is different, and nobody else\'s things', async () => {
        const v = await compare();
        assert(!v.last_problem, JSON.stringify(v.last_problem));
        const items = v.comparison.items as any[];
        const names = (state: string) => items.filter(i => i.state === state).map(i => `${i.kind}:${i.name}`);
        const missing = names('missing');
        for (const want of ['memory:notes.purged', 'memory:notes.binned', 'memory:notes.public', 'memory:notes.versions', 'memory:agent.note', 'file:own/a.txt', 'file:own/big.bin', 'app:garden.html', 'app_data:guestbook / gone', 'workspace:log / hers', `bookkeeping:company Alma ${S}`, 'workspace:Plans', `message:${bob.ghii}`]) {
            assert(missing.includes(want), `${want} is missing: ${JSON.stringify(missing)}`);
        }
        changed = items.filter(i => i.state === 'changed');
        assert(names('changed').sort().join() === 'app_data:guestbook / later,file:own/b.txt,memory:notes.changed,workspace:log / edited', `four are different: ${JSON.stringify(changed)}`);
        assert(!JSON.stringify(v).includes('as it was') && !items.some(i => String(i.holder).includes(bob.name)), 'no content, and nothing of bob\'s');
        assert(!missing.some(m => / \/ (bobs|his)$/.test(m)), `rows bob wrote are his: ${JSON.stringify(missing)}`);
        assert(v.comparison.left_out.removed_agent >= 1, `the removed agent is counted: ${JSON.stringify(v.comparison.left_out)}`);
        const page = await view(alice.name, '?state=changed&kind=file&limit=1');
        assert(page.comparison.total === 1 && page.comparison.items[0].name === 'own/b.txt', 'a filtered page');
        assert(await recall(alice.token, 'notes.purged') === null, 'a comparison writes nothing');
    });

    await test('a restore brings back what is gone and leaves what she changed', async () => {
        const r = await restore();
        assert(r.not_written_count === 0 && total(r.replaced) === 0, `all came back, nothing replaced: ${JSON.stringify(r)}`);
        assert(sameJson(await recall(alice.token, 'notes.purged'), { deep: ['ä', 1] }), 'the purged record');
        assert(await recall(alice.token, 'notes.binned') === 'in the bin', 'the record from the bin');
        assert(await recall(helper.token, 'agent.note') === 'by the helper', 'the agent\'s record, read by the agent');
        assert(await recall(alice.token, 'notes.versions') === 2 && (await node.storage.listMemoryHistory(alice.ghii, 'notes.versions')).length === 1, `the record with its earlier version: ${JSON.stringify(await node.storage.listMemoryHistory(alice.ghii, 'notes.versions'))}`);
        assert(await recall(alice.token, 'notes.changed') === 'as she wrote it later' && await fileOf(alice, 'own/b.txt') === 'later words', 'her changes stay');
        assert(await recall(alice.token, 'notes.new') === 'after the backup' && await fileOf(alice, 'own/later.txt') === 'after the backup', 'what she made later stays');
        assert(await fileOf(alice, 'own/a.txt') === `the file of ${alice.name}`, 'the file with its bytes');
        assert(await fileOf(alice, 'own/big.bin') === BIG && store.objects(BUCKET).length === 2, 'the large file, in the store again');
        assert(await appRowNow('gone') === 'hers' && await appRowNow('bobs') === null && await appRowNow('later', pantryId) === 'hers, later', 'her row of the app, not his, and the changed one as it is');
        assert(await wsRowNow(shared, ws, 'hers') === 'her row' && await wsRowNow(shared, ws, 'his') === null && await wsRowNow(shared, ws, 'edited') === 'her later words', 'her row of the shared workspace, not his');
        assert(await wsRowNow(place, lostWs, 'r1') === 'in her place', 'the rows of the workspace that came back');
        assert((await node.storage.getCompany(companyId))?.name === `Alma ${S}`, 'the company');
        const page = await pageOf(alice);
        assert(page.includes('garden') && page.includes(appId), `the app opens with the id it had: ${page.slice(0, 300)}`);
        const inbox = JSON.stringify(ok(await send('GET', '/v1/messages/conversations', alice.token), 'her conversations'));
        assert(inbox.includes('Hello from the backup'), `the message: ${inbox.slice(0, 300)}`);
        const list = JSON.stringify(ok(await send('GET', `/v1/organisms/${place}/workspaces`, alice.token), 'her workspaces'));
        assert(list.includes(lostWs) && (await notesOf(alice, place, lostWs)).includes('a plan of her own'), `the workspace with its note: ${list.slice(0, 300)}`);
        const search = JSON.stringify((await send('GET', '/v1/memory/search?q=ä', alice.token)).body);
        assert(search.includes('notes.purged'), `the search finds the record: ${search.slice(0, 300)}`);
    });

    await test('the removed agent stays removed, and its record stays out', async () => {
        assert(!await node.storage.getAgent(gone.gaii) && !await node.storage.getMemory(gone.gaii, 'agent.note'), 'no agent, no record');
    });

    await test('the neighbour\'s account is the same', async () => {
        const now = await neighbour();
        assert(now === before, `bob's account changed: ${now.slice(0, 600)} / ${before.slice(0, 600)}`);
    });

    await test('sent again it brings nothing twice', async () => {
        const r = await restore();
        assert(total(r.added) === 0 && total(r.replaced) === 0 && r.not_written_count === 0, `nothing more: ${JSON.stringify(r)}`);
        assert((await node.storage.listMemoryHistory(alice.ghii, 'notes.versions')).length === 1, 'one earlier version still');
    });

    await test('an id from before a change replaces nothing; the present one replaces, and her words stay as an earlier version', async () => {
        const record = changed.find(i => i.name === 'notes.changed');
        ok(await remember(alice.token, 'notes.changed', 'and later still'), 'she writes again');
        const stale = await restore({ missing: 'none', replace: [record.id, 'no-such-id'] });
        assert(total(stale.replaced) === 0 && stale.unknown_ids.sort().join() === ['no-such-id', record.id].sort().join(), `both ids are unknown: ${JSON.stringify(stale)}`);
        assert(await recall(alice.token, 'notes.changed') === 'and later still', 'her words stand');

        const now = (await compare()).comparison.items as any[];
        const chosen = now.filter(i => i.state === 'changed').map(i => i.id);
        assert(chosen.length === 4, `four are different: ${JSON.stringify(now)}`);
        const r = await restore({ missing: 'none', replace: chosen });
        assert(r.replaced.memory === 1 && r.replaced.file === 1 && r.replaced.app_data === 1 && r.replaced.workspace === 1, `all four replaced: ${JSON.stringify(r)}`);
        assert(await recall(alice.token, 'notes.changed') === 'as it was' && await fileOf(alice, 'own/b.txt') === 'first words', 'as in the backup');
        assert(await appRowNow('later', pantryId) === 'hers, first' && await wsRowNow(shared, ws, 'edited') === 'her words', 'both rows too');
        const earlier = await node.storage.listWorkspaceRowRevisions(shared, ws, 'log', 'edited');
        assert(earlier.some(e => e.body.words === 'her later words'), `the row's later words are a revision: ${JSON.stringify(earlier)}`);
        const kept = await node.storage.listMemoryHistory(alice.ghii, 'notes.changed');
        assert(kept.some(k => k.value === 'and later still'), `her words are an earlier version: ${JSON.stringify(kept)}`);
        assert(await neighbour() === before, 'bob is the same');
    });

    await test('missing ids bring back only the named ones; over MCP and the CLI as over REST', async () => {
        await node.storage.bulkDeleteMemory([{ ownerGaii: alice.ghii, key: 'notes.purged' }, { ownerGaii: alice.ghii, key: 'notes.kept' }]);
        const started = await callTool(shopMcp, 'aimeat_admin_account_restore', { name: alice.name, action: 'compare', backup });
        assert(!started.isError, started.text);
        await done();
        const read = await callTool(shopMcp, 'aimeat_admin_account_restore', { name: alice.name, state: 'missing' });
        assert(!read.isError && read.text.includes('notes.kept'), read.text.slice(0, 500));
        const items = (await view()).comparison.items as any[];
        const kept = items.find(i => i.name === 'notes.kept').id;
        const r = await callTool(shopMcp, 'aimeat_admin_account_restore', { name: alice.name, action: 'restore', backup, missing_ids: [kept] });
        assert(!r.isError, r.text);
        await done();
        assert(await recall(alice.token, 'notes.kept') === 'the same' && await recall(alice.token, 'notes.purged') === null, 'one of the two');

        const cli = adminAccountCliTools.find(t => t.name === 'aimeat_admin_account_restore')!;
        const client = {
            get: async (path: string) => (await send('GET', path, shop.token)).body, post: async (path: string, body: unknown) => (await send('POST', path, shop.token, body)).body,
        };
        const out = await cli.handler({ client } as never, { name: alice.name, action: 'restore', backup }) as any;
        assert(out.data?.started === true, JSON.stringify(out));
        await done();
        assert(await recall(alice.token, 'notes.purged') !== null, 'the other one too');
        let stopped = '';
        try { await cli.handler({ client } as never, { name: alice.name, action: 'erase', backup }); } catch (err) { stopped = String(err); }
        assert(/action is status, compare or restore/.test(stopped), `another word starts nothing: ${stopped}`);
    });

    await test('alice reads in her account history that it was done', async () => {
        const events = ok(await send('GET', '/v1/account/events?limit=100', alice.token), 'her history').events as any[];
        const acts = events.filter(e => e.kind === 'operator_acted').map(e => e.data?.action);
        assert(acts.includes('restore') && acts.includes('restore_check'), `both acts: ${JSON.stringify(acts)}`);
        assert(acts.filter(a => a === 'restore').length >= 3, `a restore that wrote: ${JSON.stringify(acts)}`);
    });

    await test('refused: no such backup, a file of another server, a file another server made, a wrong password', async () => {
        refused(await send('POST', at(alice.name), shop.token, { backup: 'aimeat-none.aimeat-backup' }), 404, 'NO_SUCH_BACKUP', 'no file');
        refused(await send('POST', at(alice.name), shop.token, { backup: '../../node.db' }), 404, 'NO_SUCH_BACKUP', 'a path');
        const folder = node.config.backupDir;
        const make = async (nodeId: string, backupDir: string, password?: string) => {
            const id = backupFileName('uploaded', nodeId, new Date());
            await createBackup({ ...node.config, nodeId, backupDir }, { path: join(folder, id), envFile: null, password, env: { ...process.env, AIMEAT_NODE_ID: nodeId } });
            return id;
        };
        const other = await make(`aimeat-test-002-other${S}`, folder);
        refused(await send('POST', at(alice.name), shop.token, { backup: other }), 409, 'OTHER_SERVER', 'another server\'s');
        // The same server id, and the mark of another backup folder: what a made-up file looks like.
        const forged = await make(node.nodeId, join(dir, 'elsewhere'));
        ok(await send('POST', at(alice.name), shop.token, { backup: forged }), 'it is read first', 202);
        assert((await done()).last_problem?.code === 'OTHER_SERVER', 'and refused');
        const locked = await make(node.nodeId, folder, 'a long enough password');
        refused(await send('POST', at(alice.name, '/compare'), shop.token, { backup: locked }), 409, 'PASSWORD_REQUIRED', 'no password');
        const wrong = await send('POST', at(alice.name, '/compare'), shop.token, { backup: locked, password: 'another password' });
        assert(wrong.body?.error?.code === 'WRONG_PASSWORD', said(wrong));
        const v = await compare(alice.name, { backup: locked, password: 'a long enough password' });
        assert(!v.last_problem && v.comparison.total === 0, `with its password it is read: ${JSON.stringify(v).slice(0, 400)}`);
    });

    await test('refused: an account made after the backup, a deleted one, and another one under its name', async () => {
        const late = await registerOwner(node.baseUrl, `late${S}`);
        ok(await send('POST', at(late.name), shop.token, { backup }), 'started', 202);
        assert((await done(late.name)).last_problem?.code === 'NOT_IN_BACKUP', 'not in the backup');
        ok(await send('POST', `/v1/admin/owners/${carol.name}/disable`, op.token, {}), 'carol is closed');
        ok(await send('DELETE', `/v1/admin/owners/${carol.name}`, op.token), 'and deleted');
        refused(await send('POST', at(carol.name), shop.token, { backup }), 404, 'NOT_FOUND', 'a deleted account');
        refused(await send('GET', at(carol.name), shop.token), 404, 'NOT_FOUND', 'its view');
        const again = await registerOwner(node.baseUrl, carol.name);
        ok(await send('POST', at(carol.name), shop.token, { backup }), 'started', 202);
        assert((await done(carol.name)).last_problem?.code === 'OTHER_ACCOUNT', 'another person has the name');
        assert(again.name === carol.name, 'the same name');
    });

    await test('no rows of anybody are left beside the backups', async () => {
        const left = readdirSync(node.config.backupDir).filter(n => n.startsWith('account-'));
        assert(left.length === 0, `left: ${left.join()}`);
    });

    node.server.close();
    await store.close();
    node.scheduler?.stop?.();
    await (node.storage as { close?: () => void | Promise<void> }).close?.();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

await main();
finish();
