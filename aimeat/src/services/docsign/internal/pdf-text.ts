/**
 * @file src/services/docsign/internal/pdf-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The text of a PDF string: a literal string's escapes, UTF-16BE with a byte order mark,
 *   raw UTF-8 and PDFDocEncoding, and the hex form. Used for the signature fields a reader shows
 *   (pdf-extract.ts) and for the form field names a signature locks (pdf-changes.ts).
 * @structure pdfLiteral · pdfText
 * @usage const name = pdfText({ v: 'Alice', hex: false });
 * @version-history
 *   v1.0.0 — 2026-12-23 — pdfLiteral moved here from pdf-extract.ts unchanged; pdfText added (security
 *     review portion 51).
 */

/** Decode a PDF literal string's escapes, enough for names and reasons (not a full PDF lexer). */
export function pdfLiteral(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== '\\') { out += ch; continue; }
    const nx = raw[++i];
    if (nx === undefined) break;
    if (nx === 'n') out += '\n';
    else if (nx === 'r') out += '\r';
    else if (nx === 't') out += '\t';
    else if (/[0-7]/.test(nx)) {
      let oct = nx;
      while (oct.length < 3 && /[0-7]/.test(raw[i + 1] ?? '')) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else out += nx;
  }
  // UTF-16BE with a byte order mark is how PDF writes non-Latin text in a string.
  if (out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    const bytes = Buffer.from(out.slice(2), 'latin1');
    if (bytes.length % 2 === 1) return bytes.subarray(0, bytes.length - 1).swap16().toString('utf16le');
    return Buffer.from(bytes).swap16().toString('utf16le');
  }
  // Some writers put raw UTF-8 in a string; the standard says PDFDocEncoding. Try the first, fall
  // back to the second.
  const utf8 = Buffer.from(out, 'latin1').toString('utf8');
  if (!utf8.includes('�')) return utf8;
  return [...out].map((ch) => PDF_DOC_ENCODING[ch.charCodeAt(0)] ?? ch).join('');
}

/** PDFDocEncoding where it differs from Latin-1 (ISO 32000-1, Annex D.2). */
const PDF_DOC_ENCODING: Record<number, string> = {
  0x80: '•', 0x81: '†', 0x82: '‡', 0x83: '…', 0x84: '—', 0x85: '–',
  0x86: 'ƒ', 0x87: '⁄', 0x88: '‹', 0x89: '›', 0x8a: '−', 0x8b: '‰',
  0x8c: '„', 0x8d: '“', 0x8e: '”', 0x8f: '‘', 0x90: '’', 0x91: '‚',
  0x92: '™', 0x93: 'ﬁ', 0x94: 'ﬂ', 0x95: 'Ł', 0x96: 'Œ', 0x97: 'Š',
  0x98: 'Ÿ', 0x99: 'Ž', 0x9a: 'ı', 0x9b: 'ł', 0x9c: 'œ', 0x9d: 'š',
  0x9e: 'ž', 0xa0: '€',
};

/** The text of a parsed string value, in either of its two forms. */
export function pdfText(v: { v: string; hex: boolean }): string {
  return pdfLiteral(v.hex ? hexToLiteral(v.v) : v.v);
}

/** A hex string's bytes; a backslash among them is escaped, because pdfLiteral reads it as one. */
function hexToLiteral(hex: string): string {
  return Buffer.from(hex.replace(/\s+/g, ''), 'hex').toString('latin1').replaceAll('\\', '\\\\');
}
