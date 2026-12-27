/**
 * @file src/services/ai/use-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `ai:use` ALONE lets a caller read and replace in the owner's space: the one decision
 *   every AI code path asks (security review portion 33, F-c06a8d99f2, F-a2e515a103, F-2ab1206f01,
 *   F-3b733d9785).
 *
 *   `ai:use` is the permission to spend the owner's AI. An AI call also names stored content: a file or a
 *   memory record the model reads, a storage key or a memory key the answer is written to. Each of those
 *   has a permission of its own on its own route, and an AI call asks the same one:
 *
 *     a stored file the model reads           storage:read
 *     a memory record the model reads         memory:read
 *     a stored file the answer replaces       storage:write
 *     a memory record the answer replaces     memory:write (an agent in its owner's space: memory:write-as-owner)
 *
 *   WHO IS ASKED. An app grant, whose identity IS the owner's own, so no comparison of identities can
 *   stop it: all four. An agent: only the two replacements, and only in its owner's space; what it reads
 *   there is decided by the viewer rule (services/ai/read-viewer.ts, memory:read-as-owner). The owner in
 *   person, a caller in its own namespace, and a run with no starter recorded (ctx.ai in an extension, a
 *   chain) are asked nothing.
 *
 *   WHAT NEEDS NO WORD. Text and data: URLs in the request, a public record, a new key, a file or a picture the same app
 *   or agent made with an AI call (its provenance record, stamped by this node), a record the same app
 *   wrote (MemoryRecord.writtenByApp), and a record an earlier AI job or AI schedule wrote, so a job that
 *   runs every day to one key keeps working.
 * @structure AiUseAct · AiUseActor · AiUseRefusal · aiUseMissingWord() · aiUseRefusal() · madeBySameCaller() ·
 *   wroteTheRecord() · aiFileReplaceRefusal() · aiRecordReplaceRefusal()
 * @usage
 *   const refusal = await aiRecordReplaceRefusal(deps, actor, ownerGhii, key, existing);
 *   if (refusal) throw new AiJobError(refusal.code, refusal.status, refusal.message, undefined, refusal.details);
 * @version-history
 *   v1.1.0 -- 2026-12-24 -- An app asks memory:read for a record the model reads (F-a2e515a103). Until now an
 *     app grant read its owner's records as an AI input on ai:use alone.
 *   v1.0.0 -- 2026-12-22 -- Initial (security review portion 33).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { scopeIsCovered, WRITE_AS_OWNER_SCOPE } from '../../utils/scope-coverage.js';
import { stableIdOfAppRef } from '../app-record/app-space-identity.js';
import { allowAddressFor, serviceAsk } from '../permission-ask.js';

/** What an AI call does with stored content it names. */
export type AiUseAct = 'read-file' | 'read-record' | 'replace-file' | 'replace-record';

/** Who asks, from the verified credential or from what a stored job kept of it. Never from a request body. */
export interface AiUseActor {
  /** The resolved identity: for an app grant, the owner's own GHII. */
  principal: string;
  roles: readonly string[];
  scopes: readonly string[];
  /** The app an app grant names (`owner/file.html`). */
  app?: string | null;
  /** A session from another node. */
  federated?: boolean;
}

/** A refusal in the shape a route, an MCP tool and a job record all carry. */
export interface AiUseRefusal {
  status: 403;
  code: 'SCOPE_DENIED';
  message: string;
  /** `required_scopes`, and for an agent `allow_url` and `one_press`, as a scope refusal on a route answers. */
  details: Record<string, unknown>;
}

const APP_WORD: Readonly<Record<AiUseAct, string>> = {
  'read-file': 'storage:read', 'read-record': 'memory:read', 'replace-file': 'storage:write', 'replace-record': 'memory:write',
};

const isAppGrant = (actor: AiUseActor): boolean => actor.roles.includes('app');

/** The permission this act needs beside `ai:use` in `namespace` and the caller does not hold, or null. */
export function aiUseMissingWord(actor: AiUseActor | undefined, act: AiUseAct, namespace: string): string | null {
  if (!actor || isOwnerInPerson(actor)) return null;
  let word: string;
  if (isAppGrant(actor)) word = APP_WORD[act];
  else {
    if (act === 'read-file' || act === 'read-record' || namespace === actor.principal) return null;
    word = act === 'replace-file' ? 'storage:write' : WRITE_AS_OWNER_SCOPE;
  }
  return scopeIsCovered([...actor.scopes], word) ? null : word;
}

/**
 * The refusal for a missing word, worded for who can add it: an app's author, whose `aimeat-scopes`
 * decide what the person is asked at sign-in, or an agent's owner, who allows it with one press.
 * `what` is the first sentence: what the call named and would do.
 */
