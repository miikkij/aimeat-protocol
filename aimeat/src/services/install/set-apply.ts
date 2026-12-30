/**
 * @file src/services/install/set-apply.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Apply an install set to this node: the one implementation behind the REST endpoint,
 *   the MCP tool on its three surfaces and the start-up file (config.installSetPath).
 *
 *   WHAT IT DOES, IN ORDER (plan docs/internal/asennuspaketit/02-suunnitelma.md, phase 4):
 *   1. Reads the set, the owner and the bundle, pulls the bundle and its packages from the repository
 *      when the set names one, and asks each package's own dry run whether it would install. Every
 *      refusal is found here, before an account, an organism or an install exists.
 *   2. Creates the owner account when it does not exist (decision 6: everything installs for one
 *      owner user, who owns the organisms).
 *   3. Installs each package for the owner with the bundle's mode and the merged config, and sets
 *      whether its updates apply by themselves.
 *   4. Creates each organism and its workspaces, under the customer's own names.
 *   5. Brings in the other users (install-set-people.ts).
 *   4b. Records the owner's grant for each installed app, unless the set says `grant_apps: false`
 *      (install-set-grants.ts: the purchase is the approval).
 *   6. Deploys each crew agent through the owner's runner agent. With no runner connected the agent is
 *      left pending, and applying the set again after the runner connects deploys it (decision 4).
 *
 *   APPLYING TWICE CREATES NOTHING TWICE. What an apply made is kept in one record per owner and
 *   bundle in the system namespace `install-sets` (no principal can address it, the pattern of
 *   package-entitlements.ts), and the next apply reads it: an organism already made is reused, an
 *   install that exists is left to the update flow, a membership that exists is reported, an agent
 *   deployed once is not deployed again. A later bundle for the same owner is a second record.
 *
 *   SECRETS. The set file carries none. They are given to the call (`secrets`, the same shape as the
 *   set's `config`), merged into the extension config the install encrypts, and the record keeps only
 *   which fields were given.
 * @structure NS_INSTALL_SETS · ApplyDeps · ApplyInput · ApplyResult · applyInstallSet() ·
 *   listAppliedSets() · ownerAppliedRecords() · appliedSetsOfPlaces() · setGroupOnNode() ·
 *   isSetPackageInstance() · installedInstanceOf()
 * @usage
 *   const out = await applyInstallSet({ storage, config, peers }, { installSet, secrets, dryRun: true });
 * @version-history
 *   2026-12-30 — A repeated apply reports a crew agent its owner approved and leaves it as it is: it started a
 *     stopped one and could publish a newer definition to it. deployAgents is exported for its test.
 *   2026-12-27 — A bundle on this node need not be public: the operator who applies the set may read it
 *     (consumer accounts phase 7).
 *   2026-12-26 — No set is planned or applied while the operator has packages turned off
 *     (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-25 — The plan's expects check asks for the set's owner, as the install does (package-expects.ts).
 *   2026-12-25 — reach() gives the pull the owner's account: a set's pulls run before the set makes its
 *     owner, so a name with no account there stays allowed (security review portion 60).
 *   2026-12-23 — The places are made with the bundle's texts in the language of the set's owner, when
 *     the bundle has them (set-texts.ts); an account the apply creates has no language, so English.
 *   2026-12-21 — An installed package is the set's package only when its group is the group the set
 *     names, or its package record is a copy of that group from the set's node (isSetPackageInstance,
 *     package-own-copy.ts). The local group was taken from the name alone, so the owner's own `notes`,
 *     or a copy of another author's `notes`, was adopted as the set's `notes::bob`, and removing the set
 *     removed it (coherence review portion 29, C2). localGroupOf is gone: package-dependencies.ts holds
 *     the one function of that name, and the set's group on this node is setGroupOnNode.
 *   2026-12-21 — sharedOrganismOf reads the records of the owner and of the members of the places the
 *     owner runs (appliedSetsOfPlaces), not every record of the node; the start-up apply writes the
 *     pointer to its record (set-trust.ts rememberStartupRecord). A set's bundle default for a host field
 *     of a package by another author is offered, not taken (package-config.ts splitBundleHostDefaults):
 *     the plan names it as a problem until the set's own config gives it (security review portion 29,
 *     F-4dd7f187d2 and the open item on package-config.ts:175).
 *   2026-12-14 — A package skill that asks for its organism is shared with that organism's members once
 *     the organism exists (`skills_shared`, set-skills.ts), and the plan names it (`skills_for_members`).
 *   2026-12-07 — sharedOrganismOf is exported: the set plan (bundle-owner.ts) names the place an
 *     install will join.
 *   2026-12-05 — A workspace the apply makes gets the example rows its bundle carries, once, and the
 *     record keeps which rows they were and what the readme said (`example_rows`, `readmes`;
 *     set-examples.ts). The plan refuses example rows for a space that is not a row space.
 *   2026-12-05 — AppliedRecord.install_name: the name of an owner's second, separate install of a set.
 *   2026-12-04 — reach() takes `repository` on the remote: a set from the package repository the
 *     settings name pulls its packages from there (`repository: true`), not from a federation peer.
 *   2026-12-03 — One organism per key: a set whose organism key an earlier set already made joins that
 *     organism and adds only its own workspaces, when the installer is its creator or admin (decision 10
 *     of the app catalogue plan; wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B8).
 *   2026-11-20 — An app component's file name comes from htmlFilenameOf (services/app-record/app-ref.ts): an id
 *     that already ends in `.html` no longer becomes `x.html.html`.
 *   2026-11-15 — linkRepository refuses a repository public_key that is not an Ed25519 public key, or
 *     is a small-order one, with 400 INVALID_PEER_KEY before the card read; a repository already
 *     linked under the same key is not checked again (ed25519PublicKeyProblem; audit 2026-11 L056).
 *   2026-11-11 — deployAgents records `present` when the owner already has the bundled agent, made by
 *     an approval (the deploy then creates no task and no proposal).
 *   2026-10-31 — `owner.welcome: false` sends the owner no welcome mail, at any apply; the owner's sign-in
 *     link is still turned on (v28 #8).
 *   2026-10-31 — A real apply claims the set's record before the real prepare and ensureOwner, which
 *     link the repository, store the pulled copies and can create the owner account; a refusal after
 *     the claim ends it with releaseRun. A second apply at the same moment answered APPLY_IN_PROGRESS
 *     ("made nothing") after those writes (secaudit 2026-10-31 inv-22).
 *   2026-10-29 — A set whose repository is this node itself is refused (400 SELF_NODE_ID) before the
 *     card read: no peer under this node's own id (secaudit2026oct26 round 8c, federation-07).
 *   2026-10-18 — A real apply claims the set's record before it makes anything (install-set-run.ts
 *     claimRun) and its last write removes the claim (finishRun): a second apply of the same set at
 *     the same moment answers 409 APPLY_IN_PROGRESS. readRecord and writeRecord are gone; appliedValue
 *     reads a stored value (atomic-write round).
 *   2026-10-15 — deployAgents gives the owner as the proposer: a bundled agent with no runner becomes a proposal on the owner's open items (result proposed, proposal_id) instead of pending with nothing to approve (feature-list audit #90).
 *   v1.10.0 — 2026-10-10 — A real apply runs the plan first and links the repository and pulls only
 *     when the plan found nothing to refuse (I17); the plan checks a package's expects before it is
 *     pulled. The start-up apply marks its record `via: 'startup'`, and reach() passes `installSet` to
 *     the pull only when its caller says so: the owner's bundle install no longer passes the package
 *     federation switch (I18). Both secaudit 2026-10-10.
 *   v1.9.0 — 2026-10-05 — An apply into an account that existed before writes the operator trail in
 *     that account (recordOperatorAction, area install-set): its holder reads in their feed which set
 *     was installed and how many apps were given permissions (secaudit 2026-10, S4; Jouni ruled
 *     that the operator's change is logged and the holder is told).
 *   v1.8.1 — 2026-10-05 — The record keeps `landing_path`, the path the owner's welcome link opens
 *     (no token), so a test can check the landing without reading the mail (aimeat-commercial).
 *   v1.8.0 — 2026-10-04 — After the apps are linked to their workspaces, the owner's grant for each
 *     installed app is recorded (`app_grants`), and the owner's welcome link opens the set's
 *     `landing` app. The plan shows both. Jouni: the purchase is the approval.
 *   v1.7.0 — 2026-10-02 — After the workspaces are made, each installed app whose declaration names a
 *     workspace's contract is told where it is (linkAppsToWorkspaces, app-workspaces.ts). The record
 *     helpers, reach, createOrganisms and the link are exported for the owner's own set install
 *     (install-bundle-owner.ts). Package sale design, phase 4.
 *   v1.6.1 — 2026-10-01 — Reads `task_id` only from a deploy view that has one (a deploy can now answer
 *     a proposal, though not to an install set, which passes no principal).
 *   v1.6.0 — 2026-10-01 — The repository the set names is linked only after its own card answers with
 *     the same node id and key, and how the peer arrived is recorded (peer-origin.ts). A repository
 *     that does not answer is PEER_UNREACHABLE, which the start-up apply tries again. The
 *     peer-registration incident (finding F).
 *   v1.5.0 — 2026-09-30 — The install's warnings reach the operator: each package step keeps them,
 *     the apply answer lists them (`warnings`) and so does the plan. A skill the owner already had
 *     of their own was skipped in silence (aimeat-apps, 2026-09-29).
 *   v1.4.0 — 2026-09-29 — The owner's welcome no longer depends on nobody having signed in: the
 *     shop's crew image signs in as the owner at boot (ownerToWelcome()).
 *   v1.3.0 — 2026-09-29 — An owner account the shop created before the set is welcomed too, while
 *     nobody has signed in to it and its verified address is the set's (ownerToWelcome()).
 *   v1.2.0 — 2026-09-29 — The record keeps the accounts the set created (`accounts_created`) and the
 *     ones sent the welcome sign-in link (`welcomed`); a finished apply mails the rest.
 *   v1.1.0 — 2026-09-29 — The apply's pulls say they come from an install set, so the named repository
 *     is reached with package federation off (install-set-trust.ts); NS_INSTALL_SETS moved there.
 *   v1.0.0 — 2026-09-28 — Initial (install packages, phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import { featureOff } from '../feature-switch/switch.js';
import type { Storage, PackageRecord, PackageComponent, InstalledComponent, PackageInstanceRecord } from '../../storage/interface.js';
import type { Scheduler } from '../scheduler.js';
import type { PeerInfo } from '../federation.js';
import { parseInstallSet, parseGroupConfig, bundleOfComponents, type InstallSet, type InstallBundle, type BundlePackage } from '../install-set/set-spec.js';
import { bundleForOwner } from '../install-set/set-texts.js';
import { registerSkillComponent } from '../component/package-skill-component.js';
import { checkOwner, ensureOwner, joinMember, ownerToWelcome, welcomeCreated, type MemberOutcome, type CreatedOrganisms } from './internal/set-people.js';
import { installPackage, type PackageInstallCaller, type PackageInstallPreview } from '../packages/install/package-install.js';
import { pullPackage } from '../packages/peer/package-pull.js';
import { RECORD_SPEC, appliedRecordKey, ownerRecordPrefix } from '../install-set/set-record-key.js';
import { getPackageFor } from '../packages/compose/package-read.js';
import { planPackageConfig, missingConfigMessage, splitBundleHostDefaults, openHostOffers, hostOfferProblem } from '../packages/compose/package-config.js';
import { ownCopyGroupId, isCopyFrom } from '../packages/peer/package-own-copy.js';
import { expectsMissingMessage, missingExpects, type PackageExpects } from '../packages/compose/package-expects.js';
import { createOrganismRecord } from '../organism/lifecycle.js';
import { provisionWorkspace, checkWorkspaceManifest, type ProvisionWorkspaceInput } from '../workspace/provision.js';
import { deployAppAgent } from '../app/agent-deploy.js';
import { readProposal, settleProposal } from '../agent/proposals.js';
import { deriveTierFlags } from '../federation-record/tiers.js';
import { selfNodeIdMessage } from '../federation-record/peer-gate.js';
import { proveNodeCard } from '../packages/peer/package-peer-register.js';
import { recordPeerOrigin } from '../peer/origin.js';
import { ed25519PublicKeyProblem } from '../../auth/keypair.js';
import { NS_INSTALL_SETS, rememberStartupRecord } from '../install-set/set-trust.js';
import { claimRun, finishRun, releaseRun, type RunClaim } from './internal/set-run.js';
import { writeAppWorkspaceLinks, type AppWorkspaceLink } from '../app/workspaces.js';
import { grantInstalledApps, landingPath, type AppGrantStep } from '../install-set/set-grants.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { accountsNow } from '../account/late-write.js';
import { htmlFilenameOf } from '../app-record/app-ref.js';
import { exampleRowProblems, writeExampleRows, rowHash, type ExampleRows } from '../install-set/set-examples.js';
import { shareSetSkills, skillsForMembers, type SkillShareStep, type SkillForMembers } from './internal/set-skills.js';

// The namespace lives with the trust check (install-set-trust.ts), which package-pull.ts reads
// without importing this file back.
export { NS_INSTALL_SETS };

export interface ApplyDeps { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo>; scheduler?: Scheduler }

type ConfigBySet = InstallSet['config'];

export interface ApplyInput {
    installSet: unknown;
    /** Secret config values, `{ <group id>: { <component id>: { <field>: value } } }`. Never stored. */
    secrets?: unknown;
    dryRun?: boolean;
    /** Who applies it, for the record: the operator's name, or `startup` for the start-up file. */
    appliedBy: string;
    /**
     * The start-up file's apply (install-set-startup.ts passes it, nothing else does): the record gets
     * `via: 'startup'`, which install-set-trust.ts reads. `appliedBy` is not proof of that.
     */
    startup?: boolean;
}

