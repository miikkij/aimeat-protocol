/**
 * @file src/services/content/risk-intake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The intake and shared-write points of the content risk marks: one call each write path
 *   makes after it stored the content (docs/internal/content-risk-plan.md, "The three points").
 *
 *   OFF THE REQUEST PATH. contentRiskAfterWrite puts the item in an in-process list and returns; one
 *   worker started with setImmediate marks the items one at a time (intake.ts does the same for the
 *   content classes). The write never awaits it, and a failure logs a warning and never reaches the
 *   write. With content_risk.mode off the call returns before reading anything.
 *
 *   ONE LIST PER HOME, AND THEY TAKE TURNS. Each person and each workspace has a list of their own and
 *   the worker takes one item of each in turn, so an account that writes a thousand items waits for
 *   itself and nobody else waits for it. An item waits once: a later write of the same item takes its
 *   place, since only the words that stand now matter. Past MAX_WORDS items of one home (or of all) an
 *   item is kept without its words, which are read from the store when its turn comes, so a long list
 *   costs little memory. Past MAX_PENDING_PER_HOME the item is not queued; its read decides then
 *   (risk-held.ts), and so does the read of an item that still waits (contentRiskWaiting).
 *
 *   WHAT IS READ. The hook passes the text when it has it (a comment, a message, a post, a row). A memory
 *   record is read as its words (risk-text.ts riskTextOf); a stored file whose type is text is read
 *   whole up to risk-excerpts.ts MAX_TEXT_FILE_BYTES; any other file (a PDF, a picture with words) goes through the content
 *   pipeline's technical read with the `risk` stage, which marks the text that read took out of it.
 *
 *   A SHARED WRITE is marked only when the writer is not the home's owner (risk-core.ts decides the
 *   hold; this file decides whether it is a shared write at all): for a workspace item, a writer who is
 *   the workspace's creator or an organism admin is not "someone other than the owner". When such a writer
 *   puts risky words over an item that was held or released, or into a document another member holds, the
 *   entry says who wrote them: a space with no version history keeps no other sign of it, and a read took
 *   them for the holder's own words and held them.
 *
 *   A READ that marked an item with no entry for its words queues it too (contentRiskAfterRead), so the
 *   marks are kept and the item gets a ref a person can accept; the same lists, the same bounds. When
 *   the read held the item for its home's rule, it is queued at the point it arrived at, so the hold is
 *   kept and the people who release it are told.
 * @structure contentRiskAfterWrite · contentRiskAfterRead · contentRiskWaiting · contentRiskTextOf · contentRiskMessageText ·
 *   holdContentRiskForErasure · flushContentRisk · contentRiskSettled · pendingContentRisk
 * @usage contentRiskAfterWrite(deps, { kind: 'comment', org, ws, key }, { point: 'shared-write', writer, text });
 * @version-history
 *   2026-12-24 — An approver's words get no entry in a workspace that switched the marks for shared writes
 *     off (security review portion 41).
 *   2026-12-23 — An approver's words over a released item, or in a document another member holds, get an entry
 *     that names the approver: they were held in a space with no versions (security review portion 41).
 *   2026-12-23 — New words that an approver writes over a held item get an entry of their own: the hold was
 *     turned to released, so the earlier words came back with no hold (security review portion 41).
 *   2026-12-23 — An approver who saves the same words again does not end a hold from before every field was
 *     read (risk-entry.ts; security review portion 41).
 *   v1.2.0 — 2026-12-23 — One list per home, served in turn; an item waits once; a long list keeps items
 *     without their words instead of dropping them; contentRiskWaiting (security review portion 41).
 *   v1.1.0 — 2026-11-21 — contentRiskAfterRead: a read's marks are kept off the request path
 *     (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.0.0 — 2026-11-21 — Initial (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { callerFromAuth } from '../caller-context.js';
import { inspectSource } from './internal/pipeline.js';
import { entryFor, hasPhraseOf, releaseCovers } from '../content-record/risk-entry.js';
import { riskTextOf } from '../content-risk/risk-text.js';
import { emitRiskChange, hashText, markText, isApprover, openMarks, resolveForHome, type MarkInput } from './internal/risk-core.js';
import { wordsOf } from './internal/risk-excerpts.js';
import { detectRiskRules } from '../content-record/risk-rules.js';
import { entryIdOf, getRiskMarks, homeOf, putRiskMarks, subjectIdOf, type RiskHome, type RiskSubject } from '../content-record/risk-store.js';
import type { ResolvedRisk, RiskMarks, RiskPoint } from '../content-risk/risk-types.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** How many waiting items keep their words in memory, of one home and in all. */
const MAX_WORDS_PER_HOME = 50;
const MAX_WORDS = 1000;
/** How many items wait, of one home and in all. */
const MAX_PENDING_PER_HOME = 5000;
const MAX_PENDING = 50_000;

