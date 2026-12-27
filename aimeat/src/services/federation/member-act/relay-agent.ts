/**
 * @file src/services/federation/member-act/relay-agent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent a member account holds on this node for one agent of the person's home node
 *   (federation phase 3, decision V1 of 2026-12-13). A forwarded call runs as this agent, so the
 *   calls are recorded under it, its scopes are an agent's and never the owner's, and the person sees
 *   it among the member account's agents here. What stops it is the person's leave at home
 *   (consent.ts): removed here, it is made again at that agent's next call, and its description says so.
 *
 *   NAME. `home-` and the start of the SHA-256 of the home agent's GAII in base 36: one agent here per
 *   agent at home, a valid agent name that cannot clash with one the person chose. The display name
 *   and the description say which agent at home it is.
 *
 *   SCOPES. The record holds the scopes of the latest forwarded call, which are already the home
 *   agent's scopes narrowed here (act.ts). auth/effective-scopes.ts intersects the call's token with
 *   the record, so the record never widens a call.
 * @structure relayAgentName() · ensureRelayAgent()
 * @usage const relay = await ensureRelayAgent(storage, config, { account, homeAgent, homeNode, scopes });
 * @version-history
 *   2026-12-27 — A new relay agent past the account's number of agents is refused, 409 AGENT_LIMIT (consumer accounts phase 6).
 *   2026-12-25 — A new relay agent is stored while its account stands (account/late-write.ts; security
 *     review portion 58, F-041e263869).
 *   2026-12-24 — ensureRelayAgent takes the description, which a home computer's relay agent has of its own.
 *   2026-12-22 — A removed relay agent is made again when it is all cleared; ensureRelayAgent throws
 *     NameNotReadyError until then (services/agent/free-name.ts; security review portion 31, round 11).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { AgentRecord } from '../../../storage/types/identity.js';
import { buildGAII, parseGaiiLoose } from '../../../utils/gaii.js';
import { holdNameFree } from '../../agent/free-name.js';
import { accountsNow } from '../../account/late-write.js';
import { storeNewAgent } from '../../agent/agent-limit.js';

/** The local name of the agent that acts here for `homeAgent` (a GAII, or the person's GHII). */
export function relayAgentName(homeAgent: string): string {
  const hash = BigInt('0x' + createHash('sha256').update(homeAgent).digest('hex')).toString(36);
  return `home-${hash.slice(0, 12)}`;
}

function sameScopes(a: readonly string[] | undefined, b: readonly string[]): boolean {
  const x = [...(a ?? [])].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((s, i) => s === y[i]);
}

/** The agent of `account` that acts for `homeAgent`, made on its first call; its scopes follow the call. */
export async function ensureRelayAgent(
  storage: Storage, config: AimeatConfig,
  args: { account: string; homeAgent: string; homeNode: string; scopes: string[]; description?: string },
): Promise<AgentRecord> {
  const name = relayAgentName(args.homeAgent);
  const gaii = buildGAII(name, args.account, config.nodeId);
  const found = await storage.getAgent(gaii);
  if (found) {
    if (sameScopes(found.defaultScopes, args.scopes)) return found;
    return (await storage.updateAgent(gaii, { defaultScopes: [...args.scopes] })) ?? found;
  }
  const account = await accountsNow(storage, `${args.account}@${config.nodeId}`);
  await holdNameFree({ storage, config }, gaii);
  const label = parseGaiiLoose(args.homeAgent).agent || 'you';
  const now = new Date().toISOString();
  try {
    return await storeNewAgent({ storage, config }, account, {
      name,
      owner: args.account,
      gaii,
      displayName: `${label} from ${args.homeNode}`.slice(0, 120),
      description: args.description ?? `Acts here for ${args.homeAgent}, through your home server ${args.homeNode}. To stop it, take back the leave for this server on the Access page of your profile at ${args.homeNode}; removed here, it comes back with that agent's next request.`,
      capabilities: [],
      publicKey: '',
      defaultScopes: [...args.scopes],
      trustScore: 50,
      morselBalance: 0,
      createdAt: now,
      lastSeen: now,
      tags: ['federation', 'unlisted'],
      registeredBy: `federation:${args.homeNode}`,
    });
  } catch (err) {
    // Two first calls at the same moment: the loser finds the winner's record.
    const again = await storage.getAgent(gaii);
    if (again) return again;
    throw err;
  }
}
