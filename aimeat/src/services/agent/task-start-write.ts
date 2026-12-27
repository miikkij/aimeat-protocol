/**
 * @file src/services/agent/task-start-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent's own answer to "may it start work without asking me": set it, and show it.
 *   One implementation behind PATCH /v1/agents/:name/task-start and aimeat_agent_task_start_set, and
 *   one view of it for every surface that lists agents.
 *
 *   NEVER THE AGENT ITSELF. `agent:write` is the word that changes a sibling's mode, run mode and
 *   tags, and this follows it, with one addition: an agent may not set its own. A setting the party
 *   it constrains can loosen is not a setting.
 * @structure setAgentTaskStart() · setAgentTaskStartSettings() · setAgentTaskStartFloor() · taskStartView() · scopeUseLookup()
 * @usage
 *   const out = await setAgentTaskStart({ storage, config }, req.auth!.owner, resolve(req), name, req.body?.task_start);
 *   res.json(success(nodeId, { name: out.agent.name, ...taskStartView(out.agent) }));
 * @version-history
 *   2026-12-26 — An unlisted agent hidden from the caller's account is not found (known/agent.ts knownAgent).
 *   v1.6.0 — 2026-12-25 — setAgentTaskStartFloor takes the caller, and admits another of the owner's agents
 *     holding agent:write and agent:permissions-add, for words it holds itself (security review, item E1.5).
 *   v1.5.0 — 2026-11-26 — task_start of a required operator service's agent is the operator's
 *     (requiredAgentFence, 403 OPERATOR_SERVICE_REQUIRED); the floor and app waits stay the person's.
 *   v1.4.0 — 2026-11-19 — setAgentTaskStartSettings() and `task_start_app_waits` in the view: the owner
 *     makes a task that waits for them wait also when an app starts it (feature audit 2026-11-19, 2.1).
 *   v1.3.1 — 2026-10-28 — task_start_wildcard describes the narrowing the owner may apply, never one
 *     the node makes: the node no longer narrows an agent holding `*` by itself (Jouni 2026-10-28).
 *   v1.3.0 — 2026-10-23 — setAgentTaskStartFloor (owner in person only) and `task_start_floor_accepted`
 *     in the view: the floor permissions the owner let this agent start work with (Jouni 2026-10-23).
 *   v1.2.0 — 2026-10-18 — `'*'` leaves task_start_held_by: a ready `*` agent is narrowed at its next
 *     start decision instead of being held (services/scope-auto-narrow.ts).
 *   v1.1.0 — 2026-10-02 — The view carries the `*` narrowing status (task_start_wildcard), and `'*'`
 *     joins task_start_held_by once it holds the agent.
 *   v1.0.0 — 2026-10-02 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { PERMISSIONS_ADD_SCOPE } from '../../utils/scope-coverage.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import { knownAgent } from '../known/agent.js';
import { siblingActRefusal, type SiblingActRefusal } from './sibling-act.js';
import { emitChange } from '../event-bus.js';
import { resolveAgentTarget, requiredAgentFence, type AgentWriteDeps, type AgentWriteOutcome } from './profile-write.js';
import { agentStartDefault, floorScopesOf, acceptedFloorOf, appStartWaits, TASK_START_FLOOR } from './task-rules.js';
import { readScopeUse, wildcardStatus, flushScopeUse, type AgentScopeUse, type ScopeUseRecord } from '../scope/use.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

/**
 * How an agent's tasks start, as every list and answer shows it.
 *
 *   task_start          what the owner set: 'automatic', 'confirm', or null (nobody has said)
 *   task_start_effective what applies: the setting, or the one the agent's mode gives
 *   task_start_held_by  the permissions that make every task wait whatever the setting; empty when
 *                       none do. Read from the words the agent holds by name: `*` is never among
 *                       them, because the owner gave it and it does not hold tasks
 *                       (agent-task-rules.ts floorScopesOf). The switch on the agent card reads this
 *                       to say why it has no effect.
 *   task_start_wildcard for an agent holding `*`: how far its usage record is, what it used, and the
 *                       narrowing the owner may apply with one press (services/scope/use.ts); the
 *                       node never applies it. Null for every other agent.
 *   task_start_floor_accepted the floor permissions accepted for this agent (setAgentTaskStartFloor) and it
 *                       holds: they no longer hold its tasks (agent-task-rules.ts acceptedFloorOf).
 *   task_start_app_waits true when a task that waits for the owner in person waits also when an app
 *                       starts it (task-rules.ts appStartWaits); false lets the app start it.
 */
