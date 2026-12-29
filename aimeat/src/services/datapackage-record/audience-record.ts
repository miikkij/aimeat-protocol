/**
 * @file src/services/datapackage-record/audience-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The audience of a data package and of each of its versions, as the datapackage
 *   service wrote it (secaudit2026oct31w2 round 10, datapackage:audience-trusts-client-writable-pointer).
 *
 *   WHY A RECORD OF ITS OWN. The audience used to be read from the package's `latest.json` pointer and
 *   from a tag on each version's descriptor file. Both are ordinary storage files: POST /v1/storage
 *   writes a pointer and PATCH /v1/memory/files/:key rewrites a tag, so a principal with storage:write
 *   could make a package's rows public with neither the publish gate nor a label cap asked. The
 *   record `datapkg-audience.<name>` sits in the package owner's memory under a service-owned prefix
 *   (utils/reserved-keys.ts SERVICE_OWNED_KEY_PREFIXES), which no memory route writes, restores or
 *   deletes for any principal. Only writeLatest (./version-audience.ts) writes it, on every publish,
 *   every re-publish of the same bytes under another audience and every approved publish request.
 *   The pointer and the tag are still written as before, so a reader of the files sees what it saw.
 *
 *   WHAT A READ TRUSTS. Once the node has recorded the packages that existed at the update (the boot
 *   step below), the package's audience, the version it points at and each version's audience come from
 *   the record. A pointer with no record behind it was not written by the service and reads as private:
 *   its owner and the owner's principals with storage:read read it, nobody else. So does a version the
 *   record does not name.
 *
 *   EXISTING PACKAGES KEEP THEIR AUDIENCE. recordDatapackageAudiencesOnce runs once per node before it
 *   serves (server-bootstrap/once-only-keep-steps.ts) and writes the record of every package that has
 *   a version, from its pointer and each version's descriptor file as they are at the update, by the
 *   rule the reads used then (versionAudienceAtUpdate). Until it has run, a package that has a record
 *   is read on it. One without a record is read on its pointer and tags, as before, only while the node
 *   has never tried the step; once it has (a start where the step failed), such a pointer keeps its
 *   audience when it was stored before the first try, its earlier versions open to the owner only, and
 *   a pointer stored since reads as private (F-c1930019d6).
 *
 *   THE WITHDRAWAL. withdrawPackage (./withdraw.ts) records `withdrawnAt` on the record as well as on
 *   the pointer, and the next publish (writeLatest) writes the record without it. A read takes the
 *   package as withdrawn when the record or the pointer says so: a writer of the pointer can then only
 *   withdraw a package, which storage:write already lets it do, and never bring a withdrawn one back.
 *   The pointer's mark still counts for a package withdrawn before the record carried the mark;
 *   recordPointerStateOnce (./sale-terms-record.ts) copies those marks onto the records.
 *
 *   THE CONFIRMATION OF A PUBLIC PACKAGE FROM PERSONAL DATA (plan D1.7, ./personal-guard.ts). A publish
 *   that carried the owner's confirmation records it here, and every later version keeps it. The guard
 *   decides on the record's: a pointer an app rewrote with a confirmation skips no question. The
 *   pointer keeps a copy no decision reads; until recordPointerStateOnce has copied the existing
 *   pointers' confirmations, a recorded package without one takes its pointer's, as before.
 *
 *   OUTSIDE THE SERVICE. trustedPackageOf reads the pointer and answers it with the trusted facts, so
 *   a share, a sale, a data product source or the Dataspace catalogue decides on the record without
 *   reading the pointer itself; the pointer it hands back is for display fields only.
 * @structure AUDIENCE_RECORD_PREFIX · DATAPACKAGE_AUDIENCE_STEP_KEY · audienceRecordKey ·
 *   recordPackageAudience · recordVersionFactsOnce · recordPackageWithdrawal · forgetRecordedVersion · recordPublicConfirmation · PublicConfirmation ·
 *   publicConfirmationOf · DATAPACKAGE_POINTER_STATE_STEP_KEY · pointerStateInForce · TrustedAudience ·
 *   trustedAudienceOf · trustedPackageOf · RecordedAudience · recordedAudiencesOf · packageNamespaces ·
 *   recordDatapackageAudiencesOnce
 * @usage
 *   const trusted = await trustedAudienceOf(storage, nodeId, ownerGhii, name, pointer);
 *   if (!(await datapackageReadable(storage, ownerGhii, trusted.visibility, reader))) return null;
 * @version-history
 *   2026-12-29 — The record keeps the columns of a version that a data product knows as personal
 *     (`personalColumns`), so a product built from the package knows them too (security review portion 90, A-5).
 *   2026-12-26 — forgetRecordedVersion: the entry of a version a refused write made and its caller deleted goes
 *     (security review U5, decision 7).
 *   2026-12-24 — `expectCurrent: ''` says the package had no version, so two first publishes do not replace each other unseen.
 *   2026-12-23 — `history`: what a data product's collected history was made of (the audience of its days and
 *     its personal columns), written with the version, so it outlives the product's definition.
 *   2026-12-23 — recordPackageAudience's `movedTo` refusal also says whether the record knows the version
 *     it was asked to write, so a refused publish deletes no version another publish made.
 *   2026-12-23 — recordPackageWithdrawal answers the date the record holds beside whether it wrote it
 *     (security review portion 44).
 *   2026-12-15 — recordPackageAudience takes `expectCurrent`: an approved publish request writes only
 *     while the package still stands on the version it decided on, asked inside the compare-and-swap,
 *     so an owner's newer version is never moved back by an approval (change-prover, secaudit m13).
 *   2026-12-14 — recordVersionFactsOnce: the once-only start step ./catalogue-address-keep.ts writes the
 *     address and the tables onto a record written before 2026-12-14 (decision 5 of 2026-12-14).
 *   2026-12-14 — recordPackageAudience asks the withdrawal inside its compare-and-swap (`restore`) and
 *     writes nothing for a publish that may not restore a package withdrawn meanwhile (change-prover,
 *     secaudit m11).
 *   2026-12-14 — A read before the boot step has finished takes the record where there is one, and a
 *     pointer with no record stored after the step was first tried reads as private, so a failed step
 *     no longer leaves the reads on the writable pointer and tags (secaudit m11, F-c1930019d6). The
 *     record keeps the descriptor address and the tables of the version it points at, which the
 *     catalogue listing hands out (recordedAudiencesOf; F-2dbd677541).
 *   2026-11-04 — No per-package getMemory for a storage without getMemoryByKeysAnyOwner: it is required
 *     on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.3.0 -- 2026-11-02 -- recordedAudiencesOf: the recorded audience and withdrawal of many packages in
 *     one bulk read, for the node-wide catalogue listing (secaudit2026nov02d round 13).
 *   v1.2.0 -- 2026-11-01 -- The record carries the owner's confirmation of a public package from personal
 *     data (`personalPublicConfirmed`, ./personal-guard.ts): recordPackageAudience writes it from the
 *     publish that carried it and keeps it on every later version; TrustedAudience answers it, and the
 *     pointer's copy counts only until the boot step copied the existing ones (pointerStateInForce)
 *     (WP9e, plan D1.7).
 *   v1.1.0 -- 2026-11-01 -- The record carries the withdrawal (recordPackageWithdrawal); TrustedAudience
 *     answers the current version (`current`) and the withdrawal (`withdrawnAt`); trustedPackageOf for
 *     the readers outside the service (WP9e, Lifecycle Central incidents ...-mvxmm7ex and ...-mvxozs2r).
 *   v1.0.0 -- 2026-10-31 -- Initial (secaudit2026oct31w2 round 10).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { claimOnceOnlyStep, ruleSinceKey } from '../once-only-step.js';
import { withAudienceTag, recordedAudienceOf, fileVisibilityOf } from './audience.js';
import { bare, latestKey, type LatestPointer } from './contract.js';

/** The service-owned memory prefix the record lives under, in the package owner's namespace. */
export const AUDIENCE_RECORD_PREFIX = 'datapkg-audience.';

