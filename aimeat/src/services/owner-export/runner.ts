/**
 * @file src/services/owner-export/runner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Runs the node's data export queue, ONE EXPORT AT A TIME ON THE WHOLE NODE (Jouni,
 *   2026-11-26): an export reads every record and file of an account, so two at once would load the
 *   database and the disk for everybody, and a queue of many would only wait longer. The process that
 *   holds the lease `lease.owner-export` runs the queue; any other process leaves it be.
 *
 *   A FAIR QUEUE (decision 6 of the M4 security review, 2026-12-13). The next job is taken
 *   round-robin by account, not first come first served (job-store.ts nextInTurn): an account with several jobs
 *   waiting gets one turn, then every other waiting account gets one.
 *
 *   A TIME LIMIT PER JOB (decision of 2026-12-14). A job that has run `exportTurnMinutes` (setting
 *   storage.export_turn_minutes, default 15, 0 = no limit) while another job waits YIELDS the node's
 *   one slot: it is `queued` again, goes to the back of the queue (job-store.ts toBack) and the next
 *   job in turn runs. A job alone in the queue keeps running past the limit, and yields at the next
 *   check after another job arrives. The build asks at its checkpoints (`turn`, passed to buildExport
 *   and buildApprovalsExport): after a written NDJSON file, before an app version or a stored file,
 *   and between the approvals export's files, so a yielded build holds no NDJSON buffer.
 *
 *   WHY EVERY JOB FINISHES. A yielded job's build is PAUSED IN THIS PROCESS, not stopped: its pending
 *   promise keeps the open ZIP volume, the page iterators and what it counted, and on its next turn it
 *   continues from the checkpoint where it paused. Each turn therefore adds work that is never written
 *   again, and a job of any size ends after enough turns. Restarting from scratch at the limit would
 *   loop forever on an account that takes longer than one turn; carrying the finished parts across a
 *   stop of the node instead would need a resumable cursor in every part (memory pages, provenance,
 *   apps, files, app spaces) and an open ZIP volume written to disk, for a case the stop rule below
 *   already covers. At most MAX_PARKED builds wait paused in one process, so what the paused builds
 *   hold (one open file and one page of records each) stays bounded: with that many paused, the runner
 *   takes the next turn among the paused jobs and a new job waits for one of them to end.
 *
 *   A JOB'S LIFE. queued → running (⇄ queued while yielded) → ready (files wait `exportKeepDays`, then
 *   expired) | failed | cancelled. When a job is ready the person is told in their notifications and
 *   the page hears an `owner-export` change on the event stream, also at each yield and resume. The
 *   node logs the export as an answered data subject request (GDPR art. 15 and 20), as the JSON export
 *   does, once, when it is ready. A yield is never a failure and sends no notification. An export that
 *   an approved computer asked for (services/backup-computers/) is written in the account's own events
 *   instead of both: a scheduled backup would otherwise ring the bell and add a request every week.
 *
 *   A STOP OF THE NODE. A job left `running` by a process that is gone runs once more from the start
 *   (its folder is emptied first); a job interrupted twice fails, so a job that brings the process down
 *   cannot loop. A job left yielded (`queued`, `by` a process that is gone) is the same: its paused
 *   build went with the process, so it runs once more from the start. `attempts` counts run starts
 *   only; a yield and a resume do not count. A yielded job whose process is alive is that process's to
 *   resume; when that process stops running the queue it gives its yielded jobs back (`by` cleared,
 *   the run it started not counted), and the next runner starts them from the start.
 *
 *   AN ERASED ACCOUNT's export stops, running or yielded, and its folder is removed at once (onErased).
 *   A CANCEL stops a yielded job too: its paused build is woken to stop and its folder is removed.
 *
 *   THE SWEEP (hourly, and once after boot): a ready export past its days is removed and marked
 *   expired; a folder no job names is removed (a yielded job is `queued`, so its folder stays); and the
 *   queue is started again in case a job waits.
 *
 *   TWO KINDS OF JOB, ONE QUEUE. The approvals export (services/approvals-export/) waits in the same
 *   queue, is written into the same folders and is downloaded through the same links; its job is in
 *   a slot of its own in the account (job-store.ts). It is built by buildApprovalsExport, is not
 *   logged as a data subject request, and has its own notification.
 * @structure kickExports · cancelRunning · sweepExports · scheduleOwnerExports · approvalsExportLink
 * @usage kickExports(deps);  // after a job is queued
 * @version-history
 *   2026-12-23 — Every removal and the sweep go through all export folders that were in use
 *     (export-roots.ts), and a folder that cannot be removed no longer stops the sweep of the others
 *     (security review portion 50, F-9f64360749 and F-34e806e9c1).
 *   v1.5.0 — 2026-12-23 — A finished backup of an approved computer goes to the account's events, with no
 *     notification and no data subject request.
 *   v1.4.0 — 2026-12-14 — A time limit per job: past `exportTurnMinutes` with another job waiting, the
 *     job's build pauses, the job goes to the back of the queue and continues on its next turn
 *     (decision of 2026-12-14 on the M4 security review's fair queue).
 *   v1.3.0 — 2026-12-13 — The queue is taken round-robin by account (job-store.ts nextInTurn), not from its head
 *     (decision 6 of the M4 security review; finding F-5f013a7a7a).
 *   v1.2.0 — 2026-12-05 — A ready approvals export joins its slot's list of earlier exports, and its
 *     notification leads to the page section that holds the download (approvalsExportLink).
 *   v1.1.0 — 2026-12-05 — Runs the approvals export jobs too: the slot comes from the job id, the
 *     build from the job's kind, and a ready or failed one has its own notification.
 *   v1.0.0 — 2026-11-26 — Initial (wish-owner-data-export-as-a-chosen-parts-background-job).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange, onAccountErasedEvent } from '../event-bus.js';
import { notify } from '../notify.js';
import { appendRequest } from '../compliance-record/docs.js';
import { recordComputerBackup } from '../backup-computers-record/standing.js';
import { UNCHANGED } from '../record-cas.js';
import { claimedSweep, holderAlive, releaseHeldLease, sameProcess, takeHeldLease, thisProcess } from '../process-lease.js';
import { buildExport } from './build.js';
import { ExportStopped } from '../export-files/export-stopped.js';
import { buildApprovalsExport } from '../approvals-export/build.js';
import { changeExportJob, dequeue, earlierWith, nextInTurn, readExportJob, readQueue, slotOfJobId, toBack, type ApprovalsExportResult, type ExportJob } from '../export-files/job-store.js';
import { ensureExportFolder, listJobFolders, removeAccountFolder, removeExportFolder } from '../export-files/folders.js';
import { exportRoots } from '../export-files/export-roots.js';

export interface RunnerDeps { storage: Storage; config: AimeatConfig }

const LEASE = 'owner-export';
/** Runs a job gets: the first, and one more after a stop of the node. */
const MAX_ATTEMPTS = 2;
/** The running job's progress is written at most this often. */
const PROGRESS_MS = 5_000;
const SWEEP_MS = 3_600_000;
/** Past its time limit, a job reads the queue at most this often to see whether another job waits. */
const LOOK_MS = 1_000;
/** The most builds that wait paused in one process (see the file header, WHY EVERY JOB FINISHES). */
const MAX_PARKED = 4;

