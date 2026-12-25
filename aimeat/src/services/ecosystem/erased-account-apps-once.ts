/**
 * @file src/services/ecosystem/erased-account-apps-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Once per node, after it answers requests: what ecosystem apps left in accounts that were
 *   erased before 2026-12-25 is removed. An account deletion did not look for the apps the person had
 *   removed earlier, nor for the account's subscription record, and the account name is released, so
 *   both stood under a name somebody else can register.
 *
 *   Only a name that no account holds is settled. A name that is held now keeps everything: whether its
 *   rows are the holder's or an earlier holder's cannot be told from them. One account is settled per
 *   transaction (storage eraseRemovedAppsOfErasedAccount, which checks the name again), so requests and
 *   other work run between two accounts. A step that throws leaves no finished record, and the next
 *   start does the rest.
 * @structure ERASED_ACCOUNT_APPS_KEY · clearAppsOfErasedAccountsOnce(storage, config)
 * @usage queueAfterListen('apps of erased accounts', () => clearAppsOfErasedAccountsOnce(storage, config));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isAppIdentityOf } from '../../storage/removed-app-columns.js';
import { localAccountOf, validateOwnerName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { eraseSubscriptionsOf, ownerSubscriptionsKey } from './events.js';

/** The record that says the step ran. */
export const ERASED_ACCOUNT_APPS_KEY = 'migrations.2026-12-25.apps-of-erased-accounts';

export interface ErasedAccountAppsResult {
  /** Erased accounts whose removed apps had left something. */
  accounts: number;
  /** The app identities settled. */
  apps: number;
  /** The subscription records removed. */
  subscriptions: number;
}

/** Can an account have had this name, and does none have it now? */
async function released(storage: Storage, nodeId: string, owner: string): Promise<boolean> {
  if (validateOwnerName(owner) !== null) return false;
  return !(await storage.getOwner(owner)) && !(await storage.getGHII(`${owner}@${nodeId}`));
}

/** Remove what removed apps and subscriptions left in erased accounts. Null when the step ran before or runs elsewhere. */
export async function clearAppsOfErasedAccountsOnce(storage: Storage, config: AimeatConfig): Promise<ErasedAccountAppsResult | null> {
  const { nodeId } = config;
  const system = `system@${nodeId}`;
  const claim = await claimOnceOnlyStep(storage, system, ERASED_ACCOUNT_APPS_KEY);
  if (!claim) return null;
  try {
    const began = new Date().toISOString();
    const out: ErasedAccountAppsResult = { accounts: 0, apps: 0, subscriptions: 0 };

    const byOwner = new Map<string, string[]>();
    for (const id of await storage.listRemovedAppIdentities(nodeId)) {
      const owner = localAccountOf(id);
      if (owner && isAppIdentityOf(id, owner, nodeId)) byOwner.set(owner, [...(byOwner.get(owner) ?? []), id]);
    }
    for (const [owner, identities] of byOwner) {
      if (!await released(storage, nodeId, owner)) continue;
      const r = await storage.eraseRemovedAppsOfErasedAccount({ owner, nodeId, identities });
      if (!r.settled) continue;
      out.accounts++;
      out.apps += r.apps;
    }

    const prefix = ownerSubscriptionsKey('');
    for (const rec of await storage.listMemory(system, { prefix })) {
      const owner = rec.key.slice(prefix.length);
      // Up to the start of this step: a person who registers the name meanwhile keeps what they add.
      if (await released(storage, nodeId, owner) && await eraseSubscriptionsOf(storage, nodeId, owner, began)) out.subscriptions++;
    }

    await claim.finish({ state: 'done', at: new Date().toISOString(), ...out });
    if (out.apps || out.subscriptions) logger.info('Removed what ecosystem apps left in erased accounts', { ...out });
    return out;
  } catch (err) {
    await claim.release();
    throw err;
  }
}
