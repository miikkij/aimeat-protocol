/**
 * @file src/services/workspace/operations/decision-archive.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The archive of an organism's decision log. The log (`organism.<id>.meta.decisions.<uuid>`,
 *   services/workspace/operations/gate.ts) is trimmed to `organismDecisionLogCap` rows, oldest first. Until
 *   2026-12-05 a trimmed row was gone; now it is copied here before it is deleted, so the approvals
 *   export (services/approvals-export/) still finds it.
 *
 *   SHAPE. One record per month and per writer: `organism.<id>.meta.decisions-archive.<YYYY-MM>`, kept
 *   by the same identity that wrote the rows it holds, exactly as each log row is. So an archived row
 *   counts against the same account as before, goes with that account when it is erased, and goes
 *   with the organism when it is deleted (both delete by the `organism.<id>.` key prefix or by the
 *   account). A record holds at most ROWS_PER_RECORD rows and BYTES_PER_RECORD bytes; a busier
 *   month continues in `<YYYY-MM>-p2`, `-p3`, so no value nears the memory value limit. A row is stored once: its id
 *   (the uuid of its log key) is checked before it is added, so a trim that runs twice adds nothing.
 *
 *   HOW IT GOES STALE. A month older than `organismDecisionArchiveMonths` (default 72, 0 keeps every
 *   month) is deleted at the next trim of that organism's log, which is the only moment the archive
 *   grows. An organism whose log never reaches its cap has no archive.
 *
 *   WHO MAY WRITE IT. Only this service: no memory route writes, deletes or restores a key under
 *   `meta.decisions-archive.` (utils/reserved-keys.ts isDecisionRecordKey).
 *
 *   WHICH ROWS THE GATE WROTE. `meta.decisions` is also a space the project shape declares, so people and
 *   agents write decisions of their own there. The gate's rows are `meta.decisions.gate-<uuid>`, which no
 *   memory route writes, and gateWroteDecision() knows them by that. Until 2026-12-26 the gate's rows had a bare
 *   uuid, as a hand-written row can: markDecisionRowsOnce() records once per node when that ended, and a
 *   row made and last changed before that time counts as the gate's, as it did.
 * @structure ArchivedDecision · archivePrefix · decisionLogPrefix · gateDecisionId · gateWroteDecision ·
 *   DECISION_ROWS_STEP_KEY · markDecisionRowsOnce · decisionRowsMarkedSince · archiveTrimmedDecisions ·
 *   readDecisionArchive · dropExpiredArchive · pruneDecisionLog
 * @usage await archiveTrimmedDecisions(storage, organismId, rowsAboutToBeDeleted);
 * @version-history
 *   2026-12-30 — A row is read by the type of each field, and one of another form ends neither the list nor
 *     a trim; the part keeps what it holds (security review portion 98).
 *   2026-12-26 — pruneDecisionLog moved here unchanged from gate.ts, which passed the 800-line limit.
 *   v1.1.0 — 2026-12-26 — The gate's rows have a key only the node writes, and a row is archived with its
 *     whole id and the times its record has, not the time its value states (security review portion 72,
 *     F-b74534863d).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { claimOnceOnlyStep, firstTriedAt } from '../../once-only-step.js';
import { INPUT_LIMITS } from '../../../models/input-limits.js';
import { objectValue, textValue } from '../../../utils/stored-value.js';

/** The most rows one archive record holds; the next row of that month and writer goes to the next part. */
export const ROWS_PER_RECORD = 2000;
/** The size one archive record holds at most, well under the memory value limit (1024 kB by default). */
export const BYTES_PER_RECORD = 600_000;
/** Parts tried for one month and writer before the trim gives up (and leaves the rows in the log). */
const MAX_PARTS = 500;

/** A decision-log row as the archive keeps it; who wrote it is the archive record's owner. */
export interface ArchivedDecision {
  /** What the row's key had after `meta.decisions.`: `gate-<uuid>` for the gate's own (a bare uuid before 2026-12-26). */
  id: string;
  /** When the row was made. */
  ts: string;
  /** When it was last changed, when that is another time. */
  changedAt?: string;
  summary: string;
  refs: string[];
}

/** An archive record as it is stored: its rows are written back untouched, and storedRow() reads one. */
interface ArchiveValue { month: string; rows: unknown[] }

export const archivePrefix = (organismId: string): string => `organism.${organismId}.meta.decisions-archive.`;
export const decisionLogPrefix = (organismId: string): string => `organism.${organismId}.meta.decisions.`;

