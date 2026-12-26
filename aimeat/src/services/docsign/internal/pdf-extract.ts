/**
 * @file src/services/docsign/internal/pdf-extract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finds the signatures inside a PDF: every signature dictionary's /ByteRange, the
 *   CMS blob in its /Contents, the dictionary fields a reader shows (/SubFilter, /M, /Name,
 *   /Reason, /Location), and what the file holds after the bytes each signature covers.
 *
 *   NO PDF PARSER. A signature dictionary is located by its /ByteRange array, which ISO 32000
 *   requires to be a direct object in an uncompressed dictionary (the signer has to patch the
 *   offsets in after writing the file, which a compressed object stream would not allow). The
 *   four numbers name the two signed spans; the gap between them is exactly the /Contents hex
 *   string. That makes the extraction a byte scan, and keeps a full PDF parser (and its attack
 *   surface) out of a route that takes files from anyone.
 *
 *   WHAT "COVERS THE WHOLE FILE" MEANS. A signature covers [a, a+b) and [c, c+d). When c+d is the
 *   file length, nothing was appended after signing. When it is not, the file carries later
 *   incremental updates. Those are normal when they hold later signatures, a document timestamp
 *   or validation data (/DSS), and a change of content otherwise. pdf-changes.ts compares what a
 *   reader shows before and after, and one budget bounds the work of the whole file (pdf-budget.ts).
 * @structure PdfSignatureField · extractPdfSignatures · pdfDateToIso (PdfExtractError and
 *   AppendedContent are re-exported)
 * @usage const sigs = extractPdfSignatures(buffer);
 * @version-history
 *   2026-12-23 — The comparison of what follows a signature moved to pdf-changes.ts, the string
 *     decoding to pdf-text.ts and PdfExtractError to pdf-budget.ts. A file whose check would cost more
 *     than its budget is refused as TOO_COMPLEX (security review portion 51, F-222ea45a4a,
 *     F-37aa7625f5).
 *   2026-11-01 — Around a real later signature, a rewritten Catalog keeps every entry but its form,
 *     validation data, extensions, metadata, permissions and optional content; a rewritten page keeps
 *     every entry but its annotation list, which only grows, and its tab order; a page-tree node stays
 *     as signed; a new page is a change; and a rewritten reference list is allowed only as the signed
 *     revision's annotation or field list, only grown. A later signature had covered a page pointed at
 *     new content (finding w3-docsign-later-signature-adds-page, Jouni's ruling).
 *   2026-11-01 — classifyAppended: an all-zero placeholder /ByteRange is not a later signature;
 *     validation data comes only from a /DSS an updated Catalog names (or a rewrite of the signed
 *     revision's DSS), not from the characters /DSS anywhere; an object the signed revision had,
 *     rewritten as anything but its Catalog, AcroForm, pages, annotations, signatures, Info,
 *     metadata or DSS, is a change; and an update that only validation data explains holds only
 *     validation data. Objects inside object streams are read (pdf-objects.ts). Content changed
 *     after a signature read NOT_WHOLE_FILE before (secaudit2026oct31w2 round 11).
 *   2026-10-27 — extractPdfSignatures takes maxFields and refuses a file with more distinct signature
 *     fields (TOO_MANY_SIGNATURES) before reading any of them, and a field's signedBytes is made when
 *     read instead of held, so memory no longer grows with fields x file size (secaudit2026oct26).
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 */

import { DocumentBudget, PdfExtractError } from './pdf-budget.js';
import { BYTE_RANGE_RE, PdfChanges, isPlaceholder, type AppendedContent } from '../pdf-changes.js';
import { pdfLiteral } from './pdf-text.js';

export { PdfExtractError, type AppendedContent };

export interface PdfSignatureField {
  /** Zero-based position of this signature among the ones found, in file order. */
  index: number;
  byteRange: [number, number, number, number];
  /** The DER bytes of the CMS SignedData (or RFC 3161 token), trailing zero padding removed. */
  cms: Buffer;
  /** The bytes the signature covers: [a, a+b) followed by [c, c+d). A fresh copy on each read; read it once per check. */
  readonly signedBytes: Buffer;
  subFilter: string | null;
  /** /Type /DocTimeStamp: a document timestamp rather than a person's signature. */
  isDocTimestamp: boolean;
  /** /M as written by the signing software. Claimed, never proved. */
  claimedSigningTime: string | null;
  name: string | null;
  reason: string | null;
  location: string | null;
  contactInfo: string | null;
  /** True when c+d equals the file length. */
  coversWholeFile: boolean;
  /** What the bytes after this signature's range contain, when there are any. */
  appended: AppendedContent | null;
}

