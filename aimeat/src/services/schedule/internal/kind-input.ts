/**
 * @file src/services/schedule/internal/kind-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a valid input of each schedule kind is, and the form it is stored in, once, for a
 *   new schedule and for an edited one.
 *
 *   WHY. A new schedule's input was checked and translated to the spelling the run reads (`inputKeys`,
 *   `outputKey`, `taskTemplate`); an edited one was stored as it came. An AI that edited a schedule with
 *   the field names of aimeat_schedule_create (`input_keys`, `output_key`, `task_title`) was told it
 *   worked, and the schedule then ran without its data and wrote its answer to another key. A function
 *   that does not exist was stored too, and failed at the run (security review portion 40, C1).
 *
 *   THE SPELLINGS. An edit takes the names of the create body and the names the schedule is stored with,
 *   because a reader who sends back what GET /v1/schedules/{id} answered uses the second. Where an edit
 *   names both, the stored name is read. A create reads the names of its own body only, as before.
 *
 *   AN EDIT REPLACES the whole input. One thing stays when the new input does not name it: who an
 *   agent_task schedule's result goes to (`deliver`), which a caller sets beside the input and takes off
 *   with "none".
 *
 *   ONLY A NAMED INPUT IS CHECKED. An edit of the time, the name or the pause does not come here, so a
 *   schedule stored before one of these checks can still be changed.
 *   The names themselves are in stored-names.ts, which the runs read too.
 * @structure
 *   - scheduleInputOf(deps, caller, kind, raw, at) — the input to store, or the refusal
 * @usage
 *   const made = await scheduleInputOf({ storage, config }, caller, 'ai', body, { owner });            // create
 *   const made = await scheduleInputOf({ storage, config }, caller, job.type, patch.input, { owner, job });  // edit
 * @version-history
 *   v1.1.0 — 2026-12-26 — An `ai` schedule may read a list of the node (`input_sources`, source-ids.ts) and
 *     have its answer sent to the owner (`deliver`).
 *   v1.0.0 — 2026-12-23 — The checks of each kind moved out of write.ts (createScheduleRecord and
 *     updateScheduleRecord), where the edit had some of them; the edit now asks all (security review
 *     portion 40, C1).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, ScheduledJobRecord } from '../../../storage/interface.js';
import { isSameOwner } from '../../../utils/gaii.js';
import { memoryWriteVisibilitySchema } from '../../../utils/visibility-words.js';
import { memoryGroupRefusal } from '../../../storage/memory-sharing.js';
import { aiJobKeyRefusal } from '../../ai/job-keys.js';
import { readerForCaller } from '../../classification/reader.js';
import type { FileRefAccessor } from '../../file-refs/file-refs.js';
import { organismVisibilityRefusal } from '../../place/visibility.js';
import { startFunctionJob } from '../../ai-functions/job.js';
import { FunctionRunError } from '../../ai-functions-record/run-error.js';
import { checkRefineryScheduleInput, refineryRunAs } from '../../refinery-record/schedule-input.js';
import { checkDataproductScheduleInput } from '../../dataproduct-record/schedule-input.js';
import { withDeliver } from '../../task/result-delivery.js';
import { scopeIsCovered } from '../../../utils/scope-coverage.js';
import { agentTaskInput } from './agent-task-input.js';
import { scheduleActor } from '../actor.js';
import { aiScheduleInputRefusal } from '../ai-read.js';
import { scheduleFileDenial } from '../file-access.js';
import { fromCreateBody, inStoredSpelling } from '../stored-names.js';
import { DELIVER_SCOPE, nodeSourcesOf, sourceRefusal } from '../source-ids.js';
import type { ScheduleWriteCaller, ScheduleWriteErrorCode, ScheduleWriteRefusal } from './write-types.js';

type Input = Record<string, unknown>;
interface InputDeps { storage: Storage; config: AimeatConfig }

/** The reader and identity a file-access check runs as, from the facts every caller supplies. */
function accessorOf(deps: InputDeps, caller: ScheduleWriteCaller): FileRefAccessor {
    const roles = caller.roles ?? [];
    return {
        gaii: caller.identity,
        sub: caller.identity,
        owner: caller.owner,
        reader: readerForCaller(deps, { gaii: caller.identity, owner: caller.owner, roles, scopes: caller.scopes }),
    };
}

