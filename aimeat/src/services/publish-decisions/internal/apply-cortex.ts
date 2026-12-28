/**
 * @file src/services/publish-decisions/internal/apply-cortex.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved publish request for a cortex library: it becomes public, as the owner,
 *   through setCortexVisibility (services/cortex/visibility.ts), the write POST
 *   /v1/cortex/:name/visibility runs (plan doc-mvcn6c7e4e5q, V4).
 *
 *   THE OWNER APPROVED WHAT THEY SAW. The request carries the cortex's version and the digest of its
 *   manifest and served libraries (content-digests.ts), so a cortex deleted, redeployed (under a new
 *   version or with a new manifest under the same one), installed again or given another level since
 *   is not made public.
 * @structure applyCortexPublish(ctx, ownerGhii, request)
 * @usage PUBLISH_APPLIERS.cortex (appliers.ts)
 * @version-history
 *   2026-12-28 — The answer names the parts of the cortex that stayed closed, as `skipped` (security review
 *     portion 87, C-1).
 *   2026-12-25 — A cortex whose boards would pass the account's number of public boards is not published.
 *   2026-10-22 — The applier compares the request's content digest (`target.digest`) with the
 *     cortex's manifest and libraries as well as the version: a PUT kept the version with a new
 *     manifest, or an uninstall and install again brought other libraries under it, and the owner's
 *     approval of the old request published them (secaudit 2026-10,
 *     apply-cortex.ts:applyCortexPublish:version-not-bound-to-manifest-or-reinstalled-libs).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4).
 */
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';
import { setCortexVisibility } from '../../cortex/visibility.js';
import { partsPublicRefusal } from '../../cortex/parts.js';
import { isOperatorAccount } from '../../../utils/operator-account.js';
import { cortexContentDigest } from '../../publish-requests/content-digests.js';
import { localAccountName } from '../../../utils/gaii.js';

export async function applyCortexPublish(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const name = String(request.target.name ?? '');
  const ext = name ? await ctx.storage.getCortexExtension(name) : null;
  if (!ext) return { ok: false, reason: 'the cortex library was uninstalled' };
  // installedBy is the installing account's bare name, an agent's install included.
  if (ext.installedBy !== localAccountName(ownerGhii)) return { ok: false, reason: 'the cortex library is not on this account' };
  if (ext.version !== String(request.target.version)) return { ok: false, reason: 'the cortex library changed after the request was made' };
  // A redeploy may keep the version with a new manifest, and an uninstall and install again may
  // bring other libraries under it, so the digest the request was filed with is compared too. A
  // request filed before the digest existed carries none and is held to its version alone, as it
  // was; deleteCortex settles those.
  if (typeof request.target.digest === 'string' && await cortexContentDigest(ctx.storage, ext) !== request.target.digest) {
    return { ok: false, reason: 'the cortex library changed after the request was made' };
  }
  if (ext.visibility === 'public') return { ok: true };
  if (ext.visibility !== request.change.from) return { ok: false, reason: 'who may see the cortex library changed after the request was made' };
  // Its boards open with it, inside the number of public boards an account may keep.
  const account = await ctx.storage.getOwner(ext.installedBy);
  const full = await partsPublicRefusal(ctx, ext, !!account && isOperatorAccount(account));
  if (full) return { ok: false, reason: full.message };
  const updated = await setCortexVisibility(ctx, name, 'public');
  if (!updated) return { ok: false, reason: 'the cortex library was uninstalled' };
  // The parts that stayed closed: a label caps them, or the account closed them itself.
  return { ok: true, ...(updated.partsKeptClosed ? { skipped: updated.partsKeptClosed.map(p => p.name) } : {}) };
}
