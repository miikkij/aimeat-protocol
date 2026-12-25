/**
 * @file markdown/index.js
 * @description The aimeat-markdown library (SDK-libs migration Phase 2). A vanilla, dependency-free,
 *   XSS-safe GitHub-flavored-Markdown renderer for standalone published apps + cortex. render() builds
 *   the DOM with createElement/textContent (never innerHTML for content) so LLM-authored markdown has
 *   no raw-HTML/<script> surface; hrefs + img srcs are scheme-sanitized. renderToString() serializes
 *   the safe subset. renderRich() runs the full GFM pipeline (markdown-it + task lists + footnotes +
 *   DOMPurify + highlight.js, and mermaid 12, all from the node's own vendored /lib/), falling
 *   back to render() when one of them does not load. ```aimeat-memory fences become live data embeds.
 *   Componentized ESM source esbuild bundles to the IIFE served, unchanged, at /v1/libs/aimeat-markdown.js.
 *   Ported verbatim from lib-markdown.ts; NODE_URL now comes from _core/config.
 * @structure imports NODE_URL (config) + attach (namespace); sanitize/inline/block parsers; render/
 *   renderToString/renderRich; the loaders of the rich pipeline's scripts; live memory embeds; attach('md', …).
 * @usage <script src="/v1/libs/aimeat-markdown.js"></script>  AIMEAT.md.render(md, '#out')
 * @version-history
 *   2026-12-25 — A fence of four marks or more names its language as one of three does, so a live memory
 *     block in it is one; the node's own parser read it so (security review portion 57, decisions).
 *   v1.4.3 — 2026-12-23 — A link in text is underlined, and a code block takes the keyboard focus (WCAG 1.4.1, 2.1.1).
 *   v1.4.2 — 2026-12-23 — The words of a live memory block in Finnish and Spanish, in the page's
 *     language (memory-words.js); the approved English wording.
 *   v1.4.1 — 2026-12-22 — The rich pipeline loads DOMPurify 3.5.2, highlight.js 11.13.0 (backtracking
 *     regular expressions bounded in more grammars) and markdown-it-footnote 4.1.0 (no content lost
 *     around a nested footnote definition).
 *   v1.5.0 — 2026-12-25 — SECURITY REVIEW PORTION 57. A line separator (U+2028, U+2029) ends a line, and the
 *     paragraph branch always takes one: a heading with such a character was read for ever. The cost of
 *     a table line, of marks that never close, of citations() and of quotes inside quotes follows the
 *     text's length, and marks and quotes nest to a depth. Live blocks load four at a time and the
 *     first 50 by themselves; when another person signs in, or the person signs out, those are read again.
 *     A code block goes on over an empty line, as renderRich() and the node's own pages draw it.
 *   v1.4.0 — 2026-12-20 — render(text, target, opts), renderToString(text, opts) and
 *     renderRich(text, target, opts) take { wikiLinks: resolve }: each [[Page]] and [[Page|Label]]
 *     becomes a link to the href the app's synchronous resolver gives, or stays as its label when the
 *     resolver answers null (markdown/wiki-links.js; code spans and fences are left as they are).
 *     AIMEAT.md.wikiLinks(text, resolve) is the same rewrite on its own. Without the option nothing
 *     changes (wish-aimeat-markdown-and-aimeat-editor-serve-their-libraries-from).
 *   v1.3.0 — 2026-12-19 — The rich pipeline loads markdown-it, its two plugins, DOMPurify and
 *     highlight.js from this node's /lib/ instead of cdn.jsdelivr.net: the same versions and the
 *     same bytes (each vendored file was checked against the sha384 its jsDelivr address carried).
 *     An app that renders markdown makes no request to an outside host.
 *   v1.2.5 — 2026-12-11 — The rich pipeline loads markdown-it 14.3.3 instead of 14.1.0, which had six
 *     advisories in which crafted markdown takes quadratic time and holds the reader's tab
 *     (GHSA-gfr2-rv44-r23c, GHSA-r7fv-28h4-cvq7, GHSA-253c-mchw-3w2r for linkify, which is on here,
 *     GHSA-6v5v-wf23-fmfq, GHSA-38c4-r59v-3vqw, GHSA-vfgh-jcmw-g37q); highlight.js 11.12.0, which
 *     bounds a backtracking regular expression in the C and C++ grammars; and DOMPurify 3.5.1
 *     (GHSA-hrxw-jjj6-2g2j, GHSA-qm7q-q8h9-jg8q, neither reachable without SAFE_FOR_TEMPLATES). Each
 *     sha384 is the npm tarball's file and equals what jsDelivr serves.
 *   v1.2.4 — 2026-11-01 — The rich pipeline loads DOMPurify 3.4.17 instead of 3.4.12, which has five
 *     published advisories (GHSA-55q2-fjhq-7xh7, GHSA-6688-9rhm-gjv2, GHSA-c6gr-qvv4-5v3f,
 *     GHSA-cg2g-xh64-v4q7, GHSA-mrv2-3pqr-j5jr); the sha384 is the tarball's dist/purify.min.js and
 *     equals what jsDelivr serves (secaudit2026oct31w2 round 10b).
 *   v1.2.3 — 2026-10-27 — The five jsDelivr scripts carry their sha384 integrity and load with
 *     crossorigin anonymous; a script the browser refuses falls back as a missing one does (secaudit2026oct26).
 *   v1.2.2 — 2026-10-27 — The rich pipeline loads markdown-it, its two plugins, DOMPurify and
 *     highlight.js by exact version, not by a major range (secaudit2026oct26,
 *     ensureRich:floating-cdn-without-integrity).
 *   v1.2.1 — 2026-10-25 — secaudit2026oct22: sanitizeHref and sanitizeImgSrc decide the scheme on the
 *     text the URL parser reads (tabs and newlines removed, C0 controls trimmed).
 *   v1.2.0 — 2026-10-25 — renderRich() loads Mermaid 12 from /lib/mermaid@12/ (ELK layout); the initialize options are unchanged and valid in 12.
 *   v1.0.1 — 2026-10-19 — A live block's public read goes through _core/public-fetch.js (signed-in-only node).
 *   v1.0.0 — 2026-07-19 — Migrated from src/routes/lib-markdown.ts (SDK-libs migration Phase 2).
 *   v1.1.0 — 2026-07-25 — Added AIMEAT.md.citations(text): pulls `Source:`/`Sources:` lines, inline
 *     lenticular 【url】 citations and bare URLs out of LLM prose into one source list (host +
 *     shortener flag). Every app rendering agent output had hand-rolled this, and the hand-rolled
 *     URL regexes kept including the closing 】 in the href.
 */
