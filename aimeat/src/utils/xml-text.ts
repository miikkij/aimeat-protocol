/**
 * @file src/utils/xml-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Text for an XML 1.0 document: escaped, and without the characters XML 1.0 has no way to
 *   write. A control character pasted into a name or a line makes the whole document unreadable to every
 *   parser, escaped or not (XML 1.0, production [2] Char), so it is left out.
 * @structure xmlText(value)
 * @usage `<ArticleName>${xmlText(line.description)}</ArticleName>`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44: F-8af503587c).
 */

/** Everything outside XML 1.0 Char: control characters but tab, LF and CR, lone surrogates, U+FFFE, U+FFFF. */
const NOT_XML = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

/** Escapes & < > " for element text and quoted attributes, and drops what XML 1.0 cannot carry. */
export function xmlText(value: string): string {
  return value.replace(NOT_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
