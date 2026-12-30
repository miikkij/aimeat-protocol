/**
 * @file services/packages/install/package-dependencies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The packages a package names in `expects.packages`: decide which of the owner's
 *   installed copies of each one this install uses, install one when there is none to use, and give
 *   the install the names that copy's extensions and cortexes were registered under, so this
 *   package's apps call that copy.
 *
 *   WHY THE AUTHOR DECLARES IT. Every install registers its parts under names of its own
 *   (`{package}-{owner}-{shortId}-{component}`), on purpose: the same package installed twice is two
 *   separate instances with separate extension data. Several packages of one product that each carry
 *   the same extension then get one copy each, and the product's state is split across them. The
 *   platform cannot tell those two cases apart by the extension's name or author, so the author says
 *   which package holds the shared part, and every other package of the product names it here.
 *   Decided by Jouni on 2026-12-05 (wish-a-package-install-reuses-an-extension-the-same-author-s-earl).
 *
 *   WHICH COPY (Jouni, 2026-12-05, after the first version used the owner's oldest copy, so one
 *   owner's two installs of a product for two companies shared one copy and wrote over each other):
 *   1. A package installed by a set install uses the copy that the same set install made, and makes
 *      one when there is none; a second set install of the product gets its own.
 *   2. A package installed on its own uses the copy the caller names, else the one its earlier
 *      install used (an update), else the owner's only copy. With more than one copy and none named,
 *      the install is refused with 409 DEPENDENCY_CHOICE_NEEDED and the copies by their install names,
 *      and the caller names one (`dependency_instances`). With none, it installs one.
 *   3. A copy the owner forked into their own version is never one to use: it no longer follows its
 *      package, so it is left out of every choice.
 *   The copy a package uses is written on its install (`dependencyInstances`), so its updates and
 *   the removal check read it rather than deciding again.
 *
 *   WHERE A COPY IS. A declared group id is the author's (`corp-core::alice`). On the author's node the
 *   owner's install of that group is a copy; on any other node the owner's pulled copy is
 *   `corp-core::<owner>`, and it counts only when its upstream is the declared group. A package this
 *   install must fetch first is pulled from the source its dependent came from: the node's package
 *   repository, or the peer named on its upstream.
 *
 *   ONE COPY OF THE INSTALLER. The dependency is installed by the same installPackage, with every
 *   check it makes (who may see it, purchases, scopes, code approval, config), passed in as
 *   `install` so this file imports no installer and no cycle forms.
 * @structure DependencyEntry · DependencyInstaller · resolveDependencies(deps, caller, pkg, opts) ·
 *   copiesOf(storage, owner, declared) · dependentsOf(storage, instance) · nameMapsOf · nameMapsFrom ·
 *   shortNameOf · isCopyOf · dependencyChoiceOf(input) · dependencyItems · MAX_DEPENDENCY_DEPTH ·
 *   MAX_DEPENDENCY_INSTALLS · dependencyBudget
 * @usage
 *   const deps = await resolveDependencies({ storage, config, peers }, caller, pkg,
 *       { dryRun, chain: [], install: (groupId, o) => installPackage(d, caller, { groupId, dryRun: o.dryRun }, { chain: o.chain }) });
 * @version-history
 *   2026-12-30 — A manifest is read by utils/read-yaml.ts, within its limits (security review portion 98, V8-1).
 *   2026-12-17 — Security review portion 28: a dry run's entry for a package it would install carries
 *     that package's `capabilities` and `capabilities_hash`, and dependencyItems names them for a
 *     request, so the person approves what the dependencies bring (F-9f48e42bc9). One install installs
 *     at most MAX_DEPENDENCY_INSTALLS packages for its whole tree, else 409 DEPENDENCY_TOO_MANY
 *     (F-50d7741f7a). nameMapsFrom is the one name-map rule, which package-migrate.ts reads (remark 5).
 *   v1.1.0 — 2026-12-05 — Which copy: the set install's own, the named one, the earlier one, or the
 *     only one; more than one asks (409 DEPENDENCY_CHOICE_NEEDED); a forked copy is never used. The
 *     owner's oldest copy is no longer the default.
 *   v1.0.0 — 2026-12-05 — Initial. shortNameOf moved here from package-migrate.ts, unchanged.
 */
