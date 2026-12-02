/**
 * @file e2e-designbook.ts
 * @description E2E tests for the Design Book (TARGET-074 phase 5, slice 1): the earned path
 *   (propose → bench → operator publish), the node-wide id claim, cross-owner adoption through
 *   the app-ui write path, the lifecycle rules, and the →403s that keep authority where it
 *   belongs. The first registered owner IS the node operator (roles ['owner','operator']), which
 *   is exactly the curation model: on a personal node the owner curates their own Book.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=designbook
 * @version-history
 *   2026-12-03 — A grown genre's list row and part read carry `preview_unavailable` with the code of
 *     the condition it no longer meets, and none while it stands.
 *   2026-11-08 — A genre the node serves previews anonymously while a part by its id is in proposal
 *     (the template, never the proposal): the spec's See-it link for genre-receipt answered 404.
 *   2026-10-17 — A part in proposal: its preview answers 404 anonymously and 200 to a frame holding
 *     the read's preview_url token, a forged token opens nothing, and its record is not public
 *     memory (plan doc-mvcn6c7e4e5q, V0.4). The genre preview of a proposal is read signed in: it
 *     was read anonymously, which was the hole.
 *   2026-10-16 — The proposer's agent is refused the part delete on memory:delete (SCOPE_DENIED naming
 *     memory:purge) and passes with memory:purge (invariant 8 as ruled by the developer on 2026-10-16).
 *   v1.8.9 — 2026-09-26 — At propose, beside a list of the markup a counter-reset that names list-item
 *     passes, and one that does not and `all: unset` are refused; without a list, list-item in a
 *     counter-reset is refused.
 *   v1.8.8 — 2026-09-26 — At propose, a list of the component with a <summary> whose counter-increment
 *     writes "list-item 0" passes, and an <li> outside a list, display: list-item, a display through
 *     var() and a counter-increment that can reach a <summary> are refused, each saying why.
 *   v1.8.7 — 2026-09-26 — At propose, a @function with a typed parameter is refused with the reason and
 *     one with plain parameters passes, and the refusal of an at-rule names the blocks of
 *     @font-feature-values among what passes.
 *   v1.8.6 — 2026-09-26 — At propose, an at-rule and a counter spelled with a Kelvin sign are read as a
 *     browser reads them: the at-rule is off the list, and the counter is not the component's own.
 *   v1.8.5 — 2026-09-26 — At propose, a declaration that names a counter, an anchor or a view
 *     transition passes under the prefix and is refused under a name the page shares, through var(),
 *     and as `all: inherit`.
 *   v1.8.4 — 2026-09-26 — At propose, a stylesheet that leaves a block, a comment, a string or a rule
 *     open where it ends is refused, with what is open.
 *   v1.8.3 — 2026-09-26 — At propose, the at-rules are a list: @container, @starting-style and the four
 *     more at-rules that define a name pass under the prefix, those four are refused under another name
 *     with the prefixed form, and @document is refused with the list.
 *   v1.8.2 — 2026-09-26 — At propose, @layer, @page and @view-transition are refused by name, and a
 *     @keyframes, @property or @counter-style passes under a name that starts with the prefix and is
 *     refused under another, with the prefixed form.
 *   v1.8.1 — 2026-09-26 — At propose, a stylesheet carrying @scope is refused, and the refusal shows the
 *     rule written on the component's own classes.
 *   v1.8.0 — 2026-09-26 — A Design Book part through the generic memory doors: the public read (plain,
 *     soft, signed in), aimeat_memory_read_public on the node MCP, POST /v1/memory/copy and the
 *     librarian's public search each refuse it or leave it out, naming GET /v1/designbook/{id}; the
 *     planting of a stored component is one helper for both tests.
 *   v1.7.0 — 2026-09-26 — A stored component that no longer passes (written into the node's own
 *     database, since no door stores one): get says why on the REST door and the node MCP, and shows
 *     its markup and stylesheet only to its proposer; search, the map and discover leave it out; the
 *     preview and the adopt say why; the nightly Design Book job tells its proposer once.
 *   v1.6.3 — 2026-09-26 — At propose, a repeated attribute and a "/" on a <div> are refused in words
 *     of their own.
 *   v1.6.2 — 2026-09-26 — At propose, markup that leaves an element open where it ends is refused.
 *   v1.6.1 — 2026-09-26 — At propose, a pseudo whose argument is words passes (:state(on),
 *     ::part(label)), and :host() is refused as the page.
 *   v1.6.0 — 2026-09-26 — At propose, a rule nested behind "&" passes, one nested without it is
 *     refused with the forms that pass, and "&" at the top of the stylesheet is refused as the page.
 *   v1.5.6 — 2026-09-26 — A stylesheet holding "</" is refused at propose: a page reads it inside a
 *     <style> element, which "</style" ends.
 *   v1.5.5 — 2026-09-26 — The stylesheet is read by the CSS parser (e82c9f26d729): a string naming url(
 *     passes, since a string is one token whatever it holds.
 *   v1.5.4 — 2026-09-26 — The markup is read by the HTML parser (1a0a15eb7b20): an address spelled with
 *     a character reference is refused as an address, and a value holding a named reference passes.
 *   v1.5.3 — 2026-09-26 — A component whose stylesheet hides a page rule behind an escaped ";" or a "{"
 *     in a string is refused at propose (e82c9f26d729). Failed on the old code first (201).
 *   v1.5.2 — 2026-09-26 — A component whose SVG fill carries a character reference (`u&#114;l(`) is
 *     refused at propose (1a0a15eb7b20). Failed on the old code first (201).
 *   v1.5.1 — 2026-09-24 — A component whose stylesheet reaches beside it (`.wkgrid ~ p`) is refused at
 *     propose. Failed on the old code first (201).
 *   v1.5.0 — 2026-09-24 — A component with an "=" where a name belongs, or an escaped url(, is
 *     refused at propose (1a0a15eb7b20, e82c9f26d729), and a component's preview carries no CSP
 *     nonce. Both failed on the old code first.
 *   v1.4.0 — 2026-09-08 — Browser results cover both themes and report clipped content,
 *     small text and JavaScript errors alongside the existing render checks.
 *   v1.3.0 — 2026-09-05 — The EFFECT kind (wish-atelier-post-process-effects): the worded
 *     refusals (an unknown effect with the nearest named, a target outside the three, a picture
 *     effect on the bare hero band, living motion on a figure, a block effect as a layer pass, a
 *     knob outside its bounds), a part landing with its bench named and its target defaulted from
 *     the registry, the operator's publish and another owner's adopt landing on the hero block
 *     and, as a pass, on the arrangement's ambient, the two no-target refusals, the preview with
 *     a Play control for a moment, and nine seeded effects; nine seeded ambients (plasma, lava,
 *     tunnel join the shelf).
 *   v1.2.1 — 2026-09-05 — The APP fixture names a register (genre-nightfloor): an Atelier app
 *     without one is refused at publish now, and this suite is about the Book, not the gate.
 *   v1.2.0 — 2026-09-05 — The AMBIENT kind (wish-atelier-ambient-visuals): the worded refusals
 *     (an unknown preset with the six named, a number outside the bounds, "none", a field too
 *     loud for a palette-page look), a proven combination landing with its benches named, the
 *     kind filter, the operator's publish, another owner's adopt MERGING the layer beside the
 *     look and the earlier tokens, a loud part refused at adopt on the destination look, the
 *     no-arrangement 409 with the way out, the preview with the layer riding the layout, the six
 *     seeded presets, discovery, and the browser bench carrying the layer counts.
 *   v1.1.1 — 2026-09-02 — The preview's img-src is asserted to be the app policy (it was the
 *     SPA's 'self', which blocked every apex illustration once the gallery framed it from an
 *     app origin). Failed on the old route first.
 *   v1.1.0 — 2026-08-30 — The preview route joins the contract: a published part renders as a
 *     page (kit + body), an illustration as its words, a genre as its template's own document,
 *     an unknown address as 404.
 *   v1.0.0 — 2026-08-28 — initial.
 */
import { createStorage, type StorageProvider } from '../src/storage/storage-factory.js';
import { pinnedSqlitePath, serverDbUrl } from './helpers/server-db.js';
import { ownerSignIn } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
// Where the node under test keeps its data, for the one test that writes a part no door would store.
const PROVIDER = (process.env.AIMEAT_DB ?? 'memory') as StorageProvider;

let passed = 0;
let failed = 0;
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

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

async function setupOwner(label: string) {
    const name = `db${label}${Date.now()}`.toLowerCase();
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Db', password: 'DesignBook1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) {
        await new Promise(r => setTimeout(r, 1500));
        reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Db', password: 'DesignBook1234' }) });
    }
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'DesignBook1234');
    assert(tok.status === 200 && tok.body?.data?.token, `auth/token ${tok.status}`);
    return { name, token: tok.body.data.token as string, roles: (reg.body.data.owner?.roles ?? []) as string[] };
}

/** An agent of `owner`, approved by the owner through device authorization, with these scopes. */
async function connectAgent(owner: { name: string; token: string }, agentName: string, scopes: string[]): Promise<string> {
    const da = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: agentName, owner: owner.name }) });
    assert(da.status === 200, `device-authorize ${da.status}`);
    const v = await json('/v1/agents/verify', { method: 'POST', body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes, owner_token: owner.token }) });
    assert(v.status === 200, `verify ${v.status}: ${JSON.stringify(v.body.error ?? v.body)}`);
    const t = await json('/v1/agents/device-token', { method: 'POST', body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
    assert(t.status === 200 && typeof t.body.token === 'string', `device-token ${t.status}`);
    return t.body.token as string;
}

/** One node-MCP tool call on a fresh session, as the holder of `token`: the tool's text, and whether it is an error. */
async function mcpCall(token: string, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    let session = '';
    const rpc = async (method: string, params: Record<string, unknown>, id: number) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
                ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        session = res.headers.get('mcp-session-id') ?? session;
        const text = await res.text();
        const events = text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5).trim()));
        return (events.find((e: any) => e.id === id) ?? (events.length ? events[0] : JSON.parse(text))) as any;
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'designbook-e2e', version: '1.0.0' } }, 1);
    const out = await rpc('tools/call', { name, arguments: args }, 2);
    return { isError: !!out?.result?.isError, text: String(out?.result?.content?.[0]?.text ?? JSON.stringify(out)) };
}

/** Run one of the node's scheduled jobs now, through the operator's door, and wait for it. */
async function fireJob(operatorToken: string, jobId: string): Promise<void> {
    const r = await json(`/v1/admin/scheduler/jobs/${jobId}/trigger`, { method: 'POST', headers: auth(operatorToken) });
    assert(r.status === 200 && r.body.data.job.lastRunResult === 'success', `trigger ${jobId}: ${r.status} ${JSON.stringify(r.body?.data?.job?.lastRunError ?? r.body?.error)}`);
}

