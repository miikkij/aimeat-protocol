/**
 * @file src/services/agent/stop-all.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Stop all, on three reaches, with its dry run and its real drill. One implementation
 *   behind POST /v1/agent-stop, POST /v1/agent-stop/start and the MCP tool aimeat_agent_stop with
 *   `reach`.
 *
 *   THE THREE REACHES (what "stopped" means is in ./stop-rules.ts):
 *   - `own`: every agent of the caller's account. Each agent's own record is written
 *     (services/agent/stop.ts), and the stop state lists the agents this stop-all stopped, so the
 *     person's start starts exactly those again. An agent stopped one by one before stays stopped.
 *   - `place`: the agents' work in one shared place, in that place only. ONE state for the place: an
 *     agent writes nothing there, its records wake no agent, its rows start no workflow and a goal
 *     that works there gives agents nothing. The agents go on everywhere else. Only a lead of the
 *     place (its creator or an admin) sets it; a lead has no say over a member's agent elsewhere.
 *   - `node`: every agent on the node. ONE state for the node, which every start point reads through
 *     isStopped. Only an operator, and only while `agents.operator_stop_all` is on (ruling of
 *     2026-12-05: off by default, visible to every owner). The agents the operator requires are left
 *     running unless the operator names them too, and the report names them either way. It is a new
 *     write of the operator: the operator's action log, an account event for each owner it holds,
 *     and the SIEM export.
 *
 *   THREE MODES. `stop` holds until the reach is started again. `dry_run` lists what would stop, from
 *   every point where work can start, and stops nothing. `drill` stops for an agreed time and the
 *   node restores (./stop-drill.ts); whoever starts the drill approves the restore in advance.
 *
 *   WHO STARTS A REACH AGAIN, AND WHO STARTS A DRILL. Whoever may stop that reach: the person, or
 *   their agent holding `agent:write`, on the same admission (admit). An agent that is stopped itself
 *   does neither (stoppedCaller, AGENT_STOPPED), so no agent undoes a stop that holds it. The report
 *   and the operator's log name the agent that acted.
 *
 *   STOPPING TWICE DOES NO HARM. A stop of a reach that is already stopped answers ok with
 *   `changed: false` and writes no second incident.
 * @structure stopReach(deps, caller, input) · startReach(deps, caller, input, how) · StopCaller · StopAllInput · StopAllOutcome
 * @usage
 *   const out = await stopReach({ storage, config }, caller, { reach: 'own', mode: 'dry_run' });
 * @version-history
 *   2026-12-26 — A private place the caller has no relation to reads as missing (consumer accounts phase 3).
 *   2026-12-24 — An agent that may stop a reach starts it again and starts a drill, unless it is stopped
 *     itself (security review, item 50.5c; Jouni, 2026-12-24).
 *   2026-12-23 — A stop-all holds also the agents a usage watch step had stopped, and its start leaves an
 *     agent such a step holds still to the step (security review portion 49, C2).
 *   v1.0.1 — 2026-12-06 — The node's agents are read a page at a time (nodeAgents), an account's through loadOwnerAgents.
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { nodeContext } from '../node/context.js';
import { emitChange } from '../event-bus.js';
import { UNCHANGED } from '../record-cas.js';
import { siemEmit } from '../siem/siem-export.js';
import { recordOperatorNodeAct, recordOperatorAction } from '../operator-record/access-audit.js';
import { logger } from '../../utils/logger.js';
import { leaveToStopStep, setAgentStopped, wakeStartedAgent } from './stop.js';
import { isStopped, ownStopped, stopIsOwners, stopStateNow, type ReachStop, type NodeStop, type OwnStop } from '../agent-record/stop-rules.js';
import { changeStopState } from './stop-state.js';
import { knownOrganism } from '../place/known-to.js';
import { surveyAgents, surveyPlace, nodeAgents, type StopSurvey } from './internal/stop-survey.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { reportBody, writeStopReport, endStopReport, siemState, type StopReport, type StopReach, type StopKind } from './stop-report.js';

export interface StopAllDeps { storage: Storage; config: AimeatConfig }

/** Who asks, read from the session's caller (services/caller-context.ts). */
export interface StopCaller {
  /** The exact principal: the person's GHII, or an agent's GAII. */
  principal: string;
  /** The account name behind it. */
  owner: string;
  /** The account holder signed in themselves. */
  inPerson: boolean;
  /** An operator in person, or an operator's agent holding operator:admin. */
  operator: boolean;
}

