/**
 * @file src/services/goals/goals-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading and writing one agent goal record, and deciding who may read or change it.
 *   Every write goes through updateRecord (services/record-cas.ts), so two agents taking the same open
 *   work at the same moment cannot both win: the second write finds a newer version, reads again and
 *   sees the work taken. The prefix `agent-goals.` is service-owned (utils/reserved-keys.ts), so no memory
 *   route writes a goal for anyone and this file is its one writer.
 *
 *   WHO MAY DO WHAT. A goal belongs to its owner. The owner in person reads and changes everything. An
 *   agent of the same owner reads the owner's goals with task:read and acts with task:write: it takes
 *   open work it is allowed to take, leaves the next work in a goal it works in, and, when it is the
 *   goal's coordinator, does what the goal's permissions allow. An app, an ecosystem app, a visitor and
 *   the anonymous identity are refused: a goal moves the owner's agents, which is the owner's to decide.
 * @structure GoalError · parseGoal() · readGoal() · listGoals() · updateGoal() · removeGoal() · goalAccess() · agentNameOf() · newId()
 * @usage const g = await readGoal(deps, ownerGhii, id); await updateGoal(deps, ownerGhii, id, cur => ({ ...cur }));
 * @version-history
 *   2026-12-26 — removeGoal(): a goal is removed on the version its check passed, with its results,
 *     its job records and its id in the parent (security review portion 71, F-948fe4d915, F-1349dee65f).
 *   v1.0.2 — 2026-12-05 — listGoals takes storage alone: the node's time sum reads goals without the config (services/value/time-saved.ts).
 *   v1.0.1 — 2026-11-28 — goalAccess refuses caller.anonymous, which covers the minted anonymous token (secaudit2026nov26).
 *   v1.0.0 — 2026-10-25 — Initial (session cc-jouni-goals).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { CAS_ATTEMPTS, casPause, updateRecord, UNCHANGED } from '../record-cas.js';
import { parseGAII, localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import {
  GOAL_PREFIX, GOAL_TAG, MAX_LOG, MAX_CHANGES, MODEL_RUN_PREFIX, goalKey, resultsKey, type GoalRecord, type GoalLogEntry,
} from './goals-types.js';

export interface GoalDeps { storage: Storage; config: AimeatConfig }

/** A refusal every door renders in its own shape: an HTTP status and code, or `CODE: message`. */
export class GoalError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export function newId(prefix: string): string {
  return `${prefix}-${randomBytes(6).toString('hex')}`;
}

/** The stored value as a goal record, or null when it is not one. */
export function parseGoal(value: unknown): GoalRecord | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<GoalRecord>;
  if (v.type !== GOAL_TAG || typeof v.id !== 'string' || !Array.isArray(v.works)) return null;
  return v as GoalRecord;
}

export async function readGoal(deps: GoalDeps, ownerGhii: string, id: string): Promise<GoalRecord | null> {
  if (!/^[a-z0-9-]{4,64}$/.test(id)) return null;
  const rec = await deps.storage.getMemory(ownerGhii, goalKey(id));
  return parseGoal(rec?.value);
}

/** Every goal of one owner, newest change first. Needs storage only, so a reader without the config can call it. */
export async function listGoals(deps: Pick<GoalDeps, 'storage'>, ownerGhii: string): Promise<GoalRecord[]> {
  const rows = await deps.storage.listMemory(ownerGhii, { prefix: GOAL_PREFIX });
  return rows.map(r => parseGoal(r.value)).filter((g): g is GoalRecord => !!g)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Change one goal on its version. `mutate` may run more than once on a conflict, so it reads only what
 * it is given. It answers UNCHANGED to write nothing, or throws a GoalError to refuse. The log and the
 * change list are trimmed here, once, so no caller can grow the record past its caps.
 */
export async function updateGoal(
  deps: GoalDeps, ownerGhii: string, id: string,
  mutate: (cur: GoalRecord) => GoalRecord | typeof UNCHANGED | Promise<GoalRecord | typeof UNCHANGED>,
): Promise<GoalRecord> {
  let missing = false;
  const out = await updateRecord<GoalRecord | null>(
    deps.storage, ownerGhii, goalKey(id), parseGoal,
    async cur => {
      if (!cur) { missing = true; return UNCHANGED; }
      const next = await mutate(cur);
      if (next === UNCHANGED) return UNCHANGED;
      next.updatedAt = new Date().toISOString();
      if (next.log.length > MAX_LOG) next.log = next.log.slice(-MAX_LOG);
      if (next.changes.length > MAX_CHANGES) next.changes = next.changes.slice(-MAX_CHANGES);
      return next;
    },
    { tag: GOAL_TAG, visibility: 'owner' },
  );
  if (missing || !out) throw new GoalError(404, 'NOT_FOUND', `No goal ${id}.`);
  emitChange('goals', ownerGhii);
  return out;
}

/** Write a new goal; refuses when the id is taken. */
export async function createGoalRecord(deps: GoalDeps, ownerGhii: string, goal: GoalRecord): Promise<GoalRecord> {
  let taken = false;
  const out = await updateRecord<GoalRecord | null>(
    deps.storage, ownerGhii, goalKey(goal.id), parseGoal,
    cur => { if (cur) { taken = true; return UNCHANGED; } return goal; },
    { tag: GOAL_TAG, visibility: 'owner' },
  );
  if (taken || !out) throw new GoalError(409, 'CONFLICT', `A goal ${goal.id} exists already.`);
  emitChange('goals', ownerGhii);
  return out;
}

/**
 * Remove one goal, on the version `check` passed: `check` throws a GoalError to refuse. A goal that
 * changed after the read is read and checked again, so a decline that meets an approve sees the goal
 * active and is refused, instead of removing a goal that runs (F-948fe4d915). With the goal go the
 * records that hold its content: the model works' answers (resultsKey), the record a job writes its
 * answer to (runKey), and its id in its parent's subgoals (F-1349dee65f).
 */
export async function removeGoal(
  deps: GoalDeps, ownerGhii: string, id: string, check: (cur: GoalRecord) => void, who: string,
): Promise<void> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    if (attempt) await casPause(attempt - 1);
    const rec = await deps.storage.getMemory(ownerGhii, goalKey(id));
    const cur = parseGoal(rec?.value);
    if (!rec || !cur) throw new GoalError(404, 'NOT_FOUND', `No goal ${id}.`);
    check(cur);
    if (!(await deps.storage.deleteMemoryIfVersion(ownerGhii, goalKey(id), rec.version, who))) continue;
    emitChange('goals', ownerGhii);
    await removeGoalRecords(deps, ownerGhii, cur, who);
    return;
  }
  throw new GoalError(409, 'CONFLICT', `The goal ${id} changed while it was being removed; read it again.`);
}

