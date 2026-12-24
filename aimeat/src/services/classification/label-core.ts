/**
 * @file src/services/classification/label-core.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes every label decision shares: the error a refusal throws, the dependencies
 *   a label function takes, and who is labelling (LabelActor) with the three questions asked of it.
 *   Moved unchanged out of labels.ts so the container rules (containers.ts) and the effective label
 *   (effective.ts) use them without importing labels.ts, which imports both of them; labels.ts
 *   re-exports every name, so no caller changed its import.
 * @structure ClassificationError · ClassificationDeps · LabelActor · rolesOf() · isOwnerPerson() ·
 *   isAppActor() · decidesAlone() · noteDecision() · decideRefusal() · appNameOf() · LabelRaise · onLabelRaised() · labelRaised()
 * @usage import { ClassificationError, type LabelActor } from './label-core.js';
 * @version-history
 *   2026-12-24 — decidesAlone and decideRefusal: an agent holding classification:decide decides as its
 *     owner does (security review, item 50.5d; Jouni, 2026-12-24).
 *   v1.1.0 — 2026-10-18 — onLabelRaised() and labelRaised(): setLabel tells a registered listener of
 *     every label that rises (plan doc-mvdipuyqraas, L3.4).
 *   v1.0.0 — 2026-10-18 — Extracted unchanged from labels.ts (plan doc-mvdipuyqraas, L1).
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { CLASSIFICATION_DECIDE_SCOPE, scopeIsCovered } from '../../utils/scope-coverage.js';
import { noteStandingUse } from '../ai-standing/use.js';
import { serviceAsk } from '../permission-ask.js';
import { logger } from '../../utils/logger.js';

export class ClassificationError extends Error {
  constructor(public code: string, public status: number, message: string, public details?: Record<string, unknown>) {
    super(message);
    this.name = 'ClassificationError';
  }
}

export interface ClassificationDeps {
  storage: Storage;
  config: Pick<AimeatConfig, 'classificationMode' | 'nodeId'>;
  /** ISO time; injectable for tests. */
  now?: () => string;
}

/** Who is labelling. `rule` is the node's own detection, never a caller. */
export interface LabelActor {
  principal: string;
  ownerGhii: string;
  ownerName: string | null;
  kind: 'human' | 'ai' | 'rule';
  /** The node's own classifier (classifier.ts): it labels any scope, as a rule does, but an AI's
   *  label still follows the AI rules. No request can set it. */
  nodeOwn?: boolean;
  /** The credential's roles, for the organism namespace rule. Absent: read from `kind`. */
  roles?: string[];
  /** An app credential's app id (`owner/file.html`), named in the exceptions it records. */
  app?: string;
  /** The credential's granted words, for the node level: something acting for the operator passes
   *  only on "operator:admin" (askOperator in services/operator/principal.ts). */
  scopes?: string[];
}

/** The credential's roles, or the ones its kind implies when the actor was built without them. */
export function rolesOf(actor: LabelActor): string[] {
  return actor.roles ?? (actor.kind === 'human' ? ['owner'] : ['agent']);
}

/** Is this the account holder in their own session (not an agent, an app or an ecosystem app)? */
export function isOwnerPerson(actor: LabelActor): boolean {
  // labelActorOf refuses a visitor from another node, so the roles are the whole question here.
  return actor.kind === 'human' && isOwnerInPerson({ roles: rolesOf(actor) });
}

/**
 * Is this an app credential (a hosted app's grant, read as the person's screen)? An app does what it
 * is built for, and an act against a label is recorded as an exception rather than refused (decided
 * 2026-09-30). An AI credential (agent, ecosystem app, PAT, unattended run) never is one.
 */
export function isAppActor(actor: LabelActor): boolean {
  return actor.kind === 'human' && rolesOf(actor).includes('app');
}

/**
 * May this actor decide on a classification alone: lower one, answer a suggestion or a proposal, make
 * an exception, loosen a policy? The person and their app's screen, and an AI credential whose owner
 * gave it `classification:decide`. Never a detection rule and never the node's own classifier.
 */
export function decidesAlone(actor: LabelActor): boolean {
  if (actor.kind === 'human') return true;
  return actor.kind === 'ai' && !actor.nodeOwn && scopeIsCovered(actor.scopes ?? [], CLASSIFICATION_DECIDE_SCOPE);
}

/** The owner's feed line of an agent's decision made on that word (services/ai-standing/use.ts); nothing for a person or an app. */
export function noteDecision(actor: LabelActor): void {
  if (actor.kind === 'ai') noteStandingUse(actor.principal, [CLASSIFICATION_DECIDE_SCOPE]);
}

/** The refusal of an AI credential without that word: what it may not do yet, and where the owner allows it. */
export function decideRefusal(actor: LabelActor, act: string): ClassificationError {
  const ask = serviceAsk(actor.principal, [CLASSIFICATION_DECIDE_SCOPE]);
  return new ClassificationError('SCOPE_DENIED', 403,
    `${act} needs the ${CLASSIFICATION_DECIDE_SCOPE} permission. ${ask?.text ?? 'The owner gives it, or does this signed in themselves.'}`,
    { needed: [CLASSIFICATION_DECIDE_SCOPE], ...(ask?.allow_url ? { allow_url: ask.allow_url } : {}) });
}

/** How an app is named in the exceptions it records. */
export const appNameOf = (actor: LabelActor): string => actor.app ?? actor.principal;

/** A label that rose on content or a container, as setLabel applied it (plan doc-mvdipuyqraas, L3.4). */
export interface LabelRaise {
  target: ContentLabelTarget;
  from: string;
  to: string;
  /** The principal that set it: a person, an agent, the node's classifier or a rule. */
  by: string;
}

type RaiseListener = (raise: LabelRaise) => Promise<void>;
const raiseListeners: RaiseListener[] = [];

/**
 * Be told of every label that rises. Registered once at boot by the audience cap's settle step
 * (audience-settle.ts), which lowers content whose level is now over its label's cap; a hook rather
 * than an import, because that step changes memory, files, boards, apps, organisms and workspace
 * shares through their own services, which import this module's callers.
 */
export function onLabelRaised(fn: RaiseListener): void {
  if (!raiseListeners.includes(fn)) raiseListeners.push(fn);
}

/** Tell every listener, in order, after the raise is stored. A listener's failure is logged, never thrown. */
export async function labelRaised(raise: LabelRaise): Promise<void> {
  for (const fn of raiseListeners) {
    try { await fn(raise); } catch (err) {
      logger.warn('classification: a label-raise listener failed', { scope: raise.target.scope, kind: raise.target.kind, error: String(err) });
    }
  }
}
