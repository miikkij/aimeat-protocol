/**
 * @file src/services/owner/internal/erasure-capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account erasure's two steps for capabilities: the rows of the account and its agents, and
 *   the person's traces in other people's capabilities.
 * @structure eraseCapabilitiesOf(storage, ghii) · eraseCapabilityUseOf(storage, ghii)
 * @usage await step('capabilities', () => eraseCapabilitiesOf(storage, ghii), …);   // erasure.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Moved unchanged from erasure.ts, which passed the 800-line limit.
 */
import type { Storage } from '../../../storage/interface.js';

/** Answers the line for the deletion log, or null when the account had no capability. */
export async function eraseCapabilitiesOf(storage: Storage, ghii: string): Promise<string | null> {
  // The account's own rows and its agents': a capability made over MCP is stored under the agent.
  const caps = await storage.listCapabilitiesOfAccount(ghii);
  for (const c of caps) await storage.deleteCapability(c.id);
  return caps.length ? `capabilities:${caps.length}` : null;
}

/**
 * The person's traces in other people's capabilities: the call log lines with their input, and
 * the vouches with their words. The capability keeps its call count, and its vouch count follows.
 */
export async function eraseCapabilityUseOf(storage: Storage, ghii: string): Promise<string | null> {
  const gone = await storage.deleteCapabilityUseOfAccount(ghii);
  return gone.logs || gone.vouches ? `capability_calls:${gone.logs},capability_vouches:${gone.vouches}` : null;
}
