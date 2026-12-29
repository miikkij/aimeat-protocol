/**
 * @file tracked-response.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tracked Response — the reference implementation of the Memory Contract pattern
 *   (docs/coding-guidelines/memory-contracts.md; shape in docs/specs/tracked-response-contract.md).
 *   A Tracked Response is one self-describing owner-memory record binding an inbound message ↔ a
 *   watched memory key ↔ a completion condition ↔ a reply policy ↔ delivery state. When the watched
 *   key satisfies the condition, the system sends (auto) or drafts-for-approval (approve) a reply back
 *   to the original message — across federation if needed — reusing services/message/send.ts.
 *   Firing is reactive (the memory-write hook calls evaluateTrackedKey); the reconciler is the safety
 *   net that retriggers errored / missed / stale-in-flight contracts so nothing fails silently.
 * @structure
 *   - createTrackedResponse(ctx, ownerGaii, input, writer?) — build + persist + register + initial evaluate
 *   - TrackedResponseRefused — a new contract the memory limits refuse
 *   - evaluateTrackedKey(ctx, key) — reactive: evaluate active contracts watching `key`
 *   - reconcileTrackedResponses(ctx, round?) — safety-net sweep, every account in turn
 *   - startTrackedResponseReconciler(config, storage, peers) — periodic sweep (setInterval)
 *   - markReplied(storage, ownerGaii, id, sentMessageId) / cancelTrackedResponse(...) — state ops
 *   - TRACKED_RESPONSE_SPEC — served inline spec for self-description
 * @usage import { createTrackedResponse, evaluateTrackedKey } from './tracked-response.js';
 * @version-history
 *   2026-12-29 — A contract of a read-only or deactivated account waits (services/account/paused.ts).
 *   2026-12-26 — Security review portion 65. A contract is decided on its record as it is stored now, and
 *     every change is written on the version it was decided on, so a reply goes once and never after a
 *     stored cancel (F-96bb79c1e7). One automatic reply per message that arrived is outside the send
 *     limit, more of them count (F-9024ea54ee). A round of the reconciler gives every account its turn
 *     (F-17bac3aef5). A new contract answers to the memory limits (coherence C3).
 *   v1.6.2 -- 2026-12-26 -- A `$` in a filled-in value is written as it is (security review portion 77).
 *   v1.6.1 -- 2026-11-14 -- notify() passes i18n so the notification is written in its recipient's
 *     language (notiftext.tracked_response_ready).
 *   v1.6.0 -- 2026-11-04 -- The reconciler runs in one node process per round (process-lease.ts claimedSweep;
 *     codebase analysis 2026-11-03, item HA 2.7).
 *   v1.5.1 — 2026-10-25 — listTrackedResponses and evaluateOwnerTrackedResponses read under the contract key prefix. Each read every
 *     memory record of the account and filtered by type, which took 3.3–3.8 s on an aimeat.io account
 *     with three contracts and held GET /v1/messages/overview (the Messages page mount) to the same time.
 *   v1.5.0 — 2026-10-14 — A contract acts for the account whose memory holds it (bindToStore): the
 *     account and the sender are the stored row's owner, the recipient comes from that account's own
 *     stored message, and the watched key is read only from that account. The node took all three
 *     from the record's value (QA audit 2026-10-14, K2; trusted-key-exemptions entry reviewed).
 *   v1.4.1 — 2026-10-11 — The served spec's `doc` is /v1/specs/tracked-response-contract.md, the address
 *     the node serves the contract at; it was the repository path.
 *   v1.4.0 — 2026-10-08 — An approve-mode draft is stamped when it is built, like the auto reply
 *     (stampReply), and carries its record id on the draft row and in its value, so the owner's send
 *     of the draft as it stands attaches it (aiprov D17).
 *   v1.3.0 — 2026-09-29 — The watched record passes the classification leave() (destination: the
 *     peer) before its field is injected into the reply; a classified result is left out and the
 *     ledger records `result-withheld` with the key, label and reason (TARGET-082 V4).
 *   v1.2.0 — 2026-09-24 — The automatic reply does not count against the owner's message limit
 *     (services/message-send-limit.ts): the node sends it, once for each message that arrives.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 4: an AUTO-sent reply carries a provenance record —
 *     `assisted` (a person wrote the template, the node filled a slot) with humanInvolvement
 *     `none`, because configuring a trigger once is not reading this message. The `approve`
 *     branch returns earlier and is untouched: there, a person is about to read it.
 *   v1.0.0 — 2026-06-21 — Initial implementation (first Memory Contract instance).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { DirectMessageRecord, MemoryRecord, Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { logger } from '../../utils/logger.js';
import { notify } from '../notify.js';
import { sendDirectMessage } from './send.js';
import { trackKey, untrackKey } from './track-registry.js';
import type { DeliveryCtx } from '../message-delivery/delivery.js';
import { stampAutonomousOutput } from '../ai-provenance/provenance.js';
import { systemReader } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';
import { isSameOwner } from '../../utils/gaii.js';
import { pausedAccountSkip } from '../account/paused.js';
import { claimedSweep } from '../process-lease.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { memoryCeilings } from '../memory/ceilings.js';
import { memoryRoom, writeInRoom, type RoomWriter } from '../quota/room.js';
import { rateBuckets } from '../rate-buckets.js';
import { retryTurn } from '../../storage/retry-turns.js';

// ── Types ───────────────────────────────────────────────────────────────────
export type TrackedResponseState =
  | 'watching' | 'sent' | 'replied' | 'awaiting-approval' | 'error' | 'cancelled';

export interface TrackedResponseSource {
  kind: 'message';
  messageId: string;
  conversationId: string;
  peerGhii: string;     // reply recipient
  ownerGhii: string;    // reply sender
  originNodeId: string;
  preview?: string;
}
export interface TrackedResponseWatch {
  key: string;
  condition: { field: string; equals: unknown };
}
export interface TrackedResponseResponse {
  channel: 'message.reply';
  mode: 'auto' | 'approve';
  template?: string;
  inject?: { from?: string; field: string };
}
export interface TrackedResponse {
  type: 'tracked-response';
  spec: string;
  specVersion: number;
  id: string;
  ownerGaii: string;
  title: string;
  state: TrackedResponseState;
  tier?: string;
  source: TrackedResponseSource;
  watch: TrackedResponseWatch;
  references?: Record<string, unknown>;
  response: TrackedResponseResponse;
  tracking: { lastUpdatedAt: string | null; lastTriggeredAt: string | null; attempts: number; lastError: string | null };
  delivery: { sentMessageId: string | null; sentAt: string | null; draftKey: string | null };
  ledger: Array<{ at: string; event: string; [k: string]: unknown }>;
  createdAt: string;
  updatedAt: string;
}

const SPEC_REF = '/v1/tracked-responses/spec';
const CONTRACT_PREFIX = 'tracked-response.';
const DRAFT_PREFIX = 'tracked-response-draft.';
const MAX_PER_SCAN = 100;       // safety cap per reconciler tick
const SCAN_PAGE = 1000;         // contract rows read at a time
const CLAIM_ATTEMPTS = 5;       // decisions on a record that somebody writes meanwhile, before the next round takes it
const MAX_ATTEMPTS = 5;         // give up auto-retry after this many failed sends
const STALE_INFLIGHT_MS = 5 * 60_000;   // a 'sent' marker older than this with no sentMessageId → retry
const RECONCILE_INTERVAL_MS = 10 * 60_000;
const LEDGER_CAP = 50;

const contractKey = (id: string) => `${CONTRACT_PREFIX}${id}.latest`;
const draftKey = (id: string) => `${DRAFT_PREFIX}${id}.latest`;

/** The contracts this process is evaluating now, so that the reactive hook and the reconciler do not do
 *  one contract's work twice. What makes a reply go once is the write that claims it (evaluateContract),
 *  which holds between processes too. */
