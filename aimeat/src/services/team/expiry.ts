/**
 * @file src/services/team/expiry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Temporary members and a team's end date (team setup T17). The team record keeps, per
 *   person, the day their membership ends (`until`, keyed `account:<name>` or `email:<hash>` for an
 *   invitation not yet accepted) and the day the whole team ends (`endsOn`). An hourly sweep:
 *   - a week before either day, tells the team's leads once, in each lead's language;
 *   - on a person's day, takes them out of the team (their own AI loses its access with them, and what
 *     they wrote stays with the team); a lead stops being a lead first, unless they are the last one,
 *     who is never removed this way and the other leads are told;
 *   - on the team's day, archives the team (organismArchiveOp, the same operation a lead runs) and
 *     tells the leads.
 *   An invitation that still waits on a person's day ends with it. A day whose person is not found
 *   stays in the record and the leads are told once. A day given for an address becomes the member's
 *   own when they have joined. A day given for an invitation or a membership that has ended is taken out
 *   (end-day.ts). The stored record is read again just before a person is taken out, so a day a lead
 *   changed during the round holds.
 *   Nothing is deleted: a removed person can be invited again and an archived team brought back.
 * @structure ENDING_NOTICE_DAYS · parseDay · sweepTeamEnds
 * @usage sweepTeamEnds(storage, config).catch(...)   // services: server-bootstrap/service-init.ts
 * @version-history
 *   v1.2.0 — 2026-12-26 — A day counts for the invitation or the membership it was given for only, and is read
 *     again on the stored record before it takes effect (proof of security review portion 80).
 *   v1.1.0 — 2026-12-26 — The day of a member invited by email ends the membership of who joined, whatever
 *     happened to the address; an invitation still open on the day is withdrawn; a team is swept by its
 *     record, not by its organism's type (security review portion 80).
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T17).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { notify } from '../notify.js';
import { removeOrganismOwner } from '../organism/ownership.js';
import { organismOwners } from '../place/owners.js';
import { removeOrganismMember, MemberRemoveError } from '../organism/member-remove.js';
import { organismArchiveOp } from '../organism/operations/archive-op.js';
import { accountEndKey, addressOfEndKey, type DayHolder, dropEndDay, endDayIsTied, holderOfDay, moveEndDay, sameEndDay, tieEndDay, withdrawEmailed, withdrawOpenInvitations } from './end-day.js';
import { readTeamRecordWithVersion, teamOrganisms, writeTeamRecord, type TeamRecord } from './record.js';

/** How many days before an end the leads are told. */
export const ENDING_NOTICE_DAYS = 7;
const DAY_MS = 86_400_000;

/** A day as YYYY-MM-DD, or null. The day ends at its last moment in UTC. */
export function parseDay(raw: unknown): string | null {
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
    const t = Date.parse(`${raw.trim()}T23:59:59Z`);
    return Number.isFinite(t) ? raw.trim() : null;
}
const endOf = (day: string): number => Date.parse(`${day}T23:59:59Z`);

async function tellLeads(storage: Storage, config: AimeatConfig, organism: OrganismRecord, key: string, vars: Record<string, string>): Promise<void> {
    for (const lead of organismOwners(organism)) {
        await notify(storage, `${lead}@${config.nodeId}`, {
            type: `team_${key}`, title: `${key.replace(/_/g, ' ')}: ${vars.who ?? ''}`.trim(),
            link: `/v1/profile?tab=organisms&org=${encodeURIComponent(organism.id)}`,
            i18n: { key: `team_${key}`, vars, orgVars: { org: organism.id } },
        });
    }
}

