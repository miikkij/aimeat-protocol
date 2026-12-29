/**
 * @file src/services/home/agents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the home says about a person's agents: the proposals that wait for them, the
 *   agents that do work with when each works and on which machine, and the machines themselves.
 *
 *   WHY ONE READ. The home's Agents block shows three things that live in four places: proposals
 *   (agents.proposals.*), agents with their task counts, schedules, and the connector registry.
 *   Reading them from the page would be four requests and a per-agent read of each crew definition
 *   to learn whether an agent answers messages. This is the projection the page draws, built from
 *   the same service functions the other routes call, so a row here cannot disagree with the
 *   Agents page or the connector list.
 *
 *   WHICH AGENTS ARE WORKERS. An agent the node made and a connector runs: a key-and-card agent
 *   (identityVersion 2) or one with a run mode. A chat AI the person connected is an agent too, but
 *   it works while they talk to it and belongs to the connections, not to this list. The node's own
 *   chat agent is left out for the same reason.
 *
 *   WHEN AN AGENT WORKS, in one word, decided in this order: `always` when its run mode is resident,
 *   `clock` when an enabled schedule of kind agent_task names it, `records` when its crew definition
 *   names workspace spaces it watches, `talk` when the definition listens for messages or DMs, else
 *   `ask`. The crew definition is read only for the agents that are listed, because it is one memory
 *   read each.
 *
 *   THE WHOLE LIST (`all`). The Agents page (canvas K1, 2026-12-12) lists every agent, so `all` lists
 *   every worker and every connected agent, reads each worker's definition, and adds the person's
 *   recent work across all agents and the agents whose last two tasks failed
 *   (services/home/internal/agent-work-feed.ts).
 *
 *   WHAT AN AGENT IS, in the fields the record already has, never in a kind of its own (decision
 *   decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l, ruling 2, 2026-12-13):
 *   `run_mode` (resident or spawn), `when`, the computer, `used_by_app` (nothing on this node runs
 *   it), `introduced` (it named its platform in the hello integration) and `capability` (the level
 *   of its last capability test).
 * @structure HomeWorker · WatchedSpace · WebhookView · HomeAgentsView · webhooksByPrincipal(configs) · readHomeAgents(deps, owner, limit, only?, opts?)
 * @usage const view = await readHomeAgents({ config, storage }, owner, 5);
 *        const page = await readHomeAgents({ config, storage }, owner, 0, undefined, { all: true });
 * @version-history
 *   v1.12.1 — 2026-12-29 — The holder of a listed computer's connection is that computer's, so it is not listed as
 *     a connected agent. One whose computer is not on the list stays, because the owner removes it here.
 *     A computer carries `hosted`, so the page does not tell a buyer to switch it on.
 *   v1.12.0 — 2026-12-29 — A proposal carries the schedule its approval makes and the permissions it
 *     gives (`schedule`, `holds`, `place_default`, `beyond_place`), so the home's row shows both before
 *     the press (security review portion 90).
 *   v1.11.0 — 2026-12-26 — `server_work` with `all`: the account's `ai` schedules with their newest
 *     answers (home/server-work.ts).
 *   v1.10.0 — 2026-12-26 — `latest` on a worker and a connected agent with `all`: its newest finished or
 *     failed task and what it said (home/latest-results.ts; Jouni, 2026-12-26).
 *   2026-12-25 — The chat agent's name comes from agent-record/chat-agent-name.ts, which ends an import cycle.
 *   v1.9.2 — 2026-12-21 — A connector's anchor is no worker (isWorker), so the Agents page lists it
 *     on no row of its own (services/agent-record/anchor.ts).
 *   v1.9.1 — 2026-12-20 — Each computer carries `runs_crews` (connector/registry.ts), so the new-agent
 *     page marks a computer that would never start an agent with a crew definition.
 *   v1.9.0 — 2026-12-13 — `webhook` on every worker and connected agent: the host of its webhook URL
 *     (v2 push target), how many it has and whether the node reaches them, from one read of the
 *     account's targets (wish-agentit-sivu-agentin-her-tysosoite-push-osoite-n-kyy-ja-aset).
 *   v1.8.0 — 2026-12-13 — `kind` and the person's grouping record are gone: the page shows the
 *     agent's existing facts. `run_mode`, `used_by_app`, `introduced` and `capability` on a worker;
 *     `introduced` and `capability` on a connected agent.
 *   v1.7.0 — 2026-12-12 — `kind` on every worker and connected agent, the person's own grouping
 *     (`home.agents.kinds`), and with `all`: every agent, `recent` and `failing`
 *     (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 *   v1.6.0 — 2026-12-10 — `connected`: the person's agents that are not workers, with the link to
 *     their card in Settings & Controls; `isWorker` and `agentPageHref` exported so the Overview
 *     links an agent to the page that shows it (wish-overview-open-opens-a-connected-agent-s-page).
 *   v1.5.0 — 2026-10-19 — `avatar` on a worker (services/agent-avatar.ts), one batched read for the
 *     listed workers. Proposals carry none: they are not agents yet.
 *   v1.4.0 — 2026-10-12 — `when` can be `records`, and a worker carries `watches`: the workspace
 *     spaces its definition names in `record_spaces`
 *     (wish-sopimuspohjainen-agentti-kodista-luonnos-ehdottaa-sit-ja-koh).
 *   v1.3.0 — 2026-10-11 — `apps` and `work_goes_to` on a worker: the apps that show its work and
 *     the workspace the work is shared with, read for all workers at once (services/agent-ties.ts).
 *   v1.2.0 — 2026-10-11 — `stopped` and `stopped_at` on a worker.
 *   v1.1.0 — 2026-10-10 — `hears_messages` on a worker, for the agent page's conversation.
 *   v1.0.0 — 2026-10-10 — Initial (wish-agentit-home-ruudusta-kuvaile-tilaa-ja-valitse-kone).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord, AgentV2PushConfigRecord } from '../../storage/interface.js';
import { listProposals, approvalPreviews, type ApprovalPreview } from '../agent/proposals.js';
import { listConnectors, wantedInstalls, type ConnectorView } from '../connector/registry.js';
import { readCrewState } from '../crews/def-store.js';
import { CHAT_AGENT_NAME } from '../agent-record/chat-agent-name.js';
import { nodeTimeZone } from '../display-prefs.js';
import { readAgentTies, type AgentApp, type AgentWorkplace } from '../agent/ties.js';
import { readAvatarsOrEmpty, type AvatarView } from '../agent/avatar.js';
import { logger } from '../../utils/logger.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { stoppedView } from '../agent-record/stop-rules.js';
import { publicCapabilityMap } from '../onboarding/capability-test.js';
import { readRecentWork, failingAgents, type WorkItem } from './internal/agent-work-feed.js';
import { isAnchor } from '../agent-record/anchor.js';
import { readLatestResults, type LatestResult } from './latest-results.js';
import { readServerWork, type ServerWork } from './server-work.js';

/** How many of the person's newest tasks the whole list reads for `recent` and `failing`. */
const RECENT_WORK = 60;

