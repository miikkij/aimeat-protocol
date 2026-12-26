/**
 * @file public/views/profile/workflows/pipe-model.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure logic the Workflows page uses for loops, branches, sub-workflows, spending
 *   limits and run logs: the integrity graph as Mermaid source in the reader's words, the check's
 *   findings grouped by the step they concern, the steps of each loop's block, which of the node's own
 *   questions a waiting question is (a loop's limit, a round with no progress, the spending limit), what
 *   a tree of runs spent and holds, and the run log's paging. It imports nothing and draws nothing, so a
 *   unit test reads it directly (test/unit/workflow-page-pipes.test.ts).
 * @structure graphMermaid · findingsByStep · SEVERITY_ORDER · loopBlocks · loopOfStep · guardQuestion ·
 *   ownSpend · treeCostOf · logPages · exportName
 * @usage import { graphMermaid, findingsByStep } from './pipe-model.js';
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L8).
 */

/** Errors first, then warnings, then notes. */
export const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };

/** A label as Mermaid reads it inside quotes: no quote, no angle bracket, no line break of its own. */
const esc = (s) => String(s ?? '').replace(/"/g, '#quot;').replace(/</g, '#lt;').replace(/>/g, '#gt;').replace(/[\r\n]+/g, ' ');

/**
 * The integrity graph (GET /v1/workflows/:id/check, `graph`) as a Mermaid flowchart in the reader's
 * words: a step a box (a question rounded, a sub-workflow step a subroutine box) named by `words.title`,
 * its fan-out, join and bound workflow on lines under the name; each loop a subgraph around its block;
 * each sub-workflow's graph a subgraph joined to its step by a dotted arrow, or one box that says it is
 * not shown. A step with an error starts with ✗, one with a warning with "!". No colour is written: the
 * renderer's own theme draws it.
 * @param {any} graph
 * @param {{ title: (stepId: string, depth: number) => string, forEach: (max: number) => string,
 *   join: (mode: string, count?: number) => string, runs: (workflow: string, version: number|null) => string,
 *   loop: (l: any) => string, child: (workflow: string, version: number|null) => string,
 *   notShown: () => string, problem: (code: string) => string }} words
 */
export function graphMermaid(graph, words) {
  const lines = ['flowchart TD'];
  emit(graph, 'w0', lines, words, 0);
  return lines.join('\n');
}

function emit(g, prefix, lines, words, depth) {
  const pad = '  '.repeat(depth + 1);
  const nodes = g?.nodes || [];
  const ids = new Map(nodes.map((n, i) => [n.stepId, `${prefix}_${i}`]));
  const loops = g?.loops || [];
  const inner = (stepId) => loops.filter(l => (l.block || []).includes(stepId)).sort((a, b) => a.block.length - b.block.length)[0];
  const parentOf = (l) => loops.filter(o => o !== l && o.block.length > l.block.length && l.block.every(x => o.block.includes(x)))
    .sort((a, b) => a.block.length - b.block.length)[0];
  const label = (n) => {
    const fs = n.findings || [];
    const mark = fs.some(f => f.severity === 'error') ? '✗ ' : fs.some(f => f.severity === 'warning') ? '! ' : '';
    const parts = [mark + words.title(n.stepId, depth)];
    if (n.forEach) parts.push(words.forEach(n.forEach.max));
    if (n.join) parts.push(words.join(n.join.mode, n.join.count));
    if (n.workflow) parts.push(words.runs(n.workflow.id, n.workflow.version ?? null));
    return parts.map(esc).join('<br/>');
  };
  const shape = (id, n) => (n.kind === 'human-input' ? `${id}(["${label(n)}"])` : n.kind === 'workflow' ? `${id}[["${label(n)}"]]` : `${id}["${label(n)}"]`);
  const writeNodes = (loopId, indent) => {
    for (const n of nodes) if (inner(n.stepId)?.id === loopId) lines.push(`${indent}${shape(ids.get(n.stepId), n)}`);
  };
  const writeLoop = (l, indent) => {
    lines.push(`${indent}subgraph ${prefix}_L_${loops.indexOf(l)}["${esc(words.loop(l))}"]`);
    writeNodes(l.id, `${indent}  `);
    for (const c of loops.filter(o => parentOf(o) === l)) writeLoop(c, `${indent}  `);
    lines.push(`${indent}end`);
  };
  writeNodes(undefined, pad);
  for (const l of loops.filter(o => !parentOf(o))) writeLoop(l, pad);
  for (const e of g?.edges || []) {
    const from = ids.get(e.from), to = ids.get(e.to);
    if (from && to) lines.push(`${pad}${from} --> ${to}`);
  }
  (g?.children || []).forEach((c, k) => {
    const step = ids.get(c.step);
    const box = `${prefix}_C_${k}`;
    const title = words.child(c.workflow, c.version ?? null);
    if (c.graph) {
      lines.push(`${pad}subgraph ${box}["${esc(title)}"]`);
      emit(c.graph, `${prefix}c${k}`, lines, words, depth + 1);
      lines.push(`${pad}end`);
    } else {
      lines.push(`${pad}${box}["${esc(`${c.problem ? '✗ ' : ''}${title}: ${c.unreadable ? words.notShown() : words.problem(c.problem || '')}`)}"]`);
    }
    if (step) lines.push(`${pad}${step} -.-> ${box}`);
  });
}

/**
 * The check's findings by the step they concern, each list errors first. A finding inside a
 * sub-workflow (`subflow` set) or about the workflow as a whole or a loop goes to `general`.
 * @param {{ findings?: any[] } | null} report
 * @returns {{ byStep: Record<string, any[]>, general: any[], counts: { error: number, warning: number, info: number } }}
 */
export function findingsByStep(report) {
  /** @type {Record<string, any[]>} */
  const byStep = {};
  const general = [];
  const counts = { error: 0, warning: 0, info: 0 };
  const sorted = [...(report?.findings || [])].sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3));
  for (const f of sorted) {
    if (f.severity in counts) counts[f.severity]++;
    if (f.step && !f.subflow) (byStep[f.step] ||= []).push(f);
    else general.push(f);
  }
  return { byStep, general, counts };
}

