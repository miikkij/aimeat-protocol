/**
 * @file src/services/agents/remove-agent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing an agent: one implementation behind DELETE /v1/agents/:name and the
 *   aimeat_agent_delete MCP tool.
 *
 *   WHO MAY REMOVE. The OWNER in person may remove any of their own agents. An AGENT may remove an
 *   agent only when all three hold: same owner, it is the principal that authorized this agent's
 *   registration (`registeredBy`), and it carries `agent:delete`. Two cases need it: a fleet
 *   concierge clearing away what it built when its container is deprovisioned, and the person's own
 *   AI removing an agent it proposed (routes/agents-v2/agent-proposals.ts records the proposer as
 *   `registeredBy`) when the person says so. It must not be able to end the agents it never made.
 *
 *   Why not same-owner alone, which is what /tags, /mode and /console-url use. Those write a field;
 *   this ends another principal's work and its credentials. Same-owner here would mean every agent
 *   an owner has may end every sibling it has never seen, granted by nothing more than existing. Why
 *   not the scope alone: it would hand a single approved agent the whole fleet. The two conditions
 *   together are the narrow thing, and neither is sufficient by itself.
 *
 *   WHY IT IS A SERVICE. Until 2026-11-12 the whole operation was written in the route, and no MCP
 *   tool reached it: on aimeat.io the person's AI had proposed an agent, the person asked it to
 *   remove that agent again, and the only way was the Agents page. A tool that repeated the steps
 *   would be a second implementation of the order they run in (entry, delete, clear), which is the
 *   part that matters.
 * @structure AgentRemoveDeps · AgentRemoveCaller · AgentRemoved · removeAgent()
 * @usage
 *   const out = await removeAgent({ storage, config, closeMcpSessions: closeMcpSessionsForGaii },
 *     { owner: req.auth!.owner, principal: req.auth!.sub, ownerInPerson }, name);
 *   if (!out.ok) return res.status(out.status).json(error(nodeId, out.code, out.message));
 * @version-history
 *   2026-12-26 — The welcome page the agent stored becomes the account's before the delete and stays as open
 *     as it was (services/portfolio/one-page.ts; security review U9).
 *   2026-12-25 — The providers of the accounts the agent connected are asked to end its access, after the
 *     delete, and `provider_access_left` names those that did not (security review, decisions of portions
 *     53 and 54).
 *   2026-12-22 — The order: an entry in the list of removals, then the record, then what names the agent. A
 *     delete that fails changes nothing, and no reader of agents meets an agent that is half removed. The
 *     delete acts on the record that was read, so of two removals at once the slower one leaves a new agent
 *     of the name alone (services/agent/removal-entries.ts; security review portion 31, rounds 9 to 11).
 *   2026-12-22 — It goes out of every record that lists agents and gives the listed ones something: a new
 *     agent of the same name wrote the company's page unasked (services/agent/internal/forget-agent-grants.ts).
 *   2026-12-22 — Its skill links, workspace, purchase limit and permission-use record go too: a new agent of
 *     the same name could spend within the removed one's limit (services/agent/internal/forget-owner-records.ts).
 *   2026-12-22 — The keys and the AI settings the owner kept for the agent go with it, so a new agent of
 *     the same name starts without them (services/agent/internal/forget-ai-settings.ts; security review portion
 *     31, F-a5a5de40fe).
 *   2026-12-22 — The record of the tool-limit notice its owner got goes with it (services/crews/tool-limit-notice.ts).
 *   2026-12-15 — Its open work with another server is told to that server as cancelled after the deletion (federation phase 5.3, change-prover run).
 *   2026-12-13 — The open Agent v2 tasks the agent asked for are cancelled by deleteAgent, and their
 *     workers are told (v2-tasks-ops.ts announceTasksCancelled).
 *   v1.4.0 — 2026-12-11 — What the agent wrote into an organism's workspaces stays with the workspace:
 *     its rows there, a public form's config among them, become the organism's before the delete
 *     (services/workspace/place-held.ts placeKeepsRemovedAgentContent; wish of 2026-12-11).
 *   v1.3.0 — 2026-11-29 — The agent's open questions leave the person's bell: every button that calls
 *     its address goes (services/notifications/agent-gone.ts;
 *     wish-agentin-poisto-merkitsee-sen-avoimet-lupakysymykset-vastatui).
 *   v1.2.0 — 2026-11-26 — An ordinary removal of an agent the operator requires answers 403
 *     OPERATOR_SERVICE_REQUIRED (services/operator-services-record/required.ts).
 *   v1.1.0 — 2026-11-26 — Removing the agent an operator service made for the person marks the
 *     service `removed` for them, before the delete, and a ledger failure fails the removal
 *     (services/operator-services-record/agent-removed.ts); `opts.operatorServiceLine: 'leave'` for the
 *     callers that write the line themselves.
 *   v1.0.0 — 2026-11-12 — Extracted from routes/agents/management.ts
 *     (wish-the-owner-s-ai-can-remove-an-agent-end-its-task-and-delete-a), with one addition: the
 *     schedules somebody else made to give the agent work are turned off and named in the answer
 *     (`schedules_turned_off`). On aimeat.io the schedule of a removed agent went on queueing a
 *     task a day for an agent that no longer existed.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { standingWorkOf, noticeStandingWork } from '../agent/standing-work.js';
import { receiversMadeBy, noticeReceiversKept } from '../receivers/makers.js';
import { confirmRemoval, dropRemovals, openRemoval, runRemoval } from '../agent/removal-entries.js';
import type { ScheduleTurnedOff } from '../agent/stop-removed-agent.js';
import { evictAgentTelemetry } from '../activity/telemetry-buffer.js';
import { nodeContext } from '../node/context.js';
import { emitChange } from '../event-bus.js';
import { noteAgentRemoved } from '../operator-services-record/agent-removed.js';
import { requiredAgentRefusal } from '../operator-services-record/required.js';
import { placeKeepsRemovedAgentContent } from '../workspace/place-held.js';
import { keepPageOfRemovedAgent } from '../portfolio/one-page.js';
import { announceTasksCancelled } from '../agent/v2-tasks-ops.js';
import { logger } from '../../utils/logger.js';
import { openAcrossOf, tellAcrossCancelled } from '../federation/work/cancel.js';
import { accountsToEnd, endAtProviders, noticeAccessLeft, type AccessLeft } from '../connections/end-at-provider.js';
import { announceConnectionChange } from '../connections/live.js';

export interface AgentRemoveDeps {
    storage: Storage;
    config: AimeatConfig;
    /**
     * Closes the agent's open MCP transports and answers how many (mcp/session-registry.ts
     * closeMcpSessionsForGaii). Handed in, because a service does not import the MCP layer.
     */
    closeMcpSessions: (gaii: string) => number;
}

