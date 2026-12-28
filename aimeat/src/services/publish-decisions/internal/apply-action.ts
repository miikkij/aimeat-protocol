/**
 * @file src/services/publish-decisions/internal/apply-action.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved publish request for an action: it goes into the public catalogue
 *   (services/catalogue/action-ask.ts filed the request) (Jouni, 2026-12-28).
 *
 *   THE OWNER APPROVED WHAT THEY SAW. The request carries the digest of the action's content, because
 *   an action has no version. An action deleted, or changed without the owner being asked again, is
 *   not made public.
 * @structure applyActionPublish(ctx, ownerGhii, request)
 * @usage PUBLISH_APPLIERS.action (appliers.ts)
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';
import { actionContentDigest } from '../../publish-requests/content-digests.js';
import { emitChange } from '../../event-bus.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';

export async function applyActionPublish(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const provider = String(request.target.provider ?? '');
  const id = String(request.target.action_id ?? '');
  // The provider is the owner, or one of their agents or connected apps.
  if (!provider || !id || ownerGhiiOf(provider) !== ownerGhii) return { ok: false, reason: 'the action is not on this account' };
  const action = await ctx.storage.getAction(id, provider);
  if (!action) return { ok: false, reason: 'the action was deleted' };
  if (actionContentDigest(action) !== request.target.digest) return { ok: false, reason: 'the action changed after the request was made' };
  if (action.visibility !== 'private') return { ok: true };
  if (!await ctx.storage.updateAction(id, provider, { visibility: 'public', updatedAt: new Date().toISOString() })) {
    return { ok: false, reason: 'the action was deleted' };
  }
  emitChange('actions');
  return { ok: true };
}
