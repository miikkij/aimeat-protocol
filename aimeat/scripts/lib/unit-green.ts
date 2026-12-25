/**
 * @file scripts/lib/unit-green.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which unit files need no new run, because nothing they used has changed since they were
 *   green. `pnpm ready` and `pnpm test:changed` ask before they run the unit files a change reaches.
 *
 *   WHY. `vitest --changed` selects by imports, and half of the unit files import most of src/ through
 *   the storage factory or the server. On 2026-12-23 three commits reached 902 of 2302 files, and a run
 *   after a red ran every one of them again. A test file loads a changed file far more often than it
 *   runs a changed function.
 *
 *   THE RECORD. test/vitest-unit-record.ts notes, inside each test file's process, which functions of
 *   which repository files ran and which repository files and folders were read. When the file was green,
 *   test/vitest-unit-record-global.ts stores that here with the git blob id of each file, under
 *   `<git common dir>/aimeat-ready/unit-green/`, so every worktree on the machine shares it. The last
 *   KEEP records of a test file are kept, for KEEP_DAYS days.
 *
 *   THE PROOF. A record proves a test file green for the tree on disk when all of these hold:
 *   - the test file, the lockfile, the vitest configuration, its setup files and Node are the same;
 *   - every file and folder it read as data is the same; one it only looked for is still there, or still
 *     not; and of a locale file that src/i18n.ts read for it, the translations it looked up are the same
 *     (scripts/lib/unit-words.ts);
 *   - in every source file it loaded, no function it ran changed, and neither did the code outside the
 *     functions (constants, tables, class fields), which runs when the file is loaded.
 *   Comments, types and import lines are not compared. Anything that cannot be decided is a new run: no
 *   record, a blob git does not have, a file that does not parse, a process or thread the test started,
 *   whose code the record cannot see (`wide`; such a file is proven only on the identical clean tree).
 *
 *   FUNCTIONS GO BY NAME. The coverage names each function; unitsOf() reads the same names from the
 *   source. Only forms whose name the language fixes are units. Any other function is part of the code
 *   outside, so a change in it runs every file that loads it. Two functions of one name are one unit.
 *
 *   WHAT IT DOES NOT SEE. A module replaced through a computed path, the clock and the environment. CI
 *   runs every unit file after each push, whatever this answered.
 *   A RECORD ALSO POINTS AT TESTS. usesOnRecord() reads the newest record of every test file, whatever its
 *   age, for the changed files it read as data and the changed functions it ran: what
 *   scripts/lib/unit-choice.ts chooses a run from. It proves nothing green, so a record is kept
 *   POINT_DAYS days for it, and proves for KEEP_DAYS.
 * @structure kindOf() · unitsOf() · changeBetween() · stateOf() · environmentKey() · cleanTree() ·
 *   greenStore() · GreenRecord · RawRecord · saveGreen() · pruneGreen() · selectUnproven() ·
 *   UseOnRecord · usesOnRecord()
 * @usage
 *   const { run, proven } = selectUnproven({ aimeat, files, kind: 'unit' });
 * @version-history
 *   v1.2.0 — 2026-12-25 — usesOnRecord: the tests that read a changed file or ran a changed function.
 *   v1.1.0 — 2026-12-23 — A locale file counts by the translations a test looked up, and a file a test only
 *     looked for by whether it is there. One changed key had run 1,252 files.
 *   v1.0.0 — 2026-12-23 — Initial (wish-pnpm-ready-fewer-test-nodes-at-once-and-after-a-red-only-wha).
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gunzipSync, gzipSync } from 'node:zlib';
import ts from 'typescript';
import { wordsState } from './unit-words.js';

/** Raised when a record of an older format or meaning must not prove anything. */
const FORMAT = 2;
const KEEP = 3;
const KEEP_DAYS = 14;
const POINT_DAYS = 60;
const DAY_MS = 24 * 60 * 60_000;

/** `unit`: the run had no PostgreSQL. `pg`: it asked for one, so a file's PostgreSQL half ran too. */
export type UnitKind = 'unit' | 'pg';

/**
 * The kind of a run with this environment. Null for a run that has a database and does not require it:
 * whether a file's PostgreSQL half ran is then not known, so the run is not recorded.
 */
