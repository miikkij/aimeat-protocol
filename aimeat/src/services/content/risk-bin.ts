/**
 * @file src/services/content/risk-bin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk entry of a memory record while the record is in the deleted-memory bin,
 *   and after it.
 *
 *   A HOLD OUTLIVES A DELETE. A release needs a permission of its own (risk-hold.ts), and a delete and a
 *   restore need only the write permission. The entry was removed with the record until 2026-12-23, so
 *   the two together ended a hold, and lost a person's acceptance. Now the entry stays with `binned`
 *   (risk-keys.ts binnedRisk; facts-store.ts removeFactsOf for a person's own record), and it is settled
 *   when something decides what became of the record:
 *   - the record is stored with the words the entry is about: the entry is the item's again;
 *   - another record is stored at the key: the entry goes, so the new words take neither the hold, the
 *     release nor the acceptance of the old ones. At a workspace key it stays beside the new one's while
 *     the first record is in the bin, for that record's words only (risk-copies.ts);
 *   - the record is neither stored nor in the bin: the entry goes.
 *
 *   WHEN. At a restore (intake.ts), at a delete whose key was written again at once, before an inspection of
 *   a person's own record (pipeline.ts), after a purge of the bin (memory-bin-sweep.ts), and once a day for
 *   what those missed (leftovers.ts).
 * @structure settleRiskOf · riskBackFromBin · BinnedRow · binnedRowsBefore · settleRiskOfPurged · settlePersonRisk · settleWorkspaceRisks
 * @usage const rows = await binnedRowsBefore(storage, cutoff); // before the purge
 *   await settleRiskOfPurged({ storage, config }, rows);       // after it
 * @version-history
 *   v1.1.0 — 2026-12-23 — Every record at a workspace key is settled by its own words: a clean write at a
 *     deleted, held document's key and a restore ended the hold. An entry of the version before keeps its
 *     acceptance over a delete and a restore (security review portion 41).
 *   v1.0.1 — 2026-12-23 — The record is read once more before an entry is removed: a restore between the
 *     two reads ended the hold (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { allFacts, removeFactsOf, sourceIdOf } from './facts-store.js';
import { valuesAtKey } from './risk-copies.js';
import { emitRiskChange } from './risk-core.js';
import { hashText, itemValueOf, madeFrom } from './risk-entry.js';
import { subjectFromEntry, wordsOf } from './risk-excerpts.js';
import { isInMemoryBin, workspaceRiskKey } from './risk-keys.js';
import { getRiskMarks, homeOf, listKept, settleRiskMarks, type RiskSubject } from './risk-store.js';
import { riskTextOf } from './risk-text.js';
import { systemOwnerOf, workspaceItemOfKey } from './shared-profile-key.js';
import type { RiskMarks } from './risk-types.js';

type Deps = { storage: Storage; config: AimeatConfig };
/** The items whose record can be in the bin. */
type BinSubject = Extract<RiskSubject, { kind: 'memory' | 'comment' }>;

/** Rows of the bin, or workspace records, read per page. */
const PAGE = 100;

const why = (e: unknown): string => String((e as Error)?.message ?? e);

/** The item a memory record's key names, when the record can have risk marks. */
function subjectOfKey(ownerGaii: string, key: string): BinSubject {
  const comment = /^organism\.([^.]+)\.w\.([^.]+)\.meta\.comments\./.exec(key);
  if (comment) return { kind: 'comment', org: comment[1]!, ws: comment[2]!, key };
  return { kind: 'memory', owner: workspaceItemOfKey(key) ? '' : ownerGaii, key };
}

/** Whether an entry was made from the words its item is stored with now; null when the item is not stored. */
async function isOfStored(deps: Deps, subject: BinSubject, entry: RiskMarks): Promise<boolean | null> {
  if (subject.kind === 'memory') {
    const value = await itemValueOf(deps.storage, subject);
    // By the words alone: a phrase in a field that an older entry did not read is found and held by the
    // read itself (risk-entry.ts), and is no reason to drop what a person decided.
    return value === undefined ? null : madeFrom(entry, value);
  }
  const words = await wordsOf(deps, subject);
  return words && words.hash === entry.contentHash;
}

/**
 * Settle one entry by what is stored of its item now (the three cases above). An entry whose record is
 * in the bin stays as it is. `binned` or not, the entry is compared as one of the deleted record.
 */
export async function settleRiskOf(deps: Deps, subject: BinSubject, entry: RiskMarks): Promise<void> {
  const owner = subject.kind === 'memory' ? subject.owner : '';
  if (subject.kind === 'memory' && !owner) return settleAtKey(deps, subject, entry);
  let stays = await isOfStored(deps, subject, entry);
  if (stays === null) {
    if (await isInMemoryBin(deps.storage, subject.key, owner || undefined)) return;
    // Neither stored nor in the bin: a restore between the two reads gives the same answers, so the
    // record is read once more before anything is removed.
    stays = await isOfStored(deps, subject, entry);
  }
  if (stays === null && owner && homeOf(subject).kind === 'person') {
    await removeFactsOf(deps, ownerGhiiOf(owner), sourceIdOf({ kind: 'memory', owner, key: subject.key }), { forGood: true });
    return;
  }
  await settleRiskMarks(deps, subject, (m) => (m.contentHash !== entry.contentHash ? undefined : stays ? 'live' : 'gone'));
}

