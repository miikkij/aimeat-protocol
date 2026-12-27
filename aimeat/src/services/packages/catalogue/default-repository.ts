/**
 * @file services/packages/catalogue/default-repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The package repository this node's settings name, and its catalogue as the person
 *   reading the Apps view sees it (aimeat-apps catalogue/sovelluskatalogi-suunnitelma.md, B1, B3).
 *
 *   NO PEERING NEEDED. The node reads the repository's public catalogue (GET /v1/packages/catalogue)
 *   and pulls a public package from it (package-pull.ts, `repository: true`) without the repository
 *   knowing it, so every node sees the catalogue, also one that bought nothing. A private package is
 *   still served only to a node the repository holds as a peer, signed, as before.
 *
 *   THE SETTINGS ARE CHECKED AGAINST THE CARD. Before the catalogue is shown, the repository's own
 *   node card must name the node id and the Ed25519 key the settings name; an address changed without
 *   its key is a refusal, not a catalogue from somewhere else. The packages themselves are proved by
 *   their attestation against the same key when they are pulled. The card answer is kept an hour and
 *   the catalogue five minutes, in this process only.
 *
 *   EACH ENTRY'S STATE is the reader's own: whether they hold a copy pulled from this repository,
 *   whether it is installed, and whether the repository has a newer version than the copy.
 * @structure DefaultRepository · Distribution · CatalogueView · defaultRepository(config) · fetchCatalogue(deps) ·
 *   fetchPrivateListing(deps, repo) · catalogueFor(deps, owner) · languagesOf(e, entries) · catalogueLine(e, entries) · forgetCatalogue()
 * @usage const view = await catalogueFor({ storage, config }, owner);
 * @version-history
 *   2026-12-21 — A private entry carries `picture_key` (pictureKeyOf), which the open picture route
 *     asks for its pictures (catalogue-pictures.ts; security review portion 29, F-3e097f08ec).
 *   v1.6.0 — 2026-12-20 — An AI's list line names the languages of each entry's own screens (languagesOf): what
 *     its catalogue fields say, else for a set the languages all its packages share
 *     (wish-app-catalogue-cards-show-the-app-s-languages; the browser's twin is public/views/profile/packages/get-state.js).
 *   v1.5.1 — 2026-12-13 — `place_sale.bought` only while the seller holds the purchase (or did not answer),
 *     so a refunded purchase no longer reads as bought beside Buy.
 *   v1.5.0 — 2026-12-11 — A package a selling node sells this AIMEAT carries `place_sale` (the seller's price,
 *     renewal and details, and who here bought it; place-buy.ts); a bought package listed publicly keeps its
 *     `distribution`, and once its updates ended a newer version is `updates_ended`, not an update
 *     (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   v1.4.0 — 2026-12-05 — catalogueFor lists this node's own packages first (catalogue-here.ts), each
 *     entry says its `source`, and a missing or failing repository no longer hides them: the answer is
 *     ok with `repository: null` and `repository_error` (the Packages page redesign).
 *   v1.3.0 — 2026-12-04 — The private packages the repository serves this AIMEAT come after the public
 *     catalogue, from its signed listing, each with `distribution` (wish-private-packages-distributed-
 *     to-aimeat-groups-seen-in-get-ap, D).
 *   v1.2.0 — 2026-12-04 — A set's state: `set_installed` when the record its install keeps names a
 *     package, and an update when the repository has a newer version; a set has no instance of its
 *     own, so it read "not installed" after every install.
 *   v1.1.0 — 2026-12-04 — An entry without catalogue fields is left out, also from a repository of an
 *     older version that still lists one.
 *   v1.0.0 — 2026-12-03 — Initial (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B1, B3).
 */
import { createHmac } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { pseudonymKey } from '../../security/pseudonym-key.js';
import { safeFetch, stripTrailingSlashes } from '../../../utils/url-validator.js';
import { readBodyCapped } from '../../../utils/read-capped.js';
import { readNodeCard } from '../../node/card.js';
import { getPackageFor } from '../compose/package-read.js';
import { bundleOfPackage } from '../../install-set/set-spec.js';
import { appliedRecordKey, RECORD_SPEC } from '../../install-set/set-record-key.js';
import { NS_INSTALL_SETS } from '../../install-set/set-trust.js';
import type { CatalogueEntry } from './catalogue-listing.js';
import { signedPackageHeaders } from '../peer/package-node-auth.js';
import { noticeDistributions } from '../distribution/internal/distribution-notices.js';
import { hereEntries, type HereEntry } from './internal/catalogue-here.js';
import { placeOffers, placeBuyOf } from './internal/place-buy.js';
import type { PeerInfo } from '../../federation.js';
import { logger } from '../../../utils/logger.js';

