/**
 * @file src/services/ai-jobs/internal/result-precheck.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AI job's start can tell about where its answer will land, before the model is
 *   paid for. The answer is written through the shared memory write (services/memory/write.ts), as
 *   the job's starter (starter.ts jobWriter), and that write refuses what any memory write refuses.
 *   A refusal there comes after the provider was paid, so every part of it that does not depend on
 *   the answer itself is asked here first, at the start, and refused with the same code:
 *
 *   - a result key that holds a record no AI job wrote, for a starter without the permission to write it;
 *   - an `organism.*` result key the starter may not write (services/place/namespace-access.ts);
 *   - a result key whose record, workspace or organism is archived (services/archive/archive.ts);
 *   - a schema lock on the key whose JSON type cannot take the answer the op produces (a text
 *     answer is a string, an image record and a JSON transcription are objects); a lock that could
 *     take it is checked against the real answer at the write;
 *   - a new key on an account at its key ceiling, and a new key on an account over its byte quota with
 *     no balance for what it would add (services/memory/ceilings.ts, services/quota/quota.ts).
 *
 *   The size of the answer cannot be known before the model answers, so the per-value ceiling stays
 *   at the write.
 * @structure ResultRefusal · resultWriteRefusal(deps, spec)
 * @usage
 *   const refusal = await resultWriteRefusal({ storage, config }, { ownerGhii, key, startedBy, op, json });
 *   if (refusal) throw new AiJobError(refusal.code, refusal.status, refusal.message);
 * @version-history
 *   2026-12-27 — The key limit is the account's own when the operator gave it one (consumer accounts phase 6).
 *   2026-12-27 — With quota.per_account the key limit is the whole account's (consumer accounts phase 5).
 *   2026-12-25 — The lock asked about is the one that governs the namespace the answer is written to.
 *   2026-12-22 — A result key that holds a record no AI job wrote needs memory:write of an app, and
 *     memory:write-as-owner of an agent in its owner's space (security review portion 33, F-2ab1206f01).
 *   2026-12-22 — The byte quota is asked for a new key only: a write that adds past the quota is refused
 *     (services/quota/quota.ts), and a replaced value may add nothing.
 *   2026-11-08 — The schema-type check skips the lock a CSM owns when the job's writer may not read that
 *     CSM, as the write does, so the refusal never names it (secaudit2026nov08b round 15).
 *   v1.0.0 — 2026-10-21 — Initial (secaudit 2026-10, ai-jobs/service.ts:writeResult): the organism
 *     check moved here from service.ts, and the archive, schema-type, key-count and quota checks were
 *     added so a job the write would refuse is refused before any cost.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';
import { checkOrganismNamespaceAccess } from '../../place/namespace-access.js';
import { isKeyArchived } from '../../archive-record/state.js';
import { checkMemoryQuota } from '../../quota/quota.js';
import { countsTogether, keysTogetherWords, memoryTotalsOf } from '../../quota-record/account-scope.js';
import { limitsFor } from '../../quota-record/own-limits.js';
import { aiRecordReplaceRefusal } from '../../ai/use-reach.js';
import { jobWriter } from '../starter.js';
import { csmLockHiddenFromWriter, writerAudienceAuth } from '../../csm/readers.js';
import { accountOfNamespace } from '../../schema-lock/account.js';
import type { AiJobStartedBy } from '../types.js';
import type { AiOp } from '../../ai-record/op.js';

export interface ResultRefusal { status: number; code: string; message: string; details?: Record<string, unknown> }

/** The JSON type of the answer an op writes, or null when it is not known before the model answers. */
function answerType(op: AiOp, json: boolean): 'string' | 'object' | null {
    if (op === 'image') return 'object';
    if (op === 'transcribe') return json ? 'object' : 'string';
    return json ? null : 'string';
}

