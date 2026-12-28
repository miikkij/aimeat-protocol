/**
 * @file src/services/ai-jobs/internal/prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Turning what a caller asked for into the one string the model will actually see, and
 *   refusing it when that string is too big.
 *
 *   AN AGENT COULD GO AND READ WHAT IT NEEDED. This model cannot: the prompt string is everything it
 *   will ever see. So the records named in `input_keys` are read HERE and appended, labelled by key,
 *   and a MISSING record is stated out loud rather than left as a silence the model fills in with an
 *   invention. That sentence is not decoration — the first version of the workflow `ai` step asked
 *   the model to read three memory records it had no way to read, and it invented a whole product
 *   with every field plausible (engine-ai-step.ts v1.1.0). This is that fix, in the other place that
 *   needed it.
 *
 *   THE SIZE CAP IS THE REAL BRAKE. One memory value may be 1024 kB, so an unbounded assembly is
 *   megabytes of live heap held for the whole call, multiplied by however many jobs are running. The
 *   socket is nothing next to it.
 *
 *   NOTHING THE NODE KEEPS FOR ITSELF IS READ. Everything read here goes to the provider, so a
 *   `prompt_key` or an `input_keys` entry naming a credential record or a key the node acts on is
 *   refused before the first read (services/ai/job-keys.ts). The start refuses it too; this is the
 *   read itself, which a restart reaches without passing the start.
 * @structure assembleJobPrompt(deps, reader, ownerGhii, spec, viewer?) → string (throws RESERVED_KEY, SCOPE_DENIED, AI_JOB_PROMPT_TOO_LARGE)
 * @usage const prompt = await assembleJobPrompt({ storage, config }, reader, ownerGhii, job, jobReadViewer(job));
 * @version-history
 *   v1.6.0 -- 2026-12-28 -- The records are read for `models`, the models the job's call may use (security review
 *     portion 89).
 *   v1.5.0 -- 2026-12-24 -- An input held for its content risk marks is named as left out, and a held
 *     prompt_key is refused 409 CONTENT_HELD (ai-inputs/inputs.ts).
 *   v1.4.0 -- 2026-12-22 -- The size cap is asked while the records are read, and a key named twice is read
 *     and given once (security review portion 33, F-588f132b4b).
 *   v1.3.0 -- 2026-10-22 -- `viewer`: a prompt_key or input key naming a record the owner or a
 *     sibling agent keeps private is refused 403 SCOPE_DENIED with READ_AS_OWNER_NOTE for a starter
 *     that does not read as the owner (secaudit 2026-10, r49).
 *   v1.2.0 — 2026-09-29 — The records are read through readAiRecords (services/ai-inputs.ts) with a
 *     classification reader: the owner scope as before, plus the credential mask and useForAi
 *     (TARGET-082). assembleJobPrompt takes the reader.
 *   v1.1.1 — 2026-09-26 — The owner's account name comes from localAccountName (utils/gaii.ts), which
 *     keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-09-26 — Refuses, before the first read, a prompt_key or input key naming a record
 *     the node keeps for itself (secaudit 2026-09: 573704db10ed).
 *   v1.0.0 — 2026-08-31 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { aiJobKeyRefusal } from '../../ai/job-keys.js';
import { readAiRecords, AiInputHeldError, HELD_LEFT_OUT, type AiInputRecord } from '../../ai-inputs/inputs.js';
import { AiInputHiddenError, type AiReadViewer } from '../../ai/read-viewer.js';
import type { ContentReader } from '../../classification/reader.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { AiJobError } from '../types.js';

export interface PromptSpec {
    prompt?: string;
    prompt_key?: string;
    input_keys?: string[];
}

const asText = (value: unknown): string =>
    typeof value === 'string' ? value : JSON.stringify(value, null, 2);

/**
 * Build the whole prompt, and refuse it if the result is over the node's cap.
 *
 * `prompt_key` names a record holding the prompt text, so changing a prompt is a memory write rather
 * than a code change. A record whose value is an object carrying `prompt` is accepted too, which is
 * the shape a prompt record usually has once it grows a title.
 */
