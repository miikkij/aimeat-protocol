/**
 * @file src/services/extension/lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The write half of an extension's life: storing an install or a redeploy, switching one
 *   on, switching it off, and removing it together with everything it left behind.
 *
 *   Two doors do all four. Over HTTP that is POST/PUT /v1/extensions plus the activate, deactivate
 *   and DELETE routes in routes/extensions/crud.ts; over MCP it is the aimeat_extension_* tools in
 *   mcp/extensions.ts. Manifest validation was already shared (services/extension/manifest.ts) and the
 *   in-place code swap was already shared (extension-upsert.ts). Everything around those two stayed
 *   copied, and the copies had stopped being the same code:
 *
 *   - Deleting over MCP removed the row and nothing else. The HTTP door removes the extension's
 *     scheduled jobs first, then empties its `ext:{name}` namespace and every `ext:{name}.{instance}`
 *     namespace beside it. So an extension uninstalled by an agent left cron jobs registered against
 *     a name that no longer resolved, and left its stored data unreachable while it still counted
 *     against the node.
 *   - Activating over MCP wrote the status field. The HTTP door also registers the schedules the
 *     manifest declares and runs the extension's `@activate` jobs, which is what makes a scheduled
 *     extension start running at all. Switched on by an agent, it never started its clock.
 *   - Deactivating over MCP wrote the status field and left the scheduled jobs registered, so a
 *     switched-off extension kept firing on its cron.
 *   - Installing over MCP prepared secrets with prepareSecretConfigForWrite, which carries a stored
 *     secret forward when the new manifest omits its value; PUT called encryptSecretFields directly,
 *     which does not. The same redeploy kept a secret through one door and erased it through the
 *     other.
 *
 *   None of those failed loudly. That is the shape of this class of bug: the surface answers with the
 *   record it wrote, and the part that did not happen stays invisible until somebody asks why the
 *   schedule stopped or where the data went.
 * @structure
 *   - writeExtensionRecord() — create or upsert: quota, secret preparation, idempotency, projection
 *   - activateExtension() — status, schedule registration from the manifest, @activate jobs
 *   - scheduleLimitWarning() — the activate answer's warning for schedules left out at the limit
 *   - deactivateExtension() — status, schedule removal
 *   - uninstallExtension() — schedules, `ext:` and instance memory, then the row
 * @usage
 *   const out = await writeExtensionRecord({ storage, config, scheduler }, record,
 *     { existing, ownerName, actor, isOperator });
 *   if (!out.ok) return refuse(out.code, out.message);
 * @version-history
 *   2026-12-29 — An update answers `replaced`, the record its write replaced.
 *   2026-12-27 — Switching off an extension that ran without a day of activation writes the day it was installed.
 *   2026-12-26 — No install and no update while the operator has extensions turned off, on any path; the
 *     extensions the node ships are still seeded and updated (feature-switch/shipped.ts; security review portion U8).
 *   2026-12-26 — An install whose name another one took since it was placed is placed once more, so two
 *     accounts that install one free name at the same moment both get one; the second got a 500.
 *   2026-12-26 — An install whose account is erased before its first version is kept answers 410 too, and a
 *     refused one frees its reserved place at once (security review portion 60).
 *   2026-12-25 — A new extension and its first kept version are stored only while the installing account
 *     stands, 410 ACCOUNT_GONE (services/account/late-write.ts; security review portion 60).
 *   2026-12-22 — uninstallExtension binds the keys of the AI providers it served to its hosts
 *     (services/ai/key-binding.ts; security review portion 31, F-203609c363).
 *   2026-12-21 — uninstallExtension frees the place the install reserved (quota/install-quotas.ts
 *     releaseInstallReservation), so an owner at the last place installs another at once.
 *   2026-12-21 — writeExtensionRecord reserves a new name with the ceilings' count (quota/install-quotas.ts
 *     `reserve`), so two installs at once cannot both take the last free place (security review
 *     portion 29, F-5b86eef8f8).
 *   2026-12-17 — activateExtension collects the manifest schedules left out at schedules.max_per_owner
 *     (`refusedSchedules`), and scheduleLimitWarning says so in the activate answer.
 *   2026-12-17 — uninstallExtension deletes each instance row after its memory: the rows kept other
 *     accounts' instance config and secret fields for the next install under the name (F-3144b1a6dd).
 *   2026-12-17 — uninstallExtension removes the extension's trial records from its holder's memory
 *     (extension-access/trial.ts forgetTrials; change-prover run of federation phase A.6).
 *   2026-12-14 — activateExtension takes `onRecord`: the switch-on is written only while the stored
 *     extension is the record given, and nothing else runs when it is not. An operator's approval of
 *     held code passes it, so code written after the approval's write is not switched on by it
 *     (security review 2026-12-14, F-a25c412b6e).
 *   2026-12-10 — An in-place update keeps the installer's shared vault secrets (carrySharedVaultSecrets).
 *   v1.13.0 — 2026-12-01 — An in-place update keeps the plain config values the owner set and names
 *     them in the outcome (configKept, configDropped; services/extension/owner-config.ts).
 *   v1.12.0 — 2026-10-29 — writeExtensionRecord refuses a new name that starts with aimeat- to anyone
 *     but an operator, 409 NAME_RESERVED (component-name-prefix.ts; secaudit2026oct26 round 8c).
 *   v1.11.0 — 2026-10-25 — uninstallExtension writes a bare name down with its holder, and a new
 *     install that took a released bare name settles it (services/component-address.ts; owner
 *     namespaces wish, secaudit2026oct22).
 *   v1.10.0 — 2026-10-21 — An update of byte-identical code keeps the old-code first-use mark; a changed
 *     script drops it (services/extension-first-use-keep.ts carryFirstUseKeep).
 *   v1.9.0 — 2026-10-20 —writeExtensionRecord stamps `installedByPrincipal` with the actor of the
 *     write, so an unattended run reads files as the principal that wrote the code and not as the
 *     account name (secaudit 2026-10, extension-system-run:files-read-as-owner-ghii).
 *   v1.8.0 — 2026-10-13 — activateExtension makes the extension's capability rows before it answers
 *     (capability-aggregator.ts aggregateExtensionNow), so an app tool bound to an action is callable
 *     at once.
 *   v1.7.0 — 2026-10-09 — Secrets are prepared and compared bound to the extension's name
 *     (SecretBinding; secrets audit 2026-10-09, 1.1). uninstallExtension needs only storage (and the
 *     scheduler when there is one), so account erasure can call it; with no scheduler the stored
 *     schedule rows still go.
 *   v1.6.0 — 2026-10-09 — An in-place update keeps the owner's host field values (carryHostFieldValues).
 *   v1.5.0 — 2026-09-28 — writeExtensionRecord refuses other code for an extension a managed package
 *     install owns, 409 MANAGED_BY_PACKAGE (services/managed-install/package-managed.ts); a config-only change passes.
 *   v1.4.0 — 2026-09-24 — writeExtensionRecord refuses a redeploy that brings other code under a
 *     version already kept (409 VERSION_EXISTS) before anything is written (secaudit 2026-09, A6-7).
 *   v1.3.0 — 2026-09-13 — writeExtensionRecord refuses a flagged action whose changed text would break
 *     an ODPS length cap (422 ODPS_FIELD_TOO_LONG, with details) before anything is written.
 *   v1.2.0 — 2026-09-03 — writeExtensionRecord snapshots each version; uninstall forgets the kept versions.
 *   v1.1.0 — 2026-08-16 — Schedule registration moved to services/extension-schedules.ts, shared with
 *     the redeploy and the two install routes. The copy here stamped no `ownerScope`, and since
 *     2026-08-15 the executor reads the owner off the job.
 *   v1.0.0 — 2026-08-11 — Extracted in the August 2026 one-capability-one-implementation audit,
 *     after the MCP tools were found writing extensions through storage directly.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ExtensionRecord } from '../../storage/interface.js';
import type { Scheduler } from '../scheduler.js';
import { upsertExtensionInPlace } from './internal/upsert.js';
import { recordAccountEvent } from '../account/events.js';
import { accountsNow, AccountGoneError, type AccountsNow } from '../account/late-write.js';
import { registerExtensionSchedules } from './schedules.js';
import { aggregateExtensionNow } from '../capabilities/aggregator.js';
import { reconcileAfterExtensionWrite } from '../exchange/projection.js';
import { odpsWriteRefusal, extensionOdpsKey } from '../exchange/odps-write.js';
import { extensionInstallRefusal, releaseInstallReservation } from '../quota/install-quotas.js';
import { prepareSecretConfigForWrite, decryptSecretFields, getExtSecretKeys } from '../extension-record/secrets.js';
import { getEncryptionKey } from '../encryption.js';
import { emitChange } from '../event-bus.js';
import { stableStringify } from '../../utils/stable-json.js';
import { logger } from '../../utils/logger.js';
import { snapshotExtensionVersion, forgetVersions, keptVersionRefusal, extensionCodeOf } from '../component-address/versions.js';
import { managedChangeRefusal } from '../managed-install/package-managed.js';
import { carryHostFieldValues } from '../extension-record/network-hosts.js';
import { carrySharedVaultSecrets } from './shared-vault-secrets.js';
import { carryFirstUseKeep } from './first-use-keep.js';
import { carryOwnerConfig, OWNER_SET_KEY } from './owner-config.js';
import { placeExtensionInstall, releaseName, settleReclaimed } from '../component-address/address.js';
import { isUniqueViolation } from '../agent-tasks/commission-dedupe.js';
import { nodePrefixRefusal } from '../component-address/name-prefix.js';
import { forgetTrials } from '../extension-access/trial.js';
import { currentNodeId } from '../../utils/gaii.js';
import { bindExtensionProviderKeys } from '../ai/key-binding.js';
import { extensionOff } from '../feature-switch/shipped.js';

export interface ExtensionLifecycleDeps {
    storage: Storage;
    config: AimeatConfig;
    /** Absent on a door with no scheduler wired; then schedules are neither registered nor removed. */
    scheduler?: Scheduler | null;
}

