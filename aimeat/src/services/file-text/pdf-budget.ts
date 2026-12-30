/**
 * @file src/services/file-text/pdf-budget.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much a PDF's streams decode to, measured before pdf.js reads the file. pdf.js
 *   decodes a stream fully in the node process with no size limit, so a small PDF whose content
 *   stream is a compressed run of one byte can grow to gigabytes. This scan reads each stream's own
 *   dictionary, takes its filter chain as pdf.js does (a name, an array, or either one named by an
 *   indirect object), and counts what the chain decodes to for text and metadata (not pictures, not
 *   attached files) without keeping the last filter's output, stopping as soon as the total passes the
 *   budget (pdf-filters.ts). A stream keyword followed by CR alone starts a stream, as it does for
 *   pdf.js. A dictionary the reader cannot parse is measured by the filter names its text holds.
 *
 *   WHERE PDF.JS FINDS A STREAM. `stream` is a keyword when it is a token of its own after a closed
 *   dictionary, with white space and comments between; its data starts after the end of its line;
 *   its data ends at /Length when `endstream` follows there, otherwise at the first `endstream`. A
 *   stream inside another stream's data (pdf.js reads it from its own offset) makes the document
 *   unmeasured. Streams that declare themselves pictures or attached files do not count against the
 *   budget, but pdf.js decodes a page's content whatever its dictionary declares, so what they decode
 *   to is measured apart, and past the budget the document is unmeasured.
 *
 *   COST. The object headers are indexed once per file, each stream's dictionary is looked for only
 *   after the stream before it, and the scan gives the event loop a turn every YIELD_EVERY keywords,
 *   so a file of many small streams is scanned in time linear in its size.
 *
 *   NOT MEASURED. An encrypted document's streams are ciphertext until pdf.js decrypts them with the
 *   empty user password; this scan does not decrypt, so what such a stream decodes to is counted only
 *   as far as its bytes decode as they are. pdfDecodeMeasure says so: such a document, and one with
 *   a stream the scan could not count to its end, is `unmeasured`, and its text is read under a time
 *   and a memory limit (pdf-bounded.ts) instead of in this process.
 *   DEFINED IN MORE THAN ONE WAY. pdf.js takes an object by the file's cross-reference, which this scan
 *   does not follow. A filter object with two different definitions, one the file may also keep in an
 *   object stream or under a header the scan did not read, a stream that may end later by the object that
 *   gives its length, /F beside /Filter, and a key written with an escape make the document `unmeasured`.
 * @structure PDF_DECODE_BUDGET · PdfMeasure · pdfDecodeMeasure(bytes, budget) · pdfDecodesWithin(bytes, budget)
 * @usage const m = await pdfDecodeMeasure(bytes);   // 'within' | 'over' | 'unmeasured'
 * @version-history
 *   v1.4.0 — 2026-12-30 — A stream whose filter or length the file defines in more than one way makes the
 *     document unmeasured. The first definition of an object was taken, and pdf.js takes the one the
 *     cross-reference names, so such a file could pass as within.
 *   v1.3.0 — 2026-12-13 — Security audit 2026-12, three findings. The decode budget found streams by
 *     text patterns that pdf.js does not need, and a stream it did not recognise passed as measured:
 *     `stream` followed by spaces, a comment before `stream`, an early `endstream` before a valid
 *     /Length and a stream inside another stream's data are now measured or unmeasured. It skipped a
 *     stream by the /Subtype or /Type its own dictionary declares: such streams are now measured
 *     apart. It rescanned the whole file once per indirect filter reference and 64 kB per stream,
 *     synchronously: the headers are indexed once and the scan yields.
 *   v1.2.0 — 2026-10-29 — pdfDecodeMeasure: within, over, or unmeasured (an encrypted document, a
 *     filter name it does not know, a stream that did not decode to its end, a dictionary or filter
 *     object it could not read). pdfDecodesWithin answers as before (secaudit2026oct26 round 8c,
 *     memory-b-09).
 *   v1.1.0 — 2026-10-27 — Each stream's own dictionary is parsed (a nested dictionary after /Filter, an
 *     indirect /Filter, a filter array), every filter pdf.js decodes for text is counted (Flate, LZW,
 *     RunLength, ASCIIHex, ASCII85, Brotli, in chains), and CR alone after `stream` starts a stream
 *     (secaudit2026oct26, pdf-budget.ts:pdfDecodesWithin:filter-detection-bypass).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22, pdf.js decoded size on arrival).
 */
