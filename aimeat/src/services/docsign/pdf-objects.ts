/**
 * @file src/services/docsign/pdf-objects.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads PDF objects for pdf-changes.ts, so that it can tell validation data and a later
 *   signature's revision from a change of what the document shows: where each object number is defined
 *   (written out, or inside a FlateDecode object stream), and the value at a definition.
 *
 *   NOT A PDF PARSER. It reads one PDF value at the start of an object (the dictionary of a stream,
 *   or the array or dictionary the object is) and skips strings and comments. Which definition a
 *   revision uses is pdf-xref.ts's question. Each read stops where the next object starts, object
 *   streams are inflated under one ceiling per file, and every read counts its characters against the
 *   document's budget (pdf-budget.ts), so the work of one file is bounded whatever the file repeats.
 *   An object stream it cannot read (another filter, a TIFF predictor, entries that share an offset,
 *   past the ceiling) is reported as unreadable, and the caller decides what that means.
 * @structure PdfValue · parseValue · typeOf · topLevelRef · sameValue · Definition · PdfObjects
 *   (headerAt, lastBefore, valueAt, sameContent, definedAfter, streamData, visit)
 * @usage const objects = new PdfObjects(text, budget); const at = objects.lastBefore(5, limit);
 * @version-history
 *   2026-12-23 — Security review portion 51: every read draws on the document's budget
 *     (F-222ea45a4a: object-stream entries that share an offset each parsed the whole stream); the
 *     number pattern is linear (F-d7188d6aa7); values are compared in place of being written out as
 *     text (F-37aa7625f5); an object stream with a filter array, a PNG predictor or an indirect
 *     /Length is read (F-e4dbb67e65); a name's #-escapes are decoded and a hex string is not equal to
 *     the literal string with the same characters (F-442f5b2846). A value is kept for a second look
 *     without counting its strings, so fifty signatures of any ordinary size are read.
 *   v1.0.0 — 2026-11-01 — Initial: the object-level read behind classifyAppended
 *     (secaudit2026oct31w2 round 11).
 */
import { inflateSync } from 'node:zlib';
import { logger } from '../../utils/logger.js';
import { DocumentBudget } from './internal/pdf-budget.js';

export type PdfValue =
  | { k: 'dict'; entries: Map<string, PdfValue> }
  | { k: 'array'; items: PdfValue[] }
  | { k: 'name'; v: string }
  | { k: 'ref'; num: number }
  | { k: 'num'; v: number }
  | { k: 'str'; v: string; hex: boolean }
  | { k: 'word'; v: string };

const MAX_DEPTH = 32;
/** No PDF number is longer; a longer word is not one. */
const NUMBER_MAX_CHARS = 64;
/** Steps a parsed value costs beside its characters: the object it becomes. */
const VALUE_STEPS = 4;

const isWs = (c: string | undefined) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0';
const isDelim = (c: string | undefined) => c === '(' || c === ')' || c === '<' || c === '>' || c === '[' || c === ']' || c === '{' || c === '}' || c === '/' || c === '%';

/** Skip whitespace and comments, not past `limit`. */
function skip(s: string, i: number, limit: number): number {
  while (i < limit) {
    const c = s[i];
    if (isWs(c)) { i++; continue; }
    if (c === '%') { while (i < limit && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    break;
  }
  return i;
}

function regular(s: string, i: number, limit: number): number {
  while (i < limit && !isWs(s[i]) && !isDelim(s[i])) i++;
  return i;
}

/** A name as readers compare it: `#41` is `A` (ISO 32000-1 7.3.5). */
const nameOf = (raw: string): string => (raw.includes('#') ? raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))) : raw);

/**
 * One PDF value starting at `i`, read no further than `limit`, or null when the text there is not
 * one. A number followed by `g R` is a reference. `budget` counts the characters read.
 */
