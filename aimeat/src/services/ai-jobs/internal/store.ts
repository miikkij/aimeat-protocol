/**
 * @file src/services/ai-jobs/internal/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an AI job lives, and — the part that matters — where it stops living.
 *
 *   A LIVE job (`queued` / `running`) is one memory record at `ai.jobs.<id>` in the owner's
 *   namespace. On reaching a terminal state it is FOLDED into `ai.jobs.log.<YYYY-MM-DD>`, an array
 *   of finished-job summaries, and the live key is DELETED.
 *
 *   That is not tidiness, it is the difference between a feature that works and one that stops the
 *   node. A principal holds 1000 memory keys by default (`AIMEAT_MEMORY_MAX_KEYS`, config.ts), and
 *   the house rule is that if `keys_per_day × 365` exceeds 1000 the shape is wrong. A tool called a
 *   few times an hour fills the ceiling in weeks. `workflows.run.<id>.<runId>` has exactly this
 *   defect today, which is why it is specified here rather than discovered later.
 *
 *   The per-day log record is itself bounded: a memory value may hold 1024 kB, so a day that
 *   overflows drops its OLDEST entries and says so in the log. A silent truncation would read as
 *   "everything is here" when it is not.
 * @structure liveKey · logKeyFor · readJob · writeJob · deleteJob · listLiveJobs · foldIntoLog · foldInTurn ·
 *   findInLogs · pruneLogs · readActiveIndex · addToActiveIndex · removeFromActiveIndex · claimActiveEntry
 * @usage import { writeJob, foldIntoLog } from './store.js';
 * @version-history
 *   2026-12-23 -- The changes of the live index and of one day log wait for each other in this process
 *     (serialByKey). More than ten jobs starting or ending together used up the attempts of the
 *     conditional write, and a start answered 500 with its queue place taken (security review portion 33).
 *     foldIntoLog writes no day log for an account erased meanwhile (change prover, portion 40).
 *   v1.4.0 -- 2026-12-22 -- A job in an agent's or ecosystem app's namespace is started by that principal,
 *     whatever its record says, and a finished job read from a day log belongs to the namespace that
 *     holds the log (security review portion 33, F-c71e16ab30).
 *   v1.3.0 -- 2026-12-22 -- A live job read from storage belongs to the account whose namespace holds it,
 *     whatever its `owner` field says (security review portion 31, u004 lead).
 *   v1.2.0 -- 2026-11-04 -- The node-wide index is changed on its version (two concurrent starts lost an
 *     entry before), each entry names the process that runs the job (`by`), and claimActiveEntry takes a
 *     job over from a process that is gone (codebase analysis 2026-11-03, item HA 2.5).
 *   v1.1.0 — 2026-10-19 — foldIntoLog appends to the day record on its version (updateRecord)
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.0.0 — 2026-08-31 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { serialByKey } from '../../../utils/serial-by-key.js';
import { sameProcess, type ProcessRef } from '../../process-lease.js';
import { localAccountName, localAccountOf } from '../../../utils/gaii.js';
import { madeAfter, recordIssuedAt } from '../../../auth/credential-age.js';
import type { AiJobRecord, AiJobLogEntry, AiJobStartedBy } from '../types.js';

export const AI_JOB_KEY_PREFIX = 'ai.jobs.';
export const AI_JOB_LOG_PREFIX = 'ai.jobs.log.';

/** Headroom under the 1024 kB per-value ceiling, so a day's log leaves room for its own growth. */
const LOG_MAX_BYTES = 900_000;

export const liveKey = (jobId: string): string => `${AI_JOB_KEY_PREFIX}${jobId}`;
export const logKeyFor = (day: string): string => `${AI_JOB_LOG_PREFIX}${day}`;
export const dayOf = (iso: string): string => iso.slice(0, 10);

const systemGhiiFor = (nodeId: string): string => `system@${nodeId}`;
/** One key naming every live job on the node, so a restart can find what the dead process left
 *  running without walking every owner's namespace. Mirrors the workflow engine's active-run index. */
const ACTIVE_INDEX_KEY = 'ai.jobs.active';

async function upsert(
    storage: Storage, gaii: string, key: string, value: unknown, tags: string[],
): Promise<void> {
    const existing = await storage.getMemory(gaii, key);
    const now = new Date().toISOString();
    await storage.setMemory({
        key, ownerGaii: gaii, value, visibility: 'private', tags, ttlHours: null,
        version: existing ? existing.version + 1 : 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
    });
}

