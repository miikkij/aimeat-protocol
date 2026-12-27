/**
 * @file src/services/extension/internal/workspace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.workspace`: an organism workspace, reachable from inside the extension sandbox
 *   AS THE CALLER. Before this, a sandboxed script could reach its own `ext:` namespace and the
 *   outside internet, and nothing in between: an app tool that resolved to an extension ran as the
 *   caller (the caller's token travels to POST /v1/ext/:name/:action) and still could not read or
 *   write one workspace record on that caller's behalf, because `ctx.memory` is fenced to `ext:`
 *   and `ctx.fetch` cannot reach the node. A claims board, an incident log or a hand-off document
 *   the members share could therefore not be kept by the extension that gates it.
 *
 *   ONE IMPLEMENTATION. Every call here runs the same function the MCP tool runs
 *   (services/workspace/tool-ops.ts: aimeat_workspace_read, _write, _publish), with the caller
 *   resolved the way those tools resolve it. Membership, the organism namespace rule, schema
 *   validation, the archive flags, the memory ceilings, provenance, the publish gate: none of it is
 *   restated here, and a refusal reaches the script as a thrown `CODE: message` with the service's
 *   own words. There is no loopback HTTP call and no `storage.*` access in this file.
 *
 *   THE GUARDS, all of them, in the order they apply:
 *     1. The manifest declares it (`workspace: { read, write, structure }`), validated on install and stored
 *        as `config.__workspace`, a key a manifest's own `config:` cannot set. Undeclared means
 *        `ctx.workspace` is undefined; read-only means the writers throw PERMISSION. Without
 *        `structure`, createWorkspace and addSpace are absent.
 *     2. There is a real caller. A scheduled run and a workflow step have nobody present, so those
 *        code paths attach only the two row calls (extension-workspace-rows.ts), and only
 *        when the manifest declares `workspace.rows`.
 *
 *   THE ROW CALLS ARE THE EXCEPTION TO "AS THE CALLER". appendRows and readRows take the row
 *   service's extension path on every code path: the space names the extension
 *   (`objectTypes[].extensions`, as installer/name), the manifest declares `workspace.rows`, and the INSTALLER is an
 *   active member. The organism's naming is the grant, it opens one space and nothing else, and the
 *   caller of the action is not consulted, so an extension whose action is public decides itself
 *   (from ctx.caller) whose calls may append.
 *     3. The caller's own authority. An owner session may. An agent, app-grant or ecosystem token
 *        holds `memory:write` to write or publish, `memory:delete` to put records in the bin
 *        (deleteRecords) and `organism:read` to read — the words the
 *        REST routes and aimeat_workspace_write enforce for the same acts — and the test is the
 *        same scopeIsCovered() requireScope asks, so a wildcard is read the same way on this door.
 *        createWorkspace and addSpace ask `organism:write`, as their two routes do.
 *     4. Every call counts against the sandbox's maxApiCalls, like a fetch (extension-runtime.ts).
 *     5. A written record carries provenance: level 'ai-generated', method 'fully-generated', the
 *        pipeline `ext.<name>.<action>` naming the extension, stamped by the NODE (it ran the
 *        script) rather than declared by the caller, so no provenance:write is asked of a token
 *        that only holds memory:write. EXCEPT a person's own call to an extension that can reach
 *        no model (neither the `ai` nor the `network` capability): the script only arranged what
 *        the person typed, so the record is the person's own write, as aimeat_workspace_write by
 *        that person would be, and carries no AI record. An agent's, an ecosystem app's and every
 *        model-reaching extension's writes keep the node's stamp.
 * @structure
 *   - workspaceDeclarationOf() — the manifest's declaration, read from the record
 *   - buildExtensionWorkspace() — the capability plus a recorder of the last refusal
 *   - buildStructureCalls() — createWorkspace and addSpace (manifest workspace.structure)
 *   - attachExtensionWorkspace() — what a road passes to buildExtensionCtx, or nothing
 *   - workspaceRefusalFor() — turn a script's thrown refusal back into the service's status and code
 * @usage
 *   const wsCap = attachExtensionWorkspace({ config, storage, ext, actionId, caller: { gaii, owner, roles, scopes } });
 *   const ctx = buildExtensionCtx({ …, workspace: wsCap.workspace });
 *   … catch (err) { const r = workspaceRefusalFor(err, wsCap); if (r) res.status(r.status).json(error(…, r.code, r.message)); }
 * @version-history
 *   2026-12-26 — createWorkspace answers 413 QUOTA_EXCEEDED where the organism has no room for a schema lock
 *     (security review portion 72, F-7e4aeccbbb).
 *   v1.9.0 — 2026-12-14 — createWorkspace and addSpace (manifest `workspace.structure`), as the
 *     caller, through the functions the REST routes and the MCP tools run. A setup extension in a
 *     package handed the chat a create or update call to run instead.
 *   2026-11-08 — archiveRecords hands archiveRecordsBatchOp the config, for the archived-key ceiling
 *     (secaudit2026nov08b round 15b).
 *   v1.8.0 — 2026-11-08 — `trail`: get() and the row calls record the label addresses of what they
 *     returned, so a package the run publishes keeps those labels (secaudit2026nov08b round 15,
 *     datapackage/ext-capability:publish-drops-label-source-of-run-reads).
 *   v1.7.0 — 2026-10-18 — A person's own call to an extension that can reach no model writes the
 *     person's text, without the node's AI stamp (guard 5). A client typed "Toimii!!" into an app
 *     and the record said AI had produced it and nobody had read it
 *     (wish-ihmisen-laajennuksen-kautta-kirjoittama-teksti-ei-ole-teko-l).
 *   v1.6.1 — 2026-10-13 — The capability hands the caller's scopes to the fenced-space rule on every
 *     operation: a session that covers organism:direct writes a record space that names extensions
 *     directly, also through an extension the space does not name (ruled by the developer on
 *     2026-10-13).
 *   v1.6.0 — 2026-10-13 — Every operation the capability makes (write, writeDoc, publish,
 *     publishRecords, deleteRecords, archiveRecords) carries the extension's marker,
 *     `installer/name`: a record space that names extensions takes an agent's write only through
 *     one of them (services/place/fenced-space.ts, ruled by the developer on 2026-10-13, after an agent
 *     wrote records into an app's spaces with the plain write tool, past the app's own tool).
 *   v1.5.0 — 2026-10-12 — deleteRecords puts the records in the bin and asks memory:delete of a token,
 *     as the batch route does now (ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan,
 *     item 9); it asked memory:purge.
 *   v1.4.0 — 2026-10-09 — archiveRecords: up to 500 records of one space archived in one host call,
 *     through services/archive/archive.ts archiveRecordsBatchOp, under the archive route's rule (organism:write
 *     of a token, creator or admin of the organism). For Lifecycle Central's closed claims.
 *   v1.3.0 — 2026-10-08 — appendRows and readRows (manifest workspace.rows), through the row
 *     service's extension path, built in extension-workspace-rows.ts, which also gives a schedule or
 *     a workflow step those two calls and nothing else (its own module, at the import cycle
 *     extension-system-run.ts would otherwise close). For the aimeat-soc alert ingest.
 *   v1.2.0 — 2026-10-06 — publishRecords and deleteRecords: a batch in ONE host call, through
 *     services/workspace-tool-ops.ts, the functions the two batch routes run. 500 records were 1000
 *     calls through write() + publish() and could not fit the 500-call ceiling. A token needs
 *     memory:write to publish the batch and memory:purge to delete it, as on the routes.
 *   v1.1.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.1.0 — 2026-09-29 — index and get pass the caller's classification reader to readWorkspaceOp
 *     (TARGET-082).
 *   v1.0.0 — 2026-09-05 — Initial: the gap the Coding Central app tools (claim_open, claim_release,
 *     incident_open, board_read, …) could not be built across.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, ExtensionRecord } from '../../../storage/interface.js';
import type { ExtensionCtx } from '../runtime.js';
import { scopeIsCovered } from '../../../utils/scope-coverage.js';
import { isOwnerInPerson } from '../../../utils/gaii.js';
import { readerForCaller } from '../../classification/reader.js';
import { workspaceDeclarationOf, type WorkspaceDeclaration } from '../workspace-declaration.js';
import {
    workspaceCallerOf, readWorkspaceOp, writeWorkspaceDraftsOp, publishWorkspaceOp,
    publishRecordsBatchOp, deleteRecordsBatchOp,
    type WorkspaceOpRefusal, type WorkspaceOpsCaller,
} from '../../workspace/tool-ops.js';
import { buildRowCalls, type ExtensionWorkspaceRefusal } from './workspace-rows.js';
import { archiveRecordsBatchOp } from '../../archive/archive.js';
import { extensionMarker, fencedSpaceRefusal } from '../../place/fenced-space.js';
import { emitChange, emitWorkspaceChange } from '../../event-bus.js';
import { isNonHumanPrincipal } from '../../ai-provenance/provenance.js';
import { capabilitiesOfRecord } from '../../extension-record/capability-declaration.js';
import { tracedReader, type LabelTrail } from '../../datapackage/label-trail.js';
import type { WorkspaceCreateSpec } from '../../extension-record/ctx-contract.js';
import { organismMemberGate } from '../../organism-read/member.js';
import { provisionWorkspace, registerEmptyWorkspace, WorkspaceProvisionError } from '../../workspace/provision.js';
import { WorkspaceMetaError } from '../../workspace/meta.js';
import { addWorkspaceSpaces, isRefusal as isChangeRefusal } from '../../workspace/member-changes.js';
import { updateOrganismStructure } from '../../structure/snapshot.js';
import { logger } from '../../../utils/logger.js';

// The declaration itself (WorkspaceDeclaration, WORKSPACE_DECLARATION_KEY, workspaceDeclarationOf)
// is the leaf module extension-workspace-declaration.ts, so the manifest builder and the CRUD
// routes can read it without importing the whole sandbox binding. Re-exported for callers here.
export { WORKSPACE_DECLARATION_KEY, workspaceDeclarationOf, type WorkspaceDeclaration } from '../workspace-declaration.js';

/** The scope an agent, app-grant or ecosystem token needs to WRITE or PUBLISH a workspace record:
 *  the word aimeat_workspace_write, aimeat_workspace_publish and the REST draft routes enforce. */