/** The whole PDF as latin1 text, so string offsets equal byte offsets. */
function asText(buf: Buffer): string {
  return buf.toString('latin1');
}

/** Length of a DER element starting at buf[0]: the trailing zero padding of /Contents is cut by it. */
function derLength(buf: Buffer): number | null {
  if (buf.length < 2 || buf[0] !== 0x30) return null;
  const first = buf[1]!;
  if (first < 0x80) return 2 + first;
  const n = first & 0x7f;
  if (n === 0 || n > 4 || buf.length < 2 + n) return null;
  let len = 0;
  for (let i = 0; i < n; i++) len = len * 256 + buf[2 + i]!;
  return 2 + n + len;
}

/**
 * The dictionary around a /ByteRange: walk outward to the enclosing `<<` and `>>`, counting nested
 * dictionaries and stepping over the /Contents hex string, whose byte span the ByteRange names.
 */
function enclosingDictionary(text: string, at: number, gapStart: number, gapEnd: number): string {
  let depth = 0;
  let start = -1;
  for (let i = at; i > 1 && at - i < 64 * 1024; i--) {
    if (i > gapStart && i <= gapEnd) { i = gapStart; continue; }
    if (text[i] === '>' && text[i - 1] === '>') { depth++; i--; continue; }
    if (text[i] === '<' && text[i - 1] === '<') {
      if (depth === 0) { start = i - 1; break; }
      depth--; i--;
    }
  }
  if (start < 0) return '';
  depth = 0;
  for (let i = start + 2; i < text.length - 1 && i - start < 64 * 1024 + (gapEnd - gapStart); i++) {
    if (i >= gapStart && i < gapEnd) { i = gapEnd - 1; continue; }
    if (text[i] === '<' && text[i + 1] === '<') { depth++; i++; continue; }
    if (text[i] === '>' && text[i + 1] === '>') {
      if (depth === 0) return text.slice(start, i + 2).replace(text.slice(gapStart, gapEnd), '<…>');
      depth--; i++;
    }
  }
  return text.slice(start, Math.min(text.length, start + 4096));
}

/** One field of a dictionary: a literal string `( … )` or a hex string `< … >`. */
function stringField(dict: string, key: string): string | null {
  const lit = new RegExp(`/${key}\\s*\\(`).exec(dict);
  if (lit) {
    let depth = 1;
    let i = lit.index + lit[0].length;
    const start = i;
    for (; i < dict.length && depth > 0; i++) {
      if (dict[i] === '\\') { i++; continue; }
      if (dict[i] === '(') depth++;
      else if (dict[i] === ')') depth--;
    }
    return pdfLiteral(dict.slice(start, i - 1)).trim() || null;
  }
  const hex = new RegExp(`/${key}\\s*<([0-9A-Fa-f\\s]*)>`).exec(dict);
  if (hex) {
    const b = Buffer.from(hex[1]!.replace(/\s+/g, ''), 'hex');
    return pdfLiteral(b.toString('latin1')).trim() || null;
  }
  return null;
}

function nameField(dict: string, key: string): string | null {
  const m = new RegExp(`/${key}\\s*/([^\\s/<>\\[\\]()]+)`).exec(dict);
  return m ? m[1]! : null;
}

