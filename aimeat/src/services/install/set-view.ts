/**
 * @file src/services/install/set-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person's own set installs made and how it stands now: each shared place and
 *   workspace an install made, where to open it, how many of its example rows are still examples and
 *   how many rows are the person's own, what to say to one's AI next, and what a removal would take
 *   away. One reader for the Packages page (GET /v1/packages/tab `sets`), the list of a person's
 *   installs (GET /v1/instances `sets`) and chat (aimeat_package_instances `sets`), so all say the same.
 *
 *   NOTHING IS STORED FOR THE STATE. The install record (set-apply.ts AppliedRecord) names the places,
 *   the workspaces and the example rows it wrote. Whether a row is still an example is read from the
 *   row itself each time (set-examples.ts rowHash), so the state cannot drift from the data: a person
 *   who edits a row by hand on the workspace page moves it from "example" to "own" with no other step.
 *
 *   WHAT A REMOVAL TAKES (removalOf). Only what the package brought: the packages of the set, the
 *   example rows that are still examples, a workspace that then holds nothing of the person's, and a
 *   place that then holds no workspace and nobody else. A row the person wrote or changed, a document
 *   or record they wrote, a readme they rewrote, a workspace they added, and a place with another
 *   member are kept, with the place and workspace they are in: nothing of a person's own is deleted
 *   without their word, and their word for it is the delete on the Shared places page. set-remove.ts
 *   carries the plan out.
 * @structure SetSpaceState · SetWorkspaceState · SetPlaceState · SetInstallState · RemovalPlan ·
 *   setIdOf() · ownerSetRecords() · readSetState() · nextStepOf() · ownerSetInstalls() · removalOf()
 * @usage const sets = await ownerSetInstalls({ storage, config }, owner);
 * @version-history
 *   v1.0.3 — 2026-12-20 — nextStepOf: a package that makes no shared place says so; "the places are gone"
 *     only when the install made places and they were deleted.
 *   v1.0.2 — 2026-12-15 — nextStepOf: `none` with nothing written says nothing is written yet and names
 *     the fill skill; it said the place held the owner's own details (ninth walk, 15.12).
 *   v1.0.1 — 2026-12-06 — Comment: GET /v1/set-installs is gone, GET /v1/instances `sets` is the list.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 11).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { NS_INSTALL_SETS } from './set-trust.js';
import { appliedValue, listAppliedSets, type AppliedRecord } from './set-apply.js';
import { rowHash, spaceLabelsOf, type ExampleRows, type SpaceKind } from './set-examples.js';
import { readWorkspaceManifest, readWorkspaceMetaRecord, listOrganismWorkspaceEntries } from '../workspace/meta.js';

/** The skill a person's AI loads to replace the examples with the person's own details. */
export const FILL_SKILL = 'aimeat-package-fill';

export interface SetSpaceState {
    name: string;
    namespace: string;
    kind: SpaceKind;
    /** The space's name per language (en, fi, es), when the workspace's manifest gives one. */
    labels?: Record<string, string>;
    /** Rows in a row space, or records and documents in a memory space. */
    count: number;
    /** A row space's example rows the install wrote, and how many are still as it wrote them. */
    example_rows: number;
    examples_left: number;
}

export interface SetWorkspaceState {
    key: string;
    id: string;
    name: string;
    exists: boolean;
    /** Another set install names the same workspace: it is not this install's alone. */
    shared: boolean;
    spaces: SetSpaceState[];
    example_rows: number;
    examples_left: number;
    /** Rows the person wrote or changed. */
    own_rows: number;
    /** Documents and records the person wrote. */
    own_records: number;
    readme_changed: boolean;
    /** The page that opens it, on this node. */
    open_path: string;
}

export interface SetPlaceState {
    key: string;
    id: string;
    name: string;
    exists: boolean;
    shared: boolean;
    members: number;
    /** Workspaces in the place that this install did not make. */
    other_workspaces: number;
    workspaces: SetWorkspaceState[];
    open_path: string;
}