const inFlight = new Set<string>();

/** Automatic replies to one message of one account in a day: the first is outside the send limit. */
const automaticReplies = rateBuckets(24 * 60 * 60_000);

/** Where a contract is stored. Everything is read from and written to this record. */
interface ContractRow { ownerGaii: string; key: string }

/** A new contract the account's memory limits refuse, with the answer a memory write gives. */
export class TrackedResponseRefused extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'TrackedResponseRefused'; }
}

async function upsert(storage: Storage, ownerGaii: string, key: string, value: unknown, aiProvenanceId?: string): Promise<void> {
  const now = new Date().toISOString();
  const existing = await storage.getMemory(ownerGaii, key);
  await storage.setMemory({
    key, ownerGaii, value, visibility: 'private', tags: [],
    ttlHours: null, version: existing ? existing.version + 1 : 1,
    createdAt: existing?.createdAt ?? now, updatedAt: now,
    ...(aiProvenanceId ? { aiProvenanceId } : {}),
  });
}

/**
 * The record of a reply the node composed from the owner's template. `assisted` rather than
 * `ai-generated`: a person wrote the template and the node filled a slot in it. `humanInvolvement`
 * stays `none`, for the auto reply that goes out unread AND for the approve-mode draft: pressing
 * send on a pre-written draft is not a step where the substance is reviewed (stampAutonomousOutput).
 */
