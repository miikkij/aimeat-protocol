/**
 * @file src/services/portfolio/page-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing one owner's welcome page. Moved out of routes/portfolio.ts unchanged on
 *   2026-11-13, so the MCP tool aimeat_portfolio_publish calls it without importing a route file
 *   (CLAUDE.md, Backend; dependency-cruiser rule mcp-does-not-import-routes). routes/portfolio.ts
 *   re-exports it for its other importers. The page's standalone address is
 *   services/portfolio/standalone-url.ts.
 * @structure writePortfolioHtml
 * @usage const stored = await writePortfolioHtml({ storage, config }, target, data, { principal, pipeline }); if (!stored.ok) refuse;
 * @version-history
 *   v1.3.0 — 2026-12-30 — The page is stored only while the accounts it is for stand (410 ACCOUNT_GONE).
 *   v1.2.0 — 2026-12-26 — A new page removes the account's earlier ones (one-page.ts; security review U9).
 *   v1.1.0 — 2026-12-26 — The page takes room of the account's file quota (security review U9).
 *   v1.0.0 — 2026-11-13 — Moved out of routes/portfolio.ts unchanged (structure programme unit 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AiProvenanceRecordRow, StorageFileRecord } from '../../storage/interface.js';
import { provenanceForWrite, storeHeldProvenance } from '../ai-provenance/provenance.js';
import { staysInDatabase } from '../app-space-record/file-write.js';
import { checkStorageQuota } from '../quota/quota.js';
import { fileRoom, writeInRoom } from '../quota/room.js';
import { PORTFOLIO_HTML_KEY } from '../portfolio-record/config.js';
import { accountsNow, type AccountsNow } from '../account/late-write.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { dropEarlierPages } from './one-page.js';
import { logger } from '../../utils/logger.js';

/**
 * Store one owner's welcome page, replacing whatever was there.
 *
 * Three copies of this existed — this route, the MCP publish tool, and the welcome-mat accept path —
 * and each wrote the same file under the same key with the same visibility. Which identity the page
 * lands under is already resolved in one place (portfolioWriteGaii above); the WRITE had no reason
 * to be resolved in three, and a fourth surface would have made a fourth.
 *
 * The page is one of the account's files and takes room of its file quota, as a company page does
 * (services/company/company-portfolio.ts): a page that replaces an earlier one counts the difference, so
 * one that is not larger always passes. When it does not fit, nothing is written, the earlier page stays,
 * and the caller answers 413 QUOTA_EXCEEDED with the reason.
 *
 * `writer` is who wrote the page, for its AI-provenance record (B10): an agent that writes a page
 * and says nothing about it is stamped model-written (Mint-3), a person writing in person is not.
 * The page is public, so the record resolves for every visitor, and the portfolio origin serves its
 * marks with the page.
 */
export async function writePortfolioHtml(
  deps: { storage: Storage; config: AimeatConfig },
  target: string,
  data: Buffer,
  writer?: { principal: string; pipeline: string },
  /** The accounts the page is for, when the caller read them before it waited for the page's bytes. */
  readAtStart?: AccountsNow,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { storage, config } = deps;
  // The page and its provenance record are stored only while these stand; one erased meanwhile throws
  // AccountGoneError (410), and nothing stays under its freed name, in an object store neither.
  const accounts = readAtStart ?? await accountsNow(storage, null, [ownerGhiiOf(target), ...(writer ? [writer.principal] : [])]);
  const fits = (others = 0) => checkStorageQuota(config, storage, target, data.length, undefined, 'text/html', others, PORTFOLIO_HTML_KEY);
  const measuredAt = performance.now();
  const quota = await fits();
  if (!quota.allowed) return { ok: false, reason: quota.reason ?? 'The account\'s file storage is full.' };
  const held: AiProvenanceRecordRow[] = [];
  const aiProvenanceId = writer ? await provenanceForWrite(storage, {
    principal: writer.principal, content: data, pipeline: writer.pipeline,
    surface: { visibility: 'public', humanAudience: true },
    labelPolicy: config.aiLabelPublic, nodeId: config.nodeId, baseUrl: config.baseUrl,
    enabled: config.aiProvenance, held,
  }) : undefined;
  // The FILE is the owner's: the portfolio origin serves the page from storage while the switch is
  // on, and a public file stayed readable at /v1/pub after its owner took the page off the web.
  const page: StorageFileRecord = {
    key: PORTFOLIO_HTML_KEY,
    ownerGaii: target,
    visibility: 'owner',
    mimeType: 'text/html',
    size: data.length,
    data,
    createdAt: new Date().toISOString(),
    ...(aiProvenanceId ? { aiProvenanceId } : {}),
  };
  const room = fileRoom(deps, target, quota.addedBytes ?? 0, fits, { bytes: quota.currentBytes, at: measuredAt });
  const landed = await writeInRoom(deps, room, async () => {
    await storage.deleteStorageFile(target, PORTFOLIO_HTML_KEY);
    return storage.createStorageFile(page, write => accounts.write(write));
  }, () => staysInDatabase(storage, page));
  if (!landed.ok) return landed;
  // The new page is stored and served. An earlier one that could not be removed is served by nobody, and
  // the next publish or the agent's removal takes it away.
  await dropEarlierPages(deps, target).catch(err => logger.warn('portfolio: an earlier page was not removed', { target, error: String(err) }));
  if (held.length) await accounts.write(() => storeHeldProvenance(storage, held));
  return { ok: true };
}