export interface AgentRemoveCaller {
    /** The account the caller acts in: a bare account name (auth.owner). */
    owner: string;
    /** The caller's own principal: the owner's name for an owner session, the GAII for an agent. */
    principal: string;
    /**
     * The account holder's own session (an operator satisfies it), never an agent or an ecosystem
     * principal even when its token carries the owner's name: that field is the human it acts FOR,
     * which is the confusion invariant 11 is about.
     */
    ownerInPerson: boolean;
}

export interface AgentRemoved {
    deleted: true;
    name: string;
    gaii: string;
    /** How many credentials this ended. "Deleted" and "it can no longer act" are different claims. */
    sessions_revoked: number;
    mcp_sessions_closed: number;
    standing_work: Awaited<ReturnType<typeof standingWorkOf>>;
    receivers_kept: Awaited<ReturnType<typeof receiversMadeBy>>;
    /** The schedules somebody else made to give this agent work, which this turned off (they stay in the list). */
    schedules_turned_off: ScheduleTurnedOff[];
    /** The accounts it had connected elsewhere whose access the node could not end there: the person removes it at the provider. */
    provider_access_left: AccessLeft[];
}

export type AgentRemoveResult =
    | { ok: true; data: AgentRemoved }
    | { ok: false; status: number; code: string; message: string };

/**
 * Remove the agent `agentName` of the caller's account. The caller already holds what the entry point asks (the owner role or agent:delete).
 * `opts.operatorServiceLine`: 'mark' (the default, an ordinary removal) marks an operator service's line
 * `removed` before the delete; 'leave' is for the callers that write the line themselves (the
 * operator-services sweep, a rolled-back approval, the person's own off switch).
 */
