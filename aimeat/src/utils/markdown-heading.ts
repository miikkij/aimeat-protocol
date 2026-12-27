/**
 * @file src/utils/markdown-heading.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The text of a Markdown heading line, and the first heading of a text as its name, read
 *   in one pass. The pattern this replaces, `#{1,6}\s+(.+?)\s*#*\s*$`, had three neighbouring parts
 *   that match the same spaces. On a line with many spaces and then a line separator or a carriage
 *   return, which `.` does not match, it tried every way to divide the spaces, and its time grew with
 *   the cube of their number: 0.4 s for 1,000 spaces, minutes for 10,000 (security review portion 63,
 *   F-8e0cbc9f81). Here the end is trimmed once and the line is read once; the answers are the same.
 * @structure headingText(line) · firstHeading(md)
 * @usage
 *   const h = headingText(line); if (h !== null) startSection(h);
 *   const title = firstHeading(markdown) ?? fallback;
 * @version-history
 *   v1.0.0 — 2026-12-26 — Extracted from services/discovery/librarian.ts and services/structure/overview.ts, which
 *     each held firstHeading, and services/organism/operations/approval-context.ts (security review portion 63).
 */

const SPACE = /\s/;
/** What `.` does not match. A line split at `\n` can still hold the other three. */
const LINE_END = /[\n\r\u2028\u2029]/;

/**
 * The text of a heading line (`## Text ##` → `Text`), or null when the line is no heading. The marks
 * stand at the start of the line, one to six of them with a space after. A heading of spaces alone
 * is one space.
 */
export function headingText(line: string): string | null {
    const marks = /^#{1,6}(?=\s)/.exec(line)?.[0].length;
    if (marks === undefined) return null;
    const rest = line.slice(marks);
    const lead = rest.length - rest.trimStart().length;
    if (lead === rest.length) {
        // Only spaces: the first one ends the marks, and the text is the last other one that `.` matches.
        for (let i = rest.length - 1; i >= 1; i--) if (!LINE_END.test(rest[i])) return rest[i];
        return null;
    }
    // The end without the closing marks and the spaces on both sides of them.
    let end = rest.trimEnd().length;
    while (end > 0 && rest[end - 1] === '#') end--;
    while (end > 0 && SPACE.test(rest[end - 1])) end--;
    // A heading whose whole text is `#` marks keeps its first one.
    const text = rest.slice(lead, Math.max(end, lead + 1));
    return LINE_END.test(text) ? null : text;
}

/** The first line of a text that is not blank: the heading's text when it is one (indented by at most three spaces), else the line. */
export function firstHeading(md: string): string | null {
    for (const line of md.split('\n')) {
        const h = headingText(line.replace(/^\s{1,3}(?=#)/, ''));
        if (h !== null) return h.trim();
        if (line.trim()) return line.trim();
    }
    return null;
}
