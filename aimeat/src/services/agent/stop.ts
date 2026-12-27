/**
 * @file src/services/agent/stop.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Stop an agent, and start it again. One implementation behind
 *   POST /v1/agents/:name/stop, POST /v1/agents/:name/start, aimeat_agent_stop and
 *   aimeat_agent_start.
 *
 *   WHAT A STOP WRITES: `stoppedAt` and `stoppedBy` on the agent's record, and the same fact on the
 *   agent's live tunnel identity, so the next delivery is already held. Nothing else: no key is
 *   revoked, no task is changed, no schedule is switched off. What stopped means is read from that
 *   one field at every place work can start (./agent-stop-rules.ts names them).
 *
 *   WHAT A START DOES, in this order, because a runtime woken before its tasks are released would
 *   find them waiting:
 *     1. clears the two fields;
 *     2. takes each task that waits in `queued` back through the start decision
 *        (agent-task-rules.ts decideTaskStart). One that would have started on its own, had the
 *        agent not been stopped, starts now, with the same 'started' event. One that waits for the
 *        owner's OK for another reason goes on waiting;
 *     3. sends ONE backlog down the agent's connector socket: the released tasks as running, the
 *        tasks that still wait, and the unread messages. One frame, so the runtime is woken once.
 *        A released task gets no delivery frame of its own;
 *     4. sends the direct messages that arrived during the stop, one `dm.inbound` each, because a
 *        direct message is in no backlog (sendHeldDirectMessages says why);
 *     5. for an agent that is reached by webhook, which has no backlog, sends the events that were
 *        held: the released tasks, the tasks that still wait, and the unread messages.
 *   Scheduled runs that were skipped are NOT run: a week of hourly runs must not arrive in one
 *   minute. The schedule's next run happens at its time.
 *
 *   WHO. The owner, or another agent of the same owner holding `agent:write`, the permission that
 *   can change the agent anyway. Never the agent itself: an agent that could start itself would
 *   make the stop a request, and one that stops itself has a simpler way, which is to do nothing.
 *
 *   IDEMPOTENT. Stopping a stopped agent and starting a running one answer ok and change nothing,
 *   so a person or an AI that presses twice is not told it failed.
 *
 *   TWO HOLDERS. A stop step of the usage watch (services/usage-watch/steps.ts) and the agent's owner can
 *   stop the same agent. `stoppedBy` names who holds it: an owner's stop during a step takes the record
 *   over, so the step's end starts nothing the owner stopped, and the end of the owner's stop-all leaves
 *   the agent to a step that holds it still (leaveToStopStep).
 * @structure setAgentStopped(deps, callerOwner, callerPrincipal, identifier, stop) · releaseWaitingTasks() ·
 *   leaveToStopStep() · sendHeldDirectMessages() · sendHeldWebhookEvents() · agentIsStopped()
 * @usage
 *   const out = await setAgentStopped({ storage, config }, req.auth!.owner, principal, name, true);
 * @version-history
 *   2026-12-26 — An unlisted agent hidden from the caller's account is not found (known/agent.ts knownAgent).
 *   2026-12-24 — An agent that is not stopped starts also an agent a stop-all or a drill holds; one that is
 *     stopped is refused AGENT_STOPPED (security review, item 50.5c; Jouni, 2026-12-24).
 *   2026-12-23 — A step's end starts the agent only while the step still holds the stop, and an owner's stop
 *     written while it starts stops it again (change-prover, security review portion 49).
 *   2026-12-23 — An operators' stop step stops a required operator service's agent too; the owner is refused
 *     as before (security review portion 49, F-ea911e54c5).
 *   2026-12-23 — The owner's own stop of an agent a usage watch step holds is remembered, and stays after
 *     the step ends (security review portion 49, C2).
 *   2026-12-16 — The held direct messages are sent through services/message-record/dm-inbound.ts, the one
 *     dm.inbound builder (security review portion 21, remark 3). Same payload.
 *   2026-12-16 — releaseWaitingTasks starts a task only while it is still queued and unchanged since the
 *     list (storage updateAgentTaskIf), so a task the owner started or ended meanwhile gets no second
 *     start (security review portion 19, C3).
 *   2026-11-26 — A required operator service's agent is not stopped by the person or their other agents
 *     (requiredAgentFence, 403 OPERATOR_SERVICE_REQUIRED); a start stays open.
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.2.1 — 2026-10-28 — releaseWaitingTasks decides on the agent record as it is: the node no longer
 *     narrows an agent holding `*` by itself (Jouni, 2026-10-28).
 *   v1.2.0 — 2026-10-18 — releaseWaitingTasks reads the agent through startFactsOf
 *     (services/scope-auto-narrow.ts): a `*` agent whose record is ready is narrowed first.
 *   v1.1.0 — 2026-10-11 — Two defects a live fleet measured the day this shipped. A direct message
 *     that arrived during the stop was never delivered after the start: it is sent now. A start
 *     woke a runtime twice, by a frame per released task and then by the backlog: the backlog alone
 *     carries the released tasks now.
 *   v1.0.0 — 2026-10-11 — Initial (wish-pys-yt-agentti-agentille-pys-ytetty-tila-ja-k-ynnistys-uudel).
 */
