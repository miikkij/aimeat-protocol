/**
 * @file src/services/datapackage/freshness-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The inputs of freshnessOf() (./freshness.ts) for one stored package, read once: the
 *   pointer's last successful run and recorded failure, the data product definition's schedule and
 *   last run when a product builds the package, the live producer's schedule otherwise,
 *   and the freshness of each source package of a product (plan doc-mvwxcas3dom3, D6.1, D9.9).
 *
 *   A SOURCE IS READ ONLY WHEN ITS STATE TELLS NOTHING NEW. A source package of the same owner, or a
 *   public one, is read; a non-public package of another account is left out, because its freshness is
 *   that account's to show. Sources are read two levels deep, each package once.
 * @structure packageFreshness · PackageFreshnessOpts · FreshnessDeps · withLiveSchedules
 * @usage const f = await packageFreshness({ storage, config }, ownerGhii, name, { pointer });
 * @version-history
 *   2026-12-30 — The descriptor is read by ../datapackage-record/stored-files.ts, and a package whose freshness
 *     cannot be read keeps the schedule its manifest states, so it does not stop the listing (security review
 *     portion 98, V2-5).
 *   2026-12-24 — The producer is asked for its schedule at every read (./producer-zone.ts), so a changed
 *     schedule shows on the package at once and counts from the change.
 *   2026-12-24 — A producer's cron is read in the time zone the producer runs in (./producer-zone.ts), not in
 *     the server's, which called a package published on time late.
 *   2026-12-23 — A product with a history and no clock of its own promises its daily run, so a reader sees
 *     when the collecting has stopped.
 *   2026-12-22 — A product's failed run is told with its code, never with the error's own words, which
 *     can name a private source of the owner.
 *   2026-12-14 — A product's source package is left out of its freshness when the service recorded it
 *     withdrawn, not only when its pointer says so (coherence review m11, C4).
 *   v1.2.0 — 2026-11-01 — Takes the storage and the node id only (FreshnessDeps), so the EXCHANGE
 *     projection, which runs without the node config, reads freshness the same way (plan D6).
 *   v1.1.0 — 2026-11-01 — A product that runs when its source changes is read with `onChange` (WP9c).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D6.1, D9.9).
 */
import type { StoreDeps } from './store.js';
import { descriptorKey, type Descriptor, type LatestPointer } from '../datapackage-record/contract.js';
import { parseDescriptor } from '../datapackage-record/stored-files.js';
import { readPointer } from './version-audience.js';
import type { DatasetFacts } from './catalogue-facts.js';
import { liveProducer, productSchedule, scheduleChange, scheduleOf, type PackageSchedule } from './internal/producer-zone.js';
import { trustedAudienceOf } from '../datapackage-record/audience-record.js';
import { freshnessOf, SCHEDULED_BY_NATURE, type Freshness, type FreshnessInput, type FreshnessPromise } from '../datapackage-record/freshness.js';
import { asDefinition, dataProductKey, ON_CHANGE, failureForReaders, runsOnChange } from '../dataproduct-record/definition.js';
import { cached, MEMORY_ANY_LEVEL_TAG, TTL } from '../cache.js';
import { logger } from '../../utils/logger.js';

export interface PackageFreshnessOpts {
    /** The pointer, when the caller read it already. */
    pointer?: LatestPointer | null;
    /** The producer's schedule and kind, when the caller knows them (a catalogue manifest states both). */
    schedule?: string;
    producerKind?: string;
    now?: Date;
    /** Internal: how deep the source recursion is, and the packages already read. */
    depth?: number;
    seen?: Set<string>;
}

const MAX_DEPTH = 2;

/** What the read needs: the storage, and the node a source owner without one belongs to. */
export type FreshnessDeps = Pick<StoreDeps, 'storage'> & { config: Pick<StoreDeps['config'], 'nodeId'> };

