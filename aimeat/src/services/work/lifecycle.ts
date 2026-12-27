/**
 * @file src/services/work/lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Accepting and delivering one work item, once, for every surface that can do it.
 *
 *   WHY THIS FILE EXISTS. `POST /v1/work/:tc/accept` and `POST /v1/work/:tc/deliver` were one
 *   implementation, and `aimeat_work_accept` / `aimeat_work_deliver` were a second, thinner one. The
 *   two agreed on the status write and on nothing else around it:
 *
 *     - THE WORK-TO-TASK BRIDGE. Accepting over HTTP calls createTaskFromWork(), which gives an agent
 *       running the task system a queued task with the two todos it drives the job from. The tool
 *       skipped it, so an agent that accepted its work over MCP, which is the door an agent actually
 *       uses, had nothing in its task list to work off.
 *     - THE CALLBACK WEBHOOK. A requester who passes `callback_url` is told when the delivery lands.
 *       The tool never fired it, so the same delivery notified the requester over HTTP and left them
 *       waiting over MCP. The callback is the whole async channel for a requester that is not
 *       sitting on the node.
 *     - THE EXTENSION HOOKS. `post_settlement` and `post_work_delivery` let an installed extension
 *       act on a completed job (accounting, reputation, a downstream trigger). Neither ran on the MCP
 *       path, so an extension was live on one door and blind on the other.
 *
 *   The refusals were a second disagreement: "Work not found" / "Not your work item" / "Cannot
 *   accept: status is X" against the HTTP door's NOT_FOUND / ACCESS_DENIED / CONFLICT with the codes
 *   a caller can branch on. The HTTP wording is the one with tests and users, so it is what both
 *   doors now say.
 *
 *   fireWebhook() lives here rather than in the route because delivery fires it and delivery is
 *   shared; routes/work.ts imports it back for the in_progress notification.
 *
 *   One capability, one implementation, whatever the interface — CLAUDE.md, Backend.
 * @structure
 *   - fireWebhook() / getWebhookLog() — webhook POST with exponential backoff, plus its recent log
 *   - acceptWork() — provider + status check, the accepted write, the task bridge
 *   - deliverWork() — provider + status check, settlement, the delivered write, callback, hooks
 * @usage
 *   const out = await acceptWork({ storage, config }, providerGaii, trackingCode);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2026-12-26 — Accepting or delivering somebody else's work answers as for a code that names nothing (known-to.ts).
 *   2026-12-24 — An accept beside the erasure of the requester leaves no name in the task it makes (keepTaskWithItsWork; Jouni, 2026-12-24).
 *   2026-12-24 — A delivery writes its own time (WorkRecord.deliveredAt); the days in which it can be disputed count from it.
 *   2026-12-23 — The requester's home is asked outside the one-at-a-time section of the ceiling, with the room kept
 *     (settlement-ceiling.ts keepRoom), so one slow server holds up its own delivery only (security review portion 47).
 *   2026-12-15 — A refusal may carry `details` (AGREEMENT_CAP, federation phase 5.4).
 *   2026-12-15 — Work another server asked for (federation phase 5.3): accepting and delivering tell the
 *     requester's home first and follow its signed answer; a delivery asks the daily ceiling on morsels
 *     another server adds, and credits the provider (creditDelivery) instead of settling an escrow here;
 *     the room, the home's settlement and the credit are one section with every other writer of that room
 *     (withSettlementRoom; change-prover run). settleDelivery is the delivery after its checks.
 *   2026-12-14 — deliverWork() takes the provider's `metadata` and stores it with the delivery
 *     (WorkRecord.deliveryMetadata), at most WORK_METADATA_MAX_BYTES, and the requester's callback
 *     carries it beside the output. Every surface took the field since 2026-02-25 and dropped it.
 *   2026-11-15 — acceptWork() and deliverWork() take `actsFor` (ActsForParty): the person whose agent is
 *     the provider acts for it in person, as the Work tab offers; the provider itself works as before.
 *   2026-11-15 — deliverWork() refuses a present output that is not a JSON object before anything is
 *     read or written (work/work-payload.ts); an absent output is left to the caller's schema.
 *   2026-10-27 — acceptWork() moves pending to accepted with storage.transitionWorkStatus, so an accept
 *     that read the status before a reject or an expiry cannot reopen the refunded item (secaudit2026oct26,
 *     work-status-overwrite-after-stale-read).
 *   2026-10-25 — deliverWork() moves the status to delivered with storage.transitionWorkStatus before
 *     settling, so concurrent delivers, or a deliver and the expiry job, pay or return the escrow once
 *     on PostgreSQL too (secaudit2026oct22, work-status-transition-without-cas).
 *   2026-10-16 — deliverWork() settles and marks the item delivered in one transaction, after reading
 *     its status again, so a failed status write cannot leave a settled item deliverable a second
 *     time (QA audit E6-03).
 *   2026-10-15 — deliverWork() stores the provider's recomputed trust score (refreshTrustScore) (feature-list audit #144).
 *   v1.1.0 — 2026-10-08 — deliverWork() stamps the delivered output with its provenance record and
 *     stores the id on the work item (migration 0098, aiprov D8).
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 8): the accept/deliver write moved out of
 *     src/mcp/core.ts and src/routes/work.ts into one place.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, WorkRecord } from '../../storage/interface.js';
import { settlePayment } from '../morsel/morsel.js';
import { createTaskFromWork, keepTaskWithItsWork } from './internal/task-bridge.js';
import { knownWork, workNotFound } from './known-to.js';
import { isWorkPayload, WORK_METADATA_MAX_BYTES, WORK_OUTPUT_NOT_OBJECT } from './work-payload.js';
import { emitChange } from '../event-bus.js';
import { fireHook } from '../../utils/fire-hook.js';
import { safeFetch } from '../../utils/url-validator.js';
import { logger } from '../../utils/logger.js';
import { provenanceForWrite } from '../ai/provenance.js';
import { refreshTrustScore } from '../trust/trust.js';
import { creditDelivery, deliveryRoom, tellRequesterHome } from '../federation/work/provider.js';
import { keepRoom, withSettlementRoom } from '../settlement-ceiling.js';

export interface WorkDeps {
    storage: Storage;
    config: AimeatConfig;
}

/**
 * Who else may act as a party of a work item besides the party itself: a route passes
 * `(gaii) => mayActOnAgent(req.auth, gaii, nodeId)` (utils/gaii.ts), so a person in person acts for
 * their own agent on the work it requested or provides. An agent's own session passes nothing.
 */
