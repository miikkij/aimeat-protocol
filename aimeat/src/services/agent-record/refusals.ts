/**
 * @file src/services/agent-record/refusals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node refused an agent for a missing permission, and what the agent asked
 *   for when it was approved: kept where the owner reads it, on the agent's open tasks, and for the
 *   agent itself.
 *
 *   WHY. A crew on a sold seat ran to exit 0 while the node refused its writes with SCOPE_DENIED.
 *   The customer's task stayed queued, and the only trace was one `[scope-denied]` line in the node
 *   log: nothing on the task, the agent card or the run's outcome said why (wish
 *   `wish-agentin-ajo-onnistuu-vaikka-node-kielt-sen-kirjoitukset-scop`, measured 2026-09-29). A
 *   refusal is a fact the node already knows at the moment it answers 403, so the node records it
 *   rather than asking every runtime to notice.
 *
 *   WHERE. Two memory records per agent in the OWNER's namespace, visibility 'owner':
 *     `audit.agents.<name>.refusals`       what was refused: one entry per (needed scopes, route)
 *     `audit.agents.<name>.scope-request`  the last approval: the scopes asked for and granted
 *   The `audit.` prefix is reserved (utils/reserved-keys.ts), so neither the agent nor a granted app
 *   can erase or forge the record of its own refusals. Written through storage directly, like
 *   services/app-audit/audit.ts, because a refusal note is a machine's note about an act and not content
 *   anybody authored, so it takes no AI-provenance record.
 *
 *   HOW IT GOES STALE. A refusal is shown while it is open: the agent still lacks the permission and
 *   the refusal is younger than REFUSAL_KEEP_DAYS. Granting the permission closes it on the next
 *   read, with no second step; the record prunes closed and old entries on its next write, keeps at
 *   most REFUSAL_MAX_ENTRIES, and goes when the agent is deleted.
 *
 *   COST ON THE REFUSAL PATH. The 403 is answered first and the note is written after, off the
 *   request. One write per (agent, needed, route) per REFUSAL_WRITE_WINDOW_MS: refusals inside the
 *   window are counted in memory and folded into one write at its end, so an agent looping on a
 *   refused call costs one write a minute, not one per call. Each write also looks at the agent's
 *   open tasks, at most TASK_NOTE_MAX_TASKS of them, and notes the refusal once per task: a task
 *   that started after the first note gets its own.
 *
 *   NEVER THROWS. The refusal already stands; a failed note is logged and dropped.
 * @structure
 *   - initAgentRefusals(storage) — arm the recorder (server-bootstrap/process-buffers.ts)
 *   - noteAgentRefusal(auth, needed, anyOf, call) — called by auth/deny.ts on every scope refusal
 *   - recordAgentScopeRequest(storage, args) — called when device authorization approves an agent
 *   - readAgentAccess(storage, ownerGhii, agentName, heldScopes, since?) — one agent, open refusals
 *   - readOwnerAgentAccess(storage, ownerGhii) — every agent of an owner in one list read
 *   - openRefusals(entries, heldScopes, nowMs, since?) — which refusals still stand
 *   - refusalView / scopeRequestView / agentAccessView — the wire shape, one for every surface
 *   - readOwnerAgentAccessOrMarker / agentAccessFields — the agent list's read, with a marker when it fails
 *   - declineRefusals(storage, gaii, needed?) — the owner declines to give the permissions
 *   - forgetAgentAccess(storage, ownerGhii, agentName) — the agent was deleted
 *   - flushAgentRefusals() — write what the windows hold now (tests, shutdown)
 *   - holdAgentRefusalsForErasure(account) — an account erasure: drop its notes, take none until released
 * @usage
 *   noteAgentRefusal(req.auth, ['agent:write'], false, 'PATCH /v1/agents/:name/tags');
 *   const { refusals, request } = await readAgentAccess(storage, ownerGhii, 'concierge', agent.defaultScopes ?? ['*']);
 * @version-history
 *   2026-12-22 — The two steps of forgetAgentAccess have the names of clearing.ts REMOVAL_STEPS (round 11).
 *   2026-12-22 — forgetAgentAccess takes how far the clearing reaches (clearing.ts; security review portion 31, round 10).
 *   2026-12-22 — forgetAgentAccess answers the keys it could not remove (forget-agent-grants.ts forgetRemovedAgent).
 *   v1.2.1 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-14 — holdAgentRefusalsForErasure: before the erasure cascade, the account's agents' notes in
 *     their windows are dropped and their writes in progress answer, and no refusal of the account's
 *     agents is noted until it ends. A note that had read the agent before the cascade was stored
 *     after it (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-10-31 — The opened-refusal listener also gets the refused call, so a withheld direct message is
 *     asked about in words of its own (secaudit2026oct31w2 round 10).
 *   2026-10-28 — A refusal keeps only the words the agent's record lacks, so neither the card nor the
 *     owner's bell and email ask for a permission the agent already holds.
 *   2026-10-18 — A refusal note and a decline write the record on its version (record-cas.ts
 *     updateRecord): the per-agent chain orders writes within one process only, and two node
 *     processes on one database each wrote the copy they had read (atomic-write round).
 *   2026-10-17 — initAgentRefusals takes a listener called once when a refusal opens (not declined, no
 *     other open refusal for the same words); services/permission/permission-ask-notice.ts asks the person
 *     (wish-puuttuva-lupa-ai-neuvoo-ihmist-yhdell-salli-painikkeella-eik).
 *   2026-10-15 — readOwnerAgentAccessOrMarker and agentAccessFields: a failed read of the notes is
 *     answered with `refusals: null` and `refusals_unreadable: true` on every agent row, on REST and
 *     MCP alike, instead of an empty list (feature-list audit #30).
 *   v1.2.0 — 2026-09-30 — A read waits for the agent's writes in flight and lays the refusals still
 *     waiting in their one-minute window over the record (settledEntries). A second run refused
 *     within a minute of the first read the first run's time and completed (crewaimeat-dev).
 *   v1.1.0 — 2026-09-30 — The owner can decline: a declined refusal leaves the owner's views and is
 *     still told to the agent (`declined` on the wire). Jouni: accept some or all, or decline.
 *   v1.0.0 — 2026-09-30 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { Storage, AgentTaskRecord } from '../../storage/interface.js';
import type { AgentRecord } from '../../storage/types/identity.js';
import { parseGAII, ownerGhiiOf } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { deleteFrom, updateRecord, UNCHANGED } from '../record-cas.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';
import { clearStep, type ClearingScope, type RemovalStep } from './clearing.js';

export const AGENT_REFUSALS_SPEC = 'aimeat.agent-refusals/v1';
export const AGENT_SCOPE_REQUEST_SPEC = 'aimeat.agent-scope-request/v1';
export const REFUSAL_MAX_ENTRIES = 20;
export const REFUSAL_KEEP_DAYS = 14;
export const REFUSAL_WRITE_WINDOW_MS = 60_000;
const TASK_NOTE_MAX_TASKS = 10;
/** A task in one of these is still waiting on the agent, so a refusal can be why it waits. */
const OPEN_TASK_STATUSES = new Set(['queued', 'revision_requested', 'active', 'paused', 'stalled']);
/** The in-memory window table is bounded: past this many (agent, needed, route) slots it starts over. */
const MAX_SLOTS = 2000;

