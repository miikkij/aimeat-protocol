/**
 * @file public/views/profile/workflows/flow.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace workflow as the lane diagram's data (components/WorkflowFlow.js): one
 *   lane for the workspace, which starts the run and ends it, and one lane per doer in the order
 *   the steps name them. A step stands in its doer's lane, an arrow follows each `after`, and an
 *   arrow into a step that runs only on one answer carries that answer's label. A question that
 *   moves on to another member is drawn as a dashed arrow into that member's lane. With a run, each
 *   step shows its state in that run. The section is the same on a workflow's page and a run's.
 * @structure flowOf(ctx, def, run) → { lanes, nodes, edges, legend } · secFlow(ctx, def, run, num)
 * @usage import { secFlow } from './flow.js';
 * @version-history
 *   2026-12-29 -- A step whose agent's computer is away reads "Waiting for your computer".
 *   v1.1.0 -- 2026-12-09 -- A sub-workflow step stands in the workspace's lane and says the workflow it runs, not in a lane "no doer".
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { PageSection } from '/components/PageSection.js';
import { WorkflowFlow } from '/components/WorkflowFlow.js';
import { Hint } from '/components/Hint.js';
import { loc, stepTitle, stepWord, stepTone, shownState, toneStatus } from './frame.js';
import { T, waitingHumanWord, groupName, ownerOf } from './team.js';
import { P } from './structure.js';

const WS = ':workspace';
const NOBODY = ':nobody';
const isHuman = (s) => s.action?.kind === 'human-input';
const laneIdOf = (by) => by?.owner || (by?.group ? 'group:' + by.group : by?.role ? 'role:' + by.role : NOBODY);
// A sub-workflow step names no doer: the workspace starts the other workflow, whose steps name their own.
const isChild = (s) => s.action?.kind === 'workflow';
const laneOf = (s) => (isChild(s) ? WS : laneIdOf(s.by));

/** The label of the answer a step waits for: the option's own words, as the person who answers reads them. */
function branchLabel(def, step, parentId) {
  const w = step.when;
  if (!w || w.op !== 'json_field' || w.path !== 'pick' || w.equals === undefined) return '';
  const parent = def.steps.find(s => s.id === parentId);
  if (!isHuman(parent) || parent.action.answer_to_key !== w.key) return '';
  const opt = (parent.action.question?.options || []).find(o => o.id === w.equals);
  return loc(opt?.label) || String(w.equals);
}