import { readYaml } from '../../../utils/read-yaml.js';
import type { AimeatConfig } from '../../../config.js';
import type { PeerInfo } from '../../federation.js';
import type {
    Storage, PackageRecord, PackageComponent, PackageInstanceRecord, InstalledComponent,
} from '../../../storage/interface.js';
import { expectsOf } from '../compose/package-expects.js';
import { pullPackage } from '../peer/package-pull.js';
import { defaultRepository } from '../catalogue/default-repository.js';
import { logger } from '../../../utils/logger.js';
import { packageCapabilities, type PackageCapabilities } from './package-capabilities.js';

/** How many packages deep a chain of dependencies may go before the install refuses it. */
export const MAX_DEPENDENCY_DEPTH = 4;
/**
 * How many packages one install may install (and fetch) for the packages it names, the whole tree
 * counted: the depth alone let 20 names a level grow to thousands of installs in one request.
 */
export const MAX_DEPENDENCY_INSTALLS = 40;

/** What is left of one install's MAX_DEPENDENCY_INSTALLS, shared by every level of its tree. */
export interface DependencyBudget { left: number }
export const dependencyBudget = (): DependencyBudget => ({ left: MAX_DEPENDENCY_INSTALLS });
/** The most installs of one owner read for one question, a page at a time. */
const MAX_INSTANCES_READ = 1000;
const PAGE = 100;

/** An installed copy a caller may choose, by the name its install was given. */
export interface DependencyChoice { instance_id: string; label: string; installed_at: string }

/** One declared package and what the install does with it. */
export interface DependencyEntry {
    /** The group id the package declares, the author's. */
    group_id: string;
    /** The owner's installed copy the package uses; null when a dry run would install it or must ask. */
    instance_id: string | null;
    /** True when this install installs it (or, on a dry run, would). */
    installs: boolean;
    /** True when it is not on this node and is fetched from the source the package came from first. */
    pulls?: boolean;
    /** On a dry run: its own install would wait for the owner's approval. */
    would_await_owner?: true;
    /** The copies to choose from, when there is more than one and none was named. */
    choices?: DependencyChoice[];
    /** On a dry run: why the real install would be refused for this package. */
    refusal?: { code: string; message: string };
    /** On a dry run of one this install would install: what its parts can do, as its own preview says (package-capabilities.ts). */
    capabilities?: PackageCapabilities;
    capabilities_hash?: string;
    /** On a dry run: the packages that one names in turn, the same way. */
    dependencies?: DependencyEntry[];
}

/** The install result fields this file reads. */
type InstallOutcome =
    | { ok: true; kind: 'installed'; instance: PackageInstanceRecord }
    | { ok: true; kind: 'dry-run'; preview: { status?: string; capabilities?: PackageCapabilities; capabilities_hash?: string; dependencies?: DependencyEntry[] } }
    | { ok: false; status: number; code: string; message: string; missing?: string[]; target?: PackageRecord };

/** Installs one package version for the same caller: installPackage, passed in. */
export type DependencyInstaller = (groupId: string, opts: { dryRun: boolean; chain: string[]; budget: DependencyBudget }) => Promise<InstallOutcome>;

export interface DependencyDeps { storage: Storage; config: AimeatConfig; peers?: Map<string, PeerInfo> }

export interface DependencyRefusal {
    ok: false; status: number; code: string; message: string;
    missing?: string[]; target?: PackageRecord;
    /** On DEPENDENCY_CHOICE_NEEDED: per declared group, the copies to choose from. */
    choices?: Array<{ group_id: string; instances: DependencyChoice[] }>;
}

export type DependencyResolution =
    | {
        ok: true;
        entries: DependencyEntry[];
        cortexNames: Map<string, string>;
        extensionNames: Map<string, string>;
        /** The installs this call made, newest last, for the caller's rollback. */
        installed: PackageInstanceRecord[];
        /** `{ <declared group>: <instance id> }`: the copy each declared package resolved to, for the install record. */
        uses: Record<string, string>;
    }
    | DependencyRefusal;

/** How the caller resolves: inside a set install, with copies it named, or with its earlier choice. */
export interface DependencyOptions {
    dryRun: boolean;
    chain: string[];
    install: DependencyInstaller;
    /** The set install this install belongs to: only that set install's copies count (rule 1). */
    setInstall?: string;
    /** `{ <declared group>: <instance id> }` the caller named. */
    chosen?: Record<string, string>;
    /** `{ <declared group>: <instance id> }` this install used before (an update). */
    bound?: Record<string, string>;
    /** The installs left for the whole tree this install began; absent starts a new one. */
    budget?: DependencyBudget;
}