import { randomUUID } from 'node:crypto';
import type { AgentRecord, AgentTaskRecord } from '../../storage/interface.js';
import { resolveAgentTarget, requiredAgentFence, type AgentWriteDeps, type AgentWriteRefusal } from './profile-write.js';
import { knownAgent } from '../known/agent.js';
import { decideTaskStart, autoStartEvent, TASK_MOVES_FROM } from './task-rules.js';
import { readAgentDmInbox } from './dm-reads.js';
import { emitDmInbound } from '../message-record/dm-inbound.js';
import { recordTaskStarted } from '../activity/activity-recorder.js';
import { nodeContext } from '../node/context.js';
import { emitChange } from '../event-bus.js';
import { isStopped, ownStopped, stopIsOwners, stopStateNow } from '../agent-record/stop-rules.js';
import { stopperOf, stopStepOn } from '../usage-watch-record/steps-store.js';
import { createWebhookDispatcher } from '../webhook-dispatcher.js';
import { logger } from '../../utils/logger.js';

/**
 * Is this agent stopped, for a caller on a hot read path. The agent's live tunnel identity knows
 * without a query; an agent with no socket here is read from its record.
 */
export async function agentIsStopped(storage: AgentWriteDeps['storage'], gaii: string): Promise<boolean> {
  const live = nodeContext().tunnel?.stoppedOf(gaii);
  if (live !== undefined) return live;
  return isStopped(await storage.getAgent(gaii));
}

export type AgentStopOutcome =
  /** `tookOver`: a usage watch step held the agent stopped, and the stop is its owner's own now. */
  | { ok: true; agent: AgentRecord; changed: boolean; released: number; tookOver?: true }
  | AgentWriteRefusal;

/**
 * The queued tasks of an agent that has just been started go back through the start decision.
 * Returns how many started. A task that fails to update is logged and left queued: the owner can
 * still start it by hand, and the rest must not wait for it.
 */
