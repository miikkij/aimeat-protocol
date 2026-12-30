/**
 * @file src/services/datapackage/version-audience.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads a stored data package version: the `latest.json` pointer, the catalogue
 *   entry beside the bytes, and the files of one version taking an audience.
 *
 *   writeLatest and upsertCatalogueEntry moved here from ./store.ts unchanged (max-file-lines).
 *   setVersionAudience is new: a publish of bytes already stored under another audience used to move
 *   the pointer only, so the files kept the tier they were written at and the catalogue entry its
 *   listing. It now gives the version's files, the pointer and the catalogue entry the audience asked
 *   for, and an approved publish request calls the same function (services/publish-requests/
 *   apply-datapackage.ts; plan doc-mvcn6c7e4e5q, V4).
 * @structure readPointer · readTrustedVisibility · PACKAGE_WITHDRAWN · withdrawnPublishMessage ·
 *   versionFactsOf · writeLatest · upsertCatalogueEntry · setVersionAudience
 * @usage
 *   await setVersionAudience(deps, ownerGhii, name, contentHash, 'public', { catalogue: true });
 * @version-history
 *   2026-12-30 — The pointer and the descriptor are read by ../datapackage-record/stored-files.ts, each field in
 *     its own type (security review portion 98, V2-5).
 *   2026-12-29 — A publish hands the version's personal columns on to the audience record (security review portion 90).
 *   2026-12-24 — `expectCurrent: ''` says the package had no version, so two first publishes do not replace each other unseen.
 *   2026-12-24 — The pointer names the producer too, so a read can ask it for the schedule it has now.
 *   2026-12-24 — A publish records its producer's schedule with the time zone on the pointer (./producer-zone.ts);
 *     a change of audience alone keeps the one recorded.
 *   2026-12-23 — A write whose `expectCurrent` no longer holds is refused with the code VERSION_MOVED, so a
 *     data product that collects a history can build again on the newer version. The hooks on a new pointer
 *     moved to ./latest-hooks.ts, so the order the modules load in does not matter.
 *   2026-12-15 — setVersionAudience and writeLatest take `expectCurrent`: an approval moves nothing when
 *     the package got a newer version after it was read, and the re-tiered files go back as on a
 *     withdrawal (change-prover, secaudit m13).
 *   2026-12-14 — writeLatest takes `restore` and moves no pointer when the record refuses a publish of a
 *     package withdrawn while its files were written; setVersionAudience then puts the files' tier and
 *     the descriptor's tag back (change-prover, secaudit m11).
 *   2026-12-14 — readTrustedVisibility answers no audience for a withdrawn package, so the publish gate
 *     asks a raise to public of it as of a first version (F-70b50d77ab). setVersionAudience refuses a
 *     withdrawn package unless its caller restores it, so an approved request made before the
 *     withdrawal does not bring it back. writeLatest records the version's address and tables on the
 *     audience record (versionFactsOf; F-2dbd677541). PACKAGE_WITHDRAWN and withdrawnPublishMessage
 *     for the refusal publishPackage answers (secaudit m11).
 *   v1.7.0 — 2026-11-01 — The catalogue manifest carries the title and description per language
 *     (i18nTitles), which DCAT states as language-tagged literals (WP10e A2).
 *   v1.6.3 — 2026-11-01 — readPointer takes the storage alone, as the freshness read without the config needs (plan D6).
 *   v1.6.2 — 2026-11-01 — writeLatest records the confirmation of a public package from personal data on
 *     the audience record, and carries the recorded one forward, not the earlier pointer's (WP9e, D1.7).
 *   v1.6.1 — 2026-11-01 — writeLatest copies the sale terms from the service's record
 *     (./sale-terms-record.ts saleTermsOf), not from the earlier pointer (WP9e).
 *   v1.6.0 — 2026-11-01 — writeLatest keeps the package's EXCHANGE sale terms (`exchange`) on the new
 *     pointer, so a new version stays on sale, and runs the hooks onLatestWritten registered (plan
 *     doc-mvwxcas3dom3, D5.1).
 *   v1.5.0 — 2026-11-01 — The catalogue manifest's tags carry the descriptor's keywords, so DCAT lists
 *     them as dcat:keyword (a data product's keywords; plan doc-mvwxcas3dom3, D9).
 *   v1.4.0 — 2026-11-01 — The catalogue manifest's x_aimeat_datapackage carries the name, title,
 *     description, licence, producer schedule and kind, and each resource's byte size, so the DCAT
 *     feed, discovery and the sitemap list packages without a file read (./catalogue-facts.ts); a
 *     catalogue write drops the cached scan (plan doc-mvwxcas3dom3, D1.1, D1.3). A public catalogue
 *     entry sends the package's public page to IndexNow (./announce.ts, D1.4). catalogueKeyRoot moved
 *     to ./catalogue-facts.ts and is re-exported. writeLatest and setVersionAudience keep, or record,
 *     the owner's confirmation of a public package from personal data (./personal-guard.ts, D1.7).
 *   v1.3.0 — 2026-11-01 — catalogueKeyRoot names the catalogue entry's key root, which ./withdraw.ts
 *     removes on a withdrawal; upsertCatalogueEntry reads it from there (plan doc-mvwxcas3dom3, D0.3).
 *   v1.2.0 -- 2026-10-31 -- writeLatest records the package's and the version's audience in the
 *     service-owned record the reads decide on (./audience-record.ts), and readTrustedVisibility answers
 *     that audience for the publish gate (secaudit2026oct31w2 round 10).
 *   v1.1.0 — 2026-10-21 — setVersionAudience records the audience on the version's descriptor file as a
 *     tag (./audience.ts withAudienceTag) and keeps a file's tags when it re-tiers it (secaudit 2026-10 v42).
 *   v1.0.0 — 2026-10-18 — Extracted from ./store.ts (writeLatest, upsertCatalogueEntry) with
 *     readPointer and setVersionAudience (plan doc-mvcn6c7e4e5q, V4).
 */
