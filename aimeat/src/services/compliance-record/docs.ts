/**
 * @file src/services/compliance-record/docs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the compliance documents of plan doc-mvlftkh9zmc9 are kept, for which scope, and
 *   how one is read, replaced, appended to and removed. Who may do any of it is decided in
 *   services/compliance/docs-access.ts; what a valid document is, in compliance-docs-schemas.ts.
 *
 *   THREE SCOPES (decisions 10.1, 10.6, 10.10). The node's own documents, an organism's (its creator
 *   or admins keep them) and an app's (its owner keeps them). Which documents a scope has:
 *     registers, requests, breaches, dpias,
 *     tias, anonymisations                  node, organism, app
 *     frameworks                            node, organism
 *     processors                            node (the node is what sends data to them)
 *     lias (balancing tests)                node, app
 *
 *   EVERY DOCUMENT IS A RECORD OF `system@<node>`, as the AI use-case register is
 *   (compliance-register.ts): the node's own configuration, outside every owner's key quota and
 *   memory listing, written by no memory route. Keys:
 *     compliance.<kind>                         the node's
 *     compliance.<kind>.org.<organismId>        an organism's
 *     compliance.<kind>.app.<owner>.<slug>      an app's (its owner's account name and the app's slug)
 *
 *   A WRITE REPLACES THE DOCUMENT, through a conditional write (record-cas.ts). replaceDoc() takes the
 *   record version its caller read (`expectVersion`) and refuses another one (DocVersionConflict), so
 *   a stale copy never replaces what was stored meanwhile. A write without a version replaces, and the
 *   requests the node logged itself stay, because the writer may not have seen them (settleDoc).
 *   appendRequest() adds one data subject request the same way, which is how an export or an erasure
 *   the node carried out logs itself while a person edits the list.
 *
 *   ONE APP, ONE DOCUMENT. A key holds the app's slug, and two filenames of one owner can give one
 *   slug (`a.b.html`, `a-b.html`). The record's tag `app:<filename>` says whose it is, and the second
 *   app's documents get a key with a digest of its filename. A record stored before the tag is read by
 *   each such app until one of them writes, and that write gives each its own copy.
 *
 *   A SCOPE THAT GOES TAKES ITS DOCUMENTS. removeComplianceDocs() is called when an organism is
 *   deleted, an app is deleted or an owner is erased (their apps' documents).
 * @structure ComplianceScope · SCOPES_OF · scopeAllows() · docKey() · scopeOfKey() · isAppScope() ·
 *   appDocRecords() · moveAppDocs() · readDoc() · readDocVersioned() · settleDoc() · changeDoc() · replaceDoc() · writeDoc() · patchDocItem() · putDocItem() · oneMonthAfter() · requestDueAt() ·
 *   appendRequest() · listDocs() · removeComplianceDocs() · appDocsOfOwner() · removeAppDocsOfOwner()
 * @usage
 *   const doc = await readDoc(storage, nodeId, 'registers', { kind: 'organism', organismId });
 *   await writeDoc(storage, nodeId, 'registers', scope, { items }, 'alice@node');
 * @version-history
 *   2026-12-29 — removeAppDocsOfOwner deletes for good, the documents in the bin too (security review
 *     portion 92, part K).
 *   2026-12-24 — Security review portion 52: only changed entries are stamped (F-67e7586eb4), `auto` is the
 *     node's (F-816947c890), a write takes the version its caller read (F-48c9ec2d49), each app has its
 *     own documents (F-2a071410e1), also when three share a slug, two write at once, or one of them moves
 *     to another owner or is erased (appDocRecords, moveAppDocs), a full request list drops only closed automatic exports and one
 *     day's exports are one entry (F-12a3bae5e1), one due date for a request (C1), and a change of one
 *     entry may be checked asynchronously (F-4795d1f6b7).
 *   2026-12-23 — listDocs reads every page: it stopped at 5 000 documents without a word. putDocItem adds or
 *     replaces one entry on the document's version (security review portion 44, F-4ac85d127c).
 *   2026-12-17 — `lias` at the node scope too: the balancing tests of the node's own registers.
 *   2026-12-13 — appDocsOfOwner: what removeAppDocsOfOwner removes, for the owner's data export.
 *   v1.5.0 — 2026-12-10 — The documents `tias` and `anonymisations`, at every scope (assessment-schemas.ts).
 *   v1.0.0 — 2026-10-23 — Initial (plan doc-mvlftkh9zmc9, C1.2, C4.3, C5, C6).
 *   v1.1.0 — 2026-10-24 — patchDocItem(): one entry changed in place, the rest untouched (C7.7).
 *   v1.2.0 — 2026-11-01 — The document `intermediation`, at the node and organism scopes (plan
 *     doc-mvwxcas3dom3, D7.2).
 *   v1.4.0 — 2026-11-19 — The document `aml`, at the node and organism scopes (services/aml/).
 *   v1.3.0 — 2026-11-13 — The documents `lias` and `trial` at the app scope and `contact` at the
 *     organism scope (lia-schemas.ts); a kind that is one object is parsed and stamped as one.
 *   v1.2.1 — 2026-11-05 — Moved unchanged from src/services/compliance-docs.ts to src/services/compliance-record/docs.ts (codebase analysis 2026-11-03, item D-h).
 */
