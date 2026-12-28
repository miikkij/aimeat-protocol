/**
 * @file src/services/catalogue/action-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish gate for an action in the public catalogue (services/publishing/publish-gate.ts),
 *   asked once for the two routes that make one: POST /v1/actions and POST /v1/catalogue. A caller the
 *   node asks the owner about gets the action stored `private`, which its own account sees and nobody
 *   else, and a request the owner answers; the approval makes the action public
 *   (publish-decisions/internal/apply-action.ts) (Jouni, 2026-12-28). No MCP tool makes an action.
 *
 *   An action has no version, so the request binds a digest of its content. A change to an action that
 *   waits asks the owner again about what is there now, under the same request.
 * @structure publishAction(deps, gate, action) · askAgainForAction(deps, owner, action)
 * @usage
 *   const made = await publishAction({ storage, config }, { caller: callerOf(req, …), app }, record);
 *   if (!made.ok) { res.status(made.status).json(error(config.nodeId, made.code, made.message)); return; }
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import type { ActionRecord } from '../../storage/interface.js';
import { accountGhii, fileAsk, publishAskOf, publishRequestedBody } from '../publish-requests/ask.js';
import { actionContentDigest } from '../publish-requests/content-digests.js';
import { fileAskForDoor, type DoorAsk, type PublishGateInput } from '../publish-requests/door.js';
import { publishRequestExpired } from '../publish-requests/policy.js';
import { listPublishRequests, type PublishRequestDraft, type PublishStoreCtx } from '../publish-requests/store.js';

export type PublishedAction =
  | ({ ok: true; action: ActionRecord } & DoorAsk)
  | { ok: false; status: 403; code: string; message: string };

/** The request to make this stored action public. */
function draftOf(action: ActionRecord): Omit<PublishRequestDraft, 'requested_by'> {
  return {
    kind: 'action',
    target: { provider: action.providerGaii, action_id: action.id, digest: actionContentDigest(action) },
    title: `the action ${action.displayName}`, name: action.displayName,
    change: { field: 'visibility', from: 'private', to: 'public' },
  };
}

/** Store a new action, in the public catalogue or private with a request. Throws ACTION_EXISTS as createAction does. */
export async function publishAction(deps: PublishStoreCtx, gate: PublishGateInput, action: ActionRecord): Promise<PublishedAction> {
  const ask = publishAskOf(deps, gate.caller, gate.app);
  if (ask.kind === 'refused') return { ok: false, status: ask.status, code: ask.code, message: ask.message };
  const made = await deps.storage.createAction(ask.kind === 'ask' ? { ...action, visibility: 'private' } : action);
  if (ask.kind === 'allowed') return { ok: true, action: made };
  // Read back, so the digest is of the record as the approval reads it.
  const stored = await deps.storage.getAction(made.id, made.providerGaii) ?? made;
  return { ok: true, action: stored, ...await fileAskForDoor(deps, gate, ask.requester, draftOf(stored), 'private') };
}

/** After a change to `action`: when the owner's answer about it is waited for, ask about the changed one. */
export async function askAgainForAction(deps: PublishStoreCtx, owner: string, action: ActionRecord): Promise<DoorAsk> {
  if (action.visibility !== 'private') return {};
  const waiting = (await listPublishRequests(deps.storage, accountGhii(owner, deps.config.nodeId))).find(r =>
    r.kind === 'action' && r.state === 'awaiting_owner' && !publishRequestExpired(r, Date.now())
    && r.target.provider === action.providerGaii && r.target.action_id === action.id);
  if (!waiting) return {};
  const filed = await fileAsk(deps, owner, waiting.requested_by, draftOf(action));
  return filed.ok ? { publishRequest: publishRequestedBody(deps, filed) } : {};
}
