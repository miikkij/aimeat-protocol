/**
 * @file src/services/ecosystem/automation-advisories.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Features B7 (approval gate) + B8 (deliver an approved advisory to the app) for the
 *   ecosystem-app automation pipeline. After a wisdom agent runs (its automation task completes), it
 *   has written zero or more `support-advisory@1` payloads into the owner's namespace at the outbox
 *   keys `eco.<app>.advisory.outbox.<advisoryId>`. This module DRAINS that outbox in the same
 *   completion path the B6 report-notify hooks into (a sibling fire-and-forget call):
 *
 *     - If the recipe has `requireApproval: false` → DELIVER NOW: invoke the app's `deliver-advisory`
 *       capability over the connector tunnel with `{ advisory }`. On success delete the outbox key.
 *       On offline / capability-not-found / error → leave the outbox key in place so a later run (or a
 *       manual retry) can deliver it, and log; never throw.
 *     - If the recipe has `requireApproval: true` → GATE: move the advisory from the outbox to a
 *       pending key `eco.<app>.advisory.pending.<advisoryId>` (so the payload survives until the owner
 *       decides) carrying `{ kind:'advisory-delivery', app, recipeId, advisory, status:'pending' }`,
 *       then delete the outbox key. The owner approves/rejects via the ecosystem-apps routes
 *       (POST /v1/ecosystem-apps/:app/advisories/:id/approve | /reject). Approval invokes the same
 *       `deliver-advisory` capability; rejection drops the advisory. Both clean up the pending key.
 *
 *   The pending surface reuses the EXISTING ecosystem-apps owner surface (the same place the owner
 *   already lists pending app integrations and per-app data) backed by owner-namespace memory — it is
 *   NOT a new approval inbox subsystem. The delivery reuses the EXACT eco-capability tunnel path the
 *   schedule executor uses (`nodeContext().tunnel.invokeOnPrincipal(geai, {...})`).
 *
 *   Best-effort + fully isolated: every failure here is logged and swallowed so it can never break the
 *   task-completion path that calls the drain.
 * @structure
 *   - processAutomationAdvisories(storage, config, task) — the drain entry point, called fire-and-forget
 *     from the agent-task /complete route, next to notifyAutomationTaskComplete.
 *   - deliverAdvisory(config, app, ownerName, advisory) — the shared tunnel invocation (B8), reused by
 *     both the immediate-delivery path and the approve route.
 *   - outboxPrefix / pendingKey — the owner-namespace key conventions (the LOCKED contract).
 *   - PENDING_TYPE — the discriminator stored on a pending advisory-delivery record.
 *   - pendingAdvisoryViews · advisoryDigest — the waiting list as the owner reads it, each with its digest.
 *   - claimAdvisory · settleAdvisory · rejectAdvisory — the owner's answer: for the text they read, once.
 * @usage
 *   import { processAutomationAdvisories, deliverAdvisory } from './automation-advisories.js';
 *   void processAutomationAdvisories(storage, config, task);
 * @version-history
 *   2026-12-25 — An answer names the digest of the advisory the owner read and is refused with
 *     ADVISORY_CHANGED when another text took its place, and one approval claims the advisory, so it is
 *     delivered once (security review portion 54, F-4c751ec66d).
 *   v1.0.0 — 2026-06-15 — Created for B7 (approval gate) + B8 (deliver-advisory over the connector
 *     tunnel): drain the advisory outbox on automation-task completion, deliver or gate, and (for the
 *     gated path) park the payload on a pending key until the owner approves/rejects.
 *   v1.0.1 — 2026-09-26 — The owner's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-09-29 — Immediate delivery passes the outbox through the classification leave()
 *     (external, to the app); a classified advisory stays in the outbox and is logged with the
 *     reason (TARGET-082 V4).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Storage, AgentTaskRecord, MemoryRecord, EcoAutomationRecipe } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { nodeContext } from '../node/context.js';
import { buildGEAI, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { systemReader } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';
import { updateMemoryRecord, UNCHANGED, casPause } from '../record-cas.js';
import { canonicalJson } from '../disputes-record/audit.js';

/** The discriminator stored on an `advisory-delivery` pending record (so the approve route knows it). */
export const PENDING_TYPE = 'advisory-delivery' as const;

/** Owner-namespace key prefix the wisdom agent writes its advisories to (the LOCKED contract). */
export function outboxPrefix(app: string): string {
  return `eco.${app}.advisory.outbox.`;
}

/** Owner-namespace key the gated advisory is parked at until the owner approves/rejects it. */
export function pendingKey(app: string, advisoryId: string): string {
  return `eco.${app}.advisory.pending.${advisoryId}`;
}