/**
 * The steps of each loop's block, in definition order: the steps reachable from `first` (along the
 * `after` arrows) that reach `last`, as the engine counts them (services/workflow/internal/loop-validation.ts).
 * @param {{ steps?: any[], loops?: any[] }} def
 * @returns {Record<string, string[]>}
 */
export function loopBlocks(def) {
  const steps = def?.steps || [];
  const next = new Map(steps.map(s => [s.id, []]));
  for (const s of steps) for (const p of s.after || []) next.get(p)?.push(s.id);
  const reach = (from, edges) => { const seen = new Set([from]); const todo = [from]; while (todo.length) { const x = todo.pop(); for (const y of edges.get(x) || []) if (!seen.has(y)) { seen.add(y); todo.push(y); } } return seen; };
  const prev = new Map(steps.map(s => [s.id, [...(s.after || [])]]));
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const l of def?.loops || []) {
    const down = reach(l.first, next);
    const up = reach(l.last, prev);
    out[l.id] = steps.map(s => s.id).filter(id => down.has(id) && up.has(id));
  }
  return out;
}

/** The innermost loop whose block holds the step, or null. */
export function loopOfStep(def, blocks, stepId) {
  const holding = (def?.loops || []).filter(l => (blocks[l.id] || []).includes(stepId));
  return holding.sort((a, b) => (blocks[a.id] || []).length - (blocks[b.id] || []).length)[0] || null;
}

/**
 * Which of the node's own questions a waiting question is: the spending limit (`cost`), a round of a
 * loop that produced nothing new (`noProgress`, its answers continue or stop), or a loop's limit
 * (`limit`). Null for a question the workflow itself asks.
 * @param {{ loop?: string, cost?: any, question?: { options?: Array<{ id: string }> } } | null} p
 */
export function guardQuestion(p) {
  if (!p) return null;
  if (p.cost) return 'cost';
  if (p.loop) return (p.question?.options || []).some(o => o.id === 'continue') ? 'noProgress' : 'limit';
  return null;
}

/** What one run's own model calls cost: its steps' calls and the judging of its worded signals. */
export function ownSpend(run) {
  const steps = Object.values(run?.steps || {}).reduce((sum, s) => sum + (typeof s?.costUsd === 'number' ? s.costUsd : 0), 0);
  return Math.round((steps + (run?.signalCostUsd || 0)) * 1e6) / 1e6;
}

/**
 * What a run's tree of sub-workflows spent and holds, and its cap. A root run keeps the tree's ledger;
 * a child run knows what the rest of the tree spent and holds when its pass started. A run with
 * neither, and no cap, has no tree cost to show: null.
 * @returns {{ spent: number, held: number, cap: number|null, root: boolean, inTree: boolean } | null}
 */
export function treeCostOf(run) {
  if (!run) return null;
  if (run.treeLedger) return { spent: run.treeLedger.spentUsd || 0, held: run.treeLedger.heldUsd || 0, cap: run.treeLedger.capUsd ?? null, root: true, inTree: true };
  if (run.treeCost) return { spent: Math.round((ownSpend(run) + (run.treeCost.extraUsd || 0)) * 1e6) / 1e6, held: run.treeCost.heldElsewhereUsd || 0, cap: run.treeCost.capUsd ?? null, root: false, inTree: true };
  const cap = run.defSnapshot?.maxCostUsd;
  if (typeof cap !== 'number' && !ownSpend(run)) return null;
  return { spent: ownSpend(run), held: 0, cap: typeof cap === 'number' ? cap + (run.costGuard?.raisedUsd || 0) : null, root: true, inTree: false };
}

/**
 * Where a page of the run log stands: its first and last event's place counted from 1, the total, and
 * the offsets of the page before and after (null when there is none).
 * @param {{ offset: number, limit: number, total: number, next_offset: number|null } | null} page
 */
export function logPages(page) {
  if (!page) return { from: 0, to: 0, total: 0, prev: null, next: null };
  const to = Math.min(page.total, page.offset + page.limit);
  return {
    from: page.total ? page.offset + 1 : 0, to, total: page.total,
    prev: page.offset > 0 ? Math.max(0, page.offset - page.limit) : null,
    next: page.next_offset ?? null,
  };
}

/** The file name of a run log's export: the workflow, the run and .json, with nothing a file system refuses. */
export const exportName = (workflowId, runId) => `${String(workflowId)}-${String(runId)}-log.json`.replace(/[^A-Za-z0-9._-]+/g, '-');
