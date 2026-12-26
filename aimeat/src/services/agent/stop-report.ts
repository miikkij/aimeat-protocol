/**
 * @file src/services/agent/stop-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The report of a stop of agents and of a drill, kept as an incident record in the
 *   node's incident store (services/security-incident.ts), so the operator's Security page, the
 *   incident tools and the SIEM export read it where they read every other incident.
 *
 *   TWO INCIDENT TYPES. `agent_misuse`: agents were stopped for real, on any reach (code STOP_ALL).
 *   It stays open until they are started again, and then closes with what the start released.
 *   `agent_drill`: a dry run (code DRY_RUN, recorded resolved: it stopped nothing) or a real drill
 *   (code DRILL, open until its agreed time ends and the node restores).
 *
 *   WHAT THE REPORT SAYS: what stopped (the agents, and each point where work can start with what it
 *   held), how fast (the time from the request to the moment no held agent starts new work), and
 *   what the log holds (the incident, the operator's action log, how many owners were told, and
 *   whether the SIEM export sent the event). The agents the operator requires are named apart, with
 *   whether the stop left them running.
 *
 *   HOW IT GOES STALE. Dry runs pile up, so each reach keeps its newest DRY_RUNS_KEPT and the older
 *   ones are removed when a new one is written. An account's stops of its own agents pile up the same
 *   way, in the node-wide incident store the operator reads: each account keeps its newest
 *   CLOSED_OWN_STOPS_KEPT CLOSED ones, and the older are removed when a start closes one (decision of
 *   2026-12-16). An open stop report, a real drill, and the stops of a place and of the node stay until
 *   the operator deletes them on the Security page.
 * @structure StopReport · StopReach · StopKind · CLOSED_OWN_STOPS_KEPT · reportSource · writeStopReport · endStopReport ·
 *   listStopReports · siemState
 * @usage const id = await writeStopReport({ storage, config }, report);
 * @version-history
 *   2026-12-24 — `ended.how` is `agent` when an agent started the reach again (security review, item 50.5c;
 *     Jouni, 2026-12-24).
 *   2026-12-23 — A report is closed on the incident as it is stored then, so one deleted meanwhile does not
 *     come back (security review portion 45, F-e19c5d2fbd).
 *   2026-12-16 — endStopReport keeps the newest CLOSED_OWN_STOPS_KEPT (20) closed own-account stop reports
 *     per account and removes the older (Lifecycle Central decision
 *     decision-closed-own-account-stop-reports-are-kept-to-the-newest-20-pe, F-e92eec9eec, security review
 *     portion 20). Open reports and the place's and node's stops are unchanged.
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import {
  recordSecurityIncident, listSecurityIncidents, findSecurityIncident, changeSecurityIncident, deleteSecurityIncident,
  securityIncidentsOfType, type SecurityIncidentValue,
} from '../security-incident.js';
import { UNCHANGED } from '../record-cas.js';
import { siemHasTarget, siemSendsKind } from '../node-admin/siem-export.js';
import { logger } from '../../utils/logger.js';
import type { StopSurvey, SurveyPoint } from './internal/stop-survey.js';

export type StopReach = 'own' | 'place' | 'node';
export type StopKind = 'stop' | 'dry_run' | 'drill';

export const STOP_INCIDENT_TYPES = ['agent_misuse', 'agent_drill'] as const;
const DRY_RUNS_KEPT = 10;
/** The closed reports of an account's stop of its own agents kept per account (decision of 2026-12-16). */
export const CLOSED_OWN_STOPS_KEPT = 20;
/** The most agent names one report lists; its counts are whole. */
const NAMES_MAX = 200;

