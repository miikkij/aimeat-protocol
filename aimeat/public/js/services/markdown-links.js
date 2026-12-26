/**
 * @file public/js/services/markdown-links.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the links and images of a Markdown text stand, read in one pass, for the pages that
 *   go through a text another person wrote. A pattern such as `!\[[^\]]*\]\([^)]*\)` reads on to the end
 *   of the text from every `![` with no `]` after it, so its time grows with the square of the text's
 *   size: 200,000 characters stopped the page for 20 s. Here each `](` is looked at once: its opening
 *   mark is looked for no further back than the `]` before it, and an address end is looked for once
 *   for all addresses before it. The browser twin of src/utils/markdown-link.ts: the same links on the
 *   same texts, which test/unit/page-markdown-links.test.ts holds.
 * @structure linkSpans(md, shape) · replaceLinks(md, shape, render) · dropTags(text) · trimEndOf(text, marks)
 * @usage
 *   const spans = linkSpans(md, { open: '![', noSpace: true, accept: (alt, address) => … });
 *   const words = replaceLinks(md, { open: '[' }, (text) => text);   // [text](address) → text
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portions 81 and 82).
 */

/**
 * Which links count.
 * `open`: `[` also finds the link part of an image. `noSpace`: the address ends at the first space too,
 * so an address with a space in it is no link. `accept`: the last word on one link; it reads the
 * address from its start, because a refused address can be long and can be asked again.
 * @typedef {{ open: '['|'![', noSpace?: boolean, accept?: (text: string, address: string) => boolean }} LinkShape
 */
/**
 * One link: `at` is its opening mark, `end` the place after its `)`.
 * @typedef {{ at: number, end: number, text: string, addressAt: number, address: string }} LinkSpan
 */

const SPACE_OR_CLOSE = /[\s)]/g;

/** The first `)` at or after `from`, or with `noSpace` the first space when it comes before; the text's length when there is none. */
function endOfAddress(md, from, noSpace) {
  if (!noSpace) {
    const i = md.indexOf(')', from);
    return i === -1 ? md.length : i;
  }
  SPACE_OR_CLOSE.lastIndex = from;
  return SPACE_OR_CLOSE.exec(md)?.index ?? md.length;
}

/**
 * The links of `md` in order: what a global match of `open…](…)` with the shape's rules finds.
 * @param {string} md
 * @param {LinkShape} shape
 * @returns {LinkSpan[]}
 */
export function linkSpans(md, shape) {
  const spans = [];
  let stopAt = -1; // the first end of an address at or after the last address start asked for
  let from = 0; // a link opens at or after this: past the last `]` and the last link
  for (let close = md.indexOf(']'); close !== -1; close = md.indexOf(']', close + 1)) {
    const segment = from;
    from = close + 1;
    if (md[close + 1] !== '(') continue;
    // The slice keeps the search inside this segment. The opening mark stands whole before the `]`.
    const mark = md.slice(segment, close).indexOf(shape.open);
    if (mark === -1) continue;
    const addressAt = close + 2;
    if (stopAt < addressAt) stopAt = endOfAddress(md, addressAt, shape.noSpace);
    if (md[stopAt] !== ')') continue;
    const at = segment + mark;
    const text = md.slice(at + shape.open.length, close);
    const address = md.slice(addressAt, stopAt);
    if (shape.accept && !shape.accept(text, address)) continue;
    from = stopAt + 1;
    spans.push({ at, end: from, text, addressAt, address });
    // A `]` inside the address belongs to the address.
    close = stopAt;
  }
  return spans;
}

/**
 * The text with each link in place of itself written by `render`.
 * @param {string} md
 * @param {LinkShape} shape
 * @param {(text: string, address: string) => string} render
 * @returns {string}
 */
export function replaceLinks(md, shape, render) {
  let out = '';
  let at = 0;
  for (const link of linkSpans(md, shape)) {
    out += md.slice(at, link.at) + render(link.text, link.address);
    at = link.end;
  }
  return at === 0 ? md : out + md.slice(at);
}

/** The text with each `<…>` as one space. After the last `>` no tag can close, so nothing is looked for there. */
export function dropTags(text) {
  const end = text.lastIndexOf('>') + 1;
  return text.slice(0, end).replace(/<[^>]+>/g, ' ') + text.slice(end);
}

/** The text without the characters of `marks` at its end (sentence punctuation after an address). */
export function trimEndOf(text, marks) {
  let end = text.length;
  while (end > 0 && marks.includes(text[end - 1])) end--;
  return text.slice(0, end);
}
