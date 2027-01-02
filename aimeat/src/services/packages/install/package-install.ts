/**
 * @file services/packages/install/package-install.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Installing a component package: resolve the version, plan the per-instance names,
 *   register every component in dependency order, and roll back in reverse when one fails.
 *
 *   WHY THIS IS A SERVICE AND NOT A ROUTE BODY. Installing was reachable over HTTP only, so the
 *   person's own chat — which holds a real MCP token against this node — could not install a
 *   package by name. Putting an MCP tool in front that POSTs to the route would have been a second
 *   implementation of the same gate; lifting the work here means the route and the tool run the
 *   same code, and a refusal reads the same on both doors.
 *
 *   REFUSALS ARE RETURNED, NOT THROWN. Each one carries the HTTP status the route already
 *   answered, so this extraction changed no status code and no message. The route maps the union
 *   to a response; the MCP tool renders the same fields as text.
 * @structure PackageInstallResult · installPackage(deps, caller, input) · sortByDependencies ·
 *   registeredNameFor
 * @usage
 *   import { installPackage } from './package-install.js';
 *   const out = await installPackage({ storage, config, scheduler }, caller, { groupId });
 * @version-history
 *   2027-01-02 — A package with an MSM part asks msm.install_role before anything registers, on a dry run too.
 *   2026-12-30 — A memory part with an entry that does not fit is 400 INVALID_MEMORY_ENTRY before anything
 *     registers, on a dry run too (security review portion 98, V4-4).
 *   2026-12-28 — A cortex part is registered when no other change of that cortex runs (partInTurn; portion 87, C-4).
 *   2026-12-28 — A part a moderator decided against stays switched off: its schedules and @activate jobs do
 *     not run, and the answer's warnings name the decision (security review portion 85, H-1).
 *   2026-12-27 — A skill the package holds is published as the session that installs it, for the room
 *     its account has (services/quota/room.ts).
 *   2026-12-26 — A package the caller may not know of answers as a missing one, its version in the
 *     words, and whether a version is published is asked after that (consumer accounts phase 3; security
 *     review portion 63, decision U4-2).
 *   2026-12-26 — A stored package installs with an ODPS address from before the http(s) rule (component/registrar.ts).
 *   2026-12-26 — Refused while the operator has packages turned off, and a package with an extension or a
 *     cortex part while that feature is off (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-25 — What the package expects is asked for the installing account, whose own
 *     `<owner>/<name>` counts (package-expects.ts).
 *   2026-12-26 — A stopped install takes its parts back with takeBackParts (package-remove.ts), an app's
 *     tool list, data map and config included; a package installed as a dependency is stored for the
 *     account the first install read (security review portion 60).
 *   2026-12-25 — The installing account is read at the start; its parts and the install record are stored
 *     only while it stands, 410 ACCOUNT_GONE with the parts taken back (security review portion 60).
 *   2026-12-25 — The structure locks of all cortex parts together are held to the account's limit before
 *     anything is written (package-schema-lock.ts packageLockLimitRefusal).
 *   2026-12-22 — A buyer whose purchase was a test payment reads in the 402 why it opens nothing now
 *     (security review portion 34, C4).
 *   2026-12-21 — A part refused by an install ceiling (registrar.ts `refusal`) answers that ceiling's
 *     status and code, as the direct extension or cortex install does (409 LIMIT_EXCEEDED, 429
 *     EXTENSION_LIMIT, 413 QUOTA_EXCEEDED), after the rollback, not 500 INSTALL_FAILED (security
 *     review portion 29, F-3a2878c7f4).
 *   2026-12-17 — Security review portion 28: an extension's schedules and @activate jobs run after every
 *     part is registered and the install is recorded, so an install a later part refused has run no
 *     package code (F-25b9afcdde); a label over 200 characters is 400 INVALID_INPUT, the rename's limit
 *     (F-aa491e61ce); one install's dependency tree shares one budget of installs (F-50d7741f7a).
 *   2026-12-19 — A cortex part that asks for the node's own shelf of libraries is refused to anyone but
 *     an operator before anything registers, with its own status and code (services/cortex-record/library.ts).
 *   2026-12-12 — A `function` component keeps its own name, as a skill does (AI functions phase 5).
 *   2026-12-05 — Which copy of a named package an install uses follows package-dependencies.ts v1.1.0:
 *     the set install's own, the one the caller names in `dependencyInstances`, or the owner's only
 *     one; more than one answers 409 DEPENDENCY_CHOICE_NEEDED with `choices`. The install record keeps
 *     the set install (`setInstall`) and the copies it uses (`dependencyInstances`).
 *   2026-12-05 — The packages a package names in `expects.packages` are resolved before anything
 *     registers: the owner's installed copy of each is used, a missing one is installed first by this
 *     same function (fetched from the package's own source when it is not on the node), and this
 *     package's apps and cortexes are pointed at that copy's extensions and cortexes. A dry run lists
 *     them as `dependencies`; a failed registration removes what this call installed
 *     (package-dependencies.ts; wish-a-package-install-reuses-an-extension-the-same-author-s-earl).
 *   2026-11-26 — An operator service's agent installs no package that writes the person's memory
 *     (services/operator-services/write-fence.ts).
 *   2026-11-20 — An app component's file name comes from htmlFilenameOf (services/app-record/app-ref.ts); no change in behaviour.
 *   2026-11-08 — A cortex schema part asks the schema lock rule as the installer before anything
 *     registers, on a dry run too: a node-wide pattern, another organism's records or a key another
 *     account's lock governs is refused with the rule's code (package-schema-lock.ts; secaudit2026nov08
 *     round 14).
 *   2026-11-08 — registeredNameFor gives a new CSM component the installer's account prefix, as
 *     POST /v1/csm does (secaudit2026nov08 round 14).
 *   v1.15.0 — 2026-10-31 — A package its author sells to accounts installs for an account holding a
 *     paid purchase (packageVisibleTo); anyone else gets 402 PURCHASE_REQUIRED while it is listed for
 *     sale (sale/package-account-entitlement.ts).
 *   v1.14.0 — 2026-10-29 — With install role operator, an installer whose account may not install
 *     extension code gets the rest of the package, and each extension component switched off and
 *     waiting for an operator (`awaitingOperator`; the preview's extension_code_awaits_operator;
 *     services/extension-code-hold.ts; secaudit2026oct26 round 8c).
 *   v1.13.1 — 2026-10-27 — Extension code an agent or app installs names that principal as its writer
 *     (codeWriterOf, the registrar's codeWriter); the owner's own install is unchanged (secaudit2026oct26).
 *   v1.13.0 — 2026-10-17 — Who may install a package is package-read.ts packageVisibleTo: a 'members'
 *     package installs for this node's accounts and an 'organism:<id>' one for that organism's
 *     members (plan doc-mvcn6c7e4e5q, V3.7).
 *   v1.12.0 — 2026-10-05 — "The owner's own package" is isOwnPackage (package-approvals.ts): never a
 *     pulled or signed package, whose author the other node's descriptor names. A remote descriptor
 *     naming the installer as author approved the package's apps with no consent screen (secaudit
 *     2026-10, PKG-5).
 *   v1.11.0 — 2026-10-04 — The input takes `grantApps`, the dry run answers `app_approval` (whether the
 *     install approves the apps by itself: yes for the owner's own package), and an install answers
 *     `ownPackage`. installOrRequest records the grants (Jouni: installing it is approving it).
 *   v1.10.0 — 2026-10-02 — The dry run carries `capabilities`, `capabilities_hash` and `source`: what
 *     each part will be able to do and where the package comes from. An agent or an app installing a
 *     package with code needs packages:install-code, or the doors file a request for the owner; the
 *     install records its approval (package-capabilities.ts, package-approvals.ts; design T1, T5).
 *   v1.9.0 — 2026-10-02 — A memory component that would overwrite a record the owner already has, or a
 *     cortex schema part that would replace another person's structure lock, is refused before anything
 *     registers (409 KEY_EXISTS, SCHEMA_LOCKED_BY_OTHER), on a dry run too (package-component-collisions.ts).
 *   v1.8.0 — 2026-10-01 — After an install, the agents the package's apps bring are proposed to the
 *     owner (services/app-agent-propose.ts) and named in `agentsProposed`; approving one creates it
 *     with its definition. They used to wait for a crew-forge runner new accounts no longer have.
 *   v1.7.0 — 2026-09-30 — A `skill` component keeps its own name and binds to the name this install
 *     gives its app (package-skill-component.ts). One the owner already has of their own is left out
 *     and named in `warnings`, on the result and the dry run. The instance id is chosen before
 *     anything registers, so a skill carries the install that published it.
 *   v1.6.0 — 2026-09-28 — The package's `expects` is checked: what this node lacks refuses a real
 *     install with 409 EXPECTS_MISSING naming it, and a dry run lists it (package-expects.ts).
 *   v1.5.0 — 2026-09-28 — `config`: each part's config, checked before anything registers; a required
 *     app field left empty is 400 CONFIG_REQUIRED naming it, and the dry run lists it (package-config.ts).
 *   v1.4.0 — 2026-09-28 — `mode`: a managed install locks the code and layout of its components to
 *     the package (package-managed.ts). Editable stays the default.
 *   v1.3.0 — 2026-09-25 — A SCOPE_DENIED refusal names the words the caller lacks (`missing`) and the
 *     version it would have installed (`target`), so the doors can turn it into a request for the
 *     owner (package-install-requests.ts). A dry run by such a caller answers the preview with
 *     `status: 'would_await_owner'` instead of the refusal: the real call waits, it does not fail.
 *   v1.2.0 — 2026-09-24 — The caller carries its roles and scopes, and a package with a memory
 *     component costs an agent memory:write and memory:write-as-owner, an app grant memory:write, as
 *     the memory door asks for a write into the owner's namespace. Refused before any component
 *     registers, dry run included.
 *   v1.1.0 — 2026-09-24 — A package whose memory component names a key the node trusts is refused
 *     with 403 RESERVED_KEY before any component registers, on a dry run too.
 *   v1.0.0 — 2026-08-23 — Pure extraction out of routes/instances/install.ts so the node's own MCP
 *     surface can install a package. Behaviour, status codes and messages unchanged.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import { componentTypeOff, featureOff } from '../../feature-switch/switch.js';
import type { AppGrantStep } from '../../install-set/set-grants.js';
import type {
    Storage,
    PackageRecord,
    PackageComponent,
    PackageComponentType,
    PackageInstanceRecord,
    InstalledComponent,
    ExtensionRecord,
} from '../../../storage/interface.js';
import {
    registerComponent,
    fetchComponentContent,
    computeHash,
} from '../../component/registrar.js';
import { partInTurn } from '../../component/replace-part.js';
import { memoryComponentProblem, unfitComponentRefusal, reservedKeysInComponent, reservedComponentMessage, memoryComponentWriteRefusal } from '../../component-memory/package-memory-component.js';
import { operatorServiceWholeRefusal } from '../../operator-services/write-fence.js';
import { componentCollision } from '../../component-memory/package-component-collisions.js';
import { packageCapabilities, type PackageCapabilities } from './package-capabilities.js';
import { codeInstallRefusal, combinedRefusal, packageSourceOf, recordApproval, isOwnPackage } from './package-approvals.js';
import { registerExtensionSchedules } from '../../extension/schedules.js';
import { planPackageConfig, missingConfigMessage, configPreview } from '../compose/package-config.js';
import { expectsOf, missingExpects, expectsMissingMessage, type PackageExpects } from '../compose/package-expects.js';
import { emitChange } from '../../event-bus.js';
import { packageVisibleTo } from '../compose/package-read.js';
import { listedSaleRefusal } from '../sale/package-account-entitlement.js';
import { skillComponentName } from '../../component/package-skill-component.js';
import { functionComponentName } from '../../component/package-function-component.js';
import { proposeBundledAgentsOfApps, type BundledAgentProposal } from '../../app/agent-propose.js';
import type { AppRecord } from '../../../storage/types/apps.js';
import type { Scheduler } from '../../scheduler.js';
import { logger } from '../../../utils/logger.js';
import { isOwnerInPerson } from '../../../utils/gaii.js';
import { accountsNow, ACCOUNT_GONE, AccountGoneError, type AccountsNow } from '../../account/late-write.js';
import { installRoleRefusal, msmInstallRoleRefusal } from '../../extension-record/install-role.js';
import { packageLockCaller, cortexLockRuleRefusal, packageLockLimitRefusal } from '../../component/package-schema-lock.js';
import { cortexComponentsOf } from '../../component-memory/package-component-collisions.js';
import { shelfRefusal } from '../../cortex-record/library.js';
import { ownerPrefixed } from '../../csm/csm-service.js';
import { htmlFilenameOf } from '../../app-record/app-ref.js';
import type { PeerInfo } from '../../federation.js';
import { resolveDependencies, dependencyChoiceOf, type DependencyEntry, type DependencyChoice, type DependencyBudget } from './package-dependencies.js';
import { removePackageInstance, takeBackParts } from './package-remove.js';
import { INSTALL_LABEL_MAX } from '../../managed-install/package-managed.js';

export interface PackageInstallDeps {
    storage: Storage;
    config: AimeatConfig;
    scheduler?: Scheduler;
    /** For a package the install must fetch first (`expects.packages`) from the peer its dependent came from. */
    peers?: Map<string, PeerInfo>;
}

