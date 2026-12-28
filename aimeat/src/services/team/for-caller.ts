/**
 * @file src/services/team/for-caller.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The team setup and the team status for one caller: who may, in which language, and
 *   with which permission. POST /v1/teams/setup, GET /v1/teams/status and the MCP tools
 *   aimeat_team_setup and aimeat_team_status call these two functions and only translate the answer,
 *   so the two surfaces cannot decide differently.
 * @structure TeamDoorRefusal · teamSetupForCaller · teamWaitingForCaller · teamStatusForCaller
 * @usage
 *   const out = await teamSetupForCaller({ storage, config }, caller, req.body);
 *   if (!out.ok) → out.status, out.code, out.message
 * @version-history
 *   2026-12-28 — The apps on the read of one team carry their content risk marks (security review portion 88, F-4).
 *   v1.2.2 — 2026-12-27 — The team's skill is published as the session that sets the team up.
 *   v1.2.1 — 2026-12-25 — What waits also names work between teams, a unit's matters and proposals (to-decide.ts).
 *   v1.2.0 — 2026-12-24 — The read of one team carries the apps it uses (tools.ts).
 *   v1.1.1 — 2026-12-11 — The setup learns whether the caller is the person in person, which decides
 *     whether turning the approval gate off waits for a lead (changes.ts).
 *   v1.1.0 — 2026-11-14 — teamWaitingForCaller: what waits for the person across their teams (T6).
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { emitChange } from '../event-bus.js';
import { readerFor } from '../classification/reader.js';
import { parseTeamSetup, planOrApplyTeams, type TeamOutcome } from './internal/setup.js';
import { teamStatusFor, type TeamStatus } from './status.js';
import { teamWaitingFor } from './waiting.js';
import { readUnitView } from './unit-view.js';
import { waitingIn } from './unit-waiting.js';
import { handoverWaiting } from './handover-view.js';
import { toolsInShort } from './tools.js';
import { teamToDecide, type TeamToDecide } from './internal/to-decide.js';

export interface TeamDoorRefusal { ok: false; status: number; code: string; message: string }
type Deps = { storage: Storage; config: AimeatConfig };

async function localeOf(storage: Storage, owner: string): Promise<string | null> {
    return (await storage.getGHIIByOwner(owner))?.locale ?? null;
}

/** Plan or make the teams in `body` for this caller. */
export async function teamSetupForCaller(deps: Deps, caller: CallerContext, body: unknown): Promise<TeamDoorRefusal | { ok: true; dryRun: boolean; teams: TeamOutcome[] }> {
    if (!caller.owner || caller.visitor) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'A team is set up by an account of this node or its agent' };
    const locale = await localeOf(deps.storage, caller.owner);
    const parsed = parseTeamSetup(body, locale);
    if (!parsed.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: parsed.message };
    const dryRun = (body as { dry_run?: unknown } | null)?.dry_run !== false;
    if (!dryRun && parsed.teams.some(t => t.leads.length || t.members.length) && !caller.has('organism:invite')) {
        return { ok: false, status: 403, code: 'SCOPE_DENIED', message: 'Inviting people to a team needs the organism:invite permission' };
    }
    const teams = await planOrApplyTeams(deps, { owner: caller.owner, principal: caller.principal, locale, inPerson: caller.inPerson, writer: caller.auth }, parsed.teams, dryRun);
    if (!dryRun) emitChange('organisms');
    return { ok: true, dryRun, teams };
}

/** What waits for the caller across their teams (waiting.ts, to-decide.ts). */
export async function teamWaitingForCaller(deps: Deps, caller: CallerContext): Promise<TeamDoorRefusal | ({ ok: true; to_decide: TeamToDecide[] } & Awaited<ReturnType<typeof teamWaitingFor>>)> {
    if (!caller.owner || caller.visitor) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Teams belong to an account of this node' };
    const [waiting, toDecide] = await Promise.all([teamWaitingFor(deps, caller), teamToDecide(deps, caller)]);
    return { ok: true, ...waiting, to_decide: toDecide };
}

/** The caller's teams, or the one named. */
export async function teamStatusForCaller(deps: Deps, caller: CallerContext, orgId: string | null): Promise<TeamDoorRefusal | { ok: true; teams: TeamStatus[] }> {
    if (!caller.owner || caller.visitor) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Teams belong to an account of this node' };
    const reader = readerFor(deps, caller.auth);
    const teams = await teamStatusFor(deps.storage, deps.config, reader, caller.owner, await localeOf(deps.storage, caller.owner), orgId);
    if (!teams) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No team with that organism_id that you are in' };
    if (orgId && teams[0]) {
        const view = await readUnitView(deps, caller, orgId);
        teams[0] = { ...teams[0], unit: view.unit, unit_waiting: waitingIn(view).map(({ needs, count, first }) => ({ needs, count, first })),
            handover_waiting: (await handoverWaiting(deps, caller, orgId)).map(({ needs, count, first }) => ({ needs, count, first })),
            ...(await toolsInShort(deps, caller, orgId)) };
    }
    return { ok: true, teams };
}