/** The record under `system@<nodeId>` that says the existing packages have been recorded. */
export const DATAPACKAGE_AUDIENCE_STEP_KEY = 'migrations.datapackage-audience';

/** One package's audience as the service wrote it. */
interface AudienceRecord {
    name: string;
    /** The package's audience: public, members, organism:<id> or private. */
    visibility: string;
    /** The version the package points at, `sha256:<hex>`. */
    current: string;
    /** Each version's own audience, by bare content hash. */
    versions: Record<string, string>;
    /** When the owner withdrew the package; absent once a version is published again. */
    withdrawnAt?: string;
    /** The confirmation that the package goes public although its producer's data map marks its data
     *  personal (./personal-guard.ts): written by a publish that carried it, kept on every later version. */
    personalPublicConfirmed?: PublicConfirmation;
    /** The descriptor address of `current`, as the publish that wrote it answered it (absent on a record
     *  written before 2026-12-14). The catalogue listing hands it out (./catalogue-facts.ts). */
    descriptorUrl?: string;
    /** The tables of `current` and their sizes, from its descriptor (absent before 2026-12-14). */
    resources?: RecordedResource[];
    /** What the history in the newest version that has one was made of (services/dataproduct/internal/history.ts). */
    history?: CollectedHistory;
    /** The columns of a version that show personal data, by bare content hash, as the data product that built
     *  it knew them. A version without an entry has none it knew of. No surface shows it. */
    personalColumns?: Record<string, string[]>;
}

/** A column of a history with personal data in some day, and the source column it was read from. */
export interface PersonalColumn { name: string; from: string }

