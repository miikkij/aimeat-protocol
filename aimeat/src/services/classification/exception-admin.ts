/**
 * @file src/services/classification/exception-admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Making, reading and withdrawing a classification exception (TARGET-082, decided by
 *   Jouni 2026-09-30). REST and MCP call these functions, so who may do what is decided once; the
 *   list itself is exceptions.ts.
 *
 *   MAKE: a person in their own session, or an app, lets one item leave ('leave', any destination) or
 *   lets an AI send it out ('ai-send') despite its classification, with a written reason and an
 *   optional expiry. An agent holding classification:decide makes one too, in its own name; any other
 *   AI credential is answered with the permission ask (label-core.ts decideRefusal). Whoever makes one
 *   must be allowed to change the item's label and be inside the audience of the label it carries (labels.ts
 *   labelForException), and an agent makes one only for content it may read (decides-on.ts).
 *   READ: the same authorization as the audit log (policy-admin.ts auditSubjectFor): level owner is
 *   the caller's owner's content, organism is its creator's or an admin's, node is the operator's
 *   and lists the whole node. At level owner, a caller that does not read every record of its owner
 *   (memory:read-as-owner, owner-scope-labels.ts) does not see an exception on a record of the owner
 *   or a sibling it may not read with owner_scope; the answer then carries READ_AS_OWNER_NOTE.
 *   WITHDRAW: the principal who made it, or the level's person (the owner for their own content, an
 *   organism's creator or admin, the node's operator). A withdrawn exception stays on the list. One the
 *   list does not show an agent is not found for it, unless the agent made it.
 * @structure OWNER_ALLOWS_AUDIENCE · ExceptionRequest · makeException() · readExceptions() ·
 *   removeException()
 * @usage const e = await makeException(deps, actor, { key, action: 'leave', reason });
 * @version-history
 *   v1.3.0 — 2026-12-24 — An agent holding classification:decide makes and withdraws an exception, an
 *     audience one too; without it the answer is the permission ask, SCOPE_DENIED (security review, item
 *     50.5d; Jouni, 2026-12-24).
 *   v1.2.1 — 2026-11-20 — An exception names its target through namedTargetOf (an app without `.html`).
 *   v1.2.0 — 2026-10-22 — readExceptions at level owner follows memory:read-as-owner, with `note`
 *     (secaudit 2026-10, v77).
 *   v1.1.0 — 2026-10-18 — Action 'audience' (plan doc-mvdipuyqraas, L3.3): the owner in person only,
 *     never an app (PERSON_REQUIRED), with a reason (JUSTIFICATION_REQUIRED without one); it may name
 *     a container, and it records the item's effective label.
 *   v1.0.0 — 2026-09-30 — Initial (Jouni's decisions of 2026-09-30).
 */
import { isGEAI } from '../../utils/gaii.js';
import {
  ClassificationError, isAppActor, labelForException, namedTargetOf,
  type ClassificationDeps, type LabelActor, type TargetInput,
} from './labels.js';
import { decidesAlone, decideRefusal, noteDecision, rolesOf } from './label-core.js';
import { auditSubjectFor } from './policy-admin.js';
import { ownerScopeLabelView, READ_AS_OWNER_NOTE } from './owner-scope-labels.js';
import type { PolicyLevel } from './policy.js';
import {
  addException, EXCEPTION_ACTIONS, ExceptionError, findException, levelOfScope, listExceptions, PERSON_EXCEPTION_ACTIONS,
  withdrawException,
  type ClassificationException,
} from './exceptions.js';

/** What an app is told when it tries to let an item be shown wider than its classification allows. */
export const OWNER_ALLOWS_AUDIENCE = 'Showing an item wider than its classification allows is the owner\'s decision: they make it signed in themselves, in their Data Wallet, with a written reason, or an agent they allowed to decide on classifications makes it. An app does not.';

export interface ExceptionRequest extends TargetInput {
  action?: unknown;
  reason?: unknown;
  until?: unknown;
}

/** Run a list operation, turning its own error into the classification one the surfaces map. */
async function mapped<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (err) {
    if (err instanceof ExceptionError) throw new ClassificationError(err.code, err.status, err.message);
    throw err;
  }
}

const nowOf = (deps: ClassificationDeps) => (deps.now ?? (() => new Date().toISOString()))();

/** A detection rule makes and withdraws no exception; an AI does only with the right to decide. */
function assertDecides(actor: LabelActor, act: string): void {
  if (actor.kind === 'rule') throw new ClassificationError('PERSON_REQUIRED', 403, 'A detection rule makes no exception.');
  if (!decidesAlone(actor)) throw decideRefusal(actor, act);
}

