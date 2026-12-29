/**
 * @file src/services/workflow/internal/run-served.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored run as a route or a tool may serve it: the credential pass and the pass for a
 *   caller that does not read as the owner (run-redaction.ts), and the classification label's pass. Which
 *   fields each pass reads is run-holds.ts. Moved out of store.ts on 2026-12-23 (max-file-lines), which
 *   calls them in listRuns and getRun.
 * @structure servedRun(stored, asOwner) · WITHHELD_CLASSIFIED · withheldFor(storage, reader, ownerGhii, runs) ·
 *   hiddenFailureSteps(storage, reader, ownerGhii, run) · saysOnlyTheLabel(failure)
 * @usage const run = servedRun(stored, opts.asOwner); return withheldFor(storage, reader, ownerGhii, [run]);
 * @version-history
 *   2026-12-29 — A workspace run is served without the times a member's computer went away and came back.
 *   v1.1.0 — 2026-12-23 — The label's pass also covers a fan-out step's items, the variables a child run got from a
 *     list, and a failure message of a step that read or wrote a hidden record (security review portion 39,
 *     coherence C4).
 *   v1.0.0 — 2026-12-23 — Moved from store.ts. The label's pass walks every field that holds what a check read,
 *     a step's `when` too, and withholds the judge's words about a hidden record (security review portion 39,
 *     F-5fe89d8597).
 */