export type WorksWhen = 'ask' | 'clock' | 'talk' | 'always' | 'records';

/** One workspace space a crew definition names in `record_spaces`; `space` is the namespace. */
export interface WatchedSpace { organism_id: string; ws: string; space: string }

/** The last capability test in brief: its level, whether the model changed since, whether one runs. */
export interface CapabilityBrief {
  level: 'good' | 'weaknesses' | 'not_yet' | null;
  finished_at: string | null;
  stale: boolean;
  running: boolean;
}

function capabilityBrief(a: AgentRecord): CapabilityBrief | null {
  const map = publicCapabilityMap(a);
  return map ? { level: map.level ?? null, finished_at: map.finishedAt ?? null, stale: map.stale, running: map.running } : null;
}

export interface HomeWorker {
  name: string;
  display_name: string;
  /** How its computer runs it: `resident` (always on) or `spawn` (started when work arrives); null when unset. */
  run_mode: string | null;
  /** Nothing on this node runs it (no run mode, schedule, crew definition or computer): a key an app uses. */
  used_by_app: boolean;
  /** It named its platform in the hello integration. */
  introduced: boolean;
  /** Its last capability test; null when it has taken none. */
  capability: CapabilityBrief | null;
  /** The agent's picture (services/agent/avatar.ts), null when it has none. */
  avatar: AvatarView | null;
  description: string;
  when: WorksWhen;
  /**
   * The workspace spaces whose published records give it work, as its crew definition names them.
   * Empty when it names none; null when the definition was not read (as for `hears_messages`).
   */
  watches: WatchedSpace[] | null;
  /**
   * Whether its crew definition wakes on a message or a DM: true or false when the definition was
   * read, null when it was not read (the list skips it for a clock or resident agent) or the agent
   * has no definition on this node.
   */
  hears_messages: boolean | null;
  /** The schedule that makes it `clock`: its cron and the zone the cron's hour belongs to. */
  schedule: { id: string; cron: string; timezone: string; next_run_at: string | null } | null;
  /** The machine it lives on, or the one it waits for; null when the node does not know. */
  connector: { id: string; name: string | null; online: boolean } | null;
  /** False while it has no key yet: approved, and waiting for a machine to take it. */
  has_key: boolean;
  /** True while the owner has stopped it: it starts no new work, and what it is given waits. */
  stopped: boolean;
  stopped_at: string | null;
  /** What stops it: its own record ('agent') or the node's stop ('node'); null when it runs. */
  stopped_reach: 'agent' | 'node' | null;
  queued: number;
  active: number;
  /** When one of its tasks last changed, and when one last failed. */
  last_at: string | null;
  last_failed_at: string | null;
  /** The apps whose data map names this agent: the ones that show its work (services/agent/ties.ts). */
  apps: AgentApp[];
  /** The workspace its finished work is shared with; null while the work stays in its own memory. */
  work_goes_to: AgentWorkplace | null;
  /** Its webhook URL (v2 push target), when it has one: the node wakes it there. */
  webhook: WebhookView | null;
  /** With `all`: its newest finished or failed task and what it said; else null. */
  latest: LatestResult | null;
}

