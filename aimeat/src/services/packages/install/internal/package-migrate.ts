/**
 * @file services/packages/install/internal/package-migrate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Moving one installed package onto another version: replace a component, keep the
 *   one the owner edited, take a merged version, install a part the new version adds.
 *
 *   WHY THIS IS A SERVICE. Two doors need it — the migration the owner drives component by
 *   component, and the one act that updates a whole instance — and a second copy of this loop is a
 *   second copy of the decision about whose bytes survive.
 *
 *   THREE THINGS THE EXTRACTION FIXED, each of which had produced a broken install in silence:
 *
 *   1. THE URL REWRITES WERE NOT REPEATED. An app component's source is rewritten at install time so
 *      `/v1/cortex/<author's name>/` points at THIS instance's copy. Every registerComponent call
 *      here was made without `urlRewrites`, so an updated app went back to the author's names and
 *      404ed its own library the moment it was updated. The map is rebuilt from the instance.
 *   2. A NEW COMPONENT GOT A NAME NOTHING COULD ADDRESS. `install_new` built
 *      `{package}-{owner}-{componentId}`, missing the instance's short id and the `.html` an app
 *      needs to be given an address at all. The instance's own short id is recovered from a name it
 *      already carries.
 *   3. A FAILED REGISTRATION WAS RECORDED AS A SUCCESS. `if (!result.success) {}` was an empty
 *      block, and the component was written into the instance either way — so a refused component
 *      left the instance claiming to hold something that is not there, with the old copy already
 *      deleted. After a failure the old version is put back as it was (component/replace-part.ts), the
 *      previous entry stays, and the failure is reported.
 * @structure MigrationAction · MigrationRequest · MigrateOutcome · PackageMigrateResult ·
 *   applyInstanceMigration(deps, caller, input)
 * @usage
 *   import { applyInstanceMigration } from './package-migrate.js';
 *   const out = await applyInstanceMigration({ storage, config }, caller, { instanceId, targetVersion, actions });
 * @version-history
 *   2027-01-02 — An update that adds an MSM part is refused before anything changes when only the operator registers one.
 *   2026-12-30 — A memory part with an entry that does not fit is 400 INVALID_MEMORY_ENTRY before anything
 *     moves, for a part the update adds too (security review portion 98, V4-4).
 *   2026-12-28 — What the owner set on a part since the install stays through its update: who may open or read
 *     it, and that it is switched off (component/replace-part.ts; security review portion 87).
 *   2026-12-28 — A part whose new version could not be registered is put back as it was, and a cortex part is
 *     changed when no other change of that cortex runs (component/replace-part.ts; portion 87, C-2, C-4).
 *   2026-12-28 — An extension, a cortex or an app that was there when the update replaced it is not counted as
 *     a new one, so an account over its limit no longer loses it (security review portion 87).
 *   2026-12-28 — The answer's warnings name a part that stays switched off by a moderator's decision
 *     (registrar.ts heldByDecision; security review portion 85, H-1).
 *   2026-12-27 — An extension's own limits are held to those of the account it is updated on (consumer accounts phase 6).
 *   2026-12-27 — An app whose new version could not be registered is gone, so its tool list leaves public
 *     reach and its listings end (../../../app/removed-app-tools.ts).
 *   2026-12-27 — A skill is published as the session that updates (services/quota/room.ts).
 *   2026-12-27 — Replacing a memory part leaves a company's public facts for a caller without company:write
 *     and says so in `warnings` (package-remove.ts recordsCallerMayRemove; change prover).
 *   2026-12-27 — An update that adds an extension or a cortex part while the operator has that feature turned
 *     off is refused before anything changes (componentTypeOff; security review portion U8).
 *   2026-12-26 — The memory part's refusal reads the content too, so a company's public facts in a package
 *     ask for company:write (security review portion 79, F-625e24d7b2).
 *   2026-12-26 — Another account's install answers as one that does not exist (instance-known-to.ts;
 *     consumer accounts phase 3).
 *   2026-12-26 — An update installs a stored version with an ODPS address from before the http(s) rule, and
 *     content sent here keeps an address the installed extension has (component/registrar.ts).
 *   2026-12-26 — No update and no migration while the operator has packages turned off
 *     (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-26 — An update keeps whether the parts of a cortex take its visibility (registrar.ts
 *     `replacedCortex`).
 *   2026-12-26 — An update whose account is erased while it runs takes back every part it registered
 *     (takeBackParts), and its record is written only while the account stands: 410 ACCOUNT_GONE, also
 *     when the last part is one no write holds (security review portion 60).
 *   2026-12-25 — The install's account is read before the queue; a part an update registers is stored only
 *     while it stands, 410 ACCOUNT_GONE (services/account/late-write.ts; security review portion 60).
 *   2026-12-25 — An update by the operator's agent keeps the node-wide structure locks of a replaced cortex
 *     part node-wide (registrar.ts `nodeWideLocks`).
 *   2026-12-21 — A component the dry run finds over an install ceiling answers that ceiling's status
 *     and code (registrar.ts `refusal`) in place of 400 INVALID_COMPONENT (security review portion 29,
 *     F-3a2878c7f4).
 *   2026-12-17 — Security review portion 28: the target version is a published one the owner may see
 *     (its author may also take a draft or a beta), else 404 (F-8e652a7094); one migration of an install
 *     at a time (F-01db3e7c22); an approval an agent gave passes on only the app scopes it holds
 *     (`appGrantor`, F-7fa65b5135); the code types are CODE_COMPONENT_TYPES, a function part included
 *     (coherence C5); the rewrite maps come from nameMapsFrom (remark 5).
 *   2026-12-12 — An update the owner applies in person adds the app scopes it widened to the owner's
 *     live grant for each app (package-update-grants.ts): the Update press approved them, and the app
 *     asked the same owner again (consent_required, app_updated).
 *   2026-12-05 — Which copy of a named package an update uses follows package-dependencies.ts v1.1.0: the
 *     install's set install's own, the one the caller names (`dependencyInstances`), the one the install
 *     used before, or the owner's only one; more than one answers 409 DEPENDENCY_CHOICE_NEEDED. The
 *     instance keeps the copies it now uses.
 *   2026-12-05 — A target version that names packages in `expects.packages` installs what the owner lacks
 *     of them before anything is deleted, and its apps and cortexes are rewritten to those packages'
 *     extension and cortex copies, ahead of a part of this install's own that the target no longer has.
 *     That part stays installed and is reported in `removed`, never deleted. A dry run of the update
 *     answers `dependencies` (package-dependencies.ts). shortNameOf moved there.
 *   2026-12-03 — An update to a version that changes no part, removes none and leaves nothing for the owner
 *     moves the install to that version (versionOnly), so it is not offered again (app catalogue).
 *   2026-11-26 — An operator service's agent migrates no component that writes the person's memory
 *     (services/operator-services/write-fence.ts).
 *   2026-11-08 — Each registration names the migrating caller (`lockCaller`), so a cortex's schema parts
 *     ask the schema lock rule as that caller, the dry run before the delete included (secaudit2026nov08
 *     round 14).
 *   v1.9.0 — 2026-10-31 — applyInstanceMigration answers 402 PURCHASE_REQUIRED for a package its author
 *     sells to accounts when the owner holds no paid purchase of it (sale/package-account-entitlement.ts).
 *   v1.8.0 — 2026-10-29 — With install role operator, a replaced, custom or new extension in an account
 *     that may not install extension code is stored switched off and waits for an operator; the outcome
 *     names it (`awaitingOperator`; services/extension-code-hold.ts; secaudit2026oct26 round 8c).
 *   v1.7.3 — 2026-10-27 — A replaced, custom or new extension names its writer (codeWriterOf): the
 *     agent or app that migrated without the owner's authority. Code a caller supplies in `content`
 *     for an extension, app, cortex or skill, other than the package's own, needs packages:install-code
 *     or the owner's one-press approval of the filed request, as a widening update does
 *     (secaudit2026oct26).
 *   v1.7.2 — 2026-10-21 — A replaced extension of byte-identical code keeps the old-code first-use
 *     mark (services/extension-first-use-keep.ts).
 *   v1.7.1 — 2026-10-05 —The owner test is isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.7.0 — 2026-10-02 — A target version that can do more than the install was approved for needs the
 *     owner, or an agent holding packages:install-code: without it the refusal names the word and the
 *     doors file a request. A finished migration records the new approval (package-approvals.ts, T7).
 *   v1.6.0 — 2026-09-30 — A `skill` component: named after itself, bound to this instance's copy of its
 *     app, and carrying this instance's tag, so replace deletes only a skill this instance published.
 *     One the owner has of their own is skipped and named in `warnings` (package-skill-component.ts).
 *   v1.5.0 — 2026-09-28 — A replaced extension keeps the owner's config, secrets included: it was
 *     rebuilt from the new manifest's defaults, which dropped every value an install had given.
 *   v1.4.0 — 2026-09-28 — A forked install is refused (409 FORKED). A managed one takes only
 *     `replace` and `install_new`: `custom` and `skip` would leave code the package did not ship.
 *   v1.3.0 — 2026-09-25 — The words a caller lacks for a memory component are gathered through the
 *     whole pre-flight and refused once at its end, carrying `missing`, the target version and the
 *     instance, so a door can file a request for the owner that the node would then carry out.
 *   v1.2.0 — 2026-09-24 — A memory or translation component brought by an agent or an app grant costs
 *     the memory door's write words (memoryComponentWriteRefusal), asked before anything is deleted.
 *   v1.1.0 — 2026-09-24 — A memory component that names a key the node trusts is refused with 403
 *     RESERVED_KEY, for replace, custom and install_new alike, before anything is deleted.
 *   v1.0.0 — 2026-09-05 — Extraction out of routes/instances/migration.ts, plus the three fixes.
 */
