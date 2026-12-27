/**
 * @file src/services/team-record/gate-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hold behind the team's approval gate (action-gate.ts says who is held and why), and
 *   the two ways the gate itself is turned off: the team tool (teamGateOffGate) and a write of the team
 *   record through memory (teamRecordWriteGate). Both file the same approval, so one lead's answer
 *   covers the change whichever way it is made.
 *
 *   A file of its own because the shared memory writer asks it: action-gate.ts reads an agent's
 *   workplace, and that read reaches the memory writer again.
 * @structure TeamGateKind · TEAM_GATE_ACTIONS · TeamGateCaller · TeamGateRefusal · gateIn ·
 *   teamGateOffGate · teamRecordWriteGate
 * @usage
 *   const held = await teamRecordWriteGate(deps, caller, { target, key, value, ttlHours });
 *   if (held) → answer held.status with held.code, held.message and held.details
 * @version-history
 *   v1.2.0 — 2026-12-27 — An archived team keeps its gate for the acts that end it: a move out, turning it off and
 *     a delete of the team record. A copy of the record that an admin's agent writes with the gate off waits
 *     too, because it decides once that admin is a lead (security review portion 80).
 *   v1.1.0 — 2026-12-26 — The kind `workplace` (workplace-gate.ts), whose change the decision itself runs.
 *   v1.0.0 — 2026-12-26 — Moved out of action-gate.ts unchanged, with teamRecordWriteGate: a write of the
 *     team record that turns the gate off, by anything but a person in person, waits for a lead as the
 *     tool's change does (security review portion 80).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isOwnerInPerson, localAccountOf } from '../../utils/gaii.js';
import { siemEmit } from '../siem/siem-export.js';
import { holdForApproval } from '../place/held-approval.js';
import { readTeamRecordWithVersion, storedTeamGateOn, teamDisplayName, teamGateOn } from './record.js';

type Deps = { storage: Storage; config: AimeatConfig };
export type TeamGateKind = 'delete' | 'send' | 'pay' | 'gate-off' | 'workplace';

export const TEAM_GATE_ACTIONS: Record<TeamGateKind, string> = { delete: 'team:delete', send: 'team:send', pay: 'team:pay', 'gate-off': 'team:gate-off', workplace: 'team:workplace' };

/**
 * The caller of a held action. `extension` is set only when an app's extension action makes the call
 * (services/extension/internal/workspace.ts): an organism's agent policy leaves such a call to the app's own
 * rules (services/place/agent-policy.ts). The team gate holds it as before.
 */
export interface TeamGateCaller { principal: string; roles: readonly string[]; extension?: string }
/**
 * The refusal of a held action: the team's (TEAM_APPROVAL_REQUIRED, TEAM_APPROVAL_DECLINED, with
 * `details.team`) or the organism's or workspace's agent policy (AGENT_APPROVAL_REQUIRED,
 * AGENT_APPROVAL_DECLINED, with `details.act`).
 */
export interface TeamGateRefusal {
    status: 403;
    code: string;
    message: string;
    details: { approval_id: string; organism_id: string; status: 'pending' | 'rejected'; decide_url: string; retry: string } & Record<string, unknown>;
}

