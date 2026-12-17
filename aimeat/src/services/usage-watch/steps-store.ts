/**
 * @file src/services/usage-watch/steps-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the usage watch's steps are kept: one record, `security.watch.steps`, under
 *   the node's own security account, written on its version (services/record-cas.ts), and a copy in
 *   each process's memory that the request guard reads without waiting (middleware/usage-watch-guard.ts).
 *
 *   SEVERAL PROCESSES. A process that writes a step holds the new list at once; every other process
 *   reads the record again within five seconds. A step that ended stays in the record thirty days, as
 *   the record of what was done (E7), then goes; at most 1000 steps are kept, the oldest ended first.
 * @structure STEPS_KEY · startStepsSync · stopStepsSync · readSteps · writeSteps · cachedSteps · holdingSteps
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { securityOwner } from '../security-incident.js';
import type { WatchStep } from './types.js';

export const STEPS_KEY = 'security.watch.steps';
const SYNC_MS = 5000;
const KEEP_ENDED_DAYS = 30;
const MAX_STEPS = 1000;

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

/** Keep the record from growing: ended steps go after thirty days, and the list holds 1000. */
function pruned(steps: WatchStep[], now: number): WatchStep[] {
  const cutoff = now - KEEP_ENDED_DAYS * 86_400_000;
  const kept = steps.filter(s => !(s.ended_at && Date.parse(s.ended_at) < cutoff));
  if (kept.length <= MAX_STEPS) return kept;
  const ended = kept.filter(s => s.ended_at).sort((a, b) => (a.ended_at ?? '').localeCompare(b.ended_at ?? ''));
  const drop = new Set(ended.slice(0, kept.length - MAX_STEPS).map(s => s.id));
  return kept.filter(s => !drop.has(s.id)).slice(-MAX_STEPS);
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
  const out = await updateRecord(storage, securityOwner(nodeId), STEPS_KEY, v => ({ steps: parse(v) }), cur => {
    const next = mutate(cur.steps);
    if (next === UNCHANGED) return UNCHANGED;
    changed = true;
    return { steps: pruned(next, Date.now()) };
  }, { tag: 'usage-watch' });
  const steps = out.steps;
  cache = steps;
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

/** Test seam: forget the cached list. */
export function resetStepsCacheForTest(): void {
  cache = [];
}
