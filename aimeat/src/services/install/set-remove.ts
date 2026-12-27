/**
 * @file src/services/install/set-remove.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person removes a set install of their own: the packages it installed, the example
 *   rows that are still examples, a workspace that then holds nothing of the person's and a shared
 *   place that then holds no workspace and nobody else. Everything else stays and is named in the
 *   answer. The rule is set-view.ts removalOf; this file carries the plan out, and with `dryRun`
 *   answers the plan and changes nothing.
 *
 *   WHY IT EXISTED NOWHERE. A set install made places and workspaces and kept a record of them, and
 *   nothing removed them again: a person who tried a package had to delete each place by hand, and
 *   the record stayed, so the next install "continued" an install whose places were gone.
 *
 *   THE ORDER. Every refusal is found before the first delete: the record, the caller's words, a
 *   package another install uses, a team's delete approval. Then the packages go (each through
 *   package-remove.ts, the one removal of an installed package), then the rows, the workspaces and
 *   the places, and the record last, so a failure part-way leaves a record that still names what is
 *   left and a second removal finishes it.
 *
 *   AN EXAMPLE ROW IS CHECKED AGAIN AT THE DELETE. The plan was read a moment before; a row whose
 *   content changed since is the person's own by then and stays.
 * @structure SetRemoveCaller · SetRemoveResult · removeSetInstall(deps, caller, setId, opts) ·
 *   SetClearResult · clearSetExamples(deps, caller, setId)
 * @usage const out = await removeSetInstall({ storage, config }, caller, setId, { dryRun: true });
 * @version-history
 *   2026-12-27 — The answer names a company's public facts that stayed (`kept_records`, package-remove.ts).
 *   2026-12-21 — A workspace goes through wipeWorkspaceStores (services/workspace/operations/delete-op.ts), the
 *     removal steps of DELETE /v1/organisms/:id/workspace, so its installed workflows go too
 *     (F-0b16de0f29). Nothing is deleted in a place the person no longer runs as its creator or an
 *     admin, and a place goes whole only for one of its owners, as DELETE /v1/organisms/:id asks
 *     (set-view.ts `runs`; F-6fa0a9aa5c); clearing examples skips such a place too. An organism is
 *     deleted with the node's settings (deleteOrganismRecords' config). The other records are those
 *     of the places' members (F-4dd7f187d2). All security review portion 29.
 *   v1.0.2 — 2026-12-06 — A removed workspace leaves every registry copy (removeWorkspaceRegistration):
 *     the install's workspaces are held by the organism, and the installer's copy listed none of them.
 *   v1.0.1 — 2026-12-06 — SetRemoveCaller.sub is the resolved principal (the route passes callerOf's).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 11).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { NS_INSTALL_SETS } from '../install-set/set-trust.js';
import type { AppliedRecord } from './set-apply.js';
import { ownerSetRecords, readSetState, setIdOf, otherRecordsOf, type RemovalPlan, type SetInstallState } from './set-view.js';
import { rowHash } from '../install-set/set-examples.js';
import { removePackageInstance, type KeptRecord } from '../packages/install/package-remove.js';
import { dependentsOf } from '../packages/install/package-dependencies.js';
import { deleteOrganismRecords } from '../organism/lifecycle.js';
import { retainedUntil } from '../kyc/store.js';
import { teamDeleteGate } from '../team-record/action-gate.js';
import { wipeWorkspaceStores } from '../workspace/operations/delete-op.js';
import { isOrganismOwner } from '../place/owners.js';
import { memberRoleOf } from '../workspace/share.js';
import { emitChange } from '../event-bus.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { dropWorkspaceRiskEntry } from '../content-risk/risk-keys.js';
import { logger } from '../../utils/logger.js';

export interface SetRemoveCaller {
    owner: string;
    ownerGhii: string;
    /** The principal (resolveIdentity): the owner's GHII for the owner in person, an agent's GAII for an agent. */
    sub: string;
    roles: string[];
    scopes: string[];
    federated?: boolean;
    /** `owner/filename` of an app grant. */
    app?: string;
}

export type SetRemoveResult =
    | {
        ok: true; dry_run: boolean; set_id: string; name: string; removal: RemovalPlan; removed?: { packages: number; example_rows: number; workspaces: number; places: number };
        /** Records of the packages this caller may not delete, which stayed. */
        kept_records?: KeptRecord[];
    }
    | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

type Deps = { storage: Storage; config: AimeatConfig };

/** The words an agent needs to delete rows, a workspace or a place: what DELETE /v1/organisms/:id asks. */
const DELETE_WORDS = ['organism:write', 'memory:purge'];

/**
 * Take one workspace out whole, by the removal steps of DELETE /v1/organisms/:id/workspace: its records,
 * its schema locks, its rows, its installed workflows and its entry in every registry copy (an install
 * provisions its workspaces under the organism, and the installer's own copy held none of them).
 */
async function deleteWorkspaceWhole(deps: Deps, orgId: string, wsId: string): Promise<void> {
    await wipeWorkspaceStores(deps, orgId, wsId);
}