/**
 * SECURITY (C-2): the first namespace in `input_namespaces` that does not belong to the job's owner,
 * or null when every entry is theirs. An `ai` job reads each namespace with the raw composite-key
 * lookup and pastes the value into the prompt, so an unchecked entry here is a verbatim read of
 * another owner's private memory. Owner GHII, the owner's agents (`bot#alice@node`) and their
 * ecosystem apps (`eco:app#alice@node`) all parse to the same owner and are allowed; anything else
 * is refused. A non-array or empty value is fine — the executor then defaults to the owner.
 */
function foreignNamespace(ownerIdentity: string, raw: unknown): string | null {
    if (!Array.isArray(raw)) return null;
    for (const entry of raw) {
        if (typeof entry !== 'string' || !entry) continue;   // falsy entries fall back to the owner
        if (!isSameOwner(entry, ownerIdentity)) return entry;
    }
    return null;
}

/**
 * Everything about a connections-publish input that can be checked BEFORE it fires.
 *
 * The publish gate would still refuse a foreign connection, but a schedule that is going to fail should
 * be refused where somebody can see it, not at 07:00.
 *
 * `maker` is null for the owner in person and the accessor otherwise. The named file is read from
 * the OWNER's storage when the schedule fires and sent to an outside account, so a schedule made by
 * an agent, an app or an ecosystem app may name only a file that maker can read itself — the rule a
 * task attachment already follows (services/task/files.ts). Without it an agent that GET /v1/pub
 * answers 403 to published the owner's private file (secaudit 2026-10).
 */
async function checkConnectionsPublishInput(
    storage: Storage, config: AimeatConfig, owner: string, raw: unknown, maker: FileRefAccessor | null,
): Promise<ScheduleWriteRefusal | null> {
    const input = (raw ?? {}) as { connection_id?: unknown; storage_key?: unknown };
    const connectionId = typeof input.connection_id === 'string' ? input.connection_id : '';
    if (!connectionId) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'input.connection_id is required' };
    }
    const conn = await storage.getConnection(connectionId);
    // Absent and not-yours answer identically: a connection belongs to the person who attached it,
    // and the difference between the two answers would enumerate other people's accounts.
    if (!conn || conn.principal !== owner) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'no such connection of yours' };
    }
    if (conn.status !== 'active') {
        return {
            ok: false, status: 400, code: 'CONNECTION_UNAVAILABLE',
            message: 'that account needs to be reconnected before anything can be scheduled to it',
        };
    }
    const storageKey = typeof input.storage_key === 'string' ? input.storage_key : '';
    if (storageKey) {
        if (!(await storage.getStorageFile(owner, storageKey))) {
            return { ok: false, status: 404, code: 'NO_SUCH_FILE', message: `you have no stored file named '${storageKey}'` };
        }
        const denied = maker ? await scheduleFileDenial(storage, config, owner, storageKey, maker) : null;
        if (denied) return { ok: false, ...denied };
    }
    return null;
}

/**
 * The `ai` kind writes the model's answer into the owner's namespace at `output_visibility`, so the
 * word has to be one a memory write accepts, and an `organism:<id>` one has to name an organism the
 * maker's account is in. The fire writes through the memory write service, which asks both again;
 * this is the same question at save time, where somebody can read the answer. Nothing is checked
 * when no visibility is named: the fire then stores the record private.
 */
async function aiOutputVisibilityRefusal(
    storage: Storage, raw: unknown, callerIdentity: string, owner: string, outputKey: unknown,
): Promise<ScheduleWriteRefusal | null> {
    if (raw === undefined || raw === null) return null;
    if (!memoryWriteVisibilitySchema.safeParse(raw).success) {
        return {
            ok: false, status: 400, code: 'INVALID_AI_JOB',
            message: 'output_visibility must be private, owner, group, members, public or "organism:<organism id>".',
        };
    }
    // A schedule names no group, so its answer at 'group' lands on a record that has one (2026-11-05).
    const stored = raw === 'group' && typeof outputKey === 'string' ? await storage.getMemoryMeta(owner, outputKey) : null;
    const noGroup = memoryGroupRefusal(raw, undefined, stored);
    if (noGroup) return { ok: false, ...noGroup };
    const audience = await organismVisibilityRefusal(storage, raw, { identity: callerIdentity });
    return audience ? { ok: false, ...audience } : null;
}

