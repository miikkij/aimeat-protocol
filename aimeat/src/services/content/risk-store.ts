/**
 * @file src/services/content/risk-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the content risk marks are kept, beside the content and never in it.
 *
 *   WHAT A SUBJECT IS. Anything the three points mark: a person's memory record or stored file, a
 *   workspace document (a memory key `organism.<org>.w.<ws>.<space>.<id>.latest`, its `.draft`, or the
 *   bare `organism.<org>.w.<ws>.<space>.<id>` written before roles: shared-profile-key.ts
 *   workspaceItemOfKey) or its readme, a workspace comment,
 *   a row of a workspace's row space, a direct message in a person's inbox, a board post, and a message
 *   to an agent. Its HOME is the person or the workspace whose rules apply (risk-settings.ts).
 *
 *   THREE RECORDS, MARKED ITEMS ONLY.
 *   - A person's file or memory record: the `risk` field of the item's facts in `contentclass.facts.NN`
 *     (facts-store.ts), with the other stages' facts. When the pipeline has not read the item, a facts
 *     entry with only the measure, the hash and the marks is written; the pipeline reads such an entry
 *     as fresh (it has no technical stage) and keeps the marks of the same hash.
 *   - A person's message, board post or agent message: `contentclass.risk`, one record per person.
 *   - A workspace's document, comment or row: `organism.<org>.w.<ws>.meta.contentrisk`, one record per
 *     workspace, held private by the node's own identity, under the workspace's prefix so it goes
 *     wherever the workspace's keys go; the `meta.` part keeps it out of the workspace read and search.
 *   No entry keeps words of the content: the excerpts are stripped before a write and built again on a
 *   read from the words the reader gets (risk-read.ts). A deleted item's entry is removed by its delete
 *   path (risk-keys.ts); a memory record's goes into the bin with it and comes back with it (risk-bin.ts).
 *   An item with no marks stores nothing, and its earlier marks are removed, unless a person accepted
 *   marks of it: that entry stays with no marks, so the acceptance outlives an edit. Two more entries stay
 *   with no marks: a text that was not checked to its end, and, in a place that holds, a file whose
 *   words were read. A record past
 *   RECORD_LIMIT_BYTES drops its oldest entries that are not held, the accepted ones last. Held entries
 *   keep to half of it, so they never push the others out; a held entry that has to go is held again by
 *   the rules on its next read (fitRiskItems). Every write is on the version that was read (record-cas.ts / classes.ts
 *   updateOwnRecord).
 * @structure RiskSubject · RiskHome · homeOf · subjectIdOf · riskEntryOf · getRiskMarks · getRiskMarksMany · putRiskMarks ·
 *   fitRiskItems · settleRiskMarks · isPartial · isDecidable · listKept · personRiskKey · workspaceRiskKey · RECORD_LIMIT_BYTES
 * @usage await putRiskMarks(deps, subject, marks, { mimeType: 'text/plain', size: 120 });
 * @version-history
 *   v1.3.0 — 2026-12-23 — A write of marks keeps what was decided on another record at the same workspace
 *     key (risk-copies.ts): a clean write at a deleted, held document's key and a restore ended the hold
 *     (security review portion 41).
 *   2026-12-23 — settleRiskMarks; an entry of a record in the bin gives up room before the others
 *     (security review portion 41).
 *   2026-12-23 — A workspace's readme is an item of the workspace, not of the account that holds the record
 *     (security review portion 41).
 *   v1.2.0 — 2026-12-23 — Held entries keep to half of a record, sizes are counted once per write, and an
 *     entry whose check is not complete is one a person decides (security review portion 41).
 *   2026-12-16 — homeOf and subjectIdOf read a workspace document's draft and bare key as the workspace's,
 *     as its `.latest` key: the workspace's and the organism's locked settings apply to all three, never
 *     the reader's or the writer's own (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   v1.1.0 — 2026-11-21 — listHeld became listKept (every entry with marks or an acceptance); fit drops
 *     accepted entries last (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.0.0 — 2026-11-21 — Initial (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { updateOwnRecord } from './classes.js';
import { isBinnedOnly, marksOnlyFacts, shardKeyOf, sourceIdOf } from './facts-store.js';
import { workspaceItemOfKey, systemOwnerOf } from './shared-profile-key.js';
import { personRiskKey, workspaceRiskKey } from './risk-keys.js';
import { besideNew, entriesOf, settledEntry, withCopies, type Whereabouts } from './risk-copies.js';
import type { ContentFacts, ContentKind } from './types.js';
import type { RiskMarks } from './risk-types.js';

type Deps = { storage: Storage; config: AimeatConfig };

export type RiskSubject =
  | { kind: 'memory'; owner: string; key: string }
  | { kind: 'file'; owner: string; key: string }
  | { kind: 'comment'; org: string; ws: string; key: string }
  | { kind: 'row'; org: string; ws: string; space: string; id: string }
  | { kind: 'dm'; owner: string; id: string }
  | { kind: 'board'; owner: string; boardId: string; id: string }
  | { kind: 'agent-message'; owner: string; agent: string; id: string }
  /** Content read live from an outside service (a mail, a drive file) and not stored here: marked on the read only. */
  | { kind: 'external'; owner: string; ref: string };