export interface PackageStep {
    group_id: string; local_group_id: string; instance_id?: string; result: 'installed' | 'present' | 'would_install' | 'would_pull'; mode: string;
    /** What the install left out and why (a skill the owner already has of their own). Kept across runs. */
    warnings?: string[];
}
/**
 * One bundled agent's outcome. `proposed`: the owner has no runner, so the agent waits for the owner's
 * approval as a proposal on their open items (`proposal_id`); approving it creates the agent with its
 * definition. `pending` is what a run before 2026-10-15 recorded for the same case, with nothing anyone
 * could approve (feature-list audit #90).
 */
export interface AgentStep { group_id: string; app: string; agent: string; result: 'deployed' | 'present' | 'proposed' | 'pending' | 'error' | 'would_deploy'; task_id?: string; proposal_id?: string; detail?: string }

export interface AppliedRecord {
    spec: typeof RECORD_SPEC;
    owner: string;
    bundle: { group_id: string; local_group_id: string; node_id: string | null; version: string; name: string };
    /** The name of a second, separate install of the set by its owner (bundle-owner.ts); absent on the first. */
    install_name?: string;
    organisms: CreatedOrganisms;
    /** The example rows this install wrote, by `<organism key>/<workspace key>`, then by namespace (set-examples.ts). */
    example_rows?: Record<string, ExampleRows>;
    /** The hash of the readme each workspace this install made started with, by `<organism key>/<workspace key>`. */
    readmes?: Record<string, string>;
    packages: Record<string, PackageStep>;
    members: Record<string, MemberOutcome>;
    agents: Record<string, AgentStep>;
    /** The owner's grant this set recorded for each installed app, by `owner/filename` (install-set-grants.ts). */
    app_grants?: Record<string, AppGrantStep>;
    /** Each package skill shared with its organism's members, once, by `<group id>/<skill>` (set-skills.ts). */
    skills_shared?: Record<string, SkillShareStep>;
    secrets_given: string[];
    /** Emails of the accounts this set created, and of those already sent the welcome sign-in link. */
    accounts_created?: string[];
    welcomed?: string[];
    /** The node path the owner's welcome link opens (the set's `landing`), or null; never the token. */
    landing_path?: string | null;
    applied_by: string;
    /** 'startup' when the start-up file applied this set (ApplyInput.startup); kept on later runs. */
    via?: 'startup';
    created_at: string;
    applied_at: string;
    runs: number;
    /** The run that holds the record while it applies (install-set-run.ts); absent between runs. */
    running?: RunClaim;
}

