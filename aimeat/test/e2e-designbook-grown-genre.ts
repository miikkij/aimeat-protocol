/**
 * @file test/e2e-designbook-grown-genre.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A genre grown out of an app says why its preview is empty. The Design Book list row
 *   and the part read carry `preview_unavailable: { code, why }` while the app does not stand (not
 *   open for forking, parked, gone), and nothing while it stands, so a gallery shows the reason
 *   instead of framing the preview route's 404 JSON. Another signed-in reader gets the same reason.
 * @structure one owner's app grows a genre; a second owner reads the shelf
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-designbook-grown-genre
 * @version-history
 *   2026-12-14 — aimeat_designbook_keep by the owner's agent over MCP, read back on the reasons queue; another
 *     owner's agent is refused and nothing is counted (Rule 2b, stub scan batch A).
 *   v1.0.0 — 2026-12-03 — Initial (wish-design-book-kortti-n-ytt-syyn-eik-virheviesti-kun-esikatselu).
 */
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const stamp = Date.now().toString(36);
const A = await registerOwner(BASE, `gga${stamp}`);
const B = await registerOwner(BASE, `ggb${stamp}`);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const FILE = `grown${stamp}.html`;
const ID = `genre-grown-${stamp}`;
const notes = `<script type="application/json" id="aimeat-build-notes">${JSON.stringify({ made: [{ name: 'ruled-page', what: 'a ruled page', why: 'no genre is a ruled page' }] })}</` + 'script>';
const PAGE = [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    `<meta name="aimeat-app" content="${FILE}"><meta name="aimeat-track" content="atelier">`,
    '<meta name="aimeat-register" content="custom:ruledpage">', notes,
    '<link rel="stylesheet" href="/lib/aimeat-atelier.css"></head>',
    '<body><main>RULED</main><script src="/v1/libs/aimeat-atelier.js"></' + 'script></body></html>',
].join('\n');

/** What the list row and the part read say about the genre's preview, for this reader. */
async function gapFor(token: string) {
    const list = await json('/v1/designbook?kind=genre&limit=200', { headers: auth(token) });
    const detail = await json(`/v1/designbook/${ID}`, { headers: auth(token) });
    assert(list.status === 200 && detail.status === 200, `list ${list.status}, part read ${detail.status}`);
    const row = ((list.body.data.parts ?? []) as Array<{ id: string; preview_unavailable?: { code: string; why: string } }>).find(p => p.id === ID);
    assert(row, `the genre is on the shelf for this reader: ${JSON.stringify(list.body.data.parts.map((p: { id: string }) => p.id))}`);
    return { row: row.preview_unavailable, detail: detail.body.data.preview_unavailable as { code: string; why: string } | undefined };
}
const propose = () => json('/v1/designbook', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ part: { id: ID, kind: 'genre', title: 'Ruled page',
    summary: 'A ruled page: rows of entries against dates, in ink on paper.',
    body: { app: { owner: A.name, filename: FILE }, judgement: { reach: 'general', why: 'Any app that keeps rows of entries against dates can start from a ruled page.' } } } }) });

await test('setup: the app is published and kept, and its genre is proposed while the app is closed for forking', async () => {
    const pub = await json('/v1/apps', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ filename: FILE, mime_type: 'text/html', content: Buffer.from(PAGE).toString('base64'), name: 'Ruled', description: 'A ruled page.' }) });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const keep = await json('/v1/designbook/keep', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ filename: FILE }) });
    assert(keep.status === 200, `keep ${keep.status}: ${JSON.stringify(keep.body?.error)}`);
    const p = await propose();
    assert(p.status === 201 && p.body.data.status === 'proposed', `propose ${p.status} ${p.body?.data?.status}`);
});

await test('another owner cannot offer the genre of A\'s app: 403 NOT_YOUR_APP, and the part stays A\'s', async () => {
    const theirs = await json('/v1/designbook', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ part: { id: `${ID}-b`, kind: 'genre', title: 'Ruled page',
        summary: 'A ruled page: rows of entries against dates, in ink on paper.',
        body: { app: { owner: A.name, filename: FILE }, judgement: { reach: 'general', why: 'Any app that keeps rows of entries against dates can start from a ruled page.' } } } }) });
    expectRefusal(theirs, 403, 'NOT_YOUR_APP');
});

