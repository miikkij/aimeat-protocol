/**
 * @file src/services/export-files/job-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a data export job lives. One record per account, `export.job` in the account's
 *   service namespace (`svc:<owner>@<node>`, the records this node's services keep for the account, so
 *   no memory route of the person's own lists it, the owner export carries it and erasure clears it).
 *   It is written over by the next export, so an account never holds more than one, whatever it does.
 *   The node's queue is one record, `export.queue` under `system@<node>`, a list of the jobs waiting in
 *   the order they were asked; the runner takes them round-robin by account (nextInTurn),
 *   and within one account the first asked. Both are written on their version
 *   (updateRecord), so two requests at once never lose one.
 *
 *   FOUR SLOTS PER ACCOUNT. The data export is `export.job`. The approvals export
 *   (services/approvals-export/) has one slot per reach: `export.approvals` (the account's own),
 *   `export.approvals-organism` and `export.approvals-node`, so asking for one never replaces
 *   another. A job's id says which slot it is in (`exp-`, `apx-`, `apo-`, `apn-`; slotOfJobId), so the
 *   queue, the download link and the sweep find the record from the id alone. Each slot holds one
 *   job, written over by the next, which bounds what an account keeps here.
 * @structure ExportJob · ExportJobState · ExportSlot · JOB_ID_PREFIX · slotOfJobId · ApprovalsExportPast · earlierWith · readExportJob ·
 *   claimExportJob · changeExportJob · nextInTurn · placeInTurn · readQueue · enqueue · toBack · dequeue · EXPORT_JOB_KEY · EXPORT_QUEUE_KEY
 * @usage const job = await readExportJob(storage, ghii);
 *
 *   EARLIER APPROVALS EXPORTS. A slot's record also lists the last EARLIER_KEPT approvals exports
 *   that became ready in it (`earlier`): what was asked, how many rows it held and the id of its
 *   signed checksum. The list moves to the next job of the slot, so it outlives the file, and the
 *   signed record it names still verifies after the file is gone.
 * @version-history
 *   2026-12-23 — ApprovalsExportResult.workflow_answers_from (coherence review of portion 39, C6).
 *   2026-12-23 — claimExportJob takes the id of the job it may replace.
 *   2026-12-14 — ExportJob.turns and toBack: a job that yields the node's export slot at its time limit
 *     goes to the end of the queue (runner.ts; decision of 2026-12-14).
 *   2026-12-13 — nextInTurn and placeInTurn: the queue is taken round-robin by account, and a waiting
 *     job's place is counted in that order (decision 6 of the M4 security review).
 *   v1.2.0 — 2026-12-05 — ExportJob.earlier and pastOfExport: the earlier approvals exports of a
 *     slot, carried to the slot's next job. ApprovalsExportAsk.organism narrows the whole node's
 *     reach to one organism.
 *   v1.1.0 — 2026-12-05 — Three more slots per account for the approvals export, one per reach:
 *     ExportJob.kind and ExportJob.approvals, slotOfJobId, and a slot on readExportJob.
 *   v1.0.0 — 2026-11-26 — Initial (wish-owner-data-export-as-a-chosen-parts-background-job).
 */
import type { Storage } from '../../storage/interface.js';
import { serviceNamespaceOf } from '../../utils/service-namespace.js';
import { serviceRecords } from '../service-records.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import type { ProcessRef } from '../process-lease.js';
import type { ExportPartId, PartSize } from './part-names.js';
import type { ExportVolume } from './zip-volumes.js';

export const EXPORT_JOB_KEY = 'export.job';
export const EXPORT_QUEUE_KEY = 'export.queue';