/** Why something stays after a removal. */
export type KeptWhy = 'own_content' | 'other_workspaces' | 'other_members' | 'other_install';

export interface RemovalPlan {
    /** Installed packages of the set that go, with every part they registered. */
    packages: number;
    /** Example rows that are still examples: they go. */
    example_rows: number;
    /** Workspaces that go whole, because nothing of the person's is in them. */
    workspaces: Array<{ place: string; name: string; id: string }>;
    /** Shared places that go whole. */
    places: Array<{ name: string; id: string }>;
    /** What stays, and why. A workspace line has `workspace`; a place line does not. */
    kept: Array<{ place: string; place_id: string; workspace?: string; workspace_id?: string; own_rows: number; own_records: number; why: KeptWhy }>;
    /** The same, as one sentence a person reads before they press. */
    summary: string;
}

export interface SetInstallState {
    /** The install's id in the routes and the tools: unique among this owner's set installs. */
    set_id: string;
    group_id: string;
    name: string;
    install_name?: string;
    installed_at: string;
    packages: Array<{ group_id: string; instance_id?: string; result: string }>;
    places: SetPlaceState[];
    example_rows: number;
    examples_left: number;
    own_rows: number;
    own_records: number;
    /**
     * `none`: the package brought no example rows. `examples`: every example is as installed and
     * nothing is the person's own. `partly`: some of each. `filled`: no example is left and the
     * person's own content is there. `empty`: no example is left and nothing was written.
     */
    fill: 'none' | 'examples' | 'partly' | 'filled' | 'empty';
    /** What the person's AI does next, in words for the AI. */
    next_step: string;
    removal: RemovalPlan;
}

const prefixOf = (owner: string): string => `install-sets.${owner}.`;

/** The part of a record's key after the owner: what a route and a tool name the install by. */
export const setIdOf = (owner: string, key: string): string => key.slice(prefixOf(owner).length);

/** The owner's own set install records, newest first, each with its key. */
export async function ownerSetRecords(storage: Storage, owner: string): Promise<Array<{ key: string; record: AppliedRecord }>> {
    const rows = await storage.listMemory(NS_INSTALL_SETS, { prefix: prefixOf(owner) });
    const out: Array<{ key: string; record: AppliedRecord }> = [];
    for (const r of rows) {
        const record = appliedValue(r.value);
        // The prefix ends at the owner's dot, and the record names its owner: both must agree.
        if (record && record.owner === owner && r.key.startsWith(prefixOf(owner))) out.push({ key: r.key, record });
    }
    return out.sort((a, b) => b.record.applied_at.localeCompare(a.record.applied_at));
}

type Deps = { storage: Storage; config: AimeatConfig };

