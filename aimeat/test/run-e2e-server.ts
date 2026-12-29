/**
 * @file test/run-e2e-server.ts
 * @description The E2E runner's instrument half: what the shared test node is configured with, and
 *   how it is started, stopped and emptied. run-e2e-ci.ts keeps the suite list and the reporting;
 *   everything that decides what a suite is measuring against lives here.
 * @structure Target resolution, the pinned environment, the .env leak report, database cleanup,
 *   process/port waiting, server start and stop.
 * @usage Imported by test/run-e2e-ci.ts. Not a suite; it runs nothing on its own.
 * @version-history
 *   2026-12-27 — AIMEAT_REUSE_CATALOGUES is pinned empty: no suite asks an open data catalogue on the internet.
 *   2026-12-26 — A start has no time limit on a developer's machine (helpers/start-limit.ts): the wait ends when
 *     the node answers or exits. A killed node gets five minutes to go, not five seconds.
 *   2026-12-26 — Each node writes its data exports into a folder of its own database, emptied with it.
 *     A start that ran out of time says how far it got (helpers/node-start-state.ts).
 *   2026-12-25 — AIMEAT_MARKETPLACE_ENABLED is set, so e2e-app-store-license can assert.
 *   2026-12-23 -- The emptying statement moved to scripts/lib/e2e-databases.ts emptyDatabase.
 *   2026-12-24 -- e2e-realtime-participants joins ANONYMOUS_OFF_SUITES (security review, item 32.3).
 *   2026-12-24 -- e2e-account-delete joins ANONYMOUS_OFF_SUITES (a refused credential after an erasure).
 *   2026-12-24 -- e2e-operator-service-reads joins ANONYMOUS_OFF_SUITES (security review, item 49.5).
 *   2026-12-22 -- e2e-party-access-ends joins ANONYMOUS_OFF_SUITES (security review portion 30).
 *   2026-12-22 -- e2e-realtime-room-rules joins ANONYMOUS_OFF_SUITES (security review portion 32).
 *   2026-12-15 -- AIMEAT_RL_SIGN_IN_LINK_RECIPIENT is pinned high, as the other limiters are.
 *   2026-12-08 -- e2e-app-space-rows joins ANONYMOUS_OFF_SUITES (a signed-out append to a row space).
 *   2026-12-08 -- e2e-app-space joins ANONYMOUS_OFF_SUITES (a signed-out read of an app space).
 *   2026-11-30 -- AIMEAT_CONNECT_GOOGLE_SERVICES passes through beside the Google client.
 *   2026-12-04 -- e2e-realtime-visitor-rooms joins ANONYMOUS_OFF_SUITES (a connection with no credential
 *            is refused outside a room opened to visitors).
 *   2026-11-26 -- e2e-operator-service-phase2 joins ANONYMOUS_OFF_SUITES, for the same reason.
 *   2026-11-26 -- e2e-operator-service-agents joins ANONYMOUS_OFF_SUITES (operator services: a refused
 *            credential must not read as the anonymous identity).
 *   2026-11-21 -- startServer waits for `seeds: settled` on GET /v1/build after the node answers, so no
 *     suite races a boot seeder (the seeding bullet of docs/pitfalls.md §19, now deleted).
 *   2026-11-15 -- perSuiteCoverageEnv(): with AIMEAT_COVERAGE_PER_SUITE=<dir>, a suite's node and the
 *     suite process write V8 coverage into <dir>/<suite>, for the per-suite coverage map the gate
 *     selects suites from (scripts/e2e-coverage-map.ts).
 *   2026-11-10 -- QUERY_TRACE_SUITES: e2e-query-budget's node starts with the database trace preload
 *     and writes one line per request to queryTraceFile(port) (performance work 2026-11).
 *   2026-11-07 -- e2e-csm joins ANONYMOUS_OFF_SUITES (a private or members CSM refused to a caller with no
 *            sign-in; developer ruling 2026-11-07).
 *   2026-11-07 -- e2e-receivers joins ANONYMOUS_OFF_SUITES (receiver keys refused off their address, and
 *            other credentials refused on it; wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 *   2026-11-07 -- e2e-rows-schema joins ANONYMOUS_OFF_SUITES (a row space's schema binds every writer;
 *            developer ruling 2026-11-07).
 *   v1.12.0 -- 2026-11-24 -- AIMEAT_APP_OWED_ON_PUBLISH pinned to 'warn' (the owed-items refusal).
 *   v1.11.0 -- 2026-10-16 -- The shared server runs the page host at pages.localhost (AIMEAT_PAGE_HOST).
 *   v1.10.0 -- 2026-10-16 -- The production-settings lane (run-e2e-production-lane.ts): with
 *            --production-settings every suite's node runs test mode, dev mode and anonymous mode off,
 *            the shipped default agent scopes, the admin setup route closed after the first operator
 *            and the production rate limits, except the groups a listed suite keeps (QA audit P1-01,
 *            P1-08, P7-03, P7-05, F03a-02, S1-08, F7d). AIMEAT_E2E_BOOT_MS sets a start limit.
 *   v1.9.7 -- 2026-11-01 -- e2e-iam-parties joins ANONYMOUS_OFF_SUITES (WP9d).
 *   v1.9.6 -- 2026-11-01 -- e2e-dsp joins ANONYMOUS_OFF_SUITES (plan doc-mvwxcas3dom3, D8).
 *   v1.9.5 -- 2026-11-01 -- e2e-app-parties joins ANONYMOUS_OFF_SUITES (plan doc-mvwxcas3dom3, D4).
 *   v1.9.4 -- 2026-11-01 -- e2e-exchange-datapackage joins ANONYMOUS_OFF_SUITES (plan doc-mvwxcas3dom3, D5.4).
 *   v1.9.3 -- 2026-11-01 -- e2e-party and e2e-data-share join ANONYMOUS_OFF_SUITES (outside parties; plan
 *            doc-mvwxcas3dom3, D2, D3).
 *   v1.9.2 -- 2026-10-16 -- e2e-session-forgery joins ANONYMOUS_OFF_SUITES (three green runs alone on
 *            each backend with the setting off; QA audit F20-01).
 *   v1.10.0 -- 2026-10-16 -- startServer records the node's whole output per suite
 *            (helpers/runner-node-log.ts) for a red suite's summary and CI's artifact; the waits on
 *            real conditions moved unchanged to helpers/runner-ports.ts (QA audit P1-07).
 *   v1.9.1 -- 2026-10-14 -- AIMEAT_OTK_GRACE_MS is gone with the setting (the connectivity-key
 *            routes it timed were removed).
 *   v1.9.0 -- 2026-10-10 -- Wallet signing on (AIMEAT_DOCSIGN_EUDI_ENABLED) with the test-only access
 *            certificate test/fixtures/docsign/eudi-rp-test.txt, and signature checks offline
 *            (AIMEAT_DOCSIGN_ONLINE_CHECKS false), so e2e-docsign can play the wallet.
 *   v1.8.0 -- 2026-10-09 -- AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR pinned 'true'; the suites in
 *            ADMIN_SETUP_CLOSED_SUITES get 'false', the shipped setting (secrets audit 2026-10-09, 1.4).
 *   v1.7.0 -- 2026-10-09 -- AIMEAT_TURN_SERVER and AIMEAT_TURN_SECRET pinned, so the ice-servers
 *            route's derived TURN credential is provable.
 *   v1.6.1 -- 2026-09-30 -- e2e-agent-refusals joins ANONYMOUS_OFF_SUITES (three green runs alone on
 *            each backend with the setting off).
 *   v1.6.0 -- 2026-09-26 -- ANONYMOUS_OFF_SUITES: the credential suites get a node started with
 *            AIMEAT_ANONYMOUS=false, the setting production runs. pinnedEnv and startServer take the
 *            suite name to choose the setting; every other suite keeps anonymous mode on.
 *   v1.5.0 -- 2026-09-13 -- Retain the last log lines independently of pipe chunk boundaries.
 *   v1.4.0 -- 2026-09-13 -- startServer keeps the tail of STDOUT as well as stderr, and names the
 *            port and backend. Winston writes every level to stdout, so the boot's own refusals
 *            went into the drain: the nightly sweep of 2026-09-12 reported a lane dead at 11888ms
 *            with an empty reason and none of its suites run.
 *   v1.3.0 -- 2026-09-12 -- A port that will not come free says WHO holds it. The refusal named the
 *            port and the moment and nothing else, so five red CI runs in one day were each answered
 *            with a re-run and a guess; an AIMEAT node answers /v1/build with its own id and build
 *            stamp, which separates "one of ours was left behind" from "this machine is busy" in one
 *            read. The probe is bounded at two seconds and decides nothing: the refusal stands
 *            either way.
 *  - 2026-09-08: implement the A1-A6 audit reliability and sampling corrections.
 *   v1.2.0 -- 2026-09-05 -- Two more pins: the login rate limit (e2e-auth-lib tripped it at random
 *            once the tarpit stopped spacing its logins out) and the MCP idle-sweep interval (1 s,
 *            so e2e-mcp-session-expiry proves a 6 s reap in 8 s rather than 18). And lanes:
 *            laneTarget() derives a second node's target (own port, sibling SQLite file or sibling
 *            Postgres database) and ensureDatabase() creates that database, for the runner's
 *            --workers.
 *   v1.1.0 -- 2026-09-04 -- A Postgres cleanup failure throws instead of warning. The SQLite branch
 *            already threw for the identical situation, and said why: continuing hands the next
 *            suite the previous suite's data, which arrives later as unexplained 403s. The softer
 *            answer sat on the PRODUCTION backend, where two guard suites that mutate node config
 *            (saml-login, scim-users) turn inherited state into eleven confusing assertion failures
 *            rather than one honest one.
 *   v1.0.0 -- 2026-08-14 -- Pure extraction from run-e2e-ci.ts (789 lines, cap 800) carrying the
 *            three August 2026 audit fixes to the runner itself: empty the database before the
 *            FIRST suite and not only between suites, wait for the old server to actually be gone
 *            instead of sleeping one second and hoping, and pin every variable the developer's own
 *            aimeat/.env would otherwise decide -- reporting by name any it still gets to decide.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { exportDirOf, removeExportDir } from './helpers/export-dir.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { requirePortFree, waitForExit } from './helpers/runner-ports.js';
import { recordNodeOutput } from './helpers/runner-node-log.js';
import { databaseStateOf } from './helpers/node-start-state.js';
import { seedsSettled } from './helpers/wait-for-server.js';
import { slowStartNotice, startLimitMs } from './helpers/start-limit.js';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { emptyDatabase } from '../scripts/lib/e2e-databases.js';
import { keptGroups, keptTestValues, productionLaneOn, productionOverlay } from './run-e2e-production-lane.js';

const authLogs = new WeakMap<RunnerTarget, string>();
/** A5: a suite owns its log, including when a parent environment names a shared log. */
export function suiteAuthLog(target: RunnerTarget): string {
    let path = authLogs.get(target);
    if (!path) {
        path = resolve(tmpdir(), `aimeat-e2e-auth-${process.pid}-${randomUUID()}.log`);
        authLogs.set(target, path);
    }
    return path;
}

