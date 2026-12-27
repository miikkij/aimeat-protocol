/**
 * @file src/services/extension/system-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Running one extension action with NOBODY PRESENT — the shared half of the two roads
 *   that do it: a schedule firing on a clock, and a workflow step reaching its turn.
 *
 *   WHY THIS IS ONE FUNCTION. The steps between "an id names an action" and "the sandbox starts" are
 *   seven, and every one of them is a place a road can be wrong differently: resolve the extension,
 *   refuse an inactive one, find the action, refuse a stranger's, decrypt the manifest secrets,
 *   resolve the instance and ITS secrets, build the context. The scheduler road had all seven; the
 *   workflow road was about to grow a second copy of them. This node has already paid for that shape
 *   once — four hand-built sandbox contexts, each missing a different guard, five findings in the
 *   August 2026 audit — which is why `services/extension/internal/ctx.ts` exists and why the layer above it
 *   should not be re-derived either.
 *
 *   THE ONE RULE THAT MAKES AN UNATTENDED CALL SAFE: it must be the OWNER'S OWN EXTENSION. A system
 *   run has no paywall, no contract and no meter — there is no door where a price could be asked —
 *   so a clock or a workflow pointed at somebody else's extension is an unlimited standing call on
 *   their capability, their API keys and their quota. `POST /v1/schedules` has refused that since it
 *   was written (services/schedule/write.ts); here it is checked again at RUN time, because
 *   `installedBy` is decided at install and a saved schedule or workflow outlives the record it
 *   names. A create-time gate cannot see a delete-and-reinstall by a different owner.
 *
 *   WHAT A SYSTEM RUN DOES NOT GET: a wallet. Nobody's balance is available to spend when nobody is
 *   present, so `ctx.wallet` is the empty object it has always been on these roads, and a script that
 *   reaches for it gets `undefined` rather than someone else's money.
 *
 *   THE NAMESPACE IS NOT THE READ AUTHORITY. `storageOwnerGhii` says where a produced file lands,
 *   and it is always the owner's, because a package made on a clock needs the same permanent
 *   address as one made from the app. It used to be handed to `ctx.files` as the accessor as well,
 *   and `authorizeRead` admits every private file of the account it names. So an agent holding only
 *   `ext:write` and `ext:invoke` installed an extension whose unattended action read the owner's
 *   private files and reported back what it found, while the same read through the attended invoke
 *   and through `GET /v1/pub` was refused it (secaudit 2026-10,
 *   extension-system-run:files-read-as-owner-ghii). The two questions are now separate, and which
 *   principal answers the second one is THE OWNER'S CHOICE per extension
 *   (`ExtensionRecord.unattendedReadAuthority`): 'owner' or absent keeps the reach every extension
 *   has always had, and 'installer' narrows the run to the principal that wrote the code, with the
 *   scopes that principal holds NOW.
 *
 *   THE DEFAULT IS THE OLD BEHAVIOUR, DELIBERATELY. Closing this read by default would stop working
 *   extensions on nodes whose owners never asked for the narrower rule, and an owner's agent acts
 *   for the owner: `ext:write` is that owner's own grant of the reach (Jouni, 2026-10-20). What the
 *   finding costs instead is visibility — the extension's page names the principal that installed
 *   it and what it may read unattended — plus one setting the owner can turn on.
 * @structure unattendedExtensionReader · SystemRunTarget · SystemRunPrincipal · runExtensionActionAsSystem
 * @usage
 *   const out = await runExtensionActionAsSystem({ storage, config, emailService }, {
 *     extensionName, actionId, instanceId, input,
 *     callerGaii: `scheduler@${config.nodeId}`, storageOwnerGhii: ownerGhii, ownerName,
 *     logLabel: 'scheduler',
 *   });
 * @version-history
 *   2026-12-27 -- A run is refused with ACCOUNT_READ_ONLY for a read-only account (consumer accounts phase 7).
 *   2026-12-26 -- While the operator has extensions turned off a run is refused FEATURE_DISABLED, unless the
 *     extension is one the node ships (feature-switch/shipped.ts; security review portion U8).
 *   2026-12-26 -- ctx.person for the owner when the manifest declares `person_data` (person-data.ts).
 *   2026-12-23 -- An extension its owner set to read as its installer does so also when an AI function in the
 *     owner's name starts it (change prover, portion 39 round 2).
 *   2026-12-23 -- actsFor names an AI function's workflow run in its owner's name: it reads with the words
 *     of the function's list, and narrowing is told by the role, not by another identity (coherence
 *     review, portion 39, C2).
 *   2026-12-22 -- The result says who may read what the run read (readAudiences, ./read-trail.ts), so a
 *     data product built from the answer is published no wider than that.
 *   2026-12-17 -- SystemRunArgs.actsFor: a run an agent or an ecosystem app of the owner started (its
 *     schedule, its workflow run, its data product build) reads as that principal with the scopes it
 *     holds now, as its direct call reads; what was saved before the rule keeps the owner's reach
 *     (services/extension/acts-for-keep.ts; coherence review C2, the owner's decision).
 *   2026-12-17 -- The owner's 'installer' narrowing reaches the row calls of ctx.workspace too, which read
 *     with the system reader whatever the owner chose (F-c96b4c4bc2). buildExtensionNotify takes no
 *     recipientGaii, which it never read (coherence review remark 4).
 *   2026-11-21 -- An action marked `decision: person` is refused PERSON_DECIDES with the address where
 *     the person makes it: a schedule, a workflow step or any other unattended run does not
 *     (services/extension/internal/person-decision.ts).
 *   v1.12.0 -- 2026-11-09 -- ctx.changed on an unattended run: without owners it tells the installer.
 *   v1.11.0 -- 2026-11-08 -- One label trail per run, shared by the row calls, ctx.files and
 *     ctx.datapackage: a package the run publishes keeps the labels of what it read, and the result
 *     names them (labelSources) for a data product's extension source (secaudit2026nov08b round 15).
 *   v1.10.2 -- 2026-11-01 -- ctx.datapackage's producer names the extension, for the personal-data check
 *     of a public publish (services/datapackage/personal-guard.ts; plan doc-mvwxcas3dom3, D1.7).
 *   v1.10.1 -- 2026-10-25 -- The extension is found through services/component-address.ts, the owner's
 *     own first, so a run named with the bare name of an install made since names carry the owner
 *     reaches it (owner namespaces wish, secaudit2026oct22). A name another account now keeps under its
 *     own is refused as another owner's, as before (2026-10-26).
 *   v1.10.0 -- 2026-10-25 -- A run for a deactivated account is refused with a sentence that names the
 *     deactivation (code ACCOUNT_DEACTIVATED), unless somebody waits for its answer
 *     (`servesWaitingCaller`: an app's markdown action, an AI provider call). Nothing is deleted
 *     (secaudit2026oct22, owner-deactivation:background-work-keeps-acting).
 *   v1.9.0 -- 2026-10-22 -- ctx.files and ctx.datapackage ask the node's publish gate about the
 *     principal that installed the extension (and `alsoPublishFor`, a workflow run's principal) before
 *     they make anything public; an extension an agent installed before this keeps its old behaviour
 *     until its code changes (services/publish-requests/actors.ts, services/extension-publish-keep.ts;
 *     secaudit 2026-10, v68 and v69).
 *   v1.8.0 -- 2026-10-22 -- The owner's 'installer' narrowing reaches ctx.datapackage.open and rows
 *     (v74) and the AI jobs the run starts (`ai` may be built from the narrowed reader, v75), as it
 *     reached ctx.files; on the default setting every read is the owner's reach as before
 *     (secaudit 2026-10).
 *   v1.7.1 — 2026-10-21 — The ctx it builds says `unattended: true`, so the code writer decides a
 *     vault secret's first host (secaudit 2026-10, v59).
 *   v1.7.0 — 2026-10-20 — The read authority is the owner's choice per extension, and its default is
 *     the behaviour every node already has (Jouni, 2026-10-20). unattendedReader is renamed
 *     unattendedExtensionReader: ai-jobs/starter.ts exports a different function under the old name.
 *   v1.6.0 — 2026-10-20 — ctx.files reads as the principal that wrote the extension's code, not as
 *     the owner whose namespace it writes into (secaudit 2026-10,
 *     extension-system-run:files-read-as-owner-ghii).
 *   v1.5.1 — 2026-10-09 — Secret config is decrypted for the field it is bound to (SecretBinding;
 *     secrets audit 2026-10-09, 1.1).
 *   v1.5.0 — 2026-10-08 — ctx.workspace with the two row calls only, when the manifest declares
 *     workspace.rows (services/extension-workspace.ts, buildUnattendedExtensionWorkspace).
 *   v1.4.0 — 2026-10-05 — The run passes the extension's capabilities to buildExtensionCtx (secaudit
 *     2026-10, PKG-3).
 *   v1.3.0 -- 2026-09-28 -- System 2 plan, V6: `providerCall` (passed to buildExtensionCtx) and
 *     `signal` (passed to executeExtensionAction), so the AI gateway can run an extension as a
 *     provider. The owner check below is unchanged and is what refuses another owner's extension.
 *   v1.2.0 -- 2026-09-05 -- Says, where the context is built, that no ctx.workspace is attached
 *     here: an unattended run has no caller whose workspace it could act on.
 *   v1.1.0 -- 2026-08-31 -- Optional `ai`, so a job's on_done callback can start the next job in its
 *     chain. Handed in rather than built here: which job is being continued is knowable only to the
 *     caller, and a continuation that did not know its parent could not report that the chain broke.
 *   v1.0.0 -- 2026-08-15 -- TARGET-063 A3: extracted from services/scheduler-extension-job.ts when
 *     the workflow engine gained an `extension` step and would otherwise have grown the second copy.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ExtensionRecord, ContentLabelTarget } from '../../storage/interface.js';
import { isGEAI, isOwnerInPerson, ownerGhiiOf } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { saverAuthority } from '../workflow-authority/trigger-authority.js';
import { functionListNote, listedRights } from '../workflow-authority/step-authority.js';
import type { ActsFor } from './acts-for-keep.js';
import { executeExtensionAction } from './runtime.js';
import { trackMemoryAccess } from './internal/runtime-tracking.js';
import type { ExtensionCtx } from './runtime.js';
import { buildExtensionCtx, buildExtensionNotify, buildExtensionEmail, sandboxLimits } from './internal/ctx.js';
import { buildExtensionChanged } from './live-changed.js';
import { capabilitiesOfRecord } from '../extension-record/capability-declaration.js';
import type { ExtensionCtxDeps } from './internal/ctx.js';
import { makeExtensionFiles } from './internal/files.js';
import { attachExtensionPerson } from './internal/person-data.js';
import { buildUnattendedExtensionWorkspace } from './internal/workspace-rows.js';
import { makeExtensionDataPackage } from '../datapackage/ext-capability.js';
import { makeLabelTrail } from '../datapackage/label-trail.js';
import { makeReadTrail, type RunRead } from '../datapackage/read-trail.js';
import { installerActor, type PublishActor } from '../publish-requests/actors.js';
import { getEncryptionKey } from '../encryption.js';
import { findExtension, extensionHoldersOf } from '../component-address/address.js';
import { getExtSecretKeys, getInstanceSecretKeys, decryptSecretFields } from '../extension-record/secrets.js';
import type { EmailService } from '../email.js';
import { accountPauseOf, pauseSentence } from '../account/paused.js';
import { ACCOUNT_READ_ONLY } from '../account/read-only.js';
import { logger } from '../../utils/logger.js';
import { isPersonDecision, personDecidesText, PERSON_DECIDES } from '../extension-record/decision-mark.js';
import { wherePersonDecides } from './internal/decision-where.js';
import { extensionOff } from '../feature-switch/shipped.js';

declare module '../node/context.js' {
  interface NodeContext { readonly extensionRun: typeof runExtensionActionAsSystem | null }
}

export interface SystemRunDeps {
    storage: Storage;
    config: AimeatConfig;
    emailService?: EmailService;
}

export interface SystemRunArgs {
    extensionName: string;
    actionId: string;
    /** Instance-scoped run: its config (secrets decrypted) is handed to the sandbox as ctx.instance. */
    instanceId?: string;
    input?: Record<string, unknown>;
    /**
     * What the sandbox sees as `ctx.caller.gaii`. A schedule passes `scheduler@<node>` — there is
     * genuinely nobody — while a workflow step passes the run's owner GHII, because a workflow HAS
     * an owner and naming them is more honest than naming a machine.
     */
    callerGaii: string;
    /** Bare owner name: whose notifications, whose email consents, whose extension this must be. */
    ownerName: string;
    /**
     * The namespace `ctx.files` reads and writes. ALWAYS the owner's GHII on these roads, never the
     * caller — a data package produced on a clock has to sit at the same permanent
     * `/v1/pub/<owner>/…` address as the same package produced from the app or by an agent, and
     * `scheduler@<node>` owns no storage at all.
     */
    storageOwnerGhii: string;
    /** Distinguishes this road in the sandbox's log lines, e.g. 'scheduler' or 'wf:daily-scan'. */
    logLabel: string;
    /** What a data package produced on this road records as its producer. A clock and a workflow are
     *  different things to a consumer deciding whether to trust a cadence. */
    producerKind: 'extension' | 'workflow';
    /** The producer's own address — the schedule id or the workflow's `id/step` — so a consumer
     *  looking at a package can find the thing that makes it. */
    producerRef?: string;
    /** The cron the producer runs on, when it has one. This is what `updateFrequency` in the ODPS
     *  SLA block is projected from, so it is recorded rather than described. */
    producerSchedule?: string;
    /** More principals the publish gate is asked about, beside the installer: a workflow run's (services/publish-requests/actors.ts runActor). */
    alsoPublishFor?: PublishActor[];
    /** Wrap the context in memory-access tracking and return the reads/writes (the scheduler logs them). */
    trackMemory?: boolean;
    /**
     * Background AI jobs, when this road can offer them. Passed in rather than built here because
     * the CHAIN matters: an action fired as a job's `on_done` starts its next job as a continuation
     * of that job, and only the caller knows which job it is continuing. As a function it is built
     * once this run knows who it reads as: `narrowed` is the reader when the owner narrowed the run
     * to the principal that wrote the code, and undefined on the owner's reach, so the jobs it starts
     * read what ctx.files on the same run reads.
     */
    ai?: ExtensionCtx['ai'] | ((narrowed: UnattendedReader | undefined) => ExtensionCtx['ai']);
    /**
     * Set when the extension runs as an AI provider (System 2 plan V6): ctx.fetch reaches only the
     * declared hosts, and the owner's provider key header is added outside the sandbox. Passed
     * through to buildExtensionCtx unchanged; see ExtensionCtxDeps.providerCall.
     */
    providerCall?: ExtensionCtxDeps['providerCall'];
    /** The caller's cancellation. When it aborts, the run rejects with `Extension run aborted`
     *  (services/extension/runtime.ts). */
    signal?: AbortSignal;
    /**
     * Somebody is waiting for this run's answer: an app's markdown action for a reader
     * (services/app/format-md.ts) or an AI call through an extension provider. Such a run is not the
     * account's own background work, so a deactivated account does not stop it. Every other run is
     * refused for a deactivated or read-only account, with the sentence of services/account/paused.ts.
     */
    servesWaitingCaller?: boolean;
    /**
     * The agent or ecosystem app this run acts for: the maker of a schedule, the principal of a
     * workflow run, the caller of a data product build. Its reads are judged against that principal
     * with the scopes it holds now, as its direct call is (coherence review C2). For an AI function's
     * workflow run in its owner's name it is the owner's account with the words of the function's list.
     * Absent for the owner in person, and for a schedule, a workflow or a data product saved before the
     * rule (services/extension/acts-for-keep.ts unattendedActsFor).
     */
    actsFor?: ActsFor;
}