/** What a collected history was made of. No surface shows it. */
export interface HistoryOrigin {
    /** The widest audience any of its days allows: the narrowest one a source had on the day it was read. */
    audience: string;
    /** The source that made it that narrow, for the refusal's words. */
    from?: string;
    personal: PersonalColumn[];
}

/** HistoryOrigin with the newest version that has the history: the package may stand on an earlier one while a publish waits for the owner. */
export interface CollectedHistory extends HistoryOrigin { version: string }

/** What a data product says a version was made of. A field that is absent says nothing, and the record keeps what it has. */
export interface VersionMaterial {
    /** What the version's collected history was made of; null when it collects none. */
    history?: HistoryOrigin | null;
    /** The version's columns with personal data. */
    personal?: readonly string[];
}

/** One table of the version a package points at, as the service recorded it. */
export interface RecordedResource { name: string; rowCount: number; fields: number; bytes?: number; title?: string }

/** The address and the tables of the version a publish points the package at, for the record. */
export interface RecordedVersionFacts { descriptorUrl: string; resources: RecordedResource[] }

/** The recorded tables, kept to the fields a listing reads and to their types. */
function resourcesOf(v: unknown): RecordedResource[] | undefined {
    if (!Array.isArray(v)) return undefined;
    return v.flatMap((r: Partial<RecordedResource> | null) => (r && typeof r.name === 'string' && r.name ? [{
        name: r.name,
        rowCount: typeof r.rowCount === 'number' ? r.rowCount : 0,
        fields: typeof r.fields === 'number' ? r.fields : 0,
        ...(typeof r.bytes === 'number' ? { bytes: r.bytes } : {}),
        ...(typeof r.title === 'string' && r.title ? { title: r.title } : {}),
    }] : []));
}

/** A confirmation of a public package from personal data: when, and the principal whose request carried it. */
export type PublicConfirmation = { at: string; by: string };

export function audienceRecordKey(name: string): string {
    return `${AUDIENCE_RECORD_PREFIX}${name}`;
}

/** A confirmation as stored, or undefined when the value is not one. */
export function publicConfirmationOf(v: unknown): PublicConfirmation | undefined {
    const c = v as Partial<PublicConfirmation> | null | undefined;
    return c && typeof c === 'object' && typeof c.at === 'string' && c.at && typeof c.by === 'string' && c.by
        ? { at: c.at, by: c.by } : undefined;
}

function historyRecordOf(v: unknown): CollectedHistory | undefined {
    const h = v as Partial<CollectedHistory> | null | undefined;
    if (!h || typeof h !== 'object' || typeof h.version !== 'string' || typeof h.audience !== 'string' || !Array.isArray(h.personal)) return undefined;
    return { version: h.version, audience: h.audience, ...(typeof h.from === 'string' ? { from: h.from } : {}), personal: h.personal };
}

/** The personal columns per version as stored, or undefined when there are none. */
function personalColumnsOf(v: unknown): Record<string, string[]> | undefined {
    if (!v || typeof v !== 'object') return undefined;
    const rows = Object.entries(v).flatMap(([hash, cols]) => (Array.isArray(cols) && cols.length ? [[hash, cols.filter((c): c is string => typeof c === 'string')] as const] : []));
    return rows.length ? Object.fromEntries(rows) : undefined;
}

/** The record's personal columns with version `contentHash` stated as `columns`; undefined states nothing and an empty list says it has none. */
function withPersonalColumns(cur: AudienceRecord | null, contentHash: string, columns: readonly string[] | undefined): Pick<AudienceRecord, 'personalColumns'> {
    const { [bare(contentHash)]: before, ...others } = cur?.personalColumns ?? {};
    const mine = columns ?? before ?? [];
    const all = { ...others, ...(mine.length ? { [bare(contentHash)]: [...mine] } : {}) };
    return Object.keys(all).length ? { personalColumns: all } : {};
}

function parseRecord(v: unknown): AudienceRecord | null {
    if (!v || typeof v !== 'object') return null;
    const r = v as Partial<AudienceRecord>;
    if (typeof r.visibility !== 'string' || typeof r.current !== 'string') return null;
    const versions = r.versions && typeof r.versions === 'object' ? r.versions : {};
    const confirmed = publicConfirmationOf(r.personalPublicConfirmed);
    const resources = resourcesOf(r.resources);
    const history = historyRecordOf(r.history);
    const personalColumns = personalColumnsOf(r.personalColumns);
    return {
        name: String(r.name ?? ''), visibility: r.visibility, current: r.current, versions: { ...versions },
        ...(typeof r.withdrawnAt === 'string' && r.withdrawnAt ? { withdrawnAt: r.withdrawnAt } : {}),
        ...(confirmed ? { personalPublicConfirmed: confirmed } : {}),
        ...(typeof r.descriptorUrl === 'string' && r.descriptorUrl ? { descriptorUrl: r.descriptorUrl } : {}),
        ...(resources ? { resources } : {}),
        ...(history ? { history } : {}),
        ...(personalColumns ? { personalColumns } : {}),
    };
}

