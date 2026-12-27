/**
 * @file src/services/agent/workplace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an agent's finished work goes: the owner names one workspace, and from then on
 *   the result of each task the agent completes is shared with that workspace's members.
 *
 *   THE DEFAULT IS THE AGENT'S OWN MEMORY. With no workplace set, a result is a record in the
 *   agent's namespace that only the owner reads. Setting a workplace does not move or copy
 *   anything: when a task completes, the node changes the visibility of that task's result records
 *   from private to `workspace`, with the workspace as their `workspaceRef`. The records stay the
 *   owner's, in the agent's namespace, and the members of the workspace may read them.
 *
 *   WHY THE NODE DOES IT AND NOT THE AGENT. An agent told in its prompt to "also publish to the
 *   workspace" does it when its model remembers to. The owner chose a place on a page, and a choice
 *   made on a page has to hold for every task; so the step runs on the evidence of a completed
 *   task, in services/task/task-fanout.ts, as the open-item close does.
 *
 *   IT ONLY EVER WIDENS PRIVATE TO THIS WORKSPACE. A record the agent already made public, or shared
 *   with a group or another workspace, is left as the agent wrote it. Work finished before the
 *   workplace was set is not touched: the owner chose where work goes from now on.
 *
 *   The stored record and its read are services/agent/ties.ts; this file is the write and the step.
 *   The interfaces set and clear a workplace through services/team/workplace-gate.ts moveWorkplace,
 *   which asks the team's approval gate first.
 * @structure workplaceRefusal · workplaceVersion · WORKPLACE_MOVED · setWorkplace · clearWorkplace · noteWorkplaceAsk · askedWorkplace ·
 *   shareFinishedWork
 * @usage await setWorkplace({ config, storage }, caller, 'morning-news', { organismId, workspaceId });
 * @version-history
 *   2026-12-27 — setWorkplace and clearWorkplace take the version that was read: an agent's change and an
 *     approved one are made on it, so neither replaces a place the owner chose meanwhile (security review portion 80).
 *   2026-12-26 — workplaceRefusal: the checks of a set or a clear on their own, and the moves that wait
 *     for a team's lead kept in the record (security review portion 80, 80-7).
 *   2026-12-26 — shareFinishedWork asks the membership through readActiveWorkplace (ties.ts), which the
 *     team's approval gate and the directives ask too; no behaviour change (security review portion 62).
 *   2026-12-23 — listWorkspaces comes from place/workspace-list.ts; no behaviour change.
 *   2026-12-16 — shareFinishedWork shares nothing into a place whose agents' work a lead stopped
 *     (placeStopOf); the result stays private (security review portion 19, F-fa772c5099).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.0.0 — 2026-10-11 — Initial (wish-agentista-sovellukseen-sovelluksen-teko-agentin-j-lkeen-ja-a,
 *     decision "From an agent to an app", ruling 4).
 */
