/**
 * @file src/utils/stale-connection.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a request failed because its kept-alive connection was already closed. fetch
 *   keeps a connection open for the next request; the receiver closes it after some idle seconds, and
 *   a request that leaves before this node has read the close fails with a reset. fetch does not repeat
 *   a POST by itself, so the caller sends it once more, on a new connection.
 * @structure isStaleConnection(err)
 * @usage try { res = await post(); } catch (err) { if (!isStaleConnection(err)) throw err; res = await post(); }
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, for the web push sender (services/notifications/push-send.ts).
 */

const CLOSED_CODES: ReadonlySet<string> = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']);

/** The error of a connection the receiver had closed: reset, or closed under the request. */
export function isStaleConnection(err: unknown): boolean {
  const { code, cause } = (err ?? {}) as { code?: string; cause?: { code?: string } | null };
  return CLOSED_CODES.has(code ?? cause?.code ?? '');
}