/**
 * Record that `name` points at `contentHash` with `visibility`, and that this version's audience is
 * `visibility`. Called by writeLatest before it moves the pointer, so a pointer never names a version
 * the record does not. A publish restores a withdrawn package, so the record it writes has no
 * `withdrawnAt`. `confirmed` is the confirmation this publish carried (./personal-guard.ts); without
 * one, the record keeps the confirmation it has, as the pointer kept it on every later version.
 * `facts` are the descriptor address and the tables of `contentHash`, which the catalogue listing
 * hands out from here rather than from the manifest a memory write can change; a publish without
 * them records none, since earlier facts describe another version.
 *
 * `restore` says whether this publish may bring a withdrawn package back (./store.ts
 * restoresWithdrawn). It is asked here, inside the record's compare-and-swap, because the publish
 * asked it once before writing its files and the owner may withdraw the package while they are
 * written: a publish that may not restore then writes nothing here and answers the withdrawal, so the
 * caller moves no pointer and the version stays unnamed by the record (change-prover, secaudit m11).
 *
 * `history` is what the collected history in this version was made of, null when a data product publishes
 * one without a history, and absent when the publish says nothing of it: the record then keeps what it has.
 * `personal` are the columns of this version a data product knows as personal (AudienceRecord.personalColumns);
 * absent, the version's entry stays as it is.
 */
export async function recordPackageAudience(
    storage: Storage, ownerGhii: string, name: string, contentHash: string, visibility: string,
    confirmed: PublicConfirmation | undefined, facts: RecordedVersionFacts | undefined, opts: { restore: boolean; expectCurrent?: string } & VersionMaterial,
): Promise<{ ok: true } | { ok: false; withdrawnAt: string; movedTo?: undefined } | { ok: false; movedTo: string; known: boolean; withdrawnAt?: undefined }> {
    let refused: string | undefined;
    let movedTo: string | undefined;
    let known = false;
    await updateRecord(storage, ownerGhii, audienceRecordKey(name), parseRecord, cur => {
        known = !!cur?.versions?.[bare(contentHash)];
        if (cur?.withdrawnAt && !opts.restore) { refused = cur.withdrawnAt; movedTo = undefined; return UNCHANGED; }
        refused = undefined;
        // An approval decided on the version the package stood on when it read it: a version the owner
        // published since then stays the current one, and the approval writes nothing.
        if (opts.expectCurrent !== undefined && bare(cur?.current ?? '') !== bare(opts.expectCurrent)) { movedTo = cur?.current ?? ''; return UNCHANGED; }
        movedTo = undefined;
        const keep = confirmed ?? cur?.personalPublicConfirmed;
        const history = opts.history === undefined ? cur?.history : opts.history ? { ...opts.history, version: contentHash } : undefined;
        return {
            name,
            visibility,
            current: contentHash,
            versions: { ...(cur?.versions ?? {}), [bare(contentHash)]: visibility },
            ...(keep ? { personalPublicConfirmed: keep } : {}),
            ...(facts ? { descriptorUrl: facts.descriptorUrl, resources: facts.resources } : {}),
            ...(history ? { history } : {}),
            ...withPersonalColumns(cur, contentHash, opts.personal),
        };
    }, { tag: 'datapackage-audience', ttlHours: null });
    if (refused) return { ok: false, withdrawnAt: refused };
    if (movedTo !== undefined) return { ok: false, movedTo, known };
    return { ok: true };
}

/**
 * Record what `contentHash` was made of, for a version that is only stored while the owner is asked about
 * a public package: the package does not stand on it, and the next one goes on from it.
 */
export async function recordStoredMaterial(storage: Storage, ownerGhii: string, name: string, contentHash: string, { history, personal }: VersionMaterial): Promise<void> {
    if (history === undefined && personal === undefined) return;
    await updateRecord(storage, ownerGhii, audienceRecordKey(name), parseRecord, cur => {
        if (!cur || (!history && !cur.history && !personal?.length && !cur.personalColumns)) return UNCHANGED;
        const { history: before, personalColumns, ...rest } = cur;
        void personalColumns;
        const kept = history === undefined ? before : history ? { ...history, version: contentHash } : undefined;
        return { ...rest, ...(kept ? { history: kept } : {}), ...withPersonalColumns(cur, contentHash, personal) };
    }, { tag: 'datapackage-audience', ttlHours: null });
}

/**
 * Record a confirmation an existing pointer carries onto the package's record (the boot step,
 * ./sale-terms-record.ts recordPointerStateOnce). A package with no record keeps none, and a record that
 * has a confirmation keeps its own. Answers whether this call wrote it.
 */
