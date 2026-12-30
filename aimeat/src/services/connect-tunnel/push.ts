/**
 * @file src/services/connect-tunnel/push.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two pushes that read STORAGE rather than react to a frame: the on-connect
 *   backlog, and the cancel-marker fan-out.
 *
 *   Both exist so a daemon does not have to poll. The backlog is why nothing is lost across a
 *   disconnect — it is computed from the store every time, never from what was acked, so an agent
 *   that acked and then crashed still re-learns its task. The cancel push is why a dispatch no
 *   longer scans `agents.cancel.*` before every run.
 *
 *   Extracted from connect-tunnel/manager.ts unchanged when one socket carrying many identities pushed that
 *   file past the 800-line ceiling. A pure move: same bodies, same comments, `this.x` became
 *   `ctx.x`.
 *
 * @structure PushContext · sendBacklog() · pushTaskCancellations() · onMemoryWrite()
 * @usage import { sendBacklog, pushTaskCancellations } from './push.js';
 * @version-history
 *   2026-12-30 — A cancel marker is read as text ids, each once and at most CANCEL_MARKER_MAX, and their
 *     tasks come in one query (security review portion 98, V3-3).
 *   2026-12-16 — SECURITY: sendBacklog reads the pending messages through ownPendingMessages
 *     (services/agent/own-work-reads.ts), the read aimeat_message_inbox makes for the agent itself, so
 *     each carries its content risk marks and a held one's content is left out; the records went out
 *     whole (security review portion 21, F-e0e3ec6959).
 *   2026-12-13 — sendBacklog announces every open v2 task assigned to the identity again, as the
 *     v2.task.assigned frame the live notice sends (openV2TasksOf), so an agent offline when the task
 *     was created learns of it on connect, attach and start, as a v1 task already was.
 *   2026-11-01 — onMemoryWrite reads a record's id from the end of its key (recordAt), so a published
 *     record whose id holds a dot wakes its space's subscribers under its whole id; it woke nobody
 *     (secaudit2026oct31w2 round 10b, dotted record ids).
 *   v1.3.0 — 2026-10-22 — A cancel marker pushes task.cancelled only for a task of the marker's own
 *     account or one the marker's writer created (markerMayCancel; secaudit 2026-10, r48).
 *   v1.2.0 — 2026-10-12 — A record is not sent to an agent whose engagements in that workspace
 *     are all retired (services/workspace-engagements.ts retiredFromWorkspace).
 *   v1.1.0 — 2026-10-11 — A stopped agent (./agent-stop-rules.ts): the backlog carries only its active
 *     tasks, and a record of a space it watches does not wake it.
 *   v1.0.0 — 2026-09-03 — Extracted from connect-tunnel/manager.ts (max-file-lines).
 */
import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { ConnectFrame, ConnectTunnelStats } from '../tunnel-hooks/wire.js';
import { ownPendingMessages } from '../agent/own-work-reads.js';
import { logger } from '../../utils/logger.js';
import type { MemoryWriteEvent } from '../event-bus.js';
import { parseWorkspaceRecordKey, spaceKeyOf } from '../tunnel-hooks/wire.js';
import { isStopped, placeStopOf } from '../agent-record/stop-rules.js';
import { retiredFromWorkspace, type WorkspaceEngagement } from '../workspace/engagements.js';
import { ownerGhiiOf, localAccountOf } from '../../utils/gaii.js';
import { recordAt } from '../place/record-key.js';
import type { AgentV2TaskRecord } from '../../storage/interface.js';
import { TASK_ASSIGNED_KIND } from '../../models/agent-v2-task.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { textList } from '../../utils/stored-value.js';

/**
 * Just enough of a connection for a push: whose it is, whether its socket is still open, and whether
 * the agent is stopped (./agent-stop-rules.ts). `stopped` is read from the agent's record whenever
 * the backlog is sent (connect and attach) and written by the stop and start writes after that.
 */