import { createHash } from 'node:crypto';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { deletedMemoryPages, listAllMemoryPages } from '../../storage/memory-pages.js';
import { appSlug } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { DocVersionConflict, keepAuto, stampChanged, stampOne, type Entry } from './doc-stamps.js';
import { systemGhiiFor } from './register.js';
import {
  emptyDoc, isSingleDocKind, COMPLIANCE_DOC_KINDS, type ComplianceDocKind, type ComplianceDocs, type ComplianceRequest,
} from './docs-schemas.js';

export type ComplianceScope =
  | { kind: 'node' }
  | { kind: 'organism'; organismId: string }
  | { kind: 'app'; ownerName: string; app: string };

/** Which scopes keep which document. */
export const SCOPES_OF: Record<ComplianceDocKind, ReadonlyArray<ComplianceScope['kind']>> = {
  registers: ['node', 'organism', 'app'],
  requests: ['node', 'organism', 'app'],
  breaches: ['node', 'organism', 'app'],
  dpias: ['node', 'organism', 'app'],
  // A scope's own transfers and anonymised registers are assessed where they are kept
  // (assessment-schemas.ts); a processor's transfer at the node, which sends data to it.
  tias: ['node', 'organism', 'app'],
  anonymisations: ['node', 'organism', 'app'],
  frameworks: ['node', 'organism'],
  processors: ['node'],
  // The node's provider (mode node), or an organism that runs its own marketplace (mode owners).
  intermediation: ['node', 'organism'],
  // The operator's own obliged-entity declaration (mode node), or an organism's (services/aml/).
  aml: ['node', 'organism'],
  // The balancing tests of an app's registers or of the node's own (lia-schemas.ts), an app's trial
  // mark, and an organism's privacy contact.
  lias: ['node', 'app'],
  trial: ['app'],
  contact: ['organism'],
};

export function scopeAllows(kind: ComplianceDocKind, scope: ComplianceScope): boolean {
  return SCOPES_OF[kind].includes(scope.kind);
}

/** An id that goes into a key: no dot, no slash, no space, so it cannot reach another key. */
const SAFE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

/** The record key of a document, or null when an id in the scope cannot be part of a key. */
export function docKey(kind: ComplianceDocKind, scope: ComplianceScope): string | null {
  if (scope.kind === 'node') return `compliance.${kind}`;
  if (scope.kind === 'organism') return SAFE.test(scope.organismId) ? `compliance.${kind}.org.${scope.organismId}` : null;
  const slug = appSlug(scope.app);
  return SAFE.test(scope.ownerName) && SAFE.test(slug) ? `compliance.${kind}.app.${scope.ownerName}.${slug}` : null;
}

