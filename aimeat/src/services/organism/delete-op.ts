/**
 * @file src/services/organism/delete-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Delete an organism, or wipe a workspace of it, the whole operation, for
 *   DELETE /v1/organisms/:id, DELETE /v1/organisms/:id/workspace and the tools aimeat_organism_delete
 *   and aimeat_workspace_delete on the node MCP (src/mcp/organism-delete.ts). The connector MCP and
 *   the CLI dispatch call the two routes (src/tool-dispatch/tool-call-defs-organism-delete.ts).
 *
 *   Organism: it exists; the caller's account is an owner of it (isOrganismOwner); an AI's delete of a
 *   team waits for a lead (services/team/action-gate.ts, T7); customer due diligence records the
 *   anti-money-laundering law keeps refuse the delete with KYC_RECORDS_RETAINED and point to the
 *   archive; then the organism and every record that belongs to it go (services/organism/lifecycle.ts
 *   deleteOrganismRecords). Nothing goes to the deleted-memory bin.
 *
 *   Workspace: it exists; the caller is the organism's creator or an admin (memberRoleOf); the team
 *   gate as above; then every memory key under the workspace root (active and archived), its schema
 *   locks, its row-space rows and their revisions, its installed workflows, and its entry in every
 *   copy of the workspace registry. The organism and its members stay. Without `ws` the wipe is the
 *   legacy organism-level one: every key under `organism.<id>.`.
 *
 *   The routes asked these questions inline until 2026-12-15; the answers are unchanged.
 * @structure deleteOrganismOp · deleteWorkspaceOp · wipeWorkspaceStores · DeleteCaller · DeleteOutcome
 * @usage
 *   const out = await deleteWorkspaceOp({ storage, config }, callerOf(req, nodeId, storage), id, ws);
 *   if (!out.ok) render(out.status, out.code, out.message, out.details);
 * @version-history
 *   2026-12-24 — wipeWorkspaceStores removes the workspace's own rule of the permission to use AI (ai-permission/record.ts).
 *   2026-12-23 — KYC_RECORDS_RETAINED gives no count of cards or suspicions (security review portion 44).
 *   2026-12-21 — wipeWorkspaceStores: the workspace wipe's removal steps, moved unchanged out of
 *     deleteWorkspaceOp so a set install's removal runs the same ones (security review portion 29,
 *     F-0b16de0f29).
 *   2026-12-15 — Initial: the bodies of the two DELETE routes, moved so the MCP tools run the same code.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { forgetWorkspacePermission } from '../ai-permission/record.js';
import { isOrganismOwner } from './ownership.js';
import { deleteOrganismRecords } from './lifecycle.js';
import { retainedUntil } from '../kyc/store.js';
import { teamDeleteGate } from '../team/action-gate.js';
import { memberRoleOf } from '../workspace/share.js';
import { removeWorkspaceRegistration } from '../workspace/provision.js';
import { dropWorkspaceWorkflows } from '../workflow/team-teardown.js';
import { updateOrganismStructure } from '../structure/snapshot.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';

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

/** Delete the organism `id` and everything that belongs to it, as `caller`. Refuses before it removes. */
export async function deleteOrganismOp(deps: Deps, caller: DeleteCaller, id: string): Promise<DeleteOutcome<{ deleted: true }>> {
  const { storage, config } = deps;
  const organism = await storage.getOrganism(id);
  if (!organism) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
  if (!isOrganismOwner(organism, caller.owner)) return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the creator can delete' };

  // An AI's delete of a whole team waits for a lead (services/team/action-gate.ts, T7).
  const held = await teamDeleteGate(deps, caller, [`organism.${id}.*`], 'delete the whole team');
  if (held) return { ok: false, status: held.status, code: held.code, message: held.message, ...(held.details ? { details: held.details as Record<string, unknown> } : {}) };

  // Customer due diligence records the law keeps (AMLR art. 77) outlive the organism's own wish to
  // go: they are the firm's, kept five years after each relationship ends (services/kyc/store.ts).
  // The refusal says nothing of what kind they are or how many: the creator who deletes is seldom the
  // compliance officer, and nobody else may learn that a suspicion report exists (AMLR art. 73).
  const kept = await retainedUntil(storage, config.nodeId, id);
  if (kept) {
    return {
      ok: false, status: 409, code: 'KYC_RECORDS_RETAINED',
      message: `Archive this organism instead: it keeps customer records the anti-money-laundering law holds ${kept.until ? `until ${kept.until}` : 'for five years after each relationship ends'}, and they go on their own then.`,
      details: { until: kept.until, archive: `POST /v1/organisms/${id}/archive` },
    };
  }

  // The organism and every record that belongs to it (services/organism/lifecycle.ts).
  await deleteOrganismRecords(storage, config.nodeId, id, config);
  emitChange('organisms');
  return { ok: true, data: { deleted: true } };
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
  // An AI's delete of a team's workspace waits for a lead (services/team/action-gate.ts, T7).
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
  for (const s of await storage.listSchemas(prefix)) { if (await storage.deleteSchema(s.keyPattern)) schemas++; }
  // The rows of its row spaces and their kept revisions go too: they live outside memory, and
  // every row route needs the manifest deleted above, so a row left here could never be read or
  // deleted again and would show up in a later workspace with the same id (incident 2026-10-23).
  const rows = await storage.deleteWorkspaceRowsOf(id, ws);
  await dropWorkspaceWorkflows(deps, id, ws ?? null); // its installed workflows live outside its key root (services/workflow/team-teardown.ts)
  await forgetWorkspacePermission(storage, id, ws);
  const registryCopies = ws ? await removeWorkspaceRegistration(storage, id, ws) : 0;
  return { memoryKeys, schemas, rows: rows.rows, rowRevisions: rows.revisions, registryCopies };
}
