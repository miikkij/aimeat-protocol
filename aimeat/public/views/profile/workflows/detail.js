/**
 * @file public/views/profile/workflows/detail.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One workflow as its own page under the Workflows crumb: when it runs, how many
 *   steps and agents, what the last run did as chips; Run, Check now, Edit and the prompt as
 *   doors; the verdict of the last run as one sentence; the steps with their checks in words and
 *   the last run's state on each; the runs (the checks apart, on their own door); the settings as
 *   a fold in words; the prompt as a fold. Run opens the confirmation (what will happen, how long,
 *   what it spends, where it starts) before anything starts; Check now answers on the page and
 *   starts nothing.
 * @structure renderDetail · confirmPanel · checkPanel · stepItem · runsTable · settingsFold
 * @usage import { renderDetail } from './detail.js';
 * @version-history
 *   2026-12-29 -- A step whose agent's computer is away reads "Waiting for your computer"; the head's mark of a run that goes on says when it started.
 *   v1.24.0 -- 2026-12-09 -- Sections "Structure" (the integrity check's graph, findings and sub-workflows), "Health" (per step and doer) and "Cost" (the price of a paid loop or fan-out and what a run does at its limit) show when their reads answered (structure.js); each step lists what the check found about it; the title's question mark explains a workflow.
 *   v1.23.0 -- 2026-12-05 -- A workspace workflow's page shows its flow as a lane diagram (who does what, in which order), its rail leads to the workspace and to the rows of its runs in place of a list of keys, and the doers section has "Change the doers".
 *   v1.22.0 -- 2026-12-05 -- The run confirmation has a field for each of the workflow's own variables, filled with its default, and the run starts with what the person wrote. A workspace workflow's confirmation offers no test run and says who pays.
 *   v1.21.0 -- 2026-12-05 -- A workspace workflow's page: its head says it belongs to a workspace, how many doers it has and its published version; a draft that waits for a publish stands first, with Publish for a manager; each step says who does it; section "Doers and consents" follows the steps; a workflow that is only a draft offers no run. The sections are numbered as they show.
 *   v1.20.1 -- 2026-12-05 -- The versions and the folded runs take cuts that stack on a phone (kind-name-who-doors, kind-name-desc): the runs table's cut hides there what these two need, the version number, the restore action and a folded run's result.
 *   v1.20.0 -- 2026-12-05 -- Section 03 Versions: the definition's kept versions with what each changed in words and who saved it, and "Restore this version" on an earlier one; the head says the current version. Settings and the prompt move to 04 and 05 when the section shows.
 *   v1.19.0 -- 2026-12-05 -- The runs section says what the workflow keeps, lists the folded runs as summary lines under "Earlier", and offers the fold when older runs are still stored whole.
 *   v1.18.2 -- 2026-10-20 -- The last-run chip and the run list pass the run to runWord, so a run
 *     refused in flight reads "Stopped" (secaudit 2026-10, v64).
 *   v1.18.1 -- 2026-09-26 -- The verdict's "open the run" stands at the right of its words again, as
 *     main's .wp-verdict drew it (Box beside; fix pass).
 *   v1.18.0 -- 2026-09-26 -- Every part is a component that takes data (page group G5): the head's tags are Marks as data (main's grey notify, skip-done and parallel tags come back as the dim Mark, main's og-chip--dim), the verdict, the confirmation and the check note the Box (the verdict's frame in its tone), the steps the WorkflowSteps, the runs the List (the run's word a Tinted word in its tone), the settings the Facts with their doors under the Split, the rail's agents and keys plain lines. stepBlock becomes stepItem (a step as the component's data).
 *   v1.17.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.16.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.15.0 -- 2026-09-26 -- The hairline over a part of the panel is the split (.og-split), a unification: the line Workflows and Boards drew alike.
 *   v1.14.0 -- 2026-09-26 -- How to read this page is the Facts; a fold's paragraph is the lead and a read-only value under its label the Facts' value (a unification: the look most tabs use); the rail's dead base look goes.
 *   v1.13.0 -- 2026-09-25 -- "Show keys", which shows the keys and stays pressed while they are shown, is the Tab's fold tone (.poster-tab--fold, is-on and aria-pressed while shown), a unification: Jouni's decision "Tabs and filters".
 *   v1.12.0 — 2026-09-25 — The loading line's blinking mark is the library's Loading mark (css/components/loading-mark.css), moved unchanged out of five sheets (UI consolidation phase 5, a move).
 *   v1.11.0 — 2026-09-25 — The confirmation's and the settings fold's named values are the Facts (facts, facts-k, facts-v), a unification: the look most tabs use.
 *   v1.10.0 — 2026-09-25 — The runs table is the Listing (listing, listing-row, its doors cell; listing--cols keeps its narrow-screen columns), a unification: the look most tabs use.
 *   v1.9.0 — 2026-09-25 — Every word that says a state is the Status (.poster-status fine, attention, danger, off), a unification: Jouni's decision Status.
 *   v1.8.0 — 2026-09-25 — Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.7.0 — 2026-09-25 — Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.6.0 — 2026-09-25 — Every time a thing happened wears .poster-time (Jouni's decision "Timestamp", a unification).
 *   v1.5.0 — 2026-09-25 — The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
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
 *   2026-09-25 -- What chooses what a list or a panel shows is the tab (.poster-tab, with its fold and filter tones), a unification: Jouni's decision "Tabs and filters".
 *   v1.1.0 — 2026-09-25 — The og- page kit is library components: PageSection and FoldSection in /components, the kit's rules in css/components (tab-page, crumb-trail, page-head, figure-strip, page-section, fold-row, setting-box, form-fields, space-table) and css/views/organism-controls.css (UI consolidation phase 5, a move).
 *   v1.0.0 — 2026-08-30 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { PageSection } from '/components/PageSection.js';
import { FoldSection } from '/components/FoldSection.js';
import { scrollToSection } from '/components/Rail.js';
import { Facts } from '/components/Facts.js';
import { Box } from '/components/Box.js';
import { List, Row, When, Cell, Desc, Doors } from '/components/List.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Tab } from '/components/Tabs.js';
import { Note } from '/components/Note.js';
import { Split } from '/components/Layout.js';
import { WorkflowSteps } from '/components/WorkflowSteps.js';
import { c, loc, rel, day, durationWords, minutesWords, triggerWords, kindWords, signalWords, stepWord, stepTone, shownState, runWord, runTone, inFlight, toneStatus, runTint, verdictOf, stepTitle, stepAgents, renderPage } from './frame.js';
import { Hint } from '/components/Hint.js';
import { TextField } from '/components/TextField.js';
import { money } from '/js/format.js';
import { gotoWorkspace, gotoWorkspaceSpace } from '/views/profile/landing-page.helpers.js';
import { secFlow } from './flow.js';
import { T, teamMarks, draftBox, secDoers, doerWords, waitingDoerWhy, teamKindWords, waitingHumanWord } from './team.js';
import { secStructure, secHealth, secCost, stepFindingNotes } from './structure.js';

/** The verdict's frame: a run that went wrong needs a look, one that waits waits. */
export const verdictTone = (tone) => (tone === 'bad' ? 'attention' : tone === 'wait' ? 'waiting' : undefined);

