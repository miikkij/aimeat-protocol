/**
 * @file src/services/app/ai-data-keep-migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that lets the apps published before 2026-12-22 keep giving stored files
 *   of the person to an AI model, and keep storing AI answers over records and files that exist.
 *
 *   WHY. An app whose sign-in asked for ai:use and not for storage:read could name any file of the
 *   person in an AI call and read it back from the answer, and could replace a file or a record with an
 *   answer. An AI call now asks the permission the content's own route asks (services/ai/use-reach.ts).
 *   An app on the default set holds all of them; one that declares its own scopes without them, and
 *   whose code makes such calls, would stop working at the update.
 *
 *   WHAT IT DOES. Each such app gets the words its code needs, on its scope allowance and its live
 *   grants (services/app/scope-allowance.ts keepWorkingAppsOnce, rule AI_USE_DATA_RULE): storage:read,
 *   storage:write, memory:write, and no other. A word its owner removed is not given back,
 *   and a grant its holder narrowed by hand stays as it is. Each app's owner is told in the account feed,
 *   and the operator with one row on the Security page.
 * @structure APP_AI_DATA_KEEP_KEY · keepAiDataForAppsOnce(storage, config, opts?)
 * @usage
 *   await keepAiDataForAppsOnce(storage, config, { existedBefore: before });   // once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33, F-c06a8d99f2, F-2ab1206f01, F-3b733d9785).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { recordSecurityIncident } from '../security-incident.js';
import { keepWorkingAppsOnce, type KeptApp } from './scope-allowance.js';
import { claimOnceOnlyStep, keptBefore } from '../once-only-step.js';
import { tellAppOwners } from '../rest-scope-keep-working-migration.js';
import { AI_USE_DATA_RULE } from './scope-needs.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const APP_AI_DATA_KEEP_KEY = 'migrations.secaudit-2026-12.app-allowance-ai-data';

const WORDS = ['storage:read', 'storage:write', 'memory:write'];

export interface AiDataKeepResult {
  /** False on a node that ran it before: nothing was read or written. */
  ran: boolean;
  apps: KeptApp[];
}

/**
 * Give every app published before `existedBefore` the data permissions its AI calls need and its sign-in
 * does not ask for, tell each owner and the operator, and record the run. Throws when a write fails, and
 * then leaves no record, so the next start tries again.
 */
export async function keepAiDataForAppsOnce(
  storage: Storage,
  config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>,
  opts: { existedBefore?: string } = {},
): Promise<AiDataKeepResult> {
  const result: AiDataKeepResult = { ran: false, apps: [] };
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, APP_AI_DATA_KEEP_KEY);
  if (!claim) return result;
  try {
    result.apps = await keepWorkingAppsOnce(storage, config, keptBefore(claim, opts.existedBefore), {
      only: WORDS, rules: [AI_USE_DATA_RULE],
      reason: 'kept working: its AI calls read stored files or store answers over existing content, which asks the permission of that content since 2026-12-22',
    });
    if (result.apps.length) {
      await tellAppOwners(storage, config, result.apps, APP_AI_DATA_KEEP_KEY);
      await tellOperator(storage, config, result.apps);
    }
    await claim.finish({ at: new Date().toISOString(), apps: result.apps.map(a => ({ id: a.appId, words: a.words, grants: a.grants })) });
  } catch (err) {
    await claim.release();
    throw err;
  }
  result.ran = true;
  if (result.apps.length) {
    logger.info(`ai:use: ${result.apps.length} published app(s) whose AI calls name stored content kept the permission for it`,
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
    detail: `The node gave data permissions to ${apps.length} published app(s) of ${owners} owner(s): ${apps.map(a => `${a.appId} (${a.words.join(', ')})`).join(', ')}. `
      + 'Since 2026-12-22 an app\'s AI call that reads a stored file, or stores its answer over a file or a record that exists, asks the permission for that content beside ai:use. '
      + 'These apps, published before it, make such calls and do not ask for it. '
      + `${grants} live app grant(s) got the permissions. An app's owner removes one with aimeat_app_manage scope_allowance_remove, `
      + 'and the app\'s change log in the App Catalog says why it was kept.',
  });
}