export const WORKSPACE_WRITE_SCOPE = 'memory:write';
/** The scope such a token needs to READ a workspace: what GET /v1/organisms/:id/workspace asks. */
export const WORKSPACE_READ_SCOPE = 'organism:read';
/** The scope such a token needs to DELETE records (deleteRecords puts them in the bin): what
 *  POST /v1/organisms/:id/workspace/records/delete asks since 2026-10-12 (memory:purge before). */
export const WORKSPACE_DELETE_SCOPE = 'memory:delete';
/** The scope such a token needs to ARCHIVE records (archiveRecords): what
 *  POST /v1/organisms/:id/archive asks. */
export const WORKSPACE_ARCHIVE_SCOPE = 'organism:write';
/** The scope such a token needs to CREATE a workspace or ADD a space (createWorkspace, addSpace):
 *  what POST /v1/organisms/:id/workspaces and POST /v1/organisms/:id/workspace/spaces ask. */
export const WORKSPACE_STRUCTURE_SCOPE = 'organism:write';

/** A refusal the capability made, kept so the road can answer with the service's status and code
 *  rather than a generic EXTENSION_ERROR 500. Declared in extension-workspace-rows.ts. */
export type { ExtensionWorkspaceRefusal } from './workspace-rows.js';

export interface ExtensionWorkspaceDeps {
    config: AimeatConfig;
    storage: Storage;
    extName: string;
    actionId: string;
    declaration: WorkspaceDeclaration;
    /** The extension's installer (bare name): whose membership the row calls stand on. */
    installer: string;
    /** Who invoked the action: the resolved principal, the bare owner name, the session's roles
     *  and scopes. The scopes decide the authority question for anything that is not an owner. */
    caller: { gaii: string; owner: string; roles: string[]; scopes: string[] };
    /** The extension holds the `ai` or the `network` capability, so its script may have had a model
     *  produce what it writes (guard 5). */
    reachesModel: boolean;
    /** The run's label trail: what get() and the row calls read is recorded, so a package the run
     *  publishes keeps those labels (datapackage/label-trail.ts). Absent records nothing. */
    trail?: LabelTrail;
}

