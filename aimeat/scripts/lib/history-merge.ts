/**
 * @file scripts/lib/history-merge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two sessions that each add a line to the @version-history of one file: git stops the
 *   rebase there although no code collides, and pnpm ready then refused the whole run of one of them
 *   (on 2026-12-23 one run of 109 minutes). This keeps both entries.
 *
 *   ONLY THE HISTORY. A conflict is merged when it stands in the file's leading header comment, below
 *   the @version-history tag, and both sides only ADD whole entries: the common ancestor has no line
 *   there, every line is a comment line, and each side begins with an entry (a version or a date). Any
 *   other conflict in the file answers null, and the rebase stops as before. The code outside the
 *   conflict is what git merged by itself, and the checks pnpm ready runs after the rebase read it.
 * @structure HISTORY_FILES · mergeHistoryConflicts()
 * @usage
 *   const text = mergeHistoryConflicts(readFileSync(file, 'utf-8')); // diff3 markers; null = not only history
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 45.7).
 */

/** The files whose header carries a @version-history (.claude/rules/code-files.md). */
export const HISTORY_FILES = /\.(ts|mts|js|mjs|css)$/;

const COMMENT_LINE = /^\s*\*(?!\/)/;
const ENTRY_START = /^\s*\*\s+(?:v\d+\.\d|\d{4}-\d{2}-\d{2}\b)/;
const DATE = /\d{4}-\d{2}-\d{2}/;

/** Whether these lines are whole history entries: comment lines that begin with a version or a date. */
const areEntries = (lines: string[]): boolean =>
    lines.length > 0 && ENTRY_START.test(lines[0]) && lines.every(l => COMMENT_LINE.test(l) && !l.includes('*/'));

/**
 * The file with every conflict resolved to both sides' entries, or null when a conflict is anything
 * else. `text` holds git's diff3 markers (`git checkout --conflict=diff3`): ours is the side rebased
 * onto, theirs the replayed commit. The later date stands first, and theirs first on the same date.
 */
export function mergeHistoryConflicts(text: string): string | null {
    const out: string[] = [];
    const lines = text.split('\n');
    let inHistory = false;
    let headerOver = false;
    let merged = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.startsWith('<<<<<<< ')) {
            if (!headerOver && line.includes('@version-history')) inHistory = true;
            if (line.includes('*/')) { inHistory = false; headerOver = true; }
            out.push(line);
            continue;
        }
        const base = lines.findIndex((l, n) => n > i && l.startsWith('||||||| '));
        const split = lines.findIndex((l, n) => n > base && l.trimEnd() === '=======');
        const end = lines.findIndex((l, n) => n > split && l.startsWith('>>>>>>> '));
        if (!inHistory || base < 0 || split < 0 || end < 0) return null;
        const ours = lines.slice(i + 1, base);
        const theirs = lines.slice(split + 1, end);
        if (split !== base + 1 || !areEntries(ours) || !areEntries(theirs)) return null;
        const oursLater = (DATE.exec(ours[0])?.[0] ?? '') > (DATE.exec(theirs[0])?.[0] ?? '');
        if (ours.join('\n') === theirs.join('\n')) out.push(...ours);
        else out.push(...(oursLater ? [...ours, ...theirs] : [...theirs, ...ours]));
        merged++;
        i = end;
    }
    return merged > 0 ? out.join('\n') : null;
}