export interface StopReport {
  kind: StopKind;
  reach: StopReach;
  at: string;
  by: string;
  /** Own reach: the account whose agents these are. */
  owner?: string;
  /** Place reach: the shared place. */
  organism?: { id: string; name: string };
  /** A real drill: the agreed time, and when the node restores. */
  minutes?: number;
  until?: string;
  agents: StopSurvey['totals'];
  /** The agents the stop holds (a dry run: would hold), by name and account. */
  stopped: Array<{ name: string; owner: string }>;
  /** The agents the operator requires, named apart: the service, and whether this stop holds them. */
  required: Array<{ name: string; owner: string; service: string; stopped: boolean }>;
  /** The asking agent, which a stop asked by an agent leaves running. */
  kept: string[];
  points: SurveyPoint[];
  /** How fast. `stop_ms`: from the request to the moment no held agent starts new work; null for a dry run. */
  timing: { survey_ms: number; stop_ms: number | null; total_ms: number };
  /** What the log holds. */
  log: { incident: string | null; operator_log: boolean; owners_told: number; siem: 'sent' | 'not_configured' | 'kind_off' };
  /** How it ended: a person's or an agent's start, the drill's agreed end, or a later stop that replaced it. */
  ended?: { at: string; by: string; how: 'person' | 'agent' | 'drill_end' | 'replaced'; released_tasks: number; started_agents: number; ms: number };
}

export interface ReportDeps { storage: Storage; config: AimeatConfig }

/** The incident's `source`: the reach, a fixed word the Security page says in the reader's language. */
export function reportSource(reach: StopReach): string {
  return `agent-stop-${reach}`;
}

/** What a report is about within its reach: the account (own), the place's id (place), nothing for the node. */
const aboutOf = (r: Pick<StopReport, 'reach' | 'owner' | 'organism'>): string => r.reach === 'own' ? r.owner ?? '' : r.reach === 'place' ? r.organism?.id ?? '' : '';

/** Whether the SIEM export sends the `stop` kind now. */
export function siemState(): StopReport['log']['siem'] {
  if (!siemHasTarget()) return 'not_configured';
  return siemSendsKind('stop') ? 'sent' : 'kind_off';
}

const TYPE: Record<StopKind, typeof STOP_INCIDENT_TYPES[number]> = { stop: 'agent_misuse', dry_run: 'agent_drill', drill: 'agent_drill' };
const CODE: Record<StopKind, string> = { stop: 'STOP_ALL', dry_run: 'DRY_RUN', drill: 'DRILL' };

function sentence(r: StopReport): string {
  const where = r.reach === 'node' ? 'every agent on this node' : r.reach === 'place' ? `the agents' work in ${r.organism?.name ?? 'a shared place'}` : `every agent of ${r.owner ?? 'an account'}`;
  const n = r.agents.would_stop;
  if (r.kind === 'dry_run') return `Dry run: a stop of ${where} would hold ${n} agent${n === 1 ? '' : 's'}. Nothing was stopped.`;
  if (r.kind === 'drill') return `Drill: ${where} stopped for ${r.minutes} min (${n} agent${n === 1 ? '' : 's'}), and the node starts them again at ${r.until}.`;
  return `${r.by} stopped ${where} (${n} agent${n === 1 ? '' : 's'}). They start no new work until they are started again.`;
}

/** Build the report's lists from a survey. */
export function reportBody(survey: StopSurvey): Pick<StopReport, 'agents' | 'stopped' | 'required' | 'kept' | 'points'> {
  return {
    agents: survey.totals,
    stopped: survey.agents.filter(a => a.would === 'stop').slice(0, NAMES_MAX).map(a => ({ name: a.display_name, owner: a.owner })),
    required: survey.agents.filter(a => a.service).map(a => ({ name: a.display_name, owner: a.owner, service: a.service ?? '', stopped: a.would === 'stop' })),
    kept: survey.agents.filter(a => a.would === 'caller').map(a => a.display_name),
    points: survey.points,
  };
}

/** Record a report as an incident. Returns the incident id, or null when it could not be recorded. */
export async function writeStopReport(deps: ReportDeps, report: StopReport): Promise<string | null> {
  const out = await recordSecurityIncident(deps.storage, deps.config, {
    type: TYPE[report.kind], code: CODE[report.kind], actorGhii: report.by, detail: sentence(report), source: reportSource(report.reach),
    status: report.kind === 'dry_run' ? 'resolved' : 'open',
    // What the Security page's own sentence for the type names: how many agents, and whose or where
    // (the account, the place's name, or this node).
    params: {
      agents: String(report.agents.would_stop),
      name: report.reach === 'own' ? report.owner ?? '' : report.reach === 'place' ? report.organism?.name ?? '' : deps.config.nodeId,
      ...(report.minutes ? { minutes: String(report.minutes) } : {}),
    },
    report: { ...report, log: { ...report.log } } as unknown as Record<string, unknown>,
  });
  if (!out.recorded) return null;
  if (report.kind === 'dry_run') await pruneDryRuns(deps, report).catch(err => logger.warn('agent stop: old dry runs could not be removed', { error: String(err) }));
  return out.id;
}