export type ApplyResult =
    | { ok: true; dry_run: true; plan: Record<string, unknown> }
    | { ok: true; dry_run: false; record: AppliedRecord; owner_created: boolean; warnings: string[] }
    | { ok: false; status: number; code: string; message: string; problems?: string[] };

export { appliedRecordKey };

/** A first record for an owner and a bundle, before anything is made. */
export function newAppliedRecord(owner: string, bundle: AppliedRecord['bundle'], appliedBy: string): AppliedRecord {
    const now = new Date().toISOString();
    return { spec: RECORD_SPEC, owner, bundle, organisms: {}, packages: {}, members: {}, agents: {}, secrets_given: [], applied_by: appliedBy, created_at: now, applied_at: now, runs: 0 };
}

/** The applied record a stored value holds, or null. */
export const appliedValue = (v: unknown): AppliedRecord | null =>
    ((v as AppliedRecord | undefined)?.spec === RECORD_SPEC ? v as AppliedRecord : null);

/** The answer to an apply that met another run of the same set (install-set-run.ts claimRun). */
const APPLY_IN_PROGRESS: ApplyResult = {
    ok: false, status: 409, code: 'APPLY_IN_PROGRESS',
    message: 'This set is being applied by another request right now, and this request made nothing of it. Wait for that one to end, then read the applied sets or apply the set again.',
};

/**
 * Every install set applied on this node, newest first. A whole read of the namespace: the start-up
 * place's first read on a node from before its pointer (place-name.ts) is its one caller. A reader of
 * one person's sets reads ownerAppliedRecords or appliedSetsOfPlaces (F-4dd7f187d2).
 */
export async function listAppliedSets(storage: Storage): Promise<AppliedRecord[]> {
    const rows = await storage.listMemory(NS_INSTALL_SETS, { prefix: 'install-sets.' });
    return rows
        .map(r => r.value as AppliedRecord)
        .filter(v => v?.spec === RECORD_SPEC)
        .sort((a, b) => b.applied_at.localeCompare(a.applied_at));
}

/** One owner's own set install records, newest first, each with its key (the prefix of appliedRecordKey). */
export async function ownerAppliedRecords(storage: Storage, owner: string): Promise<Array<{ key: string; record: AppliedRecord }>> {
    const prefix = ownerRecordPrefix(owner);
    const rows = await storage.listMemory(NS_INSTALL_SETS, { prefix });
    const out: Array<{ key: string; record: AppliedRecord }> = [];
    for (const r of rows) {
        const record = appliedValue(r.value);
        // The prefix ends at the owner's dot, and the record names its owner: both must agree.
        if (record && record.owner === owner && r.key.startsWith(prefix)) out.push({ key: r.key, record });
    }
    return out.sort((a, b) => b.record.applied_at.localeCompare(a.record.applied_at));
}

/**
 * The set records that can name one of these places: those of `owner` and of every active member of
 * each place, newest first. A set adds its workspaces to a place only for its creator or an admin
 * (sharedOrganismOf), so a record that names a place is a member's. Read by key prefix, one person at a
 * time: every record of the node was read here until 2026-12-21 (F-4dd7f187d2).
 */
export async function appliedSetsOfPlaces(storage: Storage, owner: string, placeIds: Iterable<string>): Promise<AppliedRecord[]> {
    const people = new Set([owner]);
    for (const id of new Set(placeIds)) {
        for (const m of await storage.listMembers(id, { status: 'active' })) {
            const name = localAccountOf(m.ghii);
            if (name) people.add(name);
        }
    }
    const out: AppliedRecord[] = [];
    for (const name of people) out.push(...(await ownerAppliedRecords(storage, name)).map(r => r.record));
    return out.sort((a, b) => b.applied_at.localeCompare(a.applied_at));
}

/** The places `owner` runs (an active creator or admin), by id. */
async function placesRunBy(storage: Storage, owner: string): Promise<string[]> {
    return (await storage.listMembershipsByGhii(owner))
        .filter(m => m.status === 'active' && (m.role === 'creator' || m.role === 'admin'))
        .map(m => m.organismId);
}

/** The bundle's defaults, then the set's values, then the secrets: the later one wins per field. */
function mergedConfig(defaults: BundlePackage['config'], groupId: string, set: InstallSet, secrets: ConfigBySet): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const layer of [defaults, set.config[groupId] ?? {}, secrets[groupId] ?? {}]) {
        for (const [component, values] of Object.entries(layer)) out[component] = { ...(out[component] ?? {}), ...values };
    }
    return out;
}

/**
 * The bundle's defaults for one of its packages as the install takes them, and what it only offers: a
 * host field of a package another author wrote (package-config.ts splitBundleHostDefaults). Each offer
 * the set's own config or secrets do not give is a problem of the plan, which names the value.
 */
function bundleDefaultsOf(
    deps: ApplyDeps, owner: string, bundleGroupId: string, pkg: BundlePackage, components: PackageComponent[], set: InstallSet, secrets: ConfigBySet,
): { defaults: BundlePackage['config']; problems: string[] } {
    const split = splitBundleHostDefaults(components, pkg.config, { packageGroupId: pkg.groupId, bundleGroupId, config: deps.config, owner });
    const given = mergedConfig({}, pkg.groupId, set, secrets);
    return { defaults: split.defaults, problems: openHostOffers(split.offered, given).map(o => hostOfferProblem(pkg.groupId, o)) };
}

