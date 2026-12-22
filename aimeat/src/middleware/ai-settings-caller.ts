/**
 * @file src/middleware/ai-settings-caller.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who changes an owner's AI settings through a REST request, and whose settings they are.
 *   One answer for the five routes that an agent may propose on (PUT /v1/ai/policy, /v1/ai/roles,
 *   /v1/ai/routing, /v1/ai/gen-rules and /v1/ai/providers/:id/model), and for the routes behind
 *   requireOwnerPrincipal that keep the providers and their keys.
 *
 *   ON THE FIVE ROUTES the account holder in person applies at once. An agent of theirs proposes and
 *   confirms, which is what the MCP tool of the same change answers whoever is connected. That includes
 *   an agent holding account:security: the decision of 2026-12-15 lets such an agent approve another
 *   agent for its owner, and a change of the AI settings keeps the owner's own yes in between. Anybody
 *   else is refused in the route's own words.
 *
 *   THE SETTINGS ARE THE OWNER'S. Each of these routes took isOwnerPrincipal() for "the owner in person"
 *   and wrote to resolveIdentity(), which is the agent's own namespace for an agent holding
 *   account:security: the answer said applied, and nothing the owner's calls read had changed (security
 *   review portion 31, F-bbe1948e32).
 * @structure aiSettingsActor(req, nodeId, storage, words) · aiSettingsOwner(req, nodeId, storage)
 * @usage
 *   const who = aiSettingsActor(req, config.nodeId, storage, { ownerOnly: '…', scope: WRITE_SCOPE, scopeDenied: '…' }, token);
 *   if ('refusal' in who) return res.status(403).json(error(config.nodeId, who.refusal.code, who.refusal.message));
 *   await setRouting(storage, who.owner, input, ids, who.actor);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, F-bbe1948e32).
 */
import type { Request } from 'express';
import type { Storage } from '../storage/interface.js';
import type { SettingsActor } from '../services/ai/settings-proposal.js';
import { callerOf } from './caller.js';

/** What a route calls its own change, for the two refusals. */
export interface AiSettingsWords {
  /** The 403 for a caller that neither owns the settings nor is the owner's agent. */
  ownerOnly: string;
  /** The permission word an agent needs, and the 403 when it lacks it. */
  scope: string;
  scopeDenied: string;
}

export type AiSettingsCaller =
  | { owner: string; actor: SettingsActor }
  | { refusal: { code: 'OWNER_ONLY' | 'SCOPE_DENIED'; message: string } };

/** The owner in person, an agent of theirs that proposes, or the refusal. */
export function aiSettingsActor(
  req: Request, nodeId: string, storage: Storage, words: AiSettingsWords, confirmToken: unknown,
): AiSettingsCaller {
  const caller = callerOf(req, nodeId, storage);
  if (caller.inPerson) return { owner: caller.ownerGhii, actor: { kind: 'owner' } };
  const { payer, agent } = caller.payer;
  if (caller.visitor || caller.roles.includes('app') || !agent) return { refusal: { code: 'OWNER_ONLY', message: words.ownerOnly } };
  if (!caller.has(words.scope)) return { refusal: { code: 'SCOPE_DENIED', message: words.scopeDenied } };
  return {
    owner: payer,
    actor: { kind: 'agent', principal: caller.principal, ...(typeof confirmToken === 'string' && confirmToken ? { confirmToken } : {}) },
  };
}

/**
 * Behind requireOwnerPrincipal: the owner whose providers and keys the request changes, and the agent
 * that does it for them (account:security), named in the owner's account events.
 */
export function aiSettingsOwner(req: Request, nodeId: string, storage: Storage): { owner: string; acting: { by?: string } } {
  const caller = callerOf(req, nodeId, storage);
  return { owner: caller.payer.payer, acting: caller.inPerson ? {} : { by: caller.principal } };
}
