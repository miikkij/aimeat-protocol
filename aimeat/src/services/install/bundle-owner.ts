/**
 * @file src/services/install/bundle-owner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person installs a set they bought, for themselves (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e,
 *   section 4, "The install side needs one split"). The owner part of an install set: the bundle's
 *   packages, its organisms and workspaces under the person's own names, and each app told where its
 *   workspace is. No account is made and nobody else is brought in: that is node work, which stays
 *   the operator's install set (install-set-apply.ts) and calls the same parts.
 *
 *   ONE DOOR. Installing a package that carries an install bundle runs this instead of registering the
 *   bundle record as a memory part (POST /v1/packages/:groupId/install and aimeat_package_install), so
 *   a person's own AI installs a set the way it installs a package.
 *
 *   THE SAME RULES AS A PACKAGE. Each package installs through installOrRequest with the caller's own
 *   session, so a package with code waits for the owner when an agent lacks packages:install-code, and
 *   a part that writes the owner's memory asks what the memory door asks. A set that makes organisms
 *   asks organism:write of an agent, the word POST /v1/organisms asks. A step that waits for the owner
 *   stops the install there; installing the set again continues, and creates nothing twice, because
 *   what was made is kept in the same record an install set keeps.
 *
 *   A SECOND INSTALL OF THE SAME SET (Jouni, 2026-12-05). Installing a set again continues the owner's
 *   install of it, and the Apps view updates a set that way, so a second, separate install is asked for
 *   by name (`newInstallName`, e.g. a second company's name): it has a record of its own, and its
 *   packages, organisms and the copies of the packages they name (expects.packages) are its own. Every
 *   package a set install installs carries the set install's record key (`setInstall`), and installing
 *   again with the same name continues that install. The first install's record also adopts an
 *   install of one of its packages that carries no set install, as it always counted one as present.
 * @structure bundleInstallOf() · installSetForOwner() · setInstallKeyOf()
 * @version-history
 *   2026-12-23 — The plan and the install use the bundle's texts in the language of the owner's
 *     account, when the bundle has them (set-texts.ts). A place the install made before keeps its own
 *     name, description and workspace names in the plan, whatever the account's language is now.
 *   2026-12-21 — presentIn keeps an install only when it is the set's package (set-apply.ts
 *     isSetPackageInstance): the owner's own package of the same name, or a copy of another author's,
 *     is no longer `present`, adopted or stamped with the set install, so removing the set leaves it
 *     (coherence review portion 29, C2). A bundle default for a host field of another author's package
 *     is offered, not taken: the plan names it as a problem until `config` gives it (the open item on
 *     package-config.ts:175). The finished install's state reads the records of its places' members,
 *     not every record of the node (F-4dd7f187d2).
 *   v1.7.0 — 2026-12-14 — A package skill that asks for its organism is shared with that organism's
 *     members once the organism exists (set-skills.ts), and the plan names it (`skills_for_members`).
 *   v1.6.1 — 2026-12-07 — The plan's `places` says what the install will meet: `exists` for a place
 *     this install of the set made before, and `joins` (with that place's name) for a place another of
 *     the owner's sets made under the same key, which the install adds its workspaces to.
 *   v1.6.0 — 2026-12-05 — The plan answers `places` (each shared place, its workspaces, their spaces
 *     and example rows) and `already_installed`; a finished install answers `state` (what it made, how
 *     it stands, what the person's AI does next; set-view.ts) and `continued`. Example rows for a space
 *     that is not a row space are a problem of the plan (set-examples.ts).
 *   v1.5.0 — 2026-12-05 — `newInstallName`: a second, separate install of the set with a record and
 *     copies of its own; every package a set install installs carries its key (`setInstall`), and its
 *     packages use the copies of named packages that the same set install made (package-dependencies.ts).
 *   v1.4.0 — 2026-12-04 — A set pulled from the package repository the settings name pulls its packages
 *     from there too (`repository: true`), so a person installs a set from the Apps view with package
 *     federation off; its packages were asked of the repository as a federation peer and refused.
 *   v1.3.0 — 2026-10-18 — The install claims the set's record before it makes anything
 *     (install-set-run.ts claimRun) and its last write removes the claim (finishRun): a second
 *     install of the same set at the same moment answers 409 SET_INSTALL_IN_PROGRESS (atomic-write round).
 *   v1.2.0 — 2026-10-10 — The record's applied_by is the owner's GHII, and the set's pulls no longer
 *     say they are an install set's, so with package federation off an owner's set install cannot pull
 *     from a peer (secaudit 2026-10-10, I18).
 *   2026-12-23 — The plan names what each package can do (`capabilities`) and where the set comes from
 *     (`source`), as a package's own dry run does.
 *   v1.1.1 — 2026-10-05 — The owner test is isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.1.0 — 2026-10-04 — `grantApps` passes to each package's install, whose answer the record keeps
 *     in `app_grants`; the plan names each package's apps and whether the install approves them.
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 4).
 */