export interface ExtensionWriteContext {
    /**
     * The stored record this write lands on, or null for a fresh install. Both doors already read it
     * to decide whether the caller may write here, so it is passed in rather than read twice: the
     * permission decision and the write must be made about the same row.
     */
    existing: ExtensionRecord | null;
    /** The bare owner name of the caller, for the per-owner install ceiling. */
    ownerName: string;
    /** Who is recorded as having created re-registered schedule jobs. */
    actor: string;
    /** Operators bypass the per-owner ceiling and not the node-wide one. */
    isOperator: boolean;
    /**
     * The installing account, read by a caller that did other work first (an upload reads its body), or
     * the node's own `system`, which has none. Absent: read when the write starts.
     */
    accounts?: AccountsNow;
}

export type ExtensionWriteOutcome =
    | {
        ok: true; record: ExtensionRecord; action: 'installed' | 'updated' | 'unchanged'; reinitialized: boolean;
        /** Plain config fields that kept the value the owner set (services/extension/owner-config.ts). */
        configKept?: string[];
        /** Fields the owner had set that the new manifest no longer declares. */
        configDropped?: string[];
        /** On an update, the record this write replaced, for emailGrantAfterWrite (email-policy-ask.ts). Never answered to a caller. */
        replaced?: ExtensionRecord;
        /** Set when the name was taken while this was written: what the caller's own notice would say now. */
        notice?: string | null;
    }
    | { ok: false; status: number; code: string; message: string; details?: unknown };