async function workspaceState(
    deps: Deps, orgId: string, wsKey: string, wsId: string, refs: ExampleRows | undefined, readmeHash: string | undefined, shared: boolean, registryName: string | undefined,
): Promise<SetWorkspaceState> {
    const { storage, config } = deps;
    const open_path = `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}&ws=${encodeURIComponent(wsId)}`;
    const manifest = await readWorkspaceManifest(storage, orgId, wsId, config.nodeId);
    const written = Object.values(refs ?? {}).reduce((n, list) => n + list.length, 0);
    if (!manifest) {
        return { key: wsKey, id: wsId, name: registryName ?? wsKey, exists: false, shared, spaces: [], example_rows: written, examples_left: 0, own_rows: 0, own_records: 0, readme_changed: false, open_path };
    }
    const stats = new Map((await storage.workspaceRowStats(orgId, wsId)).map(s => [s.namespace, s.rows]));
    const prefix = `organism.${orgId}.w.${wsId}.`;
    const { items } = await storage.listAllMemory({ prefix, limit: 2000, excludeVersionRows: true });
    const types = (Array.isArray(manifest.objectTypes) ? manifest.objectTypes : []) as Array<Record<string, unknown>>;
    const spaces: SetSpaceState[] = [];
    for (const t of types) {
        const name = typeof t.name === 'string' ? t.name : '';
        const namespace = typeof t.namespace === 'string' ? t.namespace : name;
        if (!namespace) continue;
        const found = spaceLabelsOf(manifest, name);
        const labels = found ? { labels: found } : {};
        if (t.backing === 'rows') {
            const mine = refs?.[namespace] ?? [];
            let left = 0;
            if (mine.length) {
                const byId = new Map(mine.map(r => [r.id, r.hash]));
                for (const row of await storage.getWorkspaceRowsByIds(orgId, wsId, namespace, mine.map(r => r.id))) {
                    if (byId.get(row.rowId) === rowHash(row.body)) left++;
                }
            }
            spaces.push({ name: name || namespace, namespace, kind: 'rows', ...labels, count: stats.get(namespace) ?? 0, example_rows: mine.length, examples_left: left });
        } else {
            // One record or document is a family of keys (<id>, <id>.draft, <id>.latest): count the ids.
            const ids = new Set<string>();
            for (const rec of items) {
                if (rec.key.startsWith(`${prefix}${namespace}.`)) ids.add(rec.key.slice(prefix.length + namespace.length + 1).split('.')[0]);
            }
            spaces.push({ name: name || namespace, namespace, kind: (t.mode === 'document' || t.kind === 'document') ? 'documents' : 'records', ...labels, count: ids.size, example_rows: 0, examples_left: 0 });
        }
    }
    const readme = readmeHash ? await readWorkspaceMetaRecord(storage, orgId, wsId, 'meta.readme', config.nodeId) : null;
    const rowSpaces = spaces.filter(s => s.kind === 'rows');
    const examplesLeft = rowSpaces.reduce((n, s) => n + s.examples_left, 0);
    return {
        key: wsKey, id: wsId, name: registryName ?? String((manifest as { name?: unknown }).name ?? wsKey), exists: true, shared, spaces,
        example_rows: written, examples_left: examplesLeft,
        own_rows: rowSpaces.reduce((n, s) => n + s.count, 0) - examplesLeft,
        own_records: spaces.filter(s => s.kind !== 'rows').reduce((n, s) => n + s.count, 0),
        readme_changed: !!readmeHash && !!readme && rowHash(readme.value) !== readmeHash,
        open_path,
    };
}

