/**
 * @file public/views/profile/workflows/run-parts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A run's page, the parts that show loops, branches, sub-workflows, the spending limit and
 *   the run log: under each step its failure reason (code and message as served), the round of its
 *   loop, its branches one item each, and the child run it started with a way to open it when the
 *   reader reads its workspace; section "Loops" (each loop's round, rounds in all and why it ended);
 *   section "Spending" (what the run, or its whole tree of sub-workflows, spent and holds, and the
 *   limit); section "Run log" (the events a page at a time, whether the log's hash chain is whole, and a
 *   download of the log as the route returns it); a line on the run that started this one; and the
 *   words of the questions the node itself asks (a loop's limit, a round with nothing new, the spending
 *   limit) in the reader's language.
 * @structure stepPipes · secLoops · secSpending · secRunLog · parentNote · guardWords
 * @usage import { stepPipes, secLoops, secSpending, secRunLog } from './run-parts.js';
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L8).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Desc, Who, When, Cell } from '/components/List.js';
import { Facts } from '/components/Facts.js';
import { Action, Actions } from '/components/Action.js';
import { Mark, Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { Box } from '/components/Box.js';
import { HelpLabel } from '/components/HelpTip.js';
import { money, dateTime } from '/js/format.js';
import { rel, stepTitle, runWord } from './frame.js';
import { P, doerName } from './structure.js';
import { loopBlocks, loopOfStep, treeCostOf, ownSpend, logPages } from './pipe-model.js';

const BRANCH_TONE = { green: 'fine', failed: 'danger', 'timed-out': 'danger', dispatched: 'attention' };

/** Whether the reader reads the workspace a child run is in: their own workflows, the listed workspace, or one of theirs. */
function mayOpen(ctx, child) {
  if (!child?.runId) return false;
  if (!child.ws) return !ctx.scope;
  return (ctx.spaces || []).some(s => s.organism === child.organism && s.ws === child.ws) || (ctx.scope?.organism === child.organism && ctx.scope?.ws === child.ws);
}

/** A child run in words: started or not, and how it stands. */
function childWords(child) {
  if (!child?.runId) return P('childNotStarted', { code: child?.failure?.code || '' });
  return child.status && child.status !== 'not-started' ? runWord(child.status) : runWord('running');
}

function openChild(ctx, child, row = false) {
  return html`<${Action} small row=${row} soft=${row} onClick=${() => ctx.openRunAt(child.ws ? { organism: child.organism, ws: child.ws } : null, child.workflow, child.runId)}>${P('openChild')}<//>`;
}

/**
 * What a step of a run adds for loops, branches and sub-workflows: lines (its failure, its round) and
 * an element under it (its branches, or its child run).
 */
export function stepPipes(ctx, run, def, step, rs) {
  const lines = [];
  if (rs?.failure) lines.push(P('failureLine', { code: rs.failure.code, message: rs.failure.message || '' }));
  const blocks = loopBlocks(def);
  const loop = loopOfStep(def, blocks, step.id);
  const st = loop ? run.loops?.[loop.id] : null;
  if (st && rs?.state && rs.state !== 'pending') lines.push(P('roundLine', { round: st.round, loop: loop.id }));
  let extra = null;
  if (rs?.branches?.length) {
    extra = html`
      <${Label} block><${HelpLabel} term="concept.workflow_branch">${P('branchesTitle', { n: rs.branches.length })}<//><//>
      <${List} cols="kind-name-desc" dense>
        ${rs.branches.map(b => html`
          <${Row} key=${b.index}>
            <${Cell}><${Mark} kind="status" tone=${BRANCH_TONE[b.state] || 'off'}>${P('branch.' + b.state)}<//><//>
            <${Name} meta=${b.child ? P('childRunWords', { words: childWords(b.child) }) : ''}>${P('branchItem', { n: b.index + 1, value: b.value })}<//>
            <${Desc}>${b.failure ? P('failureLine', { code: b.failure.code, message: b.failure.message || '' }) : b.skipReason ? P('skip.' + b.skipReason) : ''}
              ${b.child && mayOpen(ctx, b.child) ? openChild(ctx, b.child, true) : null}<//>
          <//>`)}
      <//>`;
  } else if (rs?.child) {
    const ch = rs.child;
    lines.push(P('childLine', { wf: ch.workflow, v: ch.version, words: childWords(ch) }));
    if (mayOpen(ctx, ch)) extra = html`<${Actions}>${openChild(ctx, ch)}<//>`;
    else if (ch.runId) lines.push(P('childId', { id: ch.runId }));
  }
  return { lines, extra };
}

