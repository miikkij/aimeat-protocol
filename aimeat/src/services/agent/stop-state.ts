/**
 * @file src/services/agent/stop-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored state behind the stops that reach wider than one agent: the node's stop,
 *   each stopped place and each owner's stop-all in force (the types and what each means are in
 *   ./stop-rules.ts). ONE memory record under the node's security owner, key `agents.stop-state`,
 *   written with compare-and-set, so two people pressing at once do not lose each other's stop and
 *   two processes restoring one drill do it once.
 *
 *   EVERY PROCESS ANSWERS FROM THE SAME RECORD. loadStopState reads it and binds it for the
 *   synchronous readers (isStopped, placeStopOf). changeStopState writes, binds here and emits the
 *   change domain `agent-stop`, which reaches the node's other processes over the event bus;
 *   watchStopState makes a process read the record again when that event arrives, and tells the open
 *   pages (the same domain is the live-update signal of the three page sections).
 *
 *   WHY NOT A TABLE. The state is three small maps that are read on every start decision and written
 *   a few times a year. One record that every process holds in memory answers the reads without a
 *   query, and storage on both backends stays as it is.
 * @structure loadStopState(deps) · changeStopState(deps, mutate) · watchStopState(deps) · STOP_STATE_KEY · STOP_DOMAIN
 * @usage
 *   await loadStopState({ storage, config });                 // once, at boot
 *   const state = await changeStopState({ storage, config }, cur => ({ ...cur, node: stop }));
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { securityOwner } from '../security-incident.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { emitChange, onChangeEvent, offChangeEvent, type ChangeEvent } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { bindStopState, stopStateNow, NO_STOPS, type StopState, type ReachStop, type NodeStop, type OwnStop } from '../agent-record/stop-rules.js';

export const STOP_STATE_KEY = 'agents.stop-state';
/** The change domain: the other processes re-read the record on it, and the pages fetch again. */
export const STOP_DOMAIN = 'agent-stop';

export interface StopStateDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> }

const text = (v: unknown): string => typeof v === 'string' ? v : '';
const list = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function reachStop(v: unknown): ReachStop | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (!text(o.at) || !text(o.by)) return null;
  return { at: text(o.at), by: text(o.by), incident: text(o.incident), ...(text(o.until) ? { until: text(o.until) } : {}) };
}

/** The record as stored, read defensively: anything that is not a stop is no stop. */
export function parseStopState(value: unknown): StopState {
  if (!value || typeof value !== 'object') return { node: null, places: {}, owners: {} };
  const v = value as Record<string, unknown>;
  const nodeBase = reachStop(v.node);
  const node: NodeStop | null = nodeBase ? { ...nodeBase, except: list((v.node as Record<string, unknown>).except) } : null;
  const places: Record<string, ReachStop> = {};
  for (const [id, raw] of Object.entries((v.places ?? {}) as Record<string, unknown>)) {
    const stop = reachStop(raw);
    if (stop) places[id] = stop;
  }
  const owners: Record<string, OwnStop> = {};
  for (const [name, raw] of Object.entries((v.owners ?? {}) as Record<string, unknown>)) {
    const stop = reachStop(raw);
    if (stop) owners[name] = { ...stop, agents: list((raw as Record<string, unknown>).agents) };
  }
  return { node, places, owners };
}

/**
 * Read the record and bind it for this process. A failed read is logged and keeps what was bound:
 * a stop in force stays in force, and the next change event reads again.
 */
export async function loadStopState(deps: StopStateDeps): Promise<StopState> {
  try {
    const rec = await deps.storage.getMemory(securityOwner(deps.config.nodeId), STOP_STATE_KEY);
    const state = rec ? parseStopState(rec.value) : NO_STOPS;
    bindStopState(state);
    return state;
  } catch (err) {
    logger.warn('agent stop: the stop state could not be read; the last one read stays in force', { error: String(err) });
    return stopStateNow();
  }
}

/**
 * Change the record on its version. `mutate` may run more than once and answers UNCHANGED to write
 * nothing. Returns the state as stored, bound here and announced to the other processes and pages.
 */
export async function changeStopState(
  deps: StopStateDeps, mutate: (cur: StopState) => StopState | typeof UNCHANGED,
): Promise<StopState> {
  const next = await updateRecord<StopState>(
    deps.storage, securityOwner(deps.config.nodeId), STOP_STATE_KEY, parseStopState, mutate,
    { tag: 'security', visibility: 'private' },
  );
  bindStopState(next);
  emitChange(STOP_DOMAIN);
  return next;
}

/** Re-read the record when any process announces a change. Returns the function that stops listening. */
export function watchStopState(deps: StopStateDeps): () => void {
  const handler = (evt: ChangeEvent): void => {
    if (evt.domain !== STOP_DOMAIN) return;
    void loadStopState(deps);
  };
  onChangeEvent(handler);
  return () => offChangeEvent(handler);
}