// ── the live record ───────────────────────────────────────────────────────────

/** The roles that read, write or pay as the owner. No agent or ecosystem app holds one. */
const OWNER_ROLES: readonly string[] = ['owner', 'app', 'operator'];

/**
 * Who started a job that is kept in an agent's or an ecosystem app's own namespace: that principal, and
 * nobody else, because POST /v1/ai/jobs stores a job there only for it. The stored starter keeps its
 * scopes (run-gate.ts cuts an agent's to what it holds now); a starter that names anyone else, or none,
 * becomes the principal with ai:use alone.
 */
function starterOfNamespace(stored: AiJobStartedBy | undefined, principal: string): AiJobStartedBy {
    const role = principal.startsWith('eco:') ? 'ecosystem' : 'agent';
    const own = stored && typeof stored === 'object' && stored.principal === principal && Array.isArray(stored.scopes) ? stored : null;
    const roles = own && Array.isArray(own.roles) ? own.roles.filter(r => !OWNER_ROLES.includes(r)) : [];
    return {
        principal, owner: localAccountName(principal),
        roles: roles.includes(role) ? roles : [...roles, role],
        scopes: own ? [...own.scopes] : ['ai:use'],
        ...(own?.via ? { via: own.via } : {}), ...(own?.federated ? { federated: true } : {}),
    };
}

/**
 * The job as the namespace that holds it says: its owner is that account and its id the one in the
 * key. The account holder may write the record through a memory route, and a restart runs the job from
 * it, so an `owner` naming another account would spend that account's key and write its records. In an
 * agent's or ecosystem app's namespace the starter is that principal and nothing wider (starterOfNamespace),
 * and `read_as`, which only an extension's job in the owner's namespace has, is left out: until 2026-12-22
 * the principal could write the record itself (utils/reserved-keys.ts isAiJobRecordKey refuses it now).
 */
function ofNamespace<T extends AiJobRecord | AiJobLogEntry>(value: T, namespace: string, jobId: string): T {
    const job = { ...value, owner: namespace, id: jobId };
    if (!namespace.includes('#')) return job;
    delete job.read_as;
    job.started_by = starterOfNamespace(value.started_by, namespace);
    return job;
}

export async function readJob(storage: Storage, ownerGhii: string, jobId: string): Promise<AiJobRecord | null> {
    const value = (await storage.getMemory(ownerGhii, liveKey(jobId)))?.value as AiJobRecord | undefined;
    return value && typeof value === 'object' ? ofNamespace(value, ownerGhii, jobId) : null;
}

export async function writeJob(storage: Storage, job: AiJobRecord): Promise<void> {
    await upsert(storage, job.owner, liveKey(job.id), job, ['ai', 'ai-job']);
}

export async function deleteJob(storage: Storage, ownerGhii: string, jobId: string): Promise<void> {
    await storage.deleteMemory(ownerGhii, liveKey(jobId));
}

/**
 * Every live job in one owner's namespace. The log records share the `ai.jobs.` prefix, so they are
 * filtered out by name rather than by hoping the listing is exact.
 */
export async function listLiveJobs(storage: Storage, ownerGhii: string): Promise<AiJobRecord[]> {
    const records = await storage.listMemory(ownerGhii, { prefix: AI_JOB_KEY_PREFIX });
    return records
        .filter(r => !r.key.startsWith(AI_JOB_LOG_PREFIX))
        .filter(r => { const v = r.value as AiJobRecord | null; return !!v && typeof v.id === 'string' && typeof v.state === 'string'; })
        .map(r => ofNamespace(r.value as AiJobRecord, ownerGhii, r.key.slice(AI_JOB_KEY_PREFIX.length)));
}

// ── the fold ──────────────────────────────────────────────────────────────────

/** Strip what the log does not keep. The answer is at `result_key`; the prompt that asked for it can
 *  be a megabyte, and a day of megabytes does not fit in one record. */
function summarise(job: AiJobRecord): AiJobLogEntry {
    const rest = { ...job } as Partial<AiJobRecord>;
    delete rest.prompt;
    delete rest.input_keys;
    delete rest.system_prompt;
    return rest as AiJobLogEntry;
}