/**
 * What the stored record MEANS, for deciding whether a redeploy changes anything.
 *
 * stableStringify rather than JSON.stringify: config/actions/limits/federation/instances are Json
 * columns, and PostgreSQL jsonb does not preserve object key order, so a naive stringify reads
 * identical data as changed. Compared on plaintext config (decrypt the stored secrets, drop the
 * __secretKeys marker) because secret ciphertext takes a fresh IV on every call and would otherwise
 * make every redeploy look different.
 */
function recordSignature(r: ExtensionRecord, encKey: Buffer | null): string {
    return stableStringify({
        version: r.version, description: r.description, author: r.author,
        requiredApis: r.requiredApis, actions: r.actions,
        config: decryptSecretFields(r.config, getExtSecretKeys(r), encKey, { extension: r.name }),
        limits: r.limits, federation: r.federation, instances: r.instances ?? null,
    });
}

/**
 * Store a validated extension record: create it, or replace an installed one in place.
 *
 * The caller owns the policy above this — whether an existing name may be replaced at all (POST
 * refuses, PUT allows, the MCP tool wants `update: true`) and who is allowed to write here. This owns
 * what happens once that is settled: the install ceilings, secret handling, the no-op shortcut, the
 * swap and the EXCHANGE re-projection.
 *
 * Mutates `record.config` in place with the storage-ready value, as both doors always have.
 */