/** Owner-namespace prefix for the gated, awaiting-approval advisories of one app. */
export function pendingPrefix(app: string): string {
  return `eco.${app}.advisory.pending.`;
}

/** The shape parked on a pending advisory-delivery memory record. */
export interface PendingAdvisoryRecord {
  type: typeof PENDING_TYPE;
  id: string;
  app: string;
  recipeId: string | null;
  advisory: unknown; // a `support-advisory@1` payload
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  /** Set after an approve: did the delivery land, retry (offline), or fail? */
  delivery?: 'delivered' | 'offline-retry' | 'failed';
  deliveredId?: string | null;
  /** How many times another text took the place of this one while it waited. Absent: never. */
  revision?: number;
  /** An approval that is delivering it now. Every other answer is refused while it is fresh. */
  claim?: { id: string; at: string };
}

/** An approval that did not finish (the node stopped) gives the advisory back after this long: more than a tunnel call may take. */
const CLAIM_STALE_MS = 10 * 60_000;

/** The digest of one advisory text: what an answer names, so that it counts for the text the owner read. */
export const advisoryDigest = (advisory: unknown): string => createHash('sha256').update(canonicalJson(advisory ?? null)).digest('hex');

/** The advisories that wait for the owner, as the list and the automation card answer them. */
export function pendingAdvisoryViews(items: MemoryRecord[]): Array<Record<string, unknown>> {
  return items
    .map((r) => r.value as PendingAdvisoryRecord)
    .filter((v) => v && v.type === PENDING_TYPE && v.status === 'pending')
    .map((v) => ({ id: v.id, app: v.app, recipe_id: v.recipeId ?? null, advisory: v.advisory, digest: advisoryDigest(v.advisory), status: v.status, created_at: v.createdAt }));
}

export interface AdvisoryRefusal { status: number; code: string; message: string; details?: { id: string; digest: string; advisory: unknown } }

/**
 * Why an answer to this advisory is not taken, or null. An answer names the `digest` of the text the
 * owner read. One that names none is taken only while no other text has replaced the first one.
 */
function answerRefusal(v: PendingAdvisoryRecord | null, app: string, id: string, digest: string | undefined): AdvisoryRefusal | null {
  if (!v || v.type !== PENDING_TYPE) return { status: 404, code: 'NOT_FOUND', message: `No pending advisory "${id}" for app "${app}"` };
  if (v.status !== 'pending') return { status: 409, code: 'ALREADY_RESOLVED', message: `Advisory already ${v.status}` };
  if (v.claim && Date.now() - Date.parse(v.claim.at) < CLAIM_STALE_MS) {
    return { status: 409, code: 'ALREADY_RESOLVED', message: 'This advisory is already approved and is being delivered now.' };
  }
  const now = advisoryDigest(v.advisory);
  if (digest === undefined ? !v.revision : digest === now) return null;
  return {
    status: 409, code: 'ADVISORY_CHANGED', details: { id, digest: now, advisory: v.advisory },
    message: 'Another text took the place of this advisory after you read it, so your answer was not taken. Nothing was delivered or dropped. Read the new text and answer it.',
  };
}

export type AdvisoryAnswer = { ok: true; record: PendingAdvisoryRecord } | ({ ok: false } & AdvisoryRefusal);

/** Claim the advisory for one approval, so that it is delivered once. Give the claim to settleAdvisory after the delivery. */
export async function claimAdvisory(storage: Storage, ownerGhii: string, app: string, id: string, digest: string | undefined): Promise<AdvisoryAnswer> {
  let refusal: AdvisoryRefusal | null = null;
  const written = await updateMemoryRecord(storage, ownerGhii, pendingKey(app, id), (rec) => {
    const v = (rec?.value ?? null) as PendingAdvisoryRecord | null;
    refusal = answerRefusal(v, app, id, digest);
    return refusal ? UNCHANGED : { value: { ...v, claim: { id: randomUUID(), at: new Date().toISOString() } } };
  });
  return written ? { ok: true, record: written.value as PendingAdvisoryRecord } : { ok: false, ...refusal! };
}

/** Drop the advisory without a delivery. */
export async function rejectAdvisory(storage: Storage, ownerGhii: string, app: string, id: string, digest: string | undefined): Promise<AdvisoryAnswer> {
  for (let attempt = 0; ; attempt++) {
    if (attempt) await casPause(attempt - 1);
    const rec = await storage.getMemory(ownerGhii, pendingKey(app, id));
    const v = (rec?.value ?? null) as PendingAdvisoryRecord | null;
    const refusal = answerRefusal(v, app, id, digest);
    if (refusal) return { ok: false, ...refusal };
    if (await storage.deleteMemoryIfVersion(ownerGhii, pendingKey(app, id), rec!.version)) return { ok: true, record: v! };
  }
}

