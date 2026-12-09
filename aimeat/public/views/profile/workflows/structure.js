/**
 * @file public/views/profile/workflows/structure.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow's page, the parts that read the integrity check, the health metrics and the
 *   price: section "Structure" (the graph of steps, loops, branches, joins and sub-workflows drawn with
 *   the Mermaid component the workspace documents use, what the check found by the step it concerns,
 *   and the sub-workflows with a way to open a readable one), section "Health" (per step and per doer:
 *   runs, mean and 90th percentile duration, rounds per run, first-time rate, failures by code, AI cost
 *   and what agents reported), and section "Cost" (per round, worst case, the limit, the rounds it covers,
 *   and what a run does at the limit and after a round with nothing new, as read-only facts). Every
 *   machine word is said in the reader's language; a server sentence stands only where no words exist
 *   for its code.
 * @structure P · findingWords · stepFindingNotes · secStructure · secHealth · secCost · hasPipes
 * @usage import { secStructure, secHealth, secCost } from './structure.js';
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L8).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { PageSection } from '/components/PageSection.js';
import { Mermaid } from '/components/Mermaid.js';
import { List, Row, Name, Desc, Num, Cell, Doors } from '/components/List.js';
import { Facts } from '/components/Facts.js';
import { Action } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { HelpLabel } from '/components/HelpTip.js';
import { SubHeading } from '/components/SubHeading.js';
import { money, percent, num as fmtNum } from '/js/format.js';
import { c, stepTitle, durationWords } from './frame.js';
import { graphMermaid, findingsByStep } from './pipe-model.js';
import { scopeOf } from '/js/services/workflows.js';

/** The words of these parts: profile.workflows.cover.pipe.* */
export const P = (key, vars) => c('pipe.' + key, vars);

const SEV_TONE = { error: 'danger', warning: 'attention', info: 'off' };
const FINDING_WORDS = new Set(['DANGLING_INPUT', 'UNREACHABLE', 'NO_TIMEOUT', 'UNUSED_OUTPUT', 'CHILD_INPUT_MISSING', 'CHILD_OUTPUT_MISSING', 'CHECK_TOO_LARGE']);

/** A record's key as the page says it: while a workspace is listed, without the workspace's own root, as signalWords does. */
const shortKey = (key) => (scopeOf() ? String(key || '').replace(/^organism\.[^.]+\.w\.[^.]+\./, '') : String(key || ''));

/** One finding in the reader's words: the code's own sentence, or the server's when the page has none for it. */
export function findingWords(f) {
  if (FINDING_WORDS.has(f.code)) return P('finding.' + f.code, { key: shortKey(f.key) });
  if (String(f.code || '').startsWith('SUBFLOW_')) return P('finding.SUBFLOW', { code: f.code });
  return f.message || f.code;
}

/** The notes a step's row gets from the check: one line per finding, its severity first. */
export function stepFindingNotes(check, stepId) {
  const list = check ? findingsByStep(check).byStep[stepId] || [] : [];
  return list.map(f => `${P('sev.' + f.severity)}: ${findingWords(f)}`);
}

/** Whether a definition uses a loop, a branch, a join or a sub-workflow: then the structure is worth drawing. */
export const hasPipes = (def) => !!(def?.loops?.length || (def?.steps || []).some(s => s.for_each || (s.join && s.join.mode !== 'all') || s.action?.kind === 'workflow'));

/** The words the graph is drawn with. Depth 0 is this workflow, whose steps are named as its page names them. */
function graphWords(def) {
  return {
    title: (stepId, depth) => (depth ? stepId : stepTitle((def?.steps || []).find(s => s.id === stepId)) || stepId),
    forEach: (max) => P('g.forEach', { max }),
    join: (mode, count) => (mode === 'any' ? P('g.joinAny') : mode === 'count' ? P('g.joinCount', { n: count ?? '' }) : P('g.joinAll')),
    runs: (wf, v) => (v ? P('g.runs', { wf, v }) : P('g.runsLatest', { wf })),
    loop: (l) => (l.kind === 'for' ? P(typeof l.count === 'number' ? 'g.loopFor' : 'g.loopForVar', { id: l.id, n: l.count ?? l.max, max: l.max }) : P('g.loopWhile', { id: l.id, max: l.max })),
    child: (wf, v) => (v ? P('g.child', { wf, v }) : wf),
    notShown: () => P('g.notShown'),
    problem: (code) => P('g.problem', { code }),
  };
}

