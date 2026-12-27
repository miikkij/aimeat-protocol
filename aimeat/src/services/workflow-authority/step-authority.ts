/**
 * @file src/services/workflow-authority/step-authority.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission words a principal needs to put a step in a workflow, and to start a
 *   run of one.
 *
 *   A workflow runs its steps with the owner's authority, and nobody sits at the screen while it
 *   does: an ai step spends the owner's AI budget, a datapackage step publishes an owner record as a
 *   public package, an extension step runs an action as the operator, and an ecosystem step pushes
 *   owner data to a connected app. `workflow:write` says only "may author workflows", so a principal
 *   holding it and nothing else could do each of those through a step while the door that does the
 *   same thing directly refused it. Now each kind of step costs the word its own door costs, and the
 *   workflow is checked when it is saved and again when a run is started, for the principal that
 *   saves or starts it. The account holder in person passes, as requireScope lets them pass every
 *   door. A run started by the workflow's own trigger has no caller to ask; it answers to the
 *   principal that saved the workflow, whose words are asked again when it starts
 *   (trigger-authority.ts).
 * @structure WORKFLOW_AUTHORITY_VERSION · STEP_KIND_SCOPES · stepKindScopes(kind, authority) · LLM_SCOPES ·
 *   MEMORY_READ_SCOPES · READ_AS_OWNER_SCOPES · WorkflowCaller · ownerInPerson(caller) · saverFromCaller(caller, ownerGhii) ·
 *   listedRights(words) · functionListNote(word, baseUrl) · missingFreshScopes(caller) · missingStepScopes(def, caller, mode) · stepScopeRefusal(missing)
 * @usage
 *   const missing = missingStepScopes(def, caller, 'full');
 *   if (missing.length > 0) return stepScopeRefusal(missing);   // 403 SCOPE_DENIED, the words named
 * @version-history
 *   v1.11.0 — 2026-12-23 — listedRights: what an AI function's run in its owner's name may do; functionListNote: where the word
 *     its list lacks is added (coherence review, portion 39, C2).
 *   v1.10.0 — 2026-12-23 — `fresh` costs memory:delete (and memory:write-as-owner, for all but an app) when it
 *     deletes a key no step writes; `for_each.from_key` and a loop's `while` cost the read of a record
 *     (security review portion 39, F-540bfd58ab, F-7ceb6034d2).
 *   v1.9.0 — 2026-12-12 — `narrowedOwner`: an AI function in its owner's name is recorded as the owner with the function's words (AI functions phase 3).
 *   v1.8.0 — 2026-12-12 — A function step costs work:request and ai:use, and its input_key reads an owner record (AI functions phase 2).
 *   v1.7.0 — 2026-12-09 — A sub-workflow step costs workflow:write, the word that starts a workflow (landing L5).
 *   v1.6.0 — 2026-12-05 — A step's `when` reads owner records like its other signals, so it costs the same permissions.
 *   v1.5.1 — 2026-11-15 — The SCOPE_DENIED message says "its own endpoint", not "its own door".
 *   v1.5.0 — 2026-10-20 — A step that reads owner records costs memory:read-as-owner too, for every
 *     caller but the owner in person and an app grant: the step reads the whole owner scope, which
 *     the memory route shows only to a caller that reads as the owner (services/owner-scope-read.ts,
 *     2026-10-15). An agent with workflow:read, workflow:write and memory:read read the owner's
 *     private field values out of a run (secaudit 2026-10, wf-step-read-skips-read-as-owner). A
 *     workflow an agent saved before this is refused at its next trigger; trigger-authority.ts
 *     records that refusal with the three ways on, and the owner can run it as themself.
 *   v1.4.0 — 2026-10-08 — An extension step with `input_from` reads owner records, so it costs
 *     memory:read like an ai step's input_keys.
 *   v1.3.1 — 2026-10-05 — ownerInPerson asks isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v1.3.0 — 2026-09-25 — An agent step costs work:request, the word for giving an agent work, for a
 *     workflow saved under WORKFLOW_AUTHORITY_VERSION 2; a workflow keeps the rules it was saved
 *     under, so one saved before keeps its agent steps free, at a run and at its trigger.
 *   v1.2.0 — 2026-09-25 — WorkflowCaller carries who the caller is, and saverFromCaller turns it into
 *     the saver a save records, for the trigger's check of that saver's words at start.
 *   v1.1.1 — 2026-09-24 — ownerInPerson asks utils/scope-coverage.ts ownerBypassesScopes, which the
 *     package install now asks too; the rule is written once.
 *   v1.1.0 — 2026-09-24 — A workflow that reads the owner's records costs memory:read, on a check
 *     too: every signal leaf reads a record and the run keeps what it saw, which workflow:read serves.
 *   v1.0.0 — 2026-09-24 — Initial.
 */
