/**
 * @file src/services/agent/internal/stop-survey.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stop of one reach holds, read from every point where work can start
 *   (STOP_POINTS in ./stop-rules.ts): the list a dry run answers, and the "what stopped" part of the
 *   report of a real stop and a drill. It reads and changes nothing.
 *
 *   THREE REACHES. `own`: every agent of one account. `node`: every agent on the node. `place`: the
 *   agents' work in one shared place (organism): the agents that can write there, the workflows its
 *   rows start and the goals that work there. For each agent the survey says what a stop of that
 *   reach does to it (`would`): `stop`, `already_stopped`, `required` (an agent the operator
 *   requires, which the owner cannot stop and the node's stop leaves running unless the operator
 *   names them too), or `caller` (the agent that asks, which a stop-all asked by an agent leaves
 *   running so that the person still has an AI to talk to).
 *
 *   SIZE. One query per agent for its tasks and one per account for its workflows and goals. The
 *   lists in the answer are capped (ITEMS_MAX each); the counts are whole.
 * @structure surveyAgents(deps, agents, opts) · surveyPlace(deps, organism) · nodeAgents(storage) · StopSurvey · SurveyAgent · SurveyPoint
 * @usage const survey = await surveyAgents({ storage, config }, await loadOwnerAgents(storage, owner), { caller: principal });
 * @version-history
 *   2026-12-29 — The holder of a computer's connection is left out (security reading of consumer accounts phase 9).
 *   v1.0.1 — 2026-12-06 — nodeAgents reads the node's agents a page at a time; a member's agents come
 *     through loadOwnerAgents.
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import type { Storage, AgentRecord, OrganismRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { parseGAII, ownerGhiiOf, localAccountName } from '../../../utils/gaii.js';
import { nodeContext } from '../../node/context.js';
import { requiredServiceOf } from '../../operator-services-record/required.js';
import { entriesNow, isRequired } from '../../operator-services-record/entries.js';
import { listWorkflows } from '../../workflow/store.js';
import { readEventTriggers } from '../../workflow/lifecycle.js';
import { globToRegExp } from '../../workflow/signal-eval.js';
import { listGoals } from '../../goals/goals-store.js';
import { goalSettled, workSettled } from '../../goals/goals-types.js';
import { logger } from '../../../utils/logger.js';
import { isStopped, STOP_POINTS, type StopPoint } from '../../agent-record/stop-rules.js';
import { loadOwnerAgents } from '../../owner-scope/owner-identity.js';
import { withoutAnchors } from '../../agent-record/anchor.js';

export interface SurveyDeps { storage: Storage; config: AimeatConfig }

/** How many agents one page holds (the most storage.listAgentsPage gives). */
const AGENT_PAGE = 500;

/** Every agent of the node, read a page at a time (storage.listAgentsPage), never as one table read. */
export async function nodeAgents(storage: Storage): Promise<AgentRecord[]> {
  const out: AgentRecord[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await storage.listAgentsPage({ ...(after ? { after } : {}), limit: AGENT_PAGE });
    out.push(...page);
    const last = page.at(-1);
    if (page.length < AGENT_PAGE || !last) return out;
    after = last.gaii;
  }
}

/** The most items one point lists; its `count` is whole. */
const ITEMS_MAX = 25;

export interface SurveyAgent {
  gaii: string;
  name: string;
  display_name: string;
  /** The account the agent acts for. */
  owner: string;
  stopped_now: boolean;
  /** What a stop of this reach does to it. */
  would: 'stop' | 'already_stopped' | 'required' | 'caller';
  /** For `required`: the operator service that requires it. */
  service?: string;
  /** A connector socket is open now. */
  connected: boolean;
  /** It is woken over a webhook. */
  webhook: boolean;
  queued_tasks: number;
  active_tasks: number;
}

/**
 * One thing a point holds. `name` and `detail` read as one English line for an AI and the log; the
 * other fields are the same facts apart, so a page says them in the reader's language.
 */
export interface SurveyItem {
  name: string;
  detail?: string;
  /** The account it belongs to, when the reach spans several. */
  account?: string;
  /** task_start: the agent's waiting and running tasks. goal: its open works for agents. */
  waiting?: number;
  running?: number;
  open?: number;
  /** schedule, workflow: the agent or agents it is for. schedule: its next run. */
  agents?: string[];
  next_run?: string | null;
}

