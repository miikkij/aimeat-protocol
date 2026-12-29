/**
 * @file public/views/profile/workflows/run.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One run as its own page under its workflow: the outcome as one sentence, the
 *   question to the person when a step waits for them (answerable right there), every step with
 *   its state in words and what the node observed, and the raw record as a fold (the pinned
 *   definition, the variables, the observations as JSON) for whoever needs the machine's words.
 * @structure renderRun
 * @usage import { renderRun } from './run.js';
 * @version-history
 *   2026-12-29 -- A step whose agent's computer is away reads "Waiting for your computer".
 *   v1.20.0 — 2026-12-09 — Loops, branches and sub-workflows (run-parts.js): each step says why it failed (code and message as served) and its loop's round, lists its branches one item each, and names its child run with a way to open it when the reader reads its workspace; sections "Loops", "Spending" (the run's or its tree's spend, holds and limit) and "Run log" (a page of events at a time, the chain's verdict, a download); a child run says which run started it. The title's question mark explains a workflow.
 *   v1.19.0 — 2026-12-05 — The words of the step states stand under the steps on the page's own ground, without the engine's tokens; in the rail the tinted marks could not be read on the dark block.
 *   v1.18.0 — 2026-12-05 — A workspace workflow's run shows its flow as the lane diagram, each step with its state in this run.
 *   v1.17.1 — 2026-12-05 — A step's answer is said with the option's label, not its id.
 *   v1.17.0 — 2026-12-05 — A workspace workflow's run: each step says who does it and, when it waits, for whom or why; the question shows only to a member it was put to; sections "What happened" and "Costs" follow the steps, with who reads the run; continue, cancel and run again show to a member who may write in the workspace. The sections are numbered as they show.
 *   v1.16.0 — 2026-12-05 — A run that ended with a failed step has the action "Continue from <step>", and the verdict says what continuing does.
 *   v1.15.0 — 2026-12-05 — A step that was not taken says why: its own condition did not hold, or the steps before it were skipped by choice.
 *   v1.14.2 — 2026-10-20 — The status chip passes the run to runWord, so a run refused in flight reads
 *     "Stopped" (secaudit 2026-10, v64). A step skipped because the run stopped in flight says so,
 *     not that a step before it failed.
 *   v1.14.1 — 2026-09-26 — The run record scrolls after 32rem again, as main's .wp-code did (Code
 *     scroll="page"; fix pass).
 *   v1.14.0 — 2026-09-26 — Every part is a component that takes data (page group G5): the head's tags are Marks as data (main's grey took, check, sandbox and variable tags come back as the dim Mark, main's og-chip--dim), the verdict the Box in its tone, the steps the WorkflowSteps, the rail's states plain lines, the record the Code block; the crumb's way back is data.
 *   v1.13.0 — 2026-09-26 — A run's record is the Code block (css/components/code-block.css), a unification: Jouni's decision "Code block".
 *   v1.12.0 — 2026-09-26 — A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.11.0 — 2026-09-26 — A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.10.0 — 2026-09-26 — Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v1.9.0 — 2026-09-25 — The loading line's blinking mark is the library's Loading mark (css/components/loading-mark.css), moved unchanged out of five sheets (UI consolidation phase 5, a move).
 *   v1.8.0 — 2026-09-25 — Every word that says a state is the Status (.poster-status fine, attention, danger, off), a unification: Jouni's decision Status.
 *   v1.7.0 — 2026-09-25 — Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.6.0 — 2026-09-25 — Code inside a sentence or a value line is the code-inline cut of the Code block (UI consolidation phase 5, a unification).
 *   v1.5.0 — 2026-09-25 — Every time a thing happened wears .poster-time (Jouni's decision "Timestamp", a unification).
 *   v1.4.0 — 2026-09-25 — A delete, revoke or reset link keeps its coral as the action link's danger
 *     tone, .poster-action--danger (Jouni's decision "Action link").
 *   v1.3.0 — 2026-09-25 — Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v1.2.0 — 2026-09-25 — The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   v1.1.0 — 2026-09-25 — The og- page kit is library components: PageSection and FoldSection in /components, the kit's rules in css/components (tab-page, crumb-trail, page-head, figure-strip, page-section, fold-row, setting-box, form-fields, space-table) and css/views/organism-controls.css (UI consolidation phase 5, a move).
 *   v1.0.0 — 2026-08-30 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { PageSection } from '/components/PageSection.js';
import { FoldSection } from '/components/FoldSection.js';
import { collectImages, ImageStrip } from '/components/ImageDeliverable.js';
import { Box } from '/components/Box.js';
import { Action, Loud } from '/components/Action.js';
import { Mark, Marks, Label, Code } from '/components/Mark.js';
import { Split, Stack } from '/components/Layout.js';
import { Note } from '/components/Note.js';
import { WorkflowSteps } from '/components/WorkflowSteps.js';
import { c, loc, rel, day, durationWords, stepWord, stepTone, shownState, runWord, runTone, inFlight, toneStatus, verdictOf, stepTitle, stepAgents, signalWords, renderPage, isRed, kindWords } from './frame.js';
import { questionBlock } from './cover.js';
import { secFlow } from './flow.js';
import { verdictTone } from './detail.js';
import { T, doerWords, waitingDoerWhy, waitingHumanWord, secEvents, secCosts } from './team.js';
import { stepPipes, secLoops, secSpending, secRunLog, parentNote } from './run-parts.js';
import { treeCostOf } from './pipe-model.js';

export function renderRun(ctx, item, runId) {
  const run = ctx.run?.runId === runId ? ctx.run : null;
  const wfTitle = loc(item.def.title) || item.def.id;
  const back = { label: c('backToWorkflow'), onClick: () => ctx.pickView({ kind: 'detail', id: item.def.id }) };
  const crumbWf = { label: wfTitle, onClick: () => ctx.pickView({ kind: 'detail', id: item.def.id }) };
  if (!run) return renderPage(ctx, { crumbs: [crumbWf, '…'], title: wfTitle, back, children: html`<${Note} kind="loading">${t('common.loading')}<//>` });

  const def = run.defSnapshot || item.def;
  const v = verdictOf(run);
  const live = inFlight(run);
  const green = def.steps.filter(s => run.steps?.[s.id]?.state === 'green').length;
  const took = run.endedAt ? durationWords(new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime()) : '';
  const waiting = def.steps.filter(s => run.steps?.[s.id]?.state === 'waiting-human');
  // A workspace workflow's question is this person's to answer only when it was put to them.
  const team = def.scope || null;
  const mine = waiting.filter(s => { const to = run.steps[s.id].human?.to; return !to || to.includes(ctx.me); });
  const mayAct = !team || !!ctx.team?.mayWrite;
  // A question a child run of this one puts to the reader (a sub-workflow's review, its loop's limit) is
  // answerable here too: the run waits for it.
  const childIds = new Set(Object.values(run.steps || {}).flatMap(rs => [rs?.child?.runId, ...(rs?.branches || []).map(b => b.child?.runId)]).filter(Boolean));
  const childAsks = ctx.pending.filter(p => childIds.has(p.runId));
  const asks = mine.length + childAsks.length;
  // While it waits for such an answer, the verdict says so rather than that the step is at work.
  if (childAsks.length && !mine.length && live) v.head = c('pipe.childAsks', { wf: loc(childAsks[0].workflowTitle) || childAsks[0].workflowId });
  // The sections are numbered as they show.
  let shown = asks ? 1 : 0;
  const n = () => String(++shown).padStart(2, '0');
  const resolvedOf = (id) => (run.resolved || []).find(r => r.stepId === id);
  const isCheck = run.mode === 'signals-only';
  // Section "Spending" shows for a run in a tree of sub-workflows, one with a limit, or one that spent.
  const spends = !!treeCostOf(run) && !(team && !run.treeLedger && !run.treeCost);
  const title = `${wfTitle} · ${isCheck ? c('checkWord') : c('runWord')} ${day(run.startedAt)}`;

  const marks = [
    { kind: 'status', tone: toneStatus(runTone(run.status)), label: runWord(run.status, run) },
    { label: c('startedChip', { when: rel(run.startedAt) }) },
    { label: c('producedChip', { n: green, total: def.steps.length }) },
    took ? { label: c('tookChip', { took }), tone: 'dim' } : null,
    isCheck ? { label: c('checkChip'), tone: 'dim' } : run.mode === 'full-sandbox' ? { label: c('sandboxRun'), tone: 'dim' } : null,
    // A workspace workflow's run says the row it is for and who started it; the event's other fields are in the raw data.
    team && run.vars?.event_row_id ? { label: T('rowChip', { id: run.vars.event_row_id }) } : null,
    team && run.startedBy ? { label: T('startedByChip', { who: run.startedBy }), tone: 'dim' } : null,
    ...Object.entries(run.vars || {}).filter(([k]) => k !== 'run' && !(team && k.startsWith('event_'))).slice(0, 3).map(([k, val]) => ({ key: k, label: `${k} = ${val}`, tone: 'dim' })),
  ];
  // A run that ended with a failed step continues from that step: the first one in the definition's order.
  const failedStep = run.status === 'partial' && !isCheck ? def.steps.find(s => isRed(run.steps?.[s.id]?.state)) : null;
  const doors = html`
    ${failedStep && mayAct ? html`<${Loud} disabled=${ctx.cancelling} onClick=${() => ctx.handleRerun(item.def.id, run.runId, failedStep.id, stepTitle(failedStep))}>${c('rerunFrom', { step: stepTitle(failedStep) })}<//>` : null}
    ${asks ? html`<${Loud} onClick=${() => document.getElementById('wp-question')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>${c('answer')}<//>` : null}
    ${live && mayAct ? html`<${Action} small tone="danger" disabled=${ctx.cancelling} onClick=${() => ctx.handleCancel(item.def.id, run.runId)}>${t('profile.workflows.cancelRun')}<//>` : null}
    ${!live && !isCheck && mayAct ? html`<${Action} small onClick=${() => { ctx.pickView({ kind: 'detail', id: item.def.id }); ctx.openConfirm(item.def.id); }}>${c('runAgain')}<//>` : null}`;
  // The words a step's state can be, each in its tone. They stand under the steps, on the page's own
  // ground: in the rail the tinted marks could not be read on the dark block, and a rail holds places
  // to go. The engine's own tokens are in the raw data at the end of the page, never here.
  const stateWords = ['green', 'output-red', 'input-red', 'waiting-human', 'waiting-computer', 'timed-out', 'agent-offline', 'skipped', 'not-taken', ...(team ? ['waiting-doer'] : [])];
  const railGroups = [];

  return renderPage(ctx, {
    crumbs: [crumbWf, isCheck ? c('checkWord') : c('runWord') + ' ' + day(run.startedAt)],
    title, marks, doors, railGroups, back, help: 'concept.workflow',
    children: html`
      <${Box} tone=${verdictTone(v.tone)} name=${v.head}><${Note}>${v.sub}<//>${failedStep ? html`<${Note}>${c('rerunHint')}<//>` : null}${parentNote(ctx, run)}<//>
      ${asks ? html`<${PageSection} id="wp-question" num="01" title=${c('secQuestion')} first>
        ${ctx.pending.filter(p => p.runId === run.runId).map(p => questionBlock(ctx, p, false))}
        ${childAsks.map(p => questionBlock(ctx, p, true))}
        ${mine.length && !ctx.pending.some(p => p.runId === run.runId) ? html`<${Note} kind="loading">${c('questionLoading')}<//>` : null}
      <//>` : null}
      ${team ? secFlow(ctx, def, run, n(), !asks) : null}
      <${PageSection} id="wp-run-steps" num=${n()} title=${c('secSteps')} count=${`${def.steps.length} · ${c('secRunStepsSub')}`} first=${!asks && !team}>
        <${WorkflowSteps} steps=${def.steps.map((s, i) => {
          const rs = run.steps?.[s.id] || {};
          const r = resolvedOf(s.id);
          const shown = shownState(rs);
          const tone = stepTone(shown);
          const agents = stepAgents(s, r);
          const who = s.by ? doerWords(ctx, s, rs) : s.action?.kind === 'human-input' ? c('you') : s.action?.kind === 'workflow' ? kindWords(s) : agents.join(', ');
          const obs = ctx.observedWords(rs.outputObserved || rs.inputObserved);
          const imgs = collectImages([rs.outputObserved, rs.inputObserved, rs.writes], s.id);
          // An answer is said with the option's own label, as the person saw it; the id only when the option is gone.
          const pickLabel = (id) => loc((s.action?.question?.options || []).find(o => o.id === id)?.label) || id;
          const picked = rs.human?.answer ? (rs.human.answer.pick ? [rs.human.answer.pick] : (rs.human.answer.picks || [])).map(pickLabel).join(', ') : '';
          // Loops, branches and sub-workflows: the failure reason, the round, the branches, the child run.
          const pipes = stepPipes(ctx, run, def, s, rs);
          const why = rs.state === 'input-red' ? c('whyInput', { what: r?.required_to_function && r.required_to_function !== 'none' ? signalWords(r.required_to_function) : '' })
            : rs.state === 'output-red' ? (r?.success_signal || !rs.failure ? c('whyOutput', { what: r?.success_signal ? signalWords(r.success_signal) : '' }) : '')
            : rs.state === 'not-taken' ? (r?.when && rs.whenObserved !== undefined ? c('whyNotTaken', { what: signalWords(r.when) }) : c('whyNotTakenBranch'))
            : rs.state === 'skipped' ? c(run.refusal?.stoppedBefore ? 'whySkippedStopped' : 'whySkipped') : rs.state === 'timed-out' ? c('whyTimedOut') : rs.state === 'agent-offline' ? c('whyOffline')
            // A step with no output check of its own (a sub-workflow step) has nothing to name after "Produced".
            : rs.state === 'green' ? (r?.success_signal ? c('whyGreen', { what: signalWords(r.success_signal) }) : '') : shown === 'waiting-computer' ? rs.waitingComputer.since ? c('whyWaitingComputer', { since: rel(rs.waitingComputer.since) }) : c('whyWaitingComputerTeam')
            : rs.state === 'dispatched' ? c('whyDispatched', { since: rel(rs.startedAt || run.startedAt) })
            : rs.state === 'waiting-doer' ? waitingDoerWhy(ctx, rs)
            : rs.state === 'waiting-human' && rs.human?.to ? T('whyAsked', { who: rs.human.to.join(', ') }) : '';
          return {
            key: s.id, num: String(i + 1).padStart(2, '0'), title: stepTitle(s), sub: `${s.id} · ${who}${s.offer ? ` · ${s.offer}` : ''}`,
            lines: [why, rs.human?.answer ? c('answered', { pick: picked, other: rs.human.answer.other || '', by: String(rs.human.answer.by || '').split('@')[0] }) : null, ...pipes.lines],
            extra: imgs.length || pipes.extra ? html`${imgs.length ? html`<${ImageStrip} images=${imgs} />` : null}${pipes.extra}` : null,
            state: { word: rs.state === 'waiting-human' ? waitingHumanWord(ctx, rs) : stepWord(shown), tone: toneStatus(tone) },
            notes: [obs, rs.attempt ? c('attemptsN', { n: rs.attempt + 1 }) : null, rs.endedAt ? html`<${Mark} kind="time">${rel(rs.endedAt)}<//>` : null],
          };
        })} />
        <${Split}>
          <${Stack}>
            <${Label} block>${c('statesTitle')}<//>
            <${Marks}>${stateWords.map(s => html`<${Mark} key=${s} kind="status" tone=${toneStatus(stepTone(s))}>${stepWord(s)}<//>`)}<//>
          <//>
        <//>
      <//>
      ${def.loops?.length ? secLoops(ctx, run, def, n()) : null}
      ${team ? secEvents(ctx, run, n()) : null}
      ${team && !isCheck ? secCosts(ctx, run, n()) : null}
      ${!isCheck && spends ? secSpending(ctx, run, n()) : null}
      ${!isCheck ? secRunLog(ctx, item, run, n()) : null}
      ${team ? html`<${Note}>${T('whoSees', { ws: ctx.scope?.ws_name || team.ws })}<//>` : null}
      <${FoldSection} clip id="wp-raw" num=${n()} title=${c('rawTitle')} sub=${c('rawSub')} open=${ctx.folds.raw} onToggle=${() => ctx.setFold('raw', !ctx.folds.raw)}>
        <${Code} block scroll="page">${JSON.stringify({ runId: run.runId, mode: run.mode, status: run.status, vars: run.vars, steps: run.steps, resolved: run.resolved }, null, 2)}<//>
      <//>
      <${ctx.ConfirmUI} />`,
  });
}
