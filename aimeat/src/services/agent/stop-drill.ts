/**
 * @file src/services/agent/stop-drill.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The end of a real drill. A drill stops a reach for an agreed time (./stop-all.ts);
 *   when that time is over the node starts the reach again, which whoever started the drill
 *   approved in advance.
 *
 *   HOW IT IS FOUND. Every process holds the stop state in memory (./stop-rules.ts), so a timer
 *   reads it without a query, every DRILL_TICK_MS. When a drill's `until` has passed, startReach
 *   takes the stop out of the stored state on its version: of several processes one finds it and
 *   restores, the others find nothing. A node that was down when the time passed restores at its
 *   first tick after the start.
 * @structure startAgentStop(deps) · endDueDrills(deps, now?)
 * @usage const stop = await startAgentStop({ storage, config });   // once, at boot
 * @version-history
 *   2026-12-24 — A drill may be started by an agent too (./stop-all.ts); wording only (security review, item 50.5c).
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import { ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { stopStateNow, type ReachStop } from '../agent-record/stop-rules.js';
import { loadStopState, watchStopState } from './stop-state.js';
import { startReach, type StopAllDeps, type StopCaller } from './stop-all.js';
import type { StopReach } from './stop-report.js';

const DRILL_TICK_MS = 5_000;

/** End every drill whose agreed time is over. Returns how many ended here. */
export async function endDueDrills(deps: StopAllDeps, now: number = Date.now()): Promise<number> {
  const state = stopStateNow();
  const due: Array<{ reach: StopReach; key: string; stop: ReachStop }> = [];
  const isDue = (s: ReachStop | null | undefined): s is ReachStop => !!s?.until && Date.parse(s.until) <= now;
  if (isDue(state.node)) due.push({ reach: 'node', key: '', stop: state.node });
  for (const [id, s] of Object.entries(state.places)) if (isDue(s)) due.push({ reach: 'place', key: id, stop: s });
  for (const [owner, s] of Object.entries(state.owners)) if (isDue(s)) due.push({ reach: 'own', key: owner, stop: s });
  let ended = 0;
  for (const d of due) {
    // The caller of the restore is who started the drill and approved its end.
    const caller: StopCaller = {
      principal: d.stop.by, owner: d.reach === 'own' ? d.key : localAccountName(ownerGhiiOf(d.stop.by)), inPerson: false, operator: false,
    };
    try {
      const out = await startReach(deps, caller, { reach: d.reach, ...(d.reach === 'place' ? { organismId: d.key } : {}) }, 'drill_end');
      if (out.ok && out.changed) ended++;
    } catch (err) {
      logger.warn('agent stop: a drill could not be ended; it is tried again at the next tick', { reach: d.reach, error: String(err) });
    }
  }
  return ended;
}

/**
 * Read the stop state, follow its changes from the other processes, and end drills at their time.
 * Returns the function that stops all three (a test, a stopping node).
 */
export async function startAgentStop(deps: StopAllDeps): Promise<() => void> {
  await loadStopState(deps);
  const unwatch = watchStopState(deps);
  let running = false;
  // process-local: every process runs this tick; ending a drill is a conditional write, so the first process ends it and the others find it ended.
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void endDueDrills(deps).catch(err => logger.warn('agent stop: the drill tick failed', { error: String(err) })).finally(() => { running = false; });
  }, DRILL_TICK_MS);
  timer.unref?.();
  return () => { clearInterval(timer); unwatch(); };
}