/**
 * The `dependency_instances` input: `{ <group id>: <instance id> }`, or a sentence saying what is
 * wrong with it. Absent is `{}`.
 */
export function dependencyChoiceOf(input: unknown): { ok: true; value: Record<string, string> } | { ok: false; message: string } {
    if (input === undefined || input === null) return { ok: true, value: {} };
    if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'dependency_instances is an object: { "<package group id>": "<instance id>" }.' };
    const entries = Object.entries(input as Record<string, unknown>);
    if (entries.length > 20) return { ok: false, message: 'dependency_instances names at most 20 packages.' };
    for (const [g, id] of entries) {
        if (!/^[^:\s]{1,200}::[^:\s]{1,200}$/.test(g) || typeof id !== 'string' || !id || id.length > 100) {
            return { ok: false, message: `dependency_instances: "${g.slice(0, 60)}" must be a package group id with an instance id (a string) as its value.` };
        }
    }
    return { ok: true, value: Object.fromEntries(entries) as Record<string, string> };
}

/**
 * The short name a cortex or extension component was published under.
 *
 * Read from `originalShortName` when the instance carries it. Instances installed before that field
 * existed fall back to the package's own manifest, which is where the registrar read it the first
 * time.
 */
export function shortNameOf(installed: InstalledComponent, comp: PackageComponent | undefined): string | null {
    if (installed.originalShortName) return installed.originalShortName;
    if (!comp) return null;
    try {
        const parsed = JSON.parse(comp.content) as { manifest?: string };
        const manifestStr = parsed.manifest ?? comp.content;
        const meta = (readYaml(manifestStr) ?? {}) as Record<string, unknown>;
        const metadata = (meta.metadata ?? meta) as Record<string, unknown>;
        return (metadata.name as string) || null;
    } catch (err) {
        logger.warn('package-dependencies: could not read a component short name, rewrites may be incomplete',
            { component: installed.componentId, error: String(err) });
        return null;
    }
}

/** Whether a package record is the declared package: the author's own group, or a copy pulled from it. */
export function isCopyOf(pkg: Pick<PackageRecord, 'packageGroupId' | 'upstream'> | null, declared: string): boolean {
    return !!pkg && (pkg.packageGroupId === declared || pkg.upstream?.groupId === declared);
}

/** The groups the owner's copy of a declared package can be in: the author's own, and the owner's pulled copy. */
function groupsFor(declared: string, owner: string): string[] {
    const local = `${declared.split('::')[0]}::${owner}`;
    return local === declared ? [declared] : [declared, local];
}

/** Every installed copy of one group the owner has, a page at a time. */
async function installsOf(storage: Storage, owner: string, groupId: string): Promise<PackageInstanceRecord[]> {
    const out: PackageInstanceRecord[] = [];
    for (let offset = 0; offset < MAX_INSTANCES_READ; offset += PAGE) {
        const { instances } = await storage.listInstances({ owner, packageGroupId: groupId, status: 'installed', limit: PAGE, offset });
        out.push(...instances);
        if (instances.length < PAGE) break;
    }
    return out;
}

/**
 * The owner's installed copies of a declared package that a dependent may use: every install of it
 * except one the owner forked into their own version (rule 3), oldest first.
 */
export async function copiesOf(storage: Storage, owner: string, declared: string): Promise<PackageInstanceRecord[]> {
    const found: PackageInstanceRecord[] = [];
    for (const group of groupsFor(declared, owner)) {
        for (const inst of await installsOf(storage, owner, group)) {
            if (inst.forkedAt) continue;
            if (group === declared || isCopyOf(await storage.getPackage(inst.packageRecordId), declared)) found.push(inst);
        }
    }
    return found.sort((a, b) => a.installedAt.localeCompare(b.installedAt) || a.id.localeCompare(b.id));
}

const choiceOf = (i: PackageInstanceRecord): DependencyChoice => ({ instance_id: i.id, label: i.label, installed_at: i.installedAt });

/** The group on this node that holds a published version of the declared package, or null. */
async function localGroupOf(storage: Storage, owner: string, declared: string): Promise<string | null> {
    for (const group of groupsFor(declared, owner)) {
        const latest = await storage.getLatestPublished(group);
        if (latest && (group === declared || isCopyOf(latest, declared))) return group;
    }
    return null;
}