/** Take one person out of the team on their day. `stays`: the last lead. `withdrawn`: they had not joined. */
async function endMembership(storage: Storage, config: AimeatConfig, organism: OrganismRecord, account: string): Promise<'ended' | 'withdrawn' | 'stays'> {
    let membership = await storage.getMembership(organism.id, account);
    if (membership?.status === 'invited') {
        await withdrawOpenInvitations(storage, config, { organism, canceller: organismOwners(organism)[0], account });
        // Accepted while it was being withdrawn: the person is a member, and their day has passed.
        membership = await storage.getMembership(organism.id, account);
        if (membership?.status !== 'active') return 'withdrawn';
    }
    if (!membership || membership.status !== 'active') return 'ended';
    let org = organism;
    if (organismOwners(org).includes(account)) {
        const out = await removeOrganismOwner(storage, config, org, account, { performedBy: 'team-end' });
        if (!out.ok) return 'stays';
        org = (await storage.getOrganism(org.id)) ?? org;
    }
    const actor = organismOwners(org)[0];
    // An emailed invitation to the member's own address would make them a member again with no last day.
    await withdrawOpenInvitations(storage, config, { organism: org, canceller: actor, emailHash: (await storage.getGHII(`${account}@${config.nodeId}`))?.emailHash });
    try {
        await removeOrganismMember(storage, config, { organism: org, callerOwner: actor, targetRaw: account });
        return 'ended';
    } catch (err) {
        if (err instanceof MemberRemoveError && err.code === 'NOT_MEMBER') return 'ended';
        throw err;
    }
}

/** One due day of a person: done, and the leads told. Answers whether the entry changed. */
async function endPerson(storage: Storage, config: AimeatConfig, organism: OrganismRecord, team: TeamRecord, key: string, who: DayHolder, now: number): Promise<boolean> {
    const date = team.until![key];
    const once = async (mark: string, notice: string, vars: Record<string, string>): Promise<boolean> => {
        if (team.noticed![mark]) return false;
        await tellLeads(storage, config, organism, notice, vars);
        team.noticed![mark] = new Date(now).toISOString();
        return true;
    };
    switch (who.state) {
        case 'accepting': return false; // the next round finds the member, or the invitation open again
        case 'unknown': return once(`not-found:${key}`, 'member_not_found', { date });
        case 'ended': dropEndDay(team, key); return true;
        case 'unclear':
            await tellLeads(storage, config, organism, 'member_not_found', { date });
            dropEndDay(team, key);
            return true;
        case 'invited': {
            // Accepted at the same moment: the next round finds the member.
            if (!await withdrawEmailed(storage, organism.id, who.invitation)) return false;
            await tellLeads(storage, config, organism, 'invitation_ended', { who: who.email, date });
            dropEndDay(team, key);
            return true;
        }
        case 'account': {
            const ended = await endMembership(storage, config, organism, who.account);
            if (ended === 'stays') return once(`last-lead:${key}`, 'member_last_lead', { who: who.account, date });
            await tellLeads(storage, config, (await storage.getOrganism(organism.id)) ?? organism, ended === 'withdrawn' ? 'invitation_ended' : 'member_ended', { who: who.account, date });
            dropEndDay(team, key);
            return true;
        }
    }
}

/**
 * Whose each day is now. In the copy of the record: a day given for something that has ended is taken out,
 * one under an address whose person has joined goes to their account, and one from before the ids is tied to
 * what it is found to be for. `changed` says whether the copy differs, `from` under which key a day was read.
 */
async function settleHolders(storage: Storage, organismId: string, team: TeamRecord): Promise<{ held: Map<string, DayHolder>; from: Map<string, string>; changed: boolean }> {
    const held = new Map<string, DayHolder>(), from = new Map<string, string>();
    let changed = false;
    for (const key of Object.keys(team.until!)) {
        const who = await holderOfDay(storage, organismId, team, key);
        if (who.state === 'ended') { dropEndDay(team, key); changed = true; }
        else held.set(key, who);
    }
    for (const [key, who] of [...held]) {
        const hash = addressOfEndKey(key);
        if (hash && who.state === 'account') {
            const own = accountEndKey(who.account);
            moveEndDay(team, hash, who.account, who.seat, 'account');
            held.delete(key);
            if (!held.has(own)) { held.set(own, who); from.set(own, key); }
            changed = true;
        } else if (!endDayIsTied(team, key) && who.state !== 'accepting' && who.state !== 'unclear') {
            tieEndDay(team, key, who.state === 'account' ? { seat: who.seat } : who.state === 'invited' ? { invitation: who.invitation } : {});
            changed = true;
        }
    }
    return { held, from, changed };
}