function ownerCaller(owner: string, config: AimeatConfig): PackageInstallCaller {
    return { owner, sub: owner, ownerGhii: `${owner}@${config.nodeId}`, roles: ['owner'], scopes: [] };
}

/**
 * The group on this node a set's package is installed from: the group the set names, or for a set from
 * another node the owner's copy of it (package-own-copy.ts). Which installed package in that group is
 * the set's own is isSetPackageInstance's to say: the group alone holds any package of the same name.
 */
export const setGroupOnNode = (groupId: string, owner: string, remote: boolean): string =>
    remote ? ownCopyGroupId(groupId, owner) : groupId;

/**
 * Is this installed package the package `groupId` a set names: installed from that group itself, or
 * from a copy of it (from `node`, the set's source, when the set came from another node)? The owner's
 * own package of the same name has no upstream, and a copy of another author's package names another
 * group, so neither is the set's (coherence review portion 29, C2; the rule of isCopyOf in
 * package-dependencies.ts, with the node of package-own-copy.ts).
 */
export async function isSetPackageInstance(storage: Storage, inst: PackageInstanceRecord, groupId: string, node: string | null): Promise<boolean> {
    if (inst.packageGroupId === groupId) return true;
    const pkg = await storage.getPackage(inst.packageRecordId);
    return !!pkg && (pkg.packageGroupId === groupId || isCopyFrom(pkg, groupId, node));
}

/** The owner's installs of the package a set names (isSetPackageInstance), newest first, from the first 100. */
export async function setPackageInstances(storage: Storage, owner: string, groupId: string, node: string | null): Promise<PackageInstanceRecord[]> {
    const { instances } = await storage.listInstances({ owner, packageGroupId: setGroupOnNode(groupId, owner, !!node), status: 'installed', limit: 100, offset: 0 });
    const out: PackageInstanceRecord[] = [];
    for (const inst of instances) if (await isSetPackageInstance(storage, inst, groupId, node)) out.push(inst);
    return out;
}

/** The owner's first install of the package a set names, or null. */
export async function installedInstanceOf(storage: Storage, owner: string, groupId: string, node: string | null) {
    return (await setPackageInstances(storage, owner, groupId, node))[0] ?? null;
}

/**
 * The parts of one package: the owner's local copy, or, from a repository, a copy pulled into the
 * owner's packages. In a plan the pull is a preview and stores nothing; a copy already on this node
 * and current is read from here in both cases.
 *
 * `installSet` lets the pull reach the repository with package federation off (package-pull.ts). Only
 * the operator's and the start-up apply pass it; an owner's own bundle install (install-bundle-owner.ts)
 * does not, so its pulls meet the federation switch like any other pull (secaudit 2026-10-10, I18).
 *
 * `readAs` is a second account whose reading rights count, for a package on this node: the operator who
 * applies a set may read its bundle, so the bundle need not be public to every account here.
 */
export async function reach(
    deps: ApplyDeps, owner: string, remote: { nodeId: string; repository?: boolean } | null, groupId: string,
    opts: { preview: boolean; installSet: boolean; version?: string; readAs?: string | null },
): Promise<{ ok: true; local: PackageRecord | null; components: PackageComponent[]; version: string; expects?: PackageExpects } | { ok: false; message: string }> {
    const { preview, installSet, version } = opts;
    const localGroup = setGroupOnNode(groupId, owner, !!remote);
    if (remote) {
        // A set that came from the package repository the node's settings name takes its packages from
        // there the same way (`repository: true`): the address and key are the settings', and the
        // federation switch does not stop it, as it does not stop the set's own pull from there.
        const from = remote.repository ? { repository: true } : { nodeId: remote.nodeId };
        // An install set pulls its packages before ensureOwner makes the account they are for, so there
        // a name nobody has yet is no refusal; an owner's own install has its account.
        const accounts = await accountsNow(deps.storage, installSet ? null : owner, [owner]);
        const out = await pullPackage({ storage: deps.storage, config: deps.config, peers: deps.peers }, { owner, isOperator: false, accounts },
            { groupId, ...from, ...(version ? { version } : {}), preview, installSet });
        if (!out.ok) return { ok: false, message: `${groupId}: ${out.code}: ${out.message}` };
        if (out.applied === false && out.reason === 'preview') {
            return { ok: true, local: null, components: out.parsed.components as PackageComponent[], version: out.upstream.version, ...(out.parsed.expects ? { expects: out.parsed.expects } : {}) };
        }
    }
    const local = await getPackageFor(deps.storage, localGroup, owner)
        ?? (opts.readAs && !remote ? await getPackageFor(deps.storage, localGroup, opts.readAs) : null);
    if (!local) return { ok: false, message: `${groupId}: NOT_FOUND: no published version you may install.` };
    return { ok: true, local, components: local.components, version: local.version };
}

/** What a package's own dry run says would stop the real install: an empty required field, a missing dependency. */
function installProblems(groupId: string, preview: PackageInstallPreview): string[] {
    const out: string[] = [];
    for (const e of preview.config) {
        const missing = (e.missing as Array<{ field: string; description?: string }> | undefined) ?? [];
        if (missing.length) out.push(`${groupId}: CONFIG_REQUIRED: ${e.component_id} needs ${missing.map(m => m.field + (m.description ? ` (${m.description})` : '')).join(', ')}`);
    }
    if (preview.expects_missing) out.push(`${groupId}: EXPECTS_MISSING: ${expectsMissingMessage(preview.expects_missing)}`);
    return out;
}

/**
 * The repository the set names, as a peer of this node. A new customer node has no link to it yet,
 * and the set's author gives its address and key, so the apply adds it: active, sharing the catalogue,
 * at the member tier, pinned to that key. A plan adds it to a copy of the peers only. A peer that
 * exists under another key, or that the operator switched off, is refused and left as it is.
 *
 * Written here rather than through POST /v1/federation/peers because that route leaves a new peer
 * pending for a person to activate, and the set is that person's decision made in advance. The
 * repository's own card must answer with the id and key the set names before anything is linked.
 */