/**
 * Everything about an `eco-capability` input that can be checked before it fires: the app is
 * connected under this owner and it declared the capability. The answer carries the narrowed input, so
 * only the three fields the executor reads are stored.
 */
async function checkEcoCapabilityInput(
    storage: Storage, ownerName: string, raw: unknown,
): Promise<{ ok: true; input: Input } | ScheduleWriteRefusal> {
    const source = (raw ?? {}) as { app?: unknown; capability_id?: unknown; input?: unknown };
    const app = typeof source.app === 'string' ? source.app : '';
    const capabilityId = typeof source.capability_id === 'string' ? source.capability_id : '';
    if (!app || !capabilityId) {
        return { ok: false, status: 400, code: 'INVALID_ECO_JOB', message: 'app and capability_id are required for eco-capability schedules' };
    }
    const ecoApp = await storage.getEcosystemAppByOwnerAndApp(ownerName, app);
    if (!ecoApp) {
        return { ok: false, status: 404, code: 'ECO_APP_NOT_FOUND', message: `Ecosystem app "${app}" is not connected for this owner` };
    }
    const declared = (ecoApp.capabilities ?? []).map(c => c.id);
    if (!declared.includes(capabilityId)) {
        return { ok: false, status: 400, code: 'CAPABILITY_NOT_DECLARED', message: `Ecosystem app "${app}" does not declare capability "${capabilityId}"` };
    }
    return {
        ok: true,
        input: {
            app,
            capability_id: capabilityId,
            input: (source.input && typeof source.input === 'object') ? source.input as Input : {},
        },
    };
}

/** Where the input is going: the account's schedules, and the stored schedule when it is an edit. */
export interface ScheduleInputPlace {
    /** The account the schedule acts in, its GHII. */
    owner: string;
    /** The schedule an edit changes; absent on a create. */
    job?: ScheduledJobRecord;
}

/** An edit's refusal says that the new input takes the place of the old one, so nothing is filled in from it. */
const WHOLE = ' A new input replaces the whole stored one, so send every field the schedule needs.';

/** An `ai` schedule: the prompt, what it reads and where its answer lands. */
async function aiInput(deps: InputDeps, caller: ScheduleWriteCaller, p: Input, at: ScheduleInputPlace): Promise<{ ok: true; input: Input } | ScheduleWriteRefusal> {
    const { storage, config } = deps;
    const prompt = typeof p.prompt === 'string' ? p.prompt : '';
    if (!prompt) return { ok: false, status: 400, code: 'INVALID_AI_JOB', message: `prompt is required for ai schedules${at.job ? `.${WHOLE}` : ''}` };
    const foreign = foreignNamespace(at.owner, p.inputNamespaces);
    if (foreign) {
        return {
            ok: false, status: 403, code: 'NAMESPACE_DENIED',
            message: `input_namespaces may only name your own identities; "${foreign}" is not one of yours.`,
        };
    }
    // Every input goes to the model provider and the answer lands at output_key, so neither may
    // name a record the node keeps for itself. The fire asks again (services/schedule/ai-job.ts).
    const kept = aiJobKeyRefusal({ inputKeys: p.inputKeys, outputKey: p.outputKey });
    if (kept) return { ok: false, ...kept };
    // The answer lands in the owner's namespace at this word, so it answers to memory's audience
    // rules here as well as at the fire (secaudit 2026-10).
    const badVisibility = await aiOutputVisibilityRefusal(storage, p.outputVisibility, caller.identity, at.owner, p.outputKey);
    if (badVisibility) return badVisibility;
    // The schedule reads for its maker (services/schedule/ai-read.ts): no record of the owner or a
    // sibling that the saver may not read itself. The fire asks again, for records written later.
    // Nor an answer over a record no AI wrote, which the saver may not replace itself.
    const hidden = await aiScheduleInputRefusal(storage, caller, at.owner,
        { inputKeys: p.inputKeys, inputNamespaces: p.inputNamespaces, outputKey: p.outputKey }, config);
    if (hidden) return { ok: false, ...hidden };
    // The lists of this node it reads: each asks its saver what its own tool asks (source-ids.ts). The
    // fire asks the maker again.
    const lists = nodeSourcesOf(p.inputSources);
    if (!lists.ok) return { ok: false, status: 400, code: 'INVALID_AI_JOB', message: lists.message };
    const who = { isOwner: caller.isOwnerSession, scopes: caller.scopes };
    const notYours = sourceRefusal(lists.ids, who);
    if (notYours) return { ok: false, status: 403, code: 'SCOPE_DENIED', message: notYours };
    // Who gets the answer besides its record. An edit that does not name it leaves it as it was, as an
    // agent_task's edit does; "none" takes it off.
    const before = (at.job?.input as { deliver?: unknown } | undefined)?.deliver;
    const deliver = p.deliver ?? before;
    if (p.deliver !== undefined && p.deliver !== 'owner' && !(at.job && p.deliver === 'none')) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'deliver is "owner", or "none" on an edit.' };
    }
    if (p.deliver === 'owner' && !who.isOwner && !scopeIsCovered(caller.scopes, DELIVER_SCOPE)) {
        return { ok: false, status: 403, code: 'SCOPE_DENIED', message: `deliver: "owner" sends the owner a notification, which needs the permission ${DELIVER_SCOPE}.` };
    }
    return {
        ok: true,
        input: {
            ...(lists.ids.length ? { inputSources: lists.ids } : {}),
            ...(deliver === 'owner' ? { deliver: 'owner' } : {}),
            inputKeys: Array.isArray(p.inputKeys) ? p.inputKeys : [],
            inputNamespaces: Array.isArray(p.inputNamespaces) ? p.inputNamespaces : undefined,
            prompt,
            systemPrompt: typeof p.systemPrompt === 'string' ? p.systemPrompt : undefined,
            model: typeof p.model === 'string' ? p.model : undefined,
            outputKey: typeof p.outputKey === 'string' ? p.outputKey : undefined,
            outputVisibility: typeof p.outputVisibility === 'string' ? p.outputVisibility : 'private',
        },
    };
}

