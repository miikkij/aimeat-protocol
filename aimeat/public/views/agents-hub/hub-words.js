/**
 * @file public/views/agents-hub/hub-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words the Agents page says about its agents, in one place: a task's state, where a
 *   task came from, where an agent works, the state line under its name, and a routine's timetable.
 *   Every word goes through t() with an English fallback, under `agentsHub.*` in the locales.
 *
 *   ONE WORD FOR ONE STATE (canvas L3, 2026-12-12): Working, Waits for you, Cannot start (always with
 *   its reason), Failed, Done, Stopped, and Queued for work an available agent has not picked up yet.
 *   "Stuck", "stalled" and "waiting" are not shown.
 * @structure tr · w · taskWord · originWord · whereLine · stateLine · cadenceWords · initialsOf
 * @usage import { w, whereLine, stateLine } from '/views/agents-hub/hub-words.js';
 * @version-history
 *   v2.0.0 — 2026-12-12 — The list is one list (decision-agentit-sivulla-yksi-lista-ilman-lajiryhmi-rutiinit-ovat-age):
 *     the group labels go; whereLine says where an agent works, stateLine its state with the problem
 *     first, cadenceWords a routine's timetable. The task words follow canvas L3.
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { t } from '/js/i18n.js';
import { ago, dateTime } from '/js/format.js';
import { machineName } from '/views/home/agents-band.js';

/** A locale string, or the English fallback while the key is missing. */
export const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
/** A string of this page. */
export const w = (key, fallback) => tr('agentsHub.' + key, fallback);

/** A task's state as a person reads it (canvas L3). */
export function taskWord(status) {
  if (status === 'done') return w('task.done', 'Done');
  if (status === 'failed') return w('task.failed', 'Failed');
  if (status === 'declined') return w('task.declined', 'Declined by the agent');
  if (status === 'active') return w('task.active', 'Working');
  if (status === 'stalled') return w('task.stalled', 'Cannot go on');
  if (status === 'draft' || status === 'paused' || status === 'revision_requested') return w('task.yours', 'Waits for you');
  return w('task.queued', 'Queued');
}

/** Where a task came from (services/home/agent-work-feed.ts originOf). */
export function originWord(origin) {
  if (origin === 'schedule') return w('origin.schedule', 'routine');
  if (origin === 'workflow') return w('origin.workflow', 'workflow');
  if (origin === 'goal') return w('origin.goal', 'goal');
  if (origin === 'offer') return w('origin.offer', 'purchase');
  if (origin === 'work') return w('origin.work', 'work request');
  return w('origin.person', 'from you or your AI');
}

/** Whether a row is an AI the person talks to in its own program (GET /v1/home/agents `connected`). */
export const isTalkAi = (item) => item.kind === 'ai' || item.client !== undefined;

/** Where the agent works, in one line under its name. */
export function whereLine(item) {
  if (isTalkAi(item)) {
    const app = typeof item.client === 'string' ? item.client : '';
    return app
      ? w('where.aiIn', 'You talk to it in {app}').replace('{app}', app)
      : w('where.ai', 'You talk to it in its own program');
  }
  if (item.kind === 'app') return w('where.app', 'An app uses it');
  if (item.connector) return machineName(item.connector);
  return w('where.none', 'No computer yet');
}

/** The agent's state in one line: its problem first, then what it does now, then when it last did. */
export function stateLine(item, problem) {
  if (problem) return problem.short;
  if (item.stopped) return w('state.stopped', 'Stopped');
  if (item.active > 0) return w('state.working', 'Working now');
  if (isTalkAi(item)) {
    if (!item.last_seen) return w('state.neverSeen', 'Not connected yet');
    const recent = Date.now() - Date.parse(item.last_seen) < 5 * 60_000;
    return recent ? w('state.online', 'Connected now') : w('state.seen', 'Last connected {when}').replace('{when}', ago(item.last_seen));
  }
  const next = item.schedule?.next_run_at
    ? w('state.next', 'next {when}').replace('{when}', dateTime(item.schedule.next_run_at, { dateStyle: 'short', timeStyle: 'short' })) : '';
  const last = item.last_at ? w('state.last', 'Last worked {when}').replace('{when}', ago(item.last_at)) : '';
  if (last || next) return [last, next].filter(Boolean).join(' · ');
  return w('state.noWork', 'No work yet');
}

/**
 * A routine's timetable in words, for the crons the node's forms write (agent-draft.js cronFor and the
 * scheduler's presets): every hour, every day, on weekdays, on one weekday. Anything else is its own
 * timetable and shows the next run only.
 */
export function cadenceWords(cron) {
  const m = /^(\d{1,2})\s+(\*|\d{1,2})\s+\*\s+\*\s+(\*|1-5|[0-6])$/.exec(String(cron || '').trim());
  if (!m) return w('cadence.own', 'Its own timetable');
  const min = m[1].padStart(2, '0');
  if (m[2] === '*') {
    if (m[3] !== '*') return w('cadence.own', 'Its own timetable');
    return min === '00' ? w('cadence.hourlyTop', 'Every hour on the hour') : w('cadence.hourly', 'Every hour at :{min}').replace('{min}', min);
  }
  const at = `${m[2]}.${min}`;
  if (m[3] === '*') return w('cadence.daily', 'Every day at {at}').replace('{at}', at);
  if (m[3] === '1-5') return w('cadence.weekdays', 'On weekdays at {at}').replace('{at}', at);
  const day = w(`cadence.day${m[3]}`, ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][Number(m[3])]);
  return w('cadence.weekly', '{day} at {at}').replace('{day}', day).replace('{at}', at);
}

/** Two letters for a row that has no picture. */
export function initialsOf(name) {
  const parts = String(name || '?').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const two = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '?').slice(0, 2);
  return two.toUpperCase();
}