/** One team: what is due, done; what is near, told. Writes the record once, on its version. */
async function sweepOne(storage: Storage, config: AimeatConfig, organism: OrganismRecord, now: number): Promise<void> {
    const read = await readTeamRecordWithVersion(storage, organism.id);
    if (!read) return;
    const team: TeamRecord = { ...read.team, until: { ...(read.team.until ?? {}) }, untilFor: { ...(read.team.untilFor ?? {}) }, noticed: { ...(read.team.noticed ?? {}) } };
    const holders = await settleHolders(storage, organism.id, team);
    let changed = holders.changed;
    for (const [key, who] of holders.held) {
        const day = team.until![key], end = endOf(day);
        if (end <= now || who.state === 'unclear') {
            // The stored day decides: a lead may have given another one since the record was read.
            const stored = await readTeamRecordWithVersion(storage, organism.id);
            if (!stored || ![key, holders.from.get(key) ?? key].every(k => sameEndDay(stored.team, read.team, k))) continue;
            if (await endPerson(storage, config, organism, team, key, who, now)) changed = true;
        } else if (end - now <= ENDING_NOTICE_DAYS * DAY_MS && !team.noticed![key] && (who.state === 'account' || who.state === 'invited')) {
            await tellLeads(storage, config, organism, 'member_ending', { who: who.state === 'account' ? who.account : who.email, date: day });
            team.noticed![key] = new Date(now).toISOString();
            changed = true;
        }
    }
    let archiveDay: string | null = null;
    if (team.endsOn) {
        const end = endOf(team.endsOn);
        if (end <= now) {
            // The record is written first: archiving the organism archives its records too, the team
            // record with them, and an archived record is no longer written on its version.
            archiveDay = team.endsOn;
            team.endedOn = team.endsOn;
            delete team.endsOn;
            changed = true;
        } else if (end - now <= ENDING_NOTICE_DAYS * DAY_MS && !team.noticed!['team']) {
            await tellLeads(storage, config, organism, 'ending', { date: team.endsOn });
            team.noticed!['team'] = new Date(now).toISOString();
            changed = true;
        }
    }
    if (changed && !(await writeTeamRecord(storage, config, organism.id, team, read, read.team.createdBy))) {
        logger.info('team: the end sweep found the team record changed, it runs again next round', { orgId: organism.id });
        return;
    }
    if (archiveDay) {
        const lead = organismOwners(organism)[0];
        const out = await organismArchiveOp({ storage, config }, { principal: `${lead}@${config.nodeId}`, ownerName: lead, roles: ['owner'], scopes: [] }, organism.id, 'archive', { level: 'organism' });
        if (out.ok) {
            await tellLeads(storage, config, organism, 'ended', { date: archiveDay });
        } else {
            // Not archived: the end day goes back, so the next round tries again.
            logger.warn('team: a team that reached its end date was not archived', { orgId: organism.id, code: out.code });
            const again = await readTeamRecordWithVersion(storage, organism.id);
            if (again) await writeTeamRecord(storage, config, organism.id, { ...again.team, endsOn: archiveDay, endedOn: undefined }, again, again.team.createdBy);
        }
    }
}

/** Every team with a person's or the team's end date: run what is due. Never throws per team. */
export async function sweepTeamEnds(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<{ teams: number }> {
    let teams = 0;
    for await (const organism of teamOrganisms(storage, 'exclude')) {
        teams++;
        try { await sweepOne(storage, config, organism, now); }
        catch (err) { logger.warn('team: the end sweep failed for one team', { orgId: organism.id, error: String(err) }); }
    }
    return { teams };
}