export function parseValue(s: string, i: number, limit = s.length, depth = 0, budget?: DocumentBudget): { value: PdfValue; end: number } | null {
  if (depth > MAX_DEPTH) return null;
  limit = Math.min(limit, s.length);
  const from = i;
  i = skip(s, i, limit);
  budget?.spend(i - from + VALUE_STEPS);
  if (i >= limit) return null;
  const c = s[i];
  if (c === '<' && s[i + 1] === '<') {
    const entries = new Map<string, PdfValue>();
    i += 2;
    for (;;) {
      const at = i;
      i = skip(s, i, limit);
      if (i + 1 < limit && s[i] === '>' && s[i + 1] === '>') { budget?.spend(i - at); return { value: { k: 'dict', entries }, end: i + 2 }; }
      if (i >= limit || s[i] !== '/') return null;
      const keyEnd = regular(s, i + 1, limit);
      budget?.spend(keyEnd - at);
      const v = parseValue(s, keyEnd, limit, depth + 1, budget);
      if (!v) return null;
      entries.set(nameOf(s.slice(i + 1, keyEnd)), v.value);
      i = v.end;
    }
  }
  if (c === '[') {
    const items: PdfValue[] = [];
    i++;
    for (;;) {
      const at = i;
      i = skip(s, i, limit);
      budget?.spend(i - at);
      if (i < limit && s[i] === ']') return { value: { k: 'array', items }, end: i + 1 };
      const v = parseValue(s, i, limit, depth + 1, budget);
      if (!v) return null;
      items.push(v.value);
      i = v.end;
    }
  }
  if (c === '/') {
    const end = regular(s, i + 1, limit);
    budget?.spend(end - i);
    return { value: { k: 'name', v: nameOf(s.slice(i + 1, end)) }, end };
  }
  if (c === '(') {
    let d = 1;
    let j = i + 1;
    for (; j < limit && d > 0; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '(') d++;
      else if (s[j] === ')') d--;
    }
    budget?.spend(j - i);
    if (d > 0) return null;
    return { value: { k: 'str', v: s.slice(i + 1, j - 1), hex: false }, end: j };
  }
  if (c === '<') {
    let j = i + 1;
    while (j < limit && s[j] !== '>') j++;
    budget?.spend(j - i);
    if (j >= limit) return null;
    return { value: { k: 'str', v: s.slice(i + 1, j), hex: true }, end: j + 1 };
  }
  const end = regular(s, i, limit);
  budget?.spend(end - i);
  if (end === i) return null;
  const word = s.slice(i, end);
  if (word.length <= NUMBER_MAX_CHARS && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(word)) {
    const ref = /^\s+\d+\s+R(?![^\s/<>[\]()%])/.exec(s.slice(end, Math.min(limit, end + 32)));
    if (/^\d+$/.test(word) && ref) return { value: { k: 'ref', num: Number(word) }, end: end + ref[0].length };
    return { value: { k: 'num', v: Number(word) }, end };
  }
  return { value: { k: 'word', v: word }, end };
}

export function typeOf(v: PdfValue | null | undefined): string | null {
  if (v?.k !== 'dict') return null;
  const t = v.entries.get('Type');
  return t?.k === 'name' ? t.v : null;
}

export function topLevelRef(v: PdfValue | null | undefined, key: string): number | null {
  if (v?.k !== 'dict') return null;
  const r = v.entries.get(key);
  return r?.k === 'ref' ? r.num : null;
}

/**
 * The same value, whatever the order of a dictionary's entries. Sizes are compared first and the walk
 * stops at the first difference, so it costs no more than the smaller of the two.
 */
export function sameValue(a: PdfValue | null | undefined, b: PdfValue | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.k === 'dict') {
    if (b.k !== 'dict' || a.entries.size !== b.entries.size) return false;
    for (const [key, v] of a.entries) if (!sameValue(v, b.entries.get(key))) return false;
    return true;
  }
  if (a.k === 'array') return b.k === 'array' && a.items.length === b.items.length && a.items.every((v, i) => sameValue(v, b.items[i]));
  if (a.k === 'ref') return b.k === 'ref' && a.num === b.num;
  if (a.k === 'str') return b.k === 'str' && a.v === b.v && a.hex === b.hex;
  return a.k === b.k && a.v === (b as { v: string | number }).v;
}

/** Where an object number is defined: its own text at `at`, or an entry of the object stream at `at`. */
export interface Definition { num: number; at: number; packed: boolean }

interface Unpacked { body: string; at: Map<number, { from: number; to: number }> }

