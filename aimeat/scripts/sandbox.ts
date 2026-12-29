/**
 * @file scripts/sandbox.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node of your own, on a port of your own, with accounts and apps already in it: the
 *   thing to iterate against.
 *
 *   WHY IT EXISTS. Before this, a session that wanted to see whether a change worked had two
 *   choices, and both cost minutes per look: restart the shared dev server, or run an E2E suite,
 *   where the runner rebuilds the database and boots a node for every suite. Measured on
 *   2026-09-05: a boot is 5.5 s, a guard tier 4 to 10 minutes, and 90 % of the clock on a Design
 *   Book change went to standing the world up rather than to the change. A sandbox is stood up
 *   once, kept, and talked to: after `pnpm sandbox` a look at the real thing is one HTTP call or
 *   one browser reload.
 *
 *   WHAT YOU GET. A node on its own port (40600 upward, so it collides with neither the dev server
 *   on 40050 nor the E2E runner on 40251 and its lanes), its own SQLite file, and in it: three
 *   owners with passwords and fresh tokens (the first is the operator, the second is for anything
 *   cross-owner, the third is a third-party member), an agent belonging to the first owner, two
 *   published apps, and one memory record per owner. A browser opens the node at
 *   `aimeat.localhost:<port>`, and each app runs on its own origin,
 *   `<name>.apps.aimeat.localhost:<port>`, and signs in as on aimeat.io, silently or through the
 *   grant window, so an app is checked signed in here before anyone sees it in production. Scripts
 *   and curl call `localhost:<port>`, the `baseUrl` of `.sandbox.json`; its `webUrl` is the browser's. Everything a fresh node seeds itself — the
 *   Design Book, the bundled cortexes, the example packages, the built-in skills, the system
 *   prompts — is there because the node booted.
 *
 *   HOW IT IS USED. `pnpm sandbox` prints the base URL and every credential, and writes the same
 *   into `.sandbox.json` beside the log, so a browser, a curl and a second command all address the
 *   same node. Run it again and it reuses the node that is up and refreshes the tokens (a token is
 *   good for a day: AIMEAT_JWT_TTL and AIMEAT_ACCESS_TTL in SANDBOX_ENV). After six hours with no
 *   request the node and its mailbox stop themselves, and the next `pnpm sandbox` starts them again
 *   on the same data. Nothing here is a test: no assertion, no cleanup between looks. When the
 *   work is finished, `pnpm ready` is what says whether it holds.
 *
 *   SAFE BY CONSTRUCTION. Every credential that could reach a third party is pinned EMPTY, the same
 *   list the E2E runner pins (test/run-e2e-server.ts, `pinnedEnv`) and for the same reason: the
 *   server fills any unset key from `aimeat/.env`, which on a developer's machine holds real SMTP,
 *   Stripe and OAuth secrets, and an e2e send once reached a real mail server through exactly that
 *   hole. The pins are repeated here rather than imported because `test/` is outside the backend
 *   tsconfig, and a dev tool must not need the test tree to be type-clean.
 *
 *   DEMOS. `--demo <name>` brings the node up as above and then puts one worked example on it with
 *   the owners' fresh tokens: `team-workflows` (an organism whose workspace has workflows with runs
 *   in several states, a workflow waiting for its doer, a draft and a group), `directory-groups`
 *   (an identity provider connection bound to that organism, with users and groups a directory sent
 *   over SCIM; it turns sso.enabled on), or `all`. Each prints the address to open and the account to
 *   sign in with. A demo finds what an earlier run made by reading the node, so running it again
 *   adds nothing. The list is scripts/sandbox-demos/registry.ts, and test/e2e-sandbox-demos.ts runs
 *   every demo on that list against the E2E node, twice, so a demo cannot go stale.
 * @structure
 *   - SANDBOX_ENV: what the node is started with, and what is pinned shut
 *   - state(): read/write .sandbox.json · pickPort(): a free port from the sandbox range
 *   - up(): start the node if it is not up, seed it if it is empty, refresh the tokens, print
 *   - seed(): the accounts, the agent, the apps, the memory records
 *   - runDemos(): the demos `--demo` names, after up()
 *   - main(): --stop · --reset · --status · --print · --demo · (default) up
 * @usage
 *   cd aimeat && pnpm sandbox              # up, seeded, credentials printed
 *   cd aimeat && pnpm sandbox --print      # the credentials again, tokens refreshed
 *   cd aimeat && pnpm sandbox --reset      # throw the data away and seed again
 *   cd aimeat && pnpm sandbox --stop       # stop the node, keep the data
 *   cd aimeat && pnpm sandbox --status      # is it up, on which port, with what in it
 *   AIMEAT_SANDBOX_DB_URL=postgresql://u:p@localhost:5432/aimeat_sandbox_x pnpm sandbox
 *                                          # the same node on PostgreSQL, with its own state file
 *   AIMEAT_SANDBOX_PRELOAD=scripts/perf/trace-preload.mjs pnpm sandbox   # extra --import modules
 *   cd aimeat && pnpm sandbox --name r1-list  # a second sandbox with its own state, port and data;
 *                                          # --stop, --reset, --status and --print take --name too
 *   cd aimeat && pnpm sandbox --demo team-workflows    # up, then the workspace workflow demo
 *   cd aimeat && pnpm sandbox --demo directory-groups  # up, then the directory groups demo
 *   cd aimeat && pnpm sandbox --demo game-pipeline     # up, then the loops, branches and sub-workflows demo
 *   cd aimeat && pnpm sandbox --demo all               # up, then every demo (not the by-name ones)
 *   cd aimeat && pnpm sandbox --demo                   # the list of demos
 * @version-history
 *   2026-12-29 -- The printed report says a catalogue model ref still answers from the stand-in at cost 0,
 *     and that the bare model id is what reaches an added openai-compatible provider.
 *   2026-12-29 -- A sandbox asks for new versions and reports nothing.
 *   v1.18.1 -- 2026-12-26 -- The start has no time limit: the wait ends when the node answers or its process ends.
 *   v1.18.0 -- 2026-12-23 -- The operator's country, hosting and supervisory authority are set (invented
 *     facts), so /v1/privacy and /v1/terms answer here: without them both answer 503, and the nightly
 *     accessibility sweep never saw them.
 *   v1.17.0 -- 2026-12-17 -- AIMEAT_SANDBOX_WEB_HOST: a named sandbox at a loopback address of its own
 *     (127.0.0.2, 127.0.0.3, ...), so several sandboxes federate with each other on one machine: a
 *     browser keeps each one's cookies apart (cookies ignore the port), and the node's outbound guard
 *     lets a loopback literal through where it refuses a `*.localhost` name. Apps and pages are off
 *     on such a sandbox, since an IP address has no subdomains.
 *   v1.16.0 -- 2026-12-14 -- The node is at aimeat.localhost and its apps at apps.aimeat.localhost
 *     (pages at pages.aimeat.localhost), so an app signs itself in: a browser took localhost and
 *     apps.localhost for two sites and kept the node's cookie from the app's silent sign-in frame.
 *     The state gets `webUrl` for the browser; `baseUrl` stays the localhost address scripts call.
 *   v1.15.0 -- 2026-12-09 -- The demos named in SANDBOX_ONLY_DEMOS (game-pipeline) are listed and run by name.
 *   v1.14.0 -- 2026-12-05 -- `--demo <name|all>`: after the node is up, the demos in
 *     scripts/sandbox-demos/ put a worked example on it and print where to look. They were two seed
 *     scripts outside the repository, with a state file of their own.
 *   v1.13.0 — 2026-12-05 — AIMEAT_SANDBOX_NODE_ID: a sandbox with a node id of its own, so two
 *     sandboxes can stand as a node and its package repository.
 *   v1.12.0 — 2026-11-27 — `--name <name>`: a named sandbox beside the worktree's own, with
 *     `.sandbox-<name>.json`, `.sandbox-<name>.log` and `data/sandbox-<name>.db`. The Atelier build
 *     bench gives each measured build its own node, so one build does not start from another's apps.
 *   v1.11.2 — 2026-11-25 — Header only: a token lasts a day (it said an hour), and `pnpm ready`, not
 *     `pnpm gate`, says whether finished work holds, as CLAUDE.md has said since 2026-11-15.
 *   v1.11.1 — 2026-11-23 — The start waits up to three minutes for the node, not one. With other
 *     sessions' suites running on the machine the node took longer than 60 s to answer, so the run
 *     stopped before seeding and left an unseeded node on the port. The wait ends as soon as the node
 *     answers, so a quiet machine waits no longer than before.
 *   v1.12.0 — 2026-12-05 — OpenRouter's EU and United States addresses answer from the stand-in too, so
 *     a call with a region chosen stays on the machine (the privacy proof needs calls in each region).
 *   v1.11.0 — 2026-11-21 — The state records the node's public key, and "up" means up with that key:
 *     `--status` no longer says UP for another worktree's node on the recorded port, and `pnpm sandbox`
 *     starts this sandbox on a free port instead of asking that node for tokens (docs/pitfalls.md §77b).
 *   v1.10.1 — 2026-11-15 — The printed report says that openrouter-type providers answer from the
 *     stand-in, so a session that wants a real model knows to add an openai-compatible one.
 *   v1.10.0 — 2026-11-09 — AIMEAT_SANDBOX_DB_URL runs the sandbox on PostgreSQL (postgres-kysely, the
 *     production backend), with its own .sandbox-pg.json and .sandbox-pg.log, so a SQLite sandbox and
 *     a PostgreSQL one stand side by side; the database is created when missing and dropped on
 *     --reset. AIMEAT_SANDBOX_PRELOAD adds --import modules to the node (comma-separated paths), for
 *     the per-request query trace in scripts/perf/. Both for measuring at real account size.
 *   v1.9.1 — 2026-11-08 — When the test mailbox sends no redirect, the error names the status, the
 *     address and the start of the answer (incident: pnpm sandbox fails at the test mailbox step;
 *     the second start on the same machine passed, so the cause is still open).
 *   v1.9.0 — 2026-10-29 — AIMEAT_SANDBOX_FREE_MODEL names the free model, so a spent AI allowance can
 *     be seen (the stand-in's POST /sandbox/ai-key spends its key).
 *   v1.8.0 — 2026-10-25 — The node and the test mailbox stop themselves after 6 hours without a
 *     request (AIMEAT_SANDBOX_IDLE_HOURS, scripts/lib/sandbox-idle.mjs). Nothing ran `--stop` when a
 *     session ended, and 13 nodes and 14 mail servers were found running, the oldest six days old.
 *   v1.7.0 — 2026-10-16 — The page host is on, at pages.localhost: an HTML page of a workspace runs in its frame.
 *   v1.6.1 — 2026-10-14 — AIMEAT_SANDBOX_TUNNEL=false starts the node with the connector tunnel off.
 *   v1.6.0 — 2026-10-12 — Owners are registered with POST /v1/ghii and a password and signed in with
 *     POST /v1/ghii/login, on the first run and on every refresh. The owner-key sign-in this used is
 *     removed in node 4.0.0 (OWNER_KEY_LOGIN_REMOVED_IN), and the password sign-in's access token
 *     lasts a day here (AIMEAT_ACCESS_TTL). The agent still signs in with its own key.
 *   v1.5.0 — 2026-10-10 — A stand-in store address (https://store.example/), so the controls that
 *     lead to the store are drawn in the sandbox.
 *   v1.4.0 — 2026-10-10 — The connector tunnel is on, so `pnpm sandbox:machines` can stand machines
 *     up on the sandbox and the home's agent pages have something to show. A second run refreshes
 *     an owner's token with the password when the stored key is refused: a browser sign-in replaces
 *     the account's key on the node, and the run after it stopped at "Invalid signature".
 *   v1.3.1 — 2026-10-09 — The test mailbox round starts as the owner's browser does and finishes with
 *     its cookie (secrets audit 2026-10-09, chapter 2).
 *   v1.3.0 — 2026-09-29 — THE APP ORIGIN IS ON, at `apps.localhost`. With it off, an app ran in an
 *     opaque frame (origin null) and the browser refused its sign-in (CORS on a credentialed
 *     request), so a mail intake app could be looked at only after it reached production and three
 *     rounds of corrections were found by Jouni rather than by the session. Every browser resolves
 *     *.localhost to loopback with no hosts file; the node derives the port-carrying redirect itself.
 *   v1.2.0 — 2026-09-19 — The free-port probe asks the wildcard, 127.0.0.1 and ::1 in turn, and
 *     both loopbacks whether somebody answers. v1.1.0 fixed the opposite mistake (a loopback probe
 *     that missed a wildcard holder) and left this one: a wildcard bind succeeds on Windows while
 *     another process holds 127.0.0.1, so 40605 read as free, the node started there, and a publish
 *     was answered by another session's process.
 *   v1.1.0 — 2026-09-12 — The free-port probe binds the wildcard the node binds, and a port that
 *     answers counts as taken. A loopback probe called 40600 free while another session's sandbox
 *     held 0.0.0.0 there, so this script started a second node on it and seeded into the peer's.
 *   v1.0.0 — 2026-09-05 — Initial. Written the day the pipeline analysis found that standing the
 *     world up cost more than the work: "a sandbox a session gets up fast, with its own test data,
 *     its own port, so it can iterate undisturbed".
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { portIsFree } from './lib/port-free.js';
import { SANDBOX_MAX_APPS } from './lib/sandbox-limits.js';
import { nodeKeyOf, sandboxIdentity } from './lib/sandbox-identity.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { idleLimitMs } from './lib/sandbox-idle.mjs';
import { SANDBOX_DEMOS, SANDBOX_ONLY_DEMOS, demosNamed } from './sandbox-demos/registry.js';
import type { SandboxDemo } from './sandbox-demos/client.js';
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const HERE = dirname(fileURLToPath(import.meta.url));
const AIMEAT = resolve(HERE, '..');
/** Set: the sandbox runs on this PostgreSQL database instead of a SQLite file, with its own state. */
const PG_URL = process.env.AIMEAT_SANDBOX_DB_URL ?? '';
/**
 * Set: a second sandbox beside the worktree's own, with its own state file, log, port and data.
 * The Atelier build bench (scripts/cold-agent/bench.ts) gives every measured build one of these,
 * so a build never reads the apps another build left behind.
 */
