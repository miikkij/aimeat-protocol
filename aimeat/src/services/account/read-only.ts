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
 *   (services/usage-watch-record/open-routes.ts), the end of a subscription or of a renewal, because a person
 *   who may not write must still be able to stop paying, and every act that only takes access away
 *   (ENDS_ACCESS): a leaked token or an agent the person does not trust any more still reads the account.
 *
 *   ITS OWN STATE. It does not depend on whether the usage watch is on, and it is no step of the watch: a
 *   program that lifts it never lifts what the watch or the operator limited for another reason. Closing and
 *   opening an account leaves it as it is.
 * @structure ACCOUNT_READ_ONLY · readOnlyRefusal(storage, identity) · openWhenReadOnly(method, path, body) ·
 *   toolOpenWhenReadOnly(tool, input)
 * @usage if (!toolOpenWhenReadOnly(tool)) { const no = await readOnlyRefusal(storage, principal); if (no) … }
 * @version-history
 *   v1.1.0 — 2026-12-29 — Removing a computer stays open: it ends the keys on it (services/agents/remove-computer.ts).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import type { Storage } from '../../storage/interface.js';
import { routePathKey } from '../../middleware/route-path-key.js';
import { localAccountOf } from '../../utils/gaii.js';
import { keptByLimitedAccount, readsOnly, toolOnlyReads } from '../usage-watch-record/open-routes.js';

/** The code of the refusal. */
export const ACCOUNT_READ_ONLY = 'ACCOUNT_READ_ONLY';

const ENDS_SUBSCRIPTION = /^\/v1\/commerce\/subscriptions\/[^/]+\/[^/]+\/cancel$/;
/** Turning a package's renewal off. Turning it on is a purchase, so the body decides. */
const RENEWAL: ReadonlyArray<readonly [method: string, path: string]> = [['PUT', '/v1/package-sales/subscriptions/auto-renew'], ['POST', '/v1/package-catalogue/auto-renew']];
const turnsRenewalOff = (input: unknown): boolean => (input as { auto_renew?: unknown } | null | undefined)?.auto_renew === false;

/** The acts that take access away and give nobody anything. */
const ENDS_ACCESS: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ['DELETE', /^\/v1\/(access\/tokens|agents|app-grants|ecosystem-apps|consent|shares|connections|connections\/agents|agents\/v2\/connectors|receivers)\/[^/]+$/],
  ['DELETE', /^\/v1\/(app-grants\/[^/]+\/read-through|ecosystem-apps\/[^/]+\/capability-approvals)$/],
  ['DELETE', /^\/v1\/mcp-servers\/[^/]+\/(sign-in|grants\/[^/]+)$/],
  ['DELETE', /^\/v1\/secrets\/[^/]+\/approvals$/],
  ['DELETE', /^\/v1\/apps\/[^/]+\/[^/]+\/internet-opening$/],
  ['POST', /^\/v1\/agent-stop$/],
  ['POST', /^\/v1\/agents\/[^/]+\/scope-narrowing$/],
];
/** The same acts as MCP tools. */
const TOOLS_END_ACCESS: ReadonlySet<string> = new Set([
  'aimeat_subscription_cancel', 'aimeat_consent_revoke', 'aimeat_share_revoke', 'aimeat_ecosystem_app_revoke', 'aimeat_agent_delete', 'aimeat_agent_stop',
  'aimeat_connector_remove',
  'aimeat_agent_scope_narrow', 'aimeat_mcp_grant_revoke', 'aimeat_mcp_sign_out', 'aimeat_secret_approval_withdraw', 'aimeat_app_internet_close',
]);

/** Whether a request is open to a read-only account. */
export function openWhenReadOnly(method: string, path: string, body?: unknown): boolean {
  const m = method.toUpperCase();
  const p = routePathKey(path);
  return readsOnly(method, path, body) || keptByLimitedAccount(method, path)
    || (m === 'POST' && ENDS_SUBSCRIPTION.test(p))
    || ENDS_ACCESS.some(([verb, at]) => verb === m && at.test(p))
    || (turnsRenewalOff(body) && RENEWAL.some(([verb, at]) => verb === m && at === p));
}

/** The same answer for an MCP tool. */
export function toolOpenWhenReadOnly(tool: string, input?: unknown): boolean {
  if (tool === 'aimeat_package_buy') {
    // One tool reads what the person holds, ends a renewal and buys.
    const action = String((input as { action?: unknown } | null | undefined)?.action);
    return /^(offer|subscriptions|purchases)$/.test(action) || (turnsRenewalOff(input) && /^(catalogue_)?auto_renew$/.test(action));
  }
  return toolOnlyReads(tool) || TOOLS_END_ACCESS.has(tool);
}

/**
 * Why a write in the name of `identity` is refused, or null when its account writes. An identity of another node
 * has no account here. The operator's reason can say that a bill is unpaid, so it is told to the person and their
 * own agents (`tellWhy`), and not to an app's maker or another server.
 */
export async function readOnlyRefusal(
  storage: Pick<Storage, 'getOwner'>, identity: string | null | undefined, tellWhy = false,
): Promise<{ code: typeof ACCOUNT_READ_ONLY; message: string; details?: { operator_reason: string } } | null> {
  const name = identity ? localAccountOf(identity) : null;
  const owner = name ? await storage.getOwner(name) : null;
  if (!owner?.readOnlyAt) return null;
  const reason = tellWhy ? owner.readOnlyReason : null;
  const why = reason ? ` The operator's reason: ${reason}` : '';
  return {
    code: ACCOUNT_READ_ONLY,
    message: `This account has been read only since ${owner.readOnlyAt.slice(0, 10)}, so nothing was changed.${why}`
      + ' You can sign in, read and export everything in the account, end a subscription, take away an access you gave and delete the account. The operator of this server lets the account write again.',
    // A page says the refusal in the reader's language, with this reason (public/js/refusal-words.js).
    ...(reason ? { details: { operator_reason: reason } } : {}),
  };
}