import { randomInt } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentTaskRecord } from '../../storage/interface.js';
import type { MemoryRecord } from '../../storage/types/commerce.js';
import { buildGAII, ownerGhiiOf, isValidAgentName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { listWorkspaces } from '../place/workspace-list.js';
import { placeStopOf } from '../agent-record/stop-rules.js';
import {
  readActiveWorkplace, readWorkplace, workplaceKey, WORKPLACE_SPEC, WORKPLACE_TAG, type WorkplaceAsk, type WorkplaceRecord,
} from './ties.js';

interface Deps { config: AimeatConfig; storage: Storage }

/** Who is asking, in the terms every door already resolves. */
export interface WorkplaceCaller {
  /** resolveIdentity(req.auth!) over REST, the session principal over MCP. */
  principal: string;
  /** The account the caller acts for: `req.auth.owner` on every principal. */
  ownerName: string;
  roles: string[];
  scopes: string[];
}

export type WorkplaceOutcome =
  | { ok: true; workplace: WorkplaceRecord | null }
  | { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): Extract<WorkplaceOutcome, { ok: false }> => ({ ok: false, status, code, message });

/** The stored record as every interface answers with it, or null when the work stays with the agent. */
export function workplaceView(record: WorkplaceRecord | null): { organism_id: string; workspace_id: string; since: string } | null {
  return record ? { organism_id: record.organismId, workspace_id: record.workspaceId, since: record.since } : null;
}

/** How many result records one completion shares. A task names one key, or tags a handful. */
const SHARE_LIMIT = 20;

/** The caller's own agent by name, or a refusal. Another account's agent answers as not found. */
async function ownAgent(deps: Deps, caller: WorkplaceCaller, agentName: string): Promise<Extract<WorkplaceOutcome, { ok: false }> | null> {
  // A granted app and an ecosystem app act inside one app's fence. Where an agent's results are
  // shared is the owner's decision, made in person or through an agent of theirs.
  if (caller.roles.includes('app') || caller.roles.includes('ecosystem')) {
    return refuse(403, 'FORBIDDEN', 'An app cannot say where an agent\'s work goes. The owner or one of their agents does.');
  }
  if (!isValidAgentName(agentName)) return refuse(400, 'INVALID_INPUT', 'Name one of your own agents.');
  const agent = await deps.storage.getAgent(buildGAII(agentName, caller.ownerName, deps.config.nodeId));
  if (!agent || agent.owner !== caller.ownerName) {
    return refuse(404, 'AGENT_NOT_FOUND', `You have no agent called "${agentName}".`);
  }
  return null;
}

/**
 * Why the caller cannot set this place, or clear it (`place` null), or null when they can.
 *
 * The owner must be an active member of the organism: a person shares their agent's work into a
 * place they are in, never into one they only know the id of.
 */
export async function workplaceRefusal(
  deps: Deps, caller: WorkplaceCaller, agentName: string,
  place: { organismId: unknown; workspaceId: unknown } | null,
): Promise<Extract<WorkplaceOutcome, { ok: false }> | null> {
  const refused = await ownAgent(deps, caller, agentName);
  if (refused || !place) return refused;
  const { organismId, workspaceId } = place;
  if (typeof organismId !== 'string' || !organismId || typeof workspaceId !== 'string' || !workspaceId) {
    return refuse(400, 'INVALID_INPUT', 'Name the place with organism_id and workspace_id.');
  }
  const organism = await deps.storage.getOrganism(organismId);
  const membership = organism ? await deps.storage.getMembership(organismId, caller.ownerName) : null;
  // One answer for "no such organism" and "not yours to share into", so an id cannot be probed.
  if (!organism || !membership || membership.status !== 'active') {
    return refuse(404, 'NOT_FOUND', 'You are not a member of an organism with that id.');
  }
  const workspaces = await listWorkspaces(deps.storage, organismId);
  if (!workspaces.some(w => w.id === workspaceId && !w.archived)) {
    return refuse(404, 'NOT_FOUND', 'That organism has no workspace with that id.');
  }
  return null;
}

/**
 * The version of an agent's workplace record as it is now, or null when there is none. Read before what a
 * change is decided on, and given to setWorkplace or clearWorkplace.
 */
export async function workplaceVersion(storage: Storage, ownerGhii: string, agentName: string): Promise<number | null> {
  return (await storage.getMemoryMeta(ownerGhii, workplaceKey(agentName)))?.version ?? null;
}

/** The refusal of a change whose record is not the one it was decided on any more. */
export const WORKPLACE_MOVED = refuse(409, 'WORKPLACE_CHANGED',
  'The agent\'s place was changed at the same moment, so nothing was changed here. Read where it works now, and ask again if the change is still wanted.');

/**
 * Name the workspace an agent's finished work is shared with. With `version` (workplaceVersion) the change
 * is made only on the record that was read, and answers WORKPLACE_CHANGED otherwise. Without it the change
 * stands over any other: the owner's own, in person.
 */
export async function setWorkplace(
  deps: Deps, caller: WorkplaceCaller, agentName: string,
  place: { organismId: unknown; workspaceId: unknown }, version?: number | null,
): Promise<WorkplaceOutcome> {
  const refused = await workplaceRefusal(deps, caller, agentName, place);
  if (refused) return refused;
  const { organismId, workspaceId } = place as { organismId: string; workspaceId: string };

  const ownerGhii = `${caller.ownerName}@${deps.config.nodeId}`;
  const key = workplaceKey(agentName);
  const row = await deps.storage.getMemory(ownerGhii, key);
  const prior = await readWorkplace(deps.storage, ownerGhii, agentName);
  const same = prior?.organismId === organismId && prior?.workspaceId === workspaceId;
  const now = new Date().toISOString();
  const value: WorkplaceRecord = {
    type: 'aimeat.agent.workplace',
    spec: WORKPLACE_SPEC,
    agentName,
    organismId,
    workspaceId,
    // "Since" is when work started going THERE, so naming the same place again keeps the date.
    since: same && prior ? prior.since : now,
    setBy: caller.principal,
    // Another place is a new choice, and what was asked before it no longer waits.
    ...(same && prior?.asked ? { asked: prior.asked } : {}),
  };
  // Straight to storage, as the other service-owned records are written: the prefix is in
  // SERVICE_OWNED_KEY_PREFIXES (utils/reserved-keys.ts), so every memory route refuses it for every
  // principal, and this service is the one writer. The record is a few ids, so the write service's
  // quota and stamping have nothing to count.
  const record: MemoryRecord = {
    key,
    ownerGaii: ownerGhii,
    value: value as unknown as Record<string, unknown>,
    visibility: 'owner',
    tags: [WORKPLACE_TAG],
    ttlHours: null,
    // A record made again starts at a version of its own, so a change read from the deleted one does not match it.
    version: row ? row.version + 1 : randomInt(1, 1_000_000_000),
    createdAt: row?.createdAt ?? now,
    updatedAt: now,
  };
  if (version === undefined) await deps.storage.setMemory(record);
  else if (version === null) {
    if (!await deps.storage.createMemoryIfAbsent(record)) return WORKPLACE_MOVED;
  } else if (!await deps.storage.setMemoryIfVersion(record, version)) return WORKPLACE_MOVED;
  return { ok: true, workplace: value };
}

/**
 * Back to the default: the agent's work stays in its own memory. Work already shared stays shared.
 * `version` as in setWorkplace.
 */
export async function clearWorkplace(deps: Deps, caller: WorkplaceCaller, agentName: string, version?: number | null): Promise<WorkplaceOutcome> {
  const refused = await ownAgent(deps, caller, agentName);
  if (refused) return refused;
  const ownerGhii = `${caller.ownerName}@${deps.config.nodeId}`;
  // Cleared or chosen again since the caller read it: not this caller's change, also when nothing is set now.
  if (version !== undefined && await workplaceVersion(deps.storage, ownerGhii, agentName) !== version) return WORKPLACE_MOVED;
  if (!(await readWorkplace(deps.storage, ownerGhii, agentName))) return { ok: true, workplace: null };
  const key = workplaceKey(agentName);
  if (version === undefined) await deps.storage.deleteMemory(ownerGhii, key, caller.principal);
  else if (version === null || !await deps.storage.deleteMemoryIfVersion(ownerGhii, key, version, caller.principal)) return WORKPLACE_MOVED;
  return { ok: true, workplace: null };
}

/** How many waiting moves one record keeps; an older one is asked again. */
const ASKS_KEPT = 5;
const askedOf = (record: WorkplaceRecord): WorkplaceAsk[] => (Array.isArray(record.asked) ? record.asked : []);

/** The move this approval waits for, while the record is the one it was asked on. */
export const askedWorkplace = (record: WorkplaceRecord, approval: string): WorkplaceAsk | undefined =>
  askedOf(record).find(a => a.approval === approval);

/**
 * Keep where an agent asked to move, beside the place it works for now, while the approval waits. On the
 * version that was read; a record that no longer names `organismId` is left alone, because its owner chose anew.
 */
export async function noteWorkplaceAsk(
  storage: Storage, ownerGhii: string, agentName: string, ask: WorkplaceAsk & { organismId: string },
): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await storage.getMemory(ownerGhii, workplaceKey(agentName));
    const record = await readWorkplace(storage, ownerGhii, agentName);
    if (!row || !record || record.organismId !== ask.organismId || askedWorkplace(record, ask.approval)) return;
    const asked = [...askedOf(record), { approval: ask.approval, to: ask.to }].slice(-ASKS_KEPT);
    const next = { ...row, value: { ...record, asked } as unknown as Record<string, unknown>, version: row.version + 1, updatedAt: new Date().toISOString() };
    if (await storage.setMemoryIfVersion(next, row.version)) return;
  }
  throw new Error(`the workplace of ${agentName} changed on every attempt to keep a waiting move`);
}