import { NODE_URL } from '../_core/config.js';
import { publicFetch } from '../_core/public-fetch.js';
import { attach } from '../_core/namespace.js';
import { pageLang } from '../_core/lang.js';
import { onPersonChange } from '../_core/account-change.js';
import { memoryWords } from './memory-words.js';
import { wikiLinks } from './wiki-links.js';

var BT = String.fromCharCode(96); // backtick
var SAFE = /^(https?:|mailto:)/i;
var SAFE_IMG = /^(https?:|blob:)/i;

// The text the browser's URL parser reads: it removes leading and trailing C0 controls and spaces,
// and every ASCII tab and newline, before it looks for the scheme. Deciding on String.trim() alone let
// `java<TAB>script:` and `<U+0001>javascript:` pass as relative links.
function parserText(url) {
  var s = url.replace(/[\t\n\r]/g, '');
  var a = 0, b = s.length;
  while (a < b && s.charCodeAt(a) <= 0x20) a++;
  while (b > a && s.charCodeAt(b - 1) <= 0x20) b--;
  return s.slice(a, b).trim();
}
function sanitizeHref(url) {
  if (typeof url !== 'string') return null;
  var t = parserText(url);
  if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) return t;       // relative / fragment links are safe
  return SAFE.test(t) ? t : null;
}
function sanitizeImgSrc(url) {
  if (typeof url !== 'string') return null;
  var t = parserText(url);
  if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) return t;        // relative (e.g. /v1/pub/…)
  return SAFE_IMG.test(t) ? t : null;
}

function txt(s) { return document.createTextNode(s == null ? '' : String(s)); }
function append(node, kids) {
  if (kids == null) return;
  if (!Array.isArray(kids)) kids = [kids];
  for (var i = 0; i < kids.length; i++) {
    var c = kids[i];
    if (c == null) continue;
    node.appendChild(typeof c === 'string' ? txt(c) : c);
  }
}
function el(tag, attrs, kids) {
  var n = document.createElement(tag);
  if (attrs) for (var k in attrs) { if (attrs[k] != null) n.setAttribute(k, attrs[k]); }
  append(n, kids);
  return n;
}

/** How deep marks and quotes go inside each other. Deeper ones are shown as they were written. */
var MAX_NEST = 50;

/**
 * indexOf() that remembers its last answer. The inline parser asks for the next closing mark at every
 * opening one, always further on, so a text of many openers and no closer was read again from each.
 */
function nextIn(text) {
  var found = Object.create(null);
  return function (mark, from) {
    var last = found[mark];
    if (last && last.from <= from && (last.at < 0 || last.at >= from)) return last.at;
    var at = text.indexOf(mark, from);
    found[mark] = { from: from, at: at };
    return at;
  };
}

// ── Inline parsing: image, code, link, bold, italic. Returns an array of (string | Node).
function parseInline(text, depth) {
  depth = depth || 0;
  if (depth > MAX_NEST) return [text];
  var next = nextIn(text), noUnderscore = false;
  var out = [], i = 0, buf = '';
  function flush() { if (buf) { out.push(buf); buf = ''; } }
  while (i < text.length) {
    var c = text[i];
    // Image ![alt](url)
    if (c === '!' && text[i + 1] === '[') {
      var close = next(']', i + 2);
      if (close > i && text[close + 1] === '(') {
        var paren = next(')', close + 2);
        if (paren > close) {
          var src = sanitizeImgSrc(text.slice(close + 2, paren));
          flush();
          if (src) out.push(el('img', { src: src, alt: text.slice(i + 2, close), 'class': 'md-img', loading: 'lazy' }));
          i = paren + 1; continue;
        }
      }
    }
    // Inline code
    if (c === BT) {
      var endc = next(BT, i + 1);
      if (endc > i) { flush(); out.push(el('code', { 'class': 'md-code' }, text.slice(i + 1, endc))); i = endc + 1; continue; }
    }
    // Link [label](url)
    if (c === '[') {
      var lc = next(']', i + 1);
      if (lc > i && text[lc + 1] === '(') {
        var lp = next(')', lc + 2);
        if (lp > lc) {
          var href = sanitizeHref(text.slice(lc + 2, lp));
          var label = parseInline(text.slice(i + 1, lc), depth + 1);
          flush();
          out.push(href
            ? el('a', { href: href, target: '_blank', rel: 'noopener noreferrer nofollow' }, label)
            : el('span', null, label));
          i = lp + 1; continue;
        }
      }
    }
    // Bold **...**
    if (c === '*' && text[i + 1] === '*') {
      var be = next('**', i + 2);
      if (be > i) { flush(); out.push(el('strong', null, parseInline(text.slice(i + 2, be), depth + 1))); i = be + 2; continue; }
    }
    // Italic *...*
    if (c === '*') {
      var ie = next('*', i + 1);
      if (ie > i) { flush(); out.push(el('em', null, parseInline(text.slice(i + 1, ie), depth + 1))); i = ie + 1; continue; }
    }
    // Italic _..._ at word boundaries (so snake_case stays literal)
    if (c === '_' && !noUnderscore && (i === 0 || !/\w/.test(text[i - 1])) && text[i + 1] && text[i + 1] !== ' ') {
      var j = i + 1;
      while ((j = text.indexOf('_', j)) >= 0) {
        var after = text[j + 1];
        if (text[j - 1] !== ' ' && (after === undefined || !/\w/.test(after))) break;
        j++;
      }
      if (j >= 0) { flush(); out.push(el('em', null, parseInline(text.slice(i + 1, j), depth + 1))); i = j + 1; continue; }
      noUnderscore = true;   // no underscore from here on closes one, so later openers do not look again
    }
    buf += c; i++;
  }
  flush();
  return out;
}