/** Where a dependency of `pkg` is fetched from: the repository or the peer its dependent came from, or null. */
function sourceOf(config: AimeatConfig, pkg: PackageRecord): { repository: true } | { nodeId: string } | null {
    const node = pkg.upstream?.node;
    if (!node) return null;
    const repo = defaultRepository(config);
    return repo && repo.nodeId === node ? { repository: true } : { nodeId: node };
}

/** The names an installed copy's extensions and cortexes were registered under, keyed by their short names. */
export async function nameMapsOf(
    storage: Storage, instance: PackageInstanceRecord,
): Promise<{ cortexNames: Map<string, string>; extensionNames: Map<string, string> }> {
    return nameMapsFrom(instance, await storage.getPackage(instance.packageRecordId));
}

/**
 * The same maps from a package version already read: the one rule both a dependency's copy and a
 * migration's own rewrites are built by (package-migrate.ts rewritesFor), so a change to the
 * short-name rule reaches both (coherence review portion 28, remark 5).
 */
export function nameMapsFrom(
    instance: PackageInstanceRecord, pkg: Pick<PackageRecord, 'components'> | null,
): { cortexNames: Map<string, string>; extensionNames: Map<string, string> } {
    const byId = new Map((pkg?.components ?? []).map(c => [c.id, c]));
    const cortexNames = new Map<string, string>();
    const extensionNames = new Map<string, string>();
    for (const ic of instance.installedComponents) {
        if (ic.type !== 'cortex' && ic.type !== 'extension') continue;
        const short = shortNameOf(ic, byId.get(ic.componentId));
        if (!short) continue;
        (ic.type === 'cortex' ? cortexNames : extensionNames).set(short, ic.registeredAs);
    }
    return { cortexNames, extensionNames };
}

const refusal = (status: number, code: string, message: string): DependencyRefusal => ({ ok: false, status, code, message });

/** What the install does about one declared group: use a copy, install one, ask, or refuse. */
type CopyPick =
    | { use: PackageInstanceRecord }
    | { install: true }
    | { ask: DependencyChoice[] }
    | DependencyRefusal;

/** Rules 1 to 3 for one declared group (see the file header). */
async function pickCopy(storage: Storage, owner: string, group: string, opts: DependencyOptions): Promise<CopyPick> {
    const copies = await copiesOf(storage, owner, group);
    if (opts.setInstall) {
        const own = copies.find(c => c.setInstall === opts.setInstall);
        return own ? { use: own } : { install: true };
    }
    const named = opts.chosen?.[group];
    if (named) {
        const hit = copies.find(c => c.id === named);
        return hit ? { use: hit } : refusal(400, 'INVALID_INPUT',
            `dependency_instances names ${named} for ${group}, which is not one of your installed copies of it that a package may use (a copy you forked into your own version is not). Nothing was installed.`);
    }
    const earlier = opts.bound?.[group];
    const kept = earlier ? copies.find(c => c.id === earlier) : undefined;
    if (kept) return { use: kept };
    if (copies.length === 0) return { install: true };
    if (copies.length === 1) return { use: copies[0]! };
    return { ask: copies.map(choiceOf) };
}

/**
 * Resolve every package `pkg` declares. On a dry run nothing is installed or pulled, and each entry
 * says what a real install would do; a real install installs what it has to, and a refusal of any of
 * them refuses the whole install with its code (and, when only the caller's words are missing, the
 * dependency as the request's target, so the owner approves that one first).
 */
