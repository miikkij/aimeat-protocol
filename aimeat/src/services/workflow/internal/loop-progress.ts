/**
 * @file src/services/workflow/internal/loop-progress.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a loop's round that spends AI got anywhere (workflow pipelines plan, landing L4b; cost
 *   guard 4 of decision 2026-12-08 "Maksullisten silmukoiden ja haarojen kulusuojat"). When a round of a loop
 *   (for or while) whose block holds a paid step ends, and every paid step's output fingerprint equals the one it had at the
 *   end of the round before, another round would most likely pay again for the same result. The loop then
 *   asks its owner whether to go on (engine-loops.ts).
 *
 *   The fingerprint is the run log's (run-log.ts outputFingerprint): sha256 of the canonical JSON of each
 *   output key's value, read as the step's own signals read it. A fan-out step's fingerprint is that of its
 *   branches' outputs in order. A step with no output key has no fingerprint, and a round in which any paid
 *   step has none is never called "no progress".
 * @structure paidInBlock · roundPrints · sameOutput
 * @usage const prints = await roundPrints(deps, holderGhii, run, ids); if (sameOutput(st.prints, prints)) ask();
 * @version-history
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4b).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun } from '../../../models/workflow-schemas.js';
import { branchRunView } from '../../../models/workflow-fanout.js';
import { outputFingerprint } from './run-log.js';
import { sha256Hex } from './run-log-chain.js';
import { paidSteps } from './cost-paid.js';

/** The paid steps of a loop's block, in the definition's order. */
export function paidInBlock(run: Pick<WorkflowRun, 'defSnapshot' | 'resolved'>, block: readonly string[]): string[] {
  return paidSteps(run.defSnapshot, run.resolved ?? []).filter(p => block.includes(p.id)).map(p => p.id);
}

/** The output fingerprint of each of these steps now; a fan-out step's is that of its branches' outputs in order. */
export async function roundPrints(
  deps: { storage: Storage; config: AimeatConfig }, holderGhii: string, run: WorkflowRun, stepIds: readonly string[],
): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const id of stepIds) {
    const step = run.defSnapshot.steps.find(s => s.id === id);
    const rs = run.steps[id];
    if (!step || !rs) { out[id] = null; continue; }
    if (step.for_each) {
      const parts: string[] = [];
      for (const b of rs.branches ?? []) parts.push(`${b.index}:${(await outputFingerprint(deps, holderGhii, branchRunView(run, step, b.index), step)).hash ?? '-'}`);
      out[id] = parts.length ? sha256Hex(parts.join('\n')) : null;
      continue;
    }
    out[id] = (await outputFingerprint(deps, holderGhii, run, step)).hash;
  }
  return out;
}

/** Did every paid step produce the same output as in the round before? Needs both rounds' fingerprints, all present. */
export function sameOutput(before: Record<string, string | null> | undefined, now: Record<string, string | null>): boolean {
  const ids = Object.keys(now);
  if (!before || !ids.length) return false;
  return ids.every(id => typeof now[id] === 'string' && before[id] === now[id]);
}
