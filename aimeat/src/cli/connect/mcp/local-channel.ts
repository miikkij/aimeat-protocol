/**
 * @file local-channel.ts
 * @description AgentChannel — the per-agent push state of the loopback serve daemon: task, record and
 *   DM queues with their long-poll waiters, live-vs-backlog task dedup, the cancelled-id set, the
 *   record-push subscriptions re-sent on reconnect, and the edge-triggered unified wake watermark.
 *   Pure extraction from ./local-server.ts, which passed the 800-line cap when the invoke surface
 *   (./local-invoke.ts) was added. Bodies verbatim; local-server re-exports the class so the unit
 *   test (test/unit/serve-wake-watermark.test.ts) and any other importer keep resolving.
 * @structure
 *   - QueuedTask / QueuedRecord / SpaceRef — the queue item shapes
 *   - AgentChannel — handleTask/handleRecord/handleDm/handleMessages/handleCancelled/handleNotice feed
 *     the queues; nextTask/nextRecord/nextDm/nextNotice/nextWake are the long-poll reads; drainWaiters
 *     on shutdown.
 *   - NOTICE_KINDS — the deliveries passed on to the runtime as notices; unhandledDelivery — the one
 *     line for a kind the daemon does not know.
 * @usage
 *   const ch = new AgentChannel(entry); ch.handleTask(payload, 'deliver'); await ch.nextTask(25_000);
 * @version-history
 *   v1.7.1 — 2026-12-26 — The runner gets the task's createdBy and scope, so its prompt names a writer
 *     who is not the owner (U7 decision 4).
 *   v1.7.0 — 2026-12-26 — Each queue holds at most QUEUE_MAX items (the oldest goes, with a log line)
 *     and each seen-id set at most SEEN_MAX ids (the oldest goes; an id seen again is kept young).
 *     Other accounts' DMs, messages and turns filled a queue no runtime read for the daemon's whole
 *     life (secaudit 2026-12 p74, F-5896a2cfc7). Dedup, wakes and the wake report are unchanged.
 *   v1.6.1 — 2026-12-22 — SECURITY (CodeQL js/resource-exhaustion 1909, 1910): the five long-poll
 *     timers take their duration from boundedWaitMs (./local-poll-guard.ts). Same 120 s bound.
 *   v1.6.0 — 2026-12-21 — Notices: `v2.message`, `v2.task.assigned`, `v2.task.updated` and `dm.reaction`
 *     reach the runtime on /local/notices/next and are counted in the wake report as `v2` and
 *     `reaction`. The daemon had no branch for them and dropped each one without a word, while the
 *     node and its guide promise them to a connected runtime. A kind the daemon does not know is
 *     logged once per kind (`unhandledDelivery`). Suositus 12 part D.
 *   v1.5.0 — 2026-12-20 — `handleMessage`: an inbound message the node pushes live (`agent.message`)
 *     wakes the agent at once and is counted as `message`, `live`, new. The same message in a later
 *     backlog is counted as not new. Before, a message reached the daemon only in a backlog, which
 *     the token refresh puts up to an hour after the message was written.
 *   v1.4.0 — 2026-12-20 — The wake says what woke it. Every delivery is counted by kind (task, record,
 *     dm, message, definition, cancelled), by how it came (live push or on-connect backlog) and by
 *     whether this daemon had seen it before; `nextWakeReport` hands the counts gathered since the
 *     last report to the caller of /local/wake/next. One backlog frame is one wake (`handleBacklog`):
 *     a frame carrying a task and a message signalled twice, so a parked consumer was woken a second
 *     time at once for the same frame. A message this daemon has seen still wakes on every backlog,
 *     as v1.2.0 decided, and the report now marks it as not new, so a runtime that does not read
 *     messages can stay idle (crewaimeat recommendation 01, measured 2026-12-20).
 *   v1.3.0 — 2026-09-24 — `onActivity`: every delivery is reported to an observer for the daemon's
 *     activity feed (`aimeat connect tui`). It consumes nothing and changes no queue.
 *   v1.2.0 — 2026-09-08 — Dedup stops double WORK, never double NOTICE. handleTask and
 *     handleMessages returned on a seen id BEFORE signalWake, and both id sets live as long as the
 *     daemon, so one id was worth one wake for ever: a delivery that arrived while nobody listened
 *     could never be re-announced, and neither has a resend behind it. The signal now goes out for
 *     every delivery and the dedup keeps guarding the runner launch and the queue push.
 *     handleMessages also stops waking on an empty frame. → pitfalls §58
 *   v1.1.0 — 2026-09-04 — Carries `forward`, the identity's ONE door to the node, with the stamp
 *     saying whose call it is already baked in. Call sites reaching for `tunnel.forward()` lost that
 *     stamp and were attributed to whichever identity opened the shared socket. → pitfalls §43
 *   v1.0.1 — 2026-08-28 — SECURITY (CodeQL js/resource-exhaustion): the four long-poll setTimeouts
 *     took `waitMs` straight from the caller. The /local routes already clamp it to [0, 120s], but
 *     the bound now also sits at each timer (Math.min(waitMs, MAX_WAIT_MS)) so it holds for any caller.
 *   v1.0.0 — 2026-08-28 — Pure extraction from local-server.ts (max-file-lines). No behaviour change.
 */
