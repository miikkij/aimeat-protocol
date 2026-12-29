/**
 * @file public/views/agents-hub/when-choice.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The time fields of the Agents page as data: how often, at what time and on which day,
 *   to a cron and back. No markup; the fields are WhenFields (hub-routines.js).
 *
 *   A TIMETABLE THE FIELDS HAVE NO CHOICE FOR IS KEPT. A schedule can have any cron ("every 30 min",
 *   "at 8 and 14"), and the fields offer four rhythms. startingChoice() then chooses none (`often` is
 *   ''), and newCron() gives no cron until the person has chosen one, so a form saved for another
 *   reason leaves the timetable as it is.
 * @structure OFTEN · choiceOf(cron) · cronOf(often, at, day) · startingChoice(cron) · newCron(cron, choice) · firstRun(often, at, day)
 * @usage
 *   const { often, at, day } = startingChoice(work.cron);
 *   const cron = newCron(work.cron, { often, at, day });
 *   await updateSchedule(work.id, cron ? { cron } : {});
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial: choiceOf, cronOf and firstRun moved from hub-routines.js unchanged;
 *     startingChoice and newCron (security review portion 90).
 */

export const OFTEN = ['hourly', 'daily', 'weekdays', 'weekly'];

/** Hours and minutes from "8.00" or "08:00"; 8.00 when the words are not a time. */
function timeOf(at) {
  const m = /^(\d{1,2})[.:](\d{2})$/.exec(String(at || '').trim());
  return { hh: m ? Math.min(23, Number(m[1])) : 8, mm: m ? Math.min(59, Number(m[2])) : 0 };
}

/** The choice a cron of cronOf() was made from, or null for a timetable the form cannot show. */
export function choiceOf(cron) {
  const m = /^(\d{1,2}) (\*|\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(String(cron || '').trim());
  if (!m || (m[2] === '*' && m[3] !== '*')) return null;
  const often = m[2] === '*' ? 'hourly' : m[3] === '*' ? 'daily' : m[3] === '1-5' ? 'weekdays' : 'weekly';
  return { often, at: `${m[2] === '*' ? 0 : m[2]}.${m[1].padStart(2, '0')}`, day: often === 'weekly' ? m[3] : '1' };
}

/** The cron for a choice of how often, a time and, weekly, a day (0 Sunday … 6 Saturday). */
export function cronOf(often, at, day) {
  const { hh, mm } = timeOf(at);
  if (often === 'hourly') return `${mm} * * * *`;
  if (often === 'weekdays') return `${mm} ${hh} * * 1-5`;
  if (often === 'weekly') return `${mm} ${hh} * * ${day}`;
  return `${mm} ${hh} * * *`;
}

/** What the fields show for a schedule that exists: its own time, or no rhythm when they have none for it. */
export const startingChoice = (cron) => choiceOf(cron) ?? { often: '', at: '8.00', day: '1' };

/** The cron to save when the person's choice differs from the schedule's own; null when nothing changes. */
export function newCron(cron, { often, at, day }) {
  if (!often) return null;
  const next = cronOf(often, at, day);
  return next === cron ? null : next;
}

/** When a routine with this choice would first run, in this browser's time, so the person sees what they chose. */
export function firstRun(often, at, day) {
  const { hh, mm } = timeOf(at);
  const now = new Date();
  const next = new Date(now);
  next.setSeconds(0, 0);
  if (often === 'hourly') {
    next.setMinutes(mm);
    if (next <= now) next.setHours(next.getHours() + 1);
    return next;
  }
  next.setHours(hh, mm);
  const fits = (d) => (often === 'weekdays' ? d.getDay() >= 1 && d.getDay() <= 5 : often === 'weekly' ? String(d.getDay()) === day : true);
  while (next <= now || !fits(next)) next.setDate(next.getDate() + 1);
  return next;
}
