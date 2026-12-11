/**
 * @file src/mcp/listen-stream-caps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The caps on open MCP 2026-07-28 `subscriptions/listen` streams, kept per process.
 *
 *   WHY. A listen stream is the one modern request that stays open, and it holds the whole McpServer
 *   its request built, about 2.3 MB. Nothing counted them: the SDK's own limit is 1024 streams per
 *   handler, more than the process memory holds, and one agent whose retry loop reopened its stream
 *   filled the memory and stopped the node for every account (secaudit2026nov23,
 *   mcp/modern-endpoint.ts:serve:listen-stre). These caps are the 2025-era session caps
 *   (mcp/legacy-sessions.ts, enforceSessionCaps) applied to listen streams: past
 *   mcp.listen_streams_per_principal a new stream closes that principal's oldest one, past
 *   mcp.listen_streams_per_owner that owner's oldest one, whichever of their agents holds it, and
 *   past mcp.listen_streams_total the oldest one of the owner holding the most, so one owner's many
 *   streams never close another owner's. A closed stream's client opens a new one, as after any
 *   dropped connection. 0 is no limit. The new stream is never the one closed.
 *
 *   OLDEST, NOT LEAST RECENTLY USED. A listen stream carries no requests after it opens, so the time
 *   it opened is the only order it has.
 * @structure ListenStreamCaps · listenStreamCaps() → { open(id, sub, owner, close, caps), forget(id), count() }
 * @usage
 *   const caps = listenStreamCaps();
 *   caps.open(id, verified.sub, verified.owner, () => res.end(), { perPrincipal, perOwner, total });
 *   res.on('close', () => caps.forget(id));
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial (secaudit2026nov23 round 1, node load).
 */
import { logger } from '../utils/logger.js';

/** The three caps, read from the node config on every new stream so a change applies at once. */
export interface ListenStreamCaps {
  perPrincipal: number;
  perOwner: number;
  total: number;
}

interface OpenStream {
  sub: string;
  owner: string;
  seq: number;
  close: () => void;
}

export function listenStreamCaps() {
  const streams = new Map<string, OpenStream>();
  let seq = 0;

  function closeOne(id: string, why: string): void {
    const s = streams.get(id);
    if (!s) return;
    streams.delete(id);
    try { s.close(); } catch (err) {
      logger.warn('mcp-modern: closing a listen stream past its cap failed; it is dropped from the count regardless', { why, error: String(err) });
    }
    logger.info('mcp-modern: a listen stream past its cap was closed', { why, principal: s.sub });
  }

  const oldestFirst = (ids: string[]) => ids.sort((a, b) => (streams.get(a)?.seq ?? 0) - (streams.get(b)?.seq ?? 0));

  /** Record a new stream, then close the oldest streams that the new one puts past a cap. */
  function open(id: string, sub: string, owner: string | undefined, close: () => void, caps: ListenStreamCaps): void {
    const ownerKey = owner || sub;
    streams.set(id, { sub, owner: ownerKey, seq: ++seq, close });
    const others = (match: (s: OpenStream) => boolean) =>
      oldestFirst([...streams].filter(([key, s]) => key !== id && match(s)).map(([key]) => key));

    if (caps.perPrincipal > 0) {
      const mine = others(s => s.sub === sub);
      for (const old of mine.slice(0, Math.max(0, mine.length + 1 - caps.perPrincipal))) closeOne(old, 'per principal');
    }
    if (caps.perOwner > 0) {
      const ours = others(s => s.owner === ownerKey);
      for (const old of ours.slice(0, Math.max(0, ours.length + 1 - caps.perOwner))) closeOne(old, 'per owner');
    }
    while (caps.total > 0 && streams.size > caps.total) {
      const byOwner = new Map<string, string[]>();
      for (const [key, s] of streams) {
        if (key === id) continue;
        const list = byOwner.get(s.owner);
        if (list) list.push(key); else byOwner.set(s.owner, [key]);
      }
      if (byOwner.size === 0) break;
      const most = Math.max(...[...byOwner.values()].map(l => l.length));
      const candidates = [...byOwner.values()].filter(l => l.length === most).flat();
      closeOne(oldestFirst(candidates)[0], 'node');
    }
  }

  /** Forget a stream that ended, whoever ended it. */
  function forget(id: string): void {
    streams.delete(id);
  }

  return { open, forget, count: () => streams.size };
}