/** Everything the runner and the suites have to agree on about the node under test. */
export interface RunnerTarget {
    /** Port the shared test node listens on. */
    port: string;
    /** Base URL suites talk to, no trailing slash. */
    baseUrl: string;
    /** Storage provider: 'memory' | 'sqlite' | 'postgres-kysely'. */
    dbType: string;
    /** Absolute path of the SQLite file, meaningful only when dbType is 'sqlite'. */
    dbPath: string;
    /** Postgres connection string, '' when there is none. */
    dbUrl: string;
    /** True when testing a server somebody else started; the runner then owns no lifecycle. */
    external: boolean;
}

export function resolveTarget(): RunnerTarget {
    const port = process.env.AIMEAT_PORT ?? '40251';
    // External mode (test an already-running server instead of auto-starting one) must be
    // opted into explicitly with AIMEAT_E2E_EXTERNAL=1. A bare AIMEAT_BASE_URL is commonly
    // exported to point the CLI/agents at a remote node (e.g. https://aimeat.io) — it must
    // NOT silently hijack a local DB-backed test run into testing that remote server.
    const external = process.env.AIMEAT_E2E_EXTERNAL === '1' && !!process.env.AIMEAT_BASE_URL;
    const baseUrl = (external ? (process.env.AIMEAT_BASE_URL as string) : `http://localhost:${port}`).replace(/\/+$/, '');
    if (!external && process.env.AIMEAT_BASE_URL) {
        console.warn(`⚠ Ignoring AIMEAT_BASE_URL=${process.env.AIMEAT_BASE_URL} — auto-starting a local server on :${port}. Set AIMEAT_E2E_EXTERNAL=1 to test that external server instead.`);
    }
    return {
        port,
        baseUrl,
        external,
        dbType: process.env.AIMEAT_DB ?? 'memory',
        dbPath: resolve(process.cwd(), process.env.AIMEAT_DB_PATH ?? 'test/.test-e2e.db'),
        dbUrl: process.env.DATABASE_URL ?? process.env.AIMEAT_DB_URL ?? '',
    };
}

// ── The pinned environment ──
/**
 * Every variable that changes what the test node DOES, decided here rather than by whatever file
 * happens to sit on the machine.
 *
 * The hole this closes: src/index.ts loads ./aimeat/.env for any key its environment lacks, so a
 * developer's own file reached the test server while the test process, which derives what it
 * expects from its own environment, saw nothing. AIMEAT_GOOGLE_OAUTH_ENABLED=true is the plainest
 * case — e2e-oauth-login expects the door to answer 503 and got a 302 redirect — and the same hole
 * has already sent an e2e mail through real SMTP credentials and published a real Code of Practice
 * signature from a test node.
 *
 * The shape is `process.env.X ?? <value>`: a variable the RUN sets (the shell, or .env.test.*) wins,
 * because that is the deliberate choice; anything else gets a fixed value that is the same on every
 * machine and in CI. Both the server AND each suite process are given this map, so a suite's own
 * guards read the configuration the server is actually running (e2e-x402-testnet skips on exactly
 * that pair, and could not see it before).
 *
 * Limits are pinned GENEROUS on purpose. This is the instrument, not the measurement: a suite that
 * writes a thousand keys is not a claim about what an app may do, and tightening a limit here would
 * change what suites measure rather than make them deterministic.
 */
/**
 * A second, third… node for a parallel lane of the same run: the same backend and pins, its own port
 * and its own database, so what one lane writes no other lane can read. SQLite gets a sibling file;
 * Postgres gets a sibling DATABASE (`<name>_w<lane>`, see ensureDatabase), because the cleanup is a
 * TRUNCATE of every table in `public` and two nodes on one database would empty each other.
 */
export function laneTarget(base: RunnerTarget, lane: number, port: string): RunnerTarget {
    const dbUrl = base.dbUrl ? withDatabaseSuffix(base.dbUrl, `_w${lane}`) : '';
    return {
        ...base,
        port,
        baseUrl: `http://localhost:${port}`,
        dbPath: base.dbPath.replace(/(\.db)?$/, `.w${lane}$1`),
        dbUrl,
    };
}

/** What names a target's database: the PostgreSQL URL, else the SQLite file. */
const databaseOf = (target: RunnerTarget): string => (target.dbType === 'postgres-kysely' && target.dbUrl) || target.dbPath;

