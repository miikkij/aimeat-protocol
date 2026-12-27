/**
 * @file src/services/team-record/action-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The team's approval gate (team setup T7): a delete in a team's workspaces, and a send
 *   or a payment by an agent that works for a team, waits until one of the team's leads approves it,
 *   when an AI asks for it. The skill told a member's AI the same thing; this is where the node holds
 *   it, whatever the AI remembers.
 *
 *   WHO IS HELD. A caller that is not the person in person (isOwnerInPerson): an agent, an app
 *   grant, an ecosystem app. A person deleting with their own hands is their own act. A delete is
 *   held when its keys lie in a team with the gate on, whoever's AI asks. A send or a payment is held
 *   when the caller is an agent whose workplace (services/agent/ties.ts) is a workspace of such a
 *   team: the member's own AI on their own matters is outside the gate, as the developer ruled. The
 *   workplace counts while its owner is an active member; after they leave, the former team's leads and
 *   the organism's agent policy hold nothing their agent sends or pays, and read none of it.
 *   In an archived team this gate holds, of the deletes, only that of the whole team and of its record,
 *   and no send and no payment (Jouni, 2026-12-27).
 *
 *   HOW IT WAITS. The first ask files a pending approval in the team (action `team:delete`,
 *   `team:send` or `team:pay`, approver role `owner`, which every lead holds) with a fingerprint of
 *   exactly what was asked, and the call is refused with TEAM_APPROVAL_REQUIRED and where a lead
 *   decides it. A lead approves on the organism's approval route (POST /v1/organisms/:id/approvals/:aid),
 *   which records who approved and writes the decision log. The same caller asking the same thing
 *   again then passes, for ten minutes from that first use, so a record removed key by key passes on
 *   one approval; after that the same ask waits again. A delete's ask is its records, not its keys. Asking again before a decision does not
 *   file a second approval. An approval unused for seven days lapses, and a declined one is told back.
 *
 *   A lead turns the gate off or on with aimeat_team_setup `approval_gate` (TeamRecord.approvalGate).
 *   Turning it off, asked by anything but a lead in person, is held by the gate itself
 *   (`team:gate-off`, gate-hold.ts teamGateOffGate), and so is a write of the team record through memory
 *   that does the same (gate-hold.ts teamRecordWriteGate). So is a move of an agent's workplace out of the
 *   team, which would take its sends and payments out of the gate (`team:workplace`, workplace-gate.ts);
 *   there the lead's yes makes the change.
 * @structure isTeamGateAction · teamDeleteGate · teamAgentGate · deleteTargetOf · from gate-hold.ts:
 *   TEAM_GATE_ACTIONS · TeamGateCaller · TeamGateRefusal · teamGateOffGate
 * @usage
 *   const held = await teamDeleteGate(deps, { principal, roles }, keys);
 *   if (held) → answer held.status with held.code, held.message and held.details
 * @version-history
 *   2026-12-27 — A delete of the whole team waits for a lead while the team is archived too (Jouni, 2026-12-27).
 *   2026-12-27 — A delete of an archived team's own record waits for a lead too: it ended the gate
 *     (security review portion 80).
 *   2026-12-26 — The hold itself and the gate's own switch moved to gate-hold.ts, unchanged, where the
 *     memory writer asks them too (security review portion 80).
 *   2026-12-26 — teamAgentGate reads the workplace through readActiveWorkplace: a send or a payment of a
 *     former member's agent is not filed in the team any more (security review portion 62, CA2).
 *   v1.3.0 — 2026-12-11 — teamGateOffGate and the action `team:gate-off`: an agent the gate holds no
 *     longer turns it off with its lead's permission; a lead approves the change first
 *     (secaudit2026nov23, team copies, item 7).
 *   v1.2.0 — 2026-12-07 — A delete's approval (the team's and the agent policy's) stores what it
 *     removes as `arguments.target` (deleteTargetOf: the whole workspace, one item or the items), and
 *     the team's approval names the workspace in `arguments.ws`, so the approval inbox describes the
 *     delete (wish-poistopyynt-kertoo-mit-poistetaan). The fingerprint is unchanged.
 *   v1.1.0 — 2026-12-03 — The hold itself moved to services/place/held-approval.ts, unchanged. After
 *     the team's gate, a delete, a send and a payment meet the organism's and the workspace's agent
 *     policy (services/place/agent-policy.ts), except in a team whose gate is on, which decides
 *     them through its leads: one approval for one act.
 *   v1.0.0 — 2026-11-15 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T7).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isOwnerInPerson, parseGAII, ownerGhiiOf } from '../../utils/gaii.js';
import { readActiveWorkplace } from '../agent/ties.js';
import { agentActHold, type HeldTarget } from '../place/agent-policy.js';
import { gateIn, TEAM_GATE_ACTIONS, type TeamGateCaller, type TeamGateRefusal } from './gate-hold.js';
import { readTeamRecordWithVersion, teamGateOn, teamRecordKey } from './record.js';

export { TEAM_GATE_ACTIONS, teamGateOffGate, type TeamGateCaller, type TeamGateKind, type TeamGateRefusal } from './gate-hold.js';

type Deps = { storage: Storage; config: AimeatConfig };

// process-local: nothing; a constant set of the gate's action names, the same in every process.
const ACTIONS = new Set(Object.values(TEAM_GATE_ACTIONS));
/** An approval this gate filed: it is approved or declined as asked, never edited. */
export function isTeamGateAction(action: string): boolean { return ACTIONS.has(action); }