import type { AimeatConfig } from '../../../../config.js';
import { featureOff, componentTypeOff } from '../../../feature-switch/switch.js';
import { msmInstallRoleRefusal } from '../../../extension-record/install-role.js';
import { limitsFor } from '../../../quota-record/own-limits.js';
import { validateComponentContent } from '../../../component/content-check.js';
import type {
    Storage, InstalledComponent, PackageComponentType, PackageRecord,
    PackageInstanceRecord, ExtensionRecord,
} from '../../../../storage/interface.js';
import {
    registerComponent, computeHash, type ComponentRegistrationResult,
} from '../../../component/registrar.js';
import { partInTurn, replacePart } from '../../../component/replace-part.js';
import { registeredNameFor, codeWriterOf } from '../package-install.js';
import { memoryComponentProblem, unfitComponentRefusal, reservedKeysInComponent, reservedComponentMessage, memoryComponentWriteRefusal } from '../../../component-memory/package-memory-component.js';
import { operatorServiceWholeRefusal } from '../../../operator-services/write-fence.js';
import { planInstanceUpdate } from '../package-update-plan.js';
import { forkedUpdateRefusal } from '../../../managed-install/package-managed.js';
import { refuseOtherAccountsInstance } from '../../../managed-install/instance-known-to.js';
import { packageCapabilities, widenedItems, CODE_COMPONENT_TYPES } from '../package-capabilities.js';
import { approvedItems, codeInstallRefusal, recordApproval } from '../package-approvals.js';
import { INSTALL_CODE_SCOPE } from '../../../managed-install/scope.js';
import { grantApprovedAppScopes } from './package-update-grants.js';
import { closeToolsOfRemovedApps } from '../../../app/removed-app-tools.js';
import { isOwnerInPerson } from '../../../../utils/gaii.js';
import { accountsNow, ACCOUNT_GONE, AccountGoneError, type AccountsNow } from '../../../account/late-write.js';
import { scopeIsCovered } from '../../../../utils/scope-coverage.js';
import { serialByKey } from '../../../../utils/serial-by-key.js';
import { emitChange } from '../../../event-bus.js';
import { purchaseRefusal } from '../../sale/package-account-entitlement.js';
import { packageVisibleTo } from '../../compose/package-read.js';
import type { ExtensionCodeAwaiting } from '../package-install.js';
import { packageLockCaller } from '../../../component/package-schema-lock.js';
import { installPackage } from '../package-install.js';
import { recordsCallerMayRemove, takeBackParts } from '../package-remove.js';
import {
    resolveDependencies, shortNameOf, dependencyChoiceOf, nameMapsFrom,
    type DependencyDeps, type DependencyEntry, type DependencyResolution, type DependencyChoice,
} from '../package-dependencies.js';