/** The domain the page listens for: the account's export changed. Owner sessions only. */
export const EXPORT_DOMAIN = 'owner-export';

// The job this process is writing, per node, so a second kick does not start another and a cancel can
// stop it. Another process learns of a cancel from the job record (state cancelled).
// process-local: one queue per process; the lease owner-export lets one process run it.
const running = new Map<string, { id: string; ghii?: string; abort: AbortController }>();

/** One started build of a job, across its turns. */
interface JobRun {
  id: string;
  ghii: string;
  abort: AbortController;
  /** When the current turn's time limit is reached (ms since the epoch). */
  deadline: number;
  /** When the build last read the queue past its limit. */
  lookedAt: number;
  /** Tells the runner the current turn ended with a yield. */
  endTurn: () => void;
  /** While paused: continues the build. */
  wake: (() => void) | null;
  /** The process gives the job back to the queue instead of resuming it. */
  released: boolean;
  /** The build and its finish; settles when the job ended in any state. */
  work: Promise<void>;
}

// The builds paused at a yield, per node, by job id.
// process-local: a paused build is a pending promise of this process; a stop of the process ends it,
// and the stop rule (file header) runs the job again from the start.
const parked = new Map<string, Map<string, JobRun>>();
function parkedOf(nodeId: string): Map<string, JobRun> {
  let m = parked.get(nodeId);
  if (!m) parked.set(nodeId, m = new Map());
  return m;
}

