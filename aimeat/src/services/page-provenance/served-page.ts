/**
 * @file src/services/page-provenance/served-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provenance records of the pages a node serves to anyone although their stored
 *   file is owner-only: a person's welcome page while it is switched on, and a company front page
 *   while the company's address points at it.
 *
 *   WHY. Since plan doc-mvcn6c7e4e5q V0.3 (2026-10-17) these page files are stored with visibility
 *   'owner', so a page switched off is not readable at /v1/pub. The page is still served on its own
 *   origin while it is on, and the record its label links to must resolve for the same visitors:
 *   the SQL predicate (PUBLICLY_LINKED) asks only the stored visibility and answered 404 for a page
 *   anyone could open (e2e-storage-file-provenance B10). Decided here from the same switches the
 *   origins serve on, so a page switched off takes its record back to 404 with nothing to remember.
 *   A page that opens for signed-in or chosen people only (services/page/access.ts pageNeedsSignIn)
 *   is not served to anyone, and its record is not either.
 * @structure servedPageProvenanceIds(storage, config, ids) · servedPageProvenanceIn(storage, config, query)
 * @usage for (const id of await servedPageProvenanceIds(storage, config, rest)) visible.add(id);
 * @version-history
 *   2026-12-28 — A welcome page a moderator decided against opens no record (security review portion 85, H-6).
 *   2026-12-27 — A closed account's page, and a record a moderator decided against, opens no record
 *     (consumer accounts phase 5).
 *   v1.1.0 — 2026-12-23 — A page that needs a sign-in does not open its record to anyone, and an
 *     inactive company serves none. servedPageProvenanceIn(): the records of served pages for a content
 *     hash or a report's population, which found none (security review portion 38, coherence C1).
 *   v1.0.0 — 2026-10-18 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { PORTFOLIO_HTML_KEY, portfolioReadGaiis, portfolioSwitchState } from '../portfolio-record/config.js';
import { companyPortfolioKey } from '../company/company-portfolio.js';
import { pageNeedsSignIn } from '../page/access.js';
import { contentWithheld } from '../../storage/withheld.js';

/** The record ids of the pages one account serves to anyone now. */
async function servedByOwner(storage: Storage, config: AimeatConfig, ownerGhii: string): Promise<Set<string>> {
  const out = new Set<string>();
  const owner = localAccountOf(ownerGhii);
  if (!owner) return out;
  // The welcome page: served while its switch is on, from the first identity that holds a page, and while no
  // moderator decided against it (services/portfolio-record/published.ts).
  const page = await portfolioSwitchState(storage, owner, config.nodeId);
  if (page.enabled === true && !contentWithheld(ownerGhii, 'portfolio', ownerGhii) && !pageNeedsSignIn(config, page.access)) {
    for (const gaii of await portfolioReadGaiis(storage, owner, config.nodeId)) {
      const meta = await storage.getStorageFileMeta(gaii, PORTFOLIO_HTML_KEY);
      if (!meta) continue;
      if (meta.aiProvenanceId) out.add(meta.aiProvenanceId);
      break;
    }
  }
  // A company front page: served while the company's address points at its page.
  for (const company of await storage.listCompanies({ ownerGhii, limit: 200 })) {
    if (company.status !== 'active' || company.frontPage.kind !== 'portfolio') continue;
    if (pageNeedsSignIn(config, company.frontPageAccess)) continue;
    const meta = await storage.getStorageFileMeta(ownerGhii, companyPortfolioKey(company.id));
    if (meta?.aiProvenanceId) out.add(meta.aiProvenanceId);
  }
  return out;
}

/** Of these record ids, the ones whose content is a page served to anyone now. */
export async function servedPageProvenanceIds(storage: Storage, config: AimeatConfig, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (ids.length === 0) return out;
  const served = new Map<string, Set<string>>();
  for (const row of await storage.getAiProvenanceMany(ids)) {
    if (contentWithheld(row.ownerGhii, 'ai_provenance', row.id)) continue;
    let pages = served.get(row.ownerGhii);
    if (!pages) served.set(row.ownerGhii, pages = await servedByOwner(storage, config, row.ownerGhii));
    if (pages.has(row.id)) out.add(row.id);
  }
  return out;
}

/** Where the page files are kept: the welcome page's key and a company page's (companyPortfolioKey). */
const PAGE_KEYS = [{ prefix: PORTFOLIO_HTML_KEY, suffix: '' }, { prefix: 'company/', suffix: '/index.html' }];

/** The most page records one lookup reads; a report says so when it reaches them. */
export const PAGE_SCAN_LIMIT = 1000;

/**
 * The records of served pages with one content hash, or in a report's population (one account or the
 * node, since a day), that the SQL rule counts private. `capped` when there were more candidates than
 * one lookup reads.
 */
export async function servedPageProvenanceIn(
  storage: Storage, config: AimeatConfig, query: { contentHash: string } | { scan: { ownerGhii?: string; since?: string } },
): Promise<{ ids: Set<string>; capped: boolean }> {
  const candidates = await storage.fileProvenanceIds({ keys: PAGE_KEYS, limit: PAGE_SCAN_LIMIT, ...query });
  return { ids: await servedPageProvenanceIds(storage, config, candidates), capped: candidates.length >= PAGE_SCAN_LIMIT };
}
