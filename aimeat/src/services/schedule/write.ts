/**
 * @file src/services/schedule/write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Creating, editing and cancelling one schedule, once, for every surface that can do it.
 *
 *   WHY THIS FILE EXISTS. `POST /v1/schedules` and `aimeat_schedule_create` each built a
 *   ScheduledJobRecord by hand and each called storage.createScheduledJob, and the two builds had
 *   drifted apart in ways nobody finds by reading either file on its own:
 *
 *     - `description` and `purpose` are cut to 2000 and 500 characters on the route and were stored
 *       whole by the tool, so an agent could park an unbounded string on the owner's schedule row.
 *     - the route validates a cron expression on EDIT as well as on create. The tool validated
 *       nothing on edit, so `aimeat_schedule_update` could turn a working schedule into one that
 *       never fires again, and the owner would learn it from the absence of a result.
 *     - the route 404s when the named target agent does not exist, whatever the kind. The tool
 *       checked that for `agent_task` only and stored a dangling agentGaii for the other kinds.
 *     - the route separates "no such schedule" (404) from "not yours to edit" (403); the tool gave
 *       one message for both.
 *
 *   Step 3 of the August 2026 audit moved the GATE (kind, per-kind scope, cron) into
 *   services/schedule-record/gate.ts. This is the other half: the per-kind input checks, the record build,
 *   the write, and the two side effects a schedule has beyond its row — registering it with the
 *   running Scheduler so it actually fires, and the `scheduler` change event the UI listens on.
 *
 *   A schedule is the one record that keeps acting after the call that made it, which is why the
 *   checks here are worth having in one place: a difference between the doors does not show up as a
 *   failed request, it shows up weeks later as a job that fires wrong or never fires at all.
 *
 *   WHAT IS NOT SHARED: how a request is parsed and how a refusal is rendered. The route answers in
 *   the success()/error() envelope, the tool answers in text, and neither belongs in a service.
 * @structure
 *   - ScheduleWriteDeps / ScheduleWriteCaller / ScheduleWriteResult — the contract
 *   - canManageSchedule() — who may edit, cancel or run one, shared with the trigger route
 *   - newScheduleRefusal() — the gate and the owner's limits, for a create and for a caller that replaces one
 *   - createScheduleRecord() — gate, the kind's input (kind-input.ts), record build, store, register, emit
 *   - updateScheduleRecord() — manage check, patch validation, store, reschedule, emit
 *   - deleteScheduleRecord() — manage check, unregister, delete, forget its held instruction, emit
 *   - triggerScheduleRecord() — manage check, run once on the live clock, re-read, emit
 * @usage
 *   const out = await createScheduleRecord({ storage, config, scheduler }, caller, body);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2026-12-26 — `deliver` works on an `ai` schedule too: its answer goes to the owner's notifications.
 *   2026-12-26 — Editing, deleting or running another account's schedule answers as for an id that names nothing (known-to.ts).
 *   2026-12-24 — A new time for a workflow's timer, and its removal, are made in the workflow (workflow-timer.ts):
 *     the workflow's next save undid both. Pause, resume and Run now are as before.
 *   2026-12-23 — Security review portion 40, second round. What each kind's input is moved to kind-input.ts,
 *     and an edit asks all of it (C1). A create can name the schedules it replaces, which the owner's count
 *     leaves out (C4). A delete takes the held instruction and its question along (C7). A pause clears the
 *     next run. The caller and refusal types moved to write-types.ts.
 *   2026-12-23 — Security review portion 40. An edit checks the cron and the time zone it results in, also
 *     when it names one of them (F-4f0ef45c8c). What a schedule stores has a size limit (F-5ec6a6c37e). The
 *     count of an owner's schedules is taken beside the insert, one create at a time (F-ce1de5bf43). A
 *     sibling agent's new input to a `function` schedule waits for the owner as an `ai` schedule's does
 *     (F-b358c26174). An app's `deliver: "owner"` leaves the agent's definition as it is (F-6626561621).
 *   2026-12-23 — A `function` schedule's output key asks the same as an `ai` schedule's (the line below).
 *   2026-12-22 — An `ai` schedule whose output key holds a record no AI wrote needs the saver's own write
 *     permission (ai-read.ts aiScheduleInputRefusal; security review portion 33, F-2ab1206f01).
 *   2026-12-22 — A `function` schedule an app starts by hand runs through that app's binding (security review portion 33, C1).
 *   2026-12-12 — Kind `function`: an AI function on a clock, its input checked against the version it runs
 *     (services/schedule/function-job.ts; AI functions phase 2).
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   2026-11-02 — An agent_task schedule takes `deliver`: "owner" on create and edit ("none" on edit takes
 *     it off), and the node then hands each finished task's result to the owner
 *     (services/task-result-delivery.ts).
 *   2026-11-01 — The `dataproduct` kind: create and edit check that input.name names a data product
 *     definition of the owner (services/dataproduct-record/schedule-input.ts); only the name is stored (plan
 *     doc-mvwxcas3dom3, D9.5).
 *   2026-10-31 — Create asks schedules.min_interval_seconds and schedules.max_per_owner, and an edit
 *     that gives a new time asks the first (services/schedule-load-limits.ts; secaudit2026oct31w2
 *     round 10, f-2026aug-dos-ratelimit-2). A schedule that exists keeps its time.
 *   2026-10-31 — updateScheduleRecord writes a sibling's instruction hold before it stores the new
 *     instruction, and stores nothing when the hold cannot be written, so no fire between the two runs
 *     the instruction with the maker's reach (secaudit 2026-10-31 inv-27).
 *   2026-10-27 — A sibling agent's new prompt or input to an ai schedule that reads with more reach than
 *     the sibling has is stored and answered with a pending approval_request; the next fire waits for the
 *     owner (services/schedule-instruction-hold.ts; secaudit2026oct26, sibling-edit-fires-under-maker-reach).
 *   2026-10-25 — An extension schedule names the caller's own extension through
 *     services/component-address.ts (own first) and keeps its stored name (owner namespaces wish,
 *     secaudit2026oct22).
 *   2026-10-22 — An `ai` schedule's input may name no record of the owner or a sibling agent that the
 *     caller may not read itself (services/schedule-ai-read.ts aiScheduleInputRefusal), at create and
 *     at edit: 403 SCOPE_DENIED naming memory:read-as-owner. The owner in person and an app grant read
 *     every record, as before (secaudit 2026-10 wave 3, r49 the scheduled variant).
 *   2026-10-21 — triggerScheduleRecord: the app or ecosystem app that made an `extension` schedule on
 *     the once-only keep list (services/schedule-extension-keep.ts) may run it now without ext:invoke,
 *     as its fire runs; an edit by that app still asks the word.
 *   2026-10-20 — Four refusals from secaudit 2026-10, all on the same rule (a schedule acts as its
 *     maker, and a maker reaches no further through a schedule than it reaches directly):
 *     canManageSchedule names the caller's kind, so an ecosystem app manages only what it made and
 *     an agent manages no app-made or ecosystem-made schedule; an `ai` schedule's output_visibility
 *     is validated against the memory visibility vocabulary and the maker's organism membership at
 *     create AND at edit; the `eco-capability` input is checked by one helper on both paths; and a
 *     connections-publish schedule made by a non-owner may name only a file its maker can read,
 *     asked again at the fire (scheduleStorageFileRefusal).
 *   2026-10-16 — updateScheduleRecord and triggerScheduleRecord ask the per-kind scope of a caller
 *     who is not the owner in person, as create does (scheduleKindScopeRefusal); a pause or a rename
 *     asks none (QA audit F08a-02).
 *   2026-10-15 — canManageSchedule: an app manages only the schedule it made under its own grant, never
 *     an agent's; the comment says agents of the same owner manage each other's (feature-list audit #85).
 *   2026-10-05 — An app's schedule records its grant (`createdByApp`), so it fires as that app and
 *     stops with the grant (services/schedule-actor.ts; secaudit 2026-10, AI-2).
 *   2026-09-29 — The `refinery` kind: create and edit check input.prefix, the definition, and that its
 *     mailbox is the runner's own (services/refinery-record/schedule-input.ts); only the prefix is stored.
 *   2026-09-27 — An edit takes `prompt` and puts it where the kind keeps it (services/schedule-prompt.ts):
 *     an ai schedule's prompt, an agent_task schedule's task description. Other kinds refuse NO_PROMPT.
 *   v1.2.0 — 2026-09-26 — An `ai` schedule reads no record the node keeps for itself and writes its
 *     answer over none: create and edit refuse such an input or output key with 403 RESERVED_KEY
 *     (services/ai-job-keys.ts, the rule the AI job asks too). The fire asks again, for schedules
 *     stored earlier (secaudit 2026-09: A6-1, 573704db10ed).
 *   v1.1.0 — 2026-08-13 — triggerScheduleRecord(): "run it now" joins the other three. It was the one
 *     schedule operation living in the router alone, which is why it existed on HTTP and nowhere else
 *     — and a chat that can create a morning job but cannot run it once has no way to prove the job
 *     works before the user is told it does.
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 8: the schedule WRITE, both doors).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ScheduledJobRecord, ScheduleConstraint, AgentRecord } from '../../storage/interface.js';
import { buildGAII, isGEAI } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { mergeConstraintDefaults, knownConstraintTypes } from './constraints.js';
import { checkScheduleGate, scheduleKindScopeRefusal, type ScheduleKind } from '../schedule-record/gate.js';
import { cronProblem } from '../schedule-record/cron-check.js';
import { scheduleIntervalRefusal, scheduleCountRefusal, scheduleSizeRefusal, inScheduleCountOrder } from '../schedule-record/load-limits.js';
import { isKeptExtensionSchedule } from './extension-keep.js';
import { findExtension } from '../component-address/address.js';
import { HELD_KINDS, instructionHoldNeeded, holdInstruction, clearInstructionHold } from './instruction-hold.js';
import { forgetSchedule } from './forget.js';
import { knownSchedule } from './internal/known-to.js';
import { workflowTimerRefusal, agentRunsWorkflowTimers, isPauseOrResume } from './workflow-timer.js';
import { scheduleInputOf } from './internal/kind-input.js';
import type { ScheduleWriteCaller, ScheduleWriteRefusal } from './internal/write-types.js';
import type { Scheduler, JobOutcome } from '../scheduler.js';
import { nodeContext } from '../node/context.js';
import { withSchedulePrompt } from './prompt.js';
import { withDeliver } from '../task/result-delivery.js';
import { agentNotifiesItself, dropNotifyOfAgent } from '../crews/delivery-crew.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { DELIVER_SCOPE } from './source-ids.js';

export type { ScheduleWriteCaller, ScheduleWriteErrorCode, ScheduleWriteRefusal } from './internal/write-types.js';

/** The kinds whose fields are on the create body itself; the others have them in its `input`. */
const BODY_FIELD_KINDS: ReadonlySet<string> = new Set(['ai', 'agent_task', 'function', 'eco-capability']);

