/**
 * @file test/unit/security-gates-fail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Each of nine security gates is shown to refuse a known breach of its rule, to pass the
 *   correct shape beside it, and to stay blind to one shape its own header says it cannot see, so
 *   that limit is a checked statement and not only a paragraph.
 *
 *   The nine had no test that named them or their detection function (QA audit S10-09): the gates
 *   for invariants 1 (check:identity-resolution), 3 (check:outbound-fetch), 5
 *   (check:federation-signatures), 9 (check:denial-coverage), 11 (check:owner-principal) and 15
 *   (check:scope-parity), plus check:open-writes, check:peer-paths and the shared triage clock.
 *
 *   HOW. The file-walking gates (outbound-fetch, peer-paths, denial-coverage) take their root from
 *   the working directory, so the real script runs in a child process against a fixture tree in a
 *   temp directory and the exit code is the verdict. The gates that read the compiler's program are
 *   pinned to the repository's own tsconfig, so their exported detection function runs on a small
 *   program built from fixture files; that is the code that decides what the gate reports.
 *   check:scope-parity's comparison is exported for the same reason (scripts/check-scope-parity.ts
 *   v1.x, findings()).
 * @usage cd aimeat && pnpm exec vitest run test/unit/security-gates-fail.test.ts
 * @version-history
 *   2027-01-02 — The triage clock reads the due day a stamp names, and refuses one past the ceiling.
 *   2026-12-21 — The "blind to what a field means" case edits the 0.45.3 _space_contract key loop.
 *   2026-12-14 — The outbound-fetch, peer-paths and denial-coverage tests, which spawn the real script,
 *     get a limit that holds their spawns' own (GATE_TEST_MS) instead of the 20 s default.
 *   2026-12-14 — check:atomic-writes --lists reports a record taken from a list read (a for-of, a find,
 *     an index, a reader that lists the copies) and written back by spread, by its key or through a
 *     wrapper, passes the same written on its version, and passes a bookkeeping-only read.
 *   2026-11-23 — A gate script may run 170 s (was 60 s) and the python group's test holds three such
 *     runs; a killed run says so in its output. Under pnpm ready beside other sessions a run passed
 *     60 s and the test went red with code -1 (incident ...-security-gates-fail-unit-test-red-once-...).
 *   2026-11-21 — check:scope-parity reports a word a route demands that APP_GRANTABLE_SCOPES does not
 *     list, and passes one whose orScope an app can hold (docs/pitfalls.md §6 until 2026-12-11).
 *   2026-11-04 — check:python-daemon refuses a renamed route the package calls through decide.py
 *     _call, messaging.py _group_call or a path held in a variable (codebase analysis 2026-11-03, item A14).
 *   2026-11-01 — check:open-writes resolves a guard array in the route file that spreads it: its own
 *     declaration, then a named import, then a name one file alone declares; two files declaring the
 *     same name no longer overwrite each other (46a96ad53).
 *   2026-10-18 — check:browser-libs refuses a baseline missing a differing route and one listing a route
 *     that no longer differs.
 *   2026-10-18 — check:atomic-writes reports a planted read-then-write, directly and through wrappers,
 *     passes the same with a version condition, and stays blind to two key expressions for one record
 *     (wish wish-tarkistus-ei-atomiselle-kirjoitukselle-uudessa-koodissa).
 *   2026-10-18 — check:identity-resolution and check:owner-principal read all of src/ less an
 *     exclusion list, and a planted name comparison in src/commerce is reported
 *     (wish wish-identiteettitarkistukset-kaupank-yntikoodiin-ja-kolmeen-muuh).
 *   2026-10-18 — check:python-shapes and check:python-daemon each refuse a planted copy of the Python
 *     package and an allowlist missing an entry, and audit:browser-libs reports a planted difference
 *     (wish wish-vertailutarkistus-python-paketin-ja-liittimen-kahdennuksille).
 *   2026-10-16 — Merged beside W17 and W29: check:federation-signatures follows a helper of its own
 *     file (its limit is now another file's function), and check:denial-coverage runs its suite
 *     question alone on the fixture tree (AIMEAT_DENIAL_ROUTES=off), which has no openapi.yaml.
 *   2026-10-16 — Initial (QA audit S10-09).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ts from 'typescript';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectFederationWrites } from '../../scripts/check-federation-signatures.js';
import { identityReads } from '../../scripts/inventory/identity-reads.js';
import { ownerDecisions } from '../../scripts/inventory/owner-decisions.js';
import { inGateScope } from '../../scripts/inventory/program.js';
import { collectDoors, openWriteDoors, toRows } from '../../scripts/inventory/doors.js';
import { staleTriage, reportTriageClock } from '../../scripts/inventory/triage-clock.js';
import { scopeParityFindings, scopeParitySources } from '../../scripts/check-scope-parity.js';
import { readVocabulary } from '../../scripts/inventory/scope-vocabulary.js';
import { callsInText, routeDifferences } from '../../scripts/inventory/browser-lib-routes.js';
import { atomicWriteHits } from '../../scripts/inventory/atomic-writes.js';
import { atomicListWriteHits } from '../../scripts/inventory/atomic-writes-lists.js';

const AIMEAT = fileURLToPath(new URL('../..', import.meta.url));
const TSX = import.meta.resolve('tsx');
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

/** A fixture tree: `files` maps a path under the root to its text. */
function tree(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'aimeat-gate-fixture-'));
    roots.push(root);
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text, 'utf8');
    }
    return root;
}

/** How long one gate script may run. A script takes about 12 s alone; under a loaded machine
 *  (pnpm ready beside other sessions) 60 s was too little, and the killed run answered -1. */
const GATE_RUN_MS = 170_000;

/** The limit of a test that runs the real script, at most twice: the runs' own limits and a margin.
 *  Those tests kept the unit run's 20 s default, so a script that takes 12 s alone went past it under
 *  load (21 to 28 s measured) and the TEST limit failed while the gate's verdict was right
 *  ([unit-flaky] incidents of 2026-12-08, 12-11 and 12-14). The limit catches a hung run, not a slow one. */
const GATE_TEST_MS = 2 * GATE_RUN_MS + 30_000;