const NAME = process.argv.includes('--name') ? process.argv[process.argv.indexOf('--name') + 1] ?? '' : '';
if (process.argv.includes('--name') && (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(NAME) || NAME === 'pg' || NAME === 'machines')) {
    throw new Error(`--name "${NAME}": lowercase letters, digits and dashes, at most 40, and not "pg" or "machines" (those files exist).`);
}
if (NAME && PG_URL) throw new Error('--name and AIMEAT_SANDBOX_DB_URL together: a named sandbox runs on SQLite.');
const STATE_FILE = join(AIMEAT, NAME ? `.sandbox-${NAME}.json` : PG_URL ? '.sandbox-pg.json' : '.sandbox.json');
const LOG_FILE = join(AIMEAT, NAME ? `.sandbox-${NAME}.log` : PG_URL ? '.sandbox-pg.log' : '.sandbox.log');
/** Extra modules the node is started with (--import), as file URLs. */
const EXTRA_PRELOADS = (process.env.AIMEAT_SANDBOX_PRELOAD ?? '').split(',').map(s => s.trim()).filter(Boolean)
    .map(p => pathToFileURL(resolve(AIMEAT, p)).href);
/**
 * The node id. AIMEAT_SANDBOX_NODE_ID gives a second sandbox an id of its own, for a look that needs
 * two nodes (one names the other as its package repository); its data is seeded under that id.
 */
