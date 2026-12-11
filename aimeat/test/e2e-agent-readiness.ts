/**
 * @file e2e-agent-readiness.ts
 * @description E2E for the node's agent-readability surfaces — the documents an AI agent or an
 *   agent-readability scanner fetches before it fetches anything else. Covers sitemap.xml: that it
 *   is valid XML built from the shared public-page registry, that every URL in it is a page the
 *   node actually serves as HTML, and that no API endpoint is advertised there as if it were an
 *   indexable page. A sitemap listing /v1/spec (YAML) or /v1/health (JSON) invites HTML checks
 *   those endpoints can never satisfy, which is exactly what it used to do.
 *
 *   The suite grows with the programme in docs/internal/agentscanner/ — sitemap.md, AGENTS.md,
 *   llms.txt structure and llms-full.txt land here as their phases ship.
 * @version-history
 *   2026-11-15 — Audit L015: /mcp and /v1/mcp give the same 401 answer to the same unauthenticated body.
 *   2026-10-31 — The help page's body is checked against public/help/help.en.md, the new page's text, and must not carry the old page's morsels.
 *   2026-10-15 — visibleText decodes the HTML entities a reader sees decoded: the newest change log title holds "&", which the page sends as &amp;, and the test failed on a correct page.
 *   v0.5.0 - 2026-10-03 - Glossary plain layer: ?lang=fi gives Finnish plain sentences, an unknown lang is English.
 *   v0.4.0 - 2026-10-03 - The person help prompt at /v1/help/prompt/person, and 404 for an unknown one.
 *   v0.3.0 - 2026-09-15 - Full Everything guide across JSON, Markdown and initial HTML.
 *   v0.1.0 — 2026-07-28 — Phase 02: sitemap.xml from the public-page registry
 *   v0.2.0 — 2026-08-11 — The two app-origin guard checks moved to e2e-app-origin.ts. They asked
 *     the shared CI server, which has no app host configured, to behave as an app origin, and the
 *     only thing that ever made it answer was a header any client could send. subdomain.ts v1.5.0
 *     stopped believing that header off-family; the guards are proven where the origin is real.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-readiness

import { readFileSync } from 'node:fs';
import { PUBLIC_PAGES, sitemapPages, mirroredPages } from '../src/data/public-pages.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function text(path: string, headers: Record<string, string> = {}) {
    const res = await fetch(`${BASE}${path}`, { headers });
    return { status: res.status, ct: res.headers.get('content-type') ?? '', body: await res.text() };
}

/** Every <loc> in a sitemap, in document order. */
function locs(xml: string): string[] {
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
}

