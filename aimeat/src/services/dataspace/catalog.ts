/**
 * @file src/services/dataspace/catalog.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The DSP catalog of this node for one participant (plan doc-mvwxcas3dom3, D8.2): the
 *   data packages that participant may see, each a Dataset with its Offers and one pull Distribution.
 *
 *   WHAT A PARTICIPANT SEES. A package is a Dataset for it when at least one offer stands:
 *     open      the package is public (the same list the DCAT feed reads, services/datapackage/
 *               catalogue-facts.ts publicDatasetFacts), and the data intermediation setting lets data
 *               be offered openly (services/data-intermediation-rule/gate.ts);
 *     share     the owner shared the package by name with this participant's party (a live share);
 *     exchange  the package is listed on EXCHANGE with a money price, and the gate lets it be listed.
 *   A withdrawn package is no Dataset. A package of an owner who neither published it publicly, shared
 *   it with the participant nor listed it is not there at all, and its id answers 404.
 *
 *   THE SHAPE. A Catalog with `participantId` (this node), one DataService whose endpointURL is the DSP
 *   base, and `dataset` only when there is one (its schema has minItems 1). A Dataset carries `dct:title`,
 *   `dct:description`, `dct:license` and `dcat:keyword` when the package states them, its Offers
 *   (./policy.ts) and the Distribution `HttpData-PULL` through that DataService.
 * @structure DatasetView · OfferEntry · catalogPage · datasetFor · datasetJson · catalogJson · offerById ·
 *   pricedTermsOf · CATALOG_PAGE
 * @usage const { datasets } = await catalogPage(deps, participant, 0, CATALOG_PAGE); res.json(catalogJson(config, datasets));
 * @version-history
 *   2026-12-30 — A package whose stored files or listing do not read leaves its own dataset out of the page and
 *     is logged, and a dataset's words are cut as the public catalogue cuts them (security review portion 98, V2-6).
 *   2026-12-27 — A closed account's packages are offered to nobody new (consumer accounts phase 5).
 *   2026-12-23 — catalogPage (it replaces visibleDatasets) builds the offers of one page only, and one dataset reads the listings of its own
 *     owner instead of the node's (security review portion 48, F-1e5a14980a).
 *   2026-12-22 — pricedTermsOf: the price a listing asks now, also read beside the price of a signed request
 *     (./owner.ts; security review portion 36, coherence C1).
 *   v1.0.3 — 2026-11-02 — An open offer also needs the service's recorded audience to be public, beside the
 *     public listing (secaudit2026nov02d round 13).
 *   v1.0.2 — 2026-11-02 — A share offer carries the share's pinned version, so the agreement's share keeps
 *     it (secaudit2026nov02d round 13).
 *   v1.0.1 — 2026-11-01 — A package's existence, withdrawal and usage terms come from the service's
 *     records, not the latest.json pointer (WP9e, incident ...-mvxozs2r).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.2).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { localAccountName } from '../../utils/gaii.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { cutText } from '../../utils/stored-value.js';
import { logger } from '../../utils/logger.js';
import { listedKeywords, publicDatasetFacts } from '../datapackage/catalogue-facts.js';
import { trustedPackageOf } from '../datapackage-record/audience-record.js';
import { saleTermsOf } from '../datapackage-record/sale-terms-record.js';
import { descriptorFor, isLiveShare, packageOfPattern, partySharesOf, shareMetaOf } from '../parties/shares.js';
import { listOfferings, listOfferingsOf, type Offering } from '../exchange/market.js';
import { dataListingRefusal } from '../data-intermediation-rule/gate.js';
import type { PartyRecord } from '../parties/contract.js';
import { DSP_CONTEXT, DSP_PATH, PULL_FORMAT, datasetIdOf, offerIdOf, parseDatasetId, type OfferKind } from '../dataspace-record/contract.js';
import { offerOf, type PricedTerms } from './internal/policy.js';
import { findParticipantParty, participantParties } from './internal/participant.js';
import { nodeParticipantId } from './settings.js';
import type { Participant } from './verifier.js';
import { packageWithheld } from '../stored-files/withheld-file.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The most datasets one catalog page holds; a longer catalog is paged with the Link header. */
export const CATALOG_PAGE = 100;

