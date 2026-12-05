/**
 * @file services/packages/install/package-dependencies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The packages a package names in `expects.packages`: find the owner's installed copy of
 *   each, install it once when the owner has none, and give the install the names that copy's
 *   extensions and cortexes were registered under, so this package's apps call that copy.
 *
 *   WHY THE AUTHOR DECLARES IT. Every install registers its parts under names of its own
 *   (`{package}-{owner}-{shortId}-{component}`), on purpose: the same package installed twice is two
 *   separate instances with separate extension data. Several packages of one product that each carry
 *   the same extension then get one copy each, and the product's state is split across them. The
 *   platform cannot tell those two cases apart by the extension's name or author, so the author says
 *   which package holds the shared part, and every other package of the product names it here.
 *   Decided by Jouni on 2026-12-05 (wish-a-package-install-reuses-an-extension-the-same-author-s-earl).
 *
 *   WHICH COPY. A declared group id is the author's (`corp-core::alice`). On the author's node the
 *   owner's install of that group is the copy; on any other node the owner's pulled copy is
 *   `corp-core::<owner>`, and it counts only when its upstream is the declared group. With more than
 *   one installed copy the oldest is used, so the answer does not change when the owner installs
 *   another one later. A package this install must fetch first is pulled from the source its
 *   dependent came from: the node's package repository, or the peer named on its upstream.
 *
 *   ONE COPY OF THE INSTALLER. The dependency is installed by the same installPackage, with every
 *   check it makes (who may see it, purchases, scopes, code approval, config), passed in as
 *   `install` so this file imports no installer and no cycle forms.
 * @structure DependencyEntry · DependencyInstaller · resolveDependencies(deps, caller, pkg, opts) ·
 *   dependencyInstanceOf(storage, owner, declared) · nameMapsOf(storage, instance) · shortNameOf ·
 *   isCopyOf · MAX_DEPENDENCY_DEPTH
 * @usage
 *   const deps = await resolveDependencies({ storage, config, peers }, caller, pkg,
 *       { dryRun, chain: [], install: (groupId, o) => installPackage(d, caller, { groupId, dryRun: o.dryRun }, { chain: o.chain }) });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial. shortNameOf moved here from package-migrate.ts, unchanged.
 */
import YAML from 'yaml';
import type { AimeatConfig } from '../../../config.js';
import type { PeerInfo } from '../../federation.js';
import type {
    Storage, PackageRecord, PackageComponent, PackageInstanceRecord, InstalledComponent,
} from '../../../storage/interface.js';
import { expectsOf } from '../compose/package-expects.js';
import { pullPackage } from '../peer/package-pull.js';
import { defaultRepository } from '../catalogue/default-repository.js';
import { logger } from '../../../utils/logger.js';

/** How many packages deep a chain of dependencies may go before the install refuses it. */
export const MAX_DEPENDENCY_DEPTH = 4;
/** The most installs of one group one owner is read for, a page at a time. */
const MAX_INSTANCES_READ = 1000;
const PAGE = 100;

/** One declared package and what the install does with it. */
export interface DependencyEntry {
    /** The group id the package declares, the author's. */
    group_id: string;
    /** The owner's installed copy the package uses; null when a dry run would install it. */
    instance_id: string | null;
    /** True when this install installs it (or, on a dry run, would). */
    installs: boolean;
    /** True when it is not on this node and is fetched from the source the package came from first. */
    pulls?: boolean;
    /** On a dry run: its own install would wait for the owner's approval. */
    would_await_owner?: true;
    /** On a dry run: why its install would be refused, which refuses this one too. */
    refusal?: { code: string; message: string };
}

/** The install result fields this file reads. */
type InstallOutcome =
    | { ok: true; kind: 'installed'; instance: PackageInstanceRecord }
    | { ok: true; kind: 'dry-run'; preview: { status?: string } }
    | { ok: false; status: number; code: string; message: string; missing?: string[]; target?: PackageRecord };

/** Installs one package version for the same caller: installPackage, passed in. */
export type DependencyInstaller = (groupId: string, opts: { dryRun: boolean; chain: string[] }) => Promise<InstallOutcome>;

export interface DependencyDeps { storage: Storage; config: AimeatConfig; peers?: Map<string, PeerInfo> }

export interface DependencyRefusal {
    ok: false; status: number; code: string; message: string;
    missing?: string[]; target?: PackageRecord;
}

export type DependencyResolution =
    | {
        ok: true;
        entries: DependencyEntry[];
        cortexNames: Map<string, string>;
        extensionNames: Map<string, string>;
        /** The installs this call made, newest last, for the caller's rollback. */
        installed: PackageInstanceRecord[];
    }
    | DependencyRefusal;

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
        const meta = (YAML.parse(manifestStr) ?? {}) as Record<string, unknown>;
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

