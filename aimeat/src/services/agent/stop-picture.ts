/**
 * @file src/services/agent/stop-picture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What is stopped now, as a person reads it. Two reads behind GET /v1/agent-stop and
 *   GET /v1/admin/agent-stop, which the three page sections fetch.
 *
 *   THE OWNER'S PICTURE (ownStopPicture): whether the operator may stop every agent on this node
 *   (`operator_stop_all`, shown to every owner: ruling of 2026-12-05), whether the node's stop holds
 *   now, the person's own agents with what stops each, their stop-all in force, the shared places
 *   they belong to with each place's stop, and the newest reports: their own, and for a place they
 *   lead, the place's.
 *
 *   THE OPERATOR'S PICTURE (nodeStopPicture): the setting, the node's stop, how many agents run and
 *   how many of them the operator requires, how many places and accounts have a stop of their own
 *   in force (counts only: whose they are is not the operator's to read here), and the newest
 *   reports of the node's reach.
 * @structure ownStopPicture(deps, caller) · nodeStopPicture(deps)
 * @usage res.json(success(config.nodeId, await ownStopPicture({ storage, config }, caller)));
 * @version-history
 *   v1.0.2 — 2026-12-29 — The person's own list and its numbers leave out the holder of a computer's connection.
 *   v1.0.1 — 2026-12-06 — The node's agents are read a page at a time (nodeAgents), an account's through loadOwnerAgents.
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import { parseGAII } from '../../utils/gaii.js';
import { requiredServiceOf } from '../operator-services-record/required.js';
import { entriesNow, isRequired } from '../operator-services-record/entries.js';
import { withoutAnchors } from '../agent-record/anchor.js';
import { isStopped, stoppedView, stopStateNow, type ReachStop } from '../agent-record/stop-rules.js';
import { listStopReports, type StoredStopReport } from './stop-report.js';
import type { StopAllDeps, StopCaller } from './stop-all.js';
import { nodeAgents } from './internal/stop-survey.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';

const REPORTS_SHOWN = 5;

const reachView = (s: ReachStop | null | undefined) => s
  ? { stopped: true, at: s.at, by: s.by, drill: !!s.until, until: s.until ?? null, incident: s.incident || null }
  : { stopped: false, at: null, by: null, drill: false, until: null, incident: null };

async function requiredService(deps: StopAllDeps, gaii: string): Promise<string | null> {
  const parsed = parseGAII(gaii);
  if (!parsed || !entriesNow(deps.config).some(e => e.id === parsed.agent && isRequired(e) && e.enabled)) return null;
  return (await requiredServiceOf(deps.storage, deps.config, gaii))?.entry.display_name ?? null;
}

export interface OwnStopPicture {
  /** The operator may stop every agent on this node. Every owner reads it. */
  operator_stop_all: boolean;
  node: ReturnType<typeof reachView>;
  own: {
    in_force: (ReturnType<typeof reachView> & { agents: number }) | null;
    running: number;
    stopped: number;
    agents: Array<{ name: string; display_name: string; gaii: string; stopped: boolean; stopped_at: string | null; stopped_by: string | null;
      stopped_reach: 'agent' | 'node' | null; by_stop_all: boolean; required_service: string | null }>;
  };
  places: Array<{ organism_id: string; name: string; lead: boolean } & ReturnType<typeof reachView> & { reports: StoredStopReport[] }>;
  reports: StoredStopReport[];
}

export async function ownStopPicture(deps: StopAllDeps, caller: Pick<StopCaller, 'owner'>): Promise<OwnStopPicture> {
  const { storage, config } = deps;
  const state = stopStateNow();
  const mine = state.owners[caller.owner] ?? null;
  const agents = withoutAnchors(await loadOwnerAgents(storage, caller.owner));
  const rows = [];
  for (const a of agents) {
    rows.push({
      name: a.name, display_name: a.displayName ?? a.name, gaii: a.gaii, ...stoppedView(a),
      by_stop_all: !!mine?.agents.includes(a.gaii) && !!a.stoppedAt,
      required_service: await requiredService(deps, a.gaii),
    });
  }
  const memberships = (await storage.listMembershipsByGhii(caller.owner)).filter(m => m.status === 'active');
  const places = [];
  for (const m of memberships) {
    const organism = await storage.getOrganism(m.organismId);
    if (!organism) continue;
    const lead = m.role === 'creator' || m.role === 'admin';
    places.push({
      organism_id: organism.id, name: organism.name, lead, ...reachView(state.places[organism.id]),
      // A place's reports name its members' agents: they are for its leads.
      reports: lead ? await listStopReports(deps, { reach: 'place', about: organism.id }, 3) : [],
    });
  }
  return {
    operator_stop_all: config.operatorStopAll === true,
    node: reachView(state.node),
    own: {
      in_force: mine ? { ...reachView(mine), agents: agents.filter(a => mine.agents.includes(a.gaii)).length } : null,
      running: agents.filter(a => !isStopped(a)).length,
      stopped: agents.filter(a => isStopped(a)).length,
      agents: rows,
    },
    places,
    reports: await listStopReports(deps, { reach: 'own', about: caller.owner }, REPORTS_SHOWN),
  };
}

export interface NodeStopPicture {
  operator_stop_all: boolean;
  node: ReturnType<typeof reachView> & { left_running: number };
  agents: { total: number; running: number; stopped: number; required: number; owners: number };
  /** How many places and accounts hold a stop of their own now. */
  places_stopped: number;
  accounts_stopped: number;
  reports: StoredStopReport[];
}

export async function nodeStopPicture(deps: StopAllDeps): Promise<NodeStopPicture> {
  const { storage, config } = deps;
  const state = stopStateNow();
  const agents = await nodeAgents(storage);
  let required = 0;
  for (const a of agents) if (await requiredService(deps, a.gaii)) required++;
  return {
    operator_stop_all: config.operatorStopAll === true,
    node: { ...reachView(state.node), left_running: state.node?.except.length ?? 0 },
    agents: {
      total: agents.length, running: agents.filter(a => !isStopped(a)).length, stopped: agents.filter(a => isStopped(a)).length,
      required, owners: new Set(agents.map(a => a.owner)).size,
    },
    places_stopped: Object.keys(state.places).length,
    accounts_stopped: Object.keys(state.owners).length,
    reports: await listStopReports(deps, { reach: 'node' }, REPORTS_SHOWN),
  };
}