import type { ConnectTunnelClient, ForwardOptions, ForwardResult } from '../tunnel-client.js';
import type { RegisteredAgent } from '../agent-registry.js';
import { wakeAgent } from './wakeup.js';
import { legacyWakeAdapter } from './poller.js';
import { launchTaskRunner, isRunner } from '../task-runner.js';
import { boundedWaitMs } from './local-poll-guard.js';

/** What kind of delivery an `onActivity` report is. `invoke` is reported by the daemon itself. */
export type ActivityKind = 'task' | 'record' | 'dm' | 'message' | 'cancelled' | 'notice' | 'invoke';

/**
 * What can wake an agent, as /local/wake/next reports it. `definition` is a published crew
 * definition (`crew.def_updated`), which shares the record queue but is not a workspace record.
 * `cancelled` is counted but never wakes on its own: a cancel matters only to a task the runtime is
 * about to start, and it reads the cancelled set before that start (/local/cancelled).
 * `v2` and `reaction` are notices (NOTICE_KINDS): an agent v2 turn or task handle, and a mark on a
 * message the agent wrote.
 */
export type WakeKind = 'task' | 'record' | 'dm' | 'message' | 'definition' | 'cancelled' | 'v2' | 'reaction';
export const WAKE_KINDS: readonly WakeKind[] = ['task', 'record', 'dm', 'message', 'definition', 'cancelled', 'v2', 'reaction'];

/**
 * THE DELIVERIES THE DAEMON PASSES ON AS NOTICES, AND WHICH OF THEM WAKE.
 *
 * The node sends these to the identity's socket (services/agent-messages/v2-messaging.ts, v2-tasks-ops.ts,
 * services/message/reactions.ts) and its guide promises them to a connected runtime; the daemon holds
 * that socket, so it is the runtime's only way to hear them. It acts on none of them itself: each goes
 * on the notice queue, whole, with the delivery's id, and the runtime reads the turn, the task or the
 * thread through its own calls.
 *
 * `wakes` follows the node's own list of deliveries that hand an agent new work
 * (services/agent-record/stop-rules.ts WAKE_DELIVERY_KINDS, which a stopped agent does not get): a v2 turn
 * and a v2 task assigned to the agent wake it. An update of a v2 task and a mark on a message are about
 * something already in hand, so they are counted for the next report and wait on the queue, like a
 * cancel: a runtime that wants them at once parks on /local/notices/next.
 */
export const NOTICE_KINDS: Readonly<Record<string, { report: WakeKind; wakes: boolean }>> = {
  'v2.message': { report: 'v2', wakes: true },
  'v2.task.assigned': { report: 'v2', wakes: true },
  'v2.task.updated': { report: 'v2', wakes: false },
  'dm.reaction': { report: 'reaction', wakes: false },
};

