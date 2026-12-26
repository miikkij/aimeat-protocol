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
 *   WHO MAY WRITE IT. Only this service: `meta.decisions-archive` is no declared space, so the
 *   organism namespace rule gives a member's own write of that key to the creator and admins only.
 * @structure ArchivedDecision · archivePrefix · archiveTrimmedDecisions · readDecisionArchive · dropExpiredArchive
 * @usage await archiveTrimmedDecisions(storage, organismId, rowsAboutToBeDeleted);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';

/** The most rows one archive record holds; the next row of that month and writer goes to the next part. */
export const ROWS_PER_RECORD = 2000;
/** The size one archive record holds at most, well under the memory value limit (1024 kB by default). */
export const BYTES_PER_RECORD = 600_000;
/** Parts tried for one month and writer before the trim gives up (and leaves the rows in the log). */
const MAX_PARTS = 500;

/** A decision-log row as the archive keeps it; who wrote it is the archive record's owner. */
export interface ArchivedDecision {
  /** The uuid of the log key the row had. */
  id: string;
  ts: string;
  summary: string;
  refs: string[];
}

interface ArchiveValue { month: string; rows: ArchivedDecision[] }

export const archivePrefix = (organismId: string): string => `organism.${organismId}.meta.decisions-archive.`;
const partKey = (organismId: string, month: string, part: number): string =>
  `${archivePrefix(organismId)}${month}${part > 1 ? `-p${part}` : ''}`;

const MONTH = /^\d{4}-\d{2}$/;
const asArchive = (v: unknown): ArchiveValue => {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<ArchiveValue>;
  return { month: typeof o.month === 'string' ? o.month : '', rows: Array.isArray(o.rows) ? o.rows : [] };
};

/** A log record as an archive row, or null for a value that is no decision row. */
function rowOf(rec: MemoryRecord): { month: string; row: ArchivedDecision } | null {
  const v = rec.value as { ts?: unknown; summary?: unknown; refs?: unknown } | null;
  if (!v || typeof v !== 'object') return null;
  const ts = typeof v.ts === 'string' && v.ts ? v.ts : rec.createdAt;
  const month = ts.slice(0, 7);
  if (!MONTH.test(month)) return null;
  return {
    month,
    row: {
      id: rec.key.slice(rec.key.lastIndexOf('.') + 1), ts,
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
    const r = rowOf(rec);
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
        const have = new Set(cur.rows.map(x => x.id));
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
    for (const row of asArchive(rec.value).rows) {
      if (row && typeof row.id === 'string' && typeof row.ts === 'string') {
        out.push({ id: row.id, ts: row.ts, summary: String(row.summary ?? ''), refs: Array.isArray(row.refs) ? row.refs : [], by: rec.ownerGaii });
      }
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
