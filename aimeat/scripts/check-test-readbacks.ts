/**
 * @file scripts/check-test-readbacks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ratchet on Rule 2b in the registered E2E suites (docs/coding-guidelines/testing-requirements.md):
 *   a write a test asserts as done is read back later in that test or the next one, and a write a test
 *   asserts as refused is followed by a read that shows nothing changed. Today's rows are listed per suite
 *   in security/test-readback-baseline.json, and that list only shrinks.
 *
 *   WHY. Rule 2b bound new tests from 2026-12-14. The old suites were read against it on 2026-12-15: the
 *   reader below listed 1919 write rows and 1159 refusal rows in 539 suites, six agents judged every row
 *   and added 909 missing reads, and the rest were fixtures, reads the reader cannot see, POSTs that only
 *   read, or a refusal with nothing to read (Platform Development Notes doc-mxn6c4i71pr1, Round 9). This
 *   gate keeps a new row out, so that work is not undone one test at a time.
 *
 *   WHAT IS A ROW. scripts/lib/tool-result-coverage.ts reads each suite's syntax tree in its Rule 2b mode.
 *   A write is a REST route that is not a GET and not a POST that only reads (READ_ONLY_POST without
 *   WRITES_ALL_THE_SAME: an approval ends in `verify` and still stores one), a suite helper that names
 *   one, or a catalog MCP tool not annotated read-only and not called for one of its reads (READ_ACTION,
 *   WRITES_WITH). A write in a test named `Setup…`, `Seed…`, `Fixture: …`, `Cleanup…` or `Teardown…`
 *   is a fixture and never a row. A row is counted per suite, kind and write key, never per
 *   line, so moving a test changes nothing.
 *
 *   WHAT TAKES A ROW OFF. Any read in the same test or the next one; further away, a proof linked by
 *   resource: a read of the same name, a later write refused by the state, an id the next call works with
 *   (scripts/lib/readback-links.ts names every form). --proofs lists each such proof with its line.
 *
 *   WHAT IT CANNOT SEE. A write that no assertion speaks of, and a read whose cond would pass on any
 *   answer (`body.data !== undefined`): the reader asks for a read, a person judges what it proves. A new
 *   POST whose path ends in a reading word is taken as a read until WRITES_ALL_THE_SAME names it.
 *
 *   WHAT FAILS (--strict, the gate):
 *     - a suite, kind and key with more rows than the list holds (a NEW row: read the result back);
 *     - fewer rows than the list holds (lower it: pnpm check:test-readbacks --update, which only lowers);
 *     - a listed suite with no reason.
 *   --seed rewrites the whole list from today's rows. It forgives every row, so it is a decision for the
 *   developer and never maintenance.
 * @structure
 *   - READ_ONLY_POST, WRITES_ALL_THE_SAME: the POST paths that only read, and those that look so and write
 *   - readbackRows(): every row of every registered suite
 *   - compare(): the rows against the list
 *   - main(): --strict exits 1; --update lowers the list; --seed rewrites it
 * @usage
 *   cd aimeat && pnpm check:test-readbacks           # the gate (strict)
 *   cd aimeat && pnpm check:test-readbacks:report    # report only
 *   cd aimeat && pnpm check:test-readbacks --update  # lower the list after rows were fixed
 *   cd aimeat && pnpm check:test-readbacks --proofs  # each proof further away than the next test, to read by hand
 * @version-history
 *   v1.2.1 — 2026-12-26 — aimeat_csm lock_get only reads a lock.
 *   v1.2.0 — 2026-12-25 — Two widenings: WRITES_ALL_THE_SAME (approvals, second factors, keys, revokes), and a call
 *     bound as `{ status }` is a row. They added 39 and 217 rows; the note of the list says so.
 *   v1.1.0 — 2026-12-25 — The reader sees a proof further away than the next test, linked by resource; more POSTs and
 *     tool actions that only read; --proofs. The list fell from 1833 rows, and each reason names its rows' classes.
 *   v1.0.1 — 2026-12-16 — A helper's name goes into its pattern through utils/regex-literal, which
 *     escapes the backslash too; the old escape covered `$` only (CodeQL js/incomplete-sanitization 1890).
 *   v1.0.0 — 2026-12-15 — Initial, seeded after the six-agent round over the old suites.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../src/tool-catalog/definitions.js';
import { regexLiteral } from '../src/utils/regex-literal.js';
import { analyzeSuite } from './lib/tool-result-coverage.js';
import { routeMatchers, namedRoutes, helperRoutes } from './lib/route-refusals.js';
import { registeredSuites } from './check-denial-coverage.js';

const require = createRequire(import.meta.url);
const { parse: parseYaml } = require('yaml') as typeof import('yaml');

const ROOT = process.cwd();
const LIST_FILE = join(ROOT, 'security', 'test-readback-baseline.json');
/** A QUESTION: nobody has read these rows yet. A JUDGED reason is the ANSWER that every row was read by hand. */
const PLACEHOLDER = 'DEBT';
const SEED_REASON = `${PLACEHOLDER}: rows the reader listed when the gate was seeded; nobody has read them yet. Add the read, or replace `
    + 'this line with the class of each row (the note names the classes).';