/** Whether an agent_task schedule's input sends each result to the owner (services/task/result-delivery.ts). */
const deliversToOwner = (input: unknown): boolean =>
    (input as { taskTemplate?: { deliver?: unknown } } | undefined)?.taskTemplate?.deliver === 'owner';

/** Fields an edit may change without changing what the schedule does: no word is asked for these. */
const QUIET_EDIT_FIELDS: ReadonlySet<string> = new Set(['enabled', 'display_name', 'description', 'purpose']);

export interface ScheduleWriteDeps {
    storage: Storage;
    config: AimeatConfig;
    /**
     * The live clock, so a stored schedule starts firing without a restart. The HTTP router holds an
     * injected instance and passes it; a surface created per-request (MCP) omits this and gets the
     * process-wide active one. Null on a node running without a scheduler: the row is stored and
     * nothing is armed, which is what both doors already did.
     */
    scheduler?: Scheduler | null;
}

/** Something about a stored schedule its maker should know, beside a success. */
export interface ScheduleWarning { code: string; message: string }

export type ScheduleWriteResult = { ok: true; schedule: ScheduledJobRecord; warnings?: ScheduleWarning[] } | ScheduleWriteRefusal;

/** updateScheduledJob answers null when the row vanished between the read and the write. */
export type ScheduleUpdateResult = { ok: true; schedule: ScheduledJobRecord | null } & Partial<HoldAnswer> | ScheduleWriteRefusal;
/** What an edit held for the owner adds to its answer: the pending request, or why none was filed. */
type HoldAnswer = { approval_request: unknown; warnings: ScheduleWarning[] };

