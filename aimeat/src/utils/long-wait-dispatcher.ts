/**
 * @file src/utils/long-wait-dispatcher.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fetch option for a request that may wait five minutes or longer for its answer. The
 *   platform's fetch ends a request whose headers have not come in 300 seconds, or whose body stands
 *   still that long, whatever the caller's own signal says. A request with a longer limit connects
 *   through a dispatcher without those two timers; the caller's AbortSignal then is its one limit.
 * @structure longWaitOption(timeoutMs)
 * @usage await fetch(url, { ...init, ...longWaitOption(ms), signal: AbortSignal.timeout(ms) });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, I-1).
 */
import { Agent } from 'undici';

/** The time after which the platform's fetch ends a request by itself (undici headersTimeout, bodyTimeout). */
const FETCH_OWN_LIMIT_MS = 300_000;

/** Opens a connection only when a request goes through it. */
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

/** Nothing for a request that ends before fetch's own limit; else the dispatcher without that limit. */
export function longWaitOption(timeoutMs: number): RequestInit {
  if (timeoutMs < FETCH_OWN_LIMIT_MS) return {};
  // `dispatcher` is undici's own option; the DOM's RequestInit does not name it.
  return { dispatcher } as unknown as RequestInit;
}