export interface ExtensionWorkspaceCapability {
    workspace: NonNullable<ExtensionCtx['workspace']>;
    /** The most recent refusal this capability threw, or null. */
    lastRefusal: () => ExtensionWorkspaceRefusal | null;
}

/**
 * Build the capability. Everything the guest can call goes through `run`, which turns a refusal
 * into a thrown `CODE: message` and remembers it, so the script sees the service's words and the
 * road can still answer with the service's status.
 */
export function buildExtensionWorkspace(deps: ExtensionWorkspaceDeps): ExtensionWorkspaceCapability {
    const { config, storage, extName, actionId, declaration, caller } = deps;
    // The ws ops below act AS the caller; the row calls stand on the installer (buildRowCalls).
    const ops = { storage, config };
    // The marker of THIS extension, `installer/name`, on every operation the capability makes: a
    // record space that names extensions takes the write of a caller that is not a person only
    // through one of them (services/place/fenced-space.ts). Built here from the installed record, never
    // from the action's input, and in the form the row service compares (row-service.ts
    // authorizeExtension). It opens nothing by itself: the caller's membership, grant and scopes
    // are asked exactly as before.
    // The caller's scopes ride along for the same rule: a session that covers organism:direct
    // writes such a space directly, whichever extension its call arrives through. They are the
    // token's own words (routes/extensions/actions.ts hands them over). The provenance rule that also
    // reads them meets no declaration from here: a write carries the node's stamp, or for a person's
    // own call nothing at all (guard 5).
    const through = extensionMarker(deps.installer, extName);
    const opsCaller: WorkspaceOpsCaller = workspaceCallerOf({ principal: caller.gaii, ownerName: caller.owner, roles: caller.roles, scopes: caller.scopes, extension: through }, config);
    // The classification reader of the caller who invoked the action (TARGET-082). The content reads
    // (get, the row calls) record what they returned in the run's label trail; the index lists ids
    // and copies nothing.
    const reader = readerForCaller({ storage, config }, caller);
    const contentReader = tracedReader(reader, deps.trail);
    let last: ExtensionWorkspaceRefusal | null = null;

    const refuse = (status: number, code: string, message: string): never => {
        last = { status, code, message };
        throw new Error(`${code}: ${message}`);
    };
    const settle = <T>(r: { ok: true; data: T } | WorkspaceOpRefusal): T => {
        if (r.ok) return r.data;
        return refuse(r.status, r.code, r.message);
    };

    /** Guard 1 and 3 for a call of the given kind. A delete or an archive is a write the manifest declares as write. */
    const allow = (kind: 'read' | 'write' | 'delete' | 'archive'): void => {
        if (kind === 'read' && !declaration.read) {
            refuse(403, 'PERMISSION', `Extension "${extName}" does not declare workspace read access (manifest workspace.read).`);
        }
        if (kind !== 'read' && !declaration.write) {
            refuse(403, 'PERMISSION', `Extension "${extName}" does not declare workspace write access (manifest workspace.write).`);
        }
        // The test requireScope makes before it asks for a word: an owner in person bypasses scopes;
        // an agent, an app grant or an ecosystem app does not.
        if (isOwnerInPerson(caller)) return;
        const scope = kind === 'write' ? WORKSPACE_WRITE_SCOPE : kind === 'delete' ? WORKSPACE_DELETE_SCOPE
            : kind === 'archive' ? WORKSPACE_ARCHIVE_SCOPE : WORKSPACE_READ_SCOPE;
        if (!scopeIsCovered(caller.scopes, scope)) {
            const act = kind === 'delete' ? 'remove records from' : kind === 'archive' ? 'archive records in' : kind;
            refuse(403, 'SCOPE_DENIED', `Scope "${scope}" required to ${act} a workspace through extension "${extName}". Caller scopes: [${caller.scopes.join(', ')}]`);
        }
    };

    // Guard 5: what an extension-written record says about itself. This is the NODE's stamp (it ran
    // the script), not a declaration by the caller, which is why it needs no provenance:write on the
    // caller's token: an agent holding only memory:write could otherwise never write through an
    // extension at all. The pipeline names the extension and the action, and lands in the record's
    // notes. A person calling an extension that can reach no model gets no stamp: the script arranged
    // the person's own words, and the write is theirs, read by the same rule a direct write is
    // (provenanceForWrite, which records nothing for a person who declared nothing).
    const provenance = { level: 'ai-generated' as const, method: 'fully-generated' as const };
    const pipeline = `ext.${extName}.${actionId}`;
    const stamped = deps.reachesModel || isNonHumanPrincipal(caller.gaii);
    const nodeStamp = stamped ? provenance : undefined;

    const workspace: NonNullable<ExtensionCtx['workspace']> = {
        index: async (organismId, ws) => {
            allow('read');
            return settle(await readWorkspaceOp(ops, opsCaller, { organismId, ws, reader }));
        },
        get: async (organismId, ws, ids, opts) => {
            allow('read');
            if (!Array.isArray(ids) || ids.length === 0) refuse(400, 'INVALID_INPUT', 'get() needs a non-empty array of instance ids');
            return settle(await readWorkspaceOp(ops, opsCaller, { organismId, ws, ids: ids.map(String), space: opts?.space, reader: contentReader }));
        },
        write: async (organismId, ws, space, id, value, opts) => {
            allow('write');
            // `ifVersion: 0` is "only if there is no draft yet", the same meaning ctx.memory.set
            // gives it; the service spells that `null`.
            const ifVersion = opts?.ifVersion === undefined ? undefined : (opts.ifVersion === 0 ? null : opts.ifVersion);
            return settle(await writeWorkspaceDraftsOp(ops, opsCaller, {
                organismId, ws, space, id, value, pipeline, nodeStamp,
                ...(ifVersion !== undefined ? { ifVersion } : {}),
            }));
        },
        writeDoc: async (organismId, ws, space, doc, opts) => {
            allow('write');
            if (!doc || typeof doc !== 'object' || typeof doc.markdown !== 'string') {
                refuse(400, 'INVALID_INPUT', 'writeDoc() needs { title, markdown }');
            }
            return settle(await writeWorkspaceDraftsOp(ops, opsCaller, {
                organismId, ws, space, id: opts?.id, section: opts?.section,
                value: { title: doc.title, markdown: doc.markdown }, pipeline, nodeStamp,
            }));
        },
        publish: async (organismId, ws, namespace, id, opts) => {
            allow('write');
            return settle(await publishWorkspaceOp(ops, opsCaller, { organismId, ws, namespace, id, expectedVersion: opts?.expectedVersion ?? null }));
        },
        // The batch: ONE host call, one bulk write, the function POST .../workspace/records/publish
        // runs. Every direct value gets the node's provenance stamp when write() would give one.
        publishRecords: async (organismId, ws, namespace, records, opts) => {
            allow('write');
            if (!Array.isArray(records) || records.length === 0) refuse(400, 'INVALID_INPUT', 'publishRecords() needs a non-empty array of { id, value, visibility? }');
            return settle(await publishRecordsBatchOp(ops, opsCaller, {
                organismId, ws, namespace, records,
                expectedVersions: opts?.expectedVersions, createOnly: opts?.createOnly === true, dryRun: opts?.dryRun === true,
                ...(nodeStamp ? { nodeStamp: { pipeline, level: nodeStamp.level, method: nodeStamp.method } } : {}),
            }));
        },
        // Deleting records (into the bin) asks memory:delete of a token, as POST .../workspace/records/delete does.
        deleteRecords: async (organismId, ws, namespace, ids) => {
            allow('delete');
            if (!Array.isArray(ids) || ids.length === 0) refuse(400, 'INVALID_INPUT', 'deleteRecords() needs a non-empty array of instance ids');
            return settle(await deleteRecordsBatchOp(ops, opsCaller, { organismId, ws, namespace, ids }));
        },
        // Archiving is undoable and asks what POST /v1/organisms/:id/archive asks: organism:write of a
        // token, and the creator or an admin of the organism (services/archive/archive.ts archiveRoleOf).
        archiveRecords: async (organismId, ws, namespace, ids) => {
            allow('archive');
            // The fenced-space rule is handed in, because archiveRecordsBatchOp takes no session: it
            // asks it after its own checks and before the first record is archived, so an extension
            // the space does not name archives none of its records for an agent.
            const r = await archiveRecordsBatchOp(ops, { principal: caller.gaii, ownerName: caller.owner }, { organismId, ws, namespace, ids },
                keys => fencedSpaceRefusal(ops, { principal: caller.gaii, roles: caller.roles, scopes: caller.scopes, extension: through }, organismId, ws, { keys }));
            if (r.ok) { emitChange('organisms'); emitWorkspaceChange(organismId, ws); }
            return settle(r);
        },
        ...buildRowCalls({ config, storage, extName, installer: deps.installer, declaration, reader: contentReader, refuse }),
        ...(declaration.structure ? buildStructureCalls({ config, storage, extName, caller, refuse }) : {}),
    };

    return { workspace, lastRefusal: () => last };
}

