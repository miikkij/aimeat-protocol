/**
 * @file src/services/work/work-server.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server fields of a work item, as every answer about it shows them (federation phase
 *   5.3): for work asked of an agent of another server, that server and how the steps travel; for work
 *   another server asked of an agent here, the requester's server. The REST routes, the MCP tools and
 *   the Work tab read the same fields, so a person and their AI see where the work is done.
 * @structure workServerFields()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import type { WorkRecord } from '../../storage/interface.js';

/** The fields that name the other server of a work item; empty for work whose two parties are on this server. */
export function workServerFields(work: Pick<WorkRecord, 'federation'>): {
  provider_server?: string; requester_server?: string; route?: 'peer' | 'hub'; network?: string; signed_steps?: number;
} {
  const f = work.federation;
  if (!f) return {};
  return {
    ...(f.side === 'requester' ? { provider_server: f.peerNode } : { requester_server: f.peerNode }),
    route: f.via,
    ...(f.network ? { network: f.network } : {}),
    signed_steps: f.steps.length,
  };
}