/**
 * Who the function of a schedule runs as: the maker, as the fire asks it (services/schedule/actor.ts).
 * On a create, and for a schedule whose maker is gone, that is the caller, with the app its grant names,
 * so a function bound to that app is reached.
 */
async function functionRunner(storage: Storage, caller: ScheduleWriteCaller, job: ScheduledJobRecord | undefined): Promise<{ principal: string; app: string | null }> {
    const actor = job ? await scheduleActor(storage, job) : null;
    if (actor?.ok) return { principal: actor.principal, app: actor.appRef ?? null };
    return { principal: caller.identity, app: caller.appGrant ? (await storage.getAppGrant(caller.appGrant))?.app ?? null : null };
}

/**
 * One AI function on a clock (services/schedule/function-job.ts): a function the schedule may run
 * now, its input checked against the version it will run, and the output key under the same rules as an
 * `ai` schedule's answer. The fire asks each of them again.
 */
async function functionInput(deps: InputDeps, caller: ScheduleWriteCaller, p: Input, at: ScheduleInputPlace): Promise<{ ok: true; input: Input } | ScheduleWriteRefusal> {
    const { storage, config } = deps;
    const id = typeof p.function === 'string' ? p.function : '';
    if (!id) {
        return {
            ok: false, status: 400, code: 'INVALID_FUNCTION_JOB',
            message: 'function is the AI function\'s id, aifn:<owner>/<name>, for a function schedule'
                + (at.job ? `, and the function's own input goes in input.input: { "function": "aifn:<owner>/<name>", "input": { … } }.${WHOLE}` : ''),
        };
    }
    const version = typeof p.version === 'string' ? p.version : undefined;
    try {
        const { principal, app } = await functionRunner(storage, caller, at.job);
        const started = await startFunctionJob(storage, principal, { id, version, input: p.input ?? {} }, { app });
        const kept = aiJobKeyRefusal({ outputKey: p.outputKey });
        if (kept) return { ok: false, ...kept };
        const badVisibility = await aiOutputVisibilityRefusal(storage, p.outputVisibility, caller.identity, at.owner, p.outputKey);
        if (badVisibility) return badVisibility;
        const taken = await aiScheduleInputRefusal(storage, caller, at.owner, { outputKey: p.outputKey }, config);
        if (taken) return { ok: false, ...taken };
        return {
            ok: true,
            input: {
                function: started.id, ...(version ? { version: started.version } : {}), input: started.input,
                outputKey: typeof p.outputKey === 'string' ? p.outputKey : undefined,
                outputVisibility: typeof p.outputVisibility === 'string' ? p.outputVisibility : 'private',
            },
        };
    } catch (err) {
        if (err instanceof FunctionRunError) return { ok: false, status: err.statusCode, code: err.code as ScheduleWriteErrorCode, message: err.message };
        throw err;
    }
}

