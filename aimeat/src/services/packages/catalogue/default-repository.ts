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
 * @structure DefaultRepository · defaultRepository(config) · fetchCatalogue(deps) · catalogueFor(deps, owner)
 * @usage const view = await catalogueFor({ storage, config }, owner);
 * @version-history
 *   v1.2.0 — 2026-12-04 — A set's state: `set_installed` when the record its install keeps names a
 *     package, and an update when the repository has a newer version; a set has no instance of its
 *     own, so it read "not installed" after every install.
 *   v1.1.0 — 2026-12-04 — An entry without catalogue fields is left out, also from a repository of an
 *     older version that still lists one.
 *   v1.0.0 — 2026-12-03 — Initial (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B1, B3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { safeFetch, stripTrailingSlashes } from '../../../utils/url-validator.js';
import { readBodyCapped } from '../../../utils/read-capped.js';
import { readNodeCard } from '../../node/card.js';
import { getPackageFor } from '../compose/package-read.js';
import { bundleOfPackage } from '../../install/set-spec.js';
import { appliedRecordKey, RECORD_SPEC } from '../../install/set-record-key.js';
import { NS_INSTALL_SETS } from '../../install/set-trust.js';
import type { CatalogueEntry } from './catalogue-listing.js';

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
type Deps = { storage: Storage; config: AimeatConfig };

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
}

/** The catalogue with each entry's state for `owner`. */
export async function catalogueFor(deps: Deps, owner: string, opts: { now?: number; fresh?: boolean } = {}): Promise<
    { ok: true; repository: { url: string; node_id: string }; entries: Array<CatalogueEntry & { state: CatalogueState }> } | Fail
> {
    const read = await fetchCatalogue(deps, opts);
    if (!read.ok) return read;
    const entries: Array<CatalogueEntry & { state: CatalogueState }> = [];
    for (const e of read.entries) {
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
        entries.push({
            ...e,
            state: {
                local_group_id: fromHere ? localGroupId : null,
                local_source_version: sourceVersion,
                instance_id: inst?.id ?? null,
                set_installed: setInstalled,
                auto_update: inst ? inst.autoUpdate === true : null,
                // Newer at the repository than the copy, or a newer copy here than the one installed.
                update_available: (!!inst || setInstalled) && ((!!sourceVersion && e.version > sourceVersion) || (!!inst && inst.packageVersion !== fromHere?.version)),
            },
        });
    }
    return { ok: true, repository: { url: read.repository.url, node_id: read.repository.nodeId }, entries };
}

/**
 * One entry as a line of a list an AI reads: what it is, for whom, what it needs, what it costs and
 * where the reader stands, without the long presentation and the data maps, which one entry asked by
 * its group id carries in full.
 */
export function catalogueLine(e: CatalogueEntry & { state: CatalogueState }): Record<string, unknown> {
    return {
        group_id: e.group_id, name: e.catalog?.name ?? e.name, summary: e.catalog?.summary ?? e.description,
        version: e.version, category: e.catalog?.category ?? e.category, audience: e.catalog?.audience ?? [],
        requires: (e.catalog?.requires ?? []).map(r => ({ kind: r.kind, ...(r.name ? { name: r.name } : {}), why: r.why.en })),
        demo: e.catalog?.demo ?? null, price: e.price, state: e.state,
    };
}

/** Forget what was read, so the next look asks the repository again. For tests and a settings change. */
export function forgetCatalogue(): void {
    cards.clear();
    lists.clear();
}
