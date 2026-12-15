/**
 * @file src/utils/origin-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which values an `allowed_origins` list takes: null (inherit the node's default) or an
 *   array of http(s) URLs and '*'. The account's own list (PUT /v1/ghii/cors) and a memory record's
 *   list (PUT /v1/memory/:key/cors) ask the same rule; it was written out in both (coherence R9).
 * @structure originListRefusal(value)
 * @usage
 *   const refusal = originListRefusal(req.body?.allowed_origins);
 *   if (refusal) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', refusal)); return; }
 * @version-history
 *   2026-12-15 — Initial: moved from routes/ghii/profile.ts and routes/memory/key.ts, unchanged (coherence R9).
 */

/** The sentence a 400 INVALID_INPUT carries for a list this rule refuses, or null when it is taken. */
export function originListRefusal(allowedOrigins: unknown): string | null {
  // null = inherit from node default, array = explicit origins
  if (allowedOrigins !== null && !Array.isArray(allowedOrigins)) {
    return 'allowed_origins must be an array of origin URLs or null to inherit';
  }
  if (Array.isArray(allowedOrigins)) {
    for (const origin of allowedOrigins) {
      if (typeof origin !== 'string' || (origin !== '*' && !/^https?:\/\//.test(origin))) {
        return `Invalid origin: ${origin}. Must be an http(s) URL or '*'`;
      }
    }
  }
  return null;
}