import { decodeMeasure, normaliseFilter, type PdfFilter } from './internal/pdf-filters.js';
import { logger } from '../../utils/logger.js';

/** What the text and metadata streams of one PDF may decode to in all. */
export const PDF_DECODE_BUDGET = 256 * 1024 * 1024;

/** How far back from `stream` the stream's object header is looked for. */
const DICT_LOOKBACK = 64 * 1024;

/** How far around a `stream` keyword white space and comments are followed (to `>>` before it, to `endstream` after /Length). */
const CLOSE_LOOKBACK = 4096;

/** How many `stream` keywords the scan examines between two turns it gives the event loop. */
const YIELD_EVERY = 256;

// ─── A small PDF object reader: just enough to read one stream's dictionary ───

type PdfValue = number | boolean | null | { name: string } | { ref: [number, number] } | { str: true } | PdfValue[] | PdfDict;
interface PdfDict { dict: Map<string, PdfValue> }

const isWhite = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
const isDelim = (c: number) => c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

class Reader {
  constructor(private readonly s: string, public i = 0) {}
  private c(o = 0): number { return this.s.charCodeAt(this.i + o); }
  skip(): void {
    while (this.i < this.s.length) {
      const c = this.c();
      if (isWhite(c)) { this.i++; continue; }
      if (c === 0x25) { while (this.i < this.s.length && this.c() !== 0x0a && this.c() !== 0x0d) this.i++; continue; }
      break;
    }
  }
  private token(): string {
    const start = this.i;
    while (this.i < this.s.length && !isWhite(this.c()) && !isDelim(this.c())) this.i++;
    return this.s.slice(start, this.i);
  }
  value(depth = 0): PdfValue {
    if (depth > 64) throw new Error('nested too deep');
    this.skip();
    const c = this.c();
    if (this.i >= this.s.length) throw new Error('end of text');
    if (c === 0x3c && this.c(1) === 0x3c) {
      this.i += 2;
      const dict = new Map<string, PdfValue>();
      for (;;) {
        this.skip();
        if (this.c() === 0x3e && this.c(1) === 0x3e) { this.i += 2; return { dict }; }
        const key = this.value(depth + 1);
        if (!key || typeof key !== 'object' || !('name' in key)) throw new Error('a dictionary key is not a name');
        dict.set(key.name, this.value(depth + 1));
      }
    }
    if (c === 0x5b) {
      this.i++;
      const arr: PdfValue[] = [];
      for (;;) {
        this.skip();
        if (this.c() === 0x5d) { this.i++; return arr; }
        arr.push(this.value(depth + 1));
      }
    }
    if (c === 0x28) {
      this.i++;
      let nest = 1;
      while (this.i < this.s.length && nest > 0) {
        const d = this.c();
        if (d === 0x5c) this.i += 2;
        else { if (d === 0x28) nest++; else if (d === 0x29) nest--; this.i++; }
      }
      if (nest > 0) throw new Error('an open string');
      return { str: true };
    }
    if (c === 0x3c) {
      const end = this.s.indexOf('>', this.i);
      if (end < 0) throw new Error('an open hex string');
      this.i = end + 1;
      return { str: true };
    }
    if (c === 0x2f) { this.i++; return { name: this.token() }; }
    const tok = this.token();
    if (!tok) throw new Error(`an unexpected character ${String.fromCharCode(c)}`);
    if (tok === 'true' || tok === 'false') return tok === 'true';
    if (tok === 'null') return null;
    const n = Number(tok);
    if (!Number.isFinite(n)) throw new Error(`an unknown word ${tok}`);
    // `N G R` is a reference to an object.
    const back = this.i;
    this.skip();
    const g = this.token();
    if (/^\d+$/.test(g) && /^\d+$/.test(tok)) {
      this.skip();
      if (this.token() === 'R') return { ref: [n, Number(g)] };
    }
    this.i = back;
    return n;
  }
}

