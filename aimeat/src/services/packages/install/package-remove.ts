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
 *
 *   TAKING BACK IS NOT UNINSTALLING. An install or an update that stops halfway takes back the parts it
 *   made (takeBackParts), and an app it made goes with every record its registration wrote beside it
 *   (tool list, data map, config values), through the whole-app delete's own list
 *   (services/app/delete-sweep.ts). The replace step of an update leaves those records: the person may
 *   have priced the tools or changed the config since. An uninstall removes the data map and leaves the
 *   config and the tool list, which holds the prices. The list becomes readable by the owner's side only
 *   and the tools leave the EXCHANGE, until an app is stored under the name again
 *   (../../app/removed-app-tools.ts; Jouni, 2026-12-27).
 *
 *   A COMPANY'S PUBLIC FACTS answer to the company permission wherever a key is deleted
 *   (services/company/company-facts-key.ts). A package may have brought them, so a removal, and the replace
 *   step of an update, leaves them for a caller without that permission, takes everything else, and names
 *   them with the reason (`keptRecords`). The rollback of an install takes back what it wrote.
 * @structure PackageRemover · KeptRecord · PackageRemoveResult · recordsCallerMayRemove(deps, caller) ·
 *   removePackageInstance(deps, caller, id, opts) · takeBackParts(deps, ownerGhii, pkg, parts)
 * @usage
 *   const out = await removePackageInstance({ storage, config }, { owner, ownerGhii }, id, { removeComponents: true });
 *   const left = await takeBackParts({ storage, config }, ownerGhii, { groupId, instanceId }, registered);
 * @version-history
 *   2026-12-28 — A cortex part is removed when no other change of that cortex runs (partInTurn; portion 87, C-4).
 *   2026-12-27 — The tool list of a removed app leaves public reach and its listings end (closeToolsOfRemovedApps).
 *   2026-12-27 — The data map of a removed app goes with the parts of its package.
 *   2026-12-27 — A company's public facts stay for a caller without company:write, and the answer names them
 *     (`keptRecords`; change prover).
 *   2026-12-26 — Another account's install answers as one that does not exist (instance-known-to.ts;
 *     consumer accounts phase 3).
 *   2026-12-26 — takeBackParts: the one rollback of an install and an update, with the records of an app
 *     it made (security review portion 60).
 *   v1.0.0 — 2026-12-05 — Moved out of routes/instances/manage.ts, with the refusal for a package
 *     another install uses (wish-a-package-install-reuses-an-extension-the-same-author-s-earl).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, InstalledComponent, PackageInstanceRecord } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { removeAppDataMap, removeAppLeftovers } from '../../app/delete-sweep.js';
import { closeToolsOfRemovedApps } from '../../app/removed-app-tools.js';
import { companyFactsWriteRefusal } from '../../company/company-facts-key.js';
import { deleteComponent } from '../../component/registrar.js';
import { partInTurn } from '../../component/replace-part.js';
import { emitChange } from '../../event-bus.js';
import { forgetApproval } from './package-approvals.js';
import { dependentsOf } from './package-dependencies.js';
import { refuseOtherAccountsInstance } from '../../managed-install/instance-known-to.js';

/** Who removes the package. Without `roles` and `scopes` the caller counts as holding no permission. */
export interface PackageRemover {
    owner: string;
    ownerGhii: string;
    /** The principal (resolveIdentity). */
    sub?: string;
    roles?: readonly string[];
    scopes?: readonly string[];
    federated?: boolean;
    /** `owner/filename` of an app grant. */
    app?: string;
}

/** A record of the package that stayed, and why. */
export interface KeptRecord { key: string; reason: string }

/** The question a memory component's removal asks about each record, and the records it said no to. */
export function recordsCallerMayRemove(deps: { storage: Storage; config: AimeatConfig }, caller: PackageRemover): { mayRemove: (key: string) => Promise<boolean>; kept: KeptRecord[] } {
    const kept: KeptRecord[] = [];
    const writer = {
        principal: caller.sub ?? caller.ownerGhii, roles: caller.roles ?? [], scopes: caller.scopes ?? [],
        ...(caller.federated !== undefined ? { federated: caller.federated } : {}), ...(caller.app ? { app: caller.app } : {}),
    };
    const mayRemove = async (key: string): Promise<boolean> => {
        // A record that is not there is nothing to keep, and nothing to ask the owner about.
        if (!await deps.storage.getMemory(caller.ownerGhii, key)) return true;
        const refused = await companyFactsWriteRefusal(deps, caller.ownerGhii, key, writer, 'remove');
        if (refused) kept.push({ key, reason: refused.message });
        return !refused;
    };
    return { mayRemove, kept };
}

export type PackageRemoveResult =
    | { ok: true; componentsRemoved: number; keptRecords?: KeptRecord[] }
    | { ok: false; status: number; code: string; message: string; dependents?: Array<{ id: string; label: string; package_group_id: string }> };