function withDatabaseSuffix(dbUrl: string, suffix: string): string {
    const u = new URL(dbUrl);
    const name = u.pathname.replace(/^\//, '');
    u.pathname = `/${name}${suffix}`;
    return u.toString();
}

/**
 * Make sure a lane's Postgres database exists, creating it beside the base one when it does not.
 * The node runs its migrations on boot, so an empty database is all a lane needs. Needs CREATEDB on
 * the role; the CI service user is the superuser, and a local role without it gets the error with
 * the fix in it rather than a lane that fails one suite later for want of a table.
 */
export async function ensureDatabase(base: RunnerTarget, lane: RunnerTarget): Promise<void> {
    if (lane.dbType !== 'postgres-kysely' || !lane.dbUrl || lane.dbUrl === base.dbUrl) return;
    const pg = (await import('pg')).default;
    const name = new URL(lane.dbUrl).pathname.replace(/^\//, '');
    const client = new pg.Client(base.dbUrl);
    await client.connect();
    try {
        const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
        if (exists.rowCount === 0) {
            // A database name cannot be a bind parameter; it comes from our own suffix rule above.
            await client.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
        }
    } catch (error) {
        throw new Error(`Could not create the lane database ${name}: ${(error as Error).message}. Grant CREATEDB to the role in DATABASE_URL, create it by hand, or run with --workers=1.`, { cause: error });
    } finally {
        await client.end();
    }
}

/**
 * The suites whose node starts with AIMEAT_ANONYMOUS=false, the setting production runs. Every other
 * suite gets anonymous mode on (the runner's default below).
 *
 * With anonymous mode on, a request whose credential is refused falls back to the anonymous
 * identity, so a suite that asserts a refusal can stay green while the credential check itself
 * accepts what it should refuse. These suites prove the credential checks, so they run against the
 * production setting. A suite joins the list the way a suite joins the guard tier: alone, on a
 * freshly deleted database, three consecutive identical green runs on both backends with the
 * setting off.
 */
export const ANONYMOUS_OFF_SUITES: readonly string[] = [
    'e2e-security',
    'e2e-account-doors',
    'e2e-account-delete',
    'e2e-owner-deactivation',
    'e2e-app-grants',
    'e2e-mcp',
    'e2e-agent-v2',
    'e2e-agent-refusals',
    // A planted secret searched for in every route as nobody: with anonymous mode on, "nobody" would
    // be the anonymous identity and the sweep would prove less (secrets audit 2026-10-09).
    'e2e-secret-canary-sweep',
    // Forged session tokens: with anonymous mode on, a refused token on a route that also serves
    // anonymous callers reads as the anonymous identity, so the refusal would be unprovable there
    // (QA audit F20-01).
    'e2e-session-forgery',
    // An outside party's credential refused on a route that serves the anonymous reader would read as
    // the anonymous identity with the setting on, so "a party token is no session" is provable only
    // with it off (plan doc-mvwxcas3dom3, lead decision L2). Not yet measured three times green alone.
    'e2e-party',
    'e2e-data-share',
    // A party credential refused on the buy endpoint, as above (plan D5.4). Not yet measured three times.
    'e2e-exchange-datapackage',
    // Runs its own node with anonymous mode off; listed so the runner's node matches (plan D4).
    'e2e-app-parties',
    // The same: a refused party credential and a signed-out call on its own node (security review portion 30).
    'e2e-party-access-ends',
    // The same, for a person registered to an app as an AIMEAT.iam member (WP9d).
    'e2e-iam-parties',
    // A DSP credential refused on a path the anonymous reader would otherwise reach, and the transfer
    // token on a session route, are provable only with the setting off (plan D8). Not yet measured three times.
    'e2e-dsp',
    // A row space's schema refused to a non-member and a plain member who try to change it: with the
    // setting on, a refused credential would read as the anonymous identity (developer ruling 2026-11-07).
    'e2e-rows-schema',
    // A receiver key, a PAT and an agent JWT refused on the receive address, and a receiver key refused
    // on every other route: with the setting on, a refused credential would read as the anonymous identity.
    'e2e-receivers',
    // A private or members CSM answers 404 to a caller with no sign-in: with the setting on, that caller
    // would be the anonymous identity, and the members refusal could not be proved (developer ruling 2026-11-07).
    'e2e-csm',
    // An operator service's agent token refused after the operator switched the service off, and the
    // branch refused to every caller without the word: with the setting on, a refused credential would
    // read as the anonymous identity. Not yet measured three times.
    'e2e-operator-service-agents',
    // The same, for phase 2: a refused credential (the credential on the operator's switch, a token
    // after the operator switched a service off for an account) must not read as the anonymous identity.
    // Not yet measured three times.
    'e2e-operator-service-phase2',
    // The feed of a request with no sign-in is refused: with the setting on, it would be the anonymous
    // identity's. Not yet measured three times.
    'e2e-operator-service-reads',
    // A connection with no credential joins a room opened to visitors and is refused everywhere else:
    // with the setting on, every such connection would join as the anonymous identity and no refusal
    // could be proved. Three green runs alone on each backend with the setting off, 2026-12-04.
    'e2e-realtime-visitor-rooms',
    // The peers of a room are kept from a visitor: with the setting on, a visitor is the anonymous
    // identity, which the room's socket lets in and which therefore reads them.
    'e2e-realtime-room-rules',
    // A participant without an account joins a room opened to visitors only: with the setting on, it
    // would join any room as the anonymous identity. Not yet measured three times.
    'e2e-realtime-participants',
    // A signed-out read of an app space reads public parts only, and a write is refused 401: with the
    // setting on, the anonymous identity would stand in and no refusal could be proved (2026-12-08).
    'e2e-app-space',
    // A signed-out append to a row space is refused 401, and a signed-out read reads a public one only.
    'e2e-app-space-rows',
    // A signed-out read of a hidden app's space, and of a list whose cursor must name no builders' key.
    'e2e-app-space-closed',
];

/**
 * The suites whose node runs with the database trace (scripts/perf/trace-preload.mjs): one JSON line
 * per request with the number of statements it ran, in queryTraceFile(port). The query budget suite
 * reads it to prove a request's statements do not grow with the number of an owner's agents.
 */
export const QUERY_TRACE_SUITES: readonly string[] = ['e2e-query-budget'];

/** Where a traced node on `port` writes its request lines; the suite derives the same path. */
export const queryTraceFile = (port: string | number): string => resolve(tmpdir(), `aimeat-query-trace-${port}.jsonl`);

/** AIMEAT_ANONYMOUS for the node a suite runs against: 'false' for a listed suite, else the default. */
export function anonymousModeFor(suite?: string): string {
    // The production-settings lane runs every suite with it off, except a suite listed as keeping it.
    if (productionLaneOn() && !keptGroups(suite).includes('anonymous')) return 'false';
    if (suite && ANONYMOUS_OFF_SUITES.includes(suite)) return 'false';
    return process.env.AIMEAT_ANONYMOUS ?? 'true';
}

/**
 * The suites whose node starts with AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR=false, the setting
 * a shipped node runs: /v1/admin/setup/register answers 410 SETUP_CLOSED once an operator exists.
 * Every other suite gets it on (the runner's default below), because 39 suites register several
 * operators per run with the admin password.
 */
export const ADMIN_SETUP_CLOSED_SUITES: readonly string[] = [
    'e2e-secret-canaries',
    'e2e-admin-setup-closed',
];

/** AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR for a suite's node: 'false' for a listed suite, else the default. */
export function adminSetupOpenFor(suite?: string): string {
    if (productionLaneOn() && !keptGroups(suite).includes('adminSetup')) return 'false';
    if (suite && ADMIN_SETUP_CLOSED_SUITES.includes(suite)) return 'false';
    return process.env.AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR ?? 'true';
}

/**
 * Everything the runner decides for the node under test. `suite` is the suite's file name without
 * `.ts`; it selects the anonymous-mode setting and the admin setup setting, and nothing else
 * depends on it.
 */
export function pinnedEnv(target: RunnerTarget, suite?: string): Record<string, string> {
    return {
        AIMEAT_PORT: target.port,
        // Force the test server's public base URL to the local address. Otherwise a
        // stray AIMEAT_BASE_URL in the shell (e.g. https://aimeat.io) leaks in via
        // ...process.env and the server builds presigned upload/download URLs pointing
        // at that remote node — the local server signs the token but the PUT/GET hits
        // the remote, which verifies with a different key → 401 "signature verification
        // failed". --env-file cannot override an already-set shell var, so do it here.
        AIMEAT_BASE_URL: target.baseUrl,

        // ── Which node this is, and where its data lives ──
        // Nine suites derive a GAII from AIMEAT_NODE_ID and fall back to this exact string, so the
        // server has to answer to the same one whether or not a file on the machine names it.
        AIMEAT_NODE_ID: process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev',
        AIMEAT_NODE_TYPE: process.env.AIMEAT_NODE_TYPE ?? 'full',
        // The --db flag already decides this; pinning it removes the question of which one wins.
        AIMEAT_STORAGE: target.dbType,
        // Thirteen suites boot a node of their OWN with loadConfig({}), and config.ts defaults
        // sqlitePath to './data/aimeat.db' — the developer's working node. Nothing pinned this, so
        // those nodes wrote their accounts, extensions and morsels into it and left them: 242 owners
        // measured in that file on 2026-08-15, 241 of them from past runs of e2e-money-audit. It also
        // produced a failure that looks exactly like flakiness, because the first run against that
        // file takes the operator role permanently (routes/ghii/register-login.ts promotes only while
        // no operator exists) and every run after it is refused every operator-only assertion.
        // Pinned here so a suite has to opt OUT of the test database rather than opt in.
        AIMEAT_SQLITE_PATH: target.dbType === 'sqlite' ? target.dbPath : '',
        // The runner empties the database the RUNNER resolved. Pinning the same string on the
        // server is what guarantees the two are the same database: a developer's .env carrying a
        // DATABASE_URL would otherwise point the server at a database nothing here ever cleans.
        DATABASE_URL: target.dbUrl,
        // One folder per database: every lane has the same node id, and a node removes the export
        // folders of its id that its own database does not know (helpers/export-dir.ts).
        AIMEAT_EXPORT_DIR: exportDirOf(databaseOf(target)),

        // ── Rate limits, high so a suite measures the feature and not the limiter ──
        AIMEAT_RL_GLOBAL: process.env.AIMEAT_RL_GLOBAL ?? '10000',
        AIMEAT_RL_AUTH: process.env.AIMEAT_RL_AUTH ?? '1000',
        AIMEAT_RL_WORK: process.env.AIMEAT_RL_WORK ?? '1000',
        AIMEAT_RL_MEMORY: process.env.AIMEAT_RL_MEMORY ?? '1000',
        AIMEAT_RL_BOARDS: process.env.AIMEAT_RL_BOARDS ?? '1000',
        // Registration is limited to 5 per 60s by default, which several suites already sit right
        // against — hence their 429-retry loops. Pin it like the other limiters so a suite adding
        // one more account does not cascade into unrelated failures. No suite asserts this 429.
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: process.env.AIMEAT_REGISTRATION_RATE_LIMIT_MAX ?? '1000',
        // Login is limited to 15 per 60 s by default. The tarpit used to space logins out so far that
        // no suite ever reached that ceiling; with AIMEAT_LOGIN_TARPIT_STEP_MS=100 (b5367044a)
        // e2e-auth-lib signs in 33 times in 18 s and failed 2 of 33 on the limiter, at random.
        // e2e-auth-tarpit asserts the limiter's own behaviour on a node it boots itself (line 73).
        AIMEAT_LOGIN_RATE_LIMIT_MAX: process.env.AIMEAT_LOGIN_RATE_LIMIT_MAX ?? '1000',
        // Sign-in links to one address are limited to 10 an hour by default; e2e-magic-link-return asks
        // about 20 for two addresses to prove where a link lands. The suites get these pins as well, so
        // a suite that boots its own node passes it on. Its own test proves the limit itself
        // (test/unit/sign-in-link-recipient-limit.test.ts).
        AIMEAT_RL_SIGN_IN_LINK_RECIPIENT: process.env.AIMEAT_RL_SIGN_IN_LINK_RECIPIENT ?? '1000',
        // The MCP idle sweep runs every 10 s in production. e2e-mcp-session-expiry proves a 6 s
        // idle reap and had to sleep 18 s for it, twice; at 1 s the same proof takes 8.
        AIMEAT_MCP_SESSION_SWEEP_MS: process.env.AIMEAT_MCP_SESSION_SWEEP_MS ?? '1000',
        AIMEAT_DEFAULT_AGENT_SCOPES: process.env.AIMEAT_DEFAULT_AGENT_SCOPES ?? '*',
        // Outbound door daily limit kept small so e2e-outbound can actually reach the 429
        // without sending two hundred messages (default in prod code is 200).
        AIMEAT_OUTBOUND_DAILY_LIMIT: process.env.AIMEAT_OUTBOUND_DAILY_LIMIT ?? '8',
        // An update of an app that owes its design spec, data map, skill, agent face or roadmap line
        // is refused in production. Most suites publish a bare app twice to test something else, so
        // the sweep runs with 'warn'; e2e-app-ai-path sets 'refuse' through the admin config and
        // proves the refusal. Pinned here, not in .env.test.*, because those files are written once
        // per worktree and a new line in the examples never reaches the existing ones.
        AIMEAT_APP_OWED_ON_PUBLISH: process.env.AIMEAT_APP_OWED_ON_PUBLISH ?? 'warn',
        // No suite reaches AIMEAT's own package repository, the production default. e2e-package-catalogue
        // names the test node itself as its repository through the admin config, with its own key.
        AIMEAT_PACKAGE_REPOSITORY_URL: process.env.AIMEAT_PACKAGE_REPOSITORY_URL ?? '',
        // Nor aimeat.io, which the version check asks and tells which AIMEAT runs: port 9 answers nothing.
        // e2e-node-update starts nodes of its own that ask each other.
        AIMEAT_UPDATE_CHECK_NODE: process.env.AIMEAT_UPDATE_CHECK_NODE ?? 'http://127.0.0.1:9',
        // The same for the open data catalogues a material search asks, on by default in production. A catalogue
        // that answered one search and not the next turned e2e-stranger-lists red. Their reading is unit tested.
        AIMEAT_REUSE_CATALOGUES: process.env.AIMEAT_REUSE_CATALOGUES ?? '',

        // ── Features that are opt-in in production and have to be ON to be provable ──
        // Capability publishing is 'disabled' by default in prod, so every capability assertion in
        // the suites either exercised the disabled policy or returned early having proven nothing.
        // 'self_only' lets an owner publish their own, which is what the suites are actually about;
        // e2e-mcp-cross-owner still asserts the disabled branch when a node has it off.
        AIMEAT_CAPABILITY_PUBLISHING: process.env.AIMEAT_CAPABILITY_PUBLISHING ?? 'self_only',
        // Connector forward tunnel is opt-in (off by default in prod); enable it
        // for every e2e run so the tunnel suites work in CI too (the .env.test.*
        // files are gitignored, so they can't carry this for CI).
        AIMEAT_CONNECT_TUNNEL_ENABLED: process.env.AIMEAT_CONNECT_TUNNEL_ENABLED ?? 'true',
        // Passkeys and two-step sign-in are on by default; pinned so a developer's .env or a changed
        // default cannot turn e2e-passkeys (guard tier) into 25 early returns that pass (QA audit
        // 2026-10-16, F7b-02). The suite asserts both are on.
        AIMEAT_PASSKEY_ENABLED: process.env.AIMEAT_PASSKEY_ENABLED ?? 'true',
        AIMEAT_TOTP_ENABLED: process.env.AIMEAT_TOTP_ENABLED ?? 'true',
        // The app store is on by default; pinned for the same reason: e2e-app-store-license and the
        // paid cases of e2e-app-fork and e2e-app-protect ask what a licence opens.
        AIMEAT_MARKETPLACE_ENABLED: process.env.AIMEAT_MARKETPLACE_ENABLED ?? 'true',
        // Visitor geography is off in production until a proxy sets the place headers. On for every
        // e2e run so e2e-app-visitors can stand in for that proxy; a suite that sends no X-Geo-*
        // header is unaffected, because a stream keeps no place until its owner picks a precision.
        AIMEAT_GEO_HEADERS: process.env.AIMEAT_GEO_HEADERS ?? 'true',
        // Outbound connections (TARGET-057) are opt-in and off by default in prod; on for every
        // e2e run, same reason as the tunnel flag above. The fake provider's port is FIXED because
        // the server reads this at boot, before the test process has started the provider — they
        // can only meet on a port agreed in advance.
        AIMEAT_CONNECTIONS_ENABLED: process.env.AIMEAT_CONNECTIONS_ENABLED ?? 'true',
        AIMEAT_CONNECT_FAKE_BASE_URL: process.env.AIMEAT_CONNECT_FAKE_BASE_URL ?? 'http://127.0.0.1:28388',
        // The fake provider lives on loopback, which safeFetch refuses by default and must.
        AIMEAT_ALLOW_PRIVATE_EGRESS: process.env.AIMEAT_ALLOW_PRIVATE_EGRESS ?? 'true',
        // A TURN server and its shared secret, so e2e-realtime-rooms can prove that
        // /v1/realtime/ice-servers hands out an expiring credential derived from the secret and
        // never the secret itself. Nothing listens on the port: no suite opens a TURN connection.
        AIMEAT_TURN_SERVER: process.env.AIMEAT_TURN_SERVER ?? 'turn:127.0.0.1:3478',
        AIMEAT_TURN_SECRET: process.env.AIMEAT_TURN_SECRET ?? 'e2e-turn-secret-canary',
        // Wallet signing with a test-only access certificate naming localhost, so e2e-docsign can
        // play the wallet; signature checks never leave the machine (no EU list, no OCSP).
        AIMEAT_DOCSIGN_EUDI_ENABLED: 'true',
        AIMEAT_DOCSIGN_EUDI_RP_CREDENTIAL: resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'docsign', 'eudi-rp-test.txt'),
        AIMEAT_DOCSIGN_ONLINE_CHECKS: 'false',
        // The wallet signer's test CA, trusted as an operator anchor: a wallet signature must reach a
        // trusted root to be sealed (feature-list audit 38). Only this CA, so the other docsign
        // fixtures (signed.pdf and its copies) stay untrusted as their tests expect.
        AIMEAT_DOCSIGN_TRUST_ANCHORS: resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'docsign', 'wallet-ca-anchor.txt'),
        // Off for the credential suites (ANONYMOUS_OFF_SUITES above), on for the rest.
        AIMEAT_ANONYMOUS: anonymousModeFor(suite),
        AIMEAT_FEDERATION_AUTH_POLICY: process.env.AIMEAT_FEDERATION_AUTH_POLICY ?? 'all_peers',
        // Finvoice delivery uses the in-process mock operator in every e2e run so the
        // submit/refresh loop is provable without an operator account.
        AIMEAT_FINVOICE_OPERATOR: process.env.AIMEAT_FINVOICE_OPERATOR ?? 'mock',
        // The company origin is opt-in and off by default in prod; on for every e2e run so
        // the co-family serving half is provable. The host is fixed because the server reads
        // it at boot — the suite and the server can only meet on a name agreed in advance.
        AIMEAT_CO_HOST: process.env.AIMEAT_CO_HOST ?? 'co.localhost',
        AIMEAT_CO_ORIGIN_ENABLED: process.env.AIMEAT_CO_ORIGIN_ENABLED ?? 'true',
        // Short refresh-token rotation grace so e2e-session-refresh can exercise
        // reuse-detection (prev-token-after-grace) without a 60s wait.
        AIMEAT_REFRESH_GRACE_MS: process.env.AIMEAT_REFRESH_GRACE_MS ?? '1500',
        AIMEAT_ADMIN_PASSWORD: process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!',
        // A shipped node closes /v1/admin/setup/register once it has an operator. 39 suites
        // register several operators per run with the admin password, so the runner keeps the
        // route open; ADMIN_SETUP_CLOSED_SUITES (above) get the shipped setting.
        AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR: adminSetupOpenFor(suite),
        // A fixed 32-byte (hex) encryption key so features that encrypt at rest work in
        // e2e (extension secrets, TOTP, and the app copy-protection watermark + decode).
        AIMEAT_ENCRYPTION_KEY: process.env.AIMEAT_ENCRYPTION_KEY ?? '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',

        // ── Origins pinned OFF on the shared server ──
        // Pin the H-2 app origin OFF here even when the dev .env enables it (a stray apps.<host>
        // would 301 apex app URLs and reject localhost grant redirect_uris). e2e-app-origin,
        // e2e-mcp-orientation and e2e-sse self-spawn their own flag-ON server, so they are
        // unaffected: each sets the flag in the env it spawns with.
        AIMEAT_APP_ORIGIN_ENABLED: 'false',
        AIMEAT_APP_HOST: '',
        // Same pinning for the portfolio origin — e2e-portfolio-origin self-spawns its own.
        AIMEAT_PORTFOLIO_ORIGIN_ENABLED: 'false',
        AIMEAT_PORTFOLIO_HOST: '',
        // The page host is ON at pages.localhost: e2e-html-pages addresses it with a Host header, and
        // a node without one shows an HTML page as its text, which no suite here relies on.
        AIMEAT_PAGE_HOST: 'pages.localhost',

        // ── Doors into the account, pinned SHUT ──
        // A sign-in provider configured on the developer's machine changes what the door answers:
        // e2e-oauth-login expects 503 from a node with no Google client and gets a 302 redirect
        // instead. Off, with empty credentials, so the suites test the shipped node.
        AIMEAT_GOOGLE_OAUTH_ENABLED: process.env.AIMEAT_GOOGLE_OAUTH_ENABLED ?? 'false',
        AIMEAT_GOOGLE_OAUTH_CLIENT_ID: process.env.AIMEAT_GOOGLE_OAUTH_CLIENT_ID ?? '',
        AIMEAT_GOOGLE_OAUTH_CLIENT_SECRET: process.env.AIMEAT_GOOGLE_OAUTH_CLIENT_SECRET ?? '',
        AIMEAT_GOOGLE_OAUTH_REDIRECT_URI: process.env.AIMEAT_GOOGLE_OAUTH_REDIRECT_URI ?? '',
        AIMEAT_CASDOOR_OAUTH_ENABLED: process.env.AIMEAT_CASDOOR_OAUTH_ENABLED ?? 'false',
        AIMEAT_CASDOOR_OAUTH_ENDPOINT: process.env.AIMEAT_CASDOOR_OAUTH_ENDPOINT ?? '',
        AIMEAT_CASDOOR_OAUTH_CLIENT_ID: process.env.AIMEAT_CASDOOR_OAUTH_CLIENT_ID ?? '',
        AIMEAT_CASDOOR_OAUTH_CLIENT_SECRET: process.env.AIMEAT_CASDOOR_OAUTH_CLIENT_SECRET ?? '',
        AIMEAT_CASDOOR_OAUTH_REDIRECT_URI: process.env.AIMEAT_CASDOOR_OAUTH_REDIRECT_URI ?? '',
        // Entra was the one provider NOT pinned here, so a developer's .env leaked a live client
        // into the test server. Same rule, same shape.
        AIMEAT_ENTRA_OAUTH_ENABLED: process.env.AIMEAT_ENTRA_OAUTH_ENABLED ?? 'false',
        AIMEAT_ENTRA_OAUTH_TENANT: process.env.AIMEAT_ENTRA_OAUTH_TENANT ?? 'common',
        AIMEAT_ENTRA_ALLOWED_TENANTS: process.env.AIMEAT_ENTRA_ALLOWED_TENANTS ?? '',
        AIMEAT_ENTRA_OAUTH_CLIENT_ID: process.env.AIMEAT_ENTRA_OAUTH_CLIENT_ID ?? '',
        AIMEAT_ENTRA_OAUTH_CLIENT_SECRET: process.env.AIMEAT_ENTRA_OAUTH_CLIENT_SECRET ?? '',
        AIMEAT_ENTRA_OAUTH_REDIRECT_URI: process.env.AIMEAT_ENTRA_OAUTH_REDIRECT_URI ?? '',
        // Enterprise SSO (BR-04): OFF at boot; a suite that needs it flips sso.enabled at runtime
        // through PUT /v1/admin/config, the same way e2e-registration-mode flips its mode.
        AIMEAT_SSO_ENABLED: process.env.AIMEAT_SSO_ENABLED ?? 'false',
        AIMEAT_SSO_CONNECTIONS_LOCKED: process.env.AIMEAT_SSO_CONNECTIONS_LOCKED ?? 'false',

        // ── Credentials that reach a third party, pinned EMPTY ──
        // The server falls back to ./aimeat/.env for any key NOT already present in its env
        // (src/index.ts) — on a dev machine that file holds REAL credentials, and an e2e send once
        // reached the real SMTP server through exactly this hole. An empty string counts as
        // present, so pinning '' keeps the test server's email service disabled and keeps every
        // other account below unreachable.
        AIMEAT_SMTP_HOST: process.env.AIMEAT_SMTP_HOST ?? '',
        AIMEAT_SMTP_PORT: process.env.AIMEAT_SMTP_PORT ?? '587',
        AIMEAT_SMTP_USER: process.env.AIMEAT_SMTP_USER ?? '',
        AIMEAT_SMTP_PASS: process.env.AIMEAT_SMTP_PASS ?? '',
        AIMEAT_SMTP_FROM: process.env.AIMEAT_SMTP_FROM ?? 'AIMEAT <noreply@localhost>',
        AIMEAT_STRIPE_SECRET_KEY: process.env.AIMEAT_STRIPE_SECRET_KEY ?? '',
        AIMEAT_STRIPE_PUBLISHABLE_KEY: process.env.AIMEAT_STRIPE_PUBLISHABLE_KEY ?? '',
        AIMEAT_CONNECT_GOOGLE_CLIENT_ID: process.env.AIMEAT_CONNECT_GOOGLE_CLIENT_ID ?? '',
        AIMEAT_CONNECT_GOOGLE_CLIENT_SECRET: process.env.AIMEAT_CONNECT_GOOGLE_CLIENT_SECRET ?? '',
        AIMEAT_CONNECT_GOOGLE_SERVICES: process.env.AIMEAT_CONNECT_GOOGLE_SERVICES ?? '',
        AIMEAT_CONNECT_LINKEDIN_CLIENT_ID: process.env.AIMEAT_CONNECT_LINKEDIN_CLIENT_ID ?? '',
        AIMEAT_CONNECT_LINKEDIN_CLIENT_SECRET: process.env.AIMEAT_CONNECT_LINKEDIN_CLIENT_SECRET ?? '',
        AIMEAT_CONNECT_X_CLIENT_ID: process.env.AIMEAT_CONNECT_X_CLIENT_ID ?? '',
        AIMEAT_CONNECT_X_CLIENT_SECRET: process.env.AIMEAT_CONNECT_X_CLIENT_SECRET ?? '',
        // Web push signs with the operator's own VAPID pair. Empty keys leave push registered but
        // unable to send, which is what every notification suite already assumes.
        AIMEAT_PUSH_ENABLED: process.env.AIMEAT_PUSH_ENABLED ?? 'true',
        AIMEAT_VAPID_PUBLIC_KEY: process.env.AIMEAT_VAPID_PUBLIC_KEY ?? '',
        AIMEAT_VAPID_PRIVATE_KEY: process.env.AIMEAT_VAPID_PRIVATE_KEY ?? '',
        AIMEAT_VAPID_SUBJECT: process.env.AIMEAT_VAPID_SUBJECT ?? 'mailto:admin@aimeat.example.com',

        // ── Public claims the node makes about its operator ──
        // /v1/ai-transparency and /v1/legal report these verbatim. Unpinned, a test node published
        // the developer's own legal name, home address and email, and e2e-transparency-page's
        // "the mirror does not restate the operator" check silently changed target with the
        // machine. A fixed fictional operator keeps that check running and keeps it the same
        // everywhere. AIMEAT_AI_COP_* stays EMPTY: it is a signature on the EU Code of Practice,
        // a claim no test node may make, and inheriting a real one made e2e-ai-provenance fail on
        // the backend whose .env.test.* file lacked the pair.
        AIMEAT_OPERATOR_NAME: process.env.AIMEAT_OPERATOR_NAME ?? 'AIMEAT E2E Operator',
        AIMEAT_OPERATOR_TYPE: process.env.AIMEAT_OPERATOR_TYPE ?? 'natural_person',
        AIMEAT_OPERATOR_BUSINESS_ID: process.env.AIMEAT_OPERATOR_BUSINESS_ID ?? '',
        AIMEAT_OPERATOR_ADDRESS: process.env.AIMEAT_OPERATOR_ADDRESS ?? 'Testikatu 1, Localhost',
        AIMEAT_OPERATOR_COUNTRY: process.env.AIMEAT_OPERATOR_COUNTRY ?? 'Finland',
        AIMEAT_OPERATOR_EMAIL: process.env.AIMEAT_OPERATOR_EMAIL ?? 'operator@localhost',
        AIMEAT_OPERATOR_SECURITY_EMAIL: process.env.AIMEAT_OPERATOR_SECURITY_EMAIL ?? 'security@localhost',
        AIMEAT_OPERATOR_HOSTING_NAME: process.env.AIMEAT_OPERATOR_HOSTING_NAME ?? 'E2E Hosting',
        AIMEAT_OPERATOR_HOSTING_URL: process.env.AIMEAT_OPERATOR_HOSTING_URL ?? 'http://localhost',
        AIMEAT_OPERATOR_HOSTING_LOCATION: process.env.AIMEAT_OPERATOR_HOSTING_LOCATION ?? 'Finland',
        AIMEAT_OPERATOR_SUPERVISORY_NAME: process.env.AIMEAT_OPERATOR_SUPERVISORY_NAME ?? 'E2E Data Protection Authority',
        AIMEAT_OPERATOR_SUPERVISORY_URL: process.env.AIMEAT_OPERATOR_SUPERVISORY_URL ?? 'http://dpa.localhost',
        AIMEAT_OPERATOR_EFFECTIVE_DATE: process.env.AIMEAT_OPERATOR_EFFECTIVE_DATE ?? '2026-01-01',
        AIMEAT_OPERATOR_POLICY_VERSION: process.env.AIMEAT_OPERATOR_POLICY_VERSION ?? '1.0',
        AIMEAT_AI_COP_SECTIONS: process.env.AIMEAT_AI_COP_SECTIONS ?? '',
        AIMEAT_AI_COP_SIGNED_ON: process.env.AIMEAT_AI_COP_SIGNED_ON ?? '',

        // ── Prometheus metrics ──
        // Pinned ON so the per-request metrics middleware runs under every suite and
        // e2e-metrics can assert aimeat_http_requests_total actually grows. Restored
        // 2026-08-17 after a merge dropped the pin the day it shipped.
        AIMEAT_METRICS_ENABLED: process.env.AIMEAT_METRICS_ENABLED ?? 'true',

        // ── Refusal log ──
        // Pinned to a test-local path so e2e-auth-refusals reads a log the suite itself
        // produced, and a developer's aimeat/data/ never collects test refusals.
        AIMEAT_AUTH_LOG_PATH: suiteAuthLog(target),

        // ── The money rails ──
        // x402 settlement: pin the rail ON and settle against the OFF-CHAIN double. e2e-x402 needs
        // the handler registered, and its X-PAYMENT proofs carry a FIXED placeholder signature
        // (`0x` + 'ab' × 65) from an address nobody holds a key for — a real facilitator rejects
        // that with `invalid_exact_evm_signature`, by design. Without these pins the outcome
        // depended on the developer's own .env: a machine whose .env sets AIMEAT_X402_ENABLED=true
        // ran the suite against the LIVE x402.org facilitator and failed the settling tests, while
        // a machine without it failed the earlier ones for want of a registered handler. Neither is
        // a regression, and both read like one. e2e-x402-testnet reads the same pair to decide
        // whether to skip, which is why every suite process is handed this map too — it could not
        // see AIMEAT_X402_TEST_FACILITATOR before, so it ran its real-network acceptance cases
        // against the double. Set either var explicitly to opt into the real-network run.
        AIMEAT_X402_ENABLED: process.env.AIMEAT_X402_ENABLED ?? 'true',
        AIMEAT_X402_TEST_FACILITATOR: process.env.AIMEAT_X402_TEST_FACILITATOR ?? 'true',
        AIMEAT_X402_NETWORK: process.env.AIMEAT_X402_NETWORK ?? 'base-sepolia',
        AIMEAT_X402_FACILITATOR_URL: process.env.AIMEAT_X402_FACILITATOR_URL ?? 'https://x402.org/facilitator',
        AIMEAT_X402_RPC_URL: process.env.AIMEAT_X402_RPC_URL ?? '',
        AIMEAT_COMMERCE_FEE_PERCENT: process.env.AIMEAT_COMMERCE_FEE_PERCENT ?? '2',
        // Test-only EUR/USD double so the money rail is provable without a PSP or a chain.
        AIMEAT_TEST_MONEY_HANDLER: process.env.AIMEAT_TEST_MONEY_HANDLER ?? 'true',
        AIMEAT_WELCOME_BONUS: process.env.AIMEAT_WELCOME_BONUS ?? '100',

        // ── Ceilings, generous, because a suite is not an app ──
        // The shipped ceilings are 1024 kB per value, 1000 keys per principal, 10 MB of memory and
        // 20 installed extensions. A developer's .env moves all of them, in both directions: it
        // tightens the value ceiling to 100 kB, which fails any suite writing a bigger record, and
        // loosens the key ceiling to 10000, which lets a suite pass that would not on a shipped
        // node. Pinned high here so a run measures the feature, and so the same run measures the
        // same thing on a machine that has no .env at all.
        AIMEAT_MEMORY_MAX_VALUE_SIZE_KB: process.env.AIMEAT_MEMORY_MAX_VALUE_SIZE_KB ?? '1024',
        AIMEAT_MEMORY_MAX_KEYS: process.env.AIMEAT_MEMORY_MAX_KEYS ?? '10000',
        AIMEAT_MEMORY_QUOTA_MB: process.env.AIMEAT_MEMORY_QUOTA_MB ?? '100',
        AIMEAT_STORAGE_QUOTA_MB: process.env.AIMEAT_STORAGE_QUOTA_MB ?? '100',
        // Under the node's own default of 50: the suites that fill a file to its limit stay quick.
        AIMEAT_STORAGE_MAX_FILE_SIZE_MB: process.env.AIMEAT_STORAGE_MAX_FILE_SIZE_MB ?? '10',
        AIMEAT_MICRO_MEMORY_QUOTA_KB: process.env.AIMEAT_MICRO_MEMORY_QUOTA_KB ?? '500',
        AIMEAT_EXTENSIONS_ENABLED: process.env.AIMEAT_EXTENSIONS_ENABLED ?? 'true',
        AIMEAT_EXT_INSTALL_ROLE: process.env.AIMEAT_EXT_INSTALL_ROLE ?? 'owner',
        AIMEAT_EXT_MAX_INSTALLED: process.env.AIMEAT_EXT_MAX_INSTALLED ?? '100',
        AIMEAT_MAX_EXTENSIONS_PER_OWNER: process.env.AIMEAT_MAX_EXTENSIONS_PER_OWNER ?? '100',
        AIMEAT_EXT_MAX_MEMORY_MB: process.env.AIMEAT_EXT_MAX_MEMORY_MB ?? '192',
        AIMEAT_EXT_TIMEOUT_MS: process.env.AIMEAT_EXT_TIMEOUT_MS ?? '60000',
        AIMEAT_JWT_TTL: process.env.AIMEAT_JWT_TTL ?? '3600',

        // ── The production-settings lane, last so it wins over every relaxed pin above ──
        // Empty unless the run was started with --production-settings (run-e2e-production-lane.ts).
        ...productionOverlay(suite),
        ...keptTestValues(suite),
    };
}