/**
 * createWorkspace and addSpace (manifest `workspace.structure`), AS THE CALLER, through the functions
 * the REST routes and the MCP tools run: the membership read organismMemberGate, provisionWorkspace
 * (registerEmptyWorkspace with no structure) for POST /v1/organisms/:id/workspaces and
 * aimeat_workspace_create, and addWorkspaceSpaces for POST /v1/organisms/:id/workspace/spaces and
 * aimeat_workspace_space_add, which decides applied or pending_approval by the caller's standing.
 * A token needs organism:write, the word both routes ask; an owner in person needs none. An app
 * grant passes on that word as it does on the routes, and these two calls reach nothing else, so
 * the app limits hold (no whole-structure replace, no organism edit).
 */
function buildStructureCalls(args: {
    config: AimeatConfig; storage: Storage; extName: string;
    caller: ExtensionWorkspaceDeps['caller'];
    refuse: (status: number, code: string, message: string) => never;
}): Pick<NonNullable<ExtensionCtx['workspace']>, 'createWorkspace' | 'addSpace'> {
    const { config, storage, extName, caller, refuse } = args;
    const allow = (act: string): void => {
        if (isOwnerInPerson(caller)) return;
        if (!scopeIsCovered(caller.scopes, WORKSPACE_STRUCTURE_SCOPE)) {
            refuse(403, 'SCOPE_DENIED', `Scope "${WORKSPACE_STRUCTURE_SCOPE}" required to ${act} through extension "${extName}". Caller scopes: [${caller.scopes.join(', ')}]`);
        }
    };
    const actor = caller.gaii;
    const ownerGhii = `${caller.owner}@${config.nodeId}`;
    return {
        createWorkspace: async (organismId, spec) => {
            allow('create a workspace');
            const s = (spec && typeof spec === 'object' ? spec : {}) as Partial<WorkspaceCreateSpec>;
            const name = typeof s.name === 'string' ? s.name.trim() : '';
            if (!name) refuse(400, 'INVALID_INPUT', 'name is required');
            // The membership read and its words, as POST /v1/organisms/:id/workspaces answers them.
            const gate = await organismMemberGate(storage, organismId, { sub: caller.gaii, owner: caller.owner });
            if (!gate.ok) {
                if (gate.code === 'NOT_FOUND') refuse(404, 'NOT_FOUND', 'Organism not found');
                refuse(403, 'ACCESS_DENIED', 'Not an active member of this organism');
            }
            // The browser library's shorthand (findOrCreateWorkspace): objectTypes with kind and
            // purpose make the manifest when none is given. Neither: an empty workspace, as the route.
            const manifest: Record<string, unknown> | undefined = s.manifest && typeof s.manifest === 'object' && !Array.isArray(s.manifest) ? { ...s.manifest }
                : Array.isArray(s.objectTypes) ? { name, objectTypes: s.objectTypes } : undefined;
            if (manifest && typeof s.kind === 'string' && s.kind && !manifest.kind) manifest.kind = s.kind;
            if (manifest && typeof s.purpose === 'string' && s.purpose && !manifest.summary) manifest.summary = s.purpose;
            const readme = typeof s.readme === 'string' ? s.readme : (typeof s.purpose === 'string' && s.purpose ? `# ${name}\n\n${s.purpose}` : undefined);
            const timeline = () => void updateOrganismStructure(storage, config, organismId, { event: 'workspace created', actor })
                .catch((err: unknown) => { logger.warn('ctx.workspace.createWorkspace: the timeline is best-effort', { error: String(err) }); });
            try {
                if (!manifest) {
                    const made = await registerEmptyWorkspace(storage, { orgId: organismId, ownerName: caller.owner, ownerGhii, name });
                    emitChange('organisms'); timeline();
                    return { created: true, ws: made.ws, entry: made.entry, types: [], schemas_locked: [] };
                }
                const result = await provisionWorkspace(storage, config, {
                    orgId: organismId, ownerName: caller.owner, ownerGhii, name, manifest,
                    ...(s.schemas && typeof s.schemas === 'object' ? { schemas: s.schemas } : {}),
                    ...(readme !== undefined ? { readme } : {}),
                });
                emitChange('organisms'); timeline();
                return { created: true, ...result };
            } catch (e) {
                if (e instanceof WorkspaceProvisionError || e instanceof WorkspaceMetaError) {
                    const code = (e as WorkspaceMetaError).code ?? 'INVALID_MANIFEST';
                    return refuse(code === 'QUOTA_EXCEEDED' ? 413 : 400, code, e.message);
                }
                throw e;
            }
        },
        addSpace: async (organismId, ws, spaces, opts) => {
            allow('add a space to a workspace');
            const wsId = typeof ws === 'string' ? ws.trim() : '';
            if (!wsId) refuse(400, 'WS_REQUIRED', 'Name the workspace: addSpace(organismId, wsId, spaces).');
            const r = await addWorkspaceSpaces({ storage, config },
                { principal: caller.gaii, owner: caller.owner, roles: caller.roles, scopes: caller.scopes },
                { orgId: organismId, ws: wsId, spaces, schemas: opts?.schemas });
            if (isChangeRefusal(r)) return refuse(r.status, r.code, r.message);
            return r;
        },
    };
}