export interface PushConn { principal: string; ws: WebSocket; stopped?: boolean }

/** What the manager lends these two. Neither owns state of its own. */
export interface PushContext {
  storage: Storage;
  /** The node's configuration: the content risk read of the backlog's messages asks it. */
  config: AimeatConfig;
  stats: ConnectTunnelStats;
  connections: Map<string, PushConn>;
  sendTo: (conn: PushConn, frame: ConnectFrame) => void;
}


/**
 * Tell ONE live identity that its permissions changed, so the credential it holds is stale.
 *
 * A push and not a revocation, which is why it lives here rather than beside the three predicates in
 * ./connect-tunnel-revocation.ts: nothing is detached and nothing is closed. `auth_revoked` STOPS an
 * identity, and this news is most often a GRANT — carried on that channel, adding a permission would
 * kill the agent that gained it.
 *
 * Why it has to exist at all: a minted token carries the scopes of the moment it was minted and a
 * connector holds it for up to an hour. Reported by crewaimeat on 2026-09-06, where GET /v1/agents
 * said the agent held `messages:read` while every call it made was refused for lacking it, and the
 * remedy found in the field was restarting the whole serve daemon. The reverse direction is the one
 * nobody reported and the more serious of the two: a REMOVED permission went on being honoured for
 * the rest of the token's life.
 */
export function notifyScopesChanged(ctx: PushContext, gaii: string): void {
  // `connections` IS KEYED BY GAII, so this is a `get`. It used to walk every value comparing
  // `conn.principal` to the key it was already holding — the same fact read two ways, in a file
  // that reads it the direct way twice more (the task push and the record push both `get`), and
  // that revokeByGaii in connect-tunnel-revocation.ts reads with one lookup. Cheap either way at
  // 62 identities; the reason to change it is that two spellings of one lookup is how they drift.
  const conn = ctx.connections.get(gaii);
  if (!conn) return;
  ctx.sendTo(conn, {
    type: 'scopes_changed',
    agent: gaii,
    message: 'Permissions changed — mint a fresh token',
    timestamp: new Date().toISOString(),
  });
}

/**
 * On connect, send a snapshot of everything outstanding for this agent —
 * queued + active tasks and pending messages — straight from storage (the
 * source of truth), so nothing is lost across a disconnect (mirrors
 * TunnelManager.sendMailboxSummary). A task leaves the backlog only when its
 * status changes (done/failed/etc.), never because of an ack. After this the
 * manager live-pushes via `deliver`.
 */