/** The id of a decision row the gate writes, from a uuid. */
export const gateDecisionId = (uuid: string): string => `gate-${uuid}`;
const GATE_ROW = /^gate-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

/** The record under `system@<nodeId>` that holds the time from which the gate's rows have their own key. */
export const DECISION_ROWS_STEP_KEY = 'migrations.gate-decision-rows';

/** Record, once per node, from when the gate's decision rows have their own key. */
export async function markDecisionRowsOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<{ ran: boolean }> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, DECISION_ROWS_STEP_KEY);
  if (!claim) return { ran: false };
  try {
    await claim.finish({ at: claim.ruleSince });
  } catch (err) {
    await claim.release();
    throw err;
  }
  return { ran: true };
}

/** The time markDecisionRowsOnce recorded, or when it was first tried; null on a node where it never was. */
export async function decisionRowsMarkedSince(storage: Storage, nodeId: string): Promise<string | null> {
  const owner = `system@${nodeId}`;
  const at = ((await storage.getMemory(owner, DECISION_ROWS_STEP_KEY))?.value as { at?: unknown } | undefined)?.at;
  return typeof at === 'string' ? at : firstTriedAt(storage, owner, DECISION_ROWS_STEP_KEY);
}

/**
 * Did the approval gate write this decision row? Its own key says so. A row without that key counts when
 * it was made and last changed before `since` (decisionRowsMarkedSince): nothing told the gate's rows from
 * others then. A row changed later was changed by somebody else, because the gate changes none.
 */
export function gateWroteDecision(row: Pick<ArchivedDecision, 'id' | 'ts' | 'changedAt'>, since: string | null): boolean {
  if (GATE_ROW.test(row.id) || since === null) return true;
  const cutoff = Date.parse(since);
  return Date.parse(row.ts) < cutoff && Date.parse(row.changedAt ?? row.ts) < cutoff;
}

const partKey = (organismId: string, month: string, part: number): string =>
  `${archivePrefix(organismId)}${month}${part > 1 ? `-p${part}` : ''}`;

const MONTH = /^\d{4}-\d{2}$/;
const asArchive = (v: unknown): ArchiveValue => {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<ArchiveValue>;
  return { month: typeof o.month === 'string' ? o.month : '', rows: Array.isArray(o.rows) ? o.rows : [] };
};

/** One stored archive row, or undefined for a value without an id and a time. */
function storedRow(raw: unknown): ArchivedDecision | undefined {
  const row = objectValue(raw);
  const id = textValue(row?.id, INPUT_LIMITS.key);
  const ts = textValue(row?.ts, INPUT_LIMITS.id);
  if (!row || !id || !ts) return undefined;
  const changedAt = textValue(row.changedAt, INPUT_LIMITS.id);
  return {
    id, ts, ...(changedAt ? { changedAt } : {}), summary: typeof row.summary === 'string' ? row.summary : '',
    refs: Array.isArray(row.refs) ? row.refs.filter((r): r is string => typeof r === 'string') : [],
  };
}

/** A log record as an archive row, or null for a value that is no decision row. */
function rowOf(organismId: string, rec: MemoryRecord): { month: string; row: ArchivedDecision } | null {
  const v = rec.value as { summary?: unknown; refs?: unknown } | null;
  if (!v || typeof v !== 'object') return null;
  // The record's own times: the value of a hand-written row can state any time.
  const ts = rec.createdAt;
  const month = ts.slice(0, 7);
  if (!MONTH.test(month)) return null;
  return {
    month,
    row: {
      id: rec.key.slice(decisionLogPrefix(organismId).length), ts,
      ...(rec.updatedAt && rec.updatedAt !== ts ? { changedAt: rec.updatedAt } : {}),
      summary: typeof v.summary === 'string' ? v.summary.slice(0, 500) : '',
      refs: Array.isArray(v.refs) ? v.refs.filter((r): r is string => typeof r === 'string').slice(0, 50).map(r => r.slice(0, 200)) : [],
    },
  };
}

/**
 * Copy the rows a trim is about to delete into their month's archive, each under the identity that
 * wrote it. Throws when a row could not be stored, so the caller deletes nothing it did not archive.
 */