/**
 * Fold a finished job into its day's log and delete the live key. THE live key must go: see the
 * file header for what a key per run costs.
 *
 * The fold happens first and the delete second. In the other order a crash between them loses the
 * job entirely; in this one it leaves a live record that the next restart reconciles, which is a
 * duplicate rather than a hole.
 *
 * Answers false, and leaves nothing behind, when the job's account was erased while the job ended: the
 * erasure deleted its records, and a day log written after it would be kept under the erased name.
 */
export async function foldIntoLog(storage: Storage, job: AiJobRecord): Promise<boolean> {
    const day = dayOf(job.finished_at ?? new Date().toISOString());
    const key = logKeyFor(day);
    const entry = summarise(job);

    // On the day record's version, so a job folded in meanwhile stays.
    let dropped = 0;
    let erased = false;
    const isErased = async (): Promise<boolean> => !!await accountGone(storage, job).catch((err: unknown) => {
        logger.warn('[ai-jobs] whether the account still exists could not be read; the job is logged', { jobId: job.id, error: String(err) });
        return null;
    });
    await updateRecord(storage, job.owner, key,
        (v) => (Array.isArray(v) ? [...(v as AiJobLogEntry[])] : []),
        async (entries) => {
            erased = await isErased();
            if (erased) return UNCHANGED;
            entries.push(entry);
            // Bound the day. Oldest first out, and SAID OUT LOUD: a cap nobody is told about reads
            // as "everything is here".
            dropped = 0;
            while (entries.length > 1 && Buffer.byteLength(JSON.stringify(entries), 'utf8') > LOG_MAX_BYTES) {
                entries.shift();
                dropped++;
            }
            return entries;
        },
        { tag: 'ai', tags: ['ai', 'ai-job-log'], visibility: 'private' });
    if (erased) return false;
    // The erasure can be stored between the question and the write: what this job wrote goes again.
    if (await isErased()) {
        await takeOutOfLog(storage, job, key);
        return false;
    }
    if (dropped > 0) {
        logger.warn(`[ai-jobs] ${key} is full: dropped ${dropped} of the oldest entries to stay under the per-value ceiling`, {
            owner: job.owner, day,
        });
    }

    await deleteJob(storage, job.owner, job.id);
    return true;
}

/**
 * foldIntoLog, one job of an account at a time in this process: many jobs that end together would use up
 * the attempts of the day record's update. What the node itself calls when a job ends.
 */
export function foldInTurn(storage: Storage, job: AiJobRecord): Promise<boolean> {
    return serialByKey(`ai-job-log ${job.owner}`, () => foldIntoLog(storage, job));
}

/** Take one job's entry out of a day log, and the log itself when nothing else is in it. */
async function takeOutOfLog(storage: Storage, job: AiJobRecord, key: string): Promise<void> {
    const left = await updateRecord<AiJobLogEntry[]>(storage, job.owner, key, (v) => (Array.isArray(v) ? v as AiJobLogEntry[] : []),
        (entries) => (entries.some(e => e?.id === job.id) ? entries.filter(e => e?.id !== job.id) : UNCHANGED),
        { tag: 'ai', tags: ['ai', 'ai-job-log'], visibility: 'private' });
    if (!left.length) await storage.deleteMemory(job.owner, key);
}

/**
 * Why the job's account no longer acts, or null while it does. Two kinds of positive evidence, never
 * the absence of a read alone: no account holds the name AND the job's own stored record is gone
 * (services/owner/erasure.ts deletes both), or the account that holds the name now was made after the
 * job was queued, so the job was left by a previous holder of the released name.
 */
export async function accountGone(storage: Storage, job: AiJobRecord): Promise<string | null> {
    const name = localAccountOf(job.owner);
    if (!name) return null;
    const account = await storage.getOwner(name);
    if (account) {
        return madeAfter(account.createdAt, recordIssuedAt(job.queued_at))
            ? `the account "${name}" was registered after this job was queued, by a new holder of the name`
            : null;
    }
    return await readJob(storage, job.owner, job.id) ? null : `the account "${name}" was erased`;
}

/** Find a finished job by id across the retained day logs (newest day first). */
export async function findInLogs(storage: Storage, ownerGhii: string, jobId: string): Promise<AiJobLogEntry | null> {
    const records = await storage.listMemory(ownerGhii, { prefix: AI_JOB_LOG_PREFIX });
    const days = records.sort((a, b) => b.key.localeCompare(a.key));
    for (const rec of days) {
        const entries = Array.isArray(rec.value) ? (rec.value as AiJobLogEntry[]) : [];
        const hit = entries.find(e => e && e.id === jobId);
        if (hit) return ofNamespace(hit, ownerGhii, jobId);
    }
    return null;
}

