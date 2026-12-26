/**
 * @file src/utils/html-tag-scan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The attribute text of every `<script ...>` or `<link ...>` tag in an HTML document,
 *   read in one linear pass. The publish-time asset scan (services/app/artifact-lint.ts) runs on the
 *   node's event loop before the write, on HTML an uploader chose. The patterns it used ran `[^>]*`
 *   from each opener, and an opener with no `>` after it cost a scan to the end of the text, so k such
 *   openers cost k times the size of the upload (secaudit2026oct26,
 *   collectAssetRefs:unclosed-tag-quadratic-scan). Moved out of app-artifact-lint.ts at its line limit.
 *
 *   metaTags and titleText read a fetched page's `<meta>` tags and its `<title>` for the link preview
 *   (routes/unfurl.ts) and the welcome-mat reader (services/welcome/mat-parse.ts). Their patterns ran
 *   `[^>]+` or `[^>]*?` from each `<meta`, so a page of many openers cost the square of its size per
 *   pattern (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-1).
 * @structure replaceTags(html, name, replace) · tagAttributes(html, name) · metaTagsNamed(html, name) · metaMatchAfterName(html, name, content) ·
 *   metaTags(html) · tagSpans(html, name) · metaContentOf(tags, attrs, key) · titleText(html) ·
 *   tagEndAfter(text, nameEnd) · scanPage(text, textElements, visit) — every tag, comment and text element of a page
 * @usage for (const attrs of tagAttributes(html, 'link')) { ... }
 *   const title = metaContentOf(metaTags(head), ['property', 'name'], 'og:title');
 *   const track = metaMatchAfterName(head, 'aimeat-track', /content\s*=\s*["'](classic|atelier)["']/i)?.[1];
 * @version-history
 *   2026-12-26 — scanPage and tagEndAfter: a tag ends where a browser ends it, so a `<` or a `>` in an
 *     attribute value is a character of that value (security review portion 77).
 *   2026-12-16 — tagAttributes reads `<meta>` tags too, and metaTagsNamed / metaMatchAfterName read a
 *     named declaration from them, for the publish-time and serve-time readers of a page's head that
 *     ran `<meta\b[^>]*name…[^>]*content…`; replaceTags rewrites tags in the same pass (secaudit
 *     2026-12, portion 23, C1 and F-9677857453).
 *   2026-11-12 — tagSpans: a `<meta>` or `<link>` tag with its place in the text, for the head stamp of
 *     an operator template (utils/page-head.ts), which rewrites a tag where it stands.
 *   2026-10-31 — metaTags, metaContentOf and titleText: one linear pass over a page's `<meta>` tags and
 *     its `<title>` (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-1).
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */

import { asciiLower } from './html-blocks.js';

/** The tags the pass reads by their first `>`. */
export type ScannedTag = 'script' | 'link' | 'meta';

/** A fresh global, case-insensitive pattern for the tag's opener, `\b` after its name. */
function openerOf(name: ScannedTag): RegExp {
  return name === 'script' ? /<script\b/gi : name === 'link' ? /<link\b/gi : /<meta\b/gi;
}

/**
 * The text with every `<name ...>` tag, from the opener to the next `>`, put through `replace`: what
 * `html.replace(/<name\b[^>]*>/gi, replace)` gives, in one pass. That pattern ran to the end of a page
 * from every opener with no `>` after it, and the serve path of every app ran it on the page a
 * publisher wrote (routes/subdomain-app-html.ts relaxAppCspMeta; secaudit 2026-12, portion 23).
 */
export function replaceTags(html: string, name: ScannedTag, replace: (tag: string) => string): string {
  const opener = openerOf(name);
  let out = '';
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = opener.exec(html)) !== null) {
    const end = html.indexOf('>', m.index + m[0].length);
    if (end < 0) break;
    out += html.slice(at, m.index) + replace(html.slice(m.index, end + 1));
    at = end + 1;
    opener.lastIndex = at;
  }
  return out + html.slice(at);
}

/**
 * The attribute text of every `<name ...>` tag, in order: from the opener to the next `>`. Found with
 * one opener pattern and indexOf, so the whole HTML is read once. A scan resumes after the `>` it
 * found, as the global patterns it replaces did. When no `>` follows an opener, none follows a later
 * one either, so the scan stops there.
 */
export function tagAttributes(html: string, name: ScannedTag): string[] {
  const out: string[] = [];
  const opener = openerOf(name);
  let m: RegExpExecArray | null;
  while ((m = opener.exec(html)) !== null) {
    const start = m.index + m[0].length;
    const end = html.indexOf('>', start);
    if (end < 0) break;
    out.push(html.slice(start, end));
    opener.lastIndex = end + 1;
  }
  return out;
}

/** One `<meta>` tag that names a declaration: its whole attribute text, and the text after the name. */
export interface NamedMetaTag { attrs: string; afterName: string }