/** One offer of a dataset, with what it stands on. */
export interface OfferEntry {
    offer: Record<string, unknown>;
    kind: OfferKind;
    /** The share id (share) or the offering id (exchange). */
    ref?: string;
    priced?: PricedTerms;
    /** The share's purpose and end (share), copied into the agreement's share. */
    purpose?: string;
    expires?: string | null;
    /** The version the share pins (share), carried into the agreement's share. */
    pinnedVersion?: string;
}

/** A dataset as this node offers it to one participant. */
export interface DatasetView {
    id: string;
    ownerGhii: string;
    owner: string;
    name: string;
    title?: string;
    description?: string;
    keywords?: string[];
    license?: string;
    offers: OfferEntry[];
}

/** The pieces the offers of one package are made from, gathered once for a whole catalog. */
interface OfferSources {
    publicKeys: Set<string>;
    openAllowed: (owner: string) => Promise<boolean>;
    partyOf: (ownerGhii: string) => Promise<PartyRecord | undefined>;
    offerings: Offering[];
}

/** A data package listing with a money price: the only kind a data space offer is made from. */
const soldPackage = (o: Offering): boolean => o.kind === 'datapackage' && o.surface?.kind === 'datapackage' && o.unit === 'money';

/** With `only`, the listings are those of one package, read from its owner's own records. */
async function sourcesFor(deps: Deps, participant: Participant, only?: { ownerGhii: string; name: string }): Promise<OfferSources> {
    const pub = await publicDatasetFacts(deps.config, deps.storage);
    const gate = new Map<string, boolean>();
    const parties = new Map<string, PartyRecord | undefined>();
    return {
        publicKeys: new Set(pub.map(f => `${f.owner}/${f.name}`)),
        openAllowed: async (owner) => {
            if (!gate.has(owner)) gate.set(owner, !(await dataListingRefusal(deps, { providerOwner: owner, kind: 'datapackage', deliversData: true })));
            return gate.get(owner)!;
        },
        partyOf: async (ownerGhii) => {
            if (!parties.has(ownerGhii)) parties.set(ownerGhii, await findParticipantParty(deps.storage, ownerGhii, participant.id));
            return parties.get(ownerGhii);
        },
        offerings: only
            ? await listOfferingsOf(deps.storage, only.ownerGhii, o => soldPackage(o) && o.surface?.kind === 'datapackage' && o.surface.packageName === only.name)
            : (await listOfferings(deps.storage)).filter(soldPackage),
    };
}

/** The price a data package listing asks now, as its offer states it; null for a listing without a money price. */
export function pricedTermsOf(o: Offering): PricedTerms | null {
    if (o.unit !== 'money' || o.surface?.kind !== 'datapackage') return null;
    const { model } = o.surface;
    const plan = model === 'per_month' ? o.plans.find(p => p.id === 'per_month') : undefined;
    const amount = plan?.model === 'subscription' ? plan.periodPrice : o.basePrice;
    return { amount, currency: o.currency ?? 'EUR', model, offeringId: o.offeringId };
}