/** The scope a stored key belongs to (the inverse of docKey), or null for a key of another shape. */
export function scopeOfKey(key: string): { kind: ComplianceDocKind; scope: ComplianceScope } | null {
  const m = /^compliance\.([a-z]+)(?:\.org\.([^.]+)|\.app\.([^.]+)\.([^.]+))?$/.exec(key);
  if (!m || !(COMPLIANCE_DOC_KINDS as readonly string[]).includes(m[1]!)) return null;
  const kind = m[1] as ComplianceDocKind;
  if (m[2]) return { kind, scope: { kind: 'organism', organismId: m[2] } };
  if (m[3] && m[4]) return { kind, scope: { kind: 'app', ownerName: m[3], app: m[4] } };
  return { kind, scope: { kind: 'node' } };
}

function parseDoc<K extends ComplianceDocKind>(kind: K) {
  return (v: unknown): ComplianceDocs[K] => {
    if (kind === 'frameworks') {
      return (v && typeof v === 'object' && (v as { answers?: unknown }).answers ? v : emptyDoc(kind)) as ComplianceDocs[K];
    }
    if (isSingleDocKind(kind)) return (v && typeof v === 'object' && !Array.isArray(v) ? v : emptyDoc(kind)) as ComplianceDocs[K];
    return (v && typeof v === 'object' && Array.isArray((v as { items?: unknown }).items) ? v : emptyDoc(kind)) as ComplianceDocs[K];
  };
}

type AppScope = Extract<ComplianceScope, { kind: 'app' }>;

/** Is this stored scope the app `owner/filename`? A record with no filename of its own names its slug. */
export function isAppScope(scope: ComplianceScope, owner: string, filename: string): boolean {
  return scope.kind === 'app' && scope.ownerName === owner && (scope.app === filename || scope.app === appSlug(filename));
}

const APP_TAG = 'app:';
/** The filename of the app a record belongs to, or null for a record stored before it was kept. */
const appOfRecord = (rec: Pick<MemoryRecord, 'tags'>): string | null => rec.tags?.find(t => t.startsWith(APP_TAG))?.slice(APP_TAG.length) ?? null;
const tagsOf = (kind: ComplianceDocKind, scope: ComplianceScope): string[] =>
  ['compliance', kind, ...(scope.kind === 'app' ? [`${APP_TAG}${scope.app}`] : [])];

/** The key of an app whose slug key belongs to another app of the same owner (see the file header). */
function digestKey(kind: ComplianceDocKind, scope: AppScope): string {
  return `compliance.${kind}.app.${scope.ownerName}.${appSlug(scope.app)}-${createHash('sha256').update(scope.app).digest('hex').slice(0, 12)}`;
}

/** The owner's other apps whose filenames give this app's slug. */
async function sameSlugApps(storage: Storage, nodeId: string, scope: AppScope): Promise<AppScope[]> {
  const { apps } = await storage.listApps({ ownerGaii: `${scope.ownerName}@${nodeId}`, limit: 1000, adminView: true });
  const names = new Set(apps.map(a => a.filename).filter(f => f !== scope.app && appSlug(f) === appSlug(scope.app)));
  return [...names].sort().map(app => ({ ...scope, app }));
}

/** Where a scope's document is stored, and the record there. Null when the scope makes no key. */
async function locate(
  storage: Storage, nodeId: string, kind: ComplianceDocKind, scope: ComplianceScope,
): Promise<{ key: string; rec: MemoryRecord | null } | null> {
  const key = docKey(kind, scope);
  if (!key) return null;
  const system = systemGhiiFor(nodeId);
  const rec = await storage.getMemory(system, key) ?? null;
  const keeper = scope.kind === 'app' && rec ? appOfRecord(rec) : null;
  if (scope.kind !== 'app' || !keeper || keeper === scope.app) return { key, rec };
  const own = digestKey(kind, scope);
  const mine = await storage.getMemory(system, own) ?? null;
  // The slug key stays the other app's while that app exists; after that it is this app's again.
  return mine || await storage.getAppByOwnerName(scope.ownerName, keeper) ? { key: own, rec: mine } : { key, rec };
}