type QueuedPoint = Exclude<RiskPoint, 'request'>;
interface Pending {
  deps: Deps; subject: RiskSubject; point: QueuedPoint; writer?: string; text?: string; expiresAt?: string;
  /** A read's: the hash of the words it read, and the rules in force for that reader. */
  hash?: string; resolved?: ResolvedRisk;
  /** Its words did not fit in memory: they are read from the store when its turn comes. */
  late?: true;
}
// process-local: the queue of the process that took the write; its items are marked there, and a read decides on an item this process never reached (risk-held.ts).
const queues = new Map<string, Pending[]>();
// process-local: the items of this process's own queue by their id, the one in progress included.
const waiting = new Map<string, Pending>();
// process-local: how many items of this process's queue keep their words, by home; '' counts them all.
const withWords = new Map<string, number>();
// process-local: the worker of this process's own queue.
let worker: Promise<void> | null = null;
// process-local: how many items this process left unmarked, for its log line only.
let dropped = 0;
/** The accounts whose erasure runs now: their items are not queued, and the one in progress is waited for. */
const erasing = new ErasureHolds();

/** The identity an item is kept under: its person's, or the holder's of a workspace document. */
const ownerOf = (s: RiskSubject): string | undefined => ('owner' in s ? s.owner : undefined);
/** Whether an item belongs to an account: the person (or their agent) holds it, or wrote it. */
const itemOf = (p: Pending, account: ErasedAccount): boolean => ErasureHolds.isOf(ownerOf(p.subject), account) || ErasureHolds.isOf(p.writer, account);
const coveredItem = (p: Pending): boolean => erasing.covers(ownerOf(p.subject)) || erasing.covers(p.writer);

const homeId = (s: RiskSubject): string => { const h = homeOf(s); return h.kind === 'person' ? h.owner : `${h.org}/${h.ws}`; };
/** One waiting item's name: its home and the id its marks are kept under. */
const waitId = (s: RiskSubject): string => `${homeId(s)}\u0000${entryIdOf(s)}`;

/** A board post's end, for an item that was queued without it: its marks go when it does. */
async function expiryOf(deps: Deps, subject: RiskSubject): Promise<string | undefined> {
  if (subject.kind !== 'board') return undefined;
  return (await deps.storage.getPost(subject.boardId, subject.id))?.ttlExpiresAt ?? undefined;
}

/**
 * New words that an approver wrote over an item that was decided (`entry`), or into one that nobody decided.
 * The entry is about them from now on. A hold ends when they have no phrase the item was held for, and
 * stays when they have one. It is no release: the earlier words are held again when somebody writes them back.
 */
