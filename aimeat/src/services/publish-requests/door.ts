/**
 * @file src/services/publish-requests/door.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a service needs to ask the publish gate on a door's behalf, and the one way a
 *   door answers a filed request (plan doc-mvcn6c7e4e5q, V4). An organism, a board, a skill, a cortex
 *   and a workspace share each decide in their own service whether a change takes the target to
 *   public, because only the service knows the level the target resolves to (an organism's default,
 *   a cortex manifest's own metadata, a share merged with the stored one). The door hands the service
 *   its caller as a PublishGateInput; the service asks publishAskOf() before its first write and files
 *   the request with fileAskForDoor() after the target exists.
 *
 *   A service called without a PublishGateInput is not gated: the node's own internal writes (a
 *   bundle install, a restore, an approved request's applier) pass none.
 * @structure PublishGateInput · DoorGate · CarriedPublishGate · doorPublishAsk · carriedGateOf · PublishRequestedBody · PublishNotAsked · DoorAsk · fileAskForDoor
 * @usage
 *   const ask = gate && isRaiseToPublic(from, to) ? publishAskOf(ctx, gate.caller, gate.app) : null;
 *   ... store at the level it had ...
 *   const asked = await fileAskForDoor(ctx, gate, ask.requester, draft, from);   // { publishRequest } | { warnings }
 * @version-history
 *   2026-12-14 — DoorGate, CarriedPublishGate, doorPublishAsk, carriedGateOf: a skill or cortex ZIP
 *     upload whose token names the owner (an app grant's address) asks with the gate's answer the mint
 *     carried, and fileAskForDoor files that request under the owner. Before it, such an upload read as
 *     the owner in person and made public what the inline door holds for approval.
 *   v1.0.0 — 2026-10-18 — Initial: organisms, boards, skills, cortexes, workspace shares (plan doc-mvcn6c7e4e5q, V4).
 */
import type { CallerContext } from '../caller-context.js';
import { fileAsk, publishRequestedBody, publishAskOf, type PublishAsk } from './ask.js';
import type { PublishRequestDraft, PublishRequester, PublishStoreCtx } from './store.js';

/** The caller a door hands a service so the service can ask the publish gate. */
export interface PublishGateInput {
  caller: CallerContext;
  /** `owner/filename` of an app grant, so the request names the app that asked. */
  app?: string;
}

/**
 * The gate's answer asked when an upload address was minted and carried in its signed token, for a
 * PUT whose principal is the owner's own name: an app grant's address names the owner, and asked
 * again at the PUT the name reads as the owner in person, whom the gate never asks. `owner` is the
 * account the request goes to.
 */
export interface CarriedPublishGate { carried: PublishAsk; owner: string }
/** What a gated service asks: the door's caller, or the answer an upload address carried. */
export type DoorGate = PublishGateInput | CarriedPublishGate;

/** The gate's answer for a door: asked of the caller now, or the one the upload address carried. */
export function doorPublishAsk(ctx: PublishStoreCtx, gate: DoorGate): PublishAsk {
  return 'carried' in gate ? gate.carried : publishAskOf(ctx, gate.caller, gate.app);
}

/** A carried gate for an upload whose token names an owner, when the mint's answer asks or refuses. */
export function carriedGateOf(carried: PublishAsk | null, owner: string | null | undefined): CarriedPublishGate | undefined {
  return carried && carried.kind !== 'allowed' && owner ? { carried, owner } : undefined;
}

/** The `publish_request` block a door answers with. */
export type PublishRequestedBody = ReturnType<typeof publishRequestedBody>;

/** Stored at the level it had, and the request could not be filed (the owner's list is full). */
export interface PublishNotAsked { code: 'PUBLISH_NOT_ASKED'; message: string }

/** What a gated service adds to its success: the filed request, or the warning that none was filed. */
export interface DoorAsk { publishRequest?: PublishRequestedBody; warnings?: PublishNotAsked[] }

/**
 * File the request after the door stored the target at `keptAs`, and answer it the same on every
 * surface: the request body, or a PUBLISH_NOT_ASKED warning when the owner's list is full.
 */
export async function fileAskForDoor(
  ctx: PublishStoreCtx, gate: DoorGate, requester: PublishRequester,
  draft: Omit<PublishRequestDraft, 'requested_by'>, keptAs: string,
): Promise<DoorAsk> {
  const filed = await fileAsk(ctx, 'carried' in gate ? gate.owner : gate.caller.owner, requester, draft);
  if (filed.ok) return { publishRequest: publishRequestedBody(ctx, filed) };
  return { warnings: [{ code: 'PUBLISH_NOT_ASKED', message: `Saved as ${keptAs}, not public: ${filed.message}` }] };
}
