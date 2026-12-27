/**
 * @file src/services/content-record/risk-store.ts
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
 *     Several members can hold a record at one key, so a document's entry is per holder (risk-holder.ts).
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
 * @structure RiskSubject · RiskHome · homeOf · entryIdOf · subjectIdOf · keysOf · riskEntryOf · getRiskMarks · riskEntriesAtKey ·
 *   MarksAsked · getRiskMarksMany · putRiskMarks · fitRiskItems · settleRiskMarks · isPartial · isDecidable · listKept ·
 *   personRiskKey · workspaceRiskKey · RECORD_LIMIT_BYTES
 * @usage await putRiskMarks(deps, subject, marks, { mimeType: 'text/plain', size: 120 });
 * @version-history
 *   v1.3.1 — 2026-12-25 — A board post's entry stays as long as the post, also when the notice got more
 *     time after the entry was stored (renewBoardEnds; security review portion 59).
 *   v1.3.0 — 2026-12-23 — An entry of a workspace's document per holder and key, and not per key: one
 *     member's record ended, took over or hid what was decided on another's (risk-holder.ts; security
 *     review portion 41).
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
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { UNCHANGED } from '../record-cas.js';
import { updateOwnRecord } from './classes.js';
import { isBinnedOnly, marksOnlyFacts, shardKeyOf, sourceIdOf } from './facts-store.js';
import { workspaceItemOfKey, systemOwnerOf } from '../place/shared-profile-key.js';
import { bindOld, entryOfWords, idsAtKey, memoryPartsOf, readRisk, updateRiskRecord } from './risk-holder.js';
import { personRiskKey, workspaceRiskKey } from '../content-risk/risk-keys.js';
import type { ContentFacts, ContentKind } from './types.js';
import type { RiskMarks } from '../content-risk/risk-types.js';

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

/**
 * The id an item's marks are kept under in its record. A workspace document's has the copy's own key and
 * its holder: a draft's words are not the published copy's, and one member's record at a key is not
 * another's, so each keeps its own entry (risk-holder.ts).
 */
export const entryIdOf = (subject: RiskSubject): string => (subject.kind === 'memory' ? sourceIdOf(subject) : subjectIdOf(subject));