/** A person, an app, or an agent that may decide, makes an exception for one item. */
export async function makeException(deps: ClassificationDeps, actor: LabelActor, input: ExceptionRequest): Promise<ClassificationException> {
  const app = isAppActor(actor);
  assertDecides(actor, 'Making an exception to a classification');
  const action = input.action as ClassificationException['action'];
  if (!PERSON_EXCEPTION_ACTIONS.includes(action)) {
    throw new ClassificationError('INVALID_INPUT', 400, 'action is leave (the item may leave despite its classification), ai-send (an AI may send it out) or audience (it may be shown wider than its classification allows).');
  }
  // Showing content wider than its classification allows is the owner's own decision (plan
  // doc-mvdipuyqraas, L3.3), or their agent's that may decide: no app makes it, an ecosystem app included.
  const anyApp = app || rolesOf(actor).includes('ecosystem') || isGEAI(actor.principal);
  if (action === 'audience' && anyApp) throw new ClassificationError('PERSON_REQUIRED', 403, OWNER_ALLOWS_AUDIENCE);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason) {
    // An audience exception is the override of a cap, and says so as a lowering does (labels.ts setLabel).
    if (action === 'audience') throw new ClassificationError('JUSTIFICATION_REQUIRED', 400, 'reason is required: why this item may be shown wider than its classification allows.');
    throw new ClassificationError('INVALID_INPUT', 400, 'reason is required: why this item may go out despite its classification.');
  }
  if (reason.length > 1000) throw new ClassificationError('INVALID_INPUT', 400, 'reason is at most 1000 characters.');
  let until: string | null = null;
  if (input.until !== undefined && input.until !== null && input.until !== '') {
    const d = typeof input.until === 'string' ? new Date(input.until) : new Date(NaN);
    if (Number.isNaN(d.getTime())) throw new ClassificationError('INVALID_INPUT', 400, 'until is an ISO date and time.');
    until = d.toISOString();
    if (until <= nowOf(deps)) throw new ClassificationError('INVALID_INPUT', 400, 'until is in the future.');
  }
  // Refuse before writing: the target is named and checked first.
  const { target, label } = await labelForException(deps, actor, await namedTargetOf(deps, actor, input), { audience: action === 'audience' });
  const made = await mapped(() => addException(deps, {
    by: actor.principal, byKind: app ? 'app' : actor.kind === 'ai' ? 'ai' : 'human', app: actor.app ?? null, scope: target.scope,
    target: { kind: target.kind, key: target.key }, label, action, reason, auto: false, until,
  }));
  noteDecision(actor);
  return made;
}

/** The exceptions list of a level, newest first. Level node is the whole node. */
export async function readExceptions(
  deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, organismId: string | null | undefined,
  filter: { action?: string; since?: string; limit?: number } = {},
): Promise<{ level: PolicyLevel; subject: string; exceptions: ClassificationException[]; note?: string }> {
  const subject = await auditSubjectFor(deps, actor, level, organismId);
  if (filter.action !== undefined && !EXCEPTION_ACTIONS.includes(filter.action as ClassificationException['action'])) {
    throw new ClassificationError('INVALID_INPUT', 400, `action is one of: ${EXCEPTION_ACTIONS.join(', ')}.`);
  }
  if (filter.since !== undefined && Number.isNaN(new Date(filter.since).getTime())) {
    throw new ClassificationError('INVALID_INPUT', 400, 'since is an ISO date and time.');
  }
  const listed = await listExceptions(deps, {
    level: level === 'node' ? 'all' : level, subject, action: filter.action, since: filter.since, limit: filter.limit,
  });
  // memory:read-as-owner at level owner (owner-scope-labels.ts): an exception on a record of the
  // owner or a sibling that this caller may not read with owner_scope is left out, with the note.
  const ownerView = level === 'owner' ? ownerScopeLabelView(deps.storage, actor) : null;
  if (!ownerView || ownerView.readsAll) return { level, subject, exceptions: listed };
  const exceptions: ClassificationException[] = [];
  for (const e of listed) {
    if (!e.target || !(await ownerView.hidden({ kind: e.target.kind, scope: e.scope, key: e.target.key }))) exceptions.push(e);
  }
  return { level, subject, exceptions, ...(exceptions.length < listed.length ? { note: READ_AS_OWNER_NOTE } : {}) };
}

/** Does the authorization check pass? Its refusal is a no; any other failure goes to the caller. */
async function allowed(check: () => Promise<unknown>): Promise<boolean> {
  try {
    await check();
    return true;
  } catch (err) {
    if (err instanceof ClassificationError) return false;
    throw err;
  }
}

/** Withdraw an exception. Anyone else is told it does not exist. */
export async function removeException(deps: ClassificationDeps, actor: LabelActor, id: string): Promise<ClassificationException> {
  const app = isAppActor(actor);
  assertDecides(actor, 'Withdrawing an exception to a classification');
  const e = await findException(deps, id, { level: 'owner', subject: actor.ownerGhii });
  const notFound = new ClassificationError('NOT_FOUND', 404, 'No such exception, or it is not yours to withdraw.');
  if (!e) throw notFound;
  // An exception the list leaves out for this caller (readExceptions) is not found here either.
  if (e.target && e.by !== actor.principal
    && await ownerScopeLabelView(deps.storage, actor).hidden({ kind: e.target.kind, scope: e.scope, key: e.target.key })) throw notFound;
  const { level, subject } = levelOfScope(e.scope);
  const person = !app;
  const mayWithdraw = e.by === actor.principal
    || (person && level === 'owner' && subject === actor.ownerGhii)
    || (person && level === 'organism' && await allowed(() => auditSubjectFor(deps, actor, 'organism', subject)))
    || (person && await allowed(() => auditSubjectFor(deps, actor, 'node', null)));
  if (!mayWithdraw) throw notFound;
  const withdrawn = await mapped(() => withdrawException(deps, level, subject, id, actor.principal));
  noteDecision(actor);
  return withdrawn;
}
