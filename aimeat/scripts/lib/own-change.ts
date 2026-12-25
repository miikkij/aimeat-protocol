/**
 * @file scripts/lib/own-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The change a branch brings to main, by file, read against the commit of main it stands on.
 *   A rebase onto a newer main and a commit do not alter it, so a suite that was green with this change
 *   stays proven (scripts/lib/suite-green.ts).
 * @structure Git · ownChange()
 * @usage const change = ownChange(git, null);   // file → the lines it adds and removes
 * @version-history
 *   v3.0.0 — 2026-12-25 — Was ready-last-run.ts. What a refused batch left red is gone with the batch;
 *     red-left.ts keeps what check:fast and test:changed found red.
 *   v2.1.0 — 2026-12-25 — ownChange also reads the change on disk, before a commit.
 *   v1.0.0 — 2026-12-23 — Initial.
 */

/** Git at the repository root; throws when git exits non-zero. */
export type Git = (...args: string[]) => string;

/**
 * The change `head` brings to main, by file: the lines it adds and removes, without the lines that say
 * where they are (a hunk's position and the blob ids move when main changes the same file). `head` null
 * is the change on disk, uncommitted edits of tracked files included.
 */
export function ownChange(git: Git, head: string | null): Map<string, string> {
    const base = git('merge-base', head ?? 'HEAD', 'origin/main').trim();
    const diff = git('-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', '--no-renames', '--unified=0', base, ...(head ? [head] : []));
    const out = new Map<string, string>();
    for (const part of diff.split(/^diff --git /m).slice(1)) {
        const lines = part.split('\n');
        // Without renames both names are the same, "a/<file> b/<file>": the second half is the file.
        const file = lines[0]!.slice((lines[0]!.length + 5) / 2);
        // A binary file has no lines to compare, so its blob ids are the change.
        const binary = lines.some(l => l.startsWith('Binary files '));
        out.set(file, lines.slice(1).filter(l => l && (binary || !/^(?:index|@@) /.test(l))).join('\n'));
    }
    return out;
}
