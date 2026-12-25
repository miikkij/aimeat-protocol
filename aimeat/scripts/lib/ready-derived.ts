/**
 * @file scripts/lib/ready-derived.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A rebase in pnpm ready that does not stop on a file a script computes. Two sessions
 *   that each re-stamp a skill review, or each change the feature list, change the same computed file,
 *   and git stops the rebase on it although no line anybody wrote collides. pnpm ready then refused
 *   finished work and the session rebased and resolved it by hand: on 2026-12-20 one session lost three
 *   runs of 20 to 30 minutes each to security/skill-reviews.json alone.
 *
 *   WHAT IS COMPUTED. security/skill-reviews.json (the review stamps, written by
 *   `pnpm check:skill-reviews --record <name>`) and public/data/everything.html, .json and .md (written
 *   by `pnpm build:everything` from docs/AIMEAT-Feature-List.md); src/services/ui-library/facts.generated.ts
 *   (written by `pnpm build:ui-library` from the pages and components); and the appended records MERGED
 *   (security/feature-list-reviews.json, security/it-adoption-reviews.json, public/changelog.json),
 *   merged three ways so both sides' entries stay. Beside them one thing in a file somebody wrote: a
 *   conflict that is only two sessions' new @version-history entries keeps both (scripts/lib/
 *   history-merge.ts). A conflict in anything else stops the rebase as before, and the caller refuses
 *   with that file's name.
 *
 *   HOW A STOP IS RESOLVED, and why it stays honest.
 *   - The reviews: main's file is kept, and the skills the replayed commit itself stamped are stamped
 *     again on the tree as it now stands. A stamp says "the person who changed this code read the skill
 *     against it"; the replayed commit's author read the skills it stamped, and main's authors read
 *     theirs. A skill neither side stamped keeps main's entry, and `check:skill-reviews`, which pnpm
 *     ready runs after the rebase, still refuses one whose watched code changed without a new reading.
 *   - The feature data: main's files are kept and the build writes them again from the feature list,
 *     which merged without a stop (a stop in the list itself is a source conflict and refuses).
 *   - The component facts: the same, from the merged pages, components and sheets, after every other file.
 *   - A commit whose whole change was a stamp main already had becomes empty, and is skipped.
 * @structure REVIEWS · EVERYTHING · FACTS · isDerived() · stampedReviews() · rebaseKeepingDerived() · scriptRunners()
 * @usage
 *   const notes = rebaseKeepingDerived({ git, ...scriptRunners(runScript) }, ['rebase', '-q', 'origin/main']);
 *   // throws as git did when a file that is not computed stops it; the rebase is then left open for the caller to abort
 * @version-history
 *   v1.3.0 — 2026-12-24 — The component library's facts are built again too: green runs of two sessions
 *     were refused over that file alone, because each had changed a page.
 *   v1.2.0 — 2026-12-24 — A conflict of only new @version-history entries keeps both sides' entries
 *     (scripts/lib/history-merge.ts; security review, item 45.7). The appended records are named from the root too,
 *     so the rebase of a session's own worktree, which runs in aimeat/, merges them as the batch does.
 *   v1.1.0 — 2026-12-20 — The feature list's and the IT package's review records and the change log are
 *     merged three ways (MERGED, scripts/lib/record-merge.ts): two sessions' entries both kept.
 *   v1.0.0 — 2026-12-20 — Initial (wish-pnpm-ready-ei-hylk-ty-t-laskettujen-tiedostojen-ristiriidast).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HISTORY_FILES, mergeHistoryConflicts } from './history-merge.js';
import { mergeRecordFile } from './record-merge.js';

/** The review stamps (scripts/check-skill-reviews.ts). Paths are from the repository's root, as git names them. */
export const REVIEWS = 'aimeat/security/skill-reviews.json';
/** What `pnpm build:everything` writes from docs/AIMEAT-Feature-List.md. */
export const EVERYTHING = ['aimeat/public/data/everything.html', 'aimeat/public/data/everything.json', 'aimeat/public/data/everything.md'];

/** What `pnpm build:ui-library` writes from the pages, the components and their sheets. */
export const FACTS = 'aimeat/src/services/ui-library/facts.generated.ts';

/** A rebase of a long chain stops at most once a commit; past this many stops something else is wrong. */
const MAX_STOPS = 200;