/**
 * An agent's webhook URLs (its v2 push targets), in one line: the host of the first, how many there
 * are, and whether the node reaches them. `fine`: the last call got an answer; `new`: nothing was
 * sent yet; `failing`: calls fail and the node still tries; `off`: every target failed ten times in
 * a row and the node stopped calling. The URL itself and every credential stay out: the page reads
 * the targets with GET /v1/agents/v2/push-config when the person opens them.
 */
export interface WebhookView {
  host: string;
  count: number;
  state: 'fine' | 'new' | 'failing' | 'off';
  last_success_at: string | null;
}

export interface HomeAgentsView {
  /**
   * What waits for the person's yes, with what the approval does: `schedule` is the five-field cron it
   * makes a schedule of (null: none), and `holds`, `place_default` and `beyond_place` the permissions
   * it gives (agent/proposals.ts approvalPreview, as GET /v1/agents/v2/agent-proposals lists them).
   */
  proposals: Array<{
    id: string; name: string; display_name: string; purpose: string;
    proposed_by: string; by_person: boolean;
    connector: { id: string; name: string | null } | null;
    schedule: string | null;
  } & ApprovalPreview>;
  workers: HomeWorker[];
  /** How many workers the person has in all; `workers` holds the most recently active of them. */
  worker_total: number;
  /**
   * The person's other agents: the ones they connected from their own AI, most recently seen
   * first, as many as `limit`. The home's agent page does not show them; `href` is their card in
   * Settings & Controls.
   */
  connected: Array<{ name: string; display_name: string; client: string | null; last_seen: string | null; href: string; introduced: boolean; capability: CapabilityBrief | null; webhook: WebhookView | null; latest: LatestResult | null }>;
  /** How many such agents the person has in all. */
  connected_total: number;
  /** With `all`: the person's newest tasks across all agents, newest change first; else empty. */
  recent: WorkItem[];
  /** With `all`: the agents whose two newest tasks both failed; else empty. */
  failing: string[];
  /** With `all`: the AI work this server does on a clock, with each one's newest answer; else empty. */
  server_work: ServerWork[];
  connectors: Array<{
    id: string; name: string | null; online: boolean; last_seen: string;
    run_modes: string[] | null; features: string[] | null; runs_crews: boolean; agents: number; waiting: number;
    /** Set on a computer the operator runs for the account (ConnectorView.hosted). */
    hosted: ConnectorView['hosted'];
  }>;
}

/**
 * The webhook line of each principal, from the account's push targets. A target the A2A route bound
 * to one task is that task's callback, not the agent's wake address, so it is left out.
 */
export function webhooksByPrincipal(configs: AgentV2PushConfigRecord[]): Map<string, WebhookView> {
  const groups = new Map<string, AgentV2PushConfigRecord[]>();
  for (const c of configs) {
    if (c.taskId) continue;
    const list = groups.get(c.principal) ?? [];
    list.push(c);
    groups.set(c.principal, list);
  }
  const out = new Map<string, WebhookView>();
  for (const [principal, list] of groups) {
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const live = list.filter(c => !c.disabledAt);
    const success = list.map(c => c.lastSuccessAt).filter((x): x is string => !!x).sort().pop() ?? null;
    const first = list[0].url;
    const host = URL.canParse(first) ? new URL(first).host : first;
    const state: WebhookView['state'] = live.length === 0 ? 'off'
      : live.some(c => c.failCount > 0) ? 'failing'
        : live.some(c => c.lastSuccessAt) ? 'fine' : 'new';
    out.set(principal, { host, count: list.length, state, last_success_at: success });
  }
  return out;
}

