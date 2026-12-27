/**
 * @file src/services/account/read-only.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account the operator keeps READ ONLY (Owner.readOnlyAt): the state between open and
 *   closed, for a program that sells accounts and has one whose bill is not paid. The person signs in,
 *   reads, exports, deletes the account and ends a subscription; nothing that acts in the account's name
 *   writes, over REST (middleware/account-read-only-guard.ts) or over MCP (mcp/tool-usage-wrap.ts), and its
 *   background work waits (./paused.ts). Nothing is deleted.
 *
 *   WHAT STAYS OPEN is what the usage watch leaves to a limited account
 *   (services/usage-watch-record/open-routes.ts) and the end of a subscription, because a person who may not
 *   write must still be able to stop paying.
 *
 *   ITS OWN STATE. It does not depend on whether the usage watch is on, and it is no step of the watch: a
 *   program that lifts it never lifts what the watch or the operator limited for another reason. Closing and
 *   opening an account leaves it as it is.
 * @structure ACCOUNT_READ_ONLY · readOnlyRefusal(storage, identity) · openWhenReadOnly(method, path, body) ·
 *   toolOpenWhenReadOnly(tool)
 * @usage if (!toolOpenWhenReadOnly(tool)) { const no = await readOnlyRefusal(storage, principal); if (no) … }
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import type { Storage } from '../../storage/interface.js';
import { routePathKey } from '../../middleware/route-path-key.js';
import { localAccountOf } from '../../utils/gaii.js';
import { keptByLimitedAccount, readsOnly, toolOnlyReads } from '../usage-watch-record/open-routes.js';

/** The code of the refusal. */
export const ACCOUNT_READ_ONLY = 'ACCOUNT_READ_ONLY';

const ENDS_SUBSCRIPTION = /^\/v1\/commerce\/subscriptions\/[^/]+\/[^/]+\/cancel$/;

/** Whether a request is open to a read-only account. */
export function openWhenReadOnly(method: string, path: string, body?: unknown): boolean {
  return readsOnly(method, path, body) || keptByLimitedAccount(method, path)
    || (method.toUpperCase() === 'POST' && ENDS_SUBSCRIPTION.test(routePathKey(path)));
}

/** The same answer for an MCP tool. */
export function toolOpenWhenReadOnly(tool: string): boolean {
  return toolOnlyReads(tool) || tool === 'aimeat_subscription_cancel';
}

/** Why a write in the name of `identity` is refused, or null when its account writes. An identity of another node has no account here. */
export async function readOnlyRefusal(
  storage: Pick<Storage, 'getOwner'>, identity: string | null | undefined,
): Promise<{ code: typeof ACCOUNT_READ_ONLY; message: string; details?: { operator_reason: string } } | null> {
  const name = identity ? localAccountOf(identity) : null;
  const owner = name ? await storage.getOwner(name) : null;
  if (!owner?.readOnlyAt) return null;
  const why = owner.readOnlyReason ? ` The operator's reason: ${owner.readOnlyReason}` : '';
  return {
    code: ACCOUNT_READ_ONLY,
    message: `This account has been read only since ${owner.readOnlyAt.slice(0, 10)}, so nothing was changed.${why}`
      + ' You can sign in, read and export everything in the account, end a subscription and delete the account. The operator of this server lets the account write again.',
    // A page says the refusal in the reader's language, with this reason (public/js/refusal-words.js).
    ...(owner.readOnlyReason ? { details: { operator_reason: owner.readOnlyReason } } : {}),
  };
}