/**
 * A manual run answers with what the clock actually did, not only that it was asked. `outcome.code`
 * separates "a task was queued" from "skipped, a previous run is still going" and from "it ran and
 * failed" — the three a caller must be able to tell apart before reporting success to anyone.
 */
export type ScheduleTriggerResult =
    { ok: true; schedule: ScheduledJobRecord | null; outcome: JobOutcome } | ScheduleWriteRefusal;

/** Normalise a constraints array from the request body (drop unknown types). */
function sanitizeConstraints(raw: unknown): ScheduleConstraint[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const known = new Set(knownConstraintTypes());
    const out: ScheduleConstraint[] = [];
    for (const c of raw) {
        if (!c || typeof c !== 'object') continue;
        const type = (c as { type?: string }).type;
        if (!type || !known.has(type)) continue;
        out.push({
            type,
            enabled: (c as { enabled?: boolean }).enabled === true,
            params: ((c as { params?: Record<string, unknown> }).params) ?? {},
            state: (c as { state?: Record<string, unknown> }).state,
        });
    }
    return out.length ? out : undefined;
}

/**
 * Who may edit, cancel or run one schedule. The owner manages every schedule they own. Any agent of
 * the same owner manages every schedule an agent of that owner made, its siblings' included (decision
 * "Core 2026-11 open questions", 2026-10-12, Q4). An app manages only the schedule it made under its
 * own grant: an app grant is limited to its own purpose, so it reaches no agent's schedule and no
 * other app's (feature-list audit #85). An ecosystem app manages only the schedule it made itself:
 * it is a separately consented third party with its own scope and data-area allowlist, not one of
 * the owner's agents. Exported because "run it now" answers to the same rule as editing and
 * cancelling, and a second copy of it in the router is how the three would drift.
 *
 * `createdByAgent` is set from `!isOwnerSession`, so it is true for an agent-made, an app-made AND
 * an ecosystem-made schedule. Reading it as "an agent made this" is what let an ecosystem app
 * delete the owner's agents' schedules and an agent edit an app's (secaudit 2026-10), so the agent
 * branch now also asks that no app grant and no GEAI made it.
 */