export interface DefaultRepository {
    url: string;
    nodeId: string;
    publicKey: string;
}

/** The repository the settings name, or null when the URL is empty. */
export function defaultRepository(config: Pick<AimeatConfig, 'packageRepositoryUrl' | 'packageRepositoryNodeId' | 'packageRepositoryPublicKey'>): DefaultRepository | null {
    const url = (config.packageRepositoryUrl ?? '').trim();
    if (!url) return null;
    return { url: stripTrailingSlashes(url), nodeId: config.packageRepositoryNodeId, publicKey: config.packageRepositoryPublicKey };
}

type Fail = { ok: false; status: number; code: string; message: string };
/** `peers` is needed only to ask a selling node its prices (place-buy.ts); without it a paid entry has no `place_sale`. */
type Deps = { storage: Storage; config: AimeatConfig; peers?: Map<string, PeerInfo> };

const CARD_TTL_MS = 60 * 60_000;
const LIST_TTL_MS = 5 * 60_000;
const MAX_LIST_BYTES = 8 * 1024 * 1024;
// process-local: a second process reads the repository's card once more; nothing is wrong, only one more request.
const cards = new Map<string, { at: number; ok: true } | { at: number; ok: false; fail: Fail }>();
// process-local: a second process reads the catalogue once more within five minutes; the same list comes back.
const lists = new Map<string, { at: number; entries: CatalogueEntry[] }>();

/** Whether the repository's own card names the node id and key the settings name. */
async function cardMatches(repo: DefaultRepository, timeoutMs: number, now: number): Promise<Fail | null> {
    const key = `${repo.url}|${repo.nodeId}|${repo.publicKey}`;
    const hit = cards.get(key);
    if (hit && now - hit.at < CARD_TTL_MS) return hit.ok ? null : hit.fail;
    const card = await readNodeCard(repo.url, timeoutMs);
    // Not kept: the next look asks again.
    if (!card.ok) return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: `The package repository at ${repo.url} did not answer (${card.detail}).` };
    let fail: Fail | null = null;
    if (card.nodeId !== repo.nodeId || card.publicKey !== repo.publicKey) {
        fail = {
            ok: false, status: 502, code: 'REPOSITORY_KEY_MISMATCH',
            message: `The package repository at ${repo.url} is ${card.nodeId} with another key than this node's settings name. An operator checks AIMEAT_PACKAGE_REPOSITORY_URL, _NODE_ID and _PUBLIC_KEY.`,
        };
    }
    cards.set(key, fail ? { at: now, ok: false, fail } : { at: now, ok: true });
    return fail;
}

/** The repository's public catalogue, or why it could not be read. */
export async function fetchCatalogue(deps: Deps, opts: { now?: number; fresh?: boolean } = {}): Promise<{ ok: true; repository: DefaultRepository; entries: CatalogueEntry[] } | Fail> {
    const repo = defaultRepository(deps.config);
    if (!repo) return { ok: false, status: 404, code: 'NO_REPOSITORY', message: 'This node names no package repository. An operator sets one with AIMEAT_PACKAGE_REPOSITORY_URL.' };
    const now = opts.now ?? Date.now();
    const timeoutMs = deps.config.federationTimeoutMs ?? 10_000;
    const mismatch = await cardMatches(repo, timeoutMs, now);
    if (mismatch) return mismatch;
    const cached = lists.get(repo.url);
    if (cached && !opts.fresh && now - cached.at < LIST_TTL_MS) return { ok: true, repository: repo, entries: cached.entries };
    let res: Response;
    try {
        res = await safeFetch(`${repo.url}/v1/packages/catalogue`, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
        return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: `The package repository at ${repo.url} did not answer (${String(err).slice(0, 160)}).` };
    }
    if (res.status === 404) {
        await readBodyCapped(res, 64 * 1024);   // the status is the answer; the body is only released
        return { ok: false, status: 502, code: 'REPOSITORY_NO_CATALOGUE', message: `The package repository at ${repo.url} does not offer a catalogue yet: it runs an older version.` };
    }
    if (!res.ok) {
        await readBodyCapped(res, 64 * 1024);   // the status is the answer; the body is only released
        return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: `The package repository at ${repo.url} answered ${res.status}.` };
    }
    const raw = await readBodyCapped(res, MAX_LIST_BYTES);
    if (!raw) return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: 'The catalogue is larger than this node reads.' };
    let entries: CatalogueEntry[];
    try {
        const body = JSON.parse(raw.toString('utf8')) as { data?: { packages?: unknown } };
        entries = Array.isArray(body?.data?.packages) ? body.data.packages.filter(isEntry) : [];
    } catch (err) {
        return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: `The catalogue is not JSON: ${String(err).slice(0, 120)}` };
    }
    lists.set(repo.url, { at: now, entries });
    return { ok: true, repository: repo, entries };
}