/** The task an agent_task schedule queues (services/schedule/internal/agent-task-input.ts), and on an edit who gets its result. */
function taskInput(raw: Input, job: ScheduledJobRecord | undefined): { ok: true; input: Input } | ScheduleWriteRefusal {
    const built = agentTaskInput(job && raw.taskTemplate ? { ...raw, task_template: raw.taskTemplate } : raw);
    if (!built.ok) return { ok: false, status: 400, code: 'INVALID_TASK_TEMPLATE', message: job ? `${built.message}.${WHOLE}` : built.message };
    if (!job) return built;
    const sent = (raw.taskTemplate ?? raw.task_template ?? {}) as { deliver?: unknown };
    const before = (job.input as { taskTemplate?: { deliver?: unknown } } | undefined)?.taskTemplate?.deliver;
    const deliver = raw.deliver ?? sent.deliver ?? (before === 'owner' ? 'owner' : 'none');
    const next = withDeliver(job.type, built.input, deliver);
    return next.ok ? next : { ok: false, status: 400, code: 'INVALID_INPUT', message: next.message };
}

/**
 * The input to store for a schedule of `kind`, checked and with the names the run reads, or the refusal.
 * `raw` is the create body for the kinds whose fields are on the body itself, and the `input` object for
 * the others and for every edit. No input is answered when a create of an extension schedule names none.
 */
export async function scheduleInputOf(
    deps: InputDeps, caller: ScheduleWriteCaller, kind: ScheduledJobRecord['type'], raw: unknown, at: ScheduleInputPlace,
): Promise<{ ok: true; input?: Input } | ScheduleWriteRefusal> {
    const { storage, config } = deps;
    const sent = (raw && typeof raw === 'object' ? raw : {}) as Input;
    const named = at.job ? inStoredSpelling(kind, sent) : fromCreateBody(kind, sent);
    switch (kind) {
        case 'ai': return aiInput(deps, caller, named, at);
        case 'function': return functionInput(deps, caller, named, at);
        case 'agent_task': return taskInput(sent, at.job);
        case 'eco-capability': return checkEcoCapabilityInput(storage, caller.owner, sent);
        case 'connections-publish': {
            const bad = await checkConnectionsPublishInput(storage, config, at.owner, raw, caller.isOwnerSession ? null : accessorOf(deps, caller));
            if (bad) return bad;
            // Narrowed to the fields the executor reads. Copying the body wholesale would let a caller park
            // arbitrary JSON on the owner's schedule row, and `ref` is deliberately the ONLY free-form field
            // — stored and handed back, never parsed.
            return {
                ok: true,
                input: {
                    connection_id: sent.connection_id,
                    ...(typeof sent.caption === 'string' ? { caption: sent.caption } : {}),
                    ...(typeof sent.storage_key === 'string' ? { storage_key: sent.storage_key } : {}),
                    ...(sent.params && typeof sent.params === 'object' ? { params: sent.params } : {}),
                    ...(typeof sent.ref === 'string' ? { ref: sent.ref.slice(0, 200) } : {}),
                },
            };
        }
        case 'refinery': {
            const runAs = refineryRunAs(at.job ?? { createdByAgent: !caller.isOwnerSession, createdBy: caller.identity, ownerScope: at.owner });
            const bad = await checkRefineryScheduleInput(storage, at.owner, runAs, raw);
            // Only the prefix: the definition lives in the owner's memory, where the app edits it.
            return bad ? { ok: false, ...bad } : { ok: true, input: { prefix: String(sent.prefix).trim() } };
        }
        case 'dataproduct': {
            const bad = await checkDataproductScheduleInput(storage, at.owner, raw);
            // Only the name: the definition is the owner's dataproducts.<name> (services/dataproduct/).
            return bad ? { ok: false, ...bad } : { ok: true, input: { name: String(sent.name).trim() } };
        }
        // An extension's own input is the extension's to read; it is stored as it is.
        default: return raw && typeof raw === 'object' ? { ok: true, input: sent } : { ok: true };
    }
}