/** A key's record: the key without its `.draft`, `.latest` or `.version.N`. */
const recordOf = (key: string) => key.replace(/\.(draft|latest|version\.\d+)$/, '');

const ORG_OF_KEY = /^organism\.([0-9a-fA-F-]{8,})\./;
const WS_OF_KEY = /^organism\.[^.]+\.w\.([^.]+)\./;

/** True when the organism is a team whose approval gate is on and the organism is live, or archived with `archivedToo`. */
async function teamGateIsOn(storage: Storage, orgId: string, archivedToo = false): Promise<boolean> {
    const team = (await readTeamRecordWithVersion(storage, orgId, { archived: archivedToo }))?.team;
    if (!team || !teamGateOn(team)) return false;
    const organism = await storage.getOrganism(orgId);
    return !!organism && (archivedToo || !organism.archived);
}

/** Items of a delete described per approval at most; the target stores how many there are. */
const TARGET_KEYS_MAX = 50;

/**
 * What a delete in one workspace is about, stored on its approval as `arguments.target` so the approval
 * inbox describes it (services/organism/operations/approval-context.ts): the whole workspace, one item's key, or
 * the items' keys. Undefined for a delete outside a workspace, of its meta namespace, or of a pattern
 * that is not the whole workspace. A row's address in a row space is stored like an item key; the
 * inbox does not describe a row space, so such an approval keeps its one line.
 */
export function deleteTargetOf(orgId: string, wsId: string | null, records: readonly string[]): HeldTarget | undefined {
    if (!wsId || !records.length) return undefined;
    const root = `organism.${orgId}.w.${wsId}.`;
    if (records.includes(`${root}*`)) return { workspace: true };
    // A key pattern ends with `*` (a whole workspace or organism, given as its prefix).
    if (records.some(r => !r.startsWith(root) || r.startsWith(`${root}meta.`) || r.endsWith('*'))) return undefined;
    return records.length === 1 ? { key: records[0] } : { keys: records.slice(0, TARGET_KEYS_MAX), count: records.length };
}

/** The one workspace all these records lie in, or null when they lie in none or in several. */
function oneWorkspaceOf(records: readonly string[]): string | null {
    const all = new Set(records.map(r => WS_OF_KEY.exec(`${r}.`)?.[1] ?? null));
    const [only] = all;
    return all.size === 1 && only ? only : null;
}

/**
 * A delete of these keys (or of a whole workspace or organism, given as its key prefix). Held when
 * the caller is not the person in person and the keys lie in a team with the gate on.
 */