export async function gateIn(
    deps: Deps, principal: string, orgId: string, kind: TeamGateKind, parts: unknown, summary: string,
    extraArguments?: Record<string, unknown>,
    // `runsOnApproval`: the endpoint that takes the decision makes the change itself, so the caller has nothing
    // to repeat. `archivedToo`: an archived team holds the act as well. Set for what would end the gate, which
    // anybody who may archive the team could otherwise do while it is archived, and bring it back without.
    opts: { runsOnApproval?: boolean; archivedToo?: boolean } = {},
): Promise<TeamGateRefusal | null> {
    const { storage } = deps;
    const team = (await readTeamRecordWithVersion(storage, orgId, { archived: opts.archivedToo }))?.team;
    if (!team || !teamGateOn(team)) return null;
    const organism = await storage.getOrganism(orgId);
    if (!organism || (organism.archived && !opts.archivedToo)) return null;
    const action = TEAM_GATE_ACTIONS[kind];
    const name = teamDisplayName(team, null, organism.name);
    const where = `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}&ws=${encodeURIComponent(team.workspaces.waiting)}`;
    const held = await holdForApproval(storage, {
        orgId, principal, action, kind, parts, summary, approverRole: 'owner', decideUrl: where,
        ...(extraArguments ? { extraArguments } : {}),
        extraDetails: { team: name },
        retry: opts.runsOnApproval
            ? 'When a lead approves, the change is made at once. Do not make the call again.'
            : 'After a lead approves, make the same call again with the same input; it then runs once.',
        codes: { required: 'TEAM_APPROVAL_REQUIRED', declined: 'TEAM_APPROVAL_DECLINED' },
        words: {
            required: id => `The team "${name}" asks a lead to approve this first: ${summary.slice(0, 200)}. Approval ${id} waits for a lead at ${where}. Tell the person; ${opts.runsOnApproval ? 'when the lead approves, the change is made at once, with no new call.' : 'after the approval, make the same call again with the same input.'}`,
            declined: (id, note) => `A lead of the team "${name}" declined this${note ? `: ${note}` : ''} (approval ${id}). Tell the person; do not try it again today.`,
        },
        onFiled: id => siemEmit('team', { approval_id: id, organism_id: orgId, action, actor: principal, status: 'pending', summary: summary.slice(0, 200) }),
    });
    return held as TeamGateRefusal | null;
}

/**
 * Turning the team's gate off, asked by anything but a lead in person (services/team/internal/changes.ts):
 * held like the acts the gate holds, so the agent the gate holds cannot turn it off with its lead's
 * own permission. Null when the gate is off already or a lead approved this caller's ask.
 */
export async function teamGateOffGate(deps: Deps, principal: string, orgId: string): Promise<TeamGateRefusal | null> {
    return gateIn(deps, principal, orgId, 'gate-off', { approval_gate: false }, 'turn the team approval gate off', undefined, { archivedToo: true });
}

const TEAM_RECORD_KEY = /^organism\.([^.]+)\.meta\.team$/;

/**
 * One write of a memory record, as the gate judges it: `target` is the identity it lands under, and
 * `skipsExisting` says that the write leaves a record that is already there as it is.
 */
export interface TeamRecordWrite { target: string; key: string; value: unknown; ttlHours?: number | null; skipsExisting?: boolean }

/**
 * The same hold for a write of the team record itself through memory. It asks only when the write would
 * turn the gate off: the copy that would be stored is one the team is read from, or will be when the admin
 * who holds it becomes a lead, and it says the gate is off, is no team record any more, or has a lifetime
 * after which the team has no record. Every other write of the record (a name, a last day) passes, and so
 * does a copy that decides nothing.
 */
export async function teamRecordWriteGate(deps: Deps, caller: TeamGateCaller, write: TeamRecordWrite): Promise<TeamGateRefusal | null> {
    const orgId = TEAM_RECORD_KEY.exec(write.key)?.[1];
    if (!orgId || isOwnerInPerson({ roles: [...caller.roles] })) return null;
    if (storedTeamGateOn(write.value) && typeof write.ttlHours !== 'number') return null;
    const live = await readTeamRecordWithVersion(deps.storage, orgId, { archived: true });
    if (!live || !teamGateOn(live.team)) return null;
    if (live.ownerGaii !== write.target && !await mayDecideTheTeam(deps.storage, orgId, write.target)) return null;
    if (write.skipsExisting && await deps.storage.getMemoryMeta(write.target, write.key)) return null;
    return teamGateOffGate(deps, caller.principal, orgId);
}

/**
 * Whether a copy under `target` is or can become the team's record: an owner's own decides
 * (place/record-helpers.ts readOrganismMetaCopy), and an admin's does from the moment they are made an owner.
 */
async function mayDecideTheTeam(storage: Storage, orgId: string, target: string): Promise<boolean> {
    const account = target.includes('#') ? null : localAccountOf(target);
    const seat = account ? await storage.getMembership(orgId, account) : null;
    return seat?.status === 'active' && (seat.role === 'creator' || seat.role === 'admin');
}