export function taskStartView(
    agent: Pick<AgentRecord, 'mode'> & Partial<Pick<AgentRecord, 'taskStart' | 'defaultScopes' | 'taskStartFloor' | 'taskStartAppWaits'>>,
    use?: AgentScopeUse,
): {
    task_start: 'automatic' | 'confirm' | null;
    task_start_effective: 'automatic' | 'confirm';
    task_start_held_by: string[];
    task_start_floor_accepted: string[];
    task_start_app_waits: boolean;
    task_start_wildcard: { ready: boolean; days_left: number; since: string | null; used: string[]; proposal: string[] } | null;
} {
    const w = wildcardStatus(agent, use);
    return {
        task_start: agent.taskStart ?? null,
        task_start_effective: agentStartDefault(agent),
        task_start_held_by: floorScopesOf(agent),
        task_start_floor_accepted: acceptedFloorOf(agent),
        task_start_app_waits: appStartWaits(agent),
        task_start_wildcard: w.holds ? { ready: w.ready, days_left: w.daysLeft, since: w.since, used: w.used, proposal: w.proposal } : null,
    };
}

/**
 * The usage records a list of agents needs, read once per owner and only when one of them holds `*`.
 * Returns a lookup by agent GAII for taskStartView's second argument.
 */
export async function scopeUseLookup(
    storage: Storage, agents: ReadonlyArray<Pick<AgentRecord, 'gaii' | 'name'> & Partial<Pick<AgentRecord, 'defaultScopes'>>>,
): Promise<(agent: Pick<AgentRecord, 'gaii' | 'name'>) => AgentScopeUse | undefined> {
    const owners = new Set(agents.filter(a => (a.defaultScopes ?? []).includes('*')).map(a => ownerGhiiOf(a.gaii)));
    // The list shows what a `*` agent did a moment ago too: the buffer is written before it is read.
    if (owners.size > 0) await flushScopeUse(storage);
    const records = new Map<string, ScopeUseRecord>();
    for (const owner of owners) records.set(owner, await readScopeUse(storage, owner));
    return (a) => records.get(ownerGhiiOf(a.gaii))?.agents[a.name];
}

/**
 * Set whether `identifier`'s tasks start on their own. `null` goes back to nobody-has-said (the
 * mode decides again); `undefined` is a caller that sent no field and is refused, not read as null.
 */
export async function setAgentTaskStart(
    deps: AgentWriteDeps,
    callerOwner: string,
    callerPrincipal: string,
    identifier: string,
    raw: unknown,
): Promise<AgentWriteOutcome> {
    const gaii = resolveAgentTarget(deps.config, callerOwner, identifier);
    const agent = await knownAgent(deps, callerOwner, gaii);
    if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    if (agent.owner !== callerOwner) {
        return { ok: false, code: 'ACCESS_DENIED', message: 'You can only set how the tasks of your own agents start' };
    }
    if (callerPrincipal === gaii) {
        return { ok: false, code: 'ACCESS_DENIED', message: 'An agent cannot change how its own tasks start. Ask the owner, or another of their agents with agent:write.' };
    }
    const clearing = raw === null;
    if (!clearing && raw !== 'automatic' && raw !== 'confirm') {
        return { ok: false, code: 'INVALID_INPUT', message: "task_start must be 'automatic', 'confirm', or null to leave it to the agent's mode" };
    }
    // 'confirm' would hold every task of a required operator service's agent: the operator's to set.
    const fenced = await requiredAgentFence(deps, gaii, callerPrincipal, 'changing how its tasks start');
    if (fenced) return fenced;
    const updated = await deps.storage.updateAgent(gaii, { taskStart: clearing ? null : raw });
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    emitChange('agents');
    return { ok: true, agent: updated };
}

/**
 * Set how `identifier`'s tasks start, both answers at once: `taskStart` as setAgentTaskStart reads
 * it, and `appWaits` (`taskStartAppWaits`): true makes a task that waits for the owner in person
 * wait also when an app starts it, false or null lets the app start it again. `undefined` leaves a
 * field as it is; both undefined is refused. Every value is checked before anything is written.
 *
 * The same callers as setAgentTaskStart, with one fence of its own: an app (`callerIsApp`) may
 * switch appWaits on and never off. The setting constrains the app, and a setting the party it
 * constrains can loosen is not a setting.
 */