/** Section "Loops": each loop's round, its rounds in all, and why it ended. */
export function secLoops(ctx, run, def, num) {
  const loops = def.loops || [];
  if (!loops.length) return null;
  const tone = { running: 'attention', asking: 'attention', ended: 'off' };
  return html`
    <${PageSection} id="wp-loops" num=${num} title=${html`<${HelpLabel} term="concept.workflow_loop">${P('secLoops')}<//>`} count=${String(loops.length)}>
      <${List} cols="kind-name-desc" dense>
        ${loops.map(l => {
          const st = run.loops?.[l.id];
          const of = st?.count ?? (typeof l.count === 'number' ? l.count : l.max);
          return html`
            <${Row} key=${l.id}>
              <${Cell}><${Mark} kind="status" tone=${st ? tone[st.status] || 'off' : 'off'}>${st ? P('loopState.' + st.status) : P('loopState.notYet')}<//><//>
              <${Name} meta=${P((l.kind === 'for' ? 'loopKindFor' : 'loopKindWhile') + (l.first === l.last ? 'One' : ''), { first: stepTitle(def.steps.find(s => s.id === l.first)) || l.first, last: stepTitle(def.steps.find(s => s.id === l.last)) || l.last })}>${P('loopName', { id: l.id })}<//>
              <${Desc}>${[st ? P('loopRound', { round: st.round, of: (of || 0) + (st.extra || 0) }) : '', st?.total && st.total !== st.round ? P('loopTotal', { n: st.total }) : '', st?.endReason ? P('end.' + st.endReason) : st?.status === 'asking' ? P('asking.' + (st.asking || 'limit')) : ''].filter(Boolean).join(' · ')}<//>
            <//>`;
        })}
      <//>
    <//>`;
}

/** Section "Spending": what the run, or its tree of sub-workflows, spent and holds, against the limit. */
export function secSpending(ctx, run, num) {
  const tc = treeCostOf(run);
  // A workspace workflow's run lists its costs per step in its own section; this one adds the tree.
  if (!tc || (run.defSnapshot?.scope && !tc.inTree)) return null;
  const raised = run.costGuard?.raisedUsd;
  return html`
    <${PageSection} id="wp-spending" num=${num} title=${html`<${HelpLabel} term="concept.workflow_cost_limit">${P('secSpending')}<//>`}
      count=${tc.cap !== null ? P('spentOfCap', { spent: money(tc.spent), cap: money(tc.cap) }) : money(tc.spent)}>
      <${Facts} rows=${[
        { k: P(tc.inTree ? 'sp.treeSpent' : 'sp.spent'), v: money(tc.spent) },
        tc.inTree && { k: P('sp.own'), v: money(ownSpend(run)) },
        { k: P('sp.held'), v: money(tc.held) },
        { k: P('sp.cap'), v: tc.cap !== null ? money(tc.cap) : P('cost.noCap') },
        raised && { k: P('sp.raised'), v: money(raised) },
        run.costGuard?.warnedAt && { k: P('sp.warned'), v: rel(run.costGuard.warnedAt) },
        run.reportedCostUsd && { k: P('sp.reported'), v: money(run.reportedCostUsd) },
      ].filter(Boolean)} />
      <${Hint}>${P(tc.inTree ? (tc.root ? 'sp.hintRoot' : 'sp.hintChild') : 'sp.hintRun')}<//>
    <//>`;
}

/** The step an event is about, with its round, in words. */
function eventSubject(def, e) {
  const name = e.step_id ? stepTitle(def.steps.find(s => s.id === e.step_id)) || e.step_id : '';
  const loop = e.detail?.loop;
  const branch = typeof e.detail?.branch === 'number' ? P('logBranch', { n: e.detail.branch + 1 }) : '';
  return [name, loop ? P('loopName', { id: loop }) : '', e.round ? P('logRound', { n: e.round }) : '', branch].filter(Boolean).join(' · ');
}