import { scopeIsCovered, READ_AS_OWNER_SCOPE, WRITE_AS_OWNER_SCOPE } from '../../utils/scope-coverage.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { freshDeleteKeys } from './fresh-keys.js';
import type { WorkflowStep, Signal, WorkflowSaver } from '../../models/workflow-schemas.js';

/** Every kind of step. A step with no `action` is an agent step. */
export type StepKind = 'agent' | 'human-input' | 'ai' | 'extension' | 'datapackage' | 'export-out' | 'trigger-geai' | 'workflow' | 'function';

/**
 * The rules a workflow is saved under, kept on it as `authority`. 1, or absent, is a definition saved
 * before 2026-09-25: its agent steps cost no word, and it keeps running that way, by hand and by its
 * trigger. 2 asks work:request for them. Every save from then on writes the current version, so an
 * update of an older workflow is held to the new rules like a new one.
 */
export const WORKFLOW_AUTHORITY_VERSION = 2;

/**
 * The words each kind of step costs: what the door that does the same thing directly asks for.
 *
 * An agent step hands a task to one of the owner's agents, which then works on its own permissions.
 * Giving an agent work is what work:request names, so a workflow saved under the current rules asks
 * it of whoever saves or starts it (stepKindScopes keeps an older workflow's agent steps free). A
 * human-input step asks the owner, and costs nothing.
 */
export const STEP_KIND_SCOPES: Readonly<Record<StepKind, readonly string[]>> = {
    agent: ['work:request'],
    'human-input': [],
    // The owner's model and budget: every AI door asks ai:use (auth/ai-gate.ts, the AI jobs routes).
    ai: ['ai:use'],
    // An installed extension's action, run as the operator: the MCP door's word (aimeat_extension_invoke).
    extension: ['ext:invoke'],
    // An owner record read and published as a public package: the read, then POST /v1/datapackages,
    // which asks storage:write and memory:write.
    datapackage: ['memory:read', 'storage:write', 'memory:write'],
    // An owner record read and handed to a connected app: the read, then the capability invoke door.
    'export-out': ['memory:read', 'work:request'],
    // A connected app's capability, invoked: POST /v1/capabilities/:id/invoke.
    'trigger-geai': ['work:request'],
    // Another workflow, started: POST /v1/workflows/:id/run. Its own steps cost their own words on top
    // (subflow-validation.ts asks them of the child's definition at save, engine-child.ts at the start).
    workflow: ['workflow:write'],
    // An AI function, run as the run's principal on its AI: POST /v1/capabilities/:id/invoke asks
    // work:request and the function asks ai:use (engine-function-step.ts).
    function: ['work:request', 'ai:use'],
};

/**
 * `llm.approved` switches on the node's model as the judge of the workflow's `llm` signals, which
 * spends the owner's AI budget on every check and every run. Approving it is that spend.
 */
export const LLM_SCOPES: readonly string[] = ['ai:use'];