export async function resolveDependencies(
    deps: DependencyDeps, caller: { owner: string }, pkg: PackageRecord, opts: DependencyOptions,
): Promise<DependencyResolution> {
    const { storage, config } = deps;
    const declared = expectsOf(pkg.manifest).packages ?? [];
    const result = {
        ok: true as const, entries: [] as DependencyEntry[], cortexNames: new Map<string, string>(), extensionNames: new Map<string, string>(),
        installed: [] as PackageInstanceRecord[], uses: {} as Record<string, string>,
    };
    if (declared.length === 0) return result;

    const chain = [...opts.chain, pkg.packageGroupId, ...(pkg.upstream?.groupId ? [pkg.upstream.groupId] : [])];
    const budget = opts.budget ?? dependencyBudget();
    if (opts.chain.length >= MAX_DEPENDENCY_DEPTH) {
        return refusal(409, 'DEPENDENCY_TOO_DEEP', `The packages ${opts.chain.join(' → ')} → ${pkg.packageGroupId} each need the next one, which is more than ${MAX_DEPENDENCY_DEPTH} deep. Nothing was installed.`);
    }

    // First every decision, then any install: a choice the caller has to make, or a copy it named
    // wrongly, refuses before anything is installed for another declared package.
    const picks: Array<{ group: string; pick: CopyPick }> = [];
    const toChoose: Array<{ group_id: string; instances: DependencyChoice[] }> = [];
    for (const group of declared) {
        if (chain.includes(group)) {
            return refusal(409, 'DEPENDENCY_CYCLE', `The package ${pkg.packageGroupId} needs ${group}, which needs it back. Nothing was installed.`);
        }
        const pick = await pickCopy(storage, caller.owner, group, opts);
        if ('ask' in pick) toChoose.push({ group_id: group, instances: pick.ask });
        if ('ok' in pick && !opts.dryRun) return pick;
        picks.push({ group, pick });
    }
    // More than one copy and none named: the caller chooses, by the names the installs were given.
    // A dry run lists the choices on the entries below.
    if (toChoose.length && !opts.dryRun) {
        const list = toChoose.map(c => `${c.group_id}: ${c.instances.map(i => `"${i.label}" (${i.instance_id})`).join(', ')}`).join('; ');
        return {
            ok: false, status: 409, code: 'DEPENDENCY_CHOICE_NEEDED',
            message: 'You have more than one installed copy of a package this one uses, and the install does not know which to use. '
                + `Choose one per package with dependency_instances { "<package>": "<instance id>" }: ${list}. Nothing was installed.`,
            choices: toChoose,
        };
    }

    for (const { group, pick } of picks) {
        if ('ok' in pick) {
            if (opts.dryRun) { result.entries.push({ group_id: group, instance_id: null, installs: false, refusal: { code: pick.code, message: pick.message } }); continue; }
            return pick;
        }
        if ('ask' in pick) {
            result.entries.push({
                group_id: group, instance_id: null, installs: false, choices: pick.ask,
                refusal: { code: 'DEPENDENCY_CHOICE_NEEDED', message: `More than one installed copy of ${group}: name one with dependency_instances.` },
            });
            continue;
        }
        let instance: PackageInstanceRecord;
        let installs = false;
        let pulls = false;
        if ('use' in pick) {
            instance = pick.use;
        } else {
            installs = true;
            // One press installs a bounded tree: every level spends from the one budget (F-50d7741f7a).
            if (budget.left <= 0) {
                const r = refusal(409, 'DEPENDENCY_TOO_MANY', `This package needs the package ${group}, and installing the packages it names would install more than ${MAX_DEPENDENCY_INSTALLS} packages in one go. Install some of them first, then this one. Nothing was installed.`);
                if (opts.dryRun) { result.entries.push({ group_id: group, instance_id: null, installs, refusal: { code: r.code, message: r.message } }); continue; }
                return r;
            }
            budget.left--;
            let local = await localGroupOf(storage, caller.owner, group);
            if (!local) {
                const from = sourceOf(config, pkg);
                if (!from) {
                    const r = refusal(409, 'DEPENDENCY_UNAVAILABLE', `This package needs the package ${group}, which is not on this AIMEAT. Get ${group} first, then install this one. Nothing was installed.`);
                    if (opts.dryRun) { result.entries.push({ group_id: group, instance_id: null, installs, refusal: { code: r.code, message: r.message } }); continue; }
                    return r;
                }
                pulls = true;
                if (opts.dryRun) { result.entries.push({ group_id: group, instance_id: null, installs, pulls }); continue; }
                const pulled = await pullPackage({ storage, config, peers: deps.peers ?? new Map() }, { owner: caller.owner, isOperator: false }, { groupId: group, ...from });
                if (!pulled.ok) {
                    return refusal(409, 'DEPENDENCY_UNAVAILABLE', `This package needs the package ${group}, and fetching it from where this package came from was refused: ${pulled.message} Nothing was installed.`);
                }
                local = pulled.applied ? pulled.package.packageGroupId : await localGroupOf(storage, caller.owner, group);
                if (!local) return refusal(409, 'DEPENDENCY_UNAVAILABLE', `This package needs the package ${group}, which could not be fetched. Nothing was installed.`);
            }
            const out = await opts.install(local, { dryRun: opts.dryRun, chain, budget });
            if (!out.ok) {
                const message = `This package needs the package ${group}, and installing it was refused: ${out.message}`;
                if (opts.dryRun) { result.entries.push({ group_id: group, instance_id: null, installs, refusal: { code: out.code, message } }); continue; }
                return { ok: false, status: out.status, code: out.code, message, ...(out.missing ? { missing: out.missing } : {}), ...(out.target ? { target: out.target } : {}) };
            }
            if (out.kind === 'dry-run') {
                // What it brings, as its own install's preview names it: the person approves the
                // dependency's parts with this package's (F-9f48e42bc9).
                result.entries.push({
                    group_id: group, instance_id: null, installs, ...(out.preview.status === 'would_await_owner' ? { would_await_owner: true as const } : {}),
                    ...(out.preview.capabilities ? { capabilities: out.preview.capabilities, capabilities_hash: out.preview.capabilities_hash } : {}),
                    ...(out.preview.dependencies?.length ? { dependencies: out.preview.dependencies } : {}),
                });
                continue;
            }
            instance = out.instance;
            result.installed.push(instance);
        }
        result.entries.push({ group_id: group, instance_id: instance.id, installs, ...(pulls ? { pulls } : {}) });
        result.uses[group] = instance.id;
        // The first package that names a short name gives it its address.
        const maps = await nameMapsOf(storage, instance);
        for (const [k, v] of maps.cortexNames) if (!result.cortexNames.has(k)) result.cortexNames.set(k, v);
        for (const [k, v] of maps.extensionNames) if (!result.extensionNames.has(k)) result.extensionNames.set(k, v);
    }
    return result;
}

