/**
 * @file src/utils/markdown-link.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the links and images of a Markdown text stand, read in one pass. A pattern such as
 *   `\[([^\]]*)\]\([^)]*\)` reads on to the end of the text from every `[` with no `]` after it, and
 *   from every address with no `)` after it, so its time grows with the square of the text's size:
 *   about 5 s on 64 kB. Here each `](` is looked at once: its opening mark is looked for no further
 *   back than the `]` before it, and an address end is looked for once for all addresses before it.
 * @structure LinkShape · LinkSpan · linkSpans(md, shape) · replaceLinks(md, shape, render)
 * @usage
 *   const words = replaceLinks(md, { open: '[' }, text => text);          // [text](address) → text
 *   const spans = linkSpans(md, { open: '![', noSpace: true, accept });   // the images of a document
 * @version-history
 *   v1.0.0 — 2026-12-26 — Extracted from services/record/doc-images.ts embedUrlSpans, for the places that read
 *     a link with a pattern of their own (security review portion 65).
 */

/** Which links count. */
export interface LinkShape {
  /** The opening mark. `[` also finds the link part of an image; `!?[` takes the `!` of an image with it. */
  open: '[' | '![' | '!?[';
  /** The address ends at the first space too, so an address with a space in it is no link. */
  noSpace?: boolean;
  /** The last word on one link. It reads the address from its start: a refused address can be long, and can be asked again. */
  accept?: (text: string, address: string) => boolean;
}

/** One link: `at` is its opening mark, `end` the place after its `)`. */
export interface LinkSpan { at: number; end: number; text: string; addressAt: number; address: string }

const SPACE_OR_CLOSE = /[\s)]/g;

/** The links of `md` in order: what a global match of `open…](…)` with the shape's rules finds. */
export function linkSpans(md: string, shape: LinkShape): LinkSpan[] {
  const spans: LinkSpan[] = [];
  const open = shape.open === '![' ? '![' : '[';
  let stopAt = -1; // the first end of an address at or after the last address start asked for
  let from = 0; // a link opens at or after this: past the last `]` and the last link
  for (let close = md.indexOf(']'); close !== -1; close = md.indexOf(']', close + 1)) {
    const segment = from;
    from = close + 1;
    if (md[close + 1] !== '(') continue;
    // The slice keeps the search inside this segment. The opening mark stands whole before the `]`.
    const mark = md.slice(segment, close).indexOf(open);
    if (mark === -1) continue;
    const addressAt = close + 2;
    if (stopAt < addressAt) stopAt = endOfAddress(md, addressAt, shape.noSpace);
    if (md[stopAt] !== ')') continue;
    const opened = segment + mark;
    const text = md.slice(opened + open.length, close);
    const address = md.slice(addressAt, stopAt);
    if (shape.accept && !shape.accept(text, address)) continue;
    from = stopAt + 1;
    const at = shape.open === '!?[' && mark > 0 && md[opened - 1] === '!' ? opened - 1 : opened;
    spans.push({ at, end: from, text, addressAt, address });
    // A `]` inside the address belongs to the address.
    close = stopAt;
  }
  return spans;
}

/** The first `)` at or after `from`, or with `noSpace` the first space when it comes before; the text's length when there is none. */
function endOfAddress(md: string, from: number, noSpace?: boolean): number {
  if (!noSpace) {
    const i = md.indexOf(')', from);
    return i === -1 ? md.length : i;
  }
  SPACE_OR_CLOSE.lastIndex = from;
  return SPACE_OR_CLOSE.exec(md)?.index ?? md.length;
}

/** The text with each link in place of itself written by `render`. */
export function replaceLinks(md: string, shape: LinkShape, render: (text: string, address: string) => string): string {
  let out = '';
  let at = 0;
  for (const link of linkSpans(md, shape)) {
    out += md.slice(at, link.at) + render(link.text, link.address);
    at = link.end;
  }
  return at === 0 ? md : out + md.slice(at);
}
