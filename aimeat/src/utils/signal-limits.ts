/**
 * @file src/utils/signal-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The size limit of a signal (SIGNAL_LIMITS), asked where a signal is written: an agent's
 *   offers document on the shared memory write, the patch and the bulk write, and a workflow definition
 *   on its save and on a workspace draft.
 *
 *   WHY NOT IN THE SCHEMA. OffersDocSchema and WorkflowDefInputSchema also read what is stored, and they
 *   read a document whole or not at all: one signal over a limit in the schema took every offer of the
 *   agent off the market. So the limit is for a new or a grown signal. A signal over the limit passes
 *   when the stored offer or workflow it replaces has one as large. A backup, a copy, a move to this node
 *   and a restore of a kept version hand over what a node stored, so they do not ask.
 *
 *   It is here and not in services/workflow/, because the memory write asks it and services/workflow/
 *   writes through services/memory/.
 * @structure offerSignalsRefusal(key, value, previous) · workflowSignalsRefusal(definition, stored)
 * @usage
 *   const large = offerSignalsRefusal(input.key, input.value, existing?.value);
 *   if (large) return large;
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U8): moved out of SignalSchema.
 */
import { SIGNAL_LIMITS, signalSize } from '../models/workflow-signals.js';

export interface OfferSignalsRefusal { ok: false; status: 400; code: 'INVALID_OFFERS'; message: string }

const objects = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

/** The signals of one offer. */
const ofOffer = (o: Record<string, unknown>): unknown[] => [o.success_signal, o.required_to_function, ...objects(o.dependsOn).map(d => d.signal)];

/** The signals of a workflow definition: its steps' and its loops'. */
function ofWorkflow(definition: unknown): unknown[] {
  const def = (definition && typeof definition === 'object' ? definition : {}) as { steps?: unknown; loops?: unknown };
  return [...objects(def.steps).flatMap(s => [s.required_to_function, s.success_signal, s.when]), ...objects(def.loops).map(l => l.while)];
}

/** What is too large among `signals`, when none of `stored` is as large; null when nothing is. */
function tooLarge(signals: readonly unknown[], stored: readonly unknown[]): string | null {
  const sizes = signals.filter(s => s && typeof s === 'object').map(s => signalSize(s));
  const conditions = Math.max(0, ...sizes.map(s => s.conditions)), levels = Math.max(0, ...sizes.map(s => s.levels));
  if (conditions <= SIGNAL_LIMITS.conditions && levels <= SIGNAL_LIMITS.levels) return null;
  const had = stored.filter(s => s && typeof s === 'object').map(s => signalSize(s));
  if (conditions > Math.max(SIGNAL_LIMITS.conditions, ...had.map(s => s.conditions))) {
    return `A signal has at most ${SIGNAL_LIMITS.conditions} conditions in all its groups (this one has ${conditions}). Check fewer things, or count several with one count_nonempty over a key pattern.`;
  }
  if (levels > Math.max(SIGNAL_LIMITS.levels, ...had.map(s => s.levels))) {
    return `A signal has at most ${SIGNAL_LIMITS.levels} levels of all, any and when (this one has ${levels}). Put the conditions in fewer groups.`;
  }
  return null;
}

/**
 * Why an agent's offers document is not stored under `key`, or null: for any other key, and when every
 * signal is within the limit or as large as one the stored offer of the same id has.
 */
export function offerSignalsRefusal(key: string, value: unknown, previous: unknown): OfferSignalsRefusal | null {
  if (!/^agents\..+\.offers$/.test(key)) return null;
  const offersOf = (doc: unknown): Record<string, unknown>[] => objects((doc as { offers?: unknown } | null | undefined)?.offers);
  for (const offer of offersOf(value)) {
    const signals = ofOffer(offer);
    // The stored document is searched only for an offer over the limit, so an ordinary one costs one count.
    const large = tooLarge(signals, []) && tooLarge(signals, offersOf(previous).filter(o => o.id === offer.id).flatMap(ofOffer));
    if (large) return { ok: false, status: 400, code: 'INVALID_OFFERS', message: `Offer "${String(offer.id)}": ${large}` };
  }
  return null;
}

/** Why a definition is not saved, or null. `stored` reads the definitions it replaces, asked only when a signal is over the limit. */
export async function workflowSignalsRefusal(definition: unknown, stored: () => Promise<unknown[]>): Promise<string | null> {
  const signals = ofWorkflow(definition);
  return tooLarge(signals, []) ? tooLarge(signals, (await stored()).flatMap(ofWorkflow)) : null;
}