/** A name path from the object's own value to a reference in it, e.g. `Annots[]` or `AcroForm/Fields`. */
export type RefVisitor = (num: number, path: string) => void;

const OBJ_RE = /(?<![\d.])(\d+)[\s\0]+(\d+)[\s\0]+obj\b/g;
const holdsRefs = (v: PdfValue): boolean => v.k === 'ref' || v.k === 'dict' || v.k === 'array';
/** Longer paths are cut: no rule names one. */
const PATH_MAX_CHARS = 256;
/** Parsed values kept for a second look, counted in the characters they were read from. */
const KEEP_MAX_CHARS = 4 * 1024 * 1024;

/**
 * The characters of a dictionary's own strings. A kept string is a part of the file's text, which is in
 * memory already, so it takes nothing of KEEP_MAX_CHARS: a signature's /Contents is most of its
 * dictionary, and every signature of a file is looked at again for each of the others.
 */
const stringChars = (v: PdfValue | null): number =>
  (v?.k === 'dict' ? [...v.entries.values()].reduce((sum, e) => sum + (e.k === 'str' ? e.v.length : 0), 0) : 0);

/** The objects of one PDF file, read on demand. One instance per file; every signature shares it. */
export class PdfObjects {
  /** Object number to the positions its written-out definitions start at, ascending. */
  private readonly at = new Map<number, number[]>();
  /** Every written-out definition, ascending: where its header starts, where its value starts, its number. */
  private readonly heads: number[] = [];
  private readonly starts: number[] = [];
  private readonly nums: number[] = [];
  /** Object stream position to its objects, or null when it could not be read. */
  private readonly streams = new Map<number, Unpacked | null>();
  private streamPositions: number[] | null = null;
  private packed: Map<number, number[]> | null = null;
  private readonly kept = new Map<string, PdfValue | null>();
  private keepLeft = KEEP_MAX_CHARS;

  constructor(readonly text: string, readonly budget: DocumentBudget = new DocumentBudget(text.length)) {
    for (const m of text.matchAll(OBJ_RE)) {
      budget.spend(32);
      const pos = m.index! + m[0].length;
      const n = Number(m[1]);
      this.heads.push(m.index!);
      this.starts.push(pos);
      this.nums.push(n);
      const list = this.at.get(n);
      if (list) list.push(pos); else this.at.set(n, [pos]);
    }
  }