export function canManageSchedule(caller: ScheduleWriteCaller, ownerScope: string, job: ScheduledJobRecord): boolean {
    if (job.ownerScope !== ownerScope) return false;
    if (caller.isOwnerSession) return true;
    if (caller.isApp || caller.appGrant) return !!caller.appGrant && job.createdByApp === caller.appGrant;
    if (caller.isEcosystem) return job.createdBy === caller.identity;
    return job.createdByAgent === true && !job.createdByApp && !isGEAI(job.createdBy ?? '');
}

/**
 * Why this caller may not add a schedule of this kind at this time, or null: what a create asks before it
 * looks at the kind's own fields. A caller that takes away an old schedule for a new one asks it first
 * (services/dataproduct/service.ts), and names the old ones in `replaces`.
 */
export async function newScheduleRefusal(
    deps: ScheduleWriteDeps, caller: ScheduleWriteCaller, want: { kind: ScheduleKind; cron: string; timezone?: string }, replaces?: readonly string[],
): Promise<ScheduleWriteRefusal | null> {
    // The gate (services/schedule-record/gate.ts): a schedule keeps acting after the call that made it, so
    // the caller has to hold the scope for the capability it DRIVES — a memory:write-only app must
    // not be able to cron the owner's AI budget. Owner sessions bypass, exactly as requireScope lets
    // them.
    const gateRefusal = checkScheduleGate(want, { isOwnerSession: caller.isOwnerSession, scopes: caller.scopes });
    if (gateRefusal) return { ok: false, ...gateRefusal };
    // What one owner may load the shared scheduler with (services/schedule-record/load-limits.ts).
    const loadRefusal = scheduleIntervalRefusal(want.cron, want.timezone, deps.config)
        ?? await scheduleCountRefusal(deps.storage, `${caller.owner}@${deps.config.nodeId}`, deps.config, replaces);
    return loadRefusal ? { ok: false, ...loadRefusal } : null;
}

/**
 * Create one schedule from a create body.
 *
 * `body` is the loose shape both doors already speak: the route reads it off the request, the MCP
 * tool builds it from its own parameters. The field aliases (`target_agent`, `task_title`,
 * `extension_name` …) were added to the route so the same payload works either way, so there is
 * nothing to translate at the seam.
 */