import { writeStorageFile, type StorageWriteDeps } from '../stored-files/write.js';
import { localAccountName } from '../../utils/gaii.js';
import { parseDescriptor, parsePointer } from '../datapackage-record/stored-files.js';
import {
    type Descriptor, type LatestPointer,
    bare, descriptorKey, latestKey, packageId, packageKeyRoot, publicUrl,
} from '../datapackage-record/contract.js';
import { manifestRecordVisibility, entryRecordVisibility } from '../knowledge-record/audience.js';
import { fileVisibilityOf, catalogueAudienceOf, catalogueEntryVisibilityOf, withAudienceTag } from '../datapackage-record/audience.js';
import { recordPackageAudience, trustedAudienceOf, type RecordedVersionFacts, type VersionMaterial } from '../datapackage-record/audience-record.js';
import { saleTermsOf } from '../datapackage-record/sale-terms-record.js';
import { invalidateDatasetFacts } from './catalogue-facts.js';
import { catalogueKeyRoot } from '../../utils/package-catalogue-key.js';
import { announcePublicDataset } from './internal/announce.js';
import { runLatestHooks } from '../datapackage-record/latest-hooks.js';
import { publishedSchedule, scheduleOf, type PackageProducer } from './internal/producer-zone.js';

/**
 * The storage, the config and, from ./store.ts, the MCP resource notifications a file write sends. A
 * service does not import src/mcp/, so the caller that has them hands them in; without them the
 * files are written and no MCP resource notice goes out.
 */
type StoreDeps = StorageWriteDeps;

/** What the pointer keeps of a publish's producer. A person or an agent that publishes by hand has no
 *  schedule, so it leaves the word to the producer the version's descriptor names. */
async function producerFields(storage: StoreDeps['storage'], ownerGhii: string, p: PackageProducer): Promise<Pick<LatestPointer, 'producer' | 'schedule'>> {
    if (p.kind !== 'workflow' && p.kind !== 'extension' && p.kind !== 'dataproduct') return {};
    const schedule = await publishedSchedule(storage, ownerGhii, p);
    return { producer: { kind: p.kind, ...(p.ref ? { ref: p.ref } : {}) }, ...(schedule ? { schedule } : {}) };
}

/** The same fields of an earlier pointer, for a write that changes the audience alone. */
function keptProducerFields(before: LatestPointer | null): Pick<LatestPointer, 'producer' | 'schedule'> {
    const schedule = scheduleOf(before?.schedule);
    return { ...(before?.producer ? { producer: before.producer } : {}), ...(schedule ? { schedule } : {}) };
}