// ── What the pins do not cover ──
/** Read the key names out of the .env the server would fall back to. Values are never read: that
 *  file holds real credentials, and a runner that printed one would be the leak it is reporting. */
function dotEnvKeys(): { path: string; keys: string[] } | null {
    // Mirrors src/index.ts: the working directory first, then the package root (aimeat/).
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [resolve(process.cwd(), '.env'), resolve(here, '..', '.env')];
    const path = candidates.find(p => existsSync(p));
    if (!path) return null;
    const keys: string[] = [];
    for (const line of readFileSync(path, 'utf-8').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq < 0) continue;
        const key = trimmed.slice(0, eq).trim();
        if (key && !keys.includes(key)) keys.push(key);
    }
    return { path, keys };
}

/**
 * Name every variable the developer's own .env still gets to decide for this run.
 *
 * A pin list goes stale the moment someone adds a line to .env, and the failure it causes reads as
 * a route regression rather than as configuration. So the runner says out loud which keys reach the
 * server without it having chosen them, and a run that then behaves oddly has its first suspect
 * printed at the top of the log.
 */
export function reportEnvLeaks(pins: Record<string, string>): void {
    const found = dotEnvKeys();
    if (!found) return;
    // A key already in process.env never falls back to the file, and a pinned key is the runner's
    // own decision. What is left is what the file alone decides.
    const leaking = found.keys.filter(k => !(k in process.env) && !(k in pins));
    if (leaking.length === 0) {
        console.log(`Environment pinned (${Object.keys(pins).length} vars); ${found.path} decides nothing.`);
        return;
    }
    console.warn(`\n⚠  ${leaking.length} variable(s) in ${found.path} reach the test server unpinned:`);
    console.warn(`   ${leaking.join(', ')}`);
    console.warn('   The server loads that file for any key its environment lacks, so these decide');
    console.warn('   test behaviour on this machine and on no other. Pin each one in pinnedEnv()');
    console.warn('   (test/run-e2e-server.ts), or set it in .env.test.* if a suite needs it.\n');
}

