/**
 * @file src/services/federation/network/role-calls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls a node's role lets its people make here (federation phase D.2, decision P27;
 *   design Development doc-mxqhbmxbvjru). A role may name `calls`, the tools the people of a node in that
 *   role may call on the other nodes of the network, as a project node's people may call only what the
 *   company named. A forwarded call of another tool is refused (member-act/act.ts), and a direct sign-in
 *   is refused (routes/ghii/login-federated.ts), because a session of its own would reach everything.
 *
 *   WHICH ROLES COUNT. Every relation this node has with the home node through a network: the role of
 *   the home node's membership in a network this node runs, and the role of the home node's link in a
 *   network this node is a member of. When any of them names `calls`, only the tools every one of those
 *   lists names pass; a role that names none does not open what another restricts.
 *
 *   AN EXPIRY ENDS NO RESTRICTION. The peer link outlives a membership that ran out, and the restricted
 *   node decides whether it renews, so an expired membership or link keeps its role's list. What ends it
 *   is a decision: a withdrawal on the hub, or a dropped link on the member (droppedAt), which also takes
 *   the network's part out of the peer link.
 * @structure ROLE_CALL_RE · roleCallsFor()
 * @usage
 *   const allowed = await roleCallsFor(storage, nodeId, homeNode);
 *   if (allowed && !allowed.includes(tool)) refuse(...)
 * @version-history
 *   2026-12-26 — A membership or link that ran out keeps its role's list (security review portion 77).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase D.2).
 */
import type { Storage } from '../../../storage/interface.js';
import { listHubNetworks, listMemberships } from './store.js';
import { logger } from '../../../utils/logger.js';

/** A tool a role may name: an AIMEAT tool name. */
export const ROLE_CALL_RE = /^aimeat_[a-z0-9_]{1,80}$/;

const rolesOfText = (text: string): Array<{ id: string; calls?: unknown }> => {
  const roles = (JSON.parse(text) as { roles?: unknown }).roles;
  return Array.isArray(roles) ? roles as Array<{ id: string; calls?: unknown }> : [];
};

/** The tools the people of `homeNode` may call here, or null when no role of theirs restricts them. */
export async function roleCallsFor(storage: Storage, thisNode: string, homeNode: string): Promise<string[] | null> {
  if (!homeNode || homeNode === thisNode) return null;
  const lists: string[][] = [];
  for (const net of await listHubNetworks(storage)) {
    // One entry at most: a renewal supersedes the earlier one and an admission revokes it (store.ts issueCredential).
    const member = net.members.find(m => m.nodeId === homeNode && !m.revokedAt && !m.supersededAt);
    const role = member ? net.roles.find(r => r.id === member.role) : undefined;
    if (role?.calls) lists.push(role.calls);
  }
  for (const m of await listMemberships(storage)) {
    const conn = (m.connections ?? []).find(c => c.nodeId === homeNode && !c.droppedAt);
    if (!conn) continue;
    let roles: Array<{ id: string; calls?: unknown }>;
    try {
      roles = rolesOfText(m.rules.text);
    } catch (err) {
      // A rules text this node stored after verifying it: one that does not parse restricts to nothing.
      logger.warn('role-calls: a stored rules text does not parse', { network: m.network, error: (err as Error).message });
      lists.push([]);
      continue;
    }
    const calls = roles.find(r => r.id === conn.role)?.calls;
    if (Array.isArray(calls)) lists.push(calls.filter((t): t is string => typeof t === 'string'));
  }
  if (lists.length === 0) return null;
  return lists.reduce((a, b) => a.filter(t => b.includes(t)));
}
