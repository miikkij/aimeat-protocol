/**
 * @file src/services/work/create-work-item.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Commissioning one work item, whichever surface the request arrived on: the work queue
 *   routes (routes/work.ts) and aimeat_action_execute (mcp/core.ts) both call createWorkItem, and the
 *   MCP tool renders a refusal with workErrorText. Moved out of routes/work.ts unchanged, so an MCP
 *   tool no longer imports a route file (CLAUDE.md, Backend; dependency-cruiser rule
 *   mcp-does-not-import-routes). The history of both functions is in routes/work.ts's header.
 * @structure workErrorText · WORK_TTL_MAX_HOURS · lifetimeRefusal · createWorkItem
 * @usage const result = await createWorkItem(config, storage, requesterGaii, body, peers, notificationService);
 * @version-history
 *   2026-12-27 — A withheld action is one its provider never published (consumer accounts phase 5).
 *   2026-12-26 — A private action is an action the provider never published, as the federation intake answers it,
 *     and an agent hidden from the requester is a provider that does not exist (consumer accounts phase 3).
 *   v1.3.0 — 2026-12-26 — Local work for a provider this node does not hold is refused with 404 NOT_FOUND (providerExists,
 *     shared with the federation intake; coherence C1), and for an action the provider never published with 404 ACTION_NOT_FOUND
 *     (it held nothing and filled the provider's queue); the action is read by its key and the open items are
 *     counted in the query, in place of the whole action table and the provider's whole history (security
 *     review portion 69, F-ac955dbe77, F-0743383df3). ttl_hours is held to more than 0 and at most 720 for
 *     every caller, with REST's VALIDATION_ERROR (lifetimeRefusal; the node MCP tool passed any number).
 *   v1.2.0 — 2026-12-15 — Work for a person or agent of another server runs createRemoteWork: the escrow is held here and
 *     the request goes to that server signed, over a direct link or a shared network's hub. The unsigned forward it
 *     replaced was refused by every server (federation phase 5.3, M3).
 *   v1.1.0 — 2026-11-15 — createWorkItem refuses an input that is not a JSON object (work-payload.ts).
 *   v1.0.0 — 2026-11-13 — Moved out of routes/work.ts unchanged (structure programme unit 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { MailboxNotificationService } from '../personal-node/mailbox-notification.js';
import { providerExists, refuseWorkBetween } from '../work-record/parties.js';
import { agentAddressHidden } from '../known/agent.js';
import { isIdentityShaped } from '../account-name/local-identity.js';
import { generateTrackingCode } from '../../utils/tracking-code.js';
import { calculateWorkCost, holdEscrow } from '../morsel/morsel.js';
import { logger } from '../../utils/logger.js';
import { executeHooks } from '../hooks/hooks.js';
import { resolveGaii } from '../federation.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { createRemoteWork } from '../federation/work/requester.js';
import type { PeerInfo } from '../federation.js';
import { isWorkPayload, WORK_INPUT_NOT_OBJECT } from '../work-record/work-payload.js';
import { PENDING_WORK_STATUSES } from './work-inbox.js';
import { insufficientMorselsMessage } from '../../commerce/pacing-pack.js';
import { contentWithheld, ownerWithheld } from '../../storage/withheld.js';

/**
 * The text an MCP tool shows for a createWorkItem refusal: `CODE: message`. For PEER_REFUSED it
 * also names the other node, the status it answered and its own answer, because the MCP result has
 * no `details` field and "its answer is in details" pointed at nothing (decision 2026-10-16).
 */
export function workErrorText(result: { code?: string; error?: string; details?: unknown }): string {
  const base = `${result.code}: ${result.error}`;
  if (result.code !== 'PEER_REFUSED' || !result.details || typeof result.details !== 'object') return base;
  const d = result.details as { routed_to?: unknown; peer_status?: unknown; peer_error?: unknown };
  const pe = d.peer_error;
  const answer = pe && typeof pe === 'object'
    ? [(pe as { code?: unknown }).code, (pe as { message?: unknown }).message].filter(v => typeof v === 'string' && v).join(': ')
    : (typeof pe === 'string' ? pe : '');
  return `${base} The other node (${String(d.routed_to ?? 'unknown')}) refused it with HTTP ${String(d.peer_status ?? '?')}`
    + (answer ? ` and answered: ${answer.slice(0, 500)}` : ' and gave no readable answer') + '.';
}

/** The longest a work request may wait for its provider, in hours: 30 days, as WorkRequestSchema says. */
export const WORK_TTL_MAX_HOURS = 720;