  /** The index of the first definition whose value starts after `pos`. */
  private indexAfter(pos: number): number {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid]! <= pos) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  /** Where the value of the definition after `pos` starts, or the end of the text. */
  private nextStart(pos: number): number {
    return this.starts[this.indexAfter(pos)] ?? this.text.length;
  }

  /** The start of the definition `pos` lies in, or -1. */
  startBefore(pos: number): number {
    return this.starts[this.indexAfter(pos) - 1] ?? -1;
  }

  /** The object number defined at `start` (a value position startBefore or headerAt gave). */
  numAt(start: number): number { return this.nums[this.indexAfter(start) - 1]!; }

  /** The definition whose header stands at byte `offset` (whitespace before it is allowed), or null. */
  headerAt(offset: number): Definition | null {
    let i = offset;
    while (i < offset + 64 && isWs(this.text[i])) i++;
    let lo = 0;
    let hi = this.heads.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.heads[mid]! < i) lo = mid + 1; else hi = mid;
    }
    return this.heads[lo] === i ? { num: this.nums[lo]!, at: this.starts[lo]!, packed: false } : null;
  }

  private read(pos: number, limit = this.text.length): { value: PdfValue; end: number } | null {
    return parseValue(this.text, pos, Math.min(limit, this.nextStart(pos)), 0, this.budget);
  }

  /** The value at a definition, read no further than `limit`; null when it could not be read. */
  valueAt(d: Definition, limit = this.text.length): PdfValue | null {
    const cut = this.nextStart(d.at) > limit;
    const key = d.packed ? `${d.at}:${d.num}` : String(d.at);
    if (!cut && this.kept.has(key)) return this.kept.get(key)!;
    let value: PdfValue | null = null;
    let cost = 0;
    if (d.packed) {
      const stm = cut ? null : this.unpack(d.at);
      const span = stm?.at.get(d.num);
      if (stm && span) {
        const r = parseValue(stm.body, span.from, span.to, 0, this.budget);
        value = r?.value ?? null;
        cost = r ? r.end - span.from : 0;
      }
    } else {
      const r = this.read(d.at, limit);
      value = r?.value ?? null;
      cost = r ? r.end - d.at : 0;
    }
    if (!cut) cost -= stringChars(value);
    if (!cut && cost <= this.keepLeft) { this.keepLeft -= cost + 16; this.kept.set(key, value); }
    return value;
  }

  /** Do two definitions hold the same value, and the same bytes when they are streams? */
  sameContent(a: Definition, b: Definition): boolean {
    if (!sameValue(this.valueAt(a), this.valueAt(b))) return false;
    const [x, y] = [this.rawStream(a), this.rawStream(b)];
    if (x === undefined && y === undefined) return true;
    return x !== undefined && x !== null && x === y;
  }

  /** Is the definition a stream (a dictionary with bytes after it)? */
  isStream(d: Definition): boolean { return this.rawStream(d) !== undefined; }

  /** A definition's stream bytes as text; undefined when it is not a stream, null when they cannot be found. */
  private rawStream(d: Definition): string | null | undefined {
    if (d.packed) return undefined;
    const r = this.read(d.at);
    if (!r || !/^[\s\0]*stream\b/.test(this.text.slice(r.end, r.end + 64))) return undefined;
    const span = this.streamSpan(d.at, r);
    if (!span) return null;
    this.budget.spend(span.length);
    return this.text.slice(span.start, span.start + span.length);
  }

  /** Where the bytes of the stream at `pos` are, or null when its /Length does not say. */
  private streamSpan(pos: number, parsed: { value: PdfValue; end: number }): { start: number; length: number } | null {
    if (parsed.value.k !== 'dict') return null;
    const head = /^\s*stream\r?\n/.exec(this.text.slice(parsed.end, parsed.end + 64));
    if (!head) return null;
    const start = parsed.end + head[0].length;
    let length = parsed.value.entries.get('Length');
    if (length?.k === 'ref') {
      // Written after the stream by a writer that did not know the length yet; one number, plain text.
      const list = this.at.get(length.num) ?? [];
      const at = list.find((p) => p > pos) ?? list.at(-1);
      length = at === undefined ? undefined : this.read(at)?.value;
    }
    if (length?.k !== 'num' || !Number.isInteger(length.v) || length.v < 0 || start + length.v > this.nextStart(pos)) return null;
    return { start, length: length.v };
  }

  /**
   * The decoded bytes of the stream at `pos`, or null when they cannot be read here: every filter is
   * FlateDecode (one, or an array of them), with a PNG predictor or none.
   */
  streamData(pos: number): Buffer | null {
    const parsed = this.read(pos);
    if (parsed?.value.k !== 'dict') return null;
    const { entries } = parsed.value;
    const span = this.streamSpan(pos, parsed);
    if (!span) return null;
    const list = (v: PdfValue | undefined): PdfValue[] => (!v ? [] : v.k === 'array' ? v.items : [v]);
    const filters = list(entries.get('Filter'));
    const parms = list(entries.get('DecodeParms'));
    if (filters.length > 4 || filters.some((f) => f.k !== 'name' || f.v !== 'FlateDecode')) return null;
    this.budget.spend(span.length);
    let data = Buffer.from(this.text.slice(span.start, span.start + span.length), 'latin1');
    for (let i = 0; i < filters.length; i++) {
      const out = this.inflate(data);
      const plain = out && unpredict(out, parms[i]);
      if (!plain) return null;
      data = plain;
    }
    return data;
  }

  private inflate(raw: Buffer): Buffer<ArrayBuffer> | null {
    if (this.budget.inflateRoom <= 0) return null;
    try {
      const out = inflateSync(raw, { maxOutputLength: this.budget.inflateRoom });
      this.budget.inflated(out.length);
      return Buffer.from(out);
    } catch (err) {
      // Unreadable is an answer the caller weighs, not "nothing here". Debug level: a hostile file can
      // hold many such streams.
      this.budget.inflateFailed(raw.length);
      logger.debug?.('docsign: a stream did not inflate within the ceiling', { error: String(err) });
      return null;
    }
  }

  /** The positions of the written-out object streams, found once. */
  private objectStreams(): number[] {
    if (this.streamPositions) return this.streamPositions;
    const checked = new Set<number>();
    const found: number[] = [];
    for (const m of this.text.matchAll(/\/Type\s*\/ObjStm\b/g)) {
      const owner = this.startBefore(m.index!);
      if (owner < 0 || checked.has(owner)) continue;
      checked.add(owner);
      if (typeOf(this.read(owner)?.value) === 'ObjStm') found.push(owner);
    }
    this.streamPositions = found.sort((a, b) => a - b);
    return this.streamPositions;
  }

  /** Object number to the positions of the readable object streams that hold it, ascending; built once. */
  private packedAt(): Map<number, number[]> {
    if (this.packed) return this.packed;
    this.packed = new Map();
    for (const p of this.objectStreams()) {
      for (const num of this.unpack(p)?.at.keys() ?? []) {
        const list = this.packed.get(num);
        if (list) list.push(p); else this.packed.set(num, [p]);
      }
    }
    return this.packed;
  }

  /** The objects of the object stream at `pos` (ISO 32000-1 7.5.7), or null when it cannot be read here. */
  private unpack(pos: number): Unpacked | null {
    if (this.streams.has(pos)) return this.streams.get(pos)!;
    const out = this.readObjectStream(pos);
    this.streams.set(pos, out);
    return out;
  }

  private readObjectStream(pos: number): Unpacked | null {
    const dict = this.read(pos)?.value;
    if (typeOf(dict) !== 'ObjStm' || dict?.k !== 'dict') return null;
    const n = dict.entries.get('N');
    const first = dict.entries.get('First');
    if (n?.k !== 'num' || first?.k !== 'num' || first.v < 0) return null;
    const body = this.streamData(pos)?.toString('latin1');
    if (body === undefined || first.v > body.length) return null;
    this.budget.spend(first.v * 8);
    const pairs = body.slice(0, first.v).trim().split(/\s+/).map(Number);
    if (pairs.length !== n.v * 2 || pairs.some((x) => !Number.isInteger(x) || x < 0)) return null;
    // Each object ends where the next one starts, and no two share a start (F-222ea45a4a): the file
    // could otherwise make one text be read as many objects.
    const offsets = pairs.filter((_, i) => i % 2 === 1).sort((a, b) => a - b);
    const ends = new Map<number, number>();
    for (let i = 0; i < offsets.length; i++) {
      if (offsets[i] === offsets[i + 1] || first.v + offsets[i]! > body.length) return null;
      ends.set(offsets[i]!, i + 1 < offsets.length ? first.v + offsets[i + 1]! : body.length);
    }
    const at: Unpacked['at'] = new Map();
    for (let i = 0; i < n.v; i++) {
      const offset = pairs[2 * i + 1]!;
      at.set(pairs[2 * i]!, { from: first.v + offset, to: ends.get(offset)! });
    }
    return { body, at };
  }

  /** Object `num` in the object stream at `at`: null when the stream has no such object, undefined when it cannot be read. */
  inStream(num: number, at: number): Definition | null | undefined {
    const stm = this.unpack(at);
    if (!stm) return undefined;
    return stm.at.has(num) ? { num, at, packed: true } : null;
  }

  /** The last definition of `num` in the first `limit` bytes, written out or packed. */
  lastBefore(num: number, limit: number): Definition | null {
    const last = (list: number[] | undefined): number => {
      let lo = 0;
      let hi = list?.length ?? 0;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list![mid]! <= limit) lo = mid + 1; else hi = mid;
      }
      return lo ? list![lo - 1]! : -1;
    };
    const plain = last(this.at.get(num));
    const packed = last(this.packedAt().get(num));
    if (plain < 0 && packed < 0) return null;
    return packed > plain ? { num, at: packed, packed: true } : { num, at: plain, packed: false };
  }

  /** Every object number the file defines. */
  *numbers(): Iterable<number> {
    yield* this.at.keys();
    for (const n of this.packedAt().keys()) if (!this.at.has(n)) yield n;
  }

  /** The definitions written after byte `from`, those inside readable object streams included. */
  definedAfter(from: number): { definitions: Definition[]; unreadable: boolean } {
    const definitions: Definition[] = [];
    let unreadable = false;
    for (let i = this.indexAfter(from); i < this.starts.length; i++) {
      this.budget.spend(48);
      const d = { num: this.nums[i]!, at: this.starts[i]!, packed: false };
      definitions.push(d);
      if (typeOf(this.valueAt(d)) !== 'ObjStm') continue;
      const inner = this.unpack(d.at);
      if (!inner) { unreadable = true; continue; }
      this.budget.spend(inner.at.size * 48);
      for (const num of inner.at.keys()) definitions.push({ num, at: d.at, packed: true });
    }
    return { definitions, unreadable };
  }

  /**
   * Every reference in the file, with the definition it stands in and its path there; each value is read
   * and let go. `unread` gets the definitions whose references are unknown, because their value or the
   * objects of their stream could not be read.
   */
  visit(each: (from: Definition, num: number, path: string) => void, unread: (d: Definition) => void): void {
    const walk = (v: PdfValue, path: string, visitor: RefVisitor): void => {
      if (v.k === 'ref') { this.budget.spend(8 + path.length); visitor(v.num, path); return; }
      if (path.length > PATH_MAX_CHARS) path = '...';
      if (v.k === 'dict') for (const [key, x] of v.entries) { if (holdsRefs(x)) walk(x, path ? `${path}/${key}` : key, visitor); }
      if (v.k === 'array') for (const x of v.items) { if (holdsRefs(x)) walk(x, `${path}[]`, visitor); }
    };
    for (let i = 0; i < this.starts.length; i++) {
      const d = { num: this.nums[i]!, at: this.starts[i]!, packed: false };
      const v = this.read(d.at)?.value;
      if (v) walk(v, '', (num, path) => each(d, num, path)); else unread(d);
    }
    for (const p of this.objectStreams()) {
      const stm = this.unpack(p);
      if (!stm) { unread({ num: this.numAt(p), at: p, packed: false }); continue; }
      for (const [num, span] of stm.at) {
        const v = parseValue(stm.body, span.from, span.to, 0, this.budget)?.value;
        const d = { num, at: p, packed: true };
        if (v) walk(v, '', (n, path) => each(d, n, path)); else unread(d);
      }
    }
  }
}

