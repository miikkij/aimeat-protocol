/**
 * @file markdown/wiki-links.js
 * @description Page links for aimeat-markdown. wikiLinks() rewrites each [[Target]] and
 *   [[Target|Label]] in markdown text into an ordinary markdown link, [Label](href), with the href
 *   the app's resolver gives for the target. A target the resolver does not know (it answers null)
 *   stays as its label text with no link. Before this, every app that wrote page links ran its own
 *   pre-pass in front of the renderer.
 *
 *   THE RESOLVER IS SYNCHRONOUS. resolve(target) answers a string href or null at once: an app keeps
 *   its page list in memory and looks the target up there. A resolver that answers a Promise (or
 *   anything that is not a string) counts as null, so the label stays as text.
 *
 *   WHAT IS LEFT AS IT IS: a link inside a code span or inside a code fence; an embed (![[x]]); a
 *   target over 200 characters; an empty target; a target or label that holds a bracket or a line
 *   break. Every href passes the library's scheme rule (sanitizeHref), so a javascript: address
 *   never becomes a link.
 *
 *   ONE PASS, LINEAR TIME: the text is scanned once with indexOf and bounded character loops, with
 *   no regular expression that can backtrack. A scan that fails always moves the position to where
 *   it stopped, so no character is read more than a fixed number of times.
 * @structure MAX_TARGET · wikiLinks(text, opts) · scanSegment (code spans) · fenceOpen/fenceCloses
 *   (code fences) · linkText (one [[...]] to its markdown) · safeHref (escape for the link syntax)
 * @usage import { wikiLinks } from './wiki-links.js';
 *   wikiLinks('See [[Home|the front page]].', { resolve: t => pages[t] ? '#/' + t : null })
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-markdown-and-aimeat-editor-serve-their-libraries-from).
 */
import { sanitizeHref as coreSanitizeHref } from '../_core/safe-href.js';

/** The longest target (and the longest label) that becomes a link, in characters. */
export const MAX_TARGET = 200;

var BT = String.fromCharCode(96); // backtick

/**
 * @typedef {object} WikiLinkOptions
 * @property {(target: string) => (string|null|undefined)} resolve  the href for a target, or null
 *   when the app has no such page; synchronous
 * @property {(target: string, label: string) => string} [mark]  the markdown written for a target
 *   the resolver does not know; the default is the label as it was written
 * @property {(url: string) => (string|null)} [sanitize]  the scheme rule; the default is the shared
 *   one in _core/safe-href.js, and markdown/index.js passes its own copy of the same rule
 */

/**
 * Escape an href for the markdown link syntax: the plain renderer ends a link at the first closing
 * parenthesis, and markdown-it ends it at a space, so both are percent-encoded with the angle brackets.
 * @param {string} href
 * @returns {string}
 */
function safeHref(href) {
  var out = '';
  for (var i = 0; i < href.length; i++) {
    var c = href[i];
    if (c === ' ') out += '%20';
    else if (c === '(') out += '%28';
    else if (c === ')') out += '%29';
    else if (c === '<') out += '%3C';
    else if (c === '>') out += '%3E';
    else out += c;
  }
  return out;
}

/**
 * The markdown for one page link whose target and label are known.
 * @param {string} target
 * @param {string} label
 * @param {WikiLinkOptions} opts
 * @param {(url: string) => (string|null)} sanitize
 * @returns {string}
 */
function linkText(target, label, opts, sanitize) {
  var href;
  try {
    var r = opts.resolve(target);
    href = typeof r === 'string' ? sanitize(r) : null;
  } catch (e) {
    console.warn('[aimeat-markdown] The page-link resolver failed for "' + target + '", so it stays plain text:', e);
    href = null;
  }
  if (href) return '[' + label + '](' + safeHref(href) + ')';
  if (typeof opts.mark === 'function') {
    try { return String(opts.mark(target, label)); } catch (e) {
      console.warn('[aimeat-markdown] The page-link mark() failed for "' + target + '", so its label stays plain text:', e);
      return label;
    }
  }
  return label;
}

/**
 * Try to read one [[...]] that starts at position i (the first bracket). Answers the markdown that
 * replaces it and where the text continues, or the position where the scan stopped when it is not a
 * page link (the caller copies the text up to there as it is).
 * @param {string} text
 * @param {number} i
 * @param {number} end  the end of the segment being scanned
 * @param {WikiLinkOptions} opts
 * @param {(url: string) => (string|null)} sanitize
 * @returns {{ out: string|null, next: number }}
 */
function readLink(text, i, end, opts, sanitize) {
  var j = i + 2;
  var pipe = -1;
  var limit = Math.min(end, i + 2 + MAX_TARGET * 2 + 1);
  while (j < limit) {
    var c = text[j];
    if (c === ']') {
      if (text[j + 1] !== ']') return { out: null, next: j };
      var target = (pipe < 0 ? text.slice(i + 2, j) : text.slice(i + 2, pipe)).trim();
      var label = pipe < 0 ? target : text.slice(pipe + 1, j).trim();
      if (!target || target.length > MAX_TARGET || label.length > MAX_TARGET) return { out: null, next: j + 2 };
      if (!label) label = target;
      return { out: linkText(target, label, opts, sanitize), next: j + 2 };
    }
    // A bracket may start the real link one character back ([[[Page]] holds [[Page]]).
    if (c === '[') return { out: null, next: j - 1 };
    if (c === '\n' || c === '\r' || c === BT) return { out: null, next: j };
    if (c === '|' && pipe < 0) {
      if (j - (i + 2) > MAX_TARGET) return { out: null, next: j };
      pipe = j;
    }
    j++;
  }
  return { out: null, next: j };
}