/** The real gate script, strict, with the fixture tree as its working directory. A run killed at
 *  GATE_RUN_MS answers code -1 and says so in `out`, so a time limit never reads as a verdict. */
function runGate(script: string, root: string, env: Record<string, string> = {}): { code: number; out: string } {
    const r = spawnSync(process.execPath, ['--import', TSX, join(AIMEAT, 'scripts', script), '--strict'],
        { cwd: root, encoding: 'utf8', timeout: GATE_RUN_MS, env: { ...process.env, ...env } });
    const killed = r.status === null ? `\n[killed by ${r.signal ?? 'an error'} after ${GATE_RUN_MS} ms: the machine's load, not the gate's verdict]` : '';
    return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}${killed}` };
}

/** A parsed file with parents set, for the detectors that need no type checker. */
function source(path: string, text: string): ts.SourceFile {
    return ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);
}

/** A typed program over fixture files, for the detectors that ask the checker what `req.auth` is. */
function typed(files: Record<string, string>): { program: ts.Program; files: ts.SourceFile[]; root: string } {
    const root = tree(files);
    const paths = Object.keys(files).map(p => join(root, p));
    const program = ts.createProgram(paths, { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, skipLibCheck: true, types: [] });
    program.getTypeChecker();
    return { program, files: paths.map(p => program.getSourceFile(p)!).filter(Boolean), root };
}

/** The declarations a route fixture needs: the verified token type and an Express-like router. */
const DECLS = `
interface VerifiedToken { sub: string; owner: string; roles: string[] }
interface Req { auth?: VerifiedToken; params: Record<string, string> }
interface Res { status(code: number): Res; json(body: unknown): void }
declare const router: { post(path: string, ...h: Array<(req: Req, res: Res) => void>): void; get(path: string, ...h: Array<(req: Req, res: Res) => void>): void };
declare function save(id: string): void;
declare function resolveIdentity(t: VerifiedToken, node: string): string;
declare function requireOwnerPrincipal(): (req: Req, res: Res) => void;
declare function error(node: string, code: string, msg: string): unknown;
`;

// ── Invariant 3: check:outbound-fetch ──
describe('check:outbound-fetch refuses a bare fetch of a caller-chosen URL', { timeout: GATE_TEST_MS }, () => {
    const exemptions = JSON.stringify({ note: 'fixture', exempt: {} });
    it('refuses fetch(url)', () => {
        const root = tree({ 'src/services/x.ts': 'export async function f(url: string) { return fetch(url); }\n', 'security/outbound-fetch-exemptions.json': exemptions });
        const r = runGate('check-outbound-fetch.ts', root);
        expect(r.code).toBe(1);
        expect(r.out).toContain('src/services/x.ts');
    });
    it('passes safeFetch(url), a constant URL and a fetch( inside a line comment', () => {
        const root = tree({
            'src/services/x.ts': [
                'export async function f(url: string) { return safeFetch(url); }',
                // Two arguments: the gate reads the text up to the first comma as the URL, so a lone
                // literal followed by `)` is reported (it errs toward reporting).
                "export async function g() { return fetch('https://example.org/x', { method: 'GET' }); }",
                '// a fetch(url) in prose is not a call',
                'declare function safeFetch(u: string): Promise<unknown>;',
            ].join('\n') + '\n',
            'security/outbound-fetch-exemptions.json': exemptions,
        });
        expect(runGate('check-outbound-fetch.ts', root).code).toBe(0);
    });
    it('stays blind to a client that is not fetch (its documented limit: the rule stops at fetch)', () => {
        const root = tree({ 'src/services/x.ts': "import net from 'node:net';\nexport function f(host: string) { return net.connect(25, host); }\n", 'security/outbound-fetch-exemptions.json': exemptions });
        expect(runGate('check-outbound-fetch.ts', root).code).toBe(0);
    });
});

// ── check:peer-paths ──
describe('check:peer-paths refuses an unlisted peer writer or reader', { timeout: GATE_TEST_MS }, () => {
    const ledger = (writers: Record<string, unknown>, readers: Record<string, unknown> = {}) => JSON.stringify({ about: 'fixture', writers, readers });
    it('refuses a new writer of a federation peer', () => {
        const root = tree({ 'src/routes/p.ts': 'export async function f(s: any, p: any) { await s.saveFederationPeer(p); }\n', 'security/peer-paths.json': ledger({}) });
        expect(runGate('check-peer-paths.ts', root).code).toBe(1);
    });
    it('refuses a new reader that trusts a peer url', () => {
        const root = tree({ 'src/routes/p.ts': 'export function f(peer: { url: string }) { return peer.url; }\n', 'security/peer-paths.json': ledger({}) });
        expect(runGate('check-peer-paths.ts', root).code).toBe(1);
    });
    it('passes a listed writer, and refuses it once its count grows', () => {
        const one = 'export async function f(s: any, p: any) { await s.saveFederationPeer(p); }\n';
        const listed = ledger({ 'src/routes/p.ts': { count: 1, why: 'fixture: the owner session binds the node id' } });
        expect(runGate('check-peer-paths.ts', tree({ 'src/routes/p.ts': one, 'security/peer-paths.json': listed })).code).toBe(0);
        const two = one + 'export async function g(s: any, p: any) { await s.saveFederationPeer(p); }\n';
        expect(runGate('check-peer-paths.ts', tree({ 'src/routes/p.ts': two, 'security/peer-paths.json': listed })).code).toBe(1);
    });
    it('stays blind to a destructured read (its documented limit: the `<peer>.url` shape only)', () => {
        const root = tree({ 'src/routes/p.ts': 'export function f(peer: { url: string }) { const { url } = peer; return url; }\n', 'security/peer-paths.json': ledger({}) });
        expect(runGate('check-peer-paths.ts', root).code).toBe(0);
    });
});

// ── Invariant 9: check:denial-coverage ──
describe('check:denial-coverage refuses a registered suite that never asserts a refusal', { timeout: GATE_TEST_MS }, () => {
    const runner = "const ALL_SUITES = [\n    'test/e2e-fixture.ts',\n];\n";
    const exemptions = JSON.stringify({ note: 'fixture', exempt: {} });
    // The suite question alone: the fixture tree has no openapi.yaml for the route question.
    const run = (suite: string) => runGate('check-denial-coverage.ts', tree({ 'test/run-e2e-ci.ts': runner, 'test/e2e-fixture.ts': suite, 'security/denial-coverage-exemptions.json': exemptions }), { AIMEAT_DENIAL_ROUTES: 'off' });
    it('refuses a suite with only positive assertions', () => {
        expect(run("assert(r.status === 200, 'works');\n").code).toBe(1);
    });
    it('refuses a suite whose 403 is only in the message, and one that asserts !r.isError', () => {
        expect(run("assert(ok, 'expected 403 eventually');\n").code).toBe(1);
        expect(run("assert(!r.isError, 'the call worked');\n").code).toBe(1);
    });
    it('passes a suite that asserts a 403, and an MCP suite that asserts isError', () => {
        expect(run("assert(r.status === 403, 'refused');\n").code).toBe(0);
        expect(run("assert(r.isError, 'refused');\n").code).toBe(0);
    });
});

// ── Invariant 5: check:federation-signatures ──
describe('check:federation-signatures finds a federation write door that is neither owner-gated nor signed', () => {
    const doors = (text: string) => collectFederationWrites([source(join(AIMEAT, 'src/routes/federation-fixture.ts'), text)]);
    it('reports a door with no guard and no verify() as neither', () => {
        const [d] = doors("router.post('/v1/federation/x', (req, res) => { res.json({}); });");
        expect(d).toMatchObject({ id: 'POST /v1/federation/x', gated: false, verifies: false });
    });
    it('counts verify() in the handler as signed, and an owner role or a guard array as gated', () => {
        const all = doors([
            "router.post('/v1/federation/a', (req, res) => { if (!verify(k, p, s)) return; });",
            "router.post('/v1/federation/b', requireAuth(), requireRole('owner'), (req, res) => {});",
            'const peerGate = [requireAuth(), requireRole(\'owner\')];',
            "router.post('/v1/federation/c', ...peerGate, (req, res) => {});",
        ].join('\n'));
        expect(all.find(d => d.id.endsWith('/a'))).toMatchObject({ verifies: true });
        expect(all.find(d => d.id.endsWith('/b'))).toMatchObject({ gated: true });
        expect(all.find(d => d.id.endsWith('/c'))).toMatchObject({ gated: true });
    });
    it('does not count requireAuth() alone as gated: any signed-in account passes it', () => {
        const [d] = doors("router.post('/v1/federation/d', requireAuth(), (req, res) => {});");
        expect(d).toMatchObject({ gated: false, verifies: false });
    });
    it('follows a helper of its own file into its body, so a verify inside one counts as signed', () => {
        const [d] = doors("function check(req) { return verify(k, p, s); }\nrouter.post('/v1/federation/h', (req, res) => { check(req); });");
        expect(d).toMatchObject({ verifies: true });
    });
    it('does not follow a function of another file (its documented limit: own file only), so an imported verifier reads as neither', () => {
        const [d] = doors("import { check } from './elsewhere.js';\nrouter.post('/v1/federation/i', (req, res) => { check(req); });");
        expect(d).toMatchObject({ gated: false, verifies: false });
    });
});

// ── Invariant 1: check:identity-resolution ──
describe('check:identity-resolution finds a unit that hands `sub` on without resolving the caller', () => {
    let reads: ReturnType<typeof identityReads>;
    beforeAll(() => {
        const t = typed({ 'src/routes/fixture.ts': DECLS + [
            "router.post('/v1/raw', (req, res) => { save(req.auth!.sub); });",
            "router.post('/v1/resolved', (req, res) => { save(resolveIdentity(req.auth!, 'node')); console.log(req.auth!.sub); });",
            "router.post('/v1/person', (req, res) => { if (!req.auth!.roles.includes('agent')) save(req.auth!.sub); });",
        ].join('\n') });
        reads = identityReads(t.program, t.files, t.root);
    });
    it('reports the raw read, handed to a call', () => {
        expect(reads.find(r => r.unit === 'POST /v1/raw')).toMatchObject({ resolvesToo: false, asArgument: true });
    });
    it('does not report a unit that resolves, or computes the person test by hand', () => {
        expect(reads.filter(r => r.unit === 'POST /v1/resolved').every(r => r.resolvesToo)).toBe(true);
        expect(reads.filter(r => r.unit === 'POST /v1/person').every(r => r.resolvesToo)).toBe(true);
    });
});

// ── Invariant 11: check:owner-principal ──
describe('check:owner-principal finds a refusal decided by the owner name alone', () => {
    let rows: ReturnType<typeof ownerDecisions>;
    beforeAll(() => {
        const t = typed({ 'src/routes/fixture.ts': DECLS + [
            "router.post('/v1/name-only/:o', (req, res) => { if (req.auth!.owner !== req.params.o) { res.status(403).json({}); return; } });",
            "router.post('/v1/principal/:o', requireOwnerPrincipal(), (req, res) => { if (req.auth!.owner !== req.params.o) { res.status(403).json({}); return; } });",
            "router.post('/v1/conflict/:o', (req, res) => { if (req.auth!.owner === req.params.o) { res.status(409).json({}); return; } });",
        ].join('\n') });
        rows = ownerDecisions(t.program, t.files, t.root);
    });
    it('reports the name-only refusal', () => {
        expect(rows.find(r => r.unit === 'POST /v1/name-only/:o')).toMatchObject({ namesPrincipal: false });
    });
    it('marks the door that names the principal, and leaves a 409 lockout guard out', () => {
        expect(rows.find(r => r.unit === 'POST /v1/principal/:o')).toMatchObject({ namesPrincipal: true });
        expect(rows.find(r => r.unit === 'POST /v1/conflict/:o')).toBeUndefined();
    });
});

// ── Invariants 1 and 11: the scan covers all of src/, so src/commerce is read ──
describe('check:identity-resolution and check:owner-principal read all of src/ less an exclusion list', () => {
    it('scans src/commerce, src/auth, src/middleware and a directory nobody has named yet', () => {
        for (const dir of ['commerce', 'auth', 'middleware', 'tool-dispatch', 'brand-new-dir']) {
            expect(inGateScope(join(AIMEAT, 'src', dir, 'x.ts'))).toBe(true);
        }
    });
    it('leaves out unit tests, generated files, static browser code and seeded data', () => {
        for (const p of ['src/commerce/__tests__/x.test.ts', 'src/services/x.test.ts', 'src/services/ui-library/facts.generated.ts', 'src/static/x.ts', 'src/data/x.ts']) {
            expect(inGateScope(join(AIMEAT, p))).toBe(false);
        }
    });
    it('reports a planted name comparison and a raw `sub` handed on inside src/commerce', () => {
        const t = typed({ 'src/commerce/fixture.ts': DECLS + [
            "export function refund(auth: VerifiedToken, order: { owner: string }) { if (auth.owner !== order.owner) throw new Error('not yours'); }",
            'export function fileOrder(auth: VerifiedToken) { save(auth.sub); }',
        ].join('\n') });
        const scanned = t.files.filter(f => inGateScope(f.fileName));
        expect(ownerDecisions(t.program, scanned, t.root).find(r => r.unit === 'refund')).toMatchObject({ file: 'src/commerce/fixture.ts', namesPrincipal: false });
        expect(identityReads(t.program, scanned, t.root).find(r => r.unit === 'fileOrder')).toMatchObject({ file: 'src/commerce/fixture.ts', resolvesToo: false, asArgument: true });
    });
});

// ── check:open-writes ──
describe('check:open-writes finds a writing REST route that admits a caller with no credential', () => {
    const rows = (path: string, text: string) => openWriteDoors(toRows(collectDoors([source(join(AIMEAT, path), text)])));
    it('reports a POST with no middleware', () => {
        expect(rows('src/routes/fixture.ts', "router.post('/v1/open', (req, res) => {});").map(r => r.id)).toEqual(['POST /v1/open']);
    });
    it('does not report a gated POST, a GET, or a federation path (which the signature gate owns)', () => {
        expect(rows('src/routes/fixture.ts', [
            "router.post('/v1/closed', requireAuth(), (req, res) => {});",
            "router.get('/v1/read', (req, res) => {});",
            "router.post('/v1/federation/x', (req, res) => {});",
        ].join('\n'))).toEqual([]);
    });
    it('stays blind to a route registered outside src/routes (its documented limit, QA audit S10-03)', () => {
        expect(rows('src/mcp/fixture.ts', "app.post('/mcp/register', (req, res) => {});")).toEqual([]);
    });
});

// A guard array is resolved for the route file that spreads it, not by its bare name across the tree
// (46a96ad53: an `operator` declared in one route file changed the chains of four others).
describe('check:open-writes resolves a guard array in the file that uses it', () => {
    const doors = (files: Record<string, string>) => Object.fromEntries(collectDoors(
        Object.entries(files).map(([path, text]) => source(join(AIMEAT, path), text)),
    ).map(d => [d.id, d.guards.map(g => g.name)]));
    it('gives each file its own guards when two files declare the same name', () => {
        expect(doors({
            'src/routes/fixture-a.ts': "const operator = [requireAuth(), requireRole('operator')];\nrouter.post('/v1/a', ...operator, (req, res) => {});",
            'src/routes/fixture-b.ts': "const operator = [requireScope('fixture:b')];\nrouter.post('/v1/b', ...operator, (req, res) => {});",
        })).toEqual({ 'POST /v1/a': ['requireAuth', 'requireRole'], 'POST /v1/b': ['requireScope'] });
    });
    it('takes a named import from the module it names, not from another file that declares the name', () => {
        expect(doors({
            'src/routes/fixture-shared.ts': 'export const gate = [requireAuth()];',
            'src/routes/fixture-use.ts': "import { gate as signedIn } from './fixture-shared.js';\nrouter.post('/v1/use', ...signedIn, (req, res) => {});",
            'src/routes/fixture-other.ts': "const signedIn = [apexOnly()];\nrouter.get('/v1/other', ...signedIn, (req, res) => {});",
        })['POST /v1/use']).toEqual(['requireAuth']);
    });
    it('reports a route whose array name two other files declare and it does not import, rather than guessing', () => {
        const found = openWriteDoors(toRows(collectDoors([
            source(join(AIMEAT, 'src/routes/fixture-x.ts'), "const operator = [requireAuth()];\nrouter.get('/v1/x', ...operator, (req, res) => {});"),
            source(join(AIMEAT, 'src/routes/fixture-y.ts'), "const operator = [requireAuth()];\nrouter.get('/v1/y', ...operator, (req, res) => {});"),
            source(join(AIMEAT, 'src/routes/fixture-z.ts'), "router.post('/v1/z', ...operator, (req, res) => {});"),
        ])));
        expect(found.map(r => [r.id, r.unknownGuards])).toEqual([['POST /v1/z', ['...operator']]]);
    });
    it('still resolves a name one other file alone declares (organisms/shared.ts → workspace-access.ts)', () => {
        expect(doors({
            'src/routes/fixture-guards.ts': 'export const codeInviteGuards = [requireAuth()];',
            'src/routes/fixture-invite.ts': "router.post('/v1/invite', ...codeInviteGuards, (req, res) => {});",
        })['POST /v1/invite']).toEqual(['requireAuth']);
    });
});

// ── Invariant 15: check:scope-parity ──
describe('check:scope-parity finds a permission word on one side only', { timeout: 120_000 }, () => {
    let files: ts.SourceFile[];
    let vocabulary: Set<string>;
    beforeAll(() => {
        files = scopeParitySources(join(AIMEAT, 'src'));
        vocabulary = readVocabulary(AIMEAT);
    }, 120_000);
    it('the real tree has no finding outside the exemption file it is checked against', () => {
        const keys = scopeParityFindings(files, vocabulary, AIMEAT).map(f => f.key);
        expect(keys).not.toContain('demanded:fixture:made-up');
    });
    it('reports a word a route demands that the owner is never offered', () => {
        const route = source(join(AIMEAT, 'src/routes/fixture-scope.ts'), "router.post('/v1/x', requireScope('fixture:made-up'), (req, res) => {});");
        const keys = scopeParityFindings([...files, route], vocabulary, AIMEAT).map(f => f.key);
        expect(keys).toContain('demanded:fixture:made-up');
    });
    it('reports a word the owner is offered that no door asks for', () => {
        const keys = scopeParityFindings(files, new Set([...vocabulary, 'fixture:offered']), AIMEAT).map(f => f.key);
        expect(keys).toContain('offered:fixture:offered');
    });
    it('reports a word a route demands that no app grant can hold', () => {
        const route = source(join(AIMEAT, 'src/routes/fixture-app-scope.ts'), "router.post('/v1/x', requireScope('memory:read'), requireScope('fixture:app-less'), (req, res) => {});");
        const keys = scopeParityFindings([...files, route], new Set([...vocabulary, 'fixture:app-less']), AIMEAT, new Set(['memory:read'])).map(f => f.key);
        expect(keys).toContain('app-ungrantable:fixture:app-less');
        expect(keys).not.toContain('app-ungrantable:memory:read');
    });
    it('passes a call whose orScope an app grant can hold, and a word outside src/routes', () => {
        const route = source(join(AIMEAT, 'src/routes/fixture-or-scope.ts'), "router.post('/v1/x', requireRestScope('fixture:agent-only', { orScope: 'contract:spend' }), (req, res) => {});");
        const service = source(join(AIMEAT, 'src/services/fixture-service.ts'), "requireScope('fixture:service-only');");
        const keys = scopeParityFindings([...files, route, service], vocabulary, AIMEAT, new Set(['contract:spend'])).map(f => f.key);
        expect(keys).not.toContain('app-ungrantable:fixture:agent-only');
        expect(keys).not.toContain('app-ungrantable:fixture:service-only');
    });
});

// ── The shared triage clock ──
describe('the triage clock refuses an undated or stale clearance', () => {
    const today = new Date().toISOString().slice(0, 10);
    it('reports a triaged entry with no stamp, and one older than the ceiling', () => {
        const r = staleTriage({ a: 'right because X', b: 'right because Y [triaged 2020-01-01]' }, 90);
        expect(r.undated).toEqual(['a']);
        expect(r.stale.map(s => s.key)).toEqual(['b']);
    });
    it('passes a fresh stamp, and does not age a SEEDED question', () => {
        const r = staleTriage({ a: `right because X [triaged ${today}]`, b: 'SEEDED 2026-09-04, NOT TRIAGED' }, 90);
        expect(r).toMatchObject({ undated: [], stale: [], watched: 1 });
    });
    it('an entry comes due on the day its stamp names, and a due day never lengthens the ceiling', () => {
        const day = (ago: number): string => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
        const r = staleTriage({
            passed: `X [triaged ${day(40)}, due ${day(1)}]`,
            lastDay: `X [triaged ${day(40)}, due ${day(0)}]`,
            ahead: `X [triaged ${day(40)}, due ${day(-20)}]`,
            atCeiling: `X [triaged ${day(40)}, due ${day(-50)}]`,
            tooFar: `X [triaged ${day(40)}, due ${day(-51)}]`,
            beforeReading: `X [triaged ${day(40)}, due ${day(41)}]`,
            noDate: `X [triaged ${day(40)}, due 2026-13-45]`,
            tooFarAndOld: `X [triaged ${day(91)}, due ${day(-10)}]`,
        }, 90);
        expect(r.stale.map(s => s.key)).toEqual(['passed', 'tooFarAndOld']);
        expect(r.badDue).toEqual(['tooFar', 'beforeReading', 'noDate', 'tooFarAndOld']);
        expect(reportTriageClock('fixture', staleTriage({ a: `X [triaged ${day(40)}, due ${day(-51)}]` }, 90), 90)).toBe(true);
        expect(reportTriageClock('fixture', staleTriage({ a: `X [triaged ${day(40)}, due ${day(-50)}]` }, 90), 90)).toBe(false);
    });
});

// ── The pairs written twice: the Python package against the node and the connector ──
// Wish wish-vertailutarkistus-python-paketin-ja-liittimen-kahdennuksille. The real scripts run on a
// copy of the Python package's source (and of the allowlists), planted, through the environment
// variables the scripts read for exactly this.
// One test runs a gate script up to three times, so the test's limit holds three full runs.
describe('check:python-shapes and check:python-daemon refuse a difference nobody listed', { timeout: 3 * GATE_RUN_MS + 30_000 }, () => {
    const PY = join(AIMEAT, '..', 'python', 'aimeat-crewai', 'src', 'aimeat_crewai');
    const FIXTURE = join(AIMEAT, '..', 'python', 'aimeat-crewai', 'tests', 'fixtures', 'node-offer-schema.json');
    /** The package's source, with `edit` applied to one file, in a temp directory. */
    function pythonCopy(edit?: { file: string; from: string; to: string }): string {
        const files: Record<string, string> = {};
        for (const name of readdirSync(PY).filter(n => n.endsWith('.py'))) files[name] = readFileSync(join(PY, name), 'utf8');
        if (edit) {
            expect(files[edit.file]).toContain(edit.from);
            files[edit.file] = files[edit.file].replace(edit.from, edit.to);
        }
        return tree(files);
    }
    /** An allowlist copy without the entry `drop`. */
    function allowlistWithout(file: string, drop: string): string {
        const j = JSON.parse(readFileSync(join(AIMEAT, 'security', file), 'utf8')) as { exempt: Record<string, string> };
        expect(j.exempt).toHaveProperty([drop]);
        delete j.exempt[drop];
        return join(tree({ 'allow.json': JSON.stringify(j) }), 'allow.json');
    }
    const run = (script: string, env: Record<string, string>) => runGate(script, AIMEAT, env);

    it('check:python-shapes passes the package as it is', () => {
        expect(run('check-python-shapes.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy() }).code).toBe(0);
    });
    it('check:python-shapes refuses a node field the Python builder does not name', () => {
        // The same finding a field added to OfferSchema makes: the node has `exchange`, build_offer does not.
        const r = run('check-python-shapes.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy(), AIMEAT_PARITY_SHAPE_ALLOWLIST: allowlistWithout('python-shape-parity.json', 'offer.field.node-only:exchange') });
        expect(r.code).toBe(1);
        expect(r.out).toContain('offer.field.node-only:exchange');
    });
    it('check:python-shapes refuses a field build_offer stops writing, and a signal op Python drops', () => {
        expect(run('check-python-shapes.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy({ file: 'offers.py', from: '"tags": tags,', to: '' }) }).out).toContain('offer.field.node-only:tags');
        expect(run('check-python-shapes.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy({ file: 'workflow_spec.py', from: '"json_valid", ', to: '' }) }).code).toBe(1);
    });
    it('check:python-shapes refuses a fixture that no longer matches the zod schemas', () => {
        const stale = join(tree({ 'f.json': readFileSync(FIXTURE, 'utf8').replace('"TOLL_MORSELS_MAX": 100', '"TOLL_MORSELS_MAX": 99') }), 'f.json');
        const r = run('check-python-shapes.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy(), AIMEAT_PARITY_FIXTURE: stale });
        expect(r.code).toBe(1);
        expect(r.out).toContain('no longer matches');
    });
    it('check:python-daemon passes the package as it is', () => {
        expect(run('check-python-daemon.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy() }).code).toBe(0);
    });
    it('check:python-daemon refuses a loopback route the serve daemon does not register, and a tool the connector lacks', () => {
        const route = run('check-python-daemon.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy({ file: 'daemon.py', from: '"/local/invoke/next"', to: '"/local/invoke/upcoming"' }) });
        expect(route.code).toBe(1);
        expect(route.out).toContain('local.python-only:GET /local/invoke/upcoming');
        const tool = run('check-python-daemon.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy({ file: 'daemon.py', from: '"aimeat_task_complete",', to: '"aimeat_task_finish",' }) });
        expect(tool.code).toBe(1);
        expect(tool.out).toContain('tool.not-on-connector:aimeat_task_finish');
    });
    it('check:python-daemon refuses an endpoint the connector calls and the daemon does not, once it is not listed', () => {
        const r = run('check-python-daemon.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy(), AIMEAT_PARITY_DAEMON_ALLOWLIST: allowlistWithout('python-daemon-parity.json', 'rest.connector-only:POST /v1/agents/{}/tasks/{}/complete') });
        expect(r.code).toBe(1);
        expect(r.out).toContain('rest.connector-only:POST /v1/agents/{}/tasks/{}/complete');
    });
    it('check:python-daemon refuses a route openapi.yaml lacks when the package calls it through its REST helpers or holds it in a variable', () => {
        // Codebase analysis 2026-11-03, item A14: decide.py _call, messaging.py _group_call and a path
        // chosen into a variable (files.py) were not read, so a renamed route there left the gate green.
        const decide = run('check-python-daemon.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy({ file: 'decide.py', from: '"/v1/ai/decide/settings"', to: '"/v1/ai/decide/setting"' }) });
        expect(decide.code).toBe(1);
        expect(decide.out).toContain('rest.not-in-openapi:GET /v1/ai/decide/setting');
        const group = run('check-python-daemon.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy({ file: 'messaging.py', from: '"/v1/messages/groups/invitations"', to: '"/v1/messages/group-invitations"' }) });
        expect(group.code).toBe(1);
        expect(group.out).toContain('rest.not-in-openapi:GET /v1/messages/group-invitations');
        const held = run('check-python-daemon.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy({ file: 'files.py', from: 'f"/v1/pub/', to: 'f"/v1/public/' }) });
        expect(held.code).toBe(1);
        expect(held.out).toContain('rest.not-in-openapi:* /v1/public/{}/{}');
    });
    it('stays blind to what a field means (its documented limit): a change to the manifest key of _space_contract passes', () => {
        // The kind of difference of incident incident-aimeat-crewai-the-contract-engagement-gate-never-finds-a-spa-mv5fhg3s,
        // fixed in aimeat-crewai 0.45.3: dropping the namespace from the map's keys brings it back, and
        // no name the check reads changes.
        const r = run('check-python-daemon.ts', { AIMEAT_PARITY_PYTHON_SRC: pythonCopy({ file: 'daemon.py', from: 'for label in (ot.get("name"), ot.get("namespace")):', to: 'for label in (ot.get("name"),):' }) });
        expect(r.code).toBe(0);
    });
});

describe('check:browser-libs refuses a differing route the baseline does not list, and a listed one that stopped differing', { timeout: 120_000 }, () => {
    const BASE = join(AIMEAT, 'security', 'browser-lib-routes.json');
    /** A baseline copy with `edit` applied to its differences. */
    function baseline(edit: (d: Record<string, unknown>) => void): string {
        const j = JSON.parse(readFileSync(BASE, 'utf8')) as { differences: Record<string, unknown> };
        edit(j.differences);
        return join(tree({ 'b.json': JSON.stringify(j) }), 'b.json');
    }
    const check = (path: string): { code: number; out: string } => {
        const r = spawnSync(process.execPath, ['--import', TSX, join(AIMEAT, 'scripts', 'audit-browser-libs.ts'), '--check'],
            { cwd: AIMEAT, encoding: 'utf8', timeout: 60_000, env: { ...process.env, AIMEAT_BROWSER_LIBS_BASELINE: path } });
        return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
    };
    it('passes the tree against its own baseline', () => {
        expect(check(baseline(() => undefined)).code).toBe(0);
    });
    it('refuses a route that differs and is not listed (the number grew)', () => {
        const first = Object.keys((JSON.parse(readFileSync(BASE, 'utf8')) as { differences: Record<string, unknown> }).differences)[0];
        const r = check(baseline(d => { delete d[first]; }));
        expect(r.code).toBe(1);
        expect(r.out).toContain(`${first} is called with different parameters`);
    });
    it('refuses a listed route that no longer differs, so the gain is kept', () => {
        const r = check(baseline(d => { d['/v1/no-such-route'] = { portal: [], apps: ['x'] }; }));
        expect(r.code).toBe(1);
        expect(r.out).toContain('/v1/no-such-route, which no longer differs');
    });
});

describe('audit:browser-libs finds a route both libraries call with different parameters', () => {
    it('reports the planted difference and follows a concatenated path', () => {
        const portal = callsInText("apiGet('/v1/memory/' + encodeURIComponent(k) + '?soft=1');\nfetch(`/v1/organisms/${id}/search?q=${q}`);");
        const apps = callsInText("authFetch('/v1/memory/' + encodeURIComponent(k) + '?soft=1&owner_scope=true');\n// fetch('/v1/organisms/x/search?q=1')\nfetch('/v1/organisms/' + id + '/search?q=' + q);");
        const { shared, differences } = routeDifferences(portal, apps);
        expect(shared).toEqual(['/v1/memory/{}', '/v1/organisms/{}/search']);
        expect(differences).toEqual({ '/v1/memory/{}': { portal: ['soft'], apps: ['owner_scope', 'soft'] } });
    });
    it('reads a page link (an href or a nav path key) as no call, and still reads a url variable', () => {
        const portal = callsInText("items.push({ href: `/v1/appcat?q=${q}` });\nconst url = `/v1/memory?prefix=${p}`;");
        const apps = callsInText("{ id: 'apps', path: '/v1/appcat', key: 'nav.apps' },\nvar path = '/v1/memory' + '?limit=' + n;");
        expect([...portal.keys()]).toEqual(['/v1/memory']);
        expect([...apps.keys()]).toEqual(['/v1/memory']);
    });
});

// ── check:atomic-writes ──
describe('check:atomic-writes finds a record read and written back with no version condition', () => {
    const STORE = `