/** How this AIMEAT holds a private package, as the repository's signed listing says. */
export interface Distribution {
    /** `bought` through a seller, or `distributed` to this AIMEAT by an AIMEAT group. */
    source: 'bought' | 'distributed';
    /** Versions made after this are not served to this AIMEAT; null while the updates continue. */
    updates_until: string | null;
}

type PrivateEntry = CatalogueEntry & { distribution: Distribution };

// process-local: a second process reads the signed listing once more within five minutes; the same rows come back.
const privateLists = new Map<string, { at: number; entries: PrivateEntry[] }>();

/** A private row of the signed listing as a catalogue entry, or null when it is not one. */
function privateEntryOf(v: unknown): PrivateEntry | null {
    const r = v as Record<string, unknown> | null;
    if (!r || r.visibility !== 'private' || typeof r.group_id !== 'string' || !r.group_id.includes('::')
        || typeof r.name !== 'string' || typeof r.version !== 'string') return null;
    const str = (x: unknown, d = ''): string => (typeof x === 'string' ? x : d);
    return {
        group_id: r.group_id, name: r.name, version: r.version, published_at: str(r.published_at),
        changelog: str(r.changelog), description: str(r.description), category: str(r.category, 'other'),
        // A private package with no catalogue fields is shown with its name and description
        // (Jouni, 4.12.2026, decision 5): it was distributed to this AIMEAT, so it can be installed.
        catalog: r.catalog && typeof r.catalog === 'object' ? r.catalog as CatalogueEntry['catalog'] : null,
        parts: Array.isArray(r.parts) ? r.parts as CatalogueEntry['parts'] : [],
        price: null,
        ...(Array.isArray(r.includes) ? { includes: (r.includes as unknown[]).filter((x): x is string => typeof x === 'string') } : {}),
        distribution: {
            source: r.source === 'bought' ? 'bought' : 'distributed',
            updates_until: typeof r.updates_until === 'string' ? r.updates_until : null,
        },
    };
}

/**
 * The private packages the repository serves this AIMEAT: its signed listing (GET
 * /v1/federation/packages there, signed as this node), each row with its catalogue fields. An AIMEAT
 * the repository holds in no group is refused there, which reads as no private packages. Called after
 * fetchCatalogue, which checked the repository's card against the configured key.
 */
export async function fetchPrivateListing(deps: Deps, repo: DefaultRepository, opts: { now?: number; fresh?: boolean } = {}): Promise<
    { ok: true; entries: PrivateEntry[] } | Fail
> {
    const now = opts.now ?? Date.now();
    const cached = privateLists.get(repo.url);
    if (cached && !opts.fresh && now - cached.at < LIST_TTL_MS) return { ok: true, entries: cached.entries };
    const timeoutMs = deps.config.federationTimeoutMs ?? 10_000;
    let res: Response;
    try {
        const url = `${repo.url}/v1/federation/packages`;
        res = await safeFetch(url, {
            headers: await signedPackageHeaders(deps.storage, deps.config, '*', repo.nodeId, url),
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (err) {
        return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: `The package repository at ${repo.url} did not answer (${String(err).slice(0, 160)}).` };
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) {
        // Not a peer there, or no repository role: nothing is distributed to this AIMEAT.
        await readBodyCapped(res, 64 * 1024);   // the status is the answer; the body is only released
        privateLists.set(repo.url, { at: now, entries: [] });
        return { ok: true, entries: [] };
    }
    if (!res.ok) {
        await readBodyCapped(res, 64 * 1024);   // the status is the answer; the body is only released
        return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: `The package repository at ${repo.url} answered ${res.status}.` };
    }
    const raw = await readBodyCapped(res, MAX_LIST_BYTES);
    if (!raw) return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: 'The signed listing is larger than this node reads.' };
    let entries: PrivateEntry[];
    try {
        const body = JSON.parse(raw.toString('utf8')) as { data?: { packages?: unknown } };
        entries = (Array.isArray(body?.data?.packages) ? body.data.packages : []).map(privateEntryOf)
            .filter((e): e is PrivateEntry => e !== null);
    } catch (err) {
        return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: `The signed listing is not JSON: ${String(err).slice(0, 120)}` };
    }
    privateLists.set(repo.url, { at: now, entries });
    return { ok: true, entries };
}

