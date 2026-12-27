/**
 * @file telemetry-buffer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description In-memory accumulator for high-frequency agent signals (raw telemetry
 *   events, telemetry-derived activity counters, and heartbeat lastSeen timestamps),
 *   flushed to storage on a fixed interval instead of per request. This decouples the
 *   write rate from the agent signal rate: N agents reporting K events/sec produce at
 *   most one getAgent + one updateAgent + a handful of recordActivity upserts per agent
 *   per flush window, and ZERO unbounded raw-event rows.
 *
 *   Design rationale: the raw `telemetry_events` table was append-only with no retention
 *   and was never read for business logic (only ad-hoc dashboard listing, an onboarding
 *   existence check, and a 7-day continuity score derivable from agent_activity). With
 *   48+ agents streaming telemetry it dominated DB memory/CPU. We keep only a bounded
 *   in-memory ring per agent for the dashboard list; the refined agent_activity time
 *   series and embedded activityStats remain the persisted source of truth.
 * @structure
 *   - initTelemetryBuffer(storage)   -- wire storage + start the flush interval
 *   - shutdownTelemetryBuffer()      -- stop the interval + final flush (graceful exit)
 *   - pushTelemetry(event)           -- buffer a raw event in the per-agent ring (no DB)
 *   - recordTelemetryActivity(...)   -- accumulate telemetry_events/tokens/ai_calls deltas
 *   - markAgentSeen(gaii, iso)       -- accumulate a heartbeat lastSeen (no DB)
 *   - listTelemetryBuffered(...)     -- read the ring for GET /telemetry
 *   - bufferedTelemetryCount(gaii)   -- existence check for onboarding validation
 *   - flushTelemetryBuffer()         -- write accumulated deltas to storage
 *   - holdTelemetryForErasure(a)     -- an account erasure: drop its agents' signals, keep none until released
 * @usage
 *   import { pushTelemetry, recordTelemetryActivity } from './telemetry-buffer.js';
 * @version-history
 *   2026-12-26 -- The events kept in memory have a size limit: one event's data over 32 kB is kept with
 *     its figures and short texts, and all events together take at most 32 MB, the agent that holds the
 *     most giving way first. No report is refused, and activity and usage are counted from the whole
 *     report as before (security review portions 62 and 67, F-f105b0c79f and F-6b8ceb1907).
 *   v1.1.0 -- 2026-11-14 -- holdTelemetryForErasure: before the erasure cascade, the account's agents'
 *     waiting signals are dropped and a flush in progress answers, and none of their signals is kept
 *     until it ends. A flush that had taken an agent's counts before the cascade stored its activity
 *     rows after it (register finding f-2026-11-13-write-buffers-and-erasure).
 *   v1.0.0 -- 2026-06-21 -- Initial: move per-request telemetry + heartbeat writes to a
 *                            60s batched flush; stop persisting raw telemetry_events rows.
 */
import type { Storage, TelemetryEvent, AgentActivityStats } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';

/** Flush cadence. Dashboards reading agent_activity / lastSeen are at most this stale. */
const FLUSH_INTERVAL_MS = 60_000;
/** Bounded ring size per agent for the dashboard telemetry list. Older events drop. */
const MAX_RING_PER_AGENT = 200;
/** The largest `data` one event is kept with whole, as JSON. An ordinary event is under one kilobyte. */
export const MAX_EVENT_DATA_BYTES = 32 * 1024;
/** What all events may take together, as JSON: the full lists of over a hundred agents with one-kilobyte events. */
export const MAX_KEPT_BYTES = 32 * 1024 * 1024;
/** What an event takes beside its data: its ids, its type and its time. */
const EVENT_OVERHEAD_BYTES = 300;
/** What figuresOf keeps of a report over the limit: this many fields, with names and texts up to this length. */
const MAX_FIGURES = 50;
const SHORT_TEXT = 200;

/** One agent's events, the bytes of each, and their sum. */
interface AgentRing { events: TelemetryEvent[]; sizes: number[]; bytes: number }

interface StatsDelta { tokens: number; aiCalls: number }

let storageRef: Storage | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let flushing = false;

/** Bounded per-agent ring of recent raw telemetry events (newest pushed last). */
const ring = new Map<string, AgentRing>();
/** The bytes of every ring together, as pushTelemetry counts them. */
// process-local: the size of this process's own rings; a second process has its own events and its own limit
let keptBytes = 0;
/** Summed activity deltas keyed `${gaii}\0${date}\0${hour}\0${metric}`. */
let activityDeltas = new Map<string, number>();
/** Summed telemetry-derived activityStats deltas, per agent. */
let statsDeltas = new Map<string, StatsDelta>();
/** Latest heartbeat timestamp per agent (overwrite — only the newest matters). */
let lastSeen = new Map<string, string>();
/** The accounts whose erasure runs now, whose agents' signals are not kept, and the flush in
 *  progress an erasure waits for (holdTelemetryForErasure). */
const erasing = new ErasureHolds();

