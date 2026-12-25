/**
 * @file public/views/profile/ecosystem-tab.automation.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The GEAI card "Automation" flow and its pieces — <EcoScheduleLog> (per-schedule
 *   run-history), <EcoStatusChip> (status-timeline chip), <EcoAgentPicker> (recommendation-aware
 *   agent picker), and <EcoAutomationSection> (the unified turnkey publish→process→deliver flow).
 *   Extracted from ecosystem-tab.js to satisfy max-file-lines.
 * @version-history
 *   2026-12-25 -- Approve and Reject name the text on the screen; one that changed meanwhile is shown again (security review portion 54).
 *   2026-11-08 -- The settings a label cannot explain carry their question mark: the publish cadence
 *     (ecosystem.cadence) and the guidance delivery (ecosystem.delivery) on their step's words, the
 *     trigger key (ecosystem.triggerKey) on its field. The trigger key's hint and the two delivery
 *     choices' hints go: the explanations carry their words (.claude/rules/page-guidance.md).
 *   2026-11-08 -- The "How this works" fold goes: what the automation does (the app publishes, AIMEAT
 *     hands the data to your agent, the agent writes its results, they come back to you) is said once in
 *     the page's question mark, concept.outside_app (.claude/rules/page-guidance.md).
 *   2026-10-19 -- The agent checkboxes show each agent's shown name, in alphabetical order (listAgents).
 *   v1.24.0 -- 2026-09-26 -- Every part is a component that takes data (page group G5): the flow card, its numbered steps, the status timeline and the run log are components/EcoAutomation.js; a part of the card is the heavy-ruled Split under its Sub-heading (Jouni's decision "Sub-heading": the coral section title goes); the choices are the Check, the Select and the TextField, a recommended agent a row box around its Check, an advisory a row box with its tags and doors, the states and tags the Mark, the lines the Note. It writes no class.
 *   v1.23.0 -- 2026-09-26 -- An advisory's dates and source are the Listing's typewriter line (.listing-meta), a unification: Jouni's decision "Meta line".
 *   v1.22.0 -- 2026-09-26 -- The recipe's agents, schedule, delivery and e-mail choices are the Check line (css/components/check-line.css), a unification: Jouni's decision "Check line".
 *   v1.21.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.20.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.19.0 -- 2026-09-26 -- A list of things to do or of steps is the numbered list (components/NumberedIndex.js: IndexList with IndexItem, or IndexStep for a step that opens nothing): the overview's next steps with the line under each name and the first on the sun, the Wallet key steps, a calibration run's proposals, the MCP and Agents connect steps, the basic agents, a server's setup steps (the number said once), the ecosystem steps out of their grey box, the decision rules' order and the notes of your own AI use; a place keeps only its margin (a unification: Jouni's decision "Numbered list").
 *   v1.18.0 -- 2026-09-26 -- A control that opens a panel below it is the Tab's fold tone (.poster-tab--fold, is-on while open), and the parameters section that is one row until opened is the FoldSection; their own toggles, carets and arrows go (a unification: Jouni's decision Tabs and filters, and the look most tabs use).
 *   v1.17.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v1.16.0 -- 2026-09-25 -- The ecosystem card's help lines are the Hint (.poster-hint); their own sizes go, a place keeps its margin (a unification: the look most tabs use).
 *   v1.15.0 -- 2026-09-25 -- A node's agents, the CORS chain, the ecosystem's identifiers and its pairing code are inline code (.code-inline); their own mono looks go (a unification: the look most tabs use).
 *   v1.14.0 -- 2026-09-25 -- The last labels over a field or a group wear .poster-label: the classic AI settings, the presence dialog, the scope groups, the ecosystem's trigger and sample, the scheduler's edit form, P&L's fields, the task runner's name; a place keeps its layout (Jouni's decision "Row label", a unification).
 *   v1.13.0 -- 2026-09-25 -- Every drop-down is the Select field (.select-field, css/components/select-field.css); a place keeps only its width and margin (a unification: the look most tabs use).
 *   v1.12.0 -- 2026-09-25 -- Every one-line field is the Text field (.og-input); a place keeps only its layout (a unification: the look most tabs use).
 *   v1.11.0 -- 2026-09-25 -- Every small number is the Count (.poster-count waiting or tally), a unification: Jouni's decision Count.
 *   v1.10.0 -- 2026-09-25 -- Every word that says a state is the Status (.poster-status fine, attention, danger, off), a unification: Jouni's decision Status.
 *   v1.9.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.8.0 -- 2026-09-25 -- A grey help note is the Hint (poster-hint, components/Hint.js), as every other Settings hint (UI consolidation phase 5, a unification).
 *   v1.7.0 -- 2026-09-25 -- A lead or a paragraph that opens or explains a section is the og-lead; a grey one that explains is the Hint (UI consolidation phase 5, a unification).
 *   v1.6.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.5.0 -- 2026-09-25 -- Every time a thing happened wears .poster-time (Jouni's decision "Timestamp", a unification).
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
 *   2026-09-13 -- V2v: compose section top rules from poster.css.
 *   v1.1.1 — 2026-09-13 — The reject-advisory dialog's actions sit in its footer.
 *   v1.1.0 — 2026-07-16 — Card mount folds schedules + recipe + organisms + advisories into GET
 *     /v1/ecosystem-apps/:app/automation (getAutomationOverview); agent list stays separate; fallback kept.
 *   v1.0.0 — 2026-07-13 — Extracted from ecosystem-tab.js (max-file-lines)
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { onLiveUpdate } from '/lib/live-updates.js';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { timeAgo } from '/js/utils.js';
import { Modal } from '/components/Modal.js';
import { JsonValue } from '/components/JsonView.js';
import { LoadingLine } from './shared.js';
import { getAutomationRecipe, getAutomationOverview, putAutomationRecipe, listPendingAdvisories, approveAdvisory, rejectAdvisory } from '/js/services/ecosystem.js';
import { formatUntil } from './schedule-item.js';
import { listAppSchedules, createCapabilitySchedule, setScheduleEnabled, triggerSchedule, getScheduleDetail, setScheduleCron } from '/js/services/schedules.js';
import { listAgents, agentLabel as agentName } from '/js/services/agents.js';
import { listOrganisms, currentGhii } from '/js/services/organisms.js';
import { CADENCES, CRON_TO_CADENCE, defaultTriggerGlob, primarySchedulable, allowedCadencesFor, recommendationFor } from './ecosystem-tab.helpers.js';
import { swallowed } from '/js/swallowed.js';
import { Hint } from '/components/Hint.js';
import { FlowCard, FlowStep, StatusTimeline, StatusStep, RunLog } from '/components/EcoAutomation.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Mark, Marks, Code } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Check } from '/components/Check.js';
import { Select } from '/components/Select.js';
import { TextField } from '/components/TextField.js';
import { Tab } from '/components/Tabs.js';
import { Row, Stack, Split } from '/components/Layout.js';
import { SubHeading } from '/components/SubHeading.js';
import { HelpLabel } from '/components/HelpTip.js';

/** A step's heading whose words open the explanation of the setting under it (explain.<term>.*). */
const helpWords = (term, words) => html`<${HelpLabel} term=${term} label=${words}>${words}<//>`;

