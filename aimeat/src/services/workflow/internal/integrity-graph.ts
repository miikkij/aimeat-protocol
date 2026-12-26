/**
 * @file src/services/workflow/internal/integrity-graph.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow as a graph with its integrity findings, down through its sub-workflows (workflow
 *   pipelines plan 5.6, landing L6). The graph is the blueprint (blueprint.ts: steps with the keys each reads and
 *   writes, the after edges, the loops with their blocks, a step's join and fan-out) and per node its kind, its
 *   timeout and the findings about it; a sub-workflow step's child is walked at the version the step is bound to
 *   and comes back as a nested graph of its own, to SUBFLOW_MAX_DEPTH levels and TREE_MAX_CHILDREN children in all.
 *
 *   WHAT THE WALK ADDS to integrity.ts's findings of one definition: the child's own errors, each named by its
 *   path (`subflow`); a child it cannot find, a version no longer kept, a cycle (A runs B runs A) and a path too
 *   deep, as errors with the codes the save's refusal uses (subflow-validation.ts); and the facts CHILD_INPUT_MISSING
 *   and CHILD_OUTPUT_MISSING are decided on. A child's DANGLING_INPUT that this workflow writes before the
 *   sub-workflow step is no loose end here and is not lifted.
 *
 *   WHO SEES WHAT. `mayRead` is required. A child of a workspace workflow is looked up only when `mayRead` says the
 *   caller reads the child's workspace, asked on the workspace the step names before anything there is read;
 *   otherwise its node says `unreadable`, with the name and version the parent's own step gives, and neither the
 *   child's existence nor its versions are told. A save passes the saver's own read rule.
 *
 *   BOUNDED. All key comparisons of one check go through one KeyMatcher (integrity-keys.ts); past its budget the
 *   findings made by comparing keys are dropped from the whole tree, CHECK_TOO_LARGE says so, and no refusal rests
 *   on what was not compared. A sub-workflow's version is validated once for one check, however many steps run it, and
 *   a check validates at most CHECK_MAX_VALIDATIONS of them; past that it answers CHECK_TOO_LARGE the same way.
 *
 *   integrityAtSave is what a save asks: the findings to answer, and a refusal when this workflow's own
 *   CHILD_INPUT_MISSING or CHILD_OUTPUT_MISSING stands and the save does not say accept_contract_change. It never
 *   throws: a walk that fails is a warning in the node log and the save goes on with no findings.
 *
 *   store.ts imports this module, so the definition check (validateWorkflow) is handed over in `deps`.
 * @structure IntegrityDeps · MayRead · IntegrityReport · workflowIntegrity · integrityAtSave (the graph types are integrity.ts's)
 * @usage const report = await workflowIntegrity(deps, { holderGhii, where }, id, def, resolved, { mayRead });
 * @version-history
 *   v1.2.0 -- 2026-12-23 -- One check validates each version of a sub-workflow once and at most CHECK_MAX_VALIDATIONS of
 *     them; it had validated twelve versions of each of 250 steps (F-413964c26b, security review portion 40).
 *   v1.1.0 -- 2026-12-09 -- Security review of L6: `mayRead` is required and asked before a child is looked up
 *     (finding 3); integrityAtSave takes the saver's read rule; one KeyMatcher per check, the reads nothing provides
 *     computed once per walk, and the key findings dropped past its budget with CHECK_TOO_LARGE (finding 2).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L6).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import type { ResolvedStepSignals, WorkflowDef, WorkflowDefInput, WorkflowStep } from '../../../models/workflow-schemas.js';
import { SUBFLOW_MAX_DEPTH } from '../../../models/workflow-subflow.js';
import { buildBlueprint } from '../blueprint.js';
import { findChild, childDefAt, nameOf, type ChildTarget, type ParentAt, type SubflowRefusal } from './subflow-validation.js';
import { toParentSpace } from './contract.js';
import type { TeamWhere } from '../team-rules.js';
import {
  integrityFindings, danglingReads, writesOf, findingsOfErrors, withoutKeyFindings, tooLargeFinding,
  type ChildFacts, type IntegrityFinding, type ReadRef, type GraphChild, type IntegrityGraph,
} from './integrity.js';
import { KeyMatcher } from './integrity-keys.js';
import { toMermaid } from './integrity-mermaid.js';

type Validate = (ownerName: string, def: WorkflowDefInput | WorkflowDef, where?: TeamWhere) => Promise<{ ok: boolean; errors: string[]; resolved?: ResolvedStepSignals[] }>;
export interface IntegrityDeps { storage: Storage; config: AimeatConfig; validate: Validate }

/** The most sub-workflow children one walk reads, all levels together. */
const TREE_MAX_CHILDREN = 250;
/** The most other kept versions of a child read for CHILD_OUTPUT_MISSING, newest first. */
const OTHER_VERSIONS_MAX = 10;
/**
 * The most definitions of sub-workflows one check validates: every child a walk may read, and other kept versions
 * for as long as some are left. Past it the check answers CHECK_TOO_LARGE (F-413964c26b).
 */