/** The record of an account a job is kept in: its data export, or its approvals export of one reach. */
export type ExportSlot = 'job' | 'approvals' | 'approvals-organism' | 'approvals-node';
/** The id prefix of a job in each slot. */
export const JOB_ID_PREFIX: Record<ExportSlot, string> = { job: 'exp-', approvals: 'apx-', 'approvals-organism': 'apo-', 'approvals-node': 'apn-' };
/** A job id of any slot: its prefix, a time in base 36 and eight hex digits. */
export const JOB_ID_PATTERN = '(?:exp|apx|apo|apn)-[a-z0-9]+-[0-9a-f]+';
/** The slot a job id belongs to; an id of no known prefix is the data export's. */
export function slotOfJobId(id: string): ExportSlot {
  for (const slot of ['approvals', 'approvals-organism', 'approvals-node'] as const) {
    if (id.startsWith(JOB_ID_PREFIX[slot])) return slot;
  }
  return 'job';
}
const keyOfSlot = (slot: ExportSlot): string => `export.${slot}`;

/** What an approvals export job was asked for (services/owner-export/approvals-export-ops.ts). */
export interface ApprovalsExportAsk {
  reach: 'own' | 'organism' | 'node';
  /** With reach organism: the organism. With reach node: the one organism the export is narrowed to, when one was named. */
  organism?: string;
  /** Inclusive lower bound of the rows' time (ISO), when one was asked. */
  from?: string;
  /** Exclusive upper bound (ISO), when one was asked. */
  to?: string;
  /** The most rows the export may hold: the node's limit, or a smaller number the caller named. */
  maxRows: number;
  /** The language of the summary. */
  lang: 'en' | 'fi' | 'es';
}

/** What a finished approvals export holds, as every surface shows it. */
export interface ApprovalsExportResult {
  rows: number;
  /** Rows per source file. */
  by_source: Record<string, number>;
  /** True when the row limit cut older rows off. */
  cut: boolean;
  /** With cut: ask for the next export with this as `to`. */
  next_to?: string;
  /** Sources that were read back to a time and no further (their read bound); rows older than that are not in the export. */
  read_stopped?: Array<{ source: string; reached: string }>;
  /** The workflow answers are complete from this time; older ones may be missing, because their runs are gone. */
  workflow_answers_from?: string;
  /** The oldest and the newest row's time, when there is a row. */
  oldest?: string;
  newest?: string;
  /** SHA-256 of checksums.txt, the list of the export's files with their checksums: the value the node signed. */
  checksums_sha256: string;
  /** The signed record of that checksum (GET /v1/attestations/:id verifies it). */
  attestation: string;
  /** The files of the export with their SHA-256, as the signed record names them. */
  files: Array<{ name: string; sha256: string; bytes: number }>;
}

/** One earlier approvals export of a slot, as the list of earlier exports shows it. */
export interface ApprovalsExportPast {
  id: string;
  made_at: string;
  reach: 'own' | 'organism' | 'node';
  organism?: string;
  from?: string;
  to?: string;
  rows: number;
  cut: boolean;
  checksums_sha256: string;
  attestation: string;
}

/** How many earlier approvals exports a slot lists. */
export const EARLIER_KEPT = 20;

/** The slot's list of earlier exports with a job that just became ready at its head. */
export function earlierWith(job: ExportJob, result: ApprovalsExportResult, madeAt: string): ApprovalsExportPast[] {
  const ask = job.approvals;
  if (!ask) return job.earlier ?? [];
  const past: ApprovalsExportPast = {
    id: job.id, made_at: madeAt, reach: ask.reach, ...(ask.organism ? { organism: ask.organism } : {}),
    ...(ask.from ? { from: ask.from } : {}), ...(ask.to ? { to: ask.to } : {}),
    rows: result.rows, cut: result.cut, checksums_sha256: result.checksums_sha256, attestation: result.attestation,
  };
  return [past, ...(job.earlier ?? []).filter(p => p.id !== job.id)].slice(0, EARLIER_KEPT);
}

/**
 * queued: waiting for its turn · running: being written · ready: the files wait for their download ·
 * failed: stopped with `error` · cancelled: the person stopped it · expired: the files were removed
 * after their days.
 */
export type ExportJobState = 'queued' | 'running' | 'ready' | 'failed' | 'cancelled' | 'expired';