export async function sendBacklog(ctx: PushContext, conn: PushConn): Promise<void> {
  try {
    const principal = conn.principal;
    // A STOPPED AGENT IS TOLD ONLY ABOUT WORK IT IS ALREADY DOING. Its queued tasks and its unread
    // messages stay in the store and go out with the backlog that follows a start. Read from the
    // record here, on every connect and attach, so a connector that reconnects while its agent is
    // stopped is not handed the waiting work. An ecosystem app has no agent record and is never stopped.
    const agent = principal.includes('#') && !principal.startsWith('eco:')
      ? await ctx.storage.getAgent(principal).catch(err => { logger.warn('connect tunnel backlog: agent record not read', { principal, error: String(err) }); return null; })
      : null;
    conn.stopped = isStopped(agent);
    const nothing = { tasks: [] as Awaited<ReturnType<Storage['listAgentTasks']>>['tasks'] };
    // The pending messages are read as aimeat_message_inbox reads them for the agent itself
    // (services/agent/own-work-reads.ts ownPendingMessages): each with the content risk marks its AI
    // reader gets, and a held one's content left out (F-e0e3ec6959; the backlog sent the records whole).
    const reader = { principal, ownerGhii: ownerGhiiOf(principal), inPerson: false };
    const [queued, active, pendingMessages] = await Promise.all([
      conn.stopped ? nothing : ctx.storage.listAgentTasks(principal, { status: 'queued' }),
      ctx.storage.listAgentTasks(principal, { status: 'active' }),
      conn.stopped ? [] : ownPendingMessages({ storage: ctx.storage, config: ctx.config }, reader, principal)
        .then(r => r.messages)
        .catch(err => { logger.warn('resolve: continuing after a suppressed failure', { error: String(err) }); return []; }),
    ]);
    // Dedup tasks by id (a task can't be both queued and active, but guard).
    const taskById = new Map<string, unknown>();
    for (const t of [...queued.tasks, ...active.tasks]) taskById.set(t.id, t);
    const tasks = [...taskById.values()];
    const messages = pendingMessages;

    const v2Open = await openV2TasksOf(ctx.storage, principal, conn.stopped);

    if (conn.ws.readyState !== WebSocket.OPEN) return;
    ctx.sendTo(conn, {
      type: 'backlog',
      id: randomUUID(),
      payload: { tasks, messages },
      timestamp: new Date().toISOString(),
    });
    // A V2 TASK IS ANNOUNCED AGAIN, AS IT WAS ANNOUNCED LIVE. The live notice (v2-tasks-ops.ts
    // notify) goes out only while the assignee holds a socket, so an agent that was offline when the
    // task was created never heard of it, and a v2 task has no `queued` row the backlog above would
    // carry. Each open task goes out as the same `deliver` frame, with the same id and payload, so a
    // connector that handles the live notice needs no change to handle this one. Like the backlog,
    // it is computed from the store and not from what was acked.
    for (const t of v2Open) {
      ctx.stats.deliveriesTotal++;
      ctx.sendTo(conn, {
        type: 'deliver', id: t.taskId, kind: TASK_ASSIGNED_KIND,
        payload: { taskId: t.taskId, status: t.status, contextId: t.contextId },
      });
    }
  } catch (err) {
    logger.error('Connect tunnel backlog failed', { event: 'connect_tunnel.error', principal: conn.principal, error: err instanceof Error ? err.message : String(err) });
  }
}


/** At most this many v2 tasks are announced on one connect, newest first. */
const V2_BACKLOG_LIMIT = 200;

/**
 * The v2 tasks still waiting on `principal`: assigned to it and `working`. `input_required` is left
 * out, because such a task waits on its caller, not on the worker. For a stopped agent only the tasks
 * it already started, the same rule the v1 backlog keeps with `active`: work it is doing, not work
 * waiting for a start. A read that fails costs the announcement and never the backlog.
 */
async function openV2TasksOf(storage: Storage, principal: string, stopped: boolean | undefined): Promise<AgentV2TaskRecord[]> {
  const owner = localAccountOf(principal);
  if (!owner) return [];
  const open = await storage.listAgentV2Tasks(owner, { assignedTo: principal, status: ['working'], limit: V2_BACKLOG_LIMIT })
    .catch(err => { logger.warn('connect tunnel backlog: v2 tasks not read', { principal, error: String(err) }); return [] as AgentV2TaskRecord[]; });
  return stopped ? open.filter(t => t.startedAt) : open;
}

/**
 * May a cancel marker held in `markerNamespace` cancel `task`? The same two parties the task routes
 * let stop a task: the task's own account (the owner in person, the owner's apps, which write into
 * the owner's namespace, and the owner's agents, a coordinator among them) and the exact principal
 * that created the task. A marker key is open to every principal with memory:write in its own
 * namespace, so without this an account that learned another account's task id (a buyer reads the
 * seller's fulfilment task ids in its own checkout) could stop that task through the connector
 * (secaudit 2026-10, r48). The legacy marker scan in aimeat-crewai read only owner-scoped markers,
 * which is the boundary this restores.
 */