export async function removeAgent(
    deps: AgentRemoveDeps, caller: AgentRemoveCaller, agentName: string,
    opts: { operatorServiceLine?: 'mark' | 'leave' } = {},
): Promise<AgentRemoveResult> {
    const { storage } = deps;
    const ownerName = caller.owner;

    const agents = await loadOwnerAgents(storage, ownerName);
    const agent = agents.find(a => a.name === agentName);
    if (!agent) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Agent "${agentName}" not found under owner "${ownerName}"` };
    }

    if (!caller.ownerInPerson) {
        // The scope was already required at the entry point. This is the second condition, and the
        // reason the scope alone is not enough. `registeredBy` is written once, at creation, so it
        // names the principal that actually asked for this agent, not whoever reconnected it last.
        // An agent with no entry (created before this field existed) is not removable this way at
        // all, which is the safe direction: absence is not evidence of parentage. It is also what
        // keeps an agent from removing itself: registeredBy holds the owner's name or the asking
        // sibling's GAII, never the agent's own, so a self-removal is refused here.
        if (agent.registeredBy !== caller.principal) {
            return { ok: false, status: 403, code: 'ACCESS_DENIED',
                message: `You may only delete agents you registered yourself. "${agentName}" was not registered under your authorization.` };
        }
    }

    // First of all: the agent an operator service made for this person. Removing it is the person
    // turning the service off, remembered until they turn it on, and the line is written BEFORE the
    // delete; a ledger that cannot be written fails the removal here, with nothing changed
    // (services/operator-services-record/agent-removed.ts).
    if ((opts.operatorServiceLine ?? 'mark') === 'mark') {
        // An agent the operator requires is removed only by the operator (services/operator-services-record/required.ts).
        const required = await requiredAgentRefusal(storage, deps.config, agent.gaii, 'removing it');
        if (required) return required;
        await noteAgentRemoved(storage, deps.config, agent);
    }

    // Another removal may have finished meanwhile, and the name may be a new agent's: nothing of that one
    // is read or moved below.
    const gone = (): AgentRemoveResult => ({ ok: false, status: 404, code: 'NOT_FOUND', message: `Agent "${agentName}" not found under owner "${ownerName}"` });
    if ((await storage.getAgent(agent.gaii))?.createdAt !== agent.createdAt) return gone();
    // What the agent made that keeps standing: it stops with the agent, and a new agent under the
    // same name runs it again; the owner is told both (services/agent/standing-work.ts).
    const standing = await standingWorkOf(storage, ownerGhiiOf(agent.gaii), agent.gaii);
    // The receivers it made are the owner's and keep working; the answer and a notice say so (ruling 3, 2026-11-08).
    const receiversKept = await receiversMadeBy(storage, ownerGhiiOf(agent.gaii), agent.gaii);
    // What it wrote into an organism's workspaces stays with the workspace: a public form it made, a
    // draft, a document, and the files those reference, become the organism's before its memory is
    // deleted (services/workspace/place-held.ts), as a departing member's do.
    await placeKeepsRemovedAgentContent({ storage, config: deps.config }, agent.gaii);

    // The open Agent v2 tasks it asked other principals for: deleteAgent cancels them in storage, and
    // their workers are told below, as cancelTask tells them. At most 200; a worker past that learns
    // at its next read of the task.
    const askedOpen = await storage.listAgentV2Tasks(ownerName, { createdBy: agent.gaii, status: ['working', 'input_required'], limit: 200 })
        .catch(err => { logger.warn('deleteAgent: open v2 tasks not read', { gaii: agent.gaii, error: String(err) }); return []; });

    // Its open work with another server: deleteAgent cancels this node's row, and the other server is
    // told below, so a home returns the requester's escrow and a provider's server cancels its row.
    const acrossOpen = await openAcrossOf(storage, [agent.gaii])
        .catch(err => { logger.warn('deleteAgent: open work with other servers not read', { gaii: agent.gaii, error: String(err) }); return []; });

    // The accounts it connected elsewhere: the requests that end their access are made while the credentials
    // are stored, and sent after the delete (services/connections/end-at-provider.ts).
    const accounts = await accountsToEnd({ storage, config: deps.config }, [agent.gaii]);

    // The person's welcome page, when it is this agent's file: the account takes it over with its settings, so
    // the page stays as it is and no earlier page comes back in its place (services/portfolio/one-page.ts).
    await keepPageOfRemovedAgent({ storage, config: deps.config }, agent.gaii);

    const ended = { sessions: 0, mcp: 0, schedules: [] as ScheduleTurnedOff[], accessLeft: [] as AccessLeft[] };
    const done = (): AgentRemoveResult => ({
        ok: true,
        data: {
            deleted: true, name: agentName, gaii: agent.gaii,
            sessions_revoked: ended.sessions,
            mcp_sessions_closed: ended.mcp,
            standing_work: standing,
            receivers_kept: receiversKept,
            schedules_turned_off: ended.schedules,
            provider_access_left: ended.accessLeft,
        },
    });

    // The entry first, then the record, then what names the agent (services/agent/removal-entries.ts). The
    // record is whole until the delete: a delete that fails leaves an agent that has all it had, and the next
    // removal starts from the beginning. Once the record is gone, the entry says what is still to clear.
    const nodeId = deps.config.nodeId;
    let entry = await openRemoval(storage, nodeId, agent);
    const drop = () => dropRemovals(storage, nodeId, [entry]).catch(err => logger.warn('deleteAgent: the entry of a removal that did nothing stays until the next start', { gaii: agent.gaii, error: String(err) }));
    let deleted: boolean;
    try {
        deleted = await storage.deleteAgent(agent.gaii, agent.createdAt);
    } catch (err) {
        // The store may have deleted it and lost the answer. When that cannot be read, the entry stays: it
        // does nothing while the agent has a record.
        const now = await storage.getAgent(agent.gaii).catch(() => { throw err; });
        if (now) {
            await drop();
            throw err;
        }
        deleted = true;
    }
    if (!deleted) {
        // Another removal of this agent was faster, and that one does what follows a removal.
        await drop();
        const now = await storage.getAgent(agent.gaii);
        if (!now) return done();
        if (now.createdAt !== agent.createdAt) return gone();
        return { ok: false, status: 500, code: 'INTERNAL', message: 'Failed to delete agent' };
    }

    // No credential of it counts from here on: a token of any kind counts only while the agent it names has a
    // record made before it (auth/agent-alive.ts). A tunnel verifies its bearer once, at upgrade, and an open
    // MCP session is a live socket too, so both are closed now and not at the agent's next call.
    try { nodeContext().tunnel?.closeForGaii(agent.gaii); } catch (err) { logger.warn('deleteAgent: the tunnel did not close', { gaii: agent.gaii, error: String(err) }); }
    try { ended.mcp = deps.closeMcpSessions(agent.gaii); } catch (err) { logger.warn('deleteAgent: the MCP sessions did not close', { gaii: agent.gaii, error: String(err) }); }
    evictAgentTelemetry(agent.gaii);

    // Its sessions, the schedules that gave it work, its questions in the bell and all that names it
    // (services/agent-record/clearing.ts). The agent is removed whatever happens here: a step that failed stays on
    // the entry, and the next start or the next agent of the name runs it.
    try {
        entry = await confirmRemoval(storage, nodeId, entry);
        await runRemoval({ storage, config: deps.config }, entry, {
            onStep: (what, answer) => {
                if (what === 'sessions') ended.sessions = answer as number;
                if (what === 'schedules') ended.schedules = answer as ScheduleTurnedOff[];
            },
        });
    } catch (err) {
        logger.error('deleteAgent: what the agent had by name was not all cleared; the next start tries again', { gaii: agent.gaii, error: String(err) });
    }

    await announceTasksCancelled(storage, ownerName, askedOpen.map(t => t.taskId));
    await tellAcrossCancelled({ storage, config: deps.config }, acrossOpen, 'The agent was removed.');
    await noticeStandingWork(storage, ownerGhiiOf(agent.gaii), agent.name, standing, 'stopped');
    await noticeReceiversKept(storage, ownerGhiiOf(agent.gaii), agent.name, receiversKept);

    // Before the providers are asked: the removal is done, and an open page need not wait for them.
    emitChange('agents');
    if (accounts.length) announceConnectionChange(agent.gaii);
    ended.accessLeft = await endAtProviders(accounts);
    await noticeAccessLeft(storage, ownerGhiiOf(agent.gaii), agent.name, ended.accessLeft);
    return done();
}