export interface SystemRunResult {
    result: unknown;
    reads: string[];
    writes: string[];
    /** The label addresses of what the run read (services/datapackage/label-trail.ts), for a caller
     *  that copies the answer into a package (a data product's extension source). */
    labelSources?: ContentLabelTarget[];
    /** Who may read what the run read (./read-trail.ts), for the same caller: the narrowest of these is
     *  the widest audience the answer may be published at. */
    readAudiences?: RunRead[];
}

/** The principal an unattended run's file reads are judged against. */
export interface UnattendedReader {
    gaii: string;
    owner: string;
    roles: string[];
    scopes: string[];
}

/**
 * Who this run reads as.
 *
 * THE OWNER'S REACH IS THE DEFAULT, and it is what an absent setting means, so an extension that
 * works today keeps working after this deploy and after the migration. `unattendedReadAuthority`
 * reaches 'installer' only because the account holder in person set it there, and that is the whole
 * consent: the owner saw which principal installed the extension and chose the narrower rule.
 *
 * With 'installer' the reach is `installedByPrincipal`, which is `req.auth!.sub` as the install door
 * had it. A name with no `#` is the ACCOUNT — the account holder in person leaves `sub` as the bare
 * name, and an app grant carries the account's own GHII — so it still reads as the account holder,
 * because narrowing an extension the owner installed themselves would narrow it to the owner. A name
 * with a `#` is an agent or an ecosystem app, and its scopes are asked again here rather than
 * remembered, because the owner can narrow or remove it after the install; one that is gone reads
 * with no scopes at all.
 *
 * A record written before 2026-10-20 carries no principal. Setting 'installer' on one reads as the
 * account holder, which is what it already does: the field cannot be recovered afterwards, and the
 * next write of the extension's code stamps the real principal
 * (services/extension/lifecycle.ts). The extension's page says so, rather than reporting a narrowing
 * that is not in force.
 *
 * KNOWN RESIDUAL: an app grant's `sub` is the account's GHII, so an extension installed through an
 * app grant reads as the account holder even under 'installer'. Telling that apart needs the grant
 * id on the record, which is a wider change than this one.
 */
