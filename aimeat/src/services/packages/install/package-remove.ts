/**
 * @file services/packages/install/package-remove.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing one installed package: refuse it while another install uses it as its copy of
 *   a package it declares, remove its components when asked, then its record and its approval.
 *
 *   WHY THIS IS A SERVICE. DELETE /v1/instances/:id did this in its own body, and an install that
 *   brought a package it depends on must remove that package again when its own registration fails
 *   (package-install.ts). Two copies of the removal would be two answers to which components go.
 *
 *   THE REFUSAL. The apps of a package that declares another one (`expects.packages`) call that
 *   package's extension and cortex copy (package-dependencies.ts). Removing the copy would leave them
 *   calling an address that answers nothing, so it is refused, naming the installs that use it, until
 *   they are removed first. Without removeComponents the components would stay, but the next install
 *   or update of a dependent would find no copy and install a second one, which is the split this
 *   exists to prevent, so the refusal holds either way.
 * @structure PackageRemoveResult · removePackageInstance(deps, caller, id, opts)
 * @usage
 *   const out = await removePackageInstance({ storage, config }, { owner, ownerGhii }, id, { removeComponents: true });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Moved out of routes/instances/manage.ts, with the refusal for a package
 *     another install uses (wish-a-package-install-reuses-an-extension-the-same-author-s-earl).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, PackageInstanceRecord } from '../../../storage/interface.js';
import { deleteComponent } from '../../component/registrar.js';
import { emitChange } from '../../event-bus.js';
import { forgetApproval } from './package-approvals.js';
import { dependentsOf } from './package-dependencies.js';

export type PackageRemoveResult =
    | { ok: true; componentsRemoved: number }
    | { ok: false; status: number; code: string; message: string; dependents?: Array<{ id: string; label: string; package_group_id: string }> };

/**
 * Remove one of the caller's installs. `skipDependents` is for the install's own rollback of a package
 * it installed a moment ago, which nothing else can use yet.
 */
export async function removePackageInstance(
    deps: { storage: Storage; config: AimeatConfig },
    caller: { owner: string; ownerGhii: string },
    id: string,
    opts: { removeComponents: boolean; skipDependents?: boolean },
): Promise<PackageRemoveResult> {
    const { storage } = deps;
    const instance = await storage.getInstance(id);
    if (!instance) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Instance not found: ${id}` };
    if (instance.owner !== caller.owner) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only the instance owner can remove it' };

    if (!opts.skipDependents) {
        const dependents = await dependentsOf(storage, instance);
        if (dependents.length > 0) {
            return {
                ok: false, status: 409, code: 'PACKAGE_NEEDED',
                message: `${dependents.map(d => `"${d.label}"`).join(', ')} ${dependents.length === 1 ? 'uses' : 'use'} this install's extensions and cortexes, `
                    + `so removing it would stop ${dependents.length === 1 ? 'it' : 'them'} working. Remove ${dependents.length === 1 ? 'it' : 'them'} first. Nothing was removed.`,
                dependents: dependents.map(d => ({ id: d.id, label: d.label, package_group_id: d.packageGroupId })),
            };
        }
    }

    let componentsRemoved = 0;
    if (opts.removeComponents) componentsRemoved = await removeComponentsOf(deps, caller.ownerGhii, instance);

    const deleted = await storage.deleteInstance(id);
    if (!deleted) return { ok: false, status: 500, code: 'DELETE_FAILED', message: 'Failed to remove instance' };
    await forgetApproval(storage, id);
    emitChange('instances');
    return { ok: true, componentsRemoved };
}

/** Delete every installed component in reverse dependency order. A skill goes only when this instance published it. */
async function removeComponentsOf(deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, instance: PackageInstanceRecord): Promise<number> {
    const reversed = [...instance.installedComponents].reverse();
    const pkgRef = { config: deps.config, groupId: instance.packageGroupId, instanceId: instance.id };
    let removed = 0;
    for (const ic of reversed) {
        if (await deleteComponent(deps.storage, ic.type, ic.registeredAs, ownerGhii, pkgRef)) removed++;
    }
    if (reversed.some(ic => ic.type === 'skill')) emitChange('skills');
    return removed;
}
