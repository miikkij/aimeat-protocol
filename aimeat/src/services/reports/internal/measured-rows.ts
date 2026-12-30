/**
 * @file src/services/reports/internal/measured-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which rows of a row space an organism's measure may count, and the count itself when it may
 *   not count them all (security review portion 98). The storage aggregate counts every row of a space,
 *   and a row can have a label, sit in a regulated data domain or in a place whose permission keeps AI
 *   out, so a largest value or a filtered count told a reader the number of a row the reader may not read.
 *
 *   THE QUESTION is the content reader's own (classification/reader.ts show()), asked without serving
 *   anything (`asking`). A row with no label of its own reads as its space does, so the space is asked
 *   once, and the rows that have a label of their own are asked about by it. When the answer is that every
 *   reader sees every row, the storage aggregate counts, as before.
 *
 *   OTHERWISE the rows are read in pages and counted here, under the rules of the storage aggregate
 *   (storage/types/workspace-rows.ts WorkspaceRowAggregateQuery), all measures of a space in one pass.
 *   An AI reader whose rows are protected first (a regulated domain's protect and drop modes) counts the
 *   protected rows, so a condition on a name does not confirm the name.
 *
 *   MANY READERS. A report sent to others is one number for all of them: a row is counted when every one of
 *   them may read it.
 *
 *   `leftOut` says that the space holds rows the measure does not count. It is about the space and never
 *   about a condition or a period, and it has no number, so it does not tell what is in those rows.
 * @structure RowSpaceRef · CountableRows · countableRows() · aggregateSeenRows()
 * @usage
 *   const view = await countableRows(deps, readers, space);
 *   if (!view.all) answers = await aggregateSeenRows(storage, view, space, queries);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { Storage, ContentLabelTarget } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import {
  WORKSPACE_ROW_MEDIAN_CAP, type WorkspaceRowAggregate, type WorkspaceRowAggregateQuery, type WorkspaceRowRecord,
} from '../../../storage/types/workspace-rows.js';
import { classificationActiveFor } from '../../classification/policy.js';
import { parseRowKey, rowSpaceTarget, rowTarget } from '../../classification/row-address.js';
import type { ContentReader } from '../../classification/reader.js';

export interface RowSpaceRef { organismId: string; wsId: string; namespace: string }

export interface CountableRows {
  /** Every reader sees every row as it is, so the storage aggregate may count. */
  all: boolean;
  /** The space holds rows that are not counted. */
  leftOut: boolean;
  /** The rows of a page that are counted, each as the reader sees it. */
  seen(rows: WorkspaceRowRecord[]): Promise<WorkspaceRowRecord[]>;
}

const PAGE = 500;

/** The labels rows of the space have of their own: the row's label address, and the label. */
async function labelledRows(storage: Storage, at: RowSpaceRef): Promise<Array<{ target: ContentLabelTarget; label: string }>> {
  const space = rowSpaceTarget(at.organismId, at.wsId, at.namespace);
  const rows = await storage.getContentLabelsUnder('row', space.scope, [`${space.key}/`]);
  return rows.map(r => ({ target: { kind: 'row', scope: r.scope, key: r.key }, label: r.label }));
}

/** The keys among `hidden` whose row is stored: a label can outlive its row, and such a row is not left out. */
async function stillStored(storage: Storage, at: RowSpaceRef, hidden: ReadonlySet<string>): Promise<Set<string>> {
  const byRow = new Map([...hidden].map(key => [parseRowKey(key)?.rowId ?? '', key]));
  const ids = [...byRow.keys()].filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += PAGE) {
    for (const r of await storage.getWorkspaceRowsByIds(at.organismId, at.wsId, at.namespace, ids.slice(i, i + PAGE))) out.add(byRow.get(r.rowId)!);
  }
  return out;
}

const own = (t: ContentLabelTarget): ContentLabelTarget => t;

/** The keys among `rows` this reader may not see. */
async function hiddenFrom(reader: ContentReader, rows: ReadonlyArray<{ target: ContentLabelTarget; label: string }>): Promise<string[]> {
  const hiddenOf = async (targets: ContentLabelTarget[]): Promise<Set<string>> => {
    const hidden = new Set(targets.map(t => t.key));
    for (let i = 0; i < targets.length; i += PAGE) {
      for (const t of await reader.show(targets.slice(i, i + PAGE), own, { asking: true })) hidden.delete(t.key);
    }
    return hidden;
  };
  if (reader.kind !== 'human') return [...await hiddenOf(rows.map(r => r.target))];
  // What a person sees follows from the label alone (an exception opens content to an AI), so one row
  // of each label answers for the others.
  const first = new Map<string, ContentLabelTarget>();
  for (const r of rows) if (!first.has(r.label)) first.set(r.label, r.target);
  const hidden = await hiddenOf([...first.values()]);
  return rows.filter(r => hidden.has(first.get(r.label)!.key)).map(r => r.target.key);
}