function tableRow(line) {
  var cells = line.trim().split('|');
  if (cells.length && cells[0] === '') cells = cells.slice(1);
  if (cells.length && cells[cells.length - 1] === '') cells = cells.slice(0, -1);
  return cells.map(function (c) { return c.trim(); });
}
function isDivider(line) {
  // One cell at a time: one expression for the whole row reads a long run of spaces again and again.
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').every(function (cell) { return /^:?-{3,}:?$/.test(cell.trim()); });
}
function fenceInfo(line) {
  var t = line.replace(/^\s+/, ''), ch = t.charAt(0);
  if ((ch === BT || ch === '~') && t.slice(0, 3) === ch + ch + ch) return { marker: ch, lang: t.replace(/^(`+|~+)/, '').trim().toLowerCase() };
  return null;
}
function isFenceLine(line) { return fenceInfo(line) !== null; }
function isHeading(line) { return /^#{1,6}\s/.test(line); }
function isQuote(line) { return /^\s*>/.test(line); }
function isHr(line) { return /^\s*([-*_])\1{2,}\s*$/.test(line); }
function isUl(line) { return /^(\s*)([-*+])\s+/.test(line); }
function isOl(line) { return /^(\s*)(\d+)\.\s+/.test(line); }
function isBlockStart(line) { return isFenceLine(line) || isHeading(line) || isQuote(line) || isUl(line) || isOl(line); }

// U+2028 and U+2029 end a line in the expressions below, so they end one here too.
function parseBlocks(src, depth) {
  depth = depth || 0;
  var lines = src.replace(/\r\n?|[\u2028\u2029]/g, '\n').split('\n');
  var blocks = [], i = 0;
  while (i < lines.length) {
    var line = lines[i];
    if (line.trim() === '') { i++; continue; }

    var fence = fenceInfo(line);
    if (fence) {
      var code = []; i++;
      while (i < lines.length &&
             !(lines[i].trim().length >= 3 && lines[i].trim().split('').every(function (x) { return x === fence.marker; }))) {
        code.push(lines[i]); i++;
      }
      i++; // consume closing fence (or EOF)
      if (fence.lang === 'aimeat-memory') {
        // live-data embed marker — renderRich's post-pass resolves it; plain render() leaves
        // the spec visible as a code-style block (safe degrade).
        blocks.push(el('pre', { 'class': 'md-pre md-mem-src', tabindex: '0' }, el('code', { 'class': 'md-code' }, code.join('\n'))));
      } else {
        blocks.push(el('pre', { 'class': 'md-pre', tabindex: '0' }, el('code', { 'class': 'md-code' }, code.join('\n'))));
      }
      continue;
    }

    var h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { blocks.push(el('h' + h[1].length, null, parseInline(h[2].trim()))); i++; continue; }

    if (isQuote(line) && depth < MAX_NEST) {
      var quoted = [];
      while (i < lines.length && isQuote(lines[i])) { quoted.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
      blocks.push(el('blockquote', null, parseBlocks(quoted.join('\n'), depth + 1)));
      continue;
    }

    if (line.indexOf('|') !== -1 && i + 1 < lines.length && isDivider(lines[i + 1])) {
      var header = tableRow(line); i += 2;
      var rows = [];
      while (i < lines.length && lines[i].indexOf('|') !== -1 && lines[i].trim() !== '') { rows.push(tableRow(lines[i])); i++; }
      var thead = el('thead', null, el('tr', null, header.map(function (c) { return el('th', null, parseInline(c)); })));
      var tbody = el('tbody', null, rows.map(function (r) {
        return el('tr', null, r.map(function (c) { return el('td', null, parseInline(c)); }));
      }));
      blocks.push(el('table', null, [thead, tbody]));
      continue;
    }

    if (isHr(line)) { blocks.push(el('hr', { 'class': 'md-hr' })); i++; continue; }

    if (isUl(line) || isOl(line)) {
      var ordered = isOl(line), items = [];
      while (i < lines.length && (ordered ? isOl(lines[i]) : isUl(lines[i]))) {
        var m = lines[i].match(ordered ? /^(\s*)(\d+)\.\s+(.*)$/ : /^(\s*)([-*+])\s+(.*)$/);
        var parts = [m[3]]; i++;
        while (i < lines.length && lines[i].trim() !== '' && !isUl(lines[i]) && !isOl(lines[i]) &&
               !isHeading(lines[i]) && !isFenceLine(lines[i]) && !isQuote(lines[i]) && !isHr(lines[i])) {
          parts.push(lines[i].trim()); i++;
        }
        items.push(el('li', null, parseInline(parts.join(' '))));
      }
      blocks.push(el(ordered ? 'ol' : 'ul', null, items));
      continue;
    }

    // The first line always goes in: whatever no branch above took is text, and the reading moves on.
    var para = [lines[i]]; i++;
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines[i])) { para.push(lines[i]); i++; }
    blocks.push(el('p', null, parseInline(para.join(' '))));
  }
  return blocks;
}

/**
 * @typedef {object} RenderOptions
 * @property {((target: string) => (string|null|undefined)) | { resolve: (target: string) => (string|null|undefined), mark?: (target: string, label: string) => string }} [wikiLinks]
 *   the page-link resolver: synchronous, the href for a target or null (markdown/wiki-links.js)
 */

/**
 * The text after the options' rewrites, before it is parsed: today the page links.
 * @param {string} text
 * @param {RenderOptions} [opts]
 * @returns {string}
 */
function prepare(text, opts) {
  var w = opts && opts.wikiLinks;
  if (!w) return text;
  var o = typeof w === 'function' ? { resolve: w } : w;
  if (!o || typeof o.resolve !== 'function') return text;
  return wikiLinks(text, { resolve: o.resolve, mark: o.mark, sanitize: sanitizeHref });
}

/**
 * The safe-subset render.
 * @param {string} text
 * @param {string|Element|null} [target]
 * @param {RenderOptions} [opts]
 * @returns {HTMLElement}
 */
function render(text, target, opts) {
  var div = el('div', { 'class': 'md-body' }, parseBlocks(prepare(typeof text === 'string' ? text : '', opts)));
  if (target) {
    var t = typeof target === 'string' ? document.querySelector(target) : target;
    if (t) { t.innerHTML = ''; t.appendChild(div); }   // div content is built with createElement — safe
  }
  return div;
}
// String form of the safe-subset renderer, for callers that must assign to innerHTML.
/**
 * @param {string} text
 * @param {RenderOptions} [opts]
 * @returns {string}
 */
function renderToString(text, opts) { return render(text, null, opts).outerHTML; }

// ── rich pipeline (markdown-it + DOMPurify + hljs + mermaid), lazy-loaded on first use ──
var RICH_CSS = '.md-body li.task-list-item{list-style:none;margin-left:-1.2rem;}' +
  '.md-body li.task-list-item input[type=checkbox]{margin-right:.45rem;vertical-align:-1px;}' +
  '.md-body .footnotes{font-size:.85rem;opacity:.75;}' +
  '.md-body pre.md-mermaid{position:relative;}' +
  '.md-body pre.md-mermaid::after{content:"mermaid";position:absolute;top:.35rem;right:.55rem;font-size:.62rem;opacity:.6;}' +
  '.md-body pre.md-mermaid.md-mermaid-err::after{content:"mermaid — syntax error, showing source";color:#e06c75;opacity:1;}' +
  '.md-body .md-mermaid-svg{margin:.8rem 0;overflow-x:auto;text-align:center;}' +
  '.md-body .md-mermaid-svg svg{max-width:100%;height:auto;}' +
  '.md-body .hljs-comment,.md-body .hljs-quote{color:#7d8799;font-style:italic;}' +
  '.md-body .hljs-keyword,.md-body .hljs-selector-tag,.md-body .hljs-doctag{color:#a626a4;}' +
  '.md-body .hljs-string,.md-body .hljs-regexp,.md-body .hljs-addition{color:#50a14f;}' +
  '.md-body .hljs-number,.md-body .hljs-literal,.md-body .hljs-attr{color:#986801;}' +
  '.md-body .hljs-title,.md-body .hljs-name,.md-body .hljs-section{color:#4078f2;}' +
  '.md-body .hljs-built_in,.md-body .hljs-type{color:#c18401;}' +
  '.md-body .hljs-symbol,.md-body .hljs-bullet,.md-body .hljs-meta,.md-body .hljs-selector-id,.md-body .hljs-variable,.md-body .hljs-template-variable{color:#0184bb;}' +
  '.md-body .hljs-deletion{color:#ca1243;}.md-body .hljs-emphasis{font-style:italic;}.md-body .hljs-strong{font-weight:700;}' +
  '[data-theme="dark"] .md-body .hljs-comment,[data-theme="dark"] .md-body .hljs-quote{color:#7f848e;}' +
  '[data-theme="dark"] .md-body .hljs-keyword,[data-theme="dark"] .md-body .hljs-selector-tag,[data-theme="dark"] .md-body .hljs-doctag{color:#c678dd;}' +
  '[data-theme="dark"] .md-body .hljs-string,[data-theme="dark"] .md-body .hljs-regexp,[data-theme="dark"] .md-body .hljs-addition{color:#98c379;}' +
  '[data-theme="dark"] .md-body .hljs-number,[data-theme="dark"] .md-body .hljs-literal,[data-theme="dark"] .md-body .hljs-attr{color:#d19a66;}' +
  '[data-theme="dark"] .md-body .hljs-title,[data-theme="dark"] .md-body .hljs-name,[data-theme="dark"] .md-body .hljs-section{color:#61afef;}' +
  '[data-theme="dark"] .md-body .hljs-built_in,[data-theme="dark"] .md-body .hljs-type{color:#e5c07b;}' +
  '[data-theme="dark"] .md-body .hljs-symbol,[data-theme="dark"] .md-body .hljs-bullet,[data-theme="dark"] .md-body .hljs-meta,[data-theme="dark"] .md-body .hljs-selector-id,[data-theme="dark"] .md-body .hljs-variable,[data-theme="dark"] .md-body .hljs-template-variable{color:#56b6c2;}' +
  '[data-theme="dark"] .md-body .hljs-deletion{color:#e06c75;}' +
  // Theme-neutral embed chrome: LIGHT fallbacks by default, dark fallbacks only under
  // [data-theme="dark"]. The old dark-hex fallbacks rendered black boxes inside light-themed
  // apps that don't define the daisyUI --color-base-* variables (AEB-2 finding).
  '.md-body .md-mem{border:1px solid var(--color-base-300,#d8dde4);border-radius:8px;padding:.5em .8em .7em;margin:1em 0;background:var(--color-base-200,#f4f5f7);}' +
  '[data-theme="dark"] .md-body .md-mem{border-color:var(--color-base-300,#3a3a3a);background:var(--color-base-200,#1c1c1c);}' +
  '.md-body .md-mem-head{display:flex;align-items:center;gap:.6em;font-size:.78rem;opacity:.75;margin-bottom:.35em;}' +
  '.md-body .md-mem-title{font-family:ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere;flex:1;}' +
  '.md-body .md-mem-refresh{border:none;background:transparent;color:inherit;cursor:pointer;border-radius:4px;padding:0 .3em;font-size:.9rem;}' +
  '.md-body .md-mem table{margin:.3em 0 0;}' +
  '.md-body .md-mem-note{opacity:.75;font-size:.88rem;padding:.2em 0;}' +
  '.md-body .md-mem-err{color:#e06c75;opacity:1;}' +
  '.md-body .md-mem-more{opacity:.7;font-size:.78rem;margin-top:.3em;}' +
  '.md-body .md-mem-value{white-space:pre-wrap;overflow-wrap:anywhere;}';
function injectRichCss() {
  if (document.getElementById('aimeat-md-rich-styles')) return;
  var s = document.createElement('style');
  s.id = 'aimeat-md-rich-styles';
  s.textContent = RICH_CSS;
  (document.head || document.documentElement).appendChild(s);
}
var _scriptP = {};
// A script that does not load rejects, so the caller's fallback to the safe subset applies.
function loadScript(src) {
  if (_scriptP[src]) return _scriptP[src];
  _scriptP[src] = new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = src;
    s.onload = function () { resolve(undefined); };
    s.onerror = function () { delete _scriptP[src]; reject(new Error('failed to load ' + src)); };
    document.head.appendChild(s);
  });
  return _scriptP[src];
}
var _richP = null;
function ensureRich() {
  if (window.markdownit && window.DOMPurify) return Promise.resolve();
  if (_richP) return _richP;
  // The five files come from THIS node (/lib/, public/lib/VENDORED.md), as mermaid does below: an
  // app that renders markdown makes no request to an outside host, and it works on a node whose
  // browsers cannot reach one. Until 2026-12-19 they came from cdn.jsdelivr.net with a sha384 each;
  // each vendored file is checked against its npm tarball when it is added.
  // Exact versions, never a range (secaudit2026oct26): markdown-it is 14.3.3, the first release
  // with none of the quadratic-time advisories; DOMPurify is on the 3.5 line, because the 3.4 line
  // has ended.
  var lib = NODE_URL + '/lib/';
  _richP = loadScript(lib + 'markdown-it@14.3.3/markdown-it.min.js').then(function () {
    return Promise.all([
      loadScript(lib + 'markdown-it-task-lists@2.1.1/markdown-it-task-lists.min.js').catch(function () {}),
      loadScript(lib + 'markdown-it-footnote@4.1.0/markdown-it-footnote.min.js').catch(function () {}),
      loadScript(lib + 'dompurify@3.5.2/purify.min.js'),
      loadScript(lib + 'highlightjs@11.13.0/highlight.min.js').catch(function () {}),
    ]);
  }).catch(function (e) { _richP = null; throw e; });
  return _richP;
}
var _mermaidP = null, _mmSeq = 0;
function loadMermaid() {
  if (window.mermaid) return Promise.resolve(window.mermaid);
  if (_mermaidP) return _mermaidP;
  _mermaidP = new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = NODE_URL + '/lib/mermaid@12/mermaid.min.js'; // vendored on the node, ~5.5MB — lazy
    s.onload = function () {
      try {
        window.mermaid.initialize({
          startOnLoad: false, securityLevel: 'strict', flowchart: { htmlLabels: false },
          suppressErrorRendering: true, // parse errors must NOT inject mermaid's error bomb into <body>
          theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'neutral',
        });
        resolve(window.mermaid);
      } catch (e) { reject(e); }
    };
    s.onerror = function () { _mermaidP = null; reject(new Error('mermaid load failed')); };
    document.head.appendChild(s);
  });
  return _mermaidP;
}
function renderMermaids(container) {
  var nodes = container.querySelectorAll('pre.md-mermaid');
  if (!nodes.length) return;
  loadMermaid().then(function (mm) {
    nodes.forEach(function (preEl) {
      mm.render('aimd-' + (_mmSeq++), preEl.textContent || '').then(function (r) {
        if (!preEl.isConnected) return;
        var d = document.createElement('div');
        d.className = 'md-mermaid-svg';
        d.innerHTML = r.svg; // mermaid output, securityLevel:'strict'
        preEl.replaceWith(d);
      }).catch(function () { preEl.classList.add('md-mermaid-err'); /* keep raw source visible */ });
    });
  }).catch(function () { /* renderer unavailable — raw source stays */ });
}
// ── live memory embeds (aimeat-memory fence) ──
function parseEmbedSpec(text) {
  var spec = {};
  String(text || '').split('\n').forEach(function (line) {
    var m = line.match(/^\s*([a-zA-Z_-]+)\s*[:=]\s*(.+?)\s*$/);
    if (!m) return;
    var k = m[1].toLowerCase();
    if (k === 'fields') spec.fields = m[2].split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    else spec[k] = m[2];
  });
  return spec;
}
function memCellText(v) {
  if (v == null) return '—';
  var s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > 160 ? s.slice(0, 160) + '…' : s;
}
function isPlainObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function buildMemBody(spec, value) {
  var view = (spec.view || 'auto').toLowerCase();
  if (view === 'auto') {
    if (Array.isArray(value)) view = value.length && value.every(isPlainObj) ? 'table' : 'list';
    else if (isPlainObj(value)) view = 'props';
    else view = 'value';
  }
  if (view === 'json') return el('pre', { 'class': 'md-pre', tabindex: '0' }, el('code', { 'class': 'md-code' }, JSON.stringify(value, null, 2)));
  if (view === 'table') {
    var rows = (Array.isArray(value) ? value : []).filter(isPlainObj);
    var cols = (spec.fields && spec.fields.length) ? spec.fields : [];
    if (!cols.length) {
      rows.forEach(function (r) { Object.keys(r).forEach(function (k) { if (cols.indexOf(k) < 0 && cols.length < 10) cols.push(k); }); });
    }
    var table = el('table', null, [
      el('thead', null, el('tr', null, cols.map(function (c) { return el('th', null, c); }))),
      el('tbody', null, rows.slice(0, 200).map(function (r) {
        return el('tr', null, cols.map(function (c) { return el('td', null, memCellText(r[c])); }));
      })),
    ]);
    var out = [table];
    if (rows.length > 200) out.push(el('div', { 'class': 'md-mem-more' }, '… ' + (rows.length - 200) + ' ' + memoryWords(pageLang()).moreRows));
    return el('div', null, out);
  }
  if (view === 'props') {
    var obj = isPlainObj(value) ? value : {};
    return el('table', null, el('tbody', null, Object.keys(obj).map(function (k) {
      return el('tr', null, [el('th', null, k), el('td', null, memCellText(obj[k]))]);
    })));
  }
  if (view === 'list') {
    var arr = Array.isArray(value) ? value : [value];
    return el('ul', null, arr.slice(0, 200).map(function (v) { return el('li', null, memCellText(v)); }));
  }
  return el('div', { 'class': 'md-mem-value' }, memCellText(value));
}
/** Live blocks of one document that load by themselves, and how many read at once on the page. */
var LIVE_AUTO = 50, LIVE_AT_ONCE = 4;
var liveWaiting = [], liveReading = 0;
/** @type {WeakMap<Element, () => void>} what reads a live block again */
var liveReload = new WeakMap();

/** Read a live block when its turn comes. */
function liveTurn(read) {
  liveWaiting.push(read);
  liveNext();
}
function liveNext() {
  while (liveReading < LIVE_AT_ONCE && liveWaiting.length) {
    liveReading++;
    liveWaiting.shift()().then(liveDone, liveDone);
  }
}
function liveDone() { liveReading--; liveNext(); }

// WHAT ONE PERSON READ LEAVES THE PAGE WITH THEM. A live block holds the reader's own memory.
onPersonChange(function () {
  document.querySelectorAll('.md-mem').forEach(function (box) {
    var again = liveReload.get(box);
    if (again) again();
  });
});

function renderOneEmbed(preEl, auto) {
  var spec = parseEmbedSpec(preEl.textContent || '');
  var w = memoryWords(pageLang());
  var box = el('div', { 'class': 'md-mem' });
  var title = el('span', { 'class': 'md-mem-title' }, spec.title || spec.key || 'aimeat-memory');
  var refresh = el('button', { type: 'button', 'class': 'md-mem-refresh', title: w.refresh }, '↻');
  box.appendChild(el('div', { 'class': 'md-mem-head' }, [title, refresh]));
  var body = el('div', { 'class': 'md-mem-note' }, w.loading);
  box.appendChild(body);
  function setBody(node) { box.replaceChild(node, body); body = node; }
  function note(msg, err) { setBody(el('div', { 'class': 'md-mem-note' + (err ? ' md-mem-err' : '') }, msg)); }
  var round = 0;
  async function load() {
    if (!spec.key) { note(w.noKey, true); return; }
    var mine = ++round;   // an answer for the person before is not shown
    try {
      var envl;
      if (spec.owner) {
        var r = await publicFetch(NODE_URL + '/v1/memory/' + encodeURIComponent(spec.owner) + '/' + encodeURIComponent(spec.key));
        envl = await r.json();
        if (mine !== round) return;
      } else {
        var auth = window.AIMEAT && window.AIMEAT.auth;
        var s = auth && auth.getSession && auth.getSession();
        if (!s || !s.jwt) { note(w.signIn, true); return; }
        // owner_scope: resolve keys across the owner's identities (agents included)
        envl = await s.fetch('/v1/memory/' + encodeURIComponent(spec.key) + '?owner_scope=true');
        if (envl && typeof envl.json === 'function') envl = await envl.json();
        if (mine !== round) return;
      }
      if (!envl || envl.ok === false) {
        var code = (envl && envl.error && envl.error.code) || '';
        if (code === 'NOT_FOUND') note(w.notFound, true);
        else if (code === 'AUTH_REQUIRED') note(w.signIn, true);
        else if (/SCOPE|FORBIDDEN|CONSENT|ACCESS|DENIED/.test(code)) note(w.noPermission, true);
        else note(w.failed + ' (' + ((envl && envl.error && envl.error.message) || code || '?') + ')', true);
        return;
      }
      var value = envl.data ? envl.data.value : undefined;
      if (value == null) { note(w.empty); return; }
      setBody(buildMemBody(spec, value));
    } catch (e) { if (mine === round) note(w.failed + ' (' + ((e && e.message) || '?') + ')', true); }
  }
  // A block that waits for its button holds nothing of anybody's, so it goes on waiting for it.
  function again() { round++; note(w.loading); liveReload.set(box, again); liveTurn(load); }
  refresh.addEventListener('click', again);
  preEl.replaceWith(box);
  if (auto) again(); else note(w.waiting);
}
function renderMemoryEmbeds(container) {
  container.querySelectorAll('pre.md-mem-src').forEach(function (p, n) { renderOneEmbed(p, n < LIVE_AUTO); });
}

var _mdit = null;
function getMdIt() {
  if (_mdit) return _mdit;
  if (!window.markdownit) return null;
  var m = window.markdownit({
    html: false, linkify: true,
    highlight: function (code, lang) {
      if (window.hljs && code.length < 30000) {
        try {
          if (lang && window.hljs.getLanguage(lang)) return window.hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
        } catch { /* highlight failed — fall through to escaped */ }
      }
      return ''; // markdown-it escapes the code itself
    },
  });
  try { if (window.markdownitTaskLists) m.use(window.markdownitTaskLists); } catch { /* plugin optional */ }
  try { if (window.markdownitFootnote) m.use(window.markdownitFootnote); } catch { /* plugin optional */ }
  var defFence = m.renderer.rules.fence || function (t, i, o, e, s) { return s.renderToken(t, i, o); };
  m.renderer.rules.fence = function (tokens, idx, options, env, self) {
    var t = tokens[idx];
    var info = String(t.info || '').trim().toLowerCase();
    if (info === 'mermaid') {
      return '<pre class="md-mermaid">' + m.utils.escapeHtml(t.content) + '</pre>\n';
    }
    if (info === 'aimeat-memory') {
      return '<pre class="md-mem-src">' + m.utils.escapeHtml(t.content) + '</pre>\n';
    }
    return defFence(tokens, idx, options, env, self);
  };
  _mdit = m;
  return m;
}
// Full pipeline render. Resolves to the div.md-body element (also mounted into target when given).
// Any failure to load the CDN deps falls back to the dependency-free safe-subset render().
// opts.wikiLinks rewrites the page links before either path parses the text.
/**
 * @param {string} text
 * @param {string|Element|null} [target]
 * @param {RenderOptions} [opts]
 * @returns {Promise<HTMLElement>}
 */
async function renderRich(text, target, opts) {
  text = prepare(typeof text === 'string' ? text : '', opts);
  var div;
  try {
    await ensureRich();
    injectRichCss();
    var m = getMdIt();
    if (!m || !window.DOMPurify) throw new Error('rich pipeline unavailable');
    div = el('div', { 'class': 'md-body' });
    div.innerHTML = window.DOMPurify.sanitize(m.render(text));
    div.querySelectorAll('a[href]').forEach(function (a) {
      a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer nofollow');
    });
    div.querySelectorAll('input[type=checkbox]').forEach(function (cb) { /** @type {HTMLInputElement} */ (cb).disabled = true; });
    renderMermaids(div);
  } catch {
    div = render(text);
  }
  injectRichCss();
  renderMemoryEmbeds(div); // resolves in both paths — the safe-subset fallback also marks the fence
  if (target) {
    var t = typeof target === 'string' ? document.querySelector(target) : target;
    if (t) { t.innerHTML = ''; t.appendChild(div); }
  }
  return div;
}

var CSS = '.md-body{line-height:1.6;color:var(--color-base-content,#e6e6e6);word-wrap:break-word;}' +
  '.md-body>:first-child{margin-top:0;}.md-body>:last-child{margin-bottom:0;}' +
  '.md-body h1,.md-body h2,.md-body h3,.md-body h4,.md-body h5,.md-body h6{font-weight:700;line-height:1.3;margin:1.8em 0 .6em;}' +
  '.md-body h1{font-size:1.7rem;padding-bottom:.3em;border-bottom:2px solid var(--color-base-300,#3a3a3a);margin-top:.2em;}' +
  '.md-body h2{font-size:1.32rem;padding-bottom:.25em;border-bottom:1px solid var(--color-base-300,#3a3a3a);}' +
  '.md-body h3{font-size:1.13rem;}.md-body h4{font-size:1rem;}.md-body h5{font-size:.9rem;}.md-body h6{font-size:.85rem;opacity:.7;}' +
  '.md-body p{margin:.85em 0;}.md-body ul,.md-body ol{margin:.7em 0;padding-left:1.7em;}' +
  '.md-body ul{list-style:disc;}.md-body ol{list-style:decimal;}.md-body li{margin:.32em 0;padding-left:.2em;}' +
  '.md-body a{color:var(--color-primary,#4f9eff);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:.18em;}.md-body a:hover{text-decoration-thickness:2px;}' +
  '.md-body strong{font-weight:700;}.md-body em{font-style:italic;}' +
  '.md-body .md-code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.85em;background:var(--color-base-200,#1c1c1c);padding:.12em .42em;border-radius:4px;border:1px solid var(--color-base-300,#3a3a3a);}' +
  '.md-body .md-pre{background:var(--color-base-200,#1c1c1c);border:1px solid var(--color-base-300,#3a3a3a);border-radius:8px;padding:.9em 1.1em;overflow-x:auto;margin:1em 0;line-height:1.5;}' +
  '.md-body .md-pre .md-code{background:none;border:none;padding:0;font-size:.84rem;white-space:pre;}' +
  '.md-body blockquote{margin:1em 0;padding:.3em 1.1em;border-left:3px solid var(--color-primary,#4f9eff);background:var(--color-base-200,#1c1c1c);border-radius:0 6px 6px 0;opacity:.85;}' +
  '.md-body blockquote p{margin:.4em 0;}' +
  '.md-body table{border-collapse:collapse;margin:1em 0;width:100%;font-size:.9rem;display:block;overflow-x:auto;}' +
  '.md-body th,.md-body td{border:1px solid var(--color-base-300,#3a3a3a);padding:.45em .75em;text-align:left;vertical-align:top;}' +
  '.md-body th{background:var(--color-base-200,#1c1c1c);font-weight:600;}.md-body tbody tr:nth-child(even){background:var(--color-base-200,#1c1c1c);}' +
  '.md-body .md-img{max-width:100%;height:auto;border-radius:6px;margin:.6em 0;}' +
  '.md-body hr,.md-body .md-hr{border:none;border-top:1px solid var(--color-base-300,#3a3a3a);margin:1.6em 0;}';

function injectCss() {
  if (document.getElementById('aimeat-md-styles')) return;
  var s = document.createElement('style');
  s.id = 'aimeat-md-styles';
  s.textContent = CSS;
  (document.head || document.documentElement).appendChild(s);
}
injectCss();

// ── citations ───────────────────────────────────────────────────────────────
// LLM-written prose cites its sources in at least three conventions, often mixed
// inside ONE document: a trailing `Source:`/`Sources:` line, inline lenticular
// 【https://…】 brackets (a model artifact no markdown renderer linkifies, so it
// renders as literal junk), and bare inline URLs. Every app that displays agent
// output re-invented this parse, and the hand-rolled URL regexes kept forgetting
// to exclude 】 — which silently puts the bracket inside the href and breaks the
// link. One implementation, here, next to the renderer that consumes it.
var CITE_URL_RE = /https?:\/\/[^\s,;)\]}"'【】]+/g;

// Link shorteners hide their destination, so a UI cannot show a trustworthy
// publisher name for them. Reported separately rather than silently.
var SHORTENERS = ['lnkd.in', 'bit.ly', 't.co', 'ow.ly', 'tinyurl.com', 'buff.ly', 'goo.gl', 'is.gd', 'rb.gy'];

/**
 * Split cited sources out of prose.
 * @param {string} text
 * @param {{stripInline?: boolean}} [opts] stripInline (default true): remove the
 *   bracketed/trailing citation noise from `body`. Bare inline URLs are left in place.
 * @returns {{body: string, sources: Array<{url: string, host: string, shortened: boolean}>}}
 */
function citations(text, opts) {
  var strip = !opts || opts.stripInline !== false;
  var body = String(text == null ? '' : text);
  var seen = Object.create(null);
  var out = [];
  function push(u) {
    u = String(u).replace(/([^.,;:])[.,;:]+$/, '$1');
    if (!u || seen[u]) return;
    seen[u] = 1;
    var host;
    try { host = new URL(u).hostname.replace(/^www\./, ''); } catch { host = ''; }
    out.push({ url: u, host: host, shortened: SHORTENERS.indexOf(host) >= 0 });
  }
  body = body.replace(/【\s*(https?:\/\/[^【】\s]+)\s*】/g, function (m, u) { push(u); return strip ? '' : m; });
  body = body.replace(/^[ \t]*Sources?[ \t]*:[ \t]*(.*)$/gim, function (m, rest) {
    (String(rest).match(CITE_URL_RE) || []).forEach(push);
    return strip ? '' : m;
  });
  (body.match(CITE_URL_RE) || []).forEach(push);
  if (strip) body = body.replace(/(^|[^ \t])[ \t]+$/gm, '$1').replace(/\n{3,}/g, '\n\n').trim();
  return { body: body, sources: out };
}

/**
 * The page-link rewrite on its own, with this library's scheme rule.
 * @param {string} text
 * @param {RenderOptions['wikiLinks']} resolve
 * @returns {string}
 */
function wikiLinksMd(text, resolve) { return prepare(typeof text === 'string' ? text : '', { wikiLinks: resolve }); }

attach('md', { render: render, renderToString: renderToString, renderRich: renderRich, sanitizeHref: sanitizeHref, sanitizeImgSrc: sanitizeImgSrc, citations: citations, wikiLinks: wikiLinksMd });
