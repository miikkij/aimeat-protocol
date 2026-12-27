/**
 * @file src/services/agent-record/stop-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What "stopped" means for an agent, as the pure rules every enforcement site reads.
 *   No storage and no socket here, so the tunnel, the webhook dispatcher, the scheduler and the
 *   routes can all import it without importing each other.
 *
 *   A STOPPED AGENT STARTS NO NEW WORK, AND FINISHES WHAT IT HAS. Ruled by Jouni on 2026-10-11:
 *   work that is running finishes; scheduled runs are skipped while it is stopped; tasks and
 *   messages the owner gives it wait and are handled after it is started. Its key and its
 *   permissions are untouched, so a start is one write and no enrolment.
 *
 *   WHY "DO NOT WAKE" IS THE RULE, AND NOT ONLY "DO NOT START". A queued task is pushed to the
 *   agent's runtime so it can plan it, and planning is a model call. `taskStart: 'confirm'` holds a
 *   task's status and still wakes the agent for exactly that reason. So a stopped agent is held in
 *   two places: the start decision (services/agent/task-rules.ts, reason `stopped`) keeps the status
 *   honest, and the wake channels listed here keep the runtime asleep.
 *
 *   WHAT STILL REACHES A STOPPED AGENT: a cancelled task (it must be able to stop work it is
 *   doing), updates to work in flight, a changed crew definition, and management asks (enrolment,
 *   the crew menu, a definition check). None of those starts work.
 *
 *   THREE REACHES, ONE QUESTION (2026-12-05). An agent is stopped when its own record says so
 *   (`stoppedAt`, written one agent at a time or for every agent of an owner), or when the node's
 *   stop holds: ONE state for the whole node, which the operator sets only while
 *   `agents.operator_stop_all` is on. A shared place (organism) has ONE state of its own, which holds
 *   the agents' work in that place only. Both states are kept in one record
 *   (services/agent/stop-state.ts) and bound here per process, so `isStopped` and `placeStopOf` stay
 *   synchronous for the hot paths. The agents the operator requires (`agents.operator_services`,
 *   `required: true`) are left running by the node's stop unless the operator names them too; the
 *   state lists the ones it left (`except`).
 *
 *   EVERY POINT WHERE WORK CAN START, and what it reads. A new start point is added to this list
 *   and to STOP_POINTS, which the dry run walks (services/agent/internal/stop-survey.ts):
 *     1. a task's start decision: task-rules.ts decideTaskStart, asked by task-write.ts, task/start-op.ts
 *        and the release of a start (stop.ts) → isStopped;
 *     2. a scheduled run: schedule/agent-task.ts → isStopped, the run is skipped;
 *     3. a wake down the connector socket: connect-tunnel/manager.ts deliverEvent, connect-tunnel/push.ts
 *        (backlog, workspace.record), connect-tunnel/recheck.ts → the socket's `stopped`, which is
 *        isStopped of the record; a record of a stopped place wakes nobody (placeStopOf);
 *     4. a wake over the agent's webhook: webhook-dispatcher.ts → isStopped;
 *     5. a v2 message or task: agent-messages/v2-messaging.ts, agent/v2-tasks-ops.ts → isStopped;
 *     6. a workflow step: workflow/internal/engine-reachability.ts, engine-inspector.ts → isStopped; a
 *        workflow that rows of a stopped place would start does not start (engine-triggers.ts,
 *        placeStopOf);
 *     7. a goal's work: goals/internal/goals-agents.ts (offer, assign, the coordinator's wake) → isStopped; a
 *        goal whose workplace is a stopped place gives agents nothing (goals-advance.ts, placeStopOf);
 *     8. a crew's trial run: crews/ops.ts → isStopped;
 *     9. the agent's own reads of new work: routes/agent-tasks/create-read.ts, routes/agent-messages.ts,
 *        routes/agent-integration.ts, routes/prompts-agent-handbook.ts, and the MCP tools
 *        aimeat_message_inbox and aimeat_task_list (agent/own-work-reads.ts) → isStopped;
 *    10. a write into a shared place: place/namespace-access.ts placeStopRefusal → placeStopOf,
 *        refused with PLACE_AGENTS_STOPPED for every caller that is not a person signed in. An incoming
 *        webhook decides as its owner in person and so asks placeStopRefusal itself, for a row space
 *        (workspace-rows/row-service.ts authorizeReceiver) and a record space (receivers/receive.ts
 *        runRecords). On a company booking, the visitor's confirmation and the owner's decision in
 *        person land, and an agent's decision is refused (decided 2026-12-13). The share of a completed
 *        task's result into the agent's workplace (agent/workplace.ts shareFinishedWork) asks
 *        placeStopOf too and leaves the result private.
 * @structure isStopped · ownStopped · stopIsOwners · stoppedView · nodeStopFor · placeStopOf · bindStopState ·
 *   stopStateNow · STOP_POINTS · isWakeDelivery · isWakeWebhookEvent
 * @usage if (conn.stopped && isWakeDelivery(evt.kind)) return;
 * @version-history
 *   2026-12-24 — A comment only: a stop holds until the reach is started again (security review, item 50.5c).
 *   2026-12-23 — stopIsOwners: whether a stop is the owner's or a usage watch step's (security review
 *     portion 49, C2).
 *   2026-12-20 — `agent.message` (an inbound agent message, ./message-push.ts) is a wake delivery: a
 *     stopped agent's socket does not take it, and the message waits for the backlog after a start.
 *   2026-12-16 — A comment only: point 10 names the workplace share of a completed task's result
 *     (security review portion 19, F-fa772c5099).
 *   2026-12-15 — A comment only: point 9 names the two MCP tools that read the agent's own new work
 *     (services/agent/own-work-reads.ts, portion 15 coherence C3).
 *   2026-12-13 — A comment only: point 10 names the incoming webhook's two code paths that ask the place stop,
 *     and the company booking it keeps (F-2bbf6fb531, decided 2026-12-13). Round 2: only the visitor's
 *     confirmation and the owner's decision in person; an agent's decision on a booking is refused.
 *   v2.0.0 — 2026-12-05 — The node's stop and a shared place's stop: one state each, bound per process;
 *     isStopped answers for the agent's own field and the node's stop; stoppedView names the reach;
 *     the list of start points (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 *   v1.0.0 — 2026-10-11 — Initial (wish-pys-yt-agentti-agentille-pys-ytetty-tila-ja-k-ynnistys-uudel).
 */