/** The id a list and a notice name an item by: a workspace document's has no holder. */
export function subjectIdOf(subject: RiskSubject): string {
  switch (subject.kind) {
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

function recordOf(deps: Deps, subject: RiskSubject): { owner: string; key: string } {
  const home = homeOf(subject);
  return home.kind === 'workspace'
    ? { owner: systemOwnerOf(deps.config.nodeId), key: workspaceRiskKey(home.org, home.ws) }
    : { owner: home.owner, key: personRiskKey };
}

const isMarks = (v: unknown): v is RiskMarks => !!v && typeof v === 'object' && (v as RiskMarks).v === 1 && Array.isArray((v as RiskMarks).marks);

/** The workspace key an id of a workspace's record names, as bindOld takes it; none for a comment or a row. */
export const keysOf = (id: string): string[] => [memoryPartsOf(id)?.key ?? []].flat();

/** The entry kept in one home under one id, or null; with the item's `source` for a person's own record or file. */
export async function riskEntryOf(deps: Deps, home: RiskHome, id: string): Promise<{ marks: RiskMarks; source?: ContentFacts['source'] } | null> {
  const facts = home.kind === 'person' && /^(?:file|memory):/u.test(id);
  const [owner, key] = home.kind === 'workspace' ? [systemOwnerOf(deps.config.nodeId), workspaceRiskKey(home.org, home.ws)]
    : [home.owner, facts ? shardKeyOf(id) : personRiskKey];
  const { items } = readRisk((await deps.storage.getMemory(owner, key))?.value);
  if (home.kind === 'workspace') await bindOld(deps.storage, items, keysOf(id));
  const item: unknown = items[id];
  const f = facts ? item as ContentFacts | undefined : null;
  const marks = f === null ? item : f?.risk;
  return isMarks(marks) ? { marks, ...(f ? { source: f.source } : {}) } : null;
}

/** One item's stored marks, or null. */
export async function getRiskMarks(deps: Deps, subject: RiskSubject): Promise<RiskMarks | null> {
  return (await riskEntryOf(deps, homeOf(subject), entryIdOf(subject)))?.marks ?? null;
}

/** The entries of a workspace's documents that stand at one key, whoever holds each record. */
export async function riskEntriesAtKey(deps: Deps, org: string, ws: string, key: string): Promise<Array<{ id: string; marks: RiskMarks }>> {
  const { items } = readRisk((await deps.storage.getMemory(systemOwnerOf(deps.config.nodeId), workspaceRiskKey(org, ws)))?.value);
  await bindOld(deps.storage, items, [key]);
  return idsAtKey(items, key).filter((id) => isMarks(items[id])).map((id) => ({ id, marks: items[id]! }));
}

/** One item to read the marks of. `words`: the hash of a version copy, whose entry is its published copy's (risk-held.ts). */
export interface MarksAsked { subject: RiskSubject; words?: string }

/**
 * Many items' stored marks, one read per record they live in. The entry for a version copy is the one
 * about its words, whoever holds that record (risk-holder.ts entryOfWords), and `subject` then names it.
 */
export async function getRiskMarksMany(deps: Deps, asked: readonly MarksAsked[]): Promise<Array<{ subject: RiskSubject; marks: RiskMarks | null }>> {
  const byRecord = new Map<string, { owner: string; key: string; keys: string[] }>();
  const where = asked.map(({ subject: s }) => {
    const r = inFacts(s) ? { owner: ownerGhiiOf(s.owner), key: shardKeyOf(sourceIdOf(s)) } : recordOf(deps, s);
    const id = `${r.owner}\u0000${r.key}`;
    const rec = byRecord.get(id) ?? { ...r, keys: [] };
    if (s.kind === 'memory' && homeOf(s).kind === 'workspace') rec.keys.push(s.key);
    byRecord.set(id, rec);
    return id;
  });
  const values = new Map<string, Record<string, RiskMarks>>();
  await Promise.all([...byRecord].map(async ([id, r]) => {
    const { items } = readRisk((await deps.storage.getMemory(r.owner, r.key))?.value);
    await bindOld(deps.storage, items, r.keys);
    values.set(id, items);
  }));
  return asked.map(({ subject, words }, i) => {
    const items = values.get(where[i]!)!;
    const version = words !== undefined && subject.kind === 'memory' ? entryOfWords(items, subject.key, words) : null;
    const s: RiskSubject = version && subject.kind === 'memory' ? { ...subject, owner: memoryPartsOf(version)!.holder } : subject;
    const entry: unknown = items[entryIdOf(s)];
    const m = inFacts(s) ? (entry as ContentFacts | undefined)?.risk : entry;
    return { subject: s, marks: isMarks(m) ? m : null };
  });
}

const KIND_OF_MIME = (mime: string): ContentKind =>
  mime === 'application/pdf' ? 'pdf' : mime.startsWith('image/') ? 'image' : mime.startsWith('video/') || mime.startsWith('audio/') ? 'video'
    : mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') ? 'text' : 'other';

/** What held entries may take of a record before they give up room themselves: the rest is other items'. */
const HELD_LIMIT_BYTES = RECORD_LIMIT_BYTES / 2;

const isHeld = (m: RiskMarks): boolean => m.hold?.status === 'held';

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
        if (!items[id]!.marks.some((x) => x.by === 'rules')) continue;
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
 * written for marks alone.
 */
export async function putRiskMarks(
  deps: Deps, subject: RiskSubject, given: RiskMarks | null, measure: { mimeType: string; size: number } = { mimeType: 'text/plain', size: 0 },
): Promise<void> {
  const marks = given ? bare(given) : null;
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
  const id = entryIdOf(subject);
  await updateRiskRecord(deps.storage, owner, key, async (items) => {
    await bindOld(deps.storage, items, keysOf(id));
    if (!marks && !(id in items)) return false;
    if (marks) items[id] = marks; else delete items[id];
    await renewBoardEnds(deps.storage, items);
    fitRiskItems(items);
    return true;
  });
}

/**
 * Give an ended entry the end its board post has now. A notice may get more time after its marks were
 * stored, and its replies with it, so fitRiskItems would remove what was decided on a post that is still
 * there. Asked where ended entries are removed, so an entry stored while the notice got its time counts too.
 */
async function renewBoardEnds(storage: Storage, items: Record<string, RiskMarks>): Promise<void> {
  const now = new Date().toISOString();
  for (const [id, m] of Object.entries(items)) {
    if (!id.startsWith('board:') || !m.expiresAt || m.expiresAt >= now) continue;
    // `board:<board>:<post>` (subjectIdOf): an organism's board has a colon in its id, a post has none.
    const cut = id.lastIndexOf(':');
    const post = await storage.getPost(id.slice('board:'.length, cut), id.slice(cut + 1));
    if (!post) continue;
    const renewed = { ...m };
    if (post.ttlExpiresAt) renewed.expiresAt = post.ttlExpiresAt; else delete renewed.expiresAt;
    items[id] = renewed;
  }
}

/**
 * What becomes of an entry after its record was in the bin (risk-bin.ts). `keep`: the record is stored
 * with the words the entry is about, so the entry is the item's as before the delete and an edit keeps
 * an acceptance again. Otherwise the entry goes. Nothing happens to an entry that is about other words
 * than `contentHash` by now: another write replaced it.
 */
export async function settleRiskMarks(deps: Deps, subject: RiskSubject, contentHash: string, keep: boolean): Promise<void> {
  /** The entry as it becomes, null to remove it, undefined to leave it. */
  const settled = (m: RiskMarks | undefined): RiskMarks | null | undefined => {
    if (!isMarks(m) || m.contentHash !== contentHash) return undefined;
    if (!keep) return null;
    if (!m.binned) return undefined;
    const rest = { ...m };
    delete rest.binned;
    return rest;
  };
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
  const id = entryIdOf(subject);
  await updateRiskRecord(deps.storage, owner, key, async (items) => {
    await bindOld(deps.storage, items, keysOf(id));
    const risk = settled(items[id]);
    if (risk === undefined) return false;
    if (risk) items[id] = risk; else delete items[id];
    return true;
  });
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

/** Every entry of one record that a person decides, with its id. For the decider's list. */
export async function listKept(storage: Storage, owner: string, key: string): Promise<Array<{ id: string; marks: RiskMarks }>> {
  const { items } = readRisk((await storage.getMemory(owner, key))?.value);
  if (key !== personRiskKey) await bindOld(storage, items);
  return Object.entries(items)
    .filter(([, m]) => isDecidable(m))
    .map(([id, marks]) => ({ id, marks }));
}