export interface ExportJob {
  id: string;
  /** Absent: the data export. 'approvals': the approvals export, with `approvals` and no parts. */
  kind?: 'approvals';
  approvals?: ApprovalsExportAsk;
  /** When an approvals export is ready: what it holds. */
  approvals_result?: ApprovalsExportResult;
  /** The approvals exports that became ready in this slot, newest first, at most EARLIER_KEPT. */
  earlier?: ApprovalsExportPast[];
  /** The account name. */
  owner: string;
  ghii: string;
  parts: ExportPartId[];
  state: ExportJobState;
  /** Who asked: the person, one of their agents, or the operator. */
  requested_by: string;
  /** The operator asked for another person's account; the person's feed was told. */
  by_operator?: boolean;
  requested_at: string;
  started_at?: string;
  finished_at?: string;
  /** When a ready export's files are removed. */
  expires_at?: string;
  /** The sizes measured when it was asked, per part. */
  estimate: Partial<Record<ExportPartId, PartSize>>;
  estimate_bytes: number;
  /** While running: the part being written and the bytes written so far. */
  progress?: { part: string; bytes: number };
  volumes?: ExportVolume[];
  /** When ready: how many records or files each part wrote. */
  written?: Partial<Record<ExportPartId | 'account', number>>;
  /** The folder under the export folder that holds the files: `<owner>/<id>`. */
  folder: string;
  /** The process that writes it, so a start after a stop knows whether its writer is gone. */
  by?: ProcessRef;
  /** Runs started; a job a stop interrupted runs once more, then fails. A yield of the node's export
   *  slot (`turns`) is no run start and does not count here. */
  attempts: number;
  /** Times the job yielded the node's export slot to a waiting job at its time limit (runner.ts). While
   *  yielded it is `queued` with `by` naming the process that holds its build. */
  turns?: number;
  error?: string;
}

interface QueueEntry { ghii: string; id: string; at: string }
interface Queue { entries: QueueEntry[] }

const systemOwner = (nodeId: string): string => `system@${nodeId}`;
const asJob = (v: unknown): ExportJob | null => (v && typeof v === 'object' && typeof (v as ExportJob).id === 'string' ? v as ExportJob : null);
const asQueue = (v: unknown): Queue => ({ entries: Array.isArray((v as Queue | null)?.entries) ? (v as Queue).entries : [] });

/** The account's job in one slot, through the one code path to a service record (services/service-records.ts). */
export async function readExportJob(storage: Storage, ghii: string, slot: ExportSlot = 'job'): Promise<ExportJob | null> {
  return serviceRecords<ExportJob>(storage, 'export.', { parse: asJob }).get(ghii, slot);
}

/**
 * Write a new job unless the account has one waiting or running in the job's slot: true when written.
 * Two starts at the same moment both read "none", and the version of the record lets exactly one of
 * them write. With `over`, the new job also replaces only the job of that id (null: only an empty
 * slot), so an export that became ready since the caller read the slot is not written over.
 */
export async function claimExportJob(storage: Storage, job: ExportJob, over?: string | null): Promise<boolean> {
  let wrote = false;
  await updateRecord<ExportJob | null>(storage, serviceNamespaceOf(job.ghii), keyOfSlot(slotOfJobId(job.id)), asJob, cur => {
    wrote = !(cur && (cur.state === 'queued' || cur.state === 'running')) && (over === undefined || (cur?.id ?? null) === over);
    // The slot's earlier exports move to its next job.
    return wrote ? { ...job, ...(cur?.earlier?.length ? { earlier: cur.earlier } : {}) } : UNCHANGED;
  }, { tag: 'export' });
  return wrote;
}

/**
 * Change the account's job when it is still job `id`: `change` answers the new record, or UNCHANGED.
 * Answers the record as stored, or null when the account's job is another one (or none).
 */
