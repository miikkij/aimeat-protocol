/**
 * @file test/e2e-account-restore-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a restore of one account never undoes (consumer accounts phase 7): a decision the
 *   server's staff made against the person's content, another person's erasure, an access the person took
 *   back, and who was in an organism with them when the backup was made. Every refusal stands beside the
 *   thing of the same kind that does come back. Nothing that a job of the server acts on starts again either:
 *   an automatic reply, a report subscription and a saved search stay away, a living document is paused.
 *
 *   It starts its own node in this process (28788), with its database and its backups on the disk.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-account-restore-limits
 * @version-history
 *   v1.1.0 — 2026-12-29 — Decisions against a page, a data package and an app; records that start work; a
 *     workspace deleted while the restore runs; an app opened to an organism the person left.
 *   v1.0.0 — 2026-12-29 — Initial (security reading of the restore of one account).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootNode, type BootedNode } from './helpers/boot-node.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { assert, expectRefusal, finish, jsonAt, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const PORT = 28788;
const S = Date.now().toString(36).slice(-5);
type Person = { name: string; ghii: string; token: string };
type Answer = { status: number; body: any };

let node!: BootedNode;
let json: ReturnType<typeof jsonAt>;
let op: Person, alice: Person, bob: Person, carol: Person, dave: Person;
let shop: McpAgent, helper: McpAgent, kept: McpAgent;
let backup = '';
let club = '', own = '', team = '';
let clubWs = '', ownWs = '', teamWs = '', goneWs = '';
let appId = '';
let last: any;
let running = false;
const T = new Date().toISOString();
const dir = mkdtempSync(join(tmpdir(), 'aimeat-account-limits-'));

const send = (method: string, path: string, token: string | undefined, body?: unknown): Promise<Answer> =>
    json(path, { method, retry429: false, headers: token ? { Authorization: `Bearer ${token}` } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const ok = (r: Answer, what: string, status = 200): any => { assert(r.status === status, `${what}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 400)}`); return r.body.data; };

const put = (ownerGaii: string, key: string, value: unknown, visibility = 'private') =>
    node.storage.setMemory({ key, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: T, updatedAt: T } as never);
const valueOf = async (ownerGaii: string, key: string) => (await node.storage.getMemory(ownerGaii, key))?.value ?? null;
const purge = (ownerGaii: string, ...keys: string[]) => node.storage.bulkDeleteMemory(keys.map(key => ({ ownerGaii, key })));
const row = (organismId: string, wsId: string, rowId: string, who: Person, words: string) => ({
    id: `${rowId}-${S}`, organismId, wsId, namespace: 'log', rowId, k1: '', k2: '', k3: '', occurredAt: T, createdAt: T, updatedAt: T, createdBy: who.ghii, body: { words }, bytes: 20,
});
const rowNow = (organismId: string, ws: string, rowId: string) => node.storage.getWorkspaceRow(organismId, ws, 'log', rowId);
const file = (key: string, visibility: string, workspaceRef?: string) => node.storage.createStorageFile({
    key, ownerGaii: alice.ghii, mimeType: 'text/plain', size: 5, data: Buffer.from('bytes'), createdAt: T, visibility, tags: [], ...(workspaceRef ? { workspaceRef } : {}),
} as never);
const message = (id: string, status: string) => node.storage.createDirectMessage({
    id, ownerGhii: alice.ghii, conversationId: `c-${id}`, senderGhii: alice.ghii, recipientGhii: `${id}@another-node`, body: `the text of ${id}`, status, direction: 'outbound',
    origin: 'local', originNodeId: node.nodeId, createdAt: T,
} as never);
const APP = '<!doctype html><html><head><title>Shop</title></head><body>shop</body></html>';
const living = (id: string) => `organism.${own}.w.${ownWs}.living.${id}.latest`;
const livingValue = (title: string, status: object = {}) => ({ type: 'living-config', title, charter: { cadence: 'hourly' }, template: [], status });
const page = (p: string) => `<!DOCTYPE html><html><head><title>${p}</title></head><body>the words of ${p}</body></html>`;
const decide = async (type: string, id: string) => ok(await send('POST', '/v1/moderation/decisions', op.token, { type, id, act: 'delete', reason: 'It breaks the rules.' }), `${type} is deleted by the staff`);
const hide = async (name: string, hidden: boolean) => ok(await send('POST', `/v1/admin/apps/${alice.name}/${name}/moderate`, op.token, { hidden, reason: 'A report about it.' }), `${name} hidden ${hidden}`);
const packageFiles = async (name: string) => (await node.storage.listStorageFiles(alice.ghii)).filter(f => f.key.startsWith(`datapkg/${name}`)).length;
const publish = (filename: string) => send('POST', '/v1/apps', alice.token, { filename, mime_type: 'text/html', content: Buffer.from(APP).toString('base64'), name: 'Shop', description: 'An app with a price.' });
const organism = async (who: Person, name: string) => ok(await send('POST', '/v1/organisms', who.token, { name: `${name}-${S}`, description: name, type: 'team', visibility: 'private' }), name, 201).organism.id as string;
const workspace = async (who: Person, org: string, name: string) => ok(await send('POST', `/v1/organisms/${org}/workspaces`, who.token, {
    name, manifest: { objectTypes: [{ name: 'notes', schemaRef: 'schema:notes@1', namespace: 'notes', backing: 'memory', writeRole: 'member', mode: 'records' }] },
    schemas: { notes: { type: 'object', properties: { text: { type: 'string' } } } },
}), name, 201).ws as string;
const join_ = async (host: Person, org: string, who: Person) => ok(await send('POST', `/v1/organisms/${org}/members`, host.token, { ghii: who.name }), `${who.name} joins`, 201);
const leave = async (org: string, who: Person) => ok(await send('POST', `/v1/organisms/${org}/leave`, who.token, {}), `${who.name} leaves`);
const close = async (who: Person) => {
    ok(await send('POST', `/v1/admin/owners/${who.name}/disable`, op.token, {}), `${who.name} is closed`);
    ok(await send('DELETE', `/v1/admin/owners/${who.name}`, op.token), `${who.name} is deleted`);
};

async function restore(choice: object = {}, step = ''): Promise<any> {
    const at = `/v1/admin/owners/${alice.name}/restore`;
    ok(await send('POST', at + step, shop.token, { backup, ...choice }), `restore${step}`, 202);
    for (let i = 0; i < 300; i++) {
        const v = ok(await send('GET', `${at}?limit=500`, shop.token), 'the view');
        if (!v.running) { assert(!v.last_problem, JSON.stringify(v.last_problem)); return v; }
        await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('the job did not end');
}

async function main() {
    console.log('\n=== WHAT A RESTORE OF ONE ACCOUNT NEVER UNDOES ===\n');
    process.env.AIMEAT_ANONYMOUS = 'false';

    await test('fixture: a node where decisions do not bind, its operator, and four people', async () => {
        node = await bootNode({
            port: PORT, nodeId: `aimeat-test-001-limits${S}`, dbTag: 'account_limits',
            configure: c => {
                c.testMode = false; c.devMode = false; c.backupDir = join(dir, 'backups'); c.bindingDecisions = false;
                if (c.storageProvider === 'sqlite') c.sqlitePath = join(dir, 'node.db');
            },
        });
        json = jsonAt(node.baseUrl);
        const made = await setupOperator(node.baseUrl, node.adminPw, `keeper${S}`);
        op = { name: made.name, token: made.token, ghii: `${made.name}@${node.nodeId}` };
        shop = await makeAgent(node.baseUrl, op, ['operator:admin', 'memory:read', 'memory:write']);
        const person = async (n: string): Promise<Person> => { const p = await registerOwner(node.baseUrl, `${n}${S}`); return { name: p.name, token: p.token, ghii: `${p.name}@${node.nodeId}` }; };
        [alice, bob, carol, dave] = [await person('alma'), await person('bert'), await person('cleo'), await person('dora')];
    });

    await test('fixture: what alice has when the backup is made', async () => {
        for (const key of ['notes.plain', 'notes.decided', 'notes.binned.staff', 'notes.binned.self']) await put(alice.ghii, key, `the words of ${key}`);
        // An app with a price, bound to an organism, and one she keeps.
        for (const name of ['shop.html', 'keep.html']) ok(await publish(name), name, 201);
        appId = (await node.storage.getAppIdentityByApp(alice.ghii, 'shop.html'))!.appId;
        for (const name of ['shop.html', 'keep.html']) await put(alice.ghii, `apps.${name}.tools`, { tools: [{ name: 'buy', price: 1 }] });
        await put(alice.ghii, 'agents.helper.offers', { offers: [{ id: 'old', price: 1 }] });
        // Shared with bob at the time of the backup; both wrote.
        club = await organism(alice, 'club'); clubWs = await workspace(alice, club, 'Club');
        await join_(alice, club, bob);
        await node.storage.appendWorkspaceRows([row(club, clubWs, 'c-hers', alice, 'hers'), row(club, clubWs, 'c-his', bob, 'his')]);
        // Hers alone at the time of the backup. Carol wrote there before she left.
        own = await organism(alice, 'own'); ownWs = await workspace(alice, own, 'Own');
        await join_(alice, own, carol);
        await leave(own, carol);
        await node.storage.appendWorkspaceRows([row(own, ownWs, 'o-hers', alice, 'hers'), row(own, ownWs, 'o-carol', carol, 'written by carol')]);
        // Dave's, with alice as a member.
        team = await organism(dave, 'team'); teamWs = await workspace(dave, team, 'Team');
        await join_(dave, team, alice);
        await node.storage.setAppOrganism(appId, own);
        await file('own/private.txt', 'private'); await file('own/public.txt', 'public');
        await file('own/club.txt', 'workspace', `${club}/${clubWs}`); await file('own/team.txt', 'workspace', `${team}/${teamWs}`); await file('own/org.txt', `organism:${team}`);
        await message(`queued-${S}`, 'queued'); await message(`sent-${S}`, 'delivered');
        // What a job of the server acts on, and three living documents.
        for (const key of ['tracked-response.tr_1.latest', 'reports.sub.weekly', 'reuse.watch.w1']) await put(alice.ghii, key, { of: key });
        for (const id of ['lost', 'binned', 'kept']) await put(alice.ghii, living(id), livingValue(`${id} then`));
        // Two apps the operator hid: the first by a decision, the second before decisions were kept. Two opened to an organism.
        for (const name of ['shown.html', 'held.html', 'team.html', 'club.html']) ok(await publish(name), name, 201);
        await hide('shown.html', true);
        await node.storage.setAppOperatorHidden(alice.ghii, 'held.html', true, { by: op.name, at: T, reason: 'Long ago.' });
        await node.storage.setAppAccess(alice.ghii, 'team.html', `organism:${team}`); await node.storage.setAppAccess(alice.ghii, 'club.html', `organism:${club}`);
        // Her page and two data packages.
        ok(await send('PUT', '/v1/portfolio/upload', alice.token, { html: page('her page'), enable: true }), 'her page');
        for (const name of ['bad', 'good']) ok(await send('POST', '/v1/datapackages', alice.token, { name: `${name}-${S}`, changes: 'First.', visibility: 'public', resources: [{ name: 'rows', rows: [{ n: name }] }] }), name, 201);
        // A workspace of the shared organism that bob deletes later.
        goneWs = await workspace(alice, club, 'Gone');
        await node.storage.appendWorkspaceRows([row(club, goneWs, 'g-hers', alice, 'hers')]);
        helper = await makeAgent(node.baseUrl, alice, ['*'], 'helper');
        kept = await makeAgent(node.baseUrl, alice, ['*'], 'kept');
        for (const a of [helper, kept]) await put(a.gaii, 'agent.note', `written by the first ${a.name}`);

        backup = ok(await send('POST', '/v1/admin/backups', shop.token), 'make', 202).id;
        for (let i = 0; i < 300 && ok(await send('GET', '/v1/admin/backups', shop.token), 'the list').running; i++) await new Promise(r => setTimeout(r, 100));
    });

    await test('fixture: what happens after it, and then the restore', async () => {
        // The staff decided against one record and binned another. She binned the third one herself.
        const now = new Date().toISOString();
        await node.storage.createFlag({
            id: `flag-${S}`, targetType: 'memory', targetId: `${alice.ghii}::notes.decided`, reason: 'harassment', flaggedBy: bob.ghii, status: 'pending', createdAt: now, contentOwner: alice.ghii,
        } as never);
        await node.storage.updateFlag(`flag-${S}`, { status: 'actioned', reviewedBy: op.ghii, reviewedAs: 'node', reviewedAt: now } as never);
        await purge(alice.ghii, 'notes.plain', 'notes.decided', 'agents.helper.offers', 'apps.keep.html.tools', 'apps.shop.html.tools');
        await node.storage.deleteMemory(alice.ghii, 'notes.binned.staff', op.ghii);
        await node.storage.deleteMemory(alice.ghii, 'notes.binned.self', alice.ghii);
        ok(await send('DELETE', '/v1/apps/shop.html', alice.token), 'the app is deleted');
        // Everybody but alice goes.
        await leave(club, bob);
        ok(await send('DELETE', `/v1/organisms/${team}/members/${alice.name}`, dave.token), 'dave removes alice');
        await close(carol);
        for (const [org, ws, id] of [[club, clubWs, 'c-hers'], [club, clubWs, 'c-his'], [own, ownWs, 'o-hers'], [own, ownWs, 'o-carol']] as const) await node.storage.deleteWorkspaceRow(org, ws, 'log', id);
        for (const key of ['own/private.txt', 'own/public.txt', 'own/club.txt', 'own/team.txt', 'own/org.txt']) await node.storage.deleteStorageFile(alice.ghii, key);
        for (const id of [`queued-${S}`, `sent-${S}`]) await node.storage.deleteDirectMessage(id, alice.ghii);
        for (const name of ['tracked-response.tr_1.latest', 'reports.sub.weekly', 'reuse.watch.w1', living('lost')]) await purge(alice.ghii, name);
        await node.storage.deleteMemory(alice.ghii, living('binned'), alice.ghii);
        await put(alice.ghii, living('kept'), livingValue('kept now', { version: 7 }));
        await hide('shown.html', false);
        for (const name of ['shown.html', 'held.html', 'team.html', 'club.html']) ok(await send('DELETE', `/v1/apps/${name}`, alice.token), `${name} is deleted`);
        await decide('portfolio', alice.ghii);
        await decide('data_package', `${alice.ghii}::bad-${S}`);
        for (const f of await node.storage.listStorageFiles(alice.ghii)) if (f.key.startsWith(`datapkg/good-${S}`)) await node.storage.deleteStorageFile(alice.ghii, f.key);
        assert(!await node.storage.getStorageFile(alice.ghii, 'portfolio/index.html') && await packageFiles(`bad-${S}`) === 0 && await packageFiles(`good-${S}`) === 0, 'the page and both packages are gone');
        // The workspace goes while the restore runs: after it read which ones there are, before it writes the row.
        await node.storage.deleteWorkspaceRow(club, goneWs, 'log', 'g-hers');
        const real = node.storage.getMembership.bind(node.storage);
        let asked = false;
        node.storage.getMembership = async (organismId: string, who: string) => {
            if (!asked && running && organismId === club && who === alice.name) { asked = true; ok(await send('DELETE', `/v1/organisms/${club}/workspace?ws=${goneWs}`, alice.token), 'the workspace is deleted meanwhile'); }
            return real(organismId, who);
        };
        // One agent is removed and made again under its name; the other one lost its record.
        ok(await send('DELETE', '/v1/agents/helper', alice.token), 'the agent is removed');
        const again = await makeAgent(node.baseUrl, alice, ['*'], 'helper');
        assert(again.gaii === helper.gaii, 'the same name');
        await purge(helper.gaii, 'agent.note'); await purge(kept.gaii, 'agent.note');

        // Another person never starts it, also not one who was in an organism with her.
        const hers = await send('POST', `/v1/admin/owners/${alice.name}/restore`, dave.token, { backup });
        expectRefusal(hers, 403, 'ACCESS_DENIED');
        assert(await valueOf(alice.ghii, 'notes.plain') === null, 'nothing came back by that');

        running = true;
        last = await restore();
        running = false;
        assert(asked, 'the workspace was deleted while it ran');
        assert(await valueOf(alice.ghii, 'notes.plain') === 'the words of notes.plain', `the restore ran: ${JSON.stringify(last.last_restore)}`);
    });

    await test('a decision of the staff stands, also where decisions do not bind; what she binned herself comes back', async () => {
        assert(await valueOf(alice.ghii, 'notes.decided') === null, 'the decided record stays away');
        assert(await valueOf(alice.ghii, 'notes.binned.staff') === null, 'the one the operator binned stays in the bin');
        assert(await valueOf(alice.ghii, 'notes.binned.self') === 'the words of notes.binned.self', 'her own comes back');
        assert(last.last_restore.left_out.moderated > 2, `they are counted: ${JSON.stringify(last.last_restore.left_out)}`);
    });

    await test('an organism that was shared then gives only what she wrote, also when she is alone in it now', async () => {
        assert((await rowNow(club, clubWs, 'c-hers'))?.body.words === 'hers', 'her row');
        assert(await rowNow(club, clubWs, 'c-his') === null, 'bob\'s row stays away');
    });

    await test('a writer whose account was deleted is named by a pseudonym, and the words come back', async () => {
        assert((await rowNow(own, ownWs, 'o-hers'))?.createdBy === alice.ghii, 'her own row names her');
        const r = await rowNow(own, ownWs, 'o-carol');
        assert(r?.body.words === 'written by carol' && !JSON.stringify(r).includes(carol.name), `no name of carol: ${JSON.stringify(r)}`);
        assert(/^erased/.test(String(r?.createdBy)), `a pseudonym: ${r?.createdBy}`);
    });

    await test('the app comes back with its own price and is bound to no organism; a price without its app stays away', async () => {
        assert(!!await node.storage.getApp(alice.ghii, 'shop.html'), 'the app');
        const id = await node.storage.getAppIdentityByApp(alice.ghii, 'shop.html');
        assert(id?.appId === appId && !id.organismId, `its id, and no organism: ${JSON.stringify(id)}`);
        assert(await valueOf(alice.ghii, 'apps.shop.html.tools') !== null, 'its tools came with it');
        assert(await valueOf(alice.ghii, 'apps.keep.html.tools') === null && await valueOf(alice.ghii, 'agents.helper.offers') === null, 'an old price of an app or an agent that is here stays away');
        assert(last.last_restore.left_out.price_or_access === 2, `both are counted: ${JSON.stringify(last.last_restore.left_out)}`);
    });

    await test('a file is open only to the places she still has', async () => {
        const seen = async (key: string) => { const f = await node.storage.getStorageFileMeta(alice.ghii, key); return f ? `${f.visibility} ${f.workspaceRef ?? ''}`.trim() : null; };
        assert(await seen('own/private.txt') === 'private' && await seen('own/public.txt') === 'public', 'as they were');
        assert(await seen('own/club.txt') === `workspace ${club}/${clubWs}`, `shared where she still is: ${await seen('own/club.txt')}`);
        assert(await seen('own/team.txt') === 'private', `private after she left: ${await seen('own/team.txt')}`);
        assert((await seen('own/org.txt'))?.startsWith('private') === true, `private too: ${await seen('own/org.txt')}`);
    });

    await test('a message that waited to be sent comes back as a copy and is never sent', async () => {
        const [queued, sent] = [await node.storage.getDirectMessage(`queued-${S}`, alice.ghii), await node.storage.getDirectMessage(`sent-${S}`, alice.ghii)];
        assert(queued?.body === `the text of queued-${S}` && queued.status === 'undeliverable', `not in the queue: ${JSON.stringify(queued)}`);
        assert(sent?.status === 'delivered', `the other one as it was: ${JSON.stringify(sent)}`);
    });

    await test('an agent made again under a name does not get what the first one stored', async () => {
        assert(await valueOf(helper.gaii, 'agent.note') === null, 'nothing for the new one');
        assert(await valueOf(kept.gaii, 'agent.note') === 'written by the first kept', 'the agent that stayed has its record');
    });

    await test('a page and a data package the staff deleted stay away, and the other package comes back', async () => {
        assert(!await node.storage.getStorageFile(alice.ghii, 'portfolio/index.html'), 'the page');
        assert(await packageFiles(`bad-${S}`) === 0, 'the decided package');
        assert(await packageFiles(`good-${S}`) > 0, 'the other one is back');
    });

    await test('an app the operator showed again is not hidden, and one with no record of that stays hidden', async () => {
        const [shown, held] = [await node.storage.getApp(alice.ghii, 'shown.html'), await node.storage.getApp(alice.ghii, 'held.html')];
        assert(shown && !shown.operatorHidden && !shown.operatorHideReason, `shown: ${shown?.operatorHidden} ${shown?.operatorHideReason}`);
        assert(held?.operatorHidden === true, `hidden still: ${held?.operatorHidden}`);
    });

    await test('an app opened to an organism is open to it only while she is a member', async () => {
        const access = async (name: string) => (await node.storage.getApp(alice.ghii, name))?.access;
        assert(await access('team.html') === 'owner', `the one she left: ${await access('team.html')}`);
        assert(await access('club.html') === `organism:${club}`, `the one she is in: ${await access('club.html')}`);
    });

    await test('a record that a job of the server acts on stays away', async () => {
        for (const key of ['tracked-response.tr_1.latest', 'reports.sub.weekly', 'reuse.watch.w1']) assert(await valueOf(alice.ghii, key) === null, key);
        assert(last.last_restore.left_out.server_record >= 3, `they are counted: ${JSON.stringify(last.last_restore.left_out)}`);
    });

    await test('a living document comes back paused, and one that is replaced keeps its present status', async () => {
        for (const id of ['lost', 'binned']) {
            const v = await valueOf(alice.ghii, living(id)) as { title?: string; status?: { paused?: boolean } } | null;
            assert(v?.title === `${id} then` && v.status?.paused === true, `${id}: ${JSON.stringify(v)}`);
        }
        const { items } = (await restore({}, '/compare')).comparison;
        const item = items.find((i: { name: string; state: string }) => i.name === living('kept') && i.state === 'changed');
        assert(item, 'the changed one is listed');
        const r = (await restore({ missing: 'none', replace: [item.id] })).last_restore;
        assert(r.replaced.workspace === 1, JSON.stringify(r));
        const v = await valueOf(alice.ghii, living('kept')) as { title: string; status: object };
        assert(v.title === 'kept then' && sameJson(v.status, { version: 7 }), JSON.stringify(v));
    });

    await test('nothing is written into a workspace that was deleted meanwhile, and everything else was written', async () => {
        assert(await rowNow(club, goneWs, 'g-hers') === null, 'its row stays away');
        const { not_written, not_written_count } = last.last_restore;
        assert(not_written_count > 0 && not_written.every((n: { reason: string; kind: string }) => n.reason === 'moved_on' && n.kind === 'workspace'), `only that one: ${JSON.stringify(last.last_restore)}`);
    });

    node.server.close();
    node.scheduler?.stop?.();
    await (node.storage as { close?: () => void | Promise<void> }).close?.();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

await main();
finish();