export interface StopAllInput {
  reach: StopReach;
  mode: StopKind;
  /** Place reach: the organism. */
  organismId?: string;
  /** A real drill: how long, in minutes (1 to 120, default 10). */
  minutes?: number;
  /** Node reach: hold the agents the operator requires too. */
  includeRequired?: boolean;
}

export interface StopAllRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }
export type StopAllOutcome = { ok: true; changed: boolean; incident_id: string | null; report: StopReport } | StopAllRefusal;

const DRILL_MINUTES_DEFAULT = 10;
const DRILL_MINUTES_MAX = 120;

/**
 * The refusal of a caller that is an agent stopped now, by its own record or by the node's stop; null for
 * every other caller. A stopped agent keeps its key, so a start or a drill it asks is refused here.
 */
export async function stoppedCaller(deps: StopAllDeps, principal: string): Promise<StopAllRefusal | null> {
  if (!isStopped(await deps.storage.getAgent(principal))) return null;
  return refuse(409, 'AGENT_STOPPED', 'You are stopped, so you cannot start agents or a test stop. The person, or another of their agents that is not stopped, does it.');
}

function refuse(status: number, code: string, message: string, details?: Record<string, unknown>): StopAllRefusal {
  return { ok: false, status, code, message, ...(details ? { details } : {}) };
}

/** The lead of a place: its creator or an admin, as an active member. */
async function leadOf(storage: Storage, organismId: string, owner: string): Promise<boolean> {
  const m = await storage.getMembership(organismId, owner);
  return !!m && m.status === 'active' && (m.role === 'creator' || m.role === 'admin');
}

/** May this caller act on this reach at all. Answers the place for the place reach. */
async function admit(deps: StopAllDeps, caller: StopCaller, reach: StopReach, organismId: string | undefined, forStart: boolean): Promise<{ ok: true; organism?: OrganismRecord } | StopAllRefusal> {
  if (reach === 'node') {
    if (!caller.operator) return refuse(403, 'ACCESS_DENIED', 'Only an operator of this node stops or starts every agent on it. You can stop your own agents with reach "own".');
    // A start is never held by the setting: what an operator stopped while it was on must be startable after it is switched off.
    if (!forStart && !deps.config.operatorStopAll) {
      return refuse(403, 'OPERATOR_STOP_ALL_OFF',
        'On this node the operator does not stop other people\'s agents: the setting agents.operator_stop_all is off. '
        + 'An operator, or an operator\'s agent, switches it on (the admin Config page, or aimeat_admin_config_set), and every owner then sees on their Agent status page that it is on. '
        + 'Until then each owner stops their own agents, a lead stops the agents\' work in a shared place, and closing an account stops everything in it. Nothing was stopped.',
        { setting: 'agents.operator_stop_all', value: false });
    }
    return { ok: true };
  }
  if (reach === 'place') {
    if (!organismId) return refuse(400, 'INVALID_INPUT', 'reach "place" needs organism_id: the shared place whose agents\' work is stopped.');
    // A private place the caller has no relation to is missing for them: the refusal below names it.
    const organism = await knownOrganism(deps.storage, organismId, { principal: caller.principal, owner: caller.owner });
    if (!organism) return refuse(404, 'NOT_FOUND', `Organism not found: ${organismId}`);
    if (!(await leadOf(deps.storage, organismId, caller.owner))) {
      return refuse(403, 'ACCESS_DENIED', `Only a lead of ${organism.name} (its creator or an admin) stops or starts the agents' work in it. You can stop your own agents everywhere with reach "own".`);
    }
    return { ok: true, organism };
  }
  return { ok: true };
}

function drillMinutes(input: StopAllInput): number | StopAllRefusal {
  const m = input.minutes ?? DRILL_MINUTES_DEFAULT;
  if (!Number.isFinite(m) || m < 1 || m > DRILL_MINUTES_MAX) return refuse(400, 'INVALID_INPUT', `A test stop lasts 1 to ${DRILL_MINUTES_MAX} minutes.`);
  return Math.round(m);
}

function siemEvent(act: string, r: Pick<StopReport, 'reach' | 'by' | 'owner' | 'organism' | 'minutes'>, agents: number, incident: string | null): void {
  siemEmit('stop', {
    act, reach: r.reach, by: r.by, agents,
    ...(r.owner ? { account: r.owner } : {}), ...(r.organism ? { organism: r.organism.id } : {}),
    ...(r.minutes ? { minutes: r.minutes } : {}), ...(incident ? { incident } : {}),
  });
}

