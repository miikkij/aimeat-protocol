/**
 * @file src/services/db/work-tab-db-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Purpose-built Application DB Service for the profile **Work** tab — the ONE call behind
 *   GET /v1/work/overview. The tab mounted two sequential requests (GET /v1/work/inbox + GET /v1/work/sent),
 *   each of which, for an owner session, resolved the owner's agents (getAgentsByOwner) and ran a batched
 *   provider/requester IN-query. This composes both in one read scope, resolving the owner's agents ONCE
 *   and running the provider + requester reads together. Single-master: the Work tab mount only. The
 *   individual endpoints stay for interactive re-fetch (accept/reject/deliver/rate).
 *
 * @structure WorkTabService.overview(isOwnerSession, ownerName, caller) → { inbox, sent, delivered }
 * @usage const ov = await createWorkTabService(storage).overview(isOwner, ownerName, resolveIdentity(req.auth, nodeId));
 * @version-history
 *   v1.5.0 — 2026-12-15 — Every list names the other server of work between two servers (workServerFields; federation phase 5.3).
 *   v1.4.0 — 2026-11-15 — `delivered`: the work the caller delivered as a provider (delivered, rated,
 *     disputed or settled), with its output and rating, so a delivered item no longer leaves the provider's view without a record. Read from the
 *     provider rows the inbox already reads; no new query.
 *   v1.3.0 — 2026-11-15 — A sent item carries the delivered `output`, as GET /v1/work/sent does, so the
 *     Work tab shows what was delivered.
 *   v1.2.0 — 2026-09-26 — An owner session's tab reads the person's ecosystem apps' identities beside
 *     their agents' (owner-identity.ts identitiesActingFor), as the inbox and the sent list do.
 *   v1.1.0 — 2026-09-26 — The caller is the resolved identity, and an owner session's tab reads the
 *     person's own GHII beside their agents', where the work on an action they published is.
 *   v1.0.0 — 2026-07-16 — Phase 4: fold the Work tab's inbox + sent reads into one composite.
 */
import type { Storage } from '../../storage/interface.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import { workServerFields } from '../work/work-server.js';
import { identitiesActingFor } from '../owner-scope/owner-identity.js';

const OPEN_INBOX_STATUSES = ['pending', 'accepted', 'in_progress'];
/**
 * The statuses of work that was delivered: delivered, then rated by the requester (routes/work.ts
 * rate), or disputed and settled by a ruling (services/disputes-record/audit.ts DISPUTED_WORK, settled).
 */
const DELIVERED_STATUSES = ['delivered', 'rated', 'disputed', 'contested', 'escalated', 'settled'];

export interface WorkOverview {
  inbox: Array<Record<string, unknown>>;
  sent: Array<Record<string, unknown>>;
  /** The work the caller delivered as a provider: it left the inbox, and this is its record. */
  delivered: Array<Record<string, unknown>>;
}

export class WorkTabService {
  constructor(private readonly storage: Storage) {}

  /**
   * The Work tab mount for one caller in a single read scope. `caller` is the resolved identity
   * (resolveIdentity): a person's GHII, an agent's GAII. Owner sessions see their own work and the
   * work of all their agents and ecosystem apps (one provider IN-query + one requester IN-query, the
   * identities resolved once);
   * an agent session sees only its own. Sub-object shapes mirror GET /v1/work/inbox and
   * /v1/work/sent exactly.
   */
  overview(isOwnerSession: boolean, ownerName: string, caller: string): Promise<WorkOverview> {
    return runInReadScope(async () => {
      let providerItems: Awaited<ReturnType<typeof this.storage.listWorkByProvider>>;
      let requesterItems: Awaited<ReturnType<typeof this.storage.listWorkByRequester>>;

      if (isOwnerSession) {
        const identities = await identitiesActingFor(this.storage, ownerName, caller);
        [providerItems, requesterItems] = await Promise.all([
          this.storage.listWorkByProviders(identities),
          this.storage.listWorkByRequesters(identities),
        ]);
      } else {
        [providerItems, requesterItems] = await Promise.all([
          this.storage.listWorkByProvider(caller),
          this.storage.listWorkByRequester(caller),
        ]);
      }

      const pending = providerItems.filter(w => OPEN_INBOX_STATUSES.includes(w.status));
      return {
        inbox: pending.map(w => ({
          tracking_code: w.trackingCode, status: w.status, action_id: w.actionId,
          requester_gaii: w.requesterGaii, cost: w.cost, ttl_expires_at: w.ttlExpiresAt, created_at: w.createdAt,
          ...workServerFields(w),
        })),
        sent: requesterItems.map(w => ({
          tracking_code: w.trackingCode, status: w.status, action_id: w.actionId,
          provider_gaii: w.providerGaii, cost: w.cost, rating: w.rating, output: w.output, ttl_expires_at: w.ttlExpiresAt, created_at: w.createdAt,
          ...workServerFields(w),
        })),
        delivered: providerItems.filter(w => DELIVERED_STATUSES.includes(w.status)).map(w => ({
          tracking_code: w.trackingCode, status: w.status, action_id: w.actionId,
          requester_gaii: w.requesterGaii, cost: w.cost, rating: w.rating, output: w.output, created_at: w.createdAt, updated_at: w.updatedAt,
          ...workServerFields(w),
        })),
      };
    });
  }
}

/** Assemble the Work tab composite over the given storage. */
export function createWorkTabService(storage: Storage): WorkTabService {
  return new WorkTabService(storage);
}
