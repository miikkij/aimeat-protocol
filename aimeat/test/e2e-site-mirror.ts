/**
 * @file test/e2e-site-mirror.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A mirror of a node's site between two real nodes: the origin O and the mirror M, both booted
 *   in this process on ports of their own. The layouts of the members' pages reach M only while O knows M
 *   as an active peer that may copy memory; the public front page reaches it always.
 *
 *   Each step runs the operator's own calls: the layout is saved on O, the sync is started on M, and a
 *   member of M reads the page there. A refused step is followed by the read that shows nothing changed.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-site-mirror
 * @version-history
 *   v1.1.0 — 2026-12-31 — What the origin removes goes from the mirror too (Jouni, 2026-12-31).
 *   v1.0.0 — 2026-12-31 — Initial (Jouni, 2026-12-31; finding f-portion80-mirror-identity-open).
 */
import type { Server } from 'node:http';
import { signRequestWithKey } from '../src/services/signed-node-request.js';
import { generateKeyPair } from '../src/auth/keypair.js';
import { addPeer, auth, bootNode, setupOperator, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { assert, BASE as RUNNER_BASE, finish, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

const stamp = Date.now().toString(36);
const O_ID = `aimeat-site-origin-${stamp}`;
const M_ID = `aimeat-site-mirror-${stamp}`;
const servers: Server[] = [];
let O!: NodeState;
let M!: NodeState;
let memberOfM = '';

const layout = (surface: 'home' | 'portal', heading: string) => ({
    v: 1, blocks: surface === 'home'
        ? [{ id: 'home.nameplate', key: 'home.nameplate' }, { id: 'home.feed', key: 'home.feed', titles: { en: heading } }]
        : [{ id: 'portal.hero', key: 'portal.hero', titles: { en: heading } }],
});

/** The operator of O saves a page. */
async function save(surface: 'home' | 'portal', heading: string): Promise<void> {
    const r = await O.json(`/v1/site/layout/${surface}`, { method: 'PUT', headers: auth(O.ownerToken), body: JSON.stringify(layout(surface, heading)) });
    assert(r.status === 200, `save ${surface} on the origin: ${r.status} ${JSON.stringify(r.body.error)}`);
}

/** The operator of M starts a round, and what it says of the members' pages. */
async function sync(): Promise<any> {
    const r = await M.json('/v1/admin/site/sync', { method: 'POST', headers: auth(M.ownerToken) });
    assert(r.status === 200 && r.body.data.synced === true, `the sync ran: ${r.status} ${JSON.stringify(r.body.error)}`);
    return r.body.data.member_pages;
}

/** The home as a member of M sees it, and the front page as a visitor of M sees it, as one text each. */
async function onMirror(surface: 'home' | 'portal'): Promise<string> {
    const r = await M.json(`/v1/site/layout/${surface}`, surface === 'home' ? { headers: auth(memberOfM) } : {});
    assert(r.status === 200, `read ${surface} on the mirror: ${r.status}`);
    return JSON.stringify(r.body.data.layout.blocks);
}

/** What O sends of the pages to a caller with these headers. */
async function feed(headers: Record<string, string> = {}): Promise<{ keys: string[]; text: string; memberPages: any }> {
    const r = await O.json('/v1/site/sync?since=', { headers });
    assert(r.status === 200, `the feed answers: ${r.status}`);
    return { keys: r.body.data.memory_keys.map((k: any) => k.key), text: JSON.stringify(r.body), memberPages: r.body.data.member_pages };
}

/** The operator of O changes what the link to M may do. */
async function linkOnOrigin(change: Record<string, unknown>): Promise<void> {
    const r = await O.json(`/v1/federation/peers/${M_ID}`, { method: 'PUT', headers: auth(O.ownerToken), body: JSON.stringify(change) });
    assert(r.status === 200, `change the link: ${r.status} ${JSON.stringify(r.body.error)}`);
}

console.log('\n=== AIMEAT Site Mirror E2E Test ===\n');

try {
    await test('Two servers start, and the second one mirrors the first', async () => {
        O = await bootNode(suitePort(32100, RUNNER_BASE), O_ID);
        servers.push(O.server);
        // Both start before anyone signs in: the token key is one per process, and a start sets it.
        M = await bootNode(suitePort(32200, RUNNER_BASE), M_ID, { siteLbEnabled: true, siteLbOriginUrl: O.baseUrl, siteLbSyncOnStartup: false });
        servers.push(M.server);
        await setupOperator(O, `opo${stamp}`);
        await setupOperator(M, `opm${stamp}`);
        await save('portal', 'Open house on Friday');
        await save('home', 'Shifts of the week');
        memberOfM = (await registerOwner(M.baseUrl, `amy${stamp}`)).token;
        assert(O.nodeKey.publicKey !== M.nodeKey.publicKey, 'each server has a key of its own');
    });

    await test('A visitor reads the front page in the feed, and nothing of the members\' home', async () => {
        const got = await feed();
        assert(got.keys.includes('portal/layout.portal'), `the front page is in the feed: ${got.keys}`);
        assert(!got.keys.includes('portal/layout.home') && !got.text.includes('Shifts of the week'), 'the home is not');
        assert(got.memberPages?.sent === false && got.memberPages.code === 'PROOF_REQUIRED', `and the answer says so: ${JSON.stringify(got.memberPages)}`);
    });

    await test('A mirror with no link copies the front page, and says why the home did not come', async () => {
        const said = await sync();
        assert(said?.synced === false && said.code === 'ORIGIN_NOT_A_PEER', `member_pages: ${JSON.stringify(said)}`);
        assert((await onMirror('portal')).includes('Open house on Friday'), 'a visitor of the mirror sees the front page');
        assert(!(await onMirror('home')).includes('Shifts of the week'), 'the home here is the built-in one');
    });

    await test('With the two servers linked, a member of the mirror sees the origin\'s home', async () => {
        await addPeer(O, M_ID, M.baseUrl, M.nodeKey.publicKey, { tier: 'member' });
        await addPeer(M, O_ID, O.baseUrl, O.nodeKey.publicKey, { tier: 'member' });
        const said = await sync();
        assert(said?.synced === true, `member_pages: ${JSON.stringify(said)}`);
        assert((await onMirror('home')).includes('Shifts of the week'), 'the member reads the home of the origin');
        const raw = await M.json(`/v1/memory/__site__/${encodeURIComponent('portal/layout.home')}`);
        assert(raw.status === 404, `the stored copy is not public on the mirror: ${raw.status}`);
        const meta = await M.json('/v1/site');
        assert(meta.body.data.lb_mode?.member_pages?.synced === true, `GET /v1/site says so: ${JSON.stringify(meta.body.data.lb_mode)}`);
    });

    await test('REFUSED: a member of the mirror who is not its operator cannot start a round', async () => {
        const r = await M.json('/v1/admin/site/sync', { method: 'POST', headers: auth(memberOfM) });
        assert(r.status === 403, `expected 403, got ${r.status}`);
    });

    await test('A changed home comes in the next round', async () => {
        await save('home', 'Shifts of the next week');
        assert((await sync())?.synced === true, 'the round brought the member pages');
        assert((await onMirror('home')).includes('Shifts of the next week'), 'the member sees the change');
    });

    await test('REFUSED: the mirror\'s name with another key, and a server O does not know, get the front page alone', async () => {
        const other = await generateKeyPair();
        for (const [who, code] of [[M_ID, 'UNAUTHORIZED'], [`aimeat-stranger-${stamp}`, 'FORBIDDEN']] as const) {
            const got = await feed(await signRequestWithKey(other.privateKey, who, O_ID, { purpose: 'site-mirror', since: '' }));
            assert(!got.keys.includes('portal/layout.home') && !got.text.includes('Shifts of'), `${who} gets no home`);
            assert(got.keys.includes('portal/layout.portal'), `${who} still gets the front page`);
            assert(got.memberPages?.code === code, `${who}: ${JSON.stringify(got.memberPages)}`);
        }
    });

    await test('When O stops copying memory over the link, the mirror keeps its home and still copies the front page', async () => {
        await linkOnOrigin({ replicate_memory: false });
        await save('home', 'Written after the stop');
        await save('portal', 'Open house on Monday');
        const said = await sync();
        assert(said?.synced === false && said.code === 'POLICY_DENIED', `member_pages: ${JSON.stringify(said)}`);
        assert((await onMirror('portal')).includes('Open house on Monday'), 'the front page is the new one');
        const home = await onMirror('home');
        assert(home.includes('Shifts of the next week') && !home.includes('Written after the stop'), `the home is as it was: ${home}`);
    });

    await test('When O allows it again, the home that changed in between comes too', async () => {
        await linkOnOrigin({ replicate_memory: true });
        assert((await sync())?.synced === true, 'the round brought the member pages');
        assert((await onMirror('home')).includes('Written after the stop'), 'the member sees what was missed');
    });

    await test('A home that O puts back to the built-in one is the built-in one on the mirror after the next round', async () => {
        const gone = await O.json('/v1/site/layout/home', { method: 'DELETE', headers: auth(O.ownerToken) });
        assert(gone.status === 200, `O goes back to the built-in home: ${gone.status}`);
        assert((await sync())?.synced === true, 'the round ran');
        const home = await M.json('/v1/site/layout/home', { headers: auth(memberOfM) });
        assert(home.body.data.source === 'default', `the member reads the built-in home: ${home.body.data.source}`);
        assert(!JSON.stringify(home.body.data).includes('Written after the stop'), 'and nothing of the removed one');
        assert((await onMirror('portal')).includes('Open house on Monday'), 'the front page stays');
        await save('home', 'A new start');
        await sync();
        assert((await onMirror('home')).includes('A new start'), 'a home saved again comes again');
    });

    await test('A text and an HTML page that O deletes go from the mirror, and so does nothing else', async () => {
        const op = { headers: auth(O.ownerToken) };
        const text = await O.json('/v1/site/memory', { ...op, method: 'POST', body: JSON.stringify({ key: 'portal/hours', value: 'Open 9 to 16' }) });
        const html = '<!DOCTYPE html><html lang="en"><head><title>O</title></head><body>The page of O</body></html>';
        const page = await O.json('/v1/site/template', { ...op, method: 'POST', body: JSON.stringify({ template: html }) });
        assert(text.status === 200 && page.status === 200, `O saves both: ${text.status} ${page.status}`);
        await sync();
        const has = async () => {
            const keys = await M.json('/v1/site/memory-keys', { headers: auth(M.ownerToken) });
            const meta = await M.json('/v1/site');
            return { text: JSON.stringify(keys.body.data).includes('portal/hours'), page: meta.body.data.has_custom_template };
        };
        let now = await has();
        assert(now.text && now.page, `the mirror has both: ${JSON.stringify(now)}`);

        const a = await O.json(`/v1/site/memory/${encodeURIComponent('portal/hours')}`, { ...op, method: 'DELETE' });
        const b = await O.json('/v1/site/template', { ...op, method: 'DELETE' });
        assert(a.status === 200 && b.status === 200, `O deletes both: ${a.status} ${b.status}`);
        await sync();
        now = await has();
        assert(!now.text && !now.page, `the mirror has neither: ${JSON.stringify(now)}`);
        assert((await onMirror('home')).includes('A new start') && (await onMirror('portal')).includes('Open house on Monday'), 'the pages O still has stay');
    });
} finally {
    for (const s of servers) await new Promise<void>(r => { s.close(() => r()); s.closeAllConnections(); });
}

finish();