export async function unattendedExtensionReader(
    storage: Storage,
    ext: Pick<ExtensionRecord, 'installedByPrincipal' | 'unattendedReadAuthority'>,
    ownerName: string,
    ownerGhii: string,
    actsFor?: SystemRunArgs['actsFor'],
): Promise<UnattendedReader> {
    const asOwner = { gaii: ownerGhii, owner: ownerName, roles: ['owner'], scopes: ['*'] };
    // A run an agent or an ecosystem app of this owner started reads as that principal, with the
    // scopes it holds now, as its direct call reads (coherence review C2).
    const list = actsFor?.kind === 'owner' && ownerGhiiOf(actsFor.id) === ownerGhii ? actsFor.scopes : undefined;
    if (actsFor && actsFor.kind !== 'owner' && ownerGhiiOf(actsFor.id) === ownerGhii) {
        const now = await saverAuthority(storage, { kind: actsFor.kind, id: actsFor.id });
        return { gaii: actsFor.id, owner: ownerName, roles: [actsFor.kind], scopes: now.gone ? [] : now.scopes };
    }
    // An AI function in its owner's name: the owner's account, with the words of its list only. It is still a run
    // with nobody present, so the extension's own setting holds for it as for the owner (below).
    const inOwnersName = list ? { gaii: ownerGhii, owner: ownerName, ...listedRights(list) } : asOwner;
    if (ext.unattendedReadAuthority !== 'installer') return inOwnersName;
    const principal = (ext.installedByPrincipal ?? '').trim();
    if (!principal.includes('#')) return inOwnersName;
    const kind = isGEAI(principal) ? 'ecosystem' as const : 'agent' as const;
    const now = await saverAuthority(storage, { kind, id: principal });
    const held = now.gone ? [] : now.scopes;
    // Both limits hold: what the installer may read, and of that only what the function's list names.
    const scopes = list ? [...new Set([...held.filter(s => scopeIsCovered(list, s)), ...list.filter(s => scopeIsCovered(held, s))])] : held;
    return { gaii: principal, owner: ownerName, roles: [kind], scopes };
}

