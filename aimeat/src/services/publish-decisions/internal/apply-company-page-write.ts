/**
 * @file src/services/publish-decisions/internal/apply-company-page-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner allowed a writer without company:write to change the page their company shows
 *   at its address through the file routes (services/company/company-page-key.ts filed it). That writer
 *   may write and remove `company/<id>/index.html` from now on, as it could before the rule. A company
 *   gone or moved to another account since, or a writer no longer waiting on this request, ends the
 *   request `outdated`.
 *
 *   The kind 'company-facts-write' is the same answer about the company's public facts, for an app that
 *   writes `company.public.<slug>` through the memory routes (services/company/company-facts-key.ts).
 * @structure applyCompanyPageWrite · applyCompanyFactsWrite
 * @usage registered in appliers.ts under the kinds 'company-page-write' and 'company-facts-write'
 * @version-history
 *   v1.2.0 — 2026-12-27 — The yes is kept for the app the request names, with its publisher (change prover).
 *   v1.1.0 — 2026-12-26 — applyCompanyFactsWrite (security review portion 79, F-625e24d7b2).
 *   v1.0.0 — 2026-11-01 — Initial (secaudit2026oct31w2 round 11).
 */
import { allowCompanyFactsWriter, allowCompanyPageWriter } from '../../company/company-page-key.js';
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';

export async function applyCompanyPageWrite(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const companyId = String(request.target.company ?? '');
  const writer = String(request.target.writer ?? '');
  if (!companyId || !writer) return { ok: false, reason: 'the request names no company page' };
  const changed = await allowCompanyPageWriter(ctx, ownerGhii, companyId, writer, request.id, request.requested_by.app);
  return changed ? { ok: true } : { ok: false, reason: 'the company is gone, or the writer no longer waits for this answer' };
}

export async function applyCompanyFactsWrite(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const companyId = String(request.target.company ?? '');
  const writer = String(request.target.writer ?? '');
  if (!companyId || !writer) return { ok: false, reason: 'the request names no company' };
  const changed = await allowCompanyFactsWriter(ctx, ownerGhii, companyId, writer, request.id, request.requested_by.app);
  return changed ? { ok: true } : { ok: false, reason: 'the company is gone, or the app no longer waits for this answer' };
}