/** The parity suite calls every tool with made-up input on two surfaces; it has no subject to read back. */
const SKIP = new Set(['e2e-cli-mcp-parity']);

/** A POST that only reads: a search, a check, a preview, a JSON-RPC call, a token poll. */
export const READ_ONLY_POST = /\/(?:search|query|lookup|check|preview|validate|evaluate|estimate|quote|plan|dry-run|resolve|catalog\/request|resources\/read|token|introspect|verify|count|stats|mcp)(?:\/|$)|\/v1\/mcp$|\/a2a|^\/v1\/(?:federation\/(?:memory\/list|genesis-memory-read|test)|memory\/(?:list-remote|bundle)|connections\/\{id\}\/read\/\{resource\}|apps\/backup\/inspect|admin\/apps\/watermark\/decode)$/;
/** Paths that hold one of those words and still store something: an approval, a second factor, a key, a revoke, a sign-in. */
export const WRITES_ALL_THE_SAME = new RegExp('^/v1/(?:' + [
    'agents/verify', 'agents/\\{name\\}/identities/verify', 'mcp/(?:register|token/revoke|authorize-consent)',
    'ghii/(?:totp/verify|email/verify|passkeys/register/verify|login/passkey/verify|verify/(?:finish|eudiw|eudiw/callback))',
    'admin/security/incidents/\\{id\\}/resolve', 'apps/\\{owner\\}/\\{filename\\}/(?:parties/verify|domains/\\{domain\\}/check)',
    'tracked-responses/\\{id\\}/evaluate',
].join('|') + ')$');
/** An action of a multi-action tool that only reads, and the other inputs that make a write tool a read. */
const READ_ACTION = /\baction\s*:\s*['"](?:list|get|read|show|status|versions|buyers|reminders|state|catalogue|templates|explorer|lock_get)['"]/;
/** The first step of propose-then-confirm: the input is written out in the call and holds no token, so nothing is applied. */
const proposes = (tool: string, call: string): boolean => /^aimeat_operator_(?:agent_configure|ai_config)$/.test(tool)
    && /_(?:configure|config)['"]\s*,\s*(?:arguments\s*:\s*)?\{/.test(call) && !/confirm_token|purchase_limit|\.\.\./.test(call);
/** A tool that writes only when the call names this input; without it the same tool answers the state. */
const WRITES_WITH: Record<string, RegExp> = {
    aimeat_files_get: /\bas\s*:\s*['"]store['"]/,
    aimeat_commerce_beneficiary_approve: /\bstate\s*:/,
    aimeat_commerce_beneficiary_splits: /\bremove_ext\s*:/,
    aimeat_admin_possible_payouts: /\b(?:nonce|reference)\b/,
    aimeat_compliance_report: /\bapprovals_export\s*:\s*['"](?:start|cancel)['"]/,
    aimeat_trail_list: /\bexport\s*:\s*['"](?:start|cancel)['"]/,
};
const readsOnly = (tool: string, call: string): boolean => READ_ACTION.test(call) || proposes(tool, call)
    || (tool in WRITES_WITH && !WRITES_WITH[tool]!.test(call) && !call.includes('...'));

export type RowKind = 'write-no-readback' | 'refusal-no-read';
export interface Row { suite: string; line: number; key: string; kind: RowKind }
interface ListFile { note: string; suites: Record<string, { reason: string; rows: Record<string, number> }> }

const readsOnlyPost = (path: string): boolean => READ_ONLY_POST.test(path) && !WRITES_ALL_THE_SAME.test(path);
export const isWriteRoute = (k: string): boolean => !k.startsWith('GET ') && !(k.startsWith('POST ') && readsOnlyPost(k.slice(5)));
const rowId = (r: Pick<Row, 'kind' | 'key'>): string => `${r.kind} :: ${r.key}`;

/** Every row of every registered suite (see the header). `onProof` gets each write a linked proof took off, for --proofs. */
export function readbackRows(root = ROOT, onProof?: (r: Row & { form: string; at: number }) => void): Row[] {
    const spec = parseYaml(readFileSync(join(root, '..', 'openapi.yaml'), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
    const ops: string[] = [];
    for (const [p, o] of Object.entries(spec.paths)) for (const m of ['get', 'post', 'put', 'patch', 'delete']) if (o?.[m]) ops.push(`${m.toUpperCase()} ${p}`);
    const matchers = routeMatchers(ops);
    const defs = CLI_FALLBACK_TOOL_DEFINITIONS;
    const writeTools = new Set(defs.filter(t => t.annotations?.readOnlyHint !== true).map(t => t.name));
    const destructive = new Set<string>([...defs.filter(t => t.annotations?.destructiveHint === true).map(t => t.name), ...ops.filter(o => o.startsWith('DELETE '))]);

    const rows: Row[] = [];
    for (const path of registeredSuites(readFileSync(join(root, 'test', 'run-e2e-ci.ts'), 'utf8'))) {
        const suite = path.replace(/^test\//, '').replace(/\.ts$/, '');
        const file = join(root, path);
        if (SKIP.has(suite) || !existsSync(file)) continue;
        const text = readFileSync(file, 'utf8');
        const helpers = [...helperRoutes(text, matchers)].map(([name, routes]) => ({ call: new RegExp(`(?<![\\w$.])${regexLiteral(name)}\\s*\\(`), routes }));
        const known = new Map<string, string[]>();
        const keysOf = (s: string): string[] => {
            const before = known.get(s);
            if (before) return before;
            const keys = new Set<string>();
            for (const k of namedRoutes(s, matchers)) if (isWriteRoute(k)) keys.add(k);
            for (const h of helpers) if (h.call.test(s)) for (const k of h.routes) if (isWriteRoute(k)) keys.add(k);
            for (const t of s.match(/\baimeat_[a-z0-9_]+\b/g) ?? []) if (writeTools.has(t) && (s === text || !readsOnly(t, s))) keys.add(t);
            known.set(s, [...keys]);
            return known.get(s)!;
        };
        const seen = new Set<string>();
        for (const [key, hits] of analyzeSuite(`${suite}.ts`, text, new Set(), destructive, { keysOf, rule2b: true })) {
            for (const h of hits) {
                const kind: RowKind = h.cls === 'success' ? 'write-no-readback' : 'refusal-no-read';
                if (h.form) onProof?.({ suite, line: h.line, key, kind, form: h.form, at: h.at! });
                if (h.readBack || (h.cls !== 'success' && h.cls !== 'refusal') || seen.has(`${key}@${h.line}`)) continue;
                seen.add(`${key}@${h.line}`);
                rows.push({ suite, line: h.line, key, kind });
            }
        }
    }
    return rows;
}

/** Count per suite and row id. */
function counts(rows: Row[]): Map<string, Map<string, number>> {
    const out = new Map<string, Map<string, number>>();
    for (const r of rows) {
        const m = out.get(r.suite) ?? new Map<string, number>();
        m.set(rowId(r), (m.get(rowId(r)) ?? 0) + 1);
        out.set(r.suite, m);
    }
    return out;
}

/** The rows above the list (NEW) and the listed counts above today's (FALLEN). */
export function compare(rows: Row[], list: ListFile): { fresh: Row[]; fallen: string[]; noReason: string[] } {
    const have = counts(rows);
    const fresh: Row[] = [];
    for (const [suite, m] of have) {
        for (const [id, n] of m) {
            const allowed = list.suites[suite]?.rows[id] ?? 0;
            if (n > allowed) fresh.push(...rows.filter(r => r.suite === suite && rowId(r) === id));
        }
    }
    const fallen: string[] = [];
    for (const [suite, entry] of Object.entries(list.suites)) {
        for (const [id, n] of Object.entries(entry.rows)) {
            const now = have.get(suite)?.get(id) ?? 0;
            if (now < n) fallen.push(`${suite}  ${id}  (${n} → ${now})`);
        }
    }
    const noReason = Object.keys(list.suites).filter(s => !String(list.suites[s]!.reason ?? '').trim());
    return { fresh, fallen, noReason };
}

function load(): ListFile {
    if (!existsSync(LIST_FILE)) return { note: '', suites: {} };
    return JSON.parse(readFileSync(LIST_FILE, 'utf-8')) as ListFile;
}

function write(list: ListFile): void {
    const suites: ListFile['suites'] = {};
    for (const s of Object.keys(list.suites).sort()) {
        const rows = Object.fromEntries(Object.entries(list.suites[s]!.rows).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)));
        if (Object.keys(rows).length) suites[s] = { reason: list.suites[s]!.reason, rows };
    }
    writeFileSync(LIST_FILE, JSON.stringify({ note: list.note, suites }, null, 2) + '\n');
}

const NOTE = 'Rule 2b rows of the registered E2E suites (scripts/check-test-readbacks.ts, pnpm check:test-readbacks): per suite, the count of '
    + 'writes asserted done with no later read, and of writes asserted refused with no later read, per write key. The list only shrinks: a count '
    + 'above it fails the gate, a count below it is lowered with --update. Every row was read by hand on 2026-12-15 (JUDGED). On 2026-12-25 the '
    + 'reader learned the proofs that stand further away, the rows on access, money, personal data and deletion were read again and closed where '
    + 'a read exists, and each row that is left got its class, read from the assertion on the call. A new row, or --seed, is the developer\'s decision. '
    + 'THE LIST GREW ONCE, on 2026-12-25, because the reader sees more: 39 rows from the POSTs that end in a reading word and still write (an '
    + 'approval, a second factor, a key, a revoke), and 217 from the calls bound as { status } alone. Of the rows both brought, those on access, '
    + 'money, personal data and deletion were read by hand and closed where a read exists; the others are listed with their class. '
    + 'THE CLASSES. Writes: W-status, checked by its status alone, mostly a step the rest of the test stands on; W-answer, checked by what the '
    + 'answer says, with no separate read; W-run, a run, a sign-in or a session, whose answer is what it delivers; W-removal, a fixture taken '
    + 'away inside a test, or a removal whose effect the next call shows. Refusals, with no read after them: R-input, refused for its input '
    + 'before the store is reached; R-right, refused for who asks; R-404, the thing is not there or not the caller\'s; R-state, refused for '
    + 'the state of the thing; R-limit, a limit, a budget or a switched-off feature; R-sign-in, a refused sign-in, code or token; R-run, a refused '
    + 'run, which stores nothing of its own; R-other, refused with a text of its own. W-status, W-answer and R-right are where a missing read '
    + 'can still hide a defect: take those first.';

function main(): void {
    const strict = process.argv.includes('--strict');
    if (process.argv.includes('--proofs')) {
        readbackRows(ROOT, p => console.log(`test/${p.suite}.ts:${p.line}  ${p.key}  ${p.kind === 'write-no-readback' ? 'write' : 'refusal'}  ${p.form} at line ${p.at}`));
        return;
    }
    const rows = readbackRows();
    if (process.argv.includes('--seed')) {
        const suites: ListFile['suites'] = {};
        for (const [suite, m] of counts(rows)) suites[suite] = { reason: SEED_REASON, rows: Object.fromEntries(m) };
        write({ note: NOTE, suites });
        console.log(`Seeded ${rows.length} rows in ${Object.keys(suites).length} suites into ${relative(ROOT, LIST_FILE)}.`);
        return;
    }
    const list = load();
    if (process.argv.includes('--update')) {
        const have = counts(rows);
        for (const [suite, entry] of Object.entries(list.suites)) {
            for (const id of Object.keys(entry.rows)) entry.rows[id] = Math.min(entry.rows[id]!, have.get(suite)?.get(id) ?? 0);
        }
        write(list);
        console.log(`Lowered ${relative(ROOT, LIST_FILE)} to today's rows; nothing was added.`);
        return;
    }
    const { fresh, fallen, noReason } = compare(rows, list);
    const listed = Object.values(list.suites).reduce((a, e) => a + Object.values(e.rows).reduce((x, y) => x + y, 0), 0);
    console.log('');
    console.log('  Rule 2b in the registered E2E suites');
    console.log('  ' + '─'.repeat(62));
    console.log(`  writes with no read-back      ${String(rows.filter(r => r.kind === 'write-no-readback').length).padStart(5)}`);
    console.log(`  refusals with no later read   ${String(rows.filter(r => r.kind === 'refusal-no-read').length).padStart(5)}   (listed ${listed})`);
    console.log('');
    const problems: string[] = [];
    if (fresh.length) {
        problems.push(`${fresh.length} new row(s)`);
        console.log('  A test that asserts a write done and reads nothing back, or asserts a write refused and reads nothing');
        console.log('  after it: break the write and the test stays green. Add the read in that test, after the call, as the');
        console.log('  reader who needs it (docs/coding-guidelines/testing-requirements.md, Rule 2b).');
        for (const r of fresh) console.log(`    NEW   test/${r.suite}.ts:${r.line}  ${r.kind}  ${r.key}`);
        console.log('');
    }
    if (fallen.length) {
        problems.push(`${fallen.length} listed count(s) fell: run pnpm check:test-readbacks --update`);
        for (const f of fallen) console.log(`    FELL  ${f}`);
        console.log('');
    }
    if (noReason.length) problems.push(`${noReason.length} suite(s) without a reason: ${noReason.join(', ')}`);
    if (problems.length) {
        for (const p of problems) console.log(`  ✖ ${p}`);
        if (strict) process.exit(1);
        console.log('  (report only — pass --strict to gate)');
        return;
    }
    console.log('  ✓ no new write without a read-back and no new refusal without a later read, and the list did not grow');
}

// Run when executed as a script; a unit test imports the reader without running the gate.
if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/check-test-readbacks.ts')) main();