/**
 * The key a write goes to. A record with no filename that several apps read is given to each of them
 * first: the first by name keeps the record, every other one gets a copy under its own key. Every
 * writer divides it the same way, so two writes at one moment end at two keys; the place is read
 * again afterwards, because the other write may have named the record meanwhile.
 */
async function writeKey(storage: Storage, nodeId: string, kind: ComplianceDocKind, scope: ComplianceScope): Promise<string | null> {
  const at = await locate(storage, nodeId, kind, scope);
  if (!at || scope.kind !== 'app' || !at.rec || appOfRecord(at.rec)) return at?.key ?? null;
  const others = await sameSlugApps(storage, nodeId, scope);
  if (!others.length) return at.key;
  const [keeper, ...rest] = [scope, ...others].sort((a, b) => (a.app < b.app ? -1 : 1));
  for (const app of rest) await storage.createMemoryIfAbsent({ ...at.rec, key: digestKey(kind, app), tags: tagsOf(kind, app) });
  // The keeper's own write names the record; a write of another app names it for the keeper.
  if (keeper!.app !== scope.app) {
    await updateMemoryRecord(storage, systemGhiiFor(nodeId), at.key,
      rec => (rec && !appOfRecord(rec) ? { tags: tagsOf(kind, keeper!) } : UNCHANGED));
  }
  return (await locate(storage, nodeId, kind, scope))?.key ?? null;
}

/**
 * The stored documents of one app: the records that carry its filename, and one from before the
 * filename was kept. Whoever takes an app's documents somewhere (a move to another owner, the records
 * kept at an erasure) asks this, never the slug, which another app of the owner may have too.
 */
export async function appDocRecords(
  storage: Storage, nodeId: string, app: AppScope,
): Promise<Array<{ kind: ComplianceDocKind; key: string; rec: MemoryRecord }>> {
  const out: Array<{ kind: ComplianceDocKind; key: string; rec: MemoryRecord }> = [];
  for (const kind of COMPLIANCE_DOC_KINDS) {
    if (!scopeAllows(kind, app)) continue;
    const at = await locate(storage, nodeId, kind, app);
    if (at?.rec && (appOfRecord(at.rec) ?? app.app) === app.app) out.push({ kind, key: at.key, rec: at.rec });
  }
  return out;
}

/**
 * Move an app's documents to its new owner, each changed by `mark`. Beside another app of the new
 * owner with the same slug they get a key of their own, and what another app of the former owner reads
 * too stays there. Answers how many documents moved.
 */
export async function moveAppDocs(
  storage: Storage, nodeId: string, app: AppScope, toOwnerName: string, mark: (value: unknown) => unknown,
): Promise<number> {
  const system = systemGhiiFor(nodeId);
  const to: AppScope = { ...app, ownerName: toOwnerName };
  const others = await sameSlugApps(storage, nodeId, app);
  let n = 0;
  for (const { kind, key, rec } of await appDocRecords(storage, nodeId, app)) {
    const target = await writeKey(storage, nodeId, kind, to);
    if (!target) continue;
    await updateMemoryRecord(storage, system, target, () => ({ value: mark(rec.value), visibility: rec.visibility, tags: tagsOf(kind, to), ttlHours: rec.ttlHours ?? null }));
    n++;
    if (others.length && !appOfRecord(rec)) continue;
    await storage.deleteMemory(system, key);
    await storage.pruneMemoryHistory(system, key, 0);
    if (key === docKey(kind, app)) await takeSlugKey(storage, nodeId, kind, others);
  }
  return n;
}

/** The document, or the empty one when nothing is stored. */
export async function readDoc<K extends ComplianceDocKind>(
  storage: Storage, nodeId: string, kind: K, scope: ComplianceScope,
): Promise<ComplianceDocs[K]> {
  return (await readDocVersioned(storage, nodeId, kind, scope)).doc;
}