export const MIGRATION_ACTIONS = ['replace', 'skip', 'custom', 'install_new'] as const;
export type MigrationAction = (typeof MIGRATION_ACTIONS)[number];

export interface MigrationRequest {
    componentId: string;
    action: MigrationAction;
    content?: string;
}

export interface MigrateOutcome {
    migrated: boolean;
    updatedComponents: string[];
    newComponents: string[];
    skippedComponents: string[];
    /** A component whose registration failed. `error` says so when its old version stays, as it was. */
    failedComponents: { componentId: string; error: string }[];
    newVersion: string;
    /** A skill left out because the owner has one of that name (package-skill-component.ts), and a record of the old version that stayed. */
    warnings?: string[];
    /** Extension components stored switched off, their code waiting for an operator (services/extension/code-hold.ts). */
    awaitingOperator?: ExtensionCodeAwaiting[];
    /** The packages the target version names in `expects.packages`, and which of them this update installed. */
    dependencies?: DependencyEntry[];
}

/**
 * A refusal. On SCOPE_DENIED for a memory component it also names the words the caller lacks, the
 * target version and the instance as it stood, which is what a request for the owner records.
 */
export interface PackageMigrateRefusal {
    ok: false; status: number; code: string; message: string;
    missing?: string[];
    target?: PackageRecord;
    instance?: PackageInstanceRecord;
    /** On DEPENDENCY_CHOICE_NEEDED: per named package, the owner's copies to choose from. */
    choices?: Array<{ group_id: string; instances: DependencyChoice[] }>;
}

export type PackageMigrateResult =
    | { ok: true; outcome: MigrateOutcome }
    | PackageMigrateRefusal;

/** One component the owner has edited, and the door that merges it. */
export interface NeedsYouEntry {
    componentId: string;
    type: PackageComponentType;
    reason: string;
    mergeWith: string;
}

export interface InstanceUpdateAnswer {
    currentVersion: string;
    latestVersion: string;
    updateAvailable: boolean;
    changelog: string | null;
    dryRun: boolean;
    willUpdate: string[];
    needsYou: NeedsYouEntry[];
    /** Components the new version no longer has. Reported, never removed by this act. */
    removed: { componentId: string; type: PackageComponentType }[];
    applied: MigrateOutcome | null;
    /** On a dry run: the packages the new version names in `expects.packages`, and what the update would do with each. */
    dependencies?: DependencyEntry[];
    /**
     * The new version changes no part this install has and removes none, and nothing waits for the
     * owner: the install now names the new version, so it is not offered as an update again.
     */
    versionOnly?: true;
}

export type InstanceUpdateResult =
    | { ok: true; answer: InstanceUpdateAnswer }
    | PackageMigrateRefusal;

export interface PackageMigrateDeps extends DependencyDeps { storage: Storage; config: AimeatConfig }
export interface PackageMigrateCaller {
    owner: string;
    ownerGhii: string;
    sub: string;
    /** What the session carries, for the write a memory component makes into the owner's memory. */
    roles: string[];
    scopes: string[];
    federated?: boolean;
}

export interface PackageMigrateInput {
    instanceId: string;
    targetVersion: string;
    actions: MigrationRequest[];
    /** `{ <package group id>: <instance id> }`: the copy of a named package to use when there is more than one. */
    dependencyInstances?: unknown;
    /**
     * Who approves the apps' new permissions, when it is not `caller`: the decider of an install request
     * (package-install-requests.ts). An agent of the owner passes on at most the scopes it holds.
     */
    appGrantor?: { roles: string[]; scopes: string[]; federated?: boolean };
}

/**
 * The instance's own short id, from a name it already carries.
 *
 * Every component of one instance was registered as `{package}-{owner}-{shortId}-{componentId}`, so
 * any of them will do. Returns null for an instance installed before that scheme, and the caller
 * then falls back to the older name shape rather than inventing an id that would not match its
 * siblings.
 */
function instanceShortId(instance: PackageInstanceRecord, packageName: string, owner: string): string | null {
    const prefix = `${packageName}-${owner}-`;
    for (const ic of instance.installedComponents) {
        if (!ic.registeredAs.startsWith(prefix)) continue;
        const rest = ic.registeredAs.slice(prefix.length);
        const candidate = rest.slice(0, 8);
        if (/^[0-9a-f]{8}$/.test(candidate) && rest.charAt(8) === '-') return candidate;
    }
    return null;
}

/**
 * Rebuild the rewrite maps this instance's app components were installed with.
 *
 * Without these an updated app keeps the package author's cortex and extension names and 404s its
 * own library. The maps are keyed on the name the SOURCE uses and valued with what this instance
 * registered it as.
 */
function rewritesFor(
    instance: PackageInstanceRecord, pkg: PackageRecord,
): { cortexNames: Map<string, string>; extensionNames: Map<string, string> } {
    return nameMapsFrom(instance, pkg);
}