function stampReply(ctx: DeliveryCtx, c: TrackedResponse, body: string): Promise<string | undefined> {
  return stampAutonomousOutput(ctx.storage, {
    principal: c.source.ownerGhii,
    content: body,
    level: 'assisted',
    method: 'rewritten',
    pipeline: `tracked-response:${c.id}`,
    surface: { visibility: 'private', humanAudience: true },
    labelPolicy: ctx.config.aiLabelPublic,
    nodeId: ctx.config.nodeId,
    baseUrl: ctx.config.baseUrl,
    enabled: ctx.config.aiProvenance,
  });
}

/** The contract a stored record holds, or null for a record that is not one. */
function contractOf(rec: Pick<MemoryRecord, 'value'> | null | undefined): TrackedResponse | null {
  const c = rec?.value as TrackedResponse | null | undefined;
  return c && typeof c === 'object' && c.type === 'tracked-response' ? c : null;
}

/** The fields every write of a contract sets. */
function stored(c: TrackedResponse) {
  c.updatedAt = new Date().toISOString();
  if (c.ledger.length > LEDGER_CAP) c.ledger = c.ledger.slice(-LEDGER_CAP);
  return { value: c, visibility: 'private' as const, tags: [], ttlHours: null };
}

/** Store what was decided on `rec`, unless the record was written meanwhile. */
async function storeOn(storage: Storage, rec: MemoryRecord, c: TrackedResponse): Promise<boolean> {
  const now = new Date().toISOString();
  return !!await storage.setMemoryIfVersion({ ...rec, ...stored(c), version: rec.version + 1, updatedAt: now }, rec.version);
}

/**
 * Change a contract as it is stored now, and again on a fresh read when somebody wrote it meanwhile.
 * `change` may answer UNCHANGED to write nothing. Null when there is no such contract, or no change.
 */
async function changeContract(storage: Storage, row: ContractRow, change: (c: TrackedResponse) => void | typeof UNCHANGED): Promise<TrackedResponse | null> {
  const written = await updateMemoryRecord(storage, row.ownerGaii, row.key, rec => {
    const held = contractOf(rec);
    if (!held) return UNCHANGED;
    const c = structuredClone(held);
    return change(c) === UNCHANGED ? UNCHANGED : stored(c);
  });
  return contractOf(written);
}

/** Whether a stored row's owner is a person, not an agent or an app: only a person's contracts act. */
const isPerson = (owner: string): boolean => !!owner && !owner.includes('#') && !owner.startsWith('eco:');

/** Watching, or failed and to be tried again. */
const isDue = (c: TrackedResponse): boolean => c.state === 'watching' || (c.state === 'error' && c.tracking.attempts < MAX_ATTEMPTS);

/** Neither answered nor cancelled: its watched key is in the registry. */
const isActive = (c: TrackedResponse): boolean => c.state !== 'replied' && c.state !== 'cancelled';

/** A reply that was being sent when its process ended: the marker is old and no result was stored. */
function isStaleInFlight(c: TrackedResponse): boolean {
  if (c.state !== 'sent' || c.delivery.sentMessageId) return false;
  const at = c.tracking.lastTriggeredAt ? new Date(c.tracking.lastTriggeredAt).getTime() : 0;
  return Date.now() - at > STALE_INFLIGHT_MS;
}

