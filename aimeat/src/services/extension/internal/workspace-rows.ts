/**
 * @file src/services/extension/internal/workspace-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.workspace.appendRows`, `readRows` and `readRow`: the calls an extension makes
 *   on an organism ROW space, and the capability a schedule or a workflow step gets, which is those
 *   three and nothing else.
 *
 *   THE ROW CALLS DO NOT ACT AS THE CALLER. They take the row service's extension code path
 *   (workspace-rows/row-service.ts, authorizeExtension): the space names the extension as
 *   `installer/name` in `objectTypes[].extensions`, the manifest declares `workspace.rows`, and the
 *   installer is an active member. The organism's naming is the grant and opens one space. Because
 *   the caller is not consulted, the calls work the same on a request, a schedule and a workflow
 *   step, and an extension whose action is public decides itself, from ctx.caller, whose calls may
 *   append. A row records `ext:<name>` as its writer.
 *
 *   ITS OWN MODULE because the unattended code path (extension-system-run.ts) imports it, and the
 *   full sandbox binding (extension-workspace.ts) reaches workspace-tool-ops.ts → memory-write.ts →
 *   the scheduler and the workflow engine, which import extension-system-run.ts: the cycle
 *   dependency-cruiser refuses. This module imports only the row service.
 * @structure RowCalls · buildRowCalls() · buildUnattendedExtensionWorkspace()
 * @usage
 *   workspace: buildUnattendedExtensionWorkspace({ config, storage, ext, ownerGhii }).workspace
 * @version-history
 *   2026-12-22 — `reads`: the workspace whose rows the run asked for goes into the run's read trail.
 *   2026-12-17 — `narrowed`: when the owner chose 'installer', the unattended row calls read as that
 *     principal, as the run's ctx.files and ctx.datapackage do; on the default the system reader reads
 *     as before (F-c96b4c4bc2). The type is imported as a type only, so the cycle note above holds.
 *   v1.2.0 — 2026-11-08 — `trail`: the unattended row calls record the label of every row they return,
 *     so a package the run publishes keeps those labels (secaudit2026nov08b round 15). The label trail
 *     imports only the classification and service-record modules, so the cycle note above holds.
 *   v1.1.0 — 2026-10-13 — `readRow`: one row by its id, null when there is none. An extension that
 *     held a row id (a tool reading one mail message) read up to five pages of rows to find it,
 *     and found nothing past the newest 500.
 *   v1.0.1 — 2026-10-09 — archiveRecords is refused here like the other record calls: it needs a caller.
 *   v1.0.0 — 2026-10-08 — Initial (aimeat-soc core), split from extension-workspace.ts at the cycle.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, ExtensionRecord } from '../../../storage/interface.js';
import type { ExtensionCtx } from '../runtime.js';
import { readerForCaller, systemReader, type ContentReader } from '../../classification/reader.js';
import type { UnattendedReader } from '../system-run.js';
import { workspaceDeclarationOf, type WorkspaceDeclaration } from '../workspace-declaration.js';
import { appendRows, readRows, readRow, WorkspaceRowError, type RowCaller } from '../../workspace-rows/row-service.js';
import { tracedReader, type LabelTrail } from '../../datapackage/label-trail.js';
import type { ReadTrail } from '../../datapackage/read-trail.js';

/** A refusal a capability made, kept so the code path can answer with the service's status. */
export interface ExtensionWorkspaceRefusal { status: number; code: string; message: string }

/** The row calls, the same on every code path that runs the extension. */
export type RowCalls = Pick<NonNullable<ExtensionCtx['workspace']>, 'appendRows' | 'readRows' | 'readRow'>;

