/**
 * @file src/services/home/latest-results.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The newest finished or failed task of each agent and what it said, for the Agents
 *   page: a row there names the agent, its work and its latest result.
 *
 *   ONLY FOR THE PERSON, and read each time, for the reasons in feed-results.ts. The route that
 *   answers it (GET /v1/home/agents?all=1) admits the owner in person alone.
 *
 *   BOUNDED. The page's own read of the newest tasks names most agents' latest task. An agent whose
 *   work is older than that read costs two one-row lists, and MAX_AGENTS agents are read at most,
 *   the most recently active first.
 * @structure LatestResult · MAX_AGENTS · readLatestResults(storage, ownerGhii, agents, recent, whole)
 * @usage const latest = await readLatestResults(storage, ownerGhii, agents, recent, recent.length < 60);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26: an agent's row shows its latest result).
 */
import type { Storage } from '../../storage/interface.js';
import type { AgentTaskRecord } from '../../storage/types/agents-messaging.js';
import { logger } from '../../utils/logger.js';
import { taskHomePath } from '../home-record/task-address.js';
import type { WorkItem } from './internal/agent-work-feed.js';
import { taskSentence } from './feed-results.js';

/** How many agents get their latest result in one answer. */
export const MAX_AGENTS = 40;

const ENDED = ['done', 'failed'] as const;

export interface LatestResult {
  task_id: string;
  status: 'done' | 'failed';
  title: string;
  /** What it said, in one sentence; '' when the result is not prose. */
  said: string;
  at: string;
  /** The page where the person reads the whole result. */
  href: string;
}

/** The newest ended task of an agent whose work is older than the page's read of the newest tasks. */
async function newestEnded(storage: Storage, ownerGhii: string, gaii: string): Promise<AgentTaskRecord | null> {
  const lists = await Promise.all(ENDED.map((status) =>
    storage.listAgentTasksByOwner(ownerGhii, { agentGaii: gaii, status, page: 1, perPage: 1 })));
  const found = lists.flatMap((l) => l.tasks);
  return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
}

/**
 * The latest result by agent name. `agents` are the ones with any task, in the order they matter;
 * `recent` is the page's list of the newest tasks, newest first; `whole` says that list is all of them.
 */
export async function readLatestResults(
  storage: Storage, ownerGhii: string, agents: ReadonlyArray<{ name: string; gaii: string }>,
  recent: readonly WorkItem[], whole: boolean,
): Promise<Map<string, LatestResult>> {
  const newest = new Map<string, string>();
  for (const it of recent) {
    if ((it.status === 'done' || it.status === 'failed') && !newest.has(it.agent)) newest.set(it.agent, it.id);
  }
  const out = new Map<string, LatestResult>();
  await Promise.all(agents.slice(0, MAX_AGENTS).map(async (a) => {
    try {
      const id = newest.get(a.name);
      const task = id ? await storage.getAgentTask(id) : whole ? null : await newestEnded(storage, ownerGhii, a.gaii);
      if (!task || task.ownerGaii !== ownerGhii || (task.status !== 'done' && task.status !== 'failed')) return;
      out.set(a.name, {
        task_id: task.id, status: task.status, title: task.title, said: await taskSentence(storage, task),
        at: task.completedAt || task.updatedAt, href: taskHomePath(task.agentGaii, task.id),
      });
    } catch (err) {
      // The agent's row is still drawn; only its latest result is missing.
      logger.warn('home agents: the latest result could not be read', { agent: a.name, error: String(err) });
    }
  }));
  return out;
}