/**
 * Resolve the packages a target version names in `expects.packages` for this install's owner: installed
 * first when the owner lacks one (installPackage, every check included), or only listed on a dry run.
 */
async function dependenciesOf(
    deps: PackageMigrateDeps, caller: PackageMigrateCaller, instance: PackageInstanceRecord, targetPkg: PackageRecord, dryRun: boolean,
    named: unknown, accounts?: AccountsNow,
): Promise<DependencyResolution> {
    const chosen = dependencyChoiceOf(named);
    if (!chosen.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: chosen.message };
    const set = instance.setInstall;
    return resolveDependencies(deps, caller, targetPkg, {
        dryRun, chain: [], chosen: chosen.value, ...(instance.dependencyInstances ? { bound: instance.dependencyInstances } : {}),
        ...(set ? { setInstall: set } : {}),
        install: (g, o) => installPackage(deps, caller, {
            groupId: g, dryRun: o.dryRun, ...(instance.mode === 'managed' ? { mode: 'managed' } : {}),
            ...(set ? { setInstall: set, label: instance.label } : {}),
        }, { chain: o.chain, budget: o.budget, ...(accounts ? { accounts } : {}) }),
    });
}

/**
 * Point the rewrites at the dependencies' copies. A short name a part of this install still has in the
 * target version keeps its own copy, as on a fresh install; one only a part the target dropped had now
 * reaches the dependency's copy, which is how an older install moves onto the shared one.
 */
function relink(
    urlRewrites: { cortexNames: Map<string, string>; extensionNames: Map<string, string> },
    instance: PackageInstanceRecord, installedPkg: PackageRecord, targetIds: Set<string>,
    fromDeps: { cortexNames: Map<string, string>; extensionNames: Map<string, string> },
): void {
    const byId = new Map(installedPkg.components.map(c => [c.id, c]));
    const kept = new Set(instance.installedComponents
        .filter(ic => (ic.type === 'cortex' || ic.type === 'extension') && targetIds.has(ic.componentId))
        .map(ic => `${ic.type}:${shortNameOf(ic, byId.get(ic.componentId))}`));
    for (const [k, v] of fromDeps.cortexNames) if (!kept.has(`cortex:${k}`)) urlRewrites.cortexNames.set(k, v);
    for (const [k, v] of fromDeps.extensionNames) if (!kept.has(`extension:${k}`)) urlRewrites.extensionNames.set(k, v);
}

/**
 * Apply a set of per-component decisions and move the instance onto the target version.
 *
 * Authorisation happened before this call. What is decided HERE is that only the instance's owner
 * may migrate it, and that content the node would refuse is refused BEFORE the existing component
 * is deleted, which is the ordering the route has held since 2026-08-10.
 *
 * One migration of an install at a time: the nightly update and a person's migration of the same
 * install each read the instance, replace the same parts and write the record from their own read, so
 * the second one waits and reads what the first one wrote (F-01db3e7c22). The node runs one active
 * process (IT adoption page 18), which is where the queue holds.
 */
export async function applyInstanceMigration(
    deps: PackageMigrateDeps,
    caller: PackageMigrateCaller,
    input: PackageMigrateInput,
): Promise<PackageMigrateResult> {
    const accounts = await accountsNow(deps.storage, caller.owner);
    return serialByKey(`package-migrate ${typeof input?.instanceId === 'string' ? input.instanceId : ''}`, () => migrateNow(deps, caller, input, accounts));
}