import type { InstallBundle } from '../install-set/set-spec.js';
import { bundleOfComponents } from '../install-set/set-spec.js';
import { bundleForOwner } from '../install-set/set-texts.js';
import { getPackageFor } from '../packages/compose/package-read.js';
import { installOrRequest, type PackageActCaller } from '../packages/install/package-install-requests.js';
import { installPackage } from '../packages/install/package-install.js';
import { packageCapabilities } from '../packages/install/package-capabilities.js';
import { packageSourceOf } from '../packages/install/package-approvals.js';
import { listOrganismWorkspaceEntries } from '../workspace/meta.js';
import { checkWorkspaceManifest } from '../workspace/provision.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import {
    reach, setGroupOnNode, setPackageInstances, appliedValue, appliedRecordKey,
    newAppliedRecord, createOrganisms, linkAppsToWorkspaces, sharedOrganismOf, unsharedSkills, type ApplyDeps, type AppliedRecord,
} from './set-apply.js';
import { splitBundleHostDefaults, openHostOffers, hostOfferProblem } from '../packages/compose/package-config.js';
import type { PackageComponent } from '../../storage/interface.js';
import { shareSetSkills, skillsForMembers, type SkillForMembers } from './internal/set-skills.js';
import { exampleRowProblems, placesOfBundle } from '../install-set/set-examples.js';
import { readSetState, setIdOf, otherRecordsOf, type SetInstallState } from './set-view.js';
import { NS_INSTALL_SETS } from '../install-set/set-trust.js';
import { emitChange } from '../event-bus.js';
import { claimRun, finishRun } from './internal/set-run.js';
import { defaultRepository } from '../packages/catalogue/default-repository.js';
import { createHash } from 'node:crypto';
import { trimOf } from '../../utils/trim-end.js';

export interface SetInstallInput {
    groupId: string;
    /** Config per package group, then per component id, over the bundle's defaults. */
    config?: unknown;
    /** The person's own organism names, by the bundle's organism key. */
    organismNames?: unknown;
    dryRun?: boolean;
    /** Approve the set's apps at install; absent: each package's own default (installOrRequest). */
    grantApps?: unknown;
    /**
     * A second, separate install of the set, by its name (a company, a team): a record and copies of
     * its own. Absent: the owner's install of the set, continued or updated.
     */
    newInstallName?: unknown;
}