// ── Clean database ──
interface SyncCommandError {
    message?: string;
    status?: number | null;
    signal?: string | null;
    stdout?: Buffer | string;
    stderr?: Buffer | string;
}

function redactDbCredentials(text: string): string {
    return text.replace(/(postgres(?:ql)?:\/\/)([^@\s/]+)@/gi, '$1<credentials>@');
}

function commandOutputText(value: unknown): string {
    if (Buffer.isBuffer(value)) return value.toString('utf8');
    return typeof value === 'string' ? value : '';
}

/**
 * A Postgres cleanup failure, as an error rather than a warning.
 *
 * It used to print "Tests may fail if stale data exists" and continue, while the SQLite branch a few
 * lines up threw for the identical situation and said why: continuing hands the next suite the
 * previous suite's data, and that arrives later as unexplained 403s rather than as the cleanup
 * failure it is. Two backends, one hazard, and the backend that is production had the softer answer.
 *
 * The detail the warning carried is worth keeping, so it goes into the message: exit status, signal
 * and both streams, credentials redacted.
 */
function postgresCleanupFailure(error: unknown): Error {
    const commandError = error as SyncCommandError;
    const parts = [redactDbCredentials(commandError.message ?? String(error))];
    if (commandError.status !== undefined && commandError.status !== null) parts.push(`exit status ${commandError.status}`);
    if (commandError.signal) parts.push(`signal ${commandError.signal}`);
    const stderr = redactDbCredentials(commandOutputText(commandError.stderr).trim());
    const stdout = redactDbCredentials(commandOutputText(commandError.stdout).trim());
    if (stderr) parts.push(`pg stderr:\n${stderr}`);
    if (stdout) parts.push(`pg stdout:\n${stdout}`);

    return new Error(
        `Could not reset the PostgreSQL test database, so the next suite would run against the previous `
        + `suite's data and every result after this point would be measuring something else. `
        + parts.join(' — '),
        { cause: error },
    );
}

