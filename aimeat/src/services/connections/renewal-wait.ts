/**
 * @file src/services/connections/renewal-wait.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a caller waits for a token renewal that another caller has claimed. An outside
 *   connection (./refresh.ts) and an attached MCP server (mcp-client/oauth.ts) renew under a
 *   claim in the storage, because a provider can end the old refresh token as it issues the new one. The
 *   caller without the claim reads the stored row until the renewal has ended. Each of the two had its own
 *   wait, and the MCP one ended after 2 seconds, so a slower renewal sent the call on with the old token.
 * @structure RENEWAL_WAIT_MS · renewedElsewhere(look)
 * @usage
 *   const row = await renewedElsewhere(async () => { const now = await read(); return stillOld(now) ? undefined : now; });
 *   if (row === undefined) …   // the other renewal has not ended in this time
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: the wait of connections/refresh.ts, used by both (security review portion 58).
 */

/** The longest wait for another caller's renewal. */
export const RENEWAL_WAIT_MS = 15 * 1000;
const STEP_MS = 250;

/** Ask `look` until it answers something other than undefined. Undefined when the time is over. */
export async function renewedElsewhere<T>(look: () => Promise<T | undefined>): Promise<T | undefined> {
  for (let waited = 0; waited < RENEWAL_WAIT_MS; waited += STEP_MS) {
    await new Promise<void>(r => { setTimeout(r, STEP_MS); });
    const seen = await look();
    if (seen !== undefined) return seen;
  }
  return undefined;
}