export async function writeExtensionRecord(
    deps: ExtensionLifecycleDeps, record: ExtensionRecord, ctx: ExtensionWriteContext,
): Promise<ExtensionWriteOutcome> {
    const off = await extensionOff(deps.storage, deps.config, record);
    if (off) return off;
    const { config } = record;
    // Read once, before the first attempt: a later one is for the same account.
    const held = { ...ctx, accounts: ctx.accounts ?? await accountsNow(deps.storage, ctx.ownerName) };
    let notice: string | null | undefined;
    // The caller placed the record before this write. Another install can take the name in between, and
    // the unique name in the store refuses the second one: it is placed once more, by the same rule.
    for (let attempt = 0; attempt < PLACE_ATTEMPTS; attempt++) {
        const taken = record.name;
        const out = await writeRecordOnce(deps, record, held);
        if (out !== NAME_TAKEN) return out.ok && notice !== undefined ? { ...out, notice } : out;
        await releaseInstallReservation(deps.storage, 'extension', taken);
        record.config = config;
        const place = await placeExtensionInstall(deps.storage, { owner: ctx.ownerName, operator: ctx.isOperator }, record);
        if (place.existing) break;
        notice = place.notice;
    }
    return { ok: false, status: 409, code: 'ALREADY_EXISTS', message: `Extension "${record.name}" is already installed` };
}

/** How many times an install is placed: a third collision means its own account is installing it too. */
const PLACE_ATTEMPTS = 3;
const NAME_TAKEN = Symbol('name taken');