const isDict = (v: PdfValue | undefined): v is PdfDict => !!v && typeof v === 'object' && 'dict' in v;
const nameOf = (v: PdfValue | undefined): string | null => (v && typeof v === 'object' && 'name' in v ? v.name : null);

/** One `N G obj` header: where its number starts and where `obj` ends. */
interface Head { start: number; end: number; id: string }

const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
/** White space as the header pattern `\d+\s+\d+\s+obj\b` read it over latin1 text. */
const isSpace = (c: number) => (c >= 0x09 && c <= 0x0d) || c === 0x20 || c === 0xa0;
const isWord = (c: number) => isDigit(c) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;

/**
 * Every `N G obj` header of the file, in order, found in one pass: each `obj` is read backwards
 * over its two numbers. The pattern this replaces ran once per indirect reference over the whole
 * file and once per stream over 64 kB before it, which made the scan quadratic in the number of
 * streams and references. `unread` says that an `obj` keyword is there whose numbers were not found
 * this way (a comment or a NUL between them), which pdf.js may still read as a header.
 */
function indexHeads(bytes: Buffer): { heads: Head[]; unread: boolean } {
  const heads: Head[] = [];
  let unread = false;
  for (let at = bytes.indexOf('obj', 0, 'latin1'); at >= 0; at = bytes.indexOf('obj', at + 3, 'latin1')) {
    const after = bytes[at + 3];
    if (after !== undefined && isWord(after)) continue;
    let gEnd = at; while (gEnd > 0 && isSpace(bytes[gEnd - 1]!)) gEnd--;
    let g = gEnd; while (g > 0 && isDigit(bytes[g - 1]!)) g--;
    let nEnd = g; while (nEnd > 0 && isSpace(bytes[nEnd - 1]!)) nEnd--;
    let n = nEnd; while (n > 0 && isDigit(bytes[n - 1]!)) n--;
    if (gEnd === at || g === gEnd || nEnd === g || n === nEnd) {
      // `endobj` and any other word that ends in these letters is no keyword of its own; `0obj` is one to pdf.js.
      if (at === 0 || !isWord(bytes[at - 1]!) || isDigit(bytes[at - 1]!)) unread = true;
      continue;
    }
    const id = `${Number(bytes.toString('latin1', n, nEnd))} ${Number(bytes.toString('latin1', g, gEnd))}`;
    heads.push({ start: n, end: at + 3, id });
  }
  return { heads, unread };
}

/** How many different values one object number may have before the scan stops comparing them. */
const MAX_DEFINITIONS = 8;
/** How many definitions of one object number the scan reads. A file saved more often than this is unusual. */
const MAX_READS = 1000;

/** A value as text, to tell two definitions of one object apart. */
const textOf = (v: PdfValue | undefined): string => (v === undefined ? '' : JSON.stringify(v, (_key, x: unknown) => (x instanceof Map ? [...x] : x)));