/** Whether `owner` runs the place now: an active creator or admin, as DELETE /v1/organisms/:id/workspace asks. */
async function runsPlace(storage: Storage, owner: string, orgId: string): Promise<boolean> {
    const organism = await storage.getOrganism(orgId);
    const role = organism ? await memberRoleOf(storage, organism, orgId, { owner }) : null;
    return role === 'creator' || role === 'admin';
}

/** Delete a workspace's example rows that are still as the install wrote them. Returns the count. */
async function deleteExamples(deps: Deps, record: AppliedRecord, orgKey: string, wsKey: string, orgId: string, wsId: string): Promise<number> {
    const { storage, config } = deps;
    let removed = 0;
    for (const [namespace, refs] of Object.entries(record.example_rows?.[`${orgKey}/${wsKey}`] ?? {})) {
        const byId = new Map(refs.map(r => [r.id, r.hash]));
        for (const row of await storage.getWorkspaceRowsByIds(orgId, wsId, namespace, refs.map(r => r.id))) {
            if (byId.get(row.rowId) !== rowHash(row.body)) continue;
            if (!(await storage.deleteWorkspaceRow(orgId, wsId, namespace, row.rowId))) continue;
            await storage.deleteWorkspaceRowRevisions(orgId, wsId, namespace, row.rowId);
            await dropWorkspaceRiskEntry(storage, config.nodeId, orgId, wsId, `row:${namespace}:${row.rowId}`);
            removed++;
        }
    }
    return removed;
}

export type SetClearResult =
    | { ok: true; set_id: string; removed: number; examples_left: number; fill: SetInstallState['fill']; next_step: string }
    | { ok: false; status: number; code: string; message: string };

/**
 * Take away the example rows of one of the caller's set installs that are still examples, and nothing
 * else: the last step of filling a place with the person's own details (skill aimeat-package-fill).
 *
 * WHY THIS IS NOT THE ROW DELETE. aimeat_workspace_rows_delete removes any row for good, so an agent
 * needs memory:purge for it, a permission a person gives with a tick of its own. This removes only
 * rows the package wrote and nobody changed: each is found by its id in the install record and
 * deleted only while its content still has the hash the install recorded (set-examples.ts). A row
 * the person wrote, or an example they changed, cannot be reached through here whatever the caller
 * sends, because the caller names no row. So it asks what installing the package asked, packages:write,
 * which the route and the tool check; installing the package again brings the examples back.
 */
export async function clearSetExamples(deps: Deps, caller: Pick<SetRemoveCaller, 'owner'>, setId: string): Promise<SetClearResult> {
    const { storage } = deps;
    const mine = await ownerSetRecords(storage, caller.owner);
    const found = mine.find(m => setIdOf(caller.owner, m.key) === setId);
    if (!found) return { ok: false, status: 404, code: 'NOT_FOUND', message: `No set install "${setId}". aimeat_package_instances lists your owner's set installs with their set_id.` };
    const { key, record } = found;
    let removed = 0;
    for (const [orgKey, made] of Object.entries(record.organisms ?? {})) {
        // A place gone, or one the person no longer runs: its rows are not theirs to delete (F-6fa0a9aa5c).
        if (!(await runsPlace(storage, record.owner, made.id))) continue;
        for (const [wsKey, wsId] of Object.entries(made.workspaces ?? {})) removed += await deleteExamples(deps, record, orgKey, wsKey, made.id, wsId);
    }
    if (removed) emitChange('organisms');
    const state = await readSetState(deps, key, record, []);
    return { ok: true, set_id: setId, removed, examples_left: state.examples_left, fill: state.fill, next_step: state.next_step };
}

/**
 * Remove one of the caller's set installs, or with `dryRun` answer what the removal would take away
 * and what would stay. `setId` is the install's `set_id` (set-view.ts).
 */
