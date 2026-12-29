/**
 * @file src/services/workspace/operations/delete-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Wipe a workspace of an organism, the whole operation, for
 *   DELETE /v1/organisms/:id/workspace and the tool aimeat_workspace_delete on the node MCP
 *   (src/mcp/organism-delete.ts). The connector MCP and the CLI dispatch call the route
 *   (src/tool-dispatch/tool-call-defs-organism-delete.ts).
 *
 *   The organism exists; the caller is its creator or an admin (memberRoleOf); an AI's delete of a
 *   team's workspace waits for a lead (services/team-record/action-gate.ts, T7); then every memory key under
 *   the workspace root (active and archived), its schema locks, its row-space rows and their revisions,
 *   its installed workflows, and its entry in every copy of the workspace registry. The organism and its
 *   members stay. Without `ws` the wipe is the legacy organism-level one: every key under
 *   `organism.<id>.`.
 * @structure deleteWorkspaceOp · wipeWorkspaceStores · DeleteCaller · DeleteOutcome · WorkspaceDeleted
 * @usage
 *   const out = await deleteWorkspaceOp({ storage, config }, callerOf(req, nodeId, storage), id, ws);
 *   if (!out.ok) render(out.status, out.code, out.message, out.details);
 * @version-history
 *   2026-12-29 — A wiped workspace takes the follows of its documents (services/workspace-follow/store.ts).
 *   2026-12-26 — The schema locks to delete are listed without their schemas (security review portion 72).
 *   2026-12-26 — Moved unchanged out of services/organism/operations/delete-op.ts, whose history has
 *     what happened before.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { CallerContext } from '../../caller-context.js';
import { forgetWorkspacePermission } from '../../ai-permission-record/record.js';
import { teamDeleteGate } from '../../team-record/action-gate.js';
import { memberRoleOf } from '../share.js';
import { removeWorkspaceRegistration } from '../provision.js';
import { dropWorkspaceWorkflows } from '../../workflow-team/team-teardown.js';
import { dropFollowsUnder } from '../../workspace-follow/store.js';
import { updateOrganismStructure } from '../../structure/snapshot.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Who deletes: the session's caller (REST callerOf, MCP agentSessionCaller). */
export type DeleteCaller = Pick<CallerContext, 'principal' | 'owner' | 'roles' | 'auth'>;

export type DeleteOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/** What a workspace wipe removed, as DELETE /v1/organisms/:id/workspace answers it. */
export interface WorkspaceDeleted {
  deleted: true; memoryKeys: number; schemas: number; rows: number; rowRevisions: number; registryCopies: number;
}

/**
 * Wipe the workspace `ws` of organism `id` (or, without `ws`, every key under the organism's root),
 * as `caller`. The organism itself stays and returns to "no workspace yet". Refuses before it removes.
 */
export async function deleteWorkspaceOp(deps: Deps, caller: DeleteCaller, id: string, ws: string | undefined): Promise<DeleteOutcome<WorkspaceDeleted>> {
  const { storage, config } = deps;
  const organism = await storage.getOrganism(id);
  if (!organism) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
  const role = await memberRoleOf(storage, organism, id, { sub: caller.auth.sub, owner: caller.auth.owner });
  if (role !== 'creator' && role !== 'admin') {
    return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the creator or an admin can delete the workspace' };
  }
  // Scope the wipe to one workspace (organism.{id}.w.{ws}.*) when ws is given; without it, the
  // legacy organism-level wipe. With ws the workspace also leaves every copy of the registry
  // (organism.{id}.meta.workspaces) that lists it, the organism's own copy included: the browser
  // can rewrite only its own copy, and a workspace the organism held stayed listed.
  const prefix = ws ? `organism.${id}.w.${ws}.` : `organism.${id}.`;
  // An AI's delete of a team's workspace waits for a lead (services/team-record/action-gate.ts, T7).
  const held = await teamDeleteGate(deps, caller, [`${prefix}*`], ws ? `delete the whole workspace ${ws}` : 'delete every workspace of the team');
  if (held) return { ok: false, status: held.status, code: held.code, message: held.message, ...(held.details ? { details: held.details as Record<string, unknown> } : {}) };
  const wiped = await wipeWorkspaceStores(deps, id, ws);
  emitChange('organisms');
  if (ws) void updateOrganismStructure(storage, config, id, { event: 'workspace deleted', actor: caller.principal }).catch(err => { logger.warn('deleteWorkspaceOp: timeline best-effort', { error: String(err) }); });
  return { ok: true, data: { deleted: true, ...wiped } };
}

/**
 * Every store of one workspace of organism `id` (or, without `ws`, every key under the organism's
 * root): its memory keys, its schema locks, its row-space rows and their revisions, its installed
 * workflows, and its entry in every copy of the workspace registry. The removal steps of
 * deleteWorkspaceOp, shared with a set install's removal (services/install/set-remove.ts), which
 * skipped the workflows (security review portion 29, F-0b16de0f29). The caller decided who may.
 */
export async function wipeWorkspaceStores(deps: Deps, id: string, ws: string | undefined): Promise<Omit<WorkspaceDeleted, 'deleted'>> {
  const { storage } = deps;
  const prefix = ws ? `organism.${id}.w.${ws}.` : `organism.${id}.`;
  // Data-access redesign (Phase 2): wipe the container in ONE statement (all rows under the prefix,
  // active AND archived) instead of a per-key deleteMemory loop over thousands of rows.
  const memoryKeys = await storage.deleteMemoryByPrefix(prefix);
  let schemas = 0;
  for (const s of await storage.listSchemas(prefix, { heads: true })) { if (await storage.deleteSchema(s.keyPattern)) schemas++; }
  // The rows of its row spaces and their kept revisions go too: they live outside memory, and
  // every row route needs the manifest deleted above, so a row left here could never be read or
  // deleted again and would show up in a later workspace with the same id (incident 2026-10-23).
  const rows = await storage.deleteWorkspaceRowsOf(id, ws);
  await dropWorkspaceWorkflows(deps, id, ws ?? null); // its installed workflows live outside its key root (services/workflow-team/team-teardown.ts)
  await forgetWorkspacePermission(storage, id, ws);
  await dropFollowsUnder(storage, id, ws); // what people follow there, kept in each follower's service namespace
  const registryCopies = ws ? await removeWorkspaceRegistration(storage, id, ws) : 0;
  return { memoryKeys, schemas, rows: rows.rows, rowRevisions: rows.revisions, registryCopies };
}
