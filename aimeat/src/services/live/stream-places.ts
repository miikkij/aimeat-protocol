/**
 * @file src/services/live/stream-places.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The places of the open event streams: how many are open together, and how many one
 *   holder has. The event stream (routes/sse.ts) and the public activity stream
 *   (routes/public-events.ts) count here, so a place is taken and given back in one way.
 *
 *   WHO IS A HOLDER. The caller names it: an account, or a network address through ipRateKey
 *   (middleware/rate-limit.ts), which takes an IPv6 /64 as one address, as the HTTP limits do.
 *
 *   A CLIENT THAT LEFT. A response says 'close' once. A client that leaves while the request is still
 *   being read has said it before the stream registers its cleanup, and the place, the timer and the
 *   listener of such a stream would stay until a restart. streamClientLeft is asked right before the
 *   place is taken, with nothing awaited between it and the cleanup's registration (security review
 *   portion 32, F-fb8b2f78f7, F-b96fa86125).
 * @structure streamPlaces({ total, perHolder }) → { take(holder) } · streamClientLeft(res)
 * @usage
 *   if (streamClientLeft(res)) return;
 *   const release = places.take(ipRateKey(req.ip));
 *   if (!release) { res.status(503)…; return; }
 *   res.on('close', release);
 * @version-history
 *   2026-12-22 — Initial (security review portion 32, F-62dce4d9f0, F-f10c5f5ebc, F-8ffba4c4e7).
 */
import type { ServerResponse } from 'node:http';

export interface StreamPlaces {
  /** Take one place. Null when the holder, or everybody together, has all of theirs; else the way to give it back, once. */
  take(holder: string): (() => void) | null;
}

export function streamPlaces(limits: { total?: number; perHolder: number }): StreamPlaces {
  const held = new Map<string, number>();
  let open = 0;
  return {
    take(holder) {
      const mine = held.get(holder) ?? 0;
      if (mine >= limits.perHolder || (limits.total !== undefined && open >= limits.total)) return null;
      held.set(holder, mine + 1);
      open++;
      let given = false;
      return () => {
        if (given) return;
        given = true;
        open--;
        const left = (held.get(holder) ?? 1) - 1;
        if (left > 0) held.set(holder, left); else held.delete(holder);
      };
    },
  };
}

/** Whether the client of this response is gone already, so its 'close' will not be heard again. */
export function streamClientLeft(res: Pick<ServerResponse, 'destroyed' | 'closed' | 'socket'>): boolean {
  return res.destroyed || res.closed || res.socket?.destroyed === true;
}