export function flowOf(ctx, def, run) {
  const steps = def.steps || [];
  const who = (name) => (name === ctx.me ? T('memberYou', { name }) : name);
  const laneTitle = (id) => (id === NOBODY ? T('flowLaneNoDoer') : id.startsWith('role:') ? T('role.' + id.slice(5))
    : id.startsWith('group:') ? T('flowLaneGroup', { group: groupName(ctx, id.slice(6)) }) : who(id));
  // A question moves on to a member or to a group; either has its own lane.
  const movesTo = (s) => { const to = isHuman(s) ? s.action.escalate?.to : null; return to && (to.owner || to.group) ? laneIdOf(to) : ''; };
  const doerLanes = [];
  const addLane = (id) => { if (id !== WS && !doerLanes.includes(id)) doerLanes.push(id); };
  steps.forEach(s => { addLane(laneOf(s)); if (movesTo(s)) addLane(movesTo(s)); });
  const agentsOf = (id) => [...new Set(steps.filter(s => laneOf(s) === id && !s.action && typeof s.agent === 'string' && s.agent).map(s => s.agent))];
  const lanes = [
    // The workspace's lane names the workflow's owner: who is told when a step waits for its doer.
    { id: WS, title: T('flowLaneWorkspace', { ws: ctx.scope?.ws_name || def.scope?.ws || '' }),
      sub: ownerOf(ctx, def) ? T('flowLaneOwner', { who: who(ownerOf(ctx, def)) }) : T('flowLaneWorkspaceSub') },
    ...doerLanes.map(id => ({ id, title: laneTitle(id), sub: agentsOf(id).map(a => T('flowSubAgent', { agent: a })).join(', ') })),
  ];

  const trigger = def.trigger?.kind || 'manual';
  const start = trigger === 'schedule' ? { title: T('flowStartSchedule') }
    : trigger === 'event' ? { title: T('flowStartRows'), sub: T('flowStartRowsSub', { space: def.trigger?.match?.space || def.trigger?.space || '' }) }
      : { title: T('flowStartManual') };
  const stateOf = (s) => {
    const st = shownState(run?.steps?.[s.id]);
    // A question says whom it waits for: "you" only when it is put to the person who looks.
    return st && st !== 'pending' ? { word: st === 'waiting-human' ? waitingHumanWord(ctx, run.steps[s.id]) : stepWord(st), tone: toneStatus(stepTone(st)) } : undefined;
  };
  // The box has room for one short line: the fan-out and the version are in section "Structure".
  const subOf = (s) => (isChild(s) ? P('g.runsLatest', { wf: s.action.workflow })
    : isHuman(s) ? T(s.action.work === 'do' || s.action.work === 'provide' ? 'flowSubWork' : 'flowSubQuestion', { who: laneTitle(laneOf(s)) })
    : s.action?.kind === 'ai' ? T('flowSubAi', { who: laneTitle(laneOf(s)) })
      : typeof s.agent === 'string' && s.agent ? T('flowSubAgent', { agent: s.agent }) : '');

  // The start stands over the first step, as the end stands after the last: neither takes a column of its own at the start.
  const firstRoot = steps.find(s => !(s.after || []).length);
  /** @type {Array<Record<string, any>>} */
  const nodes = [{ id: ':start', lane: WS, kind: 'event', title: start.title, sub: start.sub, beside: firstRoot?.id }];
  const edges = [];
  const children = (id) => steps.filter(s => (s.after || []).includes(id));
  steps.forEach((s, i) => {
    nodes.push({ id: s.id, lane: laneOf(s), kind: isHuman(s) ? 'human' : 'auto', num: String(i + 1), title: stepTitle(s), sub: subOf(s), state: stateOf(s) });
    if (!(s.after || []).length) edges.push({ from: ':start', to: s.id });
    for (const p of s.after || []) edges.push({ from: p, to: s.id, label: branchLabel(def, s, p) });
    if (!children(s.id).length) edges.push({ from: s.id, to: ':end' });
    // A question that moves on: the member it goes to answers the same question, with the same ways on.
    const esc = isHuman(s) ? s.action.escalate : null;
    if (movesTo(s)) {
      const id = s.id + ':moved';
      nodes.push({ id, lane: movesTo(s), kind: 'human', title: T('flowMoved'), sub: T('flowMovedSub', { who: laneTitle(movesTo(s)) }), beside: s.id });
      edges.push({ from: s.id, to: id, dashed: true, label: T('flowEscalate', { hours: Math.round((esc.after_min || 2880) / 60) }) });
      // The ways on from there are the question's own, so they carry no second set of words.
      for (const ch of children(s.id)) edges.push({ from: id, to: ch.id });
    }
  });
  nodes.push({ id: ':end', lane: WS, kind: 'event', title: T('flowEnd'), sub: T('flowEndSub') });
  const legend = [
    { kind: 'auto', label: T('flowLegendAuto') },
    { kind: 'human', label: T('flowLegendHuman') },
    { kind: 'event', label: T('flowLegendEvent') },
  ];
  return { lanes, nodes, edges, legend };
}

/** The section "Flow": the diagram and one line on what the workspace does between the steps. */
export function secFlow(ctx, def, run, num, first) {
  if (!def?.steps?.length) return null;
  const f = flowOf(ctx, def, run);
  return html`
    <${PageSection} id="wp-flow" num=${num} title=${T('secFlow')} count=${T('flowSub')} first=${first}>
      <${WorkflowFlow} ariaLabel=${T('flowAria')} lanes=${f.lanes} nodes=${f.nodes} edges=${f.edges} legend=${f.legend} />
      <${Hint}>${T('flowHint')}<//>
    <//>`;
}
