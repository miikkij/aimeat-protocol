/**
 * @file src/services/team/changes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The changes to a team that one sentence asks for (team setup T23, T17 and the team
 *   map): "Pekka leaves", "the project ends on 31 March", "sales needs the technical details from
 *   software development". A person named under `remove` is taken out of the team, or their open
 *   invitation is cancelled; a lead stops being a lead first, and the last lead is never removed this
 *   way. `ends_on` sets or clears the team's last day (the end sweep, expiry.ts, archives it then).
 *   `depends_on` replaces the list of teams this team needs something from.
 *
 *   A dry run says what would happen and changes nothing. Removing a person takes their own AI's
 *   access with them (it acts with its owner's rights); what they wrote stays with the team.
 * @structure TeamChanges · parseDependsOn · untilKeyOf · withoutUntil · applyTeamChanges
 * @usage out.changes = await applyTeamChanges(deps, caller, organism, teamInput, dryRun);
 * @version-history
 *   v1.4.1— 2026-12-26 — A last day is tied to the invitation or the membership it was given for (end-day.ts).
 *   v1.4.0 — 2026-12-26 — Settings the record did not take are answered under `not_stored`, not as made; a
 *     person is removed by the address they joined with, confirmed or not (security review portion 80,
 *     F-a0dce41ca0, C2, C5).
 *   v1.3.1 — 2026-12-26 — An end day is kept under the account's name in lower case, and leaves with the person
 *     whatever case it was kept in (security review portion 80, F-46bf4482e1).
 *   v1.3.0 — 2026-12-11 — `approval_gate: false` from anything but a lead in person waits for a lead's
 *     approval (`approval_gate_held`, approval action `team:gate-off`) and runs when the same call is
 *     made after it; a lead in person turns it off at once (secaudit2026nov23, team copies, item 7).
 *   v1.2.0 — 2026-12-05 — `ai_tool_names`: a lead asks the onboarding record to keep which AI tools each member named;
 *     switching it off removes the names kept so far.
 *   v1.1.0 — 2026-11-15 — `approval_gate` turns the team's approval gate on or off (T7).
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T17, T23, T21).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { removeOrganismOwner } from '../organism/ownership.js';
import { organismOwners } from '../place/owners.js';
import { removeOrganismMember, MemberRemoveError } from '../organism/member-remove.js';
import { inviteEmailHash } from '../invitations.js';
import { readTeamRecordWithVersion, updateTeamRecord, teamGateOn } from './record.js';
import { teamGateOffGate } from './action-gate.js';
import { accountEndKey, dropEndDay, emailEndKey, holderOfAddress, settleGivenEndDays, withdrawOpenInvitations } from './end-day.js';
import { dropKeptToolNames } from './onboarding.js';
/** The parts of a setup's person and team this file reads (services/team/setup.ts PersonInput, TeamInput). */
interface PersonInput { email: string | null; account: string | null; who: string; until?: string | null }
interface TeamInput { leads?: PersonInput[]; members?: PersonInput[]; remove: PersonInput[]; endsOn: string | null | undefined; dependsOn: { organism_id: string; what: string }[] | undefined; approvalGate?: boolean | undefined; aiToolNames?: boolean | undefined }

type Deps = { storage: Storage; config: AimeatConfig };
interface Caller { owner: string; principal: string; locale: string | null; inPerson: boolean }

export interface TeamChanges {
    removed: { who: string; result: 'remove' | 'removed' | 'invitation_cancelled' | 'not_member' | 'last_lead' | 'refused'; reason?: string }[];
    ends_on?: string | null;
    depends_on?: { organism_id: string; what: string }[];
    approval_gate?: boolean;
    /**
     * Turning the gate off, asked by anything but a lead in person: it waits for a lead's approval
     * (`pending`), was declined, or, in a dry run, would wait. The gate stays on until a lead approves
     * and the same call is made again.
     */
    approval_gate_held?: { status: 'pending' | 'rejected' | 'would_wait'; approval_id?: string; decide_url?: string; message: string };
    ai_tool_names?: boolean;
    /** The settings asked for that the team record did not take, because other writes of it kept winning. */
    not_stored?: { code: 'CONFLICT'; settings: Setting[]; message: string };
}
const SETTINGS = ['ends_on', 'depends_on', 'approval_gate', 'ai_tool_names'] as const;
type Setting = (typeof SETTINGS)[number];