/** End a claim: a delivered advisory leaves the list, and one that was not delivered waits again. A text that replaced it meanwhile stays. */
export async function settleAdvisory(storage: Storage, ownerGhii: string, claimed: PendingAdvisoryRecord, delivered: boolean): Promise<void> {
  const key = pendingKey(claimed.app, claimed.id);
  const ours = (v: unknown): v is PendingAdvisoryRecord => (v as PendingAdvisoryRecord | null)?.claim?.id === claimed.claim!.id;
  if (!delivered) {
    await updateMemoryRecord(storage, ownerGhii, key, (rec) => {
      if (!rec || !ours(rec.value)) return UNCHANGED;
      const waiting = { ...rec.value };
      delete waiting.claim;
      return { value: waiting };
    });
    return;
  }
  for (let attempt = 0; ; attempt++) {
    if (attempt) await casPause(attempt - 1);
    const rec = await storage.getMemory(ownerGhii, key);
    if (!rec || !ours(rec.value) || await storage.deleteMemoryIfVersion(ownerGhii, key, rec.version)) return;
  }
}

/** Park an advisory for the owner's answer. Another text under the same id is a new question: it raises `revision` and ends a claim. */
async function parkAdvisory(storage: Storage, ownerGhii: string, parked: PendingAdvisoryRecord): Promise<void> {
  await updateMemoryRecord(storage, ownerGhii, pendingKey(parked.app, parked.id), (rec) => {
    const before = (rec?.value ?? null) as PendingAdvisoryRecord | null;
    const waits = before?.type === PENDING_TYPE && before.status === 'pending' ? before : null;
    if (waits && advisoryDigest(waits.advisory) === advisoryDigest(parked.advisory)) return UNCHANGED;
    return {
      value: waits ? { ...parked, revision: (waits.revision ?? 0) + 1 } : parked,
      visibility: 'owner', tags: ['advisory-pending', parked.app], ttlHours: null,
    };
  });
}

/** A delivery attempt result, surfaced to callers (immediate drain logs it; approve route returns it). */
export type DeliveryOutcome =
  | { state: 'delivered'; deliveredId: string | null; status: string | null }
  | { state: 'offline-retry'; reason: string }
  | { state: 'failed'; reason: string };

/** Extract the advisory id from a payload (its `id`), falling back to the outbox key's last segment. */
function advisoryIdOf(advisory: unknown, fallbackKey: string): string {
  const id = (advisory as { id?: unknown })?.id;
  if (typeof id === 'string' && id.trim()) return id.trim();
  const seg = fallbackKey.split('.').pop();
  return seg && seg.trim() ? seg.trim() : `adv-${Date.now()}`;
}

/**
 * B8 — deliver one `support-advisory@1` payload into the app's guidance sink by invoking the app's
 * `deliver-advisory` capability over the connector tunnel. Reuses the EXACT path the schedule executor
 * uses (nodeContext().tunnel + invokeOnPrincipal on the `eco:<app>#<owner>@<node>` principal).
 *
 * Returns a typed outcome instead of throwing so both callers (the immediate drain + the approve route)
 * can decide what to do with the outbox/pending key:
 *   - delivered     → the app accepted it; the caller should remove the source key.
 *   - offline-retry → the app isn't connected right now; the caller should LEAVE the key for a retry.
 *   - failed        → the app refused or errored; the caller should LEAVE the key (a later run retries).
 */
export async function deliverAdvisory(
  config: AimeatConfig,
  app: string,
  ownerName: string,
  advisory: unknown,
): Promise<DeliveryOutcome> {
  const mgr = nodeContext().tunnel;
  if (!mgr) {
    return { state: 'offline-retry', reason: 'connect-tunnel unavailable' };
  }
  const geai = buildGEAI(app, ownerName, config.nodeId);
  const caller = `${ownerName}@${config.nodeId}`;
  try {
    const reply = await mgr.invokeOnPrincipal(geai, { capability: 'deliver-advisory', input: { advisory }, caller });
    if (!reply.ok) {
      return { state: 'failed', reason: `app "${app}" refused or failed deliver-advisory` };
    }
    const result = (reply.result ?? {}) as { delivered_id?: unknown; status?: unknown };
    const deliveredId = typeof result.delivered_id === 'string' ? result.delivered_id : null;
    const status = typeof result.status === 'string' ? result.status : null;
    return { state: 'delivered', deliveredId, status };
  } catch (err) {
    const code = (err as { code?: string }).code;
    // Offline at invoke time is a SKIP/RETRY, not a hard failure — leave the key for the next run.
    if (code === 'ECOSYSTEM_OFFLINE' || code === 'ECOSYSTEM_TIMEOUT') {
      return { state: 'offline-retry', reason: `app "${app}" ${code === 'ECOSYSTEM_OFFLINE' ? 'offline' : 'timed out'}` };
    }
    return { state: 'failed', reason: String(err) };
  }
}