/** How this AIMEAT holds a private package of the default repository, or null when it is not one. */
export async function distributionOf(deps: Deps, groupId: string): Promise<Distribution | null> {
    const read = await fetchCatalogue(deps);
    if (!read.ok) return null;
    const priv = await fetchPrivateListing(deps, read.repository);
    return priv.ok ? priv.entries.find(e => e.group_id === groupId)?.distribution ?? null : null;
}

/**
 * The daily check: read the signed listing again and tell this AIMEAT's operators what is new, ending
 * or ended (distribution-notices.ts). Never throws; a repository that does not answer is tried tomorrow.
 */
export async function checkDistributedPackages(deps: Deps): Promise<number> {
    try {
        const read = await fetchCatalogue(deps, { fresh: true });
        if (!read.ok) return 0;
        const priv = await fetchPrivateListing(deps, read.repository, { fresh: true });
        return priv.ok && priv.entries.length ? await noticeDistributions(deps, priv.entries) : 0;
    } catch (err) {
        logger.warn('The daily check of the distributed packages stopped', { error: String(err) });
        return 0;
    }
}

/** An entry the Apps view can show: a package with its catalogue fields. A repository of an older
 *  version lists packages without them too (a node's reference packages), and those are left out. */
function isEntry(v: unknown): v is CatalogueEntry {
    const e = v as Partial<CatalogueEntry> | null;
    return !!e && typeof e.group_id === 'string' && e.group_id.includes('::') && typeof e.name === 'string' && typeof e.version === 'string'
        && !!e.catalog && typeof e.catalog === 'object';
}

export interface CatalogueState {
    /** The reader's own copy of the package, pulled from this repository, or null. */
    local_group_id: string | null;
    /** The repository version that copy was pulled at, or null. */
    local_source_version: string | null;
    /** The reader's install of that copy, or null. */
    instance_id: string | null;
    /** For a set: the reader installed it (its packages are the instances; the set itself has none). */
    set_installed: boolean;
    auto_update: boolean | null;
    /** True when the repository has a newer version than the copy that is installed. */
    update_available: boolean;
    /** True when this AIMEAT's updates of a bought package ended and a newer version is not served to it. */
    updates_ended?: boolean;
}

/**
 * For a package a selling node sells this AIMEAT (place-buy.ts): the seller's answer (state, price,
 * renewal, the seller's details, `held` with the update date when this AIMEAT holds it) and who here
 * bought it.
 */
export type PlaceSale = Record<string, unknown> & { bought?: { by: string; at: string } | null };

export type CatalogueView = CatalogueEntry & {
    source: 'repository'; state: CatalogueState; distribution?: Distribution; place_sale?: PlaceSale;
    /** A private entry's picture key: GET /v1/package-catalogue/picture serves its pictures with `&k=` (pictureKeyOf). */
    picture_key?: string;
};

/**
 * The key that opens the pictures of a private entry of the repository's signed listing, for one group:
 * an HMAC under the node's own pseudonym key (classification/internal/pseudonymise.ts), so only the signed-in
 * view that lists the entry gives it. The picture route is open, as an <img> sends no session, and it
 * answered a private group's pictures to anybody who named it, which told whether a private package was
 * distributed to this node (security review portion 29, F-3e097f08ec).
 */
export async function pictureKeyOf(deps: Pick<Deps, 'storage' | 'config'>, groupId: string): Promise<string> {
    const key = await pseudonymKey(deps.storage, deps.config.nodeId);
    return createHmac('sha256', key).update(`catalogue-picture\u0000${groupId}`).digest('hex').slice(0, 32);
}

