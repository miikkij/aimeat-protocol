/**
 * @file scripts/e2e-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The E2E suites that most probably find an error in the change within two minutes, and with
 *   --run those suites, once. It is how a session finds the suites of its area while it works; the choice
 *   itself is in scripts/lib/e2e-reach.ts.
 *
 *   Without --run it prints the choice and starts nothing. With it the suites run on this worktree's test
 *   port: on PostgreSQL, on SQLite too for a change under src/storage/, and on SQLite alone where there is
 *   no .env.test.postgres-kysely. A suite that was green on the same change does not run again
 *   (scripts/lib/suite-green.ts). `pnpm ready` runs no suite, so these are the last ones before main.
 * @usage
 *   cd aimeat && pnpm test:e2e:reach           # since origin/main: the names, and nothing runs
 *   cd aimeat && pnpm test:e2e:reach --run     # run them
 *   cd aimeat && pnpm test:e2e:reach HEAD~1    # the change since another commit
 * @version-history
 *   v1.1.0 — 2026-12-25 — The choice has a time limit of two minutes, and the command says how long it takes.
 *   v1.0.0 — 2026-12-25 — Initial; it takes the place of the suite choice of pnpm gate and of pnpm ready's batch.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { backendsFor, LANES, planReach, suiteArgs, type Backend } from './lib/e2e-reach.js';
import { greenRecordHere, greenSuites, withoutGreen } from './lib/suite-green.js';

const say = (line: string): void => console.log(`[e2e:reach] ${line}`);
const args = process.argv.slice(2);
const unknown = args.filter(a => a.startsWith('-') && a !== '--run');
if (unknown.length) {
    console.error(`✖ test:e2e:reach does not know ${unknown.join(' ')}. It takes a git ref and --run.`);
    process.exit(1);
}
const ref = args.find(a => !a.startsWith('-')) ?? 'origin/main';
const aimeat = process.cwd();
const envFile = (backend: Backend): string => `.env.test.${backend === 'postgres' ? 'postgres-kysely' : 'sqlite'}`;

const plan = planReach(aimeat, ref);
say(`the change since ${ref}: ${plan.changed} file(s) in aimeat/. ${plan.note}.`);
if (plan.own.length) say(`its own suites: ${plan.own.join(', ')}`);
if (plan.unproven.length) say(`no suite is known to reach ${plan.unproven.slice(0, 5).join(', ')}${plan.unproven.length > 5 ? ` and ${plan.unproven.length - 5} more` : ''}: name one yourself with --test=<suite>, or write it.`);
if (plan.slow.length) say(`over two minutes each, so left to the run on main every three hours: ${plan.slow.join(', ')}.`);
if (!plan.run.length) {
    say('no suite to run.');
    process.exit(0);
}
say(`${plan.run.length} suite(s), about ${Math.ceil(plan.seconds / 6) / 10} min${plan.left ? `; ${plan.left} more reach it, and main runs them every three hours` : ''}: ${plan.run.join(', ')}`);

const backends = backendsFor(plan.storage, existsSync(path.join(aimeat, envFile('postgres'))));
if (!args.includes('--run')) {
    say(`nothing was run. pnpm test:e2e:reach --run runs them on ${backends.map(b => (b === 'postgres' ? 'PostgreSQL' : 'SQLite')).join(' and ')}.`);
    process.exit(0);
}

const here = greenRecordHere(aimeat);
const green = greenSuites(here?.stateDir ?? '', here?.key ?? null);
const red: Backend[] = [];
for (const backend of backends) {
    if (!existsSync(path.join(aimeat, envFile(backend)))) {
        console.error(`✖ ${envFile(backend)} is missing: AIMEAT_E2E_PORT=<your port> pnpm test:env:init writes it.`);
        process.exit(1);
    }
    const open = withoutGreen(plan.run, green, backend, plan.storage);
    if (open.length < plan.run.length) say(`${plan.run.length - open.length} suite(s) were green on this same change and do not run again.`);
    if (!open.length) continue;
    const list = path.join(mkdtempSync(path.join(tmpdir(), 'aimeat-e2e-reach-')), 'suites.txt');
    const names = suiteArgs(open, list, text => writeFileSync(list, text));
    const r = spawnSync(process.execPath, [`--env-file=${envFile(backend)}`, '--import', 'tsx', 'test/run-e2e-ci.ts', ...names, `--workers=${LANES}`, '--retry-red', '--stop-on-lost-lane'], { cwd: aimeat, stdio: 'inherit' });
    if (r.status !== 0) red.push(backend);
}
if (red.length) {
    console.error(`✖ red on ${red.join(' and ')}. Fix it, and run only the red suites again: node --env-file=${envFile(red[0]!)} --import tsx test/run-e2e-ci.ts --test=<suite>`);
    process.exit(1);
}