/**
 * Who is installing. `ownerGhii` is the resolved identity everything is registered under, and
 * `sub` is the raw principal, recorded as the actor on any schedule the package brings with it.
 * `roles` and `scopes` are the session's: a memory component writes into the owner's namespace, and
 * that costs what the memory door asks (package-memory-component.ts memoryComponentWriteRefusal).
 */
export interface PackageInstallCaller {
    owner: string;
    sub: string;
    ownerGhii: string;
    roles: string[];
    scopes: string[];
    federated?: boolean;
}

/**
 * Who wrote the extension code an install or a migration by `caller` brings in (the registrar's
 * codeWriter): nobody but the account when the owner's authority did it (the owner in person, the
 * owner's approval of a request, the owner's own update job), else the acting principal, an agent or
 * an app (secaudit2026oct26).
 */
export function codeWriterOf(caller: Pick<PackageInstallCaller, 'roles' | 'sub' | 'federated'>): string | undefined {
    return isOwnerInPerson(caller) ? undefined : caller.sub;
}

export interface PackageInstallInput {
    groupId: string;
    label?: unknown;
    version?: unknown;
    dryRun?: boolean;
    /**
     * `managed` locks the code and layout of every component to the package (package-managed.ts);
     * `editable`, the default, leaves them the owner's to edit. Anything else is refused.
     */
    mode?: unknown;
    /** `{ <componentId>: { <field>: value } }`: the config each part gets (package-config.ts). */
    config?: unknown;
    /**
     * Approve the package's apps at install (true) or leave each to ask on its first visit (false).
     * Absent: true for the owner's own package, false for someone else's. Read by installOrRequest
     * (package-install-requests.ts), which records the grants; installPackage itself ignores it.
     */
    grantApps?: unknown;
    /**
     * `{ <package group id>: <instance id> }`: which of the owner's installed copies of a package this
     * one names in expects.packages to use, when there is more than one (package-dependencies.ts).
     */
    dependencyInstances?: unknown;
    /**
     * The set install this package is installed by: its packages use the copies it made. Set by
     * services/install/bundle-owner.ts only; no endpoint passes it.
     */
    setInstall?: string;
}

