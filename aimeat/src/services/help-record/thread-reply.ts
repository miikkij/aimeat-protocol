/**
 * @file src/services/help-record/thread-reply.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Recording an answer to a question of Ask someone who knows, and the check the message
 *   path runs after every local delivery: a helper who simply replies in the thread a question opened
 *   has answered it. Its own file, reaching nothing that sends a message, because
 *   services/message/send.ts imports it and services/help/internal/delivery.ts sends through that file:
 *   the two in one file made an import cycle (check:import-cycles).
 * @structure updateQuestion · recordAnswer · holdAsDraft · isQuestionThreadBetween · noteThreadReply
 * @version-history
 *   2026-12-30 — isQuestionThreadBetween: the question's own thread is open to its two accounts, so the
 *     question no longer accepts either as a contact of the other (message/send.ts).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-26 — message/send.ts imports this file at its top; it loaded it on use.
 *   v1.1.2 — 2026-12-25 — An answer names its helper on the question only while the route still does, so the name
 *     of an account erased meanwhile is not written back (security review portion 59, F-64c5dcb262).
 *   v1.1.1 — 2026-12-25 — A draft is kept only while the route is as it was read (security review portion 59,
 *     F-a9ee8e54c3).
 *   v1.1.0 — 2026-12-12 — Only the helper in person answers in the thread freely; an agent's, an app's
 *     or an automation's message in their name counts only as the helper's AI level allows (help:answer,
 *     not `off`, a draft outside the auto topics), as on the answer route; the draft write moved here
 *     from respond.ts (unit review 2026-12-10, F-ca19a903fa; the app case from change-prover).
 *   v1.0.0 — 2026-11-14 — Moved out of respond.ts to break the cycle with message-send.ts.
 */
import type { HelpQuestionRecord, HelpRouteRecord } from '../../storage/types/help.js';
import { HELP_ANSWER_SCOPE, scopeIsCovered } from '../../utils/scope-coverage.js';
import { notify } from '../notify.js';
import { emitHelpChange } from './events.js';
import { effectiveParticipant } from './participants.js';
import { agentMaySend, MAX_ANSWER, type HelpDeps } from './rules.js';

/** Write the question with one change, retrying when another writer got there first. */
export async function updateQuestion(
  deps: HelpDeps, id: string, change: (q: HelpQuestionRecord) => HelpQuestionRecord | null | Promise<HelpQuestionRecord | null>,
): Promise<HelpQuestionRecord | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const q = await deps.storage.getHelpQuestion(id);
    if (!q) return null;
    const next = await change(q);
    if (!next) return q;
    if (await deps.storage.updateHelpQuestion({ ...next, updatedAt: new Date().toISOString() }, q.version)) {
      return { ...next, version: q.version + 1 };
    }
  }
  return null;
}

/** Mark the route answered and the question answered (first answer wins `answeredBy`). */
export async function recordAnswer(deps: HelpDeps, q: HelpQuestionRecord, route: HelpRouteRecord, answer: string, byAi: boolean, keepAllowed: boolean): Promise<void> {
  const now = new Date().toISOString();
  // Without a condition on the outcome: the answer has been sent to the asker already, so it stands on the
  // route whatever else happened to the route meanwhile (a sweep that ended it for lateness).
  await deps.storage.updateHelpRoute({ ...route, outcome: 'answered', outcomeAt: now, draft: null, answer, answeredByAi: byAi, keepAllowed });
  // The first answer names the question's helper; a second helper's answer stays on its own route. The route is
  // read after the question: the erasure of the helper's account takes their name off the route and moves the
  // question's version (deleteHelpDataByOwner), so either this read or the versioned write below sees it.
  await updateQuestion(deps, q.id, async cur => {
    if (cur.state !== 'open') return null;
    const still = (await deps.storage.listHelpRoutes(cur.id, { limit: 1000 })).some(r => r.id === route.id && r.helperGhii === route.helperGhii);
    return still ? { ...cur, state: 'answered', answeredBy: route.helperGhii, answeredByAi: byAi, answer } : null;
  });
  emitHelpChange(q.ownerGhii, route.helperGhii);
}