export interface AgentRefusalEntry {
  /** The scopes the refused call needed. */
  needed: string[];
  /** True when any one of `needed` would have been enough (requireAnyScope). */
  anyOf: boolean;
  /** Method and route pattern, e.g. `PATCH /v1/agents/:name/tags`, or `MCP aimeat_x` for a tool. */
  call: string;
  count: number;
  firstAt: string;
  lastAt: string;
  /**
   * Set when the owner declined to give the permission. A declined refusal leaves the owner's views
   * (the card, the agent list), because the owner has answered it; the agent is still told, since its
   * run was still refused. It stays declined while it stays open, and a refusal that closed and came
   * back starts without it.
   */
  declinedAt?: string;
}

interface AgentRefusalsRecord {
  spec: typeof AGENT_REFUSALS_SPEC;
  agentGaii: string;
  entries: AgentRefusalEntry[];
}

export interface AgentScopeRequest {
  spec: typeof AGENT_SCOPE_REQUEST_SPEC;
  agentGaii: string;
  /** What the agent named in its device-authorize call; null when it named nothing. */
  requested: string[] | null;
  /** What the approval granted. */
  granted: string[];
  approvedBy: string;
  at: string;
}

export function agentRefusalsKey(agentName: string): string {
  return `audit.agents.${agentName}.refusals`;
}