const NODE_ID = process.env.AIMEAT_SANDBOX_NODE_ID || 'aimeat-local-001-dev';
const PASSWORD = 'SandboxPw123!';

/** The port range is the sandbox's own: 40050 is the dev server, 40251 and 405xx are the runner's. */
const PORT_FROM = 40600;
const PORT_TO = 40649;

interface Account {
    name: string;
    role: string;
    ghii: string;
    privateKey: string;
    password: string;
    token: string;
}

interface AgentAccount {
    name: string;
    gaii: string;
    privateKey: string;
    token: string;
}

interface SandboxState {
    port: number;
    /** The address this script and other Node tools call: `localhost`, which Node's resolver finds. */
    baseUrl: string;
    /**
     * The address a browser opens, and the node's AIMEAT_BASE_URL: `aimeat.localhost`. Node's
     * resolver does not find a `*.localhost` name on Windows, so it is for the browser only. Absent in
     * the state of a node started before v1.16.0, which still runs at `localhost`.
     */
    webUrl?: string;
    dbPath: string;
    pid: number;
    seededAt: string;
    owners: Account[];
    agent: AgentAccount | null;
    apps: string[];
    /** The test mailbox's server (scripts/lib/fake-mail-server.ts): its port and process. */
    mailPort?: number;
    mailPid?: number;
    /** The first owner's connection to it, once connected. */
    mailbox?: string;
    /** The node's public key, as /.well-known/aimeat publishes it: tells this sandbox from another node on the port. */
    nodeKey?: string;
}

/**
 * The browser address of the node, and the host its apps and pages are under. The node is at
 * `aimeat.localhost`, not at bare `localhost`: a browser takes `localhost` and `apps.localhost` for
 * two sites, so the node's sign-in cookie did not reach an app's silent sign-in frame and an app on
 * the sandbox could not sign itself in. Under `aimeat.localhost` the node and its apps are one site,
 * as aimeat.io and `<name>.apps.aimeat.io` are.
 */
const WEB_HOST = process.env.AIMEAT_SANDBOX_WEB_HOST || 'aimeat.localhost';
/** A sandbox at a loopback address (AIMEAT_SANDBOX_WEB_HOST=127.0.0.2): no subdomains, so no app or page host. */
const WEB_HOST_IS_IP = /^\d+\.\d+\.\d+\.\d+$/.test(WEB_HOST);
const webUrlOf = (port: number): string => `http://${WEB_HOST}:${port}`;

/** The test mailbox runs beside the node on the node's port plus this. */
const MAIL_PORT_OFFSET = 100;
/** The SMTP sink (scripts/lib/sandbox-smtp-sink.mjs) listens on the node's port plus this, and answers its HTTP read one above. */
const SMTP_SINK_OFFSET = 110;

/** Preloaded into the node and the mailbox: each stops itself after AIMEAT_SANDBOX_IDLE_HOURS without a request. */
const IDLE_PRELOAD = pathToFileURL(join(HERE, 'lib', 'sandbox-idle.mjs')).href;

