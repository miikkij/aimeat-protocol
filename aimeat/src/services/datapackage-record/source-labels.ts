/**
 * @file src/services/datapackage-record/source-labels.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package version built from classified content keeps the labels of what it was
 *   built from (secaudit2026nov08 round 14,
 *   dataproduct/sources-memory:records-source-drops-source-record-labels; secaudit2026nov08b round 15).
 *
 *   WHY. A data product over a workspace records space reads the records as its maker and writes their
 *   rows into the maker's own package files. A record another member wrote, labelled for fewer readers
 *   than the organism (a list of people or roles, hidden from AI, ranked above an agent's clearance),
 *   was then readable through the package by every reader of the package, because a reader's access
 *   to the rows was decided on the package file, which carries no label of its sources. The
 *   classification design says a copy of labelled content keeps the label's reader rules
 *   (classification/label-rows.ts: "publishing never makes an unlabelled copy").
 *
 *   HOW. At the build, the label address of every item the rows were copied from (in the scopes where
 *   classification is on) is the version's label source, recorded in the maker's service namespace
 *   under `datapkg-labels.<name>.<hash>` (services/service-records.ts), which no memory route writes.
 *   Every read of the version's rows (store.ts loadResourceRows) and of its files through GET /v1/pub
 *   asks the classification reader about those items as well as the file: a reader that one of their
 *   labels keeps out reads no row, a reader every label admits reads as before. The labels are read
 *   live, so a label set or raised later on any of the items reaches the package at once. An item in a
 *   container (an organism, a workspace, an app) is recorded with classification off too, since a
 *   regulated data domain is named on a container and holds whatever the classification switch says;
 *   with classification off an AI or anonymous reader is asked about those items, a person reads as
 *   before. A product whose items neither a label nor a register can reach records nothing.
 *
 *   ONE ITEM PER LABEL IS ASKED. The audience, the AI rule and the clearance a label sets are the same
 *   for every item that carries it, so a read groups the recorded items by their effective label (read
 *   live, in the policy of each item's scope) and asks the reader about one item of each label: the
 *   audit log gets one row per label, not one per record. An AI or anonymous reader passes a label
 *   hidden from AI only through a person's exception on one item, so for such a label every item is
 *   asked. A version copied from more than SOURCE_TARGETS_KEPT items records one item per label instead,
 *   so the record stays bounded; for those versions a label set later on an item not recorded does
 *   not reach the version (the next build records it).
 *
 *   WHY NOT ONE ITEM BY RANK (round 14 kept the highest-ranked item only). Rank does not order a
 *   label's audience or its AI rule (classification/levels.ts weakerFields compares them apart), so a
 *   lower-ranked label with a narrower audience was dropped, and a label set after the build on any
 *   item but the picked one never reached the version (secaudit2026nov08b round 15,
 *   datapackage/source-labels:single-rank-picked-source-stands-for-all-labels).
 * @structure SOURCE_LABELS_PREFIX · SOURCE_TARGETS_KEPT · versionSourceTargets · onePerLabel · recordVersionLabelSource ·
 *   versionLabelSources · packageCopyTargets · fileCopyTargets · hiddenByLabelSources · hiddenBySourceLabel ·
 *   protectedRows · packageVersionOfFile · packageFileHiddenBySourceLabel · storedFileShownTo · readStoredFileShownTo ·
 *   storedFilesShownTo
 * @usage
 *   const targets = await versionSourceTargets(deps, sources.flatMap(s => s.labelSources ?? []));
 *   if (await hiddenBySourceLabel(deps, reader, ownerGhii, name, hash)) return null;
 *   const file = meta ? await storedFileShownTo({ storage, config }, reader, gaii, key, meta) : undefined;
 * @version-history
 *   2026-12-29 — The label sources of a package on a node whose id is one word are asked too, now that
 *     its accounts have a service namespace (security review portion 90).
 *   v2.6.0 — 2026-12-14 — The regulated domain of a version's sources holds whatever the classification
 *     mode: versionSourceTargets records an item in a container also with classification off or with no
 *     active policy in its scope (one per container above the bound); hiddenByLabelSources asks an AI
 *     reader about every item, also one in a scope with no policy; storedFileShownTo and
 *     storedFilesShownTo ask the version's sources for an AI or anonymous reader with classification
 *     off too. A package built from a regulated workspace used to give an outside AI reader its rows
 *     and CSV in clear (security audit 2026-12, F-efb0be9ce0).
 *   v2.5.1 — 2026-12-14 — `whole` only where the content is served: storedFileShownTo and
 *     packageFileHiddenBySourceLabel take it (default true, the bytes), and storedFilesShownTo asks
 *     without it, so a list names a protect or drop file and package file with its details protected,
 *     as before 2.5.0 (change review of C4).
 *   v2.5.0 — 2026-12-14 — A stored file's bytes are asked with `whole`: content of a regulated domain
 *     whose details an outside AI reader gets only replaced or removed is held back from that reader
 *     instead of served whole with a mark saying "protected". A version's rows are structured, so
 *     protectedRows() replaces or removes the details in them by the path a record read takes, and only
 *     local and block hold them back. An AI reader asks every item of a version, also with
 *     classification off, since the domain is the operator's setting and is decided per container
 *     (coherence review 2026-12, C4).
 *   v2.4.0 — 2026-11-13 — readStoredFileShownTo: the file read with that ask, for GET /v1/memory/files/:key
 *     and the MCP storage resource (structure programme 2026-11, unit 2b).
 *   v2.3.0 — 2026-11-13 — storedFilesShownTo: the same ask for a list of stored files (structure
 *     programme 2026-11, unit 7).
 *   v2.2.0 — 2026-11-08 — storedFileShownTo: the file's own label and the version's labels in one ask, for
 *     the reads of a stored file other than GET /v1/pub; packageFileHiddenBySourceLabel asks nothing for a
 *     file in an agent's or an app's namespace, whose service namespace does not exist (secaudit2026nov08b
 *     round 15b).
 *   v2.1.0 — 2026-11-08 — packageCopyTargets and fileCopyTargets: what a copy of a package version or
 *     of a stored file carries, for a derived product (secaudit2026nov08b round 15).
 *   v2.0.0 — 2026-11-08 — Every copied item is the label source, not the highest-ranked one; the read
 *     asks one item per effective label; a recorded single target still reads (secaudit2026nov08b round 15).
 *   v1.0.0 — 2026-11-08 — Initial (secaudit2026nov08 round 14).
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { serviceRecords } from '../service-records.js';
import { activePolicies, type ContentReader } from '../classification/reader.js';
import { effectiveLabels } from '../classification/effective.js';
import { labelById, type ClassificationLabel } from '../classification/defaults.js';
import { fileTarget, targetId } from '../classification/labels.js';
import { containersOf } from '../classification/containers.js';
import { bare, resourceKey } from './contract.js';
import { hasServiceNamespace } from '../../utils/service-namespace.js';

/** The service-owned prefix, in the package owner's service namespace. */
export const SOURCE_LABELS_PREFIX = 'datapkg-labels.';

