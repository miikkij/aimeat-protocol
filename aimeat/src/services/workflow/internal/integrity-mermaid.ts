/**
 * @file src/services/workflow/internal/integrity-mermaid.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow's integrity graph (integrity-graph.ts) as a Mermaid flowchart, so a chat client or a
 *   workspace document (which renders ```mermaid blocks) can draw it: each step a node (a question rounded, a
 *   sub-workflow step a subroutine box), the after edges as arrows, each loop a subgraph around its block (nested
 *   loops nested), each sub-workflow's own graph a subgraph joined to its step by a dotted arrow, and a step with
 *   an error or a warning outlined in red or orange. Node ids are generated (`w0_3`), so a step id never has to be
 *   a valid Mermaid id; every label is quoted and its quotes and angle brackets are written as entities.
 *
 *   Pure: it reads only the graph it is given.
 * @structure toMermaid
 * @usage const text = toMermaid(graph);
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L6).
 */
import type { IntegrityGraph, GraphNode } from './integrity.js';

/** A label as Mermaid reads it inside quotes: no quote, no angle bracket, no line break of its own. */
const esc = (s: string): string => s.replace(/"/g, '#quot;').replace(/</g, '#lt;').replace(/>/g, '#gt;').replace(/[\r\n]+/g, ' ');

function nodeLabel(n: GraphNode): string {
  const parts = [esc(n.stepId), esc(n.kind)];
  if (n.forEach) parts.push(`for each item, max ${n.forEach.max}`);
  if (n.join) parts.push(`join ${esc(n.join.mode)}${n.join.count ? ` ${n.join.count}` : ''}`);
  if (n.workflow) parts.push(`runs ${esc(n.workflow.id)}${n.workflow.version ? ` v${n.workflow.version}` : ''}`);
  return parts.join('<br/>');
}

function shape(id: string, n: GraphNode): string {
  const label = `"${nodeLabel(n)}"`;
  if (n.kind === 'human-input') return `${id}([${label}])`;
  if (n.kind === 'workflow') return `${id}[[${label}]]`;
  return `${id}[${label}]`;
}

function emit(g: IntegrityGraph, prefix: string, lines: string[], classes: { error: string[]; warning: string[] }, depth: number): Map<string, string> {
  const pad = '  '.repeat(depth);
  const ids = new Map(g.nodes.map((n, i) => [n.stepId, `${prefix}_${i}`]));
  const loops = g.loops ?? [];
  // Each step goes in its innermost loop; a loop sits in the smallest loop whose block holds its own.
  const inner = (stepId: string) => loops.filter(l => l.block.includes(stepId)).sort((a, b) => a.block.length - b.block.length)[0];
  const parentOf = (l: (typeof loops)[number]) => loops.filter(o => o !== l && o.block.length > l.block.length && l.block.every(x => o.block.includes(x)))
    .sort((a, b) => a.block.length - b.block.length)[0];
  const writeNodes = (loopId: string | undefined, indent: string): void => {
    for (const n of g.nodes) {
      if (inner(n.stepId)?.id !== loopId) continue;
      lines.push(`${indent}${shape(ids.get(n.stepId)!, n)}`);
      const fs = n.findings ?? [];
      if (fs.some(f => f.severity === 'error')) classes.error.push(ids.get(n.stepId)!);
      else if (fs.some(f => f.severity === 'warning')) classes.warning.push(ids.get(n.stepId)!);
    }
  };
  const writeLoop = (l: (typeof loops)[number], indent: string): void => {
    const what = l.kind === 'for' ? `for ${l.count ?? l.max} rounds` : `while, at most ${l.max} rounds`;
    lines.push(`${indent}subgraph ${prefix}_L_${loops.indexOf(l)}["loop ${esc(l.id)}: ${esc(String(what))}"]`);
    writeNodes(l.id, `${indent}  `);
    for (const c of loops.filter(o => parentOf(o) === l)) writeLoop(c, `${indent}  `);
    lines.push(`${indent}end`);
  };
  writeNodes(undefined, pad);
  for (const l of loops.filter(o => !parentOf(o))) writeLoop(l, pad);
  for (const e of g.edges) {
    const from = ids.get(e.from), to = ids.get(e.to);
    if (from && to) lines.push(`${pad}${from} --> ${to}`);
  }
  (g.children ?? []).forEach((c, k) => {
    const step = ids.get(c.step);
    const box = `${prefix}_C_${k}`;
    const title = `${esc(c.workflow)}${c.version ? ` v${c.version}` : ''}`;
    if (c.graph) {
      lines.push(`${pad}subgraph ${box}["${title}"]`);
      emit(c.graph, `${prefix}c${k}`, lines, classes, depth + 1);
      lines.push(`${pad}end`);
    } else {
      lines.push(`${pad}${box}["${title}: ${c.unreadable ? 'not shown, you do not read its workspace' : esc(c.problem ?? 'not read')}"]`);
      if (c.problem) classes.error.push(box);
    }
    if (step) lines.push(`${pad}${step} -.-> ${box}`);
  });
  return ids;
}

/** The graph as a Mermaid `flowchart TD`. */
export function toMermaid(graph: IntegrityGraph): string {
  const lines = ['flowchart TD'];
  const classes = { error: [] as string[], warning: [] as string[] };
  emit(graph, 'w0', lines, classes, 1);
  lines.push('  classDef error stroke:#d32f2f,stroke-width:3px');
  lines.push('  classDef warning stroke:#ef8a00,stroke-width:2px');
  if (classes.error.length) lines.push(`  class ${classes.error.join(',')} error`);
  if (classes.warning.length) lines.push(`  class ${classes.warning.join(',')} warning`);
  return lines.join('\n');
}
