/**
 * @file src/services/content/internal/facts-merge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One item's facts have several writers: an inspection (pipeline.ts), a correction
 *   (correct.ts), and the risk marks with their hold, release and acceptance (risk-store.ts). An
 *   inspection reads the entry, works for seconds or minutes, and then stores. This file decides what
 *   the entry holds afterwards, from three versions of it: what the inspection read (`base`), what it
 *   made (`run`), and what is stored at the moment of the write (`cur`).
 *
 *   - THE RISK MARKS are never the inspection's: `risk` and `stages.risk` are always the stored ones.
 *   - A PART THE INSPECTION DID NOT CHANGE is the stored one.
 *   - A CORRECTION MADE SINCE `base` (the classes, one class's values, the fingerprint) wins over what
 *     the inspection made of the same words.
 *   - ANOTHER INSPECTION that read other words later stands whole; the slower one does not replace it.
 *
 *   Pure: it reads and writes nothing, so it can run inside a conditional write as often as that needs.
 * @structure mergeRun
 * @usage shard.items[id] = mergeRun(base, run, shard.items[id] ?? null);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41, F-f930c0e47f and C1): the inspection
 *     replaced the whole entry with the one it had read, so marks, a hold, a release, an acceptance or a
 *     correction written meanwhile were lost, and an acceptance went on every edit of the item.
 */
import type { ContentFacts } from '../types.js';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `run` with the stored risk marks in place of its own. A risk stage that ran on other words has not run on these. */
function withStoredRisk(run: ContentFacts, cur: ContentFacts): ContentFacts {
  const out: ContentFacts = { ...run, stages: { ...run.stages } };
  if (cur.risk) out.risk = cur.risk; else delete out.risk;
  const sameWords = cur.readFrom === run.readFrom || cur.risk?.contentHash === run.readFrom;
  if (cur.stages?.risk && sameWords) out.stages.risk = cur.stages.risk; else delete out.stages.risk;
  return out;
}

/** Whether `cur` was read from other words than `run`, by an inspection that started after it. */
function readLater(base: ContentFacts | null, run: ContentFacts, cur: ContentFacts): boolean {
  if (cur.readFrom === run.readFrom || cur.readFrom === base?.readFrom) return false;
  // An entry the risk marks wrote alone has no technical stage: it is not an inspection.
  const [theirs, ours] = [cur.stages?.technical?.at, run.stages.technical?.at];
  return !!theirs && (!ours || theirs >= ours);
}

/** What the entry holds after an inspection's write. `cur` null: nothing is stored, so all of `run`. */
export function mergeRun(base: ContentFacts | null, run: ContentFacts, cur: ContentFacts | null): ContentFacts {
  if (!cur) return run;
  if (readLater(base, run, cur)) return cur;
  const out = withStoredRisk(run, cur);
  // Other words than the stored entry's: what was known or corrected of the earlier words is not about these.
  if (cur.readFrom !== run.readFrom) return out;

  const pick = <T>(b: T, r: T, c: T, correctedSince: boolean): T => (correctedSince || same(r, b) ? c : r);
  const set = <K extends keyof ContentFacts>(k: K, v: ContentFacts[K]): void => { if (v === undefined) delete out[k]; else out[k] = v; };

  const classesCorrected = !!cur.corrected?.classes && cur.corrected.classes.at !== base?.corrected?.classes?.at;
  set('classes', pick(base?.classes, run.classes, cur.classes, classesCorrected));
  set('corrected', pick(base?.corrected, run.corrected, cur.corrected, classesCorrected));

  const profileAt = cur.profile?.corrected?.at;
  set('profile', pick(base?.profile, run.profile, cur.profile,
    !!profileAt && profileAt !== base?.profile?.corrected?.at && profileAt !== run.profile?.corrected?.at));

  const entities: NonNullable<ContentFacts['entities']> = {};
  for (const id of new Set([...Object.keys(cur.entities ?? {}), ...Object.keys(run.entities ?? {})])) {
    const [b, r, c] = [base?.entities?.[id], run.entities?.[id], cur.entities?.[id]];
    // A class the person took out since takes its values with it.
    if (classesCorrected && !cur.classes?.some((m) => m.id === id)) continue;
    const kept = pick(b, r, c, !!c?.corrected && c.corrected.at !== b?.corrected?.at);
    if (kept) entities[id] = kept;
  }
  set('entities', Object.keys(entities).length || run.entities || cur.entities ? entities : undefined);

  set('description', pick(base?.description, run.description, cur.description, false));
  out.technical = pick(base?.technical, run.technical, cur.technical, false) as ContentFacts['technical'];
  const keptText = pick([base?.textKey, base?.textHash], [run.textKey, run.textHash], [cur.textKey, cur.textHash], false);
  set('textKey', keptText[0]);
  set('textHash', keptText[1]);

  const stages: ContentFacts['stages'] = {};
  for (const s of new Set([...Object.keys(cur.stages ?? {}), ...Object.keys(run.stages)]) as Set<keyof ContentFacts['stages']>) {
    const kept = s === 'risk' ? cur.stages?.risk : pick(base?.stages?.[s], run.stages[s], cur.stages?.[s], false);
    if (kept) stages[s] = kept;
  }
  out.stages = stages;
  return out;
}
