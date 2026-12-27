/**
 * @file src/auth/signed-request.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two questions a key-signed request has to answer beyond "is the signature
 *   valid": is it RECENT, and has it been used before.
 *
 *   WHY IT EXISTS. A signature over `gaii + nodeId + timestamp` proves the holder of the private
 *   key produced it. It does not prove they produced it just now, and it does not stop anyone else
 *   from sending the same bytes again. `GET /v1/mcp/authorize` took that signature in a QUERY
 *   STRING, verified it, and minted an authorization code — with no comparison of the timestamp to
 *   now and nothing spending it. A query string lands in the node's access log, every proxy in
 *   front of it, the browser's history and the Referer header of whatever the redirect reaches, so
 *   the credential-minting request was, in effect, published and reusable forever. Found by the
 *   2026-09-06 review as item 2.3.
 *
 *   The comparable door (`routes/auth.ts`) had the freshness half written out inline, twice, and
 *   the same five-minute number appears at a third. One number with one meaning lives here now.
 *
 *   FRESHNESS AND SPEND ARE DIFFERENT GUARANTEES and both are needed. Freshness bounds how long a
 *   captured signature is worth anything; the spend makes it worth nothing after its first use. A
 *   window alone still leaves five minutes of replay from a log tail, which is plenty.
 * @structure
 *   - SIGNATURE_WINDOW_MS — how far from now a signed timestamp may sit, in either direction
 *   - signatureTimestampFresh(timestamp) — the freshness half
 *   - spendSignature(signature) — the single-use half; true the first time, false ever after
 *   - signatureSpendKey(signature) — the bytes a signature is spent under, for every spender of one
 * @usage
 *   if (!signatureTimestampFresh(timestamp)) return refuse('Timestamp too old or too far in the future');
 *   if (!await spendSignature(signature)) return refuse('That signature has already been used');
 * @version-history
 *   2026-12-25 — signatureSpendKey is exported: a return proof is spent under the same key
 *     (services/sign-in/device-return-proof.ts; security review portion 53, F-cd67065d6a).
 *   v1.3.0 — 2026-12-14 — A spent signature is remembered for two windows from its first use, so a
 *     signature whose timestamp was ahead of the node's clock cannot be used again while it is fresh.
 *   v1.2.0 — 2026-11-08 — spendSignature spends the decoded signature bytes, not the text, so a second
 *     base64 spelling of a spent signature is refused (secaudit2026nov08 round 14).
 *   v1.1.0 — 2026-11-04 — spendSignature spends in the node's storage, so a signature spent on one
 *     process is refused on another; resetSpentSignatures is removed, nothing called it (codebase
 *     analysis 2026-11-03, HA stage 2).
 *   v1.0.0 — 2026-09-06 — Written for review item 2.3: a replayable signature in a GET query string.
 */
import { createHash } from 'node:crypto';
import { spendOnce } from '../services/ephemeral-claims.js';

/**
 * How far from now a signed timestamp may sit, in either direction.
 *
 * Both directions on purpose: a clock ahead of ours is as much a sign of a manufactured timestamp
 * as one behind, and accepting the future would let a signature be minted today for use next week.
 */
export const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

/** Is a signed ISO timestamp close enough to now to have been produced for this request? */
export function signatureTimestampFresh(timestamp: string, windowMs = SIGNATURE_WINDOW_MS): boolean {
    const ts = new Date(timestamp).getTime();
    if (Number.isNaN(ts)) return false;
    return Math.abs(Date.now() - ts) <= windowMs;
}

/**
 * Claim a signature. True the first time it is seen, false every time after, on every process of the
 * node: the spend is a row in the node's storage (services/ephemeral-claims.ts, kind 'signature'), as
 * the OAuth authorization codes beside it are. Until 2026-11-04 both were Maps in one process, and
 * this comment said they were one decision; they moved together.
 *
 * A spend has to outlive the last moment the signature's timestamp is still fresh. The freshness check
 * takes a timestamp up to one window AHEAD of now, which stays fresh until one window after itself, so
 * that moment is at most two windows after the first use. A spend kept one window from the first use
 * ended while such a timestamp was still fresh, and the same signature was taken a second time.
 */
export function spendSignature(signature: string, windowMs = SIGNATURE_WINDOW_MS): Promise<boolean> {
    const now = Date.now();
    return spendOnce('signature', signatureSpendKey(signature), now + 2 * windowMs, now);
}

/**
 * The value a signature is spent under: a SHA-256 of the bytes keypair.verify() decodes, not the text.
 * One signature has several base64 spellings (padding, the URL alphabet, spare bits, whitespace), and
 * a spend keyed on the text let the same signature through once per spelling. The federation guard
 * (services/signed-node-request.ts signedMessageOnce) keys on the bytes in the same way.
 */
export function signatureSpendKey(signature: string): string {
    return createHash('sha256').update(Buffer.from(String(signature), 'base64')).digest('hex');
}