/** A part of an opened app: the heavy rule of a new thing, its sub-heading, then what it holds. */
export const EcoSection = ({ title, children }) => html`<${Split} heavy above="small" pad="small" gap="small">
  <${SubHeading}>${title}<//>
  ${children}
<//>`;

/**
 * The per-schedule run-history log: lazy-fetches GET /v1/schedules/:id on first
 * expand (and after a Run-now via the `refreshKey` bump) and renders the recent
 * runs as a compact list — relative time + a result chip (success/error/skipped)
 * + error/skip reason + duration + trigger source. SKIPPED runs (offline attempts
 * that don't advance lastRun) show here with their reason — the whole point.
 */
function EcoScheduleLog({ jobId, refreshKey }) {
  const [runs, setRuns] = useState(undefined); // undefined = loading

  useEffect(() => {
    let alive = true;
    setRuns(undefined);
    getScheduleDetail(jobId)
      .then(d => { if (alive) setRuns(Array.isArray(d.runs) ? d.runs : []); })
      .catch((err) => { swallowed('ecosystem-tab.automation', err); if (alive) setRuns([]); });
    return () => { alive = false; };
  }, [jobId, refreshKey]);

  if (runs === undefined) {
    return html`<${LoadingLine} text=${t('profile.ecosystem.automationLogLoading')} />`;
  }
  if (runs.length === 0) {
    return html`<${Note} kind="quiet">${t('profile.ecosystem.automationLogEmpty')}<//>`;
  }
  return html`<${RunLog} rows=${runs.map(r => ({
    key: r.id || r.createdAt,
    when: r.createdAt ? timeAgo(r.createdAt) : '',
    result: { tone: runResultTone(r.result), word: t(`profile.ecosystem.automationRunResult_${r.result}`) },
    trigger: r.trigger,
    duration: typeof r.durationMs === 'number' ? t('profile.ecosystem.automationDuration', { ms: r.durationMs }) : null,
    reason: r.errorMessage,
  }))} />`;
}