/** The pointer as stored, or null when there is none or it does not parse. A failure-only pointer is returned too. */
export async function readPointer(deps: Pick<StoreDeps, 'storage'>, ownerGhii: string, name: string): Promise<LatestPointer | null> {
    const file = await deps.storage.getStorageFile(ownerGhii, latestKey(name));
    // An unreadable pointer is no pointer to this reader; publishPackage refuses on it itself.
    return file ? parsePointer(file.data, `${ownerGhii}/${latestKey(name)}`) : null;
}

/**
 * The audience a package has now, as the publish gate compares a publish with: undefined when no
 * version is published or the package is withdrawn, else the audience the service recorded
 * (./audience-record.ts). A pointer written past the service names no audience the gate trusts. A
 * withdrawn package is read by nobody, so a publish that makes it public again is a raise to public
 * and the gate asks it as it asks a first version (F-70b50d77ab).
 */
export async function readTrustedVisibility(deps: StoreDeps, ownerGhii: string, name: string): Promise<string | undefined> {
    const pointer = await readPointer(deps, ownerGhii, name);
    if (!pointer?.contentHash) return undefined;
    const trusted = await trustedAudienceOf(deps.storage, deps.config.nodeId, ownerGhii, name, pointer);
    if (trusted.withdrawnAt) return undefined;
    return trusted.visibility ?? 'public';
}

/** The code a publish of a withdrawn package answers when its producer does not restore it (./store.ts). */
export const PACKAGE_WITHDRAWN = 'PACKAGE_WITHDRAWN' as const;