/** A paused build ends without touching its job: another process runs the job now, or will. */
class TurnReleased extends Error {
  constructor() { super('The export was given back to the queue.'); }
}

type TurnEnd = 'ended' | 'yielded';

const turnMs = (config: Pick<AimeatConfig, 'exportTurnMinutes'>): number => Math.max(0, Number(config.exportTurnMinutes) || 0) * 60_000;

/** Wake a paused build so it stops: cancelled, its account erased, or `released` to the queue. */
function stopParked(nodeId: string, run: JobRun, released = false): void {
  parkedOf(nodeId).delete(run.id);
  if (released) run.released = true;
  run.abort.abort();
  const wake = run.wake;
  run.wake = null;
  wake?.();
}

/** Stop the job this process is writing or holds paused, when it is `id`. */
export function cancelRunning(config: Pick<AimeatConfig, 'nodeId'>, id: string): boolean {
  const paused = parkedOf(config.nodeId).get(id);
  if (paused) {
    stopParked(config.nodeId, paused);
    return true;
  }
  const r = running.get(config.nodeId);
  if (!r || r.id !== id) return false;
  r.abort.abort();
  return true;
}

const changed = (ghii: string): void => emitChange(EXPORT_DOMAIN, ghii);

/**
 * Where an approvals export's notification leads: the page section that shows its state and holds
 * its download. A Settings & Controls page is told the section in `section`, which the profile
 * keeps in the address (it drops a plain fragment); the admin page reads the fragment.
 */
export function approvalsExportLink(job: Pick<ExportJob, 'approvals'>): string {
  const ask = job.approvals;
  if (ask?.reach === 'node') return '/v1/admin?tab=compliance#adm-cmp-approvals';
  if (ask?.reach === 'organism' && ask.organism) return `/v1/profile?tab=organisms&org=${encodeURIComponent(ask.organism)}&section=org-approvals-export`;
  return '/v1/profile?tab=dataWallet&section=dw-approvals';
}

/** Start the queue when this process may run it and is not already; answers at once. */
export function kickExports(deps: RunnerDeps): void {
  if (running.has(deps.config.nodeId)) return;
  void runQueue(deps).catch(err => logger.error('owner export: the queue stopped', { error: String(err) }));
}