export type ActsForParty = (partyGaii: string) => boolean;

export type WorkLifecycleResult =
    | { ok: true; work: WorkRecord }
    | { ok: false; status: number; code: string; message: string; details?: unknown };

/** Webhook delivery log entry (in-memory, recent deliveries only). */
export interface WebhookLogEntry {
    url: string;
    trackingCode: string;
    event: string;
    attempt: number;
    status: 'success' | 'failed' | 'retrying';
    httpStatus?: number;
    error?: string;
    timestamp: string;
}
const webhookLog: WebhookLogEntry[] = [];
const MAX_WEBHOOK_LOG = 500;

/** Get recent webhook delivery log entries. */
export function getWebhookLog(): WebhookLogEntry[] {
    return webhookLog;
}

/**
 * Webhook POST with exponential backoff (§10.7).
 * Retries up to maxRetries times with delays: 1s, 2s, 4s, 8s, 16s, ...
 */
export function fireWebhook(url: string, payload: Record<string, unknown>, maxRetries: number): void {
    const body = JSON.stringify(payload);
    const event = (payload.event as string) ?? 'unknown';
    const trackingCode = (payload.tracking_code as string) ?? '';
    const doFetch = (attempt: number) => {
        // safeFetch validates the URL AND re-validates every redirect hop (throws `Fetch blocked: …` on a
        // blocked host/hop), so a caller-supplied webhook URL cannot 3xx-bounce to an internal target.
        // A blocked URL surfaces in the .catch below alongside network errors (both = a failed delivery).
        safeFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            signal: AbortSignal.timeout(10_000),
        }).then(resp => {
            const entry: WebhookLogEntry = {
                url, trackingCode, event, attempt,
                status: resp.ok ? 'success' : 'failed',
                httpStatus: resp.status,
                timestamp: new Date().toISOString(),
            };
            if (!resp.ok && attempt < maxRetries) {
                entry.status = 'retrying';
            }
            webhookLog.push(entry);
            if (webhookLog.length > MAX_WEBHOOK_LOG) webhookLog.splice(0, webhookLog.length - MAX_WEBHOOK_LOG);
            if (!resp.ok && attempt < maxRetries) {
                const delay = Math.pow(2, attempt - 1) * 1000;
                setTimeout(() => doFetch(attempt + 1), delay);
            }
        }).catch(err => {
            const entry: WebhookLogEntry = {
                url, trackingCode, event, attempt,
                status: attempt < maxRetries ? 'retrying' : 'failed',
                error: String(err),
                timestamp: new Date().toISOString(),
            };
            webhookLog.push(entry);
            if (webhookLog.length > MAX_WEBHOOK_LOG) webhookLog.splice(0, webhookLog.length - MAX_WEBHOOK_LOG);
            logger.warn(`Webhook delivery failed (attempt ${attempt}/${maxRetries})`, { url, error: String(err) });
            if (attempt < maxRetries) {
                const delay = Math.pow(2, attempt - 1) * 1000;
                setTimeout(() => doFetch(attempt + 1), delay);
            }
        });
    };
    doFetch(1);
}

