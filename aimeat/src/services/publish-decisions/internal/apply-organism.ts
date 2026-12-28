/**
 * @file src/services/publish-decisions/internal/apply-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved publish request for an organism: it becomes public or listed, as the owner, through
 *   updateOrganismRecord (services/organism/lifecycle.ts), the update PUT /v1/organisms/:id and
 *   aimeat_organism_update run (plan doc-mvcn6c7e4e5q, V4).
 *
 *   THE OWNER APPROVED WHAT THEY SAW. The request carries the organism's updatedAt when it was asked;
 *   an organism deleted, edited or given another level since is not made public. Its discussion board
 *   keeps the level it has, as it does when the owner changes the organism's visibility themselves.
 * @structure applyOrganismPublish(ctx, ownerGhii, request)
 * @usage PUBLISH_APPLIERS.organism (appliers.ts)
 * @version-history
 *   2026-12-28 — A request for `listed` lists the organism; it does not make it public (Jouni, 2026-12-28).
 *   2026-12-12 — A request for the member list (change.field 'member_visibility') shows it to anyone
 *     while it is at the level the request named; an organism request that names `member_list` shows
 *     the list to anyone with the organism (unit review 2026-12-10, F-2e3968a51c).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4).
 */
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';
import { updateOrganismRecord } from '../../organism/lifecycle.js';
import { isOrganismOwner } from '../../place/owners.js';
import { localAccountName } from '../../../utils/gaii.js';
import { memberVisibilityOf } from '../../organism/operations/privacy.js';
import type { OrganismRecord } from '../../../storage/interface.js';

export async function applyOrganismPublish(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const id = String(request.target.organism_id ?? '');
  const organism = id ? await ctx.storage.getOrganism(id) : null;
  if (!organism) return { ok: false, reason: 'the organism was deleted' };
  // The same right PUT /v1/organisms/:id asks: an owner or an admin of the organism.
  const account = localAccountName(ownerGhii);
  if (!isOrganismOwner(organism, account) && !organism.admins.includes(account)) return { ok: false, reason: 'the organism is not managed by this account' };
  if (request.change.field === 'member_visibility') return applyMemberListPublish(ctx, organism, request);
  if (organism.updatedAt !== String(request.target.updated_at)) return { ok: false, reason: 'the organism changed after the request was made' };
  // The member list asked for with the organism, approved with the same press.
  const roster = request.target.member_list === 'public' && memberVisibilityOf(organism) !== 'public';
  // The level that was asked: `listed` puts it in the directory, anything else makes it public.
  const asked = request.change.to === 'listed' ? 'listed' : 'public';
  const there = organism.visibility === asked || organism.visibility === 'public';
  if (there && !roster) return { ok: true };
  if (!there && organism.visibility !== request.change.from) return { ok: false, reason: 'who may see the organism changed after the request was made' };
  // The owner in person approved it: no publish gate, and the person's own rights.
  const out = await updateOrganismRecord(ctx, organism, {
    ...(there ? {} : { visibility: asked }),
    ...(roster ? { memberVisibility: 'public' } : {}),
    callerIsPerson: true,
  });
  return out.ok ? { ok: true } : { ok: false, reason: out.message };
}

/** The member list alone made visible to anyone, while it is still at the level the request named. */
async function applyMemberListPublish(ctx: PublishStoreCtx, organism: OrganismRecord, request: PublishRequest): Promise<PublishApplyResult> {
  const now = memberVisibilityOf(organism);
  if (now === 'public') return { ok: true };
  if (now !== request.change.from) return { ok: false, reason: 'who may see the member list changed after the request was made' };
  const out = await updateOrganismRecord(ctx, organism, { memberVisibility: 'public', callerIsPerson: true });
  return out.ok ? { ok: true } : { ok: false, reason: out.message };
}