/**
 * The catalogue with each entry's state for `owner`: the repository's public catalogue, and after it the
 * private packages the repository serves this AIMEAT, each with `distribution` (how it is held and until
 * when it gets updates). A failed read of the private ones leaves the public catalogue standing and
 * names the failure in `private_error`.
 */
export async function catalogueFor(deps: Deps, owner: string, opts: { now?: number; fresh?: boolean } = {}): Promise<{
    ok: true; repository: { url: string; node_id: string } | null; entries: Array<CatalogueView | HereEntry>;
    repository_error?: { code: string; message: string }; private_error?: string;
}> {
    // This node's own packages come first and stand whatever the repository answers (catalogue-here.ts).
    const here = await hereEntries(deps, owner);
    const read = await fetchCatalogue(deps, opts);
    if (!read.ok) return { ok: true, repository: null, entries: here, repository_error: { code: read.code, message: read.message } };
    const fromRepository = await repositoryEntries(deps, owner, read, opts);
    // On the repository itself a package is both: the repository's entry stands, as every other node sees it.
    const listed = new Set(fromRepository.entries.map(e => e.group_id));
    return { ...fromRepository, entries: [...here.filter(e => !listed.has(e.group_id)), ...fromRepository.entries] };
}

/** The repository's entries, public and then private, with `owner`'s state of each. */
async function repositoryEntries(
    deps: Deps, owner: string, read: { repository: DefaultRepository; entries: CatalogueEntry[] }, opts: { now?: number; fresh?: boolean },
): Promise<{ ok: true; repository: { url: string; node_id: string }; entries: CatalogueView[]; private_error?: string }> {
    const priv = await fetchPrivateListing(deps, read.repository, opts);
    // What is new in them is told to this AIMEAT's operators once (distribution-notices.ts).
    if (priv.ok && priv.entries.length) {
        await noticeDistributions(deps, priv.entries)
            .catch(err => logger.warn('Could not tell the operators about the distributed packages', { error: String(err) }));
    }
    const listed = new Set(read.entries.map(e => e.group_id));
    // A package on sale is listed publicly too (catalogue-listing.ts); bought, it keeps how it is held.
    const held = new Map(priv.ok ? priv.entries.map(e => [e.group_id, e.distribution] as const) : []);
    const all: Array<CatalogueEntry & { distribution?: Distribution }> = [
        ...read.entries.map(e => (held.has(e.group_id) ? { ...e, distribution: held.get(e.group_id) } : e)),
        ...(priv.ok ? priv.entries.filter(e => !listed.has(e.group_id)) : []),
    ];
    const now = opts.now ?? Date.now();
    const entries: CatalogueView[] = [];
    for (const e of all) {
        const localGroupId = `${e.group_id.split('::')[0]}::${owner}`;
        const copy = await getPackageFor(deps.storage, localGroupId, owner);
        const fromHere = copy?.upstream && copy.upstream.node === read.repository.nodeId && copy.upstream.groupId === e.group_id ? copy : null;
        const { instances } = fromHere
            ? await deps.storage.listInstances({ owner, packageGroupId: localGroupId, status: 'installed', limit: 1, offset: 0 })
            : { instances: [] };
        const inst = instances[0] ?? null;
        const sourceVersion = fromHere?.upstream?.version ?? null;
        // A set makes no instance of its own (its packages do); it is installed when the record its
        // install keeps names at least one package, and the person installs it again to take a newer one.
        const setRecord = !inst && !!fromHere && !!bundleOfPackage(fromHere)
            ? (await deps.storage.getMemory(NS_INSTALL_SETS, appliedRecordKey(owner, localGroupId)))?.value as { spec?: string; packages?: Record<string, unknown> } | undefined
            : undefined;
        const setInstalled = setRecord?.spec === RECORD_SPEC && Object.keys(setRecord.packages ?? {}).length > 0;
        // The updates ended, and this version came after: the repository does not serve it here.
        const until = e.distribution?.updates_until ? Date.parse(e.distribution.updates_until) : NaN;
        const updatesEnded = Number.isFinite(until) && until < now && Date.parse(e.published_at) > until;
        entries.push({
            ...e,
            source: 'repository',
            state: {
                local_group_id: fromHere ? localGroupId : null,
                local_source_version: sourceVersion,
                instance_id: inst?.id ?? null,
                set_installed: setInstalled,
                auto_update: inst ? inst.autoUpdate === true : null,
                // Newer at the repository than the copy, or a newer copy here than the one installed.
                update_available: !updatesEnded && (!!inst || setInstalled) && ((!!sourceVersion && e.version > sourceVersion) || (!!inst && inst.packageVersion !== fromHere?.version)),
                ...(updatesEnded ? { updates_ended: true } : {}),
            },
            // A private entry's pictures open with this key, which only this signed-in view gives.
            ...(listed.has(e.group_id) ? {} : { picture_key: await pictureKeyOf(deps, e.group_id) }),
        });
    }
    // A package a selling node sells this AIMEAT: the seller's price and details, and who here bought it.
    const paid = entries.filter(e => e.sellers?.length);
    if (paid.length && deps.peers) {
        const sold = await placeOffers({ storage: deps.storage, config: deps.config, peers: deps.peers }, read.repository.nodeId, paid, { fresh: opts.fresh });
        for (const e of paid) {
            const offer = sold[e.group_id];
            if (!offer) continue;
            const buy = await placeBuyOf(deps.storage, e.group_id);
            // Bought only while the seller holds it: a refunded purchase ends there and leaves this node's
            // record behind (package-place-refund.ts). A seller that did not answer keeps the last word.
            const holds = !!offer.held || offer.state === 'unanswered';
            const by = holds ? buy?.bought_by ?? (offer.held ? buy?.opened_by : undefined) : undefined;
            e.place_sale = { ...offer, bought: by ? { by, at: buy?.bought_at ?? buy?.opened_at ?? '' } : null };
        }
    }
    return {
        ok: true, repository: { url: read.repository.url, node_id: read.repository.nodeId }, entries,
        ...(priv.ok ? {} : { private_error: priv.message }),
    };
}