/**
 * Empty the database. Called before the FIRST suite as well as between suites: the version that ran
 * only between them (`if (i > 0 …)`) meant a solo run started on whatever the previous run left, and
 * three conclusions in the August 2026 audit came out backwards because of it.
 *
 * The SQLite side deletes the -wal and -shm companions along with the file. Deleting the file alone
 * leaves a write-ahead log next to a database that no longer matches it, which is a shape SQLite has
 * to recover from rather than simply open.
 */
export async function cleanDatabase(target: RunnerTarget): Promise<void> {
    removeExportDir(databaseOf(target));
    if (target.dbType === 'sqlite') {
        for (const suffix of ['', '-shm', '-wal']) {
            const file = target.dbPath + suffix;
            if (!existsSync(file)) continue;
            try {
                unlinkSync(file);
            } catch (error) {
                // On Windows this is a live handle, which means a server is still running on this
                // database. Continuing would hand the next suite the previous suite's data, so say
                // what happened instead of leaving it to show up as unexplained 403s later.
                throw new Error(`Could not delete ${file}: ${(error as Error).message}. A server still holds it, so the next suite would run against the previous suite's data.`, { cause: error });
            }
        }
    } else if (target.dbType === 'postgres-kysely' && target.dbUrl) {
        try {
            await emptyDatabase(target.dbUrl);
        } catch (error) {
            throw postgresCleanupFailure(error);
        }
    }
}