/**
 * Every `<meta ...>` tag whose text holds `name="<name>"` (either quote, any case), in document
 * order, with the attribute text after the first such name. This is what the publish-time readers
 * read with one pattern per declaration, `<meta\b[^>]*name\s*=\s*["']<name>["'][^>]*content…`: a
 * caller tests its `content` pattern on `afterName` (the content follows the name, as the pattern
 * required) or on `attrs` (anywhere in the tag). The pattern ran `[^>]*` from every `<meta` and
 * again from every name inside the tag, so a head of many openers with no `>` cost the square of its
 * size, and the cube when each opener carried the name (secaudit 2026-12, portion 23). Here the tags
 * are found in one pass (tagAttributes) and each tag is searched once.
 */
export function metaTagsNamed(html: string, name: string): NamedMetaTag[] {
  const nameRe = new RegExp(`name\\s*=\\s*["']${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'i');
  const out: NamedMetaTag[] = [];
  for (const attrs of tagAttributes(html, 'meta')) {
    const m = nameRe.exec(attrs);
    if (m) out.push({ attrs, afterName: attrs.slice(m.index + m[0].length) });
  }
  return out;
}

/**
 * The first match of `content` in the text after the name of a `<meta name="<name>">` tag, trying
 * the tags in document order; null when no such tag carries a match. The linear form of
 * `/<meta\b[^>]*name\s*=\s*["']<name>["'][^>]*<content>/i.exec(html)`, with the capture groups of
 * `content` (which must not carry the `g` or `y` flag).
 */
export function metaMatchAfterName(html: string, name: string, content: RegExp): RegExpExecArray | null {
  for (const tag of metaTagsNamed(html, name)) {
    const m = content.exec(tag.afterName);
    if (m) return m;
  }
  return null;
}

/** The quoted attributes of one `<meta>` tag: lower-case names, values as written. */
export type MetaAttributes = Record<string, string>;

const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';

/**
 * Read one tag's attributes from `i` (just after the tag name) to its closing `>`. A quoted value may
 * hold a `>`. Only quoted values are recorded, as the patterns this replaces read only those; the
 * first of two same-named attributes wins, as in a browser. Every character is read once.
 */
function readTagAttributes(html: string, i: number): { attrs: MetaAttributes; end: number } {
  const attrs: MetaAttributes = Object.create(null) as MetaAttributes;
  const n = html.length;
  while (i < n) {
    const c = html[i];
    if (c === '>') return { attrs, end: i };
    if (isSpace(c) || c === '/') { i++; continue; }
    const nameStart = i;
    while (i < n && !isSpace(html[i]) && html[i] !== '=' && html[i] !== '>' && html[i] !== '/') i++;
    const name = html.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < n && isSpace(html[j])) j++;
    // A name with no value: the next round reads from the character after it (a space, `/` or `>`).
    // An empty name is only possible at `=`, which goes on to the value below.
    if (html[j] !== '=') { i = j; continue; }
    j++;
    while (j < n && isSpace(html[j])) j++;
    const quote = html[j];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, j + 1);
      if (close < 0) return { attrs, end: n };
      if (name && !(name in attrs)) attrs[name] = html.slice(j + 1, close);
      i = close + 1;
    } else {
      while (j < n && !isSpace(html[j]) && html[j] !== '>') j++;
      i = j;
    }
  }
  return { attrs, end: n };
}

/**
 * One past the `>` that ends a tag whose name ends at `nameEnd`: a `>` in a quoted value does not end
 * it. When a quote never closes, the first `>`; -1 when there is none.
 */
export function tagEndAfter(text: string, nameEnd: number): number {
  const { end } = readTagAttributes(text, nameEnd);
  if (end < text.length) return end + 1;
  const gt = text.indexOf('>', nameEnd);
  return gt < 0 ? -1 : gt + 1;
}

/**
 * One part of a page: a tag, `[start, end)` from its `<` to one past its `>` with its name in lower
 * case, or the text inside a comment or a text element, which holds no tags.
 */
export type PagePart =
  | { kind: 'tag'; name: string; closing: boolean; start: number; end: number }
  | { kind: 'text'; start: number; end: number };

const endsTagName = (c: string | undefined): boolean => c !== undefined && (isSpace(c) || c === '/' || c === '>');

/** Where the comment that opens at `at` ends: the place of its closer, and the place after it. Null when it never closes. */
function commentEnd(text: string, at: number): { stop: number; next: number } | null {
  // `<!-->` and `<!--->` are whole comments.
  for (const short of [at + 2, at + 3]) if (text.startsWith('-->', short)) return { stop: at + 4, next: short + 3 };
  const closer = /--!?>/g;
  closer.lastIndex = at + 4;
  const m = closer.exec(text);
  return m && { stop: m.index, next: closer.lastIndex };
}

/** Where the closing tag of the text element `name` starts, at or after `from`, or -1. */
function textElementEnd(lower: string, name: string, from: number): number {
  const close = `</${name}`;
  let at = lower.indexOf(close, from);
  while (at >= 0 && !endsTagName(lower[at + close.length])) at = lower.indexOf(close, at + close.length);
  return at;
}