/** PDF date `D:YYYYMMDDHHmmSSOHH'mm'` → ISO 8601, or null when it does not parse. */
export function pdfDateToIso(value: string | null): string | null {
  if (!value) return null;
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?'?/.exec(value.trim());
  if (!m) return null;
  const [, y, mo = '01', d = '01', h = '00', mi = '00', s = '00', tz, th = '00', tm = '00'] = m;
  const offset = !tz || tz === 'Z' || tz === 'z' ? 'Z' : `${tz}${th}:${tm}`;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}${offset}`;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * Every signature in the file, in file order. Throws PdfExtractError for a file that is not a PDF;
 * a PDF with no signatures returns an empty list.
 */
export function extractPdfSignatures(pdf: Buffer, opts: { maxFields?: number } = {}): PdfSignatureField[] {
  if (pdf.length < 8 || pdf.subarray(0, 1024).indexOf('%PDF-') < 0) {
    throw new PdfExtractError('NOT_A_PDF', 'The file is not a PDF (no %PDF- header).');
  }
  const text = asText(pdf);
  // Each field is checked on its own, so the count is bounded before any of them is read
  // (docsign.max_signatures; 0 or absent is no limit; secaudit2026oct26).
  const max = opts.maxFields ?? 0;
  if (max > 0) {
    const distinct = new Set<string>();
    for (const m of text.matchAll(BYTE_RANGE_RE)) {
      if (isPlaceholder(m)) continue;
      distinct.add(`${m[1]},${m[2]},${m[3]},${m[4]}`);
      if (distinct.size > max) {
        throw new PdfExtractError('TOO_MANY_SIGNATURES',
          `The file has more than ${max} signatures, and this server checks at most ${max} in one file. The operator sets the number with the setting docsign.max_signatures.`);
      }
    }
  }
  const out: PdfSignatureField[] = [];
  const seen = new Set<string>();
  // One budget and one reading of the objects per file, shared by every signature.
  const budget = new DocumentBudget(pdf.length);
  let changes: PdfChanges | null = null;
  for (const m of text.matchAll(BYTE_RANGE_RE)) {
    const br = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as [number, number, number, number];
    const key = br.join(',');
    if (seen.has(key)) continue; // the same field referenced twice
    seen.add(key);
    const [a, b, c, d] = br;
    // A placeholder (all zeros) is an unsigned signature field.
    if (b === 0 && c === 0 && d === 0) continue;
    if (a !== 0 || b <= 0 || c <= a + b || d < 0 || c + d > pdf.length) {
      out.push(malformed(out.length, br, pdf));
      continue;
    }
    // The /Contents text is read whole for each field that names it.
    budget.spend(4096 + (c - a - b));
    const gap = text.slice(a + b, c);
    const hex = /^\s*<([0-9A-Fa-f\s]*)>\s*$/.exec(gap);
    if (!hex) { out.push(malformed(out.length, br, pdf)); continue; }
    let cms = Buffer.from(hex[1]!.replace(/\s+/g, ''), 'hex');
    const len = derLength(cms);
    if (len && len <= cms.length) cms = cms.subarray(0, len);
    const dict = enclosingDictionary(text, m.index!, a + b, c);
    const coversWholeFile = c + d === pdf.length;
    out.push({
      index: out.length,
      byteRange: br,
      cms,
      // Made when read, not held: a held copy per field made memory grow with fields x file size.
      get signedBytes() { return Buffer.concat([pdf.subarray(a, a + b), pdf.subarray(c, c + d)]); },
      subFilter: nameField(dict, 'SubFilter'),
      isDocTimestamp: nameField(dict, 'Type') === 'DocTimeStamp' || nameField(dict, 'SubFilter') === 'ETSI.RFC3161',
      claimedSigningTime: pdfDateToIso(stringField(dict, 'M')),
      name: stringField(dict, 'Name'),
      reason: stringField(dict, 'Reason'),
      location: stringField(dict, 'Location'),
      contactInfo: stringField(dict, 'ContactInfo'),
      coversWholeFile,
      appended: coversWholeFile ? null : (changes ??= new PdfChanges(text, budget)).after(c + d),
    });
  }
  return out;
}

/** A ByteRange that names spans outside the file or out of order: reported, never verified. */
function malformed(index: number, br: [number, number, number, number], pdf: Buffer): PdfSignatureField {
  return {
    index, byteRange: br, cms: Buffer.alloc(0), signedBytes: Buffer.alloc(0),
    subFilter: null, isDocTimestamp: false, claimedSigningTime: null, name: null, reason: null,
    location: null, contactInfo: null,
    coversWholeFile: br[2] + br[3] === pdf.length, appended: null,
  };
}