export async function recordPublicConfirmation(storage: Storage, ownerGhii: string, name: string, confirmed: PublicConfirmation): Promise<boolean> {
    let wrote = false;
    await updateRecord(storage, ownerGhii, audienceRecordKey(name), parseRecord, cur => {
        if (!cur || cur.personalPublicConfirmed) return UNCHANGED;
        wrote = true;
        return { ...cur, personalPublicConfirmed: confirmed };
    }, { tag: 'datapackage-audience', ttlHours: null });
    return wrote;
}

/**
 * Record the address and the tables of the version a record written before 2026-12-14 points at (the
 * once-only start step ./catalogue-address-keep.ts). Writes only when the record exists, still points
 * at `contentHash` and carries no address, so a publish since the scan and a record that has one keep
 * their own. Answers whether this call wrote them.
 */
export async function recordVersionFactsOnce(
    storage: Storage, ownerGhii: string, name: string, contentHash: string, facts: RecordedVersionFacts,
): Promise<boolean> {
    let wrote = false;
    await updateRecord(storage, ownerGhii, audienceRecordKey(name), parseRecord, cur => {
        if (!cur || cur.descriptorUrl || bare(cur.current) !== bare(contentHash)) return UNCHANGED;
        wrote = true;
        return { ...cur, descriptorUrl: facts.descriptorUrl, resources: facts.resources };
    }, { tag: 'datapackage-audience', ttlHours: null });
    return wrote;
}

/**
 * Record that the owner withdrew `name` at `withdrawnAt` (./withdraw.ts). A package with no record
 * (written past the service) keeps none; its pointer's mark is what withdraws it. A record that has a
 * mark keeps its own. Answers whether this call wrote the mark (`wrote`) and the date the package is
 * withdrawn on (`at`): the record's own, so two withdrawals at the same moment go on with one date.
 */
export async function recordPackageWithdrawal(storage: Storage, ownerGhii: string, name: string, withdrawnAt: string): Promise<{ wrote: boolean; at: string }> {
    let out = { wrote: false, at: withdrawnAt };
    await updateRecord(storage, ownerGhii, audienceRecordKey(name), parseRecord, cur => {
        out = { wrote: !!cur && !cur.withdrawnAt, at: cur?.withdrawnAt ?? withdrawnAt };
        return cur && !cur.withdrawnAt ? { ...cur, withdrawnAt } : UNCHANGED;
    }, { tag: 'datapackage-audience', ttlHours: null });
    return out;
}

/**
 * Remove the entry of version `contentHash` from the record of `name`, for a version a refused write
 * published and its caller deleted (./purge.ts returnToVersionBefore). The version the record stands on
 * keeps its entry, and a record without the entry is left as it is. Answers whether this call removed it.
 */
export async function forgetRecordedVersion(storage: Storage, ownerGhii: string, name: string, contentHash: string): Promise<boolean> {
    let removed = false;
    await updateRecord(storage, ownerGhii, audienceRecordKey(name), parseRecord, cur => {
        removed = false;
        const at = bare(contentHash);
        if (!cur || !(at in cur.versions) || bare(cur.current) === at) return UNCHANGED;
        const { [at]: gone, ...versions } = cur.versions;
        void gone;
        removed = true;
        const { personalColumns, ...rest } = cur;
        void personalColumns;
        return { ...rest, versions, ...withPersonalColumns(cur, contentHash, []) };
    }, { tag: 'datapackage-audience', ttlHours: null });
    return removed;
}

/** The pointer fields a trusted read looks at: the version and audience it names and its withdrawal mark. */
export type PointerFacts = Pick<LatestPointer, 'contentHash' | 'visibility'> & Partial<Pick<LatestPointer, 'status' | 'withdrawnAt' | 'personalPublicConfirmed'>>;

/** The withdrawal a pointer names, or undefined. */
function pointerWithdrawal(pointer: PointerFacts | undefined | null): string | undefined {
    return pointer?.status === 'withdrawn' && pointer.withdrawnAt ? pointer.withdrawnAt : undefined;
}

/** The audience inputs a read decides on, as ./audience.ts takes them. */
export interface TrustedAudience {
    /** The package's audience, for datapackageReadable (undefined reads as public, as a pointer without one did). */
    visibility: string | undefined;
    /** The version the package points at and its audience, for versionOpenTo. */
    pointer: { contentHash?: string; visibility?: string } | undefined;
    /** A version file as versionOpenTo reads it: its stored tier, and the audience recorded for that version. */
    versionFile(contentHash: string, file: { visibility?: string; tags?: readonly string[] }): { visibility?: string; tags?: readonly string[] };
    /**
     * The version the package points at now: the record's, else (no record, or before the boot step
     * ran) the pointer's own, as openPackage opens it. Undefined when no version is published.
     */
    current: string | undefined;
    /** When the package was withdrawn: the record's mark, else the pointer's. Undefined when it is not withdrawn. */
    withdrawnAt: string | undefined;
    /** The owner's confirmation of a public package from personal data, as the service recorded it (./personal-guard.ts). */
    personalPublicConfirmed: PublicConfirmation | undefined;
    /** What the package's collected history was made of, when it has one. */
    history?: CollectedHistory;
    /** The personal columns of each version that has some, by bare content hash (AudienceRecord.personalColumns). */
    personalColumns?: Readonly<Record<string, readonly string[]>>;
}