/**
 * Every tag of a page, and every stretch of text that holds none, in document order and in one pass,
 * as a browser splits the page. `textElements` are the elements whose content is text. `visit` answers
 * true to stop.
 *
 * An attribute value may hold a `<` (`<meta content="Makes an <iframe>">`), so a tag is read to its
 * own `>` over its quoted values. A comment or a text element that never closes runs to the end.
 *
 * A TAG THAT NEVER ENDS (a quote that never closes) is no tag: a browser drops it at the end of the
 * page. The marks must still find the page's own `</body>`, so from there on the page is read `<` by
 * `<`, each tag to the next `>`. That also keeps the pass linear: at most one tag is read to the end
 * of the page for nothing.
 */
export function scanPage(text: string, textElements: readonly string[], visit: (part: PagePart) => boolean): void {
  const lower = asciiLower(text);
  const n = lower.length;
  let ended = true;
  let gt = -2;
  // Asked from later and later places, so each `>` is searched for once.
  const nextGt = (from: number): number => {
    if (gt !== -1 && gt < from) gt = lower.indexOf('>', from);
    return gt;
  };
  let at = lower.indexOf('<');
  while (at >= 0) {
    if (lower.startsWith('<!--', at)) {
      const close = commentEnd(lower, at);
      if (visit({ kind: 'text', start: at + 4, end: close ? close.stop : n }) || !close) return;
      at = lower.indexOf('<', close.next);
      continue;
    }
    const closing = lower[at + 1] === '/';
    const nameAt = closing ? at + 2 : at + 1;
    if (!/[a-z]/.test(lower[nameAt] ?? '')) {
      // `<!doctype …>`, `<?…>` and `</…>` with no name run to the next `>`; another `<` is a character.
      const to = closing || lower[nameAt] === '!' || lower[nameAt] === '?' ? nextGt(nameAt) : -1;
      at = lower.indexOf('<', to < 0 ? at + 1 : to + 1);
      continue;
    }
    let nameEnd = nameAt + 1;
    while (nameEnd < n && !endsTagName(lower[nameEnd]) && (ended || lower[nameEnd] !== '<')) nameEnd++;
    let end: number;
    if (ended) {
      end = readTagAttributes(lower, nameEnd).end + 1;
      if (end > n) { ended = false; continue; }
    } else {
      if (!endsTagName(lower[nameEnd])) { at = lower.indexOf('<', nameEnd); continue; }
      end = nextGt(nameEnd) + 1;
      if (end === 0) return;
    }
    const name = lower.slice(nameAt, nameEnd);
    if (visit({ kind: 'tag', name, closing, start: at, end })) return;
    if (!closing && textElements.includes(name)) {
      const close = textElementEnd(lower, name, end);
      if (visit({ kind: 'text', start: end, end: close < 0 ? n : close })) return;
      at = close;
      continue;
    }
    at = lower.indexOf('<', ended ? end : nameEnd);
  }
}

/**
 * Every `<meta ...>` tag's quoted attributes, in document order, in one linear pass: a scan resumes
 * after the tag it read, so no character is read twice however many openers the page holds.
 */
export function metaTags(html: string): MetaAttributes[] {
  return tagSpans(html, 'meta').map(span => span.attrs);
}

/** One tag as read: its quoted attributes, where it starts and the index after its closing `>`. */
export interface TagSpan { attrs: MetaAttributes; start: number; end: number }

/**
 * Every `<meta ...>` or `<link ...>` tag with its place in the text, in document order, in the same
 * linear pass as metaTags. A caller that rewrites a tag slices the text at `start` and `end`.
 */
export function tagSpans(html: string, name: 'meta' | 'link'): TagSpan[] {
  const out: TagSpan[] = [];
  const opener = name === 'meta' ? /<meta\b/gi : /<link\b/gi;
  let m: RegExpExecArray | null;
  while ((m = opener.exec(html)) !== null) {
    const { attrs, end } = readTagAttributes(html, m.index + m[0].length);
    out.push({ attrs, start: m.index, end: Math.min(end + 1, html.length) });
    if (end >= html.length) break;
    opener.lastIndex = end + 1;
  }
  return out;
}

/**
 * The `content` of the first tag whose attribute in `keyAttrs` equals `key` (case-insensitive) and
 * whose `content` holds more than white space, untrimmed; null when there is none.
 */
export function metaContentOf(tags: MetaAttributes[], keyAttrs: readonly string[], key: string): string | null {
  const want = key.toLowerCase();
  for (const t of tags) {
    if (!t.content || !t.content.trim()) continue;
    if (keyAttrs.some(a => a in t && t[a].toLowerCase() === want)) return t.content;
  }
  return null;
}

/** The text between the first `<title ...>` and the `</title>` after it, or null. Linear. */
export function titleText(html: string): string | null {
  const open = /<title/i.exec(html);
  if (!open) return null;
  const gt = html.indexOf('>', open.index + open[0].length);
  if (gt < 0) return null;
  const close = /<\/title>/gi;
  close.lastIndex = gt + 1;
  const end = close.exec(html);
  return end ? html.slice(gt + 1, end.index) : null;
}
