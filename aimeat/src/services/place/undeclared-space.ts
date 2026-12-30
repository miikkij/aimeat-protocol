/**
 * @file undeclared-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a record key names a space that the workspace has not declared, and the
 *     refusal for it.
 * @structure WriteObjectType · WorkspaceCoordinate · PublishObjectType · UndeclaredSpaceAudience · Unde
 * @usage import { WriteObjectType } from '../place/undeclared-space.js';
 * @version-history
 *   2026-12-30 — readPublishSpace reads every copy people and agents hold, by its exact key
 *     (manifest-copies.ts; security review portion 98).
 *   v1.0.0 — 2026-12-27 — Moved from workspace/write-items.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { isMemoryBackedSpace, workspaceMetaReader } from './meta-read.js';
import { parseWorkspaceRecordKey } from './write-guards.js';
import { declaredNamespaceOf } from './record-key.js';
import { manifestCopies, manifestSpaces } from './manifest-copies.js';

/** An objectType as the manifest declares it (only the fields a write needs). */
export interface WriteObjectType {
    name?: string;
    namespace?: string;
    mode?: string;
    kind?: string;
    backing?: string;
}

/** Which workspace a refusal is about, so its repair can name the exact route to call. */
export interface WorkspaceCoordinate {
    organismId: string;
    ws: string;
}

/** A space's manifest entry as a publish reads it: the retention and write-guard flags beside the name. */
export interface PublishObjectType extends WriteObjectType {
    versioned?: boolean;
    create_only?: boolean;
    requires_expected_version?: boolean;
    maxVersions?: number;
}

/**
 * Who will read a refusal, which decides how much of the manifest it may show.
 *   - 'member': a member, an agent or an app grant that passed the organism access rule, and so may
 *     read the manifest. Told the namespace, the declared spaces and how to declare one.
 *   - 'writer': an ecosystem app, which may hold a write area without the read area the manifest
 *     needs (services/ecosystem-record/access.ts). Told the namespace and how to declare it, not what is declared.
 *   - 'public': an anonymous submitter (public intake), who is told nothing about the workspace.
 */
export type UndeclaredSpaceAudience = 'member' | 'writer' | 'public';

/**
 * The refusal for a workspace record whose space the manifest does not declare. Its status and code
 * are what every door sends; `details` carries the same facts as fields a program can act on.
 * A type alias rather than an interface, so it is assignable to a door's `Record<string, unknown>`.
 */
export type UndeclaredSpaceRefusal = {
    ok: false;
    status: 422;
    code: 'UNDECLARED_SPACE';
    message: string;
    details: {
        namespace?: string;
        declared_spaces?: Array<{ name: string; namespace: string }>;
        backing?: string;
        how_to_fix: string;
    };
};

export interface UndeclaredSpaceContext extends WorkspaceCoordinate {
    /** Match a space by NAME as well as by namespace. Only a caller that names a space (the workspace
     *  write tools) sets this: a key carries a namespace, and a space whose name happens to equal it
     *  is not the namespace a workspace read lists. */
    acceptName?: boolean;
    audience?: UndeclaredSpaceAudience;
    /** Which item of a batch this is. */
    at?: string;
}

/**
 * Not a space at all: the workspace's own configuration (`meta.*`: manifest, readme, sections,
 * intake forms, comments), the skills published into it (`skills.{name}.manifest | .versions.{semver}
 * | .files.{path}`) and access requests (`access.request.{owner}`). The node writes these under the
 * workspace root and no manifest declares them. They must be named here rather than left to the key
 * parser: a skill file called `notes.draft`, or one under `refs.version.3`, has exactly the shape
 * parseWorkspaceRecordKey reads as a workspace record, and would be refused as one.
 */
export function isPlatformWorkspaceNamespace(namespace: string): boolean {
    const head = namespace.split('.')[0];
    return head === 'meta' || head === 'skills' || head === 'access';
}

/**
 * THE DECISION. Decided by the developer on 2026-09-13: a workspace record written or published into
 * a space the workspace manifest does not declare is refused, 422 UNDECLARED_SPACE, before anything is
 * written. Returns null when a memory-backed space declares `space`, and the refusal otherwise.
 *
 * Why refuse rather than store: a workspace read builds its spaces from the manifest, so such a record
 * is stored and listed by nothing. Every door but one answered that write with success, and a
 * production CRM wrote four such spaces for a month before anyone saw the tab was empty.
 *
 * A space declared with a backing whose data lives elsewhere (tasks, rows) is refused too, with the
 * way to reach that data instead. A workspace with no manifest declares nothing and is refused the
 * same way. Pure: the caller reads the manifest (readPublishSpace, or its own copy) and passes the
 * objectTypes of every copy it holds.
 */