/** The freshness of `name` of `ownerGhii`, or null when the package has no published version. */
export async function packageFreshness(
    deps: FreshnessDeps, ownerGhii: string, name: string, opts: PackageFreshnessOpts = {},
): Promise<Freshness | null> {
    const pointer = opts.pointer !== undefined ? opts.pointer : await readPointer(deps, ownerGhii, name);
    if (!pointer?.contentHash) return null;
    const now = opts.now ?? new Date();
    const seen = opts.seen ?? new Set<string>();
    seen.add(`${ownerGhii}/${name}`);

    const def = asDefinition((await deps.storage.getMemory(ownerGhii, dataProductKey(name)))?.value);
    let promise: FreshnessPromise | null = null;
    let producerKind = opts.producerKind;
    const onChange = !!def && runsOnChange(def);
    // The newest success is the pointer's: every successful run writes it, a new version or the same
    // bytes again (./store.ts, ./version-audience.ts setVersionAudience), whoever produced it.
    const lastSuccessAt: string | null = pointer.updatedAt ?? null;
    let changed: FreshnessInput['changed'];
    if (def) {
        producerKind = 'dataproduct';
        const schedule = await productSchedule(deps.storage, ownerGhii, def);
        if (schedule) promise = { ...schedule, source: 'dataproduct' };
        // Only a pointer that names its producer says what the product's schedule was at its last run.
        if (pointer.producer) changed = scheduleChange({ schedule, changedAt: def.updatedAt }, scheduleOf(pointer.schedule), lastSuccessAt);
    } else {
        // The descriptor names the producer when the pointer does not: the pointer is older than the
        // field, or the newest publish was made by hand. A kind that never has a schedule needs no read.
        const canRun = producerKind === undefined || SCHEDULED_BY_NATURE.includes(producerKind) || !!opts.schedule;
        const stated = !pointer.producer && canRun ? (await descriptorOf(deps, ownerGhii, name, pointer.contentHash))?.aimeat.producer : undefined;
        const producer = pointer.producer ?? stated;
        producerKind = producerKind ?? producer?.kind;
        const live = await liveProducer(deps.storage, ownerGhii, producer);
        let recorded: PackageSchedule | null = scheduleOf(pointer.schedule) ?? scheduleOf({ cron: stated?.schedule });
        // A descriptor states no zone, so the same cron is the same schedule.
        if (!pointer.schedule && recorded?.cron === live?.schedule?.cron) recorded = live?.schedule ?? null;
        const schedule = live ? live.schedule : recorded;
        if (schedule) promise = { ...schedule, source: 'producer' };
        if (live) changed = scheduleChange(live, recorded, lastSuccessAt);
    }

    // Every reader of the package gets this answer, so the definition's own error text stays out of it.
    const lastError = pointer.lastError ?? (def?.lastRun && !def.lastRun.ok && def.lastRun.error ? { at: def.lastRun.at, message: failureForReaders(def.lastRun.code) } : null);

    const sources: Array<{ package: string; freshness: Freshness }> = [];
    if (def && (opts.depth ?? 0) < MAX_DEPTH) {
        for (const s of def.sources) {
            if (s.kind !== 'datapackage' || !s.name) continue;
            const srcOwner = s.owner ? (s.owner.includes('@') ? s.owner : `${s.owner}@${deps.config.nodeId}`) : ownerGhii;
            if (seen.has(`${srcOwner}/${s.name}`)) continue;
            const srcPointer = await readPointer(deps, srcOwner, s.name);
            if (!srcPointer?.contentHash) continue;
            // The withdrawal and the audience the service recorded, not the pointer's mark (C4).
            const srcTrusted = await trustedAudienceOf(deps.storage, deps.config.nodeId, srcOwner, s.name, srcPointer);
            if (srcTrusted.withdrawnAt) continue;
            if (srcOwner !== ownerGhii && (srcTrusted.visibility ?? 'public') !== 'public') continue;
            const f = await packageFreshness(deps, srcOwner, s.name, { pointer: srcPointer, now, depth: (opts.depth ?? 0) + 1, seen });
            if (f) sources.push({ package: srcPointer.packageId || `pkg:${srcOwner}/${s.name}`, freshness: f });
        }
    }
    return freshnessOf({ promise, lastSuccessAt, ...(producerKind ? { producerKind } : {}), lastError, ...(sources.length ? { sources } : {}), ...(onChange ? { onChange } : {}), ...(changed ? { changed } : {}), now });
}

/** Packages read at the same time by withLiveSchedules. */
const LIVE_CHUNK = 20;

/**
 * The facts of a listing that states how often each package is updated, with the cron its producer has
 * now in place of the one the catalogue manifest kept from the version's publish. A product that runs on
 * a source change keeps its own word for that. The schedule of each package is cached, never the facts,
 * so the listing shows the packages its caller chose now.
 */
export async function withLiveSchedules(deps: FreshnessDeps, facts: DatasetFacts[]): Promise<DatasetFacts[]> {
    const live = async (f: DatasetFacts): Promise<DatasetFacts> => {
        if (!f.schedule && f.producerKind !== 'dataproduct' && !SCHEDULED_BY_NATURE.includes(f.producerKind ?? '')) return f;
        try {
            const schedule = await cached(`cat:datapackages:schedule:${f.packageId}`, TTL.catalogue, async () => {
                const fresh = await packageFreshness(deps, f.ownerGhii, f.name, f.producerKind ? { schedule: f.schedule ?? '', producerKind: f.producerKind } : {});
                return fresh ? (fresh.trigger === 'change' ? ON_CHANGE : fresh.promise?.cron) : f.schedule;
            }, ['domain:memory', MEMORY_ANY_LEVEL_TAG, 'domain:files', 'domain:workflows', 'domain:scheduler']);
            return { ...f, schedule };
        } catch (err) {
            // The listing holds the packages of every account: this one keeps what its manifest states.
            logger.warn('datapackage freshness: a package could not be read, so the listing keeps its stated schedule', { package: f.packageId, error: String(err) });
            return f;
        }
    };
    const out: DatasetFacts[] = [];
    for (let i = 0; i < facts.length; i += LIVE_CHUNK) out.push(...await Promise.all(facts.slice(i, i + LIVE_CHUNK).map(live)));
    return out;
}

async function descriptorOf(deps: FreshnessDeps,ownerGhii: string, name: string, hash: string): Promise<Descriptor | null> {
    const file = await deps.storage.getStorageFile(ownerGhii, descriptorKey(name, hash));
    return file ? parseDescriptor(file.data, `${ownerGhii}/${descriptorKey(name, hash)}`) : null;
}