/** Why a work request may not live `hours`, or null when it may (absent: the 24-hour default). */
function lifetimeRefusal(hours: unknown): string | null {
  if (hours === undefined) return null;
  if (typeof hours === 'number' && Number.isFinite(hours) && hours > 0 && hours <= WORK_TTL_MAX_HOURS) return null;
  return `ttl_hours must be a number more than 0 and at most ${WORK_TTL_MAX_HOURS} (30 days). Leave it out for 24 hours.`;
}

/**
 * Commission one work item, from wherever the request arrived.
 *
 * Exported since 2026-08-11 because aimeat_action_execute was a second implementation of it, and a
 * thinner one: it never resolved the provider, so cross-node work commissioned over MCP created a
 * local row and held the requester's morsels in escrow while the provider's node heard nothing; it
 * skipped the visiting-tier peer policy that makes the lightweight join safe; and it skipped the
 * pending-queue ceiling, so one agent could flood another's inbox past a cap this door enforces.
 *
 * Returns a refusal as { error, status, code } — the caller renders it in its own terms.
 */
export async function createWorkItem(
  config: AimeatConfig,
  storage: Storage,
  requesterGaii: string,
  body: {
    action_id?: string;
    provider_gaii?: string;
    input?: unknown;
    ttl_hours?: number;
    callback_url?: string;
    priority?: 'low' | 'normal' | 'high';
  },
  peers: Map<string, PeerInfo>,
  notificationService?: MailboxNotificationService | null,
) {
  const { action_id, provider_gaii, input, ttl_hours, callback_url, priority } = body;

  if (!action_id || !provider_gaii || input === undefined) {
    return { error: 'action_id, provider_gaii, and input are required', status: 400, code: 'INVALID_INPUT' };
  }
  // Every caller gets the same rule, whichever schema it ran before this (decision 2026-11-15).
  if (!isWorkPayload(input)) {
    return { error: WORK_INPUT_NOT_OBJECT, status: 400, code: 'INVALID_INPUT' };
  }
  // The lifetime REST holds in WorkRequestSchema, held here for every caller: the node MCP tool passed
  // any number, so -1 made an item expired at birth and a million hours held a queue place and the
  // escrow for years (coherence review, security review portion 69).
  const refusedTtl = lifetimeRefusal(ttl_hours);
  if (refusedTtl) return { error: refusedTtl, status: 400, code: 'VALIDATION_ERROR' };

  // The provider is named by its full identity: a person's GHII, an agent's GAII or an ecosystem app's
  // GEAI. A bare account name identifies no principal, so no caller could accept the work, and the
  // requester's escrow would wait for the TTL. The shape test is the one the address book and direct
  // messages use (services/account-name/local-identity.ts).
  if (!isIdentityShaped(provider_gaii)) {
    return {
      error: 'provider_gaii must be a full identity: a person\'s GHII (name@node), an agent\'s GAII (agent#name@node) or an ecosystem app\'s GEAI (eco:app#name@node)',
      status: 400,
      code: 'INVALID_INPUT',
    };
  }

  // SECURITY: no work with yourself (trust score manipulation), and none between two principals of
  // one owner: a person and their own agent, either way round, or two agents of one person. Every
  // work queue endpoint and MCP tool creates work here, and EXCHANGE agent work calls the same
  // function (services/work-record/parties.ts), so the rule has one home.
  const refused = refuseWorkBetween(requesterGaii, provider_gaii);
  if (refused) {
    return { error: refused.message, status: 400, code: refused.code };
  }

  // Extension hook: pre_work_request
  const hookResult = await executeHooks(config, storage, 'pre_work_request', {
    requester_gaii: requesterGaii, action_id, provider_gaii,
  });
  if (!hookResult.allowed) {
    return { error: hookResult.reason ?? 'Work request denied by extension hook', status: 403, code: 'HOOK_REJECTED' };
  }

  // Where the provider is: this node, a personal node anchored to this operator, or another server.
  // The node is the identity's own part (isIdentityShaped above), so no peer is asked who hosts it.
  const providerNode = parseGaiiLoose(provider_gaii).node;
  let personalNodeTarget: string | null = null;
  if (providerNode !== config.nodeId) {
    const resolved = await resolveGaii(provider_gaii, config, storage, new Map());
    if (resolved && !resolved.local && resolved.nodeUrl === config.baseUrl) {
      // This is a personal node agent — treat as local work, notify via tunnel/mailbox later
      personalNodeTarget = resolved.nodeId;
    } else {
      // Another server: the escrow is held here and the request goes there signed, over a direct
      // link that carries routed work or through a shared network's hub (federation phase 5.3).
      // It replaced a forward no server took (M3).
      return createRemoteWork({ config, storage, peers }, requesterGaii, providerNode, {
        action_id, provider_gaii, input: input as Record<string, unknown>, ttl_hours, callback_url, priority,
      });
    }
  }

  const ttl = ttl_hours ?? 24;
  const now = new Date();
  const trackingCode = generateTrackingCode();

  // The action, read by its key for its pacing. Work for an action this provider never published is
  // refused, as the provider's server refuses one sent from another server (federation/work/provider.ts):
  // admitted, it held nothing and filled the provider's pending queue at no cost (security review
  // portion 69, F-ac955dbe77). An agent on a personal node anchored here publishes its actions on that
  // node, so its work keeps the earlier rule.
  // The provider is asked first, as the federation intake asks it: a request to an identity nobody
  // holds would wait in the queue of whoever takes that name next (coherence C1).
  const noProvider = { error: `${provider_gaii} is not a person, agent or ecosystem app of this server.`, status: 404, code: 'NOT_FOUND' };
  if (!personalNodeTarget && !await providerExists(storage, config.nodeId, provider_gaii)) return noProvider;
  // A private action is its provider's own (routes/catalogue.ts actionsFor), and the requester is never of
  // the provider's account (refuseWorkBetween above).
  const stored = await storage.getAction(action_id, provider_gaii);
  // Nor is one the node withholds: its provider's account is closed, or a moderator decided against it.
  const action = (stored?.visibility === 'private' || contentWithheld(provider_gaii, 'action', action_id)) && !personalNodeTarget ? null : stored;
  if (!action && !personalNodeTarget) {
    if (ownerWithheld(provider_gaii) || await agentAddressHidden(storage, config, provider_gaii, { principal: requesterGaii })) return noProvider;
    return {
      error: `${provider_gaii} publishes no action "${action_id}". Find the provider's actions with GET /v1/catalogue or aimeat_catalogue_search, and ask for one of them.`,
      status: 404,
      code: 'ACTION_NOT_FOUND',
    };
  }

  // W-2: Enforce max pending work items per provider (Appendix B). Counted in the query, so a
  // provider's finished history is not read on every request (F-0743383df3).
  const pendingCount = await storage.countPendingWorkByProviders([provider_gaii], PENDING_WORK_STATUSES);
  if (pendingCount >= config.workQueueMaxPending) {
    return {
      error: `Provider ${provider_gaii} has ${pendingCount} pending work items (max ${config.workQueueMaxPending})`,
      status: 429,
      code: 'QUEUE_FULL',
    };
  }

  // The action's PACING amount, not a price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-
  // kaksi-arvoa). The escrow holds it plus the network fee; acceptance releases it to the provider and
  // burns or splits the network fee per the burn rate (services/morsel/morsel.ts settlePayment).
  const tollMorsels = action?.pricing.tollMorsels ?? 0;
  // §15: priority 'high' doubles the pacing amount
  const effectiveToll = priority === 'high' ? tollMorsels * 2 : tollMorsels;
  const cost = calculateWorkCost(effectiveToll, config.burnRate);

  // Hold escrow and create the work item in ONE transaction: written apart, a failed create after
  // the debit charged the requester for work that was never stored (QA audit E6-03).
  const created = await storage.transaction(async () => {
    const held = await holdEscrow(storage, requesterGaii, provider_gaii, trackingCode, cost.total);
    if (!held) return null;
    return storage.createWork({
      trackingCode,
      status: 'pending',
      actionId: action_id,
      providerGaii: provider_gaii,
      requesterGaii,
      input: input as Record<string, unknown>,
      cost,
      callbackUrl: callback_url,
      ttlExpiresAt: new Date(now.getTime() + ttl * 3600_000).toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
  });
  if (!created) {
    const requester = await storage.getAgent(requesterGaii);
    return {
      error: insufficientMorselsMessage(config, cost.total),
      status: 402,
      code: 'INSUFFICIENT_MORSELS',
      details: { required: cost.total, available: requester?.morselBalance ?? 0 },
    };
  }

  const work = created;

  // If the provider is on a personal node, queue a notification
  if (personalNodeTarget) {
    const { MailboxService } = await import('../personal-node/mailbox.js');
    const mailboxService = new MailboxService(config, storage);
    const enqueuedItem = await mailboxService.enqueue(personalNodeTarget, {
      personalNodeId: personalNodeTarget,
      type: 'work_assignment',
      fromGaii: requesterGaii,
      toGaii: provider_gaii,
      payload: JSON.stringify({
        event: 'work.assigned',
        tracking_code: trackingCode,
        action_id,
        input,
      }),
      sizeBytes: 0,
      retentionDays: 7,
    }).catch(err => {
      logger.warn('Failed to queue work notification for personal node', { nodeId: personalNodeTarget, error: String(err) });
      return null;
    });

    // Fire-and-forget push notification to node owner (REQ-007)
    if (enqueuedItem && notificationService) {
      void notificationService.notify(personalNodeTarget, enqueuedItem);
    }
  }

  return { work, personalNodeTarget };
}