import type { ContentLabelTarget, Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../../models/workflow-schemas.js';
import { branchVars, type WorkflowRunBranch } from '../../../models/workflow-fanout.js';
import type { ContentReader } from '../../classification/reader.js';
import { memoryTarget } from '../../classification/labels.js';
import { actionReads } from './contract.js';
import { template } from '../../workflow-authority/engine-util.js';
import { listOf, listsAbove, type RunList } from './run-lists.js';
import { shownRun, withoutObservedValues } from './run-redaction.js';
import { OBSERVED_FIELDS } from './run-holds.js';

/**
 * A stored run as a door may serve it: an observation of a credential record is redacted
 * (run-redaction.ts), and for a caller that does not read the owner's records as the owner the
 * observed values are withheld as well. `asOwner` absent is an internal read (the engine, the MCP
 * tools that serve only a run's status), which is not a door and withholds nothing.
 */
export function servedRun(stored: WorkflowRun, asOwner?: boolean): WorkflowRun {
  const run = withoutComputerTimes(shownRun(stored));
  return asOwner === false ? withoutObservedValues(run) : run;
}

/**
 * A workspace workflow's run without the times its members' computers went away and came back: everybody who
 * reads the workspace reads the run, and the times say when one of them had the computer on. That a step
 * waits stays. The run of a person's own workflow keeps them.
 */
function withoutComputerTimes(run: WorkflowRun): WorkflowRun {
  if (!run?.defSnapshot?.scope || !run.steps) return run;
  const steps = Object.fromEntries(Object.entries(run.steps).map(([id, rs]) => {
    if (!rs || (!rs.waitingComputer && !rs.computerBackAt && !rs.computerWaitFrom)) return [id, rs];
    const served = { ...rs, ...(rs.waitingComputer ? { waitingComputer: {} } : {}) };
    delete served.computerBackAt;
    delete served.computerWaitFrom;
    return [id, served];
  }));
  return { ...run, steps };
}

/** What an observed value reads as when the record it was copied from is hidden from the caller. */
export const WITHHELD_CLASSIFIED = 'withheld: the record is classified, and this caller may not see it';

/** A failure whose message names a record and its label, and quotes nothing of it (run-reader.ts): the reader learns why. */
export const saysOnlyTheLabel = (failure: { code?: unknown }): boolean => failure.code === 'CLASSIFIED';

/** The keys whose content a message about a step, or about these branches of it, can quote: what the step reads and wrote. */
function quotedKeys(run: WorkflowRun, step: WorkflowStep | undefined, rs: WorkflowRunStep, branches: WorkflowRunBranch[]): string[] {
  const fe = step?.for_each;
  const views = [run.vars ?? {}, ...(fe ? branches.map(b => ({ ...(run.vars ?? {}), ...branchVars(fe, b) })) : [])];
  const own = step ? actionReads(step).flatMap(t => views.map(vars => template(t, vars))) : [];
  const pre = run.keyPrefix ?? '';
  // In a sandbox run a key is read with the run's prefix or, for a prompt record, without it.
  return [...new Set([...(rs.reads ?? []), ...(rs.writes ?? []), ...own])].flatMap(k => (pre && !k.startsWith(pre) ? [k, pre + k] : [k]));
}

/** The keys to ask for the messages a step holds now: none when it holds none. */
function failureKeys(run: WorkflowRun, step: WorkflowStep | undefined, rs: WorkflowRunStep): string[] {
  const failed = (rs.branches ?? []).filter(b => b.failure);
  return rs.failure || failed.length ? quotedKeys(run, step, rs, failed) : [];
}

const stepsOf = (run: WorkflowRun): Array<{ id: string; step: WorkflowStep | undefined; rs: WorkflowRunStep }> =>
  Object.entries(run.steps ?? {}).filter(([, rs]) => !!rs && typeof rs === 'object').map(([id, rs]) => ({ id, rs, step: run.defSnapshot?.steps?.find(s => s.id === id) }));

/**
 * The steps of a run that read or wrote a record `reader` may not see, whether they failed or not: the log
 * keeps the failure of an attempt that a later one replaced (run-log-export.ts). Every step, when the run
 * itself was started for an item of a hidden list.
 */
export async function hiddenFailureSteps(storage: Storage, reader: ContentReader, ownerGhii: string, run: WorkflowRun): Promise<Set<string>> {
  const steps = stepsOf(run);
  const items = [
    ...(await listsAbove(storage, run)).flatMap(l => steps.map(s => ({ id: s.id, target: memoryTarget(l.holderGhii, l.key) }))),
    ...steps.flatMap(s => quotedKeys(run, s.step, s.rs, s.rs.branches ?? []).map(key => ({ id: s.id, target: memoryTarget(ownerGhii, key) }))),
  ];
  const shown = new Set(await reader.show(items.map((_, i) => i), i => items[i]!.target, { whole: true }));
  return new Set(items.filter((_, i) => !shown.has(i)).map(x => x.id));
}

/** A step without the messages of its failures, and of its branches': the codes, the times and all else stay. */
function withoutMessages(rs: WorkflowRunStep): WorkflowRunStep {
  const said = <T extends { failure?: { code: string; message: string } }>(o: T): T =>
    (o.failure && !saysOnlyTheLabel(o.failure) ?{ ...o, failure: { ...o.failure, message: WITHHELD_CLASSIFIED } } : o);
  return { ...said(rs), ...(rs.branches ? { branches: rs.branches.map(said) } : {}) };
}

/**
 * The runs without what they hold of records that `reader` may not see, beside the observed values:
 *   a fan-out step's items, when the label of its list (`for_each.from_key`) hides it, served as
 *     withoutObservedValues serves the step;
 *   a child run's variables, when they came from such a list (run-lists.ts), and the whole run the same way;
 *   a failure's message, when the step read or wrote a record that is hidden.
 * The items are the record's content as it was read, so the label is asked for the content whole. A key is
 * asked at the address of the member who holds the run, as an observed value's is.
 */
async function withoutHiddenRecords(storage: Storage, reader: ContentReader, ownerGhii: string, runs: WorkflowRun[]): Promise<WorkflowRun[]> {
  const asks = new Map<string, ContentLabelTarget>();
  const ask = (l: RunList): string => {
    const id = `${l.holderGhii}|${l.key}`;
    if (!asks.has(id)) asks.set(id, memoryTarget(l.holderGhii, l.key));
    return id;
  };
  const plan = await Promise.all(runs.map(async run => ({
    above: (await listsAbove(storage, run)).map(ask),
    steps: stepsOf(run).map(({ id, step, rs }) => ({
      id, lists: rs.branches?.length ? listOf(run, step, ownerGhii).map(ask) : [],
      said: failureKeys(run, step, rs).map(key => ask({ holderGhii: ownerGhii, key })),
    })),
  })));
  if (!asks.size) return runs;
  const shown = new Set((await reader.show([...asks], ([, target]) => target, { whole: true })).map(([id]) => id));
  const hidden = (ids: string[]): boolean => ids.some(id => !shown.has(id));
  return runs.map((run, i) => {
    const { above, steps } = plan[i]!;
    if (hidden(above)) return withoutObservedValues(run, { note: WITHHELD_CLASSIFIED });
    const said = steps.filter(s => hidden(s.said)).map(s => s.id);
    const told = said.length ? { ...run, steps: { ...run.steps, ...Object.fromEntries(said.map(id => [id, withoutMessages(run.steps[id]!)])) } } : run;
    const only = new Set(steps.filter(s => hidden(s.lists)).map(s => s.id));
    return only.size ? withoutObservedValues(told, { note: WITHHELD_CLASSIFIED, only }) : told;
  });
}

/**
 * Every observed value in these runs that `reader` may not see is withheld (TARGET-082). A
 * json_field leaf copies a field of one of the owner's records into the run, so a run served to a
 * caller shows that value only where the record itself would be shown to them. The leaf names its
 * key without the holder, so the label is asked at the owner's address: an `organism.<id>.` key
 * maps to its organism, and anything else is the owner's own. Leaves are the objects shownRun
 * rebuilt, never the stored record; a leaf's own `value` is data and is not walked. The other fields
 * that hold a record's content are withoutHiddenRecords'.
 */
export async function withheldFor(storage: Storage, reader: ContentReader, ownerGhii: string, stored: WorkflowRun[]): Promise<WorkflowRun[]> {
  const runs = await withoutHiddenRecords(storage, reader, ownerGhii, stored);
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