/**
 * Whether turning the team's gate off has to wait for a lead. The gate holds what an AI deletes, sends
 * or pays until a lead approves, so an agent that could turn it off with the lead's own permission
 * made the approval mean nothing (secaudit2026nov23, team copies, item 7). A lead in person turns it
 * off at once; anything else files a `team:gate-off` approval through the gate itself and runs on the
 * same call after a lead approves it. Turning it on never waits.
 */
async function gateOffHold(deps: Deps, caller: Caller, organism: OrganismRecord, dryRun: boolean): Promise<TeamChanges['approval_gate_held'] | null> {
    if (caller.inPerson) return null;
    const read = await readTeamRecordWithVersion(deps.storage, organism.id);
    if (!read || !teamGateOn(read.team)) return null;
    if (dryRun) return { status: 'would_wait', message: 'Turning the approval gate off waits for a lead of the team to approve it.' };
    const held = await teamGateOffGate(deps, caller.principal, organism.id);
    if (!held) return null;
    return { status: held.details.status, approval_id: held.details.approval_id, decide_url: held.details.decide_url, message: held.message };
}

/** `depends_on` as the setup takes it: [{ organism_id, what }]. Answers the first thing wrong with it. */
export function parseDependsOn(raw: unknown): { organism_id: string; what: string }[] | undefined | string {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw)) return 'must be an array of { organism_id, what }';
    const out: { organism_id: string; what: string }[] = [];
    for (const d of raw.slice(0, 30)) {
        if (!d || typeof d !== 'object') return 'each item is { organism_id, what }';
        const r = d as Record<string, unknown>;
        if (typeof r.organism_id !== 'string' || !r.organism_id.trim()) return 'each item needs organism_id';
        out.push({ organism_id: r.organism_id.trim().slice(0, 256), what: typeof r.what === 'string' ? r.what.trim().slice(0, 300) : '' });
    }
    return out;
}

/**
 * How a person's end day is kept in the team record: by account, or by address until they join. An
 * account's name is lower case everywhere on the node, so a capital that somebody typed is not kept: the
 * end sweep looks the account up by this key.
 */
export function untilKeyOf(p: Pick<PersonInput, 'account' | 'email'>): string {
    return p.account ? accountEndKey(p.account.toLowerCase()) : emailEndKey(inviteEmailHash(p.email ?? ''));
}

/** The end days without these people's, a day kept earlier under the name as it was typed included. */
export function withoutUntil(until: Record<string, string> | undefined, keys: Iterable<string>): Record<string, string> {
    const gone = new Set([...keys].map(k => k.toLowerCase()));
    return Object.fromEntries(Object.entries(until ?? {}).filter(([k]) => !gone.has(k.toLowerCase())));
}