/** The offers of one package for the participant, or [] (the package is then no Dataset for it). */
async function offersOf(deps: Deps, src: OfferSources, ownerGhii: string, name: string): Promise<{ offers: OfferEntry[]; view?: Omit<DatasetView, 'offers'> }> {
    const owner = localAccountName(ownerGhii);
    // Existence, withdrawal and usage terms are the service's records, never the pointer file an app
    // with storage:write rewrites (services/datapackage-record/audience-record.ts, sale-terms-record.ts).
    const pkg = await trustedPackageOf(deps.storage, deps.config.nodeId, ownerGhii, name);
    if (!pkg?.trusted.current || pkg.trusted.withdrawnAt) return { offers: [] };
    const usage = (await saleTermsOf(deps.storage, deps.config.nodeId, ownerGhii, name, pkg.pointer))?.usageTerms ?? null;
    const offers: OfferEntry[] = [];
    // Open only when the service recorded the package public (undefined reads as public, as before the
    // boot step), whatever the catalogue listing holds.
    if (src.publicKeys.has(`${owner}/${name}`) && (pkg.trusted.visibility ?? 'public') === 'public' && await src.openAllowed(owner)) {
        offers.push({ kind: 'open', offer: offerOf(offerIdOf(owner, name, 'open'), { usage }) });
    }
    const party = await src.partyOf(ownerGhii);
    if (party && party.status === 'active') {
        for (const s of await partySharesOf(deps.storage, ownerGhii, party, deps.config.nodeId)) {
            if (!isLiveShare(s) || packageOfPattern(s.dataPattern) !== name) continue;
            // A share an agreement made is the agreement's own; it is not offered again.
            if ((s.metadata as Record<string, unknown> | undefined)?.dspAgreement) continue;
            const pin = shareMetaOf(s).pinnedVersion;
            offers.push({
                kind: 'share', ref: s.id, purpose: s.purpose, expires: s.expires, ...(pin ? { pinnedVersion: pin } : {}),
                offer: offerOf(offerIdOf(owner, name, 'share', s.id), { usage, purpose: s.purpose, expires: s.expires }),
            });
        }
    }
    for (const o of src.offerings) {
        if (o.providerGhii !== ownerGhii || o.surface?.kind !== 'datapackage' || o.surface.packageName !== name) continue;
        // Nothing new is sold of a closed account or of a package decided against; the shares above go on.
        if (packageWithheld(ownerGhii, name) || !(await src.openAllowed(owner))) continue;
        const priced = pricedTermsOf(o)!;
        offers.push({ kind: 'exchange', ref: o.offeringId, priced, offer: offerOf(offerIdOf(owner, name, 'exchange', o.offeringId), { usage: o.usageTerms ?? usage, priced }) });
    }
    if (!offers.length) return { offers };
    const d = await descriptorFor(deps.storage, ownerGhii, name);
    const title = cutText(d?.title, INPUT_LIMITS.title);
    const description = cutText(d?.description, INPUT_LIMITS.description);
    const keywords = listedKeywords(d?.keywords);
    const license = cutText(d?.aimeat.license ?? d?.licenses?.[0]?.name, INPUT_LIMITS.url);
    return {
        offers,
        view: {
            id: datasetIdOf(owner, name), ownerGhii, owner, name,
            ...(title ? { title } : {}), ...(description ? { description } : {}),
            ...(keywords.length ? { keywords } : {}), ...(license ? { license } : {}),
        },
    };
}

/** Every package that may be a dataset for the participant; offersOf decides on each. */
async function candidatesOf(deps: Deps, src: OfferSources, participant: Participant): Promise<Array<{ ownerGhii: string; name: string }>> {
    const candidates = new Map<string, { ownerGhii: string; name: string }>();
    const add = (ownerGhii: string, name: string) => candidates.set(`${ownerGhii}|${name}`, { ownerGhii, name });
    for (const f of await publicDatasetFacts(deps.config, deps.storage)) add(f.ownerGhii, f.name);
    for (const { ownerGhii, party } of await participantParties(deps.storage, participant.id)) {
        for (const s of await partySharesOf(deps.storage, ownerGhii, party, deps.config.nodeId)) {
            const pkg = packageOfPattern(s.dataPattern);
            if (pkg && isLiveShare(s)) add(ownerGhii, pkg);
        }
    }
    for (const o of src.offerings) if (o.surface?.kind === 'datapackage') add(o.providerGhii, o.surface.packageName);
    return [...candidates.values()];
}

/**
 * One page of the datasets the participant may see, in the order of their ids: the offers of that page only
 * are built, and of one dataset more, so `next` (where the next page starts) never leads to an empty page.
 */