const APP = (filename: string) => [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<meta name="aimeat-app" content="${filename}">`,
    '<meta name="aimeat-track" content="atelier">',
    '<meta name="aimeat-register" content="genre-nightfloor">',
    '<link rel="stylesheet" href="/lib/aimeat-atelier.css">',
    '</head><body><script src="/v1/libs/aimeat-atelier.js"></' + 'script></body></html>',
].join('\n');

const GOOD_BODY = {
    v: 1,
    look: 'editorial',
    blocks: [
        { id: 'top', component: 'hero', props: { title: '<App name>', sub: '<One line on what it is>' } },
        { id: 'items', component: 'list', props: { source: '<prefix>.items' }, span: 'main' },
        { id: 'kpis', component: 'statRow', props: { source: '<prefix>.stats' }, span: 'side' },
    ],
};

(async () => {
    console.log('\n── Design Book: the earned path, the node-wide address, and adoption ──');

    // The FIRST registered owner is the node operator — the curation model itself.
    const op = await setupOwner('op');
    const other = await setupOwner('b');
    const partId = `cover-list-${Date.now() % 100000}`;
    const opApp = `dbop${Date.now()}.html`;
    const otherApp = `dbb${Date.now()}.html`;

    await test('setup: the first owner is the operator, the second is not', async () => {
        assert(op.roles.includes('operator'), `first owner carries operator, got ${JSON.stringify(op.roles)}`);
        assert(!other.roles.includes('operator'), 'second owner must NOT be operator');
    });

    await test('setup: both owners publish an app to adopt into', async () => {
        for (const [o, f] of [[op, opApp], [other, otherApp]] as const) {
            const r = await json('/v1/apps', {
                method: 'POST', headers: auth(o.token),
                body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(APP(f)), name: 'Db', description: 'Design Book test app.' }),
            });
            assert(r.status === 201, `publish ${f}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        }
    });

    await test('the published shelf is public: an unauthenticated browse answers, published parts only', async () => {
        const r = await json('/v1/designbook');
        assert(r.status === 200, `unauthenticated list is 200, got ${r.status}`);
        const parts = r.body?.data?.parts ?? [];
        assert(parts.every((p: any) => p.status === 'published'),
            `an anonymous reader sees only published parts — found: ${[...new Set(parts.map((p: any) => p.status))].join(', ')}`);
    });

    await test('view=map answers the whole published shelf as one page, without a session, and an unknown view is a listing', async () => {
        const r = await json('/v1/designbook?view=map');
        assert(r.status === 200 && typeof r.body?.data?.map === 'string', `the map is 200 with text, got ${r.status}`);
        const shelf = await json('/v1/designbook?limit=200');
        // The genres come from the served templates, which a fresh node's shelf does not hold yet.
        const templates = await json('/v1/app-templates');
        const genres = (templates.body.data.templates as any[]).filter(t => t.kind === 'genre');
        assert(genres.length > 10, `the node serves genres: ${genres.length}`);
        for (const g of genres) assert(r.body.data.map.includes('- `' + g.id + '` ['), `the map names the genre ${g.id} with its light`);
        for (const p of shelf.body.data.parts as any[]) assert(r.body.data.map.includes('`' + p.id + '`'), `the map names ${p.id}`);
        assert(r.body.data.map.length < 13_500, `the map stays inside its share of one tool result: ${r.body.data.map.length}`);
        // The address the map gives for a genre answers a page, in the Book or not.
        const page = await fetch(`${BASE}/v1/designbook/${genres[0].id}/preview`);
        assert(page.status === 200 && /<html/i.test(await page.text()), `a served genre has a page to look at: ${page.status}`);
        const none = await fetch(`${BASE}/v1/designbook/genre-no-such-thing/preview`);
        assert(none.status === 404, `a genre nobody serves is 404, got ${none.status}`);
        const other = await json('/v1/designbook?view=nonsense');
        assert(Array.isArray(other.body?.data?.parts), 'any other view is the ordinary listing');
    });

    await test('the bench refuses a body the validator refuses, in its words', async () => {
        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: partId, kind: 'layout', title: 'T', summary: 'S', body: { v: 1, blocks: [{ id: 'x', component: 'herro', props: {} }] } } }),
        });
        assert(r.status === 422, `invalid body is 422, got ${r.status}`);
        assert(r.body.error?.code === 'BODY_INVALID', `code BODY_INVALID, got ${r.body.error?.code}`);
        assert(/hero/.test(String(r.body.error?.message)), 'the refusal suggests the nearest real name');
    });

    await test('an unknown kind is refused by name', async () => {
        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            // "component" stood here as the kind nobody had, until 2026-09-20 made it the ninth kind.
            body: JSON.stringify({ part: { id: partId, kind: 'widget', title: 'T', summary: 'S', body: GOOD_BODY } }),
        });
        assert(r.status === 400 && r.body.error?.code === 'UNKNOWN_KIND', `UNKNOWN_KIND, got ${r.status} ${r.body.error?.code}`);
    });

    await test('a valid proposal lands as proposed (201)', async () => {
        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: partId, kind: 'fill', title: 'Cover + list', summary: 'A cover masthead over a main list with side counts — the starting shape for a browsing app.', body: GOOD_BODY, tags: ['browse'] } }),
        });
        assert(r.status === 201, `propose ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.data.status === 'proposed', `lands proposed, got ${r.body.data.status}`);
        assert(r.body.data.version === 1, `first version is 1, got ${r.body.data.version}`);
    });

    await test('a part still in proposal is invisible without a session: anonymous read answers 404', async () => {
        const anon = await json(`/v1/designbook/${partId}`);
        assert(anon.status === 404, `an anonymous read of a proposed part is 404, got ${anon.status}`);
        const signed = await json(`/v1/designbook/${partId}`, { headers: auth(op.token) });
        assert(signed.status === 200, `the signed-in read still answers, got ${signed.status}`);
        // The preview and the stored record were the two other ways in (plan doc-mvcn6c7e4e5q, V0.4):
        // the preview rendered every part sessionless, and the record was public memory.
        const anonPreview = await fetch(`${BASE}/v1/designbook/${partId}/preview`);
        assert(anonPreview.status === 404, `an anonymous preview of a proposed part is 404, got ${anonPreview.status}`);
        const url = signed.body.data.part.preview_url as string;
        assert(typeof url === 'string' && url.includes('?t='), `the signed-in read hands the frame a token address, got ${url}`);
        const framed = await fetch(`${BASE}${url}`);
        assert(framed.status === 200, `a frame holding the token shows the proposal, got ${framed.status}`);
        const forged = await fetch(`${BASE}/v1/designbook/${partId}/preview?t=not-a-token`);
        assert(forged.status === 404, `a forged token opens nothing, got ${forged.status}`);
        const record = await fetch(`${BASE}/v1/memory/${encodeURIComponent(`system@${NODE_ID}`)}/atelier.book.part.${partId}`);
        assert(record.status === 404 || record.status === 403, `the proposal's record is not public memory, got ${record.status}`);
    });

    await test('re-proposing your own part updates it in place (200, version 2)', async () => {
        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: partId, kind: 'fill', title: 'Cover + list', summary: 'A cover masthead over a main list with side counts. Second wording.', body: GOOD_BODY, tags: ['browse'] } }),
        });
        assert(r.status === 200 && r.body.data.version === 2, `update is 200 v2, got ${r.status} v${r.body.data?.version}`);
        assert(r.body.data.status === 'proposed', 'status survives the update');
    });

    await test('the id is a node-wide address: another owner is refused with 409', async () => {
        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ part: { id: partId, kind: 'fill', title: 'Mine now', summary: 'Trying to take the address.', body: GOOD_BODY } }),
        });
        assert(r.status === 409 && r.body.error?.code === 'ID_TAKEN', `ID_TAKEN 409, got ${r.status} ${r.body.error?.code}`);
    });

    await test('the browse lists it, and the filters narrow it', async () => {
        const all = await json('/v1/designbook', { headers: auth(other.token) });
        assert(all.status === 200 && all.body.data.parts.some((p: any) => p.id === partId), 'listed for everyone');
        const wrongKind = await json('/v1/designbook?kind=layout', { headers: auth(other.token) });
        assert(!wrongKind.body.data.parts.some((p: any) => p.id === partId), 'kind filter excludes a fill');
        const byWord = await json('/v1/designbook?q=masthead', { headers: auth(other.token) });
        assert(byWord.body.data.parts.some((p: any) => p.id === partId), 'a summary word finds it');
    });

    await test('the read answers the part whole, with zero usage', async () => {
        const r = await json(`/v1/designbook/${partId}`, { headers: auth(other.token) });
        assert(r.status === 200, `get ${r.status}`);
        assert(r.body.data.part.body.blocks.length === 3, 'the body rides whole');
        assert(r.body.data.usage === 0, `usage starts at 0, got ${r.body.data.usage}`);
    });

    await test('adopting an unpublished part you did not propose → 403', async () => {
        const r = await json(`/v1/designbook/${partId}/adopt`, {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }),
        });
        assert(r.status === 403 && r.body.error?.code === 'NOT_PUBLISHED', `NOT_PUBLISHED 403, got ${r.status} ${r.body.error?.code}`);
    });

    await test('the proposer adopts their own proposal — the layout lands via the app-ui path', async () => {
        const r = await json(`/v1/designbook/${partId}/adopt`, {
            method: 'POST', headers: auth(op.token), body: JSON.stringify({ filename: opApp }),
        });
        assert(r.status === 200, `adopt ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const ui = await json(`/v1/apps/${op.name}/${opApp}/ui`);
        assert(ui.status === 200 && ui.body.data.layout?.blocks?.length === 3, 'the app now holds the adopted layout');
    });

    await test('a non-operator cannot publish — 403 with the rule in words', async () => {
        const r = await json(`/v1/designbook/${partId}/status`, {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ status: 'published' }),
        });
        assert(r.status === 403 && r.body.error?.code === 'NOT_ALLOWED', `NOT_ALLOWED 403, got ${r.status} ${r.body.error?.code}`);
    });

    await test('the operator publishes it', async () => {
        const r = await json(`/v1/designbook/${partId}/status`, {
            method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'published' }),
        });
        assert(r.status === 200 && r.body.data.status === 'published' && r.body.data.previous === 'proposed',
            `published, got ${r.status} ${JSON.stringify(r.body.data)}`);
    });

    await test('once published, ANOTHER owner adopts it — and the usage counter moves', async () => {
        const r = await json(`/v1/designbook/${partId}/adopt`, {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }),
        });
        assert(r.status === 200, `cross-owner adopt ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const ui = await json(`/v1/apps/${other.name}/${otherApp}/ui`);
        assert(ui.body.data.layout?.blocks?.length === 3, 'the other owner\'s app holds the layout');
        const g = await json(`/v1/designbook/${partId}`, { headers: auth(other.token) });
        assert(g.body.data.usage === 2, `usage counted both adopts, got ${g.body.data.usage}`);
    });

    await test('the preview renders the part as a page: sessionless, text/html, the kit and the body in it', async () => {
        const res = await fetch(`${BASE}/v1/designbook/${partId}/preview`);
        assert(res.status === 200, `preview is 200, got ${res.status}`);
        assert((res.headers.get('content-type') ?? '').includes('text/html'), 'preview answers text/html');
        // Framed from an app origin, 'self' is the subdomain: the pictures must follow the app policy.
        const csp = res.headers.get('content-security-policy') ?? '';
        assert(/img-src \* data: blob:/.test(csp), `preview img-src is the app policy, got: ${csp.match(/img-src [^;]*/)?.[0]}`);
        assert(/script-src 'self' 'nonce-/.test(csp), 'preview scripts keep the nonce rule');
        const page = await res.text();
        assert(page.includes('aimeat-atelier'), 'the page loads the kit');
        assert(page.includes('"component":"hero"'), 'the page carries the part\'s own blocks');
    });

    await test('a preview of nothing is a 404 with the Book\'s words', async () => {
        const r = await json('/v1/designbook/no-such-part-ever/preview');
        assert(r.status === 404, `unknown id is 404, got ${r.status}`);
    });

    await test('adopting into an app you do not own → the app-ui 404 in the Book\'s answer', async () => {
        const r = await json(`/v1/designbook/${partId}/adopt`, {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: opApp }),
        });
        assert(r.status === 404, `another owner's filename does not resolve under yours, got ${r.status}`);
    });

    await test('a non-proposer cannot retire someone else\'s part', async () => {
        const r = await json(`/v1/designbook/${partId}/status`, {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ status: 'retired' }),
        });
        assert(r.status === 403, `403, got ${r.status}`);
    });

    await test('discovery surfaces the part as type designbook', async () => {
        const r = await json(`/v1/discover?type=designbook&scope=public&limit=50`, { headers: auth(other.token) });
        assert(r.status === 200, `discover ${r.status}`);
        const hit = (r.body.data.entries ?? r.body.data.results ?? []).find((e: any) => e.id === partId);
        assert(!!hit, `the part appears in /v1/discover, got ${JSON.stringify(r.body.data).slice(0, 200)}`);
    });

    await test('a fresh node\'s Book is never an empty shelf: the six leiskat are seeded published', async () => {
        // Seeding runs non-blocking at boot; by now (owner registration + the suite above) it has
        // had seconds, but poll briefly rather than depend on the race.
        let seeded: any[] = [];
        for (let i = 0; i < 10; i++) {
            const r = await json('/v1/designbook?status=published&q=leiska', { headers: auth(other.token) });
            seeded = (r.body.data?.parts ?? []).filter((p: any) => p.id.startsWith('leiska-'));
            if (seeded.length >= 6) break;
            await new Promise(res => setTimeout(res, 500));
        }
        assert(seeded.length === 6, `six seeded leiskat, got ${seeded.length}`);
        assert(seeded.every((p: any) => p.status === 'published'), 'all seeded parts are published');
    });

    await test('a page that NAMES the parts it was built from is counted at publish, once per app, and its layout becomes the stored arrangement the first time only', async () => {
        const f = `dbnamed${Date.now()}.html`;
        const layout = { v: 1, blocks: [{ id: 'rows', component: 'list', props: { source: 'jobs.', title: 'Jobs' } }] };
        const page = (l: unknown) => APP(f)
            .replace('<meta name="aimeat-track"', '<meta name="aimeat-book-parts" content="leiska-dashboard no-such-part">\n<meta name="aimeat-track"')
            .replace('</head>', `<script type="application/json" id="aimeat-layout">${JSON.stringify(l)}</` + 'script></head>');
        const before = (await json('/v1/designbook/leiska-dashboard', { headers: auth(other.token) })).body.data.usage;

        const first = await json('/v1/apps', { method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(layout)), name: 'Named', description: 'Names its Design Book parts.' }) });
        assert(first.status === 201, `publish ${first.status}: ${JSON.stringify(first.body?.error)}`);
        const told = first.body.data.next_steps?.design_book_parts;
        assert(JSON.stringify(told?.counted) === '["leiska-dashboard"]' && JSON.stringify(told?.unknown) === '["no-such-part"]',
            `the publish says what it counted and what it does not hold: ${JSON.stringify(told)}`);
        assert(told.layout === 'stored', `the page's arrangement is stored on the first publish: ${told.layout}`);
        const after = (await json('/v1/designbook/leiska-dashboard', { headers: auth(other.token) })).body.data.usage;
        assert(after === before + 1, `the usage counter moved by one: ${before} → ${after}`);
        const ui = await json(`/v1/apps/${other.name}/${f}/ui?catalogue=none`);
        assert(ui.body.data.layout?.blocks?.[0]?.id === 'rows', 'and the app serves that arrangement');

        // The owner's AI rearranges it, then the builder republishes with its OLD layout in the page.
        const moved = { v: 1, blocks: [{ id: 'moved', component: 'list', props: { source: 'jobs.', title: 'Jobs, rearranged' } }] };
        const put = await json(`/v1/apps/${other.name}/${f}/ui`, { method: 'PUT', headers: auth(other.token), body: JSON.stringify({ layout: moved }) });
        assert(put.status === 200, `ui set ${put.status}: ${JSON.stringify(put.body?.error)}`);
        const again = await json('/v1/apps', { method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(layout)), name: 'Named', description: 'Names its Design Book parts.' }) });
        assert(again.status === 201 || again.status === 200, `republish ${again.status}: ${JSON.stringify(again.body?.error)}`);
        const told2 = again.body.data.next_steps?.design_book_parts;
        assert(told2.layout === 'kept-existing' && JSON.stringify(told2.already) === '["leiska-dashboard"]',
            `a republish neither writes over the owner's arrangement nor counts again: ${JSON.stringify(told2)}`);
        const kept = await json(`/v1/apps/${other.name}/${f}/ui?catalogue=none`);
        assert(kept.body.data.layout?.blocks?.[0]?.id === 'moved', 'the owner\'s arrangement stands');
        const final = (await json('/v1/designbook/leiska-dashboard', { headers: auth(other.token) })).body.data.usage;
        assert(final === after, `the counter did not move again: ${after} → ${final}`);

        // A layout with no part named is a use the Book never hears about: the publish says so.
        const u = `dbunnamed${Date.now()}.html`;
        const unnamed = await json('/v1/apps', { method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ filename: u, mime_type: 'text/html', name: 'Unnamed', description: 'Carries a layout and names no part.',
                content: b64(page(layout).replaceAll(f, u).replace(/<meta name="aimeat-book-parts"[^>]*>\n/, '')) }) });
        assert(unnamed.status === 201, `publish ${unnamed.status}: ${JSON.stringify(unnamed.body?.error)}`);
        const told4 = unnamed.body.data.next_steps?.design_book_parts;
        assert(told4.layout === 'stored' && told4.counted.length === 0 && told4.notes.some((n: string) => /names no Design Book part/.test(n)),
            `the answer asks for the name or for the fill back: ${JSON.stringify(told4)}`);

        // A layout the validator refuses never stops the publish, and says why.
        const g = `dbbadlayout${Date.now()}.html`;
        const bad = await json('/v1/apps', { method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ filename: g, mime_type: 'text/html', name: 'Bad layout', description: 'Carries a layout the validator refuses.',
                content: b64(page({ v: 1, blocks: [{ id: 'x', component: 'no-such-component', props: {} }] }).replaceAll(f, g)) }) });
        assert(bad.status === 201, `a refused layout must not refuse the publish: ${bad.status} ${JSON.stringify(bad.body?.error)}`);
        const told3 = bad.body.data.next_steps?.design_book_parts;
        assert(told3.layout === 'refused' && told3.notes.some((n: string) => /no-such-component/.test(n)), `and the answer says why: ${JSON.stringify(told3)}`);
    });

    await test('the builder\'s REASONS: written down at publish, counted as taken, kept only when the owner says so, gone when the app is', async () => {
        const f = `dbwhy${Date.now()}.html`;
        const notes = (why: string) => ({
            took: [{ part: 'leiska-dashboard', why }],
            passed: [{ part: 'leiska-work-queue', why: 'a queue has states; habits have none' }],
            made: [{ name: 'week-grid', what: 'seven tappable days per habit', why: 'the Book has no grid of days a person ticks' }],
        });
        const page = (why: string) => APP(f).replace('</head>', `<script type="application/json" id="aimeat-build-notes">${JSON.stringify(notes(why))}</` + 'script></head>');
        const publish = (why: string) => json('/v1/apps', { method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(why)), name: 'Why', description: 'Writes down its reasons.' }) });
        const part = async () => (await json('/v1/designbook/leiska-dashboard')).body.data.reasons;
        const mine = (r: any) => r.took.find((row: any) => row.app === `${other.name}/${f}`);
        const takenBefore = (await part()).taken;

        const first = await publish('numbers over one list is this app');
        assert(first.status === 201, `publish ${first.status}: ${JSON.stringify(first.body?.error)}`);
        const told = first.body.data.next_steps?.design_book_parts;
        assert(JSON.stringify(told?.reasons) === JSON.stringify({ took: 1, passed: 1, made: 1, shared: true }), `the publish says what it wrote down: ${JSON.stringify(told)}`);
        assert(told.counted.includes('leiska-dashboard'), 'a part the notes say was TAKEN is counted as named, with no meta');

        // WRITING DOWN and COUNTING happened; KEEPING did not. Public, like the part.
        let r = await part();
        assert(r.taken === takenBefore + 1 && mine(r)?.why === 'numbers over one list is this app' && mine(r)?.kept === false,
            `taken, with the builder's own sentence, and not kept: ${JSON.stringify(mine(r))}`);
        const keptBefore = r.kept;

        // A stranger cannot say an owner is satisfied, and neither can another owner for this app.
        const anon = await json('/v1/designbook/keep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: f }) });
        assert(anon.status === 401, `no session → 401, got ${anon.status}`);
        const wrong = await json('/v1/designbook/keep', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ filename: f }) });
        assert(wrong.status === 404, `another owner's word about this app is a 404 on their own shelf, got ${wrong.status}`);
        assert((await part()).kept === keptBefore, 'and nothing was marked');

        const keep = await json('/v1/designbook/keep', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: f }) });
        assert(keep.status === 200 && keep.body.data.kept === true && keep.body.data.made?.[0]?.name === 'week-grid',
            `the owner's word is recorded and the answer lists what was made by hand: ${keep.status} ${JSON.stringify(keep.body?.data ?? keep.body?.error)}`);
        r = await part();
        assert(r.kept === keptBefore + 1 && mine(r)?.kept === true, `kept moved by one: ${keptBefore} → ${r.kept}`);

        // The queue: what the Book should grow next, kept apps first, with the words.
        const q = await json('/v1/designbook?view=reasons');
        const grid = (q.body.data.made as any[]).find(m => m.name === 'week-grid');
        assert(grid?.kept >= 1 && /no grid of days/.test(grid.rows.at(-1).why), `the hand-made piece is in the queue with its reason: ${JSON.stringify(grid)}`);
        const left = (q.body.data.passed_over as any[]).find(p => p.part === 'leiska-work-queue');
        assert(left && /habits have none/.test(left.reasons.at(-1).why), 'and so is the part that was looked at and left');

        // A REBUILD replaces its own row and is not yet one the owner called good.
        const second = await publish('second try, after the first was thrown away');
        assert(second.status === 201 || second.status === 200, `republish ${second.status}`);
        r = await part();
        assert(r.taken === takenBefore + 1 && mine(r)?.version === 2 && mine(r)?.kept === false && r.kept === keptBefore,
            `one row per app, the newest, and not kept until the owner says so again: ${JSON.stringify(mine(r))}`);

        // An app that carries no notes cannot be kept, and is told how to carry them.
        const none = await json('/v1/designbook/keep', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }) });
        assert(none.status === 409 && none.body.error?.code === 'NO_NOTES' && /aimeat-build-notes/.test(none.body.error.message), `no notes → 409 with the how: ${none.status}`);

        // A deleted app leaves the Book's records.
        const del = await json(`/v1/apps/${f}`, { method: 'DELETE', headers: auth(other.token) });
        assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
        r = await part();
        assert(r.taken === takenBefore && !mine(r), `the deleted app's row is gone: ${JSON.stringify(r.took.map((x: any) => x.app))}`);
    });

    await test('a COMPONENT goes onto the shelf by itself on three things together: the bench, its builder judging it general, and the owner\'s word about the app it came from', async () => {
        const f = `dbcomp${Date.now()}.html`;
        const stamp = Date.now() % 100000;
        const body = (patch: Record<string, unknown> = {}) => ({
            prefix: 'wkgrid',
            html: '<div class="wkgrid" role="grid"><button class="wkgrid-cell" type="button" aria-pressed="false" data-day="mon"></button></div>',
            css: '.wkgrid { display: grid; gap: 8px; color: var(--ak-ink); }\n.wkgrid-cell { min-height: 40px; border: 1px solid var(--ak-line); background: var(--ak-surface); }',
            use: 'One .wkgrid-cell button per day with data-day. The app toggles aria-pressed on click and saves.',
            judgement: { reach: 'general', why: 'Any app where a person ticks days against rows uses it: habits, chores, attendance.' },
            from_app: f, ...patch,
        });
        const propose = (id: string, b: unknown) => json('/v1/designbook', { method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ part: { id, kind: 'component', title: 'A week you tick', summary: 'Rows against seven days, every cell a button.', body: b } }) });

        // The bench refuses script, in words.
        const script = await propose(`comp-bad-${stamp}`, body({ html: '<div class="wkgrid" onclick="x()"></div>' }));
        assert(script.status === 422 && /attribute "onclick"/.test(script.body.error?.message ?? ''), `an event handler is refused: ${script.status} ${JSON.stringify(script.body?.error)}`);
        // 1a0a15eb7b20: an "=" with no name before it hid a <script> the browser ran, with the page's
        // nonce, on this node's origin. And e82c9f26d729: an escaped url( the browser loads.
        const unnamed = await propose(`comp-bad-${stamp}`, body({ html: '<div class="wkgrid" ="><script>document.title=1</script>"></div>' }));
        assert(unnamed.status === 422 && /"=" stands where a browser expects/.test(unnamed.body.error?.message ?? ''), `an "=" with no name is refused: ${unnamed.status} ${JSON.stringify(unnamed.body?.error)}`);
        // A character reference is decoded as a browser decodes it before the value is used, so
        // `u&#114;l(` in fill is an address and is refused as one (1a0a15eb7b20).
        const referenced = await propose(`comp-bad-${stamp}`, body({ html: '<div class="wkgrid"><svg class="wkgrid-i" viewBox="0 0 8 8"><rect class="wkgrid-r" width="8" height="8" fill="u&#114;l(https://evil.example/p.svg#g)"></rect></svg></div>' }));
        assert(referenced.status === 422 && /may not contain an address/.test(referenced.body.error?.message ?? ''), `an address spelled with a character reference is refused: ${referenced.status} ${JSON.stringify(referenced.body?.error)}`);
        const escaped = await propose(`comp-bad-${stamp}`, body({ css: '.wkgrid { color: var(--ak-ink); background: u\\rl(https://evil.example/x.png); }' }));
        assert(escaped.status === 422 && /no url\(\)/.test(escaped.body.error?.message ?? ''), `an escaped url( is refused: ${escaped.status} ${JSON.stringify(escaped.body?.error)}`);
        // A selector is read to its end: `.wkgrid ~ p` starts at the component and styles the page after it.
        const beside = await propose(`comp-bad-${stamp}`, body({ css: '.wkgrid { color: var(--ak-ink); }\n.wkgrid ~ p { color: var(--ak-accent); }' }));
        assert(beside.status === 422 && /beside it/.test(beside.body.error?.message ?? ''), `a rule reaching beside the component is refused: ${beside.status} ${JSON.stringify(beside.body?.error)}`);
        // What an escape stands for, and what a string holds, is never structure (e82c9f26d729): a
        // browser reads the class `wkgrid;` and styles every p, and reads the "{" as text and styles body.
        for (const css of [
            '.wkgrid { color: var(--ak-ink); }\np, .wkgrid\\;.wkgrid { display: none; }',
            '.wkgrid { color: var(--ak-ink); }\n@keyframes wkgrid-a { from { content: "{"; } }\nbody { display: none; }',
        ]) {
            const hidden = await propose(`comp-bad-${stamp}`, body({ css }));
            assert(hidden.status === 422 && /starts at one of its own classes/.test(hidden.body.error?.message ?? ''), `a rule the page gets is refused: ${hidden.status} ${JSON.stringify(hidden.body?.error)}`);
        }
        // A page reads the stylesheet inside a <style> element, which "</style" ends, so no "</" passes.
        const closing = await propose(`comp-bad-${stamp}`, body({ css: '.wkgrid { color: var(--ak-ink); }\n.wkgrid-cell::after { content: "</style><p>"; }' }));
        assert(closing.status === 422 && /contains no "<\/"/.test(closing.body.error?.message ?? ''), `a "</" in the stylesheet is refused: ${closing.status} ${JSON.stringify(closing.body?.error)}`);

        // The app exists and wrote down what it made, and its owner has NOT said it turned out well.
        const page = APP(f).replace('</head>', `<script type="application/json" id="aimeat-build-notes">${JSON.stringify({ made: [{ name: 'week-grid', what: 'seven tappable days per row', why: 'the Book has no grid a person ticks' }] })}</` + 'script></head>');
        const pub = await json('/v1/apps', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page), name: 'Comp source', description: 'Made a week grid by hand.' }) });
        assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
        const early = await propose(`comp-week-${stamp}`, body());
        assert(early.status === 201 && early.body.data.status === 'proposed' && early.body.data.publishing?.earned === false && /has not said/.test(early.body.data.publishing.why),
            `a finished build earns nothing: ${JSON.stringify(early.body?.data ?? early.body?.error)}`);
        // A plain value may hold a character reference: the bench reads it decoded, as a browser does.
        const named = await propose(`comp-named-${stamp}`, body({ html: '<div class="wkgrid" role="grid" aria-label="Mon &ndash; Sun"><button class="wkgrid-cell" type="button" aria-pressed="false" data-day="mon"></button></div>' }));
        assert(named.status === 201, `a value holding a named reference passes: ${named.status} ${JSON.stringify(named.body?.error)}`);
        // A string is one token to the CSS parser, whatever it holds: what it says loads nothing.
        const quoted = await propose(`comp-quoted-${stamp}`, body({ css: '.wkgrid { color: var(--ak-ink); }\n.wkgrid-cell::after { content: "see url(x)"; }' }));
        assert(quoted.status === 201, `a string naming url( passes: ${quoted.status} ${JSON.stringify(quoted.body?.error)}`);

        // The owner says so; the same proposal, made again, is on the shelf with no operator in between.
        const keep = await json('/v1/designbook/keep', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: f }) });
        assert(keep.status === 200 && /kind "component"/.test(keep.body.data.next), `keep says how to offer what was made: ${keep.status} ${JSON.stringify(keep.body?.data?.next ?? keep.body?.error)}`);
        const earned = await propose(`comp-week-${stamp}`, body());
        assert(earned.status === 200 && earned.body.data.status === 'published' && earned.body.data.publishing?.earned === true,
            `bench + general + the owner's word publishes it: ${JSON.stringify(earned.body?.data ?? earned.body?.error)}`);
        const anon = await json(`/v1/designbook/comp-week-${stamp}`);
        assert(anon.status === 200 && anon.body.data.part.status === 'published', `and a reader with no session finds it: ${anon.status}`);
        const map = await json('/v1/designbook?view=map');
        assert(map.body.data.map.includes('### COMPONENTS') && map.body.data.map.includes(`\`comp-week-${stamp}\``), 'the map every builder reads lists it under COMPONENTS');

        // Judged special, from the same kept app: listed, not published.
        const special = await propose(`comp-flute-${stamp}`, body({ prefix: 'flute', html: '<div class="flute"></div>', css: '.flute { color: var(--ak-ink); }',
            judgement: { reach: 'special', why: 'It draws a flute fingering chart, which only a flute practice app needs.' } }));
        assert(special.status === 201 && special.body.data.status === 'proposed' && /judged it special/.test(special.body.data.publishing.why),
            `a special one stays proposed: ${JSON.stringify(special.body?.data ?? special.body?.error)}`);

        // Taking it answers the two texts and writes nothing, before the taker's app exists.
        const take = await json(`/v1/designbook/comp-week-${stamp}/adopt`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ filename: 'not-built-yet.html' }) });
        assert(take.status === 200 && take.body.data.snippet?.prefix === 'wkgrid' && /wkgrid-cell/.test(take.body.data.snippet.html) && /var\(--ak-ink\)/.test(take.body.data.snippet.css),
            `taking a component answers its snippet: ${take.status} ${JSON.stringify(take.body?.data ?? take.body?.error)}`);

        // The preview is a page with no script in it.
        const prev = await fetch(`${BASE}/v1/designbook/comp-week-${stamp}/preview`);
        const html = await prev.text();
        assert(prev.status === 200 && html.includes('class="wkgrid"') && !/<script/i.test(html.replace(/<script[^>]*nonce[^>]*><\/script>/gi, '')), `the preview renders it, scriptless: ${prev.status}`);
        // And it is handed no nonce: the nonce is what lets an inline script run on this origin, and
        // a page built from a stranger's markup is the one page where nothing may be handed it.
        assert(!/nonce=/.test(html) && /script-src 'self' 'nonce-/.test(prev.headers.get('content-security-policy') ?? ''),
            `a component's preview carries no nonce, under the same script rule: ${html.match(/<[^>]*nonce=[^>]*>/)?.[0]}`);
        // It wears the page it lands in, so the gallery asks for the ground its reader is on.
        assert(/<html[^>]*data-theme="light"/.test(html), 'with no theme asked for, it is the light page');
        const dark = await (await fetch(`${BASE}/v1/designbook/comp-week-${stamp}/preview?theme=dark`)).text();
        assert(/<html[^>]*data-theme="dark"/.test(dark) && dark.includes('class="wkgrid"'), 'asked for dark, the same component on the dark ground');
        const odd = await (await fetch(`${BASE}/v1/designbook/comp-week-${stamp}/preview?theme=%22%3E%3Cscript%3E`)).text();
        assert(/<html[^>]*data-theme="light"/.test(odd) && !odd.includes('"><script>'), 'any other value is the light page, and none of it reaches the markup');
    });

    // A component body the bench passes, and one thing changed in it at a time.
    const componentBody = (patch: Record<string, unknown> = {}) => ({
        prefix: 'wkgrid',
        html: '<div class="wkgrid" role="grid"><button class="wkgrid-cell" type="button" aria-pressed="false" data-day="mon"></button></div>',
        css: '.wkgrid { display: grid; gap: 8px; color: var(--ak-ink); }\n.wkgrid-cell { min-height: 40px; border: 1px solid var(--ak-line); background: var(--ak-surface); }',
        use: 'One .wkgrid-cell button per day with data-day. The app toggles aria-pressed on click and saves.',
        judgement: { reach: 'general', why: 'Any app where a person ticks days against rows uses it: habits, chores, attendance.' },
        ...patch,
    });
    const proposeComponent = (id: string, b: unknown) => json('/v1/designbook', { method: 'POST', headers: auth(other.token),
        body: JSON.stringify({ part: { id, kind: 'component', title: 'A week you tick', summary: 'Rows against seven days, every cell a button.', body: b } }) });
    const refusedWith = (r: { status: number; body: any }, pattern: RegExp) => r.status === 422 && pattern.test(r.body.error?.message ?? '');
    const said = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`;

    await test('a rule nested behind "&" passes the bench; one nested without it is refused with the forms that pass, and "&" at the top of the stylesheet is the page', async () => {
        const stamp = Date.now() % 100000;
        const nested = await proposeComponent(`comp-nest-${stamp}`, componentBody({ css: '.wkgrid { display: grid; color: var(--ak-ink); & .wkgrid-cell { min-height: 40px; } &:hover { color: var(--ak-accent); } }' }));
        assert(nested.status === 201, `a rule nested behind "&" passes: ${said(nested)}`);
        const relaxed = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: '.wkgrid { color: var(--ak-ink); .wkgrid-cell { min-height: 40px; } }' }));
        assert(refusedWith(relaxed, /"& \.wkgrid-cell \{ … \}", "&:hover \{ … \}"/), `a rule nested without "&" is refused with the forms that pass: ${said(relaxed)}`);
        const top = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: '.wkgrid { color: var(--ak-ink); }\n.wkgrid & { color: var(--ak-accent); }' }));
        assert(refusedWith(top, /names the page itself/), `"&" at the top of the stylesheet is the page: ${said(top)}`);
        const beside = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: '.wkgrid { color: var(--ak-ink); & ~ p { color: var(--ak-accent); } }' }));
        assert(refusedWith(beside, /beside it/), `a nested rule reaching beside the component is refused: ${said(beside)}`);
    });

    await test('a pseudo whose argument is words and numbers passes the bench, and one that names the page is refused', async () => {
        const stamp = Date.now() % 100000;
        const stated = await proposeComponent(`comp-state-${stamp}`, componentBody({ css: '.wkgrid { color: var(--ak-ink); }\n.wkgrid-cell:state(on)::part(label) { color: var(--ak-accent); }' }));
        assert(stated.status === 201, `:state(on) and ::part(label) pass: ${said(stated)}`);
        const hosted = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: '.wkgrid { color: var(--ak-ink); }\n.wkgrid-cell:host(.page) { color: var(--ak-accent); }' }));
        assert(refusedWith(hosted, /names the page itself/), `:host() names the page: ${said(hosted)}`);
    });

    await test('a stylesheet carrying @scope is refused, with how to write the rule on the component\'s own classes', async () => {
        const scoped = await proposeComponent(`comp-bad-${Date.now() % 100000}`, componentBody({ css: '.wkgrid { color: var(--ak-ink); @scope (body) { & p { color: var(--ak-accent); } } }' }));
        assert(refusedWith(scoped, /contains no @scope, and a component does not need it.*"& \.wkgrid-cell \{ … \}" inside "\.wkgrid \{ … \}"/),
            `@scope is refused, with the form that passes: ${said(scoped)}`);
    });

    await test('@layer, @page and @view-transition are refused at propose, each by name: each acts on the whole page', async () => {
        const stamp = Date.now() % 100000;
        const wrong: string[] = [];
        for (const [name, rule] of [['layer', '@layer wkgrid-base { .wkgrid-cell { min-height: 40px; } }'], ['page', '@page { margin: 0; }'], ['view-transition', '@view-transition { navigation: auto; }']]) {
            const r = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: `.wkgrid { color: var(--ak-ink); }\n${rule}` }));
            if (!refusedWith(r, new RegExp(`contains no @${name}: `))) wrong.push(`@${name}: ${said(r)}`);
        }
        assert(wrong.length === 0, `each is refused by name: ${wrong.join('; ')}`);
    });

    await test('@keyframes, @property and @counter-style pass under a name that starts with the prefix, and are refused under another with the prefixed form', async () => {
        const stamp = Date.now() % 100000;
        const own = await proposeComponent(`comp-names-${stamp}`, componentBody({
            css: '.wkgrid { color: var(--ak-ink); animation: wkgrid-in 1s; }\n@keyframes wkgrid-in { from { opacity: 0; } }\n'
                + '@property --wkgrid-x { syntax: "<length>"; inherits: false; initial-value: 0px; }\n@counter-style wkgrid-count { system: cyclic; symbols: "*"; }',
        }));
        assert(own.status === 201, `names of its own pass: ${said(own)}`);
        const wrong: string[] = [];
        for (const [rule, form] of [
            ['@keyframes fade { from { opacity: 0; } }', '"@keyframes wkgrid-fade"'],
            ['@property --ak-ink { syntax: "*"; inherits: false; }', '"@property --wkgrid-ak-ink"'],
            ['@counter-style decimal { system: numeric; symbols: "0" "1"; }', '"@counter-style wkgrid-decimal"'],
        ]) {
            const r = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: `.wkgrid { color: var(--ak-ink); }\n${rule}` }));
            if (!(r.status === 422 && String(r.body.error?.message ?? '').includes(form))) wrong.push(`${rule.split(' {')[0]}: ${said(r)}`);
        }
        assert(wrong.length === 0, `each is refused with the prefixed form: ${wrong.join('; ')}`);
    });

    await test('the at-rules a stylesheet may carry are a list: a font palette, a position fallback, a custom function and font feature values pass under the prefix and are refused under another name, and an at-rule off the list is refused with the list', async () => {
        const stamp = Date.now() % 100000;
        const own = await proposeComponent(`comp-rules-${stamp}`, componentBody({
            css: '.wkgrid { color: var(--ak-ink); }\n@container (min-width: 1px) { .wkgrid-cell { min-height: 40px; } }\n@starting-style { .wkgrid-cell { opacity: 0; } }\n'
                + '@font-palette-values --wkgrid-pal { font-family: Inter; }\n@position-try --wkgrid-top { top: 0; }\n@function --wkgrid-gap() { result: 4px; }\n'
                + '@font-feature-values wkgrid-font { @styleset { nice: 1; } }',
        }));
        assert(own.status === 201, `the conditions and names of its own pass: ${said(own)}`);
        const wrong: string[] = [];
        for (const [rule, expected] of [
            ['@font-palette-values --ak-pal { font-family: Inter; }', '"@font-palette-values --wkgrid-ak-pal"'],
            ['@position-try --ak-top { top: 0; }', '"@position-try --wkgrid-ak-top"'],
            ['@function --ak-gap() { result: 4px; }', '"@function --wkgrid-ak-gap()"'],
            ['@font-feature-values Inter { @styleset { nice: 1; } }', '"@font-feature-values wkgrid-inter"'],
            ['@document url-prefix() { .wkgrid-cell { min-height: 40px; } }', 'contains no @document: it uses only @media, @supports, @container and @starting-style'],
        ]) {
            const r = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: `.wkgrid { color: var(--ak-ink); }\n${rule}` }));
            if (!(r.status === 422 && String(r.body.error?.message ?? '').includes(expected))) wrong.push(`${rule.split(' {')[0]}: ${said(r)}`);
        }
        assert(wrong.length === 0, `each is refused in its own words: ${wrong.join('; ')}`);
    });

    await test('markup that leaves an element open where it ends is refused, with the element named', async () => {
        const open = await proposeComponent(`comp-bad-${Date.now() % 100000}`, componentBody({ html: '<div class="wkgrid" role="grid"><button class="wkgrid-cell" type="button"></button>' }));
        assert(refusedWith(open, /<div> is still open where the markup ends.*Close every element inside the markup/), `an element left open is refused: ${said(open)}`);
    });

    await test('a repeated attribute and a "/" on a <div> are refused, each in words of its own', async () => {
        const stamp = Date.now() % 100000;
        const twice = await proposeComponent(`comp-bad-${stamp}`, componentBody({ html: '<div class="wkgrid" class="wkgrid-x"></div>' }));
        assert(refusedWith(twice, /the attribute "class" is written twice/), `a repeated attribute says so: ${said(twice)}`);
        const slash = await proposeComponent(`comp-bad-${stamp}`, componentBody({ html: '<div class="wkgrid"/>' }));
        assert(refusedWith(slash, /ignores the "\/" at the end of <div …\/>, so the <div> stays open/), `a "/" on a <div> says what a browser does with it: ${said(slash)}`);
    });

    await test('a stylesheet that leaves a block, a comment, a string or a rule open where it ends is refused, with what is open', async () => {
        const stamp = Date.now() % 100000;
        const wrong: string[] = [];
        for (const [tail, expected] of [
            ['\n.wkgrid-cell { color: var(--ak-ink);', 'The block of ".wkgrid-cell" is still open where the stylesheet ends, so it would take in whatever a page writes after the component.'],
            ['\n@media print {', 'The block of "@media print" is still open where the stylesheet ends'],
            ['\n/* rest of page', 'The comment "/* rest of page" is still open where the stylesheet ends'],
            ['\n.wkgrid-cell::after { content: "abc', 'The string "abc is still open where the stylesheet ends'],
            ['\n@media print', 'The rule "@media print" is still open where the stylesheet ends: it has no block yet'],
        ]) {
            const r = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: componentBody().css + tail }));
            if (!(r.status === 422 && String(r.body.error?.message ?? '').includes(expected))) wrong.push(`${JSON.stringify(tail)}: ${said(r)}`);
        }
        assert(wrong.length === 0, `each is refused with what is open: ${wrong.join('; ')}`);
    });

    await test('a declaration that names a counter, an anchor, a view transition or a timeline passes under the prefix, and is refused under a name the page shares', async () => {
        const stamp = Date.now() % 100000;
        const own = await proposeComponent(`comp-counted-${stamp}`, componentBody({
            css: `${componentBody().css}\n.wkgrid-cell { counter-increment: wkgrid-step; anchor-name: --wkgrid-cell; view-transition-name: none; }\n`
                + '.wkgrid-cell::after { content: counter(wkgrid-step) " of " counter(sec); }',
        }));
        assert(own.status === 201, `names of its own pass, and a page counter it only reads: ${said(own)}`);
        const wrong: string[] = [];
        for (const [decl, expected] of [
            ['counter-increment: sec 100000', 'names the counter "sec", a name the whole page shares'],
            ['anchor-name: --menu', '"anchor-name: --wkgrid-menu"'],
            ['view-transition-name: hero', '"view-transition-name: wkgrid-hero"'],
            ['counter-increment: var(--wkgrid-n)', 'writes its counter name as var()'],
            ['all: inherit', 'sets every property at once'],
        ]) {
            const r = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: `${componentBody().css}\n.wkgrid-cell { ${decl}; }` }));
            if (!(r.status === 422 && String(r.body.error?.message ?? '').includes(expected))) wrong.push(`${decl}: ${said(r)}`);
        }
        assert(wrong.length === 0, `each is refused in its own words: ${wrong.join('; ')}`);
    });

    await test('a name is read in ASCII lower case, as a browser matches it: spelled with a Kelvin sign, it is neither @keyframes nor the component\'s own', async () => {
        const stamp = Date.now() % 100000;
        const kelvin = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: `${componentBody().css}\n@\\212a eyframes wkgrid-in { from { opacity: 0; } }` }));
        assert(refusedWith(kelvin, /contains no @Keyframes: it uses only @media/), `an at-rule spelled with a Kelvin sign is off the list: ${said(kelvin)}`);
        const counter = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: `${componentBody().css}\n.wkgrid-cell { counter-increment: w\\212a grid-step; }` }));
        assert(refusedWith(counter, /names the counter "wKgrid-step"/), `a counter spelled with a Kelvin sign is not the component's own: ${said(counter)}`);
    });

    await test('a @function with a typed parameter is refused with the reason, one with plain parameters passes, and a refused at-rule names the blocks of @font-feature-values', async () => {
        const stamp = Date.now() % 100000;
        const typed = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: `${componentBody().css}\n@function --wkgrid-gap(--x <length>) { result: var(--x); }` }));
        assert(refusedWith(typed, /gives a parameter a type or a default, or names the type it returns\. The CSS parser the bench reads with cannot read those/),
            `a typed @function is refused with the reason: ${said(typed)}`);
        const plain = await proposeComponent(`comp-fn-${stamp}`, componentBody({ css: `${componentBody().css}\n@function --wkgrid-gap(--x, --y) { result: var(--x); }` }));
        assert(plain.status === 201, `a @function with plain parameters passes: ${said(plain)}`);
        const unlisted = await proposeComponent(`comp-bad-${stamp}`, componentBody({ css: `${componentBody().css}\n@document url-prefix() { .wkgrid-cell { min-height: 40px; } }` }));
        assert(refusedWith(unlisted, /and inside @font-feature-values its own blocks, such as @styleset and @swash\./), `the list names the blocks of @font-feature-values: ${said(unlisted)}`);
    });

    await test('a list item stays inside a list of the component: an <li> outside one, display: list-item, a display through var() and a counter-increment that can reach a <summary> are refused, each saying why', async () => {
        const stamp = Date.now() % 100000;
        const wrong: string[] = [];
        const listed = await proposeComponent(`comp-list-${stamp}`, componentBody({
            html: '<div class="wkgrid"><ol class="wkgrid-list"><li class="wkgrid-item">a</li></ol><details class="wkgrid-more"><summary class="wkgrid-s">More</summary></details></div>',
            css: `${componentBody().css}\n.wkgrid-s { counter-increment: wkgrid-step list-item 0; }`,
        }));
        if (listed.status !== 201) wrong.push(`a list of the component, and a <summary> whose counter-increment writes list-item 0, pass: ${said(listed)}`);
        const disclosure = '<details class="wkgrid"><summary class="wkgrid-s">More</summary></details>';
        for (const [patch, expected] of [
            [{ html: '<div class="wkgrid"><li class="wkgrid-item">a</li></div>' }, 'An <li> stands inside <div>, outside a list of the component: a browser numbers it as an item of the page\'s own list'],
            [{ css: `${componentBody().css}\n.wkgrid-cell { display: list-item; }` }, 'makes an element a list item'],
            [{ css: `${componentBody().css}\n.wkgrid-cell { display: var(--wkgrid-d); }` }, 'writes display through var()'],
            [{ html: disclosure, css: `${componentBody().css}\n.wkgrid-s { counter-increment: wkgrid-step; }` }, 'The markup contains a <summary>, which a browser makes a list item that counts 0'],
        ] as Array<[Record<string, unknown>, string]>) {
            const r = await proposeComponent(`comp-bad-${stamp}`, componentBody(patch));
            if (!(r.status === 422 && String(r.body.error?.message ?? '').includes(expected))) wrong.push(`${JSON.stringify(patch).slice(0, 90)}: ${said(r)}`);
        }
        assert(wrong.length === 0, `the lists of the component pass, and each of the others is refused, saying why: ${wrong.join('; ')}`);
    });

    await test('beside a list of the markup every counter-reset names list-item and "all" is revert or revert-layer, and without a list list-item in a counter-reset is refused', async () => {
        const stamp = Date.now() % 100000;
        const wrong: string[] = [];
        const list = '<ol class="wkgrid"><li class="wkgrid-item">a</li></ol>';
        const kept = await proposeComponent(`comp-reset-${stamp}`, componentBody({ html: list, css: `${componentBody().css}\n.wkgrid { counter-reset: wkgrid-step list-item; }` }));
        if (kept.status !== 201) wrong.push(`a counter-reset that names list-item passes beside a list: ${said(kept)}`);
        for (const [patch, expected] of [
            [{ html: list, css: `${componentBody().css}\n.wkgrid { counter-reset: wkgrid-step; }` }, 'every counter-reset also names list-item: "counter-reset: wkgrid-step list-item"'],
            [{ html: list, css: `${componentBody().css}\n.wkgrid-item { all: unset; }` }, '"all" takes only revert or revert-layer, which keep that reset'],
            [{ css: `${componentBody().css}\n.wkgrid { counter-reset: list-item; }` }, 'names the counter "list-item", a name the whole page shares'],
        ] as Array<[Record<string, unknown>, string]>) {
            const r = await proposeComponent(`comp-bad-${stamp}`, componentBody(patch));
            if (!(r.status === 422 && String(r.body.error?.message ?? '').includes(expected))) wrong.push(`${JSON.stringify(patch).slice(0, 90)}: ${said(r)}`);
        }
        assert(wrong.length === 0, `a counter-reset naming list-item passes beside a list, and each of the others is refused, saying why: ${wrong.join('; ')}`);
    });

    // A component the second owner proposed, stored when it passed an older bench: `.wkgrid ~ p`
    // reaches the page beside the component. Nothing reachable over HTTP stores a part the bench
    // refuses, so this writes one into the node's own database, the way e2e-app-visitors backdates a
    // visit, as a published part under the Book's own system identity.
    const stale = componentBody({ css: '.wkgrid { color: var(--ak-ink); }\n.wkgrid ~ p { color: var(--ak-accent); }' });
    async function plantStaleComponent(id: string): Promise<void> {
        const sqlitePath = pinnedSqlitePath();
        const dbUrl = serverDbUrl();
        // An in-memory backend lives inside the server process, and a second handle would open a
        // different, empty database: a failure here, since a test that passes by not running proves nothing.
        const canOpenBackend = (PROVIDER === 'sqlite' && !!sqlitePath) || (PROVIDER === 'postgres-kysely' && !!dbUrl);
        assert(canOpenBackend === true, `backend "${PROVIDER}" is not reachable from this process`);
        const storage = await createStorage({ provider: PROVIDER, sqlitePath, dbUrl });
        const now = new Date().toISOString();
        await storage.setMemory({
            key: `atelier.book.part.${id}`, ownerGaii: `system@${NODE_ID}`,
            value: JSON.stringify({
                spec: 'aimeat.designbook.part/v1', id, kind: 'component', title: 'A week you tick', summary: 'Rows against seven days, every cell a button.',
                body: stale, tags: [], status: 'published', proposed_by: `${other.name}@${NODE_ID}`, proposed_by_owner: `${other.name}@${NODE_ID}`,
                bench: { checks: ['markup-allowlist', 'styles-scoped'], passed_at: now }, created_at: now, updated_at: now, published_at: now,
            }),
            visibility: 'public', tags: ['designbook', 'kind:component', 'status:published'], ttlHours: null, version: 1, createdAt: now, updatedAt: now, trackable: true,
        });
    }

    await test('a stored component that no longer passes: get says why and shows its markup only to its proposer, search, the map and discover leave it out, the preview and the adopt say why, and its proposer is told once', async () => {
        const stamp = Date.now() % 100000;
        const id = `comp-stale-${stamp}`;
        await plantStaleComponent(id);
        const why = /"\.wkgrid ~ p" reaches from the component to an element beside it/;

        // get: the bench's result for everyone, the markup and the stylesheet for the proposer alone.
        for (const [who, token] of [['no session', ''], ['another owner', op.token]] as const) {
            const r = await json(`/v1/designbook/${id}`, token ? { headers: auth(token) } : {});
            assert(r.status === 200 && r.body.data.bench?.passes === false && why.test(r.body.data.bench.why ?? ''),
                `${who}: get answers why it no longer passes: ${r.status} ${JSON.stringify(r.body?.data?.bench ?? r.body?.error)}`);
            assert(r.body.data.part.body.html === undefined && r.body.data.part.body.css === undefined && r.body.data.part.body.use === stale.use,
                `${who}: its markup and stylesheet are withheld: ${JSON.stringify(Object.keys(r.body.data.part.body))}`);
        }
        const mine = await json(`/v1/designbook/${id}`, { headers: auth(other.token) });
        assert(mine.body.data.bench?.passes === false && mine.body.data.part.body.css === stale.css && mine.body.data.part.body.html === stale.html,
            `its proposer gets them back to fix: ${JSON.stringify(Object.keys(mine.body.data.part.body))}`);
        // The node MCP answers the same: an agent of the proposer gets them, another owner's agent does not.
        const proposerAgent = await connectAgent(other, `dbread${stamp}`, ['memory:read']);
        const otherAgent = await connectAgent(op, `dbread${stamp}`, ['memory:read']);
        const viaMine = await mcpCall(proposerAgent, 'aimeat_designbook_get', { id });
        const viaOther = await mcpCall(otherAgent, 'aimeat_designbook_get', { id });
        const readMine = viaMine.isError ? null : JSON.parse(viaMine.text);
        const readOther = viaOther.isError ? null : JSON.parse(viaOther.text);
        assert(readMine?.bench?.passes === false && readMine.part.body.css === stale.css, `the proposer's agent reads it whole over MCP: ${viaMine.text.slice(0, 300)}`);
        assert(readOther?.bench?.passes === false && why.test(readOther.bench.why ?? '') && readOther.part.body.css === undefined && readOther.part.body.html === undefined,
            `another owner's agent is told why and not handed it: ${viaOther.text.slice(0, 300)}`);

        // Search, the map every builder reads, and discover leave it out.
        const listed = await json(`/v1/designbook?q=${id}`, { headers: auth(other.token) });
        assert(listed.status === 200 && !listed.body.data.parts.some((p: any) => p.id === id), `search leaves it out: ${JSON.stringify(listed.body.data?.parts?.map((p: any) => p.id))}`);
        const components = await json('/v1/designbook?kind=component&limit=200');
        assert(!components.body.data.parts.some((p: any) => p.id === id), 'the component shelf leaves it out');
        const map = await json('/v1/designbook?view=map');
        assert(!map.body.data.map.includes(id), 'the map leaves it out');
        const found = await json(`/v1/discover?scope=public&type=designbook&q=${id}&per_page=100`);
        assert(found.status === 200 && !found.body.data.entries.some((e: any) => e.id === id), `discover leaves it out: ${found.status} ${JSON.stringify(found.body?.data?.entries?.map((e: any) => e.id))}`);

        // The preview and the adopt say why, and hand out none of it.
        const page = await (await fetch(`${BASE}/v1/designbook/${id}/preview`)).text();
        assert(/no longer passes/.test(page) && page.includes('&quot;.wkgrid ~ p&quot; reaches from the component to an element beside it') && !page.includes('var(--ak-accent)'),
            `the preview says why and shows none of it: ${page.slice(page.indexOf('no longer'), page.indexOf('no longer') + 300)}`);
        const take = await json(`/v1/designbook/${id}/adopt`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ filename: 'not-built-yet.html' }) });
        assert(take.status === 422 && take.body.error?.code === 'BODY_INVALID' && why.test(take.body.error.message), `the adopt says why: ${take.status} ${JSON.stringify(take.body?.error)}`);

        // Its proposer is told once, by the nightly Design Book job, and not again.
        const bell = async () => ((await json('/v1/notifications?limit=200', { headers: auth(other.token) })).body.data.notifications as any[])
            .filter(n => n.type === 'app_designbook_component_failing' && String(n.title).includes(id));
        await fireJob(op.token, 'core:designbook-aging');
        const told = await bell();
        assert(told.length === 1 && why.test(told[0].body) && told[0].link === `/v1/designbook/${id}/preview`, `its proposer is told why: ${JSON.stringify(told)}`);
        await fireJob(op.token, 'core:designbook-aging');
        assert((await bell()).length === 1, 'and told once');
        const operatorBell = await json('/v1/notifications?limit=200', { headers: auth(op.token) });
        assert(!(operatorBell.body.data.notifications as any[]).some(n => String(n.title).includes(id)), 'nobody else is told');

        // Clean up: the proposer deletes it, and with it what the node remembered about telling them.
        const del = await json(`/v1/designbook/${id}`, { method: 'DELETE', headers: auth(other.token) });
        assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    });

    await test('the generic memory doors do not serve a Design Book part: the public read, its tool, the copy and the public search name the Book\'s own door', async () => {
        const stamp = Date.now() % 100000;
        const id = `comp-door-${stamp}`;
        const key = `atelier.book.part.${id}`;
        const system = `system@${NODE_ID}`;
        await plantStaleComponent(id);
        const namesTheDoor = (text: string) => /Design Book part/.test(text) && text.includes(`GET /v1/designbook/${id}`);
        const publicRead = `/v1/memory/${encodeURIComponent(system)}/${encodeURIComponent(key)}`;

        // The public read, with no session, soft as the SDK reads, and signed in: a refusal, and none of the part.
        for (const [who, path, headers] of [
            ['no session', publicRead, {}], ['no session, soft', `${publicRead}?soft=1`, {}], ['another owner', publicRead, auth(op.token)],
        ] as const) {
            const r = await json(path, { headers });
            assert(r.status === 403 && r.body.error?.code === 'DESIGN_BOOK_PART' && namesTheDoor(r.body.error.message) && !JSON.stringify(r.body).includes('wkgrid ~ p'),
                `${who}: the public read refuses the part and names the Book's door: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
        }
        // Its tool on the node MCP.
        const reader = await connectAgent(other, `dbdoor${stamp}`, ['memory:read', 'memory:write']);
        const viaTool = await mcpCall(reader, 'aimeat_memory_read_public', { gaii: system, key });
        assert(viaTool.isError && viaTool.text.startsWith('DESIGN_BOOK_PART: ') && namesTheDoor(viaTool.text) && !viaTool.text.includes('wkgrid ~ p'),
            `the tool refuses the part and names the Book's door: ${viaTool.text.slice(0, 300)}`);
        // The copy into the caller's own memory, which would hand the value over as the caller's own.
        const copy = await json('/v1/memory/copy', { method: 'POST', headers: auth(reader), body: JSON.stringify({ source_gaii: system, key }) });
        assert(copy.status === 403 && copy.body.error?.code === 'DESIGN_BOOK_PART' && namesTheDoor(copy.body.error.message),
            `the copy is refused: ${copy.status} ${JSON.stringify(copy.body?.error)}`);
        const copied = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(reader) });
        assert(copied.status === 404, `and nothing landed in the caller's memory: ${copied.status}`);
        // The public search across the node.
        const search = await json('/v1/librarian/search?q=wkgrid&scope=public&limit=100', { headers: auth(op.token) });
        assert(search.status === 200 && !(search.body.data.hits as any[]).some(h => h.key === key),
            `the public search leaves it out: ${search.status} ${JSON.stringify((search.body.data?.hits ?? []).map((h: any) => h.key))}`);
        // The Book's own door answers for it.
        const book = await json(`/v1/designbook/${id}`);
        assert(book.status === 200 && book.body.data.part.id === id && book.body.data.bench?.passes === false, `the Book's own door reads it: ${book.status}`);

        const del = await json(`/v1/designbook/${id}`, { method: 'DELETE', headers: auth(other.token) });
        assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    });

    await test('a GENRE grows out of an app: a look of its own, judged general, kept by its owner AND opened for forking by its owner; it stops being offered when the app closes', async () => {
        const stamp = Date.now() % 100000;
        const f = `dbgenre${stamp}.html`;
        const id = `genre-ledgerline-${stamp}`;
        const notes = `<script type="application/json" id="aimeat-build-notes">${JSON.stringify({ made: [{ name: 'ledger-page', what: 'a ruled ledger page', why: 'no genre is a ruled ledger' }] })}</` + 'script>';
        const page = (register: string) => APP(f).replace('content="genre-nightfloor"', `content="${register}"`).replace('</head>', `<meta name="aimeat-light" content="follows">${notes}</head>`).replace('<body>', '<body><main class="ledgerline-page">LEDGERLINE-MARK</main>');
        const publish = (register: string) => json('/v1/apps', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(register)), name: 'Ledgerline', description: 'A ruled ledger.' }) });
        const body = (patch: Record<string, unknown> = {}) => ({ app: { owner: other.name, filename: f }, judgement: { reach: 'general', why: 'Any app that keeps rows of entries against dates can start from a ruled ledger page.' }, ...patch });
        const propose = (pid: string, b: unknown, token = other.token) => json('/v1/designbook', { method: 'POST', headers: auth(token),
            body: JSON.stringify({ part: { id: pid, kind: 'genre', title: 'Ledgerline', summary: 'A ruled ledger page: rows of entries against dates, in ink on paper.', body: b } }) });
        const why = (r: any) => String(r.body?.data?.publishing?.why ?? JSON.stringify(r.body?.error));

        // No app yet, somebody else's app, a shipped genre's name, an id that is not a genre's.
        assert((await propose(id, body())).status === 404, 'an app that does not exist is refused');
        assert((await publish('genre-nightfloor')).status === 201, 'publish v1');
        const theirs = await propose(id, body(), op.token);
        assert(theirs.status === 403 && theirs.body.error?.code === 'NOT_YOUR_APP', `another owner's app cannot be offered: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
        assert((await propose('genre-nightfloor', body())).status === 409, 'a shipped genre\'s id is taken');
        assert((await propose(`ledgerline-${stamp}`, body())).status === 422, 'a genre\'s id starts with genre-');
        const noJudge = await propose(id, { app: { owner: other.name, filename: f } });
        assert(noJudge.status === 422 && /judgement is YOURS/.test(noJudge.body.error?.message ?? ''), `the builder owes a judgement: ${noJudge.status}`);

        // Each missing thing is named, in the order an owner can act on it.
        const notKept = await propose(id, body());
        assert(notKept.status === 201 && notKept.body.data.status === 'proposed' && /has not said/.test(why(notKept)), `a finished build earns nothing: ${why(notKept)}`);
        const keep1 = await json('/v1/designbook/keep', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: f }) });
        assert(keep1.status === 200 && !/GENRE the next builder forks/.test(keep1.body.data.next), 'a fork of a shipped genre is not told it can be a genre');
        const closed = await propose(id, body());
        assert(closed.body.data.status === 'proposed' && /not open for forking/.test(why(closed)) && /do not decide it for them/.test(why(closed)), `the owner's consent is the owner's: ${why(closed)}`);
        // A gallery reads why the preview shows nothing from the list row and the part read, by code,
        // instead of framing the preview route's 404 JSON.
        const gapOf = async (token: string) => {
            const list = await json('/v1/designbook?kind=genre&limit=200', { headers: auth(token) });
            const detail = await json(`/v1/designbook/${id}`, { headers: auth(token) });
            return { row: ((list.body.data?.parts ?? []) as any[]).find(p => p.id === id)?.preview_unavailable, detail: detail.body.data?.preview_unavailable };
        };
        const closedGap = await gapOf(other.token);
        assert(closedGap.row?.code === 'not-forkable' && /not open for forking/.test(closedGap.row?.why ?? '') && closedGap.detail?.code === 'not-forkable',
            `the list row and the part read say why the preview is empty: ${JSON.stringify(closedGap)}`);
        const open = await json(`/v1/apps/${f}`, { method: 'PATCH', headers: auth(other.token), body: JSON.stringify({ forkable: true }) });
        assert(open.status === 200, `forkable on: ${open.status}`);
        const notOwn = await propose(id, body());
        assert(notOwn.body.data.status === 'proposed' && /fork of an existing genre is that genre/.test(why(notOwn)), `a fork of a shipped genre is not offered back: ${why(notOwn)}`);

        // The page says its look is its own; the owner keeps THAT version; the proposal is on the shelf.
        assert([200, 201].includes((await publish('custom:ledgerline')).status), 'publish v2 with a register of its own');
        const stale = await propose(id, body());
        assert(stale.body.data.status === 'proposed' && /fork of an existing genre/.test(why(stale)), 'the KEPT version is what counts, and that is still v1');
        const keep2 = await json('/v1/designbook/keep', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: f }) });
        assert(keep2.status === 200 && /kind "genre"/.test(keep2.body.data.next) && /never yours/.test(keep2.body.data.next), `keep says the page can be a genre: ${keep2.body?.data?.next}`);
        const special = await propose(`genre-ledgerspecial-${stamp}`, body({ judgement: { reach: 'special', why: 'The ruled look belongs to this one ledger and nothing else would wear it.' } }));
        assert(special.body.data.status === 'proposed' && /judged the look special/.test(why(special)), `a special look stays proposed: ${why(special)}`);
        const earned = await propose(id, body());
        assert(earned.status === 200 && earned.body.data.status === 'published' && earned.body.data.publishing.earned === true, `all four together publish it: ${why(earned)}`);
        const standingGap = await gapOf(op.token);
        assert(standingGap.row === undefined && standingGap.detail === undefined, `a genre that stands carries no reason: ${JSON.stringify(standingGap)}`);

        // Every door a builder forks through answers it, with the version the owner kept.
        const map = await json('/v1/designbook?view=map');
        assert(new RegExp('`' + id + '`[^\\n]*follows the theme').test(map.body.data.map), 'the map lists it among the genres, with how it treats the theme');
        const tpl = await json(`/v1/app-templates/${id}`);
        assert(tpl.status === 200 && tpl.body.data.template.content.includes('LEDGERLINE-MARK') && tpl.body.data.template.grew_from?.version === 2 && tpl.body.data.template.source === 'design-book',
            `GET /v1/app-templates/:id hands the page over: ${tpl.status} ${JSON.stringify(tpl.body?.data?.template?.grew_from ?? tpl.body?.error)}`);
        const index = await json('/v1/app-templates?kind=genre');
        assert(index.body.data.templates.some((t: any) => t.id === id && t.source === 'design-book') && index.body.data.templates.some((t: any) => t.id === 'genre-nightfloor'), 'the index lists it beside the shipped genres');
        const tool = await json(`/v1/appdev/templates/${id}`, { headers: auth(op.token) });
        assert(tool.status === 200 && tool.body.data.template.content.includes('LEDGERLINE-MARK') && /remove anything that is about the app it came from/.test(tool.body.data.template.how_to_start),
            `the tool door answers it for ANOTHER owner, with how to start: ${tool.status}`);

        // A later version does not change the genre until its owner keeps that one too.
        assert([200, 201].includes((await json('/v1/apps', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page('custom:ledgerline').replace('LEDGERLINE-MARK', 'THIRD-DRAFT')), name: 'Ledgerline', description: 'A ruled ledger.' }) })).status), 'publish v3');
        const still = await json(`/v1/app-templates/${id}`);
        assert(still.body.data.template.content.includes('LEDGERLINE-MARK') && !still.body.data.template.content.includes('THIRD-DRAFT'), 'a fork still starts from the version its owner kept');

        // The preview is the app's own address and never a page of this node's.
        const prev = await fetch(`${BASE}/v1/designbook/${id}/preview`, { redirect: 'manual' });
        assert(prev.status === 302 && (prev.headers.get('location') ?? '').includes(f), `the preview redirects to the app: ${prev.status} ${prev.headers.get('location')}`);
        // Inside a frame (the gallery's tile) the app's address refuses to stand, so the frame gets
        // the node's own card of it: the screenshot, a link out, and no script.
        for (const how of [{ q: '?view=frame', h: {} }, { q: '', h: { 'Sec-Fetch-Dest': 'iframe' } }]) {
            const card = await fetch(`${BASE}/v1/designbook/${id}/preview${how.q}`, { redirect: 'manual', headers: how.h });
            const text = await card.text();
            assert(card.status === 200 && (card.headers.get('content-type') ?? '').includes('text/html'), `the framed preview is a page: ${card.status} ${how.q || 'Sec-Fetch-Dest'}`);
            assert(text.includes(`/${encodeURIComponent(f)}/screenshot`) && text.includes(f) && !/<script/i.test(text) && !text.includes('LEDGERLINE-MARK'),
                `… the node's card of the app, its screenshot and a link, no script and none of the app's page: ${text.slice(0, 200)}`);
        }
        const adopt = await json(`/v1/designbook/${id}/adopt`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ filename: opApp }) });
        assert(adopt.status === 409 && adopt.body.error?.code === 'GENRE_IS_FORKED' && adopt.body.error.message.includes(id), `a genre is forked, under its own id: ${adopt.status}`);

        // THE OWNER CLOSES IT, and every door drops it without anybody retiring the part.
        const shut = await json(`/v1/apps/${f}`, { method: 'PATCH', headers: auth(other.token), body: JSON.stringify({ forkable: false }) });
        assert(shut.status === 200, `forkable off: ${shut.status}`);
        assert((await json(`/v1/app-templates/${id}`)).status === 404, 'closed for forking → the template door answers 404');
        assert((await json(`/v1/appdev/templates/${id}`, { headers: auth(op.token) })).status === 404, '… and so does the tool door');
        assert(!(await json('/v1/designbook?view=map')).body.data.map.includes('`' + id + '`'), '… and the map no longer lists it');
        assert((await fetch(`${BASE}/v1/designbook/${id}/preview`, { redirect: 'manual' })).status === 404, '… and the preview has nothing to show');
        const shutGap = await gapOf(op.token);
        assert(shutGap.row?.code === 'not-forkable' && shutGap.detail?.code === 'not-forkable', `… and another signed-in reader's list says why: ${JSON.stringify(shutGap)}`);
        await json(`/v1/apps/${f}`, { method: 'DELETE', headers: auth(other.token) });
    });

    await test('adoption is the heartbeat: adopting an aging part lifts it back to published', async () => {
        const fade = await json('/v1/designbook/leiska-cover/status', {
            method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'aging' }),
        });
        assert(fade.status === 200 && fade.body.data.status === 'aging', `faded, got ${fade.status}`);
        const adopt = await json('/v1/designbook/leiska-cover/adopt', {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }),
        });
        assert(adopt.status === 200, `an aging part is still adoptable, got ${adopt.status}: ${JSON.stringify(adopt.body?.error)}`);
        const g = await json('/v1/designbook/leiska-cover', { headers: auth(other.token) });
        assert(g.body.data.part.status === 'published', `one adopt un-fades it, got ${g.body.data.part.status}`);
    });

    await test('the guarantee bench answers its contract: a run with measurements, or the worded unavailable', async () => {
        // With a browser the bench renders three viewports in both themes and stamps the record; on
        // a CI box with none it answers ran:false WITH THE REASON. Both are the contract; a
        // silent 500 or an unstamped "pass" is neither.
        const r = await json('/v1/designbook/leiska-cover/bench', {
            method: 'POST', headers: auth(op.token),
        });
        assert(r.status === 200, `bench ${r.status}: ${JSON.stringify(r.body?.error)}`);
        if (r.body.data.ran === true) {
            assert(Array.isArray(r.body.data.viewports) && r.body.data.viewports.length === 6,
                `three viewports in both themes measured, got ${JSON.stringify(r.body.data.viewports)}`);
            const g = await json('/v1/designbook/leiska-cover', { headers: auth(op.token) });
            assert(g.body.data.part.bench.browser?.ran === true, 'the result is stamped on the record');
        } else {
            assert(typeof r.body.data.reason === 'string' && r.body.data.reason.length > 0,
                'an unavailable bench says why');
        }
    });

    await test('the bench is the operator\'s or the proposer\'s — a bystander gets the rule in words', async () => {
        const r = await json('/v1/designbook/leiska-cover/bench', {
            method: 'POST', headers: auth(other.token),
        });
        assert(r.status === 403 && r.body.error?.code === 'NOT_ALLOWED', `403 NOT_ALLOWED, got ${r.status} ${r.body.error?.code}`);
    });

    await test('a look part: the token sheet benches (accent pair through the matrix) and adopt MERGES', async () => {
        // A failing pair refuses at propose with the measured numbers — the same bench a layout's
        // signature runs, so a look that enters the Book is proven readable everywhere.
        const bad = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: 'look-e2e-bad', kind: 'look', title: 'Bad pair', summary: 'The same deep value doubled fails dark derivations.', body: { tokens: { '--ak-accent': '#0e7c66/#0e7c66' } } } }),
        });
        assert(bad.status === 422 && /dark half/.test(String(bad.body.error?.message)),
            `a failing pair refuses with the numbers, got ${bad.status}: ${bad.body.error?.message}`);

        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: 'look-e2e-forest', kind: 'look', title: 'Forest ledger', summary: 'Editorial calm with a proven green/coral signature pair and sharp corners.', body: { look: 'editorial', tokens: { '--ak-accent': '#0e7c66/#f2776c', '--ak-radius': '3px' } }, tags: ['look'] } }),
        });
        assert(r.status === 201, `look propose ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const g = await json('/v1/designbook/look-e2e-forest', { headers: auth(op.token) });
        assert(g.body.data.part.bench.checks.includes('tokens-valid') && g.body.data.part.bench.checks.includes('contrast-matrix'),
            `the record names the benches that ran, got ${JSON.stringify(g.body.data.part.bench.checks)}`);

        await json('/v1/designbook/look-e2e-forest/status', {
            method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'published' }),
        });
        const adopt = await json('/v1/designbook/look-e2e-forest/adopt', {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }),
        });
        assert(adopt.status === 200, `look adopt ${adopt.status}: ${JSON.stringify(adopt.body?.error)}`);
        const ui = await json(`/v1/apps/${other.name}/${otherApp}/ui`);
        assert(ui.body.data.layout?.look === 'editorial', `the look preset landed, got ${ui.body.data.layout?.look}`);
        assert(ui.body.data.layout?.tokens?.['--ak-accent'] === '#0e7c66/#f2776c', 'the pair landed in the tokens');
        assert(Array.isArray(ui.body.data.layout?.blocks) && ui.body.data.layout.blocks.length > 0,
            'the arrangement SURVIVED — a look merges, never replaces');
    });

    await test('a motion part: only motion tokens pass, and the recipe merges beside the look', async () => {
        const wrong = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: 'motion-e2e-bad', kind: 'motion', title: 'Not motion', summary: 'A radius is not motion.', body: { tokens: { '--ak-radius': '3px' } } } }),
        });
        assert(wrong.status === 422 && /motion token/.test(String(wrong.body.error?.message)),
            `a non-motion token refuses naming the vocabulary, got ${wrong.status}: ${wrong.body.error?.message}`);

        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: 'motion-e2e-calm', kind: 'motion', title: 'Calm hand', summary: 'No tilt, short travel, quick transitions — the still-hands recipe.', body: { tokens: { '--ak-motion': '120ms', '--ak-enter-distance': '0px', '--ak-tilt': '0deg' } }, tags: ['motion'] } }),
        });
        assert(r.status === 201, `motion propose ${r.status}: ${JSON.stringify(r.body?.error)}`);
        await json('/v1/designbook/motion-e2e-calm/status', {
            method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'published' }),
        });
        const adopt = await json('/v1/designbook/motion-e2e-calm/adopt', {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }),
        });
        assert(adopt.status === 200, `motion adopt ${adopt.status}: ${JSON.stringify(adopt.body?.error)}`);
        const ui = await json(`/v1/apps/${other.name}/${otherApp}/ui`);
        assert(ui.body.data.layout?.tokens?.['--ak-motion'] === '120ms', 'the recipe landed');
        assert(ui.body.data.layout?.tokens?.['--ak-accent'] === '#0e7c66/#f2776c',
            'the earlier look\'s pair SURVIVED — recipes season the same sheet');
    });

    await test('an illustration part: art direction as data — adopt writes imagery, the browser bench answers with words', async () => {
        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: 'illus-e2e-wash', kind: 'illustration', title: 'Watercolour wash', summary: 'Soft washes on grainy paper, no text in the image.', body: { style: 'soft watercolour wash, grainy paper, no text', palette_words: 'moss, cream, rust' }, tags: ['illustration'] } }),
        });
        assert(r.status === 201, `illustration propose ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const g = await json('/v1/designbook/illus-e2e-wash', { headers: auth(op.token) });
        assert(g.body.data.part.bench.checks.includes('style-valid'),
            `the record names the style bench, got ${JSON.stringify(g.body.data.part.bench.checks)}`);

        await json('/v1/designbook/illus-e2e-wash/status', {
            method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'published' }),
        });
        const adopt = await json('/v1/designbook/illus-e2e-wash/adopt', {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }),
        });
        assert(adopt.status === 200, `illustration adopt ${adopt.status}: ${JSON.stringify(adopt.body?.error)}`);
        const ui = await json(`/v1/apps/${other.name}/${otherApp}/ui`);
        assert(ui.body.data.layout?.imagery?.style === 'soft watercolour wash, grainy paper, no text',
            'the art direction landed on the layout');

        const bench = await json('/v1/designbook/illus-e2e-wash/bench', {
            method: 'POST', headers: auth(op.token),
        });
        assert(bench.status === 200 && bench.body.data.ran === false && /nothing of its own to render/.test(String(bench.body.data.reason)),
            `an illustration bench answers with words, got ${JSON.stringify(bench.body.data)}`);
    });

    await test('an illustration previews as its words: the style sentence and the palette, set as a page', async () => {
        const res = await fetch(`${BASE}/v1/designbook/illus-e2e-wash/preview`);
        assert(res.status === 200, `illustration preview is 200, got ${res.status}`);
        const page = await res.text();
        assert(page.includes('soft watercolour wash, grainy paper, no text'), 'the style sentence is on the page');
        assert(page.includes('moss') && page.includes('rust'), 'the palette words are on the page');
    });

    await test('seasoning with no dish refuses: adopting a look into an app with no stored arrangement → 409', async () => {
        const bare = 'db-bare.html';
        const pub = await json('/v1/apps', {
            method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ filename: bare, mime_type: 'text/html', content: b64(APP(bare)), name: 'Bare', description: 'No stored layout.' }),
        });
        assert(pub.status === 201, `publish bare app ${pub.status}`);
        const r = await json('/v1/designbook/look-e2e-forest/adopt', {
            method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: bare }),
        });
        assert(r.status === 409 && r.body.error?.code === 'NO_LAYOUT', `NO_LAYOUT 409, got ${r.status} ${r.body.error?.code}`);
    });

    await test('a GENRE part: names a served template, benches as the page, and adopt refuses with the fork address', async () => {
        const good = await json('/v1/designbook', { method: 'POST', headers: auth(other.token), body: JSON.stringify({
            id: 'genre-test-departures', kind: 'genre', title: 'The departure board',
            summary: 'A split-flap hall board — fork it, swap the rows.',
            body: { template: 'genre-departures' }, tags: ['genre'] }) });
        assert(good.status === 201, `a genre part must propose: ${JSON.stringify(good.body)}`);

        const bad = await json('/v1/designbook', { method: 'POST', headers: auth(other.token), body: JSON.stringify({
            id: 'genre-test-bogus', kind: 'genre', title: 'X', summary: 'x',
            body: { template: 'genre-does-not-exist' }, tags: [] }) });
        assert(bad.status === 422 && /genre template/.test(bad.body.error.message),
            `an unknown template refuses by name: ${JSON.stringify(bad.body)}`);

        const adopt = await json('/v1/designbook/genre-test-departures/adopt', { method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ filename: otherApp }) });
        assert(adopt.status === 409 && /forked, not adopted/.test(adopt.body.error.message)
            && /app-templates\/genre-departures/.test(adopt.body.error.message),
            `adopt refuses a genre with the fork address: ${JSON.stringify(adopt.body)}`);

        // A genre previews as the page it IS: the template's own document, not the demo frame. It is
        // still in proposal, so the preview is read signed in (V0.4: it read it anonymously before).
        const prev = await fetch(`${BASE}/v1/designbook/genre-test-departures/preview`, { headers: auth(other.token) });
        assert(prev.status === 200, `genre preview is 200, got ${prev.status}`);
        const page = await prev.text();
        assert(/<!DOCTYPE html>/i.test(page) && !page.includes('demoFor('), 'a genre serves its template page, not the demo frame');
    });

    // 2026-11-08: production held genre-receipt as a part nobody had published, and the spec's
    // "See it" link for that genre answered 404 to every owner it was sent to. A part the reader may
    // not see now steps aside for the node's own genre template of the same id.
    await test('a genre the node serves previews anonymously even while a part by its id is in proposal', async () => {
        const held = await json('/v1/designbook', { method: 'POST', headers: auth(other.token), body: JSON.stringify({
            id: 'genre-receipt', kind: 'genre', title: 'The receipt', summary: 'A till roll — fork it, swap the lines.',
            body: { template: 'genre-receipt' }, tags: ['genre'] }) });
        assert(held.status === 201, `the part proposes: ${JSON.stringify(held.body)}`);
        assert((await json('/v1/designbook/genre-receipt')).status === 404, 'the proposal itself stays hidden from an anonymous read');
        const prev = await fetch(`${BASE}/v1/designbook/genre-receipt/preview`);
        assert(prev.status === 200, `the See-it link answers the genre's template, got ${prev.status}`);
        assert(/<!DOCTYPE html>/i.test(await prev.text()), 'the answer is the template page');
    });

    // ── The AMBIENT kind: the one layer allowed to move at idle, proven on a look ──────────────
    const ambientId = `ambient-e2e-${Date.now() % 100000}`;
    const proposeAmbient = (body: any, id = ambientId) => json('/v1/designbook', {
        method: 'POST', headers: auth(other.token),
        body: JSON.stringify({ part: { id, kind: 'ambient', title: 'The wave, tuned', summary: 'The PlayStation wave on the stage look, a little quieter and slower.', body, tags: ['ambient'] } }),
    });

    await test('an AMBIENT part refuses with words: an unknown preset (the six named), a number outside the bounds, "none", a field too loud for its look', async () => {
        const unknown = await proposeAmbient({ ambient: 'wavez' });
        assert(unknown.status === 422 && /Did you mean "waves"/.test(unknown.body.error.message) && /ink/.test(unknown.body.error.message),
            `an unknown preset names the six and suggests the nearest: ${JSON.stringify(unknown.body)}`);
        const alpha = await proposeAmbient({ ambient: 'waves', alpha: 1.5 });
        assert(alpha.status === 422 && /alpha/.test(alpha.body.error.message), `an alpha outside 0..1 refuses: ${JSON.stringify(alpha.body)}`);
        const speed = await proposeAmbient({ ambient: 'waves', speed: 0.1 });
        assert(speed.status === 422 && /speed/.test(speed.body.error.message), `a speed outside the bounds refuses: ${JSON.stringify(speed.body)}`);
        const none = await proposeAmbient({ ambient: 'none' });
        assert(none.status === 422 && /arrangement's choice/.test(none.body.error.message), `"none" is not a part: ${JSON.stringify(none.body)}`);
        const loud = await proposeAmbient({ ambient: 'waves', alpha: 0.9, look: 'editorial' });
        assert(loud.status === 422 && /contrast matrix/.test(loud.body.error.message) && /whisper/.test(loud.body.error.message),
            `a field louder than the whisper on a look that stands on the palette page refuses with the numbers: ${JSON.stringify(loud.body)}`);
        const noLook = await proposeAmbient({ ambient: 'dust', look: 'nightclub' });
        assert(noLook.status === 422 && /not a look this node ships/.test(noLook.body.error.message), `an unknown look refuses by name: ${JSON.stringify(noLook.body)}`);
    });

    await test('an AMBIENT part lands proven: the benches named, the body whole, invisible anonymous, found by ?kind', async () => {
        const r = await proposeAmbient({ ambient: 'waves', alpha: 0.2, speed: 0.75, look: 'stage', tokens: { '--ak-radius-sm': '2px' } });
        assert(r.status === 201, `propose ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const g = await json(`/v1/designbook/${ambientId}`, { headers: auth(other.token) });
        assert(g.status === 200, `get ${g.status}`);
        const checks = g.body.data.part.bench.checks;
        assert(checks.includes('ambient-valid') && checks.includes('contrast-matrix') && checks.includes('tokens-valid'),
            `the record says which benches ran: ${checks.join(', ')}`);
        const body = g.body.data.part.body;
        assert(body.ambient === 'waves' && body.alpha === 0.2 && body.speed === 0.75 && body.look === 'stage' && body.tokens['--ak-radius-sm'] === '2px',
            `the body survives whole: ${JSON.stringify(body)}`);
        const anon = await json(`/v1/designbook/${ambientId}`);
        assert(anon.status === 404, `a proposal is invisible without a session, got ${anon.status}`);
        const byKind = await json('/v1/designbook?kind=ambient&limit=200', { headers: auth(other.token) });
        assert(byKind.body.data.parts.some((p: any) => p.id === ambientId), '?kind=ambient lists it');
        const byLook = await json('/v1/designbook?kind=look&limit=200', { headers: auth(other.token) });
        assert(!byLook.body.data.parts.some((p: any) => p.id === ambientId), '?kind=look does not');
    });

    await test('an AMBIENT part: the operator publishes, another owner adopts — the layer MERGES, the look and the earlier tokens survive', async () => {
        const pub = await json(`/v1/designbook/${ambientId}/status`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'published' }) });
        assert(pub.status === 200, `publish ${pub.status}`);
        const before = await json(`/v1/apps/${other.name}/${otherApp}/ui`);
        const adopt = await json(`/v1/designbook/${ambientId}/adopt`, { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }) });
        assert(adopt.status === 200 && adopt.body.data.kind === 'ambient', `adopt ${adopt.status}: ${JSON.stringify(adopt.body?.error)}`);
        const layout = (await json(`/v1/apps/${other.name}/${otherApp}/ui`)).body.data.layout;
        assert(JSON.stringify(layout.ambient) === JSON.stringify({ preset: 'waves', alpha: 0.2, speed: 0.75 }),
            `the layer lands as the arrangement's ambient: ${JSON.stringify(layout.ambient)}`);
        assert(Array.isArray(layout.blocks) && layout.blocks.length > 0, 'the arrangement SURVIVED — an ambient merges, never replaces');
        assert(layout.look === before.body.data.layout.look && layout.look === 'editorial', `the app's own look survives (${layout.look})`);
        assert(layout.tokens?.['--ak-accent'] === '#0e7c66/#f2776c', 'the earlier look\'s pair SURVIVED');
        assert(layout.tokens?.['--ak-radius-sm'] === '2px', 'the part\'s own token merged in');
        const anon = await json(`/v1/designbook/${ambientId}`);
        assert(anon.status === 200 && typeof anon.body.data.part.published_at === 'string', `published: anonymous read answers ${anon.status}`);
        const row = (await json('/v1/designbook?kind=ambient&limit=200')).body.data.parts.find((p: any) => p.id === ambientId);
        assert(row && typeof row.published_at === 'string', 'a published row says when');
    });

    await test('an AMBIENT part proven loud on a world is re-proven on the destination look at adopt, and refuses with the numbers', async () => {
        const loudId = `${ambientId}-loud`;
        const r = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: loudId, kind: 'ambient', title: 'The wave, loud', summary: 'The wave at eight tenths on lounge, which owns its night.', body: { ambient: 'waves', alpha: 0.8, look: 'lounge' }, tags: ['ambient'] } }),
        });
        assert(r.status === 201, `a loud wave on lounge is proven at propose: ${JSON.stringify(r.body?.error)}`);
        await json(`/v1/designbook/${loudId}/status`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'published' }) });
        const adopt = await json(`/v1/designbook/${loudId}/adopt`, { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }) });
        assert(adopt.status === 422 && /contrast matrix/.test(String(adopt.body.error?.message)),
            `on an editorial app the same part is a stain, and the adopt says so with the numbers: ${adopt.status} ${JSON.stringify(adopt.body?.error)}`);
        const layout = (await json(`/v1/apps/${other.name}/${otherApp}/ui`)).body.data.layout;
        assert(layout.ambient?.alpha === 0.2, 'the refused adopt wrote nothing');
    });

    await test('an AMBIENT part: adopting into an app with no stored arrangement → 409 NO_LAYOUT, with the app-code way out', async () => {
        const r = await json(`/v1/designbook/${ambientId}/adopt`, { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: 'db-bare.html' }) });
        assert(r.status === 409 && r.body.error?.code === 'NO_LAYOUT' && /app\(\{ ambient/.test(r.body.error.message),
            `NO_LAYOUT with the way out: ${r.status} ${JSON.stringify(r.body?.error)}`);
    });

    await test('an AMBIENT part previews as the demo arrangement with the layer riding the layout, on the part\'s look', async () => {
        const res = await fetch(`${BASE}/v1/designbook/${ambientId}/preview`);
        assert(res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/html'), `preview ${res.status}`);
        const page = await res.text();
        assert(page.includes('aimeat-atelier'), 'the kit is on the page');
        assert(/"ambient":\{"preset":"waves"/.test(page), 'the layer rides the layout the mosaic mounts');
        assert(/"component":"hero"/.test(page) && /"look":"stage"/.test(page), 'the demo arrangement, on the part\'s own look');
    });

    await test('a fresh node\'s AMBIENT shelf is never empty: the nine presets are seeded published, each on the look it fits', async () => {
        let seeded: any[] = [];
        for (let i = 0; i < 10; i++) {
            const r = await json('/v1/designbook?status=published&kind=ambient&limit=200', { headers: auth(other.token) });
            seeded = (r.body.data?.parts ?? []).filter((p: any) => p.id.startsWith('ambient-') && p.tags.includes('seed'));
            if (seeded.length >= 9) break;
            await new Promise(res => setTimeout(res, 500));
        }
        assert(seeded.length === 9, `nine seeded ambients, got ${seeded.length}: ${seeded.map((p: any) => p.id).join(', ')}`);
        for (const g of ['plasma', 'lava', 'tunnel']) assert(seeded.some((p: any) => p.id === `ambient-${g}`), `the ${g} generator is on the shelf`);
        assert(seeded.every((p: any) => typeof p.published_at === 'string'), 'every seeded row says when it was published');
        const w = await json('/v1/designbook/ambient-waves');
        assert(w.status === 200 && w.body.data.part.body.ambient === 'waves' && w.body.data.part.body.look === 'lounge' && w.body.data.part.body.alpha === 0.8,
            `ambient-waves is the wave on lounge at eight tenths: ${JSON.stringify(w.body.data?.part?.body)}`);
    });

    // ── The EFFECT kind: a post-process filter, proven where it lands ──────────────────────────
    const effectId = `effect-e2e-${Date.now() % 100000}`;
    const proposeEffect = (body: any, id = effectId, token = other.token) => json('/v1/designbook', {
        method: 'POST', headers: auth(token),
        body: JSON.stringify({ part: { id, kind: 'effect', title: 'The glitch, hard', summary: 'A hard tear on the hero band of a broadcast page.', body, tags: ['effect'] } }),
    });

    await test('an EFFECT part refuses with words: an unknown effect (the nearest named), a target that is none of the three, a picture effect on a hero without a picture, living motion on a figure, a block effect as a layer pass, a knob outside its bounds', async () => {
        const unknown = await proposeEffect({ effect: 'vignete' });
        assert(unknown.status === 422 && /Did you mean "vignette"/.test(unknown.body.error.message), `an unknown effect suggests the nearest: ${JSON.stringify(unknown.body)}`);
        const frame = await proposeEffect({ effect: 'vignette', on: 'frame' });
        assert(frame.status === 422 && /hero, figure, layer/.test(frame.body.error.message) && /frame/.test(frame.body.error.message),
            `a target outside the three refuses naming them: ${JSON.stringify(frame.body)}`);
        const bare = await proposeEffect({ effect: 'duotone', on: 'hero' });
        assert(bare.status === 422 && /image/.test(bare.body.error.message), `a picture effect on the bare hero band refuses: ${JSON.stringify(bare.body)}`);
        const living = await proposeEffect({ effect: 'kaleidoscope', on: 'figure' });
        assert(living.status === 422 && /ambient\.post/.test(living.body.error.message), `living motion on a figure is pointed at the layer: ${JSON.stringify(living.body)}`);
        const block = await proposeEffect({ effect: 'vignette', on: 'layer' });
        assert(block.status === 422 && /is applied to a block/.test(block.body.error.message), `a block effect as a layer pass is pointed back: ${JSON.stringify(block.body)}`);
        const knob = await proposeEffect({ effect: 'glitch', params: { strength: 4 } });
        assert(knob.status === 422 && /from 0 to 1/.test(knob.body.error.message), `a knob outside its bounds refuses with the bounds: ${JSON.stringify(knob.body)}`);
    });

    await test('an EFFECT part lands proven: the bench named, the target defaulted from the registry, the body whole, found by ?kind', async () => {
        const r = await proposeEffect({ effect: 'glitch', params: { strength: 0.8 }, look: 'broadcast' });
        assert(r.status === 201, `propose ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const g = await json(`/v1/designbook/${effectId}`, { headers: auth(other.token) });
        assert(g.status === 200, `get ${g.status}`);
        assert(g.body.data.part.bench.checks.includes('effect-valid'), `the record says which bench ran: ${g.body.data.part.bench.checks.join(', ')}`);
        const body = g.body.data.part.body;
        assert(body.effect === 'glitch' && body.on === 'hero' && body.params.strength === 0.8 && body.look === 'broadcast',
            `the body survives whole and the target defaulted to the band: ${JSON.stringify(body)}`);
        const byKind = await json('/v1/designbook?kind=effect&limit=200', { headers: auth(other.token) });
        assert(byKind.body.data.parts.some((p: any) => p.id === effectId), '?kind=effect lists it');
    });

    await test('an EFFECT part: the operator publishes, another owner adopts — it lands on the hero block, the rest of the arrangement survives; a layer pass lands on the ambient', async () => {
        const pub = await json(`/v1/designbook/${effectId}/status`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'published' }) });
        assert(pub.status === 200, `publish ${pub.status}`);
        // The app holds whatever shape it last adopted (leiska-cover, above); an effect must not
        // add or drop a block, so the count is compared with the count before, not with a number
        // the cover shape happened to have on the day this was written (pitfalls 19).
        const before = (await json(`/v1/apps/${other.name}/${otherApp}/ui`)).body.data.layout;
        const adopt = await json(`/v1/designbook/${effectId}/adopt`, { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }) });
        assert(adopt.status === 200 && adopt.body.data.kind === 'effect', `adopt ${adopt.status}: ${JSON.stringify(adopt.body?.error)}`);
        const layout = (await json(`/v1/apps/${other.name}/${otherApp}/ui`)).body.data.layout;
        const hero = layout.blocks.find((b: any) => b.component === 'hero');
        assert(JSON.stringify(hero?.effect) === JSON.stringify({ id: 'glitch', params: { strength: 0.8 } }), `the effect wears on the hero block: ${JSON.stringify(hero)}`);
        assert(layout.blocks.length === before.blocks.length && layout.ambient?.preset === 'waves' && layout.look === 'editorial',
            `the arrangement, its ambient and its look survived: ${layout.blocks.length} of ${before.blocks.length} blocks, ${JSON.stringify(layout.ambient)}, ${layout.look}`);
        // A pass over the layer lands on the arrangement's ambient, the newest two kept.
        const layerId = `${effectId}-layer`;
        const lr = await proposeEffect({ effect: 'kaleidoscope', on: 'layer', look: 'lounge' }, layerId, op.token);
        assert(lr.status === 201, `a layer pass proposes: ${JSON.stringify(lr.body?.error)}`);
        await json(`/v1/designbook/${layerId}/status`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'published' }) });
        const la = await json(`/v1/designbook/${layerId}/adopt`, { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }) });
        assert(la.status === 200, `adopt the pass ${la.status}: ${JSON.stringify(la.body?.error)}`);
        const after = (await json(`/v1/apps/${other.name}/${otherApp}/ui`)).body.data.layout;
        assert(after.ambient?.preset === 'waves' && after.ambient?.alpha === 0.2 && after.ambient?.speed === 0.75
            && JSON.stringify(after.ambient?.post) === JSON.stringify(['kaleidoscope']),
        `the pass rides the arrangement's ambient, the preset and its numbers untouched: ${JSON.stringify(after.ambient)}`);
        // No target: a figure effect into an arrangement with no figure, a pass into an app with no layer.
        const fig = await json('/v1/designbook/effect-vignette/adopt', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: otherApp }) });
        assert(fig.status === 409 && fig.body.error?.code === 'NO_TARGET' && /no figure block/.test(fig.body.error.message),
            `a figure effect with no figure to land on refuses with words: ${fig.status} ${JSON.stringify(fig.body?.error)}`);
        const bareApp = await json(`/v1/designbook/${layerId}/adopt`, { method: 'POST', headers: auth(other.token), body: JSON.stringify({ filename: 'db-bare.html' }) });
        assert(bareApp.status === 409 && bareApp.body.error?.code === 'NO_LAYOUT' && /atelier\.fx/.test(bareApp.body.error.message),
            `NO_LAYOUT with the app-code way out: ${bareApp.status} ${JSON.stringify(bareApp.body?.error)}`);
    });

    // 2026-09-20: this asserted the demo arrangement (a figure beside the hero). The stage changed on
    // purpose (preview-stages.ts): an effect is shown on the ONE block it lands on, over a picture,
    // and a pass over the layer on the layer alone at a strength that is said.
    await test('an EFFECT part previews on the one thing it lands on: the band over a picture with a Play control for a moment, the layer alone for a pass', async () => {
        const res = await fetch(`${BASE}/v1/designbook/${effectId}/preview`);
        assert(res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/html'), `preview ${res.status}`);
        const page = await res.text();
        assert(/"component":"hero"[^}]*\}[^}]*"effect":\{"id":"glitch"/.test(page) || /"effect":\{"id":"glitch","params":\{"strength":0\.8\}\}/.test(page), 'the hero block wears the effect');
        assert(!/"component":"figure"/.test(page) && !/"component":"list"/.test(page) && /"look":"broadcast"/.test(page), 'nothing stands beside the band, and it is on the part\'s own look');
        assert(/"image":"\/img\//.test(page) && /"__stage":"worn"/.test(page), 'the band carries a real picture for the effect to work on');
        assert(/data-ak-fx-play/.test(page) && page.includes('Play the effect'), 'a moment gets a real Play control in the frame');
        assert(/\.dbp-frame \{[^}]*background-color: var\(--ak-bg\)/.test(page), 'the frame paints the look\'s ground');
        const layerPage = await (await fetch(`${BASE}/v1/designbook/${effectId}-layer/preview`)).text();
        assert(/"post":\[\{"id":"kaleidoscope"\}\]/.test(layerPage) && /"preset":"waves"/.test(layerPage), `a pass rides the look's own ambient: ${layerPage.match(/"ambient":\{[^}]*\}/)?.[0]}`);
        assert(/"__stage":"layer"/.test(layerPage) && /"alpha":0\.\d/.test(layerPage) && !/"component":"(list|statRow|cardGrid)"/.test(layerPage), 'the layer stands alone, at a strength that is said');
    });

    await test('a fresh node\'s EFFECTS shelf is never empty: the nine effects are seeded published, each where the registry says it lands', async () => {
        let seeded: any[] = [];
        for (let i = 0; i < 10; i++) {
            const r = await json('/v1/designbook?status=published&kind=effect&limit=200', { headers: auth(other.token) });
            seeded = (r.body.data?.parts ?? []).filter((p: any) => p.id.startsWith('effect-') && p.tags.includes('seed'));
            if (seeded.length >= 9) break;
            await new Promise(res => setTimeout(res, 500));
        }
        assert(seeded.length === 9, `nine seeded effects, got ${seeded.length}: ${seeded.map((p: any) => p.id).join(', ')}`);
        const v = await json('/v1/designbook/effect-vignette');
        assert(v.status === 200 && v.body.data.part.body.on === 'figure' && v.body.data.part.body.look === 'gallery', `the vignette lands on the figure on gallery: ${JSON.stringify(v.body.data.part.body)}`);
        const k = await json('/v1/designbook/effect-kaleidoscope');
        assert(k.status === 200 && k.body.data.part.body.on === 'layer', `the kaleidoscope lands on the layer: ${JSON.stringify(k.body.data.part.body)}`);
        const g = await json('/v1/designbook/effect-glitch');
        assert(g.status === 200 && g.body.data.part.body.on === 'hero', `the glitch lands on the band: ${JSON.stringify(g.body.data.part.body)}`);
    });

    await test('discovery surfaces an ambient part with its kind as the segment', async () => {
        const r = await json('/v1/discover?type=designbook&scope=public&limit=200', { headers: auth(other.token) });
        assert(r.status === 200, `discover ${r.status}`);
        const hit = (r.body.data.entries ?? r.body.data.results ?? []).find((e: any) => e.id === ambientId);
        assert(!!hit, `the ambient part appears in /v1/discover, got ${JSON.stringify(r.body.data).slice(0, 200)}`);
        assert(hit.segment === undefined || hit.segment === 'ambient', `its segment is its kind, got ${hit.segment}`);
    });

    await test('the browser bench on an AMBIENT part carries the layer counts at every viewport, or the worded unavailable', async () => {
        const r = await json(`/v1/designbook/${ambientId}/bench`, { method: 'POST', headers: auth(op.token) });
        assert(r.status === 200, `bench ${r.status}: ${JSON.stringify(r.body?.error)}`);
        if (r.body.data.ran === true) {
            const vps = r.body.data.viewports;
            assert(Array.isArray(vps) && vps.length === 6 && vps.every((v: any) => typeof v.ambient_layers === 'number' && typeof v.ambient_painted === 'number'
                && ['light', 'dark'].includes(v.theme) && typeof v.clipped_content === 'number'
                && typeof v.text_below_min === 'number' && typeof v.console_errors === 'number'),
                `the counts ride every viewport: ${JSON.stringify(vps)}`);
            // Measured, never asserted in the guard tier (a slow box would flake it): what painted.
            console.log(`     ambient bench: ${vps.map((v: any) => `${v.viewport} layers=${v.ambient_layers} painted=${v.ambient_painted}`).join(' · ')} passed=${r.body.data.passed}`);
        } else {
            assert(typeof r.body.data.reason === 'string' && r.body.data.reason.length > 0, 'an unavailable bench says why');
        }
    });

    await test('the operator retires it, and a retired address stays retired', async () => {
        const r = await json(`/v1/designbook/${partId}/status`, {
            method: 'POST', headers: auth(op.token), body: JSON.stringify({ status: 'retired' }),
        });
        assert(r.status === 200 && r.body.data.status === 'retired', `retired, got ${r.status}`);
        const again = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: partId, kind: 'fill', title: 'Back?', summary: 'No.', body: GOOD_BODY } }),
        });
        assert(again.status === 409 && again.body.error?.code === 'PART_RETIRED', `PART_RETIRED 409, got ${again.status} ${again.body.error?.code}`);
    });

    await test('delete refuses an adopted part with PART_IN_USE — its address must keep meaning something', async () => {
        const r = await json(`/v1/designbook/${partId}`, { method: 'DELETE', headers: auth(op.token) });
        assert(r.status === 409 && r.body.error?.code === 'PART_IN_USE',
            `PART_IN_USE 409, got ${r.status} ${r.body.error?.code}: ${r.body.error?.message}`);
    });

    await test('junk with zero adoptions is DELETED whole: gone from the list, gone from GET', async () => {
        const junkId = `junk-${Date.now()}`;
        const prop = await json('/v1/designbook', {
            method: 'POST', headers: auth(op.token),
            body: JSON.stringify({ part: { id: junkId, kind: 'fill', title: 'Junk', summary: 'A mistake, caught.', body: GOOD_BODY } }),
        });
        assert(prop.status === 201, `propose junk ${prop.status}`);
        const bystander = await json(`/v1/designbook/${junkId}`, { method: 'DELETE', headers: auth(other.token) });
        assert(bystander.status === 403, `a bystander cannot delete someone else's part, got ${bystander.status}`);
        const del = await json(`/v1/designbook/${junkId}`, { method: 'DELETE', headers: auth(op.token) });
        assert(del.status === 200 && del.body.data.deleted === true, `delete ${del.status}: ${JSON.stringify(del.body.error)}`);
        const read = await json(`/v1/designbook/${junkId}`, { headers: auth(op.token) });
        assert(read.status === 404, `deleted means gone: GET is 404, got ${read.status}`);
        const browse = await json('/v1/designbook?limit=200', { headers: auth(op.token) });
        assert(!browse.body.data.parts.some((p: any) => p.id === junkId), 'deleted means gone from the browse too');
    });

    // The delete removes the part for good, so an agent needs memory:purge: memory:delete is in every
    // agent's default scopes because what it removes goes to the bin, and this does not (invariant 8
    // as ruled by the developer on 2026-10-16). It asked memory:delete until then.
    await test('the proposer\'s agent needs memory:purge to delete a part; memory:delete is refused', async () => {
        const ed = await import('@noble/ed25519');
        const { createHash } = await import('node:crypto');
        ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
        const agentOf = async (name: string, scopes: string[]): Promise<string> => {
            const ag = await json('/v1/agents', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ name, owner: other.name, capabilities: ['memory'], scopes }) });
            assert(ag.status === 201, `register ${name} ${ag.status}: ${JSON.stringify(ag.body?.error)}`);
            const gaii = ag.body.data.agent.gaii as string;
            const ts = new Date().toISOString();
            const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(ag.body.data.private_key, 'base64'))).toString('base64');
            const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: sig }) });
            assert(tok.body.ok === true, `${name} token: ${JSON.stringify(tok.body.error)}`);
            return tok.body.data.token as string;
        };
        const junkId = `junkagent-${Date.now()}`;
        const prop = await json('/v1/designbook', {
            method: 'POST', headers: auth(other.token),
            body: JSON.stringify({ part: { id: junkId, kind: 'fill', title: 'Agent junk', summary: 'Cleared by an agent.', body: GOOD_BODY } }),
        });
        assert(prop.status === 201, `propose ${prop.status}: ${JSON.stringify(prop.body?.error)}`);
        const plain = await agentOf(`dbdel${Date.now() % 100000}`, ['memory:read', 'memory:write', 'memory:delete']);
        const refused = await json(`/v1/designbook/${junkId}`, { method: 'DELETE', headers: auth(plain) });
        assert(refused.status === 403 && refused.body.error?.code === 'SCOPE_DENIED', `expected 403 SCOPE_DENIED, got ${refused.status} ${JSON.stringify(refused.body?.error)}`);
        assert(String(refused.body.error?.message).includes('memory:purge'), `the refusal names memory:purge: ${refused.body.error?.message}`);
        assert((await json(`/v1/designbook/${junkId}`, { headers: auth(other.token) })).status === 200, 'the refused delete left the part');
        const purger = await agentOf(`dbpurge${Date.now() % 100000}`, ['memory:read', 'memory:purge']);
        const del = await json(`/v1/designbook/${junkId}`, { method: 'DELETE', headers: auth(purger) });
        assert(del.status === 200 && del.body.data.deleted === true, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
        assert((await json(`/v1/designbook/${junkId}`, { headers: auth(other.token) })).status === 404, 'deleted means gone');
    });

    await test('dead is invisible: a retired part leaves the default browse, and only ?status=retired shows the graveyard', async () => {
        const browse = await json('/v1/designbook?limit=200', { headers: auth(op.token) });
        assert(browse.status === 200, `browse ${browse.status}`);
        assert(!browse.body.data.parts.some((p: any) => p.id === partId),
            'a retired part must not appear in the default listing, signed in or not');
        const graveyard = await json('/v1/designbook?status=retired&limit=200', { headers: auth(op.token) });
        assert(graveyard.body.data.parts.some((p: any) => p.id === partId),
            'asking for status=retired by name still finds it');
    });

    console.log(`\n=== ${passed} passed, ${failed} failed ===\n`);
    // Exits either way: the handle on the node's database opened above would keep the process alive.
    process.exit(failed > 0 ? 1 : 0);
})();