/** Take one person out, or withdraw what waits for them. The keys of the last day that goes with it are added to `gone`. */
async function removeOne(deps: Deps, caller: Caller, organism: OrganismRecord, p: PersonInput, dryRun: boolean, gone: Set<string>): Promise<TeamChanges['removed'][number]> {
    const { storage, config } = deps;
    const hash = p.email ? inviteEmailHash(p.email) : null;
    // By address: the member who joined with it, whose account may never have confirmed it (end-day.ts).
    const holder = hash ? await holderOfAddress(storage, organism.id, hash) : null;
    const account = p.account ?? (holder?.state === 'account' ? holder.account : hash ? (await storage.getGHIIByEmailHash(hash))?.username ?? null : null);
    const membership = account ? await storage.getMembership(organism.id, account) : null;
    const dropDay = (): void => { gone.add(untilKeyOf(p)); if (account) gone.add(accountEndKey(account)); };
    if (membership?.status === 'active') {
        const owners = organismOwners(organism);
        if (owners.includes(account!) && owners.length === 1) return { who: p.who, result: 'last_lead' };
        if (dryRun) return { who: p.who, result: 'remove' };
        let org = organism;
        if (owners.includes(account!)) {
            const out = await removeOrganismOwner(storage, config, org, account!, { performedBy: caller.owner });
            if (!out.ok) return { who: p.who, result: 'refused', reason: out.message };
            org = (await storage.getOrganism(org.id)) ?? org;
        }
        try {
            await removeOrganismMember(storage, config, { organism: org, callerOwner: caller.owner, targetRaw: account! });
            if (hash) await withdrawOpenInvitations(storage, config, { organism: org, canceller: caller.owner, emailHash: hash });
            dropDay();
            return { who: p.who, result: 'removed' };
        } catch (err) {
            if (err instanceof MemberRemoveError) return { who: p.who, result: 'refused', reason: err.message };
            throw err;
        }
    }
    // An invitation not yet accepted is cancelled instead.
    if (membership?.status === 'invited' || holder?.state === 'invited') {
        if (dryRun) return { who: p.who, result: 'remove' };
        const ended = await withdrawOpenInvitations(storage, config, { organism, canceller: caller.owner, account, emailHash: hash });
        // The last day stays with a person who accepted at the same moment.
        if (!ended) return { who: p.who, result: 'refused', reason: 'the invitation was answered at this moment; make the same call again' };
        dropDay();
        return { who: p.who, result: 'invitation_cancelled' };
    }
    // A last day that names nobody goes when a lead takes the address out.
    if (holder?.state === 'unknown' || holder?.state === 'nobody') dropDay();
    return { who: p.who, result: 'not_member' };
}

/** Plan or make the removals, the end day and the dependencies of one team. */
export async function applyTeamChanges(deps: Deps, caller: Caller, organism: OrganismRecord | null, t: TeamInput, dryRun: boolean): Promise<TeamChanges> {
    const { storage, config } = deps;
    const changes: TeamChanges = { removed: [] };
    if (t.endsOn !== undefined) changes.ends_on = t.endsOn;
    if (t.dependsOn !== undefined) changes.depends_on = t.dependsOn;
    if (t.approvalGate !== undefined) changes.approval_gate = t.approvalGate;
    if (t.aiToolNames !== undefined) changes.ai_tool_names = t.aiToolNames;
    if (!organism) return changes;
    let approvalGate = t.approvalGate;
    if (approvalGate === false) {
        const held = await gateOffHold(deps, caller, organism, dryRun);
        if (held) {
            changes.approval_gate_held = held;
            delete changes.approval_gate;
            approvalGate = undefined;
        }
    }
    // Each last day of this call is tied to the invitation or the membership it was given for (end-day.ts).
    if (!dryRun) {
        await settleGivenEndDays(storage, config, organism.id, [...(t.leads ?? []), ...(t.members ?? [])]
            .map(p => ({ account: p.account, emailHash: p.email ? inviteEmailHash(p.email) : null, day: p.until ?? null })));
    }
    const gone = new Set<string>();
    for (const p of t.remove) changes.removed.push(await removeOne(deps, caller, (await storage.getOrganism(organism.id)) ?? organism, p, dryRun, gone));
    if (dryRun) return changes;
    const settings = SETTINGS.filter(k => changes[k] !== undefined);
    if (!settings.length && !gone.size) return changes;
    let namesWereKept = false;
    const stored = await updateTeamRecord(storage, config, organism.id, team => {
        namesWereKept = team.aiToolNames === true;
        for (const key of gone) dropEndDay(team, key);
        if (t.endsOn !== undefined) team.endsOn = t.endsOn ?? undefined;
        if (t.dependsOn !== undefined) team.dependsOn = t.dependsOn;
        if (approvalGate !== undefined) team.approvalGate = approvalGate;
        if (t.aiToolNames !== undefined) team.aiToolNames = t.aiToolNames;
    });
    if (stored) {
        // The lead no longer asks for names: the names kept so far go too (onboarding.ts).
        const holder = t.aiToolNames === false && namesWereKept ? (await readTeamRecordWithVersion(storage, organism.id))?.ownerGaii : null;
        if (holder) await dropKeptToolNames(storage, holder, organism.id);
    } else if (settings.length) {
        for (const k of settings) delete changes[k];
        changes.not_stored = { code: 'CONFLICT', settings, message: `Others changed the team at the same moment, so ${settings.join(', ')} stayed as before. Make the same call again.` };
    }
    return changes;
}
