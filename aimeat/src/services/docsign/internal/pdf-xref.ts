/**
 * @file src/services/docsign/internal/pdf-xref.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which definition of an object a PDF reader shows in a revision of the file. A reader
 *   does not take the last definition in the file: it follows the cross-reference sections from the
 *   last `startxref`, and each one says at which byte an object stands. So a file can hold two
 *   definitions of a page, and a few bytes appended after a signature can choose the other one
 *   without writing any object (F-20163eccbe). pdf-changes.ts asks here for the definition in the
 *   signed revision and in the whole file, and compares them.
 *
 *   Both forms are read: the classic table with its trailer (and the /XRefStm of a hybrid file), and
 *   the cross-reference stream. When the sections of a revision cannot be followed, a reader rebuilds
 *   them from the objects themselves, and the answer here is the last definition, as it does.
 * @structure Section · Chain · PdfRevisions (chain, locate, renamedAfter, trailersAfter)
 * @usage const revisions = new PdfRevisions(objects); const d = revisions.locate(3, signedBytes);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51, F-20163eccbe).
 */
import type { Definition, PdfObjects, PdfValue } from '../pdf-objects.js';
import { parseValue, typeOf } from '../pdf-objects.js';

/** One object's row: a byte offset (0 or more), FREE, or -2 - n for an entry of object stream n. */
type Row = number;
const FREE: Row = -1;

interface Section {
  offset: number;
  rows: Map<number, Row>;
  trailer: PdfValue;
}

export interface Chain {
  /** Where the newest section starts; -1 when the revision names none. */
  start: number;
  /** Newest first. */
  sections: Section[];
  /** Every section could be read, back to the first one. */
  complete: boolean;
}

const NONE: Chain = { start: -1, sections: [], complete: false };

const RANGE_RE = /[\s\0]*(\d{1,10})[\s\0]+(\d{1,10})(?!\d|[\s\0]+[nf])/y;
const ROW_RE = /[\s\0]*(\d{1,10})[\s\0]+(\d{1,10})[\s\0]+([nf])/y;

const whole = (v: PdfValue | undefined): number | null => (v?.k === 'num' && Number.isInteger(v.v) && v.v >= 0 ? v.v : null);

/** The revisions of one PDF: a revision is the first `limit` bytes of the file. */
export class PdfRevisions {
  private readonly sections = new Map<number, Section | null>();
  private readonly chains = new Map<number, Chain>();
  /** Per revision: its chain, and where the `startxref` that names it stands (-1 for none). */
  private readonly views = new Map<number, { chain: Chain; at: number }>();
  private readonly located = new Map<string, Definition | null>();
  /** Where the header stands: some files have bytes before it, and count offsets from it. */
  private readonly base: number;
  private startxrefs: { at: number; to: number }[] | null = null;
  private trailers: { at: number; value: PdfValue }[] | null = null;

  constructor(private readonly objects: PdfObjects) {
    this.base = Math.max(0, objects.text.slice(0, 2048).indexOf('%PDF-'));
  }

  /** The cross-reference sections a reader of the first `limit` bytes follows. */
  chain(limit: number): Chain { return this.view(limit).chain; }

  private view(limit: number): { chain: Chain; at: number } {
    const known = this.views.get(limit);
    if (known) return known;
    if (!this.startxrefs) {
      this.startxrefs = [];
      for (const m of this.objects.text.matchAll(/startxref\s+(\d{1,12})/g)) { this.objects.budget.spend(16); this.startxrefs.push({ at: m.index!, to: Number(m[1]) }); }
    }
    let last: { at: number; to: number } | undefined;
    for (const s of this.startxrefs) { this.objects.budget.spend(1); if (s.at < limit) last = s; }
    const view = last ? { chain: this.follow(last.to), at: last.at } : { chain: NONE, at: -1 };
    this.views.set(limit, view);
    return view;
  }

  private follow(start: number): Chain {
    const known = this.chains.get(start);
    if (known) return known;
    const chain: Chain = { start, sections: [], complete: false };
    this.chains.set(start, chain);
    const seen = new Set<number>();
    for (let next: number | null = start; ;) {
      if (seen.has(next)) return chain; // a loop: never complete
      seen.add(next);
      const section = this.sectionAt(next);
      if (!section) return chain;
      chain.sections.push(section);
      const prev: PdfValue | undefined = section.trailer.k === 'dict' ? section.trailer.entries.get('Prev') : undefined;
      if (!prev) { chain.complete = true; return chain; }
      next = whole(prev);
      if (next === null) return chain;
    }
  }