function ledger(c: TrackedResponse, event: string, extra?: Record<string, unknown>): void {
  c.ledger.push({ at: new Date().toISOString(), event, ...(extra || {}) });
}

/** Read the watched key from the contract's own account: the owner's record first, then one stored by
 *  an agent of the same owner. A record of any other account is never read (QA audit 2026-10-14, K2). */
async function readWatched(storage: Storage, key: string, ownerGhii: string): Promise<{ ownerGaii: string; key: string; value: unknown } | undefined> {
  const own = await storage.getMemory(ownerGhii, key);
  if (own) return own;
  const { items } = await storage.listAllMemory({ prefix: key, limit: 200 });
  return items.find(i => i.key === key && isSameOwner(i.ownerGaii, ownerGhii));
}

/**
 * A contract acts for the account whose memory holds it, never for what its own fields say (QA audit
 * 2026-10-14, K2). The spec lets the owner edit any field of the record, so three things come from
 * where it is stored instead: the account (the stored row's owner, which must be a person's GHII),
 * the sender (that account), and the recipient (the other side of the message the contract names,
 * read from that account's own mailbox). Answers that message, or null, with the record left alone,
 * when the row is not a person's or names no message of theirs.
 */
async function bindToStore(storage: Storage, c: TrackedResponse, storedOwner: string): Promise<DirectMessageRecord | null> {
  if (!isPerson(storedOwner)) return null;
  const msg = c.source?.messageId ? await storage.getDirectMessage(c.source.messageId, storedOwner) : null;
  if (!msg) return null;
  c.ownerGaii = storedOwner;
  c.source.ownerGhii = storedOwner;
  c.source.peerGhii = msg.direction === 'inbound' ? msg.senderGhii : msg.recipientGhii;
  c.source.conversationId = msg.conversationId;
  return msg;
}

/**
 * The injected result, when it may go to the peer. The reply is a message to another account, so the
 * watched record passes leave() (TARGET-082): a record whose label may not leave its organism gives
 * no result, and the contract's ledger says which key was left out and why. The reply still goes,
 * because the work it reports is done.
 */
async function resultForPeer(ctx: DeliveryCtx, c: TrackedResponse, watched: { ownerGaii: string; key: string; value: unknown }): Promise<string> {
  const result = injectResult(watched.value, c.response.inject);
  if (!result) return result;
  const { left } = await systemReader(ctx, c.ownerGaii).leave([watched], w => memoryTarget(w.ownerGaii, w.key),
    { kind: 'external', to: c.source.peerGhii });
  if (!left.length) return result;
  ledger(c, 'result-withheld', { key: watched.key, label: left[0]!.label, reason: left[0]!.reason });
  logger.info('tracked-response: the injected result is classified and left out of the reply', { id: c.id, key: watched.key, label: left[0]!.label });
  return '';
}

function conditionMet(value: unknown, cond: TrackedResponseWatch['condition']): boolean {
  if (value == null || typeof value !== 'object') return false;
  return (value as Record<string, unknown>)[cond.field] === cond.equals;
}

function injectResult(value: unknown, inject?: TrackedResponseResponse['inject']): string {
  if (!inject?.field || value == null || typeof value !== 'object') return '';
  const v = (value as Record<string, unknown>)[inject.field];
  return v == null ? '' : (typeof v === 'string' ? v : JSON.stringify(v));
}

function renderTemplate(c: TrackedResponse, result: string): string {
  const tpl = c.response.template || 'Done — {{title}}. {{result}}';
  // Functions: the values are people's text, and a `$` in a replacement string is a pattern.
  return tpl
    .replaceAll('{{title}}', () => c.title || '')
    .replaceAll('{{result}}', () => result || '')
    .replaceAll('{{sourcePreview}}', () => c.source.preview || '');
}

// ── Create ───────────────────────────────────────────────────────────────────
export interface CreateTrackedResponseInput {
  title: string;
  tier?: string;
  source: TrackedResponseSource;
  watch: TrackedResponseWatch;
  references?: Record<string, unknown>;
  response: TrackedResponseResponse;
}

