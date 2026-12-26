/**
 * @file src/services/connect-tunnel/budgets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How often one connector may ask the tunnel for what costs the node database reads: the
 *   attach frames of one socket and the workspace access reads of one identity. A forwarded request is
 *   not counted here; it goes through the HTTP stack and its rate limits.
 *
 *   Both numbers are far above an honest connector's worst minute, which is a reconnect: it attaches
 *   every agent once and each agent names its spaces once. The refusals say the limit.
 * @structure ATTACHES_PER_MINUTE · ACCESS_READS_PER_MINUTE · takeAttach(socketId) · takeAccessRead(principal)
 * @usage if (!takeAttach(socketId)) refuse('ATTACH_RATE_LIMITED', …);
 * @version-history
 *   v1.0.0 — 2026-12-26 — security review portion 62 (F-cd76993f84).
 */
import { rateBuckets } from '../rate-buckets.js';

/** Attach frames one socket may send in a minute. The largest fleet seen on one connector had 210 agents. */
export const ATTACHES_PER_MINUTE = 2000;
/** Workspaces whose access is read for one identity's subscribe frames in a minute. */
export const ACCESS_READS_PER_MINUTE = 4000;

// process-local: a socket and the identities on it are held by one process, which counts them itself.
const take = rateBuckets(60_000);

/** Counts one attach frame of this socket. False when it is past ATTACHES_PER_MINUTE. */
export const takeAttach = (socketId: string): boolean => take(`attach:${socketId}`, ATTACHES_PER_MINUTE).ok;

/** Counts one workspace access read for this identity. False when it is past ACCESS_READS_PER_MINUTE. */
export const takeAccessRead = (principal: string): boolean => take(`access:${principal}`, ACCESS_READS_PER_MINUTE).ok;