export interface SurveyPoint {
  point: StopPoint;
  /** How many things this point holds for the reach now (what `items` lists, uncapped). */
  count: number;
  /** One line for an AI and the log, in English; the pages say it from `point` and `count`. */
  what: string;
  items: SurveyItem[];
}

export interface StopSurvey {
  agents: SurveyAgent[];
  totals: { agents: number; would_stop: number; already_stopped: number; required: number; kept: number; owners: number };
  points: SurveyPoint[];
}

const capped = <T,>(all: T[]): T[] => all.slice(0, ITEMS_MAX);

/** Is this agent one the operator requires. Asked only for an agent whose name is a required entry's id. */
async function requiredName(deps: SurveyDeps, gaii: string): Promise<string | null> {
  const parsed = parseGAII(gaii);
  if (!parsed) return null;
  if (!entriesNow(deps.config).some(e => e.id === parsed.agent && isRequired(e) && e.enabled)) return null;
  const r = await requiredServiceOf(deps.storage, deps.config, gaii);
  return r ? r.entry.display_name : null;
}

/**
 * The survey of a set of agents: an owner's, or every agent on the node. `caller`: the asking
 * agent, left running. `includeRequired`: the node's stop names the required agents too.
 */
export async function surveyAgents(
  deps: SurveyDeps, agents: AgentRecord[], opts: { caller?: string; includeRequired?: boolean } = {},
): Promise<StopSurvey> {
  const { storage, config } = deps;
  const tunnel = nodeContext().tunnel;
  const rows: SurveyAgent[] = [];
  for (const a of agents) {
    const service = await requiredName(deps, a.gaii);
    const [queued, active] = await Promise.all([
      storage.listAgentTasks(a.gaii, { status: 'queued', perPage: 1 }).then(r => r.total),
      storage.listAgentTasks(a.gaii, { status: 'active', perPage: 1 }).then(r => r.total),
    ]);
    const stoppedNow = isStopped(a);
    rows.push({
      gaii: a.gaii, name: a.name, display_name: a.displayName ?? a.name, owner: localAccountName(ownerGhiiOf(a.gaii)),
      stopped_now: stoppedNow,
      would: service && !opts.includeRequired ? 'required' : a.gaii === opts.caller ? 'caller' : stoppedNow ? 'already_stopped' : 'stop',
      ...(service ? { service } : {}),
      connected: !!tunnel?.isConnected(a.gaii),
      webhook: !!(a.webhookEnabled && a.webhookUrl),
      queued_tasks: queued, active_tasks: active,
    });
  }
  const held = rows.filter(r => r.would === 'stop');
  const heldGaiis = new Set(held.map(r => r.gaii));
  const owners = [...new Set(held.map(r => r.owner))];

  // 2. Scheduled runs that name a held agent: each is skipped at its time.
  const jobs = (await storage.listScheduledJobs({ type: 'agent_task', enabled: true }))
    .filter(j => j.agentGaii && heldGaiis.has(j.agentGaii));

  // 6 and 7. Saved workflows with a step for a held agent, and goals with open work for agents, per account.
  const workflows: SurveyItem[] = [];
  const goals: SurveyItem[] = [];
  for (const owner of owners) {
    const ownerGhii = `${owner}@${config.nodeId}`;
    const names = new Set(held.filter(r => r.owner === owner).map(r => parseGAII(r.gaii)?.agent ?? r.name));
    try {
      for (const wf of await listWorkflows(storage, ownerGhii)) {
        const stepAgents = wf.steps.flatMap(s => s.agent === undefined ? [] : Array.isArray(s.agent) ? s.agent : [s.agent]);
        const hit = stepAgents.filter(n => names.has(n));
        if (hit.length) workflows.push({ name: wf.id, agents: [...new Set(hit)], ...(owners.length > 1 ? { account: owner } : {}), detail: `${owners.length > 1 ? `${owner}: ` : ''}steps for ${[...new Set(hit)].join(', ')}; trigger ${wf.trigger?.kind ?? 'manual'}` });
      }
      for (const g of await listGoals({ storage }, ownerGhii)) {
        if (goalSettled(g.status) || g.status === 'proposed') continue;
        const open = g.works.filter(w => w.kind === 'agent' && w.runner !== 'model' && !workSettled(w.status));
        if (open.length) goals.push({ name: g.title, open: open.length, ...(owners.length > 1 ? { account: owner } : {}), detail: `${owners.length > 1 ? `${owner}: ` : ''}${open.length} open work${open.length === 1 ? '' : 's'} for agents` });
      }
    } catch (err) {
      logger.warn('agent stop survey: an account\'s workflows or goals could not be read', { owner, error: String(err) });
    }
  }

  const queuedTotal = held.reduce((n, r) => n + r.queued_tasks, 0);
  const activeTotal = held.reduce((n, r) => n + r.active_tasks, 0);
  const sockets = held.filter(r => r.connected);
  const webhooks = held.filter(r => r.webhook);
  const by: Record<StopPoint, SurveyPoint> = {
    task_start: { point: 'task_start', count: queuedTotal,
      what: `${queuedTotal} waiting task${queuedTotal === 1 ? '' : 's'} would not start, and no new task would. ${activeTotal} running task${activeTotal === 1 ? '' : 's'} would finish.`,
      items: capped(held.filter(r => r.queued_tasks + r.active_tasks > 0).map(r => ({ name: r.display_name, waiting: r.queued_tasks, running: r.active_tasks, ...(owners.length > 1 ? { account: r.owner } : {}), detail: `${r.queued_tasks} waiting, ${r.active_tasks} running` }))) },
    schedule: { point: 'schedule', count: jobs.length,
      what: `${jobs.length} schedule${jobs.length === 1 ? '' : 's'} would skip ${jobs.length === 1 ? 'its' : 'their'} runs. A skipped run is not run later.`,
      items: capped(jobs.map(j => ({ name: j.displayName ?? j.name, agents: j.agentName ? [j.agentName] : [], next_run: j.nextRunAt ?? null, detail: `${j.agentName ?? ''}${j.nextRunAt ? `; next run ${j.nextRunAt}` : ''}` }))) },
    socket_wake: { point: 'socket_wake', count: sockets.length,
      what: `${sockets.length} connected agent${sockets.length === 1 ? '' : 's'} would get no new work down ${sockets.length === 1 ? 'its' : 'their'} connection.`,
      items: capped(sockets.map(r => ({ name: r.display_name, ...(owners.length > 1 ? { account: r.owner } : {}) }))) },
    webhook_wake: { point: 'webhook_wake', count: webhooks.length,
      what: `${webhooks.length} agent${webhooks.length === 1 ? '' : 's'} would get no new work over ${webhooks.length === 1 ? 'its' : 'their'} webhook.`,
      items: capped(webhooks.map(r => ({ name: r.display_name, ...(owners.length > 1 ? { account: r.owner } : {}) }))) },
    v2: { point: 'v2', count: held.length,
      what: 'A message or a task sent to these agents in the newer agent protocol would wait.', items: [] },
    workflow: { point: 'workflow', count: workflows.length,
      what: `${workflows.length} saved workflow${workflows.length === 1 ? '' : 's'} would find ${workflows.length === 1 ? 'its' : 'their'} agent steps not reachable.`,
      items: capped(workflows) },
    goal: { point: 'goal', count: goals.length,
      what: `${goals.length} goal${goals.length === 1 ? '' : 's'} would give ${goals.length === 1 ? 'its' : 'their'} open work to no agent.`,
      items: capped(goals) },
    crew_trial: { point: 'crew_trial', count: held.length, what: 'A trial run of a crew on these agents would be refused.', items: [] },
    own_reads: { point: 'own_reads', count: held.length, what: 'These agents would read no new task and no new message when they ask for them.', items: [] },
    place_write: { point: 'place_write', count: 0, what: 'Not part of this reach: a stop of agents does not close a shared place.', items: [] },
  };
  return {
    agents: rows,
    totals: {
      agents: rows.length, would_stop: held.length, already_stopped: rows.filter(r => r.would === 'already_stopped').length,
      required: rows.filter(r => r.would === 'required').length, kept: rows.filter(r => r.would === 'caller').length, owners: owners.length,
    },
    points: STOP_POINTS.map(p => by[p]),
  };
}