/** Section "Structure": the graph, what the check found, and the sub-workflows. */
export function secStructure(ctx, item, num) {
  const def = item.def;
  const report = ctx.detail?.id === def.id ? ctx.detail.check : null;
  if (!report) return null;
  const { byStep, general, counts } = findingsByStep(report);
  const nameOf = (id) => stepTitle(def.steps.find(s => s.id === id)) || id;
  const rows = [
    ...def.steps.flatMap(s => (byStep[s.id] || []).map((f, i) => ({ key: `${s.id}:${i}`, f, where: nameOf(s.id) }))),
    ...general.map((f, i) => ({ key: `g:${i}`, f, where: f.subflow ? P('inSub', { path: f.subflow }) : f.loop ? P('loopName', { id: f.loop }) : f.step ? nameOf(f.step) : P('wholeWorkflow') })),
  ];
  const children = report.graph?.children || [];
  const total = counts.error + counts.warning + counts.info;
  return html`
    <${PageSection} id="wp-structure" num=${num} title=${P('secStructure')}
      count=${total ? [counts.error && P('findingsErrors', { n: counts.error }), counts.warning && P('findingsWarnings', { n: counts.warning }), counts.info && P('findingsNotes', { n: counts.info })].filter(Boolean).join(' · ') : P('secStructureSub')}>
      <${Mermaid} chart=${graphMermaid(report.graph, graphWords(def))} />
      ${rows.length ? html`
        <${List} cols="kind-name-desc" dense>
          ${rows.map(({ key, f, where }) => html`
            <${Row} key=${key}>
              <${Cell}><${Mark} kind="status" tone=${SEV_TONE[f.severity] || 'off'}>${P('sev.' + f.severity)}<//><//>
              <${Name} meta=${f.code}>${where}<//>
              <${Desc}>${findingWords(f)}<//>
            <//>`)}
        <//>` : html`<${Note} kind="quiet">${P('findingsNone')}<//>`}
      ${children.length ? html`
        <${SubHeading} level=${3}><${HelpLabel} term="concept.sub_workflow">${P('childrenTitle')}<//><//>
        <${List} cols="name-desc-doors" dense>
          ${children.map((ch, i) => html`
            <${Row} key=${ch.step + ':' + i}>
              <${Name} meta=${P('childOfStep', { step: nameOf(ch.step) })}>${ch.version ? P('g.child', { wf: ch.workflow, v: ch.version }) : ch.workflow}<//>
              <${Desc}>${ch.unreadable ? P('childNotShown') : ch.problem ? P('g.problem', { code: ch.problem }) : ch.latest_version && ch.version && ch.latest_version > ch.version ? P('childNewer', { v: ch.latest_version }) : P('childBound')}<//>
              <${Doors}>${ch.unreadable || ch.problem ? null : html`<${Action} small row onClick=${() => ctx.openWorkflowAt(ch.ws ? { organism: ch.organism || ctx.scope?.organism, ws: ch.ws } : ctx.scope, ch.workflow)}>${c('open')}<//>`}<//>
            <//>`)}
        <//>` : null}
      <${Hint}>${P('structureHint')}<//>
    <//>`;
}

/** Failures by code, the AI cost and what agents reported, as one line under a row's name. */
function metricMeta(m) {
  const fails = Object.entries(m.failures || {}).map(([code, n]) => `${code} ×${n}`).join(', ');
  return [fails ? P('h.failed', { list: fails }) : '', m.cost_usd ? P('h.cost', { usd: money(m.cost_usd) }) : '', m.reported_cost_usd ? P('h.reported', { usd: money(m.reported_cost_usd) }) : ''].filter(Boolean).join(' · ');
}
/** Who did a step's work, as the health metrics name a doer: AIMEAT itself, a model, an agent of a member, or a person. */
export function doerName(ctx, doer) {
  const d = String(doer || '');
  if (!d || d === 'engine') return P('actorEngine');
  if (d.startsWith('ai:')) return P('doerModel', { model: d.slice(3) });
  const [local] = d.split('@');
  if (local.includes('#')) { const [agent, owner] = local.split('#'); return P('doerAgent', { agent, owner: owner === ctx.me ? c('you') : owner }); }
  return local === ctx.me ? c('you') : local;
}
const pct = (rate) => (typeof rate === 'number' ? percent(rate * 100, { maximumFractionDigits: 0 }) : '·');
const dur = (ms) => (typeof ms === 'number' ? durationWords(ms) : '·');

/** Section "Health": per step and per doer, from the logs of the runs the workflow keeps. */
export function secHealth(ctx, item, num) {
  const def = item.def;
  const m = ctx.detail?.id === def.id ? ctx.detail.health?.metrics : null;
  if (!m) return null;
  const head = (first) => [first, { label: P('h.runs'), num: true }, { label: P('h.mean'), num: true }, { label: P('h.p90'), num: true }, { label: P('h.rounds'), num: true }, { label: html`<${HelpLabel} term="workflow.first_pass">${P('h.first')}<//>`, num: true }];
  const nums = (x, rounds) => html`
    <${Num}>${x.runs}<//><${Num}>${dur(x.mean_ms)}<//><${Num}>${dur(x.p90_ms)}<//>
    <${Num}>${typeof rounds === 'number' ? fmtNum(Math.round(rounds * 10) / 10) : '·'}<//><${Num}>${pct(x.first_pass_rate)}<//>`;
  const steps = (m.steps || []).filter(s => s.runs);
  return html`
    <${PageSection} id="wp-health" num=${num} title=${P('secHealth')} count=${P('secHealthSub', { n: m.sample?.runs ?? 0 })}>
      ${steps.length ? html`
        <${List} keepCols cols="name-n-n-n-n-n" head=${head(P('h.step'))}>
          ${steps.map(s => html`<${Row} key=${s.stepId}><${Name} meta=${metricMeta(s)}>${stepTitle(def.steps.find(x => x.id === s.stepId)) || s.stepId}<//>${nums(s, s.rounds_mean)}<//>`)}
        <//>
        ${(m.doers || []).length ? html`
          <${List} keepCols cols="name-n-n-n-n-n" apart head=${head(P('h.doer'))}>
            ${m.doers.map(x => html`<${Row} key=${x.doer}><${Name} meta=${[P('h.steps', { steps: x.steps.map(id => stepTitle(def.steps.find(s => s.id === id)) || id).join(', ') }), metricMeta(x)].filter(Boolean).join(' · ')}>${doerName(ctx, x.doer)}<//>${nums(x, null)}<//>`)}
          <//>` : null}` : html`<${Note} kind="quiet">${P('healthNone')}<//>`}
      <${Hint}>${P(m.sample?.cut ? 'healthHintCut' : 'healthHint', { runs: m.sample?.runs ?? 0, events: m.sample?.events ?? 0 })}<//>
    <//>`;
}

/** Section "Cost": the price of a paid loop or fan-out and what a run does at its limit, as facts. */
export function secCost(ctx, item, num) {
  const def = item.def;
  const p = ctx.detail?.id === def.id ? ctx.detail.preflight : null;
  const cost = p?.cost;
  const capped = typeof def.maxCostUsd === 'number';
  if (!cost && !capped) return null;
  const usd = (n) => (typeof n === 'number' ? money(n) : P('cost.noEstimate'));
  const paidLoop = !!(def.loops?.length);
  return html`
    <${PageSection} id="wp-cost" num=${num} title=${html`<${HelpLabel} term="concept.workflow_cost_limit">${P('secCost')}<//>`} count=${P('secCostSub')}>
      <${Facts} rows=${[
        { k: P('cost.cap'), v: capped ? money(def.maxCostUsd) : P('cost.noCap') },
        cost && { k: P('cost.perRound'), v: usd(cost.per_round_usd) },
        cost && { k: P('cost.worst'), v: usd(cost.worst_case_usd) },
        cost && { k: P('cost.covers'), v: typeof cost.rounds_covered_by_cap === 'number' ? String(cost.rounds_covered_by_cap) : P('cost.noEstimate') },
        cost && { k: P('cost.basisLabel'), v: P('cost.basis.' + (cost.basis || 'none')) },
        cost && { k: P('cost.maxCalls'), v: String(cost.max_paid_calls ?? 0) },
        p?.tasks && { k: P('cost.tasks'), v: String(p.tasks.max_per_run) },
        { k: html`<${HelpLabel} term="workflow.on_cost_limit">${P('cost.atLimitLabel')}<//>`, v: P('cost.atLimit.' + (def.on_cost_limit === 'ask' ? 'ask' : 'stop')) },
        paidLoop && { k: html`<${HelpLabel} term="workflow.on_no_progress">${P('cost.noProgressLabel')}<//>`, v: P('cost.noProgress.' + (def.on_no_progress === 'ask' ? 'ask' : 'exit-loop')) },
      ].filter(Boolean)} />
      ${cost?.confirmation_needed ? html`<${Note}>${P('cost.confirmNeeded')}<//>` : null}
      <${Hint}>${P('costHint')}<//>
    <//>`;
}