export async function assembleJobPrompt(
    deps: { storage: Storage; config: AimeatConfig },
    reader: ContentReader,
    ownerGhii: string,
    spec: PromptSpec,
    viewer?: AiReadViewer,
    models?: ModelsOfCall,
): Promise<string> {
    const { config } = deps;

    const kept = aiJobKeyRefusal({ promptKey: spec.prompt_key, inputKeys: spec.input_keys });
    if (kept) throw new AiJobError(kept.code, kept.status, kept.message);

    // The one loader of what a model reads (services/ai-inputs/inputs.ts): owner scope, the credential mask
    // and the classification check, before the model is called. With a viewer (starter.ts
    // jobReadViewer), a same-owner record it may not read refuses the job here, with the permission
    // that would admit it, instead of reaching the model.
    const readOwnerRecord = async (key: string): Promise<Partial<AiInputRecord>> => {
        try {
            return (await readAiRecords(deps, reader, ownerGhii, [{ key }], { capability: 'text', models }, viewer))[0] ?? {};
        } catch (err) {
            if (err instanceof AiInputHiddenError) throw new AiJobError(err.code, err.status, err.message, undefined, err.details);
            throw err;
        }
    };

    let prompt = typeof spec.prompt === 'string' ? spec.prompt : '';

    if (spec.prompt_key) {
        const { value, held } = await readOwnerRecord(spec.prompt_key);
        if (held) {
            const refused = new AiInputHeldError(spec.prompt_key);
            throw new AiJobError(refused.code, refused.status, refused.message);
        }
        const fromRecord = typeof value === 'string'
            ? value
            : (value && typeof value === 'object' && typeof (value as { prompt?: unknown }).prompt === 'string'
                ? (value as { prompt: string }).prompt
                : '');
        if (!fromRecord) {
            throw new AiJobError('INVALID_BODY', 400, `prompt_key "${spec.prompt_key}" holds no prompt text.`);
        }
        prompt = fromRecord;
    }

    if (!prompt) {
        throw new AiJobError('INVALID_BODY', 400, 'A job needs prompt or prompt_key.');
    }

    // Refused as soon as the parts read so far are over the cap, so a long list of large records is
    // never held in memory whole. `readAll`: false while records are still unread.
    const refuseOverCap = (bytes: number, readAll: boolean): void => {
        if (bytes <= config.aiJobMaxPromptBytes) return;
        const mb = (n: number) => `${(n / 1_048_576).toFixed(2)} MB`;
        throw new AiJobError('AI_JOB_PROMPT_TOO_LARGE', 413,
            `The prompt and its inputs came to ${readAll ? '' : 'at least '}${mb(bytes)}; the limit on this node is ${mb(config.aiJobMaxPromptBytes)}. Read fewer records, or read a smaller one.`);
    };

    if (spec.input_keys?.length) {
        const parts: string[] = [];
        let read = Buffer.byteLength(prompt, 'utf8');
        // A key named twice is one record: read once and given to the model once.
        for (const key of new Set(spec.input_keys)) {
            refuseOverCap(read, false);
            const { value, held } = await readOwnerRecord(key);
            // The missing case, stated. Copied deliberately, wording and all, from the workflow ai
            // step: a model asked to use a record it cannot see will make one up, and every field of
            // the invention will look right.
            parts.push(held
                ? `### ${key}\n${HELD_LEFT_OUT}`
                : value === undefined
                ? `### ${key}\n(no such record — do not invent its contents)`
                : `### ${key}\n${asText(value)}`);
            read += Buffer.byteLength(parts[parts.length - 1], 'utf8');
        }
        prompt += `\n\n---\nINPUT DATA. This is the whole of what you have been given; anything not\nstated here is unknown, and unknown is reported, never filled in.\n\n${parts.join('\n\n')}\n`;
    }

    refuseOverCap(Buffer.byteLength(prompt, 'utf8'), true);
    return prompt;
}