/**
 * Push a raw telemetry event into the bounded per-agent ring. No DB write. An event whose data is
 * over MAX_EVENT_DATA_BYTES is kept with its figures and short texts only; when all events together
 * pass MAX_KEPT_BYTES, the oldest event of the agent that holds the most goes first, so a busy agent
 * never empties another's list. What is counted from an event is counted by the caller, from the
 * whole of it (recordTelemetryActivity, services/usage-metering/metering.ts).
 */
export function pushTelemetry(event: TelemetryEvent): void {
  if (erasing.covers(event.agentGaii)) return;
  let kept = ring.get(event.agentGaii);
  if (!kept) {
    kept = { events: [], sizes: [], bytes: 0 };
    ring.set(event.agentGaii, kept);
  }
  let data = event.data;
  let size = jsonBytes(data);
  if (size > MAX_EVENT_DATA_BYTES) {
    data = figuresOf(data);
    size = jsonBytes(data);
  }
  kept.events.push(data === event.data ? event : { ...event, data });
  kept.sizes.push(size + EVENT_OVERHEAD_BYTES);
  kept.bytes += size + EVENT_OVERHEAD_BYTES;
  keptBytes += size + EVENT_OVERHEAD_BYTES;
  while (kept.events.length > MAX_RING_PER_AGENT) dropOldest(kept);
  while (keptBytes > MAX_KEPT_BYTES) {
    let largest = kept;
    for (const other of ring.values()) if (other.bytes > largest.bytes) largest = other;
    if (largest.events.length === 0) break; // nothing is left to drop
    dropOldest(largest);
  }
}

const jsonBytes = (data: Record<string, unknown>): number => Buffer.byteLength(JSON.stringify(data));

function dropOldest(kept: AgentRing): void {
  kept.events.shift();
  const size = kept.sizes.shift() ?? 0;
  kept.bytes -= size;
  keptBytes -= size;
}

/** The figures, yes-or-no values and short texts at the top level of a report too large to keep whole. */
function figuresOf(data: Record<string, unknown>): Record<string, unknown> {
  const short = Object.entries(data).filter(([key, value]) => key.length <= SHORT_TEXT
    && (typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value.length <= SHORT_TEXT)));
  return { ...Object.fromEntries(short.slice(0, MAX_FIGURES)), data_truncated: true };
}

/** How many bytes the events kept now take, for a test and a memory figure. */
export function keptTelemetryBytes(): number { return keptBytes; }

function addActivityDelta(gaii: string, date: string, hour: number, metric: string, value: number): void {
  const key = `${gaii}\0${date}\0${hour}\0${metric}`;
  activityDeltas.set(key, (activityDeltas.get(key) ?? 0) + value);
}

/**
 * Accumulate the activity counters a telemetry event implies. Mirrors the former
 * synchronous recordTelemetryEvent: always bumps 'telemetry_events'; for llm_call with
 * token data also accumulates 'tokens_used'/'ai_calls' and the embedded activityStats
 * deltas. All accumulation is in-memory; the flush performs the actual storage writes.
 *
 * Tolerant about field names: agents send { tokens_in, tokens_out } or { tokens_used }.
 */
export function recordTelemetryActivity(gaii: string, event: { type: string; data: Record<string, unknown> }): void {
  // An agent of an account being erased: the cascade deletes its activity, so none is started again.
  if (erasing.covers(gaii)) return;
  const now = new Date();
  const date = now.toISOString().split('T')[0];
  const hour = now.getUTCHours();

  addActivityDelta(gaii, date, hour, 'telemetry_events', 1);

  if (event.type !== 'llm_call') return;

  const num = (v: unknown): number => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
  const tokensIn = num(event.data.tokens_in);
  const tokensOut = num(event.data.tokens_out);
  const tokensUsedExplicit = num(event.data.tokens_used);
  const totalTokens = tokensUsedExplicit > 0 ? tokensUsedExplicit : tokensIn + tokensOut;

  if (totalTokens > 0) {
    addActivityDelta(gaii, date, hour, 'tokens_used', totalTokens);
  }
  addActivityDelta(gaii, date, hour, 'ai_calls', 1);

  const sd = statsDeltas.get(gaii) ?? { tokens: 0, aiCalls: 0 };
  sd.tokens += totalTokens;
  sd.aiCalls += 1;
  statsDeltas.set(gaii, sd);
}

/** Record a heartbeat. Only the newest timestamp per agent is kept. No DB write. */
export function markAgentSeen(gaii: string, iso: string): void {
  if (erasing.covers(gaii)) return;
  lastSeen.set(gaii, iso);
}

/**
 * Read the per-agent ring for GET /telemetry. Matches the former storage.listTelemetry
 * semantics: `since` is a strict lower bound on createdAt, optional exact type filter,
 * newest-first, capped at limit.
 */
export function listTelemetryBuffered(
  gaii: string,
  opts: { since?: string; type?: string; limit?: number },
): TelemetryEvent[] {
  const events = ring.get(gaii)?.events ?? [];
  const limit = opts.limit ?? 50;
  return events
    .filter(e => (opts.since ? e.createdAt > opts.since : true))
    .filter(e => (opts.type ? e.type === opts.type : true))
    .slice()
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .slice(0, limit);
}

