/**
 * @file scripts/lib/ready-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which E2E suites a CODE change can reach, so pnpm ready runs those and not the whole
 *   sweep. The whole sweep runs every night (.github/workflows/e2e-full.yml) and for a release; pnpm
 *   ready runs what the change could have broken (Jouni, 2026-11-24).
 *
 *   THE COVERAGE MAP FIRST. The nightly sweep records which src/ function every suite executed
 *   (scripts/lib/e2e-coverage-map.ts, fetched into coverage-e2e/ by gate-coverage.ts). A changed line
 *   picks the suites that ran its function, which is the exact answer. The rules below are the
 *   fallback for what the map does not know: a new file, a machine without the map.
 *
 *   HOW A SUITE IS REACHED WITHOUT THE MAP. An E2E suite talks to a running node over HTTP, so what it reaches is the
 *   routes it calls. From each changed file under aimeat/src/ this follows the files that import it,
 *   type imports included (a service handed to a router by the bootstrap is named by its type there),
 *   up to the route modules (src/routes/, src/mcp/). The paths those routes register are then looked
 *   for in each suite and in the test helpers it imports: a suite that calls one is picked. A suite
 *   that imports a reached source file itself is picked too. A path that only a helper most suites
 *   use calls (the harness's readiness read of /.well-known/aimeat) is proven by any suite, so
 *   COMMON_SAMPLE of them run, not all.
 *
 *   THE BOOTSTRAP IS NOT FOLLOWED. src/server-bootstrap/ imports every service to wire it, so going
 *   through it would reach every route for every change. A change INSIDE the bootstrap is proven by
 *   any suite, since each starts a node, so COMMON_SAMPLE suites run for it. A change in what every
 *   request passes through (middleware, auth, storage, config, the generated types, the
 *   dependencies) cannot be narrowed this way, and any suite proves it as a boot change is proven:
 *   COMMON_SAMPLE suites run for it, and CI's guard tier on main after the push (Jouni, 2026-11-29).
 *   A package.json whose runtime fields did not change reaches nothing.
 *
 *   A STORAGE METHOD FILE IS NARROWED. A file under src/storage/providers/<p>/methods/ declares
 *   storage methods; the code that calls them is where the walk starts, as for a setting.
 *
 *   THE TOOL CATALOG. Nearly every route imports it, so a definition under src/tool-catalog/definitions/
 *   is not followed through importers: it reaches the suites that call the tools on its changed lines
 *   by name. A changed MCP module picks the suites that call the tools it names.
 *
 *   THE CONTRACT. openapi.yaml changes with every route change, and the body guard checks a request
 *   only against its own route's schema, so a change there reaches the paths it changed (directly or
 *   through a component they refer to) and the suites that read the contract; only a change of its
 *   security, or a side that does not parse, runs the whole sweep.
 *
 *   HOW MUCH A SUITE USES THE CHANGE. Every picked suite has a weight (CodeReach.weight), and pnpm ready
 *   runs the heaviest when more are reached than it runs. A sample is the heaviest of its group. Equal
 *   suites are drawn (drawOrder), never taken by name (Jouni, 2026-12-23).
 *
 *   OUTSIDE src/. A served browser library (src/static/sdk-libs/, public/lib/) or a page under
 *   public/ is reached by a suite that names its file. The Python package (python/) has its own tests
 *   and reaches no node suite.
 * @structure FULL_SWEEP · storageMethodNames(repo, file) · changedToolNames(repo, file, base) · openapiChangedRoutes(repo, base) · registeredSuites(aimeat) · codeReach(repo, files)
 * @usage const reach = codeReach(repo, codeFiles);   // scripts/lib/ready-scope.ts readyScope()
 * @version-history
 *   v1.10.0 — 2026-12-25 — The reach says what the change needs proven (needs), so one suite runs for each.
 *   v1.9.0 — 2026-12-23 — Every picked suite has a weight, and a sample is the heaviest of its group and
 *     then a draw; it was the first three of the alphabet every time. The share rule is held per changed
 *     function when the map knows the file, and a file on every request's path is looked up in the map too.
 *     Imports, helpers and routes are each looked up once: a selection took minutes on a loaded machine.
 *   v1.8.0 — 2026-12-15 — A change under src/tool-dispatch/ or src/cli/connect/ runs the guard-tier
 *     suites that start the connector process (CONNECTOR_PROCESS_SUITES), which nothing else reached.
 *   v1.7.1 — 2026-12-08 — COMMON_SHARE is exported, so the unit test bounds a sample by the rule.
 *   v1.7.0 — 2026-11-29 — A change on every request's path runs COMMON_SAMPLE suites, not the whole
 *     sweep; a package.json change outside its runtime fields reaches nothing (packageRuntimeChanged).
 *   v1.6.0 — 2026-11-28 — A storage provider's method file runs the suites that reach the code calling
 *     its methods, not the whole sweep (Jouni, 2026-11-28: a one-file storage change ran the full sweep
 *     on both backends for hours).
 *   v1.5.1 — 2026-11-28 — A suite the coverage map names and the candidate removed is left out: the
 *     runner refused the unknown name and the run ended without a result.
 *   v1.5.0 — 2026-11-25 — Without the map, a changed file is held to COMMON_SHARE as a whole: the
 *     suites of all the routes it reaches, past the share, run COMMON_SAMPLE of them.
 *   v1.4.0 — 2026-11-25 — A tool definition reaches the suites that call its changed tools by name
 *     (changedToolNames), not every suite through the catalog's importers; a changed MCP module also
 *     picks the suites that call the tools it names.
 *   v1.3.0 — 2026-11-25 — openapi.yaml runs the suites that call the paths it changed, not the whole
 *     sweep (openapiChangedRoutes).
 *   v1.2.0 — 2026-11-25 — The suites are the runner's ALL_SUITES list, not the files named e2e-*.ts,
 *     so federation-mesh, api-full and the other suites without the prefix are reachable.
 *   v1.1.0 — 2026-11-25 — The nightly's coverage map decides first; a route is matched by every fixed
 *     part of its path to its end; a route or file more than COMMON_SHARE of the suites run picks
 *     COMMON_SAMPLE of them; a configuration change starts from the code that reads the setting.
 *   v1.0.0 — 2026-11-24 — Initial (Jouni, 2026-11-24: pnpm ready runs only what the change can reach,
 *     the nightly runs the whole sweep).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { coverageSelection, type GateCoverage } from './gate-coverage.js';

/** Changed paths that every request passes through, or that decide what runs at all: the whole sweep. */
export const FULL_SWEEP = /^(?:aimeat\/src\/(?:middleware|auth|storage|generated)\/|aimeat\/src\/server\.ts$|aimeat\/package\.json$|pnpm-lock\.yaml$|aimeat\/pnpm-lock\.yaml$|aimeat\/test\/helpers\/|aimeat\/test\/run-e2e[^/]*\.ts$)/;

