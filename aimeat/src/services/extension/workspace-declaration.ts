/**
 * @file src/services/extension/workspace-declaration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The manifest's `workspace: { read, write }` declaration as it is stored on an
 *   extension record, and the one reader of it. A LEAF module on purpose: the manifest builder
 *   (services/extension/manifest.ts) and the CRUD routes need only this, and importing the full
 *   sandbox binding (extension-workspace.ts → workspace-tool-ops.ts → memory-write → scheduler →
 *   mcp/index → mcp/extensions → manifest.ts) closed an import cycle dependency-cruiser refused.
 * @structure WorkspaceDeclaration · WORKSPACE_DECLARATION_KEY · workspaceDeclarationOf()
 * @usage
 *   const decl = workspaceDeclarationOf(ext);   // { read, write, rows, structure } | null
 * @version-history
 *   v1.2.0 — 2026-12-14 — `structure`: the extension may create a workspace and add a space, as the
 *     caller (ctx.workspace.createWorkspace and addSpace), on a call with somebody present only.
 *   v1.1.0 — 2026-10-08 — `rows`: the extension may append to and read row spaces that name it in
 *     their manifest (`objectTypes[].extensions`), on a schedule or a workflow step as well as on a
 *     call. The organism's naming is the grant; this flag is what the install approval shows.
 *   v1.0.0 — 2026-09-05 — Initial, split out of extension-workspace.ts at the cycle.
 */
import type { ExtensionRecord } from '../../storage/interface.js';

/** What a manifest may declare. All default to false; absent means no capability at all.
 *  `rows` is the only one an unattended run (schedule, workflow step) gets. `structure` adds
 *  createWorkspace and addSpace, as the caller. */
export interface WorkspaceDeclaration { read: boolean; write: boolean; rows: boolean; structure: boolean }

/** The config key the manifest builder writes the declaration to. `__`-prefixed, so a manifest's
 *  own `config:` block cannot set it (services/extension/manifest.ts strips those). */
export const WORKSPACE_DECLARATION_KEY = '__workspace';

/** The declaration on an installed extension, or null when the manifest declared none. */
export function workspaceDeclarationOf(ext: Pick<ExtensionRecord, 'config'>): WorkspaceDeclaration | null {
    const raw = ext.config?.[WORKSPACE_DECLARATION_KEY];
    if (!raw || typeof raw !== 'object') return null;
    const d = raw as Record<string, unknown>;
    const read = d.read === true;
    const write = d.write === true;
    const rows = d.rows === true;
    const structure = d.structure === true;
    return read || write || rows || structure ? { read, write, rows, structure } : null;
}