export interface PackageInstallPreview {
    dry_run: true;
    packageGroupId: string;
    version: string;
    componentCount: number;
    installOrder: string[];
    components: Array<{
        componentId: string;
        type: PackageComponentType;
        registeredAs: string;
        contentSize: number;
        hasContent: boolean;
        dependencies: string[];
    }>;
    label: string;
    mode: 'managed' | 'editable';
    /** What each part asks for, what was given, and which required app fields are still empty. */
    config: Array<Record<string, unknown>>;
    /** What each part will be able to do (package-capabilities.ts), and the hash an approval records. */
    capabilities: PackageCapabilities;
    capabilities_hash: string;
    /** Who made the package and which node it came from, with whether its signature was checked. */
    source: ReturnType<typeof packageSourceOf>;
    /** What the package needs this node to have and it does not: a real install refuses on it. */
    expects_missing?: PackageExpects;
    /** Present when this caller lacks words the install needs: the real call files a request. */
    status?: 'would_await_owner';
    missing?: string[];
    /** The extension components a real install stores switched off, waiting for an operator (install role operator). */
    extension_code_awaits_operator?: string[];
    /** A skill the install would leave out, because the owner has one of that name of their own. */
    warnings?: string[];
    /**
     * The packages this one names in `expects.packages`: the owner's copy it would use, or that a real
     * install installs it first (and fetches it, `pulls`), or why that would be refused.
     */
    dependencies?: DependencyEntry[];
    /**
     * Present when the package has apps. `grant_apps_default`: whether the install approves the apps
     * for the scopes `capabilities.apps` lists when the caller does not say (`grant_apps`): true for
     * the owner's own package, false for someone else's, where each app asks on its first visit.
     */
    app_approval?: { own_package: boolean; grant_apps_default: boolean };
}