export function renderDetail(ctx, item) {
  const def = item.def;
  const id = def.id;
  const d = ctx.detail?.id === id ? ctx.detail : null;
  const runs = d?.runs || [];
  const checks = d?.checks || [];
  // The runs that were folded: one summary line each (the day, the result, the duration, the cost).
  const older = d?.history?.runs || [];
  // The definition's kept versions, newest first; the current one is the first.
  const versions = d?.versions?.versions || [];
  const last = runs[0] || item.lastRun || null;
  const v = verdictOf(last);
  const agents = new Set(def.steps.flatMap(s => Array.isArray(s.agent) ? s.agent : s.agent ? [s.agent] : []));
  const gates = def.steps.filter(s => s.action?.kind === 'human-input');
  const resolvedOf = (stepId) => (last?.resolved || d?.blueprintResolved || []).find(r => r.stepId === stepId);
  const title = loc(def.title) || id;

  const marks = [
    // A workspace workflow says its published version (teamMarks), which is the one its members know it by.
    d?.versions && !item.team ? { label: c('versionChip', { n: d.versions.current }) } : null,
    { label: triggerWords(def.trigger) },
    { label: c('stepsN', { n: def.steps.length }) },
    agents.size ? { label: c('agentsN', { n: agents.size }) } : null,
    gates.length ? { label: item.team ? T('gatesN', { n: gates.length }) : c('gatesN', { n: gates.length }) } : null,
    last ? { kind: 'status', tone: toneStatus(runTone(last.status)), label: c(inFlight(last) ? 'liveRunChip' : 'lastRunChip', { word: runWord(last.status, last).toLowerCase(), when: rel(last.startedAt) }) } : null,
    def.notify_on_finish ? { label: c('chipNotify'), tone: 'dim' } : null,
    def.skip_done ? { label: c('chipSkipDone'), tone: 'dim' } : null,
    def.parallel ? { label: c('chipParallel'), tone: 'dim' } : null,
    ...teamMarks(ctx, item),
  ];
  // A workspace workflow that is only a draft runs nothing: its page offers the draft and no run.
  const draftOnly = !!item.team?.draftOnly;
  const mayEdit = !item.team || !!ctx.team?.mayWrite;
  const doors = html`
    ${draftOnly ? null : html`<${Loud} onClick=${() => ctx.openConfirm(id)}>${c('run')}<//>
    <${Action} small disabled=${ctx.checking === id} onClick=${() => ctx.handleCheck(id)}>${c('checkNow')}<//>`}
    ${mayEdit ? html`<${Action} small onClick=${() => ctx.pickView({ kind: 'edit', id })}>${t('profile.workflows.edit')}<//>` : null}
    <${Action} small soft onClick=${() => { ctx.setFold('prompt', true); scrollToSection('wp-prompt'); }}>${c('promptToChat')}<//>`;
  const railGroups = [
    // A workflow whose steps are all questions or AI steps names no agent, and then the group has nothing to list.
    // In a workspace the flow and the doers section name the agents; the rail holds only places to go.
    [...agents].length && !item.team ? { label: c('railAgents'), items: [...agents].map(a => {
      const red = last && def.steps.some(s => (Array.isArray(s.agent) ? s.agent.includes(a) : s.agent === a) && ['output-red', 'timed-out', 'agent-offline'].includes(last.steps?.[s.id]?.state));
      return { key: a, plain: true, mark: '→', label: a, count: red ? '!' : undefined };
    }) } : null,
    // A workspace workflow's rail leads to its workspace and to the rows of its runs: the keys it
    // writes are no place a person can go, and they stand on each step under "Show keys".
    item.team && ctx.scope ? { label: T('railWorkspace', { ws: ctx.scope.ws_name || ctx.scope.ws }), items: [
      { key: 'ws', mark: '→', label: T('railOpenWorkspace'), onClick: () => gotoWorkspace(ctx.scope.organism, ctx.scope.ws) },
      { key: 'rows', mark: '→', label: T('railRunRows'), onClick: () => gotoWorkspaceSpace(ctx.scope.organism, ctx.scope.ws, 'workflow-run') },
    ] } : null,
    !item.team && d?.blueprint?.nodes?.length ? { label: c('railWrites'), items: [...new Set(d.blueprint.nodes.flatMap(n => n.writes))].slice(0, 6).map(k => ({ key: k, plain: true, code: true, mark: '→', label: k })) } : null,
  ].filter(Boolean);

  // The sections are numbered as they show: a workspace workflow adds its doers after the steps.
  const hasDoers = !!(ctx.scope && d?.team?.doers?.length);
  // The check's graph and findings, the health metrics and the price, each when its read answered.
  const showCost = !!(d?.preflight?.cost || typeof def.maxCostUsd === 'number');
  const order = [item.team && 'flow', 'steps', d?.check && 'structure', hasDoers && 'doers', 'runs', d?.health?.metrics && 'health', versions.length && 'versions', showCost && 'cost', 'settings', 'prompt'].filter(Boolean);
  const num = Object.fromEntries(order.map((k, i) => [k, String(i + 1).padStart(2, '0')]));

  return renderPage(ctx, {
    crumbs: [title], title, marks, doors, railGroups, desc: loc(def.description) || null, help: 'concept.workflow',
    children: html`
      ${draftBox(ctx, item)}
      ${ctx.confirm?.id === id ? confirmPanel(ctx, item) : null}
      ${ctx.checks[id] ? checkPanel(ctx, item) : null}
      ${last ? html`<${Box} tone=${verdictTone(v.tone)} name=${v.head} beside
        doors=${html`<${Action} small onClick=${() => ctx.pickView({ kind: 'run', id, runId: last.runId })}>${c('openRun')}<//>`}><${Note}>${v.sub}<//><//>` : null}
      ${item.team ? secFlow(ctx, def, last, num.flow, true) : null}
      <${PageSection} id="wp-steps" num=${num.steps} title=${c('secSteps')} count=${`${def.steps.length} · ${c('secStepsSub')}`} doors=${html`<${Tab} tone="fold" on=${ctx.showKeys} pressed=${ctx.showKeys} onClick=${() => ctx.setShowKeys(!ctx.showKeys)}>${c('showKeys')}<//>`} first=${!item.team}>
        <${WorkflowSteps} steps=${def.steps.map((s, i) => withFindings(stepItem(ctx, s, i, resolvedOf(s.id), last?.steps?.[s.id]), d?.check, s.id))} />
        <${Hint}>${item.team ? T('stepsHint') : c('stepsHint')}<//>
      <//>
      ${d?.check ? secStructure(ctx, item, num.structure) : null}
      ${hasDoers ? secDoers(ctx, item, num.doers) : null}
      <${PageSection} id="wp-runs" num=${num.runs} title=${c('secRuns')} count=${ctx.runsTab === 'checks' ? c('checksN', { n: d?.checkCount ?? checks.length }) : c('runsN', { n: d?.runCount ?? runs.length })} doors=${html`<${Tab} tone="fold" on=${ctx.runsTab === 'runs'} onClick=${() => ctx.setRunsTab('runs')}>${c('runsWord')}<//><${Tab} tone="fold" on=${ctx.runsTab === 'checks'} onClick=${() => ctx.setRunsTab('checks')}>${c('checksWord', { n: d?.checkCount ?? checks.length })}<//>${older.length ? html`<${Tab} tone="fold" on=${ctx.runsTab === 'older'} onClick=${() => ctx.setRunsTab('older')}>${c('olderWord', { n: older.length })}<//>` : null}`}>
        ${ctx.runsTab === 'older' ? olderTable(older) : runsTable(ctx, item, ctx.runsTab === 'checks' ? checks : runs)}
        ${d?.history ? html`<${Hint}>${c('keepsHint', { runs: d.history.keeps.runs, days: d.history.keeps.failed_days })}<//>` : null}
        ${d?.history?.foldable ? html`<${Note}>${c('foldWaiting', { n: d.history.foldable })} <${Action} small tone="danger" disabled=${ctx.cancelling} onClick=${() => ctx.handleFold(id, d.history.foldable)}>${c('foldAction', { n: d.history.foldable })}<//><//>` : null}
      <//>
      ${num.health ? secHealth(ctx, item, num.health) : null}
      ${versions.length ? html`<${PageSection} id="wp-versions" num=${num.versions} title=${c('secVersions')} count=${c('versionsSub')}>
        ${versionsTable(ctx, id, versions, def)}
        <${Hint}>${c('versionsHint', { n: d.versions.keeps })}<//>
      <//>` : null}
      ${num.cost ? secCost(ctx, item, num.cost) : null}
      <${FoldSection} clip id="wp-settings" num=${num.settings} title=${c('secSettings')} sub=${c('settingsSub')} open=${ctx.folds.settings} onToggle=${() => ctx.setFold('settings', !ctx.folds.settings)}>${settingsFold(ctx, item)}<//>
      <${FoldSection} clip id="wp-prompt" num=${num.prompt} title=${c('promptToChat')} sub=${c('promptSub')} open=${ctx.folds.prompt} onToggle=${() => ctx.setFold('prompt', !ctx.folds.prompt)}>
        <${Note} kind="lead">${c('promptImproveBody')}<//>
        <${Actions}><${Action} small onClick=${() => ctx.copyPrompt('improve-mcp', id)}>${c('copyImprove')}<//><${Action} small soft onClick=${() => ctx.copyPrompt('create-chat')}>${c('copyChatVersion')}<//><//>
      <//>
      <${ctx.ConfirmUI} />`,
  });
}

/** The confirmation: what will happen, how long, what it spends, where it starts. */
function confirmPanel(ctx, item) {
  const def = item.def;
  const p = ctx.confirm.preflight;
  const title = loc(def.title) || def.id;
  // The workflow's own variables are fields the person can change for this run; the ones the node
  // sets (the date) stay a line. A workspace workflow has no test run: its results are the
  // workspace's records, which have no test prefix.
  const own = (def.vars || []).filter(v => v?.name);
  const given = ctx.confirm.vars || {};
  const fixed = p ? Object.entries(p.vars).filter(([k]) => k !== 'run' && !own.some(v => v.name === k)) : [];
  return html`
    <${Box} tone="raised" name=${c('confirmTitle', { name: title })}
      doors=${p ? html`
        <${Loud} control disabled=${ctx.running} onClick=${() => ctx.handleRun(def.id, false)}>${c('runNow')}<//>
        ${item.team ? null : html`<${Action} small disabled=${ctx.running} onClick=${() => ctx.handleRun(def.id, true)}>${c('runSandbox')}<//>`}
        <${Action} small soft onClick=${() => ctx.closeConfirm()}>${t('profile.cancel')}<//>` : null}>
      ${!p ? html`<${Note} kind="loading">${t('common.loading')}<//>` : html`
        <${Facts} rows=${[
          { k: c('confirmWhat'), v: p.agents.length ? c('confirmWhatAgents', { n: p.willRun.length, agents: p.agents.join(', ') }) : c('confirmWhatNoAgents', { n: p.willRun.length }) },
          { k: c('confirmHowLong'), v: p.lastRun?.durationMs ? c('confirmHowLongBoth', { last: durationWords(p.lastRun.durationMs), max: minutesWords(p.maxMinutes) }) : c('confirmHowLongMax', { max: minutesWords(p.maxMinutes) }) },
          { k: c('confirmSpends'), v: item.team ? T('confirmSpendsBody') : c('confirmSpendsBody') },
          p.skipDone && p.steps.some(s => s.willSkip) && { k: c('confirmSkips'), v: c('confirmSkipsBody', { steps: p.steps.filter(s => s.willSkip).map(s => stepTitle(def.steps.find(x => x.id === s.id)) || s.id).join(', ') }) },
          (fixed.length || !own.length) && { k: c('confirmVars'), v: fixed.map(([k, val]) => `${k} = ${val}`).join(' · ') || c('confirmVarsNone') },
        ]} />
        ${own.map(v => html`<${TextField} key=${v.name} id=${'wp-run-var-' + v.name} label=${loc(v.description) || v.name} hint=${loc(v.description) ? v.name : undefined}
          value=${given[v.name] ?? p.vars[v.name] ?? ''} onInput=${val => ctx.setConfirmVar(v.name, val)} />`)}`}
      ${p && !item.team ? html`<${Hint}>${c('confirmHint')}<//>` : null}
    <//>`;
}

/** What Check now found in memory, on the page, starting nothing. */
function checkPanel(ctx, item) {
  const def = item.def;
  const ch = ctx.checks[def.id];
  const words = def.steps.map(s => `${stepTitle(s)}: ${stepWord(ch.steps?.[s.id]?.state).toLowerCase()}`);
  return html`
    <${Box} tone="attention" name=${c('checkTitle', { when: rel(ch.at) })}
      end=${html`<${Action} small soft onClick=${() => ctx.dismissCheck(def.id)}>${c('close')}<//>`}>
      ${words.join(' · ')}
      <${Note}>${c('checkHint')}<//>
    <//>`;
}

/** A step's row with what the integrity check found about it, one note per finding, errors first. */
function withFindings(it, check, stepId) {
  const found = stepFindingNotes(check, stepId);
  return found.length ? { ...it, notes: [...(it.notes || []), ...found] } : it;
}

/** One step, as WorkflowSteps' data: what it does, who does it, what must be there and how the node sees it produced, and the last run's state. */
export function stepItem(ctx, step, i, resolved, runStep) {
  const agents = stepAgents(step, resolved);
  // A workspace workflow's step says who does it: a member's agent, a member's AI settings, a member or a role.
  const who = step.by ? `${teamKindWords(step)} · ${doerWords(ctx, step, runStep)}`
    : step.action?.kind === 'human-input' ? c('you') : agents.length ? `${agents.join(', ')}${step.offer ? ` · ${step.offer}` : ''}` : kindWords(step);
  const input = resolved?.required_to_function;
  const after = step.after?.length ? c('afterSteps', { steps: step.after.join(', ') }) : c('startsAtOnce');
  const inputWords = step.action?.kind === 'human-input' ? c(step.by ? 'team.gateWords' : 'gateWords', { q: step.action.question?.prompt || '' }) : input && input !== 'none' ? c('needs', { what: signalWords(input) }) : c('noInputNeeded');
  const outputWords = resolved?.success_signal ? c('producedWhen', { what: signalWords(resolved.success_signal) }) : '';
  // A step with a condition runs only when it holds; said first, because it decides whether the rest applies.
  const when = step.when || resolved?.when;
  const whenWords = when ? `${c('onlyWhen', { what: signalWords(when) })} ` : '';
  const state = shownState(runStep);
  const observed = runStep?.outputObserved || runStep?.inputObserved;
  const obs = observed ? ctx.observedWords(observed) : '';
  return {
    key: step.id, num: String(i + 1).padStart(2, '0'), title: stepTitle(step), sub: `${step.id} · ${who}`,
    lines: [`${after}. ${whenWords}${inputWords} ${outputWords}`, ctx.showKeys && resolved?.deliverableKey ? { text: c('writesKey', { key: resolved.deliverableKey }), code: true } : null],
    state: state ? { word: state === 'waiting-human' ? waitingHumanWord(ctx, runStep) : stepWord(state), tone: toneStatus(stepTone(state)) } : { word: c('notRunYet'), tone: 'off' },
    notes: state ? [state === 'waiting-doer' ? waitingDoerWhy(ctx, runStep) : obs, runStep?.attempt ? c('attemptsN', { n: runStep.attempt + 1 }) : null] : [],
  };
}

function runsTable(ctx, item, list) {
  return html`
    <${List} cols="when-state-desc-doors" keepCols loading=${ctx.detailLoading && !list.length ? t('common.loading') : false}
      empty=${ctx.runsTab === 'checks' ? c('noChecks') : t('profile.workflows.noRuns')}>
      ${list.slice(0, 20).map(r => { const v = verdictOf(r); return html`
        <${Row} key=${r.runId}>
          <${When}>${rel(r.startedAt)}<//>
          <${Cell} meta>${runTint(v.tone, runWord(r.status, r))}<//>
          <${Desc}>${v.head}${r.mode === 'full-sandbox' ? ` · ${c('sandboxRun')}` : ''}<//>
          <${Doors}><${Action} small row onClick=${() => ctx.pickView({ kind: 'run', id: item.def.id, runId: r.runId })}>${c('open')}<//><//>
        <//>`; })}
    <//>`;
}

/** What one version changed, in words: the steps by id and the settings by their names on this page. */
function changeWords(change, nameOf) {
  if (!change) return c('chOldest');
  const parts = [];
  const names = (ids) => ids.map(nameOf).join(', ');
  if (change.stepsAdded.length) parts.push(c('chAdded', { steps: names(change.stepsAdded) }));
  if (change.stepsRemoved.length) parts.push(c('chRemoved', { steps: names(change.stepsRemoved) }));
  if (change.stepsChanged.length) parts.push(c('chChanged', { steps: names(change.stepsChanged) }));
  if (change.trigger) parts.push(c('chTrigger'));
  if (change.settings.length) parts.push(c('chSettings', { names: change.settings.map(s => c(`set.${s}`)).join(', ') }));
  return parts.length ? parts.join(' · ') : c('chNone');
}

/** Who a version's save belongs to: the person, one of their agents by name, or an app. */
function saverWords(savedBy) {
  if (!savedBy) return '';
  if (savedBy.kind === 'owner') return c('you');
  if (savedBy.kind === 'agent') return String(savedBy.id || '').split('#')[0];
  return kindWordOf(savedBy.kind);
}
const kindWordOf = (kind) => (kind === 'app' || kind === 'ecosystem' ? c('kind.app') : String(kind || ''));

/** The kept versions of the definition, newest first; an earlier one can be saved again as the newest. */
function versionsTable(ctx, id, list, def) {
  // A step is named as the page names it; a step the current definition no longer has keeps its id.
  const nameOf = (stepId) => { const s = def.steps.find(x => x.id === stepId); return s ? stepTitle(s) : stepId; };
  // Not the runs table's cut: under 900px that cut hides its second and fourth cell, which here are the version number and the restore.
  return html`
    <${List} cols="kind-name-who-doors">
      ${list.map(v => { const who = saverWords(v.savedBy); return html`
        <${Row} key=${v.version}>
          <${Cell} meta>${v.current ? runTint('ok', `${c('versionChip', { n: v.version })} · ${c('versionCurrent')}`) : c('versionChip', { n: v.version })}<//>
          <${Desc}>${changeWords(v.change, nameOf)}<//>
          <${When}>${rel(v.savedAt)}${who ? ` · ${c('savedBy', { who })}` : ''}<//>
          <${Doors}>${v.current ? null : html`<${Action} small row disabled=${ctx.cancelling} onClick=${() => ctx.handleRestore(id, v.version)}>${c('restoreVersion')}<//>`}<//>
        <//>`; })}
    <//>`;
}

/** The folded runs: a line each, with no page to open, because the run record is gone. */
function olderTable(list) {
  return html`
    <${List} cols="kind-name-desc">
      ${list.slice(0, 100).map(r => html`
        <${Row} key=${r.runId}>
          <${When}>${day(r.startedAt)}<//>
          <${Cell} meta>${runTint(runTone(r.status), runWord(r.status))}<//>
          <${Desc}>${[c('producedChip', { n: r.green, total: r.steps }), r.ms ? c('tookChip', { took: durationWords(r.ms) }) : '', r.costUsd ? money(r.costUsd) : ''].filter(Boolean).join(' · ')}<//>
        <//>`)}
    <//>`;
}

function settingsFold(ctx, item) {
  const def = item.def;
  return html`
    <${Facts} rows=${[
      { k: c('setTrigger'), v: triggerWords(def.trigger) },
      { k: c('setVars'), v: (def.vars || []).length ? def.vars.map(v => `${v.name} = ${v.default ?? ''}${loc(v.description) ? ` (${loc(v.description)})` : ''}`).join(' · ') : c('confirmVarsNone') },
      { k: c('setNotify'), v: def.notify_on_finish ? c('yes') : c('no') },
      { k: c('setSkipDone'), v: def.skip_done ? c('yes') : c('no') },
      { k: c('setFresh'), v: def.fresh ? c('yes') : c('no') },
      { k: c('setParallel'), v: def.parallel ? c('yes') : c('no') },
      { k: c('setOnFail'), v: c('onFailInspect') },
      { k: c('setLlm'), v: def.llm?.approved ? c('yes') : c('no') },
      { k: c('setCreated'), v: `${day(def.createdAt)}${def.createdBy ? ` · ${String(def.createdBy).split('@')[0]}` : ''}` },
    ]} />
    <${Split} pad="medium">
      <${Actions}>
        <${Action} small onClick=${() => ctx.pickView({ kind: 'edit', id: def.id })}>${t('profile.workflows.edit')}<//>
        <${Action} small tone="danger" onClick=${() => ctx.handleDelete(def.id)}>${c('deleteWorkflow')}<//>
      <//>
    <//>`;
}
