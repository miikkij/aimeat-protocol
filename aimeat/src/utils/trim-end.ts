/**
 * @file src/utils/trim-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes named characters off the ends of a text, in one pass.
 *
 *   A pattern such as `/[ \t]+$/` or `/-+$/` looks at the end of the text from every character of
 *   every run, so its time grows with the square of the longest run: 100,000 spaces in one line held
 *   the node's only thread for 7 s (security review portion 98, V6). These read each character once
 *   and give the same answer. For white space of every kind, use the language's own `trim`,
 *   `trimStart` and `trimEnd`; for the slashes of an address, utils/trailing-slashes.ts.
 *   `pnpm check:slow-patterns` refuses the pattern form in src/.
 * @structure trimEndOf(text, chars) · trimOf(text, chars) · trimLineEnds(text) · runsWithBreakAsSpace(text)
 * @usage const slug = trimOf(name.toLowerCase().replace(/[^a-z0-9-]+/g, '-'), '-').slice(0, 63);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */

/** The text without the characters of `chars` at its end. */
export function trimEndOf(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

/** The text without the characters of `chars` at either end. */
export function trimOf(text: string, chars: string): string {
  let start = 0;
  while (start < text.length && chars.includes(text[start])) start += 1;
  return trimEndOf(text.slice(start), chars);
}

const LINE_ENDS = '\n\r\u2028\u2029';

/** Each line without the spaces and tabs at its end: `text.replace(/[ \t]+$/gm, '')`. */
export function trimLineEnds(text: string): string {
  // Each run is matched whole and once; what follows it says whether it ends its line.
  return text.replace(/[ \t]+/g, (run: string, at: number) => {
    const next = text[at + run.length];
    return next === undefined || LINE_ENDS.includes(next) ? '' : run;
  });
}

/** Every run of white space that holds a line break as one space; the other runs stay as they are. */
export function runsWithBreakAsSpace(text: string): string {
  return text.replace(/\s+/g, (run: string) => (run.includes('\n') ? ' ' : run));
}
