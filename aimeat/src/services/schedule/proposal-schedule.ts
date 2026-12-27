/**
 * @file src/services/schedule/proposal-schedule.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The schedule an approved agent proposal starts with. A proposal may name a rhythm
 *   (`AgentProposal.schedule`, a five-field cron), and until 2026-12-26 only the new-agent page made a
 *   schedule of it, in the browser after the approval. An approval from any other place (the home's
 *   waiting list, the agents list, an API call) made an agent that ran once and never again, although
 *   the proposal said "every weekday at 7".
 *
 *   The approval makes it now, so every approver gets the same agent. The approver may name another
 *   rhythm or none (`schedule` in the body); a body that says nothing takes the proposal's own.
 *
 *   THE CLOCK IS THE PERSON'S. The hour belongs to the time zone the approving page sends, else the
 *   one the person chose, else the one their browser last sent. With none of them the node's own zone
 *   holds, as for every schedule made without one.
 *
 *   A SCHEDULE THAT WAS NOT MADE UNDOES NOTHING. The agent exists, and the answer says why it has no
 *   schedule, as it does for a connector that did not take the agent.
 * @structure askedSchedule(body, proposal) · makeProposalSchedule(deps, caller, agent, asked)
 * @usage
 *   const asked = askedSchedule(req.body, proposal);
 *   if (!asked.ok) return refuse(asked.message);
 *   const schedule = await makeProposalSchedule({ storage, config }, caller, agent, asked);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { displayPrefsFor, isValidTimeZone } from '../display-prefs.js';
import { personClock } from '../account-facts/person-zone.js';
import { isValidCron } from '../schedule-record/gate.js';
import { createScheduleRecord } from './write.js';
import { logger } from '../../utils/logger.js';

/** What the approval asks of the clock: a rhythm, or none, and whether the node hands each result to the person. */
export interface AskedSchedule { cron: string | null; timezone?: string; deliver?: 'owner' }

/** The schedule the approval answered with: what was made, or why it was not. */
export type ProposalSchedule =
    | { id: string; cron: string; timezone: string | null }
    | { problem: { code: string; message: string } };

/**
 * The rhythm this approval asks for, read before anything is written. `schedule` absent takes the
 * proposal's own; null or an empty text asks for none; a text is a five-field cron.
 */
export function askedSchedule(
    body: Record<string, unknown> | undefined, proposal: { schedule?: string | null },
): { ok: true; asked: AskedSchedule } | { ok: false; message: string } {
    const zone = body?.timezone;
    if (zone !== undefined && zone !== null && !isValidTimeZone(zone)) {
        return { ok: false, message: 'timezone is an IANA time zone name such as "Europe/Helsinki". Nothing was created.' };
    }
    // The other fields of the schedule: `deliver: "owner"` is the word POST /v1/schedules takes.
    const rest = {
        ...(isValidTimeZone(zone) ? { timezone: zone } : {}),
        ...(body?.deliver === 'owner' ? { deliver: 'owner' as const } : {}),
    };
    const given = body?.schedule;
    if (given === undefined) return { ok: true, asked: { cron: proposal.schedule || null, ...rest } };
    if (given === null) return { ok: true, asked: { cron: null, ...rest } };
    const cron = typeof given === 'string' ? given.trim() : null;
    if (cron === '') return { ok: true, asked: { cron: null, ...rest } };
    if (cron === null || cron.split(/\s+/).length !== 5 || !isValidCron(cron)) {
        return { ok: false, message: 'schedule is a five-field cron such as "0 7 * * *" (every morning at 7), or null for no schedule. Nothing was created.' };
    }
    return { ok: true, asked: { cron, ...rest } };
}

/**
 * Make the agent's schedule: one task at each fire, with the agent's purpose as the work, exactly as
 * the new-agent page made it. Null when no rhythm was asked for.
 */
export async function makeProposalSchedule(
    deps: { storage: Storage; config: AimeatConfig },
    caller: CallerContext,
    agent: { name: string; displayName: string; purpose: string },
    asked: AskedSchedule,
): Promise<ProposalSchedule | null> {
    if (!asked.cron) return null;
    // A session on a personal access token approves within its own words: the schedules route asks
    // task:write of it, so this path does too.
    if (!caller.has('task:write')) {
        return { problem: { code: 'SCOPE_INSUFFICIENT', message: 'The agent was made. Its schedule was not, because this session may not give agents work (task:write).' } };
    }
    const timezone = asked.timezone ?? (await displayPrefsFor(deps.storage, caller.owner)).timezone
        ?? (await personClock(deps.storage, caller.owner))?.zone;
    try {
        const out = await createScheduleRecord(deps, {
            owner: caller.owner,
            identity: caller.principal,
            isOwnerSession: caller.inPerson,
            scopes: [...caller.scopes],
            roles: [...caller.roles],
            isApp: false,
            isEcosystem: false,
        }, {
            kind: 'agent_task',
            cron: asked.cron,
            ...(timezone ? { timezone } : {}),
            display_name: agent.displayName,
            task_title: agent.displayName,
            task_description: agent.purpose,
            ...(asked.deliver ? { deliver: asked.deliver } : {}),
        }, agent.name);
        if (!out.ok) return { problem: { code: out.code, message: out.message } };
        return { id: out.schedule.id, cron: out.schedule.cron, timezone: out.schedule.timezone ?? null };
    } catch (err) {
        logger.error('Agent proposal: the schedule could not be made', {
            event: 'agent_v2.proposal_schedule_failed', owner: caller.owner, name: agent.name, error: String(err),
        });
        return { problem: { code: 'SCHEDULE_FAILED', message: 'The agent was made. Its schedule could not be saved; set it on the agent\'s page.' } };
    }
}