export function markerMayCancel(markerNamespace: string, task: { ownerGaii: string; createdBy?: string | null }): boolean {
  if (ownerGhiiOf(markerNamespace) === ownerGhiiOf(task.ownerGaii)) return true;
  return typeof task.createdBy === 'string' && task.createdBy !== '' && task.createdBy === markerNamespace;
}

/**
 * The ids one cancel marker pushes for. A run's marker holds the tasks of that run, tens of them; the
 * value itself is free text of its writer, up to the size of a memory value.
 */
const CANCEL_MARKER_MAX = 1000;

/**
 * P3: resolve a cancel marker (its value is a list of task ids) to the owning agents and push a
 * `task.cancelled` wake to each online one. The agent records it locally and skips dispatch — no
 * more per-dispatch `agents.cancel.*` memory scan. Best-effort; a missed push, and an id past
 * CANCEL_MARKER_MAX, is caught by the agent's cheap single-task status re-check.
 */
export async function pushTaskCancellations(ctx: PushContext, ownerGaii: string, key: string): Promise<void> {
  try {
    const rec = await ctx.storage.getMemory(ownerGaii, key);
    // Each id once: a Set keeps the marker's own order.
    const ids = [...new Set(textList(rec?.value, CANCEL_MARKER_MAX, INPUT_LIMITS.id))];
    if (ids.length === 0) return;
    const tasks = new Map((await ctx.storage.getAgentTasksByIds(ids)).map(t => [t.id, t]));
    for (const taskId of ids) {
      const task = tasks.get(taskId);
      if (!task) continue;
      if (!markerMayCancel(ownerGaii, task)) continue;
      const conn = ctx.connections.get(task.agentGaii);
      if (!conn || conn.ws.readyState !== WebSocket.OPEN) continue;
      ctx.stats.deliveriesTotal++;
      ctx.sendTo(conn, { type: 'deliver', id: `cancel/${taskId}`, kind: 'task.cancelled', payload: { type: 'task.cancelled', id: taskId } });
    }
  } catch (err) {
    logger.warn('Connect tunnel cancel push failed', { event: 'connect_tunnel.error', key, error: err instanceof Error ? err.message : String(err) });
  }
}


/** What the record fan-out borrows. The subscription indexes stay the manager's; this reads them. */
export interface RecordPushContext {
  stats: ConnectTunnelStats;
  connections: Map<string, PushConn>;
  spaceSubscribers: Map<string, Set<string>>;
  sendTo: (conn: PushConn, frame: ConnectFrame) => void;
  canPrincipalReadSpace: (conn: PushConn, organismId: string, ws: string) => Promise<boolean>;
  /** Every engagement stated on one workspace, active and retired (services/workspace/engagements.ts). */
  workspaceEngagements: (organismId: string, ws: string) => Promise<WorkspaceEngagement[]>;
  clearSubscriptionFor: (principal: string, sk: string) => void;
  pushTaskCancellations: (ownerGaii: string, key: string) => Promise<void>;
}

/**
 * Fan a memory write out as a `workspace.record` wake to every online subscriber of its space.
 * Only published/committed state triggers a contract agent: a bare write or `.latest` (drafts are
 * working copies, `.version.N` is history — neither is a contract trigger). The payload is a
 * lightweight envelope (coordinates + op + ts, NO record value): the agent does its own authorized
 * read for content. Access is RE-validated here so a mid-session consent revocation stops delivery
 * immediately (a stale subscription is dropped on the spot). The deliver `id` is unique per write so
 * each update is its own wake (never suppressed by the in-session ack dedup).
 *
 * An agent that was taken off the workspace is not sent its records: every engagement it has there
 * is retired (retiredFromWorkspace). Its subscription stays, so the push is back the moment an
 * engagement is active again. The crew runtime skips a retired workspace on its own as well; before
 * 2026-10-12 the node still sent the wake, and a connector started a worker for each record only
 * for that worker to skip it. The engagements are read once per write, and only when the write has
 * a subscriber to send to.
 */