export async function archiveTrimmedDecisions(storage: Storage, organismId: string, removed: readonly MemoryRecord[]): Promise<number> {
  const groups = new Map<string, { owner: string; month: string; rows: ArchivedDecision[] }>();
  for (const rec of removed) {
    const r = rowOf(organismId, rec);
    if (!r) continue;
    const id = `${rec.ownerGaii}\n${r.month}`;
    const g = groups.get(id) ?? { owner: rec.ownerGaii, month: r.month, rows: [] };
    g.rows.push(r.row);
    groups.set(id, g);
  }
  let stored = 0;
  for (const g of groups.values()) {
    let left = g.rows;
    for (let part = 1; left.length > 0; part++) {
      if (part > MAX_PARTS) throw new Error(`The decision archive of ${organismId} for ${g.month} has no room left.`);
      let rest: ArchivedDecision[] = [];
      await updateRecord<ArchiveValue>(storage, g.owner, partKey(organismId, g.month, part), asArchive, cur => {
        const have = new Set(cur.rows.map(x => storedRow(x)?.id));
        const fresh = left.filter(x => !have.has(x.id));
        // A part closes at its row count or its size, whichever comes first.
        let bytes = JSON.stringify(cur.rows).length;
        let take = 0;
        while (take < fresh.length && cur.rows.length + take < ROWS_PER_RECORD) {
          const size = JSON.stringify(fresh[take]).length + 1;
          if (bytes + size > BYTES_PER_RECORD && cur.rows.length + take > 0) break;
          bytes += size;
          take += 1;
        }
        rest = fresh.slice(take);
        return take ? { month: g.month, rows: [...cur.rows, ...fresh.slice(0, take)] } : UNCHANGED;
      }, { tag: 'gate' });
      stored += left.length - rest.length;
      left = rest;
    }
  }
  return stored;
}

/** Every archived row of an organism, with the identity that wrote it, in no promised order. */
export async function readDecisionArchive(storage: Storage, organismId: string): Promise<Array<ArchivedDecision & { by: string }>> {
  const out: Array<ArchivedDecision & { by: string }> = [];
  const prefix = archivePrefix(organismId);
  const keys = await storage.listMemoryKeysByPrefix(prefix);
  if (!keys.length) return out;
  const { items } = await storage.listAllMemory({ prefix, limit: keys.length });
  for (const rec of items) {
    for (const raw of asArchive(rec.value).rows) {
      const row = storedRow(raw);
      if (row) out.push({ ...row, by: rec.ownerGaii });
    }
  }
  return out;
}

/** Delete the archive months older than `keepMonths` before `now` (0 keeps every month). Answers how many records went. */
export async function dropExpiredArchive(storage: Storage, organismId: string, keepMonths: number, now: Date = new Date()): Promise<number> {
  if (keepMonths <= 0) return 0;
  const cut = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - keepMonths, 1)).toISOString().slice(0, 7);
  const prefix = archivePrefix(organismId);
  const old = (await storage.listMemoryKeysByPrefix(prefix)).filter(k => {
    const month = k.key.slice(prefix.length, prefix.length + 7);
    return MONTH.test(month) && month < cut;
  });
  return old.length ? storage.bulkDeleteMemory(old) : 0;
}

// Keep the organism's gate-audit log at or below the configured cap. Cheap common case: one value-free
// key scan (the log is bounded, so ~cap rows). Only when over cap do we load the tiny values to order by
// recency and bulk-delete the oldest — pruning back below the cap by a margin so this runs about once per
// (cap/10) writes, not on every write once the cap is reached.
// A row is copied to its month's archive before it is deleted, so the approvals export still finds it;
// rows that could not be archived stay in the log. The archive's own old months go in the same pass.
export async function pruneDecisionLog(storage: Storage, config: AimeatConfig, organismId: string, prefix: string): Promise<void> {
  const cap = config.organismDecisionLogCap;
  if (cap <= 0) return;
  try {
    const keys = await storage.listMemoryKeysByPrefix(prefix);
    if (keys.length <= cap) return;
    const margin = Math.max(1, Math.floor(cap / 10));
    const target = cap - margin;                         // prune down to here
    const { items } = await storage.listAllMemory({ prefix, limit: keys.length });
    items.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    const removed = items.slice(0, Math.max(0, items.length - target));
    if (removed.length) {
      await archiveTrimmedDecisions(storage, organismId, removed);
      await storage.bulkDeleteMemory(removed.map(r => ({ ownerGaii: r.ownerGaii, key: r.key })));
      await dropExpiredArchive(storage, organismId, config.organismDecisionArchiveMonths);
    }
  } catch (err) { logger.warn('pruneDecisionLog: best-effort: the audit write already succeeded; a prune failure must not fail the gate', { error: String(err) }); }
}