export function kindOf(env: NodeJS.ProcessEnv): UnitKind | null {
    if (!env.DATABASE_URL) return 'unit';
    return env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true' ? 'pg' : null;
}

const sha1 = (data: string | Buffer): string => createHash('sha1').update(data).digest('hex');

// ─── The functions of a source file ─────────────────────────────────────────

export interface Units {
    /** The code outside every unit, with a class or object member's name left in its place. */
    outside: string;
    /** Name as V8 reports it → the text of every function of that name. */
    units: Map<string, string>;
}

/** A member's or property's name when the source fixes it, null when it is computed. */
function fixedName(name: ts.PropertyName | undefined): string | null {
    if (!name) return null;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name)) return name.text;
    return null;
}

/** The function a value is when it is written as one, with the name it gets from its place. */
function functionValue(value: ts.Expression | undefined, place: string | null): string | null {
    if (!value) return null;
    if (ts.isArrowFunction(value)) return place;
    if (ts.isFunctionExpression(value)) return value.name?.text ?? place;
    return null;
}

/** The name of the unit `node` is, or null when it is none. */
function unitName(node: ts.Node): string | null {
    if (ts.isFunctionDeclaration(node)) return node.name?.text ?? null;
    if (ts.isMethodDeclaration(node)) return fixedName(node.name);
    if (ts.isGetAccessorDeclaration(node)) { const n = fixedName(node.name); return n && `get ${n}`; }
    if (ts.isSetAccessorDeclaration(node)) { const n = fixedName(node.name); return n && `set ${n}`; }
    if (ts.isConstructorDeclaration(node)) return ts.isClassDeclaration(node.parent) ? node.parent.name?.text ?? null : null;
    if (ts.isVariableDeclaration(node)) return ts.isIdentifier(node.name) ? functionValue(node.initializer, node.name.text) : null;
    if (ts.isPropertyAssignment(node)) return functionValue(node.initializer, fixedName(node.name));
    return null;
}

/**
 * A source file as its functions and the code outside them, without comments, types and import lines.
 * Null when it does not parse.
 */
export function unitsOf(source: string, fileName: string): Units | null {
    const js = ts.transpileModule(source, {
        fileName,
        reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true, allowJs: true },
    });
    if (js.diagnostics?.some(d => d.category === ts.DiagnosticCategory.Error)) return null;
    const file = ts.createSourceFile('unit.js', js.outputText, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
    const units = new Map<string, string>();
    let outside = '';
    let at = 0;
    /** Take `node` out of the code outside; `mark` stays in its place. */
    const cut = (node: ts.Node, mark: string): void => {
        outside += file.text.slice(at, node.getStart(file)) + mark;
        at = node.end;
    };
    const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node)) { cut(node, ''); return; }
        const name = unitName(node);
        if (name) {
            units.set(name, `${units.get(name) ?? ''}\n${node.getText(file)}`);
            // A new function beside the others changes nothing for a test that never called it. A new
            // member can stand in front of an inherited one, so members stay visible by name.
            const alone = ts.isFunctionDeclaration(node) || (ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) && node.parent.declarations.length === 1);
            if (alone && !ts.isFunctionDeclaration(node)) return; // cut whole by its statement, below
            cut(node, alone ? '' : `«${name}»`);
            return;
        }
        ts.forEachChild(node, visit);
        // `const f = () => …` alone in its statement: the statement goes, not only the declaration.
        if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1 && unitName(node.declarationList.declarations[0]!)) cut(node, '');
    };
    visit(file);
    outside += file.text.slice(at);
    return { outside: outside.replace(/\s+/g, ' ').trim(), units };
}

/** What changed in a source file: everything a loading test sees (`outside`), and the units by name. */
export interface Change { outside: boolean; names: Set<string> }
const WHOLE: Change = { outside: true, names: new Set() };

export function changeBetween(before: string, after: string, fileName: string): Change {
    const a = unitsOf(before, fileName);
    const b = unitsOf(after, fileName);
    if (!a || !b) return WHOLE;
    if (a.outside !== b.outside) return WHOLE;
    const names = new Set<string>();
    for (const [name, text] of a.units) if (b.units.get(name) !== text) names.add(name);
    return { outside: false, names };
}

// ─── The state of a path on disk ────────────────────────────────────────────