/** One notice for the runtime: the delivery's kind and id, whether this daemon had it before, and its payload. */
export interface QueuedNotice { kind: string; id: string | null; new: boolean; event: Record<string, unknown>; receivedAt: string }
type NoticeWaiter = (item: QueuedNotice | null) => void;

/** The kinds already logged as unknown in this process: one line per kind, whichever agent it came for. */
const unknownKindsLogged = new Set<string>();

/**
 * A delivery of a kind the daemon has no handler for: say so once per kind while the daemon runs,
 * so a node that sends something new is seen instead of dropped without a word. Returns whether it
 * logged. `log` is for the test.
 */
export function unhandledDelivery(kind: string, who: string, log: (line: string) => void = (l) => console.error(l)): boolean {
  if (unknownKindsLogged.has(kind)) return false;
  unknownKindsLogged.add(kind);
  log(`[serve:${who}] the node sent a delivery of kind "${kind || '(none)'}", which this connector does not handle, so it was dropped. Later deliveries of this kind are dropped without this line until the daemon restarts.`);
  return true;
}

/** One kind's deliveries since the last report: by how they came, and how many this daemon had not seen. */
export interface WakeKindCount { live: number; backlog: number; new: number }

/**
 * What woke the agent: every delivery between the previous report and this one. `new` counts the
 * deliveries this daemon had not reported before; a task or a message the node sends again in the
 * backlog after a reconnect is counted under `backlog` and not under `new`. Records, DMs,
 * definitions and cancels are distinct events, so each one is new.
 */
export interface WakeReport {
  /** `live`: every delivery was a push; `backlog`: every one came in an on-connect backlog; `both`. */
  source: 'live' | 'backlog' | 'both';
  /** The sum of `new` over the kinds. 0 means nothing in this wake was new to this daemon. */
  new: number;
  /** When the first delivery of this report arrived. */
  since: string;
  /** Every kind of WAKE_KINDS, zero when none came. */
  kinds: Record<WakeKind, WakeKindCount>;
}

function emptyKinds(): Record<WakeKind, WakeKindCount> {
  const out = {} as Record<WakeKind, WakeKindCount>;
  for (const k of WAKE_KINDS) out[k] = { live: 0, backlog: 0, new: 0 };
  return out;
}

/**
 * THE MOST ITEMS ONE QUEUE HOLDS, and the most ids one seen-set holds, per identity.
 *
 * Other accounts decide how much arrives (a DM, a message, a v2 turn, a record in a space the agent
 * reads), and a queue grew until a runtime long-polled that one queue: a runtime that parks on
 * /local/wake/next and never reads /local/dm/next or /local/notices/next left those queues to grow
 * for as long as the daemon ran (secaudit 2026-12 p74, F-5896a2cfc7). The node stays the source of
 * truth for every one of them (the inbox, the task list, the space), so a full queue drops its OLDEST
 * item and says so in the log; the wake report and its counts are unchanged.
 *
 * A seen-set forgets its oldest id past SEEN_MAX, and an id seen again moves to the young end, so a
 * task the backlog sends on every reconnect stays known and starts no second runner.
 */
export const QUEUE_MAX = 1000;
export const SEEN_MAX = 50_000;

/** The queues a runtime long-polls, named as the log line names them. */
type QueueName = 'task' | 'record' | 'dm' | 'notice';

/** Put `id` in `set` as its youngest entry, forgetting the oldest past SEEN_MAX. */
function remember(set: Set<string>, id: string): void {
  set.delete(id);
  set.add(id);
  if (set.size > SEEN_MAX) set.delete(set.values().next().value!);
}

/** How an agent's API calls reach the node right now. Mirrors ServeDiscoveryAgent['transport']. */
export type ChannelTransport = 'tunnel' | 'direct' | 'auth_failed';

/**
 * THE ONE DOOR TO THE NODE FOR THIS IDENTITY, already carrying its name.
 *
 * A shared socket routes on a stamp saying whose call a frame is, and a bare `tunnel.forward()`
 * carries no stamp — so every call made that way is attributed to whichever identity opened the
 * socket. On a 62-agent fleet that was one agent right and sixty-one wrong, and it was invisible
 * for exactly as long as it took someone to look, because the one it was right for is the one
 * that answers when you test with a single agent.
 *
 * So the stamp is not a parameter a call site can forget. It is baked in here once, when the
 * identity gets its socket, and nothing below reaches past it.
 */