/** Number of buffered events for an agent (onboarding existence check). */
export function bufferedTelemetryCount(gaii: string): number {
  return ring.get(gaii)?.events.length ?? 0;
}

/** Drop all in-memory state for a deleted agent (called from agent deletion paths). */
export function evictAgentTelemetry(gaii: string): void {
  keptBytes -= ring.get(gaii)?.bytes ?? 0;
  ring.delete(gaii);
  statsDeltas.delete(gaii);
  lastSeen.delete(gaii);
  for (const key of activityDeltas.keys()) {
    if (key.startsWith(`${gaii}\0`)) activityDeltas.delete(key);
  }
}

/**
 * Write all accumulated deltas to storage. Snapshot-and-clear up front so events arriving
 * mid-flush accumulate for the next window (at-most-once: a transient storage error drops
 * that window's delta rather than risking a double count). Best-effort by design — the
 * caller accepts up to one flush window of metric loss on crash.
 */
export async function flushTelemetryBuffer(): Promise<void> {
  if (!storageRef || flushing) return;
  flushing = true;
  const storage = storageRef;

  const deltas = activityDeltas; activityDeltas = new Map();
  const stats = statsDeltas; statsDeltas = new Map();
  const seen = lastSeen; lastSeen = new Map();

  let wrote = false;
  try {
    // 1. Refined activity time series (upsert-increment per agent/date/hour/metric).
    for (const [key, value] of deltas) {
      const [agentGaii, date, hourStr, metric] = key.split('\0');
      // Taken before an erasure began and reached after it: the erased account's agent gets no row back.
      if (erasing.covers(agentGaii)) continue;
      try {
        await erasing.track(storage.recordActivity({ agentGaii, date, hour: Number(hourStr), metric, value }));
        wrote = true;
      } catch (err) {
        logger.warn('telemetry flush: recordActivity failed', { key, error: String(err) });
      }
    }

    // 2. Per-agent patch: heartbeat lastSeen + embedded activityStats token/call deltas.
    //    One getAgent (only when stats need merging) + one updateAgent per agent.
    const agents = new Set<string>([...seen.keys(), ...stats.keys()]);
    for (const gaii of agents) {
      if (erasing.covers(gaii)) continue;
      try {
        const patch: { lastSeen?: string; activityStats?: AgentActivityStats } = {};
        if (seen.has(gaii)) patch.lastSeen = seen.get(gaii);

        const sd = stats.get(gaii);
        if (sd && (sd.tokens > 0 || sd.aiCalls > 0)) {
          const agent = await storage.getAgent(gaii);
          if (!agent) continue; // agent deleted mid-window — drop its deltas
          const ex = agent.activityStats;
          patch.activityStats = {
            tasksCompleted: ex?.tasksCompleted ?? 0,
            tasksFailed: ex?.tasksFailed ?? 0,
            tokensUsed30d: (ex?.tokensUsed30d ?? 0) + sd.tokens,
            aiCalls30d: (ex?.aiCalls30d ?? 0) + sd.aiCalls,
            successRate: ex?.successRate ?? 0,
            lastTaskAt: ex?.lastTaskAt,
            extensionsCreated: ex?.extensionsCreated ?? 0,
            appsPublished: ex?.appsPublished ?? 0,
          };
        }

        if (patch.lastSeen !== undefined || patch.activityStats !== undefined) {
          await erasing.track(storage.updateAgent(gaii, patch));
          wrote = true;
        }
      } catch (err) {
        logger.warn('telemetry flush: agent patch failed', { gaii, error: String(err) });
      }
    }
  } finally {
    flushing = false;
  }

  // One coalesced SSE nudge per flush instead of one per request.
  if (wrote) emitChange('agents');
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no signal of the account's
 * agents is kept from now on, a write of the flush in progress answers first so the cascade deletes
 * what it stored, the rest of that flush skips them, and their waiting signals are dropped.
 * evictAgentTelemetry does the last part for one agent; this does it for every agent of the
 * account, the ones the cascade removes too. The returned function ends the hold, after the cascade.
 */
export async function holdTelemetryForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  await erasing.writesSettled();
  for (const gaii of [...ring.keys(), ...statsDeltas.keys(), ...lastSeen.keys()]) {
    if (ErasureHolds.isOf(gaii, account)) evictAgentTelemetry(gaii);
  }
  for (const key of [...activityDeltas.keys()]) {
    if (ErasureHolds.isOf(key.split('\0')[0], account)) activityDeltas.delete(key);
  }
  return release;
}

/** Wire storage and start the flush interval. Idempotent. */
export function initTelemetryBuffer(storage: Storage): void {
  storageRef = storage;
  if (flushTimer) return;
  flushTimer = setInterval(() => { void flushTelemetryBuffer(); }, FLUSH_INTERVAL_MS);
  // Don't keep the process alive solely for the flush timer (matters for in-process tests).
  flushTimer.unref?.();
}

/** Stop the interval and perform one final flush. Called from graceful shutdown. */
export async function shutdownTelemetryBuffer(): Promise<void> {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  await flushTelemetryBuffer();
}
