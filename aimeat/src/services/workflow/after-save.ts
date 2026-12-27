/**
 * @file src/services/workflow/after-save.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What follows a workflow's save, delete and start, written once for every code path that makes
 *   one: the REST routes, the MCP tools, a copy (fork), a restored version, the publish of a workspace workflow
 *   and the delete of a workspace. After a save: the trigger's timer or index entry, the end of an open refusal
 *   (it pinned the definition this one replaces, trigger-authority.ts), the live event and the row in the
 *   account's activity list. After a delete: the same, taken away. A run's row is written where a person or an
 *   agent starts the run, never at a timer or an event, which would fill the list.
 *
 *   The two surfaces each had a copy of this, and the MCP one wrote no row, so a workflow an agent saved,
 *   deleted or started over MCP was missing from its owner's activity list (security review portion 40, C6).
 * @structure workflowTitle · afterWorkflowSave · afterWorkflowDelete · noteRunStarted · teamHooks
 * @usage const warnings = await afterWorkflowSave(deps, { def, version, holderGhii, by });
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial: moved out of routes/workflows.ts, routes/workflows/team.ts, mcp/workflows.ts and
 *     mcp/workflows-team.ts (security review portion 40, C6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowDef, WorkflowRun } from '../../models/workflow-schemas.js';
import type { Scheduler } from '../scheduler.js';
import type { CallerContext } from '../caller-context.js';
import { nodeContext } from '../node/context.js';
import { emitChange } from '../event-bus.js';
import { recordAccountEvent } from '../account/events.js';
import { syncWorkflowTriggers, removeWorkflowTriggers } from './lifecycle.js';
import { clearRefusal } from '../workflow-authority/trigger-authority.js';
import { teamLink } from './internal/team-groups.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The scheduler that holds the timers: the one a route was mounted with, or this node's running one. */
type Clock = Scheduler | null | undefined;

/** A workflow's name in an activity row: `title` can be a map by language and the row takes one string, the id when there is none. */
export function workflowTitle(def: { title?: unknown } | undefined, fallback: string): string {
  const t = def?.title;
  if (typeof t === 'string' && t) return t;
  if (t && typeof t === 'object') {
    const first = Object.values(t as Record<string, unknown>).find(v => typeof v === 'string' && v);
    if (typeof first === 'string') return first;
  }
  return fallback;
}

/**
 * After definition `def` was saved as `version` under `holderGhii` by the principal `by`. Answers what the save's
 * answer adds to its `warnings`: a timer that stays paused, or one that was not set (lifecycle.ts).
 */
export async function afterWorkflowSave(
  deps: Deps, a: { def: WorkflowDef; version?: number; holderGhii: string; by: string }, clock: Clock = nodeContext().scheduler,
): Promise<string[]> {
  const { storage, config } = deps;
  const { def, holderGhii, by } = a;
  const warnings = clock ? await syncWorkflowTriggers(deps, clock, def, holderGhii, by) : [];
  await clearRefusal(storage, config.nodeId, holderGhii, def.id);
  emitChange('workflows');
  const name = def.scope?.id ?? def.id;
  void recordAccountEvent(storage, {
    // Version 1 is a definition that was not there before.
    ownerGhii: holderGhii, kind: a.version === 1 ? 'workflow_created' : 'workflow_updated', actorGaii: by, subject: def.id,
    link: def.scope ? teamLink(def.scope) : `/v1/profile?tab=workflows&id=${encodeURIComponent(def.id)}`,
    data: { name: workflowTitle(def, name) },
  }, config);
  return warnings;
}

/**
 * After the definition `id` under `holderGhii` was removed. `deleted` is given when a person or an agent deleted
 * the workflow, and names the account whose activity list gets the row; an installed copy that only moves to
 * another member, or goes with its workspace, writes none.
 */
export async function afterWorkflowDelete(
  deps: Deps, a: { id: string; holderGhii: string; deleted?: { accountGhii: string; by: string; name: string } }, clock: Clock = nodeContext().scheduler,
): Promise<void> {
  const { storage, config } = deps;
  if (clock) await removeWorkflowTriggers(storage, clock, config.nodeId, a.id, a.holderGhii);
  // A workflow saved later under the same id starts with no refusal of its own.
  await clearRefusal(storage, config.nodeId, a.holderGhii, a.id);
  emitChange('workflows');
  if (!a.deleted) return;
  void recordAccountEvent(storage, {
    ownerGhii: a.deleted.accountGhii, kind: 'workflow_deleted', actorGaii: a.deleted.by, subject: a.id, data: { name: a.deleted.name },
  }, config);
}

/** A person or an agent started a run: the row in the activity list of the account that holds the workflow. */
export function noteRunStarted(deps: Deps, a: { holderGhii: string; workflowId: string; runId: string; mode: WorkflowRun['mode']; by: string }): void {
  emitChange('workflows');
  void recordAccountEvent(deps.storage, {
    ownerGhii: a.holderGhii, kind: 'workflow_run_started', actorGaii: a.by, subject: a.runId,
    link: `/v1/profile?tab=workflows&run=${encodeURIComponent(a.runId)}`, data: { name: a.workflowId, mode: a.mode },
  }, deps.config);
}

/** What a workspace workflow's publish and delete do with the installed copies (team-store.ts). */
export function teamHooks(deps: Deps, who: Pick<CallerContext, 'principal' | 'ownerGhii'>, clock?: Clock) {
  const at = clock ?? nodeContext().scheduler;
  return {
    afterInstall: async (def: WorkflowDef, holderGhii: string, version?: number): Promise<string[]> => {
      const warnings = await afterWorkflowSave(deps, { def, version, holderGhii, by: who.principal }, at);
      emitChange('organisms');
      return warnings;
    },
    /** The copy of the member who held it before stops: another member published it. */
    beforeMove: (installedId: string, fromGhii: string): Promise<void> => afterWorkflowDelete(deps, { id: installedId, holderGhii: fromGhii }, at),
    /** The workflow is deleted from its workspace. */
    beforeRemove: async (installedId: string, holderGhii: string, name: string): Promise<void> => {
      await afterWorkflowDelete(deps, { id: installedId, holderGhii, deleted: { accountGhii: who.ownerGhii, by: who.principal, name } }, at);
      emitChange('organisms');
    },
  };
}
export type TeamHooks = ReturnType<typeof teamHooks>;