/** One write of the record under the name it has. NAME_TAKEN: another install stored that name first. */
async function writeRecordOnce(
    deps: ExtensionLifecycleDeps, record: ExtensionRecord, ctx: ExtensionWriteContext & { accounts: AccountsNow },
): Promise<ExtensionWriteOutcome | typeof NAME_TAKEN> {
    const { storage, config, scheduler } = deps;
    const { existing } = ctx;
    const name = record.name;
    const { accounts } = ctx;
    const encKey = getEncryptionKey(config);

    // A flagged action whose CHANGED text would publish an ODPS document past a schema cap is refused
    // before the ceilings and the write (the developer's decision, 2026-09-13).
    const odps = odpsWriteRefusal(extensionOdpsKey(name), record, existing);
    if (odps) return odps;

    // The listing belongs to whoever installed the extension, not to whoever is redeploying it. On
    // every ordinary write those are the same principal, because managing an extension requires
    // being its installer; they part company when an operator writes on somebody else's behalf.
    const listingOwner = existing ? existing.installedBy : record.installedBy;

    // WHO WROTE THIS CODE, as a principal and not as an account name. `installedBy` is the bare
    // account name, so an install by the account holder in person and one by that person's agent
    // read the same, and an unattended run that judged a file read against it gave the agent the
    // owner's whole reach (secaudit 2026-10, extension-system-run:files-read-as-owner-ghii). The
    // actor of the write that produced the running code is the honest answer: an owner redeploying
    // an agent's extension takes it back, and an agent redeploying the owner's narrows it to the
    // agent. Set on every write, so the record never carries a principal older than its code.
    record.installedByPrincipal = ctx.actor;

    if (!existing) {
        // A name with the node's prefix is kept for what the node ships next (component-name-prefix.ts).
        const prefixed = await nodePrefixRefusal(storage, 'extension', name, { ownerName: ctx.ownerName, isOperator: ctx.isOperator });
        if (prefixed) return { ok: false, ...prefixed };
        // Both ceilings, node-wide and per-owner, from services/quota/install-quotas.ts. Only a new name
        // counts: replacing your own extension in place adds nothing to either number.
        // The name is reserved with the count, so a second install at the same moment counts it.
        const overQuota = await extensionInstallRefusal({ storage, config }, ctx.ownerName, ctx.isOperator, { reserve: name });
        if (overQuota) return { ok: false, ...overQuota };

        const prepared = prepareSecretConfigForWrite(record.config, undefined, encKey, { extension: name });
        if (prepared === null) return encryptionRefusal();
        record.config = prepared;

        let created: ExtensionRecord | null;
        try {
            created = await accounts.write(() => storage.createExtension(record)).catch((err: unknown) => {
                // SQLite's error is worded by its provider and keeps the store's own as the cause.
                if (isUniqueViolation(err) || isUniqueViolation((err as Error).cause)) return null;
                throw err;
            });
            if (!created) return NAME_TAKEN;
            const kept = created;
            // A bare name its holder installed again is no longer released (services/component-address/address.ts).
            await settleReclaimed(storage, 'extension', kept.name);
            // Every version is kept: this one too, so `name@<version>` keeps serving it after an update.
            await accounts.write(() => snapshotExtensionVersion(storage, kept, ctx.actor)).catch(err => {
                if (err instanceof AccountGoneError) throw err;
                logger.warn('writeExtensionRecord: version not kept', { name, version: kept.version, error: String(err) });
            });
        } catch (err) {
            if (!(err instanceof AccountGoneError)) throw err;
            // The erasure took the row with it; the place reserved above would count for the name's next holder.
            await releaseInstallReservation(storage, 'extension', name)
                .catch(e => logger.warn('writeExtensionRecord: the install reservation could not be freed', { name, error: String(e) }));
            return { ok: false, status: err.status, code: err.code, message: err.message };
        }
        // TARGET-050: an action flagged `commercial.exchange` is projected onto the market from here.
        await reconcileAfterExtensionWrite(storage, listingOwner, config.nodeId, created.name);
        emitChange('extensions');
        // Installed only. Replacing an extension's code in place is ordinary maintenance; arriving
        // in the account for the first time is a new thing that can act there.
        void recordAccountEvent(storage, {
            ownerGhii: `${ctx.ownerName}@${config.nodeId}`,
            kind: 'extension_installed',
            actorGaii: ctx.actor,
            subject: created.name,
            link: '/v1/profile?tab=extensions',
            data: { name: created.name },
        }, config);
        return { ok: true, record: created, action: 'installed', reinitialized: false };
    }

    // A host field (manifest network.host_fields) is the owner's answer for this install: the new
    // build takes the host the install holds, before the no-op comparison below sees it.
    record.config = carryHostFieldValues(record.config, existing.config);
    // The installer's shared vault secrets are the installer's decision, not the code's: an update keeps
    // them (services/extension/shared-vault-secrets.ts). Each still goes only to its bound host.
    record.config = carrySharedVaultSecrets(record.config, existing.config);
    // Byte-identical code keeps the old-code first-use mark; a changed script drops it
    // (services/extension/first-use-keep.ts).
    record.config = carryFirstUseKeep(record.config, record.actions, existing);
    // A plain field the owner set keeps the installed value; a value nobody set follows the new
    // manifest (services/extension/owner-config.ts). A record with no mark is compared with the kept
    // snapshot of the installed version.
    const baseline = Array.isArray(existing.config?.[OWNER_SET_KEY])
        ? null
        : await storage.getComponentVersion('extension', name, existing.version).catch((err) => {
            logger.warn('writeExtensionRecord: kept version not read, owner config judged by the mark alone', { name, error: String(err) });
            return null;
        });
    const ownerConfig = carryOwnerConfig(record.config, existing.config,
        (baseline?.snapshot as { config?: Record<string, unknown> } | undefined)?.config);
    record.config = ownerConfig.config;
    const carriedConfig = {
        ...(ownerConfig.kept.length ? { configKept: ownerConfig.kept } : {}),
        ...(ownerConfig.dropped.length ? { configDropped: ownerConfig.dropped } : {}),
    };

    // Identical derived bytes are a safe no-op, and a no-op must not re-run the extension's
    // @activate work or re-register its schedules.
    if (recordSignature(record, encKey) === recordSignature(existing, encKey)) {
        return { ok: true, record: existing, action: 'unchanged', reinitialized: false, ...carriedConfig };
    }

    // A kept version is immutable (services/component-address/versions.ts): `name@version` is an address
    // apps pin, so other code under a version already kept is refused here, before anything is
    // written, and the author gives the change a new version. A change to config alone is not code
    // and goes through (secaudit 2026-09, A6-7).
    const kept = await keptVersionRefusal(storage, 'extension', name, record.version, extensionCodeOf(record));
    if (kept) return { ok: false, ...kept };

    // An extension a managed package install owns keeps the package's code; its config is a
    // setting and still goes through (services/managed-install/package-managed.ts). Asked of the installing owner.
    if (extensionCodeOf(record) !== extensionCodeOf(existing)) {
        const managed = await managedChangeRefusal(storage, existing.installedBy, 'extension', name, 'code');
        if (managed) return { ok: false, ...managed };
    }

    // Carry forward the encrypted secrets this manifest omitted, then encrypt the plaintext ones. A
    // manifest that declares a secret field without repeating its value must not wipe what is stored.
    const prepared = prepareSecretConfigForWrite(record.config, existing.config, encKey, { extension: name });
    if (prepared === null) return encryptionRefusal();
    record.config = prepared;

    const upserted = await upsertExtensionInPlace({ storage, config, scheduler }, name, record, {
        ownerName: listingOwner,
        actor: ctx.actor,
        wasActive: existing.status === 'active',
        // The config the new one was built from, so a mark written since is kept (config-write.ts).
        previousConfig: existing.config ?? {},
    });
    // Never answer a write that did not apply with the record we WANTED to store: that looks exactly
    // like proof the deploy worked, while the database still holds the old code.
    if (!upserted.record) {
        logger.error(`Extension upsert wrote nothing: ${name}`, { by: ctx.actor });
        return {
            ok: false, status: 500, code: 'WRITE_NOT_APPLIED',
            message: `Extension "${name}" was NOT updated — the storage write did not apply, and the installed version is unchanged. Nothing was deployed.`,
        };
    }
    // The version just deployed joins the kept ones; apps pinned to the previous one keep running it.
    await snapshotExtensionVersion(storage, upserted.record, ctx.actor)
        .catch(err => logger.warn('writeExtensionRecord: version not kept', { name, version: upserted.record?.version, error: String(err) }));
    emitChange('extensions');
    return {
        ok: true, record: upserted.record, action: 'updated', reinitialized: upserted.reinitialized,
        ...(upserted.replaced ? { replaced: upserted.replaced } : {}), ...carriedConfig,
    };
}