async function linkRepository(
    deps: ApplyDeps, set: InstallSet, write: boolean,
): Promise<{ ok: true; peers: Map<string, PeerInfo> } | { ok: false; status: number; code: string; message: string }> {
    const repo = set.repository;
    if (!repo) return { ok: true, peers: deps.peers };
    // A peer under this node's own id would speak for every person here; this node's own card answers
    // with that id and key, so the card check below would not stop it.
    if (repo.nodeId === deps.config.nodeId) {
        return { ok: false, status: 400, code: 'SELF_NODE_ID', message: `${selfNodeIdMessage(deps.config.nodeId)} An install set names the repository it installs from.` };
    }
    const known = deps.peers.get(repo.nodeId);
    if (known) {
        if (known.publicKey !== repo.publicKey) return { ok: false, status: 409, code: 'PEER_KEY_MISMATCH', message: `${repo.nodeId} is a peer of this node under another key than the set names. Check which key is right before applying.` };
        if (known.status !== 'active' || known.shareCatalogue === false) return { ok: false, status: 409, code: 'PEER_NOT_ACTIVE', message: `${repo.nodeId} is a peer of this node, but not active with the catalogue shared. Activate it on the Federation page, then apply the set.` };
        return { ok: true, peers: deps.peers };
    }
    // The key a new peer is pinned to, checked as POST /v1/federation/peers checks it (audit 2026-11
    // L056). The card read below compares the card's key to this one byte for byte and does not
    // judge it, and the card is not signed, so whoever runs the url decides what it says. A peer
    // already linked under the same key returned above and is not checked again.
    const keyProblem = ed25519PublicKeyProblem(repo.publicKey);
    if (keyProblem) return { ok: false, status: 400, code: 'INVALID_PEER_KEY', message: `${keyProblem} The install set names it as the key of the repository ${repo.nodeId}; nothing was linked.` };
    const proof = await proveNodeCard(repo.nodeId, repo.url, repo.publicKey, deps.config.federationTimeoutMs ?? 10000);
    if (proof.kind === 'refused') return proof.refusal;
    if (proof.kind === 'unreachable') {
        return { ok: false, status: 503, code: 'PEER_UNREACHABLE', message: `The repository ${repo.nodeId} did not answer at ${repo.url} (${proof.detail}), so its key could not be checked. Nothing was linked.` };
    }
    const raced = deps.peers.get(repo.nodeId);
    if (raced && raced.publicKey !== repo.publicKey) return { ok: false, status: 409, code: 'PEER_KEY_MISMATCH', message: `${repo.nodeId} is a peer of this node under another key than the set names. Check which key is right before applying.` };
    if (raced) return { ok: true, peers: deps.peers };
    const now = new Date().toISOString();
    const peer: PeerInfo = {
        nodeId: repo.nodeId, url: repo.url, publicKey: repo.publicKey, status: 'active', addedAt: now, lastSeen: now,
        ...deriveTierFlags('member'), tier: 'member', shareCatalogue: true,
    };
    if (!write) return { ok: true, peers: new Map(deps.peers).set(repo.nodeId, peer) };
    deps.peers.set(repo.nodeId, peer);
    await deps.storage.saveFederationPeer(peer);
    await recordPeerOrigin(deps.storage, {
        nodeId: repo.nodeId, source: 'install-set-repository', by: 'install-set', url: repo.url, publicKey: repo.publicKey,
        proof: 'node-card', requestedAt: now, provenAt: now,
    });
    return { ok: true, peers: deps.peers };
}

/**
 * Read the set, reach the bundle and check everything that can refuse, before an account, an install
 * or an organism exists. A real apply writes only the repository link and the pulled package copies
 * here; a plan writes nothing. applyInstallSet runs it as a plan first, so a real run starts only on a
 * set the plan found no refusal and no problem in.
 */
async function prepare(deps: ApplyDeps, input: ApplyInput): Promise<
    | { ok: false; status: number; code: string; message: string; problems?: string[] }
    | { ok: true; set: InstallSet; bundle: InstallBundle; bundleVersion: string; bundleLocalGroup: string; remote: boolean; secrets: ConfigBySet; ownerExists: boolean; problems: string[]; warnings: string[]; toMembers: SkillForMembers[] }
> {
    const { storage, config } = deps;
    const shape = parseInstallSet(input.installSet);
    if (!shape.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: shape.message };
    const parsedSecrets = parseGroupConfig(input.secrets ?? undefined, 'secrets');
    if (!parsedSecrets.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: parsedSecrets.message };
    const secrets = parsedSecrets.value;
    const owner = await checkOwner(storage, config, shape.value.owner);
    if (!owner.ok) return owner;
    const ownerName = shape.value.owner.name;
    const remote = shape.value.bundle.nodeId ? { nodeId: shape.value.bundle.nodeId } : null;
    const preview = input.dryRun === true;
    const linked = await linkRepository(deps, shape.value, !preview);
    if (!linked.ok) return linked;
    const ctx: ApplyDeps = { ...deps, peers: linked.peers };

    // The bundle only says what is installed, so the applier's right to read it is enough. The packages in it
    // are the owner's own installs, and their updates are read as the owner, so each is one the owner may install.
    const readAs = input.startup ? null : localAccountOf(input.appliedBy);
    const reached = await reach(ctx, ownerName, remote, shape.value.bundle.groupId, { preview, installSet: true, version: shape.value.bundle.version, readAs });
    if (!reached.ok) return { ok: false, status: remote ? 502 : 404, code: 'BUNDLE_UNAVAILABLE', message: `The bundle could not be read. ${reached.message}` };
    const parsedBundle = bundleOfComponents(reached.components);
    if (!parsedBundle) return { ok: false, status: 400, code: 'NOT_A_BUNDLE', message: `${shape.value.bundle.groupId} is a package, and it has no install bundle (a memory component with spec "aimeat.install-bundle/1").` };
    if (!parsedBundle.ok) return { ok: false, status: 400, code: 'INVALID_BUNDLE', message: parsedBundle.message };
    const bundle = await bundleForOwner(storage, `${ownerName}@${config.nodeId}`, parsedBundle.value);
    const full = parseInstallSet(input.installSet, bundle);
    if (!full.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: full.message };
    for (const g of Object.keys(secrets)) {
        if (!bundle.packages.some(p => p.groupId === g)) return { ok: false, status: 400, code: 'INVALID_INPUT', message: `secrets names package "${g}", which the bundle does not list.` };
    }

    const problems: string[] = [];
    const warnings: string[] = [];
    const toMembers: SkillForMembers[] = [];
    for (const org of bundle.organisms) {
        for (const ws of org.workspaces) {
            const why = await checkWorkspaceManifest(storage, 'install-set-check', ws.name, ws.manifest);
            if (why) problems.push(`Workspace "${org.key}/${ws.key}": ${why}`);
            problems.push(...exampleRowProblems(org.key, ws));
        }
    }
    for (const pkg of bundle.packages) {
        const localGroup = setGroupOnNode(pkg.groupId, ownerName, !!remote);
        if (await installedInstanceOf(storage, ownerName, pkg.groupId, remote?.nodeId ?? null)) continue;
        const got = await reach(ctx, ownerName, remote, pkg.groupId, { preview, installSet: true });
        if (!got.ok) { problems.push(got.message); continue; }
        toMembers.push(...skillsForMembers(pkg.groupId, got.components, bundle, full.value.organismNames));
        // A host field the bundle sets for another author's package is offered, not taken (package-config.ts).
        const offer = bundleDefaultsOf(deps, ownerName, shape.value.bundle.groupId, pkg, got.components, full.value, secrets);
        problems.push(...offer.problems);
        const merged = mergedConfig(offer.defaults, pkg.groupId, full.value, secrets);
        if (got.local) {
            const dry = await installPackage({ storage, config, scheduler: deps.scheduler }, ownerCaller(ownerName, config), {
                groupId: localGroup, mode: pkg.mode, config: merged, dryRun: true,
            });
            if (!dry.ok) problems.push(`${pkg.groupId}: ${dry.code}: ${dry.message}`);
            else if (dry.kind === 'dry-run') {
                problems.push(...installProblems(pkg.groupId, dry.preview));
                warnings.push(...(dry.preview.warnings ?? []).map(w => `${pkg.groupId}: ${w}`));
            }
            continue;
        }
        // A preview: nothing is stored, so the config is checked against the verified parts.
        const planned: InstalledComponent[] = got.components.map(c => ({ componentId: c.id, type: c.type, registeredAs: c.id, originalHash: '', customized: false }));
        const plan = planPackageConfig(got.components, planned, merged, { config, owner: ownerName });
        if (!plan.ok) problems.push(`${pkg.groupId}: ${plan.code}: ${plan.message}`);
        else if (plan.missingCount > 0) problems.push(`${pkg.groupId}: CONFIG_REQUIRED: ${missingConfigMessage(plan)}`);
        // The install's own expects check, so a real apply's plan finds it before anything is pulled.
        const missing = got.expects ? await missingExpects(storage, got.expects, ownerName) : null;
        if (missing) problems.push(`${pkg.groupId}: EXPECTS_MISSING: ${expectsMissingMessage(missing)}`);
        // The skills the install would leave out, by the check the install itself makes.
        warnings.push(...(await skillsLeftOut(deps, ownerName, localGroup, got.components)).map(w => `${pkg.groupId}: ${w}`));
    }
    return { ok: true, set: full.value, bundle, bundleVersion: reached.version, bundleLocalGroup: setGroupOnNode(shape.value.bundle.groupId, ownerName, !!remote), remote: !!remote, secrets, ownerExists: owner.exists, problems, warnings, toMembers };
}