/**
 * A refusal. On SCOPE_DENIED for a memory component it also names the words the caller lacks and the
 * package version it resolved, which is everything a request for the owner needs to record.
 */
export interface PackageInstallRefusal {
    ok: false; status: number; code: string; message: string;
    missing?: string[];
    target?: PackageRecord;
    /** On DEPENDENCY_CHOICE_NEEDED: per named package, the owner's copies to choose from. */
    choices?: Array<{ group_id: string; instances: DependencyChoice[] }>;
}

export type PackageInstallResult =
    | { ok: true; kind: 'dry-run'; preview: PackageInstallPreview }
    | { ok: true; kind: 'installed'; instance: PackageInstanceRecord; warnings: string[]; agentsProposed: BundledAgentProposal[]; ownPackage: boolean; appGrants?: Record<string, AppGrantStep>; awaitingOperator?: ExtensionCodeAwaiting[]; dependencies?: DependencyEntry[] }
    | PackageInstallRefusal;

/** An extension component installed switched off, its code waiting for an operator (services/extension/code-hold.ts). */
export interface ExtensionCodeAwaiting { component: string; extension: string; request_id: string | null }

/**
 * Topological sort by component dependencies (depth-first). A component that names another in its
 * `dependencies` registers after it, which is what lets the app case rewrite a cortex or extension
 * reference to the name that component was actually registered under.
 */
function sortByDependencies(components: PackageComponent[]): string[] {
    const order: string[] = [];
    const visited = new Set<string>();
    const byId = new Map(components.map(c => [c.id, c]));

    const visit = (id: string): void => {
        if (visited.has(id)) return;
        visited.add(id);
        const comp = byId.get(id);
        if (!comp) return;
        for (const dep of comp.dependencies ?? []) visit(dep);
        order.push(id);
    };

    for (const comp of components) visit(comp.id);
    return order;
}

/**
 * `{packageName}-{owner}-{shortId}-{componentId}`, plus `.html` when the component is an app and
 * its id does not already carry it.
 *
 * AN APP COMPONENT'S ID IS ITS FILENAME. Nothing between here and storage adds a suffix: the
 * registrar writes `filename: registeredAs` verbatim. But two other places decide "is this an app"
 * by looking for `.html` on that filename — the publish-time subdomain provisioning
 * (`services/app/publish.ts`) and the app-host path form (`routes/subdomains.ts`) — so a component
 * named `app-admin` installs an app that skips both: no subdomain until something opens it through
 * the apex, and a 404 on the shared path form, which is exactly the address a listing hands out for
 * an app that has no subdomain yet. `app-publish.ts` records that this same symptom "reads as a
 * broken app rather than a missing mapping", and it had already been fixed once for ordinary apps.
 *
 * Appending here rather than asking package authors to remember: it repairs every package at once,
 * it cannot be forgotten, and it is idempotent, so a package that already writes `app-shop.html`
 * passes through untouched. The COMPONENT ID does not move — dependencies and migration prompts
 * address components by id — and `ensureAppSubdomain` strips the suffix before building a label, so
 * no subdomain changes either.
 *
 * Only NEW installs. An app already installed under a bare filename keeps it.
 *
 * A CSM's name is node-global and starts with its owner's account and a dot (csm/csm-service.ts ruling 1
 * of 2026-11-07), so a CSM component's name gets the installer's prefix: a package named
 * `bob.weather` installed by mallory is `mallory.bob.weather-…`, not a name in bob's prefix. A CSM
 * already installed keeps its name (secaudit2026nov08 round 14).
 */
export function registeredNameFor(
    packageName: string, owner: string, shortId: string,
    comp: { id: string; type: PackageComponentType; content?: string },
): string {
    const base = `${packageName}-${owner}-${shortId}-${comp.id}`;
    // A skill keeps its own name: that is the name its owner's AI loads it by, and the one a
    // collision with the owner's own skill is decided on (package-skill-component.ts).
    if (comp.type === 'skill') return skillComponentName(comp.content ?? '') ?? base;
    // So does an AI function: its id is aifn:<owner>/<name> (package-function-component.ts).
    if (comp.type === 'function') return functionComponentName(comp.content ?? '') ?? base;
    if (comp.type === 'csm') return ownerPrefixed(base, owner);
    return comp.type === 'app' ? htmlFilenameOf(base) : base;
}

/**
 * Install one package version for one owner.
 *
 * Authorisation happened before this call — `packages:write` on the HTTP door and the same word on
 * the MCP tool. What is decided HERE is what an authorised caller may REACH: someone else's
 * private package answers 404, in the same shape the read doors use.
 */
