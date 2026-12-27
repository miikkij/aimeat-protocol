/**
 * @file src/services/datapackage/internal/producer-zone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The schedule a data package's producer runs on, with the time zone its cron is read in,
 *   asked of the producer itself: the trigger of the workflow, the schedule of the extension action, or
 *   the data product's definition. A version's descriptor keeps the cron alone and stays as it was for
 *   as long as the rows do, so it says neither the zone nor what the schedule is now.
 *
 *   The freshness read (./freshness-read.ts) asks here at every read, so a changed schedule shows on the
 *   package at once. A publish records the answer and the producer on the package's pointer
 *   (./version-audience.ts). The recorded schedule does two things: it is the promise when the producer
 *   is gone, and it tells the read that the schedule changed after the last run (scheduleChange), so a
 *   weekly package that becomes a daily one is due from the change on and is not late because of it.
 *
 *   A producer that is not the package owner's counts as gone. A cron with no zone is read in the
 *   server's, as a schedule saved without a zone runs.
 * @structure PackageSchedule · scheduleOf · PackageProducer · LiveProducer · liveProducer · productSchedule ·
 *   publishedSchedule · scheduleChange
 * @usage const live = await liveProducer(storage, ownerGhii, { kind: 'workflow', ref: 'daily/publish' });
 * @version-history
 *   v2.0.0 — 2026-12-24 — The live producer is asked at every read, with when its schedule changed; data
 *     products are asked here too.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import { readWorkflow } from '../../workflow-record/def-versions.js';
import { asDefinition, DATAPRODUCT_KEY_PREFIX, runsOnChange, type DataProductDefinition } from '../../dataproduct-record/definition.js';
import { dailyCron, zoneOf } from '../../dataproduct-record/history-clock.js';
import type { Descriptor } from '../../datapackage-record/contract.js';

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

/** What a version records of its producer. `ref` is `<workflow id>/<step id>`, the id of the extension
 *  action's schedule, or the memory key of the data product's definition. */
export type PackageProducer = Pick<Descriptor['aimeat']['producer'], 'kind' | 'ref' | 'schedule'>;

/** A producer as it is now. */
export interface LiveProducer {
    /** Null: it runs on no clock. */
    schedule: PackageSchedule | null;
    /** The newest time its schedule can have changed: the last save of what holds it. */
    changedAt?: string;
    /** When its newest run began, for a schedule whose runs count as saves too. */
    ranAt?: number;
}

/** The clock of a data product: its own schedule, or the daily run a history gets when it names none. */
export async function productSchedule(storage: Storage, ownerGhii: string, def: DataProductDefinition): Promise<PackageSchedule | null> {
    const own = scheduleOf(def.schedule);
    if (own) return own;
    return def.history && !runsOnChange(def) ? { cron: dailyCron(def.name), timezone: await zoneOf({ storage }, ownerGhii, def) } : null;
}

/** The producer as it is now, or null when it is gone, is another account's, or is of a kind with no schedule of its own. */
export async function liveProducer(storage: Storage, ownerGhii: string, producer: PackageProducer | undefined): Promise<LiveProducer | null> {
    if (!producer?.ref) return null;
    if (producer.kind === 'workflow') {
        const def = (await readWorkflow(storage, ownerGhii, producer.ref.split('/')[0]))?.def;
        return def?.trigger ? { schedule: def.trigger.kind === 'schedule' ? scheduleOf(def.trigger) : null, changedAt: def.updatedAt } : null;
    }
    if (producer.kind === 'extension') {
        const job = await storage.getScheduledJob(producer.ref);
        if (!job || job.ownerScope !== ownerGhii) return null;
        // The scheduler writes the job after each run, so its last save is the change only until it runs.
        const ranAt = job.lastRunAt ? Date.parse(job.lastRunAt) - (job.lastRunDurationMs ?? 0) : undefined;
        return { schedule: scheduleOf(job), changedAt: job.updatedAt, ...(ranAt !== undefined ? { ranAt } : {}) };
    }
    if (producer.kind === 'dataproduct' && producer.ref.startsWith(DATAPRODUCT_KEY_PREFIX)) {
        const def = asDefinition((await storage.getMemory(ownerGhii, producer.ref))?.value);
        return def ? { schedule: await productSchedule(storage, ownerGhii, def), changedAt: def.updatedAt } : null;
    }
    return null;
}

/** The schedule a publish records: the producer's as it is now, else the cron the run itself named. */
export async function publishedSchedule(storage: Storage, ownerGhii: string, producer: PackageProducer): Promise<PackageSchedule | null> {
    const live = await liveProducer(storage, ownerGhii, producer);
    return live ? live.schedule : scheduleOf({ cron: producer.schedule });
}

/**
 * The change of a producer's schedule after the package's last success, or undefined when there is none
 * to count from: the schedule is the `recorded` one, or a run of the new schedule began and published
 * nothing, which the package is judged by as by any missed run.
 */
export function scheduleChange(
    live: LiveProducer, recorded: PackageSchedule | null, lastSuccessAt: string | null,
): { at: string; from: PackageSchedule | null } | undefined {
    const now = live.schedule;
    if (!live.changedAt || !lastSuccessAt || (now?.cron === recorded?.cron && now?.timezone === recorded?.timezone)) return undefined;
    if (live.ranAt !== undefined && live.ranAt > Date.parse(lastSuccessAt)) return undefined;
    return { at: live.changedAt, from: recorded };
}