function encryptionRefusal(): ExtensionWriteOutcome {
    return {
        ok: false, status: 503, code: 'ENCRYPTION_NOT_CONFIGURED',
        message: 'Encryption key not configured. Set AIMEAT_ENCRYPTION_KEY to install extensions with secret config.',
    };
}

/**
 * Switch an extension on.
 *
 * Three things, not one: the status field, the schedules the manifest declares, and the `@activate`
 * jobs that do an extension's first run. An extension whose status says active but whose schedules
 * were never registered looks installed and working and does nothing on its clock.
 *
 * `ext` is the record as stored BEFORE the update, because its config carries the `__schedules` this
 * reads. Returns the updated record, or null when the row went away underneath.
 */
export async function activateExtension(
    deps: ExtensionLifecycleDeps,
    ext: ExtensionRecord,
    actor: string,
    /** `refusedSchedules`: the manifest schedules left out at schedules.max_per_owner are added to it
     *  (registerExtensionSchedules), for the answer's warning (scheduleLimitWarning). */
    opts: { onRecord?: boolean; refusedSchedules?: string[] } = {},
): Promise<ExtensionRecord | null> {
    const { storage, scheduler } = deps;
    const name = ext.name;

    const switchOn = { status: 'active' as const, activatedAt: new Date().toISOString() };
    // `onRecord`: switched on only while the stored extension is still `ext` (its version, actions and
    // config), as an operator's approval of held code checked it. Other code written since is left as it
    // is, and nothing below runs for it (storage updateExtensionIf).
    const updated = opts.onRecord
        ? await storage.updateExtensionIf(name, ext, switchOn)
        : await storage.updateExtension(name, switchOn);
    if (opts.onRecord && !updated) return null;

    await registerExtensionSchedules({ storage, config: deps.config, scheduler }, ext, actor,
        opts.refusedSchedules ? { refused: opts.refusedSchedules } : {});

    // Its actions are capability rows before this answers: an app tool bound to one of them is
    // callable from the moment the extension is on, and not five minutes later.
    await aggregateExtensionNow(deps.config, storage, name);

    // The extension's first run, once it is on. Deliberately not awaited: an @activate job may be
    // long, and activation has already happened.
    if (scheduler) {
        scheduler.runActivateJobs(name).catch(err =>
            logger.error(`Failed to run @activate jobs for ${name}`, { error: String(err) }));
    }

    emitChange('extensions');
    return updated;
}