/** Undo a PNG predictor (ISO 32000-1 7.4.4.4); null for a predictor not read here. */
function unpredict(data: Buffer<ArrayBuffer>, parms: PdfValue | undefined): Buffer<ArrayBuffer> | null {
  if (!parms || (parms.k === 'word' && parms.v === 'null')) return data;
  if (parms.k !== 'dict') return null;
  const n = (key: string, fallback: number): number => {
    const v = parms.entries.get(key);
    return !v ? fallback : v.k === 'num' ? v.v : NaN;
  };
  const predictor = n('Predictor', 1);
  if (predictor === 1) return data;
  const bits = n('Colors', 1) * n('BitsPerComponent', 8);
  const width = Math.ceil((bits * n('Columns', 1)) / 8);
  if (!(predictor >= 10 && predictor <= 15) || !Number.isInteger(width) || width < 1 || width > data.length) return null;
  const bpp = Math.max(1, Math.ceil(bits / 8));
  const rows = Math.ceil(data.length / (width + 1));
  const out = Buffer.alloc(rows * width);
  let size = 0;
  for (let r = 0; r < rows; r++) {
    const at = r * (width + 1);
    const kind = data[at]!;
    if (kind > 4) return null;
    const row = r * width;
    for (let i = 0; i < width && at + 1 + i < data.length; i++) {
      const left = i >= bpp ? out[row + i - bpp]! : 0;
      const up = r ? out[row - width + i]! : 0;
      const corner = r && i >= bpp ? out[row - width + i - bpp]! : 0;
      let add = 0;
      if (kind === 1) add = left;
      else if (kind === 2) add = up;
      else if (kind === 3) add = (left + up) >> 1;
      else if (kind === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[row + i] = (data[at + 1 + i]! + add) & 0xff;
      size = row + i + 1;
    }
  }
  return out.subarray(0, size);
}