/**
 * What installing `pkg` for `owner` brings with it from the packages it names, as capability items
 * (package-capabilities.ts) under `package:<group>:`: one `package:<group>` per package the owner has
 * no copy of, which the install would install, and that version's items when it is on this node; the
 * packages those name in turn the same way, to MAX_DEPENDENCY_DEPTH. A request for the owner shows
 * these beside the package's own, because approving it installs them too (F-9f48e42bc9). One fetched
 * from another node is named only: its parts are read when it arrives, and its own install checks them.
 */
export async function dependencyItems(
    deps: Pick<DependencyDeps, 'storage' | 'config'>, owner: string, pkg: Pick<PackageRecord, 'manifest'>, depth = 0, seen = new Set<string>(),
): Promise<string[]> {
    const { storage, config } = deps;
    const items: string[] = [];
    if (depth >= MAX_DEPENDENCY_DEPTH) return items;
    for (const group of expectsOf(pkg.manifest).packages ?? []) {
        if (seen.has(group)) continue;
        seen.add(group);
        if ((await copiesOf(storage, owner, group)).length) continue;
        items.push(`package:${group}`);
        const local = await localGroupOf(storage, owner, group);
        const latest = local ? await storage.getLatestPublished(local) : null;
        if (!latest) continue;
        for (const i of packageCapabilities(latest.components, config, owner).items) items.push(`package:${group}:${i}`);
        items.push(...await dependencyItems(deps, owner, latest, depth + 1, seen));
    }
    return items;
}

/**
 * The installs of the owner's that use `instance` as their copy of a package they declare: the ones
 * whose apps would lose their extension or cortex if it were removed. An install records the copy it
 * uses; one made before that record is counted when `instance` is the only copy it could use.
 */
export async function dependentsOf(storage: Storage, instance: PackageInstanceRecord): Promise<PackageInstanceRecord[]> {
    const own = await storage.getPackage(instance.packageRecordId);
    const out: PackageInstanceRecord[] = [];
    for (let offset = 0; offset < MAX_INSTANCES_READ; offset += PAGE) {
        const { instances } = await storage.listInstances({ owner: instance.owner, status: 'installed', limit: PAGE, offset });
        for (const other of instances) {
            if (other.id === instance.id) continue;
            if (Object.values(other.dependencyInstances ?? {}).includes(instance.id)) { out.push(other); continue; }
            if (other.dependencyInstances) continue;
            const pkg = await storage.getPackage(other.packageRecordId);
            for (const declared of expectsOf(pkg?.manifest ?? '').packages ?? []) {
                if (!(instance.packageGroupId === declared || isCopyOf(own, declared))) continue;
                const copies = await copiesOf(storage, instance.owner, declared);
                if (copies.length === 1 && copies[0]!.id === instance.id) { out.push(other); break; }
            }
        }
        if (instances.length < PAGE) break;
    }
    return out;
}