// ── Waiting for real conditions: test/helpers/runner-ports.ts ──
export { waitForPortFree, requirePortFree } from './helpers/runner-ports.js';

// ── Server lifecycle ──

/** Lines kept per stream for a failure message. Enough for a stack, short enough to read. */
const TAIL_LINES = 20;

/**
 * Read BOTH of a spawned node's streams and hand back the tail of what it said.
 *
 * WHY STDOUT AND NOT ONLY STDERR. This node logs through Winston, whose console transport writes
 * every level to STDOUT, so `logger.error(...); process.exit(1)` — how the boot refuses an
 * unreadable node key, a database it cannot open, a pin it does not understand — says its piece on
 * the stream this file used to drain into an empty arrow function. The nightly sweep of 2026-09-12
 * is what that costs: `Lane failed: Test server exited during startup (code 1, signal null) after
 * 11888ms.` followed by a blank line, for a lane that then ran none of its 70-odd suites and left
 * issue #7 with nothing in it to read.
 *
 * Reading stdout was never optional either: an unread pipe fills and stops the writer, so the
 * "drained" listener was doing work, just throwing the result away.
 *
 * wait-for-server.ts has kept both tails since 2026-09-09 for the nodes a SUITE spawns. This is the
 * same thing for the runner's own server, which is the one whose death takes a whole lane with it.
 */