/** The document with the version of its record, 0 when nothing is stored: what a write may name. */
export async function readDocVersioned<K extends ComplianceDocKind>(
  storage: Storage, nodeId: string, kind: K, scope: ComplianceScope,
): Promise<{ doc: ComplianceDocs[K]; version: number }> {
  const at = await locate(storage, nodeId, kind, scope);
  return { doc: parseDoc(kind)(at?.rec?.value), version: at?.rec?.version ?? 0 };
}

const itemsOf = (doc: unknown): Entry[] => (doc as { items: Entry[] }).items;

/**
 * What a whole write stores before the stamps: `auto` as the node decides it, and, when the caller
 * named no version, the requests the node logged itself that the sent document lacks. `kept` names those.
 */
export function settleDoc<K extends ComplianceDocKind>(
  kind: K, stored: ComplianceDocs[K], asked: ComplianceDocs[K], opts: { keepOwn: boolean },
): { doc: ComplianceDocs[K]; kept: string[] } {
  if (kind !== 'requests') return { doc: asked, kept: [] };
  const byId = new Map(itemsOf(stored).map(i => [i.id, i]));
  const items = itemsOf(asked).map(i => keepAuto(byId.get(i.id), i));
  const sent = new Set(items.map(i => i.id));
  const kept = opts.keepOwn ? itemsOf(stored).filter(i => i.auto === true && !sent.has(i.id)) : [];
  return { doc: { items: [...items, ...kept] } as unknown as ComplianceDocs[K], kept: kept.map(i => String(i.id)) };
}

/** The document with each entry (or the one object) stamped where it changed (doc-stamps.ts). */
function stamped<K extends ComplianceDocKind>(kind: K, stored: ComplianceDocs[K], doc: ComplianceDocs[K], by: string): ComplianceDocs[K] {
  const now = new Date().toISOString();
  if (isSingleDocKind(kind)) return stampOne(stored as unknown as Entry, doc as unknown as Entry, by, now) as unknown as ComplianceDocs[K];
  return { items: stampChanged(itemsOf(stored), itemsOf(doc), by, now) } as unknown as ComplianceDocs[K];
}

/** The one conditional write of a document: `next` gets the stored document and the version it is read at. */
export async function changeDoc<K extends ComplianceDocKind>(
  storage: Storage, nodeId: string, kind: K, scope: ComplianceScope,
  next: (stored: ComplianceDocs[K], version: number) => ComplianceDocs[K] | typeof UNCHANGED | Promise<ComplianceDocs[K] | typeof UNCHANGED>,
): Promise<{ doc: ComplianceDocs[K]; version: number } | null> {
  const key = await writeKey(storage, nodeId, kind, scope);
  if (!key) return null;
  const rec = await updateMemoryRecord(storage, systemGhiiFor(nodeId), key, async (cur) => {
    const value = await next(parseDoc(kind)(cur?.value), cur?.version ?? 0);
    return value === UNCHANGED ? UNCHANGED : { value, visibility: 'private', tags: tagsOf(kind, scope), ttlHours: null };
  });
  // The key says which document changed: the index of regulated content (regulated-ai.ts) reads registers only.
  if (rec) emitChange('compliance', undefined, [key]);
  return rec ? { doc: rec.value as ComplianceDocs[K], version: rec.version } : null;
}

/**
 * Replace the document with what `build` makes of the stored one. `build` runs again when another
 * writer was first, so what it reads belongs to the version that is replaced. With `expectVersion` a
 * document stored since that version is refused (DocVersionConflict) and nothing is written.
 */