export interface DerivedDeps {
    /** Git in the repository being rebased; throws when git exits non-zero. */
    git: (...args: string[]) => string;
    /** Stamp these reviews again on the tree as it is (`pnpm check:skill-reviews --record <name>` each); throws on a failure. */
    recordReviews: (names: string[]) => void;
    /** Write public/data/everything.* again from the feature list (`pnpm build:everything`); throws on a failure. */
    buildEverything: () => void;
    /** Write the component library's facts again from the source (`pnpm build:ui-library`); throws on a failure. */
    buildUiLibrary: () => void;
}

/**
 * The records every session appends to and nobody edits by hand, merged three ways (scripts/lib/
 * record-merge.ts): the feature list's and the IT package's review records and the change log.
 */
export const MERGED = ['aimeat/security/feature-list-reviews.json', 'aimeat/security/it-adoption-reviews.json', 'aimeat/public/changelog.json'];

export const isDerived = (file: string): boolean => file === REVIEWS || file === FACTS || EVERYTHING.includes(file) || MERGED.includes(file);

/** The ledger's two maps keyed by review name. */
interface Ledger { skills?: Record<string, unknown>; fileDigests?: Record<string, unknown> }

/**
 * The reviews a commit stamped: every name whose entry or file digests differ between the ledger
 * before the commit and after it. Null for a side that has no ledger.
 */
export function stampedReviews(before: string | null, after: string | null): string[] {
    if (after === null) return [];
    const a = JSON.parse(after) as Ledger;
    const b = (before === null ? {} : JSON.parse(before)) as Ledger;
    const names = new Set<string>();
    for (const map of ['skills', 'fileDigests'] as const) {
        const now = a[map] ?? {};
        const was = b[map] ?? {};
        for (const name of Object.keys(now)) if (JSON.stringify(now[name]) !== JSON.stringify(was[name])) names.add(name);
    }
    // A review the commit removed is the commit's own edit of the ledger, not a stamp to make again.
    return [...names].filter(n => (a.skills ?? {})[n] !== undefined).sort();
}

const unmerged = (git: DerivedDeps['git']): string[] => git('diff', '--name-only', '--diff-filter=U').split('\n').map(s => s.trim()).filter(Boolean);
/**
 * A path from the repository's root as a pathspec that means the same from any folder: git reads a
 * plain pathspec from the folder it runs in, and a session's pnpm ready runs in aimeat/ (where
 * `aimeat/security/...` named nothing and the rebase stayed stopped).
 */
const top = (file: string): string => `:(top)${file}`;
const show = (git: DerivedDeps['git'], rev: string, file: string): string | null => {
    try { return git('show', `${rev}:${file}`); } catch { return null; } // the file is not in that commit
};

/**
 * The conflicted files somebody wrote, each with both sides' history entries kept; null when one of
 * them conflicts in anything but its @version-history. Reads the index and the marked files only.
 */
function historyOnly(deps: DerivedDeps, written: string[]): Map<string, string> | null {
    const merged = new Map<string, string>();
    if (written.length === 0) return merged;
    const root = deps.git('rev-parse', '--show-toplevel');
    for (const f of written) {
        // A side that deleted the file has no stage of its own, and there is nothing to merge line by line.
        const stages = deps.git('ls-files', '-u', '--', top(f));
        if (!HISTORY_FILES.test(f) || ![1, 2, 3].every(n => new RegExp(`\\s${n}\\t`).test(stages))) return null;
        deps.git('checkout', '--conflict=diff3', '--', top(f));
        const text = mergeHistoryConflicts(readFileSync(join(root, f), 'utf-8'));
        if (text === null) return null;
        merged.set(f, text);
    }
    return merged;
}