// ── The environment the sandbox node runs with ──────────────────────────────────
//
// Two halves. The first makes the node usable: features that ship OFF are ON here, the ceilings are
// generous, the login tarpit does not make a person wait, and a token lasts a working day. The
// second pins shut everything that could reach a third party or the developer's own data.
function sandboxEnv(port: number, dbPath: string): Record<string, string> {
    return {
        ...process.env as Record<string, string>,
        AIMEAT_PORT: String(port),
        AIMEAT_BASE_URL: webUrlOf(port),
        AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_NODE_TYPE: 'full',
        AIMEAT_STORAGE: PG_URL ? 'postgres-kysely' : 'sqlite',
        AIMEAT_SQLITE_PATH: PG_URL ? '' : dbPath,
        DATABASE_URL: PG_URL,
        AIMEAT_LOG_LEVEL: process.env.AIMEAT_SANDBOX_LOG_LEVEL ?? 'info',
        // The idle stop (scripts/lib/sandbox-idle.mjs) watches this process.
        AIMEAT_SANDBOX_IDLE_WATCH: '1',
        AIMEAT_DEV_MODE: 'true',
        // A sandbox is not an installation: it asks aimeat.io for new versions and tells it nothing.
        AIMEAT_UPDATE_CHECK_REPORT: process.env.AIMEAT_UPDATE_CHECK_REPORT ?? 'off',
        AIMEAT_ANONYMOUS: 'true',

        // A person signs in here by hand, so the tarpit's production step (4 s, doubling) is a
        // punishment for typing a password wrong once. A day-long token means one `pnpm sandbox`
        // in the morning is enough.
        AIMEAT_LOGIN_TARPIT_STEP_MS: '0',
        AIMEAT_JWT_TTL: '86400',
        // An owner signs in with the password (POST /v1/ghii/login), whose token is a session's
        // access token: fifteen minutes on a shipped node, a working day here.
        AIMEAT_ACCESS_TTL: '86400',
        AIMEAT_RL_GLOBAL: '100000',
        AIMEAT_RL_AUTH: '10000',
        AIMEAT_RL_WORK: '10000',
        AIMEAT_RL_MEMORY: '10000',
        AIMEAT_RL_BOARDS: '10000',
        AIMEAT_LOGIN_RATE_LIMIT_MAX: '10000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '10000',
        AIMEAT_ADMIN_PASSWORD: 'SandboxAdminPw123!',
        AIMEAT_ENCRYPTION_KEY: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
        AIMEAT_WELCOME_BONUS: '1000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
        // A sandbox KEEPS ITS HISTORY, the way a real node does: every measured build and every
        // probe page stays, so how the apps changed over weeks can be read back. At the node's
        // default of 50 the catalogue filled in two days and refused three finished builds at
        // their publish (2026-09-20). SANDBOX_MAX_APPS is what the build measurement counts against.
        AIMEAT_MAX_APPS_PER_AGENT: String(SANDBOX_MAX_APPS),

        // Opt-in features, on: a sandbox exists to see them.
        AIMEAT_CAPABILITY_PUBLISHING: 'self_only',
        AIMEAT_EXTENSIONS_ENABLED: 'true',
        AIMEAT_METRICS_ENABLED: 'true',
        AIMEAT_TEST_MONEY_HANDLER: 'true',
        // The connector tunnel, which the agent pages need: a machine exists on a node only through
        // it. `pnpm sandbox:machines` stands two stand-in machines up on it.
        // AIMEAT_SANDBOX_TUNNEL=false starts it off, to look at the pages of a node that takes no computers.
        AIMEAT_CONNECT_TUNNEL_ENABLED: process.env.AIMEAT_SANDBOX_TUNNEL ?? 'true',
        // A store address, so every control that leads to the store is drawn. It is a stand-in and
        // sells nothing: a node without one hides those controls, and a hidden control cannot be looked at.
        AIMEAT_SITE_STORE_URL: 'https://store.example/',

        // Ceilings high, so a look at a feature is not a look at a limit.
        AIMEAT_MEMORY_MAX_VALUE_SIZE_KB: '1024',
        // AIMEAT_SANDBOX_MAX_KEYS: aimeat.io runs 100 000, which a seed at real account size needs.
        AIMEAT_MEMORY_MAX_KEYS: process.env.AIMEAT_SANDBOX_MAX_KEYS ?? '10000',
        AIMEAT_MEMORY_QUOTA_MB: '100',
        AIMEAT_STORAGE_QUOTA_MB: '100',

        // ── Pinned shut: nothing here may reach a third party or the developer's own accounts ──
        // Mail leaves for one place only: with AIMEAT_SANDBOX_SMTP=1, the loopback sink on the node's
        // port plus SMTP_SINK_OFFSET (scripts/lib/sandbox-smtp-sink.mjs), which keeps what arrives and
        // delivers nothing. Without it the node sends no mail, as before.
        AIMEAT_SMTP_HOST: process.env.AIMEAT_SANDBOX_SMTP === '1' ? '127.0.0.1' : '',
        AIMEAT_SMTP_PORT: String(port + SMTP_SINK_OFFSET), AIMEAT_SMTP_SECURE: 'false', AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false',
        AIMEAT_SMTP_USER: '', AIMEAT_SMTP_PASS: '',
        AIMEAT_SMTP_FROM: 'AIMEAT sandbox <noreply@localhost>',
        // A company's public facts and booking ship off; here they are on, like the other features.
        AIMEAT_COMPANY_PUBLIC: 'true', AIMEAT_COMPANY_BOOKING: 'true',
        // The visibility answer test ships off; here it is on. Its answer services and its comparison
        // are the local stand-in (scripts/lib/fake-answer-services.ts): no real service is called.
        AIMEAT_VISIBILITY_ANSWER_TEST: 'true',
        AIMEAT_STRIPE_SECRET_KEY: '', AIMEAT_STRIPE_PUBLISHABLE_KEY: '',
        AIMEAT_GOOGLE_OAUTH_ENABLED: 'false', AIMEAT_GOOGLE_OAUTH_CLIENT_ID: '', AIMEAT_GOOGLE_OAUTH_CLIENT_SECRET: '',
        AIMEAT_CASDOOR_OAUTH_ENABLED: 'false', AIMEAT_CASDOOR_OAUTH_CLIENT_ID: '', AIMEAT_CASDOOR_OAUTH_CLIENT_SECRET: '',
        AIMEAT_ENTRA_OAUTH_ENABLED: 'false', AIMEAT_ENTRA_OAUTH_CLIENT_ID: '', AIMEAT_ENTRA_OAUTH_CLIENT_SECRET: '',
        AIMEAT_SSO_ENABLED: 'false',
        AIMEAT_CONNECT_GOOGLE_CLIENT_ID: '', AIMEAT_CONNECT_GOOGLE_CLIENT_SECRET: '',
        AIMEAT_CONNECT_LINKEDIN_CLIENT_ID: '', AIMEAT_CONNECT_LINKEDIN_CLIENT_SECRET: '',
        AIMEAT_CONNECT_X_CLIENT_ID: '', AIMEAT_CONNECT_X_CLIENT_SECRET: '',
        AIMEAT_VAPID_PUBLIC_KEY: '', AIMEAT_VAPID_PRIVATE_KEY: '',
        AIMEAT_AI_COP_SECTIONS: '', AIMEAT_AI_COP_SIGNED_ON: '',
        AIMEAT_OPERATOR_NAME: 'AIMEAT Sandbox Operator',
        AIMEAT_OPERATOR_EMAIL: 'operator@localhost',
        AIMEAT_OPERATOR_ADDRESS: 'Testikatu 1, Localhost',
        AIMEAT_OPERATOR_COUNTRY: 'Finland',
        AIMEAT_OPERATOR_HOSTING_NAME: 'This computer', AIMEAT_OPERATOR_HOSTING_LOCATION: 'Localhost',
        AIMEAT_OPERATOR_SUPERVISORY_NAME: 'Sandbox Data Protection Authority', AIMEAT_OPERATOR_SUPERVISORY_URL: 'https://example.org/',
        AIMEAT_OPERATOR_EFFECTIVE_DATE: '2026-01-01',
        // THE APP ORIGIN IS ON, at apps.aimeat.localhost: every browser resolves *.localhost to
        // loopback with no hosts file, so an app runs at <name>.apps.aimeat.localhost:<port> and signs
        // in the way it does on aimeat.io, silently too (WEB_HOST says why not apps.localhost). Off, an
        // app ran in an opaque frame (origin null) whose sign-in the browser refused, and an app could
        // only be checked after it reached production.
        AIMEAT_APP_ORIGIN_ENABLED: WEB_HOST_IS_IP ? 'false' : 'true', AIMEAT_APP_HOST: WEB_HOST_IS_IP ? '' : `apps.${WEB_HOST}`,
        // THE PAGE HOST, at pages.aimeat.localhost: the HTML pages of workspaces run in their frame
        // there, as they do on pages.aimeat.io (routes/page-host.ts).
        AIMEAT_PAGE_HOST: WEB_HOST_IS_IP ? '' : `pages.${WEB_HOST}`,
        // THE TEST MAILBOX: outbound connections on, and the test providers pointed at the local
        // server this script starts (fake-mail, a Gmail-shaped mailbox of sample messages). Private
        // egress is allowed because that server is on 127.0.0.1; it reaches nothing else.
        AIMEAT_CONNECTIONS_ENABLED: 'true',
        AIMEAT_CONNECT_FAKE_BASE_URL: `http://127.0.0.1:${port + MAIL_PORT_OFFSET}`,
        // THE CALENDARS: the same local server stands in for Google Calendar and the Microsoft
        // calendar (scripts/lib/fake-calendar.ts), so connecting, reading and writing can be looked at
        // with no account at either. These two settings are the operator's own switches for what the
        // node offers; AIMEAT_SANDBOX_GOOGLE_SERVICES= or AIMEAT_SANDBOX_MICROSOFT_CALENDAR= (empty)
        // leaves one out, to look at a node whose operator has not set a calendar up.
        AIMEAT_CONNECT_GOOGLE_SERVICES: process.env.AIMEAT_SANDBOX_GOOGLE_SERVICES ?? 'google-calendar,google-calendar-write',
        AIMEAT_CONNECT_MICROSOFT_CALENDAR: process.env.AIMEAT_SANDBOX_MICROSOFT_CALENDAR ?? 'microsoft-calendar,microsoft-calendar-write',
        AIMEAT_ALLOW_PRIVATE_EGRESS: 'true',
        // THE COMPANY REGISTERS are the same local server's stand-ins (scripts/lib/fake-company-registers.ts):
        // a company check here asks about invented companies and never reaches YTJ or VIES.
        // AIMEAT_SANDBOX_REAL_REGISTERS=true leaves the node's own addresses, the real open interfaces.
        ...(process.env.AIMEAT_SANDBOX_REAL_REGISTERS === 'true' ? {} : {
          AIMEAT_COMPANY_REGISTRY_YTJ_URL: `http://127.0.0.1:${port + MAIL_PORT_OFFSET}/registers/ytj`,
          AIMEAT_COMPANY_REGISTRY_VIES_URL: `http://127.0.0.1:${port + MAIL_PORT_OFFSET}/registers/vies`,
        }),
        // THE DECISION MODEL is the same local server's stand-in, which answers each sample message
        // with the class a person would give it. The key is made up; it goes to 127.0.0.1 only.
        AIMEAT_DECIDE_ENABLED: 'true',
        AIMEAT_DECIDE_BASE_URL: `http://127.0.0.1:${port + MAIL_PORT_OFFSET}/v1/systemone`,
        AIMEAT_TYPESAFE_INSTANCE_KEY: 'sandbox-decide-key',
        // THE COMPLETION MODEL too: the node's OpenRouter address is the same server's stand-in, which
        // answers an extraction with the sample's known fields, files (a scanned PDF) included. The
        // override is refused on a public node; the sandbox is not one.
        // OpenRouter's two in-region addresses go to the same stand-in, so a call a person or the
        // node sends to the EU or the United States is answered here too and never leaves the machine.
        AIMEAT_AI_FIXED_BASEURL_OVERRIDES: JSON.stringify({
            openrouter: `http://127.0.0.1:${port + MAIL_PORT_OFFSET}/ai/v1`,
            'openrouter-eu': `http://127.0.0.1:${port + MAIL_PORT_OFFSET}/ai/v1`,
            'openrouter-us': `http://127.0.0.1:${port + MAIL_PORT_OFFSET}/ai/v1`,
        }),
        AIMEAT_OPENROUTER_INSTANCE_KEY: 'sandbox-ai-key',
        // A model name the catalogue does not know, so a files call is not refused for a model that
        // cannot read PDFs (openrouter/free, the default, cannot).
        AIMEAT_MODEL_DEFAULT_CHAT: 'sandbox/refinery-model', AIMEAT_MODEL_DEFAULT_EXECUTION: 'sandbox/refinery-model',
        // AIMEAT_SANDBOX_FREE_MODEL=openrouter/free makes the free model differ from the default, so
        // a spent AI allowance (POST /sandbox/ai-key on the stand-in) shows its notice.
        AIMEAT_MODEL_DEFAULT_VISION: 'sandbox/refinery-model', AIMEAT_MODEL_FREE_FALLBACK: process.env.AIMEAT_SANDBOX_FREE_MODEL || 'sandbox/refinery-model',
        // Speech to text goes to the same server's stand-in, which answers every recording with one
        // short meeting note (scripts/lib/fake-mail-server.ts SANDBOX_TRANSCRIPT).
        AIMEAT_MODEL_DEFAULT_STT: 'sandbox/stt-model',
        // A node key is spent from each owner's allowance; the stand-ins cost nothing, so give some.
        AIMEAT_CHAT_FREE_ALLOWANCE_USD: '5',
        AIMEAT_PORTFOLIO_ORIGIN_ENABLED: 'false', AIMEAT_PORTFOLIO_HOST: '',
        AIMEAT_CO_ORIGIN_ENABLED: 'false',
    };
}