import type { AgentRecord } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';

/** One stop of a reach wider than one agent: who, when, the report, and for a real drill its end. */
export interface ReachStop {
  at: string;
  /** The principal that stopped it. */
  by: string;
  /** The incident record that reports this stop (services/agent/stop-report.ts). */
  incident: string;
  /** A real drill: when the node restores. Absent: it holds until the reach is started again. */
  until?: string;
}
/** The node's stop. `except`: the required operator service agents it left running. */
export interface NodeStop extends ReachStop { except: string[] }
/** An owner's stop-all in force: the agents it stopped, which a start by the person starts again. */
export interface OwnStop extends ReachStop { agents: string[] }

/** The one record: the node's stop, each stopped place by organism id, each owner's stop-all by account name. */
export interface StopState {
  node: NodeStop | null;
  places: Record<string, ReachStop>;
  owners: Record<string, OwnStop>;
}

export const NO_STOPS: StopState = Object.freeze({ node: null, places: Object.freeze({}), owners: Object.freeze({}) }) as StopState;

// process-local: every process binds the same record at boot and again on each `agent-stop` change
// event (services/agent/stop-state.ts), so each answers from the state as last written.
let bound: StopState = NO_STOPS;

/** Bind the state as stored. Called by services/agent/stop-state.ts only. */
export function bindStopState(next: StopState): void { bound = next; }
export function stopStateNow(): StopState { return bound; }