/** What of a space a measure for these readers may count. */
export async function countableRows(
  deps: { storage: Storage; config: AimeatConfig }, readers: readonly ContentReader[], at: RowSpaceRef,
): Promise<CountableRows> {
  const space = rowSpaceTarget(at.organismId, at.wsId, at.namespace);
  const target = (r: WorkspaceRowRecord) => rowTarget(at.organismId, at.wsId, at.namespace, r.rowId);
  const labelled = await classificationActiveFor(deps.storage, deps.config, space.scope) ? await labelledRows(deps.storage, at) : [];
  const labelledHidden = new Set<string>();
  /** The readers for whom each row is asked about, because the space itself does not pass whole. */
  const perRow: Array<{ reader: ContentReader; changed: boolean }> = [];
  let leftOut = false;
  for (const reader of readers) {
    for (const key of await hiddenFrom(reader, labelled)) labelledHidden.add(key);
    if ((await reader.show([space], own, { asking: true, whole: true })).length) continue;
    const shown = (await reader.show([space], own, { asking: true })).length > 0;
    if (!shown && !leftOut) leftOut = (await deps.storage.listWorkspaceRows({ ...at, limit: 1 })).rows.length > 0;
    perRow.push({ reader, changed: shown });
  }
  const hidden = await stillStored(deps.storage, at, labelledHidden);
  return {
    all: !hidden.size && !perRow.length,
    leftOut: leftOut || hidden.size > 0,
    async seen(rows) {
      let out = hidden.size ? rows.filter(r => !hidden.has(target(r).key)) : rows;
      for (const { reader, changed } of perRow) {
        if (out.length) out = await reader.show(out, target, { asking: true });
        // The rows go to this reader's number with their details replaced or removed.
        if (changed && out.length) out = await reader.show(out, target);
      }
      return out;
    },
  };
}

/** The value a field path names in a row, as the storage aggregate reads it: an index column, or a path into the body. */
function fieldOf(row: WorkspaceRowRecord, field: string): unknown {
  if (field === 'k1' || field === 'k2' || field === 'k3') return row[field];
  let v: unknown = row.body;
  for (const part of field.split('.')) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.prototype.hasOwnProperty.call(v, part)) return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}

const textOf = (v: unknown): string | null =>
  (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** A body number, or the text of one in an index column; anything else is no number. */
function numberOf(row: WorkspaceRowRecord, field: string): number | null {
  const v = fieldOf(row, field);
  if (!/^k[123]$/.test(field)) return typeof v === 'number' ? v : null;
  return typeof v === 'string' && v.length <= 308 && /^-?[0-9]+([.][0-9]+)?$/.test(v) ? Number(v) : null;
}

/** The day, the week's Monday or the month a row happened in; null without a period. */
function periodOf(occurredAt: string, period: WorkspaceRowAggregateQuery['period']): string | null {
  if (!period) return null;
  if (period === 'month') return occurredAt.slice(0, 7);
  const day = occurredAt.slice(0, 10);
  if (period === 'day') return day;
  const at = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(at.getTime())) return day;
  at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() + 6) % 7));
  return at.toISOString().slice(0, 10);
}

interface Group { rows: number; n: number; sum: number; min: number; max: number; values: number[] }

const answerOf = (op: WorkspaceRowAggregateQuery['op'], g: Group): number | null => {
  if (op === 'count') return g.rows;
  if (!g.n) return null;
  if (op === 'sum') return g.sum;
  if (op === 'avg') return g.sum / g.n;
  if (op === 'min') return g.min;
  if (op === 'max') return g.max;
  const sorted = g.values.sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** One question to count: a storage aggregate query without the space, whose window is the pass's own. */
export type RowQuestion = Pick<WorkspaceRowAggregateQuery, 'op' | 'field' | 'where' | 'period'>;

/** The answer to each question over the rows that may be counted, in the shape the storage aggregate gives. */
export async function aggregateSeenRows(
  storage: Storage, view: CountableRows, at: RowSpaceRef & { from: string; to: string }, questions: readonly RowQuestion[],
): Promise<WorkspaceRowAggregate[][]> {
  const empty = (): Group => ({ rows: 0, n: 0, sum: 0, min: Infinity, max: -Infinity, values: [] });
  // A question with no period has one answer, also when no row is counted.
  const groups = questions.map(q => new Map<string | null, Group>(q.period ? [] : [[null, empty()]]));
  let read = 0;
  for (let cursor: string | undefined; ;) {
    const page = await storage.listWorkspaceRows({
      organismId: at.organismId, wsId: at.wsId, namespace: at.namespace, since: at.from, until: at.to, limit: PAGE, order: 'asc', ...(cursor ? { cursor } : {}),
    });
    read += page.rows.length;
    if (read > WORKSPACE_ROW_MEDIAN_CAP) throw new Error(`TOO_MANY_ROWS: this measure reads at most ${WORKSPACE_ROW_MEDIAN_CAP} rows`);
    for (const row of await view.seen(page.rows)) {
      questions.forEach((q, i) => {
        if ((q.where ?? []).some(c => textOf(fieldOf(row, c.field)) !== String(c.value))) return;
        const period = periodOf(row.occurredAt, q.period);
        const g = groups[i]!.get(period) ?? empty();
        g.rows++;
        const v = q.op === 'count' ? null : numberOf(row, q.field!);
        if (v !== null) {
          g.n++; g.sum += v; g.min = Math.min(g.min, v); g.max = Math.max(g.max, v);
          if (q.op === 'median') g.values.push(v);
        }
        groups[i]!.set(period, g);
      });
    }
    if (!page.cursor) break;
    cursor = page.cursor;
  }
  return questions.map((q, i) => [...groups[i]!.entries()]
    .sort((a, b) => ((a[0] ?? '') < (b[0] ?? '') ? -1 : 1))
    .map(([period, g]) => ({ period, value: answerOf(q.op, g), rows: g.rows })));
}
