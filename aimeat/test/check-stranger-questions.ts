/**
 * @file test/check-stranger-questions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every route and tool that names a thing is asked by a stranger in some suite, or says why not.
 *
 *   WHY. Accounts of people who do not know each other share one node, so nobody may learn of another
 *   one's closed thing, not even that it exists. The stranger suites ask that of each kind of thing
 *   (test/helpers/stranger/kind.ts). They can only ask what a kind claims, and a route nobody claimed was
 *   a route nobody asked: on 2026-12-26 that was 806 of the 1430 routes with a parameter.
 *
 *   WHAT NAMES A THING. A route with a path parameter; a route without one whose query or body has a
 *   field for an id, an account or an address (NAMES); a tool with any argument. Everything else has
 *   nothing to be asked about: test/e2e-stranger-lists.ts calls it as it is, with alice's things in the
 *   node, and finds her word in the answer. The routes under /v1/admin/ are called there too, and refused.
 *
 *   WHAT AN ANSWER IS. security/stranger-questions/<area>.json holds the ones no kind can ask, one entry
 *   for each route (`GET /v1/x/{y}`) or tool, never a pattern: a pattern would answer for a route that is
 *   not written yet. `class` is one of CLASSES, and `why` is a sentence of its own.
 *
 *   WHAT FAILS: a route or tool that is neither asked nor answered; an answer for one that is asked, or
 *   that is gone; a class that is none of the five; `elsewhere` without the suite that proves it.
 * @structure CLASSES · NAMES · Answer · namedThings · problems · main
 * @usage cd aimeat && pnpm check:stranger-questions
 *   pnpm check:stranger-questions --open=v1/finance,aimeat_finance   the open ones that start so, one a line;
 *   without a leading slash, which Git Bash would turn into a Windows path. `--open=` lists them all.
 * @version-history
 *   2026-12-26 -- Moved from scripts/: it reads the kinds in test/helpers/, which the built package does not have.
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 3).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../src/tool-catalog/definitions.js';
import { strangerKinds } from './helpers/stranger/all.js';
import { PAPER_WORLD } from './helpers/stranger/world.js';
import { contract, operationsUnder } from './helpers/stranger-pairs.js';

/** Why a route or a tool that names something is not asked with a closed thing of another account. */
export const CLASSES: Record<string, string> = {
    public: 'It answers everybody the same, and what it names is no account\'s: a document, a prompt, a schema.',
    own: 'It names only the caller\'s own: the name is read in the caller\'s own account and nowhere else.',
    operator: 'Only an operator is answered, outside /v1/admin/.',
    peer: 'Another AIMEAT or an outside service calls it, with a signature or a secret of its own.',
    elsewhere: 'Another suite asks it with a stranger, because the thing needs what this node cannot make. `suite` names it.',
};
/** A query or body field that names a thing or an account. */
const NAMES = /(^|_)(id|gaii|ghii|owner|ref|ws|workspace|organism|agent|app|slug)$|[a-z](Id|Ref|Gaii|Ghii)$/;
const DIR = new URL('../security/stranger-questions/', import.meta.url);

interface Answer { class: string; why: string; suite?: string }
interface Answers { routes: Record<string, Answer>; tools: Record<string, Answer> }

/** What names a thing, and which of it a kind asks about. */
export function namedThings(): { routes: Map<string, boolean>; tools: Map<string, boolean> } {
    const kinds = Object.values(strangerKinds).flat();
    const routes = new Map<string, boolean>();
    for (const op of operationsUnder(contract(), (path) => !path.startsWith('/v1/admin/'))) {
        if (!op.path.includes('{') && ![...op.query, ...op.fields].some((f) => NAMES.test(f))) continue;
        routes.set(`${op.method} ${op.path}`, kinds.some((k) => k.under(op.path, op.method.toLowerCase())));
    }
    const tools = new Map<string, boolean>();
    for (const t of CLI_FALLBACK_TOOL_DEFINITIONS) {
        if (!Object.keys(t.input).some((name) => name !== 'node')) continue;
        tools.set(t.name, kinds.some((k) => k.args(PAPER_WORLD, t.input as Record<string, unknown>, 'x', t.name) !== null));
    }
    return { routes, tools };
}

/** The open questions and the answers that no longer hold, each as a line. */
export function problems(found: ReturnType<typeof namedThings>, files: Record<string, Answers>): { open: string[]; stale: string[] } {
    const open: string[] = [];
    const stale: string[] = [];
    for (const part of ['routes', 'tools'] as const) {
        const answered = new Set<string>();
        for (const [file, answers] of Object.entries(files)) {
            for (const [name, a] of Object.entries(answers[part])) {
                const asked = found[part].get(name);
                if (asked === undefined) stale.push(`${file}: ${name} is not there, or names nothing`);
                else if (asked) stale.push(`${file}: ${name} is asked by a kind, so take its answer away`);
                if (answered.has(name)) stale.push(`${file}: ${name} is answered twice`);
                if (!(a.class in CLASSES)) stale.push(`${file}: ${name} has the class "${a.class}", which is none of ${Object.keys(CLASSES).join(', ')}`);
                if (!a.why || a.why.length < 20) stale.push(`${file}: ${name} does not say why`);
                if (a.class === 'elsewhere' && (!a.suite || !existsSync(new URL(`../test/${a.suite}`, import.meta.url)))) stale.push(`${file}: ${name} names no suite of test/`);
                answered.add(name);
            }
        }
        for (const [name, asked] of found[part]) if (!asked && !answered.has(name)) open.push(name);
    }
    return { open, stale };
}

function main(): void {
    const files = Object.fromEntries(readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => [f, JSON.parse(readFileSync(new URL(f, DIR), 'utf8')) as Answers]));
    const found = namedThings();
    const { open, stale } = problems(found, files);
    const only = process.argv.find((a) => a.startsWith('--open='))?.slice(7).split(',');
    if (only) {
        for (const name of open) if (only.some((p) => (name.split(' ')[1]?.slice(1) ?? name).startsWith(p))) console.log(name);
        return;
    }
    const asked = (m: Map<string, boolean>) => [...m.values()].filter(Boolean).length;
    console.log(`stranger questions: ${found.routes.size} routes and ${found.tools.size} tools name a thing; ${asked(found.routes)} and ${asked(found.tools)} are asked by a stranger`);
    if (!open.length && !stale.length) return console.log('✓ the others say why not');
    for (const line of stale) console.error(`✗ ${line}`);
    for (const name of open.slice(0, 40)) console.error(`✗ ${name}: no stranger asks it. Add it to a kind in test/helpers/stranger/, or answer it in security/stranger-questions/`);
    if (open.length > 40) console.error(`  and ${open.length - 40} more: pnpm check:stranger-questions --open=`);
    process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
