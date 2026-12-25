/**
 * @file test/run-browser-paths.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Runs the browser paths (test/browser/*.spec.ts): the main things a person does on a node,
 *   each driven through the real pages in Chromium to the step that delivers. The runner starts a node of
 *   its own on an empty SQLite database, registers its operator, runs Playwright against it and stops it.
 *
 *   THE NODE. The E2E runner's pinned environment (run-e2e-server.ts pinnedEnv), with what a browser
 *   needs and what production runs: the web address is `aimeat.localhost`, apps run on
 *   `apps.aimeat.localhost`, anonymous mode is off, and an agent starts with the shipped permissions.
 *   Test money is on, because one path buys something.
 *
 *   WHAT MAKES IT RED. A failed path; a path that did not run (skipped, or no path found); a path that
 *   passed only on a second try, which the config does not give. The result is read from Playwright's own
 *   report file, so an exit code alone never makes the run green.
 * @structure nodeEnv() · startNode() · runPaths() · verdict() · main()
 * @usage
 *   cd aimeat && pnpm test:browser                       # every path
 *   pnpm test:browser sign-in organism                   # the spec files whose name contains a word
 *   pnpm test:browser --serve                            # the node alone, to look at pages while writing a path
 *   A failure's screenshot and trace are in test-results/browser/ (`pnpm exec playwright show-trace <zip>`).
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial, in place of run-playwright-ci.ts and the spec suite it ran.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pinnedEnv } from './run-e2e-server.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { registerOwner } from './helpers/owner-login.js';
import { requirePortFree, waitForExit } from './helpers/runner-ports.js';
import { waitForServer } from './helpers/wait-for-server.js';

const PORT = process.env.AIMEAT_PORT ?? '40251';
/** The address Node calls. Node does not resolve `aimeat.localhost` on every system. */
const API = `http://localhost:${PORT}`;
/** The address the browser opens. Chromium resolves every `*.localhost` name to this machine. */
const WEB = `http://aimeat.localhost:${PORT}`;
const OUT = resolve('test-results', 'browser');
const REPORT = join(OUT, 'report.json');

function nodeEnv(dbPath: string): NodeJS.ProcessEnv {
    return {
        ...process.env,
        ...pinnedEnv({ port: PORT, baseUrl: WEB, dbType: 'sqlite', dbPath, dbUrl: '', external: false }),
        AIMEAT_ANONYMOUS: 'false',
        AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR: 'false',
        AIMEAT_DEFAULT_AGENT_SCOPES: '',
        AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_APP_HOST: 'apps.aimeat.localhost',
        AIMEAT_PAGE_HOST: 'pages.aimeat.localhost',
    };
}

async function startNode(dbPath: string): Promise<ChildProcess> {
    await requirePortFree(Number(PORT), 5_000, 'before the browser paths');
    const child = spawn(process.execPath, [...nodeEntryArgs(), 'start', '--db', 'sqlite', '--db-path', dbPath], {
        env: nodeEnv(dbPath), stdio: ['ignore', 'pipe', 'pipe'],
    });
    return waitForServer(child, API, { label: 'the node of the browser paths' });
}

async function stopNode(child: ChildProcess): Promise<void> {
    child.kill('SIGTERM');
    if (!await waitForExit(child, 10_000)) child.kill('SIGKILL');
    await waitForExit(child, 5_000);
}

/** Playwright's own runner, started as a file: no shell, so a word from the command line stays a word. */
function runPaths(words: string[], operator: { name: string; password: string }): Promise<number> {
    const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
    return new Promise((done, fail) => {
        const child = spawn(process.execPath, [cli, 'test', '-c', 'test/browser/playwright.config.ts', ...words], {
            stdio: 'inherit',
            env: {
                ...process.env, BROWSER_API: API, BROWSER_WEB: WEB, BROWSER_OUT: OUT, BROWSER_REPORT: REPORT,
                BROWSER_OPERATOR: operator.name, BROWSER_OPERATOR_PASSWORD: operator.password,
            },
        });
        child.on('error', fail);
        child.on('close', code => done(code ?? 1));
    });
}

interface ReportSuite { specs?: { title: string; ok: boolean }[]; suites?: ReportSuite[] }
interface PathReport { suites?: ReportSuite[]; stats?: { expected?: number; skipped?: number; unexpected?: number; flaky?: number; duration?: number } }

/** The titles of the paths that are not ok, for the annotation the nightly's issue copies. */
const redTitles = (suites: ReportSuite[] = []): string[] =>
    suites.flatMap(s => [...(s.specs ?? []).filter(p => !p.ok).map(p => p.title), ...redTitles(s.suites)]);

/** Read what ran from Playwright's report. Anything but "at least one path, and every one passed" is red. */
function verdict(exitCode: number): { ok: boolean; line: string; red: string[] } {
    if (!existsSync(REPORT)) return { ok: false, line: `no report at ${REPORT}: no path ran`, red: [] };
    const { stats = {}, suites } = JSON.parse(readFileSync(REPORT, 'utf8')) as PathReport;
    const { expected = 0, skipped = 0, unexpected = 0, flaky = 0, duration = 0 } = stats;
    const line = `${expected} passed, ${unexpected} failed, ${flaky} passed on a retry, ${skipped} skipped, ${(duration / 1000).toFixed(1)} s`;
    return { ok: exitCode === 0 && expected > 0 && unexpected + skipped + flaky === 0, line: expected + unexpected + flaky === 0 ? `no path ran (${line})` : line, red: redTitles(suites) };
}

async function main(): Promise<void> {
    const args = process.argv.slice(2).filter(a => a !== '--');
    const serve = args.includes('--serve');
    rmSync(OUT, { recursive: true, force: true });
    const dir = mkdtempSync(join(tmpdir(), 'aimeat-browser-'));
    const node = await startNode(join(dir, 'node.db'));
    try {
        // The first account on a node becomes its operator, and no later one does.
        const operator = await registerOwner(API, 'operator-alice');
        console.log(`The node answers at ${WEB}. Operator: ${operator.name}`);
        if (serve) {
            console.log(`Password: ${operator.password}. Ctrl+C stops the node.`);
            await waitForExit(node, 2 ** 31 - 1);
            return;
        }
        const result = verdict(await runPaths(args, operator));
        console.log(`\nBrowser paths: ${result.line}`);
        if (!result.ok) {
            process.exitCode = 1;
            if (process.env.GITHUB_ACTIONS) console.log(`::error title=Browser paths::${[result.line, ...result.red].join('%0A')}`);
        }
    } finally {
        await stopNode(node);
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

main().catch((err: unknown) => { console.error(err); process.exitCode = 1; });