async function writtenByApprover(deps: Deps, subject: RiskSubject, writer: string, entry: RiskMarks | null, now: { text: string; hash: string }): Promise<void> {
  const { kinds, on_shared_write: rule } = await resolveForHome(deps, homeOf(subject));
  if (!entry && rule === 'off') return;
  const { marks, truncatedAt, more } = detectRiskRules(now.text, kinds);
  if (!entry && !marks.length && !more) return;
  const { accepted, hold, writtenBy, expiresAt } = entry ?? {};
  const stays = !!entry && hold?.status === 'held' && hasPhraseOf(entry, openMarks(marks, accepted));
  await putRiskMarks(deps, subject, marks.length || truncatedAt || more || accepted ? {
    v: 1, contentHash: now.hash, detect: 'rules', point: 'shared-write', at: new Date().toISOString(), marks, kinds, scan: 2,
    ...(truncatedAt ? { truncatedAt } : {}), ...(more ? { more } : {}), ...(accepted ? { accepted } : {}), ...(expiresAt ? { expiresAt } : {}),
    ...(stays ? { hold, ...(writtenBy ? { writtenBy } : {}) } : { writtenBy: writer }),
  } : null);
  await emitRiskChange(deps, homeOf(subject));
}

async function markOne(item: Pending): Promise<void> {
  const { deps, subject, point, writer } = item;
  // A write by the home's owner (or, in a workspace, its creator or an organism admin) is not shared, and
  // an item of theirs is not marked. The same words of a held item written again stay held until
  // somebody releases them.
  if (point === 'shared-write' && writer && await isApprover(deps, homeOf(subject), writer)) {
    const entry = await getRiskMarks(deps, subject);
    const inAnothers = subject.kind === 'memory' && homeOf(subject).kind === 'workspace' && ownerGhiiOf(subject.owner) !== ownerGhiiOf(writer);
    if (entry?.binned || (!entry?.hold && !inAnothers)) return;
    const now = item.text !== undefined && subject.kind !== 'file' ? { text: item.text, hash: hashText(item.text) } : await wordsOf(deps, subject);
    if (!now) return;
    const about = entry && await entryFor(deps, subject, entry, now, entry.kinds);
    if (entry && !about) return;
    const decided = about?.contentHash === now.hash && (about.hold?.status !== 'released' || releaseCovers(about, now.hash));
    if (!decided) await writtenByApprover(deps, subject, writer, entry, now);
    return;
  }
  let text = item.text;
  let hash = item.hash;
  let measure: MarkInput['measure'];
  if (text === undefined) {
    const words = await wordsOf(deps, subject);
    text = words?.text;
    hash = subject.kind === 'file' ? words?.hash : undefined;
    measure = words?.measure;
  }
  if (text !== undefined) {
    if (item.late && !text.trim()) return;
    const expiresAt = item.expiresAt ?? await expiryOf(deps, subject);
    await markText(deps, {
      subject, text, point, ...(writer ? { writer } : {}), ...(expiresAt ? { expiresAt } : {}),
      ...(hash ? { hash } : {}), ...(item.resolved ? { resolved: item.resolved } : {}), ...(measure ? { measure } : {}),
    });
    return;
  }
  if (subject.kind !== 'file' || !(await deps.storage.getStorageFileMeta(subject.owner, subject.key))) return;
  // A PDF or another file whose words need reading: the pipeline's technical read, then the risk stage.
  if (deps.config.contentClassMode === 'off') return;
  const name = localAccountName(ownerGhiiOf(subject.owner));
  const caller = callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, deps.config.nodeId, deps.storage);
  await inspectSource(deps, caller, { kind: 'file', owner: subject.owner, key: subject.key }, { stages: ['technical', 'risk'], riskPoint: point });
}

/** Count an item's words in (+1) or out (-1) of what this process keeps in memory. */
function countWords(id: string, by: 1 | -1): void {
  for (const k of [id, '']) {
    const n = (withWords.get(k) ?? 0) + by;
    if (n > 0) withWords.set(k, n); else withWords.delete(k);
  }
}

/** Take an item out of its home's list. */
function unqueue(id: string, list: Pending[], at: number): Pending {
  const [item] = list.splice(at, 1);
  if (item!.text !== undefined) countWords(id, -1);
  if (!list.length) queues.delete(id);
  return item!;
}