/** Tell each owner the node's stop holds, in their own account feed. Never in the way of the stop. */
async function tellOwners(deps: StopAllDeps, caller: StopCaller, owners: string[], action: string): Promise<void> {
  for (const owner of owners) {
    try {
      await recordOperatorAction(deps.storage, deps.config, {
        operatorGhii: ownerGhiiOf(caller.principal), actorGaii: caller.principal, ownerOf: `${owner}@${deps.config.nodeId}`,
        area: 'agents', action, subject: 'every agent',
      });
    } catch (err) { logger.warn('agent stop: an owner could not be told', { owner, error: String(err) }); }
  }
}

/** Stop a reach, list what a stop would hold, or run a drill. */
export async function stopReach(deps: StopAllDeps, caller: StopCaller, input: StopAllInput): Promise<StopAllOutcome> {
  const { storage } = deps;
  const { reach, mode } = input;
  const admitted = await admit(deps, caller, reach, input.organismId, false);
  if (!admitted.ok) return admitted;
  let minutes: number | undefined;
  if (mode === 'drill') {
    // The end of a drill starts agents again, so a stopped agent starts no drill.
    const stopped = await stoppedCaller(deps, caller.principal);
    if (stopped) return stopped;
    const m = drillMinutes(input);
    if (typeof m !== 'number') return m;
    minutes = m;
  }

  const t0 = Date.now();
  const at = new Date(t0).toISOString();
  const until = minutes ? new Date(t0 + minutes * 60_000).toISOString() : undefined;
  const asAgent = caller.inPerson ? undefined : caller.principal;
  const organism = admitted.organism;
  const state = stopStateNow();

  let survey: StopSurvey;
  if (reach === 'place') survey = await surveyPlace(deps, organism!);
  else if (reach === 'node') survey = await surveyAgents(deps, await nodeAgents(storage), { caller: asAgent, includeRequired: input.includeRequired });
  else survey = await surveyAgents(deps, await loadOwnerAgents(storage, caller.owner), { caller: asAgent });
  const tSurvey = Date.now();

  const base: Omit<StopReport, 'timing' | 'log'> = {
    kind: mode, reach, at, by: caller.principal,
    ...(reach === 'own' ? { owner: caller.owner } : {}),
    ...(organism ? { organism: { id: organism.id, name: organism.name } } : {}),
    ...(minutes ? { minutes, until } : {}),
    ...reportBody(survey),
  };
  const heldOwners = [...new Set(survey.agents.filter(a => a.would === 'stop').map(a => a.owner))].filter(o => o !== caller.owner);
  const logOf = (incident: string | null, operatorLog: boolean, told: number): StopReport['log'] =>
    ({ incident, operator_log: operatorLog, owners_told: told, siem: siemState() });

  // ── The dry run: the list, recorded, and nothing else. ──
  if (mode === 'dry_run') {
    const report: StopReport = { ...base, timing: { survey_ms: tSurvey - t0, stop_ms: null, total_ms: Date.now() - t0 }, log: logOf(null, reach === 'node', 0) };
    const id = await writeStopReport(deps, report);
    if (reach === 'node') {
      recordOperatorNodeAct({ operatorGhii: ownerGhiiOf(caller.principal), actorGaii: caller.principal, area: 'agents', action: 'stop-dry-run', meta: { agents: survey.totals.would_stop, ...(id ? { incident: id } : {}) } });
    }
    siemEvent('dry_run', report, survey.totals.would_stop, id);
    emitChange('security');
    return { ok: true, changed: false, incident_id: id, report: { ...report, log: { ...report.log, incident: id } } };
  }

  // ── What is in force on this reach now. A second stop changes nothing; a drill does not start over a stop. ──
  const prior: ReachStop | null = reach === 'node' ? state.node : reach === 'place' ? state.places[organism!.id] ?? null : state.owners[caller.owner] ?? null;
  if (prior && mode === 'drill') {
    return refuse(409, 'STOP_IN_FORCE', `This is already stopped since ${prior.at}${prior.until ? ' for a test stop' : ''}. Start it again first, then run the test stop.`);
  }

  // ── Own reach: each agent's own record, through the one implementation of a stop. ──
  let ownList: string[] = [];
  if (reach === 'own') {
    for (const row of survey.agents) {
      if (row.would === 'already_stopped') {
        // An agent a usage watch step holds is stopped for the owner too, so it stays stopped after the step.
        const held = await storage.getAgent(row.gaii);
        if (!held || !ownStopped(held) || stopIsOwners(held)) continue;
      } else if (row.would !== 'stop') continue;
      const out = await setAgentStopped(deps, caller.owner, caller.principal, row.gaii, true);
      if (out.ok && (out.changed || out.tookOver)) ownList.push(row.gaii);
      else if (!out.ok) logger.warn('agent stop: an agent of a stop-all was not stopped', { gaii: row.gaii, code: out.code });
    }
    const before = (prior as OwnStop | null)?.agents ?? [];
    if (ownList.length === 0 && (prior && !prior.until || !prior)) {
      // Nothing new was stopped: every agent was stopped already (or the account has none).
      const report: StopReport = { ...base, timing: { survey_ms: tSurvey - t0, stop_ms: Date.now() - tSurvey, total_ms: Date.now() - t0 }, log: logOf(prior?.incident ?? null, false, 0) };
      return { ok: true, changed: false, incident_id: prior?.incident ?? null, report };
    }
    ownList = [...new Set([...before, ...ownList])];
  } else if (prior && !prior.until) {
    const report: StopReport = { ...base, timing: { survey_ms: tSurvey - t0, stop_ms: 0, total_ms: Date.now() - t0 }, log: logOf(prior.incident, reach === 'node', 0) };
    return { ok: true, changed: false, incident_id: prior.incident, report };
  }

  // ── The state: from this write on, no start point lets a held agent start work on this process. ──
  const except = reach === 'node' ? survey.agents.filter(a => a.would === 'required' || a.would === 'caller').map(a => a.gaii) : [];
  const stop: ReachStop = { at, by: caller.principal, incident: '', ...(until ? { until } : {}) };
  const write = (incident: string) => changeStopState(deps, cur => {
    const s = { ...stop, incident };
    if (reach === 'node') return { ...cur, node: { ...s, except } satisfies NodeStop };
    if (reach === 'place') return { ...cur, places: { ...cur.places, [organism!.id]: s } };
    return { ...cur, owners: { ...cur.owners, [caller.owner]: { ...s, agents: ownList } satisfies OwnStop } };
  });
  await write('');
  if (reach === 'node') {
    const tunnel = nodeContext().tunnel;
    for (const a of survey.agents) if (a.would === 'stop' && a.connected) tunnel?.setStopped(a.gaii, true);
  }
  const tStop = Date.now();

  // ── The record: the incident, the operator's log, the owners, the SIEM event. ──
  const told = reach === 'node' ? heldOwners.length : 0;
  const report: StopReport = { ...base, timing: { survey_ms: tSurvey - t0, stop_ms: tStop - tSurvey, total_ms: tStop - t0 }, log: logOf(null, reach === 'node', told) };
  const id = await writeStopReport(deps, report);
  if (id) await write(id);
  if (prior?.incident) await endStopReport(deps, prior.incident, { at, by: caller.principal, how: 'replaced', released_tasks: 0, started_agents: 0, ms: 0 });
  if (reach === 'node') {
    recordOperatorNodeAct({
      operatorGhii: ownerGhiiOf(caller.principal), actorGaii: caller.principal, area: 'agents', action: mode === 'drill' ? 'stop-drill' : 'stop-all',
      meta: { agents: survey.totals.would_stop, owners: survey.totals.owners, ...(minutes ? { minutes } : {}), ...(id ? { incident: id } : {}) },
    });
    void tellOwners(deps, caller, heldOwners, mode === 'drill' ? 'stop-drill' : 'stop-all');
  }
  siemEvent(mode, report, survey.totals.would_stop, id);
  logger.info('Agents stopped on a reach', { event: 'agent.stop-all', reach, mode, by: caller.principal, agents: survey.totals.would_stop, incident: id, ...(organism ? { organism: organism.id } : {}) });
  emitChange('agents');
  emitChange('security');
  return { ok: true, changed: true, incident_id: id, report: { ...report, log: { ...report.log, incident: id } } };
}