export function undeclaredSpaceRefusal(
    space: string, objectTypes: WriteObjectType[], ctx: UndeclaredSpaceContext,
): UndeclaredSpaceRefusal | null {
    const types = (objectTypes ?? []).filter((o): o is WriteObjectType => !!o && typeof o === 'object');
    const matches = (o: WriteObjectType) => o.namespace === space || (ctx.acceptName === true && !!o.name && o.name === space);
    if (types.some(o => matches(o) && !!o.namespace && isMemoryBackedSpace(o))) return null;

    const at = ctx.at ? `${ctx.at}: ` : '';
    const audience = ctx.audience ?? 'member';
    const refusal = (message: string, details: UndeclaredSpaceRefusal['details']): UndeclaredSpaceRefusal =>
        ({ ok: false, status: 422, code: 'UNDECLARED_SPACE', message: at + message, details });

    if (audience === 'public') {
        const how = 'Tell whoever runs this form or workspace: its destination has to be declared as a space in the workspace before anything can be saved there.';
        return refusal(`Nothing was saved: the destination is not a space its workspace declares, so the record could never be listed. ${how}`, { how_to_fix: how });
    }

    const declareRoute = `PUT /v1/organisms/${ctx.organismId}/workspace?ws=${ctx.ws} with { add_object_types: [{ name, namespace, mode }], schemas }, or aimeat_workspace_update { organism_id, ws, add_spaces, schemas }`;
    const declareWho = 'Only the workspace creator or an organism admin may: a plain member is answered 403 NOT_CREATOR, and any other answer is a failure to show someone who can act. A member holding the contributor role adds the space with aimeat_workspace_space_add or POST /v1/organisms/{id}/workspace/spaces instead, where the workspace\'s rule decides whether it takes effect at once or waits for an approval.';

    const other = types.find(o => matches(o) && !isMemoryBackedSpace(o));
    if (other && audience === 'member') {
        const label = `"${other.name || space}"${other.namespace && other.namespace !== (other.name || space) ? ` (${other.namespace})` : ''}`;
        const how = other.backing === 'tasks'
            ? 'Create tasks with the task tools (aimeat_task_create) instead of writing workspace records.'
            : other.backing === 'rows'
                ? `Append rows with aimeat_workspace_rows_append or POST /v1/organisms/${ctx.organismId}/workspace/rows/${other.name || space}?ws=${ctx.ws} instead.`
                : 'Update the space to backing \'memory\' (aimeat_workspace_update); files and knowledge packages attach through workspace Sources or embedded document images.';
        return refusal(
            `Nothing was written: space ${label} has backing '${other.backing}', so its data is not stored in workspace records and no workspace read would list this one. ${how}`,
            { namespace: other.namespace ?? space, backing: String(other.backing), how_to_fix: how },
        );
    }

    const declared = types
        .filter(o => typeof o.namespace === 'string' && !!o.namespace && isMemoryBackedSpace(o))
        .map(o => ({ name: o.name || (o.namespace as string), namespace: o.namespace as string }));
    // The caller named a declared space by its NAME where a namespace is required (a memory key).
    // Say so first: "declares no space notes" beside a list that shows notes reads as a node fault.
    const byName = audience === 'member' ? declared.find(d => d.name === space && d.namespace !== space) : undefined;
    if (byName) {
        const how = `Use the namespace ${byName.namespace}: a memory key and a workspace record key contain the namespace, not the space's name.`;
        return refusal(`Nothing was written: "${space}" is the name of a space in workspace ${ctx.ws}, and its namespace is ${byName.namespace}. ${how}`, { namespace: space, declared_spaces: declared, how_to_fix: how });
    }
    const how = `Declare the space, then write again: ${declareRoute}. ${declareWho}`;
    const head = `Nothing was written: the manifest of workspace ${ctx.ws} declares no space "${space}" that holds workspace records, and a workspace read lists only the spaces its manifest declares.`;
    if (audience === 'writer') {
        return refusal(`${head} Ask the workspace creator or an organism admin to declare it: ${declareRoute}.`, { namespace: space, how_to_fix: how });
    }
    const list = declared.length
        ? declared.map(d => d.name === d.namespace ? d.namespace : `${d.name} (${d.namespace})`).join(', ')
        : 'none (a workspace without a manifest declares nothing, so check the ws id)';
    return refusal(
        `${head} Declared: ${list}. A workspace keeps the spaces it was created with, so one made from an older version of an app's manifest lacks the newer ones. ${how} Read the manifest back afterwards and compare its objectTypes with the ones the app ships.`,
        { namespace: space, declared_spaces: declared, how_to_fix: how },
    );
}