/**
 * A file's git blob id, `-` when nothing is there. A folder is `dir`, and with its names when the path
 * ends in a slash, which is how a note names a folder that was listed and not only looked for. A path
 * that ends in `?` was only looked for: `there` or `-`.
 */
export function stateOf(file: string): string {
    if (file.endsWith('?')) return existsSync(file.slice(0, -1)) ? 'there' : '-';
    try {
        if (statSync(file).isDirectory()) return /[\\/]$/.test(file) ? `dir:${sha1(readdirSync(file).sort().join('\n'))}` : 'dir';
        const data = readFileSync(file);
        return createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
    } catch {
        return '-'; // absent, which is a state a test can depend on
    }
}

/** What every test file depends on: the packages, the runner's configuration and setup, and Node. */
export function environmentKey(aimeat: string): string {
    const setup = existsSync(path.join(aimeat, 'test')) ? readdirSync(path.join(aimeat, 'test')).filter(f => /^vitest-.*\.ts$/.test(f)).sort().map(f => `test/${f}`) : [];
    return sha1([`format ${FORMAT}`, process.version, process.platform, ...['pnpm-lock.yaml', 'vitest.config.ts', 'scripts/lib/unit-words.ts', ...setup].map(f => `${f} ${stateOf(path.join(aimeat, f))}`)].join('\n'));
}

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

/** The tree id of a checkout with nothing uncommitted and nothing untracked, null for any other. */
export function cleanTree(aimeat: string): string | null {
    try { return git(aimeat, 'status', '--porcelain').trim() ? null : git(aimeat, 'rev-parse', 'HEAD^{tree}').trim(); } catch { return null; } // not a repository
}

/** Where this machine keeps the records: one place for every worktree of the repository. */
export function greenStore(aimeat: string): string {
    return path.join(path.resolve(aimeat, git(aimeat, 'rev-parse', '--git-common-dir').trim()), 'aimeat-ready', 'unit-green');
}

// ─── The records ────────────────────────────────────────────────────────────

/** What one green run of one test file used. Paths are from the repository root. */
export interface GreenRecord {
    env: string;
    at: number;
    /** How long its tests took; absent in a record from before 2026-12-25. */
    seconds?: number;
    /** The clean tree it ran on, or null. */
    tree: string | null;
    /** It started a process or a thread, whose code this record cannot name. */
    wide: boolean;
    /** Loaded source file → its blob id, then the functions that ran. */
    ran: Record<string, [string, ...string[]]>;
    /** File or folder read as data → its state (stateOf). A listed folder's path ends in a slash. */
    read: Record<string, string>;
    /** Locale file → the state of the translations looked up in it (wordsState), then their notes. */
    words: Record<string, [string, ...string[]]>;
}

/** What test/vitest-unit-record.ts writes for one test file. */
export interface RawRecord { test: string; wide: boolean; ran: Record<string, string[]>; read: string[]; words: Record<string, string[]> }

/** The parsed content of JSON files, each read once; undefined for one that is absent or no JSON. */
function parsedFiles(root: string): (rel: string) => unknown {
    const seen = new Map<string, unknown>();
    return rel => {
        if (!seen.has(rel)) {
            let v: unknown;
            try { v = JSON.parse(readFileSync(path.join(root, rel), 'utf8')); } catch { v = undefined; } // the caller takes it as changed
            seen.set(rel, v);
        }
        return seen.get(rel);
    };
}

const recordFile = (store: string, kind: UnitKind, test: string): string => path.join(store, kind, `${sha1(test)}.json.gz`);

function readRecords(store: string, kind: UnitKind, test: string): GreenRecord[] {
    try { return JSON.parse(gunzipSync(readFileSync(recordFile(store, kind, test))).toString('utf8')) as GreenRecord[]; } catch { return []; } // none yet, or a cut write
}

const fresh = (r: GreenRecord): boolean => Date.now() - r.at < KEEP_DAYS * DAY_MS;

/**
 * Store what the green test files of a run used. `green` holds their paths from the package folder,
 * `started` when the run began: a file written after that may not be what the test read, so its test
 * gets no record.
 */
