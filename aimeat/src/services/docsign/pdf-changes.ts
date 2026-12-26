/**
 * @file src/services/docsign/pdf-changes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a PDF shows differently after a signature. A signature covers the first bytes of
 *   the file, and an incremental update appended after them can change any object. One rule decides
 *   (security review portion 51): an update is ordinary only when every object it changes was read and
 *   is one of the changes known to be ordinary. Anything that could not be read, or is not on the
 *   list, is reported as a change, whatever else the update holds.
 *
 *   ORDINARY, compared with the revision the signature covers:
 *   - validation data: the /DSS an updated Catalog names, and the certificates, OCSP answers, CRLs and
 *     lists inside it, as long as nothing but the DSS names them;
 *   - beside a later signature or document timestamp: that signature's own field and widget, added to
 *     the form and to the page's annotation list, or an empty signature field of the signed revision
 *     that it now fills; on one page all of these together take at most a third of what a reader shows;
 *   - beside a later signature, the value and look of form fields, when the signed revision states with
 *     DocMDP or FieldMDP that they may be filled and the field is not one it locks;
 *   - the document's metadata and information dictionary, and an object nothing in the signed revision
 *     refers to.
 *   Beside a later signature the Catalog keeps its page tree and everything else a reader shows, a page
 *   keeps everything but its annotation list (which only grows) and its tab order, and no page is added.
 *
 *   Which definition of an object a reader shows, before and after, comes from the cross-reference
 *   sections (pdf-xref.ts), so an update that only points at other bytes is compared too.
 * @structure AppendedContent · PdfChanges (after) · Update (one signature's comparison)
 * @usage const changes = new PdfChanges(text); const appended = changes.after(signedBytes);
 * @version-history
 *   2026-12-23 — Security review portion 51: the fields of later signatures are judged together per page
 *     (fieldsFitPages), filled empty fields included, by the rectangle and flags the update leaves; the
 *     page's shown part is its crop box within its media box, each inherited; a form's resources in an
 *     object of their own are read as the update leaves them. A field without an area takes none of the
 *     page, whatever its flags.
 *   v1.0.0 — 2026-12-23 — The comparison moved here from pdf-extract.ts (classifyAppended,
 *     scanAppendedObjects) and reads what a reader shows: a cross-reference section that chooses other
 *     bytes (F-20163eccbe), an update that cannot be read beside a later signature (F-e4dbb67e65), an
 *     object the DSS and a page both name (F-9477fbe880), and form values, foreign widgets and packed
 *     annotations beside a later signature (F-442f5b2846) are changes. Security review portion 51.
 */
import { DocumentBudget } from './internal/pdf-budget.js';
import { PdfObjects, sameValue, topLevelRef, typeOf, type Definition, type PdfValue } from './pdf-objects.js';
import { pdfText } from './internal/pdf-text.js';
import { PdfRevisions } from './internal/pdf-xref.js';

export interface AppendedContent {
  bytes: number;
  /** Later signatures or document timestamps in the appended bytes. */
  laterSignatures: number;
  /**
   * The /ByteRange of each of them, as it is written in the file's own order. An update is ordinary
   * because one of them explains it, so the caller asks whether one of them verified.
   */
  laterByteRanges: [number, number, number, number][];
  /** A /DSS (validation data) dictionary was added. */
  validationData: boolean;
  /** The update changes something that is not on the list of ordinary changes, or could not be read. */
  otherChanges: boolean;
  /** Object types seen in the appended bytes, for the report (e.g. Page, Annot, XObject). */
  types: string[];
}

export const BYTE_RANGE_RE = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;

/** An all-zero /ByteRange is an unsigned signature field's placeholder, not a signature. */
export const isPlaceholder = (m: RegExpMatchArray): boolean => m[2] === '0' && m[3] === '0' && m[4] === '0';