async function runQueue(deps: RunnerDeps): Promise<void> {
  const { storage, config } = deps;
  if (running.has(config.nodeId)) return;
  // Marked before the first await, so a second kick in this process does not start another queue.
  running.set(config.nodeId, { id: '', abort: new AbortController() });
  if (!await takeHeldLease(storage, config, LEASE)) {
    running.delete(config.nodeId);
    return;
  }
  const mine = parkedOf(config.nodeId);
  try {
    // The turn each account was last served in, for this run of the queue (job-store.ts nextInTurn).
    const lastTurn = new Map<string, number>();
    for (let turn = 0; ; turn++) {
      const entries = await readQueue(storage, config.nodeId);
      // A paused job no longer in the queue was cancelled or its account erased, on any process: it stops.
      for (const run of [...mine.values()]) if (!entries.some(e => e.id === run.id)) stopParked(config.nodeId, run);
      // With MAX_PARKED builds paused, the turn goes to one of them, so no more builds wait in memory.
      const head = nextInTurn(mine.size >= MAX_PARKED ? entries.filter(e => mine.has(e.id)) : entries, lastTurn);
      if (!head) return;
      const paused = mine.get(head.id);
      if (paused) {
        lastTurn.set(head.ghii, turn);
        if (await resumeRun(deps, paused) === 'ended') await dequeue(storage, config.nodeId, head.id);
        continue;
      }
      const job = await readExportJob(storage, head.ghii, slotOfJobId(head.id));
      if (!job || job.id !== head.id || (job.state !== 'queued' && job.state !== 'running')) {
        await dequeue(storage, config.nodeId, head.id);
        continue;
      }
      if (job.state === 'running' && job.by && await holderAlive(storage, config, job.by)) {
        // Another live process writes it (a node of several processes that lost the lease meanwhile).
        return;
      }
      if (job.state === 'queued' && job.by && !sameProcess(job.by, thisProcess(config)) && await holderAlive(storage, config, job.by)) {
        // Yielded by another live process, which holds its paused build and resumes it.
        return;
      }
      lastTurn.set(head.ghii, turn);
      if (await runOne(deps, job) === 'ended') await dequeue(storage, config.nodeId, job.id);
    }
  } finally {
    // This process stops running the queue: its paused builds end, and their jobs go back to the queue.
    for (const run of [...mine.values()]) stopParked(config.nodeId, run, true);
    running.delete(config.nodeId);
    await releaseHeldLease(storage, config, LEASE);
  }
}

/** The end of the run's current turn: `yielded` when its build paused, `ended` when the job ended. */
function nextTurnEnd(run: JobRun): Promise<TurnEnd> {
  return new Promise<TurnEnd>(resolve => {
    run.endTurn = () => resolve('yielded');
    void run.work.then(() => resolve('ended'));
  });
}

async function runOne(deps: RunnerDeps, queued: ExportJob): Promise<TurnEnd> {
  const { storage, config } = deps;
  if (queued.attempts >= MAX_ATTEMPTS) {
    await finishFailed(deps, queued, 'The node stopped twice while this export was being written, so it was stopped. Start it again.');
    return 'ended';
  }
  const abort = new AbortController();
  running.set(config.nodeId, { id: queued.id, ghii: queued.ghii, abort });
  const job = await changeExportJob(storage, queued.ghii, queued.id, j => (j.state === 'queued' || j.state === 'running'
    ? { ...j, state: 'running', by: thisProcess(config), attempts: j.attempts + 1, started_at: new Date().toISOString(), progress: { part: 'account', bytes: 0 } }
    : UNCHANGED));
  if (!job || job.state !== 'running') return 'ended';
  changed(job.ghii);
  const run: JobRun = {
    id: job.id, ghii: job.ghii, abort, deadline: Date.now() + turnMs(config), lookedAt: 0,
    endTurn: () => {}, wake: null, released: false, work: Promise.resolve(),
  };
  // The build runs to its first await before nextTurnEnd is set; it reaches endTurn only after awaits.
  run.work = writeJob(deps, job, run)
    .catch((err: unknown) => { logger.error('owner export: the job stopped unexpectedly', { id: job.id, error: String(err) }); });
  return nextTurnEnd(run);
}

/** Give a paused build its next turn: it continues from the checkpoint where it paused. */
function resumeRun(deps: RunnerDeps, run: JobRun): Promise<TurnEnd> {
  const { config } = deps;
  parkedOf(config.nodeId).delete(run.id);
  running.set(config.nodeId, { id: run.id, ghii: run.ghii, abort: run.abort });
  run.deadline = Date.now() + turnMs(config);
  run.lookedAt = 0;
  const end = nextTurnEnd(run);
  const wake = run.wake;
  run.wake = null;
  wake?.();
  return end;
}

/** The error a paused build ends with when its job is no longer its to write. */
function stoppedAs(job: ExportJob | null): Error {
  return !job || job.state === 'cancelled' ? new ExportStopped('cancelled', 'The export was cancelled.') : new TurnReleased();
}

/**
 * The build's checkpoint. Past the turn's time limit, with another job in the queue, the job yields:
 * it is `queued` at the end of the queue, the runner takes the next turn, and this call returns when
 * the job's next turn comes. A job alone keeps running. Throws when the job was cancelled, its account
 * erased, or the process gives it back meanwhile.
 */