/** The next item: one of the home whose turn it is, which then goes last. */
function nextItem(): Pending | null {
  const first = queues.entries().next();
  if (first.done) return null;
  const [id, list] = first.value;
  const item = unqueue(id, list, 0);
  if (list.length) { queues.delete(id); queues.set(id, list); }
  return item;
}

async function drain(): Promise<void> {
  for (let item = nextItem(); item; item = nextItem()) {
    const key = waitId(item.subject);
    // Queued before an erasure began and reached after it: the erased person's item is not marked.
    if (coveredItem(item)) { if (waiting.get(key) === item) waiting.delete(key); continue; }
    try {
      await erasing.track(markOne(item));
    } catch (e) {
      logger.warn('contentrisk: marking an item failed; the write stands', { kind: item.subject.kind, point: item.point, error: String((e as Error)?.message ?? e) });
    } finally {
      // A later write of the same item may wait by now: that one stays.
      if (waiting.get(key) === item) waiting.delete(key);
    }
  }
}

/** Put an item in its home's list, in the place of an earlier write of it. Answers false when the list is full. */
function enqueue(item: Pending): boolean {
  const id = homeId(item.subject);
  const key = waitId(item.subject);
  const list = queues.get(id) ?? [];
  const before = waiting.get(key);
  const at = before ? list.indexOf(before) : -1;
  if (at < 0 && (waiting.size >= MAX_PENDING || list.length >= MAX_PENDING_PER_HOME)) return false;
  if (at >= 0 && before!.text !== undefined) countWords(id, -1);
  let next = item;
  if (item.text !== undefined) {
    if ((withWords.get(id) ?? 0) >= MAX_WORDS_PER_HOME || (withWords.get('') ?? 0) >= MAX_WORDS) {
      next = { ...item, late: true };
      delete next.text; delete next.hash;
    } else countWords(id, 1);
  }
  if (at >= 0) list[at] = next; else list.push(next);
  queues.set(id, list);
  waiting.set(key, next);
  if (!worker) startWorker();
  return true;
}

function startWorker(): void {
  worker = new Promise<void>((resolve) => setImmediate(resolve))
    .then(drain)
    .finally(() => {
      worker = null;
      if (queues.size) startWorker();
    });
}

/**
 * An item was written at the intake or shared-write point. Returns at once. `writer` is the principal
 * that wrote it (a shared write); `text` its words when the caller has them.
 */
export function contentRiskAfterWrite(
  deps: Deps, subject: RiskSubject, opts: { point: 'intake' | 'shared-write'; writer?: string; text?: string; expiresAt?: string },
): void {
  if (deps.config.contentRiskMode === 'off') return;
  if (opts.text !== undefined && !opts.text.trim()) return;
  if (coveredItem({ deps, subject, point: opts.point, ...(opts.writer ? { writer: opts.writer } : {}) })) return;
  const taken = enqueue({
    deps, subject, point: opts.point, ...(opts.writer ? { writer: opts.writer } : {}), ...(opts.text !== undefined ? { text: opts.text } : {}),
    ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}),
  });
  if (taken) return;
  dropped += 1;
  if (dropped === 1 || dropped % 200 === 0) logger.info('contentrisk: too many items wait; this one is checked when an AI reads it', { kind: subject.kind, dropped });
}

/** The point an item arrived at, and who wrote it. */
export interface ArrivedAt { point: 'intake' | 'shared-write'; writer?: string }

/**
 * A read marked an item that has no entry for these words: keep the marks, so the item has a ref a
 * person can accept (risk-read.ts). Returns at once; a read does not notify anybody (risk-core.ts).
 * With `arrived` the read held the item for its home's rule (risk-held.ts): it is marked at that point,
 * so the hold is kept and the people who release it are told.
 */