export interface StartOutcomeOk { ok: true; changed: boolean; reach: StopReach; started_agents: number; released_tasks: number; incident_id: string | null }
export type StartOutcome = StartOutcomeOk | StopAllRefusal;

/**
 * Start a reach again. `how` 'asked': a caller asks for it, on the admission of the stop, and never an
 * agent that is stopped itself. 'drill_end': the node ends a drill at its agreed time (./stop-drill.ts);
 * `caller` is then who started the drill and approved its end.
 */
export async function startReach(
  deps: StopAllDeps, caller: StopCaller, input: { reach: StopReach; organismId?: string }, how: 'asked' | 'drill_end' = 'asked',
): Promise<StartOutcome> {
  const { storage } = deps;
  const { reach } = input;
  if (how === 'asked') {
    const stopped = await stoppedCaller(deps, caller.principal);
    if (stopped) return stopped;
    const admitted = await admit(deps, caller, reach, input.organismId, true);
    if (!admitted.ok) return admitted;
  }
  const t0 = Date.now();
  const key = reach === 'place' ? input.organismId ?? '' : caller.owner;

  // Take the stop out of the state first, on its version: of two processes or two presses, one
  // finds it and does the start, and the other finds nothing and changes nothing.
  let taken: ReachStop | NodeStop | OwnStop | null = null;
  await changeStopState(deps, cur => {
    taken = reach === 'node' ? cur.node : reach === 'place' ? cur.places[key] ?? null : cur.owners[key] ?? null;
    if (!taken) return UNCHANGED;
    if (reach === 'node') return { ...cur, node: null };
    const without = (map: Record<string, ReachStop>) => Object.fromEntries(Object.entries(map).filter(([k]) => k !== key));
    if (reach === 'place') return { ...cur, places: without(cur.places) };
    return { ...cur, owners: without(cur.owners) as Record<string, OwnStop> };
  });
  const prior = taken as ReachStop | NodeStop | OwnStop | null;
  if (!prior) return { ok: true, changed: false, reach, started_agents: 0, released_tasks: 0, incident_id: null };

  let started = 0;
  let released = 0;
  if (reach === 'own') {
    for (const gaii of (prior as OwnStop).agents) {
      const agent = await storage.getAgent(gaii);
      if (!agent || !ownStopped(agent)) continue;   // removed, or the person started it one by one meanwhile
      if (await leaveToStopStep(deps, gaii)) continue;   // a usage watch step holds it still, and its end starts it
      const out = await setAgentStopped(deps, caller.owner, caller.principal, gaii, false, how === 'drill_end' ? { asNode: true } : {});
      if (out.ok && out.changed) { started++; released += out.released; }
      else if (!out.ok) logger.warn('agent stop: an agent of a stop-all was not started', { gaii, code: out.code });
    }
  } else if (reach === 'node') {
    const except = new Set((prior as NodeStop).except);
    for (const agent of await nodeAgents(storage)) {
      if (except.has(agent.gaii) || ownStopped(agent)) continue;   // never held, or stopped by its own record: that stop stays
      try { released += await wakeStartedAgent(deps, agent, prior.at); started++; }
      catch (err) { logger.warn('agent stop: an agent was not woken after the node\'s stop ended', { gaii: agent.gaii, error: String(err) }); }
    }
    recordOperatorNodeAct({
      operatorGhii: ownerGhiiOf(caller.principal), actorGaii: caller.principal, area: 'agents', action: how === 'drill_end' ? 'stop-drill-end' : 'start-all',
      meta: { agents: started, ...(prior.incident ? { incident: prior.incident } : {}) },
    });
  }
  const by = how === 'drill_end' ? `node (the drill's end, approved by ${prior.by})` : caller.principal;
  await endStopReport(deps, prior.incident, { at: new Date().toISOString(), by, how: how === 'drill_end' ? how : caller.inPerson ? 'person' : 'agent', released_tasks: released, started_agents: started, ms: Date.now() - t0 });
  siemEmit('stop', {
    act: how === 'drill_end' ? 'drill_end' : 'start', reach, by, agents: started,
    ...(reach === 'own' ? { account: localAccountName(key) } : {}), ...(reach === 'place' ? { organism: key } : {}),
    ...(prior.incident ? { incident: prior.incident } : {}),
  });
  logger.info('Agents started on a reach', { event: 'agent.start-all', reach, how, by, agents: started, released, incident: prior.incident });
  emitChange('agents');
  emitChange('security');
  return { ok: true, changed: true, reach, started_agents: started, released_tasks: released, incident_id: prior.incident || null };
}
