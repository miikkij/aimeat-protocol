/**
 * @file support-route.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which node a message to the shared support address goes to.
 * @structure SUPPORT_LOCAL_PART · SupportRoute · resolveSupportRoute · SupportRoutablePeer
 * @usage import { SUPPORT_LOCAL_PART } from '../message-record/support-route.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from message/alias.ts unchanged (folder boundaries, phase 4).
 */
import { LIVENESS_RECOVERABLE } from '../peer/registry.js';

/** The local part. Reserved in utils/gaii.ts so nobody registers an owner by this name. */
export const SUPPORT_LOCAL_PART = 'support';

/** Where `support@operators` is answered on this node. */
export type SupportRoute =
  | { kind: 'local' }
  /** `away`: the support server does not answer now, so a message waits in the retry (supportWaitNote). */
  | { kind: 'upstream'; nodeId: string; address: string; away?: true };

/**
 * Who answers support here: this node's own operators, or a peer that agreed to.
 *
 * A managed instance makes its buyer the local operator, so the address every agent is told to use
 * resolves to the customer rather than to the people who actually run the node. `supportUpstream` on
 * a peer row is the answer, and it lives THERE rather than in config so that the routing cannot
 * outlive the link: a config key can name a peer that was removed, and every ticket then queues into
 * a black hole for a week before it is declared undeliverable.
 *
 * A peer that may not deliver messages here cannot answer support either, so it is not a candidate.
 * The PUT route refuses that combination up front; this is the second half of the same rule, for a
 * flag turned off after the routing was set.
 *
 * A support server that is only down (degraded, offline, unreachable) still answers support here: the
 * message waits in the retry job and goes to it when it answers. A peer the operator parked or has not
 * admitted does not (Jouni, 2026-12-23). When more than one peer has the flag, one that answers now is
 * taken before one that is down, so a message never waits for a server while another can take it.
 */
export function resolveSupportRoute(peers: Iterable<SupportRoutablePeer>): SupportRoute {
  const candidates = [...peers].filter(p =>
    p.supportUpstream === true && LIVENESS_RECOVERABLE.has(p.status) && p.allowMessaging !== false);
  const answers = (p: SupportRoutablePeer): boolean => p.status === 'active' || p.status === 'degraded';
  const upstream = candidates.find(p => p.status === 'active') ?? candidates.find(answers) ?? candidates[0];
  if (!upstream) return { kind: 'local' };
  const away = !answers(upstream);
  return { kind: 'upstream', nodeId: upstream.nodeId, address: `${SUPPORT_LOCAL_PART}@${upstream.nodeId}`, ...(away ? { away: true as const } : {}) };
}

/**
 * The four fields the question actually turns on, so both sources answer it with the same function.
 *
 * The send path holds the live peer MAP; the MCP handshake has storage and no map, and reads the
 * ROWS. Those are the same peers, and "who answers support here" must not have two implementations
 * that can disagree — one of them would eventually be the one a customer's agent believed.
 */
export interface SupportRoutablePeer {
  nodeId: string;
  status: string;
  supportUpstream?: boolean;
  allowMessaging?: boolean;
}
