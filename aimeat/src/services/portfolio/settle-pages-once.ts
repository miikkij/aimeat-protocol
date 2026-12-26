/**
 * @file src/services/portfolio/settle-pages-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that applies the welcome page settings an owner saved beside the record
 *   their page is served from.
 *
 *   WHY. A page made before the first agent keeps its settings under the person. Until 2026-12-26 a
 *   settings save made after an agent was connected went to a new record under that agent, and the page
 *   went on being served from the older one. The Portfolio page showed the new record, so an owner who
 *   switched the page off, or chose who may open it, read that it was so while anyone still opened it.
 *
 *   WHAT IT ACTS ON. An account whose page is served from the person's record, and whose first agent holds
 *   a settings record written after it: the later one is what the owner chose last. Its settings are
 *   merged onto the served record, except the ones that would open the page to more people (switching it
 *   on, a wider `access`, the search listing switched on): those the owner sees on the Portfolio page and
 *   chooses again there. The agent's record stays as it is. No other account is touched.
 * @structure SETTLED_WELCOME_PAGES_KEY · settleWelcomePagesOnce(storage, config)
 * @usage
 *   await settleWelcomePagesOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — security review portion 64 (F-0b03867589).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { pageAccessOf } from '../page/access.js';
import { PORTFOLIO_CONFIG_KEY, mergePortfolioConfig } from './config.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const SETTLED_WELCOME_PAGES_KEY = 'migrations.2026-12-26.settled-welcome-pages';

type Settings = Record<string, unknown>;

/** What of the later settings goes onto the served record: everything that opens the page to nobody new. */
function settled(served: Settings, later: Settings): Settings {
  const { enabled, access, seoIndex, ...rest } = later;
  const narrows = pageAccessOf(access) !== 'anyone'
    && (pageAccessOf(served.access) === 'anyone' || pageAccessOf(access).startsWith('organism:'));
  return {
    ...rest,
    ...(enabled === false ? { enabled } : {}),
    ...(narrows ? { access } : {}),
    ...(seoIndex === false ? { seoIndex } : {}),
  };
}

/**
 * Apply those settings, once on this node. Throws when a write fails, and then leaves no finished record,
 * so the next start tries again.
 * @returns how many pages got settings, or null on a node that ran the step before
 */
export async function settleWelcomePagesOnce(storage: Storage, config: AimeatConfig): Promise<{ pages: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, SETTLED_WELCOME_PAGES_KEY);
  if (!claim) return null;
  let pages = 0;
  try {
    const people = await storage.listGHIIs();
    const agentsOf = await storage.getAgentsByOwners(people.map(p => p.username));
    const pairs = people.flatMap(p => { const first = agentsOf[p.username]?.[0]?.gaii; return first ? [{ own: p.ghii, first }] : []; });
    const rows = pairs.length ? await storage.listMemoryForOwners(pairs.flatMap(p => [p.own, p.first]), { prefix: PORTFOLIO_CONFIG_KEY }) : [];
    const at = new Map(rows.filter(r => r.key === PORTFOLIO_CONFIG_KEY && r.value && typeof r.value === 'object').map(r => [r.ownerGaii, r]));
    for (const { own, first } of pairs) {
      const served = at.get(own);
      const later = at.get(first);
      if (!served || !later || later.updatedAt <= served.updatedAt) continue;
      if (!(served.value as Settings).enabled || (later.value as Settings).enabled) continue;
      const patch = settled(served.value as Settings, later.value as Settings);
      if (Object.keys(patch).length === 0) continue;
      await mergePortfolioConfig(storage, own, patch);
      pages++;
    }
    await claim.finish({ at: new Date().toISOString(), pages });
  } catch (err) {
    await claim.release();
    throw err;
  }
  if (pages) logger.info(`portfolio: the settings saved last were applied to ${pages} welcome page(s)`);
  return { pages };
}