export async function removeSetInstall(deps: Deps, caller: SetRemoveCaller, setId: string, opts: { dryRun?: boolean } = {}): Promise<SetRemoveResult> {
    const { storage, config } = deps;
    const mine = await ownerSetRecords(storage, caller.owner);
    const found = mine.find(m => setIdOf(caller.owner, m.key) === setId);
    if (!found) return { ok: false, status: 404, code: 'NOT_FOUND', message: `No set install "${setId}". aimeat_package_instances lists your owner's set installs with their set_id.` };
    const { key, record } = found;
    if (record.running) {
        return { ok: false, status: 409, code: 'SET_INSTALL_IN_PROGRESS', message: 'This set is being installed right now. Wait for that to end, then remove it.' };
    }
    const state: SetInstallState = await readSetState(deps, key, record, await otherRecordsOf(storage, record));
    const plan = state.removal;
    if (opts.dryRun) return { ok: true, dry_run: true, set_id: setId, name: state.install_name ?? state.name, removal: plan };

    // ── Refuse before anything is deleted ────────────────────────────
    const deletesData = plan.example_rows > 0 || plan.workspaces.length > 0 || plan.places.length > 0;
    if (deletesData && !isOwnerInPerson(caller)) {
        const missing = DELETE_WORDS.filter(w => !scopeIsCovered(caller.scopes, w));
        if (missing.length) {
            return {
                ok: false, status: 403, code: 'SCOPE_DENIED',
                message: `Removing this install deletes rows, a workspace or a shared place, which needs ${missing.map(w => `"${w}"`).join(' and ')}, and this session does not have ${missing.length === 1 ? 'it' : 'them'}. Your owner grants it in this agent's permissions, or removes the install on the Packages page. Nothing was removed.`,
                details: { missing },
            };
        }
        const keys = [...plan.places.map(p => `organism.${p.id}.*`), ...state.places.flatMap(p => p.workspaces.filter(w => plan.workspaces.some(x => x.id === w.id)).map(w => `organism.${p.id}.w.${w.id}.*`))];
        const held = await teamDeleteGate(deps, { principal: caller.sub, roles: caller.roles }, keys, `remove the package install ${state.name}`);
        if (held) return { ok: false, status: held.status, code: held.code, message: held.message, details: held.details };
    }
    const instanceIds = new Set(state.packages.map(p => p.instance_id).filter((id): id is string => !!id));
    for (const id of instanceIds) {
        const instance = await storage.getInstance(id);
        if (!instance || instance.owner !== caller.owner) continue;
        const outside = (await dependentsOf(storage, instance)).filter(d => !instanceIds.has(d.id));
        if (outside.length) {
            return {
                ok: false, status: 409, code: 'PACKAGE_NEEDED',
                message: `${outside.map(d => `"${d.label}"`).join(', ')} ${outside.length === 1 ? 'uses' : 'use'} a package of this install, so removing it would stop ${outside.length === 1 ? 'it' : 'them'} working. Remove ${outside.length === 1 ? 'it' : 'them'} first. Nothing was removed.`,
                details: { dependents: outside.map(d => ({ id: d.id, label: d.label, package_group_id: d.packageGroupId })) },
            };
        }
    }

    // ── The packages, then the rows, the workspaces and the places ───
    const removed = { packages: 0, example_rows: 0, workspaces: 0, places: 0 };
    const keptRecords: KeptRecord[] = [];
    for (const id of [...instanceIds].reverse()) {
        const out = await removePackageInstance(deps, caller, id, { removeComponents: true, skipDependents: true });
        if (out.ok) { removed.packages++; keptRecords.push(...out.keptRecords ?? []); }
        else if (out.code !== 'NOT_FOUND') return { ok: false, status: out.status, code: out.code, message: `${out.message} The install is removed in part: remove it again to finish.` };
    }
    const goWs = new Set(plan.workspaces.map(w => w.id));
    const goPlaces = new Set(plan.places.map(p => p.id));
    for (const place of state.places) {
        // A place the person no longer runs keeps everything (set-view.ts removalOf), and is asked again
        // here: the plan was read a moment before.
        if (!place.exists || !place.runs || !(await runsPlace(storage, caller.owner, place.id))) continue;
        for (const ws of place.workspaces) {
            if (!ws.exists || ws.shared) continue;
            // A place that goes whole takes its rows with it; only a workspace that stays is cleaned row by row.
            if (goPlaces.has(place.id)) { removed.example_rows += ws.examples_left; continue; }
            if (goWs.has(ws.id)) {
                await deleteWorkspaceWhole(deps, place.id, ws.id);
                removed.example_rows += ws.examples_left;
                removed.workspaces++;
            } else {
                removed.example_rows += await deleteExamples(deps, record, place.key, ws.key, place.id, ws.id);
            }
        }
        if (!goPlaces.has(place.id)) continue;
        // Customer due diligence records the law keeps outlive the place (services/kyc/store.ts), as on DELETE /v1/organisms/:id.
        if (await retainedUntil(storage, config.nodeId, place.id)) {
            logger.info('set-remove: a place holds records the law keeps, so it stays', { organism: place.id });
            plan.places = plan.places.filter(p => p.id !== place.id);
            plan.kept.push({ place: place.name, place_id: place.id, own_rows: 0, own_records: 0, why: 'own_content' });
            continue;
        }
        // The place goes whole only for one of its owners, as DELETE /v1/organisms/:id asks (the plan
        // planned it only for one, set-view.ts `owns`); asked again, the plan was read a moment before.
        const organism = await storage.getOrganism(place.id);
        if (!organism || !isOrganismOwner(organism, caller.owner)) {
            plan.places = plan.places.filter(p => p.id !== place.id);
            plan.kept.push({ place: place.name, place_id: place.id, own_rows: 0, own_records: 0, why: 'other_members' });
            continue;
        }
        await deleteOrganismRecords(storage, config.nodeId, place.id, config);
        removed.workspaces += place.workspaces.filter(w => w.exists && !w.shared).length;
        removed.places++;
    }
    await storage.deleteMemory(NS_INSTALL_SETS, key);
    emitChange('organisms');
    emitChange('instances');
    emitChange('packages');
    return { ok: true, dry_run: false, set_id: setId, name: state.install_name ?? state.name, removal: plan, removed, ...(keptRecords.length ? { kept_records: keptRecords } : {}) };
}