export type RiskHome = { kind: 'person'; owner: string } | { kind: 'workspace'; org: string; ws: string };

/** A record of this many bytes drops its oldest entries that are not held. */
export const RECORD_LIMIT_BYTES = 900 * 1024;

export { personRiskKey, workspaceRiskKey };

/** The marks as kept: without the excerpts, which the read helper builds again from the words in hand. */
function bare(m: RiskMarks): RiskMarks {
  return { ...m, marks: m.marks.map((x) => ({ ...x, excerpt: '' })) };
}

/** Whose rules apply: a workspace for its documents, comments and rows; otherwise the person. */
export function homeOf(subject: RiskSubject): RiskHome {
  if (subject.kind === 'comment' || subject.kind === 'row') return { kind: 'workspace', org: subject.org, ws: subject.ws };
  if (subject.kind === 'memory') {
    // Every current copy of a workspace document (published, draft, bare) and its readme: the workspace's rules.
    const at = workspaceItemOfKey(subject.key);
    if (at) return { kind: 'workspace', org: at.organismId, ws: at.ws };
  }
  return { kind: 'person', owner: ownerGhiiOf(subject.owner) };
}

/** The id an item's marks are kept under in its record. */
export function subjectIdOf(subject: RiskSubject): string {
  switch (subject.kind) {
    // The copy's own key: a draft's words are not the published copy's, so each keeps its own entry.
    case 'memory': return workspaceItemOfKey(subject.key) ? `memory:${subject.key}` : sourceIdOf(subject);
    case 'file': return sourceIdOf(subject);
    case 'comment': return `comment:${subject.key}`;
    // `space` is the space's namespace (row-service.ts appendRows answers it), so a bulk removal of a
    // space's rows can find their entries (risk-keys.ts pruneRowRiskEntries).
    case 'row': return `row:${subject.space}:${subject.id}`;
    case 'dm': return `dm:${subject.id}`;
    case 'board': return `board:${subject.boardId}:${subject.id}`;
    case 'agent-message': return `agent-message:${subject.agent}:${subject.id}`;
    case 'external': return `external:${subject.ref}`;
  }
}

/** A person's own memory record or file: kept in the facts shards. */
const inFacts = (s: RiskSubject): s is Extract<RiskSubject, { kind: 'memory' | 'file' }> =>
  (s.kind === 'memory' || s.kind === 'file') && homeOf(s).kind === 'person';

interface Items { v: 1; items: Record<string, RiskMarks> }
const parseItems = (v: unknown): Items => {
  const items = v && typeof v === 'object' && (v as Items).items && typeof (v as Items).items === 'object' ? (v as Items).items : {};
  return { v: 1, items: { ...items } };
};

function recordOf(deps: Deps, subject: RiskSubject): { owner: string; key: string } {
  const home = homeOf(subject);
  return home.kind === 'workspace'
    ? { owner: systemOwnerOf(deps.config.nodeId), key: workspaceRiskKey(home.org, home.ws) }
    : { owner: home.owner, key: personRiskKey };
}

const isMarks = (v: unknown): v is RiskMarks => !!v && typeof v === 'object' && (v as RiskMarks).v === 1 && Array.isArray((v as RiskMarks).marks);