export async function releaseWaitingTasks(deps: AgentWriteDeps, agent: AgentRecord): Promise<AgentTaskRecord[]> {
  const { storage } = deps;
  const { tasks } = await storage.listAgentTasks(agent.gaii, { status: TASK_MOVES_FROM.release[0] });
  const started: AgentTaskRecord[] = [];
  for (const task of tasks) {
    const decision = decideTaskStart(agent, { policy: task.startPolicy, todos: task.todos });
    if (!decision.startsNow) continue;
    const now = new Date().toISOString();
    try {
      // Only a task still queued as listed: one the owner started, declined or changed meanwhile is
      // left as it is (storage updateAgentTaskIf).
      const updated = await storage.updateAgentTaskIf(task.id, { status: TASK_MOVES_FROM.release, updatedAt: task.updatedAt },
        { status: 'active', lastEventAt: now, updatedAt: now });
      if (!updated) continue;
      await storage.appendTaskEvent({
        id: randomUUID(), taskId: task.id, type: 'started', timestamp: now,
        ...autoStartEvent(decision, ' when the agent was started'),
      });
      await recordTaskStarted(storage, agent.gaii);
      // No delivery of its own: the one backlog that follows the release lists it as running. A
      // frame per task beside that backlog woke a runtime twice for one start.
      started.push(updated);
    } catch (err) {
      logger.warn('agent-stop: a waiting task could not be started', { gaii: agent.gaii, taskId: task.id, error: String(err) });
    }
  }
  if (started.length) emitChange('agent-tasks');
  return started;
}

/**
 * What a webhook-driven agent missed while it was stopped, sent when it is started. A connector
 * socket gets a backlog and a polling runtime reads its own lists; a webhook is told once, so the
 * held events are sent now, in the shapes their own call sites send them (agent-task-write.ts,
 * task-start-op.ts, agent-message-send.ts). Best effort, as every webhook is.
 */
async function sendHeldWebhookEvents(deps: AgentWriteDeps, agent: AgentRecord, started: AgentTaskRecord[]): Promise<void> {
  if (!agent.webhookUrl || !agent.webhookEnabled) return;
  const { dispatchWebhookEvent } = createWebhookDispatcher(deps);
  const now = new Date().toISOString();
  for (const t of started) {
    void dispatchWebhookEvent(agent.gaii, 'task.approved', {
      task_id: t.id, title: t.title, status: 'active', todo_count: t.todos?.length ?? 0,
      pending_todo_count: (t.todos ?? []).filter(todo => todo.status === 'pending').length, approved_at: now,
    });
  }
  const [{ tasks: waiting }, messages] = await Promise.all([
    deps.storage.listAgentTasks(agent.gaii, { status: 'queued' }),
    deps.storage.listPendingMessages(agent.gaii),
  ]);
  for (const t of waiting) {
    void dispatchWebhookEvent(agent.gaii, 'task.queued', {
      task_id: t.id, title: t.title, description: t.description ?? '', has_todos: (t.todos?.length ?? 0) > 0,
      todo_count: t.todos?.length ?? 0, scope_summary: [], created_at: t.createdAt, auto_activated: false,
    });
  }
  for (const m of messages) {
    void dispatchWebhookEvent(agent.gaii, 'message.inbound', {
      message_id: m.id, thread_id: m.threadId, linked_task_id: m.linkedTaskId ?? null, preview: m.content.substring(0, 200),
      has_proposed_task: !!(m.metadata?.proposedTask), has_prompt_answer: !!(m.metadata?.promptAnswer), created_at: m.createdAt,
    });
  }
}

/** The most direct messages one start sends again. More than this have piled up only on an agent stopped for a long time; the rest stay readable with aimeat_dm_inbox. */
const HELD_DM_LIMIT = 100;

/**
 * The direct messages that arrived while the agent was stopped, sent down its connector socket now.
 *
 * A DIRECT MESSAGE IS NOT PART OF A BACKLOG. It wakes an agent with one `dm.inbound` delivery when
 * it arrives, and nothing lists it again; an agent that was offline reads `aimeat_dm_inbox` when it
 * wants to. So a stop that held that one delivery has to send it at the start, or the message is
 * never heard. Measured on a live fleet on 2026-10-11: an always-on agent answered a new message in
 * 9.8 s after its start and never answered the one that had waited.
 *
 * "While it was stopped" is `createdAt` at or after the stop, read from the agent's own inbox
 * (agent-dm-reads.ts), oldest first, with the payload a live delivery carries (message-send.ts).
 * A message from before the stop was delivered when it arrived and is not sent again.
 */