/**
 * Reading the owner's records is the memory door's read. A signal is such a read: every leaf reads a
 * record by key or by key pattern, and the run keeps what it saw (a json_field leaf keeps the field's
 * value), which workflow:read then serves. So a workflow that reads costs memory:read, on a check as
 * on a run.
 *
 * It reads the WHOLE owner scope: the owner GHII first, then every agent and ecosystem app of the
 * owner (services/workflow/internal/eval-context.ts, the same aggregation as GET /v1/memory?owner_scope=true).
 * Since 2026-10-15 that read costs memory:read-as-owner on the memory route for any caller that is
 * not the owner in person and not an app grant, because an agent must not ride the human's ownership
 * (services/owner-scope/scope-read.ts). A step does what its own route does, so it costs the same word:
 * READ_AS_OWNER_SCOPES below, added by missingStepScopes for those callers.
 */
export const MEMORY_READ_SCOPES: readonly string[] = ['memory:read'];

/**
 * The word on top of memory:read for reading the owner's and a sibling agent's private records. An
 * app grant is exempt because it already acts as the owner, and the owner in person passes every
 * check above this one.
 */
export const READ_AS_OWNER_SCOPES: readonly string[] = [READ_AS_OWNER_SCOPE];

/** Does this signal tree hold a leaf? Every leaf reads a record. */
function hasLeaf(signal: Signal | 'none' | undefined): boolean {
    if (!signal || signal === 'none') return false;
    if ('all' in signal) return signal.all.some(hasLeaf);
    if ('any' in signal) return signal.any.some(hasLeaf);
    if ('when' in signal) return hasLeaf(signal.when) || hasLeaf(signal.then);
    return 'kind' in signal;
}

/**
 * Does this step read the owner's records? Its own signals do. An agent step inherits its offer's
 * signals, which an offer must publish to be used at all. A key a step writes its answer to is judged
 * by the signal that reads it back (store.ts synthesises it). An ai step hands records to the model,
 * and a datapackage or export-out step reads the record it sends on.
 */
function readsOwnerRecords(step: Pick<WorkflowStep, 'action' | 'success_signal' | 'required_to_function' | 'when'>): boolean {
    if (hasLeaf(step.success_signal) || hasLeaf(step.required_to_function) || hasLeaf(step.when)) return true;
    const a = step.action;
    if (!a || a.kind === 'agent') return true;
    if (a.kind === 'ai') return !!(a.prompt_key || a.input_keys?.length || a.result_to_key);
    // input_from hands owner records to the extension, which is a read like an ai step's input_keys.
    if (a.kind === 'extension') return !!a.result_to_key || Object.keys(a.input_from ?? {}).length > 0;
    if (a.kind === 'human-input') return !!a.answer_to_key;
    // A function step's input_key hands an owner record to the function's model, as an ai step's input_keys does.
    if (a.kind === 'function') return !!(a.input_key || a.result_to_key);
    return a.kind === 'datapackage' || a.kind === 'export-out';
}

/** Who saves or starts the workflow, in the terms every door can supply. */
export interface WorkflowCaller {
    roles: string[];
    scopes: string[];
    federated?: boolean;
    /** Who this is, as the save records it: resolveIdentity() on HTTP, the agent's GAII over MCP. */
    principal?: string;
    /** The grant a hosted app's token was issued under: the app's own identity carries the owner's name. */
    appGrant?: string;
    /**
     * An AI function that runs in its owner's name (runAs owner): the owner's account with only the
     * words in `scopes`, which the owner gave the function. Its steps are checked as an agent's are.
     */
    narrowedOwner?: boolean;
}

/**
 * The principal a save records as its saver, and the trigger later asks again. The owner in person
 * is not checked at the trigger, as no door checks them; everything else is found again by the id
 * this returns, so a token's own name is not enough for an app, whose token names the owner.
 */