/** Keep an AI's answer as a draft the helper approves, and tell the helper it waits. False when the route
 *  got another outcome since `route` was read: then no draft is kept and nobody is told of one. */
export async function holdAsDraft(deps: HelpDeps, q: HelpQuestionRecord, route: HelpRouteRecord, answer: string, by: string): Promise<boolean> {
  if (!(await deps.storage.updateHelpRoute({ ...route, draft: { answer, by, at: new Date().toISOString() } }, route))) return false;
  await notify(deps.storage, route.helperGhii, {
    type: 'help_draft', wordsBy: q.ownerGhii, title: `A draft answer waits for you: ${q.subject}`,
    body: 'Your AI wrote a draft. Read it and send it, change it, or write your own.',
    link: `/v1/profile#inbox/${route.conversationId}`,
    i18n: { key: 'help_draft', vars: { subject: q.subject } },
  });
  emitHelpChange(route.helperGhii);
  return true;
}

/**
 * Is `conversationId` the thread of a question between these two, the asker and the helper it was sent
 * to, in either order? Such a thread is open to both without a contact acceptance: the asker opened it,
 * and the helper chose to receive questions. It stays open as long as the question is kept
 * (rules.ts CLOSED_RETENTION_DAYS after it closed).
 */
export async function isQuestionThreadBetween(storage: HelpDeps['storage'], conversationId: string, a: string, b: string): Promise<boolean> {
  const route = await storage.getHelpRouteByConversation(conversationId);
  if (!route || (route.helperGhii !== a && route.helperGhii !== b)) return false;
  const asker = (await storage.getHelpQuestion(route.questionId))?.ownerGhii;
  return !!asker && asker === (route.helperGhii === a ? b : a);
}

/**
 * A message was delivered in a thread. When the thread belongs to a question and the sender is the
 * helper it was sent to, that message is the helper's answer. Called by services/message/send.ts for
 * every local delivery into a named thread that is not the help service's own; cheap when the thread
 * is not a question's (one indexed read).
 *
 * Only the helper in person answers there freely. A message anything else sent in the helper's name
 * (an agent through send-as-owner, an app grant, an automation) counts as their AI, as on the answer
 * route (respond.ts, `!caller.isPerson`): it needs help:answer, the level must not be `off`, and
 * outside the helper's own auto topics it is kept as a draft the helper approves. Otherwise it stays a
 * message in the thread and the question keeps waiting for the helper (F-ca19a903fa).
 */
export async function noteThreadReply(
  deps: HelpDeps, conversationId: string, senderGhii: string, body: string,
  who: { sentByAgent?: string; inPerson: boolean; scopes: readonly string[] },
): Promise<void> {
  const route = await deps.storage.getHelpRouteByConversation(conversationId);
  if (!route || route.helperGhii !== senderGhii || route.outcome !== 'pending') return;
  const q = await deps.storage.getHelpQuestion(route.questionId);
  if (!q || (q.state !== 'open' && q.state !== 'answered')) return;
  const answer = body.slice(0, MAX_ANSWER);
  const byAi = !who.inPerson;
  if (byAi) {
    if (!scopeIsCovered(who.scopes, HELP_ANSWER_SCOPE)) return;
    const p = effectiveParticipant(deps, route.helperGhii, await deps.storage.getHelpParticipant(route.helperGhii));
    if (p.aiMode === 'off') return;
    if (!agentMaySend(deps, q, p.aiMode, p.autoTopics)) { await holdAsDraft(deps, q, route, answer, who.sentByAgent ?? senderGhii); return; }
  }
  await recordAnswer(deps, q, route, answer, byAi, false);
}