/** True once the boot step has recorded the existing packages; read once per process after it is true. */
let ruleInForce = false;

async function audienceRuleInForce(storage: Storage, nodeId: string): Promise<boolean> {
    if (ruleInForce) return true;
    const rec = await storage.getMemory(`system@${nodeId}`, DATAPACKAGE_AUDIENCE_STEP_KEY);
    const value = rec?.value as { state?: unknown } | undefined;
    if (rec && value?.state !== 'running') ruleInForce = true;
    return ruleInForce;
}

/** True once the boot step has recorded the existing packages, so a later step may build on the records. */
export function audienceRecordsInPlace(storage: Storage, nodeId: string): Promise<boolean> {
    return audienceRuleInForce(storage, nodeId);
}

/** The record under `system@<nodeId>` that says the existing pointers' terms, withdrawals and confirmations are recorded. */
export const DATAPACKAGE_POINTER_STATE_STEP_KEY = 'migrations.datapackage-pointer-state';

/** True once ./sale-terms-record.ts recordPointerStateOnce has run; read once per process after it is true. */
let pointerStateRecorded = false;

/** Has the boot step copied the existing pointers' state onto the records? Until then a read takes the pointer's, as before. */
export async function pointerStateInForce(storage: Storage, nodeId: string): Promise<boolean> {
    if (pointerStateRecorded) return true;
    const rec = await storage.getMemory(`system@${nodeId}`, DATAPACKAGE_POINTER_STATE_STEP_KEY);
    const value = rec?.value as { state?: unknown } | undefined;
    if (rec && value?.state !== 'running') pointerStateRecorded = true;
    return pointerStateRecorded;
}

/** Called by the boot step once it has finished in this process. */
export function markPointerStateInForce(): void {
    pointerStateRecorded = true;
}

/**
 * What a read of `ownerGhii`'s package `name` decides the audience on. `pointer` is the stored
 * `latest.json` as read (or undefined when there is none).
 */
export async function trustedAudienceOf(
    storage: Storage, nodeId: string, ownerGhii: string, name: string, pointer: PointerFacts | undefined | null,
): Promise<TrustedAudience> {
    const ownCurrent = pointer?.contentHash || undefined;
    const ownWithdrawal = pointerWithdrawal(pointer);
    const ownConfirmation = publicConfirmationOf(pointer?.personalPublicConfirmed);
    const inForce = await audienceRuleInForce(storage, nodeId);
    // A record is the service's own word whether or not the boot step has finished: every publish has
    // written one since 2026-10-31, so a package that has one is read on it (F-c1930019d6).
    const rec = parseRecord((await storage.getMemory(ownerGhii, audienceRecordKey(name)))?.value);
    if (!inForce && !rec) {
        const when = await pointerWrittenSinceStep(storage, nodeId, ownerGhii, name);
        // Before the node first tried the boot step: the pointer and the tags, as before.
        if (when === 'unclaimed') {
            return {
                visibility: pointer?.visibility, pointer: pointer ?? undefined, versionFile: (_h, f) => f, current: ownCurrent, withdrawnAt: ownWithdrawal,
                personalPublicConfirmed: ownConfirmation,
            };
        }
        // The step was claimed and has not finished (a start where it failed). A pointer stored before
        // the claim keeps its audience, as the step would record it; an earlier version's tag, which
        // carries no time of writing, is not trusted, so such a version opens to its owner only until
        // the step has recorded it. A pointer stored since the claim was not written by the service.
        if (when === 'before') {
            return {
                visibility: pointer?.visibility, pointer: pointer ?? undefined,
                versionFile: (_h, f) => ({ visibility: f.visibility, tags: withAudienceTag([], 'private') }),
                current: ownCurrent, withdrawnAt: ownWithdrawal, personalPublicConfirmed: ownConfirmation,
            };
        }
    }
    if (!rec) {
        // Not written by the service: the owner and the owner's principals with storage:read only, and
        // no confirmation the service did not record.
        return {
            visibility: 'private', pointer: { visibility: 'private' }, versionFile: (_h, f) => ({ visibility: f.visibility, tags: [] }),
            current: ownCurrent, withdrawnAt: ownWithdrawal, personalPublicConfirmed: undefined,
        };
    }
    return {
        visibility: rec.visibility,
        pointer: { contentHash: rec.current, visibility: rec.visibility },
        // A version the record does not name was not published by the service: its owner reads it.
        versionFile: (hash, f) => ({ visibility: f.visibility, tags: withAudienceTag([], rec.versions[bare(hash)] ?? 'private') }),
        current: rec.current || undefined,
        withdrawnAt: rec.withdrawnAt ?? ownWithdrawal,
        // The record's confirmation; the pointer's only until the boot step has copied the existing ones.
        personalPublicConfirmed: rec.personalPublicConfirmed
            ?? (await pointerStateInForce(storage, nodeId) ? undefined : ownConfirmation),
        ...(rec.history ? { history: rec.history } : {}),
        ...(rec.personalColumns ? { personalColumns: rec.personalColumns } : {}),
    };
}