/** Reads indirect objects of one file: the headers are indexed once, and each object is read once. */
class Objects {
  readonly heads: Head[];
  /** An `obj` keyword stands after something the header index does not read as `N G`. */
  readonly unreadHead: boolean;
  /** Where each header of a number ends, in file order. */
  private readonly ends = new Map<string, number[]>();
  private readonly seen = new Map<string, Array<PdfValue | undefined>>();
  constructor(private readonly bytes: Buffer) {
    const { heads, unread } = indexHeads(bytes);
    this.heads = heads;
    this.unreadHead = unread;
    for (const h of heads) {
      const ends = this.ends.get(h.id);
      if (ends) ends.push(h.end); else this.ends.set(h.id, [h.end]);
    }
  }
  /**
   * The different values the file gives object `ref`, the first definition first; one undefined when
   * there is none or it does not read. pdf.js takes the definition the cross-reference names, which this
   * scan does not follow, so a caller that gets more than one cannot say which of them counts.
   */
  all(ref: [number, number]): Array<PdfValue | undefined> {
    const id = ref.join(' ');
    let values = this.seen.get(id);
    if (!values) {
      const ends = this.ends.get(id) ?? [];
      const byText = new Map<string, PdfValue | undefined>();
      for (const end of ends.slice(0, MAX_READS)) {
        const value = this.read(id, end);
        const text = textOf(value);
        if (!byText.has(text)) byText.set(text, value);
        if (byText.size > MAX_DEFINITIONS) break;
      }
      values = byText.size ? [...byText.values()] : [undefined];
      // Definitions past MAX_READS are not read, so whether they differ is not known.
      if (ends.length > MAX_READS) values.push(undefined);
      this.seen.set(id, values);
    }
    return values;
  }
  /** The value of the header of `id` that ends at `end`, or undefined when it does not read. */
  private read(id: string, end: number): PdfValue | undefined {
    try {
      return new Reader(this.bytes.toString('latin1', end, end + 4096)).value();
    } catch (err) {
      // The filter then counts as named by nothing, which pdf.js would not decode either.
      logger.debug('pdf-budget: an indirect filter object did not read', { ref: id, error: String(err) });
      return undefined;
    }
  }
}

/**
 * The stream's own dictionary, read from its object header to the `stream` keyword, or null. Only
 * headers from `from` on are tried: the caller passes the end of the stream before this one.
 */
function streamDict(bytes: Buffer, kw: number, from: number, heads: readonly Head[]): PdfDict | null {
  // The last header that ends before the keyword.
  let lo = 0, hi = heads.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (heads[mid]!.end <= kw) lo = mid + 1; else hi = mid; }
  if (lo === 0 || heads[lo - 1]!.start < from) return null;
  const window = bytes.toString('latin1', from, kw);
  // The nearest header first; one inside a string of the dictionary does not read up to the keyword.
  for (let i = lo - 1, tried = 0; i >= 0 && tried < 4 && heads[i]!.start >= from; i--, tried++) {
    const r = new Reader(window, heads[i]!.end - from);
    try {
      const v = r.value();
      r.skip();
      if (isDict(v) && r.i >= window.length) return v;
    } catch (err) {
      // Not this header: try the one before it.
      logger.debug('pdf-budget: an object header did not read up to its stream', { error: String(err) });
    }
  }
  return null;
}

/** Whether `c` ends a PDF token: white space, a delimiter, or the end of the file. */
const endsToken = (c: number | undefined) => c === undefined || isWhite(c) || isDelim(c);

/**
 * Whether the `stream` keyword at `kw` follows a closed dictionary, as pdf.js's parser reads it:
 * `>>`, then white space and comments. 'unsure' when the comments run past what the scan looks at;
 * the caller then treats it as a stream whose dictionary did not read. `work` is the scan's
 * allowance for looking back across comments, shared by all keywords of the file.
 */
function closesDictionary(bytes: Buffer, kw: number, work: { left: number }): 'yes' | 'no' | 'unsure' {
  const floor = Math.max(0, kw - CLOSE_LOOKBACK);
  /** Index after the last byte before `i` that is not white space, from `floor` on. */
  const back = (i: number) => { while (i > floor && isWhite(bytes[i - 1]!)) i--; return i; };
  const closesAt = (i: number) => i - 2 >= floor && bytes[i - 1] === 0x3e && bytes[i - 2] === 0x3e;
  let end = back(kw);
  if (closesAt(end)) return 'yes';
  // Anything else before the keyword on its own line is either not `>>` or a comment that holds the keyword.
  if (bytes.subarray(end, kw).every((c) => c !== 0x0a && c !== 0x0d)) return 'no';
  // A comment runs to the end of its line, so the `>>` may stand before a `%` on a line above.
  for (;;) {
    let lineStart = end;
    while (lineStart > floor && bytes[lineStart - 1] !== 0x0a && bytes[lineStart - 1] !== 0x0d) lineStart--;
    work.left -= end - lineStart + 1;
    if (work.left < 0) return 'unsure';
    let first = -1;
    // A comment may start at any `%` of the line (one inside a string looks the same), so each is tried.
    for (let p = lineStart; p < end; p++) {
      if (bytes[p] !== 0x25) continue;
      if (first < 0) first = p;
      if (closesAt(back(p))) return 'yes';
    }
    // The line starts before what the scan looks at: it may be a long comment after `>>`.
    if (lineStart <= floor && floor > 0) return 'unsure';
    if (first < 0) return 'no';
    // Something other than white space before the line's first `%` that is not `>>`: no dictionary closes here.
    if (back(first) > lineStart) return 'no';
    // A line that holds only a comment: look at the line above.
    end = back(lineStart);
    if (closesAt(end)) return 'yes';
    if (end <= floor) return floor > 0 ? 'unsure' : 'no';
  }
}