async function atTurn(deps: RunnerDeps, run: JobRun): Promise<void> {
  const { storage, config } = deps;
  const limit = turnMs(config);
  const now = Date.now();
  if (!limit || now < run.deadline || now - run.lookedAt < Math.min(LOOK_MS, limit)) return;
  run.lookedAt = now;
  if (!(await readQueue(storage, config.nodeId)).some(e => e.id !== run.id)) return;
  const me = thisProcess(config);
  const left = await changeExportJob(storage, run.ghii, run.id, j => (j.state === 'running' && sameProcess(j.by, me)
    ? { ...j, state: 'queued', turns: (j.turns ?? 0) + 1 } : UNCHANGED));
  if (left?.state !== 'queued') throw stoppedAs(left);
  await toBack(storage, config.nodeId, run.id);
  changed(run.ghii);
  const woken = new Promise<void>(resolve => { run.wake = resolve; });
  parkedOf(config.nodeId).set(run.id, run);
  run.endTurn();
  await woken;
  if (run.released) throw new TurnReleased();
  if (run.abort.signal.aborted) throw new ExportStopped('cancelled', 'The export was cancelled.');
  const back = await changeExportJob(storage, run.ghii, run.id, j => (j.state === 'queued' && sameProcess(j.by, me)
    ? { ...j, state: 'running' } : UNCHANGED));
  if (back?.state !== 'running' || !sameProcess(back.by, me)) throw stoppedAs(back);
  changed(run.ghii);
}

