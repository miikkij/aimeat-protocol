/**
 * @file src/services/task/stall-detector.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Background job that detects stalled agent tasks and agent-level
 *   connectivity issues (unreachable, webhook_down).
 * @structure
 *   - detectStalledTasks() -- marks active tasks with no events as stalled
 *   - detectAgentStallConditions() -- checks agent-level unreachable/webhook_down
 * @version-history
 *   2026-12-16 — A task is marked stalled only while it is still active and unchanged since the
 *     select (storage updateAgentTaskIf): a completion in between stays done and gets no stalled
 *     event (security review portion 19, C3).
 *   v1.1.0 -- 2026-05-24 -- Add unreachable + webhook_down agent stall conditions
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { TASK_MOVES_FROM } from '../agent/task-rules.js';

const UNREACHABLE_THRESHOLD_MS = 2 * 60 * 60 * 1000; // 2 hours
const WEBHOOK_DOWN_THRESHOLD = 10;

export interface AgentStallCondition {
  gaii: string;
  condition: 'unreachable' | 'webhook_down';
}

/**
 * Find active tasks that have had no events for longer than the threshold
 * and mark them as stalled. Appends a 'failed' event explaining the reason.
 */
export async function detectStalledTasks(storage: Storage, config: AimeatConfig): Promise<number> {
  const found = await storage.findStalledTasks(config.taskStallThresholdMinutes);
  const now = new Date().toISOString();

  let stalled = 0;
  for (const task of found) {
    // Only a task still running and unchanged since the select: a completion or an event that lands
    // in between keeps the task as its agent left it (storage updateAgentTaskIf).
    const moved = await storage.updateAgentTaskIf(task.id, { status: TASK_MOVES_FROM.stall, updatedAt: task.updatedAt }, {
      status: 'stalled',
      updatedAt: now,
    });
    if (!moved) continue;
    stalled += 1;
    await storage.appendTaskEvent({
      id: randomUUID(),
      taskId: task.id,
      type: 'failed',
      message: `Task stalled: no events for ${config.taskStallThresholdMinutes} minutes`,
      timestamp: now,
    });
  }

  if (stalled > 0) {
    logger.info(`Stall detector: marked ${stalled} task(s) as stalled`);
  }

  return stalled;
}

/**
 * Check all agents for connectivity stall conditions:
 * - unreachable: no activity for 2h AND no webhook configured
 * - webhook_down: 10+ consecutive webhook delivery failures
 */
export async function detectAgentStallConditions(storage: Storage): Promise<AgentStallCondition[]> {
  const agents = await storage.listAgents();
  const now = Date.now();
  const conditions: AgentStallCondition[] = [];

  for (const agent of agents) {
    const lastSeenMs = new Date(agent.lastSeen).getTime();
    const hasWebhook = agent.webhookEnabled && agent.webhookUrl;

    if (!hasWebhook && (now - lastSeenMs) > UNREACHABLE_THRESHOLD_MS) {
      conditions.push({ gaii: agent.gaii, condition: 'unreachable' });
    }

    if ((agent.webhookFailCount ?? 0) >= WEBHOOK_DOWN_THRESHOLD) {
      conditions.push({ gaii: agent.gaii, condition: 'webhook_down' });
    }
  }

  if (conditions.length > 0) {
    const unreachable = conditions.filter(c => c.condition === 'unreachable').length;
    const webhookDown = conditions.filter(c => c.condition === 'webhook_down').length;
    logger.info(`Stall detector: ${unreachable} unreachable agent(s), ${webhookDown} webhook_down agent(s)`);
  }

  return conditions;
}
