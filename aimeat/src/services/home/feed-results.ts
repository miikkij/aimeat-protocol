/**
 * @file src/services/home/feed-results.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a finished task said, in one sentence, on the home's row about it. The event
 *   record holds that an agent finished "Weekly report", and never what the report says, so the
 *   person had to open each row to learn whether it mattered.
 *
 *   READ, NEVER STORED. The sentence comes from the task's deliverable, or from its closing message,
 *   each time the feed is read with `results=1`. A copy in the event record would outlive the result
 *   the person deletes.
 *
 *   ONLY FOR THE PERSON. A task's content reaches the readers the task route admits
 *   (services/account/event-view.ts); this answer goes to the owner in person alone, whose home it
 *   is. Every other reader gets the feed as it was.
 *
 *   BOUNDED. The newest RESULT_ROWS task rows are read and no more: the home shows a handful, and
 *   each one costs a task and its deliverable.
 * @structure RESULT_ROWS · resultSentence(text) · taskSentence(storage, task) · withTaskResults(storage, items)
 * @usage const items = await withTaskResults(storage, ownerGhii, feed.items);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26: a row says the result, not only that it is done).
 */
import type { Storage } from '../../storage/interface.js';
import type { AgentTaskRecord } from '../../storage/types/agents-messaging.js';
import { logger } from '../../utils/logger.js';
import { taskOfHomePath } from '../home-record/task-address.js';
import { plainText, resultOf, withoutHeading } from '../task/result-delivery.js';

/** How many of the newest task rows get their result. */
export const RESULT_ROWS = 8;
/** The longest sentence a row shows. */
const MAX_SENTENCE = 180;

const TASK_ROWS = new Set(['agent_task_done', 'agent_task_failed']);

/**
 * The first sentence of a result as plain text, or '' when the result is not prose (a data object, a
 * page's markup). A heading line above it is left out, as in the bell.
 */
export function resultSentence(text: string): string {
  const body = withoutHeading(text);
  if (/^[<{[]/.test(body) && !/^\[[^\]]+\]\(/.test(body)) return '';
  const line = plainText(body).split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).find(Boolean) ?? '';
  // A full stop inside a number, a date or an abbreviation ("7.30", "2.11.", "esim.") ends no sentence:
  // the next word starts with a capital letter, a quote or a digit after a space.
  const end = /[.!?…]["”»')]*(?=\s+["“”«'(]?\p{Lu})/u.exec(line);
  const sentence = end ? line.slice(0, end.index + end[0].length) : line;
  return sentence.length > MAX_SENTENCE ? `${sentence.slice(0, MAX_SENTENCE).trimEnd()}…` : sentence;
}

const EVENT_PAGE = 50;

/** The last event of `type` on a task. Events are read oldest first, so a long task's last page is asked for. */
async function closingMessage(storage: Storage, taskId: string, type: string): Promise<string> {
  const first = await storage.listTaskEvents(taskId, { perPage: EVENT_PAGE });
  const last = first.total > EVENT_PAGE
    ? await storage.listTaskEvents(taskId, { page: Math.ceil(first.total / EVENT_PAGE), perPage: EVENT_PAGE }) : first;
  return last.events.filter((e) => e.type === type).at(-1)?.message ?? '';
}

/**
 * What one finished or failed task said, in a sentence: its deliverable, else its closing message; ''
 * when neither is prose. The caller has made sure the task belongs to the person who reads it.
 */
export async function taskSentence(storage: Storage, task: AgentTaskRecord, done = task.status === 'done'): Promise<string> {
  const own = done ? resultSentence((await resultOf(storage, task)).text) : '';
  return own || resultSentence(await closingMessage(storage, task.id, done ? 'completed' : 'failed'));
}

/** The feed's rows, the newest finished and failed tasks with `data.result`: what each one said. */
export async function withTaskResults<T extends { kind: string; link: string | null; data?: Record<string, string> }>(
  storage: Storage, ownerGhii: string, items: readonly T[],
): Promise<T[]> {
  const rows = items.filter((i) => TASK_ROWS.has(i.kind) && taskOfHomePath(i.link)).slice(0, RESULT_ROWS);
  const said = new Map<T, string>();
  await Promise.all(rows.map(async (row) => {
    try {
      const task = await storage.getAgentTask(taskOfHomePath(row.link)!);
      if (!task || task.ownerGaii !== ownerGhii) return;
      const sentence = await taskSentence(storage, task, row.kind === 'agent_task_done');
      if (sentence) said.set(row, sentence);
    } catch (err) {
      // The row still says who finished what; only its sentence is missing.
      logger.warn('home-feed: a task\'s result could not be read', { link: row.link, error: String(err) });
    }
  }));
  return items.map((i) => (said.has(i) ? { ...i, data: { ...i.data, result: said.get(i)! } } : i));
}
