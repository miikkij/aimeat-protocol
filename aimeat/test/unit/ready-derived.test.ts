/**
 * @file test/unit/ready-derived.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description pnpm ready builds its candidate through a stop on a computed file
 *   (scripts/lib/ready-derived.ts, scripts/lib/ready-batch.ts buildCandidate), proven on real git
 *   repositories: a bare origin and one clone, as in test/unit/ready-batch.test.ts. The review script
 *   and the feature build are stand-ins that write the same files the real ones do.
 *
 *   FAIL FIRST, 2026-12-20: on the code before the change the three runBatch cases that should land
 *   refused the second session with "its commits do not apply on main as it is now: conflict in
 *   aimeat/security/skill-reviews.json" (or everything.json). The source-conflict case refused before
 *   and after, and still names the source file. The package-folder case was red on the first version
 *   of the module ("git checkout --ours -- aimeat/security/skill-reviews.json" failed from aimeat/),
 *   which is how the first real pnpm ready that used it left the session's worktree off main.
 * @version-history
 *   2026-12-24 — Two sessions that each change the component facts both land; the case was refused with
 *     "conflict in aimeat/src/services/ui-library/facts.generated.ts" on the code before.
 *   2026-12-24 — Two sessions' new @version-history entries in one file both stay (security review, item 45.7);
 *     the case was refused with "conflict in aimeat/src/h.ts" on the code before.
 *   2026-12-20 — Initial (wish-pnpm-ready-ei-hylk-ty-t-laskettujen-tiedostojen-ristiriidast).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runBatch, type BatchDeps } from '../../scripts/lib/ready-batch.js';
import { EVERYTHING, FACTS, MERGED, REVIEWS,rebaseKeepingDerived, stampedReviews } from '../../scripts/lib/ready-derived.js';
import type { QueueEntry, Verdict } from '../../scripts/lib/ready-queue.js';

const scratch = mkdtempSync(join(tmpdir(), 'aimeat-ready-derived-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const run = (cwd: string, ...args: string[]): string => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_EDITOR: 'true', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' },
}).trim();

/** A ledger in the shape check-skill-reviews.ts writes: two maps, pretty-printed. */
const ledger = (stamps: Record<string, string>): string => {
    const skills: Record<string, unknown> = {};
    const fileDigests: Record<string, unknown> = {};
    for (const [name, digest] of Object.entries(stamps)) {
        skills[name] = { reviewedOn: '2026-12-01', watches: ['aimeat/src/x.ts'], digest };
        fileDigests[name] = { 'aimeat/src/x.ts': digest };
    }
    return `${JSON.stringify({ about: 'test', skills, fileDigests }, null, 2)}\n`;
};
const BASE_LEDGER = { 'agent:gatekeeper': 'g0', 'node:alpha': 'a0', 'node:beta': 'b0', 'project:security-audit': 's0' };
const feature = (rows: string[]): Record<string, string> => ({
    'docs/AIMEAT-Feature-List.md': `# Features\n\n${rows.map(r => `- ${r}`).join('\n\n\n\n\n')}\n`,
    [EVERYTHING[1]]: `${JSON.stringify({ rows })}\n`,
});