/** Every finished job in the retained logs, newest first. */
export async function listLogged(storage: Storage, ownerGhii: string): Promise<AiJobLogEntry[]> {
    const records = await storage.listMemory(ownerGhii, { prefix: AI_JOB_LOG_PREFIX });
    const out: AiJobLogEntry[] = [];
    for (const rec of records.sort((a, b) => b.key.localeCompare(a.key))) {
        const entries = Array.isArray(rec.value) ? (rec.value as AiJobLogEntry[]) : [];
        for (let i = entries.length - 1; i >= 0; i--) if (entries[i]) out.push(ofNamespace(entries[i], ownerGhii, entries[i].id));
    }
    return out;
}

/** Drop day logs older than the retention window. Returns how many records were removed. */
export async function pruneLogs(storage: Storage, ownerGhii: string, retentionDays: number): Promise<number> {
    const cutoff = new Date(Date.now() - Math.max(1, retentionDays) * 86_400_000).toISOString().slice(0, 10);
    const records = await storage.listMemory(ownerGhii, { prefix: AI_JOB_LOG_PREFIX });
    let removed = 0;
    for (const rec of records) {
        const day = rec.key.slice(AI_JOB_LOG_PREFIX.length);
        if (day < cutoff) {
            await storage.deleteMemory(ownerGhii, rec.key);
            removed++;
        }
    }
    return removed;
}

// ── the node-wide live index (restart reconciliation reads this) ───────────────

/** A live job on the node, and the process that runs it (`by`; none on an entry written before
 *  2026-11-04, which counts as held by no live process). */
export interface ActiveJobRef { jobId: string; ownerGhii: string; by?: ProcessRef }

function parseIndex(v: unknown): ActiveJobRef[] {
    return Array.isArray(v) ? (v as ActiveJobRef[]).filter(e => e && typeof e.jobId === 'string' && typeof e.ownerGhii === 'string') : [];
}

export async function readActiveIndex(storage: Storage, nodeId: string): Promise<ActiveJobRef[]> {
    const rec = await storage.getMemory(systemGhiiFor(nodeId), ACTIVE_INDEX_KEY);
    return parseIndex(rec?.value);
}

/** Change the index on its version, so two processes writing it keep each other's entries, and one at a
 *  time in this process, so many jobs starting together do not use up the attempts. */
async function changeActiveIndex(
    storage: Storage, nodeId: string, change: (entries: ActiveJobRef[]) => ActiveJobRef[] | typeof UNCHANGED,
): Promise<void> {
    await serialByKey(`ai-job-index ${nodeId}`, () => updateRecord(storage, systemGhiiFor(nodeId), ACTIVE_INDEX_KEY, parseIndex, change,
        { tag: 'ai-job-index', tags: ['ai', 'ai-job-index'] }));
}

export async function addToActiveIndex(storage: Storage, nodeId: string, ref: ActiveJobRef): Promise<void> {
    await changeActiveIndex(storage, nodeId, entries => entries.some(e => e.jobId === ref.jobId) ? UNCHANGED : [...entries, ref]);
}

export async function removeFromActiveIndex(storage: Storage, nodeId: string, jobId: string): Promise<void> {
    await changeActiveIndex(storage, nodeId, entries => entries.some(e => e.jobId === jobId) ? entries.filter(e => e.jobId !== jobId) : UNCHANGED);
}

/**
 * Take a live job over for `next`: true when the entry still named the holder `seen` (or no holder,
 * when `seen` is undefined) and now names `next`. Of two processes taking the same job over, one wins.
 */
export async function claimActiveEntry(
    storage: Storage, nodeId: string, jobId: string, seen: ProcessRef | undefined, next: ProcessRef,
): Promise<boolean> {
    let won = false;
    await changeActiveIndex(storage, nodeId, entries => {
        won = false;
        const at = entries.findIndex(e => e.jobId === jobId);
        if (at < 0) return UNCHANGED;
        const by = entries[at].by;
        if (seen ? !sameProcess(by, seen) : !!by) return UNCHANGED;
        won = true;
        return entries.map((e, i) => i === at ? { ...e, by: next } : e);
    });
    return won;
}
