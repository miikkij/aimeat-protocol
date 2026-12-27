/**
 * @file src/services/team/workplace-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Setting and clearing an agent's workplace, as every interface asks it (REST, the MCP
 *   tool, the CLI's tool call). The write is services/agent/workplace.ts; this file adds the team's
 *   approval gate before it.
 *
 *   WHY. The gate holds an agent's sends and payments while its workplace is in the team
 *   (action-gate.ts teamAgentGate), so an agent that moves out of the team is held no more. A move out,
 *   or back to the agent's own memory, asked by anything but the person in person, therefore waits for
 *   a lead as turning the gate off does (action `team:workplace`, gate-hold.ts).
 *
 *   WHAT NEVER WAITS. The person's own change, a place in the same team, an agent in no team or in one
 *   whose gate is off, and a workplace that counts no more because the team is gone or the owner is no
 *   longer in it. Removing the agent and erasing the account do not come here.
 *
 *   ON A YES THE CHANGE HAPPENS BY ITSELF. The endpoint that takes the decision runs
 *   applyApprovedWorkplace. The destination is kept in the owner's own workplace record and not in the
 *   approval, because every member of the team may read an approval and the destination can be a place
 *   they are not in. When the owner chose another place meanwhile, nothing is changed, also when they choose
 *   it while the yes is being carried out: the change is written on the version it was decided on.
 * @structure moveWorkplace · isWorkplaceMove · applyApprovedWorkplace · WorkplaceMove
 * @usage
 *   const out = await moveWorkplace({ config, storage }, caller, 'claude', { organismId, workspaceId });
 *   if (!out.ok) → answer out.status with out.code, out.message and out.details
 * @version-history
 *   v1.1.0 — 2026-12-27 — An archived team holds a move out too. An agent's move and an approved one are made on
 *     the record they were decided on, and again on the one there is now when it changed (security review portion 80).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 80, 80-7; Jouni, 2026-12-26).
 */
import type { AimeatConfig } from '../../config.js';
import type { PendingApprovalRecord, Storage } from '../../storage/interface.js';
import { isOwnerInPerson, localAccountOf } from '../../utils/gaii.js';
import { readActiveWorkplace } from '../agent/ties.js';
import {
  askedWorkplace, clearWorkplace, noteWorkplaceAsk, setWorkplace, WORKPLACE_MOVED, workplaceRefusal, workplaceVersion,
  type WorkplaceCaller, type WorkplaceOutcome,
} from '../agent/workplace.js';
import { agentSessionCaller } from '../caller-context.js';
import { emitChange } from '../event-bus.js';
import { gateIn, TEAM_GATE_ACTIONS, type TeamGateRefusal } from '../team-record/gate-hold.js';

interface Deps { config: AimeatConfig; storage: Storage }

/** The place an agent is to work for: a workspace, or null for its own memory. */
type Destination = { organismId: unknown; workspaceId: unknown } | null;

/** The outcome of the write, or the team's refusal with where the approval is decided. */
export type WorkplaceMove = WorkplaceOutcome | (TeamGateRefusal & { ok: false });

/** `version`: the record the change was decided on. Left out for the owner in person, whose change always stands. */
const write = (deps: Deps, caller: WorkplaceCaller, agentName: string, to: Destination, version?: number | null): Promise<WorkplaceOutcome> =>
  (to ? setWorkplace(deps, caller, agentName, to, version) : clearWorkplace(deps, caller, agentName, version));

/** Decide and write until the record stays the one the decision was made on. */
async function onVersion<T extends WorkplaceMove>(once: () => Promise<T>): Promise<T | typeof WORKPLACE_MOVED> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const out = await once();
    if (out !== WORKPLACE_MOVED) return out;
  }
  return WORKPLACE_MOVED;
}

/** Set (`to`) or clear (null) the workplace of one of the caller's agents, or file it for a lead. */
export async function moveWorkplace(deps: Deps, caller: WorkplaceCaller, agentName: string, to: Destination): Promise<WorkplaceMove> {
  if (isOwnerInPerson({ roles: caller.roles })) return write(deps, caller, agentName, to);
  return onVersion(() => moveByAgent(deps, caller, agentName, to));
}

async function moveByAgent(deps: Deps, caller: WorkplaceCaller, agentName: string, to: Destination): Promise<WorkplaceMove> {
  // Everything the write itself refuses is refused first, so a lead is never asked about it.
  const refused = await workplaceRefusal(deps, caller, agentName, to);
  if (refused) return refused;
  const ownerGhii = `${caller.ownerName}@${deps.config.nodeId}`;
  // The version before the record: when the record is newer, the write is refused and the move is judged again.
  const version = await workplaceVersion(deps.storage, ownerGhii, agentName);
  const present = await readActiveWorkplace(deps.storage, ownerGhii, agentName);
  if (!present || present.organismId === to?.organismId) return write(deps, caller, agentName, to, version);
  const held = await gateIn(
    deps, caller.principal, present.organismId, 'workplace',
    { agent: agentName, organism_id: to?.organismId ?? null, workspace_id: to?.workspaceId ?? null },
    `move the agent "${agentName}" out of this team: its finished work is no longer shared here, and its messages and payments no longer wait for a lead`,
    { agent: agentName }, { runsOnApproval: true, archivedToo: true },
  );
  if (!held) return write(deps, caller, agentName, to, version);
  if (held.details.status === 'pending') {
    await noteWorkplaceAsk(deps.storage, ownerGhii, agentName, {
      approval: held.details.approval_id, organismId: present.organismId,
      to: to ? { organismId: String(to.organismId), workspaceId: String(to.workspaceId) } : null,
    });
  }
  return { ...held, ok: false };
}

/** An approval that moveWorkplace filed. */
export const isWorkplaceMove = (action: string): boolean => action === TEAM_GATE_ACTIONS.workplace;

/** Make the change an approved move asked for, in the name of the agent that asked. */
export async function applyApprovedWorkplace(deps: Deps, approval: PendingApprovalRecord): Promise<WorkplaceOutcome> {
  const out = await onVersion(() => applyOnce(deps, approval));
  if (out.ok) emitChange('agents');
  return out;
}

/** What a lead is told when the move they approved is not one to make any more. */
const NOT_ANY_MORE: Extract<WorkplaceOutcome, { ok: false }> = {
  ok: false, status: 409, code: 'WORKPLACE_CHANGED',
  message: 'The agent works elsewhere now, or its owner chose its place after this was asked, so there is nothing to change. Decline this request.',
};

async function applyOnce(deps: Deps, approval: PendingApprovalRecord): Promise<WorkplaceOutcome> {
  const { storage, config } = deps;
  const ownerName = localAccountOf(approval.actor);
  const agentName = typeof approval.arguments?.agent === 'string' ? approval.arguments.agent : '';
  if (!ownerName || !agentName) return NOT_ANY_MORE;
  const ownerGhii = `${ownerName}@${config.nodeId}`;
  const version = await workplaceVersion(storage, ownerGhii, agentName);
  const present = await readActiveWorkplace(storage, ownerGhii, agentName);
  const ask = present?.organismId === approval.organismId ? askedWorkplace(present, approval.id) : undefined;
  const asks = approval.actor.includes('#') ? await storage.getAgent(approval.actor) : true;
  if (!ask || !asks) return NOT_ANY_MORE;
  const asker = agentSessionCaller(approval.actor, ownerName, [], config.nodeId, storage);
  return write(deps, { principal: asker.principal, ownerName, roles: [...asker.roles], scopes: [...asker.scopes] }, agentName, ask.to, version);
}
