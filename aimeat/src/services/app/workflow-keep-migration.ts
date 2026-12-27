/**
 * @file src/services/app/workflow-keep-migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that lets the apps published before 2026-12-23 keep saving and starting
 *   workflows that delete their earlier output (`fresh`) or read a list or a loop condition from a record.
 *
 *   WHY. An app with workflow:write alone could save a workflow whose `fresh` deleted any record of the
 *   person by a pattern, and one whose `for_each.from_key` or loop `while` read any record. Both now ask
 *   the permission the record's own route asks (services/workflow-authority/step-authority.ts). An app whose sign-in
 *   does not ask for it, and whose code saves such a workflow, would stop working at the update.
 *
 *   WHAT IT DOES. Each such app gets the words its code needs, on its scope allowance and its live grants
 *   (services/app/scope-allowance.ts keepWorkingAppsOnce, rule WORKFLOW_RECORDS_RULE): memory:read,
 *   memory:delete, and no other. A word its owner removed is not given back, and a grant its holder
 *   narrowed by hand stays as it is. Each app's owner is told in the account feed, and the operator with
 *   one row on the Security page. An agent needs no step: its workflow stops at the start with the owner's
 *   one-press answers (services/workflow-authority/trigger-authority.ts).
 * @structure APP_WORKFLOW_KEEP_KEY · keepWorkflowRecordsForAppsOnce(storage, config, opts?)
 * @usage
 *   await keepWorkflowRecordsForAppsOnce(storage, config, { existedBefore: before });   // once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39, F-540bfd58ab, F-7ceb6034d2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { recordSecurityIncident } from '../security-incident.js';
import { keepWorkingAppsOnce, type KeptApp } from './scope-allowance.js';
import { claimOnceOnlyStep, keptBefore } from '../once-only-step.js';
import { tellAppOwners } from './rest-scope-keep-working-migration.js';
import { WORKFLOW_RECORDS_RULE } from './scope-needs.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const APP_WORKFLOW_KEEP_KEY = 'migrations.secaudit-2026-12.app-allowance-workflow-records';

const WORDS = ['memory:read', 'memory:delete'];

export interface WorkflowKeepResult {
  /** False on a node that ran it before: nothing was read or written. */
  ran: boolean;
  apps: KeptApp[];
}

/**
 * Give every app published before `existedBefore` the record permissions its workflows need and its
 * sign-in does not ask for, tell each owner and the operator, and record the run. Throws when a write
 * fails, and then leaves no record, so the next start tries again.
 */
export async function keepWorkflowRecordsForAppsOnce(
  storage: Storage,
  config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>,
  opts: { existedBefore?: string } = {},
): Promise<WorkflowKeepResult> {
  const result: WorkflowKeepResult = { ran: false, apps: [] };
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, APP_WORKFLOW_KEEP_KEY);
  if (!claim) return result;
  try {
    result.apps = await keepWorkingAppsOnce(storage, config, keptBefore(claim, opts.existedBefore), {
      only: WORDS, rules: [WORKFLOW_RECORDS_RULE],
      reason: 'kept working: it saves workflows that delete their earlier output or read a list or a loop condition from a record, which asks the permission of that record since 2026-12-23',
    });
    if (result.apps.length) {
      await tellAppOwners(storage, config, result.apps, APP_WORKFLOW_KEEP_KEY);
      await tellOperator(storage, config, result.apps);
    }
    await claim.finish({ at: new Date().toISOString(), apps: result.apps.map(a => ({ id: a.appId, words: a.words, grants: a.grants })) });
  } catch (err) {
    await claim.release();
    throw err;
  }
  result.ran = true;
  if (result.apps.length) {
    logger.info(`workflows: ${result.apps.length} published app(s) that save a workflow reading or deleting records kept the permission for it`,
      { apps: result.apps.map(a => a.appId) });
  }
  return result;
}

/** One incident on the Security page with the apps, so the operator sees the whole node at once. */
async function tellOperator(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, apps: KeptApp[]): Promise<void> {
  const owners = new Set(apps.map(a => a.owner)).size;
  const grants = apps.reduce((n, a) => n + a.grants, 0);
  await recordSecurityIncident(storage, config, {
    type: 'scope_words_kept',
    code: 'SCOPE_WORDS_KEPT',
    actorGhii: `system@${config.nodeId}`,
    actorName: 'node',
    source: 'boot',
    detail: `The node gave record permissions to ${apps.length} published app(s) of ${owners} owner(s): ${apps.map(a => `${a.appId} (${a.words.join(', ')})`).join(', ')}. `
      + 'Since 2026-12-23 a workflow an app saves or starts asks memory:delete when it deletes records its own steps do not write (`fresh`), and memory:read when it reads a list or a loop condition from a record. '
      + 'These apps, published before it, save such workflows and do not ask for it. '
      + `${grants} live app grant(s) got the permissions. An app's owner removes one with aimeat_app_manage scope_allowance_remove, `
      + 'and the app\'s change log in the App Catalog says why it was kept.',
  });
}