/** The result records of one task: the key its completion named, and what the run tagged with it. */
async function resultRecords(storage: Storage, task: AgentTaskRecord, deliverableKey: string | undefined): Promise<MemoryRecord[]> {
  const byKey = new Map<string, MemoryRecord>();
  if (deliverableKey) {
    const named = await storage.getMemory(task.agentGaii, deliverableKey);
    if (named) byKey.set(named.key, named);
  }
  for (const rec of await storage.listMemory(task.agentGaii, { tags: [`task:${task.id}`] })) {
    if (byKey.size >= SHARE_LIMIT) break;
    byKey.set(rec.key, rec);
  }
  return [...byKey.values()];
}

/**
 * The step a completed task sets off: share its result with the agent's workplace, when it has one.
 * Returns how many records it shared. Never throws into a completion that already happened.
 */
export async function shareFinishedWork(
  deps: Deps, task: AgentTaskRecord, deliverableKey: string | undefined,
): Promise<number> {
  const { storage, config } = deps;
  try {
    const ownerGhii = ownerGhiiOf(task.agentGaii);
    const agentName = task.agentGaii.split('#')[0];
    // The owner may have left the organism since they chose it; then nothing more is shared there.
    const place = await readActiveWorkplace(storage, ownerGhii, agentName);
    if (!place) return 0;
    // A lead stopped the agents' work in this place: nothing an agent made lands there, so the result
    // stays the owner's, private, as every other agent write into a stopped place is refused
    // (stop-rules.ts point 10). It is not shared later: the owner chose where work goes from now on.
    if (placeStopOf(place.organismId)) return 0;

    const ref = `${place.organismId}/${place.workspaceId}`;
    let shared = 0;
    for (const rec of await resultRecords(storage, task, deliverableKey)) {
      if (rec.visibility !== 'private' && rec.visibility !== 'owner') continue;
      // A visibility change of a record that exists: the value, its provenance and its size are
      // untouched, so this is not a new write and does not go through the write service's quota
      // and stamping. The version moves, so a reader's compare-and-swap sees it.
      const next: MemoryRecord = {
        ...rec, visibility: 'workspace', workspaceRef: ref,
        version: rec.version + 1, updatedAt: new Date().toISOString(),
      };
      const done = await storage.setMemoryIfVersion(next, rec.version);
      if (done) shared += 1;
    }
    return shared;
  } catch (err) {
    logger.error('sharing a finished task with the agent\'s workplace failed', { taskId: task.id, error: String(err), node: config.nodeId });
    return 0;
  }
}