/** Above this many copied items a version records one item per label (see the file header). */
export const SOURCE_TARGETS_KEPT = 2000;

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'classificationMode' | 'nodeId'> };

/** The stored value: `{ targets }`. A single target is a version recorded by round 14. */
interface StoredSources { targets: ContentLabelTarget[] }

const isTarget = (v: unknown): v is ContentLabelTarget => {
    const t = v as Partial<ContentLabelTarget> | null;
    return !!t && typeof t === 'object' && typeof t.kind === 'string' && typeof t.scope === 'string' && typeof t.key === 'string';
};
const parseStored = (v: unknown): StoredSources | null => {
    if (isTarget(v)) return { targets: [{ kind: v.kind, scope: v.scope, key: v.key }] };
    const list = (v as { targets?: unknown } | null)?.targets;
    return Array.isArray(list) ? { targets: list.filter(isTarget) } : null;
};
const records = (storage: Storage) => serviceRecords<StoredSources>(storage, SOURCE_LABELS_PREFIX, { parse: parseStored });
const recordKey = (name: string, contentHash: string) => `${name}.${bare(contentHash)}`;
const plain = (t: ContentLabelTarget): ContentLabelTarget => ({ kind: t.kind, scope: t.scope, key: t.key });

/** The items grouped by effective label, per scope where classification is on. */
async function labelGroups(deps: Deps, targets: readonly ContentLabelTarget[]): Promise<Array<{ label: ClassificationLabel | null; items: ContentLabelTarget[] }>> {
    const policies = await activePolicies(deps, targets.map(t => t.scope));
    const groups = new Map<string, { label: ClassificationLabel | null; items: ContentLabelTarget[] }>();
    for (const [scope, policy] of policies) {
        const list = targets.filter(t => t.scope === scope);
        const eff = await effectiveLabels(deps.storage, policy, list);
        for (const t of list) {
            const id = eff.get(targetId(t))?.label ?? policy.defaultLabel;
            const g = `${scope}\u0000${id}`;
            const cur = groups.get(g) ?? { label: labelById(policy, id) ?? labelById(policy, policy.defaultLabel) ?? null, items: [] };
            cur.items.push(t);
            groups.set(g, cur);
        }
    }
    return [...groups.values()];
}

