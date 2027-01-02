/**
 * @file src/services/publish-decisions/internal/apply-delegation-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The channel owner allowed an app by another author to publish through a delegation
 *   whose label is only a file name (services/connections/delegation-caller.ts asked it). The
 *   delegation is bound to that author's app, so its users publish through it from now on and an app
 *   of the same name by anyone else is refused. A delegation removed or renamed since, one bound to
 *   another app meanwhile, or an app that moved to another owner ends the request `outdated`.
 * @structure applyDelegationBinding
 * @usage registered in appliers.ts under the kind 'delegation-binding'
 * @version-history
 *   2026-12-26 — An app that moved since the question is not bound under its former name, which kept the app
 *     under its new one out for good (security review portion 76).
 *   2027-01-02 — Only the question the delegation still waits for binds an app: the question about an app that is
 *     gone gave the channel to a later app of its name.
 *   2026-10-29 — Initial (secaudit2026oct26 round 8c, delegated-publish/app-id-not-bound-to-caller).
 */
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { bindDelegationApp, readDelegationApp } from '../../connections/delegation-binding.js';
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';

export async function applyDelegationBinding(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const id = String(request.target.delegation ?? '');
  const app = String(request.target.app ?? '');
  const delegation = id ? await ctx.storage.getDelegation(id) : undefined;
  const connection = delegation ? await ctx.storage.getConnection(delegation.connectionId) : undefined;
  if (!delegation || !connection || ownerGhiiOf(connection.principal) !== ownerGhii) return { ok: false, reason: 'the delegation was removed' };
  if (delegation.appId !== String(request.target.label ?? '') || delegation.action !== String(request.target.action ?? '')) {
    return { ok: false, reason: 'the delegation was changed' };
  }
  if (!app.includes('/')) return { ok: false, reason: 'the asked app could not be read' };
  const at = app.indexOf('/');
  if (!await ctx.storage.getAppByOwnerName(app.slice(0, at), app.slice(at + 1))) {
    return { ok: false, reason: 'the app has another owner now or was deleted; it asks again when somebody publishes through it' };
  }
  // The questions about a deleted app are forgotten with it (endAppInDelegations), also when a new app has its name.
  if ((await readDelegationApp(ctx.storage, ctx.config.nodeId, id)).asked[app] !== request.id) {
    return { ok: false, reason: 'the app this was asked about is gone; an app that publishes through it asks again' };
  }
  const bound = await bindDelegationApp(ctx.storage, ctx.config.nodeId, id, app, 'owner-allowed');
  if (bound.app !== app) return { ok: false, reason: `the delegation already takes the app ${bound.app}` };
  return { ok: true };
}
