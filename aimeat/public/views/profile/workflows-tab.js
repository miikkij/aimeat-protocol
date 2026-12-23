/**
 * @file workflows-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile › Workflows: the chains of agent jobs with a check on every step. Loads the
 *   workflows with their health and each one's last run, and the questions waiting for the person;
 *   holds the handlers the cover, a workflow's page, a run's page and the form call (check now,
 *   the confirmation and the run, answer, cancel, save, delete, the prompts, a pasted definition);
 *   renders the poster face (workflows/cover.js).
 * @structure WorkflowsTab (default) — state, loads, handlers, the ctx bag, render
 * @usage Registered in profile.js TABS as { id:'workflows', component: WorkflowsTab }.
 * @version-history
 *   v2.10.0 -- 2026-12-23 -- handlePublish names the draft the page shows, and reads the page again when that draft changed (security review portion 40, F-7bcc39bd37).
 *   v2.9.0 -- 2026-12-09 -- A workflow's page also reads its integrity check, health metrics and preflight (the price); a run's page reads its log a page at a time (loadLog, again on a live update) and downloads it whole (exportLog); a sub-workflow or a child run opens in its own workspace (openAt).
 *   v2.8.0 -- 2026-12-05 -- The page loads the organism's groups with its members: a question's doer may be a group, and the form, the flow and the doers section name it.
 *   v2.7.1 -- 2026-12-05 -- A run starts with the values the person wrote for the workflow's own variables in the confirmation (setConfirmVar). The detail of a workspace workflow that is only a draft no longer asks for runs, versions, history or a blueprint, which answered 404.
 *   v2.7.0 -- 2026-12-05 -- Workspace workflows: the page lists the person's own workflows or one workspace's (pickScope; the service names that workspace to every route), opens a link that names a workspace, loads who does each step and the organism's members, publishes a draft after a confirmation (handlePublish), and takes a member's allow, decline or withdraw of a step (handleConsent). A waiting question is answered, opened and cancelled in its own workspace.
 *   v2.6.0 -- 2026-12-05 -- The detail loads the definition's kept versions; handleRestore saves an earlier version again as the newest after a confirmation.
 *   v2.5.0 -- 2026-12-05 -- The detail loads the workflow's run history (the summary lines of folded runs); handleFold folds the older runs after a confirmation that names the count.
 *   v2.4.0 -- 2026-12-05 -- handleRerun: a partial run continues from the step that failed, after a confirmation that says what runs again.
 *   v2.3.3 -- 2026-12-03 -- A refusal is read by refusalMessage (/js/refusal-words.js): the shared words for its code, else the server's sentence; the page read the envelope's English sentence for an AI first.
 *   v2.3.2 -- 2026-11-08 -- The folds no longer hold `how`: the cover's "How to read this" section went into the page's question mark, concept.workflow (.claude/rules/page-guidance.md).
 *   v2.3.1 -- 2026-10-19 -- The step pickers' agents come from listAgents as the array it returns, in alphabetical order.
 *   v2.3.0 -- 2026-10-16 -- The menu find opens one workflow here (useOpenItem, js/open-item.js).
 *   v2.2.0 -- 2026-10-16 -- A failed load is drawn as one (itemsFailed: the could-not-load note with
 *     Retry), never as "no workflows" (QA audit F6-05).
 *   v2.1.0 -- 2026-09-25 -- The Settings & Controls frame and its side menu are library components (SettingsFrame, SideMenu; settings-frame.css, side-menu.css); the old .pf-shell, .pf-side- and .pf-content names are gone (UI consolidation phase 5, a move).
 *   v2.0.0 -- 2026-08-30 -- The poster face (design canvas "AIMEAT Työnkulkujen sivu", direction A).
 *     Check now answers on the page and starts nothing; Run opens a confirmation that says what will
 *     happen, how long, what it spends and where it starts, with a sandbox door; a question a run
 *     puts to the person is answerable on the cover and on the run; every state is a word; the
 *     form speaks; three prompts hand the work to the person's own AI. Every service call is the
 *     same API as before, plus preflight, pending inputs, answer and the prompts.
 *   v1.4.0 -- 2026-07-06 -- statusClass maps the agent-offline step state to a distinct amber badge.
 *   v1.3.0 -- 2026-07-05 -- Run view shows per-step fill progress.
 *   v1.2.0 -- 2026-06-22 -- List uses listWorkflows({include:'health'}).
 *   v1.0.0 -- 2026-06-13 -- Phase 9: list + blueprint + runs + run-now + health.
 */