export function keepTails(child: ChildProcess): () => string {
    const out = { text: '' };
    const err = { text: '' };
    const keep = (into: { text: string }) => (d: Buffer) => {
        const lines = (into.text + d.toString()).split('\n');
        // A trailing newline closes the last line; its empty split part is not another line.
        const count = TAIL_LINES + (lines.at(-1) === '' ? 1 : 0);
        into.text = lines.slice(-count).join('\n');
    };
    child.stdout?.on('data', keep(out));
    child.stderr?.on('data', keep(err));
    // stderr first: a crash lands there, and the log lines that led to it read as context under it.
    return () => {
        const text = [err.text, out.text].map(s => s.trim()).filter(Boolean).join('\n---\n');
        return text ? `\n${text}` : ' (the node printed nothing on either stream)';
    };
}

/** How long a node may take to end by itself before it is killed. */
const SERVER_STOP_MS = 5_000;
/** How long a killed node may take to be gone. It ends in a moment; a loaded machine reports it late. */
const SERVER_GONE_MS = 5 * 60_000;
const PORT_FREE_TIMEOUT_MS = 15_000;
const START_LIMIT_MS = startLimitMs();

/**
 * With AIMEAT_COVERAGE_PER_SUITE=<dir> (the nightly's coverage shards), the coverage directory of
 * one suite: its node, the suite process and every node the suite starts write there, so each
 * directory is one suite's coverage (test/coverage-preload.mjs, scripts/e2e-coverage-map.ts).
 * Nothing otherwise.
 */
export function perSuiteCoverageEnv(suite?: string): Record<string, string> {
    const base = process.env.AIMEAT_COVERAGE_PER_SUITE;
    if (!base || !suite) return {};
    const dir = join(base, suite);
    mkdirSync(dir, { recursive: true });
    return { NODE_V8_COVERAGE: dir };
}

/** A node that answered and whose boot seeding never settled: fatal, never retried as "not listening yet". */
class SeedsNotSettled extends Error {}

export async function startServer(target: RunnerTarget, suite?: string): Promise<ChildProcess> {
    await requirePortFree(Number(target.port), PORT_FREE_TIMEOUT_MS, 'the runner asked to start a server on it');
    authLogs.delete(target);

    const env = { ...process.env, ...pinnedEnv(target, suite), ...perSuiteCoverageEnv(suite) };
    const serverArgs = [...nodeEntryArgs(), 'start', '--db', target.dbType];
    // A suite that counts the database statements of each request gets the trace preload
    // (scripts/perf/trace-preload.mjs) and a trace file of its own, which it reads by the port.
    if (suite && QUERY_TRACE_SUITES.includes(suite)) {
        const traceFile = queryTraceFile(target.port);
        if (existsSync(traceFile)) unlinkSync(traceFile);
        env.AIMEAT_PERF_TRACE_FILE = traceFile;
        serverArgs.unshift('--import', pathToFileURL(resolve(process.cwd(), 'scripts/perf/trace-preload.mjs')).href);
    }
    if (target.dbType === 'sqlite') {
        serverArgs.push('--db-path', target.dbPath);
    } else if (target.dbType === 'postgres-kysely' && target.dbUrl) {
        serverArgs.push('--db-url', target.dbUrl);
    }

    const child = spawn('node', serverArgs, { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    // Everything the node says during the suite, kept for a red suite (QA audit P1-07).
    recordNodeOutput(child, suite ?? 'node', target.dbType);
    // These two generated files belong only to this server. Keep external/user log files intact.
    const authLog = env.AIMEAT_AUTH_LOG_PATH;
    child.once('close', () => {
        for (const path of [authLog, `${authLog}.1`]) if (existsSync(path)) unlinkSync(path);
    });

    const tail = keepTails(child);
    const where = `:${target.port}, ${target.dbType}`;

    const started = Date.now();
    const stillStarting = slowStartNotice(`the test server (${where})`);
    while (Date.now() - started < START_LIMIT_MS) {
        stillStarting();
        if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error(`Test server (${where}) exited during startup (code ${child.exitCode}, signal ${child.signalCode}) after ${Date.now() - started}ms.${tail()}`);
        }
        try {
            const res = await fetch(`${target.baseUrl}/v1/spec`);
            if (res.ok) {
                // Answering is not seeded: the boot seeders the node did not wait for (bundled
                // cortexes, example packages, core jobs) run on behind the first answer. A suite that
                // reads one raced it, won on SQLite and lost on PostgreSQL. Wait for `seeds: settled`.
                if (await seedsSettled(target.baseUrl, child, started + START_LIMIT_MS)) return child;
                child.kill('SIGKILL');
                await waitForExit(child, SERVER_GONE_MS);
                throw new SeedsNotSettled(`Test server (${where}) answered, but GET /v1/build still said \`seeds: pending\` ${START_LIMIT_MS}ms after the start: a boot seeder (server-bootstrap/service-init.ts, background-jobs.ts) did not finish.${tail()}`);
            }
        } catch (e) {
            if (e instanceof SeedsNotSettled) throw e;
            // Not listening yet; that is the normal state for the first second or two.
        }
        await new Promise(r => setTimeout(r, 300));
    }
    const database = await databaseStateOf(child);
    child.kill('SIGKILL');
    // Gone before the caller hears about it: the runner retries the restart once (run-e2e-lane.ts),
    // and on Windows a killed node still holds the SQLite file for a moment, which turned the retry's
    // database clean into EBUSY (QA audit P1-09).
    await waitForExit(child, SERVER_GONE_MS);
    throw new Error(`Test server (${where}) failed to start within ${START_LIMIT_MS}ms.${database}${tail()}`);
}

/**
 * Stop the server and do not return until it is actually gone.
 *
 * What this replaces: `killServer(child)` followed by `setTimeout(1000)`. One second is a guess, and
 * when it was not enough the delete of the database file failed or the next suite talked to a server
 * still up on the old data. The symptom is hundreds of 403s in suites unrelated to any change,
 * because "the first registered owner" is then somebody else and never gets promoted to operator.
 * Two conditions, both bounded, both fatal when unmet: the process has exited, and the port is free.
 */
export async function stopServer(child: ChildProcess, target: RunnerTarget): Promise<void> {
    const label = `pid ${child.pid ?? 'unknown'}`;
    const started = Date.now();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (!await waitForExit(child, SERVER_STOP_MS)) {
        child.kill('SIGKILL');
        if (!await waitForExit(child, SERVER_GONE_MS)) {
            throw new Error(`Test server (${label}) is still running ${Date.now() - started}ms after SIGTERM and SIGKILL. It holds :${target.port} and, on SQLite, the database file, so nothing after this point would measure what it claims to.`);
        }
    }
    await requirePortFree(Number(target.port), PORT_FREE_TIMEOUT_MS, `the test server (${label}) exited`);
}
