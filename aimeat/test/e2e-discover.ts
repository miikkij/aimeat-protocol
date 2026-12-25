/**
 * @file e2e-discover.ts
 * @description E2E for the master directory — unified cross-domain discovery (GET /v1/discover and
 *   GET /v1/discover/facets). Covers: classification across domains (knowledge / research / workflow /
 *   memory) from one owner query; type + tag filters; map-mode facet counts; entry mode q-search;
 *   public-scope cross-owner isolation (private content never leaks); failure modes (own-without-auth
 *   → 401, scope=shared → 501); and the ratified agent read-scope rule (§11.3) — an agent WITHOUT
 *   `memory:read` does NOT see the owner's private content, an agent WITH it does.
 * @version-history
 *   2026-12-25 — Whether the node mints anonymous sessions is asked first, and each answer has its assertion.
 *   v0.5.0 — 2026-12-23 — A sentence that names nothing finds the app, the skill and the agent; scope=all and its left_out.
 *   v0.4.3 — 2026-12-08 — The workflow definition is saved with PUT /v1/workflows/:id, as no memory route writes a
 *     `workflows.` key any more (security review of workflow pipelines L2); what discovery is asserted to do is unchanged.
 *   v0.4.2 — 2026-11-15 — Audit L044: after approval the shared facet counts the document.
 *   v0.4.1 — 2026-10-30 — The public-scope isolation test finds A's public note and package and misses
 *     the private note by their words: the 23 seeded ornaments landed after them and filled the
 *     no-query listing.
 *   2026-10-25 — scope=shared asks organism:read of an agent on REST and MCP; an agent holding it or
 *     '*' still sees the shared record (secaudit2026oct22, discover-shared-scope-skips-organism-read).
 *   v0.4.0 — 2026-10-20 — The own scope asks the organism read rule: an agent that a 'listed' organism
 *     does not admit sees none of its records on GET /v1/discover or MCP aimeat_discover; a listed
 *     agent and the owner in person still do (secaudit 2026-10, the v57 shape).
 *   v0.3.0 — 2026-10-20 — The §11.3 pair asserted the hole: "an agent WITH memory:read sees the full
 *     owner set" required a private owner record to reach a `memory:read` agent, which the 2026-10-15
 *     ruling (memory:read-as-owner, services/owner-scope-read.ts) took away from every direct memory
 *     read. It now asserts the owner-visibility record is seen and the private one is not, with
 *     memory:read-as-owner as the positive control. Added: an ecosystem app with the default scopes
 *     gets no owner record, and an agent's discovery of produced material carries its own tasks only,
 *     never a sibling agent's (secaudit 2026-10).
 *   v0.2.2 — 2026-10-16 — A refused token is answered 401 INVALID_TOKEN on this public route; a request
 *     with no token stays public (QA audit F1-01).
 *   v0.2.1 — 2026-10-11 — The priced tool has a money price; its morsel price asserted the old model, where a morsel amount was a price.
 *   v0.2.0 — 2026-09-13 — Setup no longer matched production: the workspace document was written
 *     before the manifest declaring its space, which UNDECLARED_SPACE now refuses. The manifest is written first.
 *   v0.1.0 — 2026-06-23 — Phase 1: discovery endpoint coverage (design doc 2026-06-23).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=discover

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0, failed = 0;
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
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function setupOwner(label: string) {
    const name = `disc${label}${Date.now()}`.toLowerCase();
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Disc', password: 'Discover1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Disc', password: 'Discover1234' }) }); }
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'Discover1234');
    assert(tok.status === 200 && tok.body?.data?.token, `auth/token ${tok.status}: ${JSON.stringify(tok.body)}`);
    return { name, token: tok.body.data.token as string };
}

/** Device-auth an agent for an owner with an explicit scope set; return its token + gaii. */
async function connectAgent(ownerToken: string, ownerName: string, agentName: string, scopes: string[]) {
    const da = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: agentName, owner: ownerName }) });
    assert(da.status === 200, `device-authorize ${da.status}: ${JSON.stringify(da.body)}`);
    const v = await json('/v1/agents/verify', { method: 'POST', body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes, owner_token: ownerToken }) });
    assert(v.status === 200, `verify ${v.status}: ${JSON.stringify(v.body.error ?? v.body)}`);
    const t = await json('/v1/agents/device-token', { method: 'POST', body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
    assert(t.status === 200, `device-token ${t.status}: ${JSON.stringify(t.body)}`);
    return { token: t.body.token as string, gaii: t.body.gaii as string };
}

async function putMem(token: string, key: string, value: unknown, visibility: string, tags?: string[]) {
    const r = await json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key, value, visibility, tags }) });
    assert(r.status === 200 || r.status === 201, `mem ${key} ${r.status}: ${JSON.stringify(r.body.error)}`);
}

async function discover(query: string, token?: string) {
    return json(`/v1/discover?${query}`, token ? { headers: auth(token) } : {});
}
const byId = (entries: any[], id: string) => entries.find((e: any) => e.id === id);
const hasId = (entries: any[], id: string) => entries.some((e: any) => e.id === id);