export const CHECK_MAX_VALIDATIONS = 400;

export type { GraphNode, GraphChild, IntegrityGraph } from './integrity.js';

export interface IntegrityReport {
  /** True when no finding of the whole tree is an error. */
  ok: boolean;
  findings: IntegrityFinding[];
  graph: IntegrityGraph & { mermaid: string };
}

interface WalkOut { graph: IntegrityGraph; findings: IntegrityFinding[]; dangling: ReadRef[]; writes: string[] }
/** Whether the caller reads a workspace: asked before anything of a sub-workflow there is looked up. */
export type MayRead = (where: TeamWhere) => Promise<boolean>;
interface WalkCtx {
  mayRead: MayRead; children: number; matcher: KeyMatcher;
  /** The definitions of sub-workflows this check has validated, by holder, id and the version's own time. */
  resolved: Map<string, ResolvedStepSignals[]>;
  /** What each kept version of a sub-workflow writes, by holder and id: a sub-workflow used twice is read once. */
  versions: Map<string, string[][]>;
  validations: number;
}

const fallbackResolved = (def: Pick<WorkflowDef, 'steps'>): ResolvedStepSignals[] =>
  def.steps.map(s => ({ stepId: s.id, agents: [], offerId: '', success_signal: s.success_signal, required_to_function: s.required_to_function, when: s.when }));

/** One version of a sub-workflow, resolved once for the whole check and within its CHECK_MAX_VALIDATIONS. */
async function resolvedOf(deps: IntegrityDeps, ctx: WalkCtx, t: ChildTarget, def: WorkflowDef): Promise<ResolvedStepSignals[]> {
  const key = def.updatedAt ? `${t.holderGhii}/${t.workflowId}/${def.scope?.version ?? ''}/${def.updatedAt}` : null;
  const hit = key ? ctx.resolved.get(key) : undefined;
  if (hit) return hit;
  // Past the limit the steps' own signals stand in, and the check says that it did not read everything.
  if (ctx.validations >= CHECK_MAX_VALIDATIONS) { ctx.matcher.stop(); return fallbackResolved(def); }
  ctx.validations++;
  const v = await deps.validate(localAccountName(t.holderGhii), def, def.scope ?? undefined);
  const out = v.ok && v.resolved ? v.resolved : fallbackResolved(def);
  if (key) ctx.resolved.set(key, out);
  return out;
}