export function contentRiskAfterRead(
  deps: Deps, subject: RiskSubject, opts: { text: string; hash: string; resolved: ResolvedRisk; arrived?: ArrivedAt },
): void {
  if (deps.config.contentRiskMode === 'off' || subject.kind === 'external' || !opts.text.trim()) return;
  if (coveredItem({ deps, subject, point: 'read' })) return;
  // A write that waits is marked at its own point, with its own writer.
  if (waiting.has(waitId(subject))) return;
  enqueue(opts.arrived
    ? { deps, subject, point: opts.arrived.point, ...(opts.arrived.writer ? { writer: opts.arrived.writer } : {}), text: opts.text, hash: opts.hash }
    : { deps, subject, point: 'read', text: opts.text, hash: opts.hash, resolved: opts.resolved });
}

/** Where a written item came from while its marking still waits or runs in this process, or null. */
export function contentRiskWaiting(subject: RiskSubject): ArrivedAt | null {
  if (subject.kind === 'external') return null;
  const item = waiting.get(waitId(subject));
  return item && item.point !== 'read' ? { point: item.point, ...(item.writer ? { writer: item.writer } : {}) } : null;
}

/**
 * The words of a value as the marks read them (risk-text.ts): a string as it is, a document's title and
 * markdown, any other value as its string values. The read helper reads the same words, so the hash matches.
 */
export function contentRiskTextOf(value: unknown): string {
  return riskTextOf(value);
}

/** The words of a message (a direct message, a post, a message to an agent): its subject, then its body. */
export function contentRiskMessageText(subject: string | null | undefined, words: string | null | undefined): string {
  return [subject ?? '', words ?? ''].filter((s) => s.trim()).join('\n\n');
}

/** Resolves when every queued item has been marked. For tests and an orderly shutdown. */
export async function flushContentRisk(): Promise<void> {
  while (worker) await worker;
}

/** How long a decision waits for the check of the item it is about. */
const DECISION_WAIT_MS = 10_000;

/**
 * Mark one waiting item next and answer when it is done, or after DECISION_WAIT_MS. `id` is the id its
 * marks are kept under (risk-store.ts entryIdOf). For a person's decision on an item a read just
 * marked: it waits for that item alone, and for nothing when the item does not wait.
 */
export async function contentRiskSettled(home: RiskHome, id: string): Promise<void> {
  const list = home.kind === 'person' ? home.owner : `${home.org}/${home.ws}`;
  // A ref from before names a document by its key alone (risk-holder.ts): the record of anyone at that key.
  const item = waiting.get(`${list}\u0000${id}`)
    ?? (home.kind === 'workspace' ? [...waiting.values()].find((p) => homeId(p.subject) === list && subjectIdOf(p.subject) === id) : undefined);
  if (!item) return;
  const key = waitId(item.subject);
  const mine = queues.get(list);
  const at = mine?.indexOf(item) ?? -1;
  if (mine && at >= 0) {
    mine.splice(at, 1);
    mine.unshift(item);
    const others = [...queues].filter(([k]) => k !== list);
    queues.clear();
    queues.set(list, mine);
    for (const [k, v] of others) queues.set(k, v);
  }
  const end = Date.now() + DECISION_WAIT_MS;
  while (waiting.has(key) && Date.now() < end) await new Promise((r) => { setTimeout(r, 20); });
}

/**
 * An account erasure, before its cascade: no item of the account is queued from now on, its waiting
 * items are dropped, and the marking in progress answers first, so the cascade sees what it wrote.
 * The returned function ends the hold, after the cascade (intake.ts holdContentIntakeForErasure does
 * the same for the content classes).
 */
export async function holdContentRiskForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  for (const [id, list] of [...queues]) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!itemOf(list[i]!, account)) continue;
      const item = unqueue(id, list, i);
      const key = waitId(item.subject);
      if (waiting.get(key) === item) waiting.delete(key);
    }
  }
  await erasing.currentWritesSettled();
  return release;
}

/** How many items wait, the one in progress included. */
export function pendingContentRisk(): number {
  let n = worker ? 1 : 0;
  for (const list of queues.values()) n += list.length;
  return n;
}