/** The time the node first tried the boot step, while it is unfinished; null when it was never tried. */
async function stepFirstTriedAt(storage: Storage, nodeId: string): Promise<string | null> {
    const v = (await storage.getMemory(`system@${nodeId}`, ruleSinceKey(DATAPACKAGE_AUDIENCE_STEP_KEY)))?.value as { at?: unknown } | undefined;
    return typeof v?.at === 'string' ? v.at : null;
}

/**
 * Was the pointer of `name` stored before the node first tried the boot step, or after? 'unclaimed'
 * when the step was never tried (the reads before the update). A pointer with no readable time, or
 * none at all, counts as stored after: nothing says the step would have seen it.
 */
async function pointerWrittenSinceStep(storage: Storage, nodeId: string, ownerGhii: string, name: string): Promise<'unclaimed' | 'before' | 'after'> {
    const since = await stepFirstTriedAt(storage, nodeId);
    if (!since) return 'unclaimed';
    const meta = await storage.getStorageFileMeta(ownerGhii, latestKey(name));
    const at = meta ? Date.parse(meta.createdAt) : NaN;
    const cutoff = Date.parse(since);
    return !Number.isNaN(at) && !Number.isNaN(cutoff) && at < cutoff ? 'before' : 'after';
}

/** A package as a reader outside the service decides on it: the stored pointer for display, and the trusted facts. */
export interface TrustedPackage {
    /** The stored `latest.json`, for its display fields (updatedAt, lastError, packageId) only. */
    pointer: LatestPointer;
    trusted: TrustedAudience;
}

/**
 * Read `ownerGhii`'s package `name` for a decision outside the datapackage service: null when it has
 * no pointer (no such package, or a purged one), else the pointer and what trustedAudienceOf says of it.
 * A pointer that is not readable JSON is no package, as every read already answers it.
 */
export async function trustedPackageOf(storage: Storage, nodeId: string, ownerGhii: string, name: string): Promise<TrustedPackage | null> {
    const file = await storage.getStorageFile(ownerGhii, latestKey(name));
    const pointer = file ? pointerOf(ownerGhii, latestKey(name), file.data) : null;
    if (!pointer) return null;
    return { pointer, trusted: await trustedAudienceOf(storage, nodeId, ownerGhii, name, pointer) };
}

/** What a listing of every package takes from one package's record: its audience, its withdrawal, and
 *  the version it points at with that version's address and tables (absent on an older record). */
export interface RecordedAudience {
    visibility: string;
    withdrawnAt?: string;
    current?: string;
    descriptorUrl?: string;
    resources?: RecordedResource[];
}

/** Records read per bulk read in recordedAudiencesOf. */
const RECORD_READ_CHUNK = 500;

/**
 * The recorded audience of many packages in one bulk read, for a listing of every package of the node
 * (./catalogue-facts.ts allDatasetFacts), keyed `${ownerGhii}|${name}`. A package with no record reads
 * as private, as trustedAudienceOf reads it. Before the boot step has recorded the existing packages, a
 * package with a record is still read on it; one without is left out of the map (the listing keeps the
 * audience it read before) only while the node never tried the step, and reads as private once it did
 * (a start where the step failed), as the most closed audience (F-c1930019d6).
 */
export async function recordedAudiencesOf(
    storage: Storage, nodeId: string, pkgs: ReadonlyArray<{ ownerGhii: string; name: string }>,
): Promise<Map<string, RecordedAudience> | null> {
    const inForce = await audienceRuleInForce(storage, nodeId);
    const unrecordedPrivate = inForce || !!(await stepFirstTriedAt(storage, nodeId));
    const found = new Map<string, unknown>();
    const keys = [...new Set(pkgs.map(p => audienceRecordKey(p.name)))];
    for (let i = 0; i < keys.length; i += RECORD_READ_CHUNK) {
        for (const r of await storage.getMemoryByKeysAnyOwner(keys.slice(i, i + RECORD_READ_CHUNK))) found.set(`${r.ownerGaii}|${r.key}`, r.value);
    }
    const out = new Map<string, RecordedAudience>();
    for (const p of pkgs) {
        const rec = parseRecord(found.get(`${p.ownerGhii}|${audienceRecordKey(p.name)}`));
        if (!rec && !unrecordedPrivate) continue;
        out.set(`${p.ownerGhii}|${p.name}`, rec
            ? {
                visibility: rec.visibility, current: rec.current,
                ...(rec.withdrawnAt ? { withdrawnAt: rec.withdrawnAt } : {}),
                ...(rec.descriptorUrl ? { descriptorUrl: rec.descriptorUrl } : {}),
                ...(rec.resources ? { resources: rec.resources } : {}),
            }
            : { visibility: 'private' });
    }
    return out;
}