(async () => {
    console.log('\n── Master Directory: Discovery ──');

    // The mint is refused with 403 where anonymous mode is off (the production-settings lane).
    const minted = (await json('/v1/auth/anonymous', { method: 'POST' })).status;
    if (minted !== 200 && minted !== 403) throw new Error(`the anonymous mint answered ${minted}`);
    const anonymousMode = minted === 200;

    const a = await setupOwner('A');
    const stamp = Date.now();

    // Seed a spread of memory-backed content across domains.
    const K_PKG = `packages/disc-${stamp}/manifest`;          // → knowledge, segment=research
    const K_RES = `notes.research.${stamp}`;                  // → research (kind: tag)
    const K_WF = `workflows.def.wf-${stamp}`;                 // → workflow
    const K_PRIV = `personal.secret.${stamp}`;               // → memory (private)
    const K_PUB = `public.note.${stamp}`;                    // → memory (public)
    const K_OWNERVIS = `personal.foragents.${stamp}`;        // → memory (owner: what the agents may read)

    await putMem(a.token, K_PKG, { name: 'Market study', content_type: 'research', description: 'A knowledge package' }, 'public');
    await putMem(a.token, K_RES, { title: 'Field research notes', description: 'raw findings' }, 'private', ['kind:research']);
    // A workflow definition is saved through its own route: no memory route writes a `workflows.` key.
    const wf = await json(`/v1/workflows/wf-${stamp}`, { method: 'PUT', headers: auth(a.token), body: JSON.stringify({
        title: 'Nightly sync workflow', description: 'syncs things', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{ id: 'ask', description: 'Ask', required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'y', label: 'Yes' }] } } }],
    }) });
    assert(wf.status === 200, `workflow ${K_WF} ${wf.status}: ${JSON.stringify(wf.body.error)}`);
    await putMem(a.token, K_PRIV, { title: 'Secret plan', description: 'do not leak' }, 'private');
    await putMem(a.token, K_PUB, { title: 'Public announcement', description: 'hello world' }, 'public');
    await putMem(a.token, K_OWNERVIS, { title: 'For my agents', description: 'owner visibility' }, 'owner');

    // Seed table-backed domains (Phase 2): a public capability and a published app.
    const CAP_ID = `cap-${stamp}`;
    const APP_FILE = `discapp${stamp}.html`;
    const APP_ID = `${a.name}@${NODE_ID}/${APP_FILE}`;
    await test('seed: create a public capability + publish an app', async () => {
        const cap = await json('/v1/capabilities', {
            method: 'POST', headers: auth(a.token), body: JSON.stringify({
                id: CAP_ID, name: 'Summarize text', summary: 'Summarizes a blob of text',
                source: { type: 'manual', ref: 'manual', version: '1.0.0' }, callable: true,
                authRequired: 'registered', usage: 'x', whenToUse: 'x', whenNotToUse: 'x',
                visibility: 'public', status: 'active', tags: ['nlp', 'summary'],
            }),
        });
        assert(cap.status === 201, `cap ${cap.status}: ${JSON.stringify(cap.body.error)}`);
        const app = await json('/v1/apps', {
            method: 'POST', headers: auth(a.token), body: JSON.stringify({
                filename: APP_FILE,
                content: Buffer.from('<!doctype html><title>Disc App</title><h1>hi</h1>').toString('base64'),
                mime_type: 'text/html', name: 'Disc App', description: 'A discoverable app',
                version: '1.0.0', category: 'tools', tags: ['demo'],
            }),
        });
        assert(app.status === 200 || app.status === 201, `app ${app.status}: ${JSON.stringify(app.body.error)}`);
    });

    await test('own scope returns + classifies all of the owner\'s content', async () => {
        const r = await discover('scope=own&per_page=100', a.token);
        assert(r.status === 200 && r.body.ok, `status ${r.status}`);
        const e = r.body.data.entries;
        assert(byId(e, K_PKG)?.type === 'knowledge', 'pkg → knowledge');
        assert(byId(e, K_PKG)?.segment === 'research', 'pkg segment research');
        assert(byId(e, K_RES)?.type === 'research', 'kind:research → research');
        assert(byId(e, K_WF)?.type === 'workflow', 'workflows.def → workflow');
        assert(byId(e, K_PRIV)?.type === 'memory', 'private → memory');
        assert(byId(e, K_PUB)?.type === 'memory', 'public → memory');
        assert(byId(e, K_PKG)?.owner === `${a.name}@${NODE_ID}`, 'owner normalized to GHII');
    });

    // The Discover page's four corrections (2026-08-30): a document is one row, a JSON-string value
    // is read for its title, the machine's own records are marked, and a filter names every type.
    const K_BOOK = `agents.bot-${stamp}.statistics.reviews`;
    const discOrg = await json('/v1/organisms', { method: 'POST', headers: auth(a.token), body: JSON.stringify({ name: 'Disc Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'private' }) });
    assert(discOrg.status === 201, `organism ${discOrg.status}: ${JSON.stringify(discOrg.body.error)}`);
    const ORG_ID = String(discOrg.body.data.organism?.id ?? discOrg.body.data.id);
    const K_DOC = `organism.${ORG_ID}.w.ws1.docs.plans.doc1.latest`;
    const K_DOC_V1 = `organism.${ORG_ID}.w.ws1.docs.plans.doc1.version.1`;
    const K_DOC_META = `organism.${ORG_ID}.w.ws1.meta.manifest`;
    await putMem(a.token, K_BOOK, { reviews: 0 }, 'private', ['agent-statistics']);
    // The manifest first: a workspace record in a space the manifest does not declare is refused with
    // 422 UNDECLARED_SPACE, so the document and its version need docs.plans declared before they land.
    await putMem(a.token, K_DOC_META, { manifestVersion: '1.0', id: ORG_ID, name: 'Plans', kind: 'project', status: 'active', objectTypes: [{ name: 'plans', schemaRef: 'schema:doc@1', namespace: 'docs.plans', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'document' }] }, 'private');
    await putMem(a.token, K_DOC, JSON.stringify({ title: 'Titled doc', body: '# Heading\n**bold** words' }), 'private');
    await putMem(a.token, K_DOC_V1, JSON.stringify({ title: 'Titled doc', body: 'older' }), 'private');

    await test('a workspace document is one entry: its version and meta keys are not listed', async () => {
        const r = await discover('scope=own&type=document&per_page=100', a.token);
        const e = r.body.data.entries;
        assert(hasId(e, K_DOC), 'the latest key is listed');
        assert(!hasId(e, K_DOC_V1), 'the version key is not an entry');
        assert(!hasId(e, K_DOC_META), 'the meta record is not an entry');
    });

    await test('a JSON-string value is read for its title, the description is plain text, the place is named', async () => {
        const r = await discover('scope=own&type=document&per_page=100', a.token);
        const d = byId(r.body.data.entries, K_DOC);
        assert(d?.title === 'Titled doc', `title from the parsed value, got ${JSON.stringify(d?.title)}`);
        assert(!/[#*]/.test(d?.description ?? '#'), `markdown marks stripped, got ${JSON.stringify(d?.description)}`);
        assert(d?.place?.organismId === ORG_ID && d?.place?.workspaceId === 'ws1', 'place carries the organism and workspace ids');
        assert(d?.place?.workspace === 'Plans', `workspace named from its manifest, got ${JSON.stringify(d?.place?.workspace)}`);
        const f = await discover('scope=own&organism=' + ORG_ID + '&per_page=100', a.token);
        assert(f.body.data.entries.every((x: any) => x.place?.organismId === ORG_ID), 'organism filter keeps only that organism');
        assert(hasId(f.body.data.entries, K_DOC), 'organism filter keeps the document');
        assert((f.body.data.facets.places as any[]).some((x: any) => x.organismId === ORG_ID && x.count >= 1), 'places facet counts it');
    });

    await test("the machine's own records are memory with segment bookkeeping", async () => {
        const r = await discover('scope=own&type=memory&per_page=100', a.token);
        const b = byId(r.body.data.entries, K_BOOK);
        assert(b?.segment === 'bookkeeping', `agent statistics → bookkeeping, got ${JSON.stringify(b?.segment)}`);
        assert(byId(r.body.data.entries, K_PUB)?.segment === null, 'a plain note keeps no segment');
    });

    await test('designbook is an accepted type filter and a query narrows the constant sources', async () => {
        const r = await discover('scope=own&type=designbook&per_page=100', a.token);
        assert(r.status === 200, `status ${r.status}`);
        assert(r.body.data.entries.every((x: any) => x.type === 'designbook'), 'only designbook entries (or none)');
        const q = await discover('scope=public&q=zzqqxx-no-such-words&per_page=100');
        assert(q.status === 200, `status ${q.status}`);
        assert(!q.body.data.entries.some((x: any) => x.type === 'designbook' || x.type === 'template'), 'a Book part or a template answers only when the words match');
    });

    // An app's tool manifest is ONE record holding MANY tools. The directory lists the tools, because
    // a person searching for one searches for its name, not for the file that lists it.
    const TOOLS_KEY = `apps.${APP_FILE}.tools`;
    await test('seed: publish a tool manifest with a priced and a free tool', async () => {
        await putMem(a.token, TOOLS_KEY, {
            tools: [
                // A money price: a morsel amount is pacing since 2026-10-11, so only money makes it "priced".
                { name: 'probability', description: 'Rates how likely a thing is', priceMoney: { amount: 500_000, currency: 'EUR' }, action_id: 'ext:demo:probability' },
                { name: 'freebie', description: 'Costs nothing at all' },
            ],
        }, 'public');
    });

    await test('a published tool is its own entry, one per tool, not one per manifest', async () => {
        const r = await discover(`scope=own&type=tool&per_page=100`, a.token);
        assert(r.status === 200 && r.body.ok, `status ${r.status}`);
        const e = r.body.data.entries;
        const priced = byId(e, `${a.name}/${APP_FILE}#probability`);
        const free = byId(e, `${a.name}/${APP_FILE}#freebie`);
        assert(priced, `the priced tool is listed, got ids ${JSON.stringify(e.map((x: any) => x.id))}`);
        assert(free, 'the FREE tool is listed too: the directory is about use, not sale');
        assert(priced.title === 'probability', `title is the tool name, got ${priced.title}`);
        assert(priced.description === 'Rates how likely a thing is', 'description comes from the manifest');
        assert(priced.segment === `${a.name}/${APP_FILE}`, `segment is the app, got ${priced.segment}`);
        assert(priced.tags.includes('priced') && free.tags.includes('free'), 'price is legible from the tags');
    });

    // The failure this replaces: `apps.` is not a bookkeeping prefix and had no classifier pattern,
    // so the manifest did not fall out of the directory — it fell IN, raw, as type `memory`.
    await test('the manifest itself is NOT listed as a raw memory record', async () => {
        const r = await discover('scope=own&per_page=100', a.token);
        const e = r.body.data.entries;
        assert(!hasId(e, TOOLS_KEY), `the manifest key must not be an entry of its own, got ${JSON.stringify(byId(e, TOOLS_KEY))}`);
        const mem = await discover('scope=own&type=memory&per_page=100', a.token);
        assert(!hasId(mem.body.data.entries, TOOLS_KEY), 'and it is not a memory entry either');
    });

    await test('another owner sees a public tool, and a query narrows tools like anything else', async () => {
        const pub = await discover('scope=public&type=tool&per_page=100');
        assert(hasId(pub.body.data.entries, `${a.name}/${APP_FILE}#probability`), 'a public tool is public');
        const q = await discover('scope=own&type=tool&q=zzqqxx-no-such-words&per_page=100', a.token);
        assert(q.body.data.entries.length === 0, 'a tool answers only when the words match');
    });

    await test('type filter narrows to one domain', async () => {
        const r = await discover('scope=own&type=knowledge&per_page=100', a.token);
        const e = r.body.data.entries;
        assert(e.every((x: any) => x.type === 'knowledge'), 'only knowledge');
        assert(hasId(e, K_PKG), 'includes the package');
    });

    await test('tag filter (ALL-match) narrows by tag', async () => {
        const r = await discover('scope=own&tags=kind:research&per_page=100', a.token);
        const e = r.body.data.entries;
        assert(hasId(e, K_RES), 'research note present');
        assert(!hasId(e, K_WF), 'workflow (untagged) absent');
    });

    await test('q-search finds by free text', async () => {
        const r = await discover('scope=own&q=Nightly&per_page=100', a.token);
        const e = r.body.data.entries;
        assert(hasId(e, K_WF), 'workflow found by q=Nightly');
    });

    await test('table sources surface capability + app, classified', async () => {
        const r = await discover('scope=own&per_page=100', a.token);
        const e = r.body.data.entries;
        assert(byId(e, CAP_ID)?.type === 'capability', 'capability classified');
        assert(byId(e, CAP_ID)?.segment === 'manual', 'capability segment = source type');
        assert(byId(e, APP_ID)?.type === 'app', 'app classified');
        assert(byId(e, APP_ID)?.segment === 'tools', 'app segment = category');
    });

    await test('type filter spans table + memory sources uniformly', async () => {
        const caps = await discover('scope=own&type=capability&per_page=100', a.token);
        assert(caps.body.data.entries.every((x: any) => x.type === 'capability'), 'only capabilities');
        assert(hasId(caps.body.data.entries, CAP_ID), 'capability present');
        const apps = await discover('scope=own&type=app&per_page=100', a.token);
        assert(hasId(apps.body.data.entries, APP_ID), 'app present');
    });

    await test('q-search constrains table sources too (not just memory)', async () => {
        // A query that matches nothing must NOT return the seeded capability/app (regression: table
        // sources used to ignore q and return everything).
        const none = await discover('scope=own&q=zzqxnomatch9999&per_page=100', a.token);
        assert(!hasId(none.body.data.entries, CAP_ID), 'capability excluded by non-matching q');
        assert(!hasId(none.body.data.entries, APP_ID), 'app excluded by non-matching q');
        // A query matching the capability name returns it.
        const hit = await discover('scope=own&q=Summarize&per_page=100', a.token);
        assert(hasId(hit.body.data.entries, CAP_ID), 'capability found by matching q');
    });

    await test('map mode returns facet counts without entries', async () => {
        const r = await json('/v1/discover/facets?scope=own', { headers: auth(a.token) });
        assert(r.status === 200 && r.body.ok, `status ${r.status}`);
        assert(r.body.data.entries === undefined, 'no entries in map mode');
        const t = r.body.data.types as any[];
        assert(t.find(x => x.value === 'knowledge')?.count >= 1, 'knowledge counted');
        assert(t.find(x => x.value === 'workflow')?.count >= 1, 'workflow counted');
        assert(r.body.data.total >= 5, 'total counted');
    });

    await test('public scope shows another owner\'s public content but NOT private', async () => {
        const b = await setupOwner('B');
        const r = await discover('scope=public&per_page=100', b.token);
        assert(r.status === 200, `status ${r.status}`);
        const e = r.body.data.entries;
        // The memory records are asked for by their words: with no query the public listing takes the
        // newest records node-wide, and the node seeds its Design Book shelf (past 70 public parts)
        // while this suite runs, so those land after A's note and fill that listing first.
        const note = await discover('scope=public&q=announcement&per_page=100', b.token);
        assert(hasId(note.body.data.entries, K_PUB), 'A\'s public note visible');
        const pkg = await discover('scope=public&q=Market&per_page=100', b.token);
        assert(hasId(pkg.body.data.entries, K_PKG), 'A\'s public package visible');
        const secret = await discover('scope=public&q=Secret&per_page=100', b.token);
        assert(!hasId(secret.body.data.entries, K_PRIV), 'A\'s private secret NOT found by its words');
        assert(hasId(e, CAP_ID), 'A\'s public capability visible');
        assert(hasId(e, APP_ID), 'A\'s published app visible');
        assert(!hasId(e, K_PRIV), 'A\'s private secret NOT leaked');
        assert(!hasId(e, K_RES), 'A\'s private research NOT leaked');
    });

    // ── Failure modes ──
    await test('scope=own without a real owner session → 401, or (anon node) no private leak', async () => {
        const r = await discover('scope=own');
        // Non-anonymous node: 401. Anonymous test node: optionalAuth injects a self-scoped anon
        // agent, so the call succeeds but must still never expose another owner's private content.
        if (!anonymousMode) {
            assert(r.status === 401 && r.body.error?.code === 'UNAUTHORIZED', `expected 401 UNAUTHORIZED, got ${r.status} ${JSON.stringify(r.body.error)}`);
            return;
        }
        assert(r.status === 200, `the anonymous agent reads its own, got ${r.status}`);
        assert(!hasId(r.body.data.entries, K_PRIV), 'anon own-scope must not leak A\'s private');
        assert(!hasId(r.body.data.entries, K_RES), 'anon own-scope must not leak A\'s private research');
    });

    // QA audit F1-01: a token the node refuses is answered 401 on this public route too, whether the
    // node runs anonymous mode or not. It used to be served as no credential: scope 'own' for the
    // shared anonymous owner, or the public view, with nothing to say the token was dead.
    await test('a refused token → 401 INVALID_TOKEN, not the public or anonymous view', async () => {
        for (const bad of ['garbage.not.ajwt', 'aimeat_pat_0000000000000000000000000000000000000000']) {
            const r = await discover('scope=public', bad);
            assert(r.status === 401 && r.body.error?.code === 'INVALID_TOKEN', `${bad.slice(0, 12)}…: expected 401 INVALID_TOKEN, got ${r.status} ${JSON.stringify(r.body.error ?? r.body.data?.scope)}`);
        }
        const none = await discover('scope=public');
        assert(none.status === 200, `no token stays public: ${none.status}`);
    });

    await test('invalid scope → 400', async () => {
        const r = await discover('scope=bogus', a.token);
        assert(r.status === 400, `expected 400, got ${r.status}`);
    });

    await test('anonymous defaults to public scope', async () => {
        const r = await discover('per_page=100');
        assert(r.status === 200, `status ${r.status}`);
        assert(!hasId(r.body.data.entries, K_PRIV), 'no private leak for anon');
    });

    // ── §11.3 agent read-scope rule (security-sensitive) ──
    await test('agent WITHOUT memory:read does NOT see owner private content', async () => {
        const ag = await connectAgent(a.token, a.name, `lowbot${stamp}`, ['catalogue:read']);
        const r = await discover('scope=own&per_page=100', ag.token);
        assert(r.status === 200, `status ${r.status}`);
        assert(!hasId(r.body.data.entries, K_PRIV), 'low-scope agent must NOT see owner private memory');
        assert(!hasId(r.body.data.entries, K_RES), 'low-scope agent must NOT see owner private research');
    });

    // Until 2026-10-20 this test required the owner's PRIVATE record to reach a `memory:read` agent.
    // That was the hole: reading another same-owner identity's private records costs its own word,
    // memory:read-as-owner (the 2026-10-15 ruling, services/owner/scope-read.ts), which GET
    // /v1/memory/:key, GET /v1/memory and GET /v1/memory/search have enforced since. Discovery, which
    // the MCP aimeat_discover tool shares, handed them over with a 240-character excerpt of the value.
    await test('agent WITH memory:read sees the full owner set, PRIVATE records excepted (2026-10-15 ruling)', async () => {
        const ag = await connectAgent(a.token, a.name, `readbot${stamp}`, ['memory:read', 'catalogue:read']);
        const r = await discover('scope=own&per_page=100', ag.token);
        assert(r.status === 200, `status ${r.status}`);
        assert(hasId(r.body.data.entries, K_OWNERVIS), 'read-scoped agent sees the owner-visibility record (the fan-out works)');
        assert(hasId(r.body.data.entries, K_PUB), 'and the public one');
        assert(!hasId(r.body.data.entries, K_PRIV), 'but NOT the owner\'s private record');
        assert(!hasId(r.body.data.entries, K_RES), 'and not the owner\'s private research');
    });

    await test('agent WITH memory:read-as-owner sees the owner\'s private records', async () => {
        const ag = await connectAgent(a.token, a.name, `asownerbot${stamp}`, ['memory:read', 'memory:read-as-owner']);
        const r = await discover('scope=own&per_page=100', ag.token);
        assert(r.status === 200, `status ${r.status}`);
        assert(hasId(r.body.data.entries, K_PRIV), 'memory:read-as-owner reads the private record');
        assert(hasId(r.body.data.entries, K_OWNERVIS), 'and the owner-visibility one');
    });

    await test('the owner in person still sees every one of their records', async () => {
        const r = await discover('scope=own&per_page=100', a.token);
        assert(hasId(r.body.data.entries, K_PRIV) && hasId(r.body.data.entries, K_OWNERVIS) && hasId(r.body.data.entries, K_RES),
            'the owner reads everything in their own account');
    });

    // An ecosystem app (GEAI) is fenced to the data areas its owner granted (ecoMayReadKey). The
    // owner-wide identity set walked around that fence: an app approved with the node's default
    // scopes, memory:read among them, listed the owner's private records with an excerpt of each
    // value, while the direct read of the same key answered 404 (secaudit 2026-10).
    await test('an ecosystem app with the default scopes and no data areas sees no owner record', async () => {
        const hello = await json('/v1/ecosystem-apps/hello', {
            method: 'POST',
            body: JSON.stringify({
                owner: a.name, app: 'discoeco', display_name: 'Disc Eco',
                public_key: 'e2e-discover-eco-pinned-key',
                scopes: ['memory:read', 'memory:write', 'organism:read'],
            }),
        });
        assert(hello.status === 200, `hello ${hello.status}: ${JSON.stringify(hello.body.error ?? hello.body)}`);
        const ap = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, {
            method: 'POST', headers: auth(a.token),
            body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'memory:write', 'organism:read'] }),
        });
        assert(ap.status === 200, `approve ${ap.status}: ${JSON.stringify(ap.body.error ?? ap.body)}`);
        const tok = await json('/v1/ecosystem-apps/token', {
            method: 'POST',
            body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
        });
        assert(tok.status === 200 && tok.body.access_token, `eco token ${tok.status}: ${JSON.stringify(tok.body)}`);

        const r = await discover('scope=own&per_page=100', tok.body.access_token);
        assert(r.status === 200, `status ${r.status}`);
        for (const k of [K_PRIV, K_RES, K_OWNERVIS, K_WF]) {
            assert(!hasId(r.body.data.entries, k), `an ecosystem app must not see the owner's ${k}`);
        }
        const q = await discover(`scope=own&q=Secret&per_page=100`, tok.body.access_token);
        assert(!hasId(q.body.data.entries, K_PRIV), 'nor find it with a query');
    });

    // The agent-tasks source listed every task of the OWNER for any caller in the own scope, so one
    // agent read a sibling agent's task titles and descriptions through /v1/discover and MCP
    // aimeat_discover, while GET /v1/agents/:name/tasks answered 403 to the same token (secaudit
    // 2026-10). The rule is the route's: the owner in person reads the owner-wide list, an agent
    // reads its own tasks.
    await test('an agent sees its OWN task in the directory and not a sibling agent\'s', async () => {
        const bName = `taskbotb${stamp}`;
        const cName = `taskbotc${stamp}`;
        const b = await connectAgent(a.token, a.name, bName, ['memory:write']);
        await connectAgent(a.token, a.name, cName, ['memory:write']);
        const mk = async (agentName: string, title: string, description: string) => {
            const r = await json(`/v1/agents/${agentName}/tasks`, {
                method: 'POST', headers: auth(a.token),
                body: JSON.stringify({ title, description, status: 'queued' }),
            });
            assert(r.status === 201, `task for ${agentName}: ${r.status} ${JSON.stringify(r.body.error ?? r.body)}`);
            return r.body.data.task.id as string;
        };
        const bTask = await mk(bName, `own task ${stamp}`, 'B may read this');
        const cTask = await mk(cName, `sibling task ${stamp}`, 'a brief for agent C only');

        const asB = await discover('scope=own&type=material&per_page=100', b.token);
        assert(asB.status === 200, `status ${asB.status}`);
        assert(hasId(asB.body.data.entries, bTask), 'an agent reads its own task');
        assert(!hasId(asB.body.data.entries, cTask), 'and never a sibling agent\'s task');
        assert(!JSON.stringify(asB.body.data.entries).includes('a brief for agent C only'),
            'the sibling task\'s description must not reach it by any field');

        const asOwner = await discover('scope=own&type=material&per_page=100', a.token);
        assert(hasId(asOwner.body.data.entries, bTask) && hasId(asOwner.body.data.entries, cTask),
            'the owner in person still reads both tasks');
    });

    // An organism set to admit only the agents its owners listed refuses every other agent on
    // GET /v1/memory/:key. The own scope applied no organism rule, so an unlisted agent of the
    // organism's creator listed that organism's records with an excerpt of each value, on REST and on
    // MCP aimeat_discover (secaudit 2026-10, the v57 shape).
    await test('an agent the organism does not list sees none of its records in the own scope (REST and MCP); a listed agent and the owner do', async () => {
        const term = `qorglisted${stamp}`;
        const o = await json('/v1/organisms', { method: 'POST', headers: auth(a.token), body: JSON.stringify({ name: 'Disc Listed Org', description: 'x', type: 'project', join_policy: 'approval_required', visibility: 'private' }) });
        assert(o.status === 201, `org ${o.status}: ${JSON.stringify(o.body.error)}`);
        const orgId = o.body.data.organism.id as string;
        const key = `organism.${orgId}.shared.discprobe`;
        await putMem(a.token, key, { title: `Listed org note ${term}`, text: `only admitted agents may read ${term}` }, 'members');
        const unlisted = await connectAgent(a.token, a.name, `orgunlisted${stamp}`, ['memory:read']);
        // Control: before the organism narrows its agents, the same agent finds the record.
        const before = await discover(`scope=own&q=${term}&per_page=100`, unlisted.token);
        assert(before.status === 200 && hasId(before.body.data.entries, key), `control: the agent did not find the record before the setting: ${JSON.stringify((before.body.data?.entries ?? []).map((e: any) => e.id))}`);
        const set = await json(`/v1/organisms/${orgId}`, { method: 'PUT', headers: auth(a.token), body: JSON.stringify({ agent_access: 'listed' }) });
        assert(set.status === 200, `agent_access listed ${set.status}: ${JSON.stringify(set.body.error)}`);
        const keyRoute = await json(`/v1/memory/${encodeURIComponent(key)}?owner_scope=true`, { headers: auth(unlisted.token) });
        assert(keyRoute.status === 403, `control: the key route answered an unlisted agent ${keyRoute.status}`);

        for (const query of [`scope=own&q=${term}&per_page=100`, 'scope=own&per_page=100']) {
            const r = await discover(query, unlisted.token);
            assert(r.status === 200, `status ${r.status}`);
            assert(!hasId(r.body.data.entries, key) && !JSON.stringify(r.body.data.entries).includes(term),
                `an unlisted agent got the organism record (${query}): ${JSON.stringify(r.body.data.entries.map((e: any) => e.id))}`);
        }
        const mcpUnlisted = await makeAgent(BASE, a, ['memory:read'], `orgmcpun${stamp}`);
        const sUn = await openSession(BASE, mcpUnlisted.token, 'disc-unlisted');
        const mUn = await callTool(sUn, 'aimeat_discover', { q: term, scope: 'own', limit: 100 });
        assert(!mUn.isError && !mUn.text.includes(term), `MCP aimeat_discover handed an unlisted agent the record: ${mUn.text.slice(0, 300)}`);

        // Positive controls: a listed agent (REST and MCP) and the owner in person.
        const listed = await connectAgent(a.token, a.name, `orglisted${stamp}`, ['memory:read']);
        const mcpListed = await makeAgent(BASE, a, ['memory:read'], `orgmcpls${stamp}`);
        for (const gaii of [listed.gaii, mcpListed.gaii]) {
            const add = await json(`/v1/organisms/${orgId}/agents`, { method: 'POST', headers: auth(a.token), body: JSON.stringify({ agent_gaii: gaii }) });
            assert(add.status === 201, `list ${gaii}: ${add.status} ${JSON.stringify(add.body.error)}`);
        }
        const rl = await discover(`scope=own&q=${term}&per_page=100`, listed.token);
        assert(hasId(rl.body.data.entries, key), `a listed agent lost the record: ${JSON.stringify(rl.body.data.entries.map((e: any) => e.id))}`);
        const sLs = await openSession(BASE, mcpListed.token, 'disc-listed');
        const mLs = await callTool(sLs, 'aimeat_discover', { q: term, scope: 'own', limit: 100 });
        assert(!mLs.isError && mLs.text.includes(term),`MCP aimeat_discover lost the record for a listed agent: ${mLs.text.slice(0, 300)}`);
        const ro = await discover(`scope=own&q=${term}&per_page=100`, a.token);
        assert(hasId(ro.body.data.entries, key), 'the owner in person still finds the organism record');
    });

    // ── §6 / Phase 3: scope=shared per-workspace gating (the security-critical path) ──
    const sA = await setupOwner('sa');
    const sB = await setupOwner('sb');
    const sC = await setupOwner('sc');
    let sOrgId = '';
    const WS = 'wss1';
    let SHARED_KEY = '';

    await test('shared setup: org + gated workspace + a content record', async () => {
        const o = await json('/v1/organisms', { method: 'POST', headers: auth(sA.token), body: JSON.stringify({ name: 'Shared Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
        assert(o.status === 201, `org ${o.status}: ${JSON.stringify(o.body.error)}`);
        sOrgId = o.body.data.organism.id;
        const root = `organism.${sOrgId}.w.${WS}`;
        await putMem(sA.token, `organism.${sOrgId}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Coordination', createdAt: new Date().toISOString(), createdBy: sA.name }] }, 'private');
        const manifest = { manifestVersion: '1.0', id: sOrgId, name: 'Coordination', kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
        await putMem(sA.token, `${root}.meta.manifest`, manifest, 'private');
        SHARED_KEY = `${root}.shared.tasks.rec${stamp}.latest`;
        await putMem(sA.token, SHARED_KEY, { title: 'Collab task', description: 'shared workspace content' }, 'private');
        // B joins (open policy → active member, but cannot READ the workspace yet).
        const j = await json(`/v1/organisms/${sOrgId}/join`, { method: 'POST', headers: auth(sB.token), body: '{}' });
        assert(j.status === 200 || j.status === 201, `join ${j.status}: ${JSON.stringify(j.body.error)}`);
    });

    await test('member WITHOUT workspace read does NOT see the shared record (entries + facets)', async () => {
        const r = await discover('scope=shared&per_page=100', sB.token);
        assert(r.status === 200, `status ${r.status}`);
        assert(!hasId(r.body.data.entries, SHARED_KEY), 'pre-approval: member must NOT see gated workspace content');
        const f = await json('/v1/discover/facets?scope=shared', { headers: auth(sB.token) });
        assert((f.body.data.types as any[]).find(x => x.value === 'document') === undefined, 'pre-approval: facet count must not reveal it');
    });

    await test('non-member sees nothing in shared scope', async () => {
        const r = await discover('scope=shared&per_page=100', sC.token);
        assert(r.status === 200, `status ${r.status}`);
        assert(!hasId(r.body.data.entries, SHARED_KEY), 'non-member must not see shared content');
    });

    await test('after approval the member DOES see the shared record', async () => {
        const req = await json(`/v1/organisms/${sOrgId}/workspace-access`, { method: 'POST', headers: auth(sB.token), body: JSON.stringify({ ws: WS, message: 'let me in' }) });
        assert(req.status === 200 || req.status === 201, `request ${req.status}: ${JSON.stringify(req.body.error)}`);
        const dec = await json(`/v1/organisms/${sOrgId}/workspace-access/decision`, { method: 'POST', headers: auth(sA.token), body: JSON.stringify({ ws: WS, requester: sB.name, decision: 'approve' }) });
        assert(dec.status === 200, `approve ${dec.status}: ${JSON.stringify(dec.body.error)}`);
        const r = await discover('scope=shared&per_page=100', sB.token);
        assert(hasId(r.body.data.entries, SHARED_KEY), 'post-approval: member must now see the shared content');
        assert(byId(r.body.data.entries, SHARED_KEY)?.type === 'document', 'classified as document');
        // The facet count follows the same gate in the other direction: an endpoint that never
        // counts shared content would also pass the pre-approval check above.
        const f = await json('/v1/discover/facets?scope=shared', { headers: auth(sB.token) });
        const doc = (f.body.data?.types as any[] ?? []).find(x => x.value === 'document');
        assert(f.status === 200 && (doc?.count ?? 0) >= 1, `post-approval: the shared facet must count the document: ${JSON.stringify(f.body.data?.types ?? f.body.error)}`);
    });

    // secaudit2026oct22 (discover-shared-scope-skips-organism-read). Every other door that returns
    // workspace content asks organism:read of an agent or an app; the shared scope asks it too.
    await test('scope=shared asks organism:read of an agent: refused without it on REST and MCP, admitted with it or with *', async () => {
        const narrow = await makeAgent(BASE, sB, ['memory:read']);
        const r = await discover('scope=shared&per_page=100', narrow.token);
        assert(r.status === 403 && r.body.error?.code === 'SCOPE_DENIED', `an agent without organism:read read shared content: ${r.status} ${JSON.stringify(r.body.data?.entries?.map((e: any) => e.id) ?? r.body.error)}`);
        assert(JSON.stringify(r.body.error).includes('organism:read'), `the refusal names the word: ${JSON.stringify(r.body.error)}`);
        const f = await json('/v1/discover/facets?scope=shared', { headers: auth(narrow.token) });
        assert(f.status === 403, `facets without organism:read: ${f.status}`);
        const own = await discover('scope=own&per_page=5', narrow.token);
        assert(own.status === 200, `the own scope stays open to the same agent: ${own.status}`);
        const s = await openSession(BASE, narrow.token);
        const m = await callTool(s, 'aimeat_discover', { scope: 'shared', limit: 100 });
        assert(m.isError && m.text.includes('organism:read') && !m.text.includes(SHARED_KEY), `MCP shared without organism:read: ${m.text.slice(0, 300)}`);
        for (const scopes of [['memory:read', 'organism:read'], ['*']]) {
            const ok = await makeAgent(BASE, sB, scopes);
            const rr = await discover('scope=shared&per_page=100', ok.token);
            assert(rr.status === 200 && hasId(rr.body.data.entries, SHARED_KEY), `an agent with ${scopes.join(' ')} must see the shared record: ${rr.status}`);
            const ms = await callTool(await openSession(BASE, ok.token), 'aimeat_discover', { scope: 'shared', q: 'Collab', limit: 100, response_format: 'concise' });
            assert(!ms.isError && ms.text.includes(SHARED_KEY), `MCP shared with ${scopes.join(' ')}: ${ms.text.replace(/\s+/g, ' ').slice(0, 300)}`);
        }
    });

    // ── What does the job, from a sentence that names nothing ──
    const ASK = 'valmistele asiakkaalle tarjous, prepare an offer for a customer';
    const OFFER_APP = `tarjoukset${stamp}.html`;
    const SKILL_NAME = `offer-writing-${stamp}`;

    await test('a sentence of what should get done finds the app, the skill and the agent (REST and MCP)', async () => {
        const app = await json('/v1/apps', {
            method: 'POST', headers: auth(sB.token), body: JSON.stringify({
                filename: OFFER_APP, content: Buffer.from('<!doctype html><title>T</title><h1>x</h1>').toString('base64'),
                mime_type: 'text/html', name: 'Myyntipöytä', description: 'Prepares offers for customers from a price list and sends them.',
                version: '1.0.0', category: 'tools', tags: ['sales'],
            }),
        });
        assert(app.status === 200 || app.status === 201, `app ${app.status}: ${JSON.stringify(app.body.error)}`);
        const skill = await json('/v1/skills', { method: 'POST', headers: auth(sB.token), body: JSON.stringify({
            scope: 'user', skill_md: `---\nname: ${SKILL_NAME}\ndescription: Prepare an offer for a customer from the price list.\n---\n\n# Offers\n\nRead the price list first.\n`,
        }) });
        assert(skill.status === 200 || skill.status === 201, `skill ${skill.status}: ${JSON.stringify(skill.body.error)}`);

        const r = await discover(`scope=all&per_page=10&q=${encodeURIComponent(ASK)}`, sB.token);
        assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body.error)}`);
        const got = (r.body.data.entries as any[]).map(e => `${e.type}:${e.id}`);
        assert(got.slice(0, 5).some(x => x.includes(OFFER_APP)), `the app is in the first five: ${JSON.stringify(got)}`);
        assert(got.slice(0, 5).some(x => x.startsWith('skill:') && x.includes(SKILL_NAME)), `the skill is in the first five: ${JSON.stringify(got)}`);
        assert(r.body.data.left_out === undefined, 'the owner in person is told nothing was left out');

        const ag = await makeAgent(BASE, sB, ['memory:read', 'organism:read'], `tarjousagentti${stamp}`);
        const agents = await discover(`scope=own&type=agent&q=tarjousagentti${stamp}`, sB.token);
        assert(hasId(agents.body.data.entries, ag.gaii), `the person's agent is found: ${JSON.stringify(agents.body.data.entries.map((e: any) => e.id))}`);
        const m = await callTool(await openSession(BASE, ag.token), 'aimeat_discover', { scope: 'all', q: ASK, limit: 10 });
        assert(!m.isError && m.text.includes(OFFER_APP) && m.text.includes(SKILL_NAME), `MCP scope all: ${m.text.slice(0, 400)}`);
        assert(JSON.parse(m.text).left_out === undefined, 'an agent with organism:read is told nothing was left out');
    });

    await test('scope=all carries shared content only with organism:read, says what it left out, and gives another person nothing private', async () => {
        const q = encodeURIComponent('Collab task');
        const full = await discover(`scope=all&per_page=100&q=${q}`, sB.token);
        assert(hasId(full.body.data.entries, SHARED_KEY), 'the member finds the shared record with scope=all');
        const narrow = await makeAgent(BASE, sB, ['memory:read']);
        const r = await discover(`scope=all&per_page=100&q=${q}`, narrow.token);
        assert(r.status === 200 && !hasId(r.body.data.entries, SHARED_KEY), `an agent without organism:read got shared content: ${r.status}`);
        assert(r.body.data.left_out?.[0]?.scope === 'shared' && r.body.data.left_out[0].needs === 'organism:read', `left_out: ${JSON.stringify(r.body.data.left_out)}`);
        const f = await json(`/v1/discover/facets?scope=all&q=${q}`, { headers: auth(narrow.token) });
        assert(f.status === 200 && f.body.data.left_out?.[0]?.scope === 'shared', `facets left_out: ${JSON.stringify(f.body.data?.left_out ?? f.body.error)}`);
        // The same call twice: with organism:read the record is among the first ten, without it it is absent.
        const wide = await makeAgent(BASE, sB, ['memory:read', 'organism:read']);
        const ask = { scope: 'all', q: 'Collab task', limit: 10 };
        const w = await callTool(await openSession(BASE, wide.token), 'aimeat_discover', ask);
        assert(!w.isError && w.text.includes(SHARED_KEY), `MCP scope all with organism:read: ${w.text.slice(0, 300)}`);
        const m = await callTool(await openSession(BASE, narrow.token), 'aimeat_discover', ask);
        assert(!m.isError && !m.text.includes(SHARED_KEY), `MCP scope all without organism:read: ${m.text.slice(0, 300)}`);
        assert(JSON.parse(m.text).left_out?.[0]?.needs === 'organism:read', `MCP left_out: ${JSON.stringify(JSON.parse(m.text).left_out)}`);
        const outsider = await discover(`scope=all&per_page=100&q=${q}`, sC.token);
        assert(!hasId(outsider.body.data.entries, SHARED_KEY), 'a non-member finds no shared record with scope=all');
        const secret = await discover(`scope=all&per_page=100&q=${encodeURIComponent('Secret plan')}`, sC.token);
        assert(!hasId(secret.body.data.entries, K_PRIV), 'another person finds no private record with scope=all');
        const anon = await discover('scope=all');
        assert(anon.status === (anonymousMode ? 200 : 401), `anonymous scope=all: ${anon.status}`);
        assert(!hasId(anon.body.data?.entries ?? [], SHARED_KEY), 'nobody signed in finds a shared record with scope=all');
    });

    await test('scope=shared requires auth', async () => {
        const r = await discover('scope=shared');
        // Non-anon node: 401. Anon node: the injected anon agent has no memberships → empty, no leak.
        assert(r.status === (anonymousMode ? 200 : 401), `anonymous mode ${anonymousMode ? 'on' : 'off'}: got ${r.status}`);
        assert(!hasId(r.body.data?.entries ?? [], SHARED_KEY), 'anon shared must not leak');
    });

    console.log(`\n  ${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
})();