/** Apply (or with dryRun, plan) an install set. The caller has already been checked as the operator. */
export async function applyInstallSet(deps: ApplyDeps, input: ApplyInput): Promise<ApplyResult> {
    const { storage, config } = deps;
    const off = featureOff(config, 'packages');
    if (off) return { ok: false, status: off.status, code: off.code, message: off.message };
    // The plan first, for a real apply too: a real prepare links the repository as an active peer and
    // stores the pulled copies, and it used to do that before the refusals it then returned
    // (NOT_A_BUNDLE, CANNOT_APPLY and the rest said "nothing was created"; secaudit 2026-10-10, I17).
    const checked = await prepare(deps, { ...input, dryRun: true });
    if (!checked.ok) return checked;
    const cannotApply = (problems: string[]): ApplyResult =>
        ({ ok: false, status: 409, code: 'CANNOT_APPLY', message: 'The set was not applied, and nothing was created. Each problem names its package.', problems });

    if (input.dryRun) {
        const { set, bundle, bundleVersion } = checked;
        const plan: Record<string, unknown> = {
            owner: { name: set.owner.name, email: set.owner.email, exists: checked.ownerExists },
            bundle: { group_id: set.bundle.groupId, node_id: set.bundle.nodeId ?? null, name: bundle.name, version: bundleVersion },
            packages: bundle.packages.map(p => ({ group_id: p.groupId, mode: p.mode })),
            organisms: bundle.organisms.map(o => ({ key: o.key, name: set.organismNames[o.key] ?? o.name, workspaces: o.workspaces.map(w => w.key) })),
            members: set.members.map(m => ({ email: m.email, join: m.join, organisms: m.memberships.map(x => x.organism) })),
            agents: bundle.agents.map(a => ({ group_id: a.groupId, app: a.app, agent: a.agent })),
            // The package skills the members' AI will read, by place (set-skills.ts).
            skills_for_members: checked.toMembers,
            auto_update: set.autoUpdate,
            grant_apps: set.grantApps,
            landing: set.landing ? { group_id: set.landing.groupId, app: set.landing.app } : null,
            problems: checked.problems,
            // What the install would leave out: not a problem, the set applies, but the operator hears it.
            warnings: checked.warnings,
        };
        return { ok: true, dry_run: true, plan };
    }
    if (checked.problems.length > 0) return cannotApply(checked.problems);

    // One run at a time across node processes (install-set-run.ts): the record is claimed before
    // anything is made, and a second apply at the same moment is refused here. The real prepare
    // links the repository and stores the pulled copies, and ensureOwner can create the account, so
    // the claim comes before both; the plan above gave the key (secaudit 2026-10-31 inv-22).
    const ownerName = checked.set.owner.name;
    const localBundle = checked.bundleLocalGroup;
    const key = appliedRecordKey(ownerName, localBundle);
    const claimed = await claimRun(storage, key, appliedValue, () => newAppliedRecord(ownerName,
        { group_id: checked.set.bundle.groupId, local_group_id: localBundle, node_id: checked.set.bundle.nodeId ?? null, version: checked.bundleVersion, name: checked.bundle.name },
        input.appliedBy));
    if (!claimed) return APPLY_IN_PROGRESS;
    // A refusal from here to the first install ends the claim, and a record the claim made goes too.
    const release = () => releaseRun(storage, key, appliedValue, claimed);
    let prep: Awaited<ReturnType<typeof prepare>>;
    let owner: Awaited<ReturnType<typeof ensureOwner>>;
    try {
        prep = await prepare(deps, input);
        if (!prep.ok) { await release(); return prep; }
        if (prep.problems.length > 0) { await release(); return cannotApply(prep.problems); }
        owner = await ensureOwner(storage, config, prep.set.owner);
        if (!owner.ok) { await release(); return owner; }
    } catch (err) {
        await release();
        throw err;
    }
    const { set, bundle, bundleVersion, remote, secrets } = prep;
    const now = new Date().toISOString();
    const record: AppliedRecord = claimed.record;
    const finish = () => finishRun(storage, key, appliedValue, record, claimed.claim);
    record.bundle.version = bundleVersion;
    record.applied_by = input.appliedBy;
    if (input.startup === true) record.via = 'startup';
    // The place name of a sold node is read from this record by its key (place-name.ts); the
    // first start-up record stays the one named.
    if (input.startup === true) await rememberStartupRecord(storage, key);
    record.applied_at = now;
    record.runs += 1;
    record.secrets_given = [...new Set([...record.secrets_given, ...Object.entries(secrets).flatMap(([g, comps]) =>
        Object.entries(comps).flatMap(([c, fields]) => Object.keys(fields).map(f => `${g}/${c}/${f}`)))])];
    const created = new Set(record.accounts_created ?? []);
    if (owner.created) created.add(set.owner.email.toLowerCase());
    // An owner the shop created before the set is welcomed as well, once, at its verified address.
    const ownerWelcome = !owner.created && await ownerToWelcome(storage, config, set.owner);

    // An existing account is the operator's to install into, and its holder reads afterwards what was
    // done: the operator trail in their feed, on both exits below (Jouni, 2026-10-05; secaudit 2026-10,
    // S4). An account this apply created is the person's welcome, not news of a change.
    const trail = async (): Promise<void> => {
        if (owner.created) return;
        const granted = Object.values(record.app_grants ?? {}).filter(g => g.result === 'granted').length;
        await recordOperatorAction(storage, config, {
            operatorGhii: ownerGhiiOf(input.appliedBy), actorGaii: input.appliedBy, ownerOf: `${ownerName}@${config.nodeId}`,
            area: 'install-set', action: 'apply', subject: bundle.name,
            data: { set: bundle.name, packages: String(Object.keys(record.packages).length), apps: String(granted) },
        });
    };

    // A step that fails part-way stops the apply, and what was made before it is still recorded, so
    // applying the set again continues from there instead of making it twice.
    try {
        await installPackages(deps, set, bundle, remote, secrets, record);
        await createOrganisms(deps, ownerName, set.organismNames, bundle, record);
        await shareSetSkills(deps, ownerName, bundle, record);
        await linkAppsToWorkspaces(deps, ownerName, bundle, record);
        if (set.grantApps) await grantInstalledApps(storage, config, record);
        for (const user of set.members) {
            const outcome = await joinMember(storage, config, ownerName, user, record.organisms);
            record.members[user.email.toLowerCase()] = outcome;
            if (outcome.created) created.add(user.email.toLowerCase());
        }
        await deployAgents(deps, bundle, record);
    } catch (err) {
        record.accounts_created = [...created];
        await finish();
        await trail();
        return { ok: false, status: 500, code: 'APPLY_FAILED', message: `The set was applied in part: ${String(err instanceof Error ? err.message : err)}. What was made is recorded, and applying the set again continues from there.` };
    }
    // The welcome goes out once everything the person was given exists. `owner.welcome: false` leaves
    // the owner out at every apply: the store mails its own ready message with the sign-in link, and
    // the two near-identical mails confused the buyer (v28 #8). ownerToWelcome() above still turns
    // the owner's sign-in link on, which that message needs.
    record.accounts_created = [...created];
    const ownerEmail = set.owner.email.toLowerCase();
    const withOwner = ownerWelcome ? [...created, ownerEmail] : [...created];
    const toWelcome = set.owner.welcome === false ? withOwner.filter(e => e !== ownerEmail) : withOwner;
    try {
        // The owner's link opens the set's landing app, signed in, when the set names one.
        const landing = await landingPath(storage, ownerName, set.landing, record.packages);
        const landingByEmail: Record<string, string> = landing ? { [set.owner.email.toLowerCase()]: landing } : {};
        // Where the owner's link opens, without the token, so the landing can be checked with no mailbox.
        record.landing_path = landing;
        record.welcomed = [...(record.welcomed ?? []), ...await welcomeCreated(storage, config, toWelcome, record.welcomed ?? [], landingByEmail)];
    } catch (err) {
        // What was made is recorded and the claim ends, so the next apply is not refused.
        await finish();
        throw err;
    }
    await finish();
    await trail();
    return { ok: true, dry_run: false, record, owner_created: owner.created, warnings: setWarnings(record) };
}