/** appendRows, readRows and readRow through the row service's extension path. See the file header. */
export function buildRowCalls(args: {
    config: AimeatConfig; storage: Storage; extName: string; installer: string;
    declaration: WorkspaceDeclaration; reader: ContentReader;
    refuse: (status: number, code: string, message: string) => never;
    /** The run's read trail: the workspace of each row read is recorded (./read-trail.ts). */
    reads?: ReadTrail;
}): RowCalls {
    const { config, storage, extName, installer, declaration, reader, refuse, reads } = args;
    const deps = { storage, config };
    const rowCaller: RowCaller = {
        principal: `ext:${extName}`, identity: `ext:${extName}`, owner: installer,
        roles: ['extension'], extension: extName,
    };
    const allowRows = (): void => {
        if (!declaration.rows) {
            refuse(403, 'PERMISSION', `Extension "${extName}" does not declare row access (manifest workspace.rows).`);
        }
    };
    const rowCall = async <T>(fn: () => Promise<T>): Promise<T> => {
        try { return await fn(); } catch (err) {
            if (err instanceof WorkspaceRowError) return refuse(err.statusCode, err.code, err.message);
            throw err;
        }
    };
    return {
        appendRows: async (organismId, ws, space, rows) => {
            allowRows();
            if (!Array.isArray(rows) || rows.length === 0) refuse(400, 'NO_ROWS', 'appendRows() needs a non-empty array of { body, rowId?, occurredAt? }');
            return rowCall(() => appendRows(deps, rowCaller, { organismId, wsId: ws, space, rows }));
        },
        readRows: async (organismId, ws, space, opts) => {
            allowRows();
            reads?.workspace(organismId, ws, space);
            const o = opts ?? {};
            return rowCall(() => readRows(deps, rowCaller, {
                organismId, wsId: ws, space, reader,
                ...(o.where ? { where: o.where } : {}),
                ...(o.since ? { since: o.since } : {}),
                ...(o.until ? { until: o.until } : {}),
                ...(o.changedSince ? { changedSince: o.changedSince } : {}),
                ...(o.limit ? { limit: o.limit } : {}),
                ...(o.cursor ? { cursor: o.cursor } : {}),
                ...(o.order ? { order: o.order } : {}),
            }));
        },
        // One row by its id, under the rule readRows stands on. A row that is not there, or that
        // the reader may not see, answers null: an extension that looks a row up asks a question,
        // and "none" is an answer to it. Every other refusal (the space, the naming) is thrown.
        readRow: async (organismId, ws, space, rowId) => {
            allowRows();
            if (typeof rowId !== 'string' || !rowId) refuse(400, 'INVALID_INPUT', 'readRow() needs the row id as a string');
            reads?.workspace(organismId, ws, space);
            try {
                return await readRow(deps, rowCaller, organismId, ws, space, rowId, reader);
            } catch (err) {
                if (err instanceof WorkspaceRowError && err.code === 'NOT_FOUND') return null;
                if (err instanceof WorkspaceRowError) return refuse(err.statusCode, err.code, err.message);
                throw err;
            }
        },
    };
}

export interface UnattendedExtensionWorkspaceDeps {
    config: AimeatConfig;
    storage: Storage;
    ext: Pick<ExtensionRecord, 'name' | 'config' | 'installedBy'>;
    /** The installer's GHII: whose data space the classification reader reads in. */
    ownerGhii: string;
    /** The run's label trail: every row the row calls return is recorded (datapackage/label-trail.ts). */
    trail?: LabelTrail;
    /** The run's read trail: the workspace of each row read is recorded (./read-trail.ts). */
    reads?: ReadTrail;
    /**
     * The principal the run reads as when the owner chose 'installer' for this extension
     * (system-run.ts unattendedExtensionReader); absent on the owner's reach, the default.
     */
    narrowed?: UnattendedReader;
}

/**
 * The capability a schedule or a workflow step gets: ONLY the two row calls, and only when the
 * manifest declares `workspace.rows`. Nobody is present, so nothing here acts as a caller: the
 * record and document calls throw PERMISSION.
 */
export function buildUnattendedExtensionWorkspace(deps: UnattendedExtensionWorkspaceDeps): {
    workspace?: NonNullable<ExtensionCtx['workspace']>; lastRefusal?: () => ExtensionWorkspaceRefusal | null;
} {
    const declaration = workspaceDeclarationOf(deps.ext);
    if (!declaration?.rows) return {};
    const extName = deps.ext.name;
    let last: ExtensionWorkspaceRefusal | null = null;
    const refuse = (status: number, code: string, message: string): never => {
        last = { status, code, message };
        throw new Error(`${code}: ${message}`);
    };
    const unattended = (): never => refuse(403, 'PERMISSION',
        `Extension "${extName}" runs with nobody present here (a schedule or a workflow step), so it may only append to and read row spaces that name it. Records and documents need a caller.`);
    // Who the rows are read as: the owner's reach by default, which the system reader gives (every row
    // shown, so the trail records the label of every row read); the narrowed principal when the owner
    // chose 'installer', as ctx.files, ctx.datapackage and the AI jobs of the same run read
    // (system-run.ts; F-c96b4c4bc2). The label audience and the AI visibility then decide each row.
    const readerDeps = { storage: deps.storage, config: deps.config };
    const reader = deps.narrowed ? readerForCaller(readerDeps, deps.narrowed) : systemReader(readerDeps, deps.ownerGhii);
    const rows = buildRowCalls({
        config: deps.config, storage: deps.storage, extName, installer: deps.ext.installedBy,
        declaration, reader: tracedReader(reader, deps.trail), refuse, ...(deps.reads ? { reads: deps.reads } : {}),
    });
    const workspace: NonNullable<ExtensionCtx['workspace']> = {
        index: async () => unattended(),
        get: async () => unattended(),
        write: async () => unattended(),
        writeDoc: async () => unattended(),
        publish: async () => unattended(),
        publishRecords: async () => unattended(),
        deleteRecords: async () => unattended(),
        archiveRecords: async () => unattended(),
        ...rows,
    };
    return { workspace, lastRefusal: () => last };
}