/** The nearest container an item sits in, as the address a regulated register names, else null. */
const nearestContainer = (t: ContentLabelTarget): string | null => {
    const near = containersOf(t)[0]?.target;
    return near ? targetId(near) : null;
};

/**
 * The items a version records as its label source: every distinct one that a label or a regulated data
 * domain can reach, or, above SOURCE_TARGETS_KEPT, one per effective label and one per container. A
 * label reaches an item in a scope where classification is on. A regulated domain reaches an item that
 * sits in a container (an organism, a workspace, an app), because a register names containers, and it
 * holds with classification off too (compliance/regulated-ai.ts); the register is read live, so one
 * written after the build still reaches the version. Null when neither reaches any item.
 */
export async function versionSourceTargets(deps: Deps, targets: readonly ContentLabelTarget[]): Promise<ContentLabelTarget[] | null> {
    if (!targets.length) return null;
    const distinct = new Map<string, ContentLabelTarget>();
    for (const t of targets) if (isTarget(t)) distinct.set(targetId(t), plain(t));
    const policies = await activePolicies(deps, [...distinct.values()].map(t => t.scope));
    const kept = [...distinct.values()].filter(t => policies.has(t.scope) || nearestContainer(t) !== null);
    if (!kept.length) return null;
    if (kept.length <= SOURCE_TARGETS_KEPT) return kept;
    // Above the bound: one item per label where a label reaches, and one item per container, since a
    // regulated domain is decided per container (protectedRows asks one item per container too).
    const out = new Map<string, ContentLabelTarget>();
    for (const t of await onePerLabel(deps, kept.filter(x => policies.has(x.scope)))) out.set(targetId(t), t);
    const containers = new Set<string>();
    for (const t of kept) {
        const c = nearestContainer(t);
        if (c === null || containers.has(c)) continue;
        containers.add(c);
        out.set(targetId(t), t);
    }
    return [...out.values()];
}

/** One item of each effective label among the targets, in the scopes where classification is on. */
export async function onePerLabel(deps: Deps, targets: readonly ContentLabelTarget[]): Promise<ContentLabelTarget[]> {
    return (await labelGroups(deps, targets)).map(g => g.items[0]!);
}

/** Record (or, with null or none, clear) the label source of one version of `name`. Written before the version is readable. */
export async function recordVersionLabelSource(
    storage: Storage, ownerGhii: string, name: string, contentHash: string, targets: readonly ContentLabelTarget[] | null,
): Promise<void> {
    const r = records(storage);
    if (targets?.length) { await r.put(ownerGhii, recordKey(name, contentHash), { targets: targets.map(plain) }); return; }
    await r.delete(ownerGhii, recordKey(name, contentHash));
}

/** The label source of one version: the items it was copied from, none when it was built from no labelled source. */
export async function versionLabelSources(storage: Storage, ownerGhii: string, name: string, contentHash: string): Promise<ContentLabelTarget[]> {
    return (await records(storage).get(ownerGhii, recordKey(name, contentHash)))?.targets ?? [];
}

/**
 * What a copy of one resource of a package version carries: the version's own label source and the
 * label of the resource file itself, so a product or an extension that reads the rows and publishes
 * them again keeps the readers of both (secaudit2026nov08b round 15,
 * dataproduct/sources-io:derived-product-drops-upstream-version-label-source).
 */
export async function packageCopyTargets(
    storage: Storage, ownerGhii: string, name: string, contentHash: string, resource: string,
): Promise<ContentLabelTarget[]> {
    const key = resourceKey(name, contentHash, resource);
    const meta = await storage.getStorageFileMeta(ownerGhii, key);
    return [...(await versionLabelSources(storage, ownerGhii, name, contentHash)), fileTarget(ownerGhii, key, meta?.workspaceRef)];
}