/**
 * For a package still on the repository: the skill components the owner already has a skill of that
 * name for, in the words the install would use (registerSkillComponent, as a dry run).
 */
async function skillsLeftOut(deps: ApplyDeps, owner: string, localGroup: string, components: PackageComponent[]): Promise<string[]> {
    const appNames = new Map(components.filter(c => c.type === 'app').map(c => [c.id, htmlFilenameOf(c.id)] as [string, string]));
    const out: string[] = [];
    for (const c of components.filter(k => k.type === 'skill')) {
        const dry = await registerSkillComponent(deps.storage, {
            config: deps.config, owner, ownerGaii: `${owner}@${deps.config.nodeId}`, publisher: `${owner}@${deps.config.nodeId}`,
            content: c.content, meta: c.meta, packageContext: { groupId: localGroup, instanceId: 'plan', appNames }, dryRun: true,
        });
        if (dry.ok && dry.skipped) out.push(dry.skipped);
    }
    return out;
}

/** Every package step's warnings, each prefixed with its package, for the apply answer. */
function setWarnings(record: AppliedRecord): string[] {
    return Object.values(record.packages).flatMap(p => (p.warnings ?? []).map(w => `${p.group_id}: ${w}`))
        .concat(unsharedSkills(record));
}

/** The skills that asked for their organism and did not get it, as warnings (set-skills.ts). */
export function unsharedSkills(record: AppliedRecord): string[] {
    return Object.values(record.skills_shared ?? {}).filter(s => s.result === 'error' || (s.result === 'kept' && !s.organism_id))
        .map(s => `${s.group_id}: The skill "${s.skill}" was not shared with the place's members. ${s.detail ?? ''}`.trim());
}

async function installPackages(deps: ApplyDeps, set: InstallSet, bundle: InstallBundle, remote: boolean, secrets: ConfigBySet, record: AppliedRecord): Promise<void> {
    const { storage, config } = deps;
    const owner = set.owner.name;
    const node = remote ? set.bundle.nodeId ?? null : null;
    for (const pkg of bundle.packages) {
        const local = setGroupOnNode(pkg.groupId, owner, remote);
        const present = await installedInstanceOf(storage, owner, pkg.groupId, node);
        if (present) {
            const before = record.packages[pkg.groupId]?.warnings;
            record.packages[pkg.groupId] = { group_id: pkg.groupId, local_group_id: local, instance_id: present.id, result: 'present', mode: present.mode ?? 'editable', ...(before?.length ? { warnings: before } : {}) };
            continue;
        }
        // The plan refused an offered host the set did not give, so only the bundle's own defaults remain.
        const components = (await getPackageFor(storage, local, owner))?.components ?? [];
        const { defaults } = bundleDefaultsOf(deps, owner, set.bundle.groupId, pkg, components, set, secrets);
        const out = await installPackage({ storage, config, scheduler: deps.scheduler }, ownerCaller(owner, config), {
            groupId: local, mode: pkg.mode, config: mergedConfig(defaults, pkg.groupId, set, secrets), label: bundle.name,
        });
        if (!out.ok) throw new Error(`${pkg.groupId}: ${out.code}: ${out.message}`);
        if (out.kind !== 'installed') continue;
        if ((out.instance.autoUpdate ?? false) !== set.autoUpdate) await storage.updateInstance(out.instance.id, { autoUpdate: set.autoUpdate });
        // The install's warnings (a skill left out because the owner has one of that name) were
        // dropped here until 2026-09-30, so the operator never learned a skill was skipped.
        record.packages[pkg.groupId] = { group_id: pkg.groupId, local_group_id: local, instance_id: out.instance.id, result: 'installed', mode: pkg.mode, ...(out.warnings.length ? { warnings: out.warnings } : {}) };
    }
}

/** Each organism of the bundle and its workspaces, under the owner's own names; one made before is reused. */
/**
 * The organism an earlier set made under `key` that `owner` runs (creator or admin), with the
 * workspaces it made there, or null. Another person's organism is never joined: a person's own
 * install does not add workspaces to a place somebody else runs.
 */
export async function sharedOrganismOf(storage: Storage, owner: string, key: string, record: AppliedRecord): Promise<AppliedRecord['organisms'][string] | null> {
    // Only a place the owner runs can be joined, so only the records of its members can name it: the
    // owner's own and those of the members of each place the owner runs, never every record of the node.
    for (const other of await appliedSetsOfPlaces(storage, owner, await placesRunBy(storage, owner))) {
        if (other === record || (other.owner === record.owner && other.bundle.local_group_id === record.bundle.local_group_id)) continue;
        const made = other.organisms?.[key];
        if (!made || !(await storage.getOrganism(made.id))) continue;
        const membership = await storage.getMembership(made.id, owner);
        if (membership?.status !== 'active' || (membership.role !== 'creator' && membership.role !== 'admin')) continue;
        return { id: made.id, workspaces: { ...made.workspaces } };
    }
    return null;
}