export async function createScheduleRecord(
    deps: ScheduleWriteDeps,
    caller: ScheduleWriteCaller,
    body: Record<string, unknown>,
    forcedAgentName?: string,
    /** `replaces`: the schedules the caller removes once this one is stored, which the owner's count leaves out. */
    opts: { replaces?: readonly string[] } = {},
): Promise<ScheduleWriteResult> {
    const { storage, config } = deps;
    const owner = `${caller.owner}@${config.nodeId}`;
    const kind = body.kind as ScheduleKind;

    const cron = typeof body.cron === 'string' ? body.cron : '';
    const timezone = typeof body.timezone === 'string' ? body.timezone : undefined;
    const notNow = await newScheduleRefusal(deps, caller, { kind, cron, timezone }, opts.replaces);
    if (notNow) return notNow;

    // Target agent = the forced name when the caller has one (the /v1/agents/:name/schedules path),
    // else a body field. Accept agent_name / target_agent / agent as aliases (target_agent mirrors
    // the MCP tool's field) so the same payload works across REST and MCP. The target is resolved
    // under the CALLER'S owner, so any same-owner agent can schedule any sibling agent — no
    // token-borrowing needed; createdBy still records the real creator.
    const bodyAgent = ['agent_name', 'target_agent', 'agent'].reduce(
        (acc, k) => acc ?? (typeof body[k] === 'string' ? (body[k] as string) : undefined),
        undefined as string | undefined,
    );
    const agentName = forcedAgentName ?? bodyAgent;
    let agentGaii: string | undefined;
    let agentRecord: AgentRecord | null = null;
    if (agentName) {
        agentGaii = buildGAII(agentName, caller.owner, config.nodeId);
        agentRecord = await storage.getAgent(agentGaii);
        if (!agentRecord) return { ok: false, status: 404, code: 'AGENT_NOT_FOUND', message: `Agent "${agentName}" not found` };
    }

    const now = new Date().toISOString();
    const id = randomUUID();
    const displayName = (typeof body.display_name === 'string' && body.display_name.trim())
        || (typeof body.title === 'string' ? body.title : '') || `${kind} schedule`;

    const base: ScheduledJobRecord = {
        id,
        name: `schedule:${id}`,
        type: kind,
        cron,
        enabled: body.enabled !== false,
        createdBy: caller.identity,
        createdAt: now,
        updatedAt: now,
        ownerScope: owner,
        agentName,
        agentGaii,
        // True whenever a non-owner (agent) session created it — used by canManage so
        // the creating agent can manage its own schedules. Derived from session type
        // (not a literal 'agent' role, which agent tokens don't always carry).
        createdByAgent: !caller.isOwnerSession,
        // An app's schedule names its grant, so it fires as that app and stops with the grant
        // (services/schedule/actor.ts; secaudit 2026-10, AI-2).
        ...(caller.appGrant ? { createdByApp: caller.appGrant } : {}),
        displayName: displayName.slice(0, 200),
        description: typeof body.description === 'string' ? body.description.slice(0, 2000) : undefined,
        purpose: typeof body.purpose === 'string' ? body.purpose.slice(0, 500) : undefined,
        timezone,
        runCount: 0,
    };

    // Inherit the agent's default budget guards for any guard the body omits (reuse the record
    // already loaded above — no second getAgent).
    base.constraints = mergeConstraintDefaults(sanitizeConstraints(body.constraints), agentRecord?.scheduleConstraintDefaults);

    if (kind === 'extension') {
        const extensionName = typeof body.extension_name === 'string' ? body.extension_name : '';
        const actionId = typeof body.action_id === 'string' ? body.action_id : '';
        if (!extensionName || !actionId) {
            return { ok: false, status: 400, code: 'INVALID_EXTENSION_JOB', message: 'extension_name and action_id are required for extension schedules' };
        }
        // The caller's own first (services/component-address/address.ts); the job keeps the stored name.
        const ext = await findExtension(storage, extensionName, caller.owner, 'manage');
        if (!ext) return { ok: false, status: 404, code: 'EXTENSION_NOT_FOUND', message: `Extension "${extensionName}" not found` };
        // Only the extension's own owner may put its actions on a clock. The scheduler runs an action as
        // a system caller — no paywall, no contract, no meter — so a cron on someone else's extension is
        // an unlimited standing call on their capability, their API keys and their quota, with no door
        // where a price could be asked. 404 rather than 403: which extensions exist is not a stranger's
        // business either.
        if (ext.installedBy !== caller.owner) {
            return { ok: false, status: 404, code: 'EXTENSION_NOT_FOUND', message: `Extension "${extensionName}" not found` };
        }
        base.extensionName = ext.name;
        base.actionId = actionId;
        if (typeof body.instance_id === 'string') base.instanceId = body.instance_id;
    } else if (kind === 'agent_task' && (!agentName || !agentGaii)) {
        return { ok: false, status: 400, code: 'AGENT_REQUIRED', message: 'agent_name is required for agent_task schedules' };
    }
    // What the kind runs with, checked and in its stored form; an edit asks the same (kind-input.ts).
    const made = await scheduleInputOf({ storage, config }, caller, kind, BODY_FIELD_KINDS.has(kind) ? body : body.input, { owner });
    if (!made.ok) return made;
    if (made.input) base.input = made.input;

    const tooLarge = scheduleSizeRefusal(base, config);
    if (tooLarge) return { ok: false, ...tooLarge };
    // Counted again beside the insert, one create of this owner at a time (F-ce1de5bf43).
    const stored = await inScheduleCountOrder(storage, config, owner, async () => {
        const refusal = await scheduleCountRefusal(storage, owner, config, opts.replaces);
        return refusal ? { refusal } : { created: await storage.createScheduledJob(base) };
    });
    if (stored.refusal) return { ok: false, ...stored.refusal };
    const created = stored.created;
    const warnings = kind === 'agent_task' && body.deliver === 'owner' ? await deliverByNode({ storage, config }, caller, agentGaii, owner) : [];
    // Arming the live clock is part of creating a schedule, not a courtesy the door does afterwards:
    // a stored row nobody registered does nothing until the next restart.
    if (created.enabled) (deps.scheduler ?? nodeContext().scheduler)?.addJob(created);
    emitChange('scheduler');
    return { ok: true, schedule: created, ...(warnings.length ? { warnings } : {}) };
}