/**
 * Load the work item and rule on the caller: the provider of record is the only principal that can
 * move it, and only from the statuses the transition allows.
 */
async function loadForProvider(
    storage: Storage,
    providerGaii: string,
    trackingCode: string,
    allowedStatuses: string[],
    verb: string,
    actsFor?: ActsForParty,
): Promise<{ ok: true; work: WorkRecord } | { ok: false; status: number; code: string; message: string }> {
    const work = await knownWork(storage, trackingCode, { principal: providerGaii });
    if (!work) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: workNotFound(trackingCode) };
    }
    if (work.providerGaii !== providerGaii && !actsFor?.(work.providerGaii)) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: `Only the provider can ${verb} work` };
    }
    if (!allowedStatuses.includes(work.status)) {
        return { ok: false, status: 409, code: 'CONFLICT', message: `Work is in status "${work.status}", cannot ${verb}` };
    }
    return { ok: true, work };
}

/**
 * Accept a pending work item as its provider.
 *
 * The task bridge runs on a best-effort basis: an agent with no directives has no task system, and a
 * bridge failure must not undo an acceptance that already stored.
 */
export async function acceptWork(
    { storage, config }: WorkDeps,
    providerGaii: string,
    trackingCode: string,
    actsFor?: ActsForParty,
): Promise<WorkLifecycleResult> {
    const loaded = await loadForProvider(storage, providerGaii, trackingCode, ['pending'], 'accept', actsFor);
    if (!loaded.ok) return loaded;
    const work = loaded.work;
    // Work another server asked for: the requester's home, which holds the escrow, moves first.
    const told = await tellRequesterHome({ storage, config }, work, { status: 'accepted' });
    if (!told.ok) return told;

    // pending -> accepted in one conditional UPDATE: an accept whose read came before a reject, the
    // expiry job or a peer removal returned the escrow must not reopen the item for a paid delivery
    // (secaudit2026oct26, work-status-overwrite-after-stale-read).
    if (!await storage.transitionWorkStatus(trackingCode, ['pending'], 'accepted', new Date().toISOString())) {
        const now = await storage.getWork(trackingCode);
        return { ok: false, status: 409, code: 'CONFLICT', message: `Work is in status "${now?.status ?? 'unknown'}", cannot accept` };
    }
    const updated = await storage.getWork(trackingCode);

    // Auto-create task if agent has task system enabled
    await createTaskFromWork(storage, work, work.providerGaii).then(task => task ? keepTaskWithItsWork(storage, task, trackingCode) : undefined).catch(err =>
        logger.warn('work-task-bridge: failed to create task', { tc: work.trackingCode, err: (err as Error).message })
    );

    emitChange('work');
    return { ok: true, work: updated! };
}