export async function createOrganisms(deps: ApplyDeps, owner: string, organismNames: Record<string, string>, bundle: InstallBundle, record: AppliedRecord): Promise<void> {
    const { storage, config } = deps;
    const ownerGhii = `${owner}@${config.nodeId}`;
    for (const org of bundle.organisms) {
        let made = record.organisms[org.key];
        // One organism per key: a set that names a key an earlier set already made joins that organism
        // and adds only its own workspaces, when the installer runs it (decision 10 of the app catalogue
        // plan, 2026-12-03). A workspace an earlier set made under the same key is used, not made again.
        if (!made || !(await storage.getOrganism(made.id))) {
            const joined = await sharedOrganismOf(storage, owner, org.key, record);
            if (joined) { made = joined; record.organisms[org.key] = joined; }
        }
        if (!made || !(await storage.getOrganism(made.id))) {
            const named = organismNames[org.key];
            const out = await createOrganismRecord({ storage, config }, owner, {
                name: typeof named === 'string' && named.trim() ? named.trim() : org.name, description: org.description,
                joinPolicy: 'invite_only', visibility: 'private',
            });
            if (!out.ok) throw new Error(`Organism "${org.key}": ${out.code}: ${out.message}`);
            made = { id: out.organism.id, workspaces: {} };
            record.organisms[org.key] = made;
        }
        for (const ws of org.workspaces) {
            if (made.workspaces[ws.key]) continue;
            const out = await provisionWorkspace(storage, config, {
                orgId: made.id, ownerName: owner, ownerGhii, name: ws.name,
                manifest: structuredClone(ws.manifest) as ProvisionWorkspaceInput['manifest'],
                ...(ws.schemas ? { schemas: ws.schemas } : {}), ...(ws.readme ? { readme: ws.readme } : {}),
            });
            made.workspaces[ws.key] = out.ws;
            // The workspace is new: its example rows are written now and never again, and the record
            // keeps which rows they were and what the readme said (set-examples.ts).
            const at = `${org.key}/${ws.key}`;
            if (ws.readme) record.readmes = { ...(record.readmes ?? {}), [at]: rowHash(ws.readme) };
            if (ws.rows) record.example_rows = { ...(record.example_rows ?? {}), [at]: await writeExampleRows(deps, owner, made.id, out.ws, ws) };
        }
    }
}

/**
 * Tell every installed app of the set where the workspace its declared contract names was made
 * (app-workspaces.ts): the app reads the ids by contract through AIMEAT.data.appWorkspace().
 */
export async function linkAppsToWorkspaces(deps: ApplyDeps, owner: string, bundle: InstallBundle, record: AppliedRecord): Promise<void> {
    const { storage, config } = deps;
    const made = new Map<string, AppWorkspaceLink>();
    for (const org of bundle.organisms) {
        const ids = record.organisms[org.key];
        for (const ws of org.workspaces) {
            const wsId = ids?.workspaces[ws.key];
            if (ws.contract && ids && wsId) made.set(ws.contract, { organism_id: ids.id, workspace_id: wsId, name: ws.name });
        }
    }
    if (made.size === 0) return;
    const ownerGhii = `${owner}@${config.nodeId}`;
    for (const step of Object.values(record.packages)) {
        const instance = step.instance_id ? await storage.getInstance(step.instance_id) : null;
        for (const comp of instance?.installedComponents.filter(c => c.type === 'app') ?? []) {
            const app = await storage.getApp(ownerGhii, comp.registeredAs);
            const links: Record<string, AppWorkspaceLink> = {};
            for (const w of app?.manifest.workspaces ?? []) {
                const link = made.get(w.contract);
                if (link) links[w.contract] = link;
            }
            if (Object.keys(links).length) await writeAppWorkspaceLinks(storage, ownerGhii, comp.registeredAs, links);
        }
    }
}

/** The bundle's crew agents, each step written on the record. Exported for the test of a repeated apply. */
export async function deployAgents(deps: ApplyDeps, bundle: InstallBundle, record: AppliedRecord): Promise<void> {
    const { storage, config } = deps;
    for (const a of bundle.agents) {
        const id = `${a.groupId}/${a.app}/${a.agent}`;
        if (record.agents[id]?.result === 'deployed') { record.agents[id] = { ...record.agents[id], result: 'present' }; continue; }
        if (record.agents[id]?.result === 'present') continue;
        const prior = record.agents[id];
        const instanceId = record.packages[a.groupId]?.instance_id;
        const instance = instanceId ? await storage.getInstance(instanceId) : null;
        const app = instance?.installedComponents.find(c => c.componentId === a.app && c.type === 'app');
        if (!app) {
            record.agents[id] = { group_id: a.groupId, app: a.app, agent: a.agent, result: 'error', detail: `Package ${a.groupId} has no app component "${a.app}".` };
            continue;
        }
        // The owner as the proposer: with no runner to deploy to, the agent becomes a proposal the
        // owner approves on their open items, as an owner's own deploy does (app-agent-deploy.ts). It
        // stayed `pending` with nothing to approve until 2026-10-15 (feature-list audit #90).
        const out = await deployAppAgent(storage, config, {
            callerOwner: record.owner, appOwner: record.owner, filename: app.registeredAs, agentName: a.agent,
            organismId: a.organism ? record.organisms[a.organism]?.id : undefined, undeploy: false,
            principal: { sub: record.owner, owner: record.owner, roles: ['owner'], scopes: [] },
            // This entry has been applied before: the agent the owner approved since is reported, not changed.
            reportOnly: !!prior,
        });
        const base = { group_id: a.groupId, app: a.app, agent: a.agent };
        if (!out.ok && out.code === 'NAME_TAKEN' && prior?.result === 'proposed') {
            // The owner approved the earlier proposal, so the agent exists.
            record.agents[id] = { ...base, result: 'present', detail: 'The owner approved the proposed agent.' };
        } else if (!out.ok) {
            record.agents[id] = { ...base, result: 'error', detail: `${out.code}: ${out.message}` };
        } else if (out.view.kind === 'proposed') {
            record.agents[id] = { ...base, result: 'proposed', proposal_id: out.view.proposal_id, detail: out.view.note };
        } else if (!('task_id' in out.view)) {
            // The owner already has this agent, made by an approval: nothing was created (app-agent-deploy.ts).
            record.agents[id] = { ...base, result: 'present', detail: out.view.note };
        } else {
            // A runner took it now: an earlier proposal still waiting is withdrawn, so approving it
            // later does not make a second agent for the same job.
            if (prior?.result === 'proposed' && prior.proposal_id) {
                const waiting = await readProposal({ storage, config }, record.owner, prior.proposal_id);
                if (waiting?.state === 'proposed') await settleProposal({ storage, config }, record.owner, waiting, 'declined');
            }
            record.agents[id] = { ...base, result: 'deployed', task_id: 'task_id' in out.view ? out.view.task_id : undefined };
        }
    }
}
