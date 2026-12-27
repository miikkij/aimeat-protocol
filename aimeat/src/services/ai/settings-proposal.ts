/**
 * @file settings-proposal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The second half of an agent's proposal for one of its owner's AI settings: the confirm
 *   token is checked, and the setting must still be what the owner was shown. One implementation for
 *   the model rules (policy-store.ts), the roles (roles.ts), the routing (routing.ts) and a provider's
 *   model (provider-model.ts).
 *
 *   WHY THE STATE IS CHECKED. The token was bound to the change alone. The owner could change the same
 *   setting between the proposal and the confirmation, and the confirmed proposal replaced what they had
 *   just written (security review portion 31, F-f37e6fda39). The token now also carries a digest of the
 *   part the proposal showed. The writer compares it inside its versioned write, on the record as stored,
 *   and answers with a new proposal when it differs. The owner's own change is never compared: it applies.
 * @structure SettingsActor · ProposalRefusal · ChangedSinceProposal · proposalToken() ·
 *   confirmedState() · assertStillAsProposed() · PROPOSAL_REFUSAL
 * @usage
 *   const seen = await confirmedState(actor.confirmToken, actor.principal, ACTION, change);
 *   // inside the versioned write, on the stored record:
 *   assertStillAsProposed(seen, partShown(current));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, F-f37e6fda39).
 */
import { mintConfirmToken, verifyConfirmToken, stateDigest, ConfirmTokenError } from '../operator-record/confirm.js';
import { AiCompletionError } from '../ai-record/errors.js';

/** Who changes a setting: the owner in person, or an agent of theirs proposing and confirming. */
export type SettingsActor = { kind: 'owner' } | { kind: 'agent'; principal: string; confirmToken?: string };

/** Why a confirmed change was not applied. It comes with a new proposal in the same answer. */
export interface ProposalRefusal { code: 'CHANGED_SINCE_PROPOSAL'; message: string }

export const PROPOSAL_REFUSAL: Readonly<ProposalRefusal> = Object.freeze({
  code: 'CHANGED_SINCE_PROPOSAL',
  message: 'Nothing was changed. The owner\'s setting changed after this change was proposed, so what the owner approved is out of date. '
    + 'This is a new proposal against the setting as it is now: show it to the owner, and confirm it with its own confirm_token.',
});

/** The setting is no longer what the proposal showed. Caught by the setting's own writer. */
export class ChangedSinceProposal extends Error {
  constructor() {
    super('The setting changed after the change was proposed.');
    this.name = 'ChangedSinceProposal';
  }
}

/** A token for this change, against `state`: the part of the stored setting the proposal shows. */
export async function proposalToken(principal: string, action: string, change: unknown, state: unknown): Promise<string> {
  return mintConfirmToken(principal, action, change, state);
}

/**
 * Check the token against the change and spend it. Answers the digest of the state the owner was shown,
 * or undefined for a token made before the state was part of it.
 */
export async function confirmedState(token: string, principal: string, action: string, change: unknown): Promise<string | undefined> {
  try {
    return await verifyConfirmToken(token, principal, action, change);
  } catch (e) {
    if (e instanceof ConfirmTokenError) throw new AiCompletionError(e.code, 403, e.message);
    throw e;
  }
}

/** Throws ChangedSinceProposal when `state`, read in the write itself, is not what the owner was shown. */
export function assertStillAsProposed(seen: string | undefined, state: unknown): void {
  if (seen !== undefined && seen !== stateDigest(state)) throw new ChangedSinceProposal();
}