/**
 * The same at a workspace key, where several members' records can stand: every entry of the key at once,
 * each by the record that has its words. A key that is only in the bin keeps the entry of its own words
 * also when they changed there without a check.
 */
async function settleAtKey(deps: Deps, subject: BinSubject, entry: RiskMarks): Promise<void> {
  const { live, bin } = await valuesAtKey(deps.storage, subject.key);
  const only = !live.length && !!bin.length;
  await settleRiskMarks(deps, subject, (m) => {
    if (live.some((v) => madeFrom(m, v))) return 'live';
    if (bin.some((v) => madeFrom(m, v)) || (only && m.contentHash === entry.contentHash)) return 'bin';
    // The entry of a stored record that changed: its own write marks it again.
    return m.binned ? 'gone' : undefined;
  }, new Set(live.map((v) => hashText(riskTextOf(v)))).size > 1);
}

/**
 * A record is stored at a key whose entry is of a record in the bin: it came back, and what was decided on
 * its words counts for it as before the delete, or it is another one, and the entry goes. Asked at a
 * restore, and by an inspection before it reads what is kept (pipeline.ts).
 */
export async function riskBackFromBin(deps: Deps, ownerGaii: string, key: string): Promise<void> {
  const subject = subjectOfKey(ownerGaii, key);
  const entry = await getRiskMarks(deps, subject);
  if (!entry?.binned && !entry?.copies) return;
  await settleRiskOf(deps, subject, entry);
  await emitRiskChange(deps, homeOf(subject));
}

export interface BinnedRow { ownerGaii: string; key: string }

/** The records in the bin deleted before `cutoffIso`. Read BEFORE the purge, which answers a count only. */
export async function binnedRowsBefore(storage: Storage, cutoffIso: string): Promise<BinnedRow[]> {
  const out: BinnedRow[] = [];
  // Newest first, so the ones about to go are at the end: only the pages that hold them are read.
  const { total } = await storage.listAllDeletedMemory({ limit: 1 });
  for (let end = total; end > 0; end -= PAGE) {
    const offset = Math.max(0, end - PAGE);
    const { items } = await storage.listAllDeletedMemory({ limit: end - offset, offset });
    const old = items.filter((r) => {
      const at = (r as { deletedAt?: string | Date | null }).deletedAt;
      return !!at && new Date(at).toISOString() < cutoffIso;
    });
    for (const r of old) out.push({ ownerGaii: r.ownerGaii, key: r.key });
    if (old.length < items.length) break;
  }
  return out;
}

/** After the purge: settle the entries of the accounts and the workspaces whose records went. */
export async function settleRiskOfPurged(deps: Deps, rows: readonly BinnedRow[]): Promise<void> {
  const people = new Set<string>();
  const places = new Map<string, { org: string; ws: string }>();
  for (const r of rows) {
    const ws = /^organism\.([^.]+)\.w\.([^.]+)\./.exec(r.key);
    if (ws) places.set(`${ws[1]}\0${ws[2]}`, { org: ws[1]!, ws: ws[2]! });
    else people.add(ownerGhiiOf(r.ownerGaii));
  }
  for (const ownerGhii of people) await settlePersonRisk(deps, ownerGhii);
  for (const { org, ws } of places.values()) await settleOneWorkspace(deps, workspaceRiskKey(org, ws), org, ws);
}

/** Settle one entry, and go on with the others when it fails: the next daily run asks again. */
async function settleOrLog(deps: Deps, subject: RiskSubject | null, entry: RiskMarks): Promise<void> {
  if (subject?.kind !== 'memory' && subject?.kind !== 'comment') return;
  try { await settleRiskOf(deps, subject, entry); } catch (e) {
    logger.warn('contentrisk: the marks of a deleted record were not settled; the next daily run tries again', { key: subject.key, error: why(e) });
  }
}

/** Every entry of a person's own deleted records. */
export async function settlePersonRisk(deps: Deps, ownerGhii: string): Promise<void> {
  for (const f of await allFacts(deps.storage, ownerGhii, { binned: true })) {
    if (f.risk?.binned && f.source?.kind === 'memory') await settleOrLog(deps, { kind: 'memory', owner: f.source.owner, key: f.source.key }, f.risk);
  }
}

async function settleOneWorkspace(deps: Deps, key: string, org: string, ws: string): Promise<void> {
  for (const { id, marks } of await listKept(deps.storage, systemOwnerOf(deps.config.nodeId), key)) {
    if (marks.binned) await settleOrLog(deps, subjectFromEntry({ kind: 'workspace', org, ws }, id), marks);
  }
}

/** The same for every workspace of the node, once a day. */
export async function settleWorkspaceRisks(deps: Deps): Promise<void> {
  const system = systemOwnerOf(deps.config.nodeId);
  for (let after: string | undefined; ;) {
    const page = await deps.storage.listMemoryMeta(system, { prefix: 'organism.', tags: ['contentrisk'], limit: PAGE, ...(after ? { after } : {}) });
    for (const rec of page) {
      const at = /^organism\.([^.]+)\.w\.([^.]+)\.meta\.contentrisk$/.exec(rec.key);
      if (at) await settleOneWorkspace(deps, rec.key, at[1]!, at[2]!);
    }
    if (page.length < PAGE) return;
    after = page[page.length - 1]!.key;
  }
}