export type ChannelForward = (method: string, path: string, opts?: ForwardOptions) => Promise<ForwardResult>;

export interface QueuedTask {
  task: Record<string, unknown>;
  via: 'deliver' | 'backlog';
  receivedAt: string;
}

type Waiter = (item: QueuedTask | null) => void;

/** A workspace record-change event pushed over the tunnel (`workspace.record` deliver). */
export interface QueuedRecord { event: Record<string, unknown>; receivedAt: string }
type RecordWaiter = (item: QueuedRecord | null) => void;

/** One (organism, ws, space) the agent subscribes to for record push. */
export interface SpaceRef { organism_id: string; ws: string; space: string }

/**
 * Per-agent push state. Fed by the tunnel's `deliver` (live) and `backlog`
 * (on-connect snapshot) frames; tasks are deduped by id across both sources so
 * a live-pushed-then-backlogged task fires the wake/runner/long-poll exactly
 * once per daemon lifetime. (Storage stays the source of truth — a consumer
 * that missed a long-poll window can always list tasks via the REST proxy.)
 */
export class AgentChannel {
  transportMode: ChannelTransport = 'direct';
  tunnel: ConnectTunnelClient | null = null;
  /**
   * Every call to the node for THIS identity goes through here, never through `tunnel.forward()`.
   * Null until the identity has a socket. See ChannelForward for why the stamp cannot be optional.
   */
  forward: ChannelForward | null = null;
  /** Tunnel (re)connect count (mirrors the client's connectCount). A consumer that sees this change
   *  between cycles knows the socket reconnected and does its one catch-up read (record push is
   *  per-socket; events during the disconnect window are not replayed). */
  reconnects = 0;
  private seenTaskIds = new Set<string>();
  private seenMessageIds = new Set<string>();
  private queue: QueuedTask[] = [];
  private waiters: Waiter[] = [];
  private recordQueue: QueuedRecord[] = [];
  private recordWaiters: RecordWaiter[] = [];
  private dmQueue: QueuedRecord[] = [];
  private dmWaiters: RecordWaiter[] = [];
  private noticeQueue: QueuedNotice[] = [];
  private noticeWaiters: NoticeWaiter[] = [];
  /** Notice ids this daemon has queued: a v2 task the node announces again on each connect is queued once. */
  private seenNoticeIds = new Set<string>();
  /** One-shot waiters for the unified /local/wake/next signal (see nextWakeReport/signalWake). */
  private wakeWaiters: Array<(report: WakeReport | null) => void> = [];
  /** The deliveries since the last wake report, handed to whoever takes the next report. */
  private pendingReport: WakeReport | null = null;
  /** Inside handleBacklog: the signal waits for the end of the frame, so one frame is one wake. */
  private batching = false;
  private batchSignalled = false;
  /** Wake watermark: `wakeSeq` advances on every wake-worthy event, `wakeSeen` on every report of
   *  one. The signal is edge-triggered on this pair and NEVER level-read from the queues: the daemon
   *  parked on /local/wake/next lists its work from the node store and does not drain the local task
   *  queue, so a queue-length check stays true forever after the first push and turns the idle wait
   *  into a hot loop (one stuck agent measured at 28 req/s and 76% node CPU). An event landing
   *  between the consumer's listing and its park still wakes it once: the counter already moved. */
  private wakeSeq = 0;
  private wakeSeen = 0;
  /** Task ids the node pushed as cancelled (P3) — checked by the daemon instead of polling the
   *  owner-scoped `agents.cancel.*` memory before every dispatch. Bounded by a daemon's task volume. */
  private cancelledIds = new Set<string>();
  /** Spaces the agent asked to subscribe to — held so the daemon re-sends them on each reconnect. */
  private subscriptions: SpaceRef[] = [];
  /**
   * Told about every delivery this channel takes in, for the daemon's activity feed
   * (./local-stats.ts, read by `aimeat connect tui`). An observer only: it consumes nothing, so a
   * TUI watching the daemon can never take a task away from the runtime that parks on the queue.
   */
  onActivity: ((kind: ActivityKind, item: unknown) => void) | null = null;