/** How a run went, as a Status tone: ok is fine, an error is danger, a skipped run (or anything else) is off. */
function runResultTone(result) {
  return result === 'ok' || result === 'success' ? 'fine' : result === 'error' ? 'danger' : 'off';
}

/** An advisory's severity as a Status tone: high or critical is danger, medium needs a look, the rest is off. */
function severityTone(sev) {
  return sev === 'high' || sev === 'critical' ? 'danger' : sev === 'medium' ? 'attention' : 'off';
}

/**
 * The status-timeline Status for one chain step. `state` is one of:
 * 'ok' (fine), 'wait' and 'off' (off: neutral), 'error' (danger).
 */
function EcoStatusChip({ state, label }) {
  return html`<${Mark} kind="status" tone=${state === 'ok' ? 'fine' : state === 'error' ? 'danger' : 'off'}>${label}<//>`;
}

/**
 * The "③ Process with agent(s)" picker — recommendation-aware so the owner sees WHICH of their agents
 * fit THIS app and WHY, instead of a flat list of dozens.
 *
 * The app DECLARES the agent(s) it works best with in its manifest (`automation.recommended_agents`:
 * an exact `name` and/or capability `match_tags` + a bilingual `why`). For each of the owner's agents
 * (the list the picker already has) we compute whether it's recommended — by NAME or by a tag/capability
 * overlap (we match against the agent's `tags`, `capabilities`, `technical_capabilities`,
 * `domain_capabilities` from GET /v1/agents). Recommended agents render FIRST, each with a "★ Suositeltu"
 * chip + the app's `why` line, on a subtly highlighted row. The rest sit behind a collapsed
 * "Näytä kaikki agentit" disclosure so the long list never overwhelms.
 *
 * If the app declares recommendations but the owner has NO matching agent, we surface a hint naming the
 * recommended agent + its `why`, pointing the owner at the setup guide above (where the agent is built).
 */