async function patchReport(deps: ReportDeps, id: string, change: (r: StopReport) => StopReport, resolve: boolean): Promise<StopReport | null> {
  const rec = await findSecurityIncident(deps.storage, deps.config, id);
  if (!rec) return null;
  const now = new Date().toISOString();
  const written = await changeSecurityIncident(deps.storage, rec, cur => (!cur.report ? UNCHANGED : {
    ...cur, report: change(cur.report as unknown as StopReport) as unknown as Record<string, unknown>,
    ...(resolve ? { status: 'resolved', resolvedAt: now } : {}),
  }));
  return (written?.report as unknown as StopReport | undefined) ?? null;
}

/** Close a stop's or a drill's incident with how it ended. */
export async function endStopReport(deps: ReportDeps, id: string, ended: NonNullable<StopReport['ended']>): Promise<StopReport | null> {
  if (!id) return null;
  let closed: StopReport | null;
  try { closed = await patchReport(deps, id, r => ({ ...r, ended }), true); }
  catch (err) { logger.warn('agent stop: the report could not be closed', { id, error: String(err) }); return null; }
  if (closed?.kind === 'stop' && closed.reach === 'own') {
    await pruneClosedOwnStops(deps, closed).catch(err => logger.warn('agent stop: old closed stop reports could not be removed', { error: String(err) }));
  }
  return closed;
}

export interface StoredStopReport { id: string; status: string; created_at: string; report: StopReport }

/** Is this incident a report of `reach` about `about` (an account name, a place's id; nothing for the node). */
function isReportOf(i: SecurityIncidentValue, reach: StopReach, about: string): boolean {
  if (!(STOP_INCIDENT_TYPES as readonly string[]).includes(i.type) || !i.report || i.source !== reportSource(reach)) return false;
  return aboutOf(i.report as unknown as StopReport) === about;
}

/** The reports of one reach about one account or place (the node: about nothing), newest first. */
export async function listStopReports(deps: ReportDeps, match: { reach: StopReach; about?: string }, limit = 10): Promise<StoredStopReport[]> {
  const { items } = await listSecurityIncidents(deps.storage, deps.config);
  return items
    .filter(i => isReportOf(i, match.reach, match.about ?? ''))
    .slice(0, limit)
    // The record names itself in the report's log section, so a reader of the report finds the incident.
    .map(i => {
      const report = i.report as unknown as StopReport;
      return { id: i.id, status: i.status, created_at: i.createdAt, report: { ...report, log: { ...report.log, incident: i.id } } };
    });
}

/**
 * Keep the newest CLOSED_OWN_STOPS_KEPT closed reports of an account's stop of its own agents. Every
 * record of the type is read (securityIncidentsOfType), so a report older than the list's window is
 * found too. An open report, a drill, and a stop of a place or of the node are never removed here.
 */
async function pruneClosedOwnStops(deps: ReportDeps, report: StopReport): Promise<void> {
  const records = await securityIncidentsOfType(deps.storage, deps.config, TYPE.stop);
  const old = records.map(r => r.value as SecurityIncidentValue)
    .filter(i => i.code === CODE.stop && i.status === 'resolved' && isReportOf(i, 'own', aboutOf(report)))
    .slice(CLOSED_OWN_STOPS_KEPT);
  for (const i of old) await deleteSecurityIncident(deps.storage, deps.config, i.id);
}

async function pruneDryRuns(deps: ReportDeps, report: StopReport): Promise<void> {
  const { items } = await listSecurityIncidents(deps.storage, deps.config);
  const old = items.filter(i => i.code === 'DRY_RUN' && isReportOf(i, report.reach, aboutOf(report))).slice(DRY_RUNS_KEPT);
  for (const i of old) await deleteSecurityIncident(deps.storage, deps.config, i.id);
}
