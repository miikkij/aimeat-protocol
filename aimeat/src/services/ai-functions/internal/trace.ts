/**
 * @file src/services/ai-functions/internal/trace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The short-lived trace of an AI function's runs (spec doc-mxjp18xajruw section 18): for
 *   each run, when, who called, who paid, the version, the provider kind and the model, the place the
 *   data went (compliance.ts regionOfCall), the NAMES of the input fields sent (never their content),
 *   the cost, and whether the cache answered or the content check held it.
 *
 *   ONE RECORD PER FUNCTION, in its owner's service namespace under `aifn-trace.<name>`: the newest
 *   TRACE_MAX runs of the last TRACE_DAYS days, older ones dropped at each write, so a busy function
 *   keeps one key and a quiet one ends with its last run (the record's TTL). It is the owner's: the
 *   owner sees who, when, how many and what it cost, never the caller's input or result (section 14).
 *   The computed half of the data map reads it (functionFacts), and so do the findings.
 * @structure TraceRun · recordRun · readRuns · placesOf · findingFacts · placeOfAnswer · forgetCaller · removeRunsOf
 * @version-history
 *   2026-12-22 — findingFacts: the card and the register ask the findings of the same facts (security review portion 33, C5).
 *   2026-12-22 — `dryRun`: a dry run the owner paid for leaves its line (security review portion 33, F-f7910e3471).
 *   2026-12-22 — ERASED_CALLER, which a run whose caller was erased while it ran also writes.
 *   v1.1.0 — 2026-12-12 — Runs that end at the same moment each land (jittered rounds); an erased caller is forgotten (change-prover, phase 4).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 4).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, CapabilityRecord } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { serviceRecords } from '../../service-records.js';
import { regionOfCall, sharedOutside } from '../../ai-functions-record/compliance.js';

export const TRACE_MAX = 200;
export const TRACE_DAYS = 30;
/** The caller of a run whose account was erased. */
export const ERASED_CALLER = 'erased';

export interface TraceRun {
  at: string;
  /** The identity that called (the caller's account or agent), as the owner sees it. */
  caller: string;
  payer: 'caller' | 'owner' | 'node' | 'buyer';
  version: string;
  /** The body kind, or the provider kind of a prompt's model call. */
  body: string;
  providerType?: string;
  model?: string;
  /** Where the data went (compliance.ts regionOfCall). */
  place: string;
  fields: string[];
  costUsd: number;
  cached?: boolean;
  /** The content check held the run before any model call. */
  held?: boolean;
  /** A development run that somebody outside the owner's side made and the owner paid for. */
  dryRun?: boolean;
}

interface TraceRecord { runs: TraceRun[] }

const records = (storage: Storage) => serviceRecords<TraceRecord>(storage, 'aifn-trace.', {
  parse: v => (v && typeof v === 'object' && Array.isArray((v as TraceRecord).runs) ? v as TraceRecord : null),
});

const fresh = (runs: TraceRun[], now: number) => runs.filter(r => now - Date.parse(r.at) <= TRACE_DAYS * 86_400_000);

/** Rounds of the record's own compare-and-set retries a run's entry gets, with a jittered wait between them. */
const RECORD_ROUNDS = 12;

/**
 * Add one run to the function's trace. Many runs that end at the same moment each land: a round of the
 * record's own retries that loses to the others waits a jittered moment and tries again (change-prover
 * run on phase 4: six of twelve were lost with the retries alone). A write that still fails is logged and
 * never fails the run it records.
 */
export async function recordRun(storage: Storage, ownerGhii: string, name: string, run: TraceRun): Promise<void> {
  for (let round = 0; round < RECORD_ROUNDS; round++) {
    try {
      await records(storage).update(ownerGhii, name, live => ({ runs: [run, ...fresh(live?.runs ?? [], Date.now())].slice(0, TRACE_MAX) }), { ttlHours: TRACE_DAYS * 24 });
      return;
    } catch (err) {
      if (round === RECORD_ROUNDS - 1) {
        logger.warn('ai-function trace: a run was not recorded', { function: name, error: String(err) });
        return;
      }
      await new Promise(r => setTimeout(r, 5 + Math.random() * 20 * (round + 1)));
    }
  }
}

/** The function's runs of the last TRACE_DAYS days, newest first. */
export async function readRuns(storage: Storage, ownerGhii: string, name: string): Promise<TraceRun[]> {
  const rec = await records(storage).get(ownerGhii, name);
  return fresh(rec?.runs ?? [], Date.now());
}

/** The distinct places the runs went, with the newest time each. */
export function placesOf(runs: TraceRun[]): Array<{ place: string; at: string }> {
  const seen = new Map<string, string>();
  for (const r of runs) if (!r.held && !r.cached && !seen.has(r.place)) seen.set(r.place, r.at);
  return [...seen].map(([place, at]) => ({ place, at }));
}

/**
 * What functionFindings (compliance.ts) reads beside the definition: the places the runs went, whether the
 * function reaches anyone but its owner, and when it was last called. The newest run says that first: the
 * row's own count is written by a direct call only, never by a workflow, a job or a schedule.
 */
export function findingFacts(
  def: { visibility: { grants: string[]; bindings: unknown[] } },
  cap: Pick<CapabilityRecord, 'visibility' | 'stats'>, rec: { createdAt: string }, runs: TraceRun[],
): { places: Array<{ place: string; at: string }>; shared: boolean; lastCalledAt: string } {
  return {
    places: placesOf(runs), shared: sharedOutside(cap.visibility, def),
    lastCalledAt: runs[0]?.at ?? cap.stats?.lastInvokedAt ?? rec.createdAt,
  };
}

/**
 * Where a prompt's model call went: the answering provider's kind and the OpenRouter region read from
 * the payer's providers (compliance.ts regionOfCall). `unknown` when the answer named no provider.
 */
export async function placeOfAnswer(
  storage: Storage, config: AimeatConfig, payer: string, answered?: { provider: string; region?: string },
): Promise<{ place: string; providerType?: string }> {
  if (!answered) return { place: 'unknown' };
  // Loaded when a prompt ran: the provider list sits under the model call's own graph (run.ts, the bodies).
  const { providersForOwner } = await import('../../ai/provider-store.js');
  const { node, owner } = await providersForOwner(storage, config, payer);
  const p = [...owner, ...node].find(x => x.id === answered.provider);
  return { place: regionOfCall({ ...(p ? { providerType: p.type, leaves: p.leaves } : {}), ...(answered.region ? { region: answered.region } : {}) }), ...(p ? { providerType: p.type } : {}) };
}

/**
 * An erased account's runs in another owner's trace keep their time, cost and place for the owner's
 * counts, and lose who called: the caller becomes `erased` (ai-functions/erasure.ts). Answers whether any did.
 */
export async function forgetCaller(storage: Storage, ownerGhii: string, name: string, isTheirs: (caller: string) => boolean): Promise<boolean> {
  const rec = await records(storage).get(ownerGhii, name);
  if (!rec?.runs.some(r => isTheirs(r.caller))) return false;
  await records(storage).update(ownerGhii, name, live => ({ runs: (live?.runs ?? []).map(r => (isTheirs(r.caller) ? { ...r, caller: ERASED_CALLER } : r)) }), { ttlHours: TRACE_DAYS * 24 });
  return true;
}

/** A deleted function's trace goes with it. */
export async function removeRunsOf(storage: Storage, ownerGhii: string, name: string): Promise<void> {
  await records(storage).delete(ownerGhii, name);
}
