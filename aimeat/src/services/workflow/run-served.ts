/**
 * @file src/services/workflow/run-served.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored run as a route or a tool may serve it: the credential pass and the pass for a
 *   caller that does not read as the owner (run-redaction.ts), and the classification label's pass. Which
 *   fields each pass reads is run-holds.ts. Moved out of store.ts on 2026-12-23 (max-file-lines), which
 *   calls them in listRuns and getRun.
 * @structure servedRun(stored, asOwner) · WITHHELD_CLASSIFIED · withheldFor(reader, ownerGhii, runs)
 * @usage const run = servedRun(stored, opts.asOwner); return withheldFor(reader, ownerGhii, [run]);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from store.ts. The label's pass walks every field that holds what a check read,
 *     a step's `when` too, and withholds the judge's words about a hidden record (security review portion 39,
 *     F-5fe89d8597).
 */
import type { ContentLabelTarget } from '../../storage/interface.js';
import type { WorkflowRun } from '../../models/workflow-schemas.js';
import type { ContentReader } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';
import { shownRun, withoutObservedValues } from './run-redaction.js';
import { OBSERVED_FIELDS } from './run-holds.js';

/**
 * A stored run as a door may serve it: an observation of a credential record is redacted
 * (run-redaction.ts), and for a caller that does not read the owner's records as the owner the
 * observed values are withheld as well. `asOwner` absent is an internal read (the engine, the MCP
 * tools that serve only a run's status), which is not a door and withholds nothing.
 */
export function servedRun(stored: WorkflowRun, asOwner?: boolean): WorkflowRun {
  const run = shownRun(stored);
  return asOwner === false ? withoutObservedValues(run) : run;
}

/** What an observed value reads as when the record it was copied from is hidden from the caller. */
export const WITHHELD_CLASSIFIED = 'withheld: the record is classified, and this caller may not see it';

/**
 * Every observed value in these runs that `reader` may not see is withheld (TARGET-082). A
 * json_field leaf copies a field of one of the owner's records into the run, so a run served to a
 * caller shows that value only where the record itself would be shown to them. The leaf names its
 * key without the holder, so the label is asked at the owner's address: an `organism.<id>.` key
 * maps to its organism, and anything else is the owner's own. Leaves are the objects shownRun
 * rebuilt, never the stored record; a leaf's own `value` is data and is not walked.
 */
export async function withheldFor(reader: ContentReader, ownerGhii: string, runs: WorkflowRun[]): Promise<WorkflowRun[]> {
  const leaves: Array<{ leaf: Record<string, unknown>; target: ContentLabelTarget }> = [];
  const walk = (node: unknown, prefix: string): void => {
    if (Array.isArray(node)) { for (const n of node) walk(n, prefix); return; }
    if (!node || typeof node !== 'object') return;
    const leaf = node as Record<string, unknown>;
    // An llm leaf has no value: its reason is the judge's words about the record, and can quote it.
    if (typeof leaf.key === 'string' && ('value' in leaf || 'reason' in leaf)) leaves.push({ leaf, target: memoryTarget(ownerGhii, prefix + leaf.key) });
    for (const [field, v] of Object.entries(leaf)) if (field !== 'value') walk(v, prefix);
  };
  for (const run of runs) {
    for (const step of Object.values(run.steps ?? {})) {
      if (!step || typeof step !== 'object') continue;
      for (const f of OBSERVED_FIELDS) walk(step[f], run.keyPrefix ?? '');
    }
  }
  if (!leaves.length) return runs;
  const shown = await reader.show(leaves.map((l, i) => ({ i, target: l.target })), x => x.target);
  const byIndex = new Map(shown.map(s => [s.i, s as { i: number; classificationWarning?: unknown }]));
  leaves.forEach((l, i) => {
    const s = byIndex.get(i);
    if (!s) {
      if ('value' in l.leaf) l.leaf.value = null;
      if ('reason' in l.leaf) l.leaf.reason = WITHHELD_CLASSIFIED;
      l.leaf.withheld = WITHHELD_CLASSIFIED;
      return;
    }
    if (s.classificationWarning) l.leaf.classificationWarning = s.classificationWarning;
  });
  return runs;
}