/** The records other kept versions of a child write and the bound one does not, in the parent's terms. */
async function otherVersionWrites(deps: IntegrityDeps, ctx: WalkCtx, t: ChildTarget, bound: WorkflowDef, vars: Record<string, string> | undefined): Promise<string[]> {
  const boundWrites = new Set([...writesOf(bound, await resolvedOf(deps, ctx, t, bound)).values()].flat());
  const id = `${t.holderGhii}/${t.workflowId}`;
  let all = ctx.versions.get(id);
  if (!all) {
    const kept = await deps.storage.listMemoryHistory(t.holderGhii, `workflows.def.${t.workflowId}`, { limit: OTHER_VERSIONS_MAX });
    const defs = [t.current, ...kept.map(k => k.value as WorkflowDef)].filter(d => d && Array.isArray(d.steps));
    all = [];
    for (const d of defs) {
      if (ctx.matcher.stopped) break;
      all.push([...writesOf(d, await resolvedOf(deps, ctx, t, d)).values()].flat());
    }
    ctx.versions.set(id, all);
  }
  const out = new Set<string>();
  for (const k of all.flat()) if (!boundWrites.has(k)) out.add(toParentSpace(k, vars));
  return [...out];
}

const childOf = (s: WorkflowStep) => (s.action?.kind === 'workflow' ? s.action : null);