/**
 * The node delivers this schedule's results, so the agent's own notify tool goes out of its published
 * definition (services/crews/delivery-crew.ts). An app or an ecosystem app may not change an agent's definition
 * (services/crews/ops.ts refuseAppGrant), and until 2026-12-23 `deliver` was a way to do it (security
 * review portion 40, F-6626561621). Its schedule is stored as asked, the definition stays, and the answer
 * says what the owner can do about it. Asked after the row is stored, so a refused schedule changes nothing.
 */
async function deliverByNode(
    deps: { storage: Storage; config: AimeatConfig }, caller: ScheduleWriteCaller, agentGaii: string | undefined, owner: string,
): Promise<ScheduleWarning[]> {
    if (!caller.isApp && !caller.appGrant && !caller.isEcosystem) {
        await dropNotifyOfAgent(deps, agentGaii, owner);
        return [];
    }
    if (!await agentNotifiesItself(deps.storage, agentGaii)) return [];
    return [{
        code: 'NOTIFY_KEPT',
        message: 'The node will deliver each result to the owner. The agent also has its own notify tool, so the owner may get a result twice. '
            + 'An app cannot change an agent\'s definition: the owner removes the tool on the Crew tab in Settings & Controls > Agents, or asks their own AI to do it.',
    }];
}

/**
 * Edit one schedule: pause, resume, re-time or replace its input.
 *
 * A gate that only runs on create is walked around by editing the schedule afterwards, so the time and
 * the `input` are judged by the create's rules. An edit that does not name `input` is asked nothing about it.
 */
