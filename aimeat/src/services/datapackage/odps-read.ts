/**
 * @file src/services/datapackage/odps-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ODPS product sheet of one data package version, projected when it is read.
 *
 *   The sheet used to be written once, at publish, as `odps.yaml` beside the descriptor, and it said
 *   `visibility: public` and "No authentication" for every package, a members, organism or private one
 *   included. An audience also changes after the write (an approved publish request, a re-publish of
 *   the same bytes under another audience), and a stored sheet cannot follow it. So the sheet is now
 *   projected from the descriptor and the version's audience on every read, the way
 *   services/exchange/odps.ts projects an offering's sheet, and nothing is stored for a new version.
 *
 *   The reader is admitted by openPackage (./store.ts), the same audience decision every other read
 *   path asks, so a reader who may not open the package gets null. A withdrawn package answers null too.
 *
 *   The address a version published before 2026-11-01 stored its sheet at
 *   (`/v1/pub/{owner}/datapkg/{name}/{hash}/odps.yaml`) redirects here (odpsRedirectFor), so that
 *   address answers the projection and not the stored text.
 * @structure versionAudienceOf · odpsSheetFor · odpsAddress · odpsRedirectFor
 * @usage
 *   const sheet = await odpsSheetFor({ storage, config }, 'pkg:alice/shortages', nodeId, req.auth);
 *   if (sheet) res.type('text/yaml').send(sheet.yaml);
 * @version-history
 *   2026-12-24 — A package that promises nothing states the schedule the version's producer has now.
 *   2026-12-14 — versionAudienceOf states the audience the service recorded (trustedAudienceOf), not the
 *     pointer's or a descriptor tag's own word, so the sheet and the schema.org document cannot be made
 *     to say "public, no authentication" by a storage write (secaudit m11, F-7f4db2e4d4).
 *   v1.3.0 — 2026-11-01 — The sheet carries the pricingPlans of the EXCHANGE listing that sells the
 *     package, when one does (the hook D1.2 left; plan D5.1).
 *   v1.2.0 — 2026-11-01 — The sheet carries the package's freshness (./freshness-read.ts; plan D6.1).
 *   v1.1.0 — 2026-11-01 — The sheet names the owner's stated company as `dataHolder` (./data-holder.ts;
 *     plan doc-mvwxcas3dom3, D1.2).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D0.1).
 */
import type { StoreDeps } from './store.js';
import { openPackage, parseRef } from './store.js';
import { readPointer } from './version-audience.js';
import { trustedAudienceOf } from '../datapackage-record/audience-record.js';
import { recordedAudienceOf, type DatapackageReader } from '../datapackage-record/audience.js';
import { bare, descriptorKey, publicUrl, resourceKey, type LatestPointer } from '../datapackage-record/contract.js';
import { descriptorToOdps, odpsToYamlDocument } from './odps.js';
import { localAccountName } from '../../utils/gaii.js';
import { dataHolderFor } from './data-holder.js';
import { packageFreshness } from './freshness-read.js';
import { publishedSchedule } from './internal/producer-zone.js';
import { listOfferings } from '../exchange/market.js';
import { pricingPlans } from '../exchange/odps.js';

/**
 * The audience of one stored version, as the service recorded it (./audience-record.ts trustedAudienceOf,
 * the source every read decides on): the package's when the package points at the version, else the
 * version's own recorded audience, else the tier its descriptor file was stored at, for a version
 * written before the audience was recorded. `pointer` is the stored pointer as read; it names nothing
 * here on its own word, since the generic storage routes write it (F-7f4db2e4d4).
 */
export async function versionAudienceOf(
    deps: StoreDeps, ownerGhii: string, name: string, contentHash: string, pointer: LatestPointer | null,
): Promise<string> {
    const trusted = await trustedAudienceOf(deps.storage, deps.config.nodeId, ownerGhii, name, pointer);
    if (trusted.pointer?.contentHash && bare(trusted.pointer.contentHash) === bare(contentHash)) return trusted.visibility ?? 'public';
    const meta = await deps.storage.getStorageFileMeta(ownerGhii, descriptorKey(name, contentHash));
    const file = meta ? trusted.versionFile(contentHash, meta) : null;
    const recorded = recordedAudienceOf(file?.tags);
    if (recorded) return recorded;
    return file?.visibility === 'public' || file?.visibility === 'members' ? file.visibility : 'private';
}

