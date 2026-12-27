/**
 * @file src/services/extension/schedules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Registering the schedules an extension's manifest declares, and saying WHOSE they are.
 *
 *   A manifest-declared schedule is built in four places — activate (services/extension/lifecycle.ts),
 *   redeploy (services/extension/internal/upsert.ts), package install (routes/instances/install.ts) and the
 *   admin install route — and all four built the record by hand. None of them stamped `ownerScope`,
 *   which cost every scheduled extension on aimeat.io: from 2026-08-15 the executor reads the owner
 *   off the JOB (services/schedule/extension-job.ts) rather than off the extension record, so a job
 *   with no ownerScope refuses before it starts. Every `@activate` job on the node failed with
 *   "has no owner scope" on every restart, and every cron-bearing one on every fire.
 *
 *   WHOSE A MANIFEST SCHEDULE IS. The installer's, always: the schedule comes from the extension's own
 *   manifest and is created by the act of installing it, so the responsible party is `installedBy` and
 *   nobody else. That is the value the executor used before it moved to the job record, and it is what
 *   is written here — as a GHII, because a schedule's ownerScope is a GHII everywhere else.
 *
 *   The stamp is not decoration: it is what the RUN-time owner fence compares. An extension deleted
 *   and reinstalled by a DIFFERENT owner leaves the old job behind, and the old job then names the old
 *   owner while the record names the new one — which is exactly the case the fence exists for, and
 *   exactly the case a fallback to `ext.installedBy` would wave through.
 * @structure
 *   - extensionJobOwnerScope() — the installer's GHII, from whatever form installedBy is in
 *   - registerExtensionSchedules() — build and store the manifest's jobs; replace or skip existing
 *   - backfillExtensionJobOwnerScope() — startup repair for jobs stored before the stamp existed
 * @usage
 *   await registerExtensionSchedules({ storage, config, scheduler }, ext, actor);
 *   await registerExtensionSchedules({ storage, config, scheduler }, ext, actor, { replace: true });
 * @version-history
 *   2026-12-27 — The limit is the installing account's own when the operator gave it one (consumer accounts phase 6).
 *   2026-12-23 — The count and the insert run in the order of the owner's other creates
 *     (schedule-record/load-limits.ts inScheduleCountOrder; security review portion 40, F-ce1de5bf43).
 *   2026-12-18 — registerExtensionSchedules adds the ids it leaves out at schedules.max_per_owner to
 *     `opts.refused`, so the activate answer names them (services/extension/lifecycle.ts).
 *   2026-12-18 — A manifest job past schedules.max_per_owner, counted with the owner's other schedules,
 *     is not registered and the log names the limit; the manifest builder checks each cron's interval
 *     (manifest-bounds.ts; F-e713dd366c).
 *   v1.0.0 — 2026-08-16 — Extracted from the four hand-built copies, with the ownerScope they all
 *     lacked. Adds the startup backfill, because an already-stored job is not re-created by a deploy.
 *   v1.0.1 — 2026-09-26 — The installer's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ExtensionRecord, ScheduledJobRecord } from '../../storage/interface.js';
import type { Scheduler } from '../scheduler.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { inScheduleCountOrder } from '../schedule-record/load-limits.js';
import { limitsFor } from '../quota-record/own-limits.js';

export interface ExtensionScheduleDeps {
    storage: Storage;
    config: AimeatConfig;
    /** Absent on a door with no scheduler wired; then nothing is registered. */
    scheduler?: Scheduler | null;
}

/**
 * The owner scope a manifest-declared job carries: the installer's GHII on this node.
 *
 * `installedBy` is a bare owner name on every door that writes it today, but one route stores
 * `req.auth!.sub`, so the bare name is taken rather than assumed. Returns '' when there is nothing to
 * derive, which the caller must treat as "do not stamp a wrong owner".
 */
export function extensionJobOwnerScope(installedBy: string | undefined, nodeId: string): string {
    const bare = localAccountName(installedBy ?? '');
    return bare ? `${bare}@${nodeId}` : '';
}

/** The scheduled-job id a manifest schedule gets. Stable: activate, redeploy and install all reuse it. */
export function extensionJobId(extensionName: string, scheduleId: string): string {
    return `ext:${extensionName}:${scheduleId}`;
}

/**
 * Did this job come from an extension's manifest, or did the owner create it?
 *
 * The id says so: a manifest job is addressed `ext:<extension>:<schedule>` and an owner-created one
 * gets a UUID (services/schedule/write.ts). The distinction is what the schedules view is built on —
 * a manifest job is shown as a fact about the extension, an owner's own schedule is shown with the
 * controls that edit it — and the two used to be told apart by ownerScope, which stopped separating
 * anything the moment a manifest job started carrying one.
 */
export function isManifestDeclaredJob(job: { id: string; type?: string }): boolean {
    return job.type === 'extension' && job.id.startsWith('ext:');
}

/**
 * Register the schedules an extension's manifest declares.
 *
 * `replace: true` drops the extension's existing jobs first — what a redeploy needs, because the new
 * manifest's schedules are the whole truth about its clock. Without it an id that already exists is
 * left alone, which is what activation and package install need: they must not restart a job that has
 * been running.
 *
 * Returns how many jobs were created.
 */