/** The entry kept in one home under one id, or null; with the item's `source` for a person's own record or file. */
export async function riskEntryOf(deps: Deps, home: RiskHome, id: string): Promise<{ marks: RiskMarks; source?: ContentFacts['source'] } | null> {
  const facts = home.kind === 'person' && /^(?:file|memory):/u.test(id);
  const [owner, key] = home.kind === 'workspace' ? [systemOwnerOf(deps.config.nodeId), workspaceRiskKey(home.org, home.ws)]
    : [home.owner, facts ? shardKeyOf(id) : personRiskKey];
  const item: unknown = parseItems((await deps.storage.getMemory(owner, key))?.value).items[id];
  const f = facts ? item as ContentFacts | undefined : null;
  const marks = f === null ? item : f?.risk;
  return isMarks(marks) ? { marks, ...(f ? { source: f.source } : {}) } : null;
}

/** One item's stored marks, or null. */
export async function getRiskMarks(deps: Deps, subject: RiskSubject): Promise<RiskMarks | null> {
  return (await riskEntryOf(deps, homeOf(subject), subjectIdOf(subject)))?.marks ?? null;
}

/** Many items' stored marks, one read per record they live in. */
export async function getRiskMarksMany(deps: Deps, subjects: readonly RiskSubject[]): Promise<Array<RiskMarks | null>> {
  const byRecord = new Map<string, { owner: string; key: string }>();
  const where = subjects.map((s) => {
    const r = inFacts(s) ? { owner: ownerGhiiOf(s.owner), key: shardKeyOf(sourceIdOf(s)) } : recordOf(deps, s);
    const id = `${r.owner}\u0000${r.key}`;
    byRecord.set(id, r);
    return id;
  });
  const values = new Map<string, unknown>();
  await Promise.all([...byRecord].map(async ([id, r]) => { values.set(id, (await deps.storage.getMemory(r.owner, r.key))?.value); }));
  return subjects.map((s, i) => {
    const v = values.get(where[i]) as { items?: Record<string, unknown> } | undefined;
    const entry = v?.items?.[inFacts(s) ? sourceIdOf(s) : subjectIdOf(s)];
    const m = inFacts(s) ? (entry as ContentFacts | undefined)?.risk : entry;
    return isMarks(m) ? m : null;
  });
}

const KIND_OF_MIME = (mime: string): ContentKind =>
  mime === 'application/pdf' ? 'pdf' : mime.startsWith('image/') ? 'image' : mime.startsWith('video/') || mime.startsWith('audio/') ? 'video'
    : mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') ? 'text' : 'other';

/** What held entries may take of a record before they give up room themselves: the rest is other items'. */
const HELD_LIMIT_BYTES = RECORD_LIMIT_BYTES / 2;

const isHeld = (m: RiskMarks): boolean => m.hold?.status === 'held' || !!m.copies?.some(isHeld);

/** A held entry with one mark of each kind: enough to know it by, and its release does not name marks. */
function shorter(m: RiskMarks): RiskMarks {
  const kinds = new Set<string>();
  const marks = m.marks.filter((x) => !kinds.has(x.kind) && !!kinds.add(x.kind));
  return marks.length < m.marks.length ? { ...m, marks, more: true } : m;
}

/**
 * Make a record fit. Entries whose content expired go first. Held entries then keep to their half of
 * the record: the writer who has the most of it gives up room first, the marks past one of a kind and
 * after that whole entries, newest first. An entry goes only when the rules marked it, because a read
 * then finds the same marks and holds the item again (risk-held.ts); one that a model marked stays.
 * Last, the entries that are not held go, oldest first, those a person accepted after the others.
 *
 * Held entries once never gave up room, so one writer's held items pushed out every decision and every
 * mark of the other items. Each entry's size is counted once; the record was once written out again
 * for every entry that went.
 */