/**
 * Store a new contract and evaluate it at once. It answers to the account's memory limits as any memory
 * write does, and throws TrackedResponseRefused with nothing stored when it does not fit. Only the new
 * record asks them: a full account can still cancel a contract, and a due reply still goes. `writer` is
 * who asks, for the room deleted records can give up (services/quota/room.ts).
 */
export async function createTrackedResponse(
  ctx: DeliveryCtx, ownerGaii: string, input: CreateTrackedResponseInput, writer: RoomWriter | null = null,
): Promise<TrackedResponse> {
  const now = new Date().toISOString();
  const id = 'tr_' + randomUUID().replace(/-/g, '').slice(0, 12);
  const c: TrackedResponse = {
    type: 'tracked-response',
    spec: SPEC_REF,
    specVersion: 1,
    id,
    ownerGaii,
    title: input.title,
    state: 'watching',
    tier: input.tier || 'tracked',
    source: input.source,
    watch: input.watch,
    references: input.references || {},
    response: input.response,
    tracking: { lastUpdatedAt: null, lastTriggeredAt: null, attempts: 0, lastError: null },
    delivery: { sentMessageId: null, sentAt: null, draftKey: null },
    ledger: [{ at: now, event: 'created' }],
    createdAt: now,
    updatedAt: now,
  };
  const key = contractKey(id);
  const fits = await memoryCeilings(ctx, ownerGaii, [{ key, value: c }], new Map([[key, null]]));
  if (!fits.ok) throw new TrackedResponseRefused(fits.refusal.status, fits.refusal.code, fits.refusal.message);
  const made = await writeInRoom(ctx, memoryRoom(ctx, ownerGaii, fits.measured.addedBytes, writer), () => ctx.storage.createMemoryIfAbsent({
    key, ownerGaii, ...stored(c), version: 1, createdAt: now, updatedAt: now,
  }));
  if (!made.ok) throw new TrackedResponseRefused(413, 'QUOTA_EXCEEDED', made.reason);
  trackKey(c.watch.key);
  // The condition may already hold (work done before the contract was created) — evaluate immediately.
  const after = await evaluateContract(ctx, { ownerGaii, key }).catch(err => {
    logger.warn(`tracked-response initial evaluate failed for ${id}: ${String((err as Error).message || err)}`);
    return null;
  });
  return after ?? c;
}

// ── Evaluate + fire ───────────────────────────────────────────────────────────
/**
 * Evaluate one contract: when its watched condition is met, send the reply (auto) or draft it (approve).
 * The record is read here, and what is decided is stored on the version that was read, before the send:
 * of two that decide at the same moment one stores, and the other reads again and finds nothing to do.
 * A cancel stored in between is found the same way. Answers the contract as it is after this, or null
 * when there is none or this process is at it already.
 */
async function evaluateContract(ctx: DeliveryCtx, row: ContractRow): Promise<TrackedResponse | null> {
  const { storage } = ctx;
  const at = `${row.ownerGaii} ${row.key}`;
  if (inFlight.has(at)) return null;
  inFlight.add(at);
  try {
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt++) {
      const rec = await storage.getMemory(row.ownerGaii, row.key);
      const held = contractOf(rec);
      if (!rec || !held || !isDue(held)) return held;
      const c = structuredClone(held);
      const source = await bindToStore(storage, c, row.ownerGaii);
      if (!source) {
        logger.warn('tracked-response: a contract that names no message of the account storing it is skipped', { id: c.id, storedOwner: row.ownerGaii });
        return held;
      }
      const watched = await readWatched(storage, c.watch.key, c.ownerGaii);
      if (!watched || !conditionMet(watched.value, c.watch.condition)) return held;   // not yet — stay watching
      if (await pausedAccountSkip(storage, row.ownerGaii)) return held;   // the reconciler takes it when the account opens

      // Both modes: an approved draft is sent to the same peer as it stands.
      const result = await resultForPeer(ctx, c, watched);
      const body = renderTemplate(c, result);
      c.tracking.lastTriggeredAt = c.tracking.lastUpdatedAt = new Date().toISOString();
      if (c.response.mode === 'approve') {
        if (await draftReply(ctx, row, rec, c, body, result)) return c;
        continue;
      }
      // Auto: the claim, stored before the send so a crash or a second evaluation won't double-send.
      c.state = 'sent';
      if (!await storeOn(storage, rec, c)) continue;
      return await sendReply(ctx, row, c, body, source) ?? c;
    }
    logger.info('tracked-response: the record changed under every attempt; the next round takes it', { key: row.key });
    return null;
  } finally {
    inFlight.delete(at);
  }
}

