/**
 * @file src/services/usage-watch-record/steps-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the usage watch's steps are kept: one record, `security.watch.steps`, under
 *   the node's own security account, written on its version (services/record-cas.ts), and a copy in
 *   each process's memory that the request guard reads without waiting (middleware/usage-watch-guard.ts).
 *
 *   SEVERAL PROCESSES. A process that writes a step holds the new list at once; every other process
 *   reads the record again within five seconds. A step that ended stays in the record thirty days, as
 *   the record of what was done (E7), then goes. The record keeps at most MAX_STEPS steps: marks make
 *   room first, then proposals, then steps that ended, and never a step that holds or one whose person
 *   still waits for a held-back notice. The step being written goes only when none of those can.
 * @structure STEPS_KEY · MAX_STEPS · startStepsSync · stopStepsSync · readSteps · writeSteps · cachedSteps ·
 *   holds · personOf · holdingSteps · noticeHeldBack · stopperOf · stopStepOn
 * @version-history
 *   v1.1.2 — 2026-12-23 — An ended step on a network, which has no person to tell, makes room too
 *     (change-prover, security review portion 49).
 *   v1.1.1 — 2026-12-23 — A step written into a record full of ended steps takes the place of the oldest
 *     (change-prover, security review portion 49).
 *   v1.1.0 — 2026-12-23 — A full record drops no step that holds (F-b2fa4dd853); stopStepOn answers which stop
 *     step holds an agent, for its start; noticeHeldBack answers whether a person's notice still waits
 *     (F-b9b4088500; security review portion 49).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 */
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { securityOwner } from '../security-incident.js';
import type { WatchStep } from './types.js';

export const STEPS_KEY = 'security.watch.steps';
const SYNC_MS = 5000;
const KEEP_ENDED_DAYS = 30;
export const MAX_STEPS = 1000;

const parse = (v: unknown): WatchStep[] => {
  const steps = (v as { steps?: unknown } | null)?.steps;
  return Array.isArray(steps) ? steps as WatchStep[] : [];
};

// process-local: the steps as this process last read or wrote them; refreshed every SYNC_MS.
let cache: WatchStep[] = [];
// process-local: nothing; each process runs its own refresh.
let timer: ReturnType<typeof setInterval> | null = null;
// process-local: every process binds the same storage at boot.
let bound: { storage: Storage; nodeId: string } | null = null;
// process-local: the expiry sweep this process runs after each read; the record's version decides who acts.
const onRefresh = new Set<(steps: WatchStep[]) => void>();

async function refresh(): Promise<void> {
  if (!bound) return;
  try {
    const rec = await bound.storage.getMemory(securityOwner(bound.nodeId), STEPS_KEY);
    cache = parse(rec?.value);
    for (const fn of onRefresh) fn(cache);
  } catch (err) {
    logger.warn('usage-watch: the steps could not be read; the last known list holds', { error: String(err) });
  }
}

/** Read the steps now and every five seconds; `each` runs after every read (the expiry sweep). */
export function startStepsSync(storage: Storage, nodeId: string, each?: (steps: WatchStep[]) => void): void {
  bound = { storage, nodeId };
  if (each) onRefresh.add(each);
  void refresh();
  if (timer) return;
  // process-local: each process reads the record again every five seconds, so a step taken in another holds here too.
  timer = setInterval(() => { void refresh(); }, SYNC_MS);
  timer.unref?.();
}

export function stopStepsSync(): void {
  if (timer) { clearInterval(timer); timer = null; }
  onRefresh.clear();
}

/** Whether a step holds someone now. A mark holds nobody. */
export const holds = (s: WatchStep, now = Date.now()): boolean => s.status === 'active' && s.kind !== 'mark' && (!s.until || Date.parse(s.until) > now);

/** The person a step is told to: the one whose account it holds. Empty for a mark and for a network. */
export function personOf(s: WatchStep): string {
  if (s.kind === 'mark' || s.kind === 'block_source' && !s.target.account) return '';
  return s.target.account || (s.target.actor ? ownerGhiiOf(s.target.actor) : '');
}