function EcoAgentPicker({ app, agents, selAgents, onToggle }) {
  const [showAll, setShowAll] = useState(false);
  const locale = getLocale();
  const recommendedAgents = app?.automation?.recommended_agents;
  const declaresRecommendations = Array.isArray(recommendedAgents) && recommendedAgents.length > 0;

  if (agents.length === 0) {
    return html`<${Note} kind="quiet">${t('profile.ecosystem.recipeAgentsEmpty')}<//>`;
  }

  // Partition the owner's agents into recommended (with why) and the rest.
  const recommended = [];
  const rest = [];
  for (const a of agents) {
    const rec = recommendationFor(a, recommendedAgents, locale);
    if (rec.recommended) recommended.push({ agent: a, why: rec.why });
    else rest.push(a);
  }

  const agentLabel = (a) => html`<${Check} key=${a.name} inline checked=${selAgents.includes(a.name)} onChange=${() => onToggle(a.name)}>${agentName(a)}<//>`;

  return html`
    <${Stack}>
      ${recommended.length > 0 && html`
        <${Stack}>
          ${recommended.map(({ agent, why }) => html`
            <${Box} key=${agent.name} tone="row" packed>
              <${Check} checked=${selAgents.includes(agent.name)} onChange=${() => onToggle(agent.name)} hint=${why || null}>
                ${agentName(agent)} <${Mark} tone="coral">${t('profile.ecosystem.recommendedChip')}<//>
              <//>
            <//>`)}
        <//>`}

      ${declaresRecommendations && recommended.length === 0 && html`
        <${Stack} gap="tight">
          ${recommendedAgents.filter(d => d?.name || d?.why).map((d, i) => html`
            <${Note} key=${d.name || i}>
              ${t('profile.ecosystem.recommendedMissing', {
                name: d.name || '—',
                why: (d.why && (d.why[locale] || d.why.en || d.why.fi)) || '',
              })}
            <//>`)}
        <//>`}

      ${rest.length > 0 && (recommended.length > 0 || declaresRecommendations
        ? html`
          <${Stack}>
            <div><${Tab} tone="fold" on=${showAll} expanded=${showAll} onClick=${() => setShowAll(o => !o)}>
              ${showAll ? t('profile.ecosystem.hideAllAgents') : t('profile.ecosystem.showAllAgents', { n: rest.length })}
            <//></div>
            ${showAll && html`<${Row} wrap gap="medium">${rest.map(agentLabel)}<//>`}
          <//>`
        : html`<${Row} wrap gap="medium">${rest.map(agentLabel)}<//>`)}
    <//>`;
}

/**
 * The unified "Automation" section of one expanded GEAI card — ONE turnkey flow.
 *
 * The mental model it makes visible: the app and the agents NEVER talk directly. AIMEAT is the
 * broker. The chain reads top-to-bottom:
 *   app publishes data → AIMEAT recipe triggers the agent → agent writes results back →
 *   AIMEAT delivers approved guidance to the app.
 *
 * The operator configures ONE coherent card (what the app produces · run on a schedule · process
 * with agents · store in organism · deliver guidance · advanced trigger key) and hits a single
 * "Save automation" button. That one Save performs BOTH backend writes:
 *   (a) the publish eco-capability SCHEDULE — created / cadence-patched / deleted to match the
 *       "Run on a schedule" toggle + cadence; and
 *   (b) the automation RECIPE — PUT with the selected agents, organism, email, delivery mode and
 *       trigger keyGlob.
 * The user sees one object; two server objects back it.
 *
 * Below the config, a single vertical 3-step STATUS timeline (publish → process → deliver)
 * aggregates everything observable frontend-only so the operator never hops views:
 *   • Published — the publish schedule's last/next run + result, with an honest "Run now".
 *   • Processed — the configured agents (runs when data is published; we do NOT fabricate a task
 *     status we cannot fetch).
 *   • Delivered — the pending advisories with inline Approve / Reject.
 *
 * Lazy-loads everything on first expand and refreshes on aimeat-live-update.
 */
export function EcoAutomationSection({ app, showToast }) {
  const revoked = app.status === 'revoked';
  const primary = primarySchedulable(app);
  const allowedCadences = allowedCadencesFor(primary);

  // ── loaded reference data ──
  const [loaded, setLoaded] = useState(false);
  const [schedules, setSchedules] = useState([]);   // this app's eco-capability schedules
  const [agents, setAgents] = useState([]);
  const [orgs, setOrgs] = useState([]);
  const [advisories, setAdvisories] = useState(undefined); // undefined = never loaded

  // ── editable config (the ONE screen) ──
  const [scheduleOn, setScheduleOn] = useState(false);
  const [cadence, setCadence] = useState((allowedCadences[0] && allowedCadences[0].key) || 'weekly');
  const [selAgents, setSelAgents] = useState([]);
  const [organism, setOrganism] = useState('');
  const [email, setEmail] = useState(false);
  const [requireApproval, setRequireApproval] = useState(false); // default = push
  const [triggerGlob, setTriggerGlob] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);

  // ── status-timeline interaction state ──
  const [running, setRunning] = useState(false);        // Run-now in flight
  const [lastAttempt, setLastAttempt] = useState(null); // { outcome, reason } from Run-now
  const [openLog, setOpenLog] = useState(false);
  const [logRefresh, setLogRefresh] = useState(0);
  const [advBusy, setAdvBusy] = useState({});           // advisory id → bool
  const [confirmAdv, setConfirmAdv] = useState(null);   // the advisory pending reject confirm, as it was read

  // The publish schedule for the primary capability (the one the schedule toggle drives).
  const primaryJob = primary
    ? schedules.find(j => j.input?.capability_id === primary.id)
    : schedules[0];

  const load = async () => {
    const ownerName = (currentGhii().split('@')[0]) || '';
    // Mount fold: ONE composite (schedules + recipe + organisms + advisories) + the agent list (kept
    // separate — its domain_capabilities shape drives recipe-agent selection). On composite failure, fall
    // back to the individual reads.
    const [ov, agentList] = await Promise.all([
      getAutomationOverview(app.app),
      listAgents().catch(err => { swallowed('ecosystem-tab.automation: ownerName', err); return []; }),
    ]);
    let schedList, recipe, orgs, advList;
    if (ov) {
      schedList = ov.schedules; recipe = ov.recipe; orgs = ov.organisms; advList = ov.advisories;
    } else {
      const [s, r, orgResp, a] = await Promise.all([
        listAppSchedules(app.app).catch(err => { swallowed('ecosystem-tab.automation: ownerName', err); return []; }),
        getAutomationRecipe(app.app).catch(err => { swallowed('ecosystem-tab.automation: ownerName', err); return null; }),
        (ownerName ? listOrganisms({ member: ownerName }) : Promise.resolve(null)).catch(err => { swallowed('ecosystem-tab.automation: ownerName', err); return null; }),
        listPendingAdvisories(app.app).catch(err => { swallowed('ecosystem-tab.automation: ownerName', err); return null; }),
      ]);
      schedList = s; recipe = r; orgs = orgResp?.data?.organisms || []; advList = a;
    }
    setSchedules(schedList);
    setAgents(agentList.filter(a => !a.name?.startsWith('session-')));
    setOrgs(orgs);
    setAdvisories(advList === null ? [] : advList);

    // Reflect the publish schedule into the "Run on a schedule" controls.
    const job = primary
      ? schedList.find(j => j.input?.capability_id === primary.id)
      : schedList[0];
    if (job) {
      setScheduleOn(!!job.enabled);
      setCadence(CRON_TO_CADENCE[job.cron] || ((allowedCadences[0] && allowedCadences[0].key) || 'weekly'));
    } else {
      setScheduleOn(false);
    }

    // Reflect the recipe into the processing/delivery controls.
    if (recipe) {
      setSelAgents(Array.isArray(recipe.agents) ? recipe.agents : []);
      setOrganism(recipe.organism || '');
      setEmail(!!recipe.email);
      setRequireApproval(!!recipe.require_approval);
      setTriggerGlob(recipe.trigger?.keyGlob || defaultTriggerGlob(app));
    } else {
      setTriggerGlob(defaultTriggerGlob(app));
    }
    setLoaded(true);
  };

  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    loadRef.current();
    return onLiveUpdate(['ecosystem-apps', 'apps'], () => loadRef.current());
  }, [app.app]);

  function toggleAgent(name) {
    setSelAgents(list => list.includes(name) ? list.filter(n => n !== name) : [...list, name]);
  }

  // The ONE Save: reconcile the publish schedule (a) AND PUT the recipe (b).
  async function onSave() {
    setSaving(true);
    try {
      // (a) Reconcile the publish eco-capability schedule against the schedule controls.
      if (primary) {
        const cron = (CADENCES.find(c => c.key === cadence) || CADENCES[0]).cron;
        const existing = primary
          ? schedules.find(j => j.input?.capability_id === primary.id)
          : null;
        if (scheduleOn) {
          if (!existing) {
            await createCapabilitySchedule(app.app, primary.id, cron, {
              displayName: `${app.display_name || app.app} · ${primary.id}`,
            });
          } else {
            if (existing.cron !== cron) await setScheduleCron(existing.id, cron);
            if (!existing.enabled) await setScheduleEnabled(existing.id, true);
          }
        } else if (existing) {
          // Turning the schedule off: pause it (keep history) rather than delete.
          if (existing.enabled) await setScheduleEnabled(existing.id, false);
        }
      }

      // (b) PUT the recipe (processing + delivery + trigger).
      await putAutomationRecipe(app.app, {
        agents: selAgents,
        organism: organism || null,
        email,
        require_approval: requireApproval,
        enabled: true,
        trigger: { keyGlob: triggerGlob.trim() },
      });

      showToast?.(t('profile.ecosystem.autoSaved'), 'success');
      await load();
    } catch (err) {
      swallowed('ecosystem-tab.automation: cron', err);
      showToast?.(t('profile.ecosystem.autoSaveError'), 'error');
    } finally {
      setSaving(false);
    }
  }

  // ── status: Published — Run now ──
  async function onRunNow() {
    if (!primaryJob) return;
    setRunning(true);
    try {
      const res = await triggerSchedule(primaryJob.id);
      const outcome = res.outcome || 'success';
      const reason = res.reason || '';
      setLastAttempt({ outcome, reason });
      if (outcome === 'busy') {
        const offline = /offline|unavailable/i.test(reason);
        showToast?.(offline
          ? t('profile.ecosystem.automationRunSkippedOffline')
          : t('profile.ecosystem.automationRunSkipped', { reason }), false);
      } else if (outcome === 'error') {
        showToast?.(t('profile.ecosystem.automationRunFailed', { reason }), true);
      } else {
        showToast?.(t('profile.ecosystem.automationRunOk'), false);
      }
      setLogRefresh(n => n + 1);
      await load();
    } catch (e) {
      showToast?.(t('profile.ecosystem.automationRunFailed', { reason: e?.message || '' }), true);
    } finally {
      setRunning(false);
    }
  }

  // ── status: Delivered — approve / reject ──
  /** The text changed after it was read: show the one that waits now, and say so. */
  async function advChanged() {
    try { setAdvisories(await listPendingAdvisories(app.app)); }
    catch (err) { swallowed('ecosystem-tab.automation: advChanged', err); }
    showToast?.(t('profile.ecosystem.advChanged'), 'warning');
  }

  // The answer names the digest of the text on the screen, so it counts for what was read.
  async function onApproveAdv({ id, digest }) {
    setAdvBusy(b => ({ ...b, [id]: true }));
    try {
      const res = await approveAdvisory(app.app, id, digest);
      const appName = app.display_name || app.app;
      if (res.delivery === 'delivered') {
        showToast?.(t('profile.ecosystem.advDelivered', { app: appName }), 'success');
        setAdvisories(list => (list || []).filter(p => p.id !== id));
      } else if (res.delivery === 'offline-retry') {
        showToast?.(t('profile.ecosystem.advOfflineRetry', { app: appName }), 'info');
      } else {
        showToast?.(t('profile.ecosystem.advFailed'), 'warning');
      }
    } catch (err) {
      swallowed('ecosystem-tab.automation: onApproveAdv', err);
      if (err?.code === 'ADVISORY_CHANGED') await advChanged();
      else showToast?.(t('profile.ecosystem.advError'), 'error');
    } finally {
      setAdvBusy(b => ({ ...b, [id]: false }));
    }
  }

  async function onRejectAdv({ id, digest }) {
    setConfirmAdv(null);
    setAdvBusy(b => ({ ...b, [id]: true }));
    try {
      await rejectAdvisory(app.app, id, digest);
      showToast?.(t('profile.ecosystem.advRejected'), 'success');
      setAdvisories(list => (list || []).filter(p => p.id !== id));
    } catch (err) {
      swallowed('ecosystem-tab.automation: onRejectAdv', err);
      if (err?.code === 'ADVISORY_CHANGED') await advChanged();
      else showToast?.(t('profile.ecosystem.advError'), 'error');
    } finally {
      setAdvBusy(b => ({ ...b, [id]: false }));
    }
  }

  if (revoked) {
    return html`
      <${EcoSection} title=${t('profile.ecosystem.automationTitle')}>
        <${Note}>${t('profile.ecosystem.autoRevoked')}<//>
        <${Hint}>${t('profile.ecosystem.revokeReconnectHint')}<//>
      <//>`;
  }

  if (!loaded) {
    return html`
      <${EcoSection} title=${t('profile.ecosystem.automationTitle')}>
        <${LoadingLine} text=${t('profile.ecosystem.automationLoading')} />
      <//>`;
  }

  // Derived display strings.
  const producesKey = primary?.produces_key || primary?.produces || '';
  const pendingCount = (advisories || []).length;

  // Status-step states.
  const publishState = !primaryJob ? 'wait'
    : (primaryJob.lastRunResult === 'error' ? 'error'
      : (primaryJob.enabled ? (primaryJob.lastRunAt ? 'ok' : 'wait') : 'off'));
  const processState = selAgents.length === 0 ? 'wait' : 'ok';
  const deliverState = pendingCount > 0 ? 'wait' : 'ok';

  return html`
    <${EcoSection} title=${t('profile.ecosystem.automationTitle')}>
      <${Hint}>${t('profile.ecosystem.autoIntro')}<//>

      <!-- ── the ONE config card, read top-to-bottom ── -->
      <${FlowCard} save=${html`<${Loud} control disabled=${saving} onClick=${onSave}>${t('profile.ecosystem.autoSave')}<//>`}>
        <!-- ① What this app produces -->
        <${FlowStep} num=${t('profile.ecosystem.autoStep1')}>
          ${primary
            ? html`
              <${Stack} gap="tight">
                <span><${Code}>${primary.id}<//></span>
                ${primary.produces && html`<${Note} kind="meta">${t('profile.ecosystem.autoProduces')}: <${Code}>${primary.produces}<//><//>`}
                ${producesKey && html`<${Note} kind="meta">${t('profile.ecosystem.autoDepositKey')}: <${Code}>${defaultTriggerGlob(app)}<//><//>`}
              <//>`
            : html`<${Note} kind="meta">${t('profile.ecosystem.automationNoCaps')}<//>`}
        <//>

        <!-- ② Run on a schedule -->
        <${FlowStep} num=${helpWords('ecosystem.cadence', t('profile.ecosystem.autoStep2'))} off=${!primary}>
          <${Row} wrap gap="medium">
            <${Select} fit value=${cadence} disabled=${!primary} ariaLabel=${t('profile.ecosystem.autoStep2')}
              onChange=${v => setCadence(v)}
              options=${allowedCadences.map(c => [c.key, t(`profile.ecosystem.automationCadence_${c.key}`)])} />
            <${Check} checked=${scheduleOn} disabled=${!primary} onChange=${on => setScheduleOn(on)}>${t('profile.ecosystem.autoScheduleOn')}<//>
          <//>
        <//>

        <!-- ③ Process with agent(s) — recommended first, the rest behind a disclosure -->
        <${FlowStep} num=${t('profile.ecosystem.autoStep3')}>
          <${EcoAgentPicker} app=${app} agents=${agents} selAgents=${selAgents} onToggle=${toggleAgent} />
        <//>

        <!-- ④ Store results in organism -->
        <${FlowStep} num=${t('profile.ecosystem.autoStep4')}>
          <${Select} value=${organism} onChange=${v => setOrganism(v)} ariaLabel=${t('profile.ecosystem.autoStep4')}
            placeholder=${t('profile.ecosystem.recipeOrganismNone')} options=${orgs.map(o => [o.id, o.name || o.id])} />
        <//>

        <!-- ⑤ Deliver guidance -->
        <${FlowStep} num=${helpWords('ecosystem.delivery', t('profile.ecosystem.autoStep5'))}>
          <${Stack}>
            <${Check} radio name=${`eco-delivery-${app.app}`} checked=${requireApproval} onChange=${() => setRequireApproval(true)}>${t('profile.ecosystem.recipeDeliveryApprove')}<//>
            <${Check} radio name=${`eco-delivery-${app.app}`} checked=${!requireApproval} onChange=${() => setRequireApproval(false)}>${t('profile.ecosystem.recipeDeliveryPush')}<//>
          <//>
          <${Check} checked=${email} onChange=${on => setEmail(on)}>${t('profile.ecosystem.recipeEmail')}<//>
        <//>

        <!-- Advanced: trigger key -->
        <${FlowStep}>
          <div><${Tab} tone="fold" on=${showAdvanced} expanded=${showAdvanced} onClick=${() => setShowAdvanced(o => !o)}>
            ${t('profile.ecosystem.autoAdvanced')}
          <//></div>
          ${showAdvanced && html`
            <${TextField} label=${t('profile.ecosystem.recipeTriggerLabel')} help="ecosystem.triggerKey"
              value=${triggerGlob} placeholder=${defaultTriggerGlob(app)}
              onInput=${v => setTriggerGlob(v)} />`}
        <//>
      <//>

      <!-- ── Status — latest run (publish → process → deliver) ── -->
      <${StatusTimeline} title=${t('profile.ecosystem.autoStatusTitle')}>

          <!-- publish -->
          <${StatusStep} state=${publishState} label=${t('profile.ecosystem.autoStatusPublished')}
            marks=${html`<${EcoStatusChip} state=${publishState} label=${primaryJob
              ? (primaryJob.enabled ? t('profile.ecosystem.automationOn') : t('profile.ecosystem.automationPaused'))
              : t('profile.ecosystem.autoStatusNotScheduled')} />`}>
              ${primaryJob
                ? html`
                  <${Row} wrap gap="medium">
                    <${Note} kind="meta" inline>
                      ${t('profile.ecosystem.automationLastRun')}: ${primaryJob.lastRunAt
                        ? html`${timeAgo(primaryJob.lastRunAt)}${primaryJob.lastRunResult ? html` · <${Mark} kind="status" tone=${runResultTone(primaryJob.lastRunResult)}>${primaryJob.lastRunResult}<//>` : ''}`
                        : '—'}
                    <//>
                    <${Note} kind="meta" inline>${t('profile.ecosystem.automationNextRun')}: ${primaryJob.enabled ? formatUntil(primaryJob.nextRunAt) : '—'}<//>
                  <//>
                  ${lastAttempt && lastAttempt.outcome === 'busy' && html`
                    <${Note}>
                      ${/offline|unavailable/i.test(lastAttempt.reason)
                        ? t('profile.ecosystem.automationRunSkippedOffline')
                        : t('profile.ecosystem.automationRunSkipped', { reason: lastAttempt.reason })}
                    <//>`}
                  <${Actions}>
                    <${Action} small disabled=${running} onClick=${onRunNow}>${t('profile.ecosystem.automationRunNow')}<//>
                    <${Action} small expanded=${openLog} onClick=${() => setOpenLog(o => !o)}>
                      ${openLog ? t('profile.ecosystem.automationHideLog') : t('profile.ecosystem.automationShowLog')}
                    <//>
                  <//>
                  ${openLog && html`<${EcoScheduleLog} jobId=${primaryJob.id} refreshKey=${logRefresh} />`}`
                : html`<${Note}>${t('profile.ecosystem.autoStatusPublishedHint')}<//>`}
          <//>

          <!-- process -->
          <${StatusStep} state=${processState} label=${t('profile.ecosystem.autoStatusProcessed')}>
              ${selAgents.length === 0
                ? html`<${Note}>${t('profile.ecosystem.autoStatusNoAgents')}<//>`
                : html`
                  <${Marks}>
                    ${selAgents.map(name => html`<${Mark} key=${name}>${name}<//>`)}
                  <//>
                  <${Note}>${t('profile.ecosystem.autoStatusProcessedHint')}<//>`}
          <//>

          <!-- deliver -->
          <${StatusStep} state=${deliverState} label=${t('profile.ecosystem.autoStatusDelivered')}
            marks=${pendingCount > 0 ? html`<${Mark} kind="count" tone="waiting">${pendingCount}<//>` : null}>
              <${Hint}>${t('profile.ecosystem.autoStatusDeliveredHint')}<//>
              ${advisories === undefined
                ? html`<${LoadingLine} text=${t('profile.ecosystem.advLoading')} />`
                : advisories.length === 0
                  ? html`<${Note} kind="quiet">${t('profile.ecosystem.advPendingEmpty')}<//>`
                  : html`
                    <${Stack} gap="medium">
                      ${advisories.map(p => {
                        const a = p.advisory || {};
                        return html`
                          <${Box} key=${p.id} tone="row" packed name=${a.title || p.id}
                            marks=${html`
                              ${a.kind && html`<${Mark}>${t('profile.ecosystem.advKind')}: ${a.kind}<//>`}
                              ${a.severity && html`<${Mark} kind="status" tone=${severityTone(a.severity)}>${t('profile.ecosystem.advSeverity')}: ${a.severity}<//>`}
                              ${a.status && html`<${Mark}>${a.status}<//>`}`}
                            doors=${html`
                              <${Action} small disabled=${!!advBusy[p.id]} onClick=${() => onApproveAdv(p)}>
                                ${t('profile.ecosystem.advApprove')}
                              <//>
                              <${Action} small tone="danger" disabled=${!!advBusy[p.id]} onClick=${() => setConfirmAdv(p)}>
                                ${t('profile.ecosystem.advReject')}
                              <//>`}>
                            <${Stack}>
                              ${(a.effective_from || a.effective_until) && html`
                                <${Note} kind="meta">
                                  ${t('profile.ecosystem.advEffective')}: ${a.effective_from || '…'} → ${a.effective_until || '…'}
                                <//>`}
                              <${JsonValue} value=${a.body !== undefined ? a.body : a} />
                              ${a.source && html`<${Note} kind="meta">${t('profile.ecosystem.advSource')}: ${a.source}<//>`}
                              ${a.rationale && html`
                                <${Stack} gap="tight">
                                  <${Note} kind="meta">${t('profile.ecosystem.advRationale')}:<//>
                                  <${JsonValue} value=${a.rationale} />
                                <//>`}
                            <//>
                          <//>`;
                      })}
                    <//>`}
          <//>

      <//>

      <${Modal} open=${!!confirmAdv} onClose=${() => setConfirmAdv(null)} title=${t('profile.ecosystem.advReject')} size="sm"
        footer=${html`
          <${Action} onClick=${() => setConfirmAdv(null)}>${t('common.cancel')}<//>
          <${Loud} control danger onClick=${() => onRejectAdv(confirmAdv)}>${t('profile.ecosystem.advReject')}<//>`}>
        <p>${t('profile.ecosystem.advRejectConfirm')}</p>
      <//>
    <//>`;
}