/** Draft the suggested reply for the owner to approve or edit; nothing is sent. False when the contract changed meanwhile. */
async function draftReply(ctx: DeliveryCtx, row: ContractRow, rec: MemoryRecord, c: TrackedResponse, body: string, result: string): Promise<boolean> {
  const { storage } = ctx;
  // The draft carries its record, on the row and in the value the draft read returns, so a send of the
  // draft as it stands can attach it (aiprov D17); an edited draft is the owner's own words and attaches none.
  const aiProvenanceId = await stampReply(ctx, c, body);
  c.delivery.draftKey = draftKey(c.id);
  c.state = 'awaiting-approval';
  ledger(c, 'awaiting-approval');
  // The contract and its draft in one step: whoever reads the state finds the draft, and a contract that
  // changed or went meanwhile leaves none.
  const drafted = await storage.transaction(async () => {
    if (!await storeOn(storage, rec, c)) return false;
    await upsert(storage, row.ownerGaii, draftKey(c.id),
      { body, result, builtAt: c.tracking.lastTriggeredAt, ...(aiProvenanceId ? { aiProvenanceId } : {}) }, aiProvenanceId);
    return true;
  });
  if (!drafted) return false;
  await notify(storage, c.ownerGaii, {
    type: 'tracked_response_ready',
    title: 'Reply ready to send',
    body: `"${c.title}" — the linked work is done; a suggested reply is ready.`,
    link: `/v1/profile#inbox/${c.source.conversationId}`,
    i18n: { key: 'tracked_response_ready', vars: { title: c.title } },
  }).catch(err => { logger.warn('evaluateContract: notify best-effort', { error: String(err) }); });
  return true;
}

/** Send the reply of a contract this evaluation claimed, and store what came of it on the record as it is then. */
async function sendReply(ctx: DeliveryCtx, row: ContractRow, c: TrackedResponse, body: string, source: DirectMessageRecord): Promise<TrackedResponse | null> {
  // TARGET-058. This is an automated reply DELIVERED to a person, and it goes out with nobody
  // having read it — the owner wrote the template once and configured the trigger, which is not
  // the same as reading this message. So `humanInvolvement` stays `none` (stampReply above).
  const aiProvenanceId = await stampReply(ctx, c, body);
  // The node sends this, one reply to one message that arrived, on a rule the owner set up once. It is
  // not a send the owner makes, so it does not use up their message limit. More contracts on the same
  // message, and a reply to a message the owner sent, are sends of the owner's and count.
  const outsideLimit = source.direction === 'inbound' && automaticReplies(`${row.ownerGaii} ${source.id}`, 1).ok;
  const sent = await sendDirectMessage(ctx, {
    senderGhii: c.source.ownerGhii,
    recipientGhii: c.source.peerGhii,
    body,
    replyToId: c.source.messageId,
    aiProvenanceId,
    ...(outsideLimit ? { sendLimit: 'exempt' as const } : {}),
  });
  let answered = false;
  const after = await changeContract(ctx.storage, row, now => {
    // A cancel or an answer in person stored while the reply went is kept; the record still says that it went.
    const claimed = now.state === 'sent';
    answered = sent.ok && claimed;
    if (sent.ok) {
      now.delivery.sentMessageId = sent.message.id;
      now.delivery.sentAt = new Date().toISOString();
      now.tracking.lastError = null;
      if (claimed) now.state = 'replied';
      ledger(now, 'replied', { messageId: sent.message.id, status: sent.message.status });
    } else {
      now.tracking.attempts += 1;
      now.tracking.lastError = sent.code;
      if (claimed) now.state = 'error';
      ledger(now, 'reply-failed', { code: sent.code, attempts: now.tracking.attempts });
    }
  });
  if (answered) untrackKey(c.watch.key);
  return after;
}