/** What a publish of a withdrawn package that its producer may not restore answers: what happened and how the owner restores it. */
export function withdrawnPublishMessage(packageIdValue: string, withdrawnAt: string): string {
    const name = packageIdValue.replace(/^pkg:[^/]+\//, '');
    return `The data package ${packageIdValue} was withdrawn by its owner on ${withdrawnAt}, so a scheduled run, `
        + 'a run after a source change, an extension, a workflow step or an app does not publish it again. Nothing was written. '
        + `To restore it, the owner publishes it again (POST /v1/datapackages or aimeat_datapackage_publish), or runs its data product by hand `
        + `(POST /v1/dataproducts/${encodeURIComponent(name)}/run, or aimeat_dataproduct with action "run").`;
}

/** The descriptor address and the tables of one version, as the audience record keeps them (./audience-record.ts). */
export function versionFactsOf(descriptor: Pick<Descriptor, 'resources'>, descriptorUrl: string): RecordedVersionFacts {
    return {
        descriptorUrl,
        resources: (descriptor.resources ?? []).map(r => ({
            name: r.name, rowCount: r.rowCount ?? 0, fields: r.schema?.fields?.length ?? 0,
            ...(typeof r.bytes === 'number' ? { bytes: r.bytes } : {}),
            ...(r.title ? { title: r.title } : {}),
        })),
    };
}

/** The mutable pointer for a consumer following the newest version. Clears any recorded failure:
 *  a successful publish IS the answer to "the last attempt broke". `restore`: may this publish bring a
 *  withdrawn package back (./store.ts restoresWithdrawn); when it may not and the package is withdrawn
 *  by the time the record is written, nothing is written and the answer names the withdrawal. */
export async function writeLatest(
    deps: StoreDeps, ownerGhii: string, name: string, contentHash: string, descriptorUrl: string, at: string,
    visibility: string, opts: { personalPublicConfirmed?: LatestPointer['personalPublicConfirmed']; facts?: RecordedVersionFacts; restore: boolean; expectCurrent?: string; producer?: PackageProducer } & VersionMaterial,
): Promise<Awaited<ReturnType<typeof recordPackageAudience>>> {
    // The owner's confirmation of a public package from personal data stays with the package
    // (./personal-guard.ts): the one this publish carried, else the one the service recorded
    // (./audience-record.ts), never the earlier pointer's word. Every other field of the earlier
    // pointer is the old version's. The EXCHANGE sale terms stay with the package too
    // (services/exchange/datapackage.ts, D5.1): the pointer carries a copy of the service's record of
    // them (./sale-terms-record.ts), not the earlier pointer's word.
    const before = await readPointer(deps, ownerGhii, name);
    const confirmed = opts.personalPublicConfirmed
        ?? (await trustedAudienceOf(deps.storage, deps.config.nodeId, ownerGhii, name, before)).personalPublicConfirmed;
    const sold = await saleTermsOf(deps.storage, deps.config.nodeId, ownerGhii, name, before);
    const produced = opts.producer ? await producerFields(deps.storage, ownerGhii, opts.producer) : keptProducerFields(before);
    const pointer: LatestPointer = {
        packageId: packageId(localAccountName(ownerGhii), name),
        name, contentHash, descriptorUrl, updatedAt: at, visibility,
        ...produced,
        ...(confirmed ? { personalPublicConfirmed: confirmed } : {}),
        ...(sold ? { exchange: sold } : {}),
    };
    // The audience the reads decide on, written before the pointer moves, so the pointer never names
    // a version the record does not (./audience-record.ts).
    // The version's address and tables go on the record too, which the catalogue listing reads them from.
    // The withdrawal is asked again inside the record's compare-and-swap: the owner may have withdrawn
    // the package while this publish wrote its files. Refused, the pointer does not move.
    const recorded = await recordPackageAudience(deps.storage, ownerGhii, name, contentHash, visibility, confirmed, opts.facts, {
        restore: opts.restore, ...(opts.expectCurrent !== undefined ? { expectCurrent: opts.expectCurrent } : {}), ...(opts.history !== undefined ? { history: opts.history } : {}),
        ...(opts.personal ? { personal: opts.personal } : {}),
    });
    if (!recorded.ok) return recorded;
    await writeStorageFile(deps, ownerGhii, {
        key: latestKey(name),
        data: Buffer.from(JSON.stringify(pointer, null, 2) + '\n', 'utf8'),
        mimeType: 'application/json; charset=utf-8',
        visibility: fileVisibilityOf(visibility),
    });
    await runLatestHooks(deps.storage, ownerGhii, name, pointer);
    return { ok: true };
}


/**
 * The catalogue side: a knowledge package so the data package appears where people and agents look
 * for knowledge. `content_type: 'dataset'` because the union is closed and `dataset` is already the
 * right word for this; inventing `data-package` would be a type change for no gain.
 *
 * Deterministic id from the packageId, so re-publishing a version updates the entry instead of
 * accumulating one manifest per run — which at a daily cadence is 365 manifests a year for one
 * package, and the memory-key budget is 1000.
 */
export async function upsertCatalogueEntry(
    deps: StoreDeps, ownerGhii: string, descriptor: Descriptor, descriptorUrl: string, visibility: string,
): Promise<void> {
    const root = catalogueKeyRoot(descriptor.aimeat.packageId);
    const key = `${root}/manifest`;
    const now = new Date().toISOString();
    const existing = await deps.storage.getMemory(ownerGhii, key);
    const manifest = {
        type: 'knowledge-package',
        name: descriptor.title ?? descriptor.name,
        version: bare(descriptor.aimeat.contentHash).slice(0, 12),
        author: ownerGhii,
        created: (existing?.value as { created?: string } | undefined)?.created ?? now,
        updated: now,
        content_type: 'dataset',
        // The descriptor's keywords are the catalogue's tags, which DCAT reads as dcat:keyword.
        tags: [...new Set(['data-package', 'frictionless', descriptor.name, ...(descriptor.keywords ?? [])])],
        language: 'en',
        maturity: 'stable',
        synthesis: { level: 'original', description: descriptor.aimeat.changes },
        references: (descriptor.aimeat.sources ?? []).map(s => ({ url: s.url ?? '', title: s.title ?? '' })),
        entries: descriptor.resources.map(r => ({
            key: `${root}/${r.name}`,
            title: r.title ?? r.name,
            visibility: catalogueEntryVisibilityOf(visibility),
        })),
        links: [],
        // Listed in the public catalogue only when the package is public; else the package's own
        // audience (services/knowledge-record/audience.ts reads it).
        sharing: { catalog_listed: visibility === 'public', allow_clone: false, toll_morsels: 0, audience: catalogueAudienceOf(visibility) },
        // The pointer back to the canonical bytes. The catalogue never holds them: a knowledge
        // package is a collection of memory entries, and memory does not carry files.
        x_aimeat_datapackage: {
            packageId: descriptor.aimeat.packageId,
            contentHash: descriptor.aimeat.contentHash,
            descriptorUrl,
            // What a listing of every package needs without reading a file (./catalogue-facts.ts):
            // the DCAT feed, discovery and the sitemap read these and nothing else.
            name: descriptor.name,
            ...(descriptor.title ? { title: descriptor.title } : {}),
            ...(descriptor.description ? { description: descriptor.description } : {}),
            ...(licenseOf(descriptor) ? { license: licenseOf(descriptor) } : {}),
            // The title and description per language, for DCAT's language-tagged literals.
            ...(i18nTitles(descriptor) ? { i18n: i18nTitles(descriptor) } : {}),
            ...(descriptor.aimeat.producer?.schedule ? { schedule: descriptor.aimeat.producer.schedule } : {}),
            producerKind: descriptor.aimeat.producer?.kind,
            resources: descriptor.resources.map(r => ({
                name: r.name, rowCount: r.rowCount, fields: r.schema.fields.length, bytes: r.bytes,
                ...(r.title ? { title: r.title } : {}),
            })),
        },
    };
    // The catalogue rows carry the descriptor's record: they describe the same version, publicly.
    const aiProvenanceId = descriptor.aimeat.aiProvenanceId;
    await deps.storage.setMemory({
        key, ownerGaii: ownerGhii, value: manifest,
        ...(aiProvenanceId ? { aiProvenanceId } : {}),
        visibility: manifestRecordVisibility(manifest), tags: ['knowledge-package', 'dataset', 'data-package'], ttlHours: null,
        version: existing ? existing.version + 1 : 1,
        createdAt: existing?.createdAt ?? now, updatedAt: now,
    });
    // One entry per resource, holding its schema — so an agent that found the package through the
    // catalogue learns the columns without fetching a single byte of data.
    for (const r of descriptor.resources) {
        const entryKey = `${root}/${r.name}`;
        const prev = await deps.storage.getMemory(ownerGhii, entryKey);
        await deps.storage.setMemory({
            key: entryKey, ownerGaii: ownerGhii,
            value: {
                resource: r.name, rowCount: r.rowCount, bytes: r.bytes, hash: r.hash,
                schema: r.schema,
                csvUrl: publicUrl(deps.config.baseUrl, ownerGhii, `${packageKeyRoot(descriptor.name)}/${bare(descriptor.aimeat.contentHash)}/${r.path}`),
            },
            ...(aiProvenanceId ? { aiProvenanceId } : {}),
            visibility: entryRecordVisibility(catalogueEntryVisibilityOf(visibility)), tags: ['knowledge-entry', 'dataset'], ttlHours: null,
            version: prev ? prev.version + 1 : 1,
            createdAt: prev?.createdAt ?? now, updatedAt: now,
        });
    }
    invalidateDatasetFacts();
    // A public version landed (a new one, or the package raised to public): its public page goes to
    // IndexNow, under the node's SEO switches (./announce.ts). In the background; it never fails this.
    if (visibility === 'public') void announcePublicDataset(deps, descriptor.aimeat.packageId);
}

/** The title and description per language a version carries, without the attribution; undefined when none. */
export function i18nTitles(descriptor: Descriptor): Record<string, { title?: string; description?: string }> | undefined {
    const out: Record<string, { title?: string; description?: string }> = {};
    for (const [lang, w] of Object.entries(descriptor.aimeat.i18n ?? {})) {
        if (w?.title || w?.description) out[lang] = { ...(w.title ? { title: w.title } : {}), ...(w.description ? { description: w.description } : {}) };
    }
    return Object.keys(out).length ? out : undefined;
}

/** The licence a version names: the provenance block's, else the descriptor's first licence. */
export function licenseOf(descriptor: Descriptor): string | undefined {
    return descriptor.aimeat.license ?? descriptor.licenses?.[0]?.name;
}

/**
 * Give one stored version an audience and point `latest.json` at it: every file of the version is
 * rewritten at the audience's tier where it differs (same bytes, same provenance record), then the
 * pointer, then, with `catalogue`, the catalogue entry. Refuses when the version's descriptor is not
 * stored, before anything is written. Refuses a withdrawn package too, unless `restore` says the caller
 * decided that this publish brings it back (./store.ts publishPackage, which asks who publishes): an
 * approved publish request made before the withdrawal does not make the package public again.
 */
export async function setVersionAudience(
    deps: StoreDeps, ownerGhii: string, name: string, contentHash: string, visibility: string,
    opts: { catalogue: boolean; personalPublicConfirmed?: LatestPointer['personalPublicConfirmed']; restore?: boolean; expectCurrent?: string; producer?: PackageProducer } & VersionMaterial,
): Promise<{ ok: true; descriptorUrl: string } | { ok: false; message: string; code?: typeof PACKAGE_WITHDRAWN | 'VERSION_MOVED'; withdrawnAt?: string }> {
    const dKey = descriptorKey(name, contentHash);
    const descriptorFile = await deps.storage.getStorageFile(ownerGhii, dKey);
    if (!descriptorFile) return { ok: false, message: 'the version is not stored' };
    const descriptor = parseDescriptor(descriptorFile.data, dKey);
    if (!descriptor) return { ok: false, message: 'the descriptor stored for the version is not readable' };
    if (!opts.restore) {
        const { withdrawnAt } = await trustedAudienceOf(deps.storage, deps.config.nodeId, ownerGhii, name, await readPointer(deps, ownerGhii, name));
        if (withdrawnAt) {
            return { ok: false, code: PACKAGE_WITHDRAWN, withdrawnAt, message: `the data package was withdrawn on ${withdrawnAt}, after this was asked; its owner restores it by publishing it again` };
        }
    }
    const tier = fileVisibilityOf(visibility);
    const root = `${packageKeyRoot(name)}/${bare(contentHash)}/`;
    const files = (await deps.storage.listStorageFiles(ownerGhii)).filter(f => f.key.startsWith(root) && f.visibility !== tier);
    const retiered: Array<{ file: NonNullable<Awaited<ReturnType<typeof deps.storage.getStorageFile>>> }> = [];
    const putAt = (file: NonNullable<Awaited<ReturnType<typeof deps.storage.getStorageFile>>>, at: typeof tier) => writeStorageFile(deps, ownerGhii, {
        key: file.key, data: file.data, mimeType: file.mimeType, visibility: at,
        ...(file.tags?.length ? { tags: file.tags } : {}),
        ...(file.aiProvenanceId ? { aiProvenanceId: file.aiProvenanceId } : {}),
    });
    for (const meta of files) {
        const file = await deps.storage.getStorageFile(ownerGhii, meta.key);
        if (!file) continue;
        const written = await putAt(file, tier);
        if (!written.ok) return { ok: false, message: `storing ${file.key} failed: ${written.message}` };
        retiered.push({ file });
    }
    // The version's own audience, recorded on its descriptor file (./audience.ts versionOpenTo): an
    // organism audience and a private one share a tier, so the tier alone cannot say which it is.
    await deps.storage.updateFileTagsByKey(ownerGhii, dKey, withAudienceTag(descriptorFile.tags, visibility));
    const descriptorUrl = publicUrl(deps.config.baseUrl, ownerGhii, dKey);
    const pointed = await writeLatest(deps, ownerGhii, name, contentHash, descriptorUrl, new Date().toISOString(), visibility, {
        ...(opts.personalPublicConfirmed ? { personalPublicConfirmed: opts.personalPublicConfirmed } : {}),
        facts: versionFactsOf(descriptor, descriptorUrl),
        restore: !!opts.restore,
        ...(opts.producer ? { producer: opts.producer } : {}),
        ...(opts.expectCurrent !== undefined ? { expectCurrent: opts.expectCurrent } : {}),
        ...(opts.history !== undefined ? { history: opts.history } : {}),
        ...(opts.personal ? { personal: opts.personal } : {}),
    });
    if (!pointed.ok) {
        // Withdrawn, or moved to a newer version, while the files were re-tiered: they go back to the tier
        // and the tag they had, so the refused publish changes nothing (change-prover, secaudit m11, m13).
        for (const { file } of retiered) await putAt(file, file.visibility);
        await deps.storage.updateFileTagsByKey(ownerGhii, dKey, descriptorFile.tags ?? []);
        if (pointed.movedTo !== undefined) return { ok: false, code: 'VERSION_MOVED', message: 'the data package got a new version after the request was made' };
        return { ok: false, code: PACKAGE_WITHDRAWN, withdrawnAt: pointed.withdrawnAt, message: `the data package was withdrawn on ${pointed.withdrawnAt}; its owner restores it by publishing it again` };
    }
    if (opts.catalogue) await upsertCatalogueEntry(deps, ownerGhii, descriptor, descriptorUrl, visibility);
    return { ok: true, descriptorUrl };
}
