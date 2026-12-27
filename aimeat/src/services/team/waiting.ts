/**
 * @file src/services/team/waiting.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What waits for one person in the workspaces of their teams, in one read (team setup T6):
 *   the open records of each team's "Waiting for you" workspace that name the person, or name nobody
 *   who is in the team and the person leads it, and the team's pending approvals the person may decide. GET
 *   /v1/teams/waiting and the MCP tool aimeat_team_waiting answer this and what waits outside these
 *   workspaces (to-decide.ts), so a person asks their own AI "what waits for me" and gets all of it.
 *
 *   A waiting record is decided by writing its status (approved, rejected, done), which a member's AI
 *   does with the workspace tools as with any record. An organism approval is decided by the person
 *   signed in (POST /v1/organisms/:id/approvals/:aid); this read names it and where to decide it.
 *
 *   The records pass the caller's own read rule and classification reader (loadWorkspaceContent).
 * @structure WaitingItem · WaitingApproval · teamWaitingFor
 * @usage const out = await teamWaitingFor(deps, caller);
 * @version-history
 *   v1.2.0 — 2026-12-26 — A person is named as the start message reads it (`bob`, `Bob`, `bob@node`); a matter for
 *     somebody who is not in the team waits for its leads; an agent's held act waits for its own person
 *     too (security review portion 80, C8).
 *   2026-12-24 — An agent hears nothing of a team whose organism does not admit it, its approvals included.
 *   2026-12-23 — A record held from an AI reader for its content risk marks is listed by its id, `held`,
 *     with no title and no detail (security review portion 41).
 *   v1.1.0 — 2026-11-15 — decide_url opens the team's Waiting for you workspace, where its approvals are decided (T7).
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T6).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { readerFor } from '../classification/reader.js';
import { loadWorkspaceContent } from '../workspace-read/content.js';
import { isOrganismOwner } from '../place/owners.js';
import { listTeamsOf, MAX_TEAMS_LISTED } from './status.js';
import { teamDisplayName } from '../team-record/record.js';
import { sameAccount } from './internal/matters-read.js';
import { heldRecords } from '../content/risk-titles.js';
import { isAgentPolicyAction, mayDecideAgentAct } from '../place/agent-policy.js';
import { localAccountOf } from '../../utils/gaii.js';

export interface WaitingItem {
    organism_id: string;
    team: string;
    workspace: string;
    id: string;
    title: string;
    kind: string;
    detail: string;
    for: string;
    by: string;
    status: string;
    /** Held from this AI reader for its content risk marks: the title is the id and the detail is empty. */
    held?: true;
}
export interface WaitingApproval { organism_id: string; team: string; id: string; action: string; prompt: string; decide_url: string }

const WAITING_SPACE = 'shared.waiting';

/** The copy that counts of each record in a space: `.latest` over `.draft` over the bare key. */
function recordsOf(rows: MemoryRecord[], prefix: string): Map<string, MemoryRecord> {
    const rank = (key: string) => key.endsWith('.latest') ? 3 : key.endsWith('.draft') ? 2 : 1;
    const best = new Map<string, { rank: number; rec: MemoryRecord }>();
    for (const r of rows) {
        if (!r.key.startsWith(prefix) || !r.value || typeof r.value !== 'object') continue;
        const id = r.key.slice(prefix.length).replace(/\.(latest|draft)$/, '');
        if (!id || id.includes('.')) continue;
        const k = rank(r.key);
        if ((best.get(id)?.rank ?? 0) < k) best.set(id, { rank: k, rec: r });
    }
    return new Map([...best].map(([id, v]) => [id, v.rec]));
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** What waits for the caller in every team they are in. */
export async function teamWaitingFor(
    deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext,
): Promise<{ items: WaitingItem[]; approvals: WaitingApproval[] }> {
    const { storage } = deps;
    const owner = caller.owner;
    const reader = readerFor(deps, caller.auth);
    const locale = (await storage.getGHIIByOwner(owner))?.locale ?? null;
    const items: WaitingItem[] = [];
    /** The record of each item, in the same order: one hold question for all the teams, below. */
    const from: MemoryRecord[] = [];
    const approvals: WaitingApproval[] = [];
    for (const { organism, team } of await listTeamsOf(storage, owner, MAX_TEAMS_LISTED, caller.principal)) {
        const name = teamDisplayName(team, locale, organism.name);
        const lead = isOrganismOwner(organism, owner);
        // A name that is in the team no more, or never was, decides nothing: the matter is the leads' then.
        const inTeam = new Map<string, Promise<boolean>>();
        const isInTeam = (written: string): Promise<boolean> => {
            const account = (localAccountOf(written) ?? written).trim().toLowerCase();
            if (!inTeam.has(account)) inTeam.set(account, storage.getMembership(organism.id, account).then(m => m?.status === 'active'));
            return inTeam.get(account)!;
        };
        const got = await loadWorkspaceContent(deps, reader, { sub: caller.principal, ownerName: owner, accessorGaii: caller.ownerGhii }, { organismId: organism.id, ws: team.workspaces.waiting });
        if (got.ok) {
            const prefix = `organism.${organism.id}.w.${team.workspaces.waiting}.${WAITING_SPACE}.`;
            for (const [id, rec] of recordsOf(got.items, prefix)) {
                const v = rec.value as Record<string, unknown>;
                const status = str(v.status) || 'open';
                const forWhom = str(v.for);
                if (status !== 'open') continue;
                if (!sameAccount(forWhom, owner) && !(lead && (!forWhom || !(await isInTeam(forWhom))))) continue;
                from.push(rec);
                items.push({
                    organism_id: organism.id, team: name, workspace: team.workspaces.waiting, id,
                    title: str(v.title), kind: str(v.kind) || 'other', detail: str(v.detail), for: forWhom, by: str(v.by), status,
                });
            }
        }
        const pending = await storage.listPendingApprovals(organism.id, { status: 'pending' });
        const membership = await storage.getMembership(organism.id, owner);
        const role = membership?.role === 'creator' ? 'owner' : membership?.role === 'admin' ? 'admin' : 'member';
        const rank: Record<string, number> = { member: 1, admin: 2, owner: 3 };
        for (const a of pending) {
            // The same rule as deciding it: the agent's own person decides what the agent policy held.
            if (isAgentPolicyAction(a.action) ? !mayDecideAgentAct(a, owner, membership?.role ?? null) : (rank[role] ?? 0) < (rank[a.approverRole] ?? 3)) continue;
            approvals.push({
                organism_id: organism.id, team: name, id: a.id, action: a.action, prompt: a.prompt ?? '',
                // The approvals are listed and decided in the team's Waiting for you workspace.
                decide_url: `/v1/profile?tab=organisms&org=${encodeURIComponent(organism.id)}&ws=${encodeURIComponent(team.workspaces.waiting)}`,
            });
        }
    }
    const held = await heldRecords(deps, caller, from);
    return { items: items.map((i, n) => (held.has(from[n]!) ? { ...i, title: i.id, detail: '', held: true as const } : i)), approvals };
}