/**
 * Read the manifest entry a publish into `namespace` needs, and the UNDECLARED_SPACE refusal.
 *
 * `ot` is the space as the copy of the manifest that counts declares it (services/workspace/meta.ts:
 * the workspace creator's, then an organism manager's), live copies before archived ones. It carries
 * the space's own settings, whether history is kept, how much, and the batch publish's write guards,
 * so the first copy the scan returned let a member's own copy set them. It is read only when the
 * caller passes `nodeId`; a caller that wants the refusal alone does not. The decision reads EVERY
 * copy, archived ones included: a key is unique per owner, so a workspace can hold more than one
 * manifest, and a space any of them declares is declared. An archived workspace is refused by the
 * archive guard, which the doors run separately and which says so; without the archived copies it
 * would be refused here as having no manifest, which is not true. The organism root (no `ws`) has no
 * workspace manifest and is not refused, except for a namespace under `w.`: that names a record of a
 * workspace (organism.<id>.w.<ws>.…) without its ws, and the doors run their workspace read, write
 * and fence checks only when ws is given (secaudit 2026-10-31 inv-06).
 */
export async function readPublishSpace(
    storage: Storage, organismId: string, ws: string | undefined, given: string,
    opts?: { audience?: UndeclaredSpaceAudience; nodeId?: string; parsedFromKey?: boolean },
): Promise<{ ot: PublishObjectType | undefined; refusal: UndeclaredSpaceRefusal | null }> {
    let namespace = given;
    if (!ws && (namespace === 'w' || namespace.startsWith('w.'))) {
        const how = 'Name the workspace in ws and the space in namespace, for example ws: "<workspace id>", namespace: "shared.notes".';
        return { ot: undefined, refusal: { ok: false, status: 422, code: 'UNDECLARED_SPACE',
            message: `Nothing was changed: "${namespace}" is a workspace's record, not a space of the organism. ${how}`,
            details: { namespace, how_to_fix: how } } };
    }
    const mkey = `${ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`}.meta.manifest`;
    const copies = await manifestCopies(storage, mkey, { archived: 'include' });
    const typesOf = (r: MemoryRecord | null | undefined): PublishObjectType[] => manifestSpaces<PublishObjectType>(r?.value);
    // A namespace parsed out of a key (parseWorkspaceRecordKey takes the last part before the role as
    // the id) holds the first parts of an id with a dot in it: `logs.e1` for the record `e1.2` of
    // `logs`. The space is then the longest declared namespace it continues, as the write guard reads
    // it (secaudit2026oct31w2 round 10b, dotted record ids).
    if (opts?.parsedFromKey) {
        const declared = copies.flatMap(typesOf).map(o => o?.namespace).filter((n): n is string => typeof n === 'string' && !!n);
        namespace = declaredNamespaceOf(namespace, declared) ?? namespace;
    }
    const live = copies.filter(r => !r.archived);
    const counted = !ws ? (live[0] ?? copies[0])
        : opts?.nodeId ? await workspaceMetaReader(storage, organismId, opts.nodeId).pick(ws, 'meta.manifest', live.length ? live : copies)
        : null;
    const ot = typesOf(counted).find(o => o?.namespace === namespace);
    const refusal = ws && !isPlatformWorkspaceNamespace(namespace)
        ? undeclaredSpaceRefusal(namespace, copies.flatMap(typesOf), { organismId, ws, audience: opts?.audience })
        : null;
    return { ot, refusal };
}

/**
 * The UNDECLARED_SPACE refusal for a memory key, when it is a workspace record
 * (`organism.{org}.w.{ws}.{namespace}.{id}.draft|latest|version.N`) in a space the manifest does not
 * declare; null for every other key. What the memory doors call before they write.
 */
export async function undeclaredSpaceForKey(
    storage: Storage, key: string, opts?: { audience?: UndeclaredSpaceAudience },
): Promise<UndeclaredSpaceRefusal | null> {
    const parts = parseWorkspaceRecordKey(key);
    if (!parts) return null;
    return (await readPublishSpace(storage, parts.organismId, parts.ws, parts.namespace, { ...opts, parsedFromKey: true })).refusal;
}
