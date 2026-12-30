/**
 * @file src/services/publish-decisions/internal/apply-file.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved publish request for a stored file: the file becomes public, as the owner,
 *   through changeStorageFileVisibility (services/stored-files/write.ts), the change both PATCH
 *   visibility routes make (plan doc-mvcn6c7e4e5q, V4).
 *
 *   THE OWNER APPROVED WHAT THEY SAW. The request carries the file's `created_at` and `size` when it
 *   was asked; every write to the key rewrites `created_at`. A file that was deleted, uploaded again or
 *   given another level since is not made public: the approval would otherwise publish bytes nobody
 *   looked at. The request also carries the sha256 of the bytes (`digest`, ask.ts), because an
 *   overwrite can match both the time and the size.
 * @structure applyFilePublish(ctx, ownerGhii, request)
 * @usage PUBLISH_APPLIERS.file (appliers.ts)
 * @version-history
 *   2026-12-30 — The level is written only while the row is the version that was compared with the request, so
 *     bytes that land in between are not published on the approval (security review R2-1).
 *   2026-12-14 — The bytes are compared with the digest the request was filed with: an overwrite with
 *     the same creation time and size is outdated, not published. A request without a digest applies
 *     on the time and size as before.
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4: stored files).
 */
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';
import { namespaceOfOwner } from './apply-memory.js';
import { changeStorageFileVisibility } from '../../stored-files/write.js';
import { storedFileDigest } from '../../publish-requests/content-digests.js';
import { pubEmbedUrl } from '../../record/doc-images.js';

export async function applyFilePublish(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const owner = String(request.target.owner ?? '');
  const key = String(request.target.key ?? '');
  if (!owner || !key || !namespaceOfOwner(owner, ownerGhii)) return { ok: false, reason: 'the file is not on this account' };
  // The level is written on the version of the row that was compared here. When another change came between,
  // the row is read and compared again: new tags or a move to another store do not lose the approval.
  for (let attempt = 0; attempt < APPLY_ATTEMPTS; attempt++) {
    const applied = await applyOnce(ctx, owner, key, request);
    if (applied) return applied;
  }
  return { ok: false, reason: 'the file kept changing while it was being made public' };
}

/** How many times the file is read, compared and written before the approval is answered as not applied. */
const APPLY_ATTEMPTS = 5;

/** One read, comparison and write. Null: the row changed in between, and nothing was written. */
async function applyOnce(ctx: PublishStoreCtx, owner: string, key: string, request: PublishRequest): Promise<PublishApplyResult | null> {
  const file = await ctx.storage.getStorageFileMeta(owner, key);
  if (!file) return { ok: false, reason: 'the file was deleted' };
  if (file.createdAt !== String(request.target.created_at) || file.size !== Number(request.target.size)) {
    return { ok: false, reason: 'the file was uploaded again after the request was made' };
  }
  // The bytes the request was filed with (ask.ts): an overwrite with the same creation time and size
  // is other content. A request filed before the digest existed carries none and is held to the time
  // and size alone, as it was.
  if (typeof request.target.digest === 'string' && await storedFileDigest(ctx.storage, owner, key) !== request.target.digest) {
    return { ok: false, reason: 'the file was uploaded again after the request was made' };
  }
  const url = `${ctx.config.baseUrl.replace(/\/+$/, '')}${pubEmbedUrl(owner, key)}`;
  if (file.visibility === 'public') return { ok: true, url };
  if (file.visibility !== request.change.from) return { ok: false, reason: 'who may read the file changed after the request was made' };
  // The owner in person: no publish gate is asked, because the owner approved it.
  const changed = await changeStorageFileVisibility({ storage: ctx.storage, config: ctx.config }, owner, key, 'public',
    { expect: { rowVersion: file.rowVersion } });
  if (!changed.ok && changed.code === 'CONFLICT') return null;
  if (!changed.ok) return { ok: false, reason: changed.code === 'NOT_FOUND' ? 'the file was deleted' : changed.message };
  return { ok: true, url };
}