/**
 * The warning an activate answer carries when manifest schedules were left out at
 * schedules.max_per_owner, or null. The REST route and aimeat_extension_activate both give it.
 */
export function scheduleLimitWarning(extName: string, refused: readonly string[], max: number): { code: 'SCHEDULE_LIMIT'; message: string } | null {
    if (!refused.length) return null;
    return {
        code: 'SCHEDULE_LIMIT',
        message: `${extName} is switched on, and ${refused.length === 1 ? 'its schedule' : 'its schedules'} ${refused.join(', ')} `
            + `${refused.length === 1 ? 'does' : 'do'} not run: the account already keeps ${max} schedules, the most one account may keep on this node `
            + '(schedules.max_per_owner). Delete a schedule you no longer need (DELETE /v1/schedules/{id}, or aimeat_schedule_delete), '
            + 'then switch the extension off and on again.',
    };
}

/** Switch an extension off, and stop its clock with it. */
export async function deactivateExtension(
    deps: ExtensionLifecycleDeps,
    name: string,
): Promise<ExtensionRecord | null> {
    // One that runs without a day of activation came from a package install before 2026-12-27. The day it
    // was installed is the day it went live, and without one the list would take it for a draft (listed-to.ts).
    const before = await deps.storage.getExtension(name);
    const wentLive = before?.status === 'active' && !before.activatedAt ? { activatedAt: before.installedAt } : {};
    const updated = await deps.storage.updateExtension(name, { status: 'inactive', ...wentLive });
    await removeExtensionSchedules(deps, name);
    emitChange('extensions');
    return updated;
}

/**
 * Remove an extension and everything it accumulated: its scheduled jobs, its `ext:{name}` memory, the
 * `ext:{name}.{instanceId}` memory and the row of each of its instances, and the trial counts it kept
 * in its holder's memory.
 *
 * The row alone is not the extension. A job left registered fires against a name that no longer
 * resolves, and a namespace left behind is data nobody can reach and nobody can list.
 */