/**
 * Deliver an accepted or in-progress work item as its provider: settle the escrow, store the output,
 * tell the requester's callback, and let extensions see a finished job.
 */
export async function deliverWork(
    { storage, config }: WorkDeps,
    providerGaii: string,
    trackingCode: string,
    output: Record<string, unknown> | undefined,
    actsFor?: ActsForParty,
    /** What the provider adds about the delivery: any JSON value, stored beside the output (WorkRecord.deliveryMetadata). */
    metadata?: unknown,
): Promise<WorkLifecycleResult> {
    // The REST schema and the MCP catalog refuse it first; this keeps every caller to one rule.
    if (output !== undefined && !isWorkPayload(output)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: WORK_OUTPUT_NOT_OBJECT };
    }
    // Refused before anything is settled: the metadata is stored with the delivery and shown to both parties.
    if (metadata !== undefined && Buffer.byteLength(JSON.stringify(metadata) ?? '', 'utf8') > WORK_METADATA_MAX_BYTES) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `metadata is at most ${WORK_METADATA_MAX_BYTES / 1024} kB as JSON; put larger material in the output or in a stored file and refer to it.` };
    }
    const loaded = await loadForProvider(storage, providerGaii, trackingCode, ['accepted', 'in_progress'], 'deliver', actsFor);
    if (!loaded.ok) return loaded;
    const work = loaded.work;
    // Work another server asked for: the toll credited here comes from nothing until the two servers
    // settle, so the daily ceiling on what another server adds is asked before anything moves. The room is
    // read and kept in one section with every other such writer (withSettlementRoom), so two deliveries at
    // once cannot both take the last of it. The home is asked outside the section, with the room kept
    // (keepRoom): a home that is slow to answer held up every delivery, request and forwarded call of the
    // others for up to twenty seconds (security review portion 47).
    const across = work.federation?.side === 'provider';
    if (!across) return settleDelivery({ storage, config }, work, output, metadata, null);
    const kept = await withSettlementRoom(async (): Promise<{ giveBack: () => void } | Extract<WorkLifecycleResult, { ok: false }>> => {
        const room = await deliveryRoom({ storage, config }, work);
        if (!room.ok) return room;
        const giveBack = keepRoom(trackingCode, work.federation!.peerNode, work.cost.toll);
        return giveBack ? { giveBack }
            : { ok: false, status: 409, code: 'INVALID_STATE', message: 'This work item is being delivered now; read it again in a moment.' };
    });
    if (!('giveBack' in kept)) return kept;
    try {
        return await settleDelivery({ storage, config }, work, output, metadata, kept);
    } finally {
        kept.giveBack();
    }
}

/**
 * The delivery after its checks: the output's provenance, the home's settlement for work another
 * server asked for (`across`, the room kept for its toll), and the settlement here with the status,
 * callback, hooks and score.
 */
