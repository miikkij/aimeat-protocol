/**
 * @file src/services/app/provenance-keep-migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that lets the apps published before 2026-12-23 keep stating how the
 *   content they write was made.
 *
 *   WHY. An app acts in its owner's name, so a write that stated `ai_provenance` was taken as the
 *   owner's own statement and asked the app for nothing. It now asks provenance:write, the permission
 *   the consent screen already offers for it (services/ai-provenance/provenance-rights.ts). An app that makes such
 *   statements and never asked for the permission would have its writes refused at the update.
 *
 *   WHAT IT DOES. Each such app gets provenance:write, on its scope allowance and its live grants
 *   (services/app/scope-allowance.ts keepWorkingAppsOnce, rule PROVENANCE_DECLARE_RULE), and no other
 *   word. A word its owner removed is not given back, and a grant its holder narrowed by hand stays as
 *   it is. Each app's owner is told in the account feed, and the operator with one row on the Security
 *   page. The statement such an app made through its owner's account before is the one it makes after.
 * @structure APP_PROVENANCE_KEEP_KEY · keepProvenanceForAppsOnce(storage, config, opts?)
 * @usage
 *   await keepProvenanceForAppsOnce(storage, config, { existedBefore: before });   // once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38, F-716234f5ea).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { PROVENANCE_WRITE_SCOPE } from '../ai-provenance/provenance-rights.js';
import { claimOnceOnlyStep, keptBefore } from '../once-only-step.js';
import { tellAppOwners } from './rest-scope-keep-working-migration.js';
import { recordSecurityIncident } from '../security-incident.js';
import { keepWorkingAppsOnce, type KeptApp } from './scope-allowance.js';
import { PROVENANCE_DECLARE_RULE } from './scope-needs.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const APP_PROVENANCE_KEEP_KEY = 'migrations.secaudit-2026-12.app-allowance-provenance';

export interface ProvenanceKeepResult {
  /** False on a node that ran it before: nothing was read or written. */
  ran: boolean;
  apps: KeptApp[];
}

/**
 * Give provenance:write to every app published before `existedBefore` that states how its content was
 * made and does not ask for the permission, tell each owner and the operator, and record the run.
 * Throws when a write fails, and then leaves no record, so the next start tries again.
 */
export async function keepProvenanceForAppsOnce(
  storage: Storage,
  config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>,
  opts: { existedBefore?: string } = {},
): Promise<ProvenanceKeepResult> {
  const result: ProvenanceKeepResult = { ran: false, apps: [] };
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, APP_PROVENANCE_KEEP_KEY);
  if (!claim) return result;
  try {
    result.apps = await keepWorkingAppsOnce(storage, config, keptBefore(claim, opts.existedBefore), {
      only: [PROVENANCE_WRITE_SCOPE], rules: [PROVENANCE_DECLARE_RULE],
      reason: 'kept working: it states how the content it writes was made, which asks provenance:write since 2026-12-23',
    });
    if (result.apps.length) {
      await tellAppOwners(storage, config, result.apps, APP_PROVENANCE_KEEP_KEY);
      await tellOperator(storage, config, result.apps);
    }
    await claim.finish({ at: new Date().toISOString(), apps: result.apps.map(a => ({ id: a.appId, words: a.words, grants: a.grants })) });
  } catch (err) {
    await claim.release();
    throw err;
  }
  result.ran = true;
  if (result.apps.length) {
    logger.info(`${PROVENANCE_WRITE_SCOPE}: ${result.apps.length} published app(s) that state how their content was made kept the permission for it`,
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
    detail: `The node gave ${PROVENANCE_WRITE_SCOPE} to ${apps.length} published app(s) of ${owners} owner(s): ${apps.map(a => a.appId).join(', ')}. `
      + 'Since 2026-12-23 an app that states how the content it writes was made (whether AI wrote it, whether a person reviewed it) asks this permission. '
      + 'These apps, published before it, make such statements and do not ask for it. '
      + `${grants} live app grant(s) got the permission. An app's owner removes it with aimeat_app_manage scope_allowance_remove, `
      + 'and the app\'s change log in the App Catalog says why it was kept.',
  });
}