/**
 * What a suite that reads the contract itself contains: the served /openapi.json, or openapi.yaml read
 * from the disk (e2e-contract). Not /v1/spec, which a hundred suites poll only to see their node start
 * (test/helpers/wait-for-server.ts).
 */
const CONTRACT_READERS = ['/openapi.json', "'openapi.yaml')"];

/** A text a suite must hold to call something: a route's fixed part, a tool's name, a file's name. */
interface Wanted {
  text: string;
  /** The next character may not match this, so `/v1/ghii` is not found in `/v1/ghii/login`. Null: any. */
  notBefore: RegExp | null;
}

/** Whether `source` holds the wanted text. A plain search: a thousand suites are searched for thousands of routes. */
function holds(source: string, want: Wanted): boolean {
  for (let at = source.indexOf(want.text); at >= 0; at = source.indexOf(want.text, at + 1)) {
    const next = source.charAt(at + want.text.length);
    if (!want.notBefore || !next || !want.notBefore.test(next)) return true;
  }
  return false;
}

/**
 * A storage provider's method file. Its methods are merged onto the provider class, which only the
 * bootstrap imports, so following importers reaches nothing; and the file is under src/storage/, which
 * FULL_SWEEP names. What it changes is the storage methods whose lines changed, so a change reaches the
 * code that calls those methods (`.aiProvenanceFacets(`), and the walk starts there. A method file that
 * declares no method this can read (a helper module of the provider) still runs the whole sweep.
 */
const STORAGE_METHODS = /^aimeat\/src\/storage\/providers\/[^/]+\/methods\/[^/]+\.ts$/;
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'constructor']);