export async function updateScheduleRecord(
    deps: ScheduleWriteDeps,
    caller: ScheduleWriteCaller,
    id: string,
    patch: Record<string, unknown>,
): Promise<ScheduleUpdateResult> {
    const { storage, config } = deps;
    const ownerScope = `${caller.owner}@${config.nodeId}`;
    const job = await knownSchedule(deps, caller, id);
    if (!job) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Schedule "${id}" not found` };
    if (!canManageSchedule(caller, ownerScope, job)) {
        // An agent with workflow:write pauses and resumes a workflow's timer; the rest of it is in the workflow.
        const timers = agentRunsWorkflowTimers(caller, ownerScope, job);
        const inWorkflow = timers && !isPauseOrResume(patch, job) ? await workflowTimerRefusal(storage, job) : null;
        if (inWorkflow) return { ok: false, ...inWorkflow };
        if (!timers || !isPauseOrResume(patch, job)) {
            return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Not allowed to edit this schedule' };
        }
    }
    // The word for what the schedule drives, as on create: it fires as its maker, so a sibling
    // without ai:use would otherwise point the maker's AI schedule at new input and spend for it
    // (QA audit F08a-02). Pausing it, or renaming it, changes nothing it does and needs no word.
    const quietOnly = Object.entries(patch).every(([k, v]) => v === undefined || QUIET_EDIT_FIELDS.has(k))
        && patch.enabled !== true;
    if (!quietOnly) {
        const scopeRefusal = scheduleKindScopeRefusal(job.type, caller, 'edit');
        if (scopeRefusal) return { ok: false, ...scopeRefusal };
    }

    const updates: Partial<ScheduledJobRecord> = { updatedAt: new Date().toISOString() };
    if (typeof patch.enabled === 'boolean') updates.enabled = patch.enabled;
    // A paused schedule has no next run; turning it on again writes one. null, not undefined: the
    // PostgreSQL provider skips an undefined field (scheduler.ts autoDisable).
    if (patch.enabled === false) updates.nextRunAt = null as unknown as string | undefined;
    // The cron and the time zone are checked together, as the edit leaves them, also when it names only one:
    // a time zone sent alone was stored unread, and a row the clock cannot read stopped the start of every
    // schedule after it (security review portion 40, F-4f0ef45c8c). The time the schedule already has is
    // asked nothing, so a row stored before a check can still be edited.
    const nextCron = typeof patch.cron === 'string' ? patch.cron : job.cron;
    const nextTz = (typeof patch.timezone === 'string' ? patch.timezone : job.timezone) || undefined;
    if (nextCron !== job.cron || nextTz !== (job.timezone || undefined)) {
        const inWorkflow = await workflowTimerRefusal(storage, job);
        if (inWorkflow) return { ok: false, ...inWorkflow };
        const why = cronProblem(nextCron, nextTz);
        if (why) return { ok: false, status: 400, code: 'INVALID_CRON', message: `cron is invalid: ${why}` };
        // A new cron is asked the shortest gap; another time zone alone does not change it.
        const tooOften = typeof patch.cron === 'string' ? scheduleIntervalRefusal(nextCron, nextTz, config) : null;
        if (tooOften) return { ok: false, ...tooOften };
    }
    if (typeof patch.cron === 'string') updates.cron = patch.cron;
    if (typeof patch.timezone === 'string') updates.timezone = patch.timezone;
    if (typeof patch.display_name === 'string') updates.displayName = patch.display_name.slice(0, 200);
    if (typeof patch.description === 'string') updates.description = patch.description.slice(0, 2000);
    if (typeof patch.purpose === 'string') updates.purpose = patch.purpose.slice(0, 500);
    if (patch.constraints !== undefined) updates.constraints = sanitizeConstraints(patch.constraints);
    if (patch.input && typeof patch.input === 'object') {
        // The create's own checks and its stored form (kind-input.ts): a check that only ran at create
        // time would be one anyone walks around by editing afterwards. An `ai` schedule's new prompt sent
        // beside the input is part of it.
        const raw = job.type === 'ai' && typeof patch.prompt === 'string' && patch.prompt
            ? { ...patch.input, prompt: patch.prompt } : patch.input;
        const made = await scheduleInputOf({ storage, config }, caller, job.type, raw, { owner: job.ownerScope ?? ownerScope, job });
        if (!made.ok) return made;
        updates.input = made.input;
    }
    // A new prompt goes where the kind keeps it (services/schedule/prompt.ts), on top of an input this
    // same patch replaced, else on the stored one; the rest of the input stays as it was.
    if (patch.prompt !== undefined) {
        const next = withSchedulePrompt({ type: job.type, input: updates.input ?? job.input }, patch.prompt);
        if (!next.ok) return next;
        updates.input = next.input;
    }
    // Who gets an agent_task's result (services/task/result-delivery.ts).
    if (patch.deliver !== undefined) {
        const next = withDeliver(job.type, updates.input ?? job.input, patch.deliver);
        if (!next.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: next.message };
        if (job.type === 'ai' && patch.deliver === 'owner' && !caller.isOwnerSession && !scopeIsCovered(caller.scopes, DELIVER_SCOPE)) {
            return { ok: false, status: 403, code: 'SCOPE_DENIED', message: `deliver: "owner" sends the owner a notification, which needs the permission ${DELIVER_SCOPE}.` };
        }
        updates.input = next.input;
    }
    if (updates.input || updates.constraints) {
        const tooLarge = scheduleSizeRefusal({ ...job, ...updates }, config, job);
        if (tooLarge) return { ok: false, ...tooLarge };
    }

    // A new instruction to a schedule that runs with more reach than its editor has waits for the
    // owner's one press before it fires (services/schedule/instruction-hold.ts; secaudit2026oct26).
    const instructed = HELD_KINDS.has(job.type) && updates.input !== undefined;
    const hold = instructed ? await instructionHoldNeeded(storage, caller, job, updates.input!) : null;

    // The hold is written before the instruction is stored, so no fire in between runs it with the
    // maker's reach; a hold that cannot be written throws here and nothing is stored (secaudit
    // 2026-10-31 inv-27).
    let asked: Awaited<ReturnType<typeof holdInstruction>> | null = null;
    if (hold) {
        asked = await holdInstruction(deps, {
            owner: caller.owner, requester: { principal: caller.identity, kind: 'agent', sub: caller.identity },
            job, maker: hold.maker, missing: hold.missing, previousInput: (job.input ?? {}) as Record<string, unknown>, input: updates.input!,
        });
    }
    const updated = await storage.updateScheduledJob(id, updates);
    if (!hold && instructed) await clearInstructionHold(storage, config.nodeId, id);
    // Deleted while this edit was asked: the hold just written, and its question, go with it.
    if (!updated) await forgetSchedule({ storage, config }, job);
    const nowDelivers = deliversToOwner(updates.input) && !deliversToOwner(job.input);
    const warnings: ScheduleWarning[] = [
        ...(asked && 'warnings' in asked ? asked.warnings : []),
        ...(job.type === 'agent_task' && (patch.deliver === 'owner' || nowDelivers) ? await deliverByNode({ storage, config }, caller, job.agentGaii, job.ownerScope ?? ownerScope) : []),
    ];
    await (deps.scheduler ?? nodeContext().scheduler)?.reschedule(id);
    emitChange('scheduler');
    return { ok: true, schedule: updated, ...(asked ?? {}), ...(warnings.length ? { warnings } : {}) };
}

/** Cancel one schedule: off the clock first, then out of storage. */
export async function deleteScheduleRecord(
    deps: ScheduleWriteDeps,
    caller: ScheduleWriteCaller,
    id: string,
): Promise<ScheduleWriteResult> {
    const { storage, config } = deps;
    const ownerScope = `${caller.owner}@${config.nodeId}`;
    const job = await knownSchedule(deps, caller, id);
    if (!job) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Schedule "${id}" not found` };
    if (!canManageSchedule(caller, ownerScope, job)) {
        const where = agentRunsWorkflowTimers(caller, ownerScope, job) ? await workflowTimerRefusal(storage, job) : null;
        return { ok: false, ...(where ?? { status: 403, code: 'FORBIDDEN', message: 'Not allowed to delete this schedule' }) };
    }
    const inWorkflow = await workflowTimerRefusal(storage, job);
    if (inWorkflow) return { ok: false, ...inWorkflow };
    (deps.scheduler ?? nodeContext().scheduler)?.removeJob(id);
    await storage.deleteScheduledJob(id);
    // An instruction that waited for the owner, and the question about it, go with the schedule (forget.ts).
    await forgetSchedule({ storage, config }, job);
    emitChange('scheduler');
    return { ok: true, schedule: job };
}

