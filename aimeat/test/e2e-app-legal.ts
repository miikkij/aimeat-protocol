/**
 * @file e2e-app-legal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E: an app's own legal pages and its audit log, through PATCH /v1/apps/:filename
 *   { legal }, GET .../legal, GET .../legal/:kind and GET .../audit.
 *
 *   What it proves:
 *     - a fresh app has no pages and ought to have terms and privacy; a priced app the whole set;
 *     - markdown is rendered on a page that names whose page it is, with the author's HTML
 *       escaped; an HTML page is served verbatim; every page runs sandboxed like the app in its
 *       frame; a URL redirects;
 *     - the page answers without the app's access code (pre-contract information);
 *     - the listing carries the state and not the content, to everyone; the owner's GET carries
 *       the documents, a stranger's does not;
 *     - `me` in the owner slot resolves to the caller;
 *     - the audit log records each set and removal with kind, format, size and hash, and the
 *       other PATCH fields too (parked, forkable, access code — never the code); it is the
 *       owner's: an agent reads it in the owner's name, a stranger gets 404, and ?limit=N is
 *       newest first;
 *     - a republish carries the pages forward; removal takes the page down; bounds refuse;
 *     - keeping the log: "archive before a date" moves entries into their year and reads them back,
 *       the owner's limit keeps the newest N across the archive and the log, "all" deletes nothing.
 *
 *   Runs against a live server (E2E_BASE, default http://localhost:40251).
 * @version-history
 *   v1.6.0 — 2026-12-21 — Phase 6: the accessibility statement from facts, refused without a way to
 *     report a barrier, set over REST, the node MCP and the CLI handler, read back by an anonymous
 *     reader as facts and as a page in the statement's language, refused for another owner.
 *   v1.5.0 — 2026-11-28 — The recommendation follows who the app is offered to: none for an app
 *     only its owner is offered, in the readiness and in the publish answer.
 *   v1.4.1 — 2026-10-12 — The republish sets the app's morsel amount as toll_morsels: 100 instead of
 *     price_morsels: 500, which node 4.0.0 refuses with MORSEL_PRICE_REMOVED (3.x read the old field
 *     as the same pacing amount and capped it at 100). The test still proves a morsel amount makes
 *     no shop.
 *   v1.4.0 — 2026-10-08 — Phase 4 (aiprov D3): the record behind an AI-drafted legal page resolves
 *     anonymously and by hash while the page is served, access code or not, and answers 404 once
 *     the page is removed.
 *   v1.3.0 — 2026-10-01 — Phase 3, the archive and the owner's limit (IAM round 2 leftover 7). All
 *     three cases failed before the change.
 *   v1.2.0 — 2026-09-26 — Every legal page runs sandboxed with the app frame's flags (A7-1). Failed
 *     on the code before the fix: the CSP had no sandbox directive.
 *   v1.1.1 — 2026-09-26 — Under the default strict policy the reviewed page keeps its chip, and the
 *     chip names the reviewer instead of saying "AI-generated". Failed on the code before the fix.
 *   v1.1.0 — 2026-09-24 — An agent without provenance:write that declares how a legal page was
 *     made is refused before its rename, park and access code land (508c32904067). Failed on the
 *     old code first.
 *   v1.0.0 — 2026-08-29 — Initial.
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { APP_FRAME_SANDBOX } from '../src/utils/app-csp.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ownerAName = `legalowna${Date.now() % 100000}`;
const ownerBName = `legalownb${Date.now() % 100000}`;
const agentName = 'legalagent';
const FILE = 'legal-shop.html';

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
        redirect: 'follow',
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

const b64 = (html: string) => Buffer.from(html, 'utf8').toString('base64');
const HTML_V1 = '<!DOCTYPE html><html><head><title>Shop</title></head><body><h1>shop</h1></body></html>';
const HTML_V2 = '<!DOCTYPE html><html><head><title>Shop 2</title></head><body><h1>shop, second version</h1></body></html>';
const TERMS_MD = '# Terms\n\nBuy at your own risk. <script>alert(1)</script>\n\n- No refunds after 14 days\n- [Contact](https://example.org/contact)';
const PRIVACY_HTML = '<!DOCTYPE html><html><head><title>Privacy</title></head><body><h1>Privacy for the shop</h1><script>console.log("mine")</script></body></html>';

let aToken = '';
let bToken = '';
let agentToken = '';
let agentGaii = '';

const bearer = (tok: string) => (opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${tok}` } });
const aAuthed = (o: RequestInit = {}) => bearer(aToken)(o);
const bAuthed = (o: RequestInit = {}) => bearer(bToken)(o);
const agentAuthed = (o: RequestInit = {}) => bearer(agentToken)(o);

const appPath = `/v1/apps/${ownerAName}/${FILE}`;
async function patchA(body: unknown) {
    return json(`/v1/apps/${FILE}`, aAuthed({ method: 'PATCH', body: JSON.stringify(body) }));
}
async function page(kind: string, init: RequestInit = {}) {
    const res = await fetch(`${BASE}${appPath}/legal/${kind}`, { redirect: 'manual', ...init });
    return { status: res.status, text: await res.text(), headers: res.headers };
}

console.log('\n=== App legal pages + audit log E2E Tests ===\n');
console.log('Phase 0: Setup');

await test('Register owner A + owner B', async () => {
    aToken = (await registerOwner(BASE, ownerAName)).token;
    bToken = (await registerOwner(BASE, ownerBName)).token;
    assert(!!aToken && !!bToken, 'both owner tokens issued');
});

await test('Register A\'s agent and get its token', async () => {
    const reg = await json('/v1/agents', aAuthed({
        method: 'POST',
        body: JSON.stringify({ name: agentName, owner: ownerAName, capabilities: ['actions'], scopes: ['*'], model: 'test-model' }),
    }));
    assert(reg.status === 201, `status ${reg.status}: ${JSON.stringify(reg.body)}`);
    agentGaii = reg.body.data.agent.gaii;
    const timestamp = new Date().toISOString();
    const signature = await signMsg(reg.body.data.private_key, agentGaii + timestamp);
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: agentGaii, timestamp, signature }) });
    assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);
    agentToken = tok.body.data?.token;
});

await test('Owner A publishes the app', async () => {
    const { status, body } = await json('/v1/apps', aAuthed({
        method: 'POST',
        body: JSON.stringify({ filename: FILE, content: b64(HTML_V1), name: 'Legal Shop', description: 'a shop', category: 'utility', tags: ['demo'] }),
    }));
    assert(status === 201, `publish status ${status}: ${JSON.stringify(body)}`);
});

console.log('\nPhase 1: readiness and the pages');

await test('A fresh app has no pages and ought to have terms and privacy', async () => {
    const { status, body } = await json(`${appPath}/legal`, aAuthed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(Object.keys(body.data.legal).length === 0, 'no pages yet');
    assert(JSON.stringify(body.data.readiness.missing) === '["terms","privacy","accessibility"]', `missing: ${JSON.stringify(body.data.readiness.missing)}`);
    assert(body.data.kinds.terms.path === '/terms', 'kinds table served');
    assert(typeof body.data.documents === 'object', 'the owner gets the documents map');
    const { status: s404 } = await page('terms');
    assert(s404 === 404, `no terms page yet: ${s404}`);
});

// Seen red on the rule that recommended terms and privacy to every published app: an errands list
// only its owner opens was told it lacked both, on every publish.
await test('An app only its owner is offered ought to have no page; offered to everyone again, it ought to', async () => {
    const narrowed = await patchA({ listing: 'unlisted', open_to: 'signed-in' });
    assert(narrowed.status === 200, `narrow: ${narrowed.status} ${JSON.stringify(narrowed.body?.error)}`);
    const own = (await json(`${appPath}/legal`, aAuthed())).body.data.readiness;
    assert(own.audience === 'nobody-else' && own.recommended.length === 0 && own.missing.length === 0, `nobody else is offered it: ${JSON.stringify(own)}`);
    assert(/Nobody but its owner/.test(own.reason), `the reason says why: ${own.reason}`);
    // The data map read says the same to the page that shows "no privacy notice yet": the owner
    // reads the map of their unlisted app, and no notice is recommended for it. Seen red on the
    // read that did not carry the field (the page then said it for every app without a notice).
    const mapPath = `/v1/datamap/apps/${ownerAName}/${FILE}`;
    const ownMap = await json(mapPath, aAuthed());
    assert(ownMap.status === 200 && ownMap.body.data.privacy_notice_recommended === false, `no notice recommended for it: ${ownMap.status} ${JSON.stringify(ownMap.body?.data?.privacy_notice_recommended)}`);
    // Nobody else reads the map of an unlisted app: the 404 of an app that does not exist.
    const strangerMap = await json(mapPath);
    assert(strangerMap.status === 404, `a caller with no token gets 404: ${strangerMap.status}`);
    // The publish answer carries no line about legal pages for it.
    const again = await json('/v1/apps', aAuthed({
        method: 'POST',
        body: JSON.stringify({ filename: FILE, content: b64(HTML_V1), name: 'Legal Shop', description: 'a shop', category: 'utility', tags: ['demo'], roadmap: 'No change to the page.' }),
    }));
    assert(again.status === 201 && again.body.data?.next_steps?.legal_pages === undefined, `no legal line in the publish answer: ${again.status} ${JSON.stringify(again.body?.data?.next_steps?.legal_pages ?? again.body?.error)}`);
    const widened = await patchA({ listing: 'listed', open_to: 'anyone' });
    assert(widened.status === 200, `widen: ${widened.status} ${JSON.stringify(widened.body?.error)}`);
    const all = (await json(`${appPath}/legal`, aAuthed())).body.data.readiness;
    assert(all.audience === 'public' && JSON.stringify(all.missing) === '["terms","privacy","accessibility"]', `listed for everyone, the three are recommended: ${JSON.stringify(all)}`);
    const openMap = await json(`/v1/datamap/apps/${ownerAName}/${FILE}`);
    assert(openMap.status === 200 && openMap.body.data.privacy_notice_recommended === true, `listed for everyone, a notice is recommended: ${openMap.status} ${JSON.stringify(openMap.body?.data?.privacy_notice_recommended)}`);
});

await test('Terms as markdown: rendered, escaped, named after whose page it is', async () => {
    const { status, body } = await patchA({ legal: { terms: { format: 'markdown', content: TERMS_MD } } });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.legal.terms.format === 'markdown' && body.data.legal.terms.size > 0, 'state carries format and size');
    assert(body.data.legal.terms.content === undefined, 'state carries no content');
    assert(/Terms of use published/.test(body.data.note), `note: ${body.data.note}`);
    assert(JSON.stringify(body.data.legal_readiness.missing) === '["privacy","accessibility"]', 'privacy and the statement still missing');
    const p = await page('terms');
    assert(p.status === 200, `page status ${p.status}`);
    assert(p.headers.get('content-type')?.includes('text/html') === true, 'html');
    assert(!!p.headers.get('content-security-policy'), 'CSP set');
    assert(p.text.includes('<h1>Terms of use</h1>') && p.text.includes('<li>No refunds after 14 days</li>'), 'rendered markdown');
    assert(!p.text.includes('<script>alert(1)</script>') && p.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'author HTML escaped');
    assert(p.text.includes(`Published by ${ownerAName} for the app "Legal Shop"`), 'says whose page it is');
    assert(p.text.includes('who answers for the app and for what this page says'), 'the app answers, not the node');
});

await test('Privacy as HTML: served verbatim under the app CSP', async () => {
    const { status } = await patchA({ legal: { privacy: { format: 'html', content: PRIVACY_HTML } } });
    assert(status === 200, `status ${status}`);
    const p = await page('privacy');
    assert(p.status === 200 && p.text === PRIVACY_HTML, 'verbatim');
    assert(!!p.headers.get('content-security-policy'), 'CSP set');
});

// A7-1. The page is the owner's own document, served on the node's own address, and an HTML page
// carries the owner's script. It runs in an opaque origin, the way the app itself does in its
// frame: the same `sandbox` flags, never allow-same-origin, whatever format the page is in.
await test('Every legal page runs sandboxed, with the app frame\'s flags and never the node\'s origin', async () => {
    const want = [...APP_FRAME_SANDBOX].sort().join(' ');
    for (const kind of ['terms', 'privacy']) {
        const p = await page(kind);
        assert(p.status === 200, `${kind}: status ${p.status}`);
        const csp = p.headers.get('content-security-policy') ?? '';
        const sandbox = csp.split(';').map(d => d.trim()).find(d => d === 'sandbox' || d.startsWith('sandbox '));
        assert(!!sandbox, `${kind}: the CSP has no sandbox directive: ${csp}`);
        const flags = sandbox!.split(/\s+/).slice(1);
        assert(!flags.includes('allow-same-origin'), `${kind}: the page must not get the node's origin: ${sandbox}`);
        assert([...flags].sort().join(' ') === want, `${kind}: the flags differ from the app frame's: ${sandbox}`);
    }
});

// Decided 2026-12-17 (security review portion 24, F-1ae89cad5c): the node's own address answers a
// url-format page as its link, never as a 302, so it is no open redirect to an address an app owner
// names. The app's own origin keeps the redirect.
await test('Support as a URL: the node answers its link, with no redirect', async () => {
    const { status } = await patchA({ legal: { support: { format: 'url', content: 'https://example.org/help' } } });
    assert(status === 200, `status ${status}`);
    const p = await page('support');
    assert(p.status === 200 && p.headers.get('location') === null, `no redirect: ${p.status} ${p.headers.get('location')}`);
    const body = JSON.parse(p.text);
    assert(body.data?.format === 'url' && body.data?.url === 'https://example.org/help' && body.data?.kind === 'support', `the link: ${p.text.slice(0, 200)}`);
    const listed = await json(`${appPath}/legal`);
    const support = JSON.stringify(listed.body).includes('https://example.org/help');
    assert(listed.status === 200 && support, `the legal list still carries the outside address: ${listed.status}`);
});

await test('Bounds: unknown kind, unknown format, http URL, empty, non-object', async () => {
    assert((await patchA({ legal: { eula: { format: 'markdown', content: 'x' } } })).status === 400, 'unknown kind');
    assert((await patchA({ legal: { terms: { format: 'pdf', content: 'x' } } })).status === 400, 'unknown format');
    assert((await patchA({ legal: { terms: { format: 'url', content: 'http://x.y' } } })).status === 400, 'http url');
    assert((await patchA({ legal: { terms: { format: 'markdown', content: '  ' } } })).status === 400, 'empty');
    assert((await patchA({ legal: 'terms' })).status === 400, 'non-object');
    assert((await patchA({ legal: {} })).status === 400, 'nothing named');
    const p = await page('eula');
    assert(p.status === 404, 'unknown kind page is 404');
});

await test('The page answers without the app\'s access code', async () => {
    assert((await patchA({ access_code: 'secret1234' })).status === 200, 'code set');
    const app = await fetch(`${BASE}${appPath}?mode=inline`, { redirect: 'manual' });
    assert(app.status === 403 && (await app.json() as any).error?.code === 'ACCESS_DENIED', `the app itself is gated: ${app.status}`);
    const p = await page('terms');
    assert(p.status === 200, `terms page open: ${p.status}`);
    assert((await patchA({ access_code: '' })).status === 200, 'code removed');
});

await test('The listing carries the state and not the content; a stranger gets no documents', async () => {
    const { body } = await json('/v1/apps?limit=200', bAuthed());
    const row = (body.data.apps as any[]).find(a => a.filename === FILE && a.owner === ownerAName);
    assert(!!row?.manifest?.legal?.terms, 'B sees that terms exist');
    assert(row.manifest.legal.terms.content === '', 'B sees no markdown content');
    assert(row.manifest.legal.support.content === 'https://example.org/help', 'a URL is public by nature');
    const asB = await json(`${appPath}/legal`, bAuthed());
    assert(asB.status === 200 && asB.body.data.documents === undefined, 'no documents for a stranger');
    assert(asB.body.data.links.some((l: any) => l.href.endsWith('/legal/terms')), 'links on the apex base');
    const anon = await json(`${appPath}/legal`);
    assert(anon.status === 200 && anon.body.data.legal.terms.format === 'markdown', 'anonymous sees the state');
});

await test('`me` in the owner slot resolves to the caller', async () => {
    const { status, body } = await json(`/v1/apps/me/${FILE}/legal`, aAuthed());
    assert(status === 200 && body.data.owner === ownerAName && typeof body.data.documents === 'object', `me: ${status}`);
    const { status: s2 } = await json(`/v1/apps/me/${FILE}/legal`);
    assert(s2 === 401, `anonymous me: ${s2}`);
});

await test('A republish carries the pages forward, and a MORSEL pacing amount makes no shop', async () => {
    const { status, body: pub } = await json('/v1/apps', aAuthed({
        method: 'POST',
        body: JSON.stringify({ filename: FILE, content: b64(HTML_V2), name: 'Legal Shop', description: 'a shop, v2', category: 'utility', tags: ['demo'], toll_morsels: 100 }),
    }));
    assert(status === 201 || status === 200, `republish status ${status}`);
    assert(pub.data?.manifest?.tollMorsels === 100, `the app carries the morsel amount: ${JSON.stringify(pub.data?.manifest?.tollMorsels)}`);
    const { body } = await json(`${appPath}/legal`, aAuthed());
    assert(body.data.legal.terms?.format === 'markdown' && body.data.legal.privacy?.format === 'html', 'pages survived the republish');
    // Morsels pace what agents push into the store and buy nothing. A morsel price is not money,
    // so it creates none of the seller's duties: the recommended set stays terms + privacy.
    assert(JSON.stringify(body.data.readiness.recommended) === '["terms","privacy","accessibility"]', `recommended after a morsel price: ${JSON.stringify(body.data.readiness.recommended)}`);
    const p = await page('terms');
    assert(p.status === 200 && p.text.includes('<h1>Terms of use</h1>'), 'terms still served after republish');
});

await test('A page an AI drafted carries its provenance record; the named reviewer lifts the visible label', async () => {
    const set = await patchA({
        legal: { refunds: { format: 'markdown', content: '# Refunds\n\nFourteen days, no questions.' } },
        ai_provenance: { level: 'ai-generated', method: 'fully-generated', human_involvement: 'none', model: 'test/model' },
    });
    assert(set.status === 200, `set status ${set.status}: ${JSON.stringify(set.body)}`);
    const provId = set.body.data.legal.refunds?.aiProvenanceId;
    assert(typeof provId === 'string' && provId.length > 0, `state carries the provenance id: ${JSON.stringify(set.body.data.legal.refunds)}`);
    const { body: log } = await json(`${appPath}/audit?limit=1`, aAuthed());
    assert(log.data.entries[0].detail?.provenance === provId, 'the audit entry names the record');

    const labelled = await page('refunds');
    assert(labelled.status === 200, `page status ${labelled.status}`);
    assert(labelled.headers.get('ai-disclosure') !== null, 'AI-Disclosure header on the page');
    assert(labelled.text.includes('<link rel="ai-provenance"'), 'machine marks on the page');
    assert(labelled.text.includes('id="aimeat-ai-label"'), 'the visible label, nobody having reviewed it');

    // The reviewer's declaration on the app reaches its pages too — the same act, the same rule
    // (Art. 50(4)). Whether the chip then disappears depends on the NODE's label policy: under
    // `light` it goes, under `strict` (this test node's default) the light "a model was involved"
    // label stays on purpose. The re-decision itself, with the chip gone, is proven in
    // test/unit/app-marks.test.ts against a light-policy config; here the page proves the reviewer
    // is served and the machine marks stay, because synthesis did happen.
    const declare = await patchA({ author: 'Maija Meikäläinen' });
    assert(declare.status === 200, `declare status ${declare.status}`);
    const reviewed = await page('refunds');
    assert(reviewed.text.includes('<link rel="ai-provenance"'), 'machine marks kept');
    assert(reviewed.text.includes('<meta name="aimeat-reviewed-by" content="Maija Meikäläinen">'), 'the reviewer named in the page head');
    assert(reviewed.text.includes('<meta name="author" content="Maija Meikäläinen">'), 'and as the author tag');
    // Under strict the chip stays, and since 2026-09-26 it says who reviewed the page instead of
    // "AI-generated" (reported from an organisation node, 2026-09-25).
    assert(reviewed.text.includes('id="aimeat-ai-label"'), 'strict keeps the chip on a public page');
    assert(reviewed.text.includes('<b>AI-drafted, reviewed by Maija Meik&#228;l&#228;inen.</b>'), 'the chip names the reviewer');
    assert(!reviewed.text.includes('<b>AI-generated</b>'), 'and no longer says AI-generated');
    assert((await patchA({ author: null })).status === 200, 'withdrawn again');
    assert(!(await page('refunds')).text.includes('aimeat-reviewed-by'), 'tags gone with the withdrawal');

    // A link is not text anybody wrote here: no record is minted for it.
    const link = await patchA({ legal: { cookies: { format: 'url', content: 'https://example.org/cookies' } } });
    assert(link.status === 200 && link.body.data.legal.cookies.aiProvenanceId === undefined, 'no record for a link');
});

console.log('\nPhase 2: the audit log');

await test('The owner reads the log: each set with kind, format, size and hash; the code never', async () => {
    assert((await patchA({ parked: true })).status === 200, 'parked');
    assert((await patchA({ parked: false })).status === 200, 'unparked');
    assert((await patchA({ forkable: true })).status === 200, 'forkable');
    const { status, body } = await json(`${appPath}/audit`, aAuthed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const entries: any[] = body.data.entries;
    assert(body.data.order === 'oldest-first' && entries.length >= 8, `entries: ${entries.length}`);
    // terms, privacy, support (Phase 1), then refunds and the cookies link (the provenance test).
    const legalSets = entries.filter(e => e.action === 'legal.set');
    assert(legalSets.length === 5, `five legal.set: ${legalSets.length}`);
    const terms = legalSets.find(e => e.detail?.kind === 'terms');
    assert(terms.detail.format === 'markdown' && terms.detail.size === Buffer.byteLength(TERMS_MD) && /^[0-9a-f]{16}$/.test(terms.detail.sha256), `terms detail: ${JSON.stringify(terms.detail)}`);
    assert(terms.by === `${ownerAName}@${NODE_ID}`, `by the owner GHII: ${terms.by}`);
    assert(entries.some(e => e.action === 'access_code.set') && entries.some(e => e.action === 'access_code.cleared'), 'access code events');
    assert(!JSON.stringify(entries).includes('secret1234'), 'the code itself is never logged');
    assert(entries.some(e => e.action === 'parked') && entries.some(e => e.action === 'unparked') && entries.some(e => e.action === 'forkable' && e.detail?.on === true), 'park/fork events');
});

await test('?limit=N is newest first', async () => {
    const { body } = await json(`${appPath}/audit?limit=2`, aAuthed());
    assert(body.data.order === 'newest-first' && body.data.entries.length === 2, 'two newest');
    assert(body.data.entries[0].action === 'forkable', `newest is forkable: ${body.data.entries[0].action}`);
    assert(body.data.total >= 8, 'total is the whole log');
});

await test('An agent in the owner\'s name reads and writes; its writes carry its GAII', async () => {
    const w = await json(`/v1/apps/${FILE}`, agentAuthed({ method: 'PATCH', body: JSON.stringify({ legal: { cookies: { format: 'markdown', content: '# Cookies\n\nNone.' } } }) }));
    assert(w.status === 200, `agent write: ${w.status} ${JSON.stringify(w.body)}`);
    const { status, body } = await json(`/v1/apps/me/${FILE}/audit?limit=1`, agentAuthed());
    assert(status === 200, `agent read: ${status}`);
    assert(body.data.entries[0].action === 'legal.set' && body.data.entries[0].detail.kind === 'cookies' && body.data.entries[0].by === agentGaii, `by the agent: ${JSON.stringify(body.data.entries[0])}`);
});

await test('A stranger and an anonymous reader get no log', async () => {
    assert((await json(`${appPath}/audit`, bAuthed())).status === 404, 'stranger 404');
    // The address is written out, so the refusal is read as this route's own (check:denial-coverage).
    assert((await json(`/v1/apps/${ownerAName}/${FILE}/audit`)).status === 401, 'anonymous 401');
});

await test('Removing a page takes it down and is logged', async () => {
    const { status, body } = await patchA({ legal: { terms: null } });
    assert(status === 200 && body.data.legal.terms === undefined, `removed: ${status}`);
    assert(/Terms of use removed/.test(body.data.note), `note: ${body.data.note}`);
    assert((await page('terms')).status === 404, 'terms page gone');
    const { body: log } = await json(`${appPath}/audit?limit=1`, aAuthed());
    assert(log.data.entries[0].action === 'legal.cleared' && log.data.entries[0].detail.kind === 'terms', 'cleared logged');
    const again = await patchA({ legal: { terms: null } });
    assert(again.status === 200 && /Nothing changed/.test(again.body.data.note), 'removing twice is not a change');
});

await test('Owner B cannot write A\'s pages (404)', async () => {
    const { status } = await json(`/v1/apps/${FILE}`, bAuthed({ method: 'PATCH', body: JSON.stringify({ legal: { terms: { format: 'markdown', content: 'x' } } }) }));
    assert(status === 404, `status ${status}`);
});

// REFUSE BEFORE THE FIRST WRITE (508c32904067). Declaring how a page was made takes
// provenance:write, and the legal block is read last: an agent holding app:write and not that
// renamed the app, parked it and set its access code, and only then answered 403.
await test('An agent that may not declare provenance is refused before anything in its PATCH lands', async () => {
    const reg = await json('/v1/agents', aAuthed({
        method: 'POST',
        body: JSON.stringify({ name: 'legalnoprov', owner: ownerAName, capabilities: ['actions'], scopes: ['app:read', 'app:write'], model: 'test-model' }),
    }));
    assert(reg.status === 201, `register: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const timestamp = new Date().toISOString();
    const signature = await signMsg(reg.body.data.private_key, gaii + timestamp);
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature }) });
    assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);
    const narrow = bearer(tok.body.data.token as string);

    const logTotal = async () => (await json(`${appPath}/audit?limit=1`, aAuthed())).body.data.total as number;
    const nameNow = async () => {
        const list = await json('/v1/apps?own=true&limit=200', aAuthed());
        return (list.body.data.apps as Array<Record<string, any>>).find(a => a.filename === FILE)?.manifest?.name as string;
    };
    const [totalBefore, nameBefore] = [await logTotal(), await nameNow()];
    const r = await json(`/v1/apps/${FILE}`, narrow({ method: 'PATCH', body: JSON.stringify({
        name: 'Renamed by a refused call', parked: true, access_code: 'refused1234',
        legal: { imprint: { format: 'markdown', content: '# Imprint\n\nShop Oy, Helsinki.' } },
        ai_provenance: { level: 'ai-generated', method: 'fully-generated', human_involvement: 'none', model: 'test/model' },
    }) }));
    assert(r.status === 403 && /provenance:write/.test(String(r.body.error?.message)), `the declaration is refused by its scope: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(await nameNow() === nameBefore, 'the name did not change');
    assert(await logTotal() === totalBefore, 'nothing reached the audit log: no rename, no park, no code');
    assert((await page('imprint')).status === 404, 'and no imprint page');

    // Without the declaration the same agent sets the page, stamped as the node saw it written.
    const plain = await json(`/v1/apps/${FILE}`, narrow({ method: 'PATCH', body: JSON.stringify({ legal: { imprint: { format: 'markdown', content: '# Imprint\n\nShop Oy, Helsinki.' } } }) }));
    assert(plain.status === 200, `an undeclared page is the agent's to set: ${plain.status} ${JSON.stringify(plain.body?.error)}`);
});

console.log('\nPhase 3: keeping the log: the archive and the owner\'s limit');

await test('Archive before a date moves the older entries into their year; the log reads them back and nothing is lost', async () => {
    const before = await json(`${appPath}/audit`, aAuthed());
    const total = before.body.data.total as number;
    assert(before.body.data.keep?.keep === 0 && Array.isArray(before.body.data.archives) && before.body.data.archives.length === 0,
        `keeps all, no archive yet: ${JSON.stringify({ keep: before.body.data.keep, archives: before.body.data.archives })}`);
    const cut = new Date(Date.now() + 60_000).toISOString();
    const moved = await json(`${appPath}/audit/archive`, aAuthed({ method: 'POST', body: JSON.stringify({ before: cut }) }));
    assert(moved.status === 200 && moved.body.data.moved === total, `moved every entry: ${moved.status} ${JSON.stringify(moved.body?.error ?? moved.body.data)}`);
    const after = await json(`${appPath}/audit`, aAuthed());
    const year = new Date().toISOString().slice(0, 4);
    assert(after.body.data.total === 0 && after.body.data.archives.length === 1 && after.body.data.archives[0].year === year && after.body.data.archives[0].entries === total,
        `the active log is empty and the year holds them: ${JSON.stringify(after.body.data.archives)}`);
    const read = await json(`${appPath}/audit?archive=${year}`, aAuthed());
    assert(read.status === 200 && read.body.data.entries.length === total && read.body.data.entries.some((e: any) => e.action === 'legal.set'),
        `the year reads back: ${read.status} ${read.body.data?.entries?.length}`);
    assert((await patchA({ forkable: false })).status === 200, 'a new change');
    const fresh = await json(`${appPath}/audit`, aAuthed());
    assert(fresh.body.data.total === 1 && fresh.body.data.entries[0].action === 'forkable', 'a new entry lands in the active log');
});

await test('The archive refuses a bad date, a stranger and an anonymous caller; a year must be a year', async () => {
    const bad = await json(`${appPath}/audit/archive`, aAuthed({ method: 'POST', body: JSON.stringify({ before: 'yesterday' }) }));
    assert(bad.status === 400 && bad.body.error.code === 'INVALID_INPUT', `a date that is not one: ${bad.status}`);
    const stranger = await json(`${appPath}/audit/archive`, bAuthed({ method: 'POST', body: JSON.stringify({ before: new Date().toISOString() }) }));
    assert(stranger.status === 404, `a stranger archived: ${stranger.status}`);
    const anon = await json(`${appPath}/audit/archive`, { method: 'POST', body: JSON.stringify({ before: new Date().toISOString() }) });
    assert(anon.status === 401, `anonymous: ${anon.status}`);
    const year = await json(`${appPath}/audit?archive=nineteen`, aAuthed());
    assert(year.status === 400, `a year that is not one: ${year.status}`);
});

await test('The owner\'s limit keeps the newest N across the archive and the log, and "all" deletes nothing again', async () => {
    const start = await json('/v1/audit/apps/settings', aAuthed());
    assert(start.status === 200 && start.body.data.keep === 0 && start.body.data.source === 'node', `default keeps all: ${JSON.stringify(start.body?.data ?? start.body?.error)}`);
    for (const on of [true, false, true]) assert((await patchA({ forkable: on })).status === 200, 'more changes');
    const archivedBefore = (await json(`${appPath}/audit`, aAuthed())).body.data.archives[0].entries as number;
    const set = await json('/v1/audit/apps/settings', aAuthed({ method: 'PUT', body: JSON.stringify({ keep: 3 }) }));
    assert(set.status === 200 && set.body.data.keep === 3 && set.body.data.source === 'owner' && set.body.data.deleted === archivedBefore + 1,
        `limit set and applied: ${JSON.stringify(set.body?.data ?? set.body?.error)}`);
    const log = await json(`${appPath}/audit`, aAuthed());
    assert(log.body.data.total === 3 && log.body.data.archives.length === 0, `three newest left, no archive: ${log.body.data.total} ${JSON.stringify(log.body.data.archives)}`);
    assert((await patchA({ forkable: false })).status === 200, 'one more');
    assert((await json(`${appPath}/audit`, aAuthed())).body.data.total === 3, 'a new entry keeps the log at three');
    const all = await json('/v1/audit/apps/settings', aAuthed({ method: 'PUT', body: JSON.stringify({ keep: 'all' }) }));
    assert(all.status === 200 && all.body.data.keep === 0 && all.body.data.deleted === 0, `back to all: ${JSON.stringify(all.body?.data)}`);
    assert((await patchA({ forkable: true })).status === 200, 'another');
    assert((await json(`${appPath}/audit`, aAuthed())).body.data.total === 4, 'and the log grows again');
    const silly = await json('/v1/audit/apps/settings', aAuthed({ method: 'PUT', body: JSON.stringify({ keep: -2 }) }));
    assert(silly.status === 400, `a negative limit: ${silly.status}`);
    const theirs = await json('/v1/audit/apps/settings', bAuthed());
    assert(theirs.status === 200 && theirs.body.data.keep === 0, 'another owner has their own setting');
});

await test('An agent in the owner\'s name reads the setting, archives and keeps all, but cannot set a limit that deletes', async () => {
    const read = await json('/v1/audit/apps/settings', agentAuthed());
    assert(read.status === 200 && read.body.data.keep === 0, `the agent reads: ${read.status} ${JSON.stringify(read.body?.data ?? read.body?.error)}`);
    const totalBefore = (await json(`${appPath}/audit`, aAuthed())).body.data.total as number;
    const limit = await json('/v1/audit/apps/settings', agentAuthed({ method: 'PUT', body: JSON.stringify({ keep: 1 }) }));
    assert(limit.status === 403 && limit.body.error.code === 'OWNER_ONLY', `an agent set a limit: ${limit.status} ${JSON.stringify(limit.body?.error)}`);
    assert((await json(`${appPath}/audit`, aAuthed())).body.data.total === totalBefore, 'and nothing was deleted');
    const all = await json('/v1/audit/apps/settings', agentAuthed({ method: 'PUT', body: JSON.stringify({ keep: 'all' }) }));
    assert(all.status === 200 && all.body.data.deleted === 0, `keeping all is the agent's to set: ${all.status}`);
    const moved = await json(`/v1/apps/me/${FILE}/audit/archive`, agentAuthed({ method: 'POST', body: JSON.stringify({ before: new Date(Date.now() + 60_000).toISOString() }) }));
    assert(moved.status === 200 && moved.body.data.moved === totalBefore, `the agent archives through me: ${moved.status} ${JSON.stringify(moved.body?.error ?? moved.body.data)}`);
});

console.log('\nPhase 4: the record behind a legal page resolves for the people the page is served to');

// aiprov D3. The page sent `Link: <…/v1/provenance/:id>; rel="ai-provenance"` and its label linked
// the same record, but the record's id lived only in the app manifest, which the visibility rule
// never read: every third party who followed the link got 404. The page is served to anyone while
// the app is not operator-hidden, access code or not, so the record resolves for them as long.
await test('An AI-drafted legal page\'s record resolves anonymously, behind an access code too, and goes back to 404 with the page', async () => {
    const content = '# Accessibility\n\nWe test with a screen reader every release.';
    assert((await patchA({ access_code: 'phase4code1' })).status === 200, 'code set');
    const set = await patchA({
        legal: { accessibility: { format: 'markdown', content } },
        ai_provenance: { level: 'ai-generated', method: 'fully-generated', human_involvement: 'none', model: 'test/model' },
    });
    assert(set.status === 200, `set status ${set.status}: ${JSON.stringify(set.body)}`);
    const provId = set.body.data.legal.accessibility?.aiProvenanceId as string;
    assert(typeof provId === 'string' && provId.length > 0, `the page carries a record: ${JSON.stringify(set.body.data.legal.accessibility)}`);
    const served = await page('accessibility');
    assert(served.status === 200 && (served.headers.get('link') ?? '').includes(`/v1/provenance/${provId}`), `the page links its record: ${served.headers.get('link')}`);

    const anon = await json(`/v1/provenance/${provId}`);
    assert(anon.status === 200, `the record behind a served page resolves for anyone: ${anon.status} ${JSON.stringify(anon.body?.error)}`);
    const hash = createHash('sha256').update(content, 'utf8').digest('hex');
    const byHash = await json(`/v1/provenance/by-hash/${hash}`);
    assert(byHash.status === 200 && (byHash.body.data.records ?? []).some((r: any) => r.id === provId),
        `the detection lookup finds it: ${JSON.stringify(byHash.body?.data ?? byHash.body?.error)}`);

    // FAILURE MODE: the page is removed, nothing public points at the record, and it answers the one
    // 404 every non-public record answers.
    assert((await patchA({ legal: { accessibility: null } })).status === 200, 'page removed');
    const gone = await json(`/v1/provenance/${provId}`);
    assert(gone.status === 404, `a removed page's record is private again: ${gone.status}`);
    assert((await patchA({ access_code: '' })).status === 200, 'code removed');
});

console.log('\nPhase 6: The accessibility statement from facts');

const today = new Date().toISOString().slice(0, 10);
const statementOf = async () => (await json(`${appPath}/legal`)).body?.data?.legal?.accessibility ?? null;

await test('A statement with no way to report a barrier is refused, and nothing is written', async () => {
    assert((await patchA({ legal: { support: null, accessibility: null } })).status === 200, 'support and statement cleared');
    const refused = await patchA({ legal: { accessibility: { format: 'statement', conformance: 'partial', checked: today, limitations: ['x'] } } });
    assert(refused.status === 400 && /contact/.test(JSON.stringify(refused.body?.error)), `refused: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    assert((await statementOf()) === null, 'no page after the refusal');
    const badFact = await patchA({ legal: { accessibility: { format: 'statement', conformance: 'mostly', checked: today, contact: 'help@example.org' } } });
    assert(badFact.status === 400 && /conformance/.test(JSON.stringify(badFact.body?.error)), `a wrong fact is named: ${JSON.stringify(badFact.body?.error)}`);
    const wrongKind = await patchA({ legal: { terms: { format: 'statement', conformance: 'full', checked: today, contact: 'help@example.org' } } });
    assert(wrongKind.status === 400, `statement is for the accessibility page only: ${wrongKind.status}`);
});

await test('The owner sets the facts over REST; anyone reads them and the Finnish page the node wrote', async () => {
    const set = await patchA({ legal: { accessibility: {
        format: 'statement', conformance: 'partial', checked: today, language: 'fi', contact: 'help@example.org',
        limitations: ['Karttaa ei voi käyttää näppäimistöllä; sen alla oleva lista näyttää samat paikat.'],
    } } });
    assert(set.status === 200, `set: ${set.status} ${JSON.stringify(set.body?.error)}`);
    const facts = (await statementOf())?.statement;
    assert(facts?.conformance === 'partial' && facts?.checked === today && facts?.language === 'fi' && facts?.method === 'self',
        `an anonymous reader reads the facts: ${JSON.stringify(facts)}`);
    const served = await page('accessibility');
    assert(served.status === 200, `page ${served.status}`);
    assert(served.text.includes('<html lang="fi">') && served.text.includes('<h1>Saavutettavuusseloste</h1>'), 'the frame speaks Finnish');
    assert(served.text.includes('Karttaa ei voi käyttää näppäimistöllä') && served.text.includes('mailto:help@example.org'),
        'the page lists the limitation and the contact');
    assert(!served.text.includes('Published by'), 'no English frame line on a Finnish statement');
});

await test('A\'s agent sets it on the node MCP and through the CLI handler run as itself', async () => {
    const agent = await makeAgent(BASE, { name: ownerAName, token: aToken }, ['app:write']);
    const session = await openSession(BASE, agent.token, 'e2e-app-legal-statement');
    const viaMcp = await callTool(session, 'aimeat_app_manage', {
        action: 'legal', filename: FILE, kind: 'accessibility', format: 'statement',
        conformance: 'full', checked: today, language: 'es', contact: 'https://example.org/barrera',
    });
    assert(!viaMcp.isError, `MCP set: ${viaMcp.text.slice(0, 300)}`);
    const afterMcp = (await statementOf())?.statement;
    assert(afterMcp?.conformance === 'full' && afterMcp?.language === 'es', `read back after MCP: ${JSON.stringify(afterMcp)}`);
    assert((await page('accessibility')).text.includes('<h1>Declaración de accesibilidad</h1>'), 'the page is Spanish');

    const cli = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_app_manage');
    assert(!!cli, 'aimeat_app_manage is in the CLI dispatch table');
    await cli!.handler({ client: new AimeatClient(BASE, agent.token), config: {} as never, agentPath: 'e2e' }, {
        action: 'legal', filename: FILE, kind: 'accessibility', format: 'statement',
        conformance: 'none', checked: today, method: 'outside', language: 'en', contact: 'help@example.org',
        limitations: ['The game board has no keyboard controls yet.'],
    });
    const afterCli = (await statementOf())?.statement;
    assert(afterCli?.conformance === 'none' && afterCli?.method === 'outside' && afterCli?.language === 'en', `read back after the CLI: ${JSON.stringify(afterCli)}`);
});

await test('Owner B\'s agent cannot set A\'s statement, and A\'s stays as it was', async () => {
    const bAgent = await makeAgent(BASE, { name: ownerBName, token: bToken }, ['app:write']);
    const s = await openSession(BASE, bAgent.token, 'e2e-app-legal-stranger');
    const other = await callTool(s, 'aimeat_app_manage', {
        action: 'legal', filename: FILE, kind: 'accessibility', format: 'statement', conformance: 'full', checked: today, contact: 'help@example.org',
    });
    assert(other.isError, `the stranger was refused: ${other.text.slice(0, 200)}`);
    assert((await json(`/v1/apps/${FILE}`, bAuthed({ method: 'PATCH', body: JSON.stringify({ legal: { accessibility: { format: 'statement', conformance: 'full', checked: today, contact: 'help@example.org' } } }) }))).status === 404,
        'B\'s REST PATCH finds no such app');
    assert((await statementOf())?.statement?.conformance === 'none', 'A\'s statement is unchanged');
    assert((await patchA({ legal: { accessibility: null } })).status === 200, 'statement removed');
});

console.log('\nCleanup');
await test('Delete the app', async () => {
    const { status } = await json(`/v1/apps/${FILE}`, aAuthed({ method: 'DELETE' }));
    assert(status === 200, `delete status ${status}`);
    assert((await fetch(`${BASE}/v1/apps/${ownerAName}/${FILE}`)).status === 404, 'the deleted app is still served');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
