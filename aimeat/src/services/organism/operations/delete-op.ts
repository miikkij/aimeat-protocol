/**
 * @file src/services/organism/operations/delete-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Delete an organism, the whole operation, for DELETE /v1/organisms/:id and the tool
 *   aimeat_organism_delete on the node MCP (src/mcp/organism-delete.ts). The connector MCP and the CLI
 *   dispatch call the route (src/tool-dispatch/tool-call-defs-organism-delete.ts). A workspace's delete
 *   is services/workspace/operations/delete-op.ts.
 *
 *   Organism: it exists; the caller's account is an owner of it (isOrganismOwner); an AI's delete of a
 *   team waits for a lead (services/team-record/action-gate.ts, T7); customer due diligence records the
 *   anti-money-laundering law keeps refuse the delete with KYC_RECORDS_RETAINED and point to the
 *   archive; then the organism and every record that belongs to it go (services/organism/lifecycle.ts
 *   deleteOrganismRecords). Nothing goes to the deleted-memory bin.
 *
 *   The routes asked these questions inline until 2026-12-15; the answers are unchanged.
 * @structure deleteOrganismOp
 * @usage
 *   const out = await deleteOrganismOp({ storage, config }, callerOf(req, nodeId, storage), id);
 *   if (!out.ok) render(out.status, out.code, out.message, out.details);
 * @version-history
 *   2026-12-26 — deleteWorkspaceOp and wipeWorkspaceStores moved unchanged to
 *     services/workspace/operations/delete-op.ts, so the workspace folder imports nothing from this one.
 *   2026-12-24 — wipeWorkspaceStores removes the workspace's own rule of the permission to use AI (ai-permission-record/record.ts).
 *   2026-12-23 — KYC_RECORDS_RETAINED gives no count of cards or suspicions (security review portion 44).
 *   2026-12-21 — wipeWorkspaceStores: the workspace wipe's removal steps, moved unchanged out of
 *     deleteWorkspaceOp so a set install's removal runs the same ones (security review portion 29,
 *     F-0b16de0f29).
 *   2026-12-15 — Initial: the bodies of the two DELETE routes, moved so the MCP tools run the same code.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { isOrganismOwner } from '../../place/owners.js';
import { deleteOrganismRecords } from '../lifecycle.js';
import { retainedUntil } from '../../kyc/store.js';
import { teamDeleteGate } from '../../team-record/action-gate.js';
import type { DeleteCaller, DeleteOutcome } from '../../workspace/operations/delete-op.js';
import { emitChange } from '../../event-bus.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Delete the organism `id` and everything that belongs to it, as `caller`. Refuses before it removes. */
export async function deleteOrganismOp(deps: Deps, caller: DeleteCaller, id: string): Promise<DeleteOutcome<{ deleted: true }>> {
  const { storage, config } = deps;
  const organism = await storage.getOrganism(id);
  if (!organism) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
  if (!isOrganismOwner(organism, caller.owner)) return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the creator can delete' };

  // An AI's delete of a whole team waits for a lead, archived or not (services/team-record/action-gate.ts, T7).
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
