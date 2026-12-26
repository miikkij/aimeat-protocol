/**
 * @file src/services/workflow/integrity-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The integrity check of a saved workflow, as GET /v1/workflows/:id/check, aimeat_workflow_check, the
 *   blueprint and the preflight read it (workflow pipelines plan 5.6, landing L6): the definition is validated
 *   against the offers as they are now, and integrity-graph.ts walks it and its sub-workflows. A definition that no
 *   longer validates is reported, not refused: its refusals become error findings, and the rest is checked on the
 *   steps' own signals. Read-only; it writes nothing and starts nothing.
 * @structure checkWorkflow
 * @usage const report = await checkWorkflow({ storage, config }, holderGhii, ownerName, id, { mayRead });
 * @version-history
 *   v1.2.0 -- 2026-12-23 -- One check reads each agent's offers once (store.ts validatorOf; F-413964c26b, security review portion 40).
 *   v1.1.0 -- 2026-12-09 -- `mayRead` is required, so no caller walks a workspace it was not asked about (security review
 *     of L6, finding 1).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowDef } from '../../models/workflow-schemas.js';
import { getWorkflow, validateWorkflow, validatorOf, type ValidationResult } from './store.js';
import { workflowIntegrity, type IntegrityReport, type MayRead } from './internal/integrity-graph.js';

/**
 * The report of the workflow `id` held under `holderGhii` (a workspace workflow's installed id under its holder),
 * or null when there is none. `def` and `validated` are passed by a caller that already has them.
 */
export async function checkWorkflow(
  deps: { storage: Storage; config: AimeatConfig }, holderGhii: string, ownerName: string, id: string,
  /** `mayRead` is required: the caller's own workspace read rule (team-store.ts readsWorkspace). */
  opts: { mayRead: MayRead; def?: WorkflowDef; validated?: ValidationResult },
): Promise<IntegrityReport | null> {
  const def = opts.def ?? await getWorkflow(deps.storage, holderGhii, id);
  if (!def) return null;
  const v = opts.validated ?? await validateWorkflow(deps.storage, deps.config, ownerName, def, def.scope);
  const where = def.scope ? { organism: def.scope.organism, ws: def.scope.ws } : undefined;
  return workflowIntegrity(
    { ...deps, validate: validatorOf(deps.storage, deps.config) },
    { holderGhii, ...(where ? { where } : {}) }, def.scope?.id ?? id, def,
    v.ok && v.resolved ? v.resolved : null,
    { mayRead: opts.mayRead, ...(v.ok ? {} : { errors: v.errors }) },
  );
}