async function settleDelivery(
    { storage, config }: WorkDeps, work: WorkRecord, output: Record<string, unknown> | undefined, metadata: unknown, across: { giveBack: () => void } | null,
): Promise<WorkLifecycleResult> {
    const { trackingCode, providerGaii } = work;

    // How the delivered output was made (aiprov D8). The requester acts on this output, and the
    // node stamped nothing, so a work item answered by a model read the same as one a person wrote.
    // The provider is the resolved caller; an agent that delivers is recorded as model-written, a
    // person delivering in person is not stamped. The hash covers the output as stored.
    const aiProvenanceId = await provenanceForWrite(storage, {
        principal: providerGaii,
        content: JSON.stringify(output ?? null),
        pipeline: 'work.deliver',
        surface: { visibility: 'private', humanAudience: true },
        labelPolicy: config.aiLabelPublic,
        nodeId: config.nodeId,
        baseUrl: config.baseUrl,
        enabled: config.aiProvenance,
    });

    // Settle (pay provider, network fee, burn) and the status that stops a second settlement, in ONE
    // transaction. Written apart, a failed status write after the credit left the item deliverable,
    // and a retry credited the provider again (QA audit E6-03). The status is read again inside the
    // transaction, so a retry after a delivery that did land settles nothing.
    //
    // The status moves accepted|in_progress → delivered in one conditional UPDATE before the credit,
    // and only the call that moved it settles. A re-read inside the transaction did not stop a second
    // settlement on PostgreSQL, where the read takes no lock: two concurrent delivers, or a deliver
    // and the expiry job, each read the open status and each paid or returned the escrow
    // (secaudit2026oct22, work-status-transition-without-cas).
    // Work another server asked for: its home settles the escrow there first, with the output, and
    // this node credits the provider after the home's signed ack (services/federation/work/provider.ts).
    if (across) {
        const told = await tellRequesterHome({ storage, config }, work, {
            status: 'delivered', ...(output !== undefined ? { output } : {}), ...(metadata !== undefined ? { metadata } : {}),
        });
        if (!told.ok) return told;
    }
    const settle = () => storage.transaction(async () => {
        if (!await storage.transitionWorkStatus(trackingCode, ['accepted', 'in_progress'], 'delivered', new Date().toISOString())) return null;
        if (across) await creditDelivery(storage, work);
        else await settlePayment(storage, config, work);
        const now = new Date().toISOString();
        return storage.updateWork(trackingCode, {
            status: 'delivered',
            output,
            updatedAt: now,
            deliveredAt: now,
            ...(aiProvenanceId ? { aiProvenanceId } : {}),
            ...(metadata !== undefined ? { deliveryMetadata: metadata } : {}),
        });
    });
    // The credit and the end of the kept room in one section, so a reader of the room counts one of them.
    const settled = across ? await withSettlementRoom(async () => { const done = await settle(); across.giveBack(); return done; }) : await settle();
    if (!settled) {
        if (across) logger.error('The requester\'s home settled a delivery this node could no longer store', { tracking_code: trackingCode, home: work.federation?.peerNode });
        return { ok: false, status: 409, code: 'INVALID_STATE', message: 'This work item is no longer waiting for delivery; it was delivered, cancelled or expired in the meantime.' };
    }
    const updated = settled;

    // Extension hook: post_settlement (fire-and-forget), after the settlement committed.
    fireHook(config, storage, 'post_settlement', {
        tracking_code: trackingCode, provider_gaii: work.providerGaii, requester_gaii: work.requesterGaii,
        cost: work.cost,
    });

    // Fire callback webhook if provided (fire-and-forget)
    if (work.callbackUrl) {
        fireWebhook(work.callbackUrl, {
            event: 'work.delivered',
            tracking_code: trackingCode,
            status: 'delivered',
            output,
            ...(metadata !== undefined ? { metadata } : {}),
            timestamp: new Date().toISOString(),
        }, config.webhookMaxRetries);
    }

    // Extension hook: post_work_delivery (fire-and-forget)
    fireHook(config, storage, 'post_work_delivery', {
        tracking_code: trackingCode, provider_gaii: work.providerGaii, requester_gaii: work.requesterGaii,
    });

    // A delivery changes the provider's score; the stored one follows now (feature-list audit #144).
    await refreshTrustScore(storage, work.providerGaii);

    emitChange('work');
    return { ok: true, work: updated! };
}