/** A refusal for the result key, or null when nothing that can be known at the start refuses it. */
export async function resultWriteRefusal(
    deps: { storage: Storage; config: AimeatConfig },
    spec: { ownerGhii: string; key: string; startedBy?: AiJobStartedBy; op: AiOp; json?: boolean },
): Promise<ResultRefusal | null> {
    const { storage, config } = deps;
    const { ownerGhii, key } = spec;
    const where = `result_key "${key}"`;

    if (key.startsWith('organism.')) {
        const writer = jobWriter({ owner: ownerGhii, started_by: spec.startedBy });
        const refusal = await checkOrganismNamespaceAccess(deps, {
            principal: writer.principal, owner: localAccountName(writer.principal), roles: writer.roles, scopes: writer.scopes,
        }, key, 'write');
        if (refusal) return { status: refusal.status, code: refusal.code, message: `${where}: ${refusal.message}` };
    }

    const existing = await storage.getMemory(ownerGhii, key);
    // ai:use covers a new key and an earlier job's answer; replacing any other record of the owner
    // needs the permission a memory write needs (services/ai/use-reach.ts). Before the archive check,
    // so a caller without the permission is told nothing more about the record.
    const replaces = await aiRecordReplaceRefusal(deps, spec.startedBy, ownerGhii, key, existing);
    if (replaces) return { ...replaces, message: `${where}: ${replaces.message}` };
    const archived = existing?.archived ? { archived: true, level: 'record' } : await isKeyArchived(storage, key);
    if (archived.archived) {
        return { status: 409, code: 'ARCHIVED', message: `${where}: this ${archived.level ?? 'record'} is archived (read-only). Unarchive it, or name another key.` };
    }

    const want = answerType(spec.op, !!spec.json);
    if (want) {
        // As the write asks it: a CSM's own lock does not govern a writer that CSM's visibility refuses,
        // so it is neither named nor applied here (round 15).
        const writer = jobWriter({ owner: ownerGhii, started_by: spec.startedBy });
        const found = await storage.findApplicableSchema(key, accountOfNamespace(writer.targetGaii));
        const hidden = !!found && await csmLockHiddenFromWriter(storage, key, found.keyPattern, writerAudienceAuth(writer.principal, writer.targetGaii, writer.federated));
        const lock = hidden ? null : found;
        const declared = lock?.schemaJson?.type;
        const types = typeof declared === 'string' ? [declared] : Array.isArray(declared) ? declared.map(String) : null;
        if (lock && types && !types.includes(want)) {
            return {
                status: 422, code: 'SCHEMA_VALIDATION_FAILED',
                message: `${where} has a schema lock (${lock.keyPattern}) that takes ${types.join(' or ')}, and this job writes ${want === 'string' ? 'text' : 'an object'}. `
                    + (want === 'string' ? 'Start it with json: true, or name a key without the lock.' : 'Name a key without the lock.'),
            };
        }
    }

    if (!existing) {
        const count = countsTogether(config, ownerGhii) ? (await memoryTotalsOf({ storage, config }, ownerGhii)).keys : await storage.countMemory([ownerGhii]);
        const { memoryMaxKeysPerAgent } = await limitsFor({ storage, config }, ownerGhii);
        if (count >= memoryMaxKeysPerAgent) {
            return {
                status: 413, code: 'QUOTA_EXCEEDED',
                message: `${where} is a new key, and this account is at its memory key limit (${memoryMaxKeysPerAgent}). Name an existing key, or fold small keys into one record.${keysTogetherWords(config, ownerGhii)}`,
            };
        }
    }
    // A new key always adds to the account, so its first byte is asked about: at the quota it is refused.
    // An existing key may be replaced by a value that adds nothing, which passes over the quota too, so
    // that one is left to the write.
    const quota = await checkMemoryQuota(config, storage, ownerGhii, existing ? 0 : 1, 0);
    if (!quota.allowed) {
        return { status: 413, code: 'QUOTA_EXCEEDED', message: `${where}: ${quota.reason ?? 'the memory quota is used up.'}` };
    }
    return null;
}