  /** Items dropped from each queue because it was full (QUEUE_MAX), for the log line. */
  private dropped: Record<QueueName, number> = { task: 0, record: 0, dm: 0, notice: 0 };

  constructor(readonly entry: RegisteredAgent) {}

  /** Append to a queue no runtime is parked on; past QUEUE_MAX the oldest item goes, with a log line. */
  private enqueue<T>(queue: T[], item: T, which: QueueName): void {
    queue.push(item);
    if (queue.length <= QUEUE_MAX) return;
    queue.shift();
    const n = ++this.dropped[which];
    if (n === 1 || n % QUEUE_MAX === 0) {
      console.error(`[serve:${this.entry.agent}@${this.entry.owner}] the ${which} queue holds ${QUEUE_MAX} items no runtime has read; the oldest was dropped (${n} so far). The node still has every one of them.`);
    }
  }

  setSubscriptions(spaces: SpaceRef[]): void { this.subscriptions = spaces; }
  getSubscriptions(): SpaceRef[] { return this.subscriptions; }

  /** Record a pushed task cancellation (P3 `task.cancelled` deliver). */
  handleCancelled(payload: unknown): void {
    const id = (payload as { id?: unknown })?.id;
    if (typeof id === 'string' && id) {
      remember(this.cancelledIds, id);
      // Counted for the next report, and no signal: see WakeKind.
      this.noteWake('cancelled', 'live', true);
    }
    this.onActivity?.('cancelled', payload);
  }
  getCancelledIds(): string[] { return [...this.cancelledIds]; }

  /** A `workspace.record` event arrived — surface it on the record long-poll (no dedup: each write
   *  is a distinct wake; storage stays the source of truth for content via an authorized read).
   *  A published crew definition (`crew.def_updated`) takes the same queue and is reported as `definition`. */
  handleRecord(payload: unknown, kind: 'record' | 'definition' = 'record'): void {
    if (!payload || typeof payload !== 'object') return;
    const item: QueuedRecord = { event: payload as Record<string, unknown>, receivedAt: new Date().toISOString() };
    const waiter = this.recordWaiters.shift();
    if (waiter) waiter(item);
    else this.enqueue(this.recordQueue, item, 'record');
    this.noteWake(kind, 'live', true);
    this.signalWake();
    this.onActivity?.('record', payload);
  }

  /** Long-poll: next undelivered record event, or null after `waitMs` with none. */
  nextRecord(waitMs: number): Promise<QueuedRecord | null> {
    const queued = this.recordQueue.shift();
    if (queued) return Promise.resolve(queued);
    if (waitMs <= 0) return Promise.resolve(null);
    return new Promise<QueuedRecord | null>((resolve) => {
      const waiter: RecordWaiter = (item) => { clearTimeout(timer); resolve(item); };
      const timer = setTimeout(() => {
        const i = this.recordWaiters.indexOf(waiter);
        if (i >= 0) this.recordWaiters.splice(i, 1);
        resolve(null);
      }, boundedWaitMs(waitMs));
      this.recordWaiters.push(waiter);
    });
  }

  /** A `dm.inbound` event arrived — surface it on the DM long-poll. Separate queue from tasks/records so
   *  federated-inbox wakes never intermix with task or workspace-record wakes (same philosophy as records).
   *  No dedup: each DM is a distinct wake; full body/attachments are read via aimeat_dm_thread. */
  handleDm(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const item: QueuedRecord = { event: payload as Record<string, unknown>, receivedAt: new Date().toISOString() };
    const waiter = this.dmWaiters.shift();
    if (waiter) waiter(item);
    else this.enqueue(this.dmQueue, item, 'dm');
    this.noteWake('dm', 'live', true);
    this.signalWake();
    this.onActivity?.('dm', payload);
  }