import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { onLiveUpdate } from '/lib/live-updates.js';
import { t } from '/js/i18n.js';
import { copyToClipboard, downloadBlob } from '/js/utils.js';
import { useConfirm } from '/components/Modal.js';
import { listAgents } from '/js/services/agents.js';
import * as wf from '/js/services/workflows.js';
import { listMembers, listGroups } from '/js/services/organisms.js';
import { getSession } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { useOpenItem } from '/js/open-item.js';
import { useLoadState } from '/js/load-state.js';
import { c, loc, observedWords, setMe } from './workflows/frame.js';
import { renderWorkflowsView } from './workflows/cover.js';
import { formOf, defOf, blankStep } from './workflows/form.js';
import { refusalCode, refusalMessage } from '/js/refusal-words.js';
import { exportName } from './workflows/pipe-model.js';

/** Events per page of a run's log on the run's page, and per request of its download (the route's most). */
const LOG_PAGE = 25;
const LOG_EXPORT_PAGE = 1000;

/** Two choices of list are the same: both the person's own, or the same workspace. */
const sameScope = (a, b) => (!a && !b) || (!!a && !!b && a.organism === b.organism && a.ws === b.ws);

export default function WorkflowsTab({ showToast }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [items, setItems] = useState([]);          // [{ def, health, lastRun, waiting }]
  // A failed first load is drawn as one, never as "no workflows" (items stays [] until a load works).
  const itemsLoad = useLoadState();
  const { ok: itemsLoadOk, fail: itemsLoadFail } = itemsLoad;
  const [pending, setPending] = useState([]);      // questions waiting for the person
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState({ kind: 'cover' });
  const [detail, setDetail] = useState(null);      // { id, runs, checks, runCount, checkCount, blueprint, blueprintResolved }
  const [detailLoading, setDetailLoading] = useState(false);
  const [run, setRun] = useState(null);
  const [runLog, setRunLog] = useState(null);      // { runId, offset, data, loading }: the page of the run log shown
  const [exporting, setExporting] = useState(false);
  const [folds, setFolds] = useState({ settings: false, prompt: false, raw: false, end: false, llm: false });
  const [checks, setChecks] = useState({});        // id → { at, status, steps }
  const [checking, setChecking] = useState(null);
  const [checkNote, setCheckNote] = useState(null);
  const [confirmState, setConfirmState] = useState(null);   // { id, preflight }
  const [running, setRunning] = useState(false);
  const [answers, setAnswers] = useState({});
  const [answering, setAnswering] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [runsTab, setRunsTab] = useState('runs');
  const [showKeys, setShowKeys] = useState(false);
  const [road, setRoad] = useState('mcp');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteError, setPasteError] = useState('');
  const [form, setForm] = useState(formOf(null));
  const [openStep, setOpenStep] = useState(-1);
  const [agents, setAgents] = useState([]);
  const [offersByAgent, setOffersByAgent] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveErrors, setSaveErrors] = useState([]);
  // What the page lists: the person's own workflows (null), or one workspace's. The service holds
  // the same choice, so every per-workflow call names that workspace to the route.
  const [scope, setScopeState] = useState(null);
  const [spaces, setSpaces] = useState([]);        // the person's workspaces that hold a workflow or a draft
  const [consents, setConsents] = useState([]);    // steps of workspace workflows given to this person
  const [team, setTeam] = useState(null);          // in a workspace: { manager, mayWrite, members }
  const me = getSession()?.owner || '';

  const itemById = useCallback((id) => items.find(i => i.def.id === id), [items]);
  const fail = (e, fallback) => showToast?.(refusalMessage(e, fallback || t('profile.error')), true);

  const loadAll = useCallback(async ({ showSpinner = true } = {}) => {
    if (showSpinner) setLoading(true);
    try {
      const where = wf.scopeOf();
      const [res, pend, sp, cons] = await Promise.all([
        wf.listWorkflows(where ? {} : { include: 'health' }),
        wf.pendingInputs().catch(err => { swallowed('workflows-tab: pending', err); return null; }),
        wf.listWorkspaces().catch(err => { swallowed('workflows-tab: workspaces', err); return null; }),
        wf.listConsents().catch(err => { swallowed('workflows-tab: consents', err); return null; }),
      ]);
      // The person chose another list while this one loaded: its answer belongs to no list now. A
      // workspace's workflow and a personal one may share an id, so a late answer must not land.
      if (!sameScope(where, wf.scopeOf())) return;
      const defs = res?.data?.workflows || [];
      const inputs = pend?.data?.inputs || [];
      setPending(inputs);
      setSpaces(sp?.data?.workspaces || []);
      setConsents(cons?.data?.consents || []);
      // A workspace's list comes with each workflow's last run, and with what is installed and what
      // is a draft; a workflow that is only a draft shows the draft's definition.
      if (where) {
        setTeam(prev => ({ members: prev?.members || [], groups: prev?.groups || [], manager: !!res?.data?.manager, mayWrite: !!res?.data?.may_write }));
        setItems(defs.map((v) => ({
          def: v.def || { title: v.id, description: '', trigger: { kind: 'manual' }, vars: [], steps: [], ...(v.draft?.def || {}), id: v.id },
          health: null, lastRun: v.lastRun || null,
          waiting: inputs.some(p => p.workflowId === v.id && p.organism === where.organism && p.ws === where.ws),
          team: { installed: v.installed || null, draft: v.draft || null, publishedVersion: v.published_version ?? null, draftOnly: !v.def },
        })));
        itemsLoadOk();
        return;
      }
      setTeam(null);
      const withLast = await Promise.all(defs.map(async (w) => {
        const { health = null, ...def } = w;
        const last = await wf.listRuns(def.id, { limit: 1 }).catch(err => { swallowed('workflows-tab: last run', err); return null; });
        return { def, health, lastRun: last?.data?.runs?.[0] || null, waiting: inputs.some(p => p.workflowId === def.id && !p.organism) };
      }));
      setItems(withLast);
      itemsLoadOk();
    } catch (err) { swallowed('workflows-tab', err); itemsLoadFail(err); }
    finally { setLoading(false); }
  }, [itemsLoadOk, itemsLoadFail]);

  const loadDetail = useCallback(async (id) => {
    setDetailLoading(true);
    try {
      // A workspace workflow's own read says who does each step and where each consent stands, and
      // the members of the organism are who a step can be given to. One that is only a draft has
      // no runs, versions or blueprint yet, and those routes answer 404 for it, so they are not
      // asked: the read comes first and says whether a published version exists.
      const where = wf.scopeOf();
      const quiet = (what) => (err) => { swallowed('workflows-tab: ' + what, err); return null; };
      const own = where ? await wf.getWorkflow(id).catch(quiet('workspace workflow')) : null;
      const runs = !where || !!own?.data?.installed;
      const [runsRes, checksRes, bp, hist, vers, members, chk, hl, pf] = await Promise.all([
        runs ? wf.listRuns(id, { limit: 20 }).catch(where ? quiet('runs') : (err) => { throw err; }) : null,
        runs ? wf.listRuns(id, { checks: 'only', limit: 20 }).catch(quiet('checks')) : null,
        runs ? wf.getBlueprint(id).catch(quiet('blueprint')) : null,
        runs ? wf.runHistory(id).catch(quiet('history')) : null,
        runs ? wf.listVersions(id).catch(quiet('versions')) : null,
        where ? listMembers(where.organism, 'active').catch(quiet('members')) : null,
        // The integrity check with its graph, the health metrics, and the price a run may cost: read only.
        runs ? wf.checkWorkflow(id).catch(quiet('check')) : null,
        runs ? wf.getHealth(id).catch(quiet('health')) : null,
        runs ? wf.preflight(id).catch(quiet('preflight')) : null,
      ]);
      if (where && members?.data) setTeam(prev => ({ ...(prev || {}), members: (members.data.members || []).map(m => String(m.ghii || m.name || '').split('@')[0]).filter(Boolean) }));
      // The organism's groups name a step's doer in words; they change seldom, so they follow the detail's own load.
      if (where) listGroups(where.organism).then(r => setTeam(prev => ({ ...(prev || {}), groups: r?.data?.groups || [] }))).catch(quiet('groups'));
      setDetail({ id, runs: runsRes?.data?.runs || [], runCount: runsRes?.data?.count ?? 0, checks: checksRes?.data?.runs || [], checkCount: checksRes?.data?.count ?? 0, blueprint: bp?.data || null, history: hist?.data || null, versions: vers?.data || null,
        check: chk?.data || null, health: hl?.data || null, preflight: pf?.data || null,
        team: own?.data ? { doers: own.data.doers || [], owner: own.data.owner || '', installed: own.data.installed || null, draft: own.data.draft || null, publishedVersion: own.data.published_version ?? null } : null });
    } catch (err) { swallowed('workflows-tab: detail', err); }
    finally { setDetailLoading(false); }
  }, []);

  const loadRun = useCallback(async (id, runId) => {
    try { const r = await wf.getRun(id, runId); setRun(r?.data || null); }
    catch (err) { swallowed('workflows-tab: run', err); fail(err); }
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps -- fail reads showToast, a stable prop

  /* ── a run's log: a page of events at a time, and its download ── */
  const loadLog = useCallback(async (id, runId, offset = 0) => {
    setRunLog(prev => ({ runId, offset, data: prev?.runId === runId ? prev.data : null, loading: true }));
    try {
      const r = await wf.getRunLog(id, runId, { offset, limit: LOG_PAGE });
      setRunLog(prev => (prev?.runId === runId ? { runId, offset, data: r?.data || null, loading: false } : prev));
    } catch (err) {
      swallowed('workflows-tab: run log', err);
      setRunLog(prev => (prev?.runId === runId ? { ...prev, loading: false } : prev));
    }
  }, []);
  /** The log as the route returns it, every event in one answer, saved as a JSON file. */
  async function exportLog(id, runId) {
    setExporting(true);
    try {
      const first = await wf.getRunLog(id, runId, { limit: LOG_EXPORT_PAGE });
      if (first.ok === false) throw first;
      const out = { ...first.data, events: [...(first.data?.events || [])] };
      for (let next = first.data?.page?.next_offset; next !== null && next !== undefined;) {
        const r = await wf.getRunLog(id, runId, { offset: next, limit: LOG_EXPORT_PAGE });
        if (r.ok === false) throw r;
        out.events.push(...(r.data?.events || []));
        next = r.data?.page?.next_offset;
      }
      out.page = { offset: 0, limit: out.events.length, total: out.events.length, next_offset: null };
      downloadBlob(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }), exportName(id, runId));
    } catch (e) { fail(e); }
    finally { setExporting(false); }
  }

  useEffect(() => { loadAll(); }, [loadAll]);
  const liveRef = useRef(null);
  liveRef.current = () => {
    loadAll({ showSpinner: false });
    if (view.kind === 'detail') loadDetail(view.id);
    if (view.kind === 'run') { loadRun(view.id, view.runId); loadLog(view.id, view.runId, runLog?.runId === view.runId ? runLog.offset : 0); }
  };
  useEffect(() => onLiveUpdate(['workflows'], () => liveRef.current()), []);

  const pickView = useCallback((v) => {
    setView(v);
    setFolds(f => ({ ...f, settings: false, prompt: false, raw: false }));
    setConfirmState(null);
    const box = document.querySelector('.page-content') || document.querySelector('.settings-frame-content');
    if (box) box.scrollTo({ top: 0 });
    if (v.kind === 'detail') { setRunsTab('runs'); loadDetail(v.id); }
    if (v.kind === 'run') { setRun(null); setRunLog(null); loadRun(v.id, v.runId); loadLog(v.id, v.runId, 0); }
    if (v.kind === 'edit' || v.kind === 'create') {
      // In a workspace, editing opens the draft when there is one: it is what the next publish takes.
      const it = v.kind === 'edit' ? itemById(v.id) : null;
      const def = it ? (it.team?.draft?.def ? { ...it.team.draft.def, id: it.def.id } : it.def) : null;
      const f = v.prefill || formOf(def);
      // In a workspace the form saves a draft there, and a step's doer is chosen among its members.
      f.where = wf.scopeOf();
      if (f.where && !team?.members?.length) {
        listMembers(f.where.organism, 'active')
          .then(r => setTeam(prev => ({ ...(prev || {}), members: (r?.data?.members || []).map(m => String(m.ghii || m.name || '').split('@')[0]).filter(Boolean) })))
          .catch(err => swallowed('workflows-tab: members', err));
      }
      // A question may also go to a group of the organism: the form offers the groups beside the members.
      if (f.where) {
        listGroups(f.where.organism)
          .then(r => setTeam(prev => ({ ...(prev || {}), groups: r?.data?.groups || [] })))
          .catch(err => swallowed('workflows-tab: groups', err));
      }
      if (v.kind === 'create' && !v.prefill) f.steps = [blankStep()];
      setForm(f); setSaveErrors([]); setOpenStep(f.steps.length === 1 && !f.steps[0].id ? 0 : -1);
      if (!agents.length) listAgents().then(r => setAgents(r)).catch(err => swallowed('workflows-tab: agents', err));
      f.steps.forEach(s => s.agent && loadOffers(s.agent));
    }
  }, [itemById, loadDetail, loadRun, loadLog, agents.length]);   // eslint-disable-line react-hooks/exhaustive-deps -- loadOffers is declared below and stable in effect
  // The menu find opens one workflow (js/open-item.js).
  useOpenItem('workflows', (id) => pickView({ kind: 'detail', id }), !loading);

  /* ── the person's own workflows, or one workspace's ── */
  const wanted = useRef(null);                     // what to open once the chosen scope has loaded
  const pickScope = useCallback((where) => {
    wf.setScope(where);
    setScopeState(where ? { ...where } : null);
    setItems([]); setDetail(null); setRun(null); setConfirmState(null); setCheckNote(null);
    setView({ kind: 'cover' });
    loadAll();
  }, [loadAll]);
  // A link from a notification names the workspace, the workflow and the run: ?org=&ws=&workflow=&run=
  // (the names the Settings pages keep in the address, views/profile/landing-page.helpers.js).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const organism = q.get('org');
    const ws = q.get('ws');
    if (organism && ws) { wanted.current = { id: q.get('workflow'), run: q.get('run') }; pickScope({ organism, ws }); }
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps -- read once, when the page opens
  useEffect(() => {
    const w = wanted.current;
    if (!w || loading || !items.length) return;
    wanted.current = null;
    if (w.id && itemById(w.id)) pickView(w.run ? { kind: 'run', id: w.id, runId: w.run } : { kind: 'detail', id: w.id });
  }, [loading, items]);   // eslint-disable-line react-hooks/exhaustive-deps -- opens once per asked item, when its list has loaded
  /** Open the run a waiting question belongs to, which may be in another workspace than the page lists. */
  function openQuestion(p) {
    const where = p.organism ? { organism: p.organism, ws: p.ws } : null;
    if (sameScope(where, wf.scopeOf())) { pickView({ kind: 'run', id: p.workflowId, runId: p.runId }); return; }
    wanted.current = { id: p.workflowId, run: p.runId };
    pickScope(where);
  }
  /** Open a workflow, or one of its runs, that may be in another workspace than the page lists (a sub-workflow). */
  function openAt(where, id, runId) {
    const target = where?.organism && where?.ws ? { organism: where.organism, ws: where.ws } : null;
    const v = runId ? { kind: 'run', id, runId } : { kind: 'detail', id };
    if (sameScope(target, wf.scopeOf())) { pickView(v); return; }
    wanted.current = { id, run: runId || null };
    pickScope(target);
  }

  const setFold = (k, open) => setFolds(f => ({ ...f, [k]: open }));

  /* ── check now: reads memory, starts nothing ── */
  async function handleCheck(id) {
    setChecking(id);
    try {
      const r = await wf.runWorkflow(id, 'signals-only');
      if (r.ok === false) throw r;
      const d = r.data || {};
      setChecks(prev => ({ ...prev, [id]: { at: new Date().toISOString(), status: d.status, steps: d.steps || {} } }));
      if (view.kind === 'cover') {
        const def = itemById(id)?.def;
        const words = (def?.steps || []).map(s => `${loc(s.description) || s.id}: ${c((d.steps?.[s.id]?.state === 'green') ? 'step.green' : d.steps?.[s.id]?.state === 'input-red' ? 'step.inputRed' : 'step.outputRed').toLowerCase()}`);
        setCheckNote({ title: c('checkTitleFor', { name: loc(def?.title) || id }), text: words.join(' · ') });
      }
    } catch (e) { fail(e); }
    finally { setChecking(null); }
  }
  const dismissCheck = (id) => setChecks(prev => { const n = { ...prev }; delete n[id]; return n; });

  /* ── run: the confirmation first ── */
  async function openConfirm(id) {
    setConfirmState({ id, preflight: null });
    try {
      const r = await wf.preflight(id);
      if (r.ok === false) throw r;
      setConfirmState(s => (s?.id === id ? { ...s, id, preflight: r.data } : s));
    } catch (e) { fail(e); setConfirmState(null); }
  }
  const closeConfirm = () => setConfirmState(null);
  // A value the person wrote for one of the workflow's own variables; the run starts with it.
  const setConfirmVar = (name, value) => setConfirmState(s => (s ? { ...s, vars: { ...(s.vars || {}), [name]: value } } : s));
  async function handleRun(id, sandbox) {
    setRunning(true);
    try {
      const given = confirmState?.id === id ? confirmState.vars : null;
      const r = await wf.runWorkflow(id, 'full', given && Object.keys(given).length ? given : undefined, { sandbox });
      if (r.ok === false) throw r;
      showToast?.(t('profile.workflows.runStarted'));
      setConfirmState(null);
      const runId = r.data?.runId;
      if (runId) pickView({ kind: 'run', id, runId }); else loadDetail(id);
    } catch (e) { fail(e); }
    finally { setRunning(false); }
  }

  /* ── a question a run put to the person ── */
  const setAnswer = (key, a) => setAnswers(prev => ({ ...prev, [key]: a }));
  async function handleAnswer(p, a) {
    setAnswering(true);
    try {
      const body = { picks: a.picks, ...(a.other?.trim() ? { other: a.other.trim() } : {}) };
      // The question names its own workspace: the page may be listing another one, or the person's own.
      const r = await wf.answerStep(p.workflowId, p.runId, p.stepId, body, p.organism ? { organism: p.organism, ws: p.ws } : null);
      if (r.ok === false) throw r;
      showToast?.(c('answered0'));
      setAnswers(prev => { const n = { ...prev }; delete n[`${p.runId}:${p.stepId}`]; return n; });
      await loadAll({ showSpinner: false });
      if (view.kind === 'run') loadRun(view.id, view.runId);
    } catch (e) { fail(e); }
    finally { setAnswering(false); }
  }
  /* ── a workspace workflow: publish a draft, and a member's answer to a step given to them ── */
  /** `draft` is the draft the page shows, or none: a draft saved after it is not published in its place. */
  function handlePublish(id, draft) {
    confirm(c('team.publishConfirm'), async () => {
      setCancelling(true);
      try {
        const r = await wf.publishWorkflow(id, draft);
        if (r.ok === false) throw r;
        const asked = (r.data?.consents || []).filter(x => x.state === 'waiting').map(x => x.owner);
        showToast?.(asked.length ? c('team.publishedAsked', { n: r.data?.version ?? '', who: [...new Set(asked)].join(', ') }) : c('team.published', { n: r.data?.version ?? '' }));
        await loadAll({ showSpinner: false });
        await loadDetail(id);
      } catch (e) {
        fail(e);
        if (refusalCode(e) === 'DRAFT_CHANGED') { await loadAll({ showSpinner: false }); await loadDetail(id); }
      } finally { setCancelling(false); }
    });
  }
  /** `cn` names the workspace, the workflow and the step; `all` (optional) more steps of the same doer. */
  async function handleConsent(cn, decision, days, perDay) {
    setCancelling(true);
    try {
      const where = { organism: cn.organism, ws: cn.ws };
      for (const step of cn.all?.length ? cn.all : [cn.step]) {
        const r = await wf.setConsent(where, cn.workflow, step, decision, days, perDay);
        if (r.ok === false) throw r;
      }
      if (perDay !== undefined) setFolds(f => ({ ...f, limitFor: null }));
      showToast?.(c(perDay !== undefined ? (perDay ? 'team.limitSet' : 'team.limitOff') : decision === 'allow' ? 'team.allowed' : decision === 'decline' ? 'team.declined' : 'team.withdrawn'));
      await loadAll({ showSpinner: false });
      if (view.kind === 'detail') loadDetail(view.id);
    } catch (e) { fail(e); }
    finally { setCancelling(false); }
  }

  /** `where` is the run's own workspace when the run is a waiting question's from another list. */
  function handleCancel(id, runId, where) {
    confirm(c('cancelConfirm'), async () => {
      setCancelling(true);
      try { const r = await wf.cancelRun(id, runId, where); if (r.ok === false) throw r; showToast?.(t('profile.workflows.cancelled')); await loadAll({ showSpinner: false }); if (view.kind === 'run') loadRun(id, runId); if (view.kind === 'detail') loadDetail(id); }
      catch (e) { fail(e); }
      finally { setCancelling(false); }
    }, { danger: true });
  }

  /** Continue a partial run from the step that failed; the page says first what will run again. */
  function handleRerun(id, runId, stepId, stepName) {
    confirm(c('rerunConfirm', { step: stepName }), async () => {
      setCancelling(true);
      try { const r = await wf.rerunStep(id, runId, stepId); if (r.ok === false) throw r; showToast?.(c('rerunStarted')); await loadAll({ showSpinner: false }); if (view.kind === 'run') loadRun(id, runId); }
      catch (e) { fail(e); }
      finally { setCancelling(false); }
    });
  }

  /** Restore an earlier version of a definition: it is saved again as the newest, and the list is read again. */
  function handleRestore(id, version) {
    confirm(c('restoreConfirm', { n: version }), async () => {
      setCancelling(true);
      try { const r = await wf.restoreVersion(id, version); if (r.ok === false) throw r; showToast?.(c('restoreDone', { n: version, m: r?.data?.version ?? '' })); await loadAll({ showSpinner: false }); await loadDetail(id); }
      catch (e) { fail(e); }
      finally { setCancelling(false); }
    });
  }

  /** Fold a workflow's older runs into summary lines; the confirmation names the count and what is deleted. */
  function handleFold(id, n) {
    confirm(c('foldConfirm', { n }), async () => {
      setCancelling(true);
      try { const r = await wf.foldHistory(id); if (r.ok === false) throw r; showToast?.(c('foldDone', { n: r?.data?.folded ?? 0 })); await loadDetail(id); }
      catch (e) { fail(e); }
      finally { setCancelling(false); }
    }, { danger: true });
  }

  /* ── the form ── */
  const loadOffers = useCallback((agentName) => {
    if (!agentName) return;
    setOffersByAgent(prev => {
      if (prev[agentName]) return prev;
      wf.getAgentOffers(agentName).then(r => {
        const offers = (r?.data?.offers || []).filter(o => o.success_signal && o.required_to_function && o.deliverable?.location);
        setOffersByAgent(p => ({ ...p, [agentName]: offers }));
      }).catch(err => { swallowed('workflows-tab: offers', err); setOffersByAgent(p => ({ ...p, [agentName]: [] })); });
      return prev;
    });
  }, []);
  const addStep = () => { setForm(f => ({ ...f, steps: [...f.steps, blankStep()] })); setOpenStep(form.steps.length); };
  const removeStep = (i) => { setForm(f => ({ ...f, steps: f.steps.filter((_, j) => j !== i) })); setOpenStep(-1); };
  async function handleSave() {
    setSaving(true); setSaveErrors([]);
    try {
      const id = form.id.trim();
      if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(id)) { setSaveErrors([c('idHint')]); return; }
      const r = await wf.putWorkflow(id, defOf(form));
      if (r.ok === false) throw r;
      // In a workspace the save is a draft: it runs nothing until a manager publishes it.
      showToast?.(wf.scopeOf() ? c('team.draftSaved') : t('profile.workflows.form.saved'));
      await loadAll({ showSpinner: false });
      pickView({ kind: 'detail', id });
    } catch (e) {
      const list = e?.response?.error?.details?.errors || e?.error?.details?.errors;
      setSaveErrors(Array.isArray(list) && list.length ? list : [refusalMessage(e, t('profile.error'))]);
    } finally { setSaving(false); }
  }
  function handleDelete(id) {
    confirm(c('deleteConfirm'), async () => {
      try { const r = await wf.deleteWorkflow(id); if (r.ok === false) throw r; showToast?.(c('deleted')); setView({ kind: 'cover' }); await loadAll({ showSpinner: false }); }
      catch (e) { fail(e); }
    }, { danger: true });
  }

  /* ── the prompts, and a definition pasted back ── */
  async function copyPrompt(kind, id) {
    try {
      const r = await wf.getPrompt(kind, id);
      if (r.ok === false) throw r;
      await copyToClipboard(r.data.prompt);
      showToast?.(c('promptCopied'));
    } catch (e) { fail(e); }
  }
  function handlePaste() {
    setPasteError('');
    try {
      const m = pasteText.match(/```(?:json)?\s*([\s\S]*?)```/);
      const obj = JSON.parse((m ? m[1] : pasteText).trim());
      const def = obj.definition || obj;
      const id = obj.id || def.id || '';
      if (!Array.isArray(def.steps) || !def.steps.length) throw new Error(c('pasteNoSteps'));
      const f = formOf({ ...def, id });
      setPasteOpen(false); setPasteText('');
      pickView({ kind: 'create', prefill: f });
    } catch (e) { setPasteError(c('pasteError', { why: e.message })); }
  }

  const ctx = {
    items, itemsFailed: itemsLoad.failed, reload: () => loadAll(), pending, loading, view, pickView, itemById, detail, detailLoading, run, folds, setFold,
    checks, checking, checkNote, setCheckNote, dismissCheck, handleCheck, confirm: confirmState, openConfirm, closeConfirm, setConfirmVar, handleRun, running,
    answers, setAnswer, answering, handleAnswer, handleCancel, handleRerun, handleFold, handleRestore, cancelling, onlyProblems, setOnlyProblems, runsTab, setRunsTab, showKeys, setShowKeys,
    road, setRoad, pasteOpen, setPasteOpen, pasteText, setPasteText, pasteError, handlePaste, copyPrompt,
    form, setForm, openStep, setOpenStep, agents, offersByAgent, loadOffers, addStep, removeStep, handleSave, saving, saveErrors, handleDelete,
    observedWords, ConfirmUI,
    // The chosen workspace with its names, which the list of workspaces knows and a link does not.
    scope: scope ? { ...scope, ...(spaces.find(s => sameScope(s, scope)) || {}) } : null,
    spaces, consents, team, me, pickScope, openQuestion, handlePublish, handleConsent,
    // Loops, branches and sub-workflows: the run log, its download, and a sub-workflow or child run in its own workspace.
    runLog, loadLog, exportLog, exporting,
    openWorkflowAt: (where, id) => openAt(where, id), openRunAt: (where, id, runId) => openAt(where, id, runId),
  };
  setMe(me);
  return renderWorkflowsView(ctx);
}
