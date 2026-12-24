/**
 * @file src/services/datapackage/producer-zone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The schedule a data package's producer runs on, with the time zone its cron is read in.
 *   A version's descriptor keeps the cron alone, and a cron read in the server's zone puts a run of
 *   "07:30 in Helsinki" two or three hours late, so a package that was published on time was called late.
 *   The zone is on the producer itself: the trigger of the workflow, or the schedule of the extension
 *   action. A publish records what this answers on the package's pointer (./version-audience.ts), and the
 *   freshness read (./freshness-read.ts) asks it for a package whose pointer has no schedule recorded.
 *
 *   A producer that is gone, or that is not the package owner's, leaves the recorded cron with no zone,
 *   which is read in the server's, as a schedule saved without a zone runs.
 * @structure PackageSchedule · scheduleOf · producerSchedule
 * @usage const s = await producerSchedule(storage, ownerGhii, { kind: 'workflow', ref: 'daily/publish', schedule: '30 7 * * *' });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { readWorkflow } from '../workflow/def-versions.js';
import type { Descriptor } from './contract.js';

/** When a producer runs: its cron, and the zone the cron is read in. No zone: the server's. */
export interface PackageSchedule {
    cron: string;
    timezone?: string;
}

/** The cron and the zone of a stored schedule, or null when it has no cron that is text. */
export function scheduleOf(s: { cron?: unknown; timezone?: unknown } | null | undefined): PackageSchedule | null {
    if (typeof s?.cron !== 'string' || !s.cron) return null;
    return { cron: s.cron, ...(typeof s.timezone === 'string' && s.timezone ? { timezone: s.timezone } : {}) };
}

/**
 * The schedule of the producer that made a version, as the producer has it now, or null when it runs on
 * none. `producer` is what the version recorded: `ref` is `<workflow id>/<step id>` for a workflow and the
 * schedule's id for an extension action the scheduler ran.
 */
export async function producerSchedule(
    storage: Pick<Storage, 'getMemory' | 'getScheduledJob'>, ownerGhii: string,
    producer: Pick<Descriptor['aimeat']['producer'], 'kind' | 'ref' | 'schedule'> | undefined,
): Promise<PackageSchedule | null> {
    if (!producer?.schedule) return null;
    if (producer.kind === 'workflow' && producer.ref) {
        const trigger = (await readWorkflow(storage as Storage, ownerGhii, producer.ref.split('/')[0]))?.def?.trigger;
        if (trigger) return trigger.kind === 'schedule' ? scheduleOf(trigger) : null;
    }
    if (producer.kind === 'extension' && producer.ref) {
        const job = await storage.getScheduledJob(producer.ref);
        if (job && job.ownerScope === ownerGhii) return scheduleOf(job);
    }
    return scheduleOf({ cron: producer.schedule });
}
