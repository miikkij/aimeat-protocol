/**
 * @file src/services/company/company-portfolio.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's own HTML page: publish it, read what is published, remove it.
 *   This is the company-scale twin of the personal portfolio — same idea (a standalone
 *   document the owner wrote, served on an isolated origin), different address family:
 *   a personal portfolio answers on {user}.portfolio.<apex>, a company's on {slug}.co.<apex>.
 *
 *   Stored as the OWNER's storage file (visibility 'owner') under the owner's GHII, keyed by company id
 *   (`company/{id}/index.html`). Keying on the id rather than the slug means the page
 *   survives anything that ever renames an address, and keeping it under the owner means
 *   the owner's storage quota is the one that applies — a company is not a separate tenant.
 *
 *   Publishing IS the act of choosing the front page: a founder who uploads a page means
 *   for it to be served, and making them then find a dropdown would be a second step that
 *   exists only because the data model has two fields.
 *
 * @structure companyPortfolioKey · publishCompanyPortfolio · getCompanyPortfolio ·
 *   readCompanyPortfolioPage · deleteCompanyPortfolio
 * @usage await publishCompanyPortfolio(config, storage, ownerGhii, companyId, html);
 * @version-history
 *   2026-12-30 — The page is stored only while the owner's account stands (410 ACCOUNT_GONE; security review
 *     R2, note N2).
 *   2026-12-26 — The page takes room of the account's file quota (security review portion 79).
 *   2026-12-16 — Publishing and removing the page write only the front page (storage patchCompany), not
 *     the whole record read before (portion 17).
 *   v1.3.1 — 2026-11-22 — The "looks like HTML" check finds a tag start and a later `>` in linear time;
 *     its pattern backtracked on a large page full of `<` with no `>` (CodeQL js/polynomial-redos,
 *     alert 1830). It admits and refuses the same pages.
 *   v1.3.0 — 2026-10-18 — publishCompanyPortfolio takes `pointAddress`: false stores the page and leaves
 *     the address as it is, which the publish gate uses while the owner is asked (plan doc-mvcn6c7e4e5q, V4).
 *   v1.2.0 — 2026-10-17 — SECURITY: the page file is stored with visibility 'owner'. The company
 *     origin serves it from storage while it is the front page; a public file stayed readable at
 *     /v1/pub after the front page moved elsewhere (plan doc-mvcn6c7e4e5q, V0.3; migration 0103).
 *   v1.1.0 — 2026-10-08 — The page carries an AI-provenance record decided from its writer
 *     (provenanceForWrite); readCompanyPortfolioPage replaces readCompanyPortfolioHtml and gives the
 *     serving path the page and its record.
 *   v1.0.0 — 2026-08-08 — A company's own front page as raw HTML.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AiProvenanceRecordRow, StorageFileRecord } from '../../storage/interface.js';
import { accountsNow } from '../account/late-write.js';
import { provenanceForWrite, storeHeldProvenance } from '../ai-provenance/provenance.js';
import { staysInDatabase } from '../app-space-record/file-write.js';
import { checkStorageQuota } from '../quota/quota.js';
import { fileRoom, writeInRoom } from '../quota/room.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { CompanyError, requireOwnCompany } from '../company-record/own-company.js';

/** Where a company's page lives in the owner's storage namespace. */
export function companyPortfolioKey(companyId: string): string {
  return `company/${companyId}/index.html`;
}

export interface CompanyPortfolioStatus {
  published: boolean;
  sizeBytes: number;
  updatedAt: string | null;
}

/** The size ceiling, shared with the personal portfolio so one page cannot outgrow the other. */
function maxBytes(config: AimeatConfig): number {
  return (config.portfolioMaxSizeKb ?? 512) * 1024;
}

/**
 * Replaces the company's page and points the address at it. Returns the updated company so
 * the caller can report the front page without a second read.
 */