  /** Long-poll: next undelivered DM event, or null after `waitMs` with none. */
  nextDm(waitMs: number): Promise<QueuedRecord | null> {
    const queued = this.dmQueue.shift();
    if (queued) return Promise.resolve(queued);
    if (waitMs <= 0) return Promise.resolve(null);
    return new Promise<QueuedRecord | null>((resolve) => {
      const waiter: RecordWaiter = (item) => { clearTimeout(timer); resolve(item); };
      const timer = setTimeout(() => {
        const i = this.dmWaiters.indexOf(waiter);
        if (i >= 0) this.dmWaiters.splice(i, 1);
        resolve(null);
      }, boundedWaitMs(waitMs));
      this.dmWaiters.push(waiter);
    });
  }

  /**
   * A delivery of NOTICE_KINDS: queued for /local/notices/next and counted for the wake report. False
   * for any other kind, which the caller then reports (unhandledDelivery). The delivery id dedups the
   * queue, as a task's id does: the node announces every working v2 task again on each connect, under
   * its task id, as a delivery and not in the backlog frame; a repeat is counted under `live` with
   * `new` 0 and is not queued twice.
   */
  handleNotice(kind: string, payload: unknown, id?: string): boolean {
    const spec = NOTICE_KINDS[kind];
    if (!spec) return false;
    if (!payload || typeof payload !== 'object') return true;
    const key = id ? `${kind}/${id}` : null;
    const isNew = !key || !this.seenNoticeIds.has(key);
    this.noteWake(spec.report, 'live', isNew);
    if (spec.wakes) this.signalWake();
    this.onActivity?.('notice', { kind, ...(payload as Record<string, unknown>) });
    if (key) remember(this.seenNoticeIds, key);
    if (!isNew) return true;
    const item: QueuedNotice = { kind, id: id ?? null, new: true, event: payload as Record<string, unknown>, receivedAt: new Date().toISOString() };
    const waiter = this.noticeWaiters.shift();
    if (waiter) waiter(item);
    else this.enqueue(this.noticeQueue, item, 'notice');
    return true;
  }

  /** Long-poll: the next notice, or null after `waitMs` with none. */
  nextNotice(waitMs: number): Promise<QueuedNotice | null> {
    const queued = this.noticeQueue.shift();
    if (queued) return Promise.resolve(queued);
    if (waitMs <= 0) return Promise.resolve(null);
    return new Promise<QueuedNotice | null>((resolve) => {
      const waiter: NoticeWaiter = (item) => { clearTimeout(timer); resolve(item); };
      const timer = setTimeout(() => {
        const i = this.noticeWaiters.indexOf(waiter);
        if (i >= 0) this.noticeWaiters.splice(i, 1);
        resolve(null);
      }, boundedWaitMs(waitMs));
      this.noticeWaiters.push(waiter);
    });
  }

  handleTask(payload: unknown, via: QueuedTask['via']): void {
    const task = payload as Record<string, unknown> | null;
    const id = typeof task?.id === 'string' ? task.id : null;
    if (!task || !id) return;

    // THE SIGNAL GOES OUT FIRST, FOR EVERY DELIVERY, SEEN OR NOT. seenTaskIds lives as long as the
    // daemon, so returning on a seen id before this line made one id worth exactly one wake for
    // ever: a delivery nobody was listening for could never be re-announced, and there is no
    // resend, no re-list and no second chance behind it. Dedup's job is to stop double WORK — the
    // runner launch and the queue push below — and a wake is not work. handleRecord and handleDm
    // have always been this shape. Measured by crewaimeat 2026-09-07 and 2026-09-08: two nights,
    // 0/6 steps, agents reachable throughout, nothing anywhere in an error state.
    //
    // Signalling before the queue push is safe: signalWake resolves a parked waiter as a microtask,
    // so the rest of this synchronous body has filled the queue before the woken consumer runs.
    const seen = this.seenTaskIds.has(id);
    this.noteWake('task', via === 'deliver' ? 'live' : 'backlog', !seen);
    this.signalWake();

    remember(this.seenTaskIds, id);
    if (seen) return;
    this.onActivity?.('task', task);

    // Same side effects the poll loop used to produce on a new queued task.
    void wakeAgent(legacyWakeAdapter(this.entry), 'task_new', `task ${id} via ${via}`);
    if (isRunner(this.entry)) {
      launchTaskRunner(this.entry, {
        id,
        title: typeof task.title === 'string' ? task.title : undefined,
        description: typeof task.description === 'string' ? task.description : undefined,
        createdBy: typeof task.createdBy === 'string' ? task.createdBy : undefined,
        scope: task.scope,
      }).catch(err => {
        console.error(`[serve:${this.entry.agent}@${this.entry.owner}] runner launch failed for ${id}: ${(err as Error).message}`);
      });
    }

    const item: QueuedTask = { task, via, receivedAt: new Date().toISOString() };
    const waiter = this.waiters.shift();
    if (waiter) waiter(item);
    else this.enqueue(this.queue, item, 'task');
  }