export function agentScopeRequestKey(agentName: string): string {
  return `audit.agents.${agentName}.scope-request`;
}

/* ── The recorder ─────────────────────────────────────────────────────────────────────────────── */

let storageRef: Storage | null = null;

interface Slot {
  gaii: string;
  needed: string[];
  anyOf: boolean;
  call: string;
  /** Refusals counted since the last write. */
  pending: number;
  firstPendingAt: string;
  lastPendingAt: string;
  lastWriteMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const slots = new Map<string, Slot>();
/** One write at a time per agent, so two refusals in the same moment cannot lose each other's entry. */
const chains = new Map<string, Promise<void>>();
/** The accounts whose erasure runs now: their agents' refusals are not noted (holdAgentRefusalsForErasure). */
const erasing = new ErasureHolds();

/**
 * Called once when a refusal opens: the agent was refused `words`, the owner has not declined them,
 * and no other open refusal of the agent already needs the same words. services/permission/permission-ask-notice.ts
 * asks the person; a listener here keeps this file free of the bell and the email.
 */
export type RefusalOpenedListener = (ownerGhii: string, agent: AgentRecord, words: string[], call: string) => void | Promise<void>;
let openedListener: RefusalOpenedListener | null = null;

export function initAgentRefusals(storage: Storage, onOpened?: RefusalOpenedListener): void {
  storageRef = storage;
  openedListener = onOpened ?? null;
}

/**
 * Note one scope refusal. Only an agent principal is noted: an app grant, an ecosystem app or a
 * visitor has no agent card and no task queue to show it on.
 */
export function noteAgentRefusal(
  auth: { sub: string; roles: string[] } | undefined,
  needed: string[],
  anyOf: boolean,
  call: string,
): void {
  if (!storageRef || !auth || !auth.roles.includes('agent') || needed.length === 0) return;
  if (!parseGAII(auth.sub)) return;
  // An agent of an account being erased: the cascade deletes the notes, so none is started again.
  if (erasing.covers(auth.sub)) return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const key = `${auth.sub}|${[...needed].sort().join(' ')}|${call}`;
  let slot = slots.get(key);
  if (!slot) {
    if (slots.size >= MAX_SLOTS) slots.clear();
    slot = { gaii: auth.sub, needed: [...needed], anyOf, call, pending: 0, firstPendingAt: nowIso, lastPendingAt: nowIso, lastWriteMs: 0, timer: null };
    slots.set(key, slot);
  }
  if (slot.pending === 0) slot.firstPendingAt = nowIso;
  slot.pending += 1;
  slot.lastPendingAt = nowIso;
  if (nowMs - slot.lastWriteMs >= REFUSAL_WRITE_WINDOW_MS) {
    writeSlot(slot);
    return;
  }
  // Inside the window: fold this refusal into one write at the window's end.
  if (!slot.timer) {
    const s = slot;
    s.timer = setTimeout(() => { s.timer = null; if (s.pending > 0) writeSlot(s); }, s.lastWriteMs + REFUSAL_WRITE_WINDOW_MS - nowMs);
    s.timer.unref?.();
  }
}

function writeSlot(slot: Slot): void {
  const storage = storageRef;
  if (!storage) return;
  const nowMs = Date.now();
  const delta = { count: slot.pending, firstAt: slot.firstPendingAt, lastAt: slot.lastPendingAt };
  slot.pending = 0;
  slot.lastWriteMs = nowMs;
  const entry = { needed: slot.needed, anyOf: slot.anyOf, call: slot.call };
  const gaii = slot.gaii;
  const prev = chains.get(gaii) ?? Promise.resolve();
  const next = prev
    .then(() => persistRefusal(storage, gaii, entry, delta))
    .catch((err) => { logger.warn('agent-refusals: note failed, the refusal still stands', { gaii, error: String(err) }); });
  chains.set(gaii, next);
  void next.then(() => { if (chains.get(gaii) === next) chains.delete(gaii); });
}

/** Write whatever the windows hold now and wait for every pending write. For tests and shutdown. */
export async function flushAgentRefusals(): Promise<void> {
  for (const slot of slots.values()) {
    if (slot.timer) { clearTimeout(slot.timer); slot.timer = null; }
    if (slot.pending > 0) writeSlot(slot);
  }
  await Promise.all([...chains.values()]);
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no refusal of the account's
 * agents is noted from now on, the refusals waiting in their windows are dropped, and the writes in
 * progress answer first, so the cascade deletes what they stored. A waiting refusal alone did no
 * harm, because the note reads the agent first and the cascade removes it; a note that had read the
 * agent before the cascade was stored after it. The returned function ends the hold, after the cascade.
 */
export async function holdAgentRefusalsForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  for (const [key, slot] of slots) {
    if (!ErasureHolds.isOf(slot.gaii, account)) continue;
    if (slot.timer) { clearTimeout(slot.timer); slot.timer = null; }
    slots.delete(key);
  }
  // A chain never rejects (writeSlot catches a failed note, and a decline stores a tail that cannot).
  for (;;) {
    const writes = [...chains].filter(([gaii]) => ErasureHolds.isOf(gaii, account)).map(([, chain]) => chain);
    if (writes.length === 0) break;
    await Promise.all(writes);
  }
  return release;
}

function sameEntry(e: AgentRefusalEntry, needed: string[], call: string): boolean {
  return e.call === call && e.needed.length === needed.length && e.needed.every((s) => needed.includes(s));
}

function asRefusals(value: unknown, agentGaii: string): AgentRefusalsRecord {
  const v = value as Partial<AgentRefusalsRecord> | null;
  if (!v || v.spec !== AGENT_REFUSALS_SPEC || !Array.isArray(v.entries)) return { spec: AGENT_REFUSALS_SPEC, agentGaii, entries: [] };
  return { spec: AGENT_REFUSALS_SPEC, agentGaii, entries: v.entries as AgentRefusalEntry[] };
}

async function persistRefusal(
  storage: Storage,
  gaii: string,
  noted: { needed: string[]; anyOf: boolean; call: string },
  delta: { count: number; firstAt: string; lastAt: string },
): Promise<void> {
  const parsed = parseGAII(gaii);
  if (!parsed) return;
  const ownerGhii = ownerGhiiOf(gaii);
  const key = agentRefusalsKey(parsed.agent);
  const agent = await storage.getAgent(gaii);
  if (!agent) return;
  const held = agent.defaultScopes ?? ['*'];
  // Only the words the agent's record lacks are its refusal: a refusal text can also list what the
  // caller holds, and the owner was then asked for 48 permissions the agent already had beside the
  // one it lacked (2026-10-28). With none lacking there is nothing the owner can give.
  const lacking = noted.anyOf ? noted.needed : noted.needed.filter((s) => !scopeIsCovered(held, s));
  if (lacking.length === 0) return;
  const entry = { ...noted, needed: lacking };
  // On the record's version (record-cas.ts updateRecord): the per-agent chain above orders writes in
  // one process only, so a note or a decline from another process at the same moment is merged with
  // rather than written over. What is decided below is the last, written attempt's.
  let at: AgentRefusalEntry | undefined;
  let stillOpen = false;
  let merged!: AgentRefusalEntry;
  let kept: AgentRefusalEntry[] = [];
  await updateRecord<AgentRefusalsRecord>(storage, ownerGhii, key, (v) => asRefusals(v, gaii), (rec) => {
    at = rec.entries.find((e) => sameEntry(e, entry.needed, entry.call));
    // A closed entry starts over: the permission was granted and then taken away again, or the old
    // one aged out, and a count carried across that gap would describe two different situations.
    stillOpen = !!at && openRefusals([at], held, Date.now()).length === 1;
    // The owner declines a PERMISSION, not a route: a new call refused for the same scopes an open,
    // declined refusal needed is declined with it, so the agent trying another door does not ask again.
    const declinedBefore = rec.entries.find((e) => e.declinedAt && e !== at
      && openRefusals([e], held, Date.now()).length === 1 && sameEntry(e, entry.needed, e.call))?.declinedAt;
    merged = at && stillOpen
      ? { ...at, anyOf: entry.anyOf, count: at.count + delta.count, lastAt: delta.lastAt }
      : {
        needed: entry.needed, anyOf: entry.anyOf, call: entry.call, count: delta.count, firstAt: delta.firstAt, lastAt: delta.lastAt,
        ...(declinedBefore ? { declinedAt: declinedBefore } : {}),
      };
    const others = rec.entries.filter((e) => e !== at);
    kept = openRefusals(others, held, Date.now())
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      .slice(0, REFUSAL_MAX_ENTRIES - 1);
    return { spec: AGENT_REFUSALS_SPEC, agentGaii: gaii, entries: [merged, ...kept] } satisfies AgentRefusalsRecord;
  }, { tag: 'agent-refusals', tags: ['agent-refusals', 'system'], visibility: 'owner' });
  // Newly opened, not declined, and no other open refusal already asks for the same words: ask the
  // person once. For an any-of refusal one word is enough, so the first is what the person is asked.
  const opened = !(at && stillOpen) && !merged.declinedAt;
  const words = entry.anyOf ? entry.needed.slice(0, 1) : entry.needed;
  if (opened && openedListener && !kept.some((e) => sameEntry(e, entry.needed, e.call))) {
    await Promise.resolve(openedListener(ownerGhii, agent, words, entry.call)).catch((err: unknown) => {
      logger.warn('agent-refusals: the opened-refusal listener failed; the refusal is still noted', { gaii, error: String(err) });
    });
  }
  await noteOpenTasks(storage, gaii, merged);
  // The owner's open agents page reloads on this, so the refusal reaches the card without a reload.
  emitChange('agents', ownerGhii);
}

/** The English sentence stored on the task event. The task view says it in the reader's language. */
export function refusalSentence(e: { needed: string[]; anyOf: boolean; call: string }): string {
  const words = e.needed.join(e.anyOf ? '" or "' : '" and "');
  return `AIMEAT refused this agent's call ${e.call}: it needs the permission "${words}". The owner grants it in Settings & Controls > Agents > Manage access rights.`;
}

/**
 * Put the refusal on the agent's open tasks, once per task: a task that waits on this agent may
 * wait because of it, and the task is where the person who ordered the work looks. The event type
 * `scope_denied` is written by the node only; the event route does not accept it from an agent.
 */
async function noteOpenTasks(storage: Storage, gaii: string, e: AgentRefusalEntry): Promise<void> {
  const { tasks } = await storage.listAgentTasks(gaii, { perPage: 50 });
  const open = tasks.filter((t: AgentTaskRecord) => OPEN_TASK_STATUSES.has(t.status)).slice(0, TASK_NOTE_MAX_TASKS);
  for (const task of open) {
    const { events } = await storage.listTaskEvents(task.id, { page: 1, perPage: 100 });
    const already = events.some((ev) => ev.type === 'scope_denied'
      && (ev.details as { call?: unknown } | undefined)?.call === e.call
      && JSON.stringify((ev.details as { needed?: unknown } | undefined)?.needed) === JSON.stringify(e.needed));
    if (already) continue;
    await storage.appendTaskEvent({
      id: randomUUID(),
      taskId: task.id,
      type: 'scope_denied',
      message: refusalSentence(e),
      details: { needed: e.needed, any_of: e.anyOf, call: e.call },
      timestamp: e.lastAt,
    });
  }
}

/* ── The approval record ──────────────────────────────────────────────────────────────────────── */

/** Record what an approval was asked for and what it granted. Never throws. */
export async function recordAgentScopeRequest(
  storage: Storage,
  args: { gaii: string; requested: string[] | null | undefined; granted: string[]; approvedBy: string },
): Promise<void> {
  const parsed = parseGAII(args.gaii);
  if (!parsed) return;
  const ownerGhii = ownerGhiiOf(args.gaii);
  const key = agentScopeRequestKey(parsed.agent);
  const now = new Date().toISOString();
  try {
    const existing = await storage.getMemory(ownerGhii, key);
    const value: AgentScopeRequest = {
      spec: AGENT_SCOPE_REQUEST_SPEC,
      agentGaii: args.gaii,
      requested: Array.isArray(args.requested) && args.requested.length > 0 ? [...args.requested] : null,
      granted: [...args.granted],
      approvedBy: args.approvedBy,
      at: now,
    };
    await storage.setMemory({
      key,
      ownerGaii: ownerGhii,
      value,
      visibility: 'owner',
      tags: ['agent-scope-request', 'system'],
      ttlHours: null,
      version: (existing?.version ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  } catch (err) {
    logger.warn('agent-refusals: scope request not recorded, the approval stands', { gaii: args.gaii, error: String(err) });
  }
}

/* ── Reading ──────────────────────────────────────────────────────────────────────────────────── */

/**
 * The refusals that still stand: the agent still lacks the permission, and the refusal is younger
 * than REFUSAL_KEEP_DAYS. With `since`, only those refused at or after it (the run-window question
 * a runtime asks after a run). Newest first.
 */
export function openRefusals(entries: AgentRefusalEntry[], heldScopes: readonly string[], nowMs: number, since?: string): AgentRefusalEntry[] {
  const oldest = new Date(nowMs - REFUSAL_KEEP_DAYS * 86_400_000).toISOString();
  return entries
    .filter((e) => Array.isArray(e.needed) && e.needed.length > 0 && typeof e.lastAt === 'string')
    .filter((e) => e.lastAt >= oldest && (!since || e.lastAt >= since))
    .filter((e) => {
      const covered = e.needed.map((s) => scopeIsCovered(heldScopes, s));
      const resolved = e.anyOf ? covered.some(Boolean) : covered.every(Boolean);
      return !resolved;
    })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

function asRequest(value: unknown): AgentScopeRequest | null {
  const v = value as Partial<AgentScopeRequest> | null;
  if (!v || v.spec !== AGENT_SCOPE_REQUEST_SPEC || !Array.isArray(v.granted)) return null;
  return v as AgentScopeRequest;
}

export interface AgentAccess {
  refusals: AgentRefusalEntry[];
  request: AgentScopeRequest | null;
}

/**
 * What a read must see that the stored record does not hold yet. A refusal inside the one-minute
 * write window waits in its slot for the timer, and the first write of a refusal is still in flight
 * when the 403 reaches the caller. A run that asks right after it ended, with its own start as
 * `since`, would read the previous run's time and complete. Found by crewaimeat-dev on 2026-09-30:
 * two runs refused within a minute, the second completed. So a read waits for this agent's writes in
 * flight, then lays the refusals still waiting in memory over what the record holds.
 */
async function settledEntries(gaii: string, stored: AgentRefusalEntry[]): Promise<AgentRefusalEntry[]> {
  // A chain never rejects: writeSlot catches a failed note, and a decline stores a tail that cannot.
  await chains.get(gaii);
  const out = stored.map((e) => ({ ...e }));
  for (const slot of slots.values()) {
    if (slot.gaii !== gaii || slot.pending === 0) continue;
    // A written entry keeps only the words the agent lacked (persistRefusal), so the slot that wrote it
    // may name more: the entry whose words are all in the slot's, on the same call, is that one.
    const at = out.find((e) => sameEntry(e, slot.needed, slot.call))
      ?? (slot.anyOf ? undefined : out.find((e) => !e.anyOf && e.call === slot.call && e.needed.every((s) => slot.needed.includes(s))));
    if (at) {
      at.count += slot.pending;
      if (slot.lastPendingAt > at.lastAt) at.lastAt = slot.lastPendingAt;
    } else {
      // A permission the owner declined stays declined on a new route here too, as it will be once written.
      const declinedAt = out.find((e) => e.declinedAt && sameEntry(e, slot.needed, e.call))?.declinedAt;
      out.push({
        needed: slot.needed, anyOf: slot.anyOf, call: slot.call, count: slot.pending, firstAt: slot.firstPendingAt, lastAt: slot.lastPendingAt,
        ...(declinedAt ? { declinedAt } : {}),
      });
    }
  }
  return out;
}

export async function readAgentAccess(
  storage: Storage,
  ownerGhii: string,
  agentName: string,
  heldScopes: readonly string[],
  since?: string,
): Promise<AgentAccess> {
  const gaii = `${agentName}#${ownerGhii}`;
  // A write in flight lands before the record is read (a chain never rejects, see settledEntries).
  await chains.get(gaii);
  const [refusals, request] = await Promise.all([
    storage.getMemory(ownerGhii, agentRefusalsKey(agentName)),
    storage.getMemory(ownerGhii, agentScopeRequestKey(agentName)),
  ]);
  const stored = refusals ? asRefusals(refusals.value, agentName).entries : [];
  return {
    refusals: openRefusals(await settledEntries(gaii, stored), heldScopes, Date.now(), since),
    request: request ? asRequest(request.value) : null,
  };
}

/**
 * Every agent of one owner in one list read, keyed by agent name, with every entry (not only the
 * open ones): the caller knows each agent's scopes and passes them to openRefusals.
 */
export async function readOwnerAgentAccess(
  storage: Storage,
  ownerGhii: string,
): Promise<Map<string, { entries: AgentRefusalEntry[]; request: AgentScopeRequest | null }>> {
  const out = new Map<string, { entries: AgentRefusalEntry[]; request: AgentScopeRequest | null }>();
  const rows = await storage.listMemory(ownerGhii, { prefix: 'audit.agents.' });
  for (const row of rows) {
    const m = /^audit\.agents\.(.+)\.(refusals|scope-request)$/.exec(row.key);
    if (!m) continue;
    const slot = out.get(m[1]) ?? { entries: [], request: null };
    if (m[2] === 'refusals') slot.entries = asRefusals(row.value, m[1]).entries;
    else slot.request = asRequest(row.value);
    out.set(m[1], slot);
  }
  // The refusals still waiting in memory, as readAgentAccess does, for every agent of this owner
  // that has one (an agent with no record yet gets its entry from the slot alone).
  const waiting = new Set([...slots.values()].filter((s) => s.pending > 0 && ownerGhiiOf(s.gaii) === ownerGhii).map((s) => s.gaii));
  for (const gaii of waiting) {
    const name = parseGAII(gaii)?.agent;
    if (!name) continue;
    const slot = out.get(name) ?? { entries: [], request: null };
    slot.entries = await settledEntries(gaii, slot.entries);
    out.set(name, slot);
  }
  return out;
}

/** The wire shape of one refusal, as the agent list, the refusals route and the MCP tools give it. */
export interface AgentRefusalView {
  needed: string[];
  any_of: boolean;
  call: string;
  count: number;
  first_at: string;
  last_at: string;
  /** The owner declined to give the permission; the owner's views leave it out. */
  declined: boolean;
}

export function refusalView(e: AgentRefusalEntry): AgentRefusalView {
  return { needed: e.needed, any_of: e.anyOf, call: e.call, count: e.count, first_at: e.firstAt, last_at: e.lastAt, declined: !!e.declinedAt };
}

export function scopeRequestView(r: AgentScopeRequest | null): { requested: string[] | null; granted: string[]; at: string } | null {
  return r ? { requested: r.requested, granted: r.granted, at: r.at } : null;
}

/**
 * The two fields an agent row carries: `refusals`, the open ones, and `scope_request`, the last
 * approval (null when it was approved before this was recorded, or not through device authorization).
 */
export function agentAccessView(
  heldScopes: readonly string[],
  slot: { entries: AgentRefusalEntry[]; request: AgentScopeRequest | null } | undefined,
  nowMs = Date.now(),
): { refusals: AgentRefusalView[]; scope_request: ReturnType<typeof scopeRequestView> } {
  return {
    // The owner's view: a refusal the owner declined is answered, so it is not shown again.
    refusals: openRefusals(slot?.entries ?? [], heldScopes, nowMs).filter((e) => !e.declinedAt).map(refusalView),
    scope_request: scopeRequestView(slot?.request ?? null),
  };
}

/** What readOwnerAgentAccessOrMarker answers when the refusal notes could not be read. */
export const AGENT_ACCESS_UNREADABLE = 'unreadable' as const;
export type OwnerAgentAccess = Awaited<ReturnType<typeof readOwnerAgentAccess>> | typeof AGENT_ACCESS_UNREADABLE;

/**
 * readOwnerAgentAccess for a list that must still answer when the notes cannot be read: the failure
 * is logged and answered with AGENT_ACCESS_UNREADABLE, never with an empty map, because an empty map
 * reads as "nothing was refused" (feature-list audit #30). GET /v1/agents and aimeat_agents_list
 * both read through this, so both answer the same field.
 */
export async function readOwnerAgentAccessOrMarker(
  storage: Storage, ownerGhii: string, where: string,
): Promise<OwnerAgentAccess> {
  try {
    return await readOwnerAgentAccess(storage, ownerGhii);
  } catch (err) {
    logger.warn(`${where}: refusal notes not read, the list says so on every agent`, { error: String(err) });
    return AGENT_ACCESS_UNREADABLE;
  }
}

/**
 * The access fields of one agent row. When the notes could not be read, `refusals` and
 * `scope_request` are null and `refusals_unreadable` is true, so a reader can tell "none" from
 * "not known" (feature-list audit #30).
 */
export function agentAccessFields(
  heldScopes: readonly string[], access: OwnerAgentAccess, agentName: string,
): ReturnType<typeof agentAccessView> | { refusals: null; scope_request: null; refusals_unreadable: true } {
  if (access === AGENT_ACCESS_UNREADABLE) return { refusals: null, scope_request: null, refusals_unreadable: true };
  return agentAccessView(heldScopes, access.get(agentName));
}

/**
 * The owner declines to give the permissions behind the agent's open refusals: every open refusal
 * when `needed` is omitted, else those that needed any of the listed scopes. Returns how many were
 * declined. Written in the same per-agent order as the refusal notes, so a refusal arriving at the
 * same moment cannot undo the decision or be lost by it.
 */
export async function declineRefusals(storage: Storage, gaii: string, needed?: string[]): Promise<number> {
  const parsed = parseGAII(gaii);
  if (!parsed) return 0;
  let declined = 0;
  const run = async () => {
    const agent = await storage.getAgent(gaii);
    if (!agent) return;
    const ownerGhii = ownerGhiiOf(gaii);
    const key = agentRefusalsKey(parsed.agent);
    // On the record's version, so a refusal noted by another process at the same moment is kept and
    // the decline is not written over (record-cas.ts updateRecord).
    await updateRecord<AgentRefusalsRecord | null>(storage, ownerGhii, key, (v) => (v === undefined ? null : asRefusals(v, gaii)), (rec) => {
      declined = 0;
      if (!rec) return UNCHANGED;
      const open = new Set(openRefusals(rec.entries, agent.defaultScopes ?? ['*'], Date.now()));
      const now = new Date().toISOString();
      const entries = rec.entries.map((e) => {
        if (!open.has(e) || e.declinedAt) return e;
        if (needed && !e.needed.some((s) => needed.includes(s))) return e;
        declined += 1;
        return { ...e, declinedAt: now };
      });
      if (declined === 0) return UNCHANGED;
      return { spec: AGENT_REFUSALS_SPEC, agentGaii: gaii, entries } satisfies AgentRefusalsRecord;
    }, { tag: 'agent-refusals', tags: ['agent-refusals', 'system'], visibility: 'owner' });
    if (declined === 0) return;
    emitChange('agents', ownerGhii);
  };
  const next = (chains.get(gaii) ?? Promise.resolve()).then(run);
  // The chain holds a promise that cannot reject, so a failed decline does not stop later notes;
  // this caller still receives the failure from `next`.
  const tail = next.then(() => undefined, () => undefined);
  chains.set(gaii, tail);
  try {
    await next;
  } finally {
    if (chains.get(gaii) === tail) chains.delete(gaii);
  }
  return declined;
}

/**
 * The agent is removed: its refusals and its approval record go with it, as far as `scope` reaches
 * (clearing.ts). Answers the steps left open. The refusals waiting in its windows are dropped first and
 * its writes in progress answer: a note that read the agent before its record went would store the record
 * again.
 */
export async function forgetAgentAccess(storage: Storage, ownerGhii: string, agentName: string, scope: ClearingScope = {}): Promise<RemovalStep[]> {
  const gaii = `${agentName}#${ownerGhii}`;
  for (const [key, slot] of slots) {
    if (slot.gaii !== gaii) continue;
    if (slot.timer) { clearTimeout(slot.timer); slot.timer = null; }
    slots.delete(key);
  }
  await chains.get(gaii);
  const left: RemovalStep[] = [];
  await clearStep(scope, left, 'refusals', () => deleteFrom(storage, ownerGhii, agentRefusalsKey(agentName), scope.before), { agent: gaii });
  await clearStep(scope, left, 'scope request', () => deleteFrom(storage, ownerGhii, agentScopeRequestKey(agentName), scope.before), { agent: gaii });
  return left;
}
