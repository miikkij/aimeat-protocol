/**
 * @file src/services/portfolio/one-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One account, one welcome page. The page is a file under one of the account's identities
 *   (the first agent, or the account before it has one), and the page that is served is the first one
 *   found (config.ts portfolioReadGaiis). So an earlier page under another identity is served by nobody
 *   and comes back when the present one goes. Two moves keep that from happening:
 *
 *   - A new page removes the account's earlier ones (dropEarlierPages, after a publish).
 *   - An agent that is removed leaves the present page to the account (keepPageOfRemovedAgent, before the
 *     delete): the same file under the account, with its settings, so the page stays as open, as limited
 *     or as switched off as it was. An earlier page under another identity is removed, not served.
 *
 *   The file changes holder and nothing else about it does (storage reassignStorageFile): its bytes, its
 *   time and its AI-provenance record stay, so the permission to read the owner's memory, which goes by
 *   the bytes (read-hold.ts), stays too.
 * @structure dropEarlierPages · keepPageOfRemovedAgent
 * @usage
 *   await dropEarlierPages(deps, target);              // page-write.ts, when the new page is stored
 *   await keepPageOfRemovedAgent(deps, agent.gaii);    // services/agents/remove-agent.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U9).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { mergePortfolioConfig, portfolioConfigInForce, portfolioReadGaiis, PORTFOLIO_HTML_KEY } from '../portfolio-record/config.js';

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };

const identitiesOf = (deps: Deps, gaii: string): Promise<string[]> =>
  portfolioReadGaiis(deps.storage, localAccountName(ownerGhiiOf(gaii)), deps.config.nodeId);

/** Remove every page of the account but the one under `keep`. */
export async function dropEarlierPages(deps: Deps, keep: string): Promise<void> {
  for (const gaii of await identitiesOf(deps, keep)) {
    if (gaii !== keep) await deps.storage.deleteStorageFile(gaii, PORTFOLIO_HTML_KEY);
  }
}

/** The identity whose page is served now, or null when the account has no page. */
async function holderOfPage(deps: Deps, gaiis: readonly string[]): Promise<string | null> {
  for (const gaii of gaiis) {
    if (await deps.storage.getStorageFileMeta(gaii, PORTFOLIO_HTML_KEY)) return gaii;
  }
  return null;
}

/**
 * Before the agent `gaii` is deleted: when the page that is served is the agent's, the account takes it
 * over, and the account's settings are complete without the agent's record. A page under another identity
 * stays where it is, and the agent's own earlier copy goes with the agent.
 *
 * Safe when the delete that follows fails: the account serves the page itself from here on. It throws when
 * the store refuses, and the removal then changes nothing, as with what the agent wrote into a workspace.
 */
export async function keepPageOfRemovedAgent(deps: Deps, gaii: string): Promise<void> {
  const { storage } = deps;
  const ghii = ownerGhiiOf(gaii);
  const gaiis = await identitiesOf(deps, gaii);
  const holder = await holderOfPage(deps, gaiis);
  if (!holder) return;
  // The settings first: the page is never the account's before its switch and its limit are.
  if (await portfolioConfigInForce(storage, [gaii])) await mergePortfolioConfig(storage, ghii, {});
  if (holder !== gaii) return;
  // Every other copy is an earlier page. The account's own gives way to the present one, and another
  // agent's would be found before it.
  await dropEarlierPages(deps, gaii);
  if (await storage.reassignStorageFile(gaii, PORTFOLIO_HTML_KEY, ghii, PORTFOLIO_HTML_KEY)) emitChange('portfolio');
}
