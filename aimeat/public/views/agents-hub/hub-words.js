/**
 * @file public/views/agents-hub/hub-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words the Agents page says about its agents, in one place: the four groups
 *   (services/home/agent-kinds.ts), a task's state, where a task came from, and the one line under an
 *   agent's name in the list. Every word goes through t() with an English fallback, under
 *   `agentsHub.*` in the locales.
 * @structure tr · w · KIND_ORDER · kindLabel · kindMeans · taskWord · originWord · rowLine · initialsOf
 * @usage import { w, kindLabel, rowLine } from '/views/agents-hub/hub-words.js';
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { t } from '/js/i18n.js';
import { ago } from '/js/format.js';

/** A locale string, or the English fallback while the key is missing. */
export const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
/** A string of this page. */
export const w = (key, fallback) => tr('agentsHub.' + key, fallback);

/** The order of the groups in the list. */
export const KIND_ORDER = ['ai', 'agent', 'routine', 'app'];

export function kindLabel(kind) {
  if (kind === 'ai') return w('kind.ai', 'Your AIs');
  if (kind === 'routine') return w('kind.routine', 'Routines');
  if (kind === 'app') return w('kind.app', 'Agents of your apps');
  return w('kind.agent', 'Agents');
}

/** One sentence that says what the group is. */
export function kindMeans(kind) {
  if (kind === 'ai') return w('kindMeans.ai', 'The AIs you connected. They work while you talk to them, in their own program.');
  if (kind === 'routine') return w('kindMeans.routine', 'The same job at the same time, with no choices between the steps.');
  if (kind === 'app') return w('kindMeans.app', 'A key that an app uses. It has no conversation of its own.');
  return w('kindMeans.agent', 'They choose their own steps and wake on a message, a new record or a task.');
}

/** A task's state as a person reads it. */
export function taskWord(status) {
  if (status === 'done') return w('task.done', 'Done');
  if (status === 'failed') return w('task.failed', 'Failed');
  if (status === 'declined') return w('task.declined', 'Declined');
  if (status === 'active') return w('task.active', 'Working');
  if (status === 'stalled') return w('task.stalled', 'Stuck');
  return w('task.waiting', 'Waiting');
}

/** Where a task came from (services/home/agent-work-feed.ts originOf). */
export function originWord(origin) {
  if (origin === 'schedule') return w('origin.schedule', 'routine');
  if (origin === 'workflow') return w('origin.workflow', 'workflow');
  if (origin === 'goal') return w('origin.goal', 'goal');
  if (origin === 'offer') return w('origin.offer', 'purchase');
  if (origin === 'work') return w('origin.work', 'work request');
  return w('origin.person', 'given by you or your AI');
}

/** The line under an agent's name in the list. */
export function rowLine(item, failing) {
  if (item.kind === 'ai' || item.client !== undefined) {
    return item.last_seen ? w('row.seen', 'Online {when}').replace('{when}', ago(item.last_seen)) : w('row.neverSeen', 'Not seen yet');
  }
  if (item.stopped) return w('row.stopped', 'Stopped');
  if (failing) return w('row.failing', 'Failed twice in a row');
  if (item.active > 0) return w('row.working', 'Working now');
  if (item.last_at) return w('row.last', 'Last work {when}').replace('{when}', ago(item.last_at));
  return w('row.noWork', 'No work yet');
}

/** Two letters for a row that has no picture. */
export function initialsOf(name) {
  const parts = String(name || '?').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const two = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '?').slice(0, 2);
  return two.toUpperCase();
}