(async () => {
    console.log('\n🔎 Agent readiness — discovery documents\n');

    const map = await text('/sitemap.xml');

    await test('sitemap.xml is served as XML', async () => {
        assert(map.status === 200, `status ${map.status}`);
        assert(map.ct.includes('xml'), `content-type ${map.ct}`);
        assert(map.body.startsWith('<?xml'), 'missing XML declaration');
        assert(map.body.includes('http://www.sitemaps.org/schemas/sitemap/0.9'), 'missing urlset namespace');
    });

    await test('sitemap.xml lists exactly the live registry pages', async () => {
        const expected = sitemapPages().map(p => p.path);
        const actual = locs(map.body).map(u => new URL(u).pathname);
        assert(actual.length === expected.length, `expected ${expected.length} urls, got ${actual.length}: ${actual.join(', ')}`);
        for (const p of expected) assert(actual.includes(p), `missing ${p}`);
    });

    await test('every sitemap entry carries lastmod, changefreq and priority', async () => {
        const entries = [...map.body.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(m => m[1]);
        assert(entries.length > 0, 'no <url> entries');
        for (const e of entries) {
            assert(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(e), `lastmod missing or malformed: ${e}`);
            assert(/<changefreq>\w+<\/changefreq>/.test(e), `changefreq missing: ${e}`);
            assert(/<priority>[\d.]+<\/priority>/.test(e), `priority missing: ${e}`);
        }
    });

    // The regression this phase exists for: /v1/spec answers YAML, /v1/catalogue and /v1/health
    // answer JSON. All three sat in the sitemap and were being graded as HTML pages.
    await test('no API endpoint is advertised as an indexable page', async () => {
        const paths = locs(map.body).map(u => new URL(u).pathname);
        for (const bad of ['/v1/spec', '/v1/catalogue', '/v1/health']) {
            assert(!paths.includes(bad), `${bad} must not be in sitemap.xml — it is not an HTML page`);
        }
    });

    await test('every sitemap URL is served as HTML', async () => {
        for (const u of locs(map.body)) {
            const r = await text(new URL(u).pathname, { Accept: 'text/html' });
            assert(r.status === 200 || r.status === 302, `${u} → ${r.status}`);
            if (r.status === 200) assert(r.ct.includes('text/html'), `${u} → content-type ${r.ct}`);
        }
    });

    await test('every sitemap URL is absolute and on this node', async () => {
        const origin = new URL(BASE).origin;
        for (const u of locs(map.body)) {
            assert(u.startsWith('http'), `relative loc: ${u}`);
            assert(new URL(u).origin === origin, `foreign host in sitemap: ${u}`);
        }
    });

    // Failure mode: a page marked `planned` is designed but not routed yet. Listing it would point
    // the sitemap at a 404, which is worse than omitting it.
    await test('planned pages are excluded from the sitemap', async () => {
        const planned = PUBLIC_PAGES.filter(p => p.planned).map(p => p.path);
        const paths = locs(map.body).map(u => new URL(u).pathname);
        for (const p of planned) assert(!paths.includes(p), `planned page ${p} must not be listed until it is served`);
    });

    await test('registry descriptions are long enough to be meta descriptions', async () => {
        for (const p of PUBLIC_PAGES) {
            assert(p.description.length >= 50, `${p.path}: description is ${p.description.length} chars, needs 50+`);
            assert(p.title.length > 0, `${p.path}: empty title`);
        }
    });

    // ── The served page body ────────────────────────────────────────────────────────────────
    // Measured on aimeat.io 2026-09-11: twelve registry pages answered with the same spa.html
    // shell, whose body holds 203 characters, byte-identical on every one of them. The head had
    // described each page correctly since July, so everything these tests could have checked was
    // green while a reader that does not run JavaScript got twelve copies of one empty document.
    // What is asserted here is therefore the BODY as sent, and that it differs per page.

    /** Registry pages served as real HTML files rather than as the SPA shell. They have their own
     *  content already (six to twenty thousand characters), and injecting a summary of a page into
     *  that page would be duplication. /v1/docs is Swagger UI, which is its own application. */
    const OWN_HTML = new Set(['/v1/connect', '/v1/privacy', '/v1/terms', '/v1/docs']);
    const shellPages = sitemapPages().filter(p => p.markdown && !OWN_HTML.has(p.path));

    /** The visible text of a document as SENT: no scripts, no styles, no comments, no tags. */
    function visibleText(html: string): string {
        const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] ?? '';
        return body
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<[^>]+>/g, ' ')
            // What a reader sees: the page escapes &, <, > and quotes, so a title with "&" in it
            // arrives as &amp;. Decoded last, so a decoded "<" cannot be read as a tag.
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&amp;/g, '&')
            .replace(/\s+/g, ' ')
            .trim();
    }

    const shellBodies = new Map<string, string>();
    for (const p of shellPages) shellBodies.set(p.path, (await text(p.path)).body);

    await test('every SPA-shell page carries its own text in the document as sent', async () => {
        for (const p of shellPages) {
            const html = shellBodies.get(p.path)!;
            assert(html.includes('<div id="crawler-body"'), `${p.path}: no server-rendered body`);
            const seen = visibleText(html);
            assert(seen.length >= 350, `${p.path}: ${seen.length} chars of visible text, expected 350+`);
        }
    });

    await test('no two pages send the same body', async () => {
        const byText = new Map<string, string>();
        for (const p of shellPages) {
            const seen = visibleText(shellBodies.get(p.path)!);
            const twin = byText.get(seen);
            assert(!twin, `${p.path} sends the same body as ${twin}`);
            byText.set(seen, p.path);
        }
    });

    await test('the glossary page sends its defined terms, not its one-paragraph summary', async () => {
        const seen = visibleText(shellBodies.get('/v1/glossary') ?? '');
        assert(seen.length >= 5000, `${seen.length} chars, expected 5000+ (the built glossary body)`);
        for (const term of ['GHII', 'GAII', 'Morsel']) {
            assert(seen.includes(term), `glossary body omits ${term}`);
        }
    });

    await test('the injected body is the page, not a page of markdown syntax', async () => {
        const seen = visibleText(shellBodies.get('/v1/members') ?? '');
        assert(!/\]\(http/.test(seen), 'unrendered markdown link syntax reached the page');
        assert(!/^#{1,6}\s/m.test(seen), 'unrendered markdown heading reached the page');
        const html = shellBodies.get('/v1/members') ?? '';
        assert(/<div id="crawler-body"[^>]*><h1>/.test(html), 'the injected body does not open with the page h1');
    });

    // Bing's guidelines name text a crawler sees and a person does not (cloaking) and content
    // written to steer a language model (prompt injection). The shell carried one of each until
    // 2026-10-01: a visually-hidden h1 on every page and an HTML comment addressed to "AI".
    await test('the shell hides no heading and carries no comment addressed to an AI', async () => {
        for (const p of shellPages) {
            const html = shellBodies.get(p.path) ?? '';
            assert(!/<h1[^>]*class="[^"]*visually-hidden/.test(html), `${p.path}: visually-hidden h1`);
            assert(!/<!--\s*AI:/.test(html), `${p.path}: HTML comment addressed to AI`);
        }
    });

    // Live data in the body (services/page/body-live.ts). Bingbot read 130 words on the front page
    // and 105 on the change log on 2026-09-23, and Bing had the site at "Discovered but not crawled".
    await test('the change log page sends every entry, not its summary', async () => {
        const log = JSON.parse(readFileSync(new URL('../public/changelog.json', import.meta.url), 'utf-8')) as
            { entries: Array<{ title: { en: string } }> };
        const seen = visibleText(shellBodies.get('/v1/changelog') ?? '');
        assert(seen.includes(log.entries[0].title.en), 'the newest entry is not in the body');
        assert(seen.includes(log.entries[log.entries.length - 1].title.en), 'the oldest entry is not in the body');
    });

    await test('the front page sends the latest changes', async () => {
        const seen = visibleText(shellBodies.get('/') ?? '');
        assert(seen.includes('What changed recently'), 'no recent-changes section in the front page body');
    });

    // The text version is public/help/help.en.md, the file the view reads. Until 2026-10-31 it was
    // the old page's questions, morsels included, while the view had moved on.
    await test('the help page sends the text the view shows', async () => {
        const seen = visibleText(shellBodies.get('/v1/help') ?? '');
        assert(seen.includes('AI allowance and what this costs'), 'the cost section is missing');
        assert(seen.includes('Who sees my things'), 'the privacy section is missing');
        assert(!/\{#[a-z]/.test(seen), 'a section address {#id} reached the text');
        assert(!/morsel/i.test(seen), 'the old page text is still sent');
    });

    await test('/v1/docs sends the operation index until Swagger UI replaces it', async () => {
        const html = (await text('/v1/docs')).body;
        const index = html.match(/<div id="api-index">([\s\S]*?)<\/div>/)?.[1] ?? '';
        const ops = index.match(/<li><code>(GET|POST|PUT|PATCH|DELETE) /g)?.length ?? 0;
        assert(ops >= 500, `${ops} operations in the index, expected 500+`);
        assert(index.includes('GET /v1/spec'), 'the index omits GET /v1/spec');
        assert(html.includes("getElementById('api-index')"), 'nothing removes the index once Swagger has drawn');
    });

    // secaudit2026oct31w2 round 10b (W2-5): Swagger UI came from unpkg by the major range @5 with no
    // integrity, so whatever unpkg served ran on the apex origin. The page now loads the two files
    // the node vendors, and its CSP names no outside host.
    await test('/v1/docs loads Swagger UI from the node itself, and its CSP names no outside host', async () => {
        const res = await fetch(`${BASE}/v1/docs`);
        const html = await res.text();
        const csp = res.headers.get('content-security-policy') ?? '';
        assert(!/https?:\/\//.test(csp), `the CSP names an outside host: ${csp}`);
        assert(!html.includes('unpkg.com'), 'the page still loads from unpkg.com');
        const script = html.match(/<script src="(\/lib\/swagger-ui-dist@\d+\.\d+\.\d+\/swagger-ui-bundle\.js)"/)?.[1];
        const style = html.match(/<link rel="stylesheet" href="(\/lib\/swagger-ui-dist@\d+\.\d+\.\d+\/swagger-ui\.css)"/)?.[1];
        assert(!!script, 'no vendored swagger-ui-bundle.js script tag');
        assert(!!style, 'no vendored swagger-ui.css link');
    });

    // The usage side of the same change: the page still has what it needs to draw the reference.
    // Each file the node serves itself is fetched and checked; a file on another host is not fetched.
    await test('/v1/docs links the Swagger UI bundle and stylesheet, each answers with its type, and the page starts Swagger UI on /v1/spec', async () => {
        const html = (await text('/v1/docs')).body;
        const script = html.match(/<script src="([^"]*\/swagger-ui-bundle\.js)"/)?.[1] ?? '';
        const style = html.match(/<link rel="stylesheet" href="([^"]*\/swagger-ui\.css)"/)?.[1] ?? '';
        assert(!!script && !!style, `bundle "${script}", stylesheet "${style}"`);
        if (script.startsWith('/')) {
            const js = await text(script);
            assert(js.status === 200 && js.ct.includes('javascript'), `${script}: ${js.status} ${js.ct}`);
            assert(js.body.includes('SwaggerUIBundle'), 'the bundle does not define SwaggerUIBundle');
        }
        if (style.startsWith('/')) {
            const css = await text(style);
            assert(css.status === 200 && css.ct.includes('text/css'), `${style}: ${css.status} ${css.ct}`);
            assert(css.body.includes('.swagger-ui'), 'the stylesheet has no .swagger-ui rules');
        }
        assert(html.includes("SwaggerUIBundle({ url: '/v1/spec'"), 'the page does not start Swagger UI on /v1/spec');
        const spec = await text('/v1/spec');
        assert(spec.status === 200 && spec.body.startsWith('openapi:'), `/v1/spec: ${spec.status}`);
    });

    // Failure mode: the injection is for the empty shell only. A route with no registry entry has
    // no text to inject, and a registry page served as its own HTML file already has its own.
    await test('pages that must not get an injected body do not', async () => {
        for (const path of ['/v1/profile', '/v1/chat', '/v1/connect']) {
            const html = (await text(path)).body;
            assert(!html.includes('<div id="crawler-body"'), `${path} got an injected body`);
        }
    });

    // ── /sitemap.md (phase 03) ──────────────────────────────────────────────────────────────

    const smd = await text('/sitemap.md');

    await test('sitemap.md is served as markdown', async () => {
        assert(smd.status === 200, `status ${smd.status}`);
        assert(smd.ct.includes('text/markdown'), `content-type ${smd.ct}`);
    });

    await test('sitemap.md has headings and link lists', async () => {
        const h2 = (smd.body.match(/^## /gm) ?? []).length;
        const links = (smd.body.match(/\]\(/g) ?? []).length;
        assert(h2 >= 3, `expected 3+ H2 sections, got ${h2}`);
        assert(links >= 10, `expected 10+ markdown links, got ${links}`);
        assert(/^# /m.test(smd.body), 'no H1');
    });

    await test('sitemap.md lists every live registry page', async () => {
        for (const p of sitemapPages()) {
            if (p.path === '/') continue;  // linked as "Home", not by title
            assert(smd.body.includes(p.path), `sitemap.md omits ${p.path}`);
        }
    });

    // ── /AGENTS.md (phase 04) ───────────────────────────────────────────────────────────────

    const agents = await text('/AGENTS.md');

    await test('AGENTS.md is served as markdown, under both spellings', async () => {
        assert(agents.status === 200, `status ${agents.status}`);
        assert(agents.ct.includes('text/markdown'), `content-type ${agents.ct}`);
        const lower = await text('/agents.md');
        assert(lower.status === 200, `/agents.md status ${lower.status}`);
        assert(lower.body === agents.body, '/agents.md and /AGENTS.md must serve the same document');
    });

    await test('AGENTS.md carries the sections a coding agent needs', async () => {
        // Installation / Configuration / Usage are the section names a convention-following
        // reader looks for, and 'Setup' is not one of them.
        for (const section of ['## Installation', '## Configuration', '## Usage']) {
            assert(agents.body.includes(section), `AGENTS.md missing ${section}`);
        }
        assert(/^# /m.test(agents.body), 'no H1');
        assert(/^> /m.test(agents.body), 'no blockquote summary');
    });

    await test('sitemap-index.xml is a sitemapindex naming the page sitemap', async () => {
        // The apex is the only place that can tell a crawler an app host exists. The index is that
        // place. On a server with no published apps it still has to be valid and still has to
        // carry the node's own page sitemap, or nothing downstream has an entry point.
        const idx = await text('/sitemap-index.xml');
        assert(idx.status === 200, `status ${idx.status}`);
        assert(idx.ct.includes('xml'), `content-type ${idx.ct}`);
        assert(idx.body.startsWith('<?xml'), 'missing XML declaration');
        assert(idx.body.includes('<sitemapindex'), 'not a sitemapindex');
        assert(!idx.body.includes('<urlset'), 'an index must not carry <urlset> entries');
        assert(idx.body.includes(`${BASE}/sitemap.xml`), 'the index does not name the page sitemap');
        for (const m of idx.body.matchAll(/<loc>([^<]+)<\/loc>/g)) {
            // The rule is that an index entry points at a SITEMAP rather than at a page. This used
            // to test it by requiring the literal filename `sitemap.xml`, which is a convention and
            // not a rule — sitemaps.org names no filename — so the first legitimately-named
            // sibling (`sitemap-portfolios.xml`, the people who asked to be found) failed an
            // assertion about naming while satisfying the one about structure.
            assert(/\/sitemap[a-z-]*\.xml$/.test(m[1]),
                `an index entry must point at a sitemap: ${m[1]}`);
        }
    });

    await test('robots.txt names both sitemaps', async () => {
        const robots = await text('/robots.txt');
        assert(robots.body.includes(`Sitemap: ${BASE}/sitemap.xml`), 'robots.txt omits the page sitemap');
        assert(robots.body.includes(`Sitemap: ${BASE}/sitemap-index.xml`), 'robots.txt omits the sitemap index');
    });

    // ── llms.txt structure + /llms-full.txt (phase 05) ──────────────────────────────────────

    const llms = await text('/llms.txt');

    await test('llms.txt has a blockquote summary after the H1', async () => {
        assert(llms.status === 200, `status ${llms.status}`);
        assert(llms.ct.includes('text/plain'), `content-type ${llms.ct}`);
        const h1 = llms.body.indexOf('\n# ');
        const bq = llms.body.indexOf('\n> ');
        assert(bq > -1, 'no blockquote in llms.txt');
        assert(bq > h1, 'blockquote must follow the H1');
    });

    await test('llms.txt has H2 sections with markdown link lists', async () => {
        const links = (llms.body.match(/\]\(/g) ?? []).length;
        assert(links >= 15, `expected 15+ markdown links, got ${links}`);
        const docs = llms.body.slice(llms.body.indexOf('\n## Documentation'));
        assert(/\n- \[/.test(docs.slice(0, 400)), 'Documentation section has no link list');
    });

    await test('llms.txt links are absolute and resolve', async () => {
        const urls = [...new Set([...llms.body.matchAll(/\]\((https?:\/\/[^)]+)\)/g)].map(m => m[1]))];
        assert(urls.length >= 15, `expected 15+ absolute links, got ${urls.length}`);
        for (const u of urls) {
            const r = await fetch(u, { method: 'GET' });
            assert(r.status < 400, `${u} → ${r.status}`);
        }
    });

    await test('llms.txt is the index, small enough to be the first fetch', async () => {
        // llmstxt.org: llms.txt is the curated map, llms-full.txt the expanded content. Both used
        // to be the 124 kB manual, so every reader that only wanted to know what this node is paid
        // for the manual to find out.
        assert(llms.body.length < 8192, `index is ${llms.body.length} bytes; it has to stay small`);
        assert(llms.body.includes('/llms-full.txt'), 'the index does not name the full manual');
        assert(llms.body.includes('## Human pages'), 'the index has no human-page list');
    });

    await test('llms-full.txt serves the manual, and it is a different document', async () => {
        const full = await text('/llms-full.txt');
        assert(full.status === 200, `status ${full.status}`);
        assert(full.ct.includes('text/plain'), `content-type ${full.ct}`);
        assert(full.body !== llms.body, 'llms-full.txt and llms.txt must not be the same document');
        assert(full.body.length > 100_000, `manual is only ${full.body.length} bytes`);
        for (const section of ['## What is AIMEAT', '## Building Apps on AIMEAT', '## Endpoints']) {
            assert(full.body.includes(section), `llms-full.txt missing ${section}`);
        }
        // The index has to be reachable from the manual too: a reader who lands on the full
        // document directly should not have to guess that a map exists.
        assert(full.body.includes('/llms.txt'), 'the manual does not name its index');
    });

    // ── Glossary (phase 06) ─────────────────────────────────────────────────────────────────

    await test('glossary is served as JSON, markdown and JSON-LD from one registry', async () => {
        const j = await fetch(`${BASE}/v1/glossary.json`);
        assert(j.status === 200, `json status ${j.status}`);
        const body = await j.json() as any;
        const registry = body.data.terms as Array<{ term: string; area: string; definition: string }>;
        assert(registry.length >= 30, `expected 30+ terms, got ${registry.length}`);
        for (const t of registry) {
            assert(t.term.length > 0 && t.definition.length >= 40, `${t.term}: definition too thin`);
            assert(t.area.length > 0, `${t.term}: no area`);
        }

        const md = await text('/v1/glossary.md');
        assert(md.ct.includes('text/markdown'), `md content-type ${md.ct}`);
        assert(md.body.startsWith('---'), 'glossary markdown has no frontmatter');
        for (const t of registry) assert(md.body.includes(t.term), `markdown omits ${t.term}`);

        const ld = await (await fetch(`${BASE}/v1/glossary/jsonld.json`)).json() as any;
        assert(ld['@type'] === 'DefinedTermSet', `@type ${ld['@type']}`);
        assert(ld.hasDefinedTerm.length === registry.length, 'JSON-LD term count must match the registry');
    });

    await test('the three identity terms are all defined and distinct', async () => {
        for (const term of ['GHII', 'GAII', 'GEAI']) {
            const r = await fetch(`${BASE}/v1/glossary.json?term=${term}`);
            assert(r.status === 200, `${term} → ${r.status}`);
            const body = await r.json() as any;
            assert(body.data.term.form?.includes('@'), `${term} has no identity form`);
        }
    });

    await test('an unknown term answers 404, not an empty success', async () => {
        const r = await fetch(`${BASE}/v1/glossary.json?term=notaterm`);
        assert(r.status === 404, `expected 404, got ${r.status}`);
    });

    // The plain layer: a term a person meets carries one plain sentence from the locales
    // (glossary.plain.<id>) in the language ?lang= names, beside the English technical definition.
    await test('?lang=fi gives each term a person meets a plain sentence in Finnish; the definition stays English', async () => {
        const fi = await (await fetch(`${BASE}/v1/glossary.json?lang=fi`)).json() as any;
        assert(fi.data.lang === 'fi', `lang ${fi.data.lang}`);
        const terms = fi.data.terms as Array<{ id: string; term: string; definition: string; plain?: string }>;
        const org = terms.find(t => t.term === 'Organism');
        assert(org?.id === 'organism', `Organism id ${org?.id}`);
        assert(typeof org?.plain === 'string' && /yhteinen paikka/i.test(org.plain), `Organism plain is not Finnish: ${org?.plain}`);
        assert(org!.definition.startsWith('Where work is kept'), 'the technical definition must stay English');
        const morsel = terms.find(t => t.term === 'Morsel');
        assert(/rahaa/.test(morsel?.plain ?? ''), `Morsel plain does not say it is not money, in Finnish: ${morsel?.plain}`);
        // GAII is where the registry defines an agent.
        for (const term of ['GAII', 'Workspace', 'Scope', 'Consent', 'Visibility', 'Federation', 'Peer', 'Memory', 'App', 'Member', 'MCP']) {
            const t = terms.find(x => x.term === term);
            assert(typeof t?.plain === 'string' && t.plain.length >= 20, `${term} has no plain sentence`);
        }
        const ns = terms.find(t => t.term === 'Namespace');
        assert(ns && !('plain' in ns), 'a builder-only term carries no plain sentence');
        const economy = (fi.data.areas as Array<{ id: string; title: string; label: string }>).find(a => a.id === 'economy');
        assert(economy?.title === 'Economy' && /muruset/i.test(economy.label), `area label is not Finnish: ${economy?.label}`);

        const one = await (await fetch(`${BASE}/v1/glossary.json?term=morsel&lang=fi`)).json() as any;
        assert(one.data.term.plain === morsel!.plain, 'one term carries the same plain sentence as the list');
        const md = await text('/v1/glossary.md?lang=fi');
        assert(md.status === 200 && md.body.includes(`_${org!.plain}_`), 'the markdown carries the Finnish plain sentence');
    });

    await test('FAILURE: an unknown ?lang= falls back to English, not to an error or a missing sentence', async () => {
        const en = await (await fetch(`${BASE}/v1/glossary.json?lang=en`)).json() as any;
        const r = await fetch(`${BASE}/v1/glossary.json?lang=xx`);
        assert(r.status === 200, `expected 200, got ${r.status}`);
        const xx = await r.json() as any;
        assert(xx.data.lang === 'en', `lang ${xx.data.lang}`);
        const orgEn = (en.data.terms as any[]).find(t => t.term === 'Organism');
        const orgXx = (xx.data.terms as any[]).find(t => t.term === 'Organism');
        assert(/shared place/i.test(orgEn?.plain ?? ''), `English plain: ${orgEn?.plain}`);
        assert(orgXx?.plain === orgEn.plain, `unknown lang must give the English sentence: ${orgXx?.plain}`);
        const none = await (await fetch(`${BASE}/v1/glossary.json`)).json() as any;
        assert(none.data.lang === 'en', 'no ?lang= is English');
    });

    // P14: the link has to be in the markup a reader sees WITHOUT running JavaScript. The SPA nav
    // is rendered by Preact, so a nav entry alone would be invisible to every crawler.
    await test('every public page links to the glossary in its static HTML', async () => {
        for (const p of sitemapPages()) {
            const r = await text(p.path, { Accept: 'text/html' });
            if (r.status !== 200) continue;
            assert(r.body.includes('/v1/glossary'), `${p.path} has no glossary link in its static HTML`);
        }
    });

    // ── Protocol discovery documents (phase 09) ─────────────────────────────────────────────

    async function jsonDoc(path: string) {
        const res = await fetch(`${BASE}${path}`);
        return { status: res.status, cors: res.headers.get('access-control-allow-origin'), body: await res.json() as any };
    }

    await test('public discovery documents are readable cross-origin', async () => {
        for (const p of ['/.well-known/aimeat', '/.well-known/mcp.json', '/.well-known/api-catalog',
                         '/.well-known/ucp', '/.well-known/acp.json']) {
            const r = await jsonDoc(p);
            assert(r.status === 200, `${p} → ${r.status}`);
            assert(r.cors === '*', `${p} has no Access-Control-Allow-Origin — a browser agent cannot read it`);
        }
    });

    await test('MCP Server Card carries name, description and version at the root', async () => {
        const { body } = await jsonDoc('/.well-known/mcp.json');
        for (const f of ['name', 'description', 'version']) {
            assert(typeof body[f] === 'string' && body[f].length > 0, `mcp.json root field '${f}' missing`);
        }
        assert(typeof body.serverInfo?.name === 'string', 'serverInfo kept for clients that read it');
    });

    await test('UCP capabilities is an object keyed by capability name', async () => {
        const { body } = await jsonDoc('/.well-known/ucp');
        const caps = body.ucp?.capabilities;
        assert(caps !== undefined, 'ucp.capabilities missing');
        assert(!Array.isArray(caps) && typeof caps === 'object',
            `ucp.capabilities must be an object, got ${Array.isArray(caps) ? 'array' : typeof caps}`);
        assert(/^\d{4}-\d{2}-\d{2}$/.test(body.ucp?.version ?? ''), `ucp.version must be YYYY-MM-DD, got ${body.ucp?.version}`);
        assert(typeof body.ucp?.services === 'object', 'ucp.services must be an object');
    });

    await test('ACP discovery document carries the RFC-required fields', async () => {
        const { body } = await jsonDoc('/.well-known/acp.json');
        assert(body.protocol?.name === 'acp', `protocol.name: ${body.protocol?.name}`);
        assert(/^\d{4}-\d{2}-\d{2}$/.test(body.protocol?.version ?? ''), `protocol.version must be YYYY-MM-DD, got ${body.protocol?.version}`);
        assert(Array.isArray(body.protocol?.supported_versions) && body.protocol.supported_versions.length > 0,
            'protocol.supported_versions must be a non-empty array');
        assert(typeof body.api_base_url === 'string' && body.api_base_url.startsWith('http'), `api_base_url: ${body.api_base_url}`);
        assert(Array.isArray(body.transports) && body.transports.includes('rest'), `transports must include "rest": ${JSON.stringify(body.transports)}`);
        assert(Array.isArray(body.capabilities?.services) && body.capabilities.services.length > 0,
            'capabilities.services must be a non-empty array');
    });

    // Honesty check: the document may only advertise services and transports this node actually
    // serves. Claiming "orders" or an MCP transport sends a buyer agent to routes that do not exist.
    await test('ACP advertises only services this node serves', async () => {
        const { body } = await jsonDoc('/.well-known/acp.json');
        const served = new Set(['checkout']);
        for (const s of body.capabilities.services) assert(served.has(s), `advertises service '${s}' with no routes behind it`);
        for (const t of body.transports) assert(t === 'rest', `advertises transport '${t}' that does not answer ACP`);
    });

    // ── Markdown mirrors + per-route head (phases 07 + 08) ──────────────────────────────────

    await test('every mirrored page has a .md URL with frontmatter and a site-map section', async () => {
        for (const p of mirroredPages()) {
            const path = p.path === '/' ? '/index.md' : `${p.path}.md`;
            const r = await fetch(`${BASE}${path}`);
            assert(r.status === 200, `${path} → ${r.status}`);
            assert((r.headers.get('content-type') ?? '').includes('text/markdown'), `${path} content-type`);
            assert((r.headers.get('link') ?? '').includes('rel="canonical"'), `${path} has no canonical Link header`);
            const body = await r.text();
            assert(body.startsWith('---\n'), `${path} has no frontmatter`);
            assert(body.includes(`url: `), `${path} frontmatter has no url`);
            assert(body.includes('## Sitemap'), `${path} has no sitemap section`);
            assert(!body.includes('{{BASE_URL}}'), `${path} has an unsubstituted BASE_URL token`);
        }
    });

    // A scanner forms the mirror URL by appending `.md` to the page URL, so the root's is `/.md`.
    // This was claimed done in a commit message before the code existed; the assertion is here so
    // the claim cannot outrun the route again.
    await test('the root mirror answers on both /.md and /index.md', async () => {
        for (const p of ['/index.md', '/.md']) {
            const r = await text(p);
            assert(r.status === 200, `${p} → ${r.status}`);
            assert(r.ct.includes('text/markdown'), `${p} content-type ${r.ct}`);
            assert(r.body.startsWith('---\n'), `${p} has no frontmatter`);
        }
    });

    await test('page URLs negotiate markdown', async () => {
        for (const p of mirroredPages()) {
            const r = await text(p.path, { Accept: 'text/markdown' });
            assert(r.ct.includes('text/markdown'), `${p.path} with Accept: text/markdown → ${r.ct}`);
        }
    });

    // Coverage audit: the source was complete enough to render a list, but these routes returned
    // only an introduction. This asserts the hole closed, not merely a successful HTTP response.
    await test('Everything exposes all feature rows before JavaScript and to Markdown readers', async () => {
        const data = await text('/data/everything.json');
        assert(data.status === 200, 'feature JSON unavailable');
        const guide = JSON.parse(data.body) as { counts: { rows: number }; groups: { slug: string; rows: { slug: string; cells: string[] }[] }[] };
        const initial = await text('/v1/everything', { Accept: 'text/html' });
        const mirror = await text('/v1/everything.md');
        const negotiated = await text('/v1/everything', { Accept: 'text/markdown' });
        assert(initial.status === 200 && initial.ct.includes('text/html'), 'initial HTML unavailable');
        for (const md of [mirror, negotiated]) {
            assert(md.status === 200 && md.ct.includes('text/markdown'), 'complete Markdown unavailable');
            assert(md.body.includes('Open Data Product Specification'), 'ODPS missing from Markdown');
        }
        assert(mirror.body === negotiated.body, 'Markdown representations differ');
        let rows = 0;
        for (const group of guide.groups) {
            assert(initial.body.includes(`id="${group.slug}"`), `missing section ${group.slug}`);
            for (const row of group.rows) {
                rows++;
                assert(initial.body.includes(`id="${row.slug}"`), `HTML omits ${row.slug}`);
                assert(mirror.body.includes(`id="${row.slug}"`), `Markdown omits ${row.slug}`);
                for (const cell of row.cells) assert(initial.body.includes(cell), `HTML loses a cell of ${row.slug}`);
            }
        }
        assert(rows === guide.counts.rows, 'JSON count differs from delivered rows');
        assert(!initial.body.includes('&lt;table'), 'HTML tables were escaped instead of rendered');
    });

    await test('each page head describes THAT page, not the shell', async () => {
        const seen = new Map<string, string>();
        for (const p of sitemapPages()) {
            const r = await text(p.path, { Accept: 'text/html' });
            if (r.status !== 200) continue;
            const canonical = /rel="canonical" href="([^"]+)"/.exec(r.body)?.[1];
            assert(canonical !== undefined, `${p.path} has no canonical`);
            assert(canonical!.endsWith(p.path), `${p.path} claims canonical ${canonical}`);
            // A shell-wide canonical would make every route look like a duplicate of one page.
            const clash = [...seen.entries()].find(([, c]) => c === canonical);
            assert(clash === undefined, `${p.path} and ${clash?.[0]} share canonical ${canonical}`);
            seen.set(p.path, canonical!);
            assert(r.body.includes('<html lang='), `${p.path} has no lang`);
            assert(r.body.includes('name="description"'), `${p.path} has no description`);
            assert(r.body.includes('og:title'), `${p.path} has no og:title`);
            assert(r.body.includes('application/ld+json'), `${p.path} has no JSON-LD`);
            assert((r.body.match(/<h1/g) ?? []).length === 1, `${p.path} has ${(r.body.match(/<h1/g) ?? []).length} h1 elements, expected 1`);
        }
    });

    await test('mirrored pages advertise their markdown from the HTML head', async () => {
        for (const p of mirroredPages()) {
            const r = await text(p.path, { Accept: 'text/html' });
            if (r.status !== 200) continue;
            assert(r.body.includes('rel="alternate" type="text/markdown"'), `${p.path} has no alternate link`);
        }
    });

    // ── Apex-only guard ─────────────────────────────────────────────────────────────────────
    // These documents describe THIS node, and on an app's own host they would describe somebody
    // else — a site map full of apex URLs, or the 145 kB app-BUILDING manual in which the app's own
    // name never appears. The guard is still there and still tested; the assertions moved to
    // e2e-app-origin.ts (Phase 8) on 2026-08-11.
    //
    // They could not stay here. This suite runs against the shared CI server, which pins
    // AIMEAT_APP_HOST to empty, so that server has no app-host family and no request to it can be
    // on an app origin. `x-app-origin: 1` alone used to be enough to look like one, which is the
    // hole subdomain.ts v1.5.0 closed: a family marker now counts only on a Host in that family.
    // e2e-app-origin.ts self-spawns a server with a real app host, so there the origin is real.

    // ── Root content negotiation (phase 10) ─────────────────────────────────────────────────
    // A wildcard Accept is what every crawler, unfurler and readability scanner sends, and it used
    // to get the JSON bootstrap — so the node's front door was invisible to all of them.
    await test('the root answers HTML by default and JSON only when asked', async () => {
        const wildcard = await text('/', { Accept: '*/*' });
        assert(wildcard.ct.includes('text/html'), `Accept: */* → ${wildcard.ct}, expected text/html`);
        assert(wildcard.body.includes('rel="canonical"'), 'root HTML has no canonical');
        assert(wildcard.body.includes('application/ld+json'), 'root HTML has no JSON-LD');

        const json = await text('/', { Accept: 'application/json' });
        assert(json.ct.includes('application/json'), `Accept: application/json → ${json.ct}`);
        const forced = await text('/?format=json');
        assert(forced.ct.includes('application/json'), `?format=json → ${forced.ct}`);
        const md = await text('/', { Accept: 'text/markdown' });
        assert(md.ct.includes('text/markdown'), `Accept: text/markdown → ${md.ct}`);
    });

    await test('the JSON bootstrap still carries what agents were told to look for', async () => {
        const r = await fetch(`${BASE}/?format=json`);
        const body = await r.json() as any;
        assert(typeof body.data?.this_node?.base_url === 'string', 'bootstrap lost this_node.base_url');
        assert(body.data?.for_ai_agents || body.data?.for_ai_assistants, 'bootstrap lost its guidance sections');
    });

    // ── Conventional agent paths (phase 14) ─────────────────────────────────────────────────
    // Measured by pointing a scanner at itself and reading its probe list out of the result: it
    // tries /openapi.json, /skill.md, /agents.txt and /mcp at the origin root and reads no
    // discovery document at all. Being correct at our own address and absent from the conventional
    // one is a distinction only the spec cares about.
    await test('the conventional agent paths answer', async () => {
        const expected: Array<[string, string]> = [
            ['/openapi.json', 'application/json'],
            ['/skill.md', 'text/markdown'],
            ['/agents.txt', 'text/plain'],
            ['/.well-known/webmcp.json', 'application/json'],
            ['/.well-known/x402.json', 'application/json'],
        ];
        for (const [p, ct] of expected) {
            const r = await text(p);
            assert(r.status === 200, `${p} → ${r.status}`);
            assert(r.ct.includes(ct), `${p} content-type ${r.ct}, expected ${ct}`);
        }
    });

    await test('/openapi.json is the whole contract, not a stub', async () => {
        const spec = await (await fetch(`${BASE}/openapi.json`)).json() as any;
        assert(typeof spec.openapi === 'string', 'no openapi version field');
        const n = Object.keys(spec.paths ?? {}).length;
        assert(n > 100, `expected the full contract, got ${n} paths`);
    });

    await test('skill.md has frontmatter with a name and a description', async () => {
        const body = (await text('/skill.md')).body;
        assert(body.startsWith('---\n'), 'no frontmatter');
        const fm = body.slice(4, body.indexOf('\n---', 4));
        assert(/^name:\s*\S+/m.test(fm), 'frontmatter has no name');
        assert(/^description:\s*\S+/m.test(fm), 'frontmatter has no description');
    });

    // The rail is real and settles on a test network. That is stated in the document rather than
    // left to be discovered after a transfer, and it is derived from the network registry, so a
    // config flip to mainnet changes this answer with no edit here.
    await test('x402 discovery names the network it actually settles on', async () => {
        const x = await (await fetch(`${BASE}/.well-known/x402.json`)).json() as any;
        assert(typeof x.network === 'string' && x.network.length > 0, 'no network');
        assert(typeof x.testnet === 'boolean', 'testnet flag missing — a buyer must not have to infer it');
        if (x.testnet) assert(typeof x.notice === 'string', 'a testnet rail must say so in plain words');
        assert(x.settlement?.custodial === false, 'settlement must declare that this node holds no funds');
        for (const a of x.assets ?? []) {
            assert(/^0x[0-9a-fA-F]{40}$/.test(a.address), `bad asset address: ${a.address}`);
        }
    });

    await test('the MCP server answers on /mcp as well as /v1/mcp', async () => {
        // Same handler, so the same unauthenticated body gets the same answer on both paths.
        const [alias, canonical] = await Promise.all(['/mcp', '/v1/mcp'].map(async p => {
            const r = await fetch(`${BASE}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            return `${r.status} ${await r.text()}`;
        }));
        assert(canonical.startsWith('401 ') && alias === canonical, `/mcp → ${alias}; /v1/mcp → ${canonical}`);
    });

    // The app-origin half of this — that the node's file does not answer there — moved to
    // e2e-app-origin.ts (Phase 8) for the reason given at the apex-only guard above. What the apex
    // serves is still this suite's business.
    await test('robots.txt is served on the apex', async () => {
        const apex = await text('/robots.txt');
        assert(apex.status === 200 && apex.body.includes('Content-Signal'), 'apex robots.txt missing');
    });

    // THE REFUSAL THIS SUITE OWES.
    //
    // Every public document here is generated from the public-page registry: the sitemap, the head
    // metadata, the .md mirrors and the llms.txt index all walk the same list. That is a
    // convenience until you ask what happens to a path that is NOT on it, and then it is the
    // access boundary — because the mirror renders a page's content as markdown to anyone, with no
    // auth, and the authenticated surfaces of this node live under the same /v1/ prefix as the
    // public ones. A mirror that fell back to "render whatever is at this path" would hand an
    // anonymous reader /v1/admin and /v1/profile.
    //
    // The registry is what stops it: markdownMirrorsRouter registers one route per registry entry
    // and nothing else, so the refusal is structural. This asserts that it stays structural.
    await test('a page that is not in the public registry gets no markdown mirror', async () => {
        for (const p of ['/v1/admin.md', '/v1/profile.md', '/v1/chat.md', '/v1/nonexistent-page.md']) {
            const r = await text(p);
            assert(r.status === 404, `${p} → ${r.status}, expected 404: only registry pages are mirrored`);
        }
        // …and a registry page still is, so the assertion above is about the registry rather than
        // about mirrors being broken.
        const real = await text('/v1/glossary.md');
        assert(real.status === 200, `/v1/glossary.md → ${real.status}, the mirror machinery is down`);
    });

    // The other half of the same boundary, and the one that carries a status rather than a
    // missing route. Everything this suite asserts is that a document is PUBLIC, and a suite that
    // only ever proves things are reachable cannot tell an open door from a working one. These are
    // the surfaces the node deliberately does not advertise: no registry entry, no sitemap line,
    // no llms.txt mention. An anonymous reader has to be refused at each of them, by status.
    await test('the surfaces the node does not advertise refuse an anonymous reader', async () => {
        for (const p of ['/v1/admin/config', '/v1/admin/stats', '/v1/memory', '/v1/agents']) {
            const r = await text(p);
            assert(r.status === 401 || r.status === 403,
                `${p} → ${r.status}, expected 401 or 403 for an unauthenticated reader`);
        }
    });

    await test('the root serves plain text to a plain-text client', async () => {
        const r = await text('/', { Accept: 'text/plain' });
        assert(r.ct.includes('text/plain'), `Accept: text/plain → ${r.ct}`);
        assert(r.body.length > 100, 'plain-text body is empty');
    });

    await test('the HTML head points at llms.txt and identifies the organization', async () => {
        const h = await text('/', { Accept: 'text/html' });
        assert(h.body.includes('href="/llms.txt"'), 'no link to llms.txt in the head');
        // Whitespace-insensitive, and that is the point of the change rather than a convenience.
        // This used to match `"@type": "Organization"` with the one space that the hand-written
        // block in spa.html happened to carry. The block is now built from this node's own config
        // and serialized by JSON.stringify, which emits no space — so the assertion went red while
        // the fact it exists to protect was still true. It was pinning the formatting of one
        // implementation, not the presence of the structured data.
        const compact = h.body.replace(/"\s*:\s*"/g, '":"');
        assert(compact.includes('"@type":"Organization"'), 'no Organization JSON-LD');
        // The node names ITSELF here. A second node used to serve aimeat.io's operator in this
        // block, so asserting only that the block exists would have passed on the bug.
        assert(compact.includes('"@type":"SoftwareApplication"'), 'no SoftwareApplication JSON-LD');
    });

    // Two help prompts: the builder's manual at /v1/help/prompt, and the one a person pastes into a
    // consumer AI at /v1/help/prompt/person. The person's prompt has to work in an AI that cannot
    // fetch anything, so it carries this node's address already filled in and asks for no fetch.
    await test('the person help prompt is served as filled-in markdown, without auth', async () => {
        const r = await text('/v1/help/prompt/person');
        assert(r.status === 200, `status ${r.status}`);
        assert(r.ct.includes('text/markdown'), `content-type ${r.ct}`);
        assert(!r.body.includes('{{'), 'a template variable was left unfilled');
        assert(/https?:\/\/\S+\/v1\/home\b/.test(r.body), 'the home page address is not filled in');
        assert(/profile/i.test(r.body) && /interview/i.test(r.body), 'the prompt does not start a newcomer at the profile interview');
        assert(!r.body.includes('Paste this to your AI'), 'the preamble for the reader of the file was served too');
        assert(!/RFC 8628|device-authorize|GET \S+\/v1\//.test(r.body), 'the person prompt carries the builder manual');
    });

    await test('the builder help prompt stays where it was', async () => {
        const r = await text('/v1/help/prompt');
        assert(r.status === 200 && r.ct.includes('text/markdown'), `status ${r.status} ${r.ct}`);
        assert(r.body.includes('RFC 8628'), 'the builder prompt lost its content');
    });

    await test('FAILURE: an unknown help prompt answers 404', async () => {
        const r = await text('/v1/help/prompt/nobody');
        assert(r.status === 404, `unknown help prompt → ${r.status}, expected 404`);
    });

    console.log(`\n  ${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
})();
