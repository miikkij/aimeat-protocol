/**
 * @file src/mcp/listen-credential-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An open MCP notification stream asks again, on the shared timer, whether the token it
 *   was opened with still holds, and ends when it does not. Both eras hold such a stream: the 2026-07-28
 *   `subscriptions/listen` stream (mcp/modern-endpoint.ts) and the 2025-era session's GET stream
 *   (mcp/legacy-sessions.ts). The question is streamCredentialEnd (auth/stream-credential.ts), the one
 *   the live event stream asks (routes/sse.ts), asked every 30 s through watchSocketCredential
 *   (auth/socket-credential-watch.ts): a revoked token (signed out, its session ended, its grant ended,
 *   its agent or account gone) ends the stream with `event: revoked`, one past its expiry with
 *   `event: expired`, and the client opens a new one with a token that holds.
 *
 *   Moved unchanged out of mcp/modern-endpoint.ts so the 2025 GET stream asks the same question; it
 *   asked nothing after it opened, and went on hearing the agent's resource and tool-list changes for up
 *   to the idle sweep's hour after its session was ended (security review portion 21, coherence C1).
 * @structure watchListenCredential(storage, nodeId, token, verified, res, end) → stop()
 * @usage
 *   const stopWatch = watchListenCredential(storage, config.nodeId, token, verified, res, end);
 *   res.on('close', stopWatch);
 * @version-history
 *   v1.0.0 — 2026-12-16 — Moved from mcp/modern-endpoint.ts (F-8f9b67d260), unchanged, for the 2025 GET
 *     stream too (coherence C1).
 */
import type { Response } from 'express';
import type { Storage } from '../storage/interface.js';
import type { VerifiedToken } from '../auth/jwt.js';
import { watchSocketCredential } from '../auth/socket-credential-watch.js';
import { streamCredentialEnd, type StreamCredentialEnd } from '../auth/stream-credential.js';

/**
 * Ask the stream's token again on the shared timer, and end the stream when the token is revoked
 * or past its own expiry: an `event: revoked` or `event: expired` frame, as the live event stream ends
 * (auth/stream-credential.ts streamCredentialEnd), and then the end of the response. The SDK writes
 * each frame whole, so the frame lands between two of its frames. Answers the stop of the watch.
 */
export function watchListenCredential(
    storage: Storage, nodeId: string, token: string, verified: VerifiedToken, res: Response, end: () => void,
): () => void {
    let why: StreamCredentialEnd | null = null;
    return watchSocketCredential({
        token, verified, nodeId,
        revoked: async (t, v) => (why = await streamCredentialEnd(storage, { token: t, verified: v })) !== null,
        onEnded: () => {
            if (!res.writableEnded && why) res.write(`event: ${why}\ndata: {}\n\n`);
            end();
        },
    });
}