async function walk(
  deps: IntegrityDeps, at: ParentAt, def: WorkflowDef, resolved: ResolvedStepSignals[], path: string[], ctx: WalkCtx,
): Promise<WalkOut> {
  const bp = buildBlueprint(def, resolved);
  const facts = new Map<string, ChildFacts>();
  const targets = new Map<string, { t: ChildTarget; bound: WorkflowDef; vars?: Record<string, string> }>();
  const children: GraphChild[] = [];
  const extra: IntegrityFinding[] = [];
  const lifted: Array<{ step: string; label: string; findings: IntegrityFinding[] }> = [];
  for (const s of def.steps) {
    const a = childOf(s);
    if (!a) continue;
    const entry: GraphChild = { step: s.id, workflow: a.workflow, version: a.version ?? null };
    children.push(entry);
    const problem = (code: string, message: string): void => { entry.problem = code; extra.push({ severity: 'error', code, step: s.id, message }); };
    if (++ctx.children > TREE_MAX_CHILDREN) { problem('SUBFLOW_TREE', `step "${s.id}": the sub-workflows hold more than ${TREE_MAX_CHILDREN} sub-workflow steps together; the rest is not checked`); continue; }
    // A child in a workspace the caller does not read: named as the step names it, and nothing of it is looked up,
    // so neither its existence nor its versions are told (security review of L6, finding 3).
    if (at.where && !(await ctx.mayRead({ organism: a.organism ?? at.where.organism, ws: a.ws ?? at.where.ws }))) { entry.unreadable = true; continue; }
    const found = await findChild(deps, at, s.id, a);
    if (!found.ok) { problem(found.code, found.message); continue; }
    const t = found.target;
    Object.assign(entry, { latest_version: t.version, ...(t.organism ? { organism: t.organism } : {}), ...(t.ws ? { ws: t.ws } : {}) });
    const childAt: ParentAt = { holderGhii: t.holderGhii, ...(t.ws ? { where: { organism: t.organism!, ws: t.ws } } : {}) };
    const name = nameOf(childAt, t.workflow);
    const shown = (n: string): string => n.split('/').pop() ?? n;
    if (path.includes(name)) { problem('SUBFLOW_CYCLE', `step "${s.id}": sub-workflows run each other in a cycle: ${[...path.slice(path.indexOf(name)), name].map(shown).join(' → ')}`); continue; }
    if (path.length > SUBFLOW_MAX_DEPTH) { problem('SUBFLOW_DEPTH', `step "${s.id}": sub-workflows nest more than ${SUBFLOW_MAX_DEPTH} levels deep (${[...path, name].map(shown).join(' → ')})`); continue; }
    const version = a.version ?? t.version;
    entry.version = version;
    const bound = await childDefAt(deps, t, version);
    if (!bound) { problem('SUBFLOW_VERSION_NOT_FOUND', `step "${s.id}": version ${version} of "${a.workflow}" does not exist or is no longer kept; the version published now is ${t.version}`); continue; }
    const childResolved = await resolvedOf(deps, ctx, t, bound);
    const sub = await walk(deps, childAt, bound, childResolved, [...path, name], ctx);
    entry.graph = sub.graph;
    const label = `"${a.workflow}" version ${version}`;
    const handed = Object.keys(a.vars ?? {});
    facts.set(s.id, {
      step: s.id, label,
      writes: sub.writes.map(k => toParentSpace(k, a.vars)),
      inputs: sub.dangling.map(r => ({ key: toParentSpace(r.key, a.vars), gate: r.gate })),
      missingVars: (bound.vars ?? []).filter(v => v.default === undefined && !handed.includes(v.name)).map(v => v.name),
    });
    targets.set(s.id, { t, bound, ...(a.vars ? { vars: a.vars } : {}) });
    lifted.push({ step: s.id, label: `${s.id}/${a.workflow}@v${version}`, findings: sub.findings });
  }

  // The reads nothing provides, compared once through the check's matcher and its budget (integrity-keys.ts).
  const dangling = danglingReads(def, resolved, facts, ctx.matcher);
  // CHILD_OUTPUT_MISSING needs what other versions of a child write, read only when a read here is a loose end.
  if (targets.size && dangling.length && !ctx.matcher.exhausted) {
    for (const [sid, { t, bound, vars }] of targets) {
      if (ctx.matcher.stopped) break;
      facts.get(sid)!.otherWrites = await otherVersionWrites(deps, ctx, t, bound, vars).catch((err: unknown) => {
        logger.warn(`workflow sub-workflow "${t.workflow}": its other versions were not read, so CHILD_OUTPUT_MISSING is not decided for step "${sid}"`, { error: String(err) });
        return [];
      });
    }
  }
  const own = [...integrityFindings(def, resolved, facts, { matcher: ctx.matcher, dangling }), ...extra];
  // A child's errors are this workflow's too, named by their path; an input this workflow writes before the step is no loose end.
  const writes = writesOf(def, resolved, facts);
  const lift: IntegrityFinding[] = [];
  for (const l of lifted) {
    const before = new Set<string>();
    const queue = [...(def.steps.find(s => s.id === l.step)?.after ?? [])];
    while (queue.length) { const id = queue.shift()!; if (before.has(id)) continue; before.add(id); queue.push(...(def.steps.find(s => s.id === id)?.after ?? [])); }
    const vars = targets.get(l.step)?.vars;
    for (const f of l.findings) {
      if (f.severity !== 'error') continue;
      if (f.code === 'DANGLING_INPUT' && f.key && !f.subflow && [...before].some(b => (writes.get(b) ?? []).some(w => ctx.matcher.meet(toParentSpace(f.key!, vars), w)))) continue;
      lift.push({ ...f, subflow: f.subflow ? `${l.label} > ${f.subflow}` : l.label });
    }
  }

  const byStep = new Map<string, IntegrityFinding[]>();
  for (const f of own) if (f.step) byStep.set(f.step, [...(byStep.get(f.step) ?? []), f]);
  const kinds = new Map(def.steps.map(s => [s.id, s]));
  const graph: IntegrityGraph = {
    ...bp,
    nodes: bp.nodes.map(n => {
      const s = kinds.get(n.stepId);
      const fs = byStep.get(n.stepId);
      return { ...n, kind: s?.action?.kind ?? 'agent', ...(typeof s?.timeout_min === 'number' ? { timeoutMin: s.timeout_min } : {}), ...(fs?.length ? { findings: fs } : {}) };
    }),
    ...(children.length ? { children } : {}),
    ...(own.some(f => !f.step) ? { findings: own.filter(f => !f.step) } : {}),
  };
  return {
    graph, findings: [...own, ...lift],
    dangling,
    writes: [...new Set([...writes.values()].flat())],
  };
}

/**
 * The integrity report of one workflow and its sub-workflows. `resolved` is what validateWorkflow resolved; a
 * definition that no longer validates passes null with its `errors`, which become findings, and is walked on its
 * steps' own signals.
 */