export async function changeExportJob(
  storage: Storage, ghii: string, id: string, change: (job: ExportJob) => ExportJob | typeof UNCHANGED,
): Promise<ExportJob | null> {
  let mine = false;
  const out = await updateRecord<ExportJob | null>(storage, serviceNamespaceOf(ghii), keyOfSlot(slotOfJobId(id)), asJob, cur => {
    mine = !!cur && cur.id === id;
    if (!cur || !mine) return UNCHANGED;
    return change(cur);
  }, { tag: 'export' });
  return mine ? out : null;
}

/**
 * The job the queue runs next: ROUND-ROBIN BY ACCOUNT (decision 6 of the M4 security review,
 * 2026-12-13). Of the accounts with a job waiting, the one served longest ago goes first (one not
 * served in this run of the queue before any that was), and of that account's jobs the one asked
 * first. So an account with several jobs waiting (its data export and its approvals exports) takes
 * one turn and then lets every other waiting account have one, instead of being served to the end
 * of its jobs before an account that asked a moment later. `lastTurn` is the turn each account was
 * last served in.
 */
export function nextInTurn<E extends { ghii: string }>(entries: readonly E[], lastTurn: ReadonlyMap<string, number>): E | undefined {
  let best: E | undefined;
  let bestTurn = Infinity;
  for (const e of entries) {
    // Not served sorts before any turn; among equals the earlier entry stays, so the queue order decides.
    const t = lastTurn.get(e.ghii) ?? -1;
    if (best === undefined || t < bestTurn) { best = e; bestTurn = t; }
  }
  return best;
}

/**
 * A job's place in the order nextInTurn takes the queue, 1 for the next (the running job, which
 * stays in the queue until it ends, counts as the first); 0 when the job is not in the queue.
 */
export function placeInTurn(entries: readonly QueueEntry[], id: string): number {
  const left = [...entries];
  const lastTurn = new Map<string, number>();
  for (let turn = 0; left.length; turn++) {
    const next = nextInTurn(left, lastTurn)!;
    if (next.id === id) return turn + 1;
    lastTurn.set(next.ghii, turn);
    left.splice(left.indexOf(next), 1);
  }
  return 0;
}

export async function readQueue(storage: Storage, nodeId: string): Promise<QueueEntry[]> {
  return asQueue((await storage.getMemory(systemOwner(nodeId), EXPORT_QUEUE_KEY))?.value).entries;
}

/** Put a job at the end of the node's queue (once). Answers its place, 1 for the first. */
export async function enqueue(storage: Storage, nodeId: string, entry: QueueEntry): Promise<number> {
  const q = await updateRecord<Queue>(storage, systemOwner(nodeId), EXPORT_QUEUE_KEY, asQueue, cur => (
    cur.entries.some(e => e.id === entry.id) ? UNCHANGED : { entries: [...cur.entries, entry] }
  ), { tag: 'export' });
  return q.entries.findIndex(e => e.id === entry.id) + 1;
}

/**
 * Move a job that is in the node's queue to its end (a job that yielded at its time limit, runner.ts).
 * A job not in the queue stays out of it: a cancel or an erasure took it off.
 */
export async function toBack(storage: Storage, nodeId: string, id: string): Promise<void> {
  await updateRecord<Queue>(storage, systemOwner(nodeId), EXPORT_QUEUE_KEY, asQueue, cur => {
    const at = cur.entries.findIndex(e => e.id === id);
    if (at < 0 || at === cur.entries.length - 1) return UNCHANGED;
    return { entries: [...cur.entries.slice(0, at), ...cur.entries.slice(at + 1), cur.entries[at]] };
  }, { tag: 'export' });
}

/** Take a job off the node's queue, wherever it is. */
export async function dequeue(storage: Storage, nodeId: string, id: string): Promise<void> {
  await updateRecord<Queue>(storage, systemOwner(nodeId), EXPORT_QUEUE_KEY, asQueue, cur => (
    cur.entries.some(e => e.id === id) ? { entries: cur.entries.filter(e => e.id !== id) } : UNCHANGED
  ), { tag: 'export' });
}