export function saverFromCaller(caller: WorkflowCaller, ownerGhii: string): WorkflowSaver {
    if (caller.narrowedOwner) return { kind: 'owner', id: ownerGhii, scopes: [...caller.scopes] };
    if (ownerInPerson(caller)) return { kind: 'owner', id: ownerGhii };
    if (caller.roles.includes('app')) return { kind: 'app', id: caller.appGrant ?? caller.principal ?? '' };
    if (caller.roles.includes('ecosystem')) return { kind: 'ecosystem', id: caller.principal ?? '' };
    return { kind: 'agent', id: caller.principal ?? '' };
}

/**
 * The rights of a run in the owner's name with a list of words: an agent's, holding only those words. The
 * one place that says so, for a step's write (step-write.ts), a `fresh` delete (fresh-clear.ts) and an
 * extension step's reads (extension/system-run.ts).
 */
export function listedRights(words: readonly string[]): { roles: string[]; scopes: string[] } {
    return { roles: ['agent'], scopes: [...words] };
}

/**
 * What a refusal adds for a run in the owner's name with a list of words (an AI function's `runAs:
 * owner`): the word the list lacks, when one word decides it, and the page where the function's owner
 * changes the list.
 */
export function functionListNote(word: string | null, baseUrl: string | undefined): string {
    return "This run acts in your name for an AI function, with only the permissions on the function's list (runAs.ownerScopes). "
        + `${word ? `To allow this, add "${word}" to the list` : 'The list is'} at ${(baseUrl ?? '').replace(/\/$/, '')}/v1/profile?tab=capabilities.`;
}

/**
 * The account holder in person, whom requireScope waves through every door. The rule lives in
 * utils/gaii.ts isOwnerInPerson, the one test for the account holder in person.
 */
export function ownerInPerson(caller: WorkflowCaller): boolean {
    return isOwnerInPerson(caller);
}

function kindOf(step: Pick<WorkflowStep, 'action'>): StepKind {
    return (step.action?.kind ?? 'agent') as StepKind;
}

/** The words a kind of step costs under the rules a definition was saved with (`authority`). */
export function stepKindScopes(kind: StepKind, authority: number): readonly string[] {
    // Saved before agent steps had a price: they keep running as they were saved.
    if (kind === 'agent' && authority < 2) return [];
    return STEP_KIND_SCOPES[kind] ?? [];
}

/** One word the caller lacks, with the first step (or loop) that needs it, so a refusal can point at it. */
export interface MissingStepScope { scope: string; step: string; kind: StepKind | 'llm' | 'read' | 'read-loop' | 'fresh' }

/**
 * The words `fresh` costs for a key no step of the workflow writes (fresh-keys.ts): what DELETE
 * /v1/memory/:key asks for a record of the owner's. An app grant acts as the owner already.
 */
function freshScopes(roles: readonly string[]): string[] {
    return ['memory:delete', ...(roles.includes('app') ? [] : [WRITE_AS_OWNER_SCOPE])];
}

/** The words of freshScopes this principal does not hold; none for the owner in person. */
export function missingFreshScopes(caller: Pick<WorkflowCaller, 'roles' | 'scopes'>): string[] {
    if (isOwnerInPerson(caller)) return [];
    return freshScopes(caller.roles).filter(s => !scopeIsCovered(caller.scopes, s));
}

/**
 * The words this workflow needs that the caller does not hold, each once. A signals-only check
 * dispatches no step, so it is asked about the records it reads and the model that judges the `llm`
 * signals; a full run and a save are asked about every step as well. `authority` is the rules the
 * definition was saved under; a save passes WORKFLOW_AUTHORITY_VERSION, and absent means 1.
 *
 * `fresh`, a step's `for_each.from_key` and a loop's `while` are asked for whatever `authority` says
 * (security review portion 39): they delete and read the owner's records, so a workflow saved before is
 * stopped at its trigger with the owner's one-press answers (trigger-authority.ts). A signals-only check
 * expands no list, runs no loop and deletes nothing, so it is not asked about them.
 */
