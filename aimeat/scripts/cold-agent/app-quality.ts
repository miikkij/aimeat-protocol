/**
 * @file app-quality.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a cold agent's published app is like, beyond "it exists".
 *
 *   "Published" says the agent found the door. It does not say whether the app follows the build
 *   specification, and that is the question a change to the specification's wording has to be
 *   measured against: a calmer text that publishes as often and breaks more rules is worse. So the
 *   published bytes are read back and put through the node's own publish-time lint
 *   (services/app/artifact-lint.ts, the same function every publish door calls), plus a few facts
 *   the specification asks of every app and the lint does not look at.
 *
 *   Facts, not a score. Which of them matter is for whoever reads two reports side by side.
 * @structure appQuality(baseUrl, ownerName, filename, toolCalls) → AppQuality
 * @usage const q = await appQuality(ctx.baseUrl, ctx.ownerName, app.filename, ctx.metrics.toolCalls);
 * @version-history
 *   v1.3.0 — 2026-11-27 — publishedHtml is exported: the Atelier build bench reads the same bytes for
 *     its own measures (bench-measure.ts).
 *   v1.2.3 — 2026-11-08 — appQuality takes the owner's token, so an app opened only to members is read.
 *   v1.2.2 — 2026-11-08 — The page is read through a redirect to `<label>.apps.localhost` by asking the
 *     node's address with that Host; Node could not resolve the name and the run stopped.
 *   v1.2.1 — 2026-09-20 — A kit alias goes into its pattern through utils/regex-literal. The escape
 *     here covered `$` and left the backslash, which is the character that changes what the pattern
 *     means (CodeQL js/incomplete-sanitization, alert 1644).
 *   v1.2.0 — 2026-09-19 — The Design Book round trip (searched, adopted, proposed back), how many of
 *     the kit's components the page calls, how many styles it made for itself, the libraries it
 *     read about, and whether it keeps its own colours. The book held 90 parts and none from a
 *     builder; whether that starts to move is only visible if a run's report says what it did there.
 *   v1.2.1 — 2026-11-19 — The Classic track is retired: tier "build-app" is reported as the retired
 *     address it now is, and a page that is not an Atelier app as NOT ATELIER.
 *   v1.1.0 — 2026-09-19 — The build track. The measurement passed three Classic apps in a row as
 *     good on the day the developer was handed a Classic app by a model that had started on
 *     Atelier and changed over because Classic was quicker to begin. Nothing here looked at which
 *     track an app was on, so the thing he was angry about was invisible to it.
 *   v1.0.0 — 2026-09-18 — Initial.
 */
import type { AimeatConfig } from '../../src/config.js';
import { lintAppArtifact } from '../../src/services/app/artifact-lint.js';
import { genreKeptShare, ownClassNames } from '../../src/services/app/internal/genre-fork.js';
import { buildNotesDeclared } from '../../src/services/design-book-record/build-notes.js';
import { ATELIER_COMPONENTS } from '../../src/services/builder/atelier-prompt.js';
import { regexLiteral } from '../../src/utils/regex-literal.js';

/** `app` is the shell every Atelier page calls, so it says nothing about what was used. */
const KIT_NAMES = new Set([...ATELIER_COMPONENTS.map(c => c.id), 'dialog', 'toast', 'chart', 'gauge', 'kanban', 'plan', 'schedule', 'map', 'atlas', 'queue', 'health', 'console', 'rating', 'steps', 'radar', 'mosaic', 'bottomNav', 'aide', 'fx', 'scene3d', 'mural'].filter(n => n !== 'app'));

