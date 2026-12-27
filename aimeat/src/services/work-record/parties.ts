/**
 * @file src/services/work-record/parties.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may request work from whom. One rule for every code path that creates work: the
 *   work queue (createWorkItem in routes/work.ts, which every work endpoint and MCP tool calls) and
 *   EXCHANGE agent work (POST /v1/exchange/work in routes/exchange-agent-work.ts, and the
 *   aimeat_exchange_work MCP tool in mcp/exchange-run.ts). Each caller names both parties by their
 *   full identities before it asks.
 * @structure WorkPartiesRefusal · refuseWorkBetween(requester, provider) · providerExists(storage, nodeId, gaii)
 * @usage
 *   const refused = refuseWorkBetween(requesterGaii, providerGaii);
 *   if (refused) return res.status(400).json(error(config.nodeId, refused.code, refused.message));
 * @version-history
 *   v1.1.0 — 2026-12-26 — providerExists, moved here from federation/work/provider.ts so local work asks it
 *     too, and an ecosystem app's GEAI counts as a provider (security review portion 69, coherence C1).
 *   v1.0.0 — 2026-09-26 — Who may request work from whom, in one place for the work queue and EXCHANGE
 *     agent work (secaudit 2026-09, R4 5).
 */
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

/** Why work between two parties is refused, with the error code every work endpoint returns. */
export interface WorkPartiesRefusal {
  code: 'SELF_WORK' | 'SAME_OWNER_WORK';
  message: string;
}

/**
 * Why work between this requester and this provider may not be created, or null when it may.
 *
 * No work between a principal and itself, and none between two principals of one owner: a person and
 * their own agent, either way round, or two agents of one person. Work is paid for and rated, and
 * both would let one person pay and rate themselves. A person is a provider too (routes/actions.ts
 * publishes their action under their GHII), and on EXCHANGE the provider is the agent that does the
 * work. ownerGhiiOf maps a GHII, a GAII and a GEAI to the owner's GHII with the node, so an account
 * of the same name on another node is another owner.
 */
export function refuseWorkBetween(requester: string, provider: string): WorkPartiesRefusal | null {
  if (requester === provider) {
    return { code: 'SELF_WORK', message: 'Cannot create work request to yourself' };
  }
  if (ownerGhiiOf(requester) === ownerGhiiOf(provider)) {
    return {
      code: 'SAME_OWNER_WORK',
      message: 'Cannot create a work request when the requester and the provider belong to the same owner',
    };
  }
  return null;
}

/**
 * Whether `gaii` is a principal of this node that can provide work: an agent, an ecosystem app, or a
 * person's GHII. Both intakes ask it, work from this node (create-work-item.ts) and work from another
 * server (federation/work/provider.ts), so a request to an identity nobody holds is refused rather than
 * stored for whoever takes that name later (security review portion 69, coherence C1).
 */
export async function providerExists(storage: Storage, nodeId: string, gaii: string): Promise<boolean> {
  if (await storage.getAgent(gaii)) return true;
  if (gaii.startsWith('eco:')) return !!await storage.getEcosystemApp(gaii);
  return !gaii.includes('#') && gaii.endsWith(`@${nodeId}`) && !!await storage.getGHII(gaii);
}
