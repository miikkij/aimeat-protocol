/**
 * @file scripts/check-suite-ports.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An E2E suite writes its own fixed ports in 28000-29999 and nowhere else, and no two
 *   suites write down the same one.
 *
 *   WHY THIS IS A GATE. A suite that boots a node of its own checks that something ANSWERS at its
 *   port. It cannot tell its own node from a node another suite left behind, so a shared port is a
 *   red run that reads exactly like a regression: assertions against the wrong database, or a boot
 *   that hangs because the port is held. The runner already had that sentence written down twice —
 *   incident 2026-09-05-port-40262-app-origin, and the comment on its port in
 *   e2e-federation-relay-claim.ts saying a port was "checked against every other suite before it
 *   was picked". Nothing checked it, so by 2026-09-09 nine ports were shared by twenty-five suites,
 *   and the nightly sweep had a different red suite every night: e2e-sse, e2e-presence and
 *   e2e-federation-policy each shared theirs with two others. All three said "fetch failed" and all
 *   three passed alone.
 *
 *   WHY THE BAND. Until 2026-10-27 the suites' ports were 40000-41999, the range the claims board
 *   hands out to sessions ("from 40251 up") for whatever they run: an E2E base port, an app's local
 *   server, a sandbox node. The runners lock a suite's ports among themselves (scripts/lib/e2e-ports.ts),
 *   but a claim is not a runner, so on 2026-10-27 a session holding 40672 refused e2e-secrets with
 *   EADDRINUSE before its first test, with nothing wrong in the change under test. 28000-29999 is
 *   below the board's floor (it refuses a port under 40251), above the lane ports (20000-27999),
 *   below the suitePort blocks (30100-32699, test/helpers/free-port.ts) and below the ranges the
 *   systems hand out by themselves (Linux from 32768, Windows from 49152). Nothing else binds there.
 *
 *   WHY NOT FROM 32768, AND WHY NOT A PORT ASKED OF THE SYSTEM (moved here from docs/pitfalls.md §105
 *   on 2026-11-21). Linux gives every outgoing TCP connection a local port from 32768 to 60999, a
 *   Postgres pool socket included, and picks them from a start derived from the address, so the same
 *   numbers come up night after night: on the Postgres sweeps of 2026-09-30 and 2026-10-02 a suite's
 *   own node on 41104 got EADDRINUSE, on that backend only. Asking the system for a free port instead
 *   (listen(0), read it, close, start the node on it) lost a race on 2026-10-08: the node boots for
 *   seconds after the probe closes, another suite's stub got the same number from its own listen(0),
 *   and e2e-capabilities talked to a stub that answers {"ok":true} to everything. A node a suite
 *   starts listens below 32768 (suitePort() in test/helpers/free-port.ts, or a fixed port in the
 *   band); this gate cannot see a port asked of the system at run time, so that race stays the
 *   author's to avoid. The tell: EADDRINUSE on a number no file names, on one backend's sweep only,
 *   or a spawned node's assertions answered by something that is not a node.
 *
 *   WHAT COUNTS. A port number in code, in test/*.ts. Comments and doc blocks are skipped, because
 *   they name ports on purpose. Three findings:
 *   - `outside-band`: a number in 40000-41999 in code, other than the runner's default base port
 *     (40251) and the dev server's (40050), which a suite names without claiming. That is the range
 *     the board hands out; a suite's port belongs in 28000-29999.
 *   - `shared`: a port in 28000-29999 that more than one suite writes down or declares as another
 *     constant plus a number (`const SMTP_PORT = PORT + 1`), unless SHARED names it with the reason.
 *     There is exactly one: the fake connection provider several suites point at, which IS one service.
 *   - `computed`: a port made of another one plus a thousand or more (`RUNNER_PORT + 7001`). The sum
 *     leaves the band the first port is in, no number in the file shows where it lands, and neither
 *     the lock nor the two findings above can see it.
 * @structure portsPerSuite() · outsideBand() · computedPorts() · clashes()
 * @usage cd aimeat && pnpm check:suite-ports
 * @version-history
 *   v2.2.0 — 2026-12-24 — A port computed as another plus a thousand or more is refused. Three usage
 *     watch suites had the runner's port plus 7000 to 7002, which Linux hands out by itself, and the
 *     nightly on PostgreSQL found 47252 held.
 *   v2.1.0 — 2026-12-22 — A port declared as another plus a number counts. Two clashes stood unseen:
 *     28303 (e2e-chat-agent, e2e-email-graph) and 28455 (e2e-magic-link-return, e2e-sign-in-policy).
 *   v2.0.0 — 2026-10-27 — The band moves to 28000-29999 and a fixed port in 40000-41999 is refused:
 *     every suite's ports moved down 12000, out of the range the claims board hands out.
 *   v1.0.0 — 2026-09-09 — Initial, with the nine clashes it found separated onto their own ports.
 *   2026-11-28 — The suitePort blocks start at 30100 (test/helpers/free-port.ts v2.1.0). No code change.
 *   2026-11-21 — The header carries why a suite's port sits below 32768 and is not asked of the
 *     system (docs/pitfalls.md §105, deleted). No code change.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixedSuitePorts } from './lib/e2e-ports.js';

const TEST_DIR = join(process.cwd(), 'test');

/** The runner's default base port and the dev server's: naming one is not claiming one. */
const NOT_A_CLAIM = new Set([40050, 40251]);