// ── State ──────────────────────────────────────────────────────────────────────
function readState(): SandboxState | null {
    if (!existsSync(STATE_FILE)) return null;
    try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as SandboxState; } catch { return null; }
}

function writeState(s: SandboxState): void {
    writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + '\n', 'utf8');
}

/**
 * Is this port free for a node of ours?
 *
 * The probe binds the SAME address the node does — the wildcard, not 127.0.0.1. Windows lets a
 * loopback bind succeed while another process holds 0.0.0.0 on that port, so a loopback probe
 * answered "free" for a port another session's sandbox was already listening on: this script then
 * started a second node there, `waitUntilUp` got its 200 from the FIRST one, and the seeding ran
 * against a peer's sandbox. It failed on a name that was taken, which is luck, not a guard.
 * Answering on the port is taken too, whoever holds it.
 */
async function canBind(port: number): Promise<boolean> {
    // Three binds, not one (scripts/lib/port-free.ts): the wildcard alone answered "free" for a port
    // another session's process held on 127.0.0.1, on 2026-09-19, and the node started there was
    // answered for by the other one. And ask both loopbacks whether somebody answers: `localhost`
    // may resolve to ::1 while the process that holds the port listens on 127.0.0.1 only.
    if (!(await portIsFree(port))) return false;
    for (const host of ['127.0.0.1', '[::1]', 'localhost']) {
        if (await isUp(`http://${host}:${port}`)) return false;
    }
    return true;
}

async function isUp(baseUrl: string): Promise<boolean> {
    try {
        const res = await fetch(`${baseUrl}/v1/spec`, { signal: AbortSignal.timeout(2000) });
        return res.ok;
    } catch { return false; }
}

/** Up, and THIS sandbox rather than another node on its port (lib/sandbox-identity.ts). */
async function upAndOurs(s: SandboxState): Promise<'ours' | 'other' | 'down'> {
    return sandboxIdentity(s.baseUrl, s.nodeKey);
}

async function pickPort(): Promise<number> {
    const wanted = process.env.AIMEAT_SANDBOX_PORT;
    if (wanted) return Number(wanted);
    for (let p = PORT_FROM; p <= PORT_TO; p++) if (await canBind(p)) return p;
    throw new Error(`No free port between ${PORT_FROM} and ${PORT_TO}. Stop a sandbox, or set AIMEAT_SANDBOX_PORT.`);
}

// ── HTTP ───────────────────────────────────────────────────────────────────────
let BASE = '';

/** The node's response envelope, as much of it as this script reads. */
interface Envelope<T> { ok?: boolean; data?: T; error?: unknown; _raw?: string }