export async function setAgentTaskStartSettings(
    deps: AgentWriteDeps,
    caller: { owner: string; principal: string; isApp: boolean },
    identifier: string,
    input: { taskStart?: unknown; appWaits?: unknown },
): Promise<AgentWriteOutcome> {
    if (input.taskStart === undefined && input.appWaits === undefined) {
        return { ok: false, code: 'INVALID_INPUT', message: 'Send task_start, task_start_app_waits, or both.' };
    }
    if (input.taskStart !== undefined && input.taskStart !== null && input.taskStart !== 'automatic' && input.taskStart !== 'confirm') {
        return { ok: false, code: 'INVALID_INPUT', message: "task_start must be 'automatic', 'confirm', or null to leave it to the agent's mode" };
    }
    if (input.appWaits !== undefined && input.appWaits !== null && typeof input.appWaits !== 'boolean') {
        return { ok: false, code: 'INVALID_INPUT', message: 'task_start_app_waits must be true, false or null' };
    }
    const gaii = resolveAgentTarget(deps.config, caller.owner, identifier);
    const agent = await knownAgent(deps, caller.owner, gaii);
    if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    if (agent.owner !== caller.owner) {
        return { ok: false, code: 'ACCESS_DENIED', message: 'You can only set how the tasks of your own agents start' };
    }
    if (caller.principal === gaii) {
        return { ok: false, code: 'ACCESS_DENIED', message: 'An agent cannot change how its own tasks start. Ask the owner, or another of their agents with agent:write.' };
    }
    if (caller.isApp && input.appWaits !== undefined && input.appWaits !== true) {
        return { ok: false, code: 'ACCESS_DENIED', message: 'An app cannot let itself start tasks that wait for the owner. Ask the owner to change it on the agent card.' };
    }
    // How a required operator service's agent starts its tasks is the operator's; appWaits, which
    // constrains the person's apps, stays the person's.
    if (input.taskStart !== undefined) {
        const fenced = await requiredAgentFence(deps, gaii, caller.principal, 'changing how its tasks start');
        if (fenced) return fenced;
    }
    const updates: Partial<AgentRecord> = {};
    if (input.taskStart !== undefined) updates.taskStart = input.taskStart as AgentRecord['taskStart'];
    if (input.appWaits !== undefined) updates.taskStartAppWaits = input.appWaits === true ? true : null;
    const updated = await deps.storage.updateAgent(gaii, updates);
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    emitChange('agents');
    return { ok: true, agent: updated };
}

/**
 * Set the floor permissions `identifier` may start work with (`taskStartFloor`): a list of words from
 * TASK_START_FLOOR, or `null` / `[]` for none. The list replaces the stored one.
 *
 * THE OWNER IN PERSON, OR ANOTHER OF THEIR AGENTS holding agent:write and agent:permissions-add, the
 * permission that already lets it give another agent permissions (scope-add.ts; Jouni, 2026-12-25;
 * until then the owner in person only). Never the agent itself, not an app, not a visitor. An agent
 * names only words it holds itself, and the whole list is asked, not the words it adds: the list it
 * read may have changed, and a word the owner took out meanwhile must not come back through an agent
 * that lacks it. A shorter list, or none, only makes the work wait again.
 *
 * A word that is not on the floor is refused rather than stored, so the list never claims more than
 * it does. A word the target does not hold yet is stored and takes effect if it is granted.
 */
export async function setAgentTaskStartFloor(
    deps: AgentWriteDeps & { config: AimeatConfig },
    caller: CallerContext,
    identifier: string,
    raw: unknown,
): Promise<AgentWriteOutcome | SiblingActRefusal> {
    const gaii = resolveAgentTarget(deps.config, caller.owner, identifier);
    const refused = await siblingActRefusal(deps, caller, gaii, ['agent:write', PERMISSIONS_ADD_SCOPE], {
        what: 'Letting an agent start work with these permissions',
        own: 'An agent does not decide which of its own permissions let its work start without asking.',
    });
    if (refused) return refused;
    const agent = await deps.storage.getAgent(gaii);
    if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    const floorWords = TASK_START_FLOOR.map(f => f.scope);
    if (raw !== null && !(Array.isArray(raw) && raw.every(w => typeof w === 'string'))) {
        return { ok: false, code: 'INVALID_INPUT', message: `task_start_floor must be a list of permissions from: ${floorWords.join(', ')}; or null for none` };
    }
    const words = [...new Set((raw ?? []) as string[])];
    const unknown = words.filter(w => !floorWords.includes(w));
    if (unknown.length > 0) {
        return { ok: false, code: 'INVALID_INPUT', message: `Not a permission that holds tasks: ${unknown.join(', ')}. Allowed: ${floorWords.join(', ')}` };
    }
    const notHeld = words.filter(w => !caller.has(w));
    if (notHeld.length > 0) {
        return { ok: false, code: 'SCOPE_NOT_HELD',
            message: `An agent can only name permissions it has itself, and this one does not have ${notHeld.join(', ')}. The owner can name them on the agent's page.` };
    }
    const updated = await deps.storage.updateAgent(gaii, { taskStartFloor: words.length ? words : null });
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    await recordAgentAct(deps, caller, {
        act: words.length ? 'start_words_set' : 'start_words_default', name: agent.name, what: words.join(', '), subject: gaii,
    });
    emitChange('agents');
    return { ok: true, agent: updated };
}