interface Rec { key: string; ownerGaii: string; value: Record<string, unknown>; version: number; createdAt: string }
interface Storage {
  getMemory(o: string, k: string): Promise<Rec | null>; setMemory(r: Rec): Promise<Rec>;
  setMemoryIfVersion(r: Rec, v: number): Promise<Rec | null>; transaction<T>(fn: () => Promise<T>): Promise<T>;
}
declare function writeMemoryRecord(d: unknown, c: unknown, i: { key: string; value: unknown; expectedVersion?: number }): Promise<void>;
async function getRecord(s: Storage, key: string) { return s.getMemory('ns', key); }
async function putRecord(s: Storage, key: string, value: Record<string, unknown>) {
  const prev = await s.getMemory('ns', key);
  await s.setMemory({ key, ownerGaii: 'ns', value, version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? '' });
}
const subKey = (b: string) => 'subscriptions.' + b;
`;
    let hits: ReturnType<typeof atomicWriteHits>;
    beforeAll(() => {
        const t = typed({ 'src/services/fixture.ts': STORE + [
            "export async function bump(s: Storage, key: string) { const r = await s.getMemory('o', key); if (!r) return; await s.setMemory({ ...r, value: { n: Number(r.value.n) + 1 } }); }",
            // The shape of commerce/session-claim.ts: the conditional write, and the plain one as the
            // fallback for a backend without it.
            "export async function bumpCas(s: Storage, key: string) { const r = await s.getMemory('o', key); if (!r) return; const next = { ...r, key, value: { n: 1 }, version: r.version + 1 }; if (s.setMemoryIfVersion) await s.setMemoryIfVersion(next, r.version); else await s.setMemory(next); }",
            "export async function viaService(s: Storage, key: string, v: number) { const r = await s.getMemory('o', key); await writeMemoryRecord({}, {}, { key, value: r?.value, expectedVersion: v }); }",
            "export async function putSub(s: Storage, buyer: string) { const r = await getRecord(s, subKey(buyer)); await putRecord(s, subKey(buyer), { ...(r?.value ?? {}), x: 1 }); }",
            "export async function inTx(s: Storage, key: string) { await s.transaction(async () => { const r = await s.getMemory('o', key); await s.setMemory({ ...r!, value: {} }); }); }",
            "export async function twoNames(s: Storage, buyer: string) { const r = await getRecord(s, subKey(buyer)); await putRecord(s, 'subscriptions.' + buyer, { ...(r?.value ?? {}) }); }",
        ].join('\n') });
        hits = atomicWriteHits(t.program, t.files, t.root);
    });
    it('reports a read followed by setMemory of the same record, and the same through wrappers', () => {
        expect(hits.find(h => h.unit === 'bump')).toMatchObject({ key: 'key' });
        expect(hits.find(h => h.unit === 'putSub')).toMatchObject({ key: 'subKey(buyer)' });
    });
    it('passes the same with setMemoryIfVersion or expectedVersion, and does not report a blind write that only carries the version on', () => {
        expect(hits.find(h => h.unit === 'bumpCas')).toBeUndefined();
        expect(hits.find(h => h.unit === 'viaService')).toBeUndefined();
        expect(hits.find(h => h.unit === 'putRecord')).toBeUndefined();
    });
    it('does not take a storage transaction for a guard (on PostgreSQL the read takes no lock)', () => {
        expect(hits.find(h => h.unit === 'inTx')).toMatchObject({ inTransaction: true });
    });
    it('stays blind to one record named by two different key expressions (its documented limit)', () => {
        expect(hits.find(h => h.unit === 'twoNames')).toBeUndefined();
    });
});

// ── check:atomic-writes --lists ──
describe('check:atomic-writes --lists finds a record taken from a list read and written back with no version condition', () => {
    const STORE = `
