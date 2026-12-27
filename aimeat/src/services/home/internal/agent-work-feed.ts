/**
 * @file src/services/home/internal/agent-work-feed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's recent work across all their agents, newest change first, for the
 *   Agents page's "Done and in progress" and its "Waits for you" (canvas J1 and K1, 2026-12-12).
 *
 *   WHY IT EXISTS. A task was readable only per agent (GET /v1/agents/:name/tasks), so the person
 *   had no one list of what their agents did, and a scheduled job that failed two mornings in a row
 *   stayed on the page of one agent nobody opened (CVE-vahti and Varoituskartan vahti, 10.12. and
 *   11.12.2026). The schedule also logs "success" when it fires, because it created the task; the
 *   task's own status is the truth, and this list reads that.
 *
 *   ORIGIN is where the task came from, read from its scope rows: a schedule, a workflow run, a goal,
 *   an offer (a hire through an app tool or EXCHANGE), the work queue, or a person (none of these).
 *
 *   FAILING is an agent whose two newest tasks in the list both failed: one failure is noise, two in
 *   a row is a job that needs the person.
 * @structure WorkOrigin · WorkItem · originOf · failingAgents · readRecentWork
 * @usage const recent = await readRecentWork(storage, ownerGhii, agents, 60);
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import type { Storage, AgentRecord } from '../../../storage/interface.js';
import type { AgentTaskRecord } from '../../../storage/types/agents-messaging.js';

export type WorkOrigin = 'schedule' | 'workflow' | 'goal' | 'offer' | 'work' | 'person';

export interface WorkItem {
  id: string;
  agent: string;
  display_name: string;
  title: string;
  status: AgentTaskRecord['status'];
  origin: WorkOrigin;
  created_at: string;
  updated_at: string;
}

/** Where a task came from, read from its scope rows. */
export function originOf(task: Pick<AgentTaskRecord, 'scope' | 'workTrackingCode' | 'title'>): WorkOrigin {
  const names = new Set((task.scope ?? []).map(s => s?.name));
  if (names.has('schedule')) return 'schedule';
  if (names.has('workflow-run')) return 'workflow';
  if (names.has('goal') || /^goal:/.test(task.title ?? '')) return 'goal';
  if (names.has('offer')) return 'offer';
  if (task.workTrackingCode) return 'work';
  return 'person';
}

/** The agents whose two newest tasks in `items` (newest first) both failed. */
export function failingAgents(items: WorkItem[]): string[] {
  const seen = new Map<string, string[]>();
  for (const it of items) {
    const list = seen.get(it.agent) ?? [];
    if (list.length < 2) { list.push(it.status); seen.set(it.agent, list); }
  }
  return [...seen.entries()].filter(([, s]) => s.length === 2 && s.every(x => x === 'failed')).map(([name]) => name);
}

/** The newest `limit` tasks of the owner's agents, as the page lists them. */
export async function readRecentWork(storage: Storage, ownerGhii: string, agents: AgentRecord[], limit: number): Promise<WorkItem[]> {
  const byGaii = new Map(agents.map(a => [a.gaii, a]));
  const { tasks } = await storage.listAgentTasksByOwner(ownerGhii, { page: 1, perPage: limit });
  const out: WorkItem[] = [];
  for (const t of tasks) {
    const a = byGaii.get(t.agentGaii);
    if (!a) continue;
    out.push({
      id: t.id,
      agent: a.name,
      display_name: a.displayName ?? a.name,
      title: t.title,
      status: t.status,
      origin: originOf(t),
      created_at: t.createdAt,
      updated_at: t.updatedAt,
    });
  }
  return out;
}