/**
 * Remove one of the caller's installs. `skipDependents` is for a caller that knows nothing else uses it;
 * `takeBack` is for the install's own rollback of a package it installed a moment ago, so its parts go
 * as takeBackParts takes them.
 */
export async function removePackageInstance(
    deps: { storage: Storage; config: AimeatConfig },
    caller: PackageRemover,
    id: string,
    opts: { removeComponents: boolean; skipDependents?: boolean; takeBack?: boolean },
): Promise<PackageRemoveResult> {
    const { storage } = deps;
    const instance = await storage.getInstance(id);
    if (!instance) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Instance not found: ${id}` };
    if (instance.owner !== caller.owner) return refuseOtherAccountsInstance(storage, caller.owner, id, 'Only the instance owner can remove it');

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
    const { mayRemove, kept } = recordsCallerMayRemove(deps, caller);
    if (opts.takeBack) {
        const left = await takeBackParts(deps, caller.ownerGhii, { groupId: instance.packageGroupId, instanceId: instance.id }, instance.installedComponents);
        componentsRemoved = instance.installedComponents.length - left.length;
    } else if (opts.removeComponents) componentsRemoved = await removeComponentsOf(deps, caller.ownerGhii, instance, mayRemove);

    const deleted = await storage.deleteInstance(id);
    if (!deleted) return { ok: false, status: 500, code: 'DELETE_FAILED', message: 'Failed to remove instance' };
    await forgetApproval(storage, id);
    emitChange('instances');
    return { ok: true, componentsRemoved, ...(kept.length ? { keptRecords: kept } : {}) };
}

/**
 * Take back the parts an install or an update registered in this run, newest first, after it stopped.
 * Answers the names that could not be deleted. Give it only parts this run made: an app among them
 * loses its records too. `accountGone`: the account was erased, so the records go for good. In the bin
 * they would wait for whoever takes the name next. A row a person binned names them (`deletedBy`), and
 * the deletes here name nobody, so only rows this call binned are removed.
 */
export async function takeBackParts(
    deps: { storage: Storage; config: AimeatConfig },
    ownerGhii: string,
    pkg: { groupId: string; instanceId: string },
    parts: ReadonlyArray<Pick<InstalledComponent, 'type' | 'registeredAs'>>,
    opts: { accountGone?: boolean } = {},
): Promise<string[]> {
    const { storage, config } = deps;
    const left: string[] = [];
    const binnedBefore = new Set(opts.accountGone ? (await storage.listDeletedMemory(ownerGhii)).map(m => m.key) : []);
    for (const part of [...parts].reverse()) {
        if (!await partInTurn(deps, [part.type], { name: part.registeredAs, owner: ownerGhii }, () => deleteComponent(storage, part.type, part.registeredAs, ownerGhii, { config, ...pkg }))) left.push(part.registeredAs);
        if (part.type === 'app') await removeAppLeftovers(storage, config, { ownerName: localAccountName(ownerGhii), ownerGhii, filename: part.registeredAs });
    }
    if (opts.accountGone) {
        const binned = (await storage.listDeletedMemory(ownerGhii)).filter(m => !binnedBefore.has(m.key) && !m.deletedBy);
        await storage.bulkDeleteMemory(binned.map(m => ({ ownerGaii: ownerGhii, key: m.key })));
    }
    return left;
}

/** Delete every installed component in reverse dependency order. A skill goes only when this instance published it. */
async function removeComponentsOf(
    deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, instance: PackageInstanceRecord, mayRemove: (key: string) => Promise<boolean>,
): Promise<number> {
    const reversed = [...instance.installedComponents].reverse();
    const pkgRef = { config: deps.config, groupId: instance.packageGroupId, instanceId: instance.id, mayRemove };
    let removed = 0;
    for (const ic of reversed) {
        if (await partInTurn(deps, [ic.type], { name: ic.registeredAs, owner: ownerGhii }, () => deleteComponent(deps.storage, ic.type, ic.registeredAs, ownerGhii, pkgRef))) removed++;
        // Its public data map states where an app keeps data, and that app is gone. A map that cannot be
        // removed does not stop the removal of the parts after it.
        if (ic.type === 'app') {
            await removeAppDataMap(deps.storage, ownerGhii, ic.registeredAs).catch(err =>
                logger.warn('package-remove: the data map of a removed app stays', { app: ic.registeredAs, error: String(err) }));
        }
    }
    // After every part, because the listing of a tool reads the package's extension too.
    await closeToolsOfRemovedApps(deps.storage, deps.config, ownerGhii, reversed.filter(ic => ic.type === 'app').map(ic => ic.registeredAs));
    if (reversed.some(ic => ic.type === 'skill')) emitChange('skills');
    return removed;
}