async function sendHeldDirectMessages(deps: AgentWriteDeps, agent: AgentRecord, stoppedAt: string): Promise<number> {
  const { messages } = await readAgentDmInbox(deps.storage, agent.gaii, { page: 1, perPage: HELD_DM_LIMIT });
  const held = messages.filter(m => m.createdAt >= stoppedAt).reverse();
  const sent = new Set<string>();
  for (const m of held) {
    if (sent.has(m.id)) continue;
    sent.add(m.id);
    emitDmInbound(agent.gaii, {
      id: m.id, conversationId: m.conversationId, subject: m.subject, senderGhii: m.senderGhii, body: m.body,
      attachments: m.attachments, createdAt: m.createdAt, interactiveRole: m.interactive?.role ?? null,
    });
  }
  return sent.size;
}

/**
 * What follows the end of a stop for one agent that works again: the waiting tasks go back through
 * the start decision, ONE backlog goes down its socket, and the direct messages and webhook events
 * held since `stoppedAt` are sent. Shared by the start of one agent below and by the end of the
 * node's stop (./stop-all.ts), which lifts the stop for every agent without a write per agent.
 * Returns how many waiting tasks started. An agent that is still stopped for another reason (its own
 * record, or the node's stop) is left alone: nothing is released for it.
 */
export async function wakeStartedAgent(deps: AgentWriteDeps, agent: AgentRecord, stoppedAt: string | null | undefined): Promise<number> {
  if (isStopped(agent)) return 0;
  // Release first, then ONE backlog: it lists the released tasks as running, the tasks that still
  // wait and the unread messages, so the runtime is woken once for all of them.
  const started = await releaseWaitingTasks(deps, agent);
  nodeContext().tunnel?.setStopped(agent.gaii, false);
  // Direct messages are in no backlog; the ones that arrived during the stop go out one by one.
  if (stoppedAt) {
    await sendHeldDirectMessages(deps, agent, stoppedAt).catch(err =>
      logger.warn('agent-stop: the held direct messages could not be sent', { gaii: agent.gaii, error: String(err) }));
  }
  void sendHeldWebhookEvents(deps, agent, started).catch(err =>
    logger.warn('agent-stop: the held webhook events could not be sent', { gaii: agent.gaii, error: String(err) }));
  return started.length;
}

/**
 * The owner's stop-all or drill ends for one agent: when a stop step of the usage watch holds it still,
 * the record names the step's stopper again and the agent stays stopped until the step ends. Answers
 * whether a step holds it; the caller starts it when none does.
 */
export async function leaveToStopStep(deps: AgentWriteDeps, gaii: string): Promise<boolean> {
  const step = await stopStepOn(deps.storage, deps.config.nodeId, gaii);
  if (!step) return false;
  await deps.storage.updateAgent(gaii, { stoppedBy: stopperOf(deps.config.nodeId, step.activated_by ?? 'watch') });
  // The step ended while the record was written: its end saw the owner's stop and started nothing.
  return !!await stopStepOn(deps.storage, deps.config.nodeId, gaii);
}