/** Write the job's files and finish it: ready, cancelled, failed, or given back to the queue. */
async function writeJob(deps: RunnerDeps, job: ExportJob, run: JobRun): Promise<void> {
  const { storage, config } = deps;
  const { abort } = run;
  let lastWrite = 0;
  const onProgress = (part: string, bytes: number): void => {
    const now = Date.now();
    if (now - lastWrite < PROGRESS_MS) return;
    lastWrite = now;
    void changeExportJob(storage, job.ghii, job.id, j => (j.state === 'running' ? { ...j, progress: { part, bytes } } : UNCHANGED))
      .then(j => {
        // A cancel written by another process ends this run at its next check.
        if (j?.state === 'cancelled') abort.abort();
        changed(job.ghii);
      })
      .catch(err => logger.warn('owner export: progress not written', { id: job.id, error: String(err) }));
  };
  const turn = (): Promise<void> => atTurn(deps, run);

  try {
    // The build writes where the folder was made, also when the setting changes meanwhile.
    const dir = await ensureExportFolder(config, job.folder, await exportRoots(storage, config));
    let approvals: ApprovalsExportResult | undefined;
    let built: Awaited<ReturnType<typeof buildExport>>;
    if (job.kind === 'approvals') {
      const made = await buildApprovalsExport(deps, job, abort.signal, onProgress, turn, dir);
      built = { volumes: made.volumes, written: {} };
      approvals = made.result;
    } else {
      built = await buildExport(deps, job, abort.signal, onProgress, turn, dir);
    }
    const { volumes, written } = built;
    const finished = new Date();
    const expires = new Date(finished.getTime() + config.exportKeepDays * 86_400_000);
    const done = await changeExportJob(storage, job.ghii, job.id, j => (j.state === 'running'
      ? {
        ...j, state: 'ready', volumes, finished_at: finished.toISOString(), expires_at: expires.toISOString(),
        progress: { part: 'done', bytes: volumes.reduce((s, v) => s + v.bytes, 0) }, written,
        ...(approvals ? { approvals_result: approvals, earlier: earlierWith(j, approvals, finished.toISOString()) } : {}),
      }
      : UNCHANGED));
    if (done?.state !== 'ready') {
      // Cancelled while the last volume was closed: nothing of it stays.
      await removeFiles(deps, job);
      return;
    }
    changed(job.ghii);
    if (approvals) {
      // An approvals export is no data subject request; the person is told it is ready, and which
      // one: their own, one organism's (by its name) or the whole server's.
      const ask = job.approvals;
      const place = ask?.organism ? (await storage.getOrganism(ask.organism))?.name ?? ask.organism : '';
      const which = ask?.reach === 'own' ? 'own' : place ? 'organism' : 'node';
      const title = which === 'own' ? 'Your approvals export is ready to download'
        : which === 'organism' ? `The approvals export of ${place} is ready to download`
          : 'The approvals export of the whole server is ready to download';
      await notify(storage, job.ghii, {
        type: 'approvals_export_ready', link: approvalsExportLink(job), title,
        body: `It has ${approvals.rows} rows. Download it within ${config.exportKeepDays} days; then the server removes it.`,
        i18n: {
          key: which === 'own' ? 'approvals_export_ready' : `approvals_export_ready_${which}`,
          vars: { rows: String(approvals.rows), days: String(config.exportKeepDays), ...(place ? { place } : {}) },
        },
      });
      return;
    }
    if (await recordComputerBackup(storage, config, job.requested_by)) return;
    await appendRequest(storage, config.nodeId, { kind: 'node' }, {
      kind: 'portability', subject: job.owner, receivedAt: job.requested_at, status: 'done', closedAt: finished.toISOString(),
      channel: 'node', auto: true, ...(job.by_operator ? { notes: 'Exported by the operator.' } : {}),
    }).catch(err => logger.warn('owner export: not logged as a data subject request', { owner: job.owner, error: String(err) }));
    const gb = (volumes.reduce((s, v) => s + v.bytes, 0) / 1e9).toFixed(2);
    await notify(storage, job.ghii, {
      type: 'owner_export_ready', link: '/v1/profile#dataWallet',
      title: 'Your data export is ready to download',
      body: `Size ${gb} GB. Download it on the Data Wallet page within ${config.exportKeepDays} days; then the server removes it.`,
      i18n: { key: 'owner_export_ready', vars: { files: String(volumes.length), gb, days: String(config.exportKeepDays) } },
    });
  } catch (err) {
    if (err instanceof TurnReleased) {
      // Not this process's to write any more: the folder stays for the runner that starts the job
      // again (it empties it first), and the run this process started is not counted against it.
      const me = thisProcess(config);
      await changeExportJob(storage, job.ghii, job.id, j => (j.state === 'queued' && sameProcess(j.by, me)
        ? { ...j, by: undefined, attempts: Math.max(0, j.attempts - 1) } : UNCHANGED))
        .catch(e => logger.warn('owner export: a yielded export was not given back', { id: job.id, error: String(e) }));
      logger.info('owner export: a yielded export was given back to the queue', { id: job.id });
      return;
    }
    await removeFiles(deps, job).catch(e => logger.warn('owner export: the stopped export\'s folder was not removed', { id: job.id, error: String(e) }));
    if (err instanceof ExportStopped && err.reason === 'cancelled') {
      const me = thisProcess(config);
      await changeExportJob(storage, job.ghii, job.id, j => (j.state === 'running' || j.state === 'cancelled' || (j.state === 'queued' && sameProcess(j.by, me))
        ? { ...j, state: 'cancelled', finished_at: new Date().toISOString(), progress: undefined } : UNCHANGED));
      changed(job.ghii);
      return;
    }
    logger.error('owner export: the export failed', { id: job.id, owner: job.owner, error: String(err) });
    await finishFailed(deps, job, err instanceof ExportStopped ? err.message : 'The export failed on the node. Try again; if it fails again, tell the operator.');
  }
}

/** Remove what the job wrote, in whichever export folder it was written. */
async function removeFiles({ storage, config }: RunnerDeps, job: ExportJob): Promise<void> {
  await removeExportFolder(config, job.folder, await exportRoots(storage, config));
}