/** Resolve one stop whose every conflicted file is computed or conflicts in its history only. Returns what it did, for the log. */
function resolveStop(deps: DerivedDeps, conflicted: string[], history: Map<string, string>): string {
    const commit = deps.git('rev-parse', 'REBASE_HEAD');
    const did: string[] = [];
    if (conflicted.includes(REVIEWS)) {
        const names = stampedReviews(show(deps.git, `${commit}^`, REVIEWS), show(deps.git, commit, REVIEWS));
        // During a rebase "ours" is the side being rebased onto: main.
        deps.git('checkout', '--ours', '--', top(REVIEWS));
        if (names.length) deps.recordReviews(names);
        deps.git('add', '--', top(REVIEWS));
        did.push(`kept main's ${REVIEWS}${names.length ? ` and stamped again the reviews the commit stamped (${names.join(', ')})` : ''}`);
    }
    const feature = conflicted.filter(f => EVERYTHING.includes(f));
    if (feature.length) {
        deps.git('checkout', '--ours', '--', ...feature.map(top));
        deps.buildEverything();
        // Every file the build writes that git tracks (--full-name: from the root, wherever git runs);
        // `git add` refuses a path that matches nothing.
        const tracked = deps.git('ls-files', '--full-name', '--', ...EVERYTHING.map(top)).split('\n').map(s => s.trim()).filter(Boolean);
        deps.git('add', '--', ...tracked.map(top));
        did.push('wrote public/data/everything.* again from the feature list');
    }
    // The appended records: both sides' entries in one file (base, ours and theirs are the index stages
    // 1, 2 and 3); the checks that read them still compare each digest with the code.
    const merged = conflicted.filter(f => MERGED.includes(f));
    if (merged.length) {
        const root = deps.git('rev-parse', '--show-toplevel');
        for (const f of merged) {
            const stages = deps.git('ls-files', '-u', '--', top(f));
            const side = (n: number): string => (new RegExp(`\\s${n}\\t`).test(stages) ? deps.git('show', `:${n}:${f}`) : '');
            const text = mergeRecordFile(f, side(1), side(2), side(3));
            if (text === null) throw new Error(`${f} does not merge: one side does not parse`);
            writeFileSync(join(root, f), text, 'utf-8');
            deps.git('add', '--', top(f));
        }
        did.push(`merged both sides' entries in ${merged.join(', ')}`);
    }
    if (history.size) {
        const root = deps.git('rev-parse', '--show-toplevel');
        for (const [f, text] of history) {
            writeFileSync(join(root, f), text, 'utf-8');
            deps.git('add', '--', top(f));
        }
        did.push(`kept both sides' version history in ${[...history.keys()].join(', ')}`);
    }
    // Last: the build reads the components and their sheets, which must hold no conflict marks by now.
    if (conflicted.includes(FACTS)) {
        deps.git('checkout', '--ours', '--', top(FACTS));
        deps.buildUiLibrary();
        deps.git('add', '--', top(FACTS));
        did.push(`wrote ${FACTS} again from the source`);
    }
    return `commit ${commit.slice(0, 9)}: ${did.join('; ')}`;
}

/**
 * Run `args` (a git rebase), and when it stops only on computed files or on two sessions' version
 * history, resolve them and go on, as often as it stops. Returns one line per stop it resolved.
 * Throws the stopping error when anything else stops it, with the rebase left open: the caller
 * aborts it, as it did before.
 */
export function rebaseKeepingDerived(deps: DerivedDeps, args: string[]): string[] {
    const notes: string[] = [];
    try {
        deps.git(...args);
        return notes;
    } catch (first) {
        let stop: unknown = first;
        for (let i = 0; i < MAX_STOPS; i++) {
            const conflicted = unmerged(deps.git);
            // Stopped for another reason (no conflict to read), or on a file somebody wrote: the caller's.
            if (conflicted.length === 0) throw stop;
            const history = historyOnly(deps, conflicted.filter(f => !isDerived(f)));
            if (history === null) throw stop;
            notes.push(resolveStop(deps, conflicted, history));
            // Nothing left to commit: the commit's whole change was already on the other side.
            const staged = deps.git('diff', '--cached', '--name-only');
            try {
                deps.git('-c', 'core.editor=true', 'rebase', staged ? '--continue' : '--skip');
                return notes;
            } catch (next) {
                stop = next;
            }
        }
        throw stop;
    }
}

/**
 * The three scripts, run with `runScript(script, args)` in the package folder (aimeat/); a status that
 * is not 0 throws. `runScript` is the caller's: pnpm ready runs them without their output.
 */
export function scriptRunners(runScript: (script: string, args: string[]) => number | null): Pick<DerivedDeps, 'recordReviews' | 'buildEverything' | 'buildUiLibrary'> {
    const must = (script: string, args: string[]): void => {
        const status = runScript(script, args);
        if (status !== 0) throw new Error(`${script} ${args.join(' ')} exited ${status}`);
    };
    return {
        recordReviews: (names) => { for (const n of names) must('scripts/check-skill-reviews.ts', ['--record', n]); },
        buildEverything: () => must('scripts/build-everything.ts', []),
        buildUiLibrary: () => must('scripts/build-ui-library.ts', []),
    };
}