/** One install as it stands now, read from the places themselves. `others`: every other set install's record on the node. */
export async function readSetState(deps: Deps, key: string, record: AppliedRecord, others: AppliedRecord[]): Promise<SetInstallState> {
    const { storage } = deps;
    const otherOrgs = new Set<string>();
    const otherWs = new Set<string>();
    for (const o of others) {
        for (const made of Object.values(o.organisms ?? {})) {
            otherOrgs.add(made.id);
            for (const ws of Object.values(made.workspaces ?? {})) otherWs.add(`${made.id}/${ws}`);
        }
    }
    const places: SetPlaceState[] = [];
    for (const [orgKey, made] of Object.entries(record.organisms ?? {})) {
        const organism = await storage.getOrganism(made.id);
        const registry = organism ? await listOrganismWorkspaceEntries(storage, made.id) : [];
        const nameOf = new Map(registry.map(w => [w.id, w.name]));
        const mine = new Set(Object.values(made.workspaces ?? {}));
        const workspaces: SetWorkspaceState[] = [];
        for (const [wsKey, wsId] of Object.entries(made.workspaces ?? {})) {
            const at = `${orgKey}/${wsKey}`;
            workspaces.push(organism
                ? await workspaceState(deps, made.id, wsKey, wsId, record.example_rows?.[at], record.readmes?.[at], otherWs.has(`${made.id}/${wsId}`), nameOf.get(wsId))
                : { key: wsKey, id: wsId, name: wsKey, exists: false, shared: false, spaces: [], example_rows: 0, examples_left: 0, own_rows: 0, own_records: 0, readme_changed: false, open_path: '' });
        }
        places.push({
            key: orgKey, id: made.id, name: organism?.name ?? orgKey, exists: !!organism, shared: otherOrgs.has(made.id),
            members: organism?.members?.length ?? 0,
            other_workspaces: registry.filter(w => !mine.has(w.id)).length,
            workspaces,
            open_path: `/v1/profile?tab=organisms&org=${encodeURIComponent(made.id)}`,
        });
    }
    const all = places.flatMap(p => p.workspaces).filter(w => w.exists);
    const written = all.reduce((n, w) => n + w.example_rows, 0);
    const left = all.reduce((n, w) => n + w.examples_left, 0);
    const ownRows = all.reduce((n, w) => n + w.own_rows, 0);
    const ownRecords = all.reduce((n, w) => n + w.own_records, 0);
    const own = ownRows + ownRecords;
    const fill: SetInstallState['fill'] = written === 0 ? 'none' : left === written && own === 0 ? 'examples' : left > 0 ? 'partly' : own > 0 ? 'filled' : 'empty';
    const state: Omit<SetInstallState, 'removal'> = {
        set_id: setIdOf(record.owner, key), group_id: record.bundle.group_id, name: record.bundle.name,
        ...(record.install_name ? { install_name: record.install_name } : {}),
        installed_at: record.created_at,
        packages: Object.values(record.packages ?? {}).map(p => ({ group_id: p.group_id, ...(p.instance_id ? { instance_id: p.instance_id } : {}), result: p.result })),
        places, example_rows: written, examples_left: left, own_rows: ownRows, own_records: ownRecords, fill,
        next_step: nextStepOf(fill, left, own, places),
    };
    return { ...state, removal: removalOf(state) };
}

/** What the person's AI does next, from the fill state and what is written (`own`: rows and records). */
export function nextStepOf(fill: SetInstallState['fill'], left: number, own: number, places: SetPlaceState[]): string {
    // Two cases that look the same in `places`: a package that makes no shared place at all (the list
    // is empty), and one whose places were made and then deleted (every entry has exists: false). Only
    // the second is gone. A chat told "gone" for the first took the install as broken (Tuki, 13.12).
    if (places.length === 0) {
        return 'This package makes no shared place or workspace when it is installed, so there is none to show here. That is how the package is built, not a fault. '
            + 'What it installed is listed in `packages`. Load the package\'s own skill (aimeat_skill_list) for what to do next.';
    }
    const where = places.filter(p => p.exists).map(p => `"${p.name}"`).join(', ');
    if (!where) return 'The places this install made are gone. Remove the install, or install the package again.';
    if (fill === 'examples' || fill === 'partly') {
        return `${left} example row${left === 1 ? ' is' : 's are'} still in ${where}. Load the skill ${FILL_SKILL} (aimeat_skill_get) and replace them with your owner's own details.`;
    }
    if (fill === 'empty') return `The examples are gone and nothing is written yet in ${where}. Load the skill ${FILL_SKILL} (aimeat_skill_get) and write your owner's own details.`;
    // A package with no example rows and nothing written yet: a fresh install, not a filled one.
    if (fill === 'none' && own === 0) return `Nothing is written yet in ${where}. Load the skill ${FILL_SKILL} (aimeat_skill_get) and write your owner's own details.`;
    return `${where} holds your owner's own details. Keep it current through the workspace tools.`;
}