async function finishFailed(deps: RunnerDeps, job: ExportJob, message: string): Promise<void> {
  const { storage } = deps;
  await removeFiles(deps, job).catch(e => logger.warn('owner export: the failed export\'s folder was not removed', { id: job.id, error: String(e) }));
  await changeExportJob(storage, job.ghii, job.id, j => ({ ...j, state: 'failed', error: message, finished_at: new Date().toISOString(), progress: undefined }));
  changed(job.ghii);
  if (job.kind === 'approvals') {
    await notify(storage, job.ghii, {
      type: 'approvals_export_failed', link: approvalsExportLink(job),
      title: 'Your approvals export stopped', body: message,
      i18n: { key: 'approvals_export_failed', vars: { reason: message } },
    });
    return;
  }
  await notify(storage, job.ghii, {
    type: 'owner_export_failed', link: '/v1/profile#dataWallet',
    title: 'Your data export stopped', body: message,
    i18n: { key: 'owner_export_failed', vars: { reason: message } },
  });
}

/**
 * Remove what has outlived its days: a ready export past `expires_at` (marked expired), and a folder
 * that no waiting, running or ready job names. Then start the queue, in case a job waits.
 */
export async function sweepExports(deps: RunnerDeps): Promise<number> {
  const { storage, config } = deps;
  let removed = 0;
  const now = Date.now();
  const roots = await exportRoots(storage, config);
  for (const folder of await listJobFolders(config, roots)) {
    const [owner, id] = folder.split('/');
    const ghii = (await storage.getGHIIByOwner(owner))?.ghii;
    const job = ghii ? await readExportJob(storage, ghii, slotOfJobId(id)) : null;
    // A yielded job is `queued`: its folder holds what it wrote so far, and stays.
    const live = !!job && job.id === id && (job.state === 'queued' || job.state === 'running' || job.state === 'ready');
    const expired = !!job && live && job.state === 'ready' && !!job.expires_at && Date.parse(job.expires_at) <= now;
    if (live && !expired) continue;
    try {
      await removeExportFolder(config, folder, roots);
    } catch (err) {
      logger.warn('owner export: an export was not removed; the next sweep tries again', { folder, error: String(err) });
      continue;
    }
    removed += 1;
    if (expired && ghii) {
      await changeExportJob(storage, ghii, id, j => (j.state === 'ready' ? { ...j, state: 'expired', volumes: [] } : UNCHANGED));
      changed(ghii);
    }
  }
  kickExports(deps);
  return removed;
}

/**
 * An account was erased: its running or yielded export stops, its queue entries go, and its folder
 * with every file in it is removed at once. The job record went with the account's service namespace.
 */
async function onErased(deps: RunnerDeps, owner: string): Promise<void> {
  const ghii = `${owner}@${deps.config.nodeId}`;
  const r = running.get(deps.config.nodeId);
  if (r?.ghii === ghii) r.abort.abort();
  for (const run of [...parkedOf(deps.config.nodeId).values()]) if (run.ghii === ghii) stopParked(deps.config.nodeId, run);
  for (const e of await readQueue(deps.storage, deps.config.nodeId)) {
    if (e.ghii === ghii) await dequeue(deps.storage, deps.config.nodeId, e.id);
  }
  await removeAccountFolder(deps.config, owner, await exportRoots(deps.storage, deps.config));
}

/** At boot: the hourly sweep (claimed by one process), and the queue once, so a job a stop left waits no longer. */
export function scheduleOwnerExports(deps: RunnerDeps): void {
  // The folder in use is recorded at each start, before the setting can change.
  exportRoots(deps.storage, deps.config).catch(err => logger.warn('owner export: the export folder was not recorded', { error: String(err) }));
  onAccountErasedEvent(evt => {
    if (evt.nodeId !== deps.config.nodeId) return;
    onErased(deps, evt.owner).catch(err => logger.warn('owner export: the erased account\'s export was not removed', { owner: evt.owner, error: String(err) }));
  });
  const sweep = claimedSweep(deps.storage, deps.config, 'owner-export', SWEEP_MS, () => {
    sweepExports(deps).catch(err => logger.warn('owner export sweep failed', { error: String(err) }));
  });
  setTimeout(sweep, 30_000);
  // process-local: nothing; each process ticks, and claimedSweep lets one of them run the sweep.
  setInterval(sweep, SWEEP_MS);
}