async function api<T = Record<string, unknown>>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${BASE}${path}`, {
        method: opts.method ?? 'GET',
        headers: {
            'Content-Type': 'application/json',
            ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() as Record<string, unknown> : { _raw: await res.text() } };
}

async function sign(privB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

/** A fresh JWT for the agent, from the key the sandbox stored when it created it (the agent sign-in). */
async function agentToken(gaii: string, privateKey: string): Promise<string> {
    const timestamp = new Date().toISOString();
    const signature = await sign(privateKey, gaii + timestamp);
    const { body } = await api<{ token: string }>('/v1/auth/token', { method: 'POST', body: { gaii, timestamp, signature } });
    if (body.ok !== true || !body.data) throw new Error(`token for ${gaii}: ${JSON.stringify(body.error)}`);
    return body.data.token;
}

/**
 * A fresh JWT for an owner: the password sign-in (POST /v1/ghii/login), the way a person signs in.
 * The owner-key sign-in this used before is removed in node 4.0.0 (OWNER_KEY_LOGIN_REMOVED_IN), and a
 * browser sign-in replaced the stored key anyway. The token lasts a day here (AIMEAT_ACCESS_TTL above).
 */
async function refreshOwnerToken(o: { name: string; password: string }): Promise<string> {
    const { status, body } = await api<{ token: string }>('/v1/ghii/login', { method: 'POST', body: { username: o.name, password: o.password } });
    if (body.ok !== true || !body.data) throw new Error(`sign-in for ${o.name}: ${status} ${JSON.stringify(body.error ?? body)}`);
    return body.data.token;
}

// ── Lifecycle ──────────────────────────────────────────────────────────────────
/** The PostgreSQL URL with its password hidden, for the state file and the report. */
function redacted(url: string): string {
    return url.replace(/\/\/([^:/@]+):[^@]*@/, '//$1:***@');
}

/** The sandbox's PostgreSQL database: dropped first when `fresh`, then created when it is missing. */
async function ensurePgDatabase(fresh: boolean): Promise<void> {
    const { default: pg } = await import('pg');
    const database = decodeURIComponent(new URL(PG_URL).pathname.replace(/^\//, ''));
    const admin = new pg.Client({ connectionString: PG_URL.replace(/\/[^/?]+(\?|$)/, '/postgres$1'), statement_timeout: 60_000 });
    await admin.connect();
    try {
        // An identifier cannot be a bound parameter, so it is quoted rather than trusted.
        const ident = `"${database.replace(/"/g, '""')}"`;
        if (fresh) await admin.query(`DROP DATABASE IF EXISTS ${ident} WITH (FORCE)`);
        const { rows } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
        if (rows.length === 0) await admin.query(`CREATE DATABASE ${ident}`);
    } finally {
        await admin.end();
    }
}

function startNode(port: number, dbPath: string): number {
    if (!PG_URL) mkdirSync(dirname(dbPath), { recursive: true });
    const log = openSync(LOG_FILE, 'a');
    const dbArgs = PG_URL ? ['--db', 'postgres-kysely', '--db-url', PG_URL] : ['--db', 'sqlite', '--db-path', dbPath];
    const preloads = EXTRA_PRELOADS.flatMap(p => ['--import', p]);
    // Detached, so the sandbox outlives the command that started it: that is the whole point. The
    // idle preload is what ends it, because nothing else ever ran `--stop` (scripts/lib/sandbox-idle.mjs).
    const child = spawn('node', ['--import', 'tsx', '--import', IDLE_PRELOAD, ...preloads, 'src/index.ts', 'start', ...dbArgs], {
        cwd: AIMEAT,
        env: sandboxEnv(port, dbPath),
        stdio: ['ignore', log, log],
        detached: true,
    });
    child.unref();
    return child.pid ?? 0;
}

// ── The test mailbox ───────────────────────────────────────────────────────────
async function mailUp(mailPort: number): Promise<boolean> {
    try {
        const res = await fetch(`http://127.0.0.1:${mailPort}/health`, { signal: AbortSignal.timeout(1500) });
        return res.ok;
    } catch { return false; }
}

/** The mail server up beside the node; started detached when it is not. Returns its pid (0 when it was already up). */
async function ensureMailServer(mailPort: number): Promise<number> {
    if (await mailUp(mailPort)) return 0;
    const log = openSync(LOG_FILE, 'a');
    const child = spawn('node', ['--import', 'tsx', '--import', IDLE_PRELOAD, 'scripts/lib/fake-mail-server.ts', String(mailPort)], {
        cwd: AIMEAT, stdio: ['ignore', log, log], detached: true,
        env: { ...process.env, AIMEAT_SANDBOX_IDLE_WATCH: '1' },
    });
    child.unref();
    for (let i = 0; i < 40 && !await mailUp(mailPort); i++) await new Promise(r => setTimeout(r, 250));
    if (!await mailUp(mailPort)) throw new Error(`The test mailbox did not start on :${mailPort}. Its log is ${LOG_FILE}.`);
    return child.pid ?? 0;
}

/**
 * Connect the first owner to the test mailbox through the real authorization round: start, the
 * provider's consent (which approves itself), the node's callback. Returns the connection id.
 */
