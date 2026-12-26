/**
 * @file src/services/workflow/internal/limit-askees.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a workspace workflow's own questions are put to: a loop's limit question and no-progress
 *   question (engine-loops.ts) and the question at a run's cost cap (cost-guards.ts). Moved unchanged out of
 *   engine-loops.ts on 2026-12-08 so that cost-guards.ts, which the llm judge asks (eval-context.ts), imports
 *   no module that imports the run log back; engine-loops.ts re-exports it.
 * @structure limitAskees(deps, scope)
 * @usage const to = await limitAskees({ storage, config }, run.defSnapshot.scope);
 * @version-history
 *   v1.1.0 -- 2026-12-23 -- Only members who read the workspace are asked (security review portion 40, F-c0afb3d73c).
 *   v1.0.0 -- 2026-12-08 -- Moved from engine-loops.ts, unchanged (security review of L4b, F2).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { WorkflowDef } from '../../../models/workflow-schemas.js';
import { askees } from './team-doer.js';
import { roleHolders } from './team-groups.js';
import { localAccountName } from '../../../utils/gaii.js';

/**
 * Who a workspace workflow's limit question is put to: the owner its definition names, else the member
 * who published it. When that person is no active member any more, the question would have nobody to
 * answer it and no timeout, so it goes to the publisher if still a member and to the organism's admins
 * and creator, who manage the workspace.
 */
export async function limitAskees(deps: { storage: Storage; config: AimeatConfig }, scope: NonNullable<WorkflowDef['scope']>): Promise<string[]> {
  const d = { storage: deps.storage, config: deps.config };
  const publisher = localAccountName(scope.publishedBy);
  const owner = await askees(d, scope, { owner: scope.owner ?? publisher });
  if (owner.length) return owner;
  const fallback = [...await askees(d, scope, { owner: publisher }), ...await roleHolders(d, scope, 'admin')];
  return [...new Set(fallback)];
}