export async function catalogPage(deps: Deps, participant: Participant, offset: number, limit: number): Promise<{ datasets: DatasetView[]; next?: number }> {
    const src = await sourcesFor(deps, participant);
    const idOf = (c: { ownerGhii: string; name: string }): string => datasetIdOf(localAccountName(c.ownerGhii), c.name);
    const candidates = (await candidatesOf(deps, src, participant)).map(c => ({ ...c, id: idOf(c) }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const datasets: DatasetView[] = [];
    for (let i = offset; i < candidates.length; i++) {
        const { ownerGhii, name } = candidates[i]!;
        let built: Awaited<ReturnType<typeof offersOf>>;
        try {
            built = await offersOf(deps, src, ownerGhii, name);
        } catch (err) {
            // The page holds the packages of every account: one that does not read leaves only itself out.
            logger.warn('dataspace: a package could not be read for the catalogue, so it is left out', { owner: ownerGhii, package: name, error: String(err) });
            continue;
        }
        const { offers, view } = built;
        if (!view || !offers.length) continue;
        if (datasets.length === limit) return { datasets, next: i };
        datasets.push({ ...view, offers });
    }
    return { datasets };
}

/** One dataset by id for the participant, or null when it does not exist or is not offered to it. */
export async function datasetFor(deps: Deps, participant: Participant, id: string): Promise<DatasetView | null> {
    const parsed = parseDatasetId(id);
    if (!parsed) return null;
    const ownerGhii = `${parsed.owner}@${deps.config.nodeId}`;
    const src = await sourcesFor(deps, participant, { ownerGhii, name: parsed.name });
    const { offers, view } = await offersOf(deps, src, ownerGhii, parsed.name);
    return view && offers.length ? { ...view, offers } : null;
}

/** The offer of a dataset with this id, or null. */
export function offerById(ds: DatasetView, offerId: string): OfferEntry | null {
    return ds.offers.find(o => o.offer['@id'] === offerId) ?? null;
}

const serviceId = (config: Pick<AimeatConfig, 'baseUrl'>): string => `${config.baseUrl.replace(/\/+$/, '')}${DSP_PATH}#data-service`;

/** The DataService every distribution names. */
function dataService(config: Pick<AimeatConfig, 'baseUrl'>): Record<string, unknown> {
    return { '@id': serviceId(config), '@type': 'DataService', endpointURL: `${config.baseUrl.replace(/\/+$/, '')}${DSP_PATH}` };
}

/** A Dataset body: inside a Catalog without its own context, alone with it. */
export function datasetJson(config: Pick<AimeatConfig, 'baseUrl'>, ds: Pick<DatasetView, 'id' | 'title' | 'description' | 'keywords' | 'license' | 'offers'>, root = false): Record<string, unknown> {
    return {
        ...(root ? { '@context': [DSP_CONTEXT] } : {}),
        '@id': ds.id, '@type': 'Dataset',
        ...(ds.title ? { 'dct:title': ds.title } : {}),
        ...(ds.description ? { 'dct:description': ds.description } : {}),
        ...(ds.keywords?.length ? { 'dcat:keyword': ds.keywords } : {}),
        ...(ds.license ? { 'dct:license': ds.license } : {}),
        hasPolicy: ds.offers.map(o => o.offer),
        distribution: [{ '@type': 'Distribution', format: PULL_FORMAT, accessService: serviceId(config) }],
    };
}

/** A Catalog body for one page of datasets. */
export function catalogJson(
    config: Pick<AimeatConfig, 'baseUrl' | 'nodeId'> & Partial<Pick<AimeatConfig, 'dataspaceParticipantId'>>,
    datasets: Array<Pick<DatasetView, 'id' | 'title' | 'description' | 'keywords' | 'license' | 'offers'>>,
): Record<string, unknown> {
    return {
        '@context': [DSP_CONTEXT],
        '@id': `urn:aimeat:catalog:${config.nodeId}`,
        '@type': 'Catalog',
        participantId: nodeParticipantId(config),
        service: [dataService(config)],
        ...(datasets.length ? { dataset: datasets.map(d => datasetJson(config, d)) } : {}),
    };
}