export function aiUseRefusal(actor: AiUseActor, word: string, what: string, baseUrl?: string): AiUseRefusal {
  const need = `${what} The permission to use AI does not cover that; it needs "${word}" as well. `;
  if (isAppGrant(actor)) {
    return {
      status: 403, code: 'SCOPE_DENIED', details: { required_scopes: [word] },
      message: `${need}The app's author adds ${word} to the app's <meta name="aimeat-scopes"> (keeping the scopes it already asks for) and `
        + 'publishes it again; the person approves the permission at their next sign-in.',
    };
  }
  const ask = serviceAsk(actor.principal, [word], baseUrl);
  const address = baseUrl ? allowAddressFor(baseUrl, actor.principal, [word]) : null;
  return {
    status: 403, code: 'SCOPE_DENIED', details: { required_scopes: [word], ...(address ?? {}) },
    message: need + (ask?.text ?? 'Ask the owner to give this agent the permission.'),
  };
}


/**
 * Whether the same app or agent made this file with an AI call: the file names a provenance record this
 * node stamped when it watched the model answer (services/ai/settlement.ts), and that record names the
 * app (`generator.pipeline`, the app the grant named) or the agent (`principal`). A statement the writer
 * made itself (`stampedBy: 'principal'`) proves nothing here. A node that keeps no provenance records
 * (AIMEAT_AI_PROVENANCE=false, a local node only) knows no maker, and asks the word: a tag on the file
 * would not do, because a caller that may write files writes its tags.
 */
export async function madeBySameCaller(
  storage: Pick<Storage, 'getAiProvenance'>, file: { aiProvenanceId?: string }, actor: AiUseActor,
): Promise<boolean> {
  if (!file.aiProvenanceId) return false;
  const row = await storage.getAiProvenance(file.aiProvenanceId);
  // The node also stamps an undeclared write and a copy, where it watched no model.
  if (row?.record.attestation?.stampedBy !== 'node' || row.record.attestation.observed !== true) return false;
  return isAppGrant(actor) ? !!actor.app && row.record.generator?.pipeline === actor.app : row.principal === actor.principal;
}

/** Whether the app this caller is wrote the record's current value (MemoryRecord.writtenByApp, set by the memory write). */
export async function wroteTheRecord(
  deps: { storage: Pick<Storage, 'getAppIdentityByApp'>; config: Pick<AimeatConfig, 'nodeId'> },
  record: Pick<MemoryRecord, 'writtenByApp'>, app: string | null | undefined,
): Promise<boolean> {
  if (!record.writtenByApp || !app) return false;
  return await stableIdOfAppRef(deps.storage, deps.config.nodeId, app) === record.writtenByApp;
}

/** Why this caller may not put new bytes at `key` in `holder`'s files, or null. A new key needs no word. */
export async function aiFileReplaceRefusal(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'baseUrl'> }, actor: AiUseActor | undefined, holder: string, key: string,
): Promise<AiUseRefusal | null> {
  const word = aiUseMissingWord(actor, 'replace-file', holder);
  if (!word || !actor) return null;
  const existing = await deps.storage.getStorageFileMeta(holder, key);
  if (!existing || await madeBySameCaller(deps.storage, existing, actor)) return null;
  return aiUseRefusal(actor, word, `storage_key "${key}" already holds a file, and the picture would replace it.`, deps.config.baseUrl);
}

/** A record an AI job (services/ai-jobs/internal/write-result.ts) or an AI schedule wrote, by the tags those writers set. */
function anAiAnswer(record: Pick<MemoryRecord, 'tags'>): boolean {
  const tags = record.tags ?? [];
  return tags.includes('ai-job-result') || (tags.includes('scheduler') && (tags.includes('ai-output') || tags.includes('ai-function-output')));
}

/**
 * Why this caller may not replace the record at `key` in `namespace` with an AI answer, or null.
 * `existing` is the record there now: none is a new key, which `ai:use` covers.
 */
export async function aiRecordReplaceRefusal(
  deps: { storage: Pick<Storage, 'getAppIdentityByApp'>; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'> },
  actor: AiUseActor | undefined, namespace: string, key: string,
  existing: Pick<MemoryRecord, 'tags' | 'writtenByApp'> | null | undefined,
): Promise<AiUseRefusal | null> {
  const word = aiUseMissingWord(actor, 'replace-record', namespace);
  if (!word || !actor || !existing || anAiAnswer(existing)) return null;
  if (isAppGrant(actor) && await wroteTheRecord(deps, existing, actor.app)) return null;
  return aiUseRefusal(actor, word, `"${key}" already holds a record that no AI job wrote, and the answer would replace it.`, deps.config.baseUrl);
}