async function connectMailbox(token: string): Promise<string> {
    // Started as the owner's browser does (Sec-Fetch-Site), and finished with the round cookie the
    // start set: the callback seals only for that browser (secrets audit 2026-10-09, chapter 2).
    const res = await fetch(`${BASE}/v1/connections/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Sec-Fetch-Site': 'same-origin' },
        body: JSON.stringify({ provider: 'fake-mail', return_url: '/' }),
    });
    const start = { body: await res.json() as Envelope<{ authorize_url: string }> };
    if (start.body.ok !== true || !start.body.data) throw new Error(`connect the test mailbox: ${JSON.stringify(start.body.error)}`);
    const cookie = res.headers.getSetCookie().filter(c => c.startsWith('aimeat_oauth_')).map(c => c.split(';')[0]).join('; ');
    const consent = await fetch(start.body.data.authorize_url, { redirect: 'manual' });
    const callback = consent.headers.get('location');
    if (!callback) throw new Error(`the test mailbox did not send the browser back: ${consent.status} from ${start.body.data.authorize_url}: ${(await consent.text()).slice(0, 300)}`);
    // The callback is on the node's browser address (aimeat.localhost), which Node's resolver does
    // not find on Windows: the same path is asked on the address this script calls.
    const back = new URL(callback, BASE);
    const done = await fetch(new URL(back.pathname + back.search, BASE), { redirect: 'manual', headers: { Cookie: cookie } });
    if (done.status >= 400) throw new Error(`the node refused the test mailbox: ${done.status} ${await done.text()}`);
    const list = await api<{ connections: Array<{ id: string; provider: string }> }>('/v1/connections', { token });
    const found = (list.body.data?.connections ?? []).find(c => c.provider === 'fake-mail');
    if (!found) throw new Error('the test mailbox connection is not listed after the round');
    return found.id;
}

/** Mail server up, and the first owner connected to it once: every path through up() ends here. */
async function ensureMailbox(s: SandboxState): Promise<SandboxState> {
    const mailPort = s.port + MAIL_PORT_OFFSET;
    const pid = await ensureMailServer(mailPort);
    const next: SandboxState = { ...s, mailPort, mailPid: pid || s.mailPid };
    if (!next.mailbox && next.owners[0]) next.mailbox = await connectMailbox(next.owners[0].token);
    return next;
}

async function waitUntilUp(baseUrl: string, pid: number): Promise<void> {
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    while (pid && alive()) {
        if (await isUp(baseUrl)) return;
        await new Promise(r => setTimeout(r, 250));
    }
    throw new Error(`The sandbox node for ${baseUrl} ended during its start. Its log is ${LOG_FILE}.`);
}

function stopNode(pid: number): boolean {
    if (!pid) return false;
    if (process.platform === 'win32') {
        const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
        return r.status === 0;
    }
    try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; }
}

// ── Seeding ────────────────────────────────────────────────────────────────────
const APP_HTML = (title: string, body: string): string =>
    `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>${title}</title>\n`
    + `<meta name="description" content="A sandbox app, published by pnpm sandbox.">\n`
    + `<style>body{font:16px system-ui;margin:2rem;color:#222}h1{font-size:1.4rem}</style></head>\n`
    + `<body><h1>${title}</h1><p>${body}</p></body>\n</html>\n`;

async function createOwner(name: string, role: string): Promise<Account> {
    // Registered with the password and signed in with it, as a person is. The account's key pair is
    // still returned and kept, for a look that signs something with it.
    const reg = await api<{ private_key: string }>('/v1/ghii', { method: 'POST', body: { username: name, display_name: name, password: PASSWORD } });
    if (reg.status !== 201 || !reg.body.data) throw new Error(`register ${name}: ${reg.status} ${JSON.stringify(reg.body.error ?? reg.body)}`);
    const privateKey = reg.body.data.private_key;
    const token = await refreshOwnerToken({ name, password: PASSWORD });
    return { name, role, ghii: `${name}@${NODE_ID}`, privateKey, password: PASSWORD, token };
}

async function seed(): Promise<{ owners: Account[]; agent: AgentAccount | null; apps: string[] }> {
    // The FIRST owner on a fresh node is promoted to operator, and nobody after them ever is.
    const owners: Account[] = [
        await createOwner('sandbox', 'owner + operator'),
        await createOwner('second', 'a second owner, for anything cross-owner'),
        await createOwner('member', 'a third-party member, for a paid service\'s member path'),
    ];
    const first = owners[0];

    let agent: AgentAccount | null = null;
    const ag = await api<{ agent: { gaii: string }; private_key: string }>('/v1/agents', {
        method: 'POST', token: first.token,
        body: { name: 'bot', owner: first.name, capabilities: ['memory', 'actions'] },
    });
    if (ag.status === 201 && ag.body.data) {
        const gaii = ag.body.data.agent.gaii;
        const privateKey = ag.body.data.private_key;
        agent = { name: 'bot', gaii, privateKey, token: await agentToken(gaii, privateKey) };
    } else {
        console.warn(`  ⚠ agent not created (${ag.status}): ${JSON.stringify(ag.body.error ?? ag.body)}`);
    }

    const apps: string[] = [];
    for (const [filename, title, body] of [
        ['hello.html', 'Sandbox hello', 'The smallest published app: proof that publishing works here.'],
        ['notes.html', 'Sandbox notes', 'A second app, so a list of apps has more than one row in it.'],
    ] as const) {
        const r = await api('/v1/apps', {
            method: 'POST', token: first.token,
            body: {
                filename,
                // The route takes base64, and says so in its refusal; anything over ~1 KB should
                // go through the presigned mode instead, which these two do not reach.
                content: Buffer.from(APP_HTML(title, body), 'utf8').toString('base64'),
                mime_type: 'text/html',
                name: title, description: body, category: 'tools', version: '1.0.0',
            },
        });
        if (r.status === 200 || r.status === 201) apps.push(`${first.name}/${filename}`);
        else console.warn(`  ⚠ app ${filename} not published (${r.status}): ${JSON.stringify(r.body.error ?? r.body)}`);
    }

    // One record per owner, so memory list, search and the profile page have something to show.
    for (const o of owners) {
        const m = await api('/v1/memory', {
            method: 'POST', token: o.token,
            body: {
                key: 'sandbox.note',
                value: { note: `A seeded record belonging to ${o.name}.`, seeded: true },
                visibility: 'private',
            },
        });
        if (m.status !== 200 && m.status !== 201) {
            console.warn(`  ⚠ memory record for ${o.name} not written (${m.status}): ${JSON.stringify(m.body.error ?? m.body)}`);
        }
    }

    return { owners, agent, apps };
}

// ── Reporting ──────────────────────────────────────────────────────────────────
function report(s: SandboxState): void {
    // A browser opens the web address; curl, MCP and scripts call the base address.
    const web = s.webUrl ?? s.baseUrl;
    console.log('');
    console.log(`  Sandbox on ${web}   (pid ${s.pid}, seeded ${s.seededAt.slice(0, 16).replace('T', ' ')})`);
    console.log('  ' + '─'.repeat(72));
    console.log(`  sign in       ${web}/spa.html   ·  password for every owner: ${PASSWORD}`);
    console.log(`  admin         ${web}/admin.html  ·  admin password: SandboxAdminPw123!`);
    console.log(`  api           ${s.baseUrl}   (for curl, MCP and scripts: Node does not resolve ${WEB_HOST} on Windows)`);
    if (!s.webUrl) console.log(`  ⚠ this node was started at localhost, where an app does not sign itself in: pnpm sandbox --stop, then pnpm sandbox`);
    console.log('');
    for (const o of s.owners) {
        console.log(`  ${o.name.padEnd(9)} ${o.role}`);
        console.log(`    ${o.token}`);
    }
    if (s.agent) {
        console.log(`  ${s.agent.name.padEnd(9)} agent of ${s.owners[0].name} (${s.agent.gaii})`);
        console.log(`    ${s.agent.token}`);
    }
    console.log('');
    // The runnable address: /v1/apps/<owner>/<file> alone is the download (an attachment), and
    // ?mode=inline answers with the redirect to the app's own origin, <name>.apps.aimeat.localhost:<port>,
    // where it signs in as it does on aimeat.io. The label is minted on the first open.
    const appHost = s.webUrl ? `apps.${WEB_HOST}` : 'apps.localhost';
    if (s.apps.length) console.log(`  apps          ${s.apps.map(a => `${web}/v1/apps/${a}?mode=inline`).join('\n                ')}\n                (each opens on its own origin, <name>.${appHost}:${s.port}, and signs in there)`);
    if (s.agent) console.log(`  mcp           ${s.baseUrl}/v1/mcp   with the ${s.agent.name} token above`);
    if (s.mailbox) console.log(`  mailbox       ${s.owners[0]?.name}'s connection ${s.mailbox} to the test mailbox (19 messages, 2 PDFs) on :${s.mailPort}`);
    // A real model needs a provider of another type: every openrouter-type provider goes to the stand-in.
    // A catalogue ref (openrouter:<id>) names node-openrouter, the stand-in, even with that provider
    // added; the bare model id is what routes through the added provider.
    if (s.mailPort) {
      console.log(`  ai            every openrouter-type provider answers from the local stand-in on :${s.mailPort}; for a real model add an openai-compatible provider`);
      console.log('                and call it with the BARE model id (qwen/qwen3.7-flash): a catalogue ref (openrouter:qwen/qwen3.7-flash, as AIMEAT.ai.models()\n'
        + '                and the kit form give it) still answers from the stand-in, at cost 0. Read route.answeredBy beside every result.');
    }
    console.log(`  data          ${s.dbPath}`);
    console.log(`  log           ${LOG_FILE}`);
    console.log(`  credentials   ${STATE_FILE}  (gitignored; tokens refresh on every \`pnpm sandbox\`)`);
    console.log('');
    console.log(`  curl -s -H "Authorization: Bearer <token>" ${s.baseUrl}/v1/memory | head`);
    console.log('  pnpm sandbox --reset   throw the data away and seed again');
    console.log('  pnpm sandbox --stop    stop the node, keep the data');
    console.log(`  pnpm sandbox --demo <name|all>   put a worked example on it: ${[...SANDBOX_DEMOS, ...SANDBOX_ONLY_DEMOS].map(d => d.name).join(', ')}`);
    const idle = idleLimitMs();
    console.log(idle > 0
        ? `  it stops itself after ${Math.round(idle / 60_000)} min without a request (AIMEAT_SANDBOX_IDLE_HOURS; 0 never); \`pnpm sandbox\` starts it again`
        : '  it does not stop by itself (AIMEAT_SANDBOX_IDLE_HOURS=0)');
    console.log('');
    console.log('  This is not a test. When the work is finished, `pnpm ready` says whether it holds.');
    console.log('');
}

// ── Commands ───────────────────────────────────────────────────────────────────
async function up(reset: boolean): Promise<SandboxState> {
    let s = readState();

    if (reset && s) {
        stopNode(s.pid);
        await new Promise(r => setTimeout(r, 500));
        if (PG_URL) await ensurePgDatabase(true);
        for (const suffix of PG_URL ? [] : ['', '-shm', '-wal']) {
            const f = s.dbPath + suffix;
            if (existsSync(f)) { try { unlinkSync(f); } catch { /* a handle still open; the node is gone, the next boot overwrites */ } }
        }
        s = null;
        console.log('  reset: the old data is gone.');
    }

    const state = s ? await upAndOurs(s) : 'down';
    if (s && state === 'other') {
        // Another worktree's node holds the port this sandbox last had. Leave it alone, and start
        // this sandbox on its own data at a free port instead.
        const port = await pickPort();
        console.log(`  another node answers on :${s.port} (its key is not this sandbox's); starting this sandbox on :${port} with its own data.`);
        s = { ...s, port, baseUrl: `http://localhost:${port}`, webUrl: webUrlOf(port), pid: 0, mailPid: 0, mailPort: undefined, mailbox: undefined };
    }
    if (s && state === 'ours') {
        BASE = s.baseUrl;
        // The node is up and already seeded; the tokens are the only thing that goes stale.
        for (const o of s.owners) o.token = await refreshOwnerToken(o);
        if (s.agent) s.agent.token = await agentToken(s.agent.gaii, s.agent.privateKey);
        s = await ensureMailbox(s);
        s.nodeKey = s.nodeKey ?? (await nodeKeyOf(s.baseUrl)) ?? undefined;
        writeState(s);
        console.log(`  the sandbox on ${s.baseUrl} is already up; tokens refreshed.`);
        report(s);
        return s;
    }

    const port = s?.port ?? await pickPort();
    const dbPath = PG_URL ? redacted(PG_URL) : s?.dbPath ?? join(AIMEAT, 'data', NAME ? `sandbox-${NAME}.db` : `sandbox-${port}.db`);
    const baseUrl = `http://localhost:${port}`;
    BASE = baseUrl;

    if (PG_URL) await ensurePgDatabase(false);
    console.log(`  starting a sandbox node on :${port} (${PG_URL ? 'postgres-kysely' : 'sqlite'} at ${dbPath})…`);
    const pid = startNode(port, dbPath);
    await waitUntilUp(baseUrl, pid);

    // Seeded already? The first owner answering is the test, so a stopped-and-restarted sandbox
    // keeps its accounts instead of failing on a name that is taken.
    const existing = s?.owners?.length ? s : null;
    if (existing) {
        for (const o of existing.owners) o.token = await refreshOwnerToken(o);
        if (existing.agent) existing.agent.token = await agentToken(existing.agent.gaii, existing.agent.privateKey);
        const next: SandboxState = await ensureMailbox({ ...existing, pid, baseUrl, webUrl: webUrlOf(port), port, dbPath, nodeKey: (await nodeKeyOf(baseUrl)) ?? undefined });
        writeState(next);
        console.log('  the node is back up on its own data; tokens refreshed.');
        report(next);
        return next;
    }

    console.log('  seeding: three owners, an agent, two apps, a record each…');
    const { owners, agent, apps } = await seed();
    const next: SandboxState = await ensureMailbox({
        port, baseUrl, webUrl: webUrlOf(port), dbPath, pid, seededAt: new Date().toISOString(), owners, agent, apps,
        nodeKey: (await nodeKeyOf(baseUrl)) ?? undefined,
    });
    writeState(next);
    report(next);
    return next;
}

// ── Demos ──────────────────────────────────────────────────────────────────────
function listDemos(): void {
    console.log('  the demos (pnpm sandbox --demo <name>, or --demo all for every one):');
    for (const d of SANDBOX_DEMOS) console.log(`    ${d.name.padEnd(18)} ${d.summary}`);
    // Not in `all`: these need the sandbox's own model stand-in.
    for (const d of SANDBOX_ONLY_DEMOS) console.log(`    ${d.name.padEnd(18)} ${d.summary} (by name only)`);
}

/** Run the named demos on the sandbox that is up, with its owners' fresh tokens, and say where to look. */
async function runDemos(s: SandboxState, demos: SandboxDemo[]): Promise<void> {
    const owners = s.owners.map(o => ({ name: o.name, token: o.token }));
    for (const demo of demos) {
        console.log(`  demo ${demo.name}:`);
        const made = await demo.run({ baseUrl: s.baseUrl, owners, log: line => console.log(`    ${line}`) });
        console.log('');
        console.log(`  open (demo ${demo.name})`);
        for (const link of made.open) {
            const account = s.owners.some(o => o.name === link.signIn)
                ? `sign in as ${link.signIn} / ${PASSWORD}`
                : link.signIn === 'admin password' ? 'admin password SandboxAdminPw123!' : `sign in as ${link.signIn}`;
            // A demo builds its links on the address it called; the browser opens the web address.
            console.log(`    ${s.webUrl && link.url.startsWith(s.baseUrl) ? s.webUrl + link.url.slice(s.baseUrl.length) : link.url}`);
            console.log(`      ${link.what}; ${account}`);
        }
        console.log('');
    }
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const s = readState();

    // --demo without a name, or with one that is not on the list, lists the demos and starts nothing.
    let demos: SandboxDemo[] | null = null;
    if (args.includes('--demo')) {
        const name = args[args.indexOf('--demo') + 1];
        if (!name || name.startsWith('--')) { listDemos(); return; }
        demos = demosNamed(name);
        if (!demos) { console.log(`  no demo called "${name}".`); listDemos(); process.exitCode = 1; return; }
    }

    if (args.includes('--stop')) {
        if (!s) { console.log('  no sandbox on record.'); return; }
        if (s.mailPid) stopNode(s.mailPid);
        console.log(stopNode(s.pid)
            ? `  stopped the sandbox on :${s.port} (pid ${s.pid}). Its data is kept; \`pnpm sandbox\` brings it back.`
            : `  no process ${s.pid} to stop. Its data is kept at ${s.dbPath}.`);
        return;
    }

    if (args.includes('--status')) {
        if (!s) { console.log('  no sandbox on record. `pnpm sandbox` makes one.'); return; }
        const running = await upAndOurs(s);
        const word = running === 'ours' ? 'UP' : running === 'other' ? 'down (ANOTHER node answers on this port; `pnpm sandbox` starts yours on a free one)' : 'down';
        console.log(`  sandbox :${s.port}  ${word}  ${s.owners.length} owners, ${s.apps.length} apps, seeded ${s.seededAt.slice(0, 16).replace('T', ' ')}`);
        console.log(`  ${s.baseUrl}  ·  ${s.dbPath}`);
        return;
    }

    if (args.includes('--print')) {
        if (!s) { console.log('  no sandbox on record. `pnpm sandbox` makes one.'); return; }
        if (await upAndOurs(s) !== 'ours') { console.log(`  the sandbox on :${s.port} is down. \`pnpm sandbox\` brings it back.`); return; }
        BASE = s.baseUrl;
        for (const o of s.owners) o.token = await refreshOwnerToken(o);
        if (s.agent) s.agent.token = await agentToken(s.agent.gaii, s.agent.privateKey);
        writeState(s);
        report(s);
        return;
    }

    const state = await up(args.includes('--reset'));
    if (demos) await runDemos(state, demos);
}

await main();
