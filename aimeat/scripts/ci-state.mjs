#!/usr/bin/env node
/**
 * @file scripts/ci-state.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Prints main's CI state and the nightly sweep's state, and decides whether a push may
 *   go on top of a red CI.
 *
 *   WHY. CI on main was red for eleven days and 236 runs, across a release, and nobody was told:
 *   the rule is not to wait for GitHub, and nothing local read its answer (QA audit P2-01, P4-01,
 *   P8-01). The nightly sweep was red seven nights in a row the same way (P2-03). This prints both
 *   where a session and a person already look: the session-start hook, `pnpm gate`, `git push`.
 *
 *   A PUSH ON A RED CI NEEDS A NAMED REASON (--push-check). When the newest finished CI run on main
 *   is red, a push has to say why it goes on top of it: a `Red-CI: <reason>` trailer in one of the
 *   commits it pushes (kept in history), or AIMEAT_RED_CI_REASON for this one push. An agent
 *   session (CLAUDECODE=1 or AIMEAT_SESSION set, lib/session-env.mjs) is refused without one; a person's push gets the same message as a
 *   warning and goes on, because a refusal from a hook is easy to miss in VS Code and broke the
 *   developer's Sync Changes once already (2026-09-05). AIMEAT_RED_CI_REFUSE=all refuses for
 *   everybody. An unknown state (offline, GitHub down) never refuses.
 *
 *   A RED SOMEBODY ELSE MADE DOES NOT STOP A TESTED PUSH (2026-12-20). `pnpm ready` pushes with
 *   AIMEAT_READY_GREEN=1 after its own run was green. When the commits that turned CI red (from the
 *   last green run to the red one) carry none of the Session: names of the commits being pushed, the
 *   push goes on and says whose commits are red; the red state is still printed here, at session
 *   start and in the gate plan. A red the pushing sessions made, a red whose start is unknown, a
 *   pushed commit with no Session: name, or a push outside pnpm ready, still needs its reason (Jouni,
 *   2026-12-20: a session waited eight minutes per run for another session's red).
 * @usage
 *   node scripts/ci-state.mjs                         # the state, cached up to 10 minutes
 *   node scripts/ci-state.mjs --max-age=0             # read GitHub now
 *   node scripts/ci-state.mjs --json
 *   node scripts/ci-state.mjs --push-check --range=origin/main..HEAD   # the pre-push hook
 * @version-history
 *   v1.0.0 -- 2026-10-16 -- Initial (QA audit W07: P2-01, P4-01, P8-01, P2-03).
 *   v1.1.0 -- 2026-11-15 -- A session is also one with AIMEAT_SESSION set (isAgentSession).
 *   v1.2.0 -- 2026-12-20 -- A push from a green pnpm ready run goes on over a red other sessions made
 *     (redFromOthers).
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAgentSession } from './lib/session-env.mjs';
import { describeState, readCiState } from './lib/ci-runs.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** The reasons a push names for going on top of a red CI: commit trailers, then the environment. */
function namedReasons(range) {
    const reasons = [];
    if (range) {
        try {
            const out = execFileSync('git', ['log', '--format=%(trailers:key=Red-CI,valueonly,separator=%x1f)', range], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            for (const line of out.split('\n')) for (const v of line.split('\x1f')) if (v.trim()) reasons.push(v.trim());
        } catch { /* an unreadable range names no reason; the environment still may */ }
    }
    if (process.env.AIMEAT_RED_CI_REASON?.trim()) reasons.push(process.env.AIMEAT_RED_CI_REASON.trim());
    return reasons;
}

/** The Session: names of the commits in a git range; null when git cannot read the range. */
function sessionsIn(range) {
    try {
        const out = execFileSync('git', ['log', '--format=%(trailers:key=Session,valueonly,separator=%x1f)%x1e', range], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        const perCommit = out.split('\x1e').map(s => s.trim()).filter((s, i, all) => s || i < all.length - 1);
        return perCommit.map(c => c.split('\x1f').map(v => v.trim()).filter(Boolean));
    } catch (e) {
        console.error(`[pre-push] could not read the commits ${range}: ${e instanceof Error ? e.message : String(e)}`);
        return null;
    }
}

/**
 * Whether the red CI comes only from commits the pushing sessions did not make. Answers the names
 * on the red commits when it does, null when it does not or cannot be told.
 */
export function redFromOthers(pushed, red) {
    if (!pushed || !red || pushed.length === 0 || red.length === 0) return null;
    if (pushed.some(names => names.length === 0)) return null;
    const mine = new Set(pushed.flat());
    if (red.some(names => names.some(n => mine.has(n)))) return null;
    const who = [...new Set(red.flat())];
    return who.length ? who.join(', ') : "commits with no session name (a person's)";
}

async function main() {
    const maxAgeSec = flag('max-age');
    const pushCheck = args.includes('--push-check');
    // A push decides on a fresh answer; a session start or a gate plan is fine with ten minutes.
    const maxAgeMs = maxAgeSec !== undefined ? Number(maxAgeSec) * 1000 : pushCheck ? 120_000 : 600_000;
    const state = await readCiState({ maxAgeMs });

    if (args.includes('--json')) {
        console.log(JSON.stringify(state, null, 2));
        return;
    }
    if (!pushCheck) {
        for (const line of describeState(state)) console.log(line);
        return;
    }

    if (state.ci?.state !== 'red') return;
    const reasons = namedReasons(flag('range'));
    const lines = describeState(state).filter(l => !l.startsWith('Nightly'));
    if (reasons.length > 0) {
        console.error(`[pre-push] CI on main is red, and this push names its reason: ${reasons.join(' | ')}`);
        return;
    }
    const range = flag('range');
    if (process.env.AIMEAT_READY_GREEN === '1' && range && state.ci.greenSha && state.ci.sha) {
        const others = redFromOthers(sessionsIn(range), sessionsIn(`${state.ci.greenSha}..${state.ci.sha}`));
        if (others) {
            console.error(`[pre-push] CI on main is red from commits this push did not make (${others}); the push goes on, because its pnpm ready run was green.`);
            for (const l of lines) console.error(`  ${l}`);
            return;
        }
    }
    const session = isAgentSession();
    const refuse = session || process.env.AIMEAT_RED_CI_REFUSE === 'all';
    console.error(`[pre-push] ${refuse ? 'refused' : 'warning'}: CI on main is red, and this push names no reason for going on top of it.`);
    for (const l of lines) console.error(`  ${l}`);
    console.error('  Name the reason in a commit trailer, which stays in history:  Red-CI: fixes the unit job');
    console.error('  or for this one push:  AIMEAT_RED_CI_REASON="<why this push cannot wait>" git push');
    if (refuse) process.exit(1);
}

// Run as a script only, so a test can import redFromOthers.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((e) => {
        // A state reader that breaks must not stop a push or a session start: say so and go on.
        console.error(`ci-state: ${e instanceof Error ? e.message : String(e)}`);
    });
}