async function migrateNow(
    deps: PackageMigrateDeps,
    caller: PackageMigrateCaller,
    input: PackageMigrateInput,
    accounts: AccountsNow,
): Promise<PackageMigrateResult> {
    const { storage, config } = deps;
    const { owner, ownerGhii } = caller;
    const { instanceId, targetVersion, actions } = input;
    const packagesOff = featureOff(config, 'packages');
    if (packagesOff) return packagesOff;
    // Who migrates, for the schema lock rule on a cortex's schema parts (package-schema-lock.ts).
    const lockCaller = await packageLockCaller(storage, caller);

    if (!targetVersion || typeof targetVersion !== 'string') {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'targetVersion is required' };
    }
    if (!Array.isArray(actions) || actions.length === 0) {
        return {
            ok: false, status: 400, code: 'INVALID_INPUT',
            message: 'components must be an array of { componentId, action, content? }',
        };
    }

    const instance = await storage.getInstance(instanceId);
    if (!instance) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Instance not found: ${instanceId}` };
    }
    if (instance.owner !== owner) {
        return refuseOtherAccountsInstance(storage, owner, instanceId, 'Only the instance owner can apply migrations');
    }
    const forked = forkedUpdateRefusal(instance);
    if (forked) return forked;
    // A package its author sells: another version is for an account holding a paid purchase, so a
    // refunded buyer cannot apply one by naming it here (sale/package-account-entitlement.ts).
    const unpaid = await purchaseRefusal(storage, instance.packageGroupId, owner);
    if (unpaid) return { ok: false, ...unpaid };
    // A managed install takes the package's version of every component: `custom` would put the
    // owner's bytes in, and `skip` would leave an older component under the new version number.
    if (instance.mode === 'managed') {
        const off = actions.find(a => a && (a.action === 'custom' || a.action === 'skip'));
        if (off) {
            return {
                ok: false, status: 409, code: 'MANAGED_BY_PACKAGE',
                message: `Component "${off.componentId}": a managed install takes the package's version of every component, `
                    + 'so only "replace" and "install_new" apply. To keep your own version, fork the install first: '
                    + `POST /v1/instances/${instanceId}/fork.`,
            };
        }
    }

    const targetPkg = await storage.getPackageByGroupAndVersion(instance.packageGroupId, targetVersion);
    // The reach rule of an install: a published version the migrating account may see. Its author also
    // moves an install onto a draft or a beta to try it; a withdrawn or archived version is nobody's
    // to install. The same 404 as a missing version, so it confirms nothing (F-8e652a7094).
    const ownVersion = !!targetPkg && targetPkg.author === owner && (targetPkg.status === 'draft' || targetPkg.status === 'beta');
    if (!targetPkg || (targetPkg.status !== 'published' && !ownVersion) || !(await packageVisibleTo(storage, targetPkg, caller))) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Target version not found: ${targetVersion}` };
    }

    const installedPkg = await storage.getPackage(instance.packageRecordId);
    const targetCompMap = new Map(targetPkg.components.map(c => [c.id, c]));
    const existingMap = new Map(instance.installedComponents.map(ic => [ic.componentId, ic]));

    // Built once from the instance, and handed to every registration below.
    const urlRewrites = rewritesFor(instance, installedPkg ?? targetPkg);
    const shortId = instanceShortId(instance, targetPkg.name, owner);

    /** The name a component of THIS instance is registered under. A skill keeps its own name. */
    const nameFor = (compId: string, type: PackageComponentType): string => {
        const existing = existingMap.get(compId);
        if (existing) return existing.registeredAs;
        return shortId || type === 'skill'
            ? registeredNameFor(targetPkg.name, owner, shortId ?? '', { id: compId, type, content: targetCompMap.get(compId)?.content })
            : `${targetPkg.name}-${owner}-${compId}`;
    };
    // A skill component binds to this instance's copy of its app and carries this instance's tag, so it
    // replaces and removes only a skill this instance published (package-skill-component.ts).
    const { mayRemove, kept } = recordsCallerMayRemove(deps, caller);
    const pkgRef = { config, groupId: instance.packageGroupId, instanceId, mayRemove };
    const packageContext = {
        groupId: instance.packageGroupId, instanceId,
        appNames: new Map([...instance.installedComponents, ...targetPkg.components.map(c => ({ componentId: c.id, type: c.type }))]
            .filter(c => c.type === 'app').map(c => [c.componentId, nameFor(c.componentId, 'app')])),
    };
    const warnings: string[] = [];

    const updatedComponents: string[] = [];
    const newComponents: string[] = [];
    const skippedComponents: string[] = [];
    const failedComponents: { componentId: string; error: string }[] = [];
    const newInstalledComponents: InstalledComponent[] = [];
    // Extension code the install role holds for an operator (component-registrar.ts, extension-code-hold.ts).
    const awaitingOperator: ExtensionCodeAwaiting[] = [];
    const noteHeld = (compId: string, { awaitingOperator: held, heldByDecision }: ComponentRegistrationResult) => {
        if (heldByDecision) warnings.push(heldByDecision);
        if (!held) return;
        awaitingOperator.push({ component: compId, ...held });
        warnings.push(`The extension ${held.extension} is switched off: on this node only the operator's account installs add-on code, so its new code waits for an operator to allow it.`);
    };

    // The words this caller lacks for a memory component, gathered rather than refused on the spot:
    // the rest of the checks still run, so a request filed from this refusal is one the node would
    // carry out, and the owner is never asked to approve content it would then turn down.
    const missingWords = new Set<string>();
    let lackingComponent = '';
    let suppliedCode = '';

    /** The target version's content is stored already; content sent here is compared with the extension it replaces. */
    const odpsFrom = (content: unknown, comp: { content: string } | undefined, replaced: ExtensionRecord | null) =>
        ({ stored: !!comp && (content ?? comp.content) === comp.content, replaced });

    // Refuse content this node will not accept BEFORE anything is deleted. `replace` and `custom`
    // both delete the existing component and then register the new one.
    for (const action of actions) {
        const compId = action?.componentId;
        if (!compId || typeof compId !== 'string') continue;
        if (!(MIGRATION_ACTIONS as readonly string[]).includes(action.action)) {
            return {
                ok: false, status: 400, code: 'INVALID_INPUT',
                message: `Invalid action "${action.action}" for component "${compId}". Valid: ${MIGRATION_ACTIONS.join(', ')}`,
            };
        }
        // A memory component may not write a key the node reads and trusts, whichever action brings
        // it (services/component-memory/package-memory-component.ts). install_new is checked too: it deletes nothing,
        // but the other actions in the same call would already have moved.
        if (action.action !== 'skip') {
            const target = targetCompMap.get(compId);
            const type = target?.type ?? existingMap.get(compId)?.type ?? 'csm';
            // install_new has no dry run below: without this an update to a version that adds an extension or
            // a library moved the other parts and the version number, and the new part never came.
            const partOff = action.action === 'install_new' && target ? componentTypeOff(config, [target.type]) : null;
            if (partOff) return { ...partOff, message: `Component "${compId}" cannot be installed now. ${partOff.message} Nothing was changed.` };
            const msmRefused = action.action === 'install_new' && target?.type === 'msm' ? await msmInstallRoleRefusal(storage, config, owner) : null;
            if (msmRefused) return { ok: false, status: 403, code: 'ACCESS_DENIED', message: `Component "${compId}" cannot be installed now. ${msmRefused} Nothing was changed.` };
            const content = action.action === 'install_new' ? (target?.content ?? '') : (action.content ?? target?.content ?? '');
            const reserved = reservedKeysInComponent(type, content, nameFor(compId, type));
            if (reserved.length > 0) {
                return {
                    ok: false, status: 403, code: 'RESERVED_KEY',
                    message: `${reservedComponentMessage(compId, reserved)} Nothing was changed.`,
                };
            }
            const unfit = memoryComponentProblem(type, content, nameFor(compId, type), config.memoryMaxValueSizeKb);
            if (unfit) return { ok: false, ...unfitComponentRefusal(compId, unfit) };
            // The component writes into the owner's memory, so the caller answers for that write.
            const fenced = type === 'memory' || type === 'skill'
                ? await operatorServiceWholeRefusal(storage, config, caller.sub, 'a package component that writes into the person\'s memory') : null;
            if (fenced) return { ok: false, status: fenced.status, code: fenced.code, message: `${fenced.message} Nothing was changed.` };
            const writeRefusal = memoryComponentWriteRefusal([{ id: compId, type, content }], caller, ownerGhii);
            if (writeRefusal && writeRefusal.missing.length === 0) {
                return { ok: false, status: writeRefusal.status, code: writeRefusal.code, message: `${writeRefusal.message} Nothing was changed.` };
            }
            if (writeRefusal) {
                for (const word of writeRefusal.missing) missingWords.add(word);
                lackingComponent ||= compId;
            }
        }
        if (action.action !== 'replace' && action.action !== 'custom') continue;

        const targetComp = targetCompMap.get(compId);
        const existingComp = existingMap.get(compId);
        const compType = targetComp?.type ?? existingComp?.type ?? 'csm';
        const proposed = action.content ?? targetComp?.content ?? '';
        // Code the caller supplies instead of the package's own is not what any approval of this
        // package covered. Without the owner's authority or packages:install-code it waits for the
        // owner's one press, as an install that widens does (secaudit2026oct26).
        if (typeof action.content === 'string' && action.content !== (targetComp?.content ?? '') && CODE_COMPONENT_TYPES.has(compType)
            && codeInstallRefusal({ carriesCode: true }, caller)) {
            missingWords.add(INSTALL_CODE_SCOPE);
            suppliedCode ||= compId;
        }
        const check = validateComponentContent(compType, proposed, nameFor(compId, compType), await limitsFor({ storage, config }, ownerGhii), owner);
        if (!check.ok) {
            return {
                ok: false, status: 400, code: 'INVALID_COMPONENT',
                message: `Component "${compId}" was not applied: ${check.error}`,
            };
        }

        // AND THE CHECKS THAT ONLY THE REGISTRATION KNOWS. validateComponentContent above answers
        // for `extension` and returns ok for every other type, so an app whose artifact lint fails,
        // a crew-def that does not validate, or a quota ceiling was found AFTER the loop below had
        // deleted the owner's working copy — and the code admitted it in a comment ("The old copy
        // was already deleted, so there is nothing to keep") instead of preventing it. The same
        // registration, run dry: it writes nothing and refuses for the same reasons.
        const wouldRegister = await registerComponent(storage, {
            config,
            dryRun: true,
            componentId: compId,
            type: compType,
            registeredAs: nameFor(compId, compType),
            content: proposed,
            odpsFrom: odpsFrom(action.content, targetComp, existingComp?.type === 'extension' ? await storage.getExtension(nameFor(compId, compType)) : null),
            label: targetComp?.label ?? compId,
            owner,
            ownerGaii: ownerGhii,
            packageName: targetPkg.name,
            packageCategory: targetPkg.category,
            packageTags: targetPkg.tags,
            packageDescription: targetPkg.description,
            meta: targetComp?.meta,
            callerGaii: caller.sub, lockCaller,
            urlRewrites,
            packageContext,
        });
        if (!wouldRegister.success) {
            // An install ceiling answers its own status and code, as the direct install does (registrar.ts `refusal`).
            if (wouldRegister.refusal) {
                return {
                    ok: false, status: wouldRegister.refusal.status, code: wouldRegister.refusal.code,
                    message: `Component "${compId}" was not applied: ${wouldRegister.refusal.message}`,
                };
            }
            return {
                ok: false, status: 400, code: 'INVALID_COMPONENT',
                message: `Component "${compId}" was not applied: ${wouldRegister.error ?? 'registration would fail'}`,
            };
        }
    }

    // Everything else holds; only the words are missing. Nothing has been deleted or written.
    // What the target version can do beyond what this install was approved for (package-approvals.ts).
    // An agent or an app without packages:install-code does not widen it on its own; the owner does.
    const targetCaps = packageCapabilities(targetPkg.components, config, owner);
    const widened = widenedItems(await approvedItems(storage, config, instance), targetCaps.items);
    const codeRefusal = codeInstallRefusal(targetCaps, caller, widened);
    if (codeRefusal && codeRefusal.missing.length === 0) {
        return { ok: false, status: codeRefusal.status, code: codeRefusal.code, message: `${codeRefusal.message} Nothing was changed.` };
    }
    if (codeRefusal) for (const word of codeRefusal.missing) missingWords.add(word);

    if (missingWords.size > 0) {
        const missing = [...missingWords];
        return {
            ok: false, status: 403, code: 'SCOPE_DENIED',
            message: lackingComponent
                ? `Component "${lackingComponent}" writes into the owner's memory, which needs ${missing.map(s => `"${s}"`).join(' and ')}, `
                    + `and this session does not have ${missing.length === 1 ? 'it' : 'them'}. Nothing was changed.`
                : suppliedCode && !codeRefusal
                    ? `Component "${suppliedCode}" would take code this session supplied instead of the package's own. Doing that without the owner `
                        + `takes "${INSTALL_CODE_SCOPE}", which this session does not hold, so it waits for the owner to approve it. Nothing was changed.`
                    : `${codeRefusal!.message} Nothing was changed.`,
            missing, target: targetPkg, instance,
        };
    }

    // Every check has passed and nothing is deleted yet: install what the target's declared packages
    // lack for this owner, and point the rewrites at their copies (package-dependencies.ts).
    const dependencies = await dependenciesOf(deps, caller, instance, targetPkg, false, input.dependencyInstances, accounts);
    if (!dependencies.ok) return dependencies;
    relink(urlRewrites, instance, installedPkg ?? targetPkg, new Set(targetCompMap.keys()), dependencies);

    /** What this run registered, taken back when the account was erased meanwhile. */
    const registered: Array<{ type: PackageComponentType; registeredAs: string }> = [];
    const accountGone = async (gone: { status: number; code: string; message: string }): Promise<PackageMigrateResult> => {
        await takeBackParts({ storage, config }, ownerGhii, { groupId: instance.packageGroupId, instanceId }, registered, { accountGone: true });
        return { ok: false, status: gone.status, code: gone.code, message: gone.message };
    };

    for (const action of actions) {
        const compId = action?.componentId;
        if (!compId || typeof compId !== 'string') continue;

        const targetComp = targetCompMap.get(compId);
        const existing = existingMap.get(compId);
        const type = targetComp?.type ?? existing?.type ?? 'csm';

        switch (action.action) {
            case 'skip': {
                if (existing) newInstalledComponents.push({ ...existing });
                skippedComponents.push(compId);
                break;
            }

            case 'replace':
            case 'custom': {
                const isCustom = action.action === 'custom';
                const newContent = action.content ?? targetComp?.content ?? '';
                const registeredAs = nameFor(compId, type);

                // The loop above already ran this registration dry, so a refusal it can foresee never
                // reaches the delete in replacePart. After any other failure the old version is put back.
                const installedContent = installedPkg?.components.find(c => c.id === compId)?.content;
                const { result, stays } = await replacePart({ storage, config }, { existing, pkg: pkgRef, installedContent, input: {
                    config, accounts,
                    componentId: compId,
                    type,
                    registeredAs,
                    content: newContent,
                    odpsFrom: odpsFrom(action.content, targetComp, null),
                    label: targetComp?.label ?? compId,
                    owner,
                    ownerGaii: ownerGhii,
                    packageName: targetPkg.name,
                    packageCategory: targetPkg.category,
                    packageTags: targetPkg.tags,
                    packageDescription: targetPkg.description,
                    meta: targetComp?.meta,
                    callerGaii: caller.sub, lockCaller, writer: caller,
                    codeWriter: codeWriterOf(caller),
                    urlRewrites,
                    packageContext,
                } });

                if (result.skipped) {
                    // The owner's own skill of that name: left as it is, and no longer this instance's.
                    warnings.push(result.skipped);
                    skippedComponents.push(compId);
                    break;
                }
                if (result.refusal?.code === ACCOUNT_GONE) return accountGone(result.refusal);
                if (!result.success) {
                    const why = result.error ?? 'registration failed';
                    if (stays && existing) {
                        newInstalledComponents.push({ ...existing });
                        failedComponents.push({ componentId: compId, error: `${why}. The part stays in its old version, as it was. To try this part again, apply the update with the action "replace" for it.` });
                        break;
                    }
                    // The old copy is gone and could not be put back, so the instance keeps no entry
                    // claiming it is there.
                    failedComponents.push({ componentId: compId, error: why });
                    if (existing?.type === 'app') await closeToolsOfRemovedApps(storage, config, ownerGhii, [registeredAs]);
                    break;
                }
                registered.push({ type, registeredAs });
                noteHeld(compId, result);

                newInstalledComponents.push({
                    componentId: compId,
                    type,
                    registeredAs,
                    originalHash: targetComp?.contentHash ?? computeHash(newContent),
                    customized: isCustom && !!action.content,
                    ...(result.originalShortName ? { originalShortName: result.originalShortName } : {}),
                });
                updatedComponents.push(compId);
                break;
            }

            case 'install_new': {
                if (!targetComp) break;
                const registeredAs = nameFor(compId, targetComp.type);

                const result = await partInTurn({ storage, config }, [targetComp.type], { name: registeredAs, owner }, () => registerComponent(storage, {
                    config, accounts,
                    componentId: compId,
                    type: targetComp.type,
                    registeredAs,
                    content: targetComp.content,
                    odpsFrom: { stored: true },
                    label: targetComp.label,
                    owner,
                    ownerGaii: ownerGhii,
                    packageName: targetPkg.name,
                    packageCategory: targetPkg.category,
                    packageTags: targetPkg.tags,
                    packageDescription: targetPkg.description,
                    meta: targetComp.meta,
                    callerGaii: caller.sub, lockCaller, writer: caller,
                    codeWriter: codeWriterOf(caller),
                    urlRewrites,
                    packageContext,
                }));

                if (result.skipped) {
                    warnings.push(result.skipped);
                    skippedComponents.push(compId);
                    break;
                }
                if (result.refusal?.code === ACCOUNT_GONE) return accountGone(result.refusal);
                if (!result.success) {
                    failedComponents.push({ componentId: compId, error: result.error ?? 'registration failed' });
                    break;
                }
                registered.push({ type: targetComp.type, registeredAs });
                noteHeld(compId, result);

                newInstalledComponents.push({
                    componentId: compId,
                    type: targetComp.type,
                    registeredAs,
                    originalHash: targetComp.contentHash,
                    customized: false,
                    ...(result.originalShortName ? { originalShortName: result.originalShortName } : {}),
                });
                newComponents.push(compId);
                break;
            }
        }
    }

    // Anything the actions did not mention keeps its entry untouched.
    for (const ic of instance.installedComponents) {
        if (!actions.some(a => a?.componentId === ic.componentId)) newInstalledComponents.push({ ...ic });
    }

    for (const k of kept) warnings.push(`The record ${k.key} of the old version stayed. ${k.reason}`);

    let updated: PackageInstanceRecord | null;
    try {
        updated = await accounts.write(() => storage.updateInstance(instanceId, {
            packageVersion: targetVersion,
            packageRecordId: targetPkg.id,
            installedComponents: newInstalledComponents,
            // The copies of the named packages this install now uses; its next update reads them.
            ...(Object.keys(dependencies.uses).length ? { dependencyInstances: dependencies.uses } : {}),
            updatedAt: new Date().toISOString(),
        }));
    } catch (e) {
        if (e instanceof AccountGoneError) return accountGone(e);
        throw e;
    }

    if (!updated) {
        return { ok: false, status: 500, code: 'MIGRATION_FAILED', message: 'Failed to update instance record' };
    }
    // The install is now approved for what the new version can do: the owner, or the agent that held
    // packages:install-code (or that widened nothing).
    await recordApproval(storage, instanceId, targetCaps, targetVersion, isOwnerInPerson(caller) ? ownerGhii : caller.sub);
    // The owner's own update approved its apps' new permissions too: they go onto the grants the owner
    // holds, so the app does not ask the same person again (package-update-grants.ts).
    // A request an agent of the owner approved passes on only the scopes that agent holds (F-7fa65b5135).
    const grantor = input.appGrantor ?? caller;
    const grantable = isOwnerInPerson(grantor) ? widened : widened.filter(i => {
        const at = i.indexOf(':scope:');
        return !i.startsWith('app:') || at < 0 || scopeIsCovered(grantor.scopes ?? [], i.slice(at + ':scope:'.length));
    });
    if (isOwnerInPerson(caller) && grantable.length) await grantApprovedAppScopes(storage, owner, newInstalledComponents, grantable);

    emitChange('instances');
    if (newInstalledComponents.some(c => c.type === 'skill')) emitChange('skills');

    return {
        ok: true,
        outcome: {
            migrated: true,
            updatedComponents,
            newComponents,
            skippedComponents,
            failedComponents,
            newVersion: targetVersion,
            ...(warnings.length ? { warnings } : {}),
            ...(awaitingOperator.length ? { awaitingOperator } : {}),
            ...(dependencies.entries.length ? { dependencies: dependencies.entries } : {}),
        },
    };
}