export async function installPackage(
    deps: PackageInstallDeps,
    caller: PackageInstallCaller,
    input: PackageInstallInput,
    /** `chain`: the packages whose install led here, for a package installed as another's dependency;
     *  `budget`: what is left of that tree's MAX_DEPENDENCY_INSTALLS (package-dependencies.ts);
     *  `accounts`: the installing account as the first install or the update read it. */
    internal: { chain?: string[]; budget?: DependencyBudget; accounts?: AccountsNow } = {},
): Promise<PackageInstallResult> {
    const { storage, config, scheduler } = deps;
    const { owner, ownerGhii } = caller;
    const ownerGaii = ownerGhii;
    const { groupId, label, version } = input;
    const isDryRun = input.dryRun === true;
    const packagesOff = featureOff(config, 'packages');
    if (packagesOff) return packagesOff;
    const accounts = internal.accounts ?? await accountsNow(storage, owner);

    if (input.mode !== undefined && input.mode !== 'managed' && input.mode !== 'editable') {
        return {
            ok: false, status: 400, code: 'INVALID_INPUT',
            message: 'mode must be "managed" (the package owns the code and layout) or "editable" (you may edit everything)',
        };
    }
    const mode: 'managed' | 'editable' = input.mode === 'managed' ? 'managed' : 'editable';
    // The rename's limit (package-managed.ts setPackageInstance), asked here too (F-aa491e61ce).
    if (typeof label === 'string' && label.length > INSTALL_LABEL_MAX) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `label is a name of 1 to ${INSTALL_LABEL_MAX} characters.` };
    }
    const chosen = dependencyChoiceOf(input.dependencyInstances);
    if (!chosen.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: chosen.message };

    // Resolve the target PackageRecord
    let pkg: PackageRecord | null;
    if (version && typeof version === 'string') {
        pkg = await storage.getPackageByGroupAndVersion(groupId, version);
    } else {
        pkg = await storage.getLatestPublished(groupId);
    }

    // The one answer for a package that is not there and for one the caller may not know of.
    const notFound: PackageInstallResult = {
        ok: false, status: 404, code: 'NOT_FOUND',
        message: `Package not found: ${groupId}${version ? ` version ${version}` : ''}`,
    };
    if (!pkg) return notFound;

    // Private packages only visible to author — the same refusal the three read doors make
    // (routes/packages.ts:537, :580, :607), in the same 404 shape so this door does not confirm
    // that a package exists. Published is not public: a groupId is "{name}::{author}", so anyone
    // who can guess or has seen an author's package name could install their private one and get
    // its app, cortex and extension source registered under their own identity, while GET, versions
    // and export all answered them 404.
    // 'members' and 'organism:<id>' are installed by whom services/audience.ts admits (package-read.ts
    // packageVisibleTo, the rule the read doors use; plan doc-mvcn6c7e4e5q, V3.7).
    if (!(await packageVisibleTo(storage, pkg, caller))) {
        // A package listed for sale says so: its listing is public, so 402 confirms nothing new.
        return (await listedSaleRefusal(storage, groupId, caller.owner)) ?? notFound;
    }

    // Asked after the visibility: said before it, this told anyone that a private package has a draft.
    if (pkg.status !== 'published') {
        return {
            ok: false, status: 400, code: 'NOT_PUBLISHED',
            message: 'Only published packages can be installed',
        };
    }

    // Asked before anything is written: an install without its extension or library would not work.
    const partOff = componentTypeOff(config, pkg.components.map(c => c.type));
    if (partOff) return partOff;
    // The same for a service integration only the operator registers on this node, on a dry run too.
    const msmRefused = pkg.components.some(c => c.type === 'msm') ? await msmInstallRoleRefusal(storage, config, owner) : null;
    if (msmRefused) return { ok: false, status: 403, code: 'ACCESS_DENIED', message: `${msmRefused} Nothing was installed.` };

    // Sort components by dependency order for installation
    const componentOrder = sortByDependencies(pkg.components);
    const componentMap = new Map(pkg.components.map(c => [c.id, c]));

    // Generate unique component names: {packageName}-{ownerName}-{shortId}-{componentId}
    // Short ID prevents collision when same owner installs the same package multiple times
    const shortId = randomUUID().slice(0, 8);
    const plannedComponents: InstalledComponent[] = componentOrder.map(compId => {
        const comp = componentMap.get(compId)!;
        return {
            componentId: comp.id,
            type: comp.type,
            registeredAs: registeredNameFor(pkg!.name, owner, shortId, comp),
            originalHash: comp.contentHash,
            customized: false,
        };
    });

    const instanceLabel = (typeof label === 'string' && label) ? label : `${pkg.name} instance`;

    // A skill component binds to the name this install gives its app, known before anything registers,
    // and is tagged with this install so only this install replaces or removes it.
    const instanceId = randomUUID();
    const source = packageSourceOf(pkg, config.nodeId);
    // Whether the installer wrote this package here; never for a pulled or signed one (isOwnPackage).
    const ownPackage = isOwnPackage(pkg, ownerGaii);
    const packageContext = {
        groupId, instanceId,
        appNames: new Map(plannedComponents.filter(p => p.type === 'app').map(p => [p.componentId, p.registeredAs])),
        // Who wrote the package and where it came from, for the skills it publishes (package-skill-component.ts).
        author: source.author_ghii, originNode: source.origin_node,
    };
    const warnings: string[] = [];
    // Who installs, for the schema lock rule on a cortex's schema parts (package-schema-lock.ts).
    const lockCaller = await packageLockCaller(storage, caller);
    const registrationOf = (comp: PackageComponent, registeredAs: string, dryRun: boolean) => ({
        lockCaller,
        config,
        accounts,
        ...(dryRun ? { dryRun: true } : {}),
        componentId: comp.id,
        type: comp.type,
        registeredAs,
        content: comp.content,
        odpsFrom: { stored: true },
        label: comp.label,
        owner,
        ownerGaii,
        packageName: pkg!.name,
        packageCategory: pkg!.category,
        packageTags: pkg!.tags,
        packageDescription: pkg!.description,
        // What the component says about itself, so an installed app carries the name, icon and
        // category it was published under rather than the package's.
        meta: comp.meta,
        callerGaii: caller.sub,
        writer: caller,
        codeWriter: codeWriterOf(caller),
        packageContext,
    });

    // ── Refuse before anything is written ────────────────────────────
    // A memory component names its own keys, and they land in THIS installer's namespace. None may be
    // a key the node reads and trusts (services/component-memory/package-memory-component.ts). Every component is
    // checked before the first one registers, so a refusal leaves nothing to roll back, and a dry run
    // gives the same answer. The owner pressing install is refused too: the author is not the owner.
    for (const planned of plannedComponents) {
        const comp = componentMap.get(planned.componentId)!;
        const reserved = reservedKeysInComponent(comp.type, comp.content, planned.registeredAs);
        if (reserved.length > 0) {
            return {
                ok: false, status: 403, code: 'RESERVED_KEY',
                message: `${reservedComponentMessage(comp.id, reserved)} Nothing was installed.`,
            };
        }
        const unfit = memoryComponentProblem(comp.type, comp.content, planned.registeredAs, config.memoryMaxValueSizeKb);
        if (unfit) return { ok: false, ...unfitComponentRefusal(comp.id, unfit) };
        // Nor a record the owner already has, nor another person's structure lock
        // (package-component-collisions.ts). Same moment, same answer on a dry run.
        const taken = await componentCollision(storage, {
            type: comp.type, content: comp.content, registeredAs: planned.registeredAs, componentId: comp.id,
            owner, ownerGaii, groupId,
        });
        if (taken) return { ok: false, status: 409, code: taken.code, message: `${taken.message} Nothing was installed.` };
        // Nor a lock the schema lock rule refuses this installer (package-schema-lock.ts).
        if (comp.type === 'cortex') {
            const ruled = await cortexLockRuleRefusal({ storage, config }, lockCaller, comp.content, comp.id);
            if (ruled) return { ok: false, status: ruled.status, code: ruled.code, message: `${ruled.message} Nothing was installed.` };
            // Nor the node's own shelf of libraries, which only an operator fills (services/cortex-record/library.ts):
            // asked here so the refusal keeps its own status and code; the registrar asks again.
            const shelf = shelfRefusal(cortexComponentsOf(comp.content).manifestStr, lockCaller.isOperator);
            if (shelf) return { ok: false, status: shelf.status, code: shelf.code, message: `Component "${comp.id}": ${shelf.message} Nothing was installed.` };
        }
    }
    // Nor more structure locks than the account has room for, all the cortex parts together.
    const cortexParts = plannedComponents.map(p => componentMap.get(p.componentId)!).filter(c => c.type === 'cortex').map(c => c.content);
    const lockLimit = cortexParts.length > 0 ? await packageLockLimitRefusal({ storage, config }, lockCaller, cortexParts) : null;
    if (lockLimit) return { ok: false, status: lockLimit.status, code: lockLimit.code, message: `${lockLimit.message} Nothing was installed.` };
    // The config the install was given (package-config.ts): every value checked against what its part
    // declares, and a required app field left empty refused by name, before anything registers. A dry
    // run lists the empty ones instead, so a chat can ask for them and then install.
    // What the package needs this node to have already (package-expects.ts). A real install is refused
    // naming each missing one; a dry run lists them.
    const expectsMissing = await missingExpects(storage, expectsOf(pkg.manifest), owner);
    if (expectsMissing && !isDryRun) {
        return { ok: false, status: 409, code: 'EXPECTS_MISSING', message: expectsMissingMessage(expectsMissing) };
    }

    const configPlan = planPackageConfig(pkg.components, plannedComponents, input.config, { config, owner });
    if (!configPlan.ok) return configPlan;
    if (!isDryRun && configPlan.missingCount > 0) {
        return { ok: false, status: 400, code: 'CONFIG_REQUIRED', message: missingConfigMessage(configPlan) };
    }
    const configFor = new Map(configPlan.entries
        .filter(e => Object.keys(e.values).length > 0)
        .map(e => [e.componentId, e.values as Record<string, unknown>]));

    // And writing the owner's memory at all costs what the memory door asks of this caller, and code
    // (an app, an extension, a cortex, a skill) is installed by an agent or an app only with
    // packages:install-code (package-approvals.ts). Words the caller lacks are not the end of it: the
    // doors file a request for the owner from this refusal, so it carries what was missing and which
    // version it would have been. A dry run says so instead.
    // An operator service's agent writes the person's memory only under its entry's prefixes, which a
    // package's components cannot be held to, so it installs none that write it (operator-services/write-fence.ts).
    const fenced = pkg.components.some(c => c.type === 'memory' || c.type === 'skill')
        ? await operatorServiceWholeRefusal(storage, config, caller.sub, 'a package that writes into the person\'s memory') : null;
    if (fenced) return { ok: false, status: fenced.status, code: fenced.code, message: `${fenced.message} Nothing was installed.` };
    const caps = packageCapabilities(pkg.components, config, owner);
    const writeRefusal = combinedRefusal(memoryComponentWriteRefusal(pkg.components, caller, ownerGhii), codeInstallRefusal(caps, caller));
    const awaitsOwner = writeRefusal?.code === 'SCOPE_DENIED' && writeRefusal.missing.length > 0;
    if (writeRefusal && !(awaitsOwner && isDryRun)) {
        return {
            ok: false, status: writeRefusal.status, code: writeRefusal.code, message: `${writeRefusal.message} Nothing was installed.`,
            ...(awaitsOwner ? { missing: writeRefusal.missing, target: pkg } : {}),
        };
    }

    // The packages this one names in `expects.packages` (package-dependencies.ts): every check above
    // has passed, so a real install now installs what the owner lacks of them, with this same function
    // and every check it makes, and this package's apps call their extensions and cortexes. A dry run
    // installs nothing and lists what it would do.
    // Inside a set install a missing copy is that set install's own, named as the set install is.
    const dependencies = await resolveDependencies(deps, caller, pkg, {
        dryRun: isDryRun, chain: internal.chain ?? [], chosen: chosen.value,
        ...(internal.budget ? { budget: internal.budget } : {}),
        ...(input.setInstall ? { setInstall: input.setInstall } : {}),
        install: (g, o) => installPackage(deps, caller, {
            groupId: g, dryRun: o.dryRun, ...(mode === 'managed' ? { mode } : {}),
            ...(input.setInstall ? { setInstall: input.setInstall, ...(typeof label === 'string' && label ? { label } : {}) } : {}),
        }, { chain: o.chain, budget: o.budget, accounts }),
    });
    if (!dependencies.ok) return dependencies;
    const dependencyList = dependencies.entries.length ? { dependencies: dependencies.entries } : {};
    /** What this call installed for its dependencies, removed again when its own registration fails. */
    const undoDependencies = async (): Promise<void> => {
        for (const inst of [...dependencies.installed].reverse()) {
            const out = await removePackageInstance({ storage, config }, { owner, ownerGhii }, inst.id, { removeComponents: true, skipDependents: true, takeBack: true });
            if (!out.ok) logger.warn('package-install: a dependency this install made could not be removed', { instance: inst.id, code: out.code });
        }
    };

    // ── Dry run: validate without registering ────────────────────────
    if (isDryRun) {
        const validationResults = plannedComponents.map(ic => {
            const comp = componentMap.get(ic.componentId)!;
            return {
                componentId: ic.componentId,
                type: ic.type,
                registeredAs: ic.registeredAs,
                contentSize: comp.content.length,
                hasContent: comp.content.length > 0,
                dependencies: comp.dependencies,
            };
        });
        // Which skill the owner already has of their own, so the preview says what the install leaves out.
        for (const ic of plannedComponents.filter(p => p.type === 'skill')) {
            const dry = await registerComponent(storage, registrationOf(componentMap.get(ic.componentId)!, ic.registeredAs, true));
            if (dry.skipped) warnings.push(dry.skipped);
        }

        return {
            ok: true,
            kind: 'dry-run',
            preview: {
                dry_run: true,
                packageGroupId: groupId,
                version: pkg.version,
                componentCount: plannedComponents.length,
                installOrder: componentOrder,
                components: validationResults,
                label: instanceLabel,
                mode,
                config: configPreview(configPlan),
                // What each part will be able to do, and where the package comes from: what the person
                // approves when they install (package-capabilities.ts, package-approvals.ts).
                capabilities: caps.capabilities,
                capabilities_hash: caps.hash,
                source,
                ...(expectsMissing ? { expects_missing: expectsMissing } : {}),
                ...(awaitsOwner ? { status: 'would_await_owner' as const, missing: writeRefusal!.missing } : {}),
                // The extension components a real install would store switched off, waiting for an operator.
                ...(plannedComponents.some(p => p.type === 'extension') && await installRoleRefusal(storage, config, owner)
                    ? { extension_code_awaits_operator: plannedComponents.filter(p => p.type === 'extension').map(p => p.componentId) } : {}),
                ...(warnings.length ? { warnings } : {}),
                ...dependencyList,
                // Whether the install approves the package's apps by itself (package-install-requests.ts).
                ...(caps.capabilities.apps.length ? { app_approval: { own_package: ownPackage, grant_apps_default: ownPackage } } : {}),
            },
        };
    }

    // ── Real install: register each component ────────────────────────
    const registeredComponents: { componentId: string; type: PackageComponentType; registeredAs: string }[] = [];
    // Maps populated as cortex/extension components register; passed to the
    // app case in registerComponent so it can rewrite hardcoded URLs like
    // /v1/cortex/comicland-v2/libs/...  →  /v1/cortex/<registeredAs>/libs/...
    // Seeded with the dependencies' copies; a part of this package with the same short name replaces it.
    const cortexNameMap = new Map<string, string>(dependencies.cortexNames);
    const extensionNameMap = new Map<string, string>(dependencies.extensionNames);
    const awaitingOperator: ExtensionCodeAwaiting[] = [];
    /** The extensions whose schedules and @activate jobs run after the whole install is in place. */
    const toActivate: string[] = [];

    for (const compId of componentOrder) {
        const comp = componentMap.get(compId)!;
        const planned = plannedComponents.find(p => p.componentId === comp.id)!;
        const registeredAs = planned.registeredAs;

        const result = await partInTurn({ storage, config }, [comp.type], { name: registeredAs, owner }, () => registerComponent(storage, {
            ...registrationOf(comp, registeredAs, false),
            urlRewrites: { cortexNames: cortexNameMap, extensionNames: extensionNameMap },
            ...(configFor.has(comp.id) ? { configValues: configFor.get(comp.id) } : {}),
        }));

        if (result.success && result.skipped) {
            // The owner's own skill of that name stays; this install neither records nor removes it.
            warnings.push(result.skipped);
            plannedComponents.splice(plannedComponents.indexOf(planned), 1);
        } else if (result.success) {
            registeredComponents.push({ componentId: comp.id, type: comp.type, registeredAs });

            // Capture the source-manifest short name so any later 'app' component
            // can have its hardcoded /v1/cortex/<name>/ and /v1/ext/<name>/ URLs
            // rewritten to the per-instance registeredAs.
            if (result.originalShortName) {
                if (comp.type === 'cortex') cortexNameMap.set(result.originalShortName, registeredAs);
                else if (comp.type === 'extension') extensionNameMap.set(result.originalShortName, registeredAs);
            }

            // An extension whose code waits for an operator is switched off, so nothing of it runs yet:
            // the operator's Allow registers its schedules (services/extension/code-hold.ts). Any other
            // extension's schedules and @activate jobs run once every part is in place (below).
            if (result.awaitingOperator) {
                awaitingOperator.push({ component: comp.id, ...result.awaitingOperator });
                warnings.push(`The extension ${registeredAs} is installed switched off: on this node only the operator's account installs add-on code, so it waits for an operator to allow it.`);
            } else if (result.heldByDecision) {
                warnings.push(result.heldByDecision);
            } else if (comp.type === 'extension' && scheduler) {
                toActivate.push(registeredAs);
            }

            // Recompute originalHash from native storage to ensure status comparisons match
            const nativeContent = await fetchComponentContent(storage, comp.type, registeredAs, ownerGaii);
            if (nativeContent !== null) {
                const nativeHash = computeHash(nativeContent);
                const plannedEntry = plannedComponents.find(p => p.componentId === comp.id);
                if (plannedEntry) plannedEntry.originalHash = nativeHash;
            }
        } else {
            // ── Rollback: delete already-registered components in reverse ──
            const accountGone = result.refusal?.code === ACCOUNT_GONE;
            const rollbackErrors = await takeBackParts({ storage, config }, ownerGaii, { groupId, instanceId }, registeredComponents, { accountGone });
            // Of an erased account, a part that could not be deleted went with the account.
            const partialRollback = rollbackErrors.length > 0 && !accountGone;
            await undoDependencies();
            // A rule the direct install answers with its own status and code (an install ceiling,
            // registrar.ts `refusal`) is answered the same here, not as a failed install.
            if (result.refusal && !partialRollback) {
                return {
                    ok: false, status: result.refusal.status, code: result.refusal.code,
                    message: `Component "${comp.id}" was not installed: ${result.refusal.message} Nothing of this package was kept.`,
                };
            }
            return {
                ok: false, status: 500, code: 'INSTALL_FAILED',
                message: `Component "${comp.id}" failed: ${result.error}. `
                    + (partialRollback
                        ? `Partial rollback — orphaned components: ${rollbackErrors.join(', ')}`
                        : 'All previously registered components rolled back successfully.'),
            };
        }
    }

    // All components registered — create instance record
    const now = new Date().toISOString();
    const instanceRecord: PackageInstanceRecord = {
        id: instanceId,
        packageGroupId: groupId,
        packageVersion: pkg.version,
        packageRecordId: pkg.id,
        owner,
        ownerGhii,
        label: instanceLabel,
        installedComponents: plannedComponents,
        status: 'installed',
        mode,
        // A managed install takes the package's updates by itself; an editable one tells its owner.
        // Either is changed afterwards with PATCH /v1/instances/:id (package-managed.ts).
        autoUpdate: mode === 'managed',
        ...(input.setInstall ? { setInstall: input.setInstall } : {}),
        ...(Object.keys(dependencies.uses).length ? { dependencyInstances: dependencies.uses } : {}),
        installedAt: now,
        updatedAt: now,
    };

    try {
        const created = await accounts.write(() => storage.createInstance(instanceRecord));
        // What this install was approved to do, and by whom: the owner in person, or the agent holding
        // packages:install-code. A later update that adds to it waits for the owner (package-approvals.ts).
        await recordApproval(storage, created.id, caps, pkg.version, caller.roles.includes('agent') || caller.roles.includes('app') ? caller.sub : ownerGhii);

        // Register scheduled jobs AND fire @activate-cron jobs the same way the manual
        // /v1/extensions/:name/activate route does. Two steps:
        //   1) Insert each manifest __schedules entry into the scheduled_jobs table so the scheduler
        //      (and runActivateJobs lookup) can find it
        //   2) runActivateJobs(name) fires every job whose cron === '@activate'
        // Without step 1, runActivateJobs sees an empty list and bails, which is the bug that left
        // Comicland's init action unrun on package install. Both run only now, when every part is
        // registered and the install is recorded: an install a later part refused and rolled back
        // has run no package code (security review portion 28, F-25b9afcdde).
        for (const registeredAs of scheduler ? toActivate : []) {
            try {
                const ext = await storage.getExtension(registeredAs) as ExtensionRecord | null;
                if (ext) await registerExtensionSchedules({ storage, config, scheduler: scheduler! }, ext, caller.sub);
                await scheduler!.runActivateJobs(registeredAs);
            } catch (err) {
                logger.error(`Failed to register or run @activate jobs for ${registeredAs}`, { error: String(err) });
            }
        }

        // Increment template install count if a listing exists
        try {
            const listing = await storage.getListingByPackage(groupId);
            if (listing) await storage.incrementInstallCount(listing.id);
        } catch (err) {
            // Non-critical — install succeeds even if counter update fails
            logger.warn('label: continuing after a suppressed failure', { error: String(err) });
        }

        emitChange('instances');
        if (registeredComponents.some(r => r.type === 'skill')) emitChange('skills');

        // The agents the apps bring reach the owner as proposals on their open items: approving one
        // creates the agent with its definition, and nothing runs before that (app-agent-propose.ts).
        // The install has succeeded either way, so a proposal that cannot be made is a warning.
        const agentsProposed: BundledAgentProposal[] = [];
        const apps = (await Promise.all(registeredComponents.filter(r => r.type === 'app')
            .map(r => storage.getAppByOwnerName(owner, r.registeredAs)))).filter((a): a is AppRecord => !!a);
        if (apps.some(a => (a.manifest?.cortex?.agents ?? []).length)) {
            const { proposed, skipped } = await proposeBundledAgentsOfApps({ storage, config },
                { sub: caller.sub, owner, roles: caller.roles, scopes: caller.scopes }, apps);
            agentsProposed.push(...proposed);
            for (const s of skipped) warnings.push(`An agent of the package was not proposed: ${s}`);
        }
        return { ok: true, kind: 'installed', instance: created, warnings, agentsProposed, ownPackage, ...(awaitingOperator.length ? { awaitingOperator } : {}), ...dependencyList };
    } catch (e) {
        // Instance record creation failed — rollback all registered components
        await takeBackParts({ storage, config }, ownerGaii, { groupId, instanceId }, registeredComponents, { accountGone: e instanceof AccountGoneError });
        await undoDependencies();
        if (e instanceof AccountGoneError) return { ok: false, status: e.status, code: e.code, message: e.message };
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, status: 500, code: 'INSTALL_FAILED', message: msg || 'Failed to create instance' };
    }
}
