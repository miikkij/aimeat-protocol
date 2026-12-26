/**
 * @file src/utils/markdown-lite.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A small markdown-to-HTML renderer for text an OWNER wrote and the node serves to
 *   strangers: an app's terms, privacy notice, imprint. Deliberately small, because the whole value
 *   of it is that every character of the input is escaped before anything is emitted. Raw HTML in
 *   the source is shown as text, never rendered; a link is a link only when its target is http(s)
 *   or mailto. There is no markdown dependency in this codebase and this is not the place to add
 *   one: a legal page needs headings, paragraphs, lists, emphasis, links and code, and nothing else.
 *
 *   Supported: `#`–`###` headings, paragraphs, `-`/`*` bullets, `1.` numbered lists, `>` quotes,
 *   fenced code (```), inline `code`, **bold**, *italic*, [text](https://…), and `---` rules.
 * @structure renderMarkdownLite(md) → HTML fragment
 * @usage
 *   const html = renderMarkdownLite(doc.content);
 * @version-history
 *   2026-12-26 — Links are read in one pass (utils/markdown-link.ts), and a run of spaces in a line is
 *     read once, so a page costs time in proportion to its size (security review portion 65).
 *   v1.0.2 — 2026-12-26 — A code span is written once (security review portion 77, F-461886feef).
 *   v1.0.1 — 2026-10-05 — HTML is escaped with escapeHtml (utils/html-escape.ts), which escapes all five characters (secaudit 2026-10, C8).
 *   v1.0.0 — 2026-08-29 — Initial, for the app legal pages (services/app-legal.ts).
 */
import { escapeHtml as esc } from './html-escape.js';
import { replaceLinks } from './markdown-link.js';

/** Where a link may lead, asked from the start of its address. */
const LINK_TARGET = /^(?:https?:\/\/|mailto:)[^]/;
/** What `.` does not match: a line split at `\n` can still hold these. */
const LINE_END = /[\r\u2028\u2029]/;

/**
 * The text after a line's mark and the spaces that follow it, or null when the line does not begin with
 * the mark, no space follows it, or the text holds a line end. `line` has no spaces at its end.
 */
function textAfter(line: string, mark: RegExp): string | null {
  const found = mark.exec(line);
  if (!found) return null;
  const rest = line.slice(found[0].length);
  const text = rest.trimStart();
  return text && text.length < rest.length && !LINE_END.test(text) ? text : null;
}

/** Inline marks over ALREADY-ESCAPED text, so nothing the author wrote can open a tag. */
function inline(escaped: string): string {
  // `code` first, and its contents are left alone by the marks below. U+E000 marks the place of a code
  // span, so one the author wrote is taken out first: it would name a span again, any number of times.
  const codes: string[] = [];
  let out = escaped.replaceAll('\uE000', '');
  out = out.replace(/`([^`\n]+)`/g, (_m, c: string) => { codes.push(`<code>${c}</code>`); return `\uE000${codes.length - 1}\uE000`; });
  out = replaceLinks(out, { open: '[', noSpace: true, accept: (text, href) => !!text && LINK_TARGET.test(href) },
    (text, href) => `<a href="${href}" rel="noopener">${text}</a>`);
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/\uE000(\d+)\uE000/g, (_m, i: string) => codes[Number(i)]);
  return out;
}

export function renderMarkdownLite(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let quote: string[] = [];
  let code: string[] | null = null;

  const flushPara = () => { if (para.length) { out.push(`<p>${inline(esc(para.join(' ')))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const flushQuote = () => { if (quote.length) { out.push(`<blockquote><p>${inline(esc(quote.join(' ')))}</p></blockquote>`); quote = []; } };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (code) {
      if (/^```/.test(line)) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = null; }
      else code.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushAll(); code = []; continue; }
    if (!line.trim()) { flushAll(); continue; }
    const heading = textAfter(line, /^#{1,3}/);
    if (heading !== null) {
      const level = /^#+/.exec(line)![0].length;
      flushAll(); out.push(`<h${level}>${inline(esc(heading))}</h${level}>`); continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) { flushAll(); out.push('<hr>'); continue; }
    const bullet = textAfter(line, /^\s*[-*]/);
    if (bullet !== null) {
      flushPara(); flushQuote();
      if (list !== 'ul') { flushList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(esc(bullet))}</li>`);
      continue;
    }
    const num = textAfter(line, /^\s*\d+[.)]/);
    if (num !== null) {
      flushPara(); flushQuote();
      if (list !== 'ol') { flushList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(esc(num))}</li>`);
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) { flushPara(); flushList(); quote.push(q[1]); continue; }
    flushList(); flushQuote();
    para.push(line.trim());
  }
  if (code) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  flushAll();
  return out.join('\n');
}