/**
 * Drain the owner's advisory outbox for the app that produced this automation task. Called
 * fire-and-forget from the agent-task /complete route, as a sibling to notifyAutomationTaskComplete.
 *
 * Best-effort + fully isolated: any failure is logged and swallowed so it can never break task
 * completion. Does nothing for tasks not produced by an automation recipe.
 */
export async function processAutomationAdvisories(
  storage: Storage,
  config: AimeatConfig,
  task: AgentTaskRecord,
): Promise<void> {
  try {
    const auto = task.automation;
    if (!auto || !auto.recipeId || !auto.app) return;

    const app = auto.app;
    const ownerGhii = task.ownerGaii; // owner GHII (owner@node), set by materialiseAgentTask
    const ownerName = localAccountName(ownerGhii);

    // Load the recipe so requireApproval reflects the owner's CURRENT setting (the task's stamped value
    // is a snapshot; prefer the live recipe, fall back to the snapshot if the recipe is gone).
    let recipe: EcoAutomationRecipe | null = null;
    try {
      recipe = await storage.getAutomationRecipe(ownerName, app);
    } catch (err) {
      logger.warn('advisory drain: recipe lookup failed, using task snapshot', { owner: ownerName, app, error: String(err) });
    }
    const requireApproval = recipe ? !!recipe.requireApproval : !!auto.requireApproval;
    const recipeId = recipe?.id ?? auto.recipeId;

    // List the owner's outbox entries for this app.
    let outbox: MemoryRecord[];
    try {
      outbox = await storage.listMemory(ownerGhii, { prefix: outboxPrefix(app) });
    } catch (err) {
      logger.error('advisory drain: outbox list failed', { owner: ownerName, app, error: String(err) });
      return;
    }
    if (!outbox.length) return;

    // Delivered now, the payloads go to an outside app, so they pass leave() first (TARGET-082). What
    // stays behind keeps its outbox key and is logged with the reason; the gated path is the owner's
    // decision and is not narrowed here.
    if (!requireApproval) {
      const { kept, left } = await systemReader({ storage, config }, ownerGhii)
        .leave(outbox, r => memoryTarget(r.ownerGaii, r.key), { kind: 'external', to: buildGEAI(app, ownerName, config.nodeId) });
      for (const l of left) {
        logger.warn('advisory not delivered: classified (left in outbox)', { owner: ownerName, app, key: l.item.key, label: l.label, reason: l.reason });
      }
      outbox = kept;
    }

    for (const rec of outbox) {
      const advisory = rec.value;
      const advisoryId = advisoryIdOf(advisory, rec.key);
      try {
        if (requireApproval) {
          // ── B7: gate — park the payload on a pending key so it survives until the owner decides. ──
          const now = new Date().toISOString();
          await parkAdvisory(storage, ownerGhii, {
            type: PENDING_TYPE,
            id: advisoryId,
            app,
            recipeId,
            advisory,
            status: 'pending',
            createdAt: now,
          });
          await storage.deleteMemory(ownerGhii, rec.key);
          logger.info('advisory gated for owner approval', { owner: ownerName, app, advisoryId });
        } else {
          // ── B8: no approval — deliver immediately over the tunnel. ──
          const outcome = await deliverAdvisory(config, app, ownerName, advisory);
          if (outcome.state === 'delivered') {
            await storage.deleteMemory(ownerGhii, rec.key);
            logger.info('advisory delivered to app', { owner: ownerName, app, advisoryId, deliveredId: outcome.deliveredId });
          } else {
            // offline-retry | failed → LEAVE the outbox key for a later run/manual retry.
            logger.warn('advisory delivery deferred (left in outbox for retry)', { owner: ownerName, app, advisoryId, outcome });
          }
        }
      } catch (err) {
        // One advisory failing must not stop the others or break task completion.
        logger.error('advisory drain: per-advisory handling failed (left in place)', { owner: ownerName, app, advisoryId, error: String(err) });
      }
    }
  } catch (err) {
    // Absolute isolation: B7/B8 must never break task completion.
    logger.error('processAutomationAdvisories failed (ignored)', { taskId: task.id, error: String(err) });
  }
}
