/**
 * @file src/cli/connect/mcp/local-notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `GET /local/notices/next` of the serve daemon: the long-poll for the deliveries the
 *   daemon passes on to the runtime without acting on them itself (./local-channel.ts NOTICE_KINDS):
 *   an agent v2 turn (`v2.message`), a v2 task assigned to the agent or changed (`v2.task.assigned`,
 *   `v2.task.updated`), and a mark on a direct message the agent wrote (`dm.reaction`).
 *
 *   Each answer is one notice: its `kind`, the delivery `id`, `new` and the node's payload as `event`.
 *   The payload names the thing and carries none of its content; the runtime reads the turn, the task
 *   or the thread with its own calls (`aimeat_v2_message_list`, `aimeat_v2_task_get`,
 *   `aimeat_dm_thread`). 204 after `?wait=` ms with none. Behind the daemon's admission check like
 *   every other route (./local-admission.ts).
 * @structure registerLocalNoticesRoute(app, resolveAgent, channel)
 * @usage registerLocalNoticesRoute(app, resolveAgent, g => channels.get(g));
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (suositus 12 part D: the daemon dropped these deliveries).
 */
import type { Express, Request, Response } from 'express';
import type { RegisteredAgent } from '../agent-registry.js';
import type { AgentChannel } from './local-channel.js';
import { pollWaitMs, refuseUnknownAgent } from './local-poll-guard.js';

export function registerLocalNoticesRoute(
  app: Express,
  resolveAgent: (req: Request) => RegisteredAgent,
  channel: (gaii: string) => AgentChannel | undefined,
): void {
  app.get('/local/notices/next', async (req: Request, res: Response) => {
    const waitMs = pollWaitMs(req);
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) { await refuseUnknownAgent(res, err, waitMs); return; }
    const ch = channel(entry.gaii)!;
    const item = await ch.nextNotice(waitMs);
    if (!item) { res.status(204).end(); return; }
    res.json({
      ok: true,
      data: { agent: entry.agent, owner: entry.owner, received_at: item.receivedAt, reconnects: ch.reconnects, kind: item.kind, id: item.id, new: item.new, event: item.event },
    });
  });
}
