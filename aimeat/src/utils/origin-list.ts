/**
 * @file src/utils/origin-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which values an `allowed_origins` list takes: null (inherit the node's default) or an
 *   array of http(s) URLs and '*'. The account's own list (PUT /v1/ghii/cors), an agent's list
 *   (PUT /v1/agents/:name/cors), a memory record's list (PUT /v1/memory/cors/:key) and the operator's
 *   writes (services/node-admin/cors-overview.ts) ask the same rule.
 *
 *   A list is stored outside the memory quota and read when a request with an Origin is answered, so it
 *   has a largest number of entries and a largest entry. A list stored before the limits stays in use,
 *   and its owner may send it again as it is or shorter.
 * @structure ORIGINS_MAX · ORIGIN_MAX_LENGTH · originShapeRefusal(value) · originLimitRefusal(value, stored) ·
 *   originListRefusal(value, stored)
 * @usage
 *   const refusal = originListRefusal(req.body?.allowed_origins, record.allowedOrigins);
 *   if (refusal) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', refusal)); return; }
 * @version-history
 *   2026-12-26 — A list has at most 300 origins of 300 characters, and the agent's list and the operator's
 *     writes ask this rule in place of a copy of it (security review portion 76).
 *   2026-12-15 — Initial: moved from routes/ghii/profile.ts and routes/memory/key.ts, unchanged (coherence R9).
 */

/** The most origins one list holds. */
export const ORIGINS_MAX = 300;
/** The longest one origin may be, in characters. */
export const ORIGIN_MAX_LENGTH = 300;

/** Why the value is no list of origins at all, or null. */
export function originShapeRefusal(allowedOrigins: unknown): string | null {
  // null = inherit from node default, array = explicit origins
  if (allowedOrigins !== null && !Array.isArray(allowedOrigins)) {
    return 'allowed_origins must be an array of origin URLs or null to inherit';
  }
  for (const origin of allowedOrigins ?? []) {
    if (typeof origin !== 'string' || (origin !== '*' && !/^https?:\/\//.test(origin))) {
      return `Invalid origin: ${String(origin).slice(0, ORIGIN_MAX_LENGTH)}. Must be an http(s) URL or '*'`;
    }
  }
  return null;
}

/** Why a list of the right shape is too large, or null. What `stored` already holds is not refused. */
export function originLimitRefusal(origins: readonly string[] | null, stored?: readonly string[] | null): string | null {
  if (!origins) return null;
  if (origins.length > Math.max(ORIGINS_MAX, stored?.length ?? 0)) {
    return `allowed_origins has at most ${ORIGINS_MAX} origins, and this list has ${origins.length}. Leave out the ones that no page uses.`;
  }
  const long = origins.find((o) => o.length > ORIGIN_MAX_LENGTH && !stored?.includes(o));
  return long === undefined ? null
    : `An origin has at most ${ORIGIN_MAX_LENGTH} characters, and one here has ${long.length}. Send only the scheme, the host and the port, for example https://app.example.com.`;
}

/** The sentence a 400 INVALID_INPUT carries for a list this rule refuses, or null when it is taken. */
export function originListRefusal(allowedOrigins: unknown, stored?: readonly string[] | null): string | null {
  return originShapeRefusal(allowedOrigins) ?? originLimitRefusal(allowedOrigins as string[] | null, stored);
}
