/**
 * @file src/services/publish-decisions/internal/apply-extension-code.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator allowed the extension code a package brought into an account that may not
 *   install extension code (services/extension/code-hold.ts filed the question). The hold is taken off
 *   and the extension is switched on the way the activate door switches it on: its schedules, its
 *   capability rows and its `@activate` jobs. Only what the operator was asked about is switched on:
 *   the same extension, installed by the same account, still waiting on this request, at the same
 *   version and with the same action scripts. Anything else ends the request `outdated`.
 * @structure applyExtensionCode
 * @usage registered in appliers.ts under the kind 'extension-code'
 * @version-history
 *   2026-12-26 — Held code is not switched on while the operator has extensions turned off
 *     (services/feature-switch/shipped.ts; security review portion U8).
 *   2026-12-14 — The hold is cleared and the extension switched on in one write made only on the
 *     record that was checked (storage updateExtensionIf); code or a hold written after the check ends
 *     the request outdated instead of being overwritten (F-a25c412b6e). activateExtension runs with
 *     `onRecord`, so its own switch-on write and the schedules do not reach code written after it.
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   v1.0.0 — 2026-10-29 — Initial (secaudit2026oct26 round 8c, extensions-08).
 */
import { localAccountName } from '../../../utils/gaii.js';
import { actionCodeDigest } from '../../extension/email-policy-ask.js';
import { heldCodeRequest, withoutCodeHold } from '../../extension/code-hold.js';
import { activateExtension } from '../../extension/lifecycle.js';
import { extensionOff } from '../../feature-switch/shipped.js';
import { nodeContext } from '../../node/context.js';
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';

export async function applyExtensionCode(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const name = String(request.target.extension ?? '');
  const ext = name ? await ctx.storage.getExtension(name) : null;
  if (!ext) return { ok: false, reason: 'the extension was removed' };
  if (ext.installedBy !== String(request.target.installer ?? '') || ext.installedBy !== localAccountName(ownerGhii)) {
    return { ok: false, reason: 'the extension now belongs to another account' };
  }
  if (heldCodeRequest(ext.config) !== request.id) return { ok: false, reason: 'the extension no longer waits for this answer' };
  if (ext.version !== String(request.target.version ?? '') || actionCodeDigest(ext.actions) !== String(request.target.digest ?? '')) {
    return { ok: false, reason: "the extension's code changed after the request was made" };
  }
  const off = await extensionOff(ctx.storage, ctx.config, ext);
  if (off) return { ok: false, reason: off.message };
  const config = withoutCodeHold(ext.config ?? {});
  // Written only on the record checked above (its version, actions and config), with the switch-on in
  // the same write: new code or a new hold that landed after the check leaves the extension as it is,
  // and the request ends outdated. Written unconditionally, it cleared a newer hold and switched on code
  // no operator looked at (F-a25c412b6e).
  const cleared = await ctx.storage.updateExtensionIf(name, ext, { config, status: 'active', activatedAt: new Date().toISOString() });
  if (!cleared) return { ok: false, reason: "the extension's code changed after the request was made" };
  // The schedules belong to the one who installed it, as the package install registers them. The
  // switch-on is written again only while the record is still the one just written (`onRecord`): code
  // written in between is not switched on, and its schedules and jobs do not start.
  const on = await activateExtension({ storage: ctx.storage, config: ctx.config, scheduler: nodeContext().scheduler }, cleared, request.requested_by.principal, { onRecord: true });
  if (!on) return { ok: false, reason: "the extension's code changed after the request was made" };
  return { ok: true };
}