/**
 * Run one action with nobody present. Throws on every refusal rather than returning a shape the
 * caller has to remember to inspect: both roads treat a thrown error as a failed run that notifies
 * the owner, and a returned "not really" would be recorded as success by each of them.
 */
export async function runExtensionActionAsSystem(deps: SystemRunDeps, args: SystemRunArgs): Promise<SystemRunResult> {
    const { storage, config, emailService } = deps;
    const { extensionName, actionId, instanceId, ownerName, callerGaii, storageOwnerGhii, logLabel } = args;

    // A deactivated or read-only account's background work waits (services/account/paused.ts). Thrown like
    // every refusal here; the scheduler and the trigger start skip before they reach this point.
    if (!args.servesWaitingCaller) {
        const pause = await accountPauseOf(storage, ownerName);
        if (pause) {
            const paused = pauseSentence(pause);
            logger.info(`[ext:${extensionName}:${logLabel}] the unattended run of "${actionId}" is skipped. ${paused}`);
            throw Object.assign(new Error(paused), { code: pause.state === 'deactivated' ? 'ACCOUNT_DEACTIVATED' : ACCOUNT_READ_ONLY });
        }
    }

    // An unattended run calls only the owner's own extension, so a bare name is the owner's own first
    // (services/component-address/address.ts): a schedule or a workflow step written as `weather` reaches
    // `<owner>/weather`, and one stored before names carried an owner reaches its bare record.
    const ext = await findExtension(storage, extensionName, ownerName, 'manage');
    if (!ext) {
        // The name is another account's now (it reinstalled a name this owner removed): said as before.
        if ((await extensionHoldersOf(storage, extensionName)).length > 0) {
            throw new Error(`Extension "${extensionName}" belongs to another owner — an unattended run may only call your own`);
        }
        throw new Error(`Extension "${extensionName}" not found`);
    }
    const off = await extensionOff(storage, config, ext);
    if (off) throw Object.assign(new Error(off.message), { code: off.code });
    if (ext.status !== 'active') throw new Error(`Extension "${extensionName}" is not active`);
    // The fence. See the file header: an unattended call has no door where a price could be asked.
    if (ext.installedBy !== ownerName) {
        throw new Error(`Extension "${extensionName}" belongs to another owner — an unattended run may only call your own`);
    }
    const action = ext.actions.find(a => a.id === actionId);
    if (!action) throw new Error(`Action "${actionId}" not found in extension "${extensionName}"`);
    // The person's own decision (`decision: person`) is never made with nobody present: the run is
    // refused with the address where the person makes it (services/extension/internal/person-decision.ts).
    if (isPersonDecision(action)) {
        const where = await wherePersonDecides(config, storage, ext);
        throw Object.assign(new Error(`${PERSON_DECIDES}: ${personDecidesText(ext.name, actionId, where, 'a run with nobody present does not make it')}`), { code: PERSON_DECIDES });
    }

    const encKey = getEncryptionKey(config);
    const extMemoryOwner = instanceId ? `ext:${ext.name}.${instanceId}` : `ext:${ext.name}`;
    // Asked before the sandbox starts, and asked again on every run: the owner can narrow or remove
    // an agent after it installed the extension, and the next run must see that.
    const reader = await unattendedExtensionReader(storage, ext, ownerName, storageOwnerGhii, args.actsFor);
    // Who a public file or package is published for: the principal that installed the code, and a
    // workflow run's principal when the step passes one. The node's publish gate is asked about each
    // before ctx.files or ctx.datapackage makes anything public (services/publish-requests/actors.ts; secaudit
    // 2026-10, v68 and v69). Asked again on every run, like the reader.
    const publishers = [await installerActor(storage, config, ext, ownerName), ...(args.alsoPublishFor ?? [])];
    // The owner's reach is the role `owner`, which unattendedExtensionReader gives nobody else; anything
    // else is narrower, and every read this run makes through a node service follows it. The identity does
    // not say it: an AI function's run in its owner's name has the owner's identity and only its list's words.
    const narrowed = isOwnerInPerson(reader) ? undefined : reader;
    const ai = typeof args.ai === 'function' ? args.ai(narrowed) : args.ai;
    // Why the run reads less than the owner: an AI function's list, the agent that started it, or the owner's 'installer' choice.
    const forFunction = narrowed?.gaii === storageOwnerGhii && args.actsFor?.kind === 'owner';
    const narrowedWhy = forFunction ? functionListNote(null, config.baseUrl) : narrowed && args.actsFor && narrowed.gaii === args.actsFor.id
        ? `This extension runs unattended for ${narrowed.gaii}, which started it, and reads what that principal may read. Give it the permission at /profile?tab=${args.actsFor.kind === 'ecosystem' ? 'ecosystem' : 'agents'}.`
        : `This extension runs unattended with the reach of ${narrowed?.gaii ?? ''}, because you set it to read as its installer. Change it on the extension's page at /profile?tab=extensions.`;

    // An instance-scoped run gets the same bring-your-own-key config a live instance action would;
    // `type: 'secret'` fields are decrypted just before the VM (services/extension-record/secrets.ts).
    let instanceCtx: { id: string; config: Record<string, unknown> } | undefined;
    if (instanceId) {
        const inst = await storage.getExtensionInstance(ext.name, instanceId);
        instanceCtx = {
            id: instanceId,
            config: inst
                ? decryptSecretFields(inst.config, getInstanceSecretKeys(ext), encKey, { extension: ext.name, instance: instanceId })
                : (args.input ?? {}),
        };
    }

    // One label trail for the run: what the row calls, ctx.files and ctx.datapackage read, so a package
    // the run publishes keeps those labels, and the caller gets them back (labelSources) for a copy of
    // the answer (services/datapackage/label-trail.ts).
    const trail = makeLabelTrail({ storage, config });
    // And one read trail: who may read each thing the run read, for the same copy (./read-trail.ts).
    const reads = makeReadTrail();
    const baseCtx: ExtensionCtx = buildExtensionCtx({
        config,
        storage,
        reads,
        extMemoryOwner,
        extension: { name: ext.name, owner: ext.installedBy },
        capabilities: capabilitiesOfRecord(ext),
        // 'operator' is what the sandbox reads to decide no human is present. It is the role even
        // when `gaii` names the owner: a workflow step acts in the owner's name, it is not the owner
        // sitting at a screen, and an IAM gate that treats the two the same would let an unattended
        // run pass a door meant for a person.
        // No scopes, and that is the honest answer rather than a forgotten field: there is no
        // session here, so there is no list of words anybody granted. A script deciding what an
        // unattended run may do reads the 'operator' role, which says exactly that.
        caller: { gaii: callerGaii, owner: ownerName, roles: ['operator'], scopes: [] },
        // Nobody is present: the extension's code writer decides a vault secret's first host.
        unattended: true,
        extConfig: decryptSecretFields(ext.config, getExtSecretKeys(ext), encKey, { extension: ext.name }),
        instance: instanceCtx,
        logPrefix: `[ext:${ext.name}:${logLabel}]`,
        // No wallet: see the file header. Of ctx.workspace, only the two row calls: the record and
        // document calls act on the CALLER's workspace as the caller, an unattended run has nobody
        // present to act as, and a schedule naming the owner would be the owner's authority on a
        // clock, which is what the scope guard on the attended code paths exists to refuse. The row
        // calls stand on the organism naming this extension in the space (row-service.ts,
        // authorizeExtension) and on the manifest's workspace.rows, never on the owner's session.
        // The row reads follow the owner's choice too: as `narrowed` when set (F-c96b4c4bc2).
        workspace: buildUnattendedExtensionWorkspace({ config, storage, ext, ownerGhii: storageOwnerGhii, trail, reads, ...(narrowed ? { narrowed } : {}) }).workspace,
        // The owner's namespace for a write, and for a read whichever authority the owner chose. See
        // the file header: handing the namespace in as the accessor was the whole defect, and which
        // principal answers the read is `unattendedReadAuthority`.
        files: makeExtensionFiles({
            config, storage, extName: ext.name,
            callerGaii: storageOwnerGhii,
            callerOwner: ownerName,
            readerGaii: reader.gaii,
            readerOwner: reader.owner,
            readerRoles: reader.roles,
            readerScopes: reader.scopes,
            ...(narrowed ? {
                narrowedNote: narrowedWhy,
            } : {}),
            publishers,
            trail,
            reads,
        }),
        // The deterministic producers live here, so this is the road ctx.datapackage exists for.
        // Owner namespace on both roads, and the producer block records WHICH unattended road it
        // was: a package a clock refreshes weekly and one a workflow rebuilds after a human approval
        // are different products, and a buyer choosing between them needs to see which is which.
        // A package is written in the owner's namespace whoever reads; open() and rows() read as the
        // owner in person unless the owner narrowed this run, and then as the narrowed principal, as
        // ctx.files above does (secaudit 2026-10, v74).
        datapackage: makeExtensionDataPackage({
            config, storage,
            ownerGhii: storageOwnerGhii,
            producedBy: {
                gaii: callerGaii,
                kind: args.producerKind,
                ref: args.producerRef ?? `${ext.name}/${actionId}`,
                // The data maps of the apps naming this extension decide the personal-data check
                // (services/datapackage/personal-guard.ts); not stored.
                extension: ext.name,
                ...(args.producerSchedule ? { schedule: args.producerSchedule } : {}),
            },
            publishers,
            trail,
            reads,
            ...(narrowed ? {
                reader: { sub: narrowed.gaii, owner: narrowed.owner, roles: narrowed.roles, scopes: narrowed.scopes },
                narrowedNote: forFunction ? functionListNote('storage:read', config.baseUrl) : args.actsFor && narrowed.gaii === args.actsFor.id
                    ? `${narrowedWhy} The storage:read permission lets it read data packages.`
                    : `This extension runs unattended with the reach of ${narrowed.gaii}, because you set it to read as its installer. `
                        + 'Change it on the extension\'s page at /profile?tab=extensions, or give that agent the storage:read permission.',
            } : {}),
        }),
        // The owner's own memory and files, declared and allowed as on a call; the run is only ever the
        // owner's own extension (the fence above). A narrowed run reads with its principal's words.
        person: attachExtensionPerson({ config, storage, ext, actionId, caller: reader, purchased: false, trail, reads }),
        ...(ai ? { ai } : {}),
        notify: buildExtensionNotify({
            storage, config, extName: ext.name, recipientOwner: ownerName,
        }),
        changed: buildExtensionChanged({ config, extName: ext.name, extOwner: ext.installedBy, callerOwner: ownerName }),
        email: buildExtensionEmail({
            storage, config, extName: ext.name, extConfig: ext.config,
            ownerName, emailService,
        }),
        ...(args.providerCall ? { providerCall: args.providerCall } : {}),
    });

    const tracked = args.trackMemory ? trackMemoryAccess(baseCtx) : null;
    const ctx = tracked ? tracked.ctx : baseCtx;

    // Reject a non-serialisable input before the VM rather than inside it, where the failure reads
    // as a script bug.
    let input: Record<string, unknown>;
    try {
        input = JSON.parse(JSON.stringify(args.input ?? {})) as Record<string, unknown>;
    } catch {
        throw new Error(`Extension run "${extensionName}/${actionId}" has non-serializable input`);
    }

    const result = await executeExtensionAction(action.scriptContent, ctx, input, sandboxLimits(ext.limits, config),
        args.signal ? { signal: args.signal } : undefined);
    return {
        result,
        reads: tracked?.accessLog.reads ?? [],
        writes: tracked?.accessLog.writes ?? [],
        labelSources: trail.targets(),
        readAudiences: reads.list(),
    };
}