/** The first byte after white space and comments from `i`, looking at most CLOSE_LOOKBACK bytes; -1 past that. */
function skipBlank(bytes: Buffer, i: number): number {
  const limit = i + CLOSE_LOOKBACK;
  while (i < bytes.length && i < limit) {
    const c = bytes[i]!;
    if (isWhite(c)) { i++; continue; }
    if (c !== 0x25) return i;
    while (i < bytes.length && i < limit && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
  }
  return i >= bytes.length ? i : -1;
}

/**
 * Where the data of the stream starting at `start` ends, as pdf.js finds it: /Length when it is a
 * whole number and `endstream` follows it (after white space and comments), otherwise the first
 * `endstream` after `start`. `keyword` is where the `endstream` after /Length stands. `unsure` when the
 * bytes after /Length run past what the scan looks at.
 */
function streamEnd(bytes: Buffer, start: number, length: PdfValue | undefined): { end: number; keyword?: number; unsure?: boolean } {
  if (typeof length === 'number' && Number.isInteger(length) && length >= 0 && start + length <= bytes.length) {
    const i = skipBlank(bytes, start + length);
    if (i >= 0 && bytes.toString('latin1', i, i + 9) === 'endstream' && endsToken(bytes[i + 9])) return { end: start + length, keyword: i };
    if (i < 0) return { end: bytes.indexOf('endstream', start, 'latin1'), unsure: true };
  }
  return { end: bytes.indexOf('endstream', start, 'latin1') };
}

/**
 * Whether the data from `start` to `end` holds a `stream` keyword after a closed dictionary: an
 * object placed inside another stream's data, which pdf.js reads from its own offset while this
 * scan, going from one stream's end to the next, does not see it.
 */
function holdsStream(bytes: Buffer, start: number, end: number, work: { left: number }): boolean {
  for (let p = bytes.indexOf('stream', start, 'latin1'); p >= 0 && p + 6 <= end; p = bytes.indexOf('stream', p + 6, 'latin1')) {
    if (p >= 3 && bytes.toString('latin1', p - 3, p) === 'end') continue;
    if (!endsToken(bytes[p + 6])) continue;
    if (closesDictionary(bytes, p, work) !== 'no') return true;
  }
  return false;
}

interface StreamFilters {
  filters: PdfFilter[];
  earlyChange: number;
  /** What the file gives in two ways, so the filters above may not be the ones pdf.js uses. */
  several?: string;
  /** A filter is named by an indirect object. */
  indirect: boolean;
}

/** The stream's filter chain and its LZW EarlyChange, as pdf.js reads the dictionary. */
function filtersOf(objects: Objects, dict: PdfDict): StreamFilters {
  let f = dict.dict.get('Filter') ?? dict.dict.get('F');
  let indirect = false;
  let several = dict.dict.has('Filter') && dict.dict.has('F') ? 'the filter, by /Filter and by /F,' : undefined;
  /** What a reference names, its first definition; `several` says when the file has another. */
  const follow = (v: PdfValue | undefined): PdfValue | undefined => {
    if (!v || typeof v !== 'object' || !('ref' in v)) return v;
    indirect = true;
    const values = objects.all(v.ref);
    if (values.length > 1) several ??= `the filter object ${v.ref[0]}`;
    return values[0];
  };
  f = follow(f);
  const names = Array.isArray(f) ? f.map(x => nameOf(follow(x))) : [nameOf(f)];
  const filters = names.filter((n): n is string => !!n).map(normaliseFilter);
  const params = dict.dict.get('DecodeParms') ?? dict.dict.get('DP');
  const list = Array.isArray(params) ? params : [params];
  const early = list.map(p => (isDict(p) ? p.dict.get('EarlyChange') : undefined)).find(v => typeof v === 'number');
  return { filters, earlyChange: early === 0 ? 0 : 1, several, indirect };
}

/** A dictionary the reader could not parse: the filter names its text holds (from `from` on), in order. */
function filtersByText(bytes: Buffer, kw: number, from: number): PdfFilter[] {
  const text = bytes.toString('latin1', Math.max(from, kw - 4096), kw);
  const open = text.lastIndexOf('obj');
  const names = [...text.slice(open >= 0 ? open : 0).matchAll(/\/(FlateDecode|Fl|LZWDecode|LZW|RunLengthDecode|RL|ASCIIHexDecode|AHx|ASCII85Decode|A85|BrotliDecode)\b/g)].map(m => m[1]!);
  return names.map(normaliseFilter);
}

/**
 * What the budget can say about a PDF: its text and metadata streams decode `within` the budget, go
 * `over` it, or are `unmeasured`: within as far as the scan counted, but the scan could not count
 * all of it (an encrypted document, a filter name it does not know, a picture filter on a text
 * stream, a stream that did not decode to its end, a dictionary or a filter object it could not
 * read, a stream with no end). `why` names the first such stream for the log.
 */
export interface PdfMeasure { verdict: 'within' | 'over' | 'unmeasured'; why?: string }

/** A trailer or cross-reference dictionary that names an encryption dictionary. */
function encrypted(bytes: Buffer): boolean {
  for (let at = bytes.indexOf('/Encrypt', 0, 'latin1'); at >= 0; at = bytes.indexOf('/Encrypt', at + 8, 'latin1')) {
    if (/^\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(bytes.toString('latin1', at, at + 40))) return true;
  }
  return false;
}

/** How the text and metadata streams of `bytes` stand against `budget` (PdfMeasure). */
export async function pdfDecodeMeasure(bytes: Buffer, budget = PDF_DECODE_BUDGET): Promise<PdfMeasure> {
  let total = 0;
  // What streams that declare themselves pictures or attached files decode to, counted apart.
  let declared = 0;
  let at = 0;
  // Where the region of the next stream's dictionary can begin: the end of the stream before it.
  let floor = 0;
  let examined = 0;
  const work = { left: 4 * bytes.length + 1024 * 1024 };
  let why: string | undefined = encrypted(bytes) ? 'the document is encrypted' : undefined;
  // An indirect object names a filter; a stream holds other objects; the last stream's length is indirect.
  let filterByRef = false, objectStream = false, lengthByRef = false;
  // Where the last stream's own `endstream` stands.
  let closedAt = -1;
  const objects = new Objects(bytes);
  const answer = (): PdfMeasure => {
    // The object that names a filter may have a definition the scan does not see: in an object stream,
    // or under a header it did not read.
    if (filterByRef && (objectStream || objects.unreadHead)) why ??= 'a filter object may have another definition in the file';
    return why ? { verdict: 'unmeasured', why } : { verdict: 'within' };
  };
  for (;;) {
    const kw = bytes.indexOf('stream', at, 'latin1');
    if (kw < 0) return answer();
    at = kw + 6;
    // `endstream` also contains the word; only a `stream` keyword right after a dictionary starts one.
    if (kw >= 3 && bytes.toString('latin1', kw - 3, kw) === 'end') {
      // A second `endstream` for the stream before: with another value of its length pdf.js reads on to here.
      if (lengthByRef && kw - 3 !== closedAt) why ??= `the stream that ends at byte ${floor} may end at byte ${kw - 3}, by the object that gives its length`;
      continue;
    }
    // pdf.js's lexer reads `stream` as a keyword only when a delimiter, white space or the end follows.
    if (!endsToken(bytes[kw + 6])) continue;
    if (++examined % YIELD_EVERY === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    // A dictionary closes before the keyword, white space and comments between (pdf.js's lexer skips both).
    const closes = closesDictionary(bytes, kw, work);
    if (closes === 'no') continue;
    // The data starts after the end of the keyword's line, as pdf.js's skipToNextLine finds it.
    let start = kw + 6;
    while (start < bytes.length) {
      const c = bytes[start++]!;
      if (c === 0x0d) { if (bytes[start] === 0x0a) start++; break; }
      if (c === 0x0a) break;
    }
    const from = floor;
    const dict = streamDict(bytes, kw, Math.max(from, kw - DICT_LOOKBACK), objects.heads);
    if (!dict && closes === 'unsure') why ??= `the stream at byte ${kw} follows comments the scan did not read to their start`;
    const length = dict ? dict.dict.get('Length') : undefined;
    const lengthRef = length && typeof length === 'object' && 'ref' in length ? length.ref : null;
    lengthByRef = lengthRef !== null;
    const ended = streamEnd(bytes, start, lengthRef ? objects.all(lengthRef)[0] : length);
    const end = ended.end;
    if (end < 0) { why ??= `a stream at byte ${kw} has no end`; return answer(); }
    if (ended.unsure) why ??= `the stream at byte ${kw} is followed by more than the scan reads before its end`;
    at = end;
    floor = end;
    closedAt = ended.keyword ?? end;
    if (holdsStream(bytes, start, end, work)) why ??= `the stream at byte ${kw} holds another stream inside its data`;
    let filters: PdfFilter[];
    let earlyChange = 1;
    let picture: boolean;
    if (dict) {
      picture = nameOf(dict.dict.get('Subtype')) === 'Image' || nameOf(dict.dict.get('Type')) === 'EmbeddedFile';
      const read = filtersOf(objects, dict);
      ({ filters, earlyChange } = read);
      filterByRef ||= read.indirect;
      objectStream ||= dict.dict.has('First') && dict.dict.has('N');
      if (read.several) why ??= `${read.several} of the stream at byte ${kw} is defined in more than one way`;
      // A `#` in a name writes a character by its code, so the key may be /Filter to pdf.js and not here.
      if ([...dict.dict.keys()].some(k => k.includes('#'))) why ??= `a dictionary key of the stream at byte ${kw} is written with an escape`;
      const named = dict.dict.get('Filter') ?? dict.dict.get('F');
      const count = named === undefined || named === null ? 0 : Array.isArray(named) ? named.length : 1;
      if (count > 0 && filters.length < count) why ??= `a filter of the stream at byte ${kw} did not read`;
    } else {
      const head = bytes.toString('latin1', Math.max(from, kw - 4096), kw);
      picture = /\/Subtype\s*\/Image\b|\/Type\s*\/EmbeddedFile\b/.test(head.slice(head.lastIndexOf('obj') + 1));
      filters = filtersByText(bytes, kw, from);
      why ??= `the dictionary of the stream at byte ${kw} did not read`;
    }
    if (filters.length === 0) continue;
    if (picture) {
      // Pictures and attached files are not decoded to read text or metadata, so they do not count
      // against the budget. pdf.js still decodes a stream as page content whatever its dictionary
      // declares, so what such streams decode to is measured apart: past the budget, the document
      // is read under the limits (pdf-bounded.ts) instead of in this process.
      if (declared <= budget) {
        const got = await decodeMeasure(bytes.subarray(start, end), filters, budget - declared, earlyChange);
        declared += got.length;
        if (declared > budget) why ??= `the streams declared as pictures or attached files decode past ${budget} bytes`;
      }
      continue;
    }
    const got = await decodeMeasure(bytes.subarray(start, end), filters, budget - total, earlyChange);
    total += got.length;
    if (total > budget) return { verdict: 'over' };
    if (!got.complete) why ??= `the stream at byte ${kw} did not decode to its end`;
  }
}

/** Whether the text and metadata streams of `bytes` decode to `budget` bytes or fewer, as far as the scan counts. */
export async function pdfDecodesWithin(bytes: Buffer, budget = PDF_DECODE_BUDGET): Promise<boolean> {
  return (await pdfDecodeMeasure(bytes, budget)).verdict !== 'over';
}