/** What goes first when the list is full: a mark, then a step that never held, then one that ended. Null: never. */
function dropOrder(s: WatchStep): number | null {
  if (s.kind === 'mark') return 0;
  if (!s.activated_at || s.status === 'proposed') return 1;
  // An ended step whose person has not been told yet is still needed for the notice (steps.ts sweepSteps).
  // Nothing marks the notice of a step without a person as sent.
  const waits = !!personOf(s) && !!s.notify_after && !s.notified_at;
  return s.status === 'active' || waits ? null : 2;
}
/** The order of a step this write adds: after every other step that can go. */
const NEW_STEP = 3;

/**
 * Keep the record from growing: ended steps go after thirty days, and the list holds 1000. A visitor's
 * requests decide how many findings there are, so what a finding adds by itself makes room first, the
 * oldest first, and a step that is active never goes (F-b2fa4dd853). When nothing else can go, the step
 * this write adds (not in `before`) goes; its writer reads that from the answer and says it.
 */
function pruned(steps: WatchStep[], before: readonly WatchStep[], now: number): WatchStep[] {
  const cutoff = now - KEEP_ENDED_DAYS * 86_400_000;
  const kept = steps.filter(s => !(s.ended_at && Date.parse(s.ended_at) < cutoff));
  if (kept.length <= MAX_STEPS) return kept;
  const had = new Set(before.map(s => s.id));
  const free = kept.map(s => ({ s, order: had.has(s.id) ? dropOrder(s) : NEW_STEP })).filter((x): x is { s: WatchStep; order: number } => x.order !== null)
    .sort((a, b) => a.order - b.order || (a.s.ended_at ?? a.s.created_at).localeCompare(b.s.ended_at ?? b.s.created_at));
  const drop = new Set(free.slice(0, kept.length - MAX_STEPS).map(x => x.s.id));
  return kept.filter(s => !drop.has(s.id));
}

/** The steps from the record (not the cache), for a reader that must see the latest. */
export async function readSteps(storage: Storage, nodeId: string): Promise<WatchStep[]> {
  const rec = await storage.getMemory(securityOwner(nodeId), STEPS_KEY);
  return parse(rec?.value);
}

/**
 * Change the steps on the record's version. `mutate` answers the new list, or UNCHANGED. The cache
 * takes the written list at once, and the Security page hears of it.
 */
export async function writeSteps(
  storage: Storage, nodeId: string,
  mutate: (cur: WatchStep[]) => WatchStep[] | typeof UNCHANGED,
): Promise<WatchStep[]> {
  let changed = false;
  let removed = 0;
  const out = await updateRecord(storage, securityOwner(nodeId), STEPS_KEY, v => ({ steps: parse(v) }), cur => {
    const next = mutate(cur.steps);
    if (next === UNCHANGED) return UNCHANGED;
    changed = true;
    const kept = pruned(next, cur.steps, Date.now());
    removed = next.length - kept.length;
    return { steps: kept };
  }, { tag: 'usage-watch' });
  const steps = out.steps;
  cache = steps;
  if (changed && removed) logger.info('usage-watch: old steps left the record', { removed, kept: steps.length });
  if (changed) emitChange('usage-watch');
  return steps;
}

/** The steps as this process holds them now. */
export function cachedSteps(): readonly WatchStep[] {
  return cache;
}

/** The steps that hold now: active, and not past their end. */
export function holdingSteps(now = Date.now()): WatchStep[] {
  return cache.filter(s => s.status === 'active' && (!s.until || Date.parse(s.until) > now));
}

/** Whether an operator holds a notice back from this person now, about their account or an agent of theirs. */
export function noticeHeldBack(principal: string, now = Date.now()): boolean {
  const person = ownerGhiiOf(principal);
  return cache.some(s => !s.notified_at && !!s.notify_after && Date.parse(s.notify_after) > now
    && (s.target.account === person || (!!s.target.actor && ownerGhiiOf(s.target.actor) === person)));
}

/** Whom an agent's record names as the one who stopped it for a step: the operator, or the watch itself. */
export const stopperOf = (nodeId: string, by: string): string => (by === 'watch' ? `usage-watch@${nodeId}` : by);

/** The step that holds this agent stopped now, read from the record, or null. */
export async function stopStepOn(storage: Storage, nodeId: string, gaii: string): Promise<WatchStep | null> {
  const now = Date.now();
  return (await readSteps(storage, nodeId)).find(s => s.kind === 'stop_agent' && s.target.actor === gaii && holds(s, now)) ?? null;
}

/** Test seam: forget the cached list. */
export function resetStepsCacheForTest(): void {
  cache = [];
}