export function missingStepScopes(
    def: {
        steps: Array<Pick<WorkflowStep, 'id' | 'action' | 'success_signal' | 'required_to_function' | 'when' | 'for_each'>>;
        llm?: { approved?: boolean };
        authority?: number;
        fresh?: boolean;
        loops?: Array<{ id: string; while?: Signal }>;
    },
    caller: WorkflowCaller,
    mode: 'save' | 'full' | 'signals-only',
): MissingStepScope[] {
    if (ownerInPerson(caller)) return [];
    const needs: MissingStepScope[] = [];
    const need = (scope: string, step: string, kind: MissingStepScope['kind']): void => {
        if (!needs.some(n => n.scope === scope)) needs.push({ scope, step, kind });
    };
    if (mode !== 'signals-only') {
        const authority = def.authority ?? 1;
        for (const step of def.steps) {
            const kind = kindOf(step);
            for (const scope of stepKindScopes(kind, authority)) need(scope, step.id, kind);
        }
    }
    // An app grant already reads the owner's records as the owner, so it pays memory:read alone.
    // Everything else (an agent, an ecosystem app) pays the read-as-owner word on top.
    const asOwnerNeeded = !caller.roles.includes('app');
    const needRead = (id: string, kind: 'read' | 'read-loop'): void => {
        for (const scope of MEMORY_READ_SCOPES) need(scope, id, kind);
        if (asOwnerNeeded) for (const scope of READ_AS_OWNER_SCOPES) need(scope, id, kind);
    };
    const runs = mode !== 'signals-only';
    for (const step of def.steps) if (readsOwnerRecords(step) || (runs && step.for_each?.from_key)) needRead(step.id, 'read');
    if (runs) {
        for (const loop of def.loops ?? []) if (hasLeaf(loop.while)) needRead(loop.id, 'read-loop');
        const cleared = def.fresh ? freshDeleteKeys(def.steps)[0] : undefined;
        if (cleared) for (const scope of freshScopes(caller.roles)) need(scope, cleared.step, 'fresh');
    }
    if (def.llm?.approved) for (const scope of LLM_SCOPES) need(scope, '', 'llm');
    return needs.filter(n => !scopeIsCovered(caller.scopes, n.scope));
}

/**
 * A step id as the refusal shows it. The id is the author's own text, and the HTTP door repeats the
 * message in a WWW-Authenticate header, where a character outside printable ASCII would throw.
 */
function shownStepId(id: string): string {
    return id.replace(/[^\x20-\x7e]/g, '?');
}

/** The refusal: 403 SCOPE_DENIED, the missing words, and which step asks for each. */
export function stepScopeRefusal(missing: MissingStepScope[]): { status: 403; code: 'SCOPE_DENIED'; needed: string[]; message: string } {
    const why = missing.map(m => (m.kind === 'llm'
        ? `"${m.scope}" (llm.approved lets the node's model judge the signals)`
        : m.kind === 'read'
            ? `"${m.scope}" (step "${shownStepId(m.step)}" reads the owner's records)`
            : m.kind === 'read-loop'
            ? `"${m.scope}" (loop "${shownStepId(m.step)}" reads the owner's records)`
            : m.kind === 'fresh'
            ? `"${m.scope}" (fresh deletes the records step "${shownStepId(m.step)}" checks, and no step of the workflow writes them)`
            : `"${m.scope}" (step "${shownStepId(m.step)}" is ${/^[aeiou]/.test(m.kind) ? 'an' : 'a'} ${m.kind} step)`));
    return {
        status: 403, code: 'SCOPE_DENIED',
        needed: missing.map(m => m.scope),
        message: `This workflow needs ${why.join(', ')}, and this session does not have ${missing.length === 1 ? 'it' : 'them'}. `
            + 'A step does what its own endpoint does, so it costs the same permission. The owner grants it in the permissions of this agent or app.',
    };
}
