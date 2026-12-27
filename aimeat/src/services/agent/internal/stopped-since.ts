/**
 * @file src/services/agent/internal/stopped-since.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When an agent's own record says it was stopped: the cut of the agent's own reads that
 *   have no read state, its Agent v2 turns (services/agent/own-work-reads.ts) and its DM inbox
 *   (services/agent/dm-reads.ts). Its own file, with nothing but the stop rules under it, so the DM reads
 *   ask it without importing the stop service (services/agent/stop.ts imports the DM reads).
 * @structure stoppedSince(storage, self)
 * @usage const before = await stoppedSince(storage, agentGaii);
 * @version-history
 *   2026-12-16 — Moved out of own-work-reads.ts, so the DM inbox reads it without an import cycle
 *     (decision-a-stopped-agent-s-dm-inbox-holds-the-messages-that-arrived-w, security review portion 20).
 */
import type { Storage } from '../../../storage/interface.js';
import { isStopped, stoppedView } from '../../agent-record/stop-rules.js';
import { isValidGAII } from '../../../utils/gaii.js';

/** When the caller's own agent record says it was stopped, or null when it is not stopped. */
export async function stoppedSince(storage: Pick<Storage, 'getAgent'>, self: string): Promise<string | null> {
    if (!isValidGAII(self)) return null;
    const agent = await storage.getAgent(self);
    if (!agent || !isStopped(agent)) return null;
    return stoppedView(agent).stopped_at;
}