/** A stored pointer, or null when it is not readable JSON: such a package stays unreadable, as every read already answers it. */
function pointerOf(owner: string, key: string, data: Buffer): LatestPointer | null {
    try {
        return JSON.parse(data.toString('utf8')) as LatestPointer;
    } catch (err) {
        logger.warn('Data packages: a pointer is not readable JSON, so no audience is recorded for it', { owner, key, error: String(err) });
        return null;
    }
}

function tierRank(visibility: string | undefined): number {
    return visibility === 'public' ? 2 : visibility === 'members' ? 1 : 0;
}

/**
 * The audience an earlier version had at the update, as ./audience.ts versionOpenTo read it then: the
 * audience tag on its descriptor file; else, for a version written before 2026-10-21, the package's
 * audience when its files are stored at least as wide as the package's tier, 'members' for a members
 * tier, and 'private' otherwise.
 */
function versionAudienceAtUpdate(file: { visibility?: string; tags?: readonly string[] }, packageAudience: string): string {
    const own = recordedAudienceOf(file.tags);
    if (own !== undefined) return own;
    if (tierRank(file.visibility) >= tierRank(fileVisibilityOf(packageAudience))) return packageAudience;
    return file.visibility === 'members' ? 'members' : 'private';
}

/**
 * Every namespace a package can sit in: each account and each agent of this node. Read whole, once per
 * node, by the once-only start steps (this file's and ./sale-terms-record.ts recordPointerStateOnce),
 * before the node serves and never in a request.
 */
export async function packageNamespaces(storage: Storage, nodeId: string): Promise<string[]> {
    return [
        ...(await storage.listOwners()).map(o => `${o.name}@${nodeId}`),
        ...(await storage.listAgents()).map(a => a.gaii),
    ];
}

/** How many namespaces one batched file listing asks for. */
const NAMESPACE_BATCH = 200;

/**
 * Once per node, before it serves: write the audience record of every package that has a version,
 * from its pointer (a pointer without a visibility is a public package's) and the audience tag on each
 * version's descriptor file. A package that already has a record is left as it is. Throws when a read
 * or a write fails, and then leaves no step record, so the next start tries again.
 */
export async function recordDatapackageAudiencesOnce(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ ran: boolean; recorded?: number }> {
    const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, DATAPACKAGE_AUDIENCE_STEP_KEY);
    if (!claim) return { ran: false };
    try {
        const at = new Date().toISOString();
        const namespaces = await packageNamespaces(storage, config.nodeId);
        let recorded = 0;
        for (let i = 0; i < namespaces.length; i += NAMESPACE_BATCH) {
            const byOwner = await storage.listStorageFilesForOwners(namespaces.slice(i, i + NAMESPACE_BATCH));
            for (const [owner, files] of Object.entries(byOwner)) {
                const pointers = files.filter(f => f.key.startsWith('datapkg/') && f.key.endsWith('/latest.json'));
                for (const p of pointers) {
                    const name = p.key.slice('datapkg/'.length, -'/latest.json'.length);
                    const file = await storage.getStorageFile(owner, p.key);
                    const pointer = file ? pointerOf(owner, p.key, file.data) : null;
                    if (!pointer?.contentHash) continue;
                    const visibility = pointer.visibility ?? 'public';
                    const root = `datapkg/${name}/`;
                    const versions: Record<string, string> = {};
                    for (const f of files) {
                        if (!f.key.startsWith(root) || !f.key.endsWith('/datapackage.json')) continue;
                        const hash = f.key.slice(root.length).split('/')[0];
                        if (/^[a-f0-9]{64}$/.test(hash)) versions[hash] = versionAudienceAtUpdate(f, visibility);
                    }
                    versions[bare(pointer.contentHash)] = visibility;
                    const withdrawnAt = pointerWithdrawal(pointer);
                    const confirmed = publicConfirmationOf(pointer.personalPublicConfirmed);
                    let wrote = false;
                    await updateRecord(storage, owner, audienceRecordKey(name), parseRecord, cur => {
                        if (cur) return UNCHANGED;
                        wrote = true;
                        return {
                            name, visibility, current: pointer!.contentHash, versions,
                            ...(withdrawnAt ? { withdrawnAt } : {}), ...(confirmed ? { personalPublicConfirmed: confirmed } : {}),
                        };
                    }, { tag: 'datapackage-audience', ttlHours: null });
                    if (wrote) recorded++;
                }
            }
        }
        await claim.finish({ at, recorded });
        ruleInForce = true;
        if (recorded) logger.info('Data packages: the audience of every existing package recorded', { recorded });
        return { ran: true, recorded };
    } catch (err) {
        await claim.release();
        throw err;
    }
}