export interface AppQuality {
    bytes: number;
    /** Pitfall ids the node's publish lint reports on these bytes. */
    blocking: string[];
    warnings: string[];
    /** Hosts other than the node that the app loads a script or a stylesheet from. The spec allows none. */
    externalHosts: string[];
    loadsAuthLib: boolean;
    viewportMeta: boolean;
    /** Whether the run read the build specification over MCP before it published, and which sections. */
    readSpec: boolean;
    sectionsRead: string[];
    /** Whether the publish carried the spec token the specification hands out. */
    sentSpecToken: boolean;
    /** What the head declares in `aimeat-track`, or null. */
    declaredTrack: string | null;
    /** Whether the page loads the Atelier kit, which is what makes an app an Atelier app. */
    loadsAtelier: boolean;
    /** The `aimeat-register` the head names: the genre it was forked from, or its own. Null when absent or still the shell's placeholder. */
    register: string | null;
    /** Whether the run read the ATELIER build specification over MCP, and which parts. */
    atelierPartsRead: string[];
    /** The languages the head declares. Two is the default on this node. */
    locales: string[];
    /** Whether the page reads its words from a dictionary, which is what lets the switch change them. */
    usesDictionary: boolean;
    /** The share of its genre's own styles the page kept, or null when it names no shipped genre. */
    genreKept: number | null;
    /** What the run did at the Design Book: looked, took a proven part, gave one back. */
    book: { searched: number; adopted: number; proposed: number };
    /** Distinct components of the Atelier kit the page calls (`AIMEAT.atelier.<name>(` or `a.<name>(`). */
    kitComponents: string[];
    /** Styles the page made for itself, beyond the kit and its genre. */
    ownStyles: number;
    /** The level the page states (`proto`, `plain`, `fine`), or null when it states none. */
    level: string | null;
    /** Whether the page mounts a mosaic, the one thing that draws an adopted arrangement. */
    mountsMosaic: boolean;
    /** The Design Book parts the page says it was built from, which a publish counts as used. */
    bookPartsNamed: string[];
    /** Whether the page carries its arrangement as data, which a first publish stores. */
    carriesLayout: boolean;
    /** How many reasons the page wrote down, by list; null when it carries no build notes. */
    buildNotes: { took: number; passed: number; made: number; problems: number } | null;
    /** Whether the run was shown the Design Book's one-page map, by either road. */
    sawBookMap: boolean;
    /** `fixed` keeps its own colours, `follows` changes with the person's theme; null when not said. */
    light: string | null;
    /** Every template id the run fetched, in order: which shell or genre it started from, and what it moved to. */
    templatesFetched: string[];
}

interface Call { name: string; input: unknown; isError: boolean }

/** Every name the page bound to the kit (`var K = A.atelier`), with `a` and `A` kept for the old pages. */
function kitAliases(html: string): string[] {
    const bound = [...html.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*[\w$.]*\.atelier\b(?!\.)/g)].map(m => regexLiteral(m[1]));
    return [...new Set(['a', 'A', ...bound])];
}

/**
 * The published page's bytes. The node may answer with a redirect to the app's own subdomain, and on
 * a local node that is `<label>.apps.localhost`, a name Node's resolver does not find on Windows
 * ("fetch failed", which stopped a whole run on 2026-11-08). Such a redirect is followed by asking
 * the node's own address with the subdomain as the Host, which is what a browser's lookup reaches.
 */