  /** What `chain` says about object `num`, or undefined when it does not name it. */
  private row(chain: Chain, num: number): Row | undefined {
    for (const s of chain.sections) {
      this.objects.budget.spend(1);
      const r = s.rows.get(num);
      if (r !== undefined) return r;
    }
    return undefined;
  }

  /**
   * The definition of `num` a reader of the first `limit` bytes shows, or null when it has none. An
   * object written after the last `startxref`, so named by no section, is taken as defined: a signing
   * program that writes no section of its own leaves it so.
   */
  locate(num: number, limit: number): Definition | null {
    const key = `${num}:${limit}`;
    const known = this.located.get(key);
    if (known !== undefined) return known;
    this.objects.budget.spend(48);
    const found = this.find(num, limit);
    this.located.set(key, found);
    return found;
  }

  private find(num: number, limit: number): Definition | null {
    const { chain, at: named } = this.view(limit);
    const last = this.objects.lastBefore(num, limit);
    if (!chain.complete) return last;
    const r = this.row(chain, num);
    if (r === undefined || r === FREE) return last && last.at > named ? last : null;
    const d = this.resolve(chain, num, r);
    return d && d.at <= limit ? d : last;
  }

  /** The definition a row names, or null when none can be read there. */
  private resolve(chain: Chain, num: number, r: Row): Definition | null {
    if (r >= 0) return this.written(r, num);
    const holder = this.row(chain, -2 - r);
    const at = holder !== undefined && holder >= 0 ? this.written(holder, -2 - r) : null;
    if (!at) return null;
    // An object stream that cannot be read still holds the object: its value then reads as null.
    const inner = this.objects.inStream(num, at.at);
    return inner === undefined ? { num, at: at.at, packed: true } : inner;
  }

  /** The definition of `num` at byte `offset`, or null when none starts there. */
  private written(offset: number, num: number): Definition | null {
    const d = this.objects.headerAt(offset) ?? (this.base ? this.objects.headerAt(offset + this.base) : null);
    return d?.num === num ? d : null;
  }

  /**
   * What the cross-reference sections of the whole file say about an object, where they are not the
   * sections of the first `from` bytes: each object they name, with the definition they give it (null
   * for none). A file whose sections cannot be followed is rebuilt by the reader from the objects
   * themselves, so then every object whose last signed definition is not the one shown is listed too.
   * `unreadable` when a section or the place it names could not be read.
   */
  renamedAfter(from: number): { rows: { num: number; to: Definition | null }[]; trailers: PdfValue[]; unreadable: boolean } {
    const { text, budget } = this.objects;
    const signed = this.chain(from);
    const now = this.chain(text.length);
    const rows: { num: number; to: Definition | null }[] = [];
    const trailers: PdfValue[] = [];
    let unreadable = false;
    let followed = false;
    if (now.start !== signed.start) {
      const named = new Set<number>();
      let joined = false;
      for (const s of now.sections) {
        if (s.offset === signed.start) { joined = true; break; }
        trailers.push(s.trailer);
        for (const [num, r] of s.rows) {
          budget.spend(8);
          if (named.has(num) || num === 0) continue;
          named.add(num);
          const to = r === FREE ? null : this.resolve(now, num, r);
          if (r !== FREE && r !== 0 && !to) unreadable = true;
          rows.push({ num, to });
        }
        // The signed sections may be unreadable themselves; what was added after them was read.
        if (s.trailer.k === 'dict' && whole(s.trailer.entries.get('Prev')) === signed.start) joined = true;
      }
      followed = joined || now.complete;
      if (!followed) unreadable = true;
      if (!joined && now.complete) {
        for (const s of signed.sections) for (const num of s.rows.keys()) {
          budget.spend(8);
          if (!named.has(num) && num !== 0) { named.add(num); rows.push({ num, to: null }); }
        }
      }
    }
    if (!followed && signed.complete && /\S/.test(text.slice(from))) {
      for (const num of this.objects.numbers()) {
        budget.spend(16);
        const last = this.objects.lastBefore(num, from);
        const shown = this.locate(num, from);
        if (last && (shown?.at !== last.at || shown.packed !== last.packed)) rows.push({ num, to: last });
      }
    }
    return { rows, trailers, unreadable };
  }