/** The sheet of the version `ref` names, for a reader the package's audience admits; null otherwise. */
export async function odpsSheetFor(
    deps: StoreDeps, ref: string, nodeId: string, reader: DatapackageReader | null | undefined,
): Promise<{ doc: Record<string, unknown>; yaml: string; contentHash: string } | null> {
    const parsed = parseRef(ref, nodeId);
    const opened = parsed ? await openPackage(deps, ref, nodeId, reader) : null;
    if (!parsed || !opened) return null;
    const d = opened.descriptor;
    const ownerGhii = parsed.ownerGhii;
    const contentHash = d.aimeat.contentHash;
    const audience = await versionAudienceOf(deps, ownerGhii, d.name, contentHash, opened.latest ?? await readPointer(deps, ownerGhii, d.name));
    const freshness = await packageFreshness(deps, ownerGhii, d.name, opened.latest ? { pointer: opened.latest } : {});
    const doc = descriptorToOdps({
        descriptor: d, ownerGhii, baseUrl: deps.config.baseUrl, descriptorUrl: opened.descriptorUrl, audience,
        // The legal entity behind it, when the owner stated a company it can be said to be held by.
        dataHolder: await dataHolderFor(deps, ownerGhii, audience),
        // The package's freshness against its producer's promise (./freshness.ts, D6.1).
        freshness,
        ...(freshness?.promise ? {} : { producerSchedule: await publishedSchedule(deps.storage, ownerGhii, d.aimeat.producer) }),
        // The plans of the EXCHANGE listing that sells this package, when one does (plan D1.2, D5.1).
        pricingPlans: await listedPlansOf(deps, localAccountName(ownerGhii), d.name),
        resourceUrls: Object.fromEntries(d.resources.map(r => [r.name, publicUrl(deps.config.baseUrl, ownerGhii, resourceKey(d.name, contentHash, r.name))])),
    });
    return { doc, yaml: odpsToYamlDocument(doc), contentHash };
}

/**
 * The ODPS pricingPlans of the listed EXCHANGE offerings that sell this package, one row per plan of
 * each currency, with the offering's id beside them; null when nothing sells it.
 */
async function listedPlansOf(deps: StoreDeps, ownerName: string, name: string): Promise<Record<string, unknown> | null> {
    const selling = (await listOfferings(deps.storage)).filter(o => o.kind === 'datapackage' && o.surface?.kind === 'datapackage'
        && o.surface.ownerName === ownerName && o.surface.packageName === name);
    if (!selling.length) return null;
    const lang = 'en';
    const rows = selling.flatMap(o => (((pricingPlans(o, null, lang).declarative as Record<string, unknown[]>)[lang]) ?? [])
        .map(r => ({ ...(r as Record<string, unknown>), notes: `${String((r as { notes?: string }).notes ?? '')} EXCHANGE offering ${o.offeringId}.`.trim() })));
    return { declarative: { [lang]: rows } };
}

/** Where one version's sheet is read: GET /v1/datapackages/{owner}/{name}/odps, pinned to the version. */
export function odpsAddress(baseUrl: string, ownerName: string, name: string, contentHash: string): string {
    return `${baseUrl.replace(/\/+$/, '')}/v1/datapackages/${encodeURIComponent(ownerName)}/${encodeURIComponent(name)}/odps`
        + `?version=sha256:${bare(contentHash)}`;
}

const STORED_SHEET_RE = /^datapkg\/([a-z0-9][a-z0-9-]{0,62}[a-z0-9])\/([a-f0-9]{64})\/odps\.yaml$/;

/**
 * The projection's address for a stored sheet's key under /v1/pub, or null when the key is not a
 * sheet of a package of this node. Answered before the file is looked up, because a version published
 * since 2026-11-01 has no stored sheet.
 */
export function odpsRedirectFor(nodeId: string, ownerGhii: string, key: string): string | null {
    const m = STORED_SHEET_RE.exec(key);
    if (!m || !ownerGhii.endsWith(`@${nodeId}`)) return null;
    return `/v1/datapackages/${encodeURIComponent(localAccountName(ownerGhii))}/${m[1]}/odps?version=sha256:${m[2]}`;
}