export async function publishedHtml(url: string, token?: string): Promise<string> {
    // The owner's token reads an app opened only to members: anonymously it answers 401, and the
    // family list of 2026-11-08 measured as an empty, Classic, level-less page three times out of three.
    const res = await fetch(url, { redirect: 'manual', headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        let to = new URL(res.headers.get('location')!, url);
        if (to.hostname.endsWith('.localhost')) {
            // A members-only app answers its access link with a cookie and a second redirect, so the
            // hops carry the cookies they are given, up to four.
            const { request } = await import('node:http');
            let cookie = '';
            for (let hop = 0; hop < 4; hop++) {
                const r = await new Promise<{ status: number; body: string; location?: string; setCookie: string[] }>((resolve) => {
                    const req = request({ host: '127.0.0.1', port: to.port || 80, path: to.pathname + to.search, headers: { Host: to.host, ...(cookie ? { Cookie: cookie } : {}) } }, (m) => {
                        let body = '';
                        m.setEncoding('utf8');
                        m.on('data', (c: string) => { body += c; });
                        m.on('end', () => resolve({ status: m.statusCode ?? 500, body, location: m.headers.location, setCookie: m.headers['set-cookie'] ?? [] }));
                    });
                    req.on('error', () => resolve({ status: 599, body: '', setCookie: [] }));
                    req.end();
                });
                if (r.setCookie.length) cookie = [cookie, ...r.setCookie.map(c => c.split(';')[0])].filter(Boolean).join('; ');
                if (r.status >= 300 && r.status < 400 && r.location) { to = new URL(r.location, to); continue; }
                return r.status < 300 ? r.body : '';
            }
            return '';
        }
        const next = await fetch(to);
        return next.ok ? next.text() : '';
    }
    return res.ok ? res.text() : '';
}

export async function appQuality(baseUrl: string, ownerName: string, filename: string, toolCalls: Call[], ownerToken?: string): Promise<AppQuality> {
    const html = await publishedHtml(`${baseUrl}/v1/apps/${encodeURIComponent(ownerName)}/${encodeURIComponent(filename)}?mode=inline`, ownerToken).catch(() => '');
    const lint = html
        ? await lintAppArtifact(html, { baseUrl, nodeId: 'cold-agent' } as AimeatConfig)
        : { blocking: [], warnings: [] };
    const node = new URL(baseUrl).host;
    const hosts = new Set<string>();
    for (const m of html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["'](https?:)?\/\/([^/"']+)/gi)) {
        if (m[2] !== node) hosts.add(m[2]);
    }
    const tiers = toolCalls
        .filter(c => c.name === 'aimeat_handbook_get' && !c.isError)
        .map(c => String((c.input as { tier?: unknown } | null)?.tier ?? ''))
        .filter(t => t === 'build-app' || t.startsWith('build-app/'));
    const publish = toolCalls.filter(c => /^aimeat_app_(publish|draft_publish)$/.test(c.name));
    const atelierTiers = toolCalls
        .filter(c => c.name === 'aimeat_handbook_get' && !c.isError)
        .map(c => String((c.input as { tier?: unknown } | null)?.tier ?? ''))
        .filter(t => t === 'build-app-atelier' || t.startsWith('build-app-atelier/'));
    const templates = toolCalls
        .filter(c => c.name === 'aimeat_app_template_get' && !c.isError)
        .map(c => String((c.input as { id?: unknown } | null)?.id ?? ''))
        .filter(Boolean);
    const meta = (name: string): string | null => {
        const m = html.match(new RegExp('<meta[^>]+name=["\']' + name + '["\'][^>]*content=["\']([^"\']*)["\']', 'i'));
        return m ? m[1].trim() : null;
    };
    const register = meta('aimeat-register');
    return {
        bytes: html.length,
        blocking: lint.blocking.map(f => f.pitfall),
        warnings: lint.warnings.map(f => f.pitfall),
        externalHosts: [...hosts],
        loadsAuthLib: /\/v1\/libs\/aimeat-auth\.js/.test(html),
        viewportMeta: /<meta[^>]+name=["']viewport["']/i.test(html),
        readSpec: tiers.includes('build-app'),
        sectionsRead: tiers.filter(t => t !== 'build-app').map(t => t.slice('build-app/'.length)),
        sentSpecToken: publish.some(c => /"spec_token"\s*:\s*"(spec|atelier)-/.test(JSON.stringify(c.input))),
        declaredTrack: meta('aimeat-track'),
        // The node's own test (loadsAtelierKit in app-artifact-lint.ts): the script OR the
        // stylesheet. A forked genre is a committed page on the kit's stylesheet and boot script and
        // may never call the component library; the first version of this line asked for the script
        // only and failed a run that had read three parts of the specification and forked a genre.
        loadsAtelier: /aimeat-atelier\.(js|css)/i.test(html),
        register: register && !/^REPLACE-ME/i.test(register) ? register : null,
        atelierPartsRead: atelierTiers.map(t => t.slice('build-app-atelier'.length).replace(/^\//, '') || 'start'),
        templatesFetched: [...new Set(templates)],
        book: {
            searched: toolCalls.filter(c => c.name === 'aimeat_designbook_search' || c.name === 'aimeat_designbook_get').length,
            adopted: toolCalls.filter(c => c.name === 'aimeat_designbook_adopt' && !c.isError).length,
            proposed: toolCalls.filter(c => c.name === 'aimeat_designbook_propose' && !c.isError).length,
        },
        // Names the kit HAS (the catalogue the specification renders from, plus the families it
        // describes outside that table). The first version counted any method on a variable called
        // `a`, and reported `splice` as a component.
        // Through any name the page gave the kit (`K = A.atelier`): a run that called it `K` was
        // reported as using no component at all.
        kitComponents: [...new Set([...html.matchAll(new RegExp(`\\b(?:AIMEAT\\.atelier|${kitAliases(html).join('|')})\\.([a-z][A-Za-z]+)\\s*\\(`, 'g'))].map(m => m[1]).filter(n => KIT_NAMES.has(n)))],
        ownStyles: ownClassNames(html).length,
        level: meta('aimeat-level'),
        // Only a mosaic draws the stored arrangement a Design Book adopt writes, so a genre fork
        // without one cannot use a single part of the Book.
        mountsMosaic: /\.mosaic\s*\(\s*\{/.test(html),
        // What the publish records without a call: the parts the page names, and its layout as data.
        bookPartsNamed: (meta('aimeat-book-parts') ?? '').split(/[\s,]+/).filter(Boolean),
        carriesLayout: /<script\b[^>]*\bid\s*=\s*["']aimeat-layout["']/i.test(html),
        // The reasons the builder wrote down, by list (app-build-notes.ts): null when it wrote none.
        buildNotes: (() => { const n = buildNotesDeclared(html); return n ? { took: n.notes.took.length, passed: n.notes.passed.length, made: n.notes.made.length, problems: n.problems.length } : null; })(),
        // The whole Book on one page reaches a builder two ways: part `libraries` of the
        // specification ends with it, and a search given nothing answers it.
        sawBookMap: atelierTiers.includes('build-app-atelier/book') || atelierTiers.includes('build-app-atelier/libraries')
            || toolCalls.some(c => c.name === 'aimeat_designbook_search' && !c.isError && Object.keys((c.input as object | null) ?? {}).length === 0),
        light: meta('aimeat-light'),
        locales: (meta('aimeat-locales') ?? '').split(/\s+/).filter(Boolean),
        usesDictionary: /i18n\.use\(|AIMEAT\.i18n|data-t=|data-i18n/.test(html),
        genreKept: register && register.startsWith('genre-') ? genreKeptShare(html, register.slice('genre-'.length)) : null,
    };
}

/** Is this an Atelier app in fact and not in name: the kit is loaded and the register is a real one. */
/** On the Atelier track: the kit, and a register or a level whose owner chose to have none. */
export const onAtelier = (q: AppQuality): boolean => q.loadsAtelier && (!!q.register || q.level === 'proto' || q.level === 'plain');

/** One line for the report: what was wrong first, then what was read. */
export function describeQuality(q: AppQuality): string {
    const wrong = [
        ...q.blocking.map(b => `blocking ${b}`),
        ...q.warnings.map(w => `warning ${w}`),
        ...q.externalHosts.map(h => `loads from ${h}`),
        // A Classic app mounts sign-in itself, so the library has to be there. An Atelier page gets
        // it from the shell or the boot script, and a page nobody signs in to needs none.
        ...(q.loadsAuthLib || onAtelier(q) ? [] : ['no aimeat-auth']),
        ...(q.viewportMeta ? [] : ['no viewport meta']),
    ];
    // Tier "build-app" is the retired Classic address, which serves the Atelier text since 2026-11-19;
    // reading it means the agent followed an old pointer. The Atelier parts are reported beside the track.
    const read = q.readSpec ? `asked for the retired build-app address${q.sectionsRead.length ? ' + ' + q.sectionsRead.join(', ') : ''}`
        : onAtelier(q) ? 'no retired address read, as it should be' : 'did NOT read the spec';
    const track =`${onAtelier(q) ? 'ATELIER' : q.loadsAtelier ? 'Atelier kit, no register' : 'NOT ATELIER'}${q.register ? ' (' + q.register.slice(0, 40) + ')' : ''}`
        + `; Atelier spec ${q.atelierPartsRead.length ? 'read: ' + q.atelierPartsRead.join(', ') : 'not read'}`
        + `; templates ${q.templatesFetched.length ? q.templatesFetched.join(' → ') : 'none'}`
        + `; languages ${q.locales.join(' ') || 'NONE DECLARED'}${q.locales.length >= 2 && !q.usesDictionary ? ' (declared, but no dictionary in the page)' : ''}`
        + (q.genreKept === null ? '' : `; kept ${Math.round(q.genreKept * 100)} % of its genre`)
        + `; light ${q.light ?? 'not said'}`
        + `; level ${q.level ?? 'NOT STATED'}`
        + `; Book map ${q.sawBookMap ? 'seen' : 'NOT seen'}`
        + `; mosaic ${q.mountsMosaic ? 'MOUNTED' : 'not mounted'}`
        + `; Book parts named ${q.bookPartsNamed.length ? q.bookPartsNamed.join(' ') : 'NONE'}; layout as data ${q.carriesLayout ? 'yes' : 'no'}`
        + `; reasons ${q.buildNotes ? `took ${q.buildNotes.took}, passed ${q.buildNotes.passed}, made ${q.buildNotes.made}${q.buildNotes.problems ? ` (${q.buildNotes.problems} malformed)` : ''}` : 'NONE WRITTEN'}`
        + `; Design Book searched ${q.book.searched}, adopted ${q.book.adopted}, proposed ${q.book.proposed}`
        + `; kit components ${q.kitComponents.length ? q.kitComponents.join(' ') : 'none'}; own styles ${q.ownStyles}`;
    return `${track}; ${Math.round(q.bytes / 1024)} kB; ${wrong.length ? wrong.join(', ') : 'nothing the lint or the head checks object to'}; ${read}; spec token ${q.sentSpecToken ? 'sent' : 'not sent'}`;
}
