/**
 * @file src/services/app/ai-record-keep-migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that lets the apps published before 2026-12-24 keep giving the person's
 *   memory records to an AI model.
 *
 *   WHY. An app whose sign-in asked for ai:use and not for memory:read could name any record of the person
 *   as the input of an AI job, a decision run or an AI schedule, and read it back from the answer. Such a
 *   call now asks memory:read, as the memory route does (services/ai/use-reach.ts). An app on the default
 *   set holds it; one that declares its own scopes without it, and whose code makes such calls, would stop
 *   working at the update.
 *
 *   WHAT IT DOES. Each such app gets memory:read, and no other word, on its scope allowance and its live
 *   grants (services/app/scope-allowance.ts keepWorkingAppsOnce, rule AI_USE_RECORD_RULE). A word its owner
 *   removed is not given back, and a grant its holder narrowed by hand stays as it is. Each app's owner is
 *   told in the account feed, and the operator with one row on the Security page.
 *
 *   A STEP OF ITS OWN beside ai-data-keep-migration.ts, because that one has run on nodes already and a
 *   once-only step never runs again.
 * @structure APP_AI_RECORD_KEEP_KEY · keepAiRecordsForAppsOnce(storage, config, opts?)
 * @usage
 *   await keepAiRecordsForAppsOnce(storage, config, { existedBefore: before });   // once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 33, F-a2e515a103).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { recordSecurityIncident } from '../security-incident.js';
import { keepWorkingAppsOnce, type KeptApp } from './scope-allowance.js';
import { claimOnceOnlyStep, keptBefore } from '../once-only-step.js';
import { tellAppOwners } from '../rest-scope-keep-working-migration.js';
import { AI_USE_RECORD_RULE } from './scope-needs.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const APP_AI_RECORD_KEEP_KEY = 'migrations.secaudit-2026-12.app-allowance-ai-records';

export interface AiRecordKeepResult {
  /** False on a node that ran it before: nothing was read or written. */
  ran: boolean;
  apps: KeptApp[];
}

/**
 * Give every app published before `existedBefore` memory:read when its AI calls name records and its
 * sign-in does not ask for it, tell each owner and the operator, and record the run. Throws when a write
 * fails, and then leaves no record, so the next start tries again.
 */
export async function keepAiRecordsForAppsOnce(
  storage: Storage,
  config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>,
  opts: { existedBefore?: string } = {},
): Promise<AiRecordKeepResult> {
  const result: AiRecordKeepResult = { ran: false, apps: [] };
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, APP_AI_RECORD_KEEP_KEY);
  if (!claim) return result;
  try {
    result.apps = await keepWorkingAppsOnce(storage, config, keptBefore(claim, opts.existedBefore), {
      only: ['memory:read'], rules: [AI_USE_RECORD_RULE],
      reason: 'kept working: its AI calls name memory records, which asks memory:read since 2026-12-24',
    });
    if (result.apps.length) {
      await tellAppOwners(storage, config, result.apps, APP_AI_RECORD_KEEP_KEY);
      const owners = new Set(result.apps.map(a => a.owner)).size;
      const grants = result.apps.reduce((n, a) => n + a.grants, 0);
      await recordSecurityIncident(storage, config, {
        type: 'scope_words_kept',
        code: 'SCOPE_WORDS_KEPT',
        actorGhii: `system@${config.nodeId}`,
        actorName: 'node',
        source: 'boot',
        detail: `The node gave memory:read to ${result.apps.length} published app(s) of ${owners} owner(s): ${result.apps.map(a => a.appId).join(', ')}. `
          + 'Since 2026-12-24 an app\'s AI call that names a memory record asks memory:read beside ai:use. '
          + 'These apps, published before it, make such calls and do not ask for it. '
          + `${grants} live app grant(s) got the permission. An app's owner removes it with aimeat_app_manage scope_allowance_remove, `
          + 'and the app\'s change log in the App Catalog says why it was kept.',
      });
    }
    await claim.finish({ at: new Date().toISOString(), apps: result.apps.map(a => ({ id: a.appId, words: a.words, grants: a.grants })) });
  } catch (err) {
    await claim.release();
    throw err;
  }
  result.ran = true;
  if (result.apps.length) {
    logger.info(`ai:use: ${result.apps.length} published app(s) whose AI calls name memory records kept memory:read`, { apps: result.apps.map(a => a.appId) });
  }
  return result;
}