export async function registerExtensionSchedules(
    deps: ExtensionScheduleDeps,
    ext: ExtensionRecord,
    actor: string,
    /** `refused`: the ids of the manifest schedules left out at schedules.max_per_owner are added to it,
     *  so the code path that switched the extension on can say so (scheduleLimitWarning). */
    opts: { replace?: boolean; refused?: string[] } = {},
): Promise<number> {
    const { storage, config, scheduler } = deps;
    if (!scheduler) return 0;

    if (opts.replace) {
        const existing = await storage.listScheduledJobs({ extensionName: ext.name });
        for (const job of existing) {
            // ONLY the manifest's own. The listing returns every job pointing at this extension,
            // and the owner's own schedules point at it too — they name one of its actions, which
            // is the whole reason to make one. Deleting those here meant an extension update
            // silently took away work the owner had set up, with nothing said and no way back:
            // the manifest is republished, the owner's schedules are not. A nightly sweep created
            // in the morning was gone by the next version of the extension it called.
            if (!isManifestDeclaredJob(job)) continue;
            scheduler.removeJob(job.id);
            await storage.deleteScheduledJob(job.id);
        }
    }

    const schedules = (ext.config?.__schedules as Array<Record<string, unknown>> | undefined) ?? [];
    if (schedules.length === 0) return 0;

    const ownerScope = extensionJobOwnerScope(ext.installedBy, config.nodeId);
    if (!ownerScope) {
        // An unattended run has no owner to be, so a job that cannot name one would only fail later.
        logger.error(`Extension "${ext.name}" has no installer — its ${schedules.length} manifest schedules were NOT registered`);
        return 0;
    }
    // Counted and stored in the order of the owner's other creates, so two at once do not both pass.
    return inScheduleCountOrder(storage, config, ownerScope, () => storeManifestSchedules(storage, config, scheduler, ext, actor, schedules, ownerScope, opts));
}

/** Store and arm the manifest's jobs that do not exist yet, up to the owner's limit. Answers how many. */
async function storeManifestSchedules(
    storage: Storage, config: AimeatConfig, scheduler: Scheduler, ext: ExtensionRecord, actor: string,
    schedules: Array<Record<string, unknown>>, ownerScope: string, opts: { replace?: boolean; refused?: string[] },
): Promise<number> {
    // schedules.max_per_owner counts every schedule under the owner's scope, these included, as a
    // schedule made on POST /v1/schedules counts (services/schedule-record/load-limits.ts; F-e713dd366c).
    // The manifest builder refused one manifest past it; here the owner's other schedules count too.
    // A job past it is not registered, and the log names the limit; a job that exists stays.
    const max = (await limitsFor({ storage, config }, ownerScope)).scheduleMaxPerOwner;
    let held = max ? (await storage.listScheduledJobs({ ownerScope })).length : 0;
    let created = 0;
    for (const sched of schedules) {
        const jobId = extensionJobId(ext.name, sched.id as string);
        if (!opts.replace && await storage.getScheduledJob(jobId)) continue;
        if (max && held >= max) {
            logger.error(`Extension "${ext.name}": schedule "${String(sched.id)}" was NOT registered: its owner keeps ${held} schedules, `
                + `the most one owner may keep on this node (schedules.max_per_owner).`, { ownerScope });
            opts.refused?.push(String(sched.id));
            continue;
        }
        held++;
        const now = new Date().toISOString();
        const jobRecord: ScheduledJobRecord = {
            id: jobId,
            name: (sched.description as string) ?? `${ext.name}/${sched.id as string}`,
            type: 'extension',
            extensionName: ext.name,
            actionId: sched.action as string,
            cron: sched.cron as string,
            enabled: true,
            input: (sched.input as Record<string, unknown>) ?? undefined,
            // The record carries an IANA zone and the scheduler hands it to croner, but this
            // builder never read it, so a manifest schedule ran in UTC whatever it asked for and
            // "every morning at seven" was seven in London. The workaround for the deletion bug
            // was to move owner schedules INTO the manifest, which walked straight into this.
            ...(typeof sched.timezone === 'string' && sched.timezone ? { timezone: sched.timezone } : {}),
            // Whose it is, and what the run-time owner fence compares. See the file header.
            ownerScope,
            createdBy: actor,
            createdAt: now,
            updatedAt: now,
        };
        await storage.createScheduledJob(jobRecord);
        scheduler.addJob(jobRecord);
        created++;
        logger.info(`Registered scheduled job: ${jobId}`, { cron: jobRecord.cron, ownerScope });
    }
    return created;
}

/**
 * Stamp the missing owner scope onto extension jobs stored before it was written.
 *
 * A deploy does not fix these on its own: activation and install skip an id that already exists, so a
 * job created by the old code keeps its old shape until somebody rewrites it. Runs at startup BEFORE
 * the scheduler starts, so the first `@activate` wave after a restart already has what it needs.
 *
 * The extension record is the only place the answer can come from, and it is the same answer the
 * executor itself used until 2026-08-15. A job whose extension is gone is left alone: it names nobody,
 * and it would refuse for the better reason a moment later anyway.
 */
export async function backfillExtensionJobOwnerScope(config: AimeatConfig, storage: Storage): Promise<number> {
    const jobs = await storage.listScheduledJobs({ type: 'extension' });
    let repaired = 0;
    let orphaned = 0;
    for (const job of jobs) {
        if (job.ownerScope || !job.extensionName) continue;
        const ext = await storage.getExtension(job.extensionName);
        const ownerScope = extensionJobOwnerScope(ext?.installedBy, config.nodeId);
        if (!ownerScope) { orphaned++; continue; }
        await storage.updateScheduledJob(job.id, { ownerScope, updatedAt: new Date().toISOString() });
        repaired++;
    }
    if (repaired > 0) logger.info(`Stamped owner scope onto ${repaired} extension scheduled jobs`);
    if (orphaned > 0) {
        // These keep refusing, and the log says why rather than leaving the same line to repeat on
        // every fire: there is no installer to name, because the extension is gone or never had one.
        logger.warn(`${orphaned} extension scheduled jobs have no installer to name — they will refuse until their extension is reinstalled`);
    }
    return repaired;
}