let labs = 0;
function lab() {
    const root = join(scratch, `lab-${++labs}`);
    const origin = join(root, 'origin.git');
    const repo = join(root, 'repo');
    mkdirSync(origin, { recursive: true });
    run(origin, 'init', '-q', '--bare', '--initial-branch=main');
    run(root, 'clone', '-q', origin, 'repo');
    run(repo, 'config', 'core.hooksPath', join(root, 'no-hooks'));
    run(repo, 'config', 'core.autocrlf', 'false');
    const git = (...args: string[]): string => run(repo, ...args);
    const write = (files: Record<string, string>): void => {
        for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); }
    };
    const commit = (files: Record<string, string>, message: string): string => {
        write(files);
        git('add', '-A');
        git('commit', '-q', '-m', message);
        return git('rev-parse', 'HEAD');
    };
    git('checkout', '-q', '-b', 'main');
    commit({ [REVIEWS]: ledger(BASE_LEDGER), ...feature(['one', 'two']), 'aimeat/src/x.ts': 'x\n' }, 'base');
    git('push', '-q', 'origin', 'main');
    const start = git('rev-parse', 'HEAD');

    /** What the stand-in scripts were asked to do. */
    const recorded: string[][] = [];
    let builds = 0;
    /** The review script: today's stamp for each name, its digest taken from the tree as it stands. */
    const recordReviews = (names: string[]): void => {
        recorded.push(names);
        const l = JSON.parse(readFileSync(join(repo, REVIEWS), 'utf-8'));
        const digest = `on:${readFileSync(join(repo, 'aimeat/src/x.ts'), 'utf-8').trim()}`;
        for (const n of names) { l.skills[n] = { ...l.skills[n], reviewedOn: '2026-12-20', digest }; l.fileDigests[n] = { 'aimeat/src/x.ts': digest }; }
        writeFileSync(join(repo, REVIEWS), `${JSON.stringify(l, null, 2)}\n`);
    };
    /** The feature build: everything.json from the bullets of the feature list. */
    const buildEverything = (): void => {
        builds += 1;
        const rows = readFileSync(join(repo, 'docs/AIMEAT-Feature-List.md'), 'utf-8').split('\n').filter(l => l.startsWith('- ')).map(l => l.slice(2));
        writeFileSync(join(repo, EVERYTHING[1]), `${JSON.stringify({ rows })}\n`);
    };

    /** The component library's build: which pages there are, read from the tree as it stands. */
    const buildUiLibrary = (): void => {
        writeFileSync(join(repo, FACTS), `export const usedBy = ${JSON.stringify(readdirSync(join(repo, 'aimeat/public/views')).sort())};\n`);
    };

    let asked = 0;
    return {
        repo, git, recorded, builds: () => builds,
        /** A session's commits on main as it was at the start, each `files` one commit. */
        session: (name: string, ...commits: Array<Record<string, string>>): QueueEntry => {
            git('checkout', '-q', '-f', '--detach', start);
            let sha = start;
            for (const files of commits) sha = commit(files, `work of ${name}`);
            asked += 1;
            return { id: `${name}-${asked}`, session: name, worktree: `/w/${name}/aimeat`, sha, at: new Date(Date.UTC(2026, 11, 20, 10, 0, asked)).toISOString(), pid: process.pid, flags: { full: false, fresh: false, noChecks: false, noMerge: false } };
        },
        read: (rev: string, file: string): string => git('show', `${rev}:${file}`),
        deps: (): BatchDeps => ({
            git,
            rebase: (args) => rebaseKeepingDerived({ git, recordReviews, buildEverything, buildUiLibrary }, args),
            log: () => undefined,
            logFile: null,
            fetchMain: () => { git('fetch', '-q', 'origin', 'main'); return git('rev-parse', 'origin/main'); },
            checkout: async (c) => { git('checkout', '-q', '-f', '--detach', c); },
            plan: async () => [],
            push: async (tip) => { git('checkout', '-q', '-f', '--detach', tip); git('push', '-q', 'origin', 'HEAD:main'); return { ok: true, main: tip }; },
        }),
    };
}

const statusOf = (v: Map<string, Verdict>, e: QueueEntry): string => v.get(e.id)?.status ?? 'none';
const reasonOf = (v: Map<string, Verdict>, e: QueueEntry): string => { const x = v.get(e.id); return x?.status === 'refused' ? x.reason : ''; };

describe('stampedReviews', () => {
    it('names every review whose entry or file digests the commit changed, and none it removed', () => {
        const before = ledger(BASE_LEDGER);
        const after = ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g1', 'node:new': 'n1' });
        expect(stampedReviews(before, after)).toEqual(['agent:gatekeeper', 'node:new']);
        const removed = ledger({ 'agent:gatekeeper': 'g0', 'node:alpha': 'a0', 'node:beta': 'b0' });
        expect(stampedReviews(before, removed)).toEqual([]);
        expect(stampedReviews(null, ledger({ 'node:alpha': 'a0' }))).toEqual(['node:alpha']);
    });
});