export async function uninstallExtension(
    deps: Pick<ExtensionLifecycleDeps, 'storage' | 'scheduler'> & Partial<ExtensionLifecycleDeps>,
    name: string,
): Promise<boolean> {
    const { storage } = deps;

    await removeExtensionSchedules(deps, name);

    const extNamespace = `ext:${name}`;
    const extMemoryRecords = await storage.listMemory(extNamespace);
    for (const record of extMemoryRecords) {
        await storage.deleteMemory(extNamespace, record.key);
    }
    if (extMemoryRecords.length > 0) {
        logger.info(`Cleaned ${extMemoryRecords.length} memory keys from namespace: ${extNamespace}`);
    }

    const instances = await storage.listExtensionInstances(name);
    for (const inst of instances) {
        const instNamespace = `ext:${name}.${inst.id}`;
        const instMemory = await storage.listMemory(instNamespace);
        for (const record of instMemory) {
            await storage.deleteMemory(instNamespace, record.key);
        }
        if (instMemory.length > 0) {
            logger.info(`Cleaned ${instMemory.length} memory keys from instance namespace: ${instNamespace}`);
        }
        // The row too: it holds the instance's config and secret fields, often another account's, and
        // the next code installed under this name would read them (F-3144b1a6dd). An account erasure
        // reaches these rows through its call to this function.
        await storage.deleteExtensionInstance(name, inst.id);
    }

    const installed = await storage.getExtension(name);
    const holder = installed?.installedBy;
    // The free trial's counts live in the holder's memory (extension-access/trial.ts), so they go with it.
    const nodeId = deps.config?.nodeId ?? currentNodeId();
    // The key of an AI provider it served stays with this manifest's hosts, so another version installed
    // under the name with other hosts gets it when the owner confirms (services/ai/key-binding.ts).
    if (nodeId) await bindExtensionProviderKeys(storage, nodeId, installed ?? null);
    if (holder && nodeId) {
        // The same principal the paywall writes the counts under (paywall.ts 3.04).
        await forgetTrials(storage, `${holder}@${nodeId}`, name)
            .catch(err => logger.warn('uninstallExtension: trial records not removed', { name, error: String(err) }));
    }
    const deleted = await storage.deleteExtension(name);
    // A bare name stays its holder's: written down so only they install under it again, and an old
    // `/v1/ext/<name>/<instance>/…` address keeps reading as this extension's (services/component-address/address.ts).
    if (deleted && holder) await releaseName(storage, 'extension', name, holder, installed?.nameSince);
    // The place its install reserved is free at once, not when the reservation ages out
    // (quota/install-quotas.ts): an owner at the last place uninstalls and installs another.
    await releaseInstallReservation(storage, 'extension', name)
        .catch(err => logger.warn('uninstallExtension: install reservation not freed', { name, error: String(err) }));
    await forgetVersions(storage, 'extension', name)
        .catch(err => logger.warn('uninstallExtension: kept versions not dropped', { name, error: String(err) }));
    emitChange('extensions');
    return deleted;
}

/**
 * Drop every scheduled job registered for this extension, from the scheduler and from storage. With
 * no scheduler wired (account erasure) the stored rows still go, so the next boot does not load jobs
 * for an extension that no longer exists.
 */
async function removeExtensionSchedules(deps: Pick<ExtensionLifecycleDeps, 'storage' | 'scheduler'>, name: string): Promise<void> {
    const { storage, scheduler } = deps;
    const jobs = await storage.listScheduledJobs({ extensionName: name });
    for (const job of jobs) {
        scheduler?.removeJob(job.id);
        await storage.deleteScheduledJob(job.id);
    }
    if (jobs.length > 0) {
        logger.info(`Removed ${jobs.length} scheduled jobs for extension: ${name}`);
    }
}