/**
 * Move a whole installed package onto its latest version in one act.
 *
 * WHAT IT WILL NOT DO IS THE FEATURE. A component the owner has edited is left exactly as it is and
 * reported in `needsYou` with the address of the prompt that merges it; a component the new version
 * DROPPED is reported and left alone, because deleting somebody's copy of something deserves to be
 * asked for rather than done as a side effect of pressing update. Everything else moves.
 *
 * `dryRun` answers the same shape and writes nothing, so a page or a chat can say "three update, one
 * needs you" before anybody commits to it.
 */
export async function updateInstanceToLatest(
    deps: PackageMigrateDeps,
    caller: PackageMigrateCaller,
    input: { instanceId: string; dryRun?: boolean; dependencyInstances?: unknown; appGrantor?: PackageMigrateInput['appGrantor'] },
): Promise<InstanceUpdateResult> {
    const { instanceId } = input;
    const dryRun = input.dryRun === true;
    const packagesOff = featureOff(deps.config, 'packages');
    if (packagesOff) return packagesOff;

    const planned = await planInstanceUpdate(
        { storage: deps.storage }, { owner: caller.owner, ownerGhii: caller.ownerGhii }, instanceId,
    );
    if (!planned.ok) return planned;

    const { plan } = planned;

    const needsYou: NeedsYouEntry[] = plan.componentDiffs
        .filter(d => d.action === 'migration_needed')
        .map(d => ({
            componentId: d.componentId,
            type: d.type,
            reason: 'You have edited this one, so an update would overwrite your work.',
            mergeWith: `/v1/instances/${instanceId}/migration-prompt`,
        }));

    const removed = plan.componentDiffs
        .filter(d => d.action === 'remove')
        .map(d => ({ componentId: d.componentId, type: d.type }));

    const actions: MigrationRequest[] = plan.componentDiffs
        .filter(d => d.action === 'safe_overwrite' || d.action === 'install_new')
        .map(d => ({
            componentId: d.componentId,
            action: d.action === 'install_new' ? 'install_new' : 'replace',
        }));

    const answer: InstanceUpdateAnswer = {
        currentVersion: plan.currentVersion,
        latestVersion: plan.latestVersion,
        updateAvailable: plan.updateAvailable,
        changelog: plan.changelog,
        dryRun,
        willUpdate: actions.map(a => a.componentId),
        needsYou,
        removed,
        applied: null,
    };

    // A new version that changes no part of this install and removes none, with nothing waiting for the
    // owner, only moves the install to that version: otherwise the same update is offered forever.
    if (plan.updateAvailable && !dryRun && actions.length === 0 && needsYou.length === 0 && removed.length === 0) {
        const instance = await deps.storage.getInstance(instanceId);
        const target = instance ? await deps.storage.getPackageByGroupAndVersion(instance.packageGroupId, plan.latestVersion) : null;
        if (instance && target) {
            await deps.storage.updateInstance(instanceId, { packageVersion: plan.latestVersion, packageRecordId: target.id, updatedAt: new Date().toISOString() });
            emitChange('instances');
            return { ok: true, answer: { ...answer, currentVersion: plan.latestVersion, updateAvailable: false, versionOnly: true } };
        }
    }

    // Nothing is applied when there is nothing safe to apply. An instance whose every changed
    // component the owner edited answers here, with the list of what to merge.
    if (!plan.updateAvailable || dryRun || actions.length === 0) {
        // A dry run says which declared packages the update would use or install first.
        if (plan.updateAvailable && dryRun) {
            const declared = await dependenciesOf(deps, caller, planned.instance, planned.latest, true, input.dependencyInstances);
            if (declared.ok && declared.entries.length) return { ok: true, answer: { ...answer, dependencies: declared.entries } };
        }
        return { ok: true, answer };
    }

    const out = await applyInstanceMigration(deps, caller, {
        instanceId, targetVersion: plan.latestVersion, actions,
        ...(input.dependencyInstances !== undefined ? { dependencyInstances: input.dependencyInstances } : {}),
        ...(input.appGrantor ? { appGrantor: input.appGrantor } : {}),
    });
    if (!out.ok) return out;

    return { ok: true, answer: { ...answer, applied: out.outcome } };
}