/**
 * The survey of one shared place: the agents that can write there (the ones attached to it and the
 * agents of its active members), the workflows its rows start, and the goals that work there. No
 * agent is stopped by this reach: `would` is `stop` for an agent whose writes there would be refused.
 */
export async function surveyPlace(deps: SurveyDeps, organism: OrganismRecord): Promise<StopSurvey> {
  const { storage, config } = deps;
  const tunnel = nodeContext().tunnel;
  const members = await storage.listMembers(organism.id, { status: 'active' });
  const seen = new Set<string>();
  const rows: SurveyAgent[] = [];
  const add = (a: AgentRecord) => {
    if (seen.has(a.gaii)) return;
    seen.add(a.gaii);
    rows.push({
      gaii: a.gaii, name: a.name, display_name: a.displayName ?? a.name, owner: localAccountName(ownerGhiiOf(a.gaii)),
      stopped_now: isStopped(a), would: 'stop', connected: !!tunnel?.isConnected(a.gaii), webhook: !!(a.webhookEnabled && a.webhookUrl),
      queued_tasks: 0, active_tasks: 0,
    });
  };
  for (const gaii of organism.agentGaiis ?? []) {
    const a = await storage.getAgent(gaii);
    if (a) add(a);
  }
  const memberNames = members.map(m => localAccountName(m.ghii));
  for (const name of memberNames) for (const a of withoutAnchors(await loadOwnerAgents(storage, name))) add(a);

  const triggers = (await readEventTriggers(storage, config.nodeId))
    .filter(t => t.on === 'workspace.rows' && !!t.match.organism && globToRegExp(t.match.organism).test(organism.id));
  const goals: SurveyItem[] = [];
  for (const name of memberNames) {
    try {
      for (const g of await listGoals({ storage }, `${name}@${config.nodeId}`)) {
        if (goalSettled(g.status) || g.status === 'proposed' || g.workplace?.organismId !== organism.id) continue;
        const open = g.works.filter(w => w.kind === 'agent' && w.runner !== 'model' && !workSettled(w.status));
        goals.push({ name: g.title, open: open.length, account: name, detail: `${name}: ${open.length} open work${open.length === 1 ? '' : 's'} for agents` });
      }
    } catch (err) {
      logger.warn('agent stop survey: a member\'s goals could not be read', { member: name, error: String(err) });
    }
  }
  const sockets = rows.filter(r => r.connected);
  const none = (point: StopPoint): SurveyPoint => ({ point, count: 0, what: 'Not part of this reach: the agents go on working everywhere else.', items: [] });
  const by: Record<StopPoint, SurveyPoint> = {
    place_write: { point: 'place_write', count: rows.length,
      what: `${rows.length} agent${rows.length === 1 ? '' : 's'} of ${memberNames.length} member${memberNames.length === 1 ? '' : 's'} can write in this place. Each write would be refused until a lead starts the work again. People write as before.`,
      items: capped(rows.map(r => ({ name: r.display_name, account: r.owner }))) },
    socket_wake: { point: 'socket_wake', count: sockets.length,
      what: `${sockets.length} connected agent${sockets.length === 1 ? '' : 's'} would not be woken by a new record in this place.`,
      items: capped(sockets.map(r => ({ name: r.display_name, account: r.owner }))) },
    workflow: { point: 'workflow', count: triggers.length,
      what: `${triggers.length} workflow${triggers.length === 1 ? '' : 's'} that rows written in this place start would not start.`,
      items: capped(triggers.map(t => ({ name: t.workflowId, account: localAccountName(t.ownerGhii), detail: `${localAccountName(t.ownerGhii)}; workspace ${t.match.workspace ?? '*'}` }))) },
    goal: { point: 'goal', count: goals.length,
      what: `${goals.length} goal${goals.length === 1 ? '' : 's'} that work${goals.length === 1 ? 's' : ''} in this place would give agents nothing.`,
      items: capped(goals) },
    task_start: none('task_start'), schedule: none('schedule'), webhook_wake: none('webhook_wake'), v2: none('v2'),
    crew_trial: none('crew_trial'), own_reads: none('own_reads'),
  };
  return {
    agents: rows,
    totals: { agents: rows.length, would_stop: rows.length, already_stopped: 0, required: 0, kept: 0, owners: memberNames.length },
    points: STOP_POINTS.map(p => by[p]),
  };
}