export async function replaceDoc<K extends ComplianceDocKind>(
  storage: Storage, nodeId: string, kind: K, scope: ComplianceScope,
  build: (stored: ComplianceDocs[K]) => ComplianceDocs[K] | Promise<ComplianceDocs[K]>, by: string, opts: { expectVersion?: number } = {},
): Promise<{ doc: ComplianceDocs[K]; version: number; kept: string[] }> {
  let kept: string[] = [];
  const out = await changeDoc(storage, nodeId, kind, scope, async (stored, version) => {
    if (opts.expectVersion !== undefined && opts.expectVersion !== version) throw new DocVersionConflict(version, stored);
    const settled = settleDoc(kind, stored, await build(stored), { keepOwn: opts.expectVersion === undefined });
    kept = settled.kept;
    return stamped(kind, stored, settled.doc, by);
  });
  if (!out) throw new Error(`no ${kind} document for this scope`);
  return { ...out, kept };
}

/** Replace the document. Answers what was stored. */
export async function writeDoc<K extends ComplianceDocKind>(
  storage: Storage, nodeId: string, kind: K, scope: ComplianceScope, doc: ComplianceDocs[K], by: string,
): Promise<ComplianceDocs[K]> {
  return (await replaceDoc(storage, nodeId, kind, scope, () => doc, by)).doc;
}

/**
 * Change one entry of a document in place (C7.7): `change` gets the stored entry and answers the new
 * one, `validate` checks the whole document before it is written, and only the changed entry is
 * stamped. Atomic like writeDoc. Answers the stored entry, or null when no entry has that id.
 */
export async function patchDocItem<K extends Exclude<ComplianceDocKind, 'frameworks'>>(
  storage: Storage, nodeId: string, kind: K, scope: ComplianceScope, itemId: string,
  change: (item: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>,
  validate: (doc: { items: Array<Record<string, unknown>> }) => ComplianceDocs[K] | Promise<ComplianceDocs[K]>, by: string,
): Promise<Record<string, unknown> | null> {
  let found: Record<string, unknown> | null = null;
  await changeDoc(storage, nodeId, kind, scope, async (cur) => {
    const items = itemsOf(cur);
    const at = items.findIndex(it => it.id === itemId);
    if (at < 0) { found = null; return UNCHANGED; }
    const changed = { ...await change(items[at]!), id: itemId };
    const next = stampOne(items[at]!, kind === 'requests' ? keepAuto(items[at]!, changed) : changed, by, new Date().toISOString());
    found = next;
    return validate({ items: items.map((it, i) => (i === at ? next : it)) });
  });
  return found;
}

/**
 * Add one entry to a document, or put it in the place of the stored entry with its id. `build` gets the
 * stored entry (null when there is none) and answers the new one, or throws to refuse; every other entry
 * stays as it is stored at that moment. Atomic like patchDocItem. Answers how many entries there are.
 */
export async function putDocItem<K extends Exclude<ComplianceDocKind, 'frameworks'>>(
  storage: Storage, nodeId: string, kind: K, scope: ComplianceScope, itemId: string,
  build: (stored: Record<string, unknown> | null) => object,
  validate: (doc: { items: Array<Record<string, unknown>> }) => ComplianceDocs[K], by: string,
): Promise<number> {
  const out = await changeDoc(storage, nodeId, kind, scope, (cur) => {
    const items = itemsOf(cur);
    const at = items.findIndex(it => it.id === itemId);
    const stored = at < 0 ? undefined : items[at]!;
    const built = { ...build(stored ?? null), id: itemId } as Entry;
    const next = stampOne(stored, kind === 'requests' ? keepAuto(stored, built) : built, by, new Date().toISOString());
    return validate({ items: at < 0 ? [...items, next] : items.map((it, i) => (i === at ? next : it)) });
  });
  if (!out) throw new Error(`no ${kind} document for this scope`);
  return itemsOf(out.doc).length;
}

/** One month after an ISO time, the GDPR art. 12(3) deadline: the 31st is followed by the last day of a shorter month. */
export function oneMonthAfter(iso: string): string {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 1);
  if (d.getUTCDate() !== day) d.setUTCDate(0);
  return d.toISOString();
}