describe('a batch goes through a stop on a computed file', { timeout: 120_000 }, () => {
    it('two sessions that stamp the same review both land, and the stamps are made on the merged tree', async () => {
        const l = lab();
        const alice = l.session('cc-alice-a', { 'aimeat/src/alice.ts': 'a\n', [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-alice', 'node:alpha': 'a-alice' }) });
        const bob = l.session('cc-bob-b', { 'aimeat/src/bob.ts': 'b\n', [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-bob', 'node:beta': 'b-bob' }) });
        const v = await runBatch(l.deps(), [alice, bob], 'batch-r1');

        expect([statusOf(v, alice), statusOf(v, bob)], reasonOf(v, bob)).toEqual(['landed', 'landed']);
        // Bob's two stamps were made again; alice's alpha stamp stayed as she wrote it.
        expect(l.recorded).toEqual([['agent:gatekeeper', 'node:beta']]);
        const onMain = JSON.parse(l.read('origin/main', REVIEWS));
        expect(onMain.skills['node:alpha'].digest).toBe('a-alice');
        expect(onMain.skills['node:beta'].digest).toBe('on:x');
        expect(onMain.skills['agent:gatekeeper']).toMatchObject({ reviewedOn: '2026-12-20', digest: 'on:x' });
        expect(onMain.skills['project:security-audit'].digest).toBe('s0');
        expect(l.git('ls-tree', '-r', '--name-only', 'origin/main', 'aimeat/src').split('\n').sort()).toEqual(['aimeat/src/alice.ts', 'aimeat/src/bob.ts', 'aimeat/src/x.ts']);
    });

    it('two sessions that each add a change log entry both land, with both entries newest first', async () => {
        const l = lab();
        const log = (entries: Array<Record<string, string>>): string => `${JSON.stringify({ _format: 'f', entries }, null, 2)}\n`;
        const alice = l.session('cc-alice-a', { 'aimeat/src/alice.ts': 'a\n', [MERGED[2]]: log([{ id: 'alice', date: '2026-12-19', title: 'alice' }]) });
        const bob = l.session('cc-bob-b', { 'aimeat/src/bob.ts': 'b\n', [MERGED[2]]: log([{ id: 'bob', date: '2026-12-20', title: 'bob' }]) });
        const v = await runBatch(l.deps(), [alice, bob], 'batch-c1');

        expect([statusOf(v, alice), statusOf(v, bob)], reasonOf(v, bob)).toEqual(['landed', 'landed']);
        expect(JSON.parse(l.read('origin/main', MERGED[2])).entries.map((e: { id: string }) => e.id)).toEqual(['bob', 'alice']);
    });

    it('a session of several commits that each stamp goes through every stop', async () => {
        const l = lab();
        const alice = l.session('cc-alice-a', { [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-alice' }) });
        const bob = l.session('cc-bob-b',
            { 'aimeat/src/bob.ts': 'b\n', [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-bob-1' }) },
            { 'aimeat/src/bob2.ts': 'b2\n', [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-bob-2', 'node:beta': 'b-bob' }) });
        const v = await runBatch(l.deps(), [alice, bob], 'batch-r2');
        expect([statusOf(v, alice), statusOf(v, bob)], reasonOf(v, bob)).toEqual(['landed', 'landed']);
        expect(l.git('log', '--format=%s', 'origin/main')).toBe('work of cc-bob-b\nwork of cc-bob-b\nwork of cc-alice-a\nbase');
        expect(JSON.parse(l.read('origin/main', REVIEWS)).skills['node:beta'].digest).toBe('on:x');
    });

    it('two sessions that each add a feature row both land, and the feature data is built from the merged list', async () => {
        const l = lab();
        const alice = l.session('cc-alice-a', feature(['zero', 'one', 'two']));
        const bob = l.session('cc-bob-b', feature(['one', 'two', 'three']));
        const v = await runBatch(l.deps(), [alice, bob], 'batch-r3');
        expect([statusOf(v, alice), statusOf(v, bob)], reasonOf(v, bob)).toEqual(['landed', 'landed']);
        expect(l.builds()).toBe(1);
        expect(JSON.parse(l.read('origin/main', EVERYTHING[1])).rows).toEqual(['zero', 'one', 'two', 'three']);
    });

    it('two sessions that each use a component on a page both land, and the component facts are built from the merged pages', async () => {
        const l = lab();
        const facts = (pages: string[]): string => `export const usedBy = ${JSON.stringify(pages)};\n`;
        const alice = l.session('cc-alice-a', { 'aimeat/public/views/alice.js': 'a\n', [FACTS]: facts(['alice.js']) });
        const bob = l.session('cc-bob-b', { 'aimeat/public/views/bob.js': 'b\n', [FACTS]: facts(['bob.js']) });
        const v = await runBatch(l.deps(), [alice, bob], 'batch-f1');
        expect([statusOf(v, alice), statusOf(v, bob)], reasonOf(v, bob)).toEqual(['landed', 'landed']);
        expect(l.read('origin/main', FACTS).trim()).toBe(facts(['alice.js', 'bob.js']).trim());
    });

    it('a commit whose whole change was a stamp main already holds is skipped, and the session lands', async () => {
        const l = lab();
        // Alice's stamp is exactly what the review script writes for gatekeeper on this tree.
        const stamped = JSON.parse(ledger(BASE_LEDGER));
        stamped.skills['agent:gatekeeper'] = { ...stamped.skills['agent:gatekeeper'], reviewedOn: '2026-12-20', digest: 'on:x' };
        stamped.fileDigests['agent:gatekeeper'] = { 'aimeat/src/x.ts': 'on:x' };
        const same = `${JSON.stringify(stamped, null, 2)}\n`;
        const alice = l.session('cc-alice-a', { 'aimeat/src/alice.ts': 'a\n', [REVIEWS]: same });
        const bob = l.session('cc-bob-b', { 'aimeat/src/bob.ts': 'b\n' }, { [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-bob' }) });
        const v = await runBatch(l.deps(), [alice, bob], 'batch-r4');
        expect([statusOf(v, alice), statusOf(v, bob)], reasonOf(v, bob)).toEqual(['landed', 'landed']);
        expect(l.git('log', '--format=%s', 'origin/main')).toBe('work of cc-bob-b\nwork of cc-alice-a\nbase');
    });

    it('the rebase goes through from the package folder too, as a session\'s own worktree runs it (pnpm ready runs in aimeat/)', () => {
        const l = lab();
        const alice = l.session('cc-alice-a', { [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-alice' }) });
        l.git('push', '-q', 'origin', `${alice.sha}:main`);
        const bob = l.session('cc-bob-b', { 'aimeat/src/bob.ts': 'b\n', [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-bob' }) });
        l.git('checkout', '-q', '-f', '--detach', bob.sha);
        l.git('fetch', '-q', 'origin', 'main');
        const fromPackage = (...args: string[]): string => run(join(l.repo, 'aimeat'), ...args);
        const notes = rebaseKeepingDerived({ git: fromPackage, recordReviews: () => undefined, buildEverything: () => undefined, buildUiLibrary: () => undefined },['rebase', '-q', 'origin/main']);
        expect(notes).toHaveLength(1);
        expect(l.git('log', '--format=%s')).toBe('work of cc-bob-b\nwork of cc-alice-a\nbase');
    });

    /** A source file with a header, its history entries newest first, and two functions apart from each other. */
    const source = (entries: string[], first = '1', last = '2'): string => `/**\n * @file h.ts\n * @version-history\n${entries.map(e => ` *   ${e}\n`).join('')} */\nexport const first = ${first};\n\n\n\n\n\nexport const last = ${last};\n`;
    /** Two sessions on main where h.ts already has one entry, run as one batch. */
    const both = async (a: string, b: string) => {
        const l = lab();
        const seed = l.session('cc-seed-s', { 'aimeat/src/h.ts': source(['v1.0.0 — 2026-12-01 — Initial.']) });
        l.git('push', '-q', 'origin', `${seed.sha}:main`);
        const from = (name: string, text: string): QueueEntry => {
            const e = l.session(name);
            l.git('checkout', '-q', '-f', '--detach', seed.sha);
            writeFileSync(join(l.repo, 'aimeat/src/h.ts'), text);
            l.git('commit', '-q', '-am', `work of ${name}`);
            return { ...e, sha: l.git('rev-parse', 'HEAD') };
        };
        const alice = from('cc-alice-a', a);
        const bob = from('cc-bob-b', b);
        return { l, alice, bob, v: await runBatch(l.deps(), [alice, bob], 'batch-h') };
    };

    it('two sessions that each add a version history entry to one file both land, and both entries and both changes stay', async () => {
        const { l, alice, bob, v } = await both(
            source(['v1.1.0 — 2026-12-23 — Alice, on', '  two lines.', 'v1.0.0 — 2026-12-01 — Initial.'], '10'),
            source(['2026-12-24 — Bob.', 'v1.0.0 — 2026-12-01 — Initial.'], '1', '20'),
        );
        expect([statusOf(v, alice), statusOf(v, bob)], reasonOf(v, bob)).toEqual(['landed', 'landed']);
        expect(l.read('origin/main', 'aimeat/src/h.ts').trim()).toBe(
            source(['2026-12-24 — Bob.', 'v1.1.0 — 2026-12-23 — Alice, on', '  two lines.', 'v1.0.0 — 2026-12-01 — Initial.'], '10', '20').trim());
    });

    it('kept: a conflict in the code, or in an entry that was there before, still refuses the second session', async () => {
        const code = await both(
            source(['v1.1.0 — 2026-12-23 — Alice.', 'v1.0.0 — 2026-12-01 — Initial.'], '10'),
            source(['v1.1.0 — 2026-12-24 — Bob.', 'v1.0.0 — 2026-12-01 — Initial.'], '20'),
        );
        expect([statusOf(code.v, code.alice), statusOf(code.v, code.bob)]).toEqual(['landed', 'refused']);
        expect(reasonOf(code.v, code.bob)).toContain('aimeat/src/h.ts');
        const edited = await both(source(['v1.0.0 — 2026-12-01 — Alice words.']), source(['v1.0.0 — 2026-12-01 — Bob words.']));
        expect([statusOf(edited.v, edited.alice), statusOf(edited.v, edited.bob)]).toEqual(['landed', 'refused']);
        expect(edited.l.read('origin/main', 'aimeat/src/h.ts')).toContain('Alice words');
    });

    it('two change log entries merge from the package folder too', () => {
        const l = lab();
        const log = (...v: string[]): string => `${JSON.stringify({ _format: 'f', entries: v.map(id => ({ id, date: '2026-12-24', title: id })) }, null, 2)}\n`;
        const file = MERGED[2];
        const alice = l.session('cc-alice-a', { [file]: log('alice') });
        l.git('push', '-q', 'origin', `${alice.sha}:main`);
        const bob = l.session('cc-bob-b', { [file]: log('bob') });
        l.git('checkout', '-q', '-f', '--detach', bob.sha);
        l.git('fetch', '-q', 'origin', 'main');
        const inPackage = (...args: string[]): string => run(join(l.repo, 'aimeat'), ...args);
        rebaseKeepingDerived({ git: inPackage, recordReviews: () => undefined, buildEverything: () => undefined, buildUiLibrary: () => undefined },['rebase', '-q', 'origin/main']);
        const text = readFileSync(join(l.repo, file), 'utf-8');
        expect(text).toContain('alice');
        expect(text).toContain('bob');
    });

    it('kept: a stop on a file somebody wrote still refuses, names that file, and leaves main as it was', async () => {
        const l = lab();
        const alice = l.session('cc-alice-a', { 'aimeat/src/x.ts': 'alice\n', [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-alice' }) });
        const bob = l.session('cc-bob-b', { 'aimeat/src/x.ts': 'bob\n', [REVIEWS]: ledger({ ...BASE_LEDGER, 'agent:gatekeeper': 'g-bob' }) });
        const v = await runBatch(l.deps(), [alice, bob], 'batch-r5');
        expect(statusOf(v, alice)).toBe('landed');
        expect(statusOf(v, bob)).toBe('refused');
        expect(reasonOf(v, bob)).toContain('aimeat/src/x.ts');
        expect(l.read('origin/main', 'aimeat/src/x.ts').trim()).toBe('alice');
        expect(l.recorded).toEqual([]);
    });
});
