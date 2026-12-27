/**
 * @file src/storage/work-task-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sentence this server writes into the description of a task it made from a work
 *   request, which names the requester, and the one way to put another name in it. The task bridge
 *   (services/work/internal/task-bridge.ts) composes it, and both storage providers rewrite it when the
 *   requester's account is erased, here or at another server (Jouni, 2026-12-24).
 *
 *   ONLY THE COMPOSED SENTENCE IS READ. The provider can edit the description of their agent's task, and
 *   what a person wrote stays: the name is replaced only after the exact opening the server wrote, with
 *   the tracking code of the work the task belongs to. The name is replaced whatever it is: a row stored
 *   before 2026-09-26 may name the requester by the bare account name while the work has the full identity.
 * @structure WORK_TASK_OPENING · workTaskDescription(trackingCode, requester) · withWorkTaskRequester(description, trackingCode, requester)
 * @usage const next = withWorkTaskRequester(task.description, trackingCode, pseudonym);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */

/** What every such description begins with. Migration 0183 has the same words. */
export const WORK_TASK_OPENING = 'Auto-created from work request ';

const opening = (trackingCode: string): string => `${WORK_TASK_OPENING}${trackingCode}. Requester: `;

/** The description of a task made from a work request. */
export function workTaskDescription(trackingCode: string, requester: string): string {
  return `${opening(trackingCode)}${requester}.`;
}

/** The same description with `requester` as the name, or null when there is nothing to change. */
export function withWorkTaskRequester(description: string, trackingCode: string, requester: string): string | null {
  const start = opening(trackingCode);
  if (!description.startsWith(start)) return null;
  // An identity has no white space, and may have full stops in its node id.
  const next = start + description.slice(start.length).replace(/^\S+\.(?=\s|$)/, () => `${requester}.`);
  return next === description ? null : next;
}