/** When a request is due: its extension, its stored date, or one month after it came in. Every reader asks this. */
export function requestDueAt(r: Pick<ComplianceRequest, 'extendedTo' | 'dueAt' | 'receivedAt'>): string {
  return r.extendedTo ?? r.dueAt ?? oneMonthAfter(r.receivedAt);
}

/** How many requests the node's own entries fill. Past it only closed automatic exports make room. */
const REQUESTS_KEPT = 2000;

/** Is this entry an export the node carried out and closed itself, which nobody has to answer? */
const isOwnExport = (r: ComplianceRequest): boolean => r.auto === true && r.kind !== 'erasure' && r.status === 'done';

/** The list with room made: the oldest closed automatic exports go first. Any other entry stays, past the limit too. */
function withinRequestLimit(items: ComplianceRequest[]): ComplianceRequest[] {
  const over = items.length - REQUESTS_KEPT;
  if (over <= 0) return items;
  const gone = new Set(items.filter(isOwnExport).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)).slice(0, over).map(r => r.id));
  logger.warn('compliance: the list of data subject requests is full; its oldest closed automatic exports were removed', { removed: gone.size, kept: items.length - gone.size });
  return items.filter(r => !gone.has(r.id));
}

/**
 * Add one data subject request (C4.3). The node calls this when it carries one out itself (an
 * export, an account erasure), so the list says it was done and when; a person edits the rest. The
 * exports of one account on one day are one entry with a `count`.
 */