/** Every stored contract of the node, a page at a time. */
async function* storedContracts(storage: Storage): AsyncGenerator<{ row: ContractRow; contract: TrackedResponse }> {
  let after: ContractRow | undefined;
  for (;;) {
    const { items } = await storage.listAllMemory({ prefix: CONTRACT_PREFIX, limit: SCAN_PAGE, ...(after ? { after } : {}) });
    for (const rec of items) {
      const contract = contractOf(rec);
      if (contract) yield { row: { ownerGaii: rec.ownerGaii, key: rec.key }, contract };
    }
    if (items.length < SCAN_PAGE) return;
    const last = items[items.length - 1]!;
    after = { ownerGaii: last.ownerGaii, key: last.key };
  }
}

/** Reactive entrypoint: a watched key was written — evaluate the active contracts watching it. */
export async function evaluateTrackedKey(ctx: DeliveryCtx, key: string): Promise<void> {
  const rows: ContractRow[] = [];
  for await (const { row, contract } of storedContracts(ctx.storage)) if (contract.watch?.key === key && isDue(contract)) rows.push(row);
  for (const row of rows) {
    try { await evaluateContract(ctx, row); }
    catch (err) { logger.warn(`tracked-response evaluate failed for ${row.key}: ${String((err as Error).message || err)}`); }
  }
}

/**
 * The contracts one round takes, MAX_PER_SCAN at most: the same number from each account, and what one
 * does not use goes to the others. Where an account's contracts start moves on from round to round, so
 * each has its turn (storage/retry-turns.ts), and one account's contracts that wait keep nobody else's.
 */
function rowsOfRound(waiting: ReadonlyMap<string, ContractRow[]>, round: number): ContractRow[] {
  const accounts = [...waiting.keys()].sort();
  const { first, skip } = retryTurn(accounts.length, round, MAX_PER_SCAN);
  const lists = accounts.slice(first, first + MAX_PER_SCAN).map(a => {
    const rows = waiting.get(a)!;
    const from = skip % rows.length;
    return [...rows.slice(from), ...rows.slice(0, from)];
  });
  const taken: ContractRow[] = [];
  for (let i = 0; taken.length < MAX_PER_SCAN && lists.some(l => l.length > i); i++) {
    for (const l of lists) if (l.length > i && taken.length < MAX_PER_SCAN) taken.push(l[i]!);
  }
  return taken;
}

/** Safety-net sweep: retrigger errored, missed (condition already true but never fired), or
 *  stale-in-flight contracts. `round` counts the rounds; without it, it follows from the clock. */
export async function reconcileTrackedResponses(ctx: DeliveryCtx, round = Math.floor(Date.now() / RECONCILE_INTERVAL_MS)): Promise<{ evaluated: number }> {
  const waiting = new Map<string, ContractRow[]>();
  for await (const { row, contract } of storedContracts(ctx.storage)) {
    if (!isPerson(row.ownerGaii) || (!isDue(contract) && !isStaleInFlight(contract))) continue;
    const rows = waiting.get(row.ownerGaii);
    if (rows) rows.push(row); else waiting.set(row.ownerGaii, [row]);
  }
  // Left out before the turns are given, so a paused account's contracts take none from the others.
  for (const owner of [...waiting.keys()]) if (await pausedAccountSkip(ctx.storage, owner)) waiting.delete(owner);
  let evaluated = 0;
  for (const row of rowsOfRound(waiting, round)) {
    try {
      // Recover a stale in-flight 'sent' marker (process died between marker + send result).
      await changeContract(ctx.storage, row, c => { if (!isStaleInFlight(c)) return UNCHANGED; c.state = 'watching'; });
      await evaluateContract(ctx, row);
      evaluated++;
    } catch (err) { logger.warn(`tracked-response reconcile failed for ${row.key}: ${String((err as Error).message || err)}`); }
  }
  return { evaluated };
}

