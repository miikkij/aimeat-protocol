/**
 * @file src/services/extension/internal/upsert.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Swapping an installed extension's code in place.
 *
 *   An upsert is three things, not one: the field swap, the EXCHANGE re-projection (a price or a
 *   flag on an action may have changed), and — when the extension is ACTIVE — re-registering its
 *   schedules from the new manifest and re-running its @activate jobs.
 *
 *   The field swap existed on both doors. The other two lived only in PUT /v1/extensions/:name, so
 *   an agent redeploying an active extension through MCP left the OLD schedules registered against
 *   the new code, never ran the new @activate work, and left its market listing describing the
 *   previous price. Nothing failed; the extension simply kept doing what it used to.
 * @structure
 *   - upsertExtensionInPlace() — swap, re-project, re-init; returns the stored record or null
 * @usage
 *   const out = await upsertExtensionInPlace({ storage, config, scheduler }, name, record,
 *     { ownerName, actor, wasActive });
 *   if (!out.record) return refuse('the write did not apply');
 * @version-history
 *   2026-12-29 — Answers `replaced`, the record the swap replaced (config-write.ts replaceExtensionConfig).
 *   2026-12-22 — Before the swap, the keys of the AI providers the extension serves are bound to the
 *     hosts of the installed manifest (services/ai/key-binding.ts; security review portion 31, F-203609c363).
 *   2026-12-18 — The in-place update writes with newCode, so an email grant written after the read
 *     stays with the old code (change proof, portion 26).
 *   2026-12-17 — With `previousConfig` the swap writes through writeExtensionConfig, on the config's
 *     version: a node mark written since the record was read is kept (coherence review remark 5).
 *   v1.2.1 — 2026-10-20 — Says why the swap leaves `unattendedReadAuthority` alone: it is the owner's
 *     decision about the extension, not a property of the code (Jouni, 2026-10-20).
 *   v1.2.0 — 2026-10-20 — The swap carries `installedByPrincipal`, so the record never holds a
 *     principal older than its code (secaudit 2026-10,
 *     extension-system-run:files-read-as-owner-ghii).
 *   v1.1.0 — 2026-08-16 — Schedule re-registration goes through services/extension-schedules.ts, so a
 *     redeployed extension's jobs carry the installer's `ownerScope` like every other road's.
 *   v1.0.0 — 2026-08-11 — Extracted after the copied-logic check found the pair.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, ExtensionRecord } from '../../../storage/interface.js';
import type { Scheduler } from '../../scheduler.js';
import { reconcileAfterExtensionWrite } from '../../exchange/projection.js';
import { registerExtensionSchedules } from '../schedules.js';
import { logger } from '../../../utils/logger.js';
import { replaceExtensionConfig } from '../config-write.js';
import { bindExtensionProviderKeys } from '../../ai/key-binding.js';

export interface UpsertDeps {
    storage: Storage;
    config: AimeatConfig;
    /** Absent on a door with no scheduler wired; then an active extension is not re-initialised. */
    scheduler?: Scheduler | null;
}

export interface UpsertContext {
    /** The bare owner name, for the EXCHANGE projection. */
    ownerName: string;
    /** Who is recorded as having created the re-registered schedule jobs. */
    actor: string;
    /** Whether the extension was ACTIVE before the swap. */
    wasActive: boolean;
    /** The stored config the new record's config was built from: the write lays its change over the
     *  config stored now (config-write.ts). Absent, the config is written whole. */
    previousConfig?: Record<string, unknown>;
}

/**
 * Replace an installed extension's code and metadata, preserving its lifecycle fields and its
 * `ext:{name}` memory.
 *
 * Returns the stored record, or null when the write did not apply — which the caller must report as
 * a failure rather than echoing the record it wanted to store. Answering with the NEW version while
 * the database still holds the old code is the most misleading answer available, because it looks
 * like proof the deploy worked.
 */
export async function upsertExtensionInPlace(
    deps: UpsertDeps,
    name: string,
    record: ExtensionRecord,
    ctx: UpsertContext,
): Promise<{ record: ExtensionRecord | null; reinitialized: boolean; /** The record this write replaced, with `previousConfig`. */ replaced?: ExtensionRecord }> {
    const { storage, config, scheduler } = deps;

    // The key of an AI provider this extension serves stays with the hosts of the manifest it was given
    // for: a new manifest that names others gets it when the owner confirms (services/ai/key-binding.ts).
    await bindExtensionProviderKeys(storage, config.nodeId, await storage.getExtension(name));

    // The config the caller built from the record it read (`ctx.previousConfig`) is laid over the
    // config stored now, on its version, so a node mark written since that read (the operator's code
    // hold, the installer's shared vault list) is kept (config-write.ts; coherence review remark 5).
    // Without the copy it was built from, it is written whole, as before.
    const fields = {
        version: record.version,
        description: record.description,
        author: record.author,
        requiredApis: record.requiredApis,
        actions: record.actions,
        limits: record.limits,
        federation: record.federation,
        instances: record.instances,
        // The principal that wrote THIS code, which an unattended run reads its files as
        // (services/extension/system-run.ts). It travels with the code, so a redeploy by another
        // principal moves it.
        installedByPrincipal: record.installedByPrincipal,
        // `unattendedReadAuthority` is DELIBERATELY ABSENT. It is the owner's decision about this
        // extension, not a property of the code, so publishing a new version must not reset it —
        // neither provider touches a column this object leaves out. An agent that could clear the
        // setting by redeploying its own extension would make the setting theatre, which is the one
        // thing it exists to prevent.
    };
    const swap = ctx.previousConfig
        // newCode: the record's config decides the node-owned keys, as the whole write did before; a
        // grant written after the caller's read does not pass to the redeployed code (config-write.ts).
        ? await replaceExtensionConfig(storage, name, { base: ctx.previousConfig, next: record.config, also: fields, newCode: true })
        : null;
    const updated = ctx.previousConfig ? swap?.record : await storage.updateExtension(name, { ...fields, config: record.config });
    const replaced = swap ? { replaced: swap.replaced } : {};
    if (!updated) return { record: null, reinitialized: false };

    // The listings this extension's actions declare — a price or a flag may have moved with the code.
    await reconcileAfterExtensionWrite(storage, ctx.ownerName, config.nodeId, name);

    // An ACTIVE extension is re-initialised: the schedules come from the manifest, so the new
    // manifest's schedules replace the old ones, and its @activate jobs run again. New action code
    // is already live — each call reads scriptContent fresh from storage.
    if (!(ctx.wasActive && scheduler)) return { record: updated, reinitialized: false, ...replaced };

    // `replace: true`: the new manifest's schedules are the whole truth about this extension's clock,
    // so the old ones go first. The jobs are stamped with the INSTALLER's owner scope, which is
    // `updated.installedBy` and not the redeployer — an operator may write on somebody else's behalf,
    // and the schedule still belongs to the person whose extension it is.
    await registerExtensionSchedules({ storage, config, scheduler }, updated, ctx.actor, { replace: true });
    scheduler.runActivateJobs(name).catch(err =>
        logger.error(`Failed to run @activate jobs for ${name}`, { error: String(err) }));

    return { record: updated, reinitialized: true, ...replaced };
}