/** Who did what an event records: the node itself, the person, or an agent by name. */
const actorWords = (ctx, a) => doerName(ctx, a);

/** Section "Run log": a page of events, the chain's verdict, paging and the download. */
export function secRunLog(ctx, item, run, num) {
  const log = ctx.runLog?.runId === run.runId ? ctx.runLog : null;
  const data = log?.data;
  const pg = logPages(data?.page || null);
  const def = run.defSnapshot || item.def;
  const chain = data?.chain;
  return html`
    <${PageSection} id="wp-log" num=${num} title=${html`<${HelpLabel} term="concept.workflow_run_log">${P('secLog')}<//>`}
      count=${!data ? '' : pg.prev !== null || pg.next !== null ? P('logPage', { from: pg.from, to: pg.to, total: pg.total }) : P('logCount', { n: pg.total })}
      doors=${html`<${Action} small disabled=${!data || ctx.exporting} onClick=${() => ctx.exportLog(item.def.id, run.runId)}>${P('logExport')}<//>`}>
      ${chain ? html`<${Box} tone=${chain.ok ? undefined : 'attention'} name=${chain.ok ? P('chainOk') : P('chainBroken', { seq: chain.broken_at ?? '' })}><${Note}>${P(chain.ok ? 'chainOkSub' : 'chainBrokenSub')}<//><//>` : null}
      <${List} tone="log" dense cols="when-kind-name-who" loading=${!data && log?.loading ? t('common.loading') : false} empty=${P('logEmpty')}>
        ${(data?.events || []).map(e => html`
          <${Row} key=${e.seq}>
            <${When}>${dateTime(e.at)}<//>
            <${Cell}>${P('ev.' + e.kind)}<//>
            <${Name}>${eventSubject(def, e)}<//>
            <${Who}>${[actorWords(ctx, e.actor), e.model ? String(e.model) : ''].filter(Boolean).join(' · ')}<//>
          <//>`)}
      <//>
      ${pg.prev !== null || pg.next !== null ? html`
        <${Actions}>
          <${Action} small disabled=${pg.prev === null || log?.loading} onClick=${() => ctx.loadLog(item.def.id, run.runId, pg.prev)}>${P('logEarlier')}<//>
          <${Action} small disabled=${pg.next === null || log?.loading} onClick=${() => ctx.loadLog(item.def.id, run.runId, pg.next)}>${P('logLater')}<//>
        <//>` : null}
      <${Hint}>${P('logHint')}<//>
    <//>`;
}

/** A child run says which run started it; the reader opens it when they read that run's workflow here. */
export function parentNote(ctx, run) {
  const p = run.parent;
  if (!p) return null;
  const item = ctx.itemById(p.workflowId);
  return html`<${Note}>${P('parentLine', { step: p.stepId, depth: p.depth })}
    ${item ? html` <${Action} small onClick=${() => ctx.pickView({ kind: 'run', id: p.workflowId, runId: p.runId })}>${P('openParent')}<//>` : null}<//>`;
}

/**
 * A question the node itself asks, in the reader's words: { header, prompt, labels, placeholder }, or
 * null for a question the workflow asks in its own words. `kind` is guardQuestion's answer.
 */
export function guardWords(kind, p) {
  if (!kind) return null;
  if (kind === 'cost') {
    const k = p.cost || {};
    return { header: P('q.cost.header'), prompt: P('q.cost.prompt', { spent: money(k.spentUsd || 0), cap: money(k.capUsd || 0) }), labels: { raise: P('q.cost.raise'), stop: P('q.stop') }, placeholder: P('q.cost.other') };
  }
  if (kind === 'noProgress') return { header: P('q.noProgress.header'), prompt: P('q.noProgress.prompt', { loop: p.loop }), labels: { continue: P('q.noProgress.continue'), stop: P('q.stop') }, placeholder: '' };
  return { header: P('q.limit.header'), prompt: P('q.limit.prompt', { loop: p.loop }), labels: { accept: P('q.limit.accept'), more: P('q.limit.more'), stop: P('q.stop') }, placeholder: P('q.limit.other') };
}