export function saveGreen(o: { aimeat: string; store?: string; kind: UnitKind; raw: RawRecord[]; green: Set<string>; seconds?: Map<string, number>; started: number; tree: string | null }): number {
    const root = path.dirname(path.resolve(o.aimeat));
    const store = o.store ?? greenStore(o.aimeat);
    const env = environmentKey(o.aimeat);
    mkdirSync(path.join(store, o.kind), { recursive: true });
    const states = new Map<string, string | null>();
    /** The state of a path, or null when it was written after the run began. */
    const state = (rel: string): string | null => {
        if (!states.has(rel)) {
            const abs = path.join(root, rel); // keeps a slash at the end
            let late = false;
            try {
                // One only looked for: when it came, not when it was last written.
                const s = statSync(rel.endsWith('?') ? abs.slice(0, -1) : abs);
                late = (rel.endsWith('?') ? s.birthtimeMs : s.mtimeMs) >= o.started && !(s.isDirectory() && !rel.endsWith('/'));
            } catch { /* absent: stateOf says so */ }
            states.set(rel, late ? null : stateOf(abs));
        }
        return states.get(rel)!;
    };
    const parsed = parsedFiles(root);
    let saved = 0;
    const loaded = new Set<string>();
    for (const raw of o.raw) {
        const test = raw.test.replace(/^aimeat\//, '');
        if (!o.green.has(test)) continue;
        const record: GreenRecord = { env, at: Date.now(), seconds: o.seconds?.get(test), tree: o.tree, wide: raw.wide, ran: {}, read: {}, words: {} };
        let whole = true;
        for (const [file, names] of Object.entries(raw.ran)) { const s = state(file); if (s === null || s === '-') { whole = false; break; } record.ran[file] = [s, ...names]; }
        for (const file of raw.read) { const s = state(file); if (s === null) { whole = false; break; } record.read[file] = s; }
        for (const [file, notes] of Object.entries(raw.words)) { if (state(file) === null || parsed(file) === undefined) { whole = false; break; } record.words[file] = [wordsState(parsed(file), notes), ...notes]; }
        if (!whole || !record.ran[raw.test]) continue;
        const same = (r: GreenRecord): boolean => r.env === env && JSON.stringify(Object.entries(r.ran).map(([f, v]) => [f, v[0]]).sort()) === JSON.stringify(Object.entries(record.ran).map(([f, v]) => [f, v[0]]).sort());
        const records = [record, ...readRecords(store, o.kind, test).filter(r => fresh(r) && !same(r))].slice(0, KEEP);
        const file = recordFile(store, o.kind, test);
        const part = `${file}.${randomBytes(4).toString('hex')}`;
        writeFileSync(part, gzipSync(JSON.stringify(records)));
        renameSync(part, file); // whole or not at all, beside another session's run
        saved++;
        for (const f of Object.keys(record.ran)) loaded.add(f);
    }
    keepUncommitted(root, loaded);
    return saved;
}

/**
 * Put the uncommitted versions of `files` among git's objects, so the next look can read what changed
 * since. No ref names them, and git removes them by itself after two weeks, as it does a dropped commit.
 */
function keepUncommitted(root: string, files: Set<string>): void {
    const mine = git(root, 'ls-files', '--modified', '--others', '--exclude-standard').split('\n').filter(f => files.has(f));
    if (mine.length === 0) return;
    execFileSync('git', ['hash-object', '-w', '--no-filters', '--stdin-paths'], { cwd: root, input: `${mine.join('\n')}\n`, stdio: ['pipe', 'ignore', 'ignore'] });
}

/** Remove the records no run has renewed for POINT_DAYS days. */
export function pruneGreen(aimeat: string, store = greenStore(aimeat)): void {
    for (const kind of ['unit', 'pg'] as const) {
        const dir = path.join(store, kind);
        if (!existsSync(dir)) continue;
        for (const f of readdirSync(dir)) {
            const file = path.join(dir, f);
            try { if (Date.now() - statSync(file).mtimeMs > POINT_DAYS * DAY_MS) rmSync(file, { force: true }); } catch { /* another session removed it */ }
        }
    }
}

const COMPARED = /\.(?:ts|mts|js|mjs)$/;

/**
 * The files of `files` (paths from the package folder) that a record does not prove green on the tree
 * on disk (`run`), and those one does (`proven`), each in the order given.
 */
export function selectUnproven(o: { aimeat: string; store?: string; files: string[]; kind: UnitKind }): { run: string[]; proven: string[] } {
    const root = path.dirname(path.resolve(o.aimeat));
    const store = o.store ?? greenStore(o.aimeat);
    const env = environmentKey(o.aimeat);
    let tree: string | null | undefined;
    const states = new Map<string, string>();
    const now = (rel: string): string => {
        if (!states.has(rel)) states.set(rel, stateOf(path.join(root, rel)));
        return states.get(rel)!;
    };
    const parsed = parsedFiles(root);
    const changes = new Map<string, Change>();
    const change = (rel: string, blob: string): Change => {
        const key = `${blob} ${rel}`;
        if (!changes.has(key)) {
            let c = WHOLE;
            if (COMPARED.test(rel) && now(rel) !== '-') {
                // Without the old version (git removed it) what changed cannot be read.
                try { c = changeBetween(git(root, 'cat-file', 'blob', blob), readFileSync(path.join(root, rel), 'utf8'), rel); } catch { c = WHOLE; }
            }
            changes.set(key, c);
        }
        return changes.get(key)!;
    };
    const proves = (r: GreenRecord, test: string): boolean => {
        if (r.env !== env || !fresh(r)) return false;
        if (r.wide) {
            tree = tree === undefined ? cleanTree(o.aimeat) : tree;
            return tree !== null && r.tree === tree;
        }
        for (const [file, state] of Object.entries(r.read)) if (now(file) !== state) return false;
        for (const [file, [state, ...notes]] of Object.entries(r.words)) if (parsed(file) === undefined || wordsState(parsed(file), notes) !== state) return false;
        for (const [file, [blob, ...names]] of Object.entries(r.ran)) {
            if (now(file) === blob) continue;
            if (file === `aimeat/${test}`) return false;
            const c = change(file, blob);
            if (c.outside || names.some(n => c.names.has(n))) return false;
        }
        return true;
    };
    const run: string[] = [];
    const proven: string[] = [];
    for (const f of o.files) (readRecords(store, o.kind, f).some(r => proves(r, f)) ? proven : run).push(f);
    return { run, proven };
}

// ─── What a test used, as a pointer ─────────────────────────────────────────

/** What the newest green run of a test file used of a change. */
export interface UseOnRecord {
    /** The changed files it read as data, and the folders it listed whose names changed (with a slash at the end). */
    read: string[];
    /** The changed functions it ran, `<file>#<name>`, and `<file>#` for changed code outside every function. */
    ran: string[];
    /** How many source files it loaded. */
    loaded: number;
    /** How long its tests took; undefined when the record does not say. */
    seconds?: number;
}

const gunzipped = promisify(gunzip);

/**
 * For each of `tests` (paths from the package folder) with a record: what it used of the change. A test
 * without a record is not in the answer. `files`: the changed files, from the repository root. `folders`:
 * those that gained or lost a file, with a slash at the end. `changes`: what changed in each source file.
 */
export async function usesOnRecord(o: { aimeat: string; store?: string; tests: string[]; files: string[]; folders: string[]; changes: Map<string, Change> }): Promise<Map<string, UseOnRecord>> {
    const store = o.store ?? greenStore(o.aimeat);
    const files = new Set(o.files);
    const folders = new Set(o.folders);
    const out = new Map<string, UseOnRecord>();
    const queue = [...o.tests];
    const work = async (): Promise<void> => {
        for (let test = queue.pop(); test; test = queue.pop()) {
            let newest: GreenRecord;
            try {
                const text = (await gunzipped(await readFile(recordFile(store, 'unit', test)))).toString('utf8');
                // Newest first, and the older ones are most of the text: only the first is parsed.
                const end = text.indexOf(',{"env":');
                newest = (JSON.parse(end < 0 ? text : `${text.slice(0, end)}]`) as GreenRecord[])[0]!;
            } catch { continue; } // none yet, or a cut write
            const read = [...new Set(Object.keys(newest.read).map(p => p.replace(/\?$/, '')).filter(p => files.has(p) || folders.has(p)))];
            const ran: string[] = [];
            for (const [file, c] of o.changes) {
                const names = newest.ran[file]?.slice(1);
                if (!names) continue;
                if (c.outside) ran.push(`${file}#`);
                for (const n of names) if (c.names.has(n)) ran.push(`${file}#${n}`);
            }
            out.set(test, { read, ran, loaded: Object.keys(newest.ran).length, seconds: newest.seconds });
        }
    };
    await Promise.all(Array.from({ length: 8 }, work));
    return out;
}