/** What removing this install takes away and what stays, from its state alone (the file header has the rule). */
export function removalOf(state: Omit<SetInstallState, 'removal'>): RemovalPlan {
    const plan: RemovalPlan = { packages: state.packages.filter(p => p.instance_id).length, example_rows: 0, workspaces: [], places: [], kept: [], summary: '' };
    for (const place of state.places) {
        if (!place.exists) continue;
        let leftInPlace = place.other_workspaces;
        let ownRows = 0;
        let ownRecords = 0;
        for (const ws of place.workspaces) {
            if (!ws.exists) continue;
            if (ws.shared) {
                leftInPlace++;
                plan.kept.push({ place: place.name, place_id: place.id, workspace: ws.name, workspace_id: ws.id, own_rows: ws.own_rows, own_records: ws.own_records, why: 'other_install' });
                continue;
            }
            plan.example_rows += ws.examples_left;
            if (ws.own_rows + ws.own_records > 0 || ws.readme_changed) {
                leftInPlace++;
                ownRows += ws.own_rows;
                ownRecords += ws.own_records;
                plan.kept.push({ place: place.name, place_id: place.id, workspace: ws.name, workspace_id: ws.id, own_rows: ws.own_rows, own_records: ws.own_records, why: 'own_content' });
            } else {
                plan.workspaces.push({ place: place.name, name: ws.name, id: ws.id });
            }
        }
        const why: KeptWhy | null = place.shared ? 'other_install' : ownRows + ownRecords > 0 ? 'own_content' : leftInPlace > 0 ? 'other_workspaces' : place.members > 1 ? 'other_members' : null;
        if (why) plan.kept.push({ place: place.name, place_id: place.id, own_rows: ownRows, own_records: ownRecords, why });
        else plan.places.push({ name: place.name, id: place.id });
    }
    plan.summary = summaryOf(plan);
    return plan;
}

const n = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

function summaryOf(plan: RemovalPlan): string {
    const goes: string[] = [];
    if (plan.packages) goes.push(n(plan.packages, 'installed package with its parts', 'installed packages with their parts'));
    if (plan.example_rows) goes.push(n(plan.example_rows, 'example row', 'example rows'));
    if (plan.workspaces.length) goes.push(`the ${plan.workspaces.length === 1 ? 'workspace' : 'workspaces'} ${plan.workspaces.map(w => `"${w.name}"`).join(', ')}`);
    if (plan.places.length) goes.push(`the shared ${plan.places.length === 1 ? 'place' : 'places'} ${plan.places.map(p => `"${p.name}"`).join(', ')}`);
    const keptPlaces = plan.kept.filter(k => !k.workspace);
    const stays = keptPlaces.map(k => {
        const what = [k.own_rows ? n(k.own_rows, 'row', 'rows') : '', k.own_records ? n(k.own_records, 'document or record', 'documents or records') : ''].filter(Boolean).join(' and ');
        if (k.why === 'own_content') return `"${k.place}" stays with ${what || 'what you changed'} of your own`;
        if (k.why === 'other_members') return `"${k.place}" stays, because other people are members of it`;
        if (k.why === 'other_install') return `"${k.place}" stays, because another install uses it`;
        return `"${k.place}" stays, because it has workspaces this package did not make`;
    });
    const listed = goes.length > 1 ? `${goes.slice(0, -1).join(', ')} and ${goes[goes.length - 1]}` : goes[0];
    const first = goes.length ? `Removing takes away ${listed}.` : 'Removing takes nothing away but the install itself.';
    const second = stays.length ? ` ${stays.join('; ')}. It is then yours alone: delete it on the Shared places page when you no longer want it.` : '';
    return first + second;
}

/** Every set install of one owner as it stands now, newest first. */
export async function ownerSetInstalls(deps: Deps, owner: string): Promise<SetInstallState[]> {
    const mine = await ownerSetRecords(deps.storage, owner);
    if (mine.length === 0) return [];
    const all = await listAppliedSets(deps.storage);
    const out: SetInstallState[] = [];
    for (const { key, record } of mine) {
        // Every record but this one: another install of the same owner counts as another install too.
        const others = all.filter(o => !(o.owner === record.owner && o.created_at === record.created_at && o.bundle.local_group_id === record.bundle.local_group_id && (o.install_name ?? '') === (record.install_name ?? '')));
        out.push(await readSetState(deps, key, record, others));
    }
    return out;
}