/** Whether the home's agent page shows this agent: one the node made and a connector runs. */
// A connector's anchor is no worker: it holds a computer's connection and does no work (agent-record/anchor.ts).
export const isWorker = (a: AgentRecord) => a.name !== CHAT_AGENT_NAME && !isAnchor(a) && (a.identityVersion === 2 || !!a.runMode);

/**
 * The page a link to one agent opens: the home's agent page for a worker, else the agent's card in
 * Settings & Controls. The home's page lists workers only, so a connected agent sent there reads
 * "No such agent".
 */
export function agentPageHref(a: AgentRecord): string {
  const name = encodeURIComponent(a.name);
  return isWorker(a) ? `/v1/home?agent=${name}` : `/v1/profile?tab=agents&agent=${name}`;
}

/** Whether a crew definition wakes on what people write, read from its published document. */
function listensToPeople(doc: Record<string, unknown> | undefined): boolean {
  const list = doc?.listen_for;
  return Array.isArray(list) && list.some(x => x === 'messages' || x === 'dms');
}

/**
 * The spaces a crew definition watches: `record_spaces`, when the definition also listens for
 * records. The crew runtime subscribes exactly these, so "records" in `listen_for` with no space
 * named gives the agent no work, and a space named without "records" is refused by the runtime.
 */
function watchedSpaces(doc: Record<string, unknown> | undefined): WatchedSpace[] {
  const hears = doc?.listen_for;
  const list = doc?.record_spaces;
  if (!Array.isArray(hears) || !hears.includes('records') || !Array.isArray(list)) return [];
  const out: WatchedSpace[] = [];
  for (const item of list) {
    const s = (item ?? {}) as Record<string, unknown>;
    if (typeof s.organism_id === 'string' && s.organism_id && typeof s.ws === 'string' && s.ws && typeof s.space === 'string' && s.space) {
      out.push({ organism_id: s.organism_id, ws: s.ws, space: s.space });
    }
  }
  return out;
}

/**
 * `only` names one agent: `workers` then holds that agent alone (or nothing when the person has no
 * such worker), which is what the page of one agent reads.
 */
export function readHomeAgents(
  deps: { config: AimeatConfig; storage: Storage }, owner: string, limit: number, only?: string,
  opts: { all?: boolean } = {},
): Promise<HomeAgentsView> {
  // One read scope, so the agent list is read once and the connectors share it (loadOwnerAgents).
  return runInReadScope(() => readHomeAgentsNow(deps, owner, limit, only, opts.all === true && !only));
}