/** Evaluate the caller's OWN due contracts now (manual trigger / test hook). */
export async function evaluateOwnerTrackedResponses(ctx: DeliveryCtx, ownerGaii: string): Promise<{ evaluated: number }> {
  const items = await ctx.storage.listMemory(ownerGaii, { prefix: CONTRACT_PREFIX });
  let evaluated = 0;
  for (const rec of items) {
    const c = contractOf(rec);
    if (!c || !isDue(c)) continue;
    try { await evaluateContract(ctx, { ownerGaii: rec.ownerGaii, key: rec.key }); evaluated++; }
    catch (err) { logger.warn(`tracked-response owner-eval failed for ${c.id}: ${String((err as Error).message || err)}`); }
  }
  return { evaluated };
}

// ── State ops ─────────────────────────────────────────────────────────────────
export async function getTrackedResponse(storage: Storage, ownerGaii: string, id: string): Promise<TrackedResponse | null> {
  const rec = await storage.getMemory(ownerGaii, contractKey(id));
  return (rec?.value as TrackedResponse) ?? null;
}

export async function listTrackedResponses(storage: Storage, ownerGaii: string, state?: TrackedResponseState): Promise<TrackedResponse[]> {
  // Under the contract prefix only: an account holds thousands of other records, and reading them all
  // to keep three was the Messages page's whole load time.
  const items = await storage.listMemory(ownerGaii, { prefix: CONTRACT_PREFIX });
  return items
    .map(i => i.value as TrackedResponse | null)
    .filter((c): c is TrackedResponse => !!c && c.type === 'tracked-response' && (!state || c.state === state))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

/** Mark a contract replied after the owner sent the (possibly edited) draft via the normal composer. */
export async function markReplied(storage: Storage, ownerGaii: string, id: string, sentMessageId?: string): Promise<TrackedResponse | null> {
  let wasActive = false;
  const c = await changeContract(storage, { ownerGaii, key: contractKey(id) }, now => {
    wasActive = isActive(now);
    now.state = 'replied';
    now.delivery.sentMessageId = sentMessageId || now.delivery.sentMessageId;
    now.delivery.sentAt = new Date().toISOString();
    ledger(now, 'replied', { messageId: now.delivery.sentMessageId, via: 'manual' });
  });
  if (c && wasActive) untrackKey(c.watch.key);
  return c;
}

export async function cancelTrackedResponse(storage: Storage, ownerGaii: string, id: string): Promise<TrackedResponse | null> {
  let wasActive = false;
  const c = await changeContract(storage, { ownerGaii, key: contractKey(id) }, now => {
    wasActive = isActive(now);
    now.state = 'cancelled';
    ledger(now, 'cancelled');
  });
  if (c && wasActive) untrackKey(c.watch.key);
  return c;
}

// ── Reconciler job ────────────────────────────────────────────────────────────
/** Periodic safety-net sweep (mirrors startMessageRetryJob — runs where `peers` is available). */
export function startTrackedResponseReconciler(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): ReturnType<typeof setInterval> {
  const ctx: DeliveryCtx = { config, storage, peers };
  // One node process per round (process-lease.ts), so a contract's reply is not sent by two at once.
  return setInterval(claimedSweep(storage, config, 'tracked-response', RECONCILE_INTERVAL_MS, () => {
    reconcileTrackedResponses(ctx).catch(err =>
      logger.error('tracked-response reconcile sweep failed', { error: (err as Error).message }));
  }), RECONCILE_INTERVAL_MS);
}

// ── Served spec (self-description for AIs) ──────────────────────────────────────
export const TRACKED_RESPONSE_SPEC = {
  type: 'tracked-response',
  version: 1,
  oneLine: 'An important inbox message owed a response once a linked follow-up has been completed.',
  doc: '/v1/specs/tracked-response-contract.md',
  rules: [
    'Never delete the source message — it is the reply target.',
    'Only watch.key + watch.condition drive firing; advance the watched record to fulfil.',
    'The reply carries response.inject.field from the watched value verbatim.',
    'A contract with delivery.sentMessageId already replied — never re-send.',
    'Any field may be edited as long as the shape is preserved and type stays tracked-response.',
  ],
  states: ['watching', 'sent', 'replied', 'awaiting-approval', 'error', 'cancelled'],
} as const;