export async function setAgentStopped(
  deps: AgentWriteDeps, callerOwner: string, callerPrincipal: string, identifier: string, stop: boolean,
  /**
   * `asNode`: the node ends a drill whose restore was approved when the drill was started, so the
   * starter's own state decides nothing. `ifStoppedBy`: start only while the record names this
   * stopper, so the end of a stop step starts nothing somebody else stopped meanwhile.
   */
  opts: { asNode?: boolean; ifStoppedBy?: string } = {},
): Promise<AgentStopOutcome> {
  const gaii = resolveAgentTarget(deps.config, callerOwner, identifier);
  const agent = await knownAgent(deps, callerOwner, gaii);
  if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
  if (agent.owner !== callerOwner) {
    return { ok: false, code: 'ACCESS_DENIED', message: 'You can only stop and start your own agents.' };
  }
  if (callerPrincipal === gaii) {
    return { ok: false, code: 'ACCESS_DENIED',
      message: 'An agent cannot stop or start itself. Ask the owner, or another of their agents with agent:write.' };
  }

  // A required operator service's agent is stopped only by the operator; starting it stays open. A caller
  // of another account is the operators' stop step (services/usage-watch/steps.ts): every other caller of
  // this function passes a principal of the agent's own owner.
  if (stop && stopIsOwners({ owner: agent.owner, stoppedBy: callerPrincipal })) {
    const fenced = await requiredAgentFence(deps, gaii, callerPrincipal, 'stopping it');
    if (fenced) return fenced;
  }

  // AN AGENT THAT A STOP-ALL OR A DRILL HOLDS STARTS NO OTHER ONE IT HOLDS. Two stopped agents could
  // otherwise start each other and undo the stop. An agent of the owner that is not stopped may start
  // one, as it may start the whole reach (./stop-all.ts startReach).
  if (!stop && !opts.asNode && stopStateNow().owners[callerOwner]?.agents.includes(gaii)
    && isStopped(await deps.storage.getAgent(callerPrincipal))) {
    return { ok: false, code: 'AGENT_STOPPED',
      message: `${agent.displayName ?? agent.name} was stopped with every agent of this account, and you are stopped too. `
        + 'The person, or another of their agents that is not stopped, starts it.' };
  }

  // The agent's own record decides here. Under the node's stop a start still clears the agent's own
  // stop, and the answer's stopped_reach says the node's stop holds it.
  if (ownStopped(agent) === stop) {
    // A stop step of the usage watch holds the agent and its owner stops it too: the record names the
    // owner from here on, so the end of the step does not start what the owner stopped.
    if (stop && !stopIsOwners(agent) && stopIsOwners({ owner: agent.owner, stoppedBy: callerPrincipal })) {
      // Both fields: the step's end can have started the agent since it was read.
      const taken = await deps.storage.updateAgent(gaii, { stoppedAt: agent.stoppedAt ?? new Date().toISOString(), stoppedBy: callerPrincipal });
      if (!taken) return { ok: false, code: 'UPDATE_FAILED', message: 'The agent could not be stopped.' };
      nodeContext().tunnel?.setStopped(gaii, true);
      emitChange('agents');
      return { ok: true, agent: taken, changed: false, released: 0, tookOver: true };
    }
    return { ok: true, agent, changed: false, released: 0 };
  }

  if (!stop && opts.ifStoppedBy) {
    const started = await deps.storage.startAgentStoppedBy(gaii, opts.ifStoppedBy);
    if (!started) return { ok: true, agent, changed: false, released: 0 };
  }
  const updated = !stop && opts.ifStoppedBy ? await deps.storage.getAgent(gaii) : await deps.storage.updateAgent(gaii, stop
    ? { stoppedAt: new Date().toISOString(), stoppedBy: callerPrincipal }
    : { stoppedAt: null, stoppedBy: null });
  if (!updated) return { ok: false, code: 'UPDATE_FAILED', message: `The agent could not be ${stop ? 'stopped' : 'started'}.` };

  let released = 0;
  if (stop) nodeContext().tunnel?.setStopped(gaii, true);
  else released = await wakeStartedAgent(deps, updated, agent.stoppedAt);
  // An owner's stop written while this start woke the agent holds on the live connection too.
  if (!stop && opts.ifStoppedBy && (await deps.storage.getAgent(gaii))?.stoppedAt) nodeContext().tunnel?.setStopped(gaii, true);
  logger.info(stop ? 'Agent stopped' : 'Agent started', {
    event: stop ? 'agent.stopped' : 'agent.started', gaii, by: callerPrincipal, released,
  });
  emitChange('agents');
  return { ok: true, agent: updated, changed: true, released };
}