type StopAgent = Pick<AgentRecord, 'stoppedAt'> & { gaii?: string };

/** The node's stop, when it holds this agent. An agent the stop left running (a required service) is not held. */
export function nodeStopFor(agent: { gaii?: string } | null | undefined): NodeStop | null {
  const node = bound.node;
  if (!node || !agent) return null;
  return agent.gaii && node.except.includes(agent.gaii) ? null : node;
}

/** The stop of one shared place, or null. */
export function placeStopOf(organismId: string | null | undefined): ReachStop | null {
  return organismId ? bound.places[organismId] ?? null : null;
}

/** Stopped by its own record: one agent at a time, or by its owner's stop-all. */
export function ownStopped(agent: Pick<AgentRecord, 'stoppedAt'> | null | undefined): boolean {
  return !!agent?.stoppedAt;
}

/**
 * Whether the stop on this agent's record is its owner's own: the person, their stop-all, or another of
 * their agents. Any other stopper is a stop step of the usage watch (services/usage-watch/steps.ts), whose
 * end starts the agent again. A stop with no name is from before the name was kept, and counts as the owner's.
 */
export function stopIsOwners(agent: Pick<AgentRecord, 'owner' | 'stoppedBy'>): boolean {
  return !agent.stoppedBy || localAccountName(ownerGhiiOf(agent.stoppedBy)) === agent.owner;
}

/** Does this agent start no new work now: its own record, or the node's stop. */
export function isStopped(agent: StopAgent | null | undefined): boolean {
  return !!agent?.stoppedAt || nodeStopFor(agent) !== null;
}

/** The fields every list and answer shows for it. `stopped_reach`: 'agent' for its own record, 'node' for the node's stop. */
export function stoppedView(agent: Pick<AgentRecord, 'stoppedAt' | 'stoppedBy'> & { gaii?: string }): {
  stopped: boolean; stopped_at: string | null; stopped_by: string | null; stopped_reach: 'agent' | 'node' | null;
} {
  if (agent.stoppedAt) return { stopped: true, stopped_at: agent.stoppedAt, stopped_by: agent.stoppedBy ?? null, stopped_reach: 'agent' };
  const node = nodeStopFor(agent);
  if (node) return { stopped: true, stopped_at: node.at, stopped_by: node.by, stopped_reach: 'node' };
  return { stopped: false, stopped_at: null, stopped_by: null, stopped_reach: null };
}

/**
 * The points where work can start, by the id the dry run and the report name them with. One line
 * each in the header above says which code reads the stop there.
 */
export const STOP_POINTS = [
  'task_start', 'schedule', 'socket_wake', 'webhook_wake', 'v2', 'workflow', 'goal', 'crew_trial', 'own_reads', 'place_write',
] as const;
export type StopPoint = typeof STOP_POINTS[number];

/**
 * The tunnel deliveries that hand an agent NEW work or wake it to look for some: a task, a direct
 * message, a v2 turn or task, a record of a space it watches. Everything else passes.
 */
const WAKE_DELIVERY_KINDS: ReadonlySet<string> = new Set([
  'task_assigned', 'dm.inbound', 'v2.message', 'v2.task.assigned', 'workspace.record', 'agent.message',
]);
export function isWakeDelivery(kind: string): boolean {
  return WAKE_DELIVERY_KINDS.has(kind);
}

/** The webhook events that do the same over an agent's webhook. `task.updated` and `task.paused` are about work in flight. */
const WAKE_WEBHOOK_EVENTS: ReadonlySet<string> = new Set(['task.queued', 'task.approved', 'message.inbound']);
export function isWakeWebhookEvent(event: string): boolean {
  return WAKE_WEBHOOK_EVENTS.has(event);
}
