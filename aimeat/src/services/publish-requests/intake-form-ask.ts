/**
 * @file src/services/publish-requests/intake-form-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish gate for a public intake form (services/publishing/publish-gate.ts). An open
 *   form is an address anyone may write to, so opening one is asked as any other opening is. Asked by
 *   the define call (services/intake/form-define.ts), by a workspace import that brings forms
 *   (services/workspace/operations/import.ts) and by a memory write of the form's own record
 *   (services/memory/internal/public-meta-ask.ts).
 *
 *   WHO IS ASKED ABOUT. Nobody, where the node's gate is off (the default). Where it is on: a caller
 *   without the word `publish:public`. An agent that holds the word opens its form at once, and so
 *   does the person. For the others the form is stored switched off and a request goes to the owner,
 *   whose approval switches it on (publish-decisions/internal/apply-intake-form.ts) (Jouni, 2026-12-30).
 *   A form that is open already is defined again with nothing asked.
 *
 *   The request binds a digest of the form's content. A form defined again while it waits asks again
 *   about the content it has then, under the same request.
 * @structure IntakeFormPlace · formOpeningAsk · intakeFormDigest · fileFormAsk · settleFormRequests
 * @usage
 *   const opening = formOpeningAsk(deps, { caller, app }, wanted, existing);
 *   if (opening.kind === 'refused') return refuse(opening.status, opening.code, opening.message);
 *   …store the form, `enabled` false when opening.kind === 'ask'…
 *   const asked = await fileFormAsk(deps, { caller, app }, opening.requester, place, storedValue);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { publishAskOf, type PublishAsk } from './ask.js';
import { fileAskForDoor, type DoorAsk, type DoorGate, type PublishGateInput } from './door.js';
import { memoryValueDigest, settleRequestsForRemovedTarget, type PublishRequester, type PublishStoreCtx } from './store.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

export interface IntakeFormPlace { org: string; ws: string; formId: string }

/** May this caller open the form now, or is the owner asked? Nothing is asked for a form that stays closed or is open already. */
export function formOpeningAsk(ctx: PublishStoreCtx, gate: PublishGateInput, enabled: boolean, existing: { enabled: boolean } | null): PublishAsk {
  return enabled && !existing?.enabled ? publishAskOf(ctx, gate.caller, gate.app) : { kind: 'allowed' };
}

/** The digest of a stored form's content, without whether it is open and who holds it. */
export function intakeFormDigest(value: unknown): string {
  const content = { ...(value && typeof value === 'object' ? value as Record<string, unknown> : {}) };
  delete content.enabled;
  delete content.ownerGhii;
  return memoryValueDigest(content);
}

/** File the request to open a form that was stored switched off. `stored` is its value as the storage answers it. */
export function fileFormAsk(ctx: PublishStoreCtx, gate: DoorGate, requester: PublishRequester, at: IntakeFormPlace, stored: unknown): Promise<DoorAsk> {
  const title = (stored as { title?: unknown } | null)?.title;
  const name = typeof title === 'string' && title.trim() ? title.trim() : at.formId;
  return fileAskForDoor(ctx, gate, requester, {
    kind: 'intake-form',
    target: { organism_id: at.org, ws: at.ws, form_id: at.formId, digest: intakeFormDigest(stored) },
    title: `the public form ${name}`, name,
    change: { field: 'enabled', from: 'false', to: 'true' },
  }, 'switched off');
}

/** The requests that wait on this form in its holder's account have nothing left to decide. `what` names what is gone. */
export async function settleFormRequests(ctx: PublishStoreCtx, holder: string, at: IntakeFormPlace, what: string): Promise<void> {
  await settleRequestsForRemovedTarget(ctx, ownerGhiiOf(holder), 'intake-form', { organism_id: at.org, ws: at.ws, form_id: at.formId }, what);
}