export function fitRiskItems(items: Record<string, RiskMarks>): void {
  const now = new Date().toISOString();
  for (const [id, m] of Object.entries(items)) if (m.expiresAt && m.expiresAt < now) delete items[id];
  const size = new Map<string, number>();
  let total = 0;
  let held = 0;
  const count = (id: string): void => {
    const m = items[id];
    const n = m ? Buffer.byteLength(`${JSON.stringify(id)}:${JSON.stringify(m)},`, 'utf8') : 0;
    const d = n - (size.get(id) ?? 0);
    total += d;
    if (m ? isHeld(m) : heldIds.has(id)) held += d;
    if (n) size.set(id, n); else size.delete(id);
  };
  const heldIds = new Set(Object.entries(items).filter(([, m]) => isHeld(m)).map(([id]) => id));
  for (const id of Object.keys(items)) count(id);
  if (total + 20 <= RECORD_LIMIT_BYTES) return;

  if (held > HELD_LIMIT_BYTES) {
    const byWriter = new Map<string, { bytes: number; ids: string[] }>();
    for (const id of heldIds) {
      const w = items[id]!.writtenBy ?? '';
      const e = byWriter.get(w) ?? { bytes: 0, ids: [] };
      e.bytes += size.get(id)!; e.ids.push(id);
      byWriter.set(w, e);
    }
    for (const w of byWriter.values()) w.ids.sort((a, b) => (items[a]!.at < items[b]!.at ? 1 : -1));
    const most = (): { bytes: number; ids: string[] } | undefined =>
      [...byWriter.values()].filter((w) => w.ids.length).sort((a, b) => b.bytes - a.bytes)[0];
    for (const id of heldIds) {
      if (held <= HELD_LIMIT_BYTES) break;
      const was = size.get(id)!;
      items[id] = shorter(items[id]!);
      count(id);
      byWriter.get(items[id]!.writtenBy ?? '')!.bytes += size.get(id)! - was;
    }
    for (let w = most(); w && held > HELD_LIMIT_BYTES; w = most()) {
      // This writer's newest, down to a tenth of the half at a time, so that the writer is chosen again.
      const stop = held - Math.max(1, HELD_LIMIT_BYTES / 10);
      while (w.ids.length && held > HELD_LIMIT_BYTES && held > stop) {
        const id = w.ids.shift()!;
        if (entriesOf(items[id]!).some((m) => !m.marks.some((x) => x.by === 'rules'))) continue;
        w.bytes -= size.get(id)!;
        delete items[id];
        count(id);
      }
    }
  }
  // An entry a person decided (accepted) goes after every entry nobody decided, oldest first in each; one
  // whose record is in the bin goes before both.
  const decided = (m: RiskMarks): number => (m.binned ? 0 : m.accepted ? 2 : 1);
  const oldest = Object.entries(items).filter(([, m]) => !isHeld(m))
    .sort((a, b) => decided(a[1]) - decided(b[1]) || (a[1].at < b[1].at ? -1 : 1));
  for (const [id] of oldest) {
    if (total + 20 <= RECORD_LIMIT_BYTES) return;
    delete items[id];
    count(id);
  }
}

/**
 * Keep an item's marks, or remove them (`marks` null). `measure` describes the item for a facts entry
 * written for marks alone, and `hash` names the words that have no marks.
 */
export async function putRiskMarks(
  deps: Deps, subject: RiskSubject, given: RiskMarks | null, measure: { mimeType: string; size: number } = { mimeType: 'text/plain', size: 0 }, hash?: string,
): Promise<void> {
  const marks = given ? bare(given) : null;
  const memoryKey = subject.kind === 'memory' ? subject.key : null;
  if (inFacts(subject)) {
    const ownerGhii = ownerGhiiOf(subject.owner);
    const sourceId = sourceIdOf(subject);
    const writer = { principal: ownerGhii, ownerGhii, scopes: [] as string[], roles: ['owner'] };
    await updateOwnRecord(deps, writer, shardKeyOf(sourceId), (cur) => {
      const shard = { v: 1, items: { ...((cur as { items?: Record<string, ContentFacts> } | undefined)?.items ?? {}) } };
      const f = shard.items[sourceId];
      if (!marks) {
        if (!f?.risk) return UNCHANGED;
        // The entry held the marks of a deleted record and nothing else: nothing is left of it.
        if (isBinnedOnly(f)) { delete shard.items[sourceId]; return shard; }
        const rest = { ...f };
        delete rest.risk;
        shard.items[sourceId] = rest;
        return shard;
      }
      shard.items[sourceId] = f && !isBinnedOnly(f)
        ? { ...f, risk: marks, stages: { ...f.stages, risk: { at: new Date().toISOString(), ok: true } } }
        : marksOnlyFacts(subject, marks, { kind: subject.kind === 'memory' ? 'text' : KIND_OF_MIME(measure.mimeType), mimeType: measure.mimeType, size: measure.size });
      return shard;
    });
    return;
  }
  const { owner, key } = recordOf(deps, subject);
  const id = subjectIdOf(subject);
  // Other records can stand at a workspace key, or come back from the bin: what was decided on their words stays.
  const stays = memoryKey ? await besideNew(deps.storage, memoryKey, await getRiskMarks(deps, subject), marks?.contentHash ?? hash) : (): boolean => false;
  await updateRecord(deps.storage, owner, key, parseItems, (cur) => {
    const was = cur.items[id];
    const next = withCopies(marks, isMarks(was) ? entriesOf(was).filter(stays) : []);
    if (!next) {
      if (!(id in cur.items)) return UNCHANGED;
      delete cur.items[id];
      fitRiskItems(cur.items);
      return cur;
    }
    if (!marks && JSON.stringify(next) === JSON.stringify(was)) return UNCHANGED;
    cur.items[id] = next;
    fitRiskItems(cur.items);
    return cur;
  }, { tag: 'contentrisk', visibility: 'private' });
}