export async function onMemoryWrite(ctx: RecordPushContext, evt: MemoryWriteEvent): Promise<void> {
  // P3: a cancel marker write (`agents.cancel.task.<id>` / `agents.cancel.run.<run>`, value = task
  // id list) → push `task.cancelled` to each affected agent's socket, so daemons stop polling the
  // owner-scoped `agents.cancel.*` memory before every dispatch. Handled before the subscriber gate.
  if (evt.key.startsWith('agents.cancel.')) { await ctx.pushTaskCancellations(evt.ownerGaii, evt.key); return; }

  if (ctx.spaceSubscribers.size === 0) return;  // no subscribers anywhere — cheapest exit
  const parsed = parseWorkspaceRecordKey(evt.key);
  if (!parsed) return;
  const op = evt.op ?? 'updated';
  const ts = new Date(evt.timestamp).toISOString();
  // The space (namespace) can be multi-segment, so match by prefix against each subscription in
  // this (organism, ws) rather than positional split. Subscriptions are few, so this stays cheap.
  const wsPrefix = `${spaceKeyOf(parsed.organismId, parsed.ws, '')}`;  // "orgId|ws|"
  let engagements: Promise<WorkspaceEngagement[]> | null = null;
  const takenOff = async (principal: string): Promise<boolean> => {
    engagements ??= ctx.workspaceEngagements(parsed.organismId, parsed.ws);
    return retiredFromWorkspace(await engagements, principal);
  };
  // The spaces this workspace's subscriptions name: a key of a longer one (`notes.old` beside `notes`)
  // is that space's record, not a dotted id of the shorter one.
  const subscribed = [...ctx.spaceSubscribers.keys()].filter(k => k.startsWith(wsPrefix)).map(k => k.slice(wsPrefix.length));
  for (const [sk, subs] of ctx.spaceSubscribers) {
    if (!sk.startsWith(wsPrefix) || subs.size === 0) continue;
    const namespace = sk.slice(wsPrefix.length);
    if (!(parsed.rest === namespace || parsed.rest.startsWith(`${namespace}.`))) continue;
    if (subscribed.some(ns => ns.length > namespace.length && ns.startsWith(`${namespace}.`) && parsed.rest.startsWith(`${ns}.`))) continue;
    const tail = parsed.rest === namespace ? '' : parsed.rest.slice(namespace.length + 1);
    if (tail === '') continue;  // a write to the space root itself — no instance, not a record
    // The id is read from the end (recordAt), so a record whose id holds a dot wakes its subscribers
    // under its whole id; split on the first dot it woke nobody (secaudit2026oct31w2 round 10b).
    const at = recordAt(tail);
    if (!at || at.role !== 'latest') continue;  // skip drafts + version history (recordAt: bare or .latest)
    const instanceId = at.id;
    for (const principal of [...subs]) {
      const conn = ctx.connections.get(principal);
      if (!conn || conn.ws.readyState !== WebSocket.OPEN) continue;
      if (conn.stopped) continue;  // a stopped agent is not woken by a record; it re-reads the space when it is started
      if (placeStopOf(parsed.organismId)) continue;  // the agents' work in this place is stopped: its records wake nobody
      const allowed = await ctx.canPrincipalReadSpace(conn, parsed.organismId, parsed.ws);
      if (!allowed) { ctx.clearSubscriptionFor(principal, sk); continue; }
      if (await takenOff(principal)) continue;  // retired from this workspace: not woken, and the subscription is kept
      ctx.stats.deliveriesTotal++;
      ctx.sendTo(conn, {
        type: 'deliver',
        id: `${sk}/${instanceId}#${evt.timestamp}`,
        kind: 'workspace.record',
        payload: {
          type: 'workspace.record',
          organism_id: parsed.organismId, ws: parsed.ws, space: namespace,
          id: instanceId, op, ts,
        },
      });
    }
  }
}