/** What a copy of one stored file carries: its own label, and a package version's label source when it is a package file. */
export async function fileCopyTargets(storage: Storage, ownerGaii: string, key: string, workspaceRef?: string | null): Promise<ContentLabelTarget[]> {
    const v = packageVersionOfFile(key);
    return [fileTarget(ownerGaii, key, workspaceRef), ...(v ? await versionLabelSources(storage, ownerGaii, v.name, v.hash) : [])];
}

/**
 * True when one of the items' labels keeps this reader out. One item per label is asked (file header).
 * `opts.whole` (the default): the caller serves the original bytes, so a regulated domain whose details
 * an outside AI reader gets only protected or removed holds it back (regulated-gate.ts ShowPath;
 * coherence review 2026-12, C4). The rows of a version are structured and pass protectedRows() instead,
 * so their read says `whole: false` and only local and block hold them back here. The domain's mode
 * holds with classification off too and is decided per container, not per label, so an AI reader
 * asks every item.
 */
export async function hiddenByLabelSources(
    deps: Deps, reader: Pick<ContentReader, 'show' | 'kind'>, targets: readonly ContentLabelTarget[], opts: { whole?: boolean } = {},
): Promise<boolean> {
    if (!targets.length) return false;
    const path = { whole: opts.whole ?? true };
    const aiReader = reader.kind === 'ai' || reader.kind === 'anonymous';
    if (deps.config.classificationMode === 'off') {
        return aiReader && (await reader.show(targets, t => t, path)).length < targets.length;
    }
    const groups = await labelGroups(deps, targets);
    const firsts = groups.map(g => g.items[0]!);
    if (firsts.length && (await reader.show(firsts, t => t, path)).length < firsts.length) return true;
    // An exception a person made for one item does not open the other items of a label hidden from AI,
    // and a regulated domain is decided per item: every item not asked yet is asked, also one in a
    // scope with no active policy, which labelGroups leaves out.
    if (!aiReader) return false;
    const asked = new Set(firsts.map(targetId));
    const rest = targets.filter(t => !asked.has(targetId(t)));
    return rest.length > 0 && (await reader.show(rest, t => t, path)).length < rest.length;
}

/** True when the version's label source keeps this reader out (and with it every row of the version). */
export async function hiddenBySourceLabel(
    deps: Deps, reader: Pick<ContentReader, 'show' | 'kind'>, ownerGhii: string, name: string, contentHash: string,
    opts: { whole?: boolean } = {},
): Promise<boolean> {
    return hiddenByLabelSources(deps, reader, await versionLabelSources(deps.storage, ownerGhii, name, contentHash), opts);
}

/**
 * The rows of a version as this reader may get them: for an AI reader outside this server, a regulated
 * domain's protect mode replaces the identifying details and drop removes them, by the same path a
 * record read takes (reader.show() and regulated-gate.ts, which protect the item they are given; here
 * the item is the whole table). Local and block answer null, the version held back, as show() holds a
 * record. A person, a local model and content in no regulated domain get the rows unchanged. One ask per
 * container the items sit in (`targets`: the resource file and the version's label source), since a
 * register names a container (coherence review 2026-12, C4).
 */
export async function protectedRows<R>(
    reader: Pick<ContentReader, 'show' | 'kind'>, targets: readonly ContentLabelTarget[], rows: R[],
): Promise<R[] | null> {
    if (reader.kind !== 'ai' && reader.kind !== 'anonymous') return rows;
    const byContainer = new Map<string, ContentLabelTarget>();
    for (const t of targets) {
        const near = containersOf(t)[0]?.target;
        const id = near ? targetId(near) : `${t.scope}\u0000own`;
        if (!byContainer.has(id)) byContainer.set(id, t);
    }
    let out = rows;
    for (const t of byContainer.values()) {
        const [table] = await reader.show([{ rows: out }], () => t);
        if (!table) return null;
        out = table.rows;
    }
    return out;
}

/** `datapkg/{name}/{hash}/{rest}`: the package and version a stored file belongs to, else null. */
const VERSION_FILE_RE = /^datapkg\/([a-z0-9][a-z0-9-]{0,62}[a-z0-9])\/([a-f0-9]{64})\/.+$/;

/** The package name and version hash of a stored package file, else null. */
export function packageVersionOfFile(key: string): { name: string; hash: string } | null {
    const m = VERSION_FILE_RE.exec(key);
    return m ? { name: m[1]!, hash: m[2]! } : null;
}