  /**
   * One on-connect `backlog` frame: its open tasks and its pending messages, reported as ONE wake.
   * Fed item by item, a frame carrying a task and a message signalled twice; a consumer parked on
   * /local/wake/next took the first signal, and the second woke it again at once for the same frame
   * (measured 2026-12-20 on a local node: two wakes per reconnect for one active task and one message).
   */
  handleBacklog(backlog: { tasks: unknown[]; messages: unknown[] }): void {
    this.batching = true;
    try {
      for (const t of backlog.tasks) this.handleTask(t, 'backlog');
      this.handleMessages(backlog.messages);
    } finally {
      this.batching = false;
      if (this.batchSignalled) { this.batchSignalled = false; this.signalWake(); }
    }
  }

  /**
   * One inbound message the node pushed live (`agent.message`, services/agent/message-push.ts). The
   * frame names the message and carries none of its words; the runtime reads the inbox. A node older
   * than 2026-12-20 sends no such frame, and the message then arrives only in a backlog.
   */
  handleMessage(payload: unknown): void {
    if (this.takeMessage(payload, 'live')) void wakeAgent(legacyWakeAdapter(this.entry), 'message_new', '1 new message(s)');
    this.signalWake();
  }

  /** Count one message for the wake report; true when this daemon had not seen it. */
  private takeMessage(m: unknown, via: 'live' | 'backlog'): boolean {
    const id = typeof (m as { id?: unknown })?.id === 'string' ? (m as { id: string }).id : null;
    const isNew = !!id && !this.seenMessageIds.has(id);
    this.noteWake('message', via, isNew);
    if (id) remember(this.seenMessageIds, id);
    if (!isNew || !id) return false;
    this.onActivity?.('message', m);
    return true;
  }

  handleMessages(messages: unknown[]): void {
    if (messages.length === 0) return;
    let fresh = 0;
    for (const m of messages) if (this.takeMessage(m, 'backlog')) fresh++;
    // The legacy per-agent wake stays gated on something actually being new: it is a notification
    // with a count in it, and re-announcing "1 new message" for a message from an hour ago is wrong.
    if (fresh > 0) void wakeAgent(legacyWakeAdapter(this.entry), 'message_new', `${fresh} new message(s)`);
    // The unified wake is not: it fires for every frame that carried anything. Messages have NO
    // drainable queue -- the comment below used to say so while the dedup above threw the signal
    // away -- so a lost wake hid the message until some unrelated event started a cycle. The wake
    // just triggers the cycle's _poll_messages, which reads the node, which is the source of truth.
    //
    // A SEEN MESSAGE STILL WAKES ON EVERY RECONNECT, AND THE REPORT SAYS IT IS NOT NEW (decided
    // 2026-12-20, crewaimeat recommendation 01). The backlog after a reconnect is the only second
    // chance a pending message gets: the live `agent.message` frame goes out once, while a socket is
    // open, an older node sends none, and the runtime may have missed the first wake (it was
    // restarting, its worker failed mid-cycle). Dropping the
    // signal for a seen id would bring back the defect above. What cost a worker per reconnect was
    // that the wake could not say what it was; the report counts this message under `message.backlog`
    // with `new` 0, and a runtime that reads no messages stays idle on it.
    this.signalWake();
  }