/**
 * Every backtick run in a part of the text, grouped by its length: the start positions in order,
 * and a cursor the scan moves forward. One pass with indexOf.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {Record<number, { at: number[], p: number }>}
 */
function backtickRuns(text, start, end) {
  /** @type {Record<number, { at: number[], p: number }>} */
  var runs = {};
  var k = start;
  for (;;) {
    var b = text.indexOf(BT, k);
    if (b < 0 || b >= end) break;
    var m = 1;
    while (b + m < end && text[b + m] === BT) m++;
    if (!runs[m]) runs[m] = { at: [], p: 0 };
    runs[m].at.push(b);
    k = b + m;
  }
  return runs;
}

/**
 * Rewrite the page links in a part of the text that is outside code fences, keeping code spans as
 * they are. A code span is a run of N backticks closed by the next run of exactly N; a run with no
 * such close is literal. The runs are listed once per segment (backtickRuns), and the close of a
 * run is the next one of the same length, found by moving that length's cursor forward, so a text
 * of many unclosed runs is still read a fixed number of times.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {WikiLinkOptions} opts
 * @param {(url: string) => (string|null)} sanitize
 * @returns {string}
 */
function scanSegment(text, start, end, opts, sanitize) {
  /** @type {Record<number, { at: number[], p: number }>|null} */
  var runs = null;
  var out = '';
  var copied = start;
  var i = start;
  while (i < end) {
    var c = text[i];
    if (c === BT) {
      if (!runs) runs = backtickRuns(text, start, end);
      var n = 1;
      while (i + n < end && text[i + n] === BT) n++;
      var same = runs[n];
      if (same) {
        while (same.p < same.at.length && same.at[same.p] <= i) same.p++;
        if (same.p < same.at.length) { i = same.at[same.p] + n; continue; }
      }
      i += n;
      continue;
    }
    if (c === '[' && text[i + 1] === '[' && (i === 0 || text[i - 1] !== '!')) {
      var r = readLink(text, i, end, opts, sanitize);
      if (r.out !== null) {
        out += text.slice(copied, i) + r.out;
        copied = r.next;
        i = r.next;
      } else {
        i = Math.max(r.next, i + 1);
      }
      continue;
    }
    i++;
  }
  return out + text.slice(copied, end);
}

/**
 * When the line opens a code fence (up to three spaces, then three or more backticks or tildes),
 * the fence character and the run length; otherwise null.
 * @param {string} line
 * @returns {{ ch: string, n: number }|null}
 */
function fenceOpen(line) {
  var p = 0;
  while (p < 3 && line[p] === ' ') p++;
  var ch = line[p];
  if (ch !== BT && ch !== '~') return null;
  var n = 0;
  while (line[p + n] === ch) n++;
  if (n < 3) return null;
  // A backtick fence's info string holds no backtick.
  if (ch === BT && line.indexOf(BT, p + n) >= 0) return null;
  return { ch: ch, n: n };
}

/**
 * Whether the line closes the fence: the same character, at least as many, then only spaces.
 * @param {string} line
 * @param {{ ch: string, n: number }} f
 * @returns {boolean}
 */
function fenceCloses(line, f) {
  var p = 0;
  while (p < 3 && line[p] === ' ') p++;
  var n = 0;
  while (line[p + n] === f.ch) n++;
  if (n < f.n) return false;
  for (var q = p + n; q < line.length; q++) {
    var c = line[q];
    if (c !== ' ' && c !== '\t' && c !== '\r') return false;
  }
  return true;
}

/**
 * Rewrite [[Target]] and [[Target|Label]] into markdown links through the app's resolver.
 * @param {string} text  markdown
 * @param {WikiLinkOptions | ((target: string) => (string|null|undefined))} opts  the options, or the
 *   resolver alone
 * @returns {string}  the markdown with each known page link written as [Label](href)
 */
export function wikiLinks(text, opts) {
  var src = typeof text === 'string' ? text : '';
  /** @type {WikiLinkOptions} */
  var o = typeof opts === 'function' ? { resolve: opts } : /** @type {WikiLinkOptions} */ (opts);
  if (!o || typeof o.resolve !== 'function' || src.indexOf('[[') < 0) return src;
  var sanitize = typeof o.sanitize === 'function' ? o.sanitize : coreSanitizeHref;
  var out = '';
  var segStart = 0;
  var pos = 0;
  /** @type {{ ch: string, n: number }|null} */
  var fence = null;
  while (pos < src.length) {
    var nl = src.indexOf('\n', pos);
    var lineEnd = nl < 0 ? src.length : nl;
    var next = nl < 0 ? src.length : nl + 1;
    var line = src.slice(pos, lineEnd);
    if (fence) {
      // Inside a code fence, the closing line included: copied as it is.
      out += src.slice(pos, next);
      if (fenceCloses(line, fence)) fence = null;
      segStart = next;
    } else {
      var f = fenceOpen(line);
      if (f) {
        out += scanSegment(src, segStart, pos, o, sanitize) + src.slice(pos, next);
        fence = f;
        segStart = next;
      }
    }
    pos = next;
  }
  // A fence left open runs to the end of the text, as markdown reads it.
  if (!fence) out += scanSegment(src, segStart, src.length, o, sanitize);
  return out;
}