/**
 * True when `key` is a file of a package version whose label source keeps this reader out (GET /v1/pub).
 * A package belongs to an account identity, whose service namespace holds its label source; a file of
 * that shape in an agent's or an app's namespace is no package file and asks nothing.
 */
export async function packageFileHiddenBySourceLabel(
    deps: Deps, reader: Pick<ContentReader, 'show' | 'kind'>, ownerGhii: string, key: string, opts: { whole?: boolean } = {},
): Promise<boolean> {
    const v = packageVersionOfFile(key);
    return v && hasServiceNamespace(ownerGhii) ? hiddenBySourceLabel(deps, reader, ownerGhii, v.name, v.hash, opts) : false;
}

/**
 * Whether a file read asks the version's label sources: always with classification on, and with it off
 * for an AI or anonymous reader, whom a regulated data domain still reaches (hiddenByLabelSources asks
 * nothing else with classification off). A person's read with classification off reads no record.
 */
const sourcesAsked = (deps: Deps, reader: Pick<ContentReader, 'kind'>): boolean =>
    deps.config.classificationMode !== 'off' || reader.kind === 'ai' || reader.kind === 'anonymous';

/**
 * The stored file as this reader may see it, else undefined: the file's own label and, for a file of a
 * package version, the labels the version keeps, the two GET /v1/pub asks. A read that hands a stored
 * file's content to a caller asks here, so a reader GET /v1/pub answers 404 gets the file nowhere else
 * (secaudit2026nov08b round 15b). The caller serves the file's bytes by default, so the ask is `whole`
 * (C4); a caller that reads or changes only the file's metadata passes `whole: false` and gets the
 * record with its details protected, as a list does.
 */
export async function storedFileShownTo<F extends { workspaceRef?: string | null }>(
    deps: Deps, reader: Pick<ContentReader, 'show' | 'kind'>, ownerGaii: string, key: string, file: F, opts: { whole?: boolean } = {},
): Promise<F | undefined> {
    const path = { whole: opts.whole ?? true };
    const [shown] = await reader.show([file], () => fileTarget(ownerGaii, key, file.workspaceRef), path);
    if (!shown || !sourcesAsked(deps, reader)) return shown;
    return await packageFileHiddenBySourceLabel(deps, reader, ownerGaii, key, path) ? undefined : shown;
}

/**
 * One stored file read from `ownerGaii`'s namespace and asked storedFileShownTo, else undefined (absent,
 * or hidden from this reader). GET /v1/memory/files/:key and the MCP storage resource read a file here,
 * so the read and the ask around it are one function (structure programme 2026-11, unit 2b).
 */
export async function readStoredFileShownTo(
    deps: Deps, reader: Pick<ContentReader, 'show' | 'kind'>, ownerGaii: string, key: string,
): Promise<Awaited<ReturnType<Deps['storage']['getStorageFile']>> | undefined> {
    const stored = await deps.storage.getStorageFile(ownerGaii, key);
    return stored ? await storedFileShownTo(deps, reader, ownerGaii, key, stored) : undefined;
}

/**
 * The stored files of a list this reader may see, in their order: the ask storedFileShownTo makes for
 * one file, made for a list, so a file the read answers as absent is not named by a list either.
 * GET /v1/memory/files and the MCP storage resource list ask here; until 2026-11-13 the route listed
 * an agent the files its own download refused (structure programme 2026-11, unit 7).
 */
export async function storedFilesShownTo<F extends { key: string; ownerGaii: string; workspaceRef?: string | null }>(
    deps: Deps, reader: Pick<ContentReader, 'show' | 'kind'>, files: F[],
): Promise<F[]> {
    // A list serves metadata, not bytes: a file in a regulated domain whose details an outside AI
    // reader gets only protected is listed with them protected, as before; only local and block keep
    // it out of the list (coherence review 2026-12, C4, narrowed after the change review).
    const metadata = { whole: false };
    const shown = await reader.show(files, f => fileTarget(f.ownerGaii, f.key, f.workspaceRef), metadata);
    if (!sourcesAsked(deps, reader)) return shown;
    const hidden = await Promise.all(shown.map(f => packageFileHiddenBySourceLabel(deps, reader, f.ownerGaii, f.key, metadata)));
    return shown.filter((_, i) => !hidden[i]);
}