const METHOD_DECL = /^ {2}(?:async\s+)?([a-zA-Z_]\w*)\s*\(/;

/**
 * The storage methods of a provider method file's text whose declaration or body holds one of
 * `lines` (1-based): a method runs from its `  async name(` line, at the object's own indent, to the
 * next one. With no lines, every method the text declares.
 */
export function methodsOnLines(text: string, lines: Set<number>): string[] {
  const names = new Set<string>();
  let current: string | null = null;
  text.split('\n').forEach((line, i) => {
    const m = METHOD_DECL.exec(line);
    if (m && !NOT_A_METHOD.has(m[1]!)) current = m[1]!;
    else if (/^\S/.test(line)) current = null;   // back at the top level: a helper, not a method
    if (current && (lines.size === 0 || lines.has(i + 1))) names.add(current);
  });
  return [...names];
}

/**
 * The storage methods a change to a provider method file touched, since `base`. A new file, or one
 * with no changed line to place, names every method it declares; a removed file names none, and so
 * runs the whole sweep.
 */
export function storageMethodNames(repo: string, file: string, base = 'origin/main'): string[] {
  const abs = path.join(repo, file);
  if (!existsSync(abs)) return [];
  const lines = new Set<number>();
  let diff = '';
  try { diff = execFileSync('git', ['diff', '-U0', base, '--', file], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } catch { /* no base: every method */ }
  for (const h of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(h[1]), count = h[2] === undefined ? 1 : Number(h[2]);
    for (let i = start; i < start + Math.max(count, 1); i++) lines.add(i);
  }
  const text = readFileSync(abs, 'utf8');
  const touched = methodsOnLines(text, lines);
  return touched.length ? touched : methodsOnLines(text, new Set());
}

/** The source files outside src/storage/ that call one of `names` as a method. */
function storageMethodCallers(repo: string, names: string[], srcDir: string): string[] {
  const calls = names.map(n => `.${n}(`);
  const callers: string[] = [];
  for (const f of walk(srcDir)) {
    const rel = path.relative(repo, f).split(path.sep).join('/');
    if (rel.startsWith('aimeat/src/storage/')) continue;
    const src = readFileSync(f, 'utf8');
    if (calls.some(c => src.includes(c))) callers.push(path.normalize(f));
  }
  return callers;
}

/**
 * The tool definitions. Nearly every route imports the tool catalog, so following importers from a
 * definition reaches every suite; what a definition decides is how its own tools are described and
 * what input they take, so a change reaches the suites that call those tools by name.
 */
const TOOL_DEFS = /^aimeat\/src\/tool-catalog\/definitions\//;

/**
 * The tools a change to a definition file touched: for each changed line, the tool whose
 * `name: 'aimeat_…'` comes last at or before it. A file added or removed touches every tool it names.
 */
export function changedToolNames(repo: string, file: string, base: string): string[] {
  const NAME = /name:\s*['"](aimeat_[a-z0-9_]+)['"]/;
  const abs = path.join(repo, file);
  const run = (args: string[]): string => {
    try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } catch { return ''; }
  };
  if (!existsSync(abs)) return [...run(['show', `${base}:${file}`]).matchAll(new RegExp(NAME, 'g'))].map(m => m[1]!);
  const lines = readFileSync(abs, 'utf8').split('\n');
  const touched = new Set<number>();
  for (const h of run(['diff', '-U0', base, '--', file]).matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(h[1]), count = h[2] === undefined ? 1 : Number(h[2]);
    for (let i = start; i < start + Math.max(count, 1); i++) touched.add(i);
  }
  const names = new Set<string>();
  let current: string | null = null;
  lines.forEach((line, i) => {
    const m = NAME.exec(line);
    if (m) current = m[1]!;
    if (current && touched.has(i + 1)) names.add(current);
  });
  return [...names];
}

/**
 * The API paths whose contract changed in openapi.yaml since `base`, in Express form (`/v1/x/:id`),
 * or null when the change cannot be placed on paths (a security scheme, the top-level security, a
 * side that does not parse): then the whole sweep runs. The body guard (middleware/openapi-body-guard.ts)
 * checks a request against its own route's schema only, so a changed schema reaches the routes that
 * use it: a path changed itself, or refers to a component that changed, directly or through others.
 */
export function openapiChangedRoutes(repo: string, base: string): string[] | null {
  type Contract = { security?: unknown; components?: Record<string, Record<string, unknown>>; paths?: Record<string, unknown> };
  let before: Contract, after: Contract;
  try {
    before = parseYaml(execFileSync('git', ['show', `${base}:openapi.yaml`], { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })) as Contract;
    after = parseYaml(readFileSync(path.join(repo, 'openapi.yaml'), 'utf8')) as Contract;
  } catch {
    return null; // a side that cannot be read or parsed cannot be narrowed: the whole sweep says so
  }
  const json = (v: unknown) => JSON.stringify(v ?? null);
  if (json(before.security) !== json(after.security) || json(before.components?.securitySchemes) !== json(after.components?.securitySchemes)) return null;
  const changed = new Set<string>();
  const comps: Array<[string, unknown]> = [];
  for (const section of new Set([...Object.keys(before.components ?? {}), ...Object.keys(after.components ?? {})])) {
    if (section === 'securitySchemes') continue;
    const a = before.components?.[section] ?? {}, b = after.components?.[section] ?? {};
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const ref = `"#/components/${section}/${name}"`;
      comps.push([ref, b[name]]);
      if (json(a[name]) !== json(b[name])) changed.add(ref);
    }
  }
  // A component that refers to a changed one has changed in effect, through any depth.
  for (let grew = true; grew;) {
    grew = false;
    for (const [ref, value] of comps) {
      if (changed.has(ref)) continue;
      const text = json(value);
      if ([...changed].some(c => text.includes(c))) { changed.add(ref); grew = true; }
    }
  }
  const routes: string[] = [];
  for (const p of new Set([...Object.keys(before.paths ?? {}), ...Object.keys(after.paths ?? {})])) {
    const a = json(before.paths?.[p]), b = json(after.paths?.[p]);
    if (a !== b || [...changed].some(c => b.includes(c))) routes.push(p.replace(/\{([A-Za-z_]\w*)\}/g, ':$1'));
  }
  return routes;
}

/**
 * The configuration. Every module names its type, so its importers are every route; what a changed
 * setting reaches is the code that READS that setting. The settings a change adds or edits are the
 * names on its changed lines (`appsOwedOnPublish:`), and the files that read `.appsOwedOnPublish` are
 * where the walk starts. A list that names no setting (known-env-names.ts) reaches nothing.
 */
const CONFIG = /^aimeat\/src\/(?:config\/|config\.ts$|config-types\.ts$|services\/config\/)/;

/**
 * The bootstrap and the entry point wire every service and run the boot steps. A change there is
 * proven by any suite, because every suite starts a node: COMMON_SAMPLE suites run for it, beside the
 * suites the services it calls reach.
 */
const BOOT = /^aimeat\/src\/(?:server-bootstrap\/|index\.ts$)/;

/** A route more than this share of the suites call is on every suite's way; COMMON_SAMPLE of them run for it. */
export const COMMON_SHARE = 0.3;
const COMMON_SAMPLE = 3;

/**
 * The connector (`aimeat connect serve`) runs in a process of its own, which neither the coverage map
 * nor the import walk sees. A change to its dispatch or to the connector itself runs the guard-tier
 * suites that start that process: on 2026-12-15 a CLI value check reached none of them, and CI's guard
 * tier went red on main after the push (e2e-connect-serve-loopback, about 70 s; ai-provenance-connector,
 * about 9 s).
 */
const CONNECTOR_PROCESS = /^aimeat\/src\/(?:tool-dispatch|cli\/connect)\//;
export const CONNECTOR_PROCESS_SUITES = ['e2e-connect-serve-loopback', 'e2e-ai-provenance-connector'];

/** Files under these never run in the node a suite talks to. */
const NO_NODE = /^(?:python\/|\.github\/|aimeat-apps\/)/;

const IMPORT_RE = /(?:import|export)\s[^'"`;]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|import\s+['"](\.{1,2}\/[^'"]+)['"]/g;
// The routes a module answers. `.use(path, …)` is left out: it mounts middleware or a static folder
// under a prefix that other modules' routes share (`/.well-known`), and a router here registers its
// paths in full itself.
const ROUTE_RE = /\.(?:get|post|put|patch|delete|all)\(\s*['"`](\/[^'"`]*)['"`]/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== 'dist' && n !== 'node_modules') walk(p, out); }
    else if (/\.(ts|js|mjs)$/.test(n)) out.push(p);
  }
  return out;
}

function resolveSpec(fromFile: string, spec: string): string | null {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), `${base}.ts`, `${base}.js`, path.join(base, 'index.ts'), path.join(base, 'index.js')];
  for (const c of candidates) if (existsSync(c) && statSync(c).isFile()) return path.normalize(c);
  return null;
}

/** importer map: file -> the files that import it. */
function reverseImports(files: string[]): Map<string, Set<string>> {
  const rev = new Map<string, Set<string>>();
  // Each imported path is looked up on the disk once: the same few thousand files are imported tens
  // of thousands of times, and the lookups were most of the time this selection took.
  const found = new Map<string, string | null>();
  const resolve = (f: string, spec: string): string | null => {
    const key = path.resolve(path.dirname(f), spec);
    if (!found.has(key)) found.set(key, resolveSpec(f, spec));
    return found.get(key)!;
  };
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(IMPORT_RE)) {
      const target = resolve(f, m[1] ?? m[2] ?? m[3]!);
      if (!target) continue;
      if (!rev.has(target)) rev.set(target, new Set());
      rev.get(target)!.add(path.normalize(f));
    }
  }
  return rev;
}

/**
 * The fixed parts of a route path, in order: `/v1/ghii/:ghii/credential` is `/v1/ghii/` and
 * `/credential`. A suite calls the route when its text holds every part; the start alone
 * (`/v1/ghii`) is in every suite that signs in.
 */
function routeParts(route: string): string[] {
  return route.split(/:[A-Za-z_]\w*\??|\*|\([^)]*\)/).filter(p => p.length > 1);
}

/**
 * The source files that read a setting the configuration file changed: the property names on the
 * lines the diff adds or removes, looked for as `.<name>` outside the configuration itself.
 */
function settingReaders(repo: string, file: string, base: string, srcDir: string): string[] {
  let diff: string;
  try { diff = execFileSync('git', ['diff', base, '--', file], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } catch { return []; }
  const names = new Set<string>();
  for (const line of diff.split('\n')) {
    if (!/^[+-][^+-]/.test(line)) continue;
    for (const m of line.matchAll(/\b([a-z][A-Za-z0-9]{5,})\s*[:?]/g)) names.add(m[1]!);
    for (const m of line.matchAll(/\bkey:\s*'([a-z][A-Za-z0-9]{5,})'/g)) names.add(m[1]!);
  }
  if (!names.size) return [];
  const readers: string[] = [];
  for (const f of walk(srcDir)) {
    const rel = path.relative(repo, f).split(path.sep).join('/');
    if (CONFIG.test(rel)) continue;
    const src = readFileSync(f, 'utf8');
    if ([...names].some(n => src.includes(`.${n}`))) readers.push(path.normalize(f));
  }
  return readers;
}

/** One importer map per tree in a process: reading every source file takes seconds. */
const graphs = new Map<string, Map<string, Set<string>>>();
function graphOf(repo: string, build: () => Map<string, Set<string>>): Map<string, Set<string>> {
  if (!graphs.has(repo)) graphs.set(repo, build());
  return graphs.get(repo)!;
}

export interface CodeReach {
  /** Why the whole sweep runs, or null when the suites below are enough. */
  full: string | null;
  suites: string[];
  /**
   * How much each suite uses the changed code. Every changed function (from the coverage map), route,
   * tool or file name adds one divided by the number of suites that use it, so the only suite that
   * calls a changed route weighs more than one of three hundred that go through a shared function.
   * fewestSuites (ready-train.ts) takes the heavier of two that prove the same.
   */
  weight: Record<string, number>;
  /**
   * What the change needs proven: per changed function, route, tool, name or file, the suites that use
   * it. fewestSuites (ready-train.ts) runs one suite for each and no second one for the same thing.
   */
  needs: string[][];
}

/**
 * A suite's place in a draw between equal suites: a hash of the seed and the name. The same seed gives
 * the same order, so a run repeated on the same tree runs the same suites, and another tree draws
 * others. Ordering by name ran the suites that start with "a" every time (2026-12-23).
 */
export function drawOrder(seed: string, suite: string): string {
  return createHash('sha256').update(`${seed}\n${suite}`).digest('hex');
}

/** The suites by `score`, highest first; equal ones in the draw's order. */
export function rankSuites(suites: string[], score: (suite: string) => number, seed: string): string[] {
  return suites.map(s => ({ s, score: score(s), draw: drawOrder(seed, s) }))
    .sort((a, b) => b.score - a.score || (a.draw < b.draw ? -1 : 1)).map(r => r.s);
}

/**
 * The suites the runner knows: the entries of ALL_SUITES in test/run-e2e-ci.ts, as absolute paths.
 * A file-name filter missed the suites without the `e2e-` prefix (federation-mesh, api-full, ai),
 * and a change that broke them reached main unseen (2026-11-25).
 */
export function registeredSuites(aimeat: string): string[] {
  const runner = readFileSync(path.join(aimeat, 'test', 'run-e2e-ci.ts'), 'utf8');
  const start = runner.indexOf('const ALL_SUITES = [');
  if (start < 0) throw new Error('test/run-e2e-ci.ts has no ALL_SUITES list');
  const list = runner.slice(start, runner.indexOf('\n];', start));
  return [...list.matchAll(/^\s*'(test\/[^']+\.ts)'/gm)].map(m => path.join(aimeat, m[1]!));
}

/**
 * The E2E suites the changed code files can reach (see the header). `files` are repo-relative. `seed`
 * draws between equal suites (drawOrder); the tree of HEAD when it is not given.
 */
export function codeReach(repo: string, files: string[], base = 'origin/main', seed = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim()): CodeReach {
  // A provider method file whose methods can be read is narrowed below, not swept whole.
  const methodNames = new Map<string, string[]>();
  for (const f of files) if (STORAGE_METHODS.test(f)) { const n = storageMethodNames(repo, f, base); if (n.length) methodNames.set(f, n); }
  // What every request passes through is proven by any suite, as a boot change is: COMMON_SAMPLE
  // suites run for it, and CI's guard tier on main runs after the push (Jouni, 2026-11-29: a changed
  // package description ran the guard tier for 34 minutes). package.json counts only when what the
  // node runs with changed, not its description.
  const everyRequest = new Set(files.filter(f => FULL_SWEEP.test(f) && !methodNames.has(f)
    && !(f === 'aimeat/package.json' && !packageRuntimeChanged(repo, base))));
  const quiet = new Set(files.filter(f => f === 'aimeat/package.json' && !everyRequest.has(f)));
  const contract = files.includes('openapi.yaml') ? openapiChangedRoutes(repo, base) : [];
  if (contract === null) everyRequest.add('openapi.yaml');
  files = files.filter(f => !everyRequest.has(f) && !quiet.has(f));

  const aimeat = path.join(repo, 'aimeat');
  const srcDir = path.join(aimeat, 'src');
  const testDir = path.join(aimeat, 'test');
  const suiteFiles = registeredSuites(aimeat);
  const rev = graphOf(repo, () => {
    const srcFiles = walk(srcDir).filter(f => !f.includes(`${path.sep}static${path.sep}sdk-libs${path.sep}`));
    const helperFiles = existsSync(path.join(testDir, 'helpers')) ? walk(path.join(testDir, 'helpers')) : [];
    return reverseImports([...srcFiles, ...helperFiles, ...suiteFiles]);
  });

  // FIRST THE COVERAGE MAP. The nightly records which src/ function each suite executed
  // (scripts/lib/e2e-coverage-map.ts); a changed line picks the suites that ran its function. A file
  // the map does not know (new, or run by no suite) goes the import way below, unless every file that
  // imports it is a changed file the map knows: their suites are the ones that call it.
  const aimeatDir = path.join(repo, 'aimeat');
  // A file on every request's path is looked up too: a function in src/auth/ that ten suites execute is
  // proven by those ten, and only one that most suites execute by a sample.
  const covered = new Map<string, Pick<GateCoverage, 'groups' | 'focus'>>();
  const srcTs = [...files, ...everyRequest].filter(f => /^aimeat\/src\/.+\.ts$/.test(f) && !f.startsWith('aimeat/src/static/') && !f.startsWith('aimeat/src/data/library-packs/') && !TOOL_DEFS.test(f));
  for (const f of srcTs) {
    const c = coverageSelection(repo, aimeatDir, [f], base, { refresh: true });
    if (c.suites === null) break;            // no map on this machine: every file goes the import way
    if (!c.unknown.includes(f)) covered.set(f, c);
  }
  const newOnlyCalledByCovered = (f: string): boolean => {
    const importers = [...(rev.get(path.normalize(path.join(repo, f))) ?? [])].map(i => path.relative(repo, i).split(path.sep).join('/'));
    return importers.length > 0 && importers.every(i => covered.has(i));
  };

  const walks: Array<Set<string>> = [];  // per changed source file, the files its importers reach
  const names = new Set<string>();     // served files a suite may name (a browser library, a page)
  const tools = new Set<string>();     // MCP tools whose definition changed, which a suite calls by name
  for (const f of files) {
    if (NO_NODE.test(f)) continue;
    if (covered.has(f) || (covered.size && newOnlyCalledByCovered(f))) continue;
    const abs = path.normalize(path.join(repo, f));
    if (f.startsWith('aimeat/src/static/sdk-libs/') || f.startsWith('aimeat/public/')) {
      const parts = f.split('/');
      // A served library by its served name (aimeat-atelier), a page or a sheet by its file name with
      // the extension (materials.css), which a suite that fetches it must write.
      const lib = f.startsWith('aimeat/src/static/sdk-libs/') && parts[4] !== 'dist' ? `aimeat-${parts[4]}` : path.basename(f);
      names.add(lib);
      continue;
    }
    // The served libraries' registry: its entries are read by the library routes (/v1/libs) and by
    // the suites that name a library. Many modules import the registry for one field, so its
    // importers would pick every package suite for a changelog line.
    if (f.startsWith('aimeat/src/data/library-packs/')) { names.add('/v1/libs'); continue; }
    if (TOOL_DEFS.test(f)) { for (const n of changedToolNames(repo, f, base)) tools.add(n); continue; }
    // An MCP module names the tools it serves; the suites that call them are its suites, beside the
    // few that the shared /mcp route picks.
    if (f.startsWith('aimeat/src/mcp/') && existsSync(abs)) for (const m of readFileSync(abs, 'utf8').matchAll(/['"](aimeat_[a-z0-9_]+)['"]/g)) tools.add(m[1]!);
    if (!f.startsWith('aimeat/src/')) continue;
    // A configuration file: start from the code that reads the settings it changed. A storage method
    // file: start from the code that calls its methods.
    const starts = CONFIG.test(f) ? settingReaders(repo, f, base, srcDir)
      : methodNames.has(f) ? storageMethodCallers(repo, methodNames.get(f)!, srcDir) : [abs];
    // Follow the importers, not through the bootstrap and not through the configuration's type.
    const reached = new Set<string>();
    walks.push(reached);
    const queue = [...starts];
    while (queue.length) {
      const cur = queue.pop()!;
      if (reached.has(cur)) continue;
      reached.add(cur);
      if (cur.includes(`${path.sep}server-bootstrap${path.sep}`)) continue;
      if (CONFIG.test(path.relative(repo, cur).split(path.sep).join('/'))) continue;
      for (const imp of rev.get(cur) ?? []) if (!reached.has(imp)) queue.push(imp);
    }
  }

  // What a suite must contain to call each reached route: its fixed parts, the last one ending where
  // the path ends, so `/v1/ghii` is not found inside `/v1/ghii/login`.
  const routeMatcher = (route: string): Wanted[] | null => {
    const parts = routeParts(route);
    // The root (`/`, the discovery document or an app's subdomain page) is a prefix of every path.
    if (parts.join('').length < 4) return null;
    const open = /[:*)]\??$/.test(route);   // ends in a parameter: the last part is followed by one
    return parts.map((p, i) => ({ text: p, notBefore: i === parts.length - 1 && !open ? /[A-Za-z0-9_/-]/ : null }));
  };
  const routesOf = (reached: Set<string>): Wanted[][] => {
    const out: Wanted[][] = [];
    const add = (route: string) => { const m = routeMatcher(route); if (m) out.push(m); };
    for (const f of reached) {
      const rel = path.relative(srcDir, f).split(path.sep).join('/');
      if (rel.startsWith('mcp/')) { for (const p of ['/mcp', '/v1/mcp', '/v2/mcp']) add(p); continue; }
      if (!rel.startsWith('routes/') || !existsSync(f)) continue;
      for (const m of readFileSync(f, 'utf8').matchAll(ROUTE_RE)) add(m[1]!);
    }
    return out;
  };
  const matchers: Wanted[][] = [];
  for (const n of names) matchers.push([{ text: n, notBefore: null }]);
  for (const t of tools) matchers.push([{ text: t, notBefore: /[a-z0-9_]/ }]);
  // A contract change: the routes it changed, and the suites that read the contract itself.
  if (files.includes('openapi.yaml')) {
    for (const r of contract ?? []) { const m = routeMatcher(r); if (m) matchers.push(m); }
    for (const text of CONTRACT_READERS) matchers.push([{ text, notBefore: null }]);
  }

  // Each suite's text with every test helper it imports, directly or through another helper.
  const helpersDir = path.join(testDir, 'helpers');
  // Each file is read once: about a thousand suites share a few dozen helpers.
  const fileText = new Map<string, string>();
  const textOf = (f: string): string => {
    if (!fileText.has(f)) fileText.set(f, readFileSync(f, 'utf8'));
    return fileText.get(f)!;
  };
  const directHelpers = new Map<string, string[]>();
  const helpersOf = (file: string, seen = new Set<string>()): Set<string> => {
    if (!directHelpers.has(file)) {
      directHelpers.set(file, [...textOf(file).matchAll(IMPORT_RE)].map(m => resolveSpec(file, m[1] ?? m[2] ?? m[3]!)).filter((t): t is string => !!t && t.startsWith(helpersDir)));
    }
    for (const t of directHelpers.get(file)!) if (!seen.has(t)) { seen.add(t); helpersOf(t, seen); }
    return seen;
  };
  const suitesWithHelpers = suiteFiles.map(s => ({ name: path.basename(s, '.ts'), files: [s, ...helpersOf(s)] }));
  const searched = [...new Set(suitesWithHelpers.flatMap(s => s.files))];

  // A route (or a source file) that more than COMMON_SHARE of the suites call is what every suite
  // goes through (signing up, signing in, the readiness read, publishing an app): any suite proves it
  // still works, so COMMON_SAMPLE of them run for it. Every other route runs every suite that calls it.
  // A source file is held to the same share as a whole: the suites of all the routes its importers
  // reach, each route already narrowed, are its group (publish-finish.ts picked 479 suites through
  // a hundred routes that each stayed under the share). Which few: the ones that use the change most
  // by their weight so far, then by the draw, never by the alphabet.
  const picked = new Set<string>();
  const weights = new Map<string, number>();
  const add = (suite: string, w: number): void => { weights.set(suite, (weights.get(suite) ?? 0) + w); };
  // `of`: how many routes, tools or names one source of picks gave. The import walk finds every route of
  // a module, changed or not, so together they weigh as much as one changed function.
  const weigh = (group: string[], of = 1): string[] => { for (const n of group) add(n, 1 / (group.length * of)); return group; };
  const sample = (group: string[]): string[] => group.length > suiteFiles.length * COMMON_SHARE
    ? rankSuites(group, s => weights.get(s) ?? 0, seed).slice(0, COMMON_SAMPLE) : group;
  // The files that hold a part of a path, each file searched once per part: a helper is in hundreds of
  // suites, and the changed files reach the same routes over and over.
  const holders = new Map<string, Set<string>>();
  const filesWith = (want: Wanted): Set<string> => {
    const key = `${want.text}\n${want.notBefore?.source ?? ''}`;
    if (!holders.has(key)) holders.set(key, new Set(searched.filter(f => holds(textOf(f), want))));
    return holders.get(key)!;
  };
  const callers = (parts: Wanted[]): string[] => {
    const held = parts.map(filesWith);
    return suitesWithHelpers.filter(s => held.every(h => s.files.some(f => h.has(f)))).map(s => s.name);
  };
  const take = (group: string[]) => { for (const n of sample(group)) picked.add(n); };
  // The map is the last nightly's, so it may name a suite the candidate removed: the runner refuses
  // an unknown name and ends the whole run without a result (2026-11-28, a change that deleted two suites).
  const registered = new Set(suiteFiles.map(s => path.basename(s, '.ts')));
  const groups: string[][] = [];
  for (const c of covered.values()) {
    for (const [s, w] of c.focus) if (registered.has(s)) add(s, w);
    for (const g of c.groups) groups.push(weigh(g.filter(s => registered.has(s))));
  }
  for (const parts of matchers) groups.push(weigh(callers(parts), matchers.length));
  const walkCallers = walks.map(reached => routesOf(reached)).map(routes => routes.map(parts => weigh(callers(parts), routes.length)));
  // Every weight is known before the first sample is taken.
  const needs: string[][] = [...groups];
  for (const g of groups) take(g);
  for (const [i, reached] of walks.entries()) {
    const called = [...new Set(walkCallers[i]!.flatMap(sample))];
    take(called);
    // A suite that imports a reached source file, itself or through a helper.
    const importers = new Set([...reached].filter(f => f.startsWith(testDir)));
    const importing = weigh(suiteFiles.filter(s => importers.has(path.normalize(s)) || [...helpersOf(s)].some(h => importers.has(path.normalize(h)))).map(s => path.basename(s, '.ts')));
    take(importing);
    // The importers lead to routes the change did not touch, so the whole file is one thing to prove.
    needs.push([...new Set([...called, ...importing])]);
  }
  // The connector's own process: the guard-tier suites that start it (CONNECTOR_PROCESS_SUITES).
  if (files.some(f => CONNECTOR_PROCESS.test(f))) {
    const own = weigh(CONNECTOR_PROCESS_SUITES.filter(s => registered.has(s)));
    take(own);
    needs.push(own);
  }
  // A boot change, or one on every request's path: a few suites prove the node still starts and serves.
  if (everyRequest.size || files.some(f => BOOT.test(f))) {
    const boot = rankSuites([...registered], n => weights.get(n) ?? 0, seed).slice(0, COMMON_SAMPLE);
    for (const s of boot) picked.add(s);
    needs.push(boot);
  }
  const suites = [...picked].sort();
  return {
    full: null, suites, weight: Object.fromEntries(suites.map(s => [s, weights.get(s) ?? 0])),
    needs: needs.map(n => n.filter(s => picked.has(s))).filter(n => n.length),
  };
}

/** The package.json fields that change what the node runs with or how its tests start. */
const RUNTIME_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'pnpm', 'overrides', 'engines', 'type', 'main', 'exports', 'imports', 'bin', 'packageManager', 'scripts'];

/** Whether aimeat/package.json changed a runtime field against `base`; a description or a keyword did not. */
export function packageRuntimeChanged(repo: string, base = 'origin/main'): boolean {
  try {
    const before = JSON.parse(execFileSync('git', ['-C', repo, 'show', `${base}:aimeat/package.json`], { encoding: 'utf8' })) as Record<string, unknown>;
    const after = JSON.parse(readFileSync(path.join(repo, 'aimeat', 'package.json'), 'utf8')) as Record<string, unknown>;
    return RUNTIME_KEYS.some(k => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  } catch {
    return true; // one side does not parse or is missing: treat it as a runtime change
  }
}