/**
 * Run one schedule now, off its cron.
 *
 * This is how a schedule is PROVEN rather than assumed. A job that was created correctly and fires
 * at 07:00 tells you nothing until it has run once and written something, so whoever sets one up
 * runs it here and then reads the result key back. `outcome` is relayed rather than flattened into
 * a boolean: "skipped, a run is already going" and "ran and failed" are not success, and a caller
 * that cannot tell them apart will report a working morning job that never wrote a line.
 *
 * A node with no clock refuses instead of quietly doing nothing, because the whole point of the
 * call is that something happens while the caller is watching.
 */
export async function triggerScheduleRecord(
    deps: ScheduleWriteDeps,
    caller: ScheduleWriteCaller,
    id: string,
): Promise<ScheduleTriggerResult> {
    const { storage, config } = deps;
    const ownerScope = `${caller.owner}@${config.nodeId}`;
    const job = await knownSchedule(deps, caller, id);
    if (!job) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Schedule "${id}" not found` };
    if (!canManageSchedule(caller, ownerScope, job)) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Not allowed to trigger this schedule' };
    }
    // Running it now spends what the schedule drives, so the caller holds that word (F08a-02). One
    // exception: the app (or ecosystem app) that made an `extension` schedule on the once-only keep
    // list runs it now as its fire runs it (services/schedule/extension-keep.ts). canManageSchedule
    // above has already said the caller is that app.
    const scopeRefusal = scheduleKindScopeRefusal(job.type, caller, 'run');
    const keptForThisApp = !!scopeRefusal && job.type === 'extension'
        && (caller.isApp || !!caller.appGrant || caller.isEcosystem === true)
        && await isKeptExtensionSchedule(storage, config.nodeId, job.id);
    if (scopeRefusal && !keptForThisApp) return { ok: false, ...scopeRefusal };
    const scheduler = deps.scheduler ?? nodeContext().scheduler;
    if (!scheduler) {
        return {
            ok: false, status: 503, code: 'SCHEDULER_UNAVAILABLE',
            message: 'This node is running without a scheduler, so nothing can be run on demand.',
        };
    }
    let outcome: JobOutcome;
    try {
        outcome = await scheduler.triggerNow(id);
    } catch (err) {
        return { ok: false, status: 500, code: 'TRIGGER_FAILED', message: `Run failed: ${(err as Error).message}` };
    }
    const updated = await storage.getScheduledJob(id);
    emitChange('scheduler');
    return { ok: true, schedule: updated, outcome };
}