export type SetInstallResult =
    | { ok: true; kind: 'set-plan'; plan: Record<string, unknown> }
    | { ok: true; kind: 'set-installed'; record: AppliedRecord; warnings: string[]; agents_proposed: unknown[]; state: SetInstallState; /** True when this call continued an install the owner already had: it made nothing a second time. */ continued: boolean }
    | { ok: true; kind: 'set-waiting'; record: AppliedRecord; requests: Array<{ group_id: string; request_id: string }> }
    | { ok: false; status: number; code: string; message: string; problems?: string[] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The bundle a package carries, for a caller who may read it; null when it is an ordinary package.
 * `authorGroup` is the bundle's group at its author (the upstream group of a copy), whose author part
 * says who wrote the bundle.
 */
export async function bundleInstallOf(deps: ApplyDeps, groupId: string, owner: string): Promise<{ bundle: InstallBundle; remote: string | null; authorGroup: string; source: ReturnType<typeof packageSourceOf> } | { error: string } | null> {
    const pkg = await getPackageFor(deps.storage, groupId, owner);
    if (!pkg) return null;
    const parsed = bundleOfComponents(pkg.components);
    if (!parsed) return null;
    if (!parsed.ok) return { error: parsed.message };
    return { bundle: parsed.value, remote: pkg.upstream?.node ?? null, authorGroup: pkg.upstream?.groupId ?? pkg.packageGroupId, source: packageSourceOf(pkg, deps.config.nodeId) };
}

/**
 * The record key of a set install: the owner's install of the set, or a separate one by its name. The
 * same name gives the same key, so installing again with it continues that install.
 */
export function setInstallKeyOf(owner: string, groupId: string, name: string | null): string {
    const base = appliedRecordKey(owner, groupId);
    if (name === null) return base;
    const slug = trimOf(name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 40);
    return `${base}.${slug || createHash('sha256').update(name).digest('hex').slice(0, 12)}`;
}

/**
 * The owner's install of one package of the set that belongs to this set install: one carrying its key,
 * or for the owner's first install of the set, one carrying no set install at all (adopted below). Only
 * an install of the package the set names counts (set-apply.ts isSetPackageInstance): the owner's own
 * package of the same name, or a copy of another author's, is never the set's (C2).
 */
async function presentIn(storage: ApplyDeps['storage'], owner: string, groupId: string, node: string | null, key: string, first: boolean) {
    const instances = await setPackageInstances(storage, owner, groupId, node);
    return instances.find(i => i.setInstall === key) ?? (first ? instances.find(i => !i.setInstall) ?? null : null);
}

/**
 * The places the plan names, as the install will meet them: a place this owner's earlier install of
 * the set made is `exists` and has the names it has now, and a place another of the owner's sets made under the same key, which
 * the install joins (set-apply.ts createOrganisms, one organism per key), is `joins` with that place's
 * name. Before 2026-12-07 the plan named the bundle's own place as new while the install added the
 * workspaces to the other set's place.
 */
async function plannedPlaces(
    storage: ApplyDeps['storage'], owner: string, groupId: string, bundle: InstallBundle,
    names: Record<string, unknown>, applied: AppliedRecord | null,
) {
    const probe = applied ?? newAppliedRecord(owner, { group_id: groupId, local_group_id: groupId, node_id: null, version: '', name: bundle.name }, owner);
    const out = [];
    for (const p of placesOfBundle(bundle)) {
        const name = typeof names[p.key] === 'string' ? names[p.key] as string : p.name;
        const own = applied?.organisms[p.key];
        const made = own ? await storage.getOrganism(own.id) : null;
        if (own && made) {
            const nameNow = new Map((await listOrganismWorkspaceEntries(storage, own.id)).map(w => [w.id, w.name]));
            const workspaces = p.workspaces.map(w => ({ ...w, name: nameNow.get(own.workspaces[w.key] ?? '') ?? w.name }));
            out.push({ ...p, name: made.name, ...(made.description ? { description: made.description } : {}), workspaces, exists: true });
            continue;
        }
        const joined = await sharedOrganismOf(storage, owner, p.key, probe);
        const org = joined ? await storage.getOrganism(joined.id) : null;
        out.push(org ? { ...p, name: org.name, joins: { id: org.id, name: org.name, workspaces_there: Object.keys(joined!.workspaces).length } } : { ...p, name });
    }
    return out;
}

/** Install (or with dryRun, plan) the set `groupId` carries, for the caller's owner. */
export async function installSetForOwner(deps: ApplyDeps, caller: PackageActCaller, input: SetInstallInput): Promise<SetInstallResult> {
    const { storage } = deps;
    if (input.newInstallName !== undefined && (typeof input.newInstallName !== 'string' || !input.newInstallName.trim() || input.newInstallName.trim().length > 80)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'new_install_name is the name of the separate install, 1 to 80 characters.' };
    }
    const installName = typeof input.newInstallName === 'string' ? input.newInstallName.trim() : null;
    const first = installName === null;
    const found = await bundleInstallOf(deps, input.groupId, caller.owner);
    if (!found) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Package not found: ${input.groupId}` };
    if ('error' in found) return { ok: false, status: 400, code: 'INVALID_BUNDLE', message: found.error };
    const { authorGroup } = found;
    const bundle = await bundleForOwner(storage, `${caller.owner}@${deps.config.nodeId}`, found.bundle);
    // A set pulled from the package repository the settings name takes its packages from there too
    // (set-apply.ts reach): a person who installs it from the Apps view needs no package federation.
    const repoNode = defaultRepository(deps.config)?.nodeId;
    const remote = found.remote ? { nodeId: found.remote, ...(found.remote === repoNode ? { repository: true } : {}) } : null;
    const owner = caller.owner;
    const names = isObj(input.organismNames) ? input.organismNames : {};
    const setConfig = isObj(input.config) ? input.config : {};
    for (const g of Object.keys(setConfig)) {
        if (!bundle.packages.some(p => p.groupId === g)) return { ok: false, status: 400, code: 'INVALID_INPUT', message: `config names package "${g}", which the set does not list.` };
    }
    if (bundle.organisms.length && !isOwnerInPerson(caller) && !scopeIsCovered(caller.scopes, 'organism:write')) {
        return { ok: false, status: 403, code: 'SCOPE_DENIED', message: 'This set makes organisms for your owner, which needs organism:write. Ask your owner to grant it, or to install the set themselves.' };
    }

    const problems: string[] = [];
    const toMembers: SkillForMembers[] = [];
    const planned: Array<{ group_id: string; local_group_id: string; result: string; capabilities?: unknown; apps?: unknown; app_approval?: unknown }> = [];
    for (const org of bundle.organisms) {
        for (const ws of org.workspaces) {
            const why = await checkWorkspaceManifest(storage, 'set-install-check', ws.name, ws.manifest);
            if (why) problems.push(`Workspace "${org.key}/${ws.key}": ${why}`);
            problems.push(...exampleRowProblems(org.key, ws));
        }
    }
    const givenOf = (groupId: string): Record<string, Record<string, unknown>> => {
        const given = isObj(setConfig[groupId]) ? setConfig[groupId] as Record<string, unknown> : {};
        return Object.fromEntries(Object.entries(given).filter(([, v]) => isObj(v))) as Record<string, Record<string, unknown>>;
    };
    /**
     * The bundle's defaults, then the caller's `config`. A host field the bundle sets for a package of
     * another author is offered, never taken (package-config.ts splitBundleHostDefaults): each one the
     * caller's config does not give is a problem of the plan that names the suggested value.
     */
    const configOf = (groupId: string, defaults: Record<string, Record<string, unknown>>, components: PackageComponent[]) => {
        const split = splitBundleHostDefaults(components, defaults, { packageGroupId: groupId, bundleGroupId: authorGroup, config: deps.config, owner });
        const given = givenOf(groupId);
        const out: Record<string, Record<string, unknown>> = {};
        for (const layer of [split.defaults, given]) {
            for (const [component, values] of Object.entries(layer)) if (isObj(values)) out[component] = { ...(out[component] ?? {}), ...values };
        }
        return { config: out, problems: openHostOffers(split.offered, given).map(o => hostOfferProblem(groupId, o)) };
    };
    const key = setInstallKeyOf(owner, input.groupId, installName);
    /** Whether this owner already has this install of the set: installing again then continues it. */
    const appliedNow = appliedValue((await storage.getMemory(NS_INSTALL_SETS, key))?.value);
    const already = appliedNow !== null;
    const node = remote?.nodeId ?? null;
    for (const pkg of bundle.packages) {
        const local = setGroupOnNode(pkg.groupId, owner, !!remote);
        if (await presentIn(storage, owner, pkg.groupId, node, key, first)) { planned.push({ group_id: pkg.groupId, local_group_id: local, result: 'present' }); continue; }
        // No `installSet`: the owner's pulls meet the package federation switch (secaudit 2026-10-10, I18).
        const got = await reach(deps, owner, remote, pkg.groupId, { preview: true, installSet: false });
        if (!got.ok) { problems.push(got.message); continue; }
        toMembers.push(...skillsForMembers(pkg.groupId, got.components, bundle, names));
        const cfg = configOf(pkg.groupId, pkg.config, got.components);
        problems.push(...cfg.problems);
        // What the package can do, also for one that is fetched only by the real install: the person sees
        // the whole set's code before they install it.
        const { capabilities } = packageCapabilities(got.components, deps.config, owner);
        if (!got.local) { planned.push({ group_id: pkg.groupId, local_group_id: local, result: 'would_pull', capabilities }); continue; }
        const dry = await installPackage(deps, caller, { groupId: local, mode: pkg.mode, config: cfg.config, dryRun: true, setInstall: key });
        if (!dry.ok) problems.push(`${pkg.groupId}: ${dry.code}: ${dry.message}`);
        else if (dry.kind === 'dry-run') {
            for (const e of dry.preview.config) {
                const missing = (e.missing as Array<{ field: string }> | undefined) ?? [];
                if (missing.length) problems.push(`${pkg.groupId}: CONFIG_REQUIRED: ${String(e.component_id)} needs ${missing.map(m => m.field).join(', ')}`);
            }
        }
        // What each app will ask for, and whether the install approves it by itself: what the person
        // decides on with `grant_apps`.
        const preview = dry.ok && dry.kind === 'dry-run' ? dry.preview : null;
        planned.push({ group_id: pkg.groupId, local_group_id: local, result: 'would_install', capabilities,
            ...(preview?.app_approval ? { apps: preview.capabilities.apps, app_approval: preview.app_approval } : {}) });
    }
    if (input.dryRun) {
        return {
            ok: true, kind: 'set-plan', plan: {
                bundle: { group_id: input.groupId, name: bundle.name },
                source: found.source,
                ...(installName ? { install_name: installName } : {}),
                packages: planned,
                organisms: bundle.organisms.map(o => ({ key: o.key, name: typeof names[o.key] === 'string' ? names[o.key] : o.name, workspaces: o.workspaces.map(w => w.key) })),
                // What the install makes for the person, in full: each shared place they will own, its
                // workspaces, their spaces and how many example rows each gets (set-examples.ts). A place
                // or workspace this owner's earlier install of the set already made is not made again.
                places: await plannedPlaces(storage, owner, input.groupId, bundle, names, appliedNow),
                ...(already ? { already_installed: { set_id: setIdOf(owner, key), note: 'Your owner already has this set installed. Installing again continues that install and makes no second copy of a place, a workspace or an example row. A separate second install takes new_install_name.' } } : {}),
                agents: bundle.agents.map(a => ({ group_id: a.groupId, app: a.app, agent: a.agent })),
                // The package skills the members of a place this install makes will read (set-skills.ts).
                skills_for_members: toMembers,
                problems,
            },
        };
    }
    if (problems.length) return { ok: false, status: 409, code: 'CANNOT_INSTALL_SET', message: 'The set was not installed, and nothing was made. Each problem names its package.', problems };

    // applied_by is the owner's GHII, never the bare account name: the bare name "startup" read as the
    // start-up apply's record in install-set-trust.ts (secaudit 2026-10-10, I18).
    // One run at a time across node processes (install-set-run.ts): the record is claimed before
    // anything is made, and a second install of the same set at the same moment is refused here.
    const claimed = await claimRun(storage, key, appliedValue, () => newAppliedRecord(owner, { group_id: input.groupId, local_group_id: input.groupId, node_id: remote?.nodeId ?? null, version: '', name: bundle.name }, caller.ownerGhii));
    if (!claimed) {
        return { ok: false, status: 409, code: 'SET_INSTALL_IN_PROGRESS', message: 'This set is being installed by another request right now, and this request made nothing of it. Wait for that one to end, then install the set again to continue.' };
    }
    const record = claimed.record;
    const finish = () => finishRun(storage, key, appliedValue, record, claimed.claim);
    record.applied_by = caller.ownerGhii;
    record.applied_at = new Date().toISOString();
    record.runs += 1;
    const warnings: string[] = [];
    const proposed: unknown[] = [];
    const requests: Array<{ group_id: string; request_id: string }> = [];
    if (installName) record.install_name = installName;
    try {
        // The owner's first install of the set adopts the installs of its packages that carry no set
        // install, before any package installs, so a package that names one of them uses that copy
        // rather than making another.
        if (first) {
            for (const pkg of bundle.packages) {
                const present = await presentIn(storage, owner, pkg.groupId, node, key, true);
                if (present && !present.setInstall) await storage.updateInstance(present.id, { setInstall: key });
            }
        }
        for (const pkg of bundle.packages) {
            const local = setGroupOnNode(pkg.groupId, owner, !!remote);
            const present = await presentIn(storage, owner, pkg.groupId, node, key, first);
            if (present) { record.packages[pkg.groupId] = { group_id: pkg.groupId, local_group_id: local, instance_id: present.id, result: 'present', mode: present.mode ?? 'editable' }; continue; }
            const got = await reach(deps, owner, remote, pkg.groupId, { preview: false, installSet: false });
            if (!got.ok) throw new Error(got.message);
            // The plan refused an offered host the caller did not give, so only the bundle's own defaults remain.
            const out = await installOrRequest(deps, caller, { groupId: local, mode: pkg.mode, config: configOf(pkg.groupId, pkg.config, got.components).config, label: installName ?? bundle.name, grantApps: input.grantApps, setInstall: key });
            if (!out.ok) throw new Error(`${pkg.groupId}: ${out.code}: ${out.message}`);
            if (out.kind === 'requested') { requests.push({ group_id: pkg.groupId, request_id: out.request.id }); continue; }
            if (out.kind !== 'installed') continue;
            if (out.appGrants) record.app_grants = { ...(record.app_grants ?? {}), ...out.appGrants };
            warnings.push(...out.warnings.map(w => `${pkg.groupId}: ${w}`));
            proposed.push(...(out.agentsProposed ?? []));
            record.packages[pkg.groupId] = { group_id: pkg.groupId, local_group_id: local, instance_id: out.instance.id, result: 'installed', mode: pkg.mode, ...(out.warnings.length ? { warnings: out.warnings } : {}) };
        }
        if (requests.length) {
            await finish();
            return { ok: true, kind: 'set-waiting', record, requests };
        }
        await createOrganisms(deps, owner, names as Record<string, string>, bundle, record);
        await shareSetSkills(deps, owner, bundle, record);
        warnings.push(...unsharedSkills(record));
        await linkAppsToWorkspaces(deps, owner, bundle, record);
    } catch (err) {
        await finish();
        return { ok: false, status: 500, code: 'SET_INSTALL_FAILED', message: `The set was installed in part: ${err instanceof Error ? err.message : String(err)}. What was made is recorded, and installing the set again continues from there.` };
    }
    await finish();
    // The set's own listing counts its installs, as a package's does (package-install.ts): once per install.
    if (!already) {
        const listing = await storage.getListingByPackage(input.groupId);
        if (listing) await storage.incrementInstallCount(listing.id);
    }
    emitChange('organisms');
    emitChange('packages');
    // What the install made and how it stands, with what the person's AI does next (set-view.ts).
    const state = await readSetState(deps, key, record, await otherRecordsOf(storage, record));
    return { ok: true, kind: 'set-installed', record, warnings, agents_proposed: proposed, state, continued: already };
}