export interface AttachExtensionWorkspaceArgs {
    config: AimeatConfig;
    storage: Storage;
    ext: Pick<ExtensionRecord, 'name' | 'config' | 'installedBy' | 'actions' | 'limits'>;
    actionId: string;
    caller: { gaii: string; owner: string; roles: string[]; scopes: string[] };
    trail?: LabelTrail;
}

/** What a road hands to buildExtensionCtx: the capability when the manifest declares it, and
 *  otherwise an absent one, so the guest sees `undefined` exactly as it does for ctx.files. */
export function attachExtensionWorkspace(args: AttachExtensionWorkspaceArgs): Partial<ExtensionWorkspaceCapability> {
    const declaration = workspaceDeclarationOf(args.ext);
    if (!declaration) return {};
    // The capabilities the sandbox enforces (ctx.ai and ctx.fetch refuse without them), read by the
    // same function every road builds its ctx from.
    const caps = capabilitiesOfRecord(args.ext);
    return buildExtensionWorkspace({
        config: args.config, storage: args.storage, extName: args.ext.name, actionId: args.actionId,
        declaration, installer: args.ext.installedBy, caller: args.caller, reachesModel: caps.ai || caps.network,
        ...(args.trail ? { trail: args.trail } : {}),
    });
}

/**
 * Was this thrown error the capability's own refusal? The bridge carries a string across the VM
 * boundary, so the code survives only as the message's prefix; the recorder is what makes the
 * status recoverable. A script that caught the refusal and threw something else is answered as an
 * ordinary script failure, which is what it made itself into.
 */
export function workspaceRefusalFor(err: unknown, cap: Partial<ExtensionWorkspaceCapability>): ExtensionWorkspaceRefusal | null {
    const last = cap.lastRefusal?.();
    if (!last) return null;
    const message = err instanceof Error ? err.message : String(err);
    return message.includes(last.message) ? last : null;
}