/** Object types an update around a later signature or validation data declares; another type is a change. */
const EXPECTED_TYPES = new Set(['Sig', 'DocTimeStamp', 'Catalog', 'XRef', 'DSS', 'VRI', 'Annot', 'XObject', 'Font', 'FontDescriptor', 'AcroForm', 'Page', 'Metadata', 'ObjStm', 'OCG', 'OCProperties', 'SigRef', 'TransformParams', 'SigFieldLock']);
/** Object types a validation-data update (PAdES-B-LT, no later signature) writes. */
const VALIDATION_TYPES = new Set(['Catalog', 'DSS', 'VRI', 'XRef', 'ObjStm', 'Metadata', 'Extensions', 'DeveloperExtensions']);
/** Catalog entries a validation-data update may change; every other entry stays as signed. */
const VALIDATION_CATALOG_KEYS = new Set(['DSS', 'Extensions', 'Metadata']);
/** Catalog entries a later signature's revision may change; its form is compared on its own (formKeeps). */
const SIGNATURE_CATALOG_KEYS = new Set(['DSS', 'Extensions', 'Metadata', 'Perms', 'AcroForm']);
/** Page entries a later signature's revision may change; the annotation list is compared on its own. */
const SIGNATURE_PAGE_KEYS = new Set(['Annots', 'Tabs']);
/** Form entries with a rule of their own in formKeeps. */
const SIGNATURE_FORM_KEYS = new Set(['Fields', 'SigFlags', 'DR', 'DA', 'NeedAppearances']);
/** What signing an empty signature field writes in the field or its widget. */
const SIGNED_FIELD_KEYS = new Set(['V', 'AP', 'AS', 'M', 'F', 'MK', 'DA', 'Q', 'BS']);
/** What filling a form field writes in the field or its widget. */
const FILLED_FIELD_KEYS = new Set(['V', 'AP', 'AS', 'M', 'RV', 'I']);
/** Where a DSS keeps validation data (ETSI EN 319 142-1, 5.4.2), as a path from the DSS. */
const DSS_PATH_RE = /^(?:(?:Certs|OCSPs|CRLs)(?:\[\])?|VRI|VRI\/[^/[]+(?:\/(?:Cert|CRL|OCSP|TS|TU)(?:\[\])?)?)$/;
/** Where a document refers to a field or widget: a page's, a form's or a field's list, a child, the structure tree. */
const FIELD_PLACE_RE = /(?:^|\/)(?:(?:(?:Annots|Fields|Kids|CO))?\[\]|Parent|Obj)$/;
/**
 * The fields of later signatures may together take this part of a page. A visible signature takes a few
 * hundredths: sixteen of 200 by 50 points fit an A4 page.
 */
const OWN_WIDGET_MAX_PART = 1 / 3;
/** The annotation flag NoZoom (ISO 32000-1 12.5.3): the size on the screen does not follow the page's. */
const NO_ZOOM = 1 << 3;
const DEFAULT_PAGE_AREA = 595 * 842;

type Kind = 'catalog' | 'page' | 'annot' | 'metadata' | 'sig' | 'other';

function kindOf(v: PdfValue | null | undefined): Kind {
  const t = typeOf(v);
  if (t === 'Catalog') return 'catalog';
  if (t === 'Page' || t === 'Pages') return 'page';
  if (t === 'Annot') return 'annot';
  if (t === 'Sig' || t === 'DocTimeStamp') return 'sig';
  if (t === 'Metadata') return 'metadata';
  if (!t && v?.k === 'dict' && (v.entries.has('FT') || nameAt(v, 'Subtype') === 'Widget')) return 'annot';
  return 'other';
}

const entry = (v: PdfValue | null | undefined, key: string): PdfValue | undefined => {
  const x = v?.k === 'dict' ? v.entries.get(key) : undefined;
  return x?.k === 'word' && x.v === 'null' ? undefined : x;
};
function nameAt(v: PdfValue | null | undefined, key: string): string | null {
  const x = entry(v, key);
  return x?.k === 'name' ? x.v : null;
}
const sameDefinition = (a: Definition | null, b: Definition | null): boolean => a?.at === b?.at && a?.packed === b?.packed;

/** A rectangle's corners, lowest first; null when it is not four numbers. */
type Box = [x0: number, y0: number, x1: number, y1: number];
function boxOf(v: PdfValue | null | undefined): Box | null {
  if (v?.k !== 'array' || v.items.length !== 4) return null;
  const n = v.items.map((x) => (x.k === 'num' ? x.v : NaN)) as Box;
  if (n.some(Number.isNaN)) return null;
  return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
}
const areaOf = ([x0, y0, x1, y1]: Box): number => Math.max(0, x1 - x0) * Math.max(0, y1 - y0);

/** Does dictionary `after` keep every entry of `before` except the `free` ones, and add none? */
function keepsEntries(before: PdfValue | null | undefined, after: PdfValue | null | undefined, free: Set<string>): boolean {
  if (before?.k !== 'dict' || after?.k !== 'dict') return false;
  for (const [key, v] of after.entries) if (!free.has(key) && !sameValue(before.entries.get(key), v)) return false;
  for (const key of before.entries.keys()) if (!free.has(key) && !after.entries.has(key)) return false;
  return true;
}

/** Does `after` hold everything `before` does, in the same places? A resource dictionary that only grows. */
function growsTo(before: PdfValue | undefined, after: PdfValue | undefined): boolean {
  if (!before) return true;
  if (before.k !== 'dict' || after?.k !== 'dict') return sameValue(before, after);
  if (before.entries.size > after.entries.size) return false;
  for (const [key, v] of before.entries) if (!growsTo(v, after.entries.get(key))) return false;
  return true;
}

/** A signature dictionary: the object itself, or a field that writes it in place as its /V. */
function signatureDictionary(v: PdfValue | null | undefined): PdfValue | null {
  if (entry(v, 'ByteRange')) return v!;
  const inner = entry(v, 'V');
  return entry(inner, 'ByteRange') ? inner! : null;
}

/** The new objects a validation-data update may write: its typed objects, and untyped data such as certificates. */
function fitsValidationData(v: PdfValue | null): boolean {
  const t = typeOf(v);
  if (t) return VALIDATION_TYPES.has(t);
  if (v?.k !== 'dict') return true;
  const sub = v.entries.get('Subtype');
  return !v.entries.has('FT') && (!sub || (sub.k === 'name' && sub.v === 'XML'));
}

interface Mention { from: Definition; path: string }
interface TextMarks { types: Map<string, number>; signatures: { at: number; range: RegExpMatchArray }[]; notWidget: number; object: number }

/** One PDF's updates. One instance per file; every signature shares what it read. */
export class PdfChanges {
  readonly budget: DocumentBudget;
  readonly objects: PdfObjects;
  readonly revisions: PdfRevisions;
  private marks: TextMarks | null = null;
  private references: { index: Map<number, Mention[]>; unread: Definition[] } | null = null;

  constructor(readonly text: string, budget?: DocumentBudget) {
    this.budget = budget ?? new DocumentBudget(text.length);
    this.objects = new PdfObjects(text, this.budget);
    this.revisions = new PdfRevisions(this.objects);
  }

  /**
   * What the file declares in plain text, found once for every signature: where each object type, an
   * annotation that is not a widget and the word `obj` stand LAST (so whether one stands after a
   * signature), and every signature's /ByteRange.
   */
  textMarks(): TextMarks {
    if (this.marks) return this.marks;
    const { text, budget } = this;
    budget.spend(text.length / 8);
    const marks: TextMarks = { types: new Map(), signatures: [], notWidget: -1, object: text.lastIndexOf('obj') };
    for (const m of text.matchAll(/\/Type\s*\/([A-Za-z]+)/g)) { budget.spend(8); marks.types.set(m[1]!, m.index!); }
    for (const m of text.matchAll(BYTE_RANGE_RE)) { budget.spend(64); if (!isPlaceholder(m)) marks.signatures.push({ at: m.index!, range: m }); }
    for (const m of text.matchAll(/\/Subtype\s*\/(?!Widget\b)(Text|FreeText|Link|Ink|Square|Circle|Line|Polygon|PolyLine|Highlight|Underline|StrikeOut|Stamp|FileAttachment|Popup)\b/g)) marks.notWidget = m.index!;
    this.marks = marks;
    return marks;
  }

  /**
   * Every reference in the file by the object it names, with the definition it stands in; and the
   * definitions that could not be read, whose references are unknown.
   */
  mentions(): { index: Map<number, Mention[]>; unread: Definition[] } {
    if (!this.references) {
      const unread: Definition[] = [];
      const index = new Map<number, Mention[]>();
      this.objects.visit((from, target, path) => {
        const list = index.get(target);
        if (!list) index.set(target, [{ from, path }]);
        else if (list.at(-1)!.from !== from || list.at(-1)!.path !== path) list.push({ from, path });
      }, (d) => unread.push(d));
      this.references = { index, unread };
    }
    return this.references;
  }

  /** What the file holds after its first `from` bytes, compared with what those bytes show. */
  after(from: number): AppendedContent { return new Update(this, from).compare(); }
}

/** One signature's comparison: the revision it covers against the whole file. */
class Update {
  private readonly values = new Map<number, (PdfValue | null)[]>();
  private readonly validation = new Map<number, string | null>();
  private readonly mentioned = new Map<number, Mention[]>();
  private readonly ownFields = new Map<number, boolean>();
  /** Per page of the signed revision, the later signatures' fields it shows after the update. */
  private readonly drawnOn = new Map<number, Set<number>>();
  private readonly signers = new Set<number>();
  private readonly ranges: [number, number, number, number][] = [];
  private readonly root: number | null;
  private readonly signedCatalog: PdfValue | null | undefined;
  private filling: { allowed: boolean; locks: PdfValue[] } | null = null;

  constructor(private readonly doc: PdfChanges, private readonly from: number) {
    this.root = this.signedRoot();
    this.signedCatalog = this.root === null ? undefined : this.before(this.root);
  }

  // ── the two revisions ──

  /** The value `num` had in the signed revision; undefined when it had none, null when it could not be read. */
  private before(num: number): PdfValue | null | undefined {
    const d = this.doc.revisions.locate(num, this.from);
    return d ? this.doc.objects.valueAt(d, this.from) : undefined;
  }

  /** Every value `num` has after the signed revision; the signed one when the update does not touch it. */
  private now(num: number): (PdfValue | null)[] {
    return this.values.get(num) ?? [this.before(num) ?? null];
  }

  private resolved(v: PdfValue | undefined): PdfValue | undefined {
    return v?.k === 'ref' ? this.before(v.num) ?? undefined : v;
  }

  /** Does the signed revision use this definition of its object? */
  private isShown(d: Definition): boolean {
    return d.at <= this.from && sameDefinition(this.doc.revisions.locate(d.num, this.from), d);
  }

  /** Where the signed revision refers to `num`, in the definitions that revision shows. */
  private mentions(num: number): Mention[] {
    const known = this.mentioned.get(num);
    if (known) return known;
    const list = (this.doc.mentions().index.get(num) ?? []).filter((m) => {
      this.doc.budget.spend(8);
      return this.isShown(m.from)
        // A cross-reference stream names the Catalog and the information dictionary; it shows nothing.
        && !((m.path === 'Root' || m.path === 'Info') && typeOf(this.doc.objects.valueAt(m.from)) === 'XRef');
    });
    this.mentioned.set(num, list);
    return list;
  }

  private signedRoot(): number | null {
    for (const s of this.doc.revisions.chain(this.from).sections) {
      const root = topLevelRef(s.trailer, 'Root');
      if (root !== null) return root;
    }
    let last: number | null = null;
    this.doc.budget.spend(this.from / 8);
    for (const m of this.doc.text.slice(0, this.from).matchAll(/\/Root\s+(\d+)\s+\d+\s+R\b/g)) last = Number(m[1]);
    return last;
  }

  // ── the comparison ──

  compare(): AppendedContent {
    const { doc, from } = this;
    const marks = doc.textMarks();
    doc.budget.spend(marks.signatures.length + marks.types.size);
    const types = new Set([...marks.types].filter(([, at]) => at >= from).map(([t]) => t));
    this.readSigners(marks.signatures.filter((m) => m.at >= from));
    const signature = this.ranges.length > 0;

    const { definitions, unreadable: packedUnreadable } = doc.objects.definedAfter(from);
    const renamed = doc.revisions.renamedAfter(from);
    let unreadable = packedUnreadable || renamed.unreadable;
    let changed = this.trailersDiffer([...renamed.trailers, ...doc.revisions.trailersAfter(from)]);
    const touched: { d: Definition; value: PdfValue | null; written: boolean }[] = definitions.map((d) => ({ d, value: doc.objects.valueAt(d), written: true }));
    for (const { num, to } of renamed.rows) {
      const signed = doc.revisions.locate(num, from);
      if (to && to.at > from) continue; // written in the update, so in the list already
      if (sameDefinition(signed, to)) continue;
      if (to && signed && doc.objects.sameContent(signed, to)) continue;
      if (to) touched.push({ d: to, value: doc.objects.valueAt(to), written: false });
      else if (num === this.root || this.mentions(num).length) changed = true; // the reader no longer finds what the document refers to
    }
    for (const t of touched) {
      const list = this.values.get(t.d.num);
      if (list) list.push(t.value); else this.values.set(t.d.num, [t.value]);
    }

    const signedDss = topLevelRef(this.signedCatalog, 'DSS');
    const validationData = touched.some((t) => kindOf(t.value) === 'catalog' && !!entry(t.value, 'DSS'))
      || (signedDss !== null && this.values.has(signedDss));

    // What a signed object refers to is unknown when it could not be read, so any change may show there.
    if (touched.length && doc.mentions().unread.some((d) => { doc.budget.spend(8); return this.isShown(d); })) unreadable = true;

    let notValidationData = false;
    for (const t of touched) {
      doc.budget.spend(32);
      if (!signature && kindOf(t.value) === 'catalog' && !keepsEntries(this.signedCatalog, t.value, VALIDATION_CATALOG_KEYS)) notValidationData = true;
      const known = t.d.num === this.root || this.mentions(t.d.num).length > 0;
      if (!known) {
        // Nothing in the signed revision refers to it: it shows only through something that changed.
        if (!t.written) continue;
        if (t.value === null) unreadable = true;
        if (signature ? !this.fitsSignature(t.d.num, t.value) : !fitsValidationData(t.value)) {
          if (signature || kindOf(t.value) === 'catalog') changed = true; else notValidationData = true;
        }
        continue;
      }
      const signed = doc.revisions.locate(t.d.num, from);
      if (signed && doc.objects.sameContent(signed, t.d)) continue;
      if (!this.ordinary(t.d, t.value, signature)) changed = true;
    }
    if (!this.fieldsFitPages()) changed = true;

    // Each later signature or validation update declares its own objects; another type is a change.
    const unusual = [...types].some((t) => !EXPECTED_TYPES.has(t));
    return {
      bytes: doc.text.length - from,
      laterSignatures: this.ranges.length,
      laterByteRanges: this.ranges,
      validationData,
      otherChanges: changed || unreadable || unusual || marks.notWidget >= from
        // A page without a later signature to explain it is a changed or added page.
        || (types.has('Page') && !signature)
        // An update that only validation data explains holds only validation data.
        || (!signature && validationData && notValidationData)
        || (!signature && !validationData && marks.object >= from),
      types: [...types].sort(),
    };
  }

  /**
   * The later signatures: a /ByteRange that names this file's own bytes past the signed revision, in a
   * signature dictionary, with a CMS value in the gap it leaves. Its verdict is the caller's question.
   */
  private readSigners(marks: { at: number; range: RegExpMatchArray }[]): void {
    const { doc, from } = this;
    for (const { at, range } of marks) {
      const [a, b, c, d] = [1, 2, 3, 4].map((i) => Number(range[i])) as [number, number, number, number];
      if (a !== 0 || b <= 0 || c <= b || c + d > doc.text.length || c + d <= from) continue;
      if (!/^\s*<\s*30/.test(doc.text.slice(b, b + 64))) continue;
      const owner = doc.objects.startBefore(at);
      if (owner <= from) continue;
      const num = doc.objects.numAt(owner);
      const stated = entry(signatureDictionary(doc.objects.valueAt({ num, at: owner, packed: false })), 'ByteRange');
      if (stated?.k !== 'array' || stated.items.map((x) => (x.k === 'num' ? x.v : -1)).join() !== [a, b, c, d].join()) continue;
      this.signers.add(num);
      if (!this.ranges.some((r) => r.join() === [a, b, c, d].join())) this.ranges.push([a, b, c, d]);
    }
  }

  /** Another document root, or another encryption, in a trailer of the update. */
  private trailersDiffer(trailers: PdfValue[]): boolean {
    const signed = this.doc.revisions.chain(this.from).sections;
    const encrypt = signed.length ? entry(signed[0]!.trailer, 'Encrypt') : undefined;
    return trailers.some((t) => {
      const root = entry(t, 'Root');
      if (root && !(root.k === 'ref' && root.num === this.root)) return true;
      return signed.length > 0 && !sameValue(encrypt, entry(t, 'Encrypt'));
    });
  }

  /** A new object beside a later signature: no page, no Catalog, and no annotation but the signature's own. */
  private fitsSignature(num: number, v: PdfValue | null): boolean {
    const kind = kindOf(v);
    if (kind === 'page' || kind === 'catalog') return false;
    return kind !== 'annot' || this.isOwnField(num);
  }

  /** Is this new value of an object the signed revision shows one of the ordinary changes? */
  private ordinary(d: Definition, value: PdfValue | null, signature: boolean): boolean {
    const { num } = d;
    if (this.validationPath(num) !== null) return true;
    const before = this.before(num);
    if (!before || !value) return false;
    const mentions = this.mentions(num);
    if (kindOf(value) === 'metadata' && mentions.length && mentions.every((m) => /(?:^|\/)Metadata$/.test(m.path))) return true;
    if (num === this.root) {
      if (kindOf(before) !== 'catalog' || kindOf(value) !== 'catalog') return false;
      if (!signature) return keepsEntries(before, value, VALIDATION_CATALOG_KEYS);
      return keepsEntries(before, value, SIGNATURE_CATALOG_KEYS) && this.formKeeps(entry(before, 'AcroForm'), entry(value, 'AcroForm'));
    }
    if (!signature) return false;
    if (mentions.length && mentions.every((m) => m.from.num === this.root && m.path === 'AcroForm')) return this.formKeeps(before, value);
    if (typeOf(before) === 'Page' && typeOf(value) === 'Page') {
      return keepsEntries(before, value, SIGNATURE_PAGE_KEYS) && this.listGrows(entry(before, 'Annots'), entry(value, 'Annots'), num);
    }
    if (before.k === 'array') return this.isGrowingList(mentions) && mentions.every((m) => this.listGrows(before, value, m.path === 'Annots' ? m.from.num : undefined));
    // A field is a dictionary in a field or annotation list. The same object used as a page's content or
    // resource is drawn, whatever its field entries say.
    const signed = this.doc.revisions.locate(num, this.from)!;
    if (this.doc.objects.isStream(signed) || this.doc.objects.isStream(d)) return false;
    if (!mentions.every((m) => FIELD_PLACE_RE.test(m.path)) || !this.fieldKeeps(before, value)) return false;
    // An empty field that a later signature filled is drawn for the first time, as a new one is.
    return this.fieldOf(before).type !== 'Sig' || this.pagesShowing(num).every((page) => this.draws(page, num));
  }

  // ── validation data ──

  /**
   * The path from the signed DSS to `num` when nothing else in the signed revision names it, else null.
   * An object a page, the form or the Catalog also names is shown, so its rewrite is a change even
   * though the DSS lists it (F-9477fbe880).
   */
  private validationPath(num: number): string | null {
    if (this.validation.has(num)) return this.validation.get(num)!;
    this.validation.set(num, null); // a loop back to here is not validation data
    let found: string | null = null;
    const mentions = this.mentions(num);
    if (!mentions.length || num === this.root) return null;
    for (const m of mentions) {
      let path: string;
      if (m.from.num === this.root) {
        if (m.path !== 'DSS' && !m.path.startsWith('DSS/')) return null;
        path = m.path.slice(4);
      } else {
        const outer = this.validationPath(m.from.num);
        if (outer === null) return null;
        path = !outer || m.path.startsWith('[]') ? outer + m.path : `${outer}/${m.path}`;
      }
      if (path && !DSS_PATH_RE.test(path)) return null;
      found ??= path;
    }
    this.validation.set(num, found);
    return found;
  }

  // ── a later signature's own field ──

  /** Is `v` (a field's /V) one of the later signatures? */
  private isLaterSignature(v: PdfValue | undefined): boolean {
    if (v?.k === 'ref') return this.signers.has(v.num);
    const range = entry(v, 'ByteRange');
    return range?.k === 'array' && this.ranges.some((r) => r.join() === range.items.map((x) => (x.k === 'num' ? x.v : -1)).join());
  }

  /**
   * A new field or widget of a later signature, or an empty signature field with nothing to show. Every
   * value the update gives the object is asked, because readers may differ on which one they show.
   */
  private isOwnField(num: number): boolean {
    const known = this.ownFields.get(num);
    if (known !== undefined) return known;
    const own = this.now(num).every((v) => {
      this.doc.budget.spend(16);
      if (v?.k !== 'dict' || entry(v, 'A') || entry(v, 'AA')) return false;
      const sub = entry(v, 'Subtype');
      if (sub && nameAt(v, 'Subtype') !== 'Widget') return false;
      const parent = topLevelRef(v, 'Parent');
      if (!entry(v, 'FT') && parent !== null) {
        return this.now(parent).every((p) => nameAt(p, 'FT') === 'Sig' && (this.isLaterSignature(entry(p, 'V')) || (!entry(p, 'V') && !entry(v, 'AP'))));
      }
      if (nameAt(v, 'FT') !== 'Sig') return false;
      return entry(v, 'V') ? this.isLaterSignature(entry(v, 'V')) : !entry(v, 'AP');
    });
    this.ownFields.set(num, own);
    return own;
  }

  /** Note that page `page` shows the field of a later signature `num`; fieldsFitPages judges them together. */
  private draws(page: number, num: number): true {
    const drawn = this.drawnOn.get(page);
    if (drawn) drawn.add(num); else this.drawnOn.set(page, new Set([num]));
    return true;
  }

  /**
   * Do the later signatures' fields leave each page readable? Their areas on one page are added up,
   * whoever signed: anyone can add signatures that verify, so an allowance for each of them, or for
   * each field, would be no limit.
   */
  private fieldsFitPages(): boolean {
    return [...this.drawnOn].every(([page, nums]) => {
      const most = this.pageArea(page) * OWN_WIDGET_MAX_PART;
      let sum = 0;
      for (const num of nums) sum += this.widgetArea(num);
      return sum <= most;
    });
  }

  /** The part of the page a reader shows: its crop box within its media box, each inherited on its own (ISO 32000-1 7.7.3.4). */
  private pageArea(page: number): number {
    let crop: Box | null = null;
    let media: Box | null = null;
    let node = this.before(page);
    for (let up = 0; node && !(crop && media) && up < 16; up++) {
      this.doc.budget.spend(16);
      crop ??= boxOf(this.resolved(entry(node, 'CropBox')));
      media ??= boxOf(this.resolved(entry(node, 'MediaBox')));
      const parent = topLevelRef(node, 'Parent');
      node = parent === null ? null : this.before(parent);
    }
    const [a, b] = [crop ?? media, media ?? crop];
    if (!a || !b) return DEFAULT_PAGE_AREA;
    return areaOf([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]) || DEFAULT_PAGE_AREA;
  }

  /**
   * The largest area the update gives the widget, read as the update leaves it: a rectangle or a flag in
   * an object of its own has the update's value there. Infinite when it cannot be told, and for a widget
   * that keeps its size on the screen while the page is drawn smaller. An empty signature field counts
   * with its rectangle also when it has no appearance: a viewer highlights it where it stands.
   */
  private widgetArea(num: number): number {
    return Math.max(0, ...this.now(num).flatMap((v) => {
      this.doc.budget.spend(16);
      const rects = this.valuesNow(entry(v, 'Rect'));
      if (!rects.length) return [entry(v, 'AP') ? Infinity : 0];
      const fixedSize = this.valuesNow(entry(v, 'F')).some((f) => f?.k !== 'num' || (f.v & NO_ZOOM) !== 0);
      return rects.map((r) => {
        const box = boxOf(r);
        const area = box ? areaOf(box) : Infinity;
        // No area is drawn at no size, whatever the flags say: an invisible signature's rectangle.
        return area && fixedSize ? Infinity : area;
      });
    }));
  }

  /** The values `v` has after the update: every value of the object it names, or itself. */
  private valuesNow(v: PdfValue | undefined): (PdfValue | null)[] {
    if (!v) return [];
    return v.k === 'ref' ? this.now(v.num) : [v];
  }

  /** The pages of the signed revision whose annotation list holds `num`. */
  private pagesShowing(num: number): number[] {
    return this.mentions(num).flatMap((m) => (m.path === '[]' ? this.mentions(m.from.num).filter((l) => l.path === 'Annots') : m.path === 'Annots[]' ? [m] : []))
      .map((m) => m.from.num).filter((n) => typeOf(this.before(n)) === 'Page');
  }

  /** Is the object a page's annotation list or the form's field list, and nothing else? */
  private isGrowingList(mentions: Mention[]): boolean {
    return mentions.length > 0 && mentions.every((m) => (m.from.num === this.root
      ? m.path === 'AcroForm/Fields'
      : (m.path === 'Annots' && typeOf(this.before(m.from.num)) === 'Page') || (m.path === 'Fields' && topLevelRef(this.signedCatalog, 'AcroForm') === m.from.num)));
  }

  /**
   * Does a list keep every signed item and add only a later signature's own fields? `page` is the object
   * number of the page that shows them, when the list is a page's.
   */
  private listGrows(before: PdfValue | undefined, after: PdfValue | undefined, page?: number): boolean {
    // An indirect list keeps its reference; the list object itself is compared where it is rewritten.
    if (after?.k === 'ref') {
      if (before?.k === 'ref' && before.num === after.num) return true;
      return this.now(after.num).every((v) => v?.k === 'array' && this.listGrows(before, v, page));
    }
    const was = this.resolved(before);
    if (!was && !after) return true;
    if ((was && was.k !== 'array') || after?.k !== 'array') return false;
    this.doc.budget.spend(16 + after.items.length);
    const signed = was?.k === 'array' ? was.items : [];
    if (signed.length > after.items.length) return false;
    const kept = new Set<number>();
    for (const i of after.items) if (i.k === 'ref') kept.add(i.num);
    const refs = new Set<number>();
    for (const i of signed) { if (i.k === 'ref') { refs.add(i.num); if (!kept.has(i.num)) return false; } }
    // Items written in place keep their order, and none is added.
    const direct = signed.filter((i) => i.k !== 'ref');
    const directNow = after.items.filter((i) => i.k !== 'ref');
    if (direct.length !== directNow.length || !direct.every((v, i) => sameValue(v, directNow[i]))) return false;
    for (const num of kept) if (!refs.has(num) && !(this.isOwnField(num) && (page === undefined || this.draws(page, num)))) return false;
    return true;
  }

  /** Does the form keep its fields and what decides how they look, and add only a later signature's? */
  private formKeeps(before: PdfValue | undefined, after: PdfValue | undefined): boolean {
    if (after?.k === 'ref') {
      if (before?.k === 'ref' && before.num === after.num) return true;
      return this.now(after.num).every((v) => v?.k === 'dict' && this.formKeeps(before, v));
    }
    const was = this.resolved(before);
    if (!was) return !after || (!entry(after, 'XFA') && this.listGrows(undefined, entry(after, 'Fields')));
    this.doc.budget.spend(64);
    if (!keepsEntries(was, after, SIGNATURE_FORM_KEYS)) return false;
    // Turned on, it makes a reader draw every field again from its value.
    const redraws = (v: PdfValue | undefined): boolean => { const n = entry(v, 'NeedAppearances'); return !!n && !(n.k === 'word' && n.v === 'false'); };
    if (redraws(after) && !redraws(was)) return false;
    if (entry(was, 'DA') && !sameValue(entry(was, 'DA'), entry(after, 'DA'))) return false;
    const resources = this.resolved(entry(was, 'DR'));
    const resourcesNow = this.valuesNow(entry(after, 'DR'));
    return (!resources || (resourcesNow.length > 0 && resourcesNow.every((r) => growsTo(resources, r ?? undefined)))) && this.listGrows(entry(was, 'Fields'), entry(after, 'Fields'));
  }

  // ── fields of the signed revision ──

  /** The field `v` is or belongs to, read in the signed revision: its type, full name and value. */
  private fieldOf(v: PdfValue): { type: string | null; name: string; value: PdfValue | undefined } {
    let type: string | null = null;
    let value: PdfValue | undefined;
    const names: string[] = [];
    let node: PdfValue | null | undefined = v;
    for (let up = 0; node && up < 32; up++) {
      type ??= nameAt(node, 'FT');
      value ??= entry(node, 'V');
      const t = entry(node, 'T');
      if (t?.k === 'str') names.unshift(pdfText(t));
      const parent = topLevelRef(node, 'Parent');
      node = parent === null ? null : this.before(parent);
    }
    return { type, name: names.join('.'), value };
  }

  /** A field or widget of the signed revision that a later signature signs, or that its signer may fill. */
  private fieldKeeps(before: PdfValue, after: PdfValue): boolean {
    if (kindOf(before) !== 'annot' && !entry(before, 'T')) return false;
    const field = this.fieldOf(before);
    if (field.type === 'Sig') {
      const signed = this.resolved(field.value);
      const range = entry(signed, 'ByteRange');
      const empty = !signed || (range?.k === 'array' && range.items.every((x) => x.k === 'num' && x.v === 0));
      if (!empty || !keepsEntries(before, after, SIGNED_FIELD_KEYS)) return false;
      const parent = topLevelRef(before, 'Parent');
      const own = entry(after, 'V');
      return own ? this.isLaterSignature(own) : parent !== null && this.now(parent).every((p) => this.isLaterSignature(entry(p, 'V')));
    }
    return field.type !== null && this.mayFill(field.name) && keepsEntries(before, after, FILLED_FIELD_KEYS);
  }

  /**
   * May the field be filled after the signature? Only when a signature of the signed revision says so
   * (ISO 32000-1 12.8.2): DocMDP level 2 or 3, or a FieldMDP that locks some fields and so leaves the
   * others open. Without a statement a changed value is reported, because nobody said it may change.
   */
  private mayFill(name: string): boolean {
    this.filling ??= this.readPermissions();
    return this.filling.allowed && !this.filling.locks.some((lock) => {
      const action = nameAt(lock, 'Action');
      const fields = this.resolved(entry(lock, 'Fields'));
      const named = fields?.k === 'array' && fields.items.some((f) => f.k === 'str' && (name === pdfText(f) || name.startsWith(`${pdfText(f)}.`)));
      return action === 'Include' ? named : action === 'Exclude' ? !named : true;
    });
  }

  private readPermissions(): { allowed: boolean; locks: PdfValue[] } {
    let level: number | null = null;
    const locks: PdfValue[] = [];
    for (const { at } of this.doc.textMarks().signatures) {
      const owner = this.doc.objects.startBefore(at);
      if (at >= this.from || owner < 0) continue;
      const dict = signatureDictionary(this.doc.objects.valueAt({ num: this.doc.objects.numAt(owner), at: owner, packed: false }));
      const list = this.resolved(entry(dict, 'Reference'));
      for (const item of list?.k === 'array' ? list.items : []) {
        const ref = this.resolved(item);
        const params = this.resolved(entry(ref, 'TransformParams'));
        const method = nameAt(ref, 'TransformMethod');
        if (method === 'FieldMDP') locks.push(params ?? { k: 'dict', entries: new Map() });
        if (method !== 'DocMDP') continue;
        const p = entry(params, 'P');
        const stated = p ? (p.k === 'num' ? p.v : 1) : 2;
        level = level === null ? stated : Math.min(level, stated);
      }
    }
    return { allowed: level === null ? locks.length > 0 : level >= 2, locks };
  }
}