async function readHomeAgentsNow(
  deps: { config: AimeatConfig; storage: Storage }, owner: string, limitAsked: number, only: string | undefined,
  everything: boolean,
): Promise<HomeAgentsView> {
  const { config, storage } = deps;
  const ownerGhii = `${owner}@${config.nodeId}`;
  const [agents, proposals, connectors, wanted, counts, jobs, ties, pushTargets] = await Promise.all([
    loadOwnerAgents(storage, owner),
    listProposals(deps, owner),
    listConnectors(deps, owner),
    wantedInstalls(deps, owner),
    storage.countTasksByOwner(ownerGhii),
    storage.listScheduledJobs({ ownerScope: ownerGhii }),
    readAgentTies(deps, owner),
    storage.listAgentV2PushConfigs(owner),
  ]);
  const webhooks = webhooksByPrincipal(pushTargets);
  const limit = everything ? Number.MAX_SAFE_INTEGER : limitAsked;

  const homeOf = new Map<string, string>();
  for (const c of connectors) for (const n of c.agents) homeOf.set(n, c.id);
  const connectorOf = (name: string) => {
    const id = homeOf.get(name) ?? wanted[name];
    const c = id ? connectors.find(x => x.id === id) : undefined;
    return c ? { id: c.id, name: c.name, online: c.online } : null;
  };

  const stamp = (a: AgentRecord) => Date.parse(counts[a.gaii]?.lastTaskUpdateAt ?? '') || Date.parse(a.createdAt) || 0;
  const all = agents.filter(isWorker);
  // An agent that waits for a machine comes first: it is the one the person may have to act on.
  const waits = (a: AgentRecord) => !a.enrolledAt && !a.publicKey;
  const shown = only
    ? all.filter(a => a.name === only)
    : [...all].sort((x, y) => Number(waits(y)) - Number(waits(x)) || stamp(y) - stamp(x)).slice(0, limit);
  const avatars = await readAvatarsOrEmpty(storage, shown.map(a => a.gaii), logger.warn.bind(logger), 'readHomeAgents');

  const holders = new Set(connectors.flatMap(c => c.anchors));
  const others = agents.filter(a => a.name !== CHAT_AGENT_NAME && !isWorker(a) && !holders.has(a.name) && (!only || a.name === only));

  const zone = nodeTimeZone();
  const workers: HomeWorker[] = [];
  for (const a of shown) {
    const job = jobs.find(j => j.enabled && j.type === 'agent_task' && (j.agentGaii === a.gaii || j.agentName === a.name));
    let when: WorksWhen = 'ask';
    // The definition is one memory read per agent, so the list reads it only where `when` turns
    // on it; the page of one agent reads it always, to know whether a message would be heard.
    let hears: boolean | null = null;
    let watches: WatchedSpace[] | null = null;
    // The whole list reads every definition, to tell what wakes each agent.
    let doc: Record<string, unknown> | undefined;
    if (only || everything || (a.runMode !== 'resident' && !job)) {
      doc = (await readCrewState(storage, a)).published?.doc;
      hears = doc ? listensToPeople(doc) : null;
      watches = doc ? watchedSpaces(doc) : null;
    }
    const connector = connectorOf(a.name);
    // Only the whole list and the page of one agent read every definition, so only they can say
    // that nothing on this node runs it.
    const usedByApp = !!(only || everything) && !a.runMode && !job && !doc && !connector;
    if (a.runMode === 'resident') when = 'always';
    else if (job) when = 'clock';
    else if (watches?.length) when = 'records';
    else if (hears) when = 'talk';
    const c = counts[a.gaii];
    workers.push({
      name: a.name,
      display_name: a.displayName ?? a.name,
      run_mode: a.runMode ?? null,
      used_by_app: usedByApp,
      introduced: !!a.platform,
      capability: capabilityBrief(a),
      avatar: avatars.get(a.gaii) ?? null,
      description: a.description ?? '',
      when,
      watches,
      hears_messages: hears,
      schedule: job ? { id: job.id, cron: job.cron, timezone: job.timezone || zone, next_run_at: job.nextRunAt ?? null } : null,
      connector,
      has_key: !waits(a),
      stopped: stoppedView(a).stopped,
      stopped_at: stoppedView(a).stopped_at,
      stopped_reach: stoppedView(a).stopped_reach,
      queued: c?.queued ?? 0,
      active: c?.active ?? 0,
      last_at: c?.lastTaskUpdateAt ?? null,
      last_failed_at: c?.lastFailedAt ?? null,
      apps: ties.apps[a.name] ?? [],
      work_goes_to: ties.workplaces[a.name] ?? null,
      webhook: webhooks.get(a.gaii) ?? null,
      latest: null,
    });
  }

  const recent = everything ? await readRecentWork(storage, ownerGhii, agents, RECENT_WORK) : [];
  const latest = everything
    ? await readLatestResults(storage, ownerGhii,
      agents.filter(a => counts[a.gaii]?.lastTaskUpdateAt).sort((x, y) => stamp(y) - stamp(x)), recent, recent.length < RECENT_WORK)
    : new Map<string, LatestResult>();
  for (const w of workers) w.latest = latest.get(w.name) ?? null;

  const waiting = proposals.filter(p => p.state === 'proposed');
  const gives = await approvalPreviews(deps, owner, waiting.map(p => p.scopes));

  return {
    proposals: waiting.map((p, i) => ({
      id: p.id, name: p.name, display_name: p.display_name, purpose: p.purpose,
      proposed_by: p.proposed_by, by_person: p.proposed_by === owner,
      connector: p.install_id ? { id: p.install_id, name: p.connector_name ?? null } : null,
      schedule: p.schedule || null,
      ...gives[i],
    })),
    workers,
    worker_total: all.length,
    connected: others
      .sort((x, y) => (Date.parse(y.lastSeen) || 0) - (Date.parse(x.lastSeen) || 0))
      .slice(0, only ? undefined : limit)
      .map(a => ({
        name: a.name, display_name: a.displayName ?? a.name, client: a.mcpClient ?? a.platform ?? null,
        last_seen: a.lastSeen || null, href: agentPageHref(a),
        introduced: !!a.platform, capability: capabilityBrief(a),
        webhook: webhooks.get(a.gaii) ?? null,
        latest: latest.get(a.name) ?? null,
      })),
    connected_total: others.length,
    recent,
    failing: failingAgents(recent),
    server_work: everything ? await readServerWork(storage, ownerGhii, jobs) : [],
    connectors: connectors.map(c => ({
      id: c.id, name: c.name, online: c.online, last_seen: c.last_seen,
      run_modes: c.run_modes, features: c.features, runs_crews: c.runs_crews, agents: c.agents.length, waiting: c.waiting.length, hosted: c.hosted,
    })),
  };
}