export async function teamDeleteGate(deps: Deps, caller: TeamGateCaller, keys: readonly string[], summary?: string): Promise<TeamGateRefusal | null> {
    if (isOwnerInPerson({ roles: [...caller.roles] })) return null;
    const byOrg = new Map<string, string[]>();
    for (const k of keys) {
        const org = ORG_OF_KEY.exec(k)?.[1];
        if (org) (byOrg.get(org) ?? byOrg.set(org, []).get(org)!).push(recordOf(k));
    }
    for (const [orgId, own] of byOrg) {
        const sorted = [...new Set(own)].sort();
        const what = summary ?? (sorted.length === 1 ? `delete ${sorted[0]}` : `delete ${sorted.length} keys, first ${sorted[0]}`);
        // A delete in one workspace names it and what it removes, for the approval inbox to describe.
        const ws = oneWorkspaceOf(sorted);
        const target = deleteTargetOf(orgId, ws, sorted);
        // An archived team holds the delete of the whole team, and of its record, without which it has no gate
        // when it is brought back (Jouni, 2026-12-27).
        const archivedToo = sorted.includes(`organism.${orgId}.*`) || sorted.includes(teamRecordKey(orgId));
        const held = await gateIn(deps, caller.principal, orgId, 'delete', sorted, what, ws && target ? { ws, target } : undefined, { archivedToo });
        if (held) return held;
        // A team whose gate is on decides its deletes through its leads, and one approval is asked
        // for one act: the agent policy is not asked a second time.
        if (await teamGateIsOn(deps.storage, orgId, archivedToo)) continue;
        // The organism's and the workspace's agent policy, after the team's: a delete is a high-risk
        // act and on the default always-ask list (services/place/agent-policy.ts). One approval
        // per workspace the keys lie in; keys outside a workspace take the organism's policy.
        const byWs = new Map<string | null, string[]>();
        for (const r of sorted) {
            const ws = WS_OF_KEY.exec(`${r}.`)?.[1] ?? null;
            (byWs.get(ws) ?? byWs.set(ws, []).get(ws)!).push(r);
        }
        for (const [wsId, records] of byWs) {
            const policyTarget = deleteTargetOf(orgId, wsId, records);
            const policyHeld = await agentActHold(deps, caller, {
                orgId, wsId, act: 'delete', parts: records,
                ...(policyTarget ? { target: policyTarget } : {}),
                summary: summary ?? (records.length === 1 ? `delete ${records[0]}` : `delete ${records.length} records, first ${records[0]}`),
            });
            if (policyHeld) return policyHeld;
        }
    }
    return null;
}

/**
 * A send or a payment by `principal`. Held when the principal is an agent (its GAII; a person's GHII,
 * an app's or an ecosystem app's identity never is) whose workplace is a workspace of a team with the
 * gate on. `parts` is what the ask is (recipient and content, or the checkout), so only the same ask
 * passes on the approval.
 */
export async function teamAgentGate(deps: Deps, principal: string, kind: 'send' | 'pay', parts: unknown, summary: string): Promise<TeamGateRefusal | null> {
    const agent = parseGAII(principal);
    if (!agent) return null;
    // Null when the agent's owner is no longer in the organism: its leads and its policy decide nothing more.
    const workplace = await readActiveWorkplace(deps.storage, ownerGhiiOf(principal), agent.agent);
    if (!workplace?.organismId) return null;
    const held = await gateIn(deps, principal, workplace.organismId, kind, parts, summary);
    if (held) return held;
    // A team whose gate is on decided this through its leads: one approval for one act.
    if (await teamGateIsOn(deps.storage, workplace.organismId)) return null;
    // The agent policy of the agent's workplace: a send or a payment is a high-risk act on the
    // default always-ask list (services/place/agent-policy.ts).
    return agentActHold(deps, { principal }, {
        orgId: workplace.organismId, wsId: workplace.workspaceId || null, act: kind, parts, summary,
    });
}