export async function workflowIntegrity(
  deps: IntegrityDeps, at: ParentAt, id: string, def: WorkflowDef, resolved: ResolvedStepSignals[] | null,
  /** `mayRead` is required: every caller says whose workspace reads count (the caller's, or the saver's at a save). */
  opts: { mayRead: MayRead; errors?: string[] },
): Promise<IntegrityReport> {
  const matcher = new KeyMatcher();
  const out = await walk(deps, at, def, resolved ?? fallbackResolved(def), [nameOf(at, id)], {
    mayRead: opts.mayRead, children: 0, matcher, resolved: new Map(), versions: new Map(), validations: 0,
  });
  const invalid = findingsOfErrors(opts.errors ?? []).filter(f => !out.findings.some(o => o.message === f.message));
  let findings = [...invalid, ...out.findings];
  let graph = out.graph;
  // Past the comparison budget no finding made by comparing keys stands anywhere in the tree, and no refusal rests on one.
  if (matcher.exhausted) {
    graph = stripKeyFindings(graph);
    findings = withoutKeyFindings(findings).filter(f => f.code !== 'CHECK_TOO_LARGE');
    findings.push(tooLargeFinding(matcher));
    graph = { ...graph, findings: [...(graph.findings ?? []).filter(f => f.code !== 'CHECK_TOO_LARGE'), tooLargeFinding(matcher)] };
  }
  return { ok: !findings.some(f => f.severity === 'error'), findings, graph: { ...graph, mermaid: toMermaid(graph) } };
}

/** A graph without the findings made by comparing keys, at every level. */
function stripKeyFindings(g: IntegrityGraph): IntegrityGraph {
  const nodes = g.nodes.map(({ findings, ...n }) => {
    const kept = withoutKeyFindings(findings ?? []);
    return kept.length ? { ...n, findings: kept } : n;
  });
  const rest = withoutKeyFindings(g.findings ?? []);
  const base: IntegrityGraph = { ...g };
  delete base.findings;
  return {
    ...base, nodes, ...(rest.length ? { findings: rest } : {}),
    ...(g.children ? { children: g.children.map(c => (c.graph ? { ...c, graph: stripKeyFindings(c.graph) } : c)) } : {}),
  };
}

/** The codes of this workflow's own findings that refuse a save (unless it says accept_contract_change). */
const REFUSING = new Set(['CHILD_INPUT_MISSING', 'CHILD_OUTPUT_MISSING']);

/**
 * What a save asks: the findings it answers as `integrity`, and a refusal (409, the first refusing code) when one
 * of this workflow's own CHILD_INPUT_MISSING or CHILD_OUTPUT_MISSING stands and the save does not accept it.
 */
export async function integrityAtSave(
  deps: IntegrityDeps, at: ParentAt, id: string, input: WorkflowDefInput, resolved: ResolvedStepSignals[], accept: boolean,
  /** The saver's own workspace read rule: a save does not answer findings of a workspace the saver does not read. */
  mayRead: MayRead,
): Promise<{ findings: IntegrityFinding[]; refusal?: SubflowRefusal }> {
  try {
    const report = await workflowIntegrity(deps, at, id, input as unknown as WorkflowDef, resolved, { mayRead });
    const refusing = report.findings.filter(f => REFUSING.has(f.code) && !f.subflow && f.severity === 'error');
    if (refusing.length && !accept) {
      return { findings: report.findings, refusal: {
        ok: false, status: 409, code: refusing[0]!.code,
        message: `${refusing.map(f => f.message).join(' ')} Save again with accept_contract_change: true to keep it as it is.`,
        details: { integrity: refusing },
      } };
    }
    return { findings: report.findings };
  } catch (err) {
    logger.warn(`workflow "${id}": the integrity check did not finish; the save goes on without it`, { error: String(err) });
    return { findings: [] };
  }
}
