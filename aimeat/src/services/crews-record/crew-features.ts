/**
 * @file src/services/crews-record/crew-features.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a computer's declared features say that its program runs JSON crew
 *   definitions. One decision, read by the connector registry (a computer's `runs_crews`), by the crew
 *   runtime view of an agent (runtime-presence.ts) and by the agent proposal's warnings. It imports
 *   nothing, so the registry can read it without a cycle through the crew services.
 *
 *   A computer whose list names `crew_def` runs crew definitions. A list that names one of
 *   crewaimeat's earlier feature names is the same evidence: only crewaimeat sends them, and it has
 *   since 2026-10-12. A computer that sent no list said nothing, and nothing is not read as yes.
 * @structure CREW_DEF_FEATURE · runsCrews(features)
 * @usage if (runsCrews(computer.features)) { ... }
 * @version-history
 *   v1.0.0 -- 2026-12-20 -- Moved out of runtime-presence.ts unchanged, so the connector registry can
 *     answer `runs_crews` (wish-linux-koneen-k-ytt-notto-toimii-ohjeilla-crewaimeat-oikeudet).
 */

/** The feature name a computer sends when its program runs JSON crew definitions. */
export const CREW_DEF_FEATURE = 'crew_def';

/**
 * The feature names crewaimeat sent before it sent `crew_def` (crewaimeat runtime_features.py).
 * Only crewaimeat sends them, so one of them is evidence of the same program. A new name is not
 * added here: a program that wants to be read as a crew runtime sends `crew_def`.
 */
const CREWAIMEAT_FEATURES: ReadonlySet<string> = new Set([
  'record_spaces', 'record_backfill', 'task_scope', 'required_outcome', 'required_outcome_write',
  'ai_functions', 'browser_domains',
]);

/** Whether a computer's declared features say that its program runs crew definitions. */
export function runsCrews(features: readonly string[] | null | undefined): boolean {
  if (!Array.isArray(features)) return false;
  return features.includes(CREW_DEF_FEATURE) || features.some(f => CREWAIMEAT_FEATURES.has(f));
}