  /** Every trailer dictionary written after byte `from`, those of cross-reference streams included. */
  trailersAfter(from: number): PdfValue[] {
    if (!this.trailers) {
      this.trailers = [];
      for (const m of this.objects.text.matchAll(/\btrailer\b/g)) {
        this.objects.budget.spend(64);
        const v = parseValue(this.objects.text, m.index! + 7, this.objects.text.length, 0, this.objects.budget)?.value;
        if (v?.k === 'dict') this.trailers.push({ at: m.index!, value: v });
      }
      for (const m of this.objects.text.matchAll(/\/Type\s*\/XRef\b/g)) {
        const at = this.objects.startBefore(m.index!);
        const v = at < 0 ? null : this.objects.valueAt({ num: this.objects.numAt(at), at, packed: false });
        if (typeOf(v) === 'XRef') this.trailers.push({ at, value: v! });
      }
    }
    this.objects.budget.spend(this.trailers.length);
    return this.trailers.filter((t) => t.at >= from).map((t) => t.value);
  }

  private sectionAt(offset: number): Section | null {
    const known = this.sections.get(offset);
    if (known !== undefined) return known;
    const section = this.table(offset) ?? (this.base ? this.table(offset + this.base) : null)
      ?? this.streamSection(offset) ?? (this.base ? this.streamSection(offset + this.base) : null);
    if (section) section.offset = offset; // as the file names it, so two chains share it
    this.sections.set(offset, section);
    return section;
  }

  /** The classic `xref` table at `offset`, with what a hybrid file's /XRefStm adds to it. */
  private table(offset: number): Section | null {
    const { text, budget } = this.objects;
    const head = /^\s*xref(?=\s)/.exec(text.slice(offset, offset + 64));
    if (!head) return null;
    const rows = new Map<number, Row>();
    let at = offset + head[0].length;
    for (;;) {
      budget.spend(8);
      RANGE_RE.lastIndex = at;
      const range = RANGE_RE.exec(text);
      if (!range) break;
      at = RANGE_RE.lastIndex;
      let first = Number(range[1]);
      for (let i = 0; i < Number(range[2]); i++) {
        budget.spend(20);
        ROW_RE.lastIndex = at;
        const row = ROW_RE.exec(text);
        if (!row) return null;
        at = ROW_RE.lastIndex;
        // Some writers number the first section from 1 though it starts with the free object 0.
        if (i === 0 && first === 1 && row[3] === 'f' && row[2] === '65535') first = 0;
        rows.set(first + i, row[3] === 'n' ? Number(row[1]) : FREE);
      }
    }
    const t = /^\s*trailer/.exec(text.slice(at, at + 64));
    const trailer = t ? parseValue(text, at + t[0].length, text.length, 0, budget)?.value : undefined;
    if (trailer?.k !== 'dict') return null;
    const hybrid = whole(trailer.entries.get('XRefStm'));
    if (hybrid !== null) {
      const more = this.streamSection(hybrid) ?? (this.base ? this.streamSection(hybrid + this.base) : null);
      if (!more) return null;
      for (const [num, r] of more.rows) if ((rows.get(num) ?? FREE) === FREE) rows.set(num, r);
    }
    return { offset, rows, trailer };
  }

  /** The cross-reference stream at `offset` (ISO 32000-1 7.5.8). */
  private streamSection(offset: number): Section | null {
    const d = this.objects.headerAt(offset);
    const dict = d && this.objects.valueAt(d);
    if (!d || dict?.k !== 'dict' || typeOf(dict) !== 'XRef') return null;
    const numbers = (key: string): number[] | null => {
      const v = dict.entries.get(key);
      if (v?.k !== 'array') return null;
      const out = v.items.map((x) => whole(x) ?? -1);
      return out.includes(-1) ? null : out;
    };
    const widths = numbers('W');
    const size = whole(dict.entries.get('Size'));
    const index = numbers('Index') ?? (size === null ? null : [0, size]);
    if (widths?.length !== 3 || widths.some((w) => w > 8) || !index || index.length % 2) return null;
    const data = this.objects.streamData(d.at);
    const width = widths[0]! + widths[1]! + widths[2]!;
    if (!data || width < 1) return null;
    const rows = new Map<number, Row>();
    const field = (from: number, bytes: number): number => { let v = 0; for (let i = 0; i < bytes; i++) v = v * 256 + data[from + i]!; return v; };
    let at = 0;
    for (let k = 0; k < index.length; k += 2) {
      for (let i = 0; i < index[k + 1]!; i++) {
        this.objects.budget.spend(8);
        if (at + width > data.length) return null;
        const type = widths[0] ? field(at, widths[0]) : 1;
        const value = field(at + widths[0]!, widths[1]!);
        const num = index[k]! + i;
        at += width;
        // A type this version of PDF does not know is a reference to nothing.
        if (!rows.has(num)) rows.set(num, type === 1 ? value : type === 2 ? -2 - value : FREE);
      }
    }
    return { offset, rows, trailer: dict };
  }
}