/** The primary subtag of a language tag: "pt-BR" → "pt". */
const primaryOf = (tag: string): string => tag.split('-')[0].toLowerCase();

/**
 * The languages of an entry's own screens, as BCP 47 tags: what its catalogue fields say, else, for a set
 * that installs other packages and names none itself, the languages every one of them has. A set with a
 * package that is not in the list, or that names no languages, gets none: the node cannot say then.
 * public/views/profile/packages/get-state.js languagesOf reads the same way in the browser.
 */
export function languagesOf(
    e: { catalog?: { languages?: string[] } | null; includes?: string[] },
    entries: ReadonlyArray<{ group_id: string; catalog?: { languages?: string[] } | null }>,
): string[] {
    const own = e.catalog?.languages ?? [];
    if (own.length || !(e.includes ?? []).length) return own;
    const inside = (e.includes ?? []).map(g => entries.find(o => o.group_id === g)?.catalog?.languages ?? []);
    if (inside.some(l => !l.length)) return [];
    return inside.reduce((acc, l) => acc.filter(tag => l.some(t => primaryOf(t) === primaryOf(tag))), inside[0]);
}

/**
 * One entry as a line of a list an AI reads: what it is, for whom, what it needs, what it costs and
 * where the reader stands, without the long presentation and the data maps, which one entry asked by
 * its group id carries in full.
 */
export function catalogueLine(e: CatalogueView | HereEntry, entries: ReadonlyArray<CatalogueView | HereEntry> = []): Record<string, unknown> {
    return {
        source: e.source,
        ...('distribution' in e && e.distribution ? { distribution: e.distribution } : {}),
        ...('author' in e ? { author: e.author } : {}),
        ...('account_sale' in e && e.account_sale ? { account_sale: e.account_sale } : {}),
        ...('place_sale' in e && e.place_sale ? { place_sale: e.place_sale } : {}),
        ...(e.uses?.length ? { uses: e.uses } : {}),
        group_id: e.group_id, name: e.catalog?.name ?? e.name, summary: e.catalog?.summary ?? e.description,
        version: e.version, category: e.catalog?.category ?? e.category, audience: e.catalog?.audience ?? [],
        languages: languagesOf(e, entries),
        requires: (e.catalog?.requires ?? []).map(r => ({ kind: r.kind, ...(r.name ? { name: r.name } : {}), why: r.why.en })),
        demo: e.catalog?.demo ?? null, price: e.price, state: e.state,
    };
}

/** Forget what was read, so the next look asks the repository again. For tests and a settings change. */
export function forgetCatalogue(): void {
    cards.clear();
    lists.clear();
    privateLists.clear();
}
