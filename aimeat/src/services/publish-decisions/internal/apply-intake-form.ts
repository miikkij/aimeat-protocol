/**
 * @file src/services/publish-decisions/internal/apply-intake-form.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved publish request for a public intake form: the form is switched on, so anyone
 *   may write to its address (publish-requests/intake-form-ask.ts filed the request) (Jouni, 2026-12-30).
 *
 *   THE OWNER APPROVED WHAT THEY SAW. The request carries the digest of the form's content. A form that
 *   was deleted, taken over by another account, or defined again without the owner being asked about it
 *   stays closed. The copy that counts is read, so an account that no longer manages the workspace
 *   opens nothing in it.
 * @structure applyIntakeFormPublish(ctx, ownerGhii, request)
 * @usage PUBLISH_APPLIERS['intake-form'] (appliers.ts)
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';
import { intakeFormDigest } from '../../publish-requests/intake-form-ask.js';
import { readIntakeFormRecord } from '../../intake/form-define.js';
import { updateMemoryRecord, UNCHANGED } from '../../record-cas.js';
import { emitChange } from '../../event-bus.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';

export async function applyIntakeFormPublish(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const field = (name: string): string => String(request.target[name] ?? '');
  const form = await readIntakeFormRecord(ctx, field('organism_id'), field('ws'), field('form_id'));
  if (!form) return { ok: false, reason: 'the form was deleted' };
  // The holder is the owner, or one of their agents or apps.
  if (ownerGhiiOf(form.ownerGaii) !== ownerGhii) return { ok: false, reason: 'the form is not on this account' };
  let result: PublishApplyResult = { ok: false, reason: 'the form was deleted' };
  await updateMemoryRecord(ctx.storage, form.ownerGaii, form.key, (rec) => {
    if (!rec) { result = { ok: false, reason: 'the form was deleted' }; return UNCHANGED; }
    if (intakeFormDigest(rec.value) !== request.target.digest) { result = { ok: false, reason: 'the form changed after the request was made' }; return UNCHANGED; }
    result = { ok: true };
    const value = rec.value as Record<string, unknown>;
    return value.enabled === true ? UNCHANGED : { value: { ...value, enabled: true } };
  });
  if (result.ok) emitChange('organisms');
  return result;
}