export async function publishCompanyPortfolio(
  config: AimeatConfig, storage: Storage, ownerGhii: string, companyId: string, html: string,
  /** Who wrote the page (GHII, GAII or GEAI), for its AI-provenance record. An agent that says
   *  nothing is stamped model-written (Mint-3); a person writing in person is not. */
  writer?: { principal: string; pipeline: string },
  /** false: store the page and leave the address as it is (the publish gate asks the owner first). */
  pointAddress = true,
): Promise<{ company: CompanyRecord; status: CompanyPortfolioStatus }> {
  // The page and its provenance record are stored only while these stand; an account erased meanwhile throws
  // AccountGoneError (410), and no file stays under its freed name, as for the personal page
  // (portfolio/page-write.ts). Read before the company, which an account erased by now does not own.
  const accounts = await accountsNow(storage, null, [ownerGhii, ...(writer ? [writer.principal] : [])]);
  const company = await requireOwnCompany(storage, ownerGhii, companyId);

  const trimmed = (html ?? '').trim();
  if (!trimmed) throw new CompanyError('INVALID_PORTFOLIO', 400, 'The page is empty');
  const data = Buffer.from(trimmed, 'utf-8');
  if (data.length > maxBytes(config)) {
    throw new CompanyError('QUOTA_EXCEEDED', 413,
      `The page exceeds the ${config.portfolioMaxSizeKb ?? 512}KB limit`);
  }
  // Anything that is not a document would be served as text/html anyway, so refusing here is
  // the difference between a clear error now and a blank white address later.
  // A tag start and a `>` after it, found with one search and one indexOf: the pattern
  // /<[a-z!][\s\S]*>/ backtracked over every `<` in a large page that has no `>` after it.
  const tagStart = trimmed.search(/<[a-z!]/i);
  if (tagStart === -1 || trimmed.indexOf('>', tagStart + 2) === -1) {
    throw new CompanyError('INVALID_PORTFOLIO', 400, 'The page does not look like HTML');
  }

  const key = companyPortfolioKey(company.id);
  // The page is one of the account's files, so it takes room of the account's file quota as they do
  // (stored-files/write.ts); a page that replaces an earlier one counts the difference.
  const fits = (others = 0) => checkStorageQuota(config, storage, ownerGhii, data.length, undefined, 'text/html', others, key);
  const measuredAt = performance.now();
  const quota = await fits();
  const full = (reason: string | undefined) => new CompanyError('QUOTA_EXCEEDED', 413, reason ?? 'The account\'s file storage is full.');
  if (!quota.allowed) throw full(quota.reason);
  // The record is held until the page has landed: a public page makes it resolvable by anyone.
  const held: AiProvenanceRecordRow[] = [];
  const aiProvenanceId = writer ? await provenanceForWrite(storage, {
    principal: writer.principal, content: data, pipeline: writer.pipeline,
    surface: { visibility: 'public', humanAudience: true },
    labelPolicy: config.aiLabelPublic, nodeId: config.nodeId, baseUrl: config.baseUrl,
    enabled: config.aiProvenance, held,
  }) : undefined;
  const now = new Date().toISOString();
  const page: StorageFileRecord = {
    key,
    ownerGaii: ownerGhii,
    visibility: 'owner',
    mimeType: 'text/html',
    size: data.length,
    data,
    createdAt: now,
    ...(aiProvenanceId ? { aiProvenanceId } : {}),
  };
  const deps = { storage, config };
  const room = fileRoom(deps, ownerGhii, quota.addedBytes ?? 0, fits, { bytes: quota.currentBytes, at: measuredAt });
  const landed = await writeInRoom(deps, room, async () => {
    await storage.deleteStorageFile(ownerGhii, key);
    return storage.createStorageFile(page, write => accounts.write(write));
  }, () => staysInDatabase(storage, page));
  if (!landed.ok) throw full(landed.reason);
  if (held.length) await accounts.write(() => storeHeldProvenance(storage, held));

  let updated = company;
  if (pointAddress && company.frontPage.kind !== 'portfolio') {
    // Only the front page is written, so a detail changed since the read above keeps its new value (portion 17).
    const patch = { frontPage: { kind: 'portfolio' as const, target: '' }, updatedAt: now };
    await storage.patchCompany(company.id, patch);
    updated = { ...company, ...patch };
  }
  return { company: updated, status: { published: true, sizeBytes: data.length, updatedAt: now } };
}

/** What is published, without moving the bytes — the shape the settings UI reads. */
export async function getCompanyPortfolio(
  storage: Storage, ownerGhii: string, companyId: string,
): Promise<CompanyPortfolioStatus> {
  const company = await requireOwnCompany(storage, ownerGhii, companyId);
  const file = await storage.getStorageFile(ownerGhii, companyPortfolioKey(company.id));
  if (!file) return { published: false, sizeBytes: 0, updatedAt: null };
  return { published: true, sizeBytes: file.size, updatedAt: file.createdAt };
}

/**
 * The page and its AI-provenance record, for the serving path, which sends the record's marks.
 * Takes the company record (the co origin already resolved it from the slug) so serving never
 * needs a second ownership check.
 */
export async function readCompanyPortfolioPage(
  storage: Storage, company: CompanyRecord,
): Promise<{ html: string; aiProvenanceId?: string } | null> {
  const file = await storage.getStorageFile(company.ownerGhii, companyPortfolioKey(company.id));
  return file ? { html: file.data.toString('utf-8'), ...(file.aiProvenanceId ? { aiProvenanceId: file.aiProvenanceId } : {}) } : null;
}

/**
 * Removes the page. The address falls back to serving nothing rather than silently keeping a
 * front-page setting that points at a document which no longer exists.
 */
export async function deleteCompanyPortfolio(
  storage: Storage, ownerGhii: string, companyId: string,
): Promise<CompanyRecord> {
  const company = await requireOwnCompany(storage, ownerGhii, companyId);
  await storage.deleteStorageFile(ownerGhii, companyPortfolioKey(company.id));
  if (company.frontPage.kind !== 'portfolio') return company;
  // Only the front page is written, so a detail changed since the read above keeps its new value (portion 17).
  const patch = { frontPage: { kind: 'none' as const, target: '' }, updatedAt: new Date().toISOString() };
  await storage.patchCompany(company.id, patch);
  const next: CompanyRecord = { ...company, ...patch };
  return next;
}