/** Ports several suites point at ON PURPOSE, because they are one service. */
const SHARED: Record<number, string> = {
    28388: 'the fake connection provider (run-e2e-server.ts pins it, e2e-connections and '
        + 'e2e-core-jobs point at the same one) — one service, not two nodes',
};

/** Each suite's code lines, comments and doc blocks left out. */
function codeLines(file: string): string[] {
    return readFileSync(join(TEST_DIR, file), 'utf-8').split(/\r?\n/).filter(line => {
        const trimmed = line.trim();
        return !(trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*'));
    });
}

const SUITES = readdirSync(TEST_DIR).filter(f => f.endsWith('.ts'));

function portsPerSuite(): Map<string, Set<number>> {
    const out = new Map<string, Set<number>>();
    for (const file of SUITES) {
        const ports = new Set(fixedSuitePorts(codeLines(file).join('\n')));
        if (ports.size > 0) out.set(file, ports);
    }
    return out;
}

/** Suite and port for every fixed port written in the range the board hands out. */
function outsideBand(): Array<[string, number]> {
    const out: Array<[string, number]> = [];
    for (const file of SUITES) {
        const seen = new Set<number>();
        for (const line of codeLines(file)) {
            // 40000-41999, not 40xxx: the two allowlist suites once had nodes in 41000-41199.
            for (const m of line.matchAll(/\b(4[01][0-9]{3})\b/g)) {
                const port = Number(m[1]);
                if (!NOT_A_CLAIM.has(port) && !seen.has(port)) { seen.add(port); out.push([file, port]); }
            }
        }
    }
    return out;
}

/** Suite and expression for every port computed as another port plus a thousand or more. */
function computedPorts(): Array<[string, string]> {
    return SUITES.flatMap(file => codeLines(file).flatMap(line =>
        [...line.matchAll(/\b\w*port\w*\)*\s*\+\s*\d{4,}\b/gi)].map((m): [string, string] => [file, m[0]])));
}

function clashes(): Map<number, string[]> {
    const byPort = new Map<number, string[]>();
    for (const [suite, ports] of portsPerSuite()) {
        for (const port of ports) byPort.set(port, [...(byPort.get(port) ?? []), suite]);
    }
    return new Map([...byPort].filter(([port, suites]) => suites.length > 1 && !(port in SHARED)).sort());
}

const outside = outsideBand();
const computed = computedPorts();
const found = clashes();
const suiteCount = portsPerSuite().size;

if (outside.length === 0 && computed.length === 0 && found.size === 0) {
    console.log(`\n  ✓ every fixed port is in 28000-29999 and one suite's own (${suiteCount} suites write one down, `
        + `${Object.keys(SHARED).length} shared on purpose)\n`);
    process.exit(0);
}

if (outside.length > 0) {
    console.error('\n  Fixed ports in 40000-41999, the range the claims board hands out\n');
    for (const [suite, port] of outside) console.error(`    ${port}  ${suite}`);
    console.error(`\n  ✖ ${outside.length} port(s) a session's claim can hold while the suite runs, which`);
    console.error('    refuses the suite with EADDRINUSE. Write it in 28000-29999 (the same number less');
    console.error('    12000 is the usual move), or use suitePort() when it must vary by lane.\n');
}
if (computed.length > 0) {
    console.error('\n  Ports computed as another port plus a thousand or more\n');
    for (const [suite, expression] of computed) console.error(`    ${expression}  ${suite}`);
    console.error(`\n  ✖ ${computed.length} port(s) that land outside the suites' band, where the system hands`);
    console.error('    ports out by itself and no lock covers them. Write a free port in 28000-29999, or');
    console.error('    use suitePort() when it must vary by lane.\n');
}
if (found.size > 0) {
    console.error('\n  Ports that more than one suite writes down\n');
    for (const [port, suites] of found) console.error(`    ${port}  ${suites.join('  ')}`);
    console.error(`\n  ✖ ${found.size} shared port(s). A suite that boots its own node cannot tell it`);
    console.error('    from another suite\'s, so this is a red run that looks like a regression.');
    console.error('    Give one of them a free port in 28000-29999, or add it to SHARED in');
    console.error('    scripts/check-suite-ports.ts with the reason it is one service.\n');
}
process.exit(1);