export async function appendRequest(
  storage: Storage, nodeId: string, scope: ComplianceScope,
  req: Omit<ComplianceRequest, 'id' | 'dueAt'> & { id?: string },
): Promise<void> {
  const now = new Date().toISOString();
  const entry: ComplianceRequest = {
    ...req, id: req.id ?? `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    dueAt: oneMonthAfter(req.receivedAt), updatedAt: now, updatedBy: `system@${nodeId}`,
  };
  const sameDay = (r: ComplianceRequest): boolean => isOwnExport(entry) && isOwnExport(r) && r.kind === entry.kind && r.subject === entry.subject
    && r.notes === entry.notes && r.receivedAt.slice(0, 10) === entry.receivedAt.slice(0, 10);
  await changeDoc(storage, nodeId, 'requests', scope, (cur) => {
    const at = cur.items.findIndex(sameDay);
    if (at < 0) return { items: withinRequestLimit([...cur.items, entry]) };
    const joined = { ...cur.items[at]!, closedAt: entry.closedAt, count: (cur.items[at]!.count ?? 1) + 1, updatedAt: now, updatedBy: `system@${nodeId}` };
    return { items: cur.items.map((r, i) => (i === at ? joined : r)) };
  });
}

/** Every stored document of a kind across all scopes, for the operator's node-wide report. */
export async function listDocs<K extends ComplianceDocKind>(
  storage: Storage, nodeId: string, kind: K,
): Promise<Array<{ scope: ComplianceScope; doc: ComplianceDocs[K]; version: number }>> {
  const { items } = await listAllMemoryPages(storage, {
    ownerPrefix: systemGhiiFor(nodeId), prefix: `compliance.${kind}`, excludeVersionRows: true,
  });
  const out: Array<{ scope: ComplianceScope; doc: ComplianceDocs[K]; version: number }> = [];
  for (const r of items) {
    if (r.ownerGaii !== systemGhiiFor(nodeId)) continue;
    const at = scopeOfKey(r.key);
    if (!at || at.kind !== kind) continue;
    // The filename the record keeps, or for an older record the slug its key holds.
    const app = at.scope.kind === 'app' ? appOfRecord(r) : null;
    out.push({ scope: app && at.scope.kind === 'app' ? { ...at.scope, app } : at.scope, doc: parseDoc(kind)(r.value), version: r.version });
  }
  return out;
}

/** Remove every document of a scope that went (an organism or an app deleted). */
export async function removeComplianceDocs(storage: Storage, nodeId: string, scope: ComplianceScope): Promise<number> {
  const system = systemGhiiFor(nodeId);
  // Another app of the owner may read the same slug key: what is or may be that app's stays.
  const others = scope.kind === 'app' ? await sameSlugApps(storage, nodeId, scope) : [];
  let n = 0;
  for (const kind of COMPLIANCE_DOC_KINDS) {
    if (!scopeAllows(kind, scope)) continue;
    const at = await locate(storage, nodeId, kind, scope);
    if (!at?.rec) continue;
    if (others.length && !appOfRecord(at.rec)) {
      // A copy made for this app before a write (writeKey) is this app's alone.
      if (scope.kind === 'app') await storage.deleteMemory(system, digestKey(kind, scope));
      continue;
    }
    if (await storage.deleteMemory(system, at.key)) n++;
    if (at.key === docKey(kind, scope)) await takeSlugKey(storage, nodeId, kind, others);
  }
  if (n) emitChange('compliance');
  return n;
}

/** The slug key is free: the first of the other apps with a document of its own keeps it there now. */
async function takeSlugKey(storage: Storage, nodeId: string, kind: ComplianceDocKind, apps: AppScope[]): Promise<void> {
  const system = systemGhiiFor(nodeId);
  for (const app of apps) {
    const own = digestKey(kind, app);
    const rec = await storage.getMemory(system, own);
    if (!rec) continue;
    if (await storage.createMemoryIfAbsent({ ...rec, key: docKey(kind, app)! })) await storage.deleteMemory(system, own);
    return;
  }
}

/**
 * The documents of every app of an owner, the ones removeAppDocsOfOwner removes, read by the same keys:
 * the owner keeps them for their apps, so they are in the owner's data export.
 */
export async function appDocsOfOwner(storage: Storage, nodeId: string, ownerName: string): Promise<Array<{ kind: string; key: string; value: unknown; updated_at: string }>> {
  if (!SAFE.test(ownerName)) return [];
  const out: Array<{ kind: string; key: string; value: unknown; updated_at: string }> = [];
  for (const kind of COMPLIANCE_DOC_KINDS) {
    if (!scopeAllows(kind, { kind: 'app', ownerName, app: 'x' })) continue;
    const { items } = await storage.listAllMemoryMeta({
      ownerPrefix: systemGhiiFor(nodeId), prefix: `compliance.${kind}.app.${ownerName}.`, limit: 1000, excludeVersionRows: true,
    });
    for (const r of items) {
      if (r.ownerGaii !== systemGhiiFor(nodeId)) continue;
      const rec = await storage.getMemory(r.ownerGaii, r.key);
      if (rec) out.push({ kind, key: rec.key, value: rec.value, updated_at: rec.updatedAt });
    }
  }
  return out;
}

/**
 * Remove the documents of every app of an owner who is erased, for good, with their earlier versions. The ones
 * that lie in the bin go too: an app deleted shortly before left its documents there, under the owner's name.
 */
export async function removeAppDocsOfOwner(storage: Storage, nodeId: string, ownerName: string): Promise<number> {
  if (!SAFE.test(ownerName)) return 0;
  const system = systemGhiiFor(nodeId);
  let n = 0;
  for (const kind of COMPLIANCE_DOC_KINDS) {
    if (!scopeAllows(kind, { kind: 'app', ownerName, app: 'x' })) continue;
    const of = { ownerPrefix: system, prefix: `compliance.${kind}.app.${ownerName}.` };
    const rows: Pick<MemoryRecord, 'ownerGaii' | 'key'>[] = [...(await storage.listAllMemoryMeta({ ...of, limit: 1000, excludeVersionRows: true })).items];
    for await (const page of deletedMemoryPages(storage, of, 200)) rows.push(...page);
    const keys = new Set(rows.filter(r => r.ownerGaii === system).map(r => r.key));
    if (keys.size) n += await storage.bulkDeleteMemory([...keys].map(key => ({ ownerGaii: system, key })));
  }
  if (n) emitChange('compliance');
  return n;
}
