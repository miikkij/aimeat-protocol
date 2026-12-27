/**
 * @file src/services/schedule/stored-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names a schedule's input is stored with, beside the names a create call uses for the
 *   same fields (`input_keys` is stored as `inputKeys`, `task_title` as `taskTemplate.title`). A leaf
 *   module, because the check of a new input (kind-input.ts), the runs that read a stored one (ai-job.ts,
 *   agent-task.ts, schedule/function-job.ts) and the prompt of the list (prompt.ts) all ask it.
 *
 *   WHY THE RUNS ASK. Until 2026-12-23 an edit stored the names of the create call as they came, and the
 *   run did not know them: the schedule ran without its data and wrote its answer to another key. Such a
 *   row reads now as its editor wrote it, without a migration.
 * @structure STORED_NAMES · inStoredSpelling(kind, input) · fromCreateBody(kind, body)
 * @usage const cfg = inStoredSpelling(job.type, job.input);
 * @version-history
 *   v1.1.0 — 2026-12-26 — `input_sources` of an ai schedule (source-ids.ts).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 40, C1).
 */
import type { ScheduledJobRecord } from '../../storage/interface.js';
import { agentTaskInput } from './internal/agent-task-input.js';

type Input = Record<string, unknown>;

/** The name each field of the create body is stored under, for the kinds that store another name. */
const STORED_NAMES: Partial<Record<ScheduledJobRecord['type'], Readonly<Record<string, string>>>> = {
    ai: {
        input_keys: 'inputKeys', input_namespaces: 'inputNamespaces', system_prompt: 'systemPrompt',
        output_key: 'outputKey', output_visibility: 'outputVisibility', input_sources: 'inputSources',
    },
    function: { function_version: 'version', output_key: 'outputKey', output_visibility: 'outputVisibility' },
};

/** `input` with the names the run of this kind reads. A field that has both names keeps the stored one. */
export function inStoredSpelling(kind: ScheduledJobRecord['type'], input: unknown): Input {
    const out: Input = { ...((input && typeof input === 'object' ? input : {}) as Input) };
    if (kind === 'agent_task' && !(out.taskTemplate as { title?: unknown } | undefined)?.title) {
        const built = agentTaskInput(out);
        return built.ok ? built.input : out;
    }
    for (const [sent, stored] of Object.entries(STORED_NAMES[kind] ?? {})) {
        if (out[stored] === undefined && out[sent] !== undefined) out[stored] = out[sent];
        delete out[sent];
    }
    return out;
}

/** A create body with the stored names, read from the names of the body alone. */
export function fromCreateBody(kind: ScheduledJobRecord['type'], body: Input): Input {
    const out: Input = { ...body };
    for (const [sent, stored] of Object.entries(STORED_NAMES[kind] ?? {})) out[stored] = body[sent];
    return out;
}