/**
 * What becomes of an entry after its record was in the bin (risk-bin.ts). `where` says of each entry at the
 * key where its record is: one that is stored with its words has the entry as before the delete, and an
 * edit keeps an acceptance again; one that is gone loses it; an entry `where` does not know stays as it is.
 */
export async function settleRiskMarks(deps: Deps, subject: RiskSubject, where: Whereabouts, several = false): Promise<void> {
  /** The entry as it becomes, null to remove it, undefined to leave it. */
  const settled = (m: RiskMarks | undefined): RiskMarks | null | undefined => (isMarks(m) ? settledEntry(m, where, several) : undefined);
  if (inFacts(subject)) {
    const ownerGhii = ownerGhiiOf(subject.owner);
    const sourceId = sourceIdOf(subject);
    await updateOwnRecord(deps, { principal: ownerGhii, ownerGhii, scopes: [], roles: ['owner'] }, shardKeyOf(sourceId), (cur) => {
      const shard = { v: 1, items: { ...((cur as { items?: Record<string, ContentFacts> } | undefined)?.items ?? {}) } };
      const f = shard.items[sourceId];
      const risk = settled(f?.risk);
      if (!f || risk === undefined) return UNCHANGED;
      const rest = { ...f };
      delete rest.risk;
      if (risk) shard.items[sourceId] = { ...f, risk };
      else if (isBinnedOnly(f)) delete shard.items[sourceId];
      else shard.items[sourceId] = rest;
      return shard;
    });
    return;
  }
  const { owner, key } = recordOf(deps, subject);
  if (!(await deps.storage.getMemory(owner, key))) return;
  const id = subjectIdOf(subject);
  await updateRecord(deps.storage, owner, key, parseItems, (cur) => {
    const risk = settled(cur.items[id]);
    if (risk === undefined) return UNCHANGED;
    if (risk) cur.items[id] = risk; else delete cur.items[id];
    return cur;
  }, { tag: 'contentrisk', visibility: 'private' });
}

/** Whether the check of an entry's words is not complete: a part was not read, or a phrase got no mark. */
export function isPartial(m: Pick<RiskMarks, 'truncatedAt' | 'more' | 'scan'>): boolean {
  // An entry with no `scan` is from before anything read this: it keeps the answer it had.
  return !!m.scan && (!!m.truncatedAt || !!m.more);
}

/** Whether an entry is one a person decides: it has marks, an acceptance, or a part that was not checked. */
export function isDecidable(m: RiskMarks | null | undefined): m is RiskMarks {
  return isMarks(m) && (m.marks.length > 0 || !!m.accepted || isPartial(m));
}

/**
 * Every entry of one record that a person decides, with its id; each of the records at one key by itself,
 * under the key's id. For the decider's list.
 */
export async function listKept(storage: Storage, owner: string, key: string): Promise<Array<{ id: string; marks: RiskMarks }>> {
  const rec: MemoryRecord | null = await storage.getMemory(owner, key);
  return Object.entries(parseItems(rec?.value).items)
    .flatMap(([id, m]) => (isMarks(m) ? entriesOf(m) : []).filter(isDecidable).map((marks) => ({ id, marks })));
}