interface MemoryRecord { key: string; ownerGaii: string; value: Record<string, unknown>; version: number; createdAt: string }
type Rec = MemoryRecord;
interface Page { items: Rec[]; total: number }
interface Storage {
  getMemory(o: string, k: string): Promise<Rec | null>; setMemory(r: Rec): Promise<Rec>;
  setMemoryIfVersion(r: Rec, v: number): Promise<Rec | null>;
  listAllMemory(o?: { prefix?: string }): Promise<Page>; listMemory(o: string, opts?: { prefix?: string }): Promise<Rec[]>;
}
declare function writeMemoryRecord(d: unknown, c: unknown, i: { key: string; value: unknown; expectedVersion?: number }): Promise<void>;
async function readMetaRecord(s: Storage, org: string, rel: string): Promise<Rec | null> {
  const { items } = await s.listAllMemory({ prefix: org + '.' + rel });
  return items.find(r => r.key === org + '.' + rel) ?? null;
}
async function writeMeta(s: Storage, key: string, owner: string, value: Record<string, unknown>, prev: Rec | null, ifVersion?: number) {
  const record = { key, ownerGaii: owner, value, version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? '' };
  if (ifVersion === undefined) { await s.setMemory(record); return; }
  await s.setMemoryIfVersion(record, ifVersion);
}
async function updateRecord(s: Storage, owner: string, key: string, fn: (v: Record<string, unknown>) => Record<string, unknown>) {
  const cur = await s.getMemory(owner, key);
  if (cur) await s.setMemoryIfVersion({ ...cur, value: fn(cur.value) }, cur.version);
}
async function rewrite(s: Storage, rec: Rec, patch: { value: Record<string, unknown> }) { await s.setMemory({ ...rec, ...patch }); }
const putMeta = (s: Storage, key: string, owner: string, value: Record<string, unknown>, prev: Rec | null) => writeMeta(s, key, owner, value, prev);
`;
    let hits: ReturnType<typeof atomicListWriteHits>;
    beforeAll(() => {
        const t = typed({ 'src/services/fixture-lists.ts': STORE + [
            "export async function forOfSpread(s: Storage) { for (const rec of (await s.listAllMemory({ prefix: 'a.' })).items) await s.setMemory({ ...rec, value: { n: 1 } }); }",
            "export async function findByKey(s: Storage, k: string) { const { items } = await s.listAllMemory({ prefix: k }); const rec = items.find(r => r.key === k); if (!rec) return; await s.setMemory({ key: rec.key, ownerGaii: rec.ownerGaii, value: { ...rec.value, x: 1 }, version: rec.version + 1, createdAt: rec.createdAt }); }",
            "export async function indexFilter(s: Storage) { const recs = await s.listMemory('o', { prefix: 'p.' }); const r = recs.filter(x => x.value.open)[0]; await writeMemoryRecord({}, {}, { key: r.key, value: { ...r.value, open: false } }); }",
            // The shape of coherence finding C4 (portion 6, 2026-12-13): a meta reader that lists the
            // copies, and the meta write with its version left out.
            "export async function viaReader(s: Storage, org: string) { const man = await readMetaRecord(s, org, 'meta'); if (!man) return; await writeMeta(s, org + '.meta', man.ownerGaii, { ...man.value, x: 1 }, man); }",
            "export async function viaWrapperOfMeta(s: Storage, org: string) { const man = await readMetaRecord(s, org, 'readme'); await putMeta(s, org + '.readme', 'o', { ...(man?.value ?? {}), y: 1 }, man); }",
            "export async function viaRecordWrapper(s: Storage) { const { items } = await s.listAllMemory({ prefix: 'f.' }); for (const rec of items) await rewrite(s, rec, { value: { moved: true } }); }",
            "export async function viaReaderCas(s: Storage, org: string) { const man = await readMetaRecord(s, org, 'meta'); if (!man) return; await writeMeta(s, org + '.meta', man.ownerGaii, { ...man.value, x: 1 }, man, man.version); }",
            "export async function casFallback(s: Storage) { const { items } = await s.listAllMemory({ prefix: 'b.' }); for (const rec of items) { const next = { ...rec, value: { ...rec.value, n: 2 } }; if (s.setMemoryIfVersion) await s.setMemoryIfVersion(next, rec.version); else await s.setMemory(next); } }",
            "export async function viaUpdateRecord(s: Storage) { const { items } = await s.listAllMemory({ prefix: 'c.' }); for (const rec of items) await updateRecord(s, rec.ownerGaii, rec.key, v => ({ ...v, x: 1 })); }",
            "export async function viaService(s: Storage) { const recs = await s.listMemory('o'); for (const r of recs) await writeMemoryRecord({}, {}, { key: r.key, value: { ...r.value }, expectedVersion: r.version }); }",
            "export async function bookkeepingOnly(s: Storage) { const { items } = await s.listAllMemory({ prefix: 'd.' }); for (const rec of items) await s.setMemory({ key: rec.key, ownerGaii: rec.ownerGaii, value: { reset: true }, version: rec.version + 1, createdAt: rec.createdAt }); }",
            "export async function keyRead(s: Storage, k: string) { const r = await s.getMemory('o', k); if (!r) return; await s.setMemory({ ...r, value: {} }); }",
        ].join('\n') });
        hits = atomicListWriteHits(t.program, t.files, t.root);
    });
    it('reports a record from a list read written back by spread, by its key, through a reader and through a record wrapper', () => {
        expect(hits.find(h => h.unit === 'forOfSpread')).toMatchObject({ key: 'rec' });
        expect(hits.find(h => h.unit === 'findByKey')).toMatchObject({ key: 'rec' });
        expect(hits.find(h => h.unit === 'indexFilter')).toMatchObject({ key: 'r' });
        expect(hits.find(h => h.unit === 'viaReader')).toMatchObject({ key: 'man' });
        expect(hits.find(h => h.unit === 'viaRecordWrapper')).toMatchObject({ key: 'rec' });
        // atomic-writes.ts counts putMeta as conditional, because writeMeta can be; it never passes the version.
        expect(hits.find(h => h.unit === 'viaWrapperOfMeta')).toMatchObject({ key: 'man' });
    });
    it('passes the same with the version: setMemoryIfVersion, expectedVersion, updateRecord or the wrapper\'s version argument', () => {
        for (const unit of ['viaReaderCas', 'casFallback', 'viaUpdateRecord', 'viaService']) expect(hits.find(h => h.unit === unit)).toBeUndefined();
    });
    it('does not report a list read used only for the record\'s bookkeeping, nor a getMemory pair (check:atomic-writes has those)', () => {
        expect(hits.find(h => h.unit === 'bookkeepingOnly')).toBeUndefined();
        expect(hits.find(h => h.unit === 'keyRead')).toBeUndefined();
    });
});