/** The owner's installed copy of a declared package that its dependents use: the oldest one, or null. */
export async function dependencyInstanceOf(storage: Storage, owner: string, declared: string): Promise<PackageInstanceRecord | null> {
    const found: PackageInstanceRecord[] = [];
    for (const group of groupsFor(declared, owner)) {
        for (const inst of await installsOf(storage, owner, group)) {
            if (group === declared || isCopyOf(await storage.getPackage(inst.packageRecordId), declared)) found.push(inst);
        }
    }
    found.sort((a, b) => a.installedAt.localeCompare(b.installedAt) || a.id.localeCompare(b.id));
    return found[0] ?? null;
}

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
    const pkg = await storage.getPackage(instance.packageRecordId);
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

/**
 * Resolve every package `pkg` declares. On a dry run nothing is installed or pulled, and each entry
 * says what a real install would do; a real install installs what the owner lacks, and a refusal of
 * any of them refuses the whole install with its code (and, when only the caller's words are
 * missing, the dependency as the request's target, so the owner approves that one first).
 */
export async function resolveDependencies(
    deps: DependencyDeps, caller: { owner: string }, pkg: PackageRecord,
    opts: { dryRun: boolean; chain: string[]; install: DependencyInstaller },
): Promise<DependencyResolution> {
    const { storage, config } = deps;
    const declared = expectsOf(pkg.manifest).packages ?? [];
    const result = { ok: true as const, entries: [] as DependencyEntry[], cortexNames: new Map<string, string>(), extensionNames: new Map<string, string>(), installed: [] as PackageInstanceRecord[] };
    if (declared.length === 0) return result;

    const chain = [...opts.chain, pkg.packageGroupId, ...(pkg.upstream?.groupId ? [pkg.upstream.groupId] : [])];
    if (opts.chain.length >= MAX_DEPENDENCY_DEPTH) {
        return refusal(409, 'DEPENDENCY_TOO_DEEP', `The packages ${opts.chain.join(' → ')} → ${pkg.packageGroupId} each need the next one, which is more than ${MAX_DEPENDENCY_DEPTH} deep. Nothing was installed.`);
    }

    for (const group of declared) {
        if (chain.includes(group)) {
            return refusal(409, 'DEPENDENCY_CYCLE', `The package ${pkg.packageGroupId} needs ${group}, which needs it back. Nothing was installed.`);
        }
        let instance = await dependencyInstanceOf(storage, caller.owner, group);
        let installs = false;
        let pulls = false;
        if (!instance) {
            installs = true;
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
            const out = await opts.install(local, { dryRun: opts.dryRun, chain });
            if (!out.ok) {
                const message = `This package needs the package ${group}, and installing it was refused: ${out.message}`;
                if (opts.dryRun) { result.entries.push({ group_id: group, instance_id: null, installs, refusal: { code: out.code, message } }); continue; }
                return { ok: false, status: out.status, code: out.code, message, ...(out.missing ? { missing: out.missing } : {}), ...(out.target ? { target: out.target } : {}) };
            }
            if (out.kind === 'dry-run') {
                result.entries.push({ group_id: group, instance_id: null, installs, ...(out.preview.status === 'would_await_owner' ? { would_await_owner: true as const } : {}) });
                continue;
            }
            instance = out.instance;
            result.installed.push(instance);
        }
        result.entries.push({ group_id: group, instance_id: instance.id, installs, ...(pulls ? { pulls } : {}) });
        // The first package that names a short name gives it its address.
        const maps = await nameMapsOf(storage, instance);
        for (const [k, v] of maps.cortexNames) if (!result.cortexNames.has(k)) result.cortexNames.set(k, v);
        for (const [k, v] of maps.extensionNames) if (!result.extensionNames.has(k)) result.extensionNames.set(k, v);
    }
    return result;
}

/**
 * The installs of the owner's that use `instance` as their copy of a package they declare: the ones
 * whose apps would lose their extension or cortex if it were removed.
 */
export async function dependentsOf(storage: Storage, instance: PackageInstanceRecord): Promise<PackageInstanceRecord[]> {
    const own = await storage.getPackage(instance.packageRecordId);
    const out: PackageInstanceRecord[] = [];
    for (let offset = 0; offset < MAX_INSTANCES_READ; offset += PAGE) {
        const { instances } = await storage.listInstances({ owner: instance.owner, status: 'installed', limit: PAGE, offset });
        for (const other of instances) {
            if (other.id === instance.id) continue;
            const pkg = await storage.getPackage(other.packageRecordId);
            for (const declared of expectsOf(pkg?.manifest ?? '').packages ?? []) {
                if (!(instance.packageGroupId === declared || isCopyOf(own, declared))) continue;
                if ((await dependencyInstanceOf(storage, instance.owner, declared))?.id === instance.id) { out.push(other); break; }
            }
        }
        if (instances.length < PAGE) break;
    }
    return out;
}