/** The records beside a removed goal. Each is removed on its own; one that fails is logged and left. */
async function removeGoalRecords(deps: GoalDeps, ownerGhii: string, goal: GoalRecord, who: string): Promise<void> {
  const runs = await deps.storage.listMemory(ownerGhii, { prefix: `${MODEL_RUN_PREFIX}${goal.id}.` })
    .catch(err => { logger.warn('goal: listing a removed goal\'s job records failed', { goalId: goal.id, error: String(err) }); return []; });
  for (const key of [resultsKey(goal.id), ...runs.map(r => r.key)]) {
    await deps.storage.deleteMemory(ownerGhii, key, who)
      .catch(err => logger.warn('goal: removing a record of a removed goal failed', { key, error: String(err) }));
  }
  if (!goal.parentGoalId) return;
  await updateGoal(deps, ownerGhii, goal.parentGoalId, cur => cur.subgoals.includes(goal.id)
    ? { ...cur, subgoals: cur.subgoals.filter(s => s !== goal.id) } : UNCHANGED)
    .catch(err => { if (!(err instanceof GoalError && err.status === 404)) logger.warn('goal: removing a subgoal from its parent failed', { goalId: goal.id, error: String(err) }); });
}

export function logEntry(who: string, kind: GoalLogEntry['kind'], what: string, extra: Partial<GoalLogEntry> = {}): GoalLogEntry {
  return { at: new Date().toISOString(), who, kind, what, ...extra };
}

/**
 * The account-local agent name of an agent principal of this owner, or null. The account is read with
 * localAccountOf, so an agent of another node whose owner has the same local name is not this owner's.
 */
export function agentNameOf(principal: string, ownerName: string): string | null {
  const p = parseGAII(principal);
  return p && localAccountOf(principal) === ownerName ? p.agent : null;
}

export interface GoalAccess {
  ownerGhii: string;
  ownerName: string;
  /** The account holder in person. */
  person: boolean;
  /** The calling agent's name, when an agent of this owner calls. */
  agent: string | null;
  /** How the caller is named in a goal's log. */
  who: string;
}

/**
 * Who the caller is to the owner's goals, or a refusal. `write` asks for task:write, a read for
 * task:read; the owner in person passes both, as requireScope does everywhere.
 */
export function goalAccess(caller: CallerContext, mode: 'read' | 'write'): GoalAccess {
  if (caller.visitor || caller.anonymous) throw new GoalError(403, 'FORBIDDEN', 'Goals belong to an account on this node; sign in as its owner or one of its agents.');
  if (caller.kind === 'app' || caller.kind === 'ecosystem') throw new GoalError(403, 'FORBIDDEN', 'An app cannot read or move its owner\'s goals; the owner or one of the owner\'s agents can.');
  const word = mode === 'read' ? 'task:read' : 'task:write';
  if (!caller.has(word)) throw new GoalError(403, 'SCOPE_DENIED', `This needs the permission ${word}.`);
  const agent = caller.kind === 'agent' ? agentNameOf(caller.principal, caller.owner) : null;
  if (caller.kind === 'agent' && !agent) throw new GoalError(403, 'FORBIDDEN', 'Only an agent of this account may act on its goals.');
  return {
    ownerGhii: caller.ownerGhii,
    ownerName: caller.owner,
    person: caller.inPerson,
    agent,
    who: caller.inPerson ? 'owner' : caller.principal,
  };
}

/** True when the caller may change the goal as its owner would: the person, or its coordinator. */
export function actsForOwner(access: GoalAccess, goal: GoalRecord): boolean {
  return access.person || (!!access.agent && goal.coordinator === access.agent);
}