  /** Long-poll: next undelivered task, or null after `waitMs` with none. */
  nextTask(waitMs: number): Promise<QueuedTask | null> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (waitMs <= 0) return Promise.resolve(null);
    return new Promise<QueuedTask | null>((resolve) => {
      const waiter: Waiter = (item) => { clearTimeout(timer); resolve(item); };
      const timer = setTimeout(() => {
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve(null);
      }, boundedWaitMs(waitMs));
      this.waiters.push(waiter);
    });
  }

  /** Fire every pending unified-wake signal. One-shot: a `nextWake` waiter is removed once resolved.
   *  Called whenever ANY push source arrives (task/record/dm/message) so a consumer parked on
   *  /local/wake/next wakes on all of them, not just its single queue. Purely a SIGNAL — it does not
   *  consume anything; the woken cycle drains each queue + re-lists tasks/messages as usual. */
  private signalWake(): void {
    // Inside one backlog frame the signal waits for the frame's end (handleBacklog).
    if (this.batching) { this.batchSignalled = true; return; }
    this.wakeSeq++;
    if (this.wakeWaiters.length === 0) return;
    // Resolving a parked waiter IS the report; without this line the next park would fire again
    // for an event the consumer already woke on.
    this.wakeSeen = this.wakeSeq;
    const report = this.takeReport();
    for (const w of this.wakeWaiters.splice(0)) w(report);
  }

  /** Count one delivery for the next wake report. */
  private noteWake(kind: WakeKind, via: 'live' | 'backlog', isNew: boolean): void {
    const r = this.pendingReport ??= { source: via, new: 0, since: new Date().toISOString(), kinds: emptyKinds() };
    r.kinds[kind][via]++;
    if (isNew) { r.kinds[kind].new++; r.new++; }
    if (r.source !== via) r.source = 'both';
  }

  /** The report gathered since the last one, and a fresh start. Never null: a signal always follows a note. */
  private takeReport(): WakeReport {
    const r = this.pendingReport ?? { source: 'live', new: 0, since: new Date().toISOString(), kinds: emptyKinds() };
    this.pendingReport = null;
    return r;
  }

  /** Unified long-poll SIGNAL: resolves true the instant any push source arrives (or arrived,
   *  unreported, before the park), or false after `waitMs`. Unlike nextTask/nextRecord/nextDm it does
   *  NOT consume — the caller drains the individual queues / re-lists from the node. One report per
   *  event: see the wakeSeq/wakeSeen comment. */
  async nextWake(waitMs: number): Promise<boolean> {
    return (await this.nextWakeReport(waitMs)) !== null;
  }

  /** nextWake with what woke it: the deliveries since the previous report (WakeReport), or null after
   *  `waitMs` with none. /local/wake/next answers with this. */
  nextWakeReport(waitMs: number): Promise<WakeReport | null> {
    if (this.wakeSeq > this.wakeSeen) { this.wakeSeen = this.wakeSeq; return Promise.resolve(this.takeReport()); }
    if (waitMs <= 0) return Promise.resolve(null);
    return new Promise<WakeReport | null>((resolve) => {
      const w = (report: WakeReport | null) => { clearTimeout(timer); resolve(report); };
      const timer = setTimeout(() => {
        const i = this.wakeWaiters.indexOf(w);
        if (i >= 0) this.wakeWaiters.splice(i, 1);
        resolve(null);
      }, boundedWaitMs(waitMs));
      this.wakeWaiters.push(w);
    });
  }

  drainWaiters(): void {
    for (const w of this.waiters.splice(0)) w(null);
    for (const w of this.recordWaiters.splice(0)) w(null);
    for (const w of this.dmWaiters.splice(0)) w(null);
    for (const w of this.noticeWaiters.splice(0)) w(null);
    for (const w of this.wakeWaiters.splice(0)) w(null);
  }
}
