/**
 * @file src/services/account/deactivated.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is an account deactivated? Asked by what others do with the account and by the credentials
 *   that carry no session. The account's own background work asks ./paused.ts, which answers for a
 *   read-only account too.
 *
 *   WHY. Deactivation (POST /v1/admin/owners/:name/disable, SCIM active:false) ends every credential
 *   in the request (services/owner/lifecycle.ts), and the per-request check is reached only from a
 *   token. Background work carries no token, so until 2026-10-25 a deactivated account's schedules,
 *   event-triggered workflows and cron extension actions went on acting in its name (secaudit2026oct22,
 *   owner-deactivation:background-work-keeps-acting; developer decision 2026-10-25).
 *
 *   An identity that names no local account (a system job, a federated visitor, an identity of
 *   another node) is never deactivated here, and the answer is null.
 *   Since 2026-11-08 the credentials that carry no session ask it: a receiver key (services/receivers/verify.ts), an outside party's key or
 *   token (services/parties/verify.ts), an app party's sign-in (services/app-parties/service.ts), and
 *   the agent webhook dispatcher (services/webhook-dispatcher.ts). Each refuses or skips while the flag
 *   is set and works again on reactivation, because nothing is deleted.
 *   Since 2026-11-08 (round 15) also the two sales to a buyer with no account here: the foreign A2A
 *   quote and payment (services/a2a/offering.ts priceForForeignCaller) and the outside party's data
 *   package purchase (services/exchange/party-buy.ts buyable). Neither charges while the flag is set.
 *   Since 2026-12-22 also a call by contract that would take new money for the closed seller
 *   (services/metered/access.ts). What the buyer has paid for already runs to its end, unless the operator
 *   stopped the account's contracts too (./contracts-stopped.ts).
 * @structure deactivatedSince(storage, identity)
 * @usage const since = await deactivatedSince(storage, ownerGhii); if (since) { ...refuse... }
 * @version-history
 *   v2.0.0 -- 2026-12-27 -- deactivatedAccountSkip and deactivatedAccountOf moved to ./paused.ts, which also
 *     answers for a read-only account (consumer accounts phase 7).
 *   2026-12-27 -- The description names the one-shot schedule (security review portion U8). No code change here.
 *   v1.1.1 -- 2026-11-08 -- Two more callers named in the description: the foreign A2A sale and the outside
 *     party's purchase (secaudit2026nov08b round 15). No code change here.
 *   v1.1.0 -- 2026-11-08 -- deactivatedAccountOf(): the same read as facts, for the AI job runner
 *     (secaudit2026nov08 round 14, reclaimJobs:restarts-deactivated-account-job); deactivatedSince for
 *     the credentials without a session (secaudit2026nov08 round 14). Both read the owner once, through
 *     deactivatedSince.
 *   v1.0.1 -- 2026-10-27 -- Two more callers: a workflow run in flight and the goal sweep (secaudit2026oct26).
 *   v1.0.0 -- 2026-10-25 -- Initial (secaudit2026oct22, owner-deactivation:background-work-keeps-acting).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';

/**
 * The day (YYYY-MM-DD) the local account `identity` acts for was deactivated, or null when it is
 * active, unknown, or not a local account. `identity` is a GHII, a GAII, a GEAI or a bare account name.
 */
export async function deactivatedSince(storage: Pick<Storage, 'getOwner'>, identity: string | null | undefined): Promise<string | null> {
  const name = identity ? localAccountOf(identity) : null;
  if (!name) return null;
  const owner = await storage.getOwner(name);
  return owner?.disabledAt ? owner.disabledAt.slice(0, 10) : null;
}
