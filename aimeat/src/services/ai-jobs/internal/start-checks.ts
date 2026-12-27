/**
 * @file src/services/ai-jobs/internal/start-checks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a job is refused for before its record exists: the result key, the keys the node
 *   keeps for itself, the fields of its op, and the extension action its on_done names. The restart
 *   path asks the second and the third again (service.ts reclaimDeps).
 * @structure assertResultKey(key) · assertKeysInReach(spec) · assertOpFields(input) ·
 *   assertCallbackAllowed(storage, ownerGhii, extensionName, actionId)
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved out of service.ts by extraction, bodies unchanged, when that file
 *     reached the 800-line limit.
 */
import type { Storage } from '../../../storage/interface.js';
import { aiJobKeyRefusal } from '../../ai/job-keys.js';
import { localAccountName } from '../../../utils/gaii.js';
import { findExtension } from '../../component-address/address.js';
import { aiOpRefusal } from '../../ai-record/op.js';
import { AiJobError, type AiJobRecord, type StartAiJobInput } from '../types.js';

/**
 * Where an answer may land. `runAiJob` already refuses a foreign INPUT namespace at run time
 * (services/schedule/ai-job.ts) with the comment explaining why; this is the same check in
 * the other direction, on the write.
 */
export function assertResultKey(key: unknown): void {
    if (typeof key !== 'string' || !key.trim()) {
        throw new AiJobError('INVALID_BODY', 400, 'result_key is required.');
    }
    if (key.includes('::') || key.includes('@')) {
        throw new AiJobError('INVALID_BODY', 400,
            `result_key "${key}" names a namespace. A job writes into its own owner's namespace and nowhere else.`);
    }
}

/**
 * What a job reads into its prompt and where it writes its answer: none of the records the node
 * keeps for itself. The one rule both kinds of AI job ask (services/ai/job-keys.ts). Asked at the
 * start and again when a restart brings a queued job back, so a job stored before the rule is
 * held to it too; the prompt assembly asks once more at the read.
 */
export function assertKeysInReach(spec: { prompt_key?: string; input_keys?: string[]; result_key: string }): void {
    const refusal = aiJobKeyRefusal({ promptKey: spec.prompt_key, inputKeys: spec.input_keys, outputKey: spec.result_key });
    if (refusal) throw new AiJobError(refusal.code, refusal.status, refusal.message);
}

/**
 * The fields go with the op (op.ts): an unknown op, an image with no prompt or with `json`, a
 * transcription with no `audio_key`, and a field of one op given to another are refused. A pure
 * check, so it runs with the other pure checks at the top of the start.
 */
export function assertOpFields(input: StartAiJobInput | AiJobRecord): void {
    const why = aiOpRefusal(input);
    if (why) throw new AiJobError('INVALID_BODY', 400, why);
}

/**
 * A callback may name only an extension installed by the job's OWN owner.
 *
 * Same wording whichever way it fails, deliberately: which extensions exist is not a stranger's
 * business, so "no such extension" and "that one is somebody else's" must read the same.
 */
export async function assertCallbackAllowed(storage: Storage, ownerGhii: string, extensionName: string, actionId: string): Promise<void> {
    const ownerName = localAccountName(ownerGhii);
    const refuse = (): never => {
        throw new AiJobError('AI_JOB_CALLBACK_FORBIDDEN', 403,
            `on_done names an extension action this account cannot call: ${extensionName}/${actionId}.`);
    };
    if (!extensionName || !actionId) refuse();
    // The account's own first (services/component-address/address.ts), as the unattended run reads it.
    const ext = await findExtension(storage, extensionName, ownerName, 'manage');
    if (!ext) refuse();
    if (ext!.installedBy !== ownerName) refuse();
    if (!ext!.actions.some(a => a.id === actionId)) refuse();
}