await test('closed for forking: the owner\'s and another reader\'s list row and part read say why, by code', async () => {
    for (const token of [A.token, B.token]) {
        const gap = await gapFor(token);
        assert(gap.row?.code === 'not-forkable' && /not open for forking/.test(gap.row.why) && gap.detail?.code === 'not-forkable', `the reason travels with the row: ${JSON.stringify(gap)}`);
    }
});

await test('opened for forking and proposed again: published, and the row and the part read carry no reason', async () => {
    const open = await json(`/v1/apps/${FILE}`, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ forkable: true }) });
    assert(open.status === 200, `forkable on: ${open.status}`);
    const p = await propose();
    assert(p.status === 200 && p.body.data.status === 'published', `it stands now: ${p.status} ${JSON.stringify(p.body?.data?.publishing ?? p.body?.error)}`);
    const gap = await gapFor(B.token);
    assert(gap.row === undefined && gap.detail === undefined, `a genre that stands says nothing: ${JSON.stringify(gap)}`);
});

await test('parked, then deleted: the reason follows the app', async () => {
    const park = await json(`/v1/apps/${FILE}`, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ parked: true }) });
    assert(park.status === 200, `park: ${park.status}`);
    const parked = await gapFor(B.token);
    assert(parked.row?.code === 'app-closed' && parked.detail?.code === 'app-closed', `parked: ${JSON.stringify(parked)}`);
    const del = await json(`/v1/apps/${FILE}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200, `delete app: ${del.status}`);
    const gone = await gapFor(B.token);
    assert(gone.row?.code === 'app-gone' && gone.detail?.code === 'app-gone', `gone: ${JSON.stringify(gone)}`);
});

// Rule 2b, stub scan 2026-12-14: aimeat_designbook_keep runs to its result over the node MCP, read back on
// the Book's reasons queue (GET /v1/designbook?view=reasons); another owner's agent is refused.
await test('over MCP the owner\'s agent keeps an app and the reasons queue counts it; another owner\'s agent is refused and nothing is counted', async () => {
    const FILE2 = `kept${stamp}.html`;
    const MADE = `ledger-mcp-${stamp}`;
    const notes2 = `<script type="application/json" id="aimeat-build-notes">${JSON.stringify({ made: [{ name: MADE, what: 'a ledger column', why: 'no genre carries a ledger column' }] })}</` + 'script>';
    const page2 = PAGE.replace(`content="${FILE}"`, `content="${FILE2}"`).replace(notes, notes2);
    const pub = await json('/v1/apps', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ filename: FILE2, mime_type: 'text/html', content: Buffer.from(page2).toString('base64'), name: 'Ledger', description: 'A ledger.' }) });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const keptCount = async () => {
        const q = await json('/v1/designbook?view=reasons', { headers: auth(A.token) });
        assert(q.status === 200, `reasons ${q.status}`);
        return Number(((q.body.data.made ?? []) as Array<{ name: string; kept?: number }>).find(m => m.name === MADE)?.kept ?? 0);
    };
    assert(await keptCount() === 0, 'not kept before');
    const bAgent = await makeAgent(BASE, B, ['memory:write'], `ggbai${stamp}`);
    const refused = await callTool(await openSession(BASE, bAgent.token, 'gg-keep-b'), 'aimeat_designbook_keep', { filename: FILE2 });
    assert(refused.isError, `B's agent kept A's app: ${refused.text.slice(0, 200)}`);
    assert(await keptCount() === 0, 'the refused keep counted nothing');
    const aAgent = await makeAgent(BASE, A, ['memory:write'], `ggaai${stamp}`);
    const kept = await callTool(await openSession(BASE, aAgent.token, 'gg-keep-a'), 'aimeat_designbook_keep', { filename: FILE2 });
    assert(!kept.isError && kept.data.kept === true && kept.data.made?.[0]?.name === MADE, `keep: ${kept.text.slice(0, 300)}`);
    assert(await keptCount() === 1, 'the reasons queue counts the kept app');
    const del = await json(`/v1/apps/${FILE2}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200, `delete app: ${del.status}`);
});

await test('cleanup: the part is removed', async () => {
    const del = await json(`/v1/designbook/${ID}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200, `delete part ${del.status}: ${JSON.stringify(del.body?.error)}`);
});

finish();
