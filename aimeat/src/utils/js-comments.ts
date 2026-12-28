/**
 * @file src/utils/js-comments.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description JavaScript with its comments taken out, for a check that reads code by its text.
 *
 *   A string, a template and a regular expression literal are stepped over whole, so an address in a
 *   string (`'https://…'`) takes nothing of its line away. WHERE THE TEXT CAN BE READ IN TWO WAYS, IT
 *   STAYS: a slash after `)` or `}` is taken as a division, a `//` behind a backslash as part of a
 *   literal, and a block comment that never ends is left in place. A caller that looks for a use then
 *   finds one too many, never one too few.
 *
 *   One pass: every character is read once, except the text of a possible regular expression literal,
 *   which is at most LITERAL_MAX characters.
 * @structure withoutJsComments(code)
 * @usage withoutJsComments("a(); // b()\nc('x//y');")   // "a(); \nc('x//y');"
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial, for services/extension/asking-extensions.ts.
 */

const LITERAL_MAX = 1000;
/** After one of these words a slash begins a literal; after any other word it divides. */
const BEFORE_LITERAL = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'throw', 'await', 'yield', 'instanceof']);

/** Does a slash whose last code character before it is at `prev` begin a regular expression literal? */
function literalMayStart(code: string, prev: number): boolean {
  if (prev < 0) return true;
  if (/[)\]}'"`.]/.test(code[prev]!)) return false;
  if (!/[\w$]/.test(code[prev]!)) return true;
  const word = /(?<![\w$.])[a-z]+$/.exec(code.slice(Math.max(0, prev - 11), prev + 1))?.[0];
  return word !== undefined && BEFORE_LITERAL.has(word);
}

/** The place after the literal that begins at `from`, or -1 when none ends on that line. */
function literalEnd(code: string, from: number): number {
  let inClass = false;
  for (let i = from + 1; i < code.length && i < from + LITERAL_MAX; i++) {
    const c = code[i];
    if (c === '\n') return -1;
    if (c === '\\') i++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) return i + 1;
  }
  return -1;
}

/** The place after the string that begins at `from`; one without its end stops at the end of the line. */
function stringEnd(code: string, from: number): number {
  for (let i = from + 1; i < code.length; i++) {
    if (code[i] === '\\') i++;
    else if (code[i] === code[from]) return i + 1;
    else if (code[i] === '\n') return i;
  }
  return code.length;
}

/** Where the text of a template read from `from` stops: after its closing mark, or after the `${` of a part with code. */
function templateStop(code: string, from: number): { at: number; code: boolean } {
  for (let i = from; i < code.length; i++) {
    if (code[i] === '\\') i++;
    else if (code[i] === '`') return { at: i + 1, code: false };
    else if (code[i] === '$' && code[i + 1] === '{') return { at: i + 2, code: true };
  }
  return { at: code.length, code: false };
}

/** `code` without its line comments, and with a space in place of each block comment. */
export function withoutJsComments(code: string): string {
  let out = '';
  let copied = 0;
  let prev = -1;
  let blockEnds = true;
  /** The braces open inside each `${ … }` that is being read, the innermost last. */
  const parts: number[] = [];
  const cut = (from: number, to: number, by: string): number => { out += code.slice(copied, from) + by; copied = to; return to; };
  const template = (from: number): number => {
    const stop = templateStop(code, from);
    if (stop.code) parts.push(0);
    prev = stop.at - 1;
    return stop.at;
  };
  for (let i = 0; i < code.length;) {
    const c = code[i]!;
    if (c === '/' && code[i + 1] === '/' && code[i - 1] !== '\\') {
      const end = code.indexOf('\n', i);
      i = cut(i, end < 0 ? code.length : end, '');
      continue;
    }
    if (c === '/' && code[i + 1] === '*' && blockEnds) {
      const end = code.indexOf('*/', i + 2);
      blockEnds = end >= 0;
      if (blockEnds) { i = cut(i, end + 2, ' '); continue; }
    }
    if (c === '`') { i = template(i + 1); continue; }
    if (c === '}' && parts.at(-1) === 0) { parts.pop(); i = template(i + 1); continue; }
    if (c === '{' && parts.length) parts[parts.length - 1]! += 1;
    if (c === '}' && parts.length) parts[parts.length - 1]! -= 1;
    let next = i + 1;
    if (c === '"' || c === "'") next = stringEnd(code, i);
    else if (c === '/' && literalMayStart(code, prev)) next = Math.max(next, literalEnd(code, i));
    if (!/\s/.test(c)) prev = next - 1;
    i = next;
  }
  return out + code.slice(copied);
}
