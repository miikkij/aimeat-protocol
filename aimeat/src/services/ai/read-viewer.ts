/**
 * @file src/services/ai/read-viewer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a model reads the owner scope FOR, and what that principal may hand it: the
 *   viewer the one AI input loader (services/ai-inputs/inputs.ts) holds a same-owner record or file to.
 *
 *   WHY. A key without a namespace is read across the owner scope, the owner and every agent and
 *   ecosystem app of theirs, which is the owner's own reach. An agent reading its owner's or a
 *   sibling's private record that way rides the human's ownership, which every other owner-scope
 *   read on this node refuses without memory:read-as-owner (services/owner-scope/scope-read.ts): the memory
 *   route, the MCP memory tools, the librarian, discovery and the workflow ai step. An AI job did not,
 *   so an agent with ai:use got the record back in the model's answer (secaudit 2026-10, r49), and an
 *   extension's ctx.ai.start did the same past the owner's 'installer' setting (v75).
 *
 *   WHO READS EVERYTHING. The owner in person, an app grant of the owner, and a principal holding
 *   memory:read-as-owner, exactly as readsAsOwner decides for the memory route. Everyone else reads
 *   their own records and files, the records whose visibility admits a same-owner reader, and the
 *   files authorizeRead admits them to (the guard GET /v1/pub and ctx.files ask).
 *
 *   WHAT THE ROUTE ASKS FIRST. The memory route asks memory:read before that reach applies, and the
 *   storage route storage:read. An app's identity is its owner's own, so the reach alone never stopped
 *   it: a viewer of an app grant carries the words it lacks (`lacks`, from services/ai/use-reach.ts), and
 *   a named record or file is refused with them, whether or not it exists, unless the same app made it. A
 *   public record passes, because anybody reads it without a permission.
 * @structure AiReadViewer · AiInputHiddenError · aiReadViewerOf(who, note?) · withoutWordRule(viewer) ·
 *   withoutRecordWord(viewer) · hiddenRecordError(key, viewer) · recordWordError(deps, viewer, key, record) ·
 *   fileWordError(storage, viewer, key, file) ·
 *   aiFileRefusal(storage, config, viewer, file) · noteRecordsReadAsOwner(viewer, records) ·
 *   noteFileReadAsOwner(storage, config, viewer, file)
 * @usage
 *   const viewer = aiReadViewerOf(job.started_by);
 *   const refusal = await aiFileRefusal(storage, config, viewer, meta);
 * @version-history
 *   2027-01-02 -- recordWordError takes no account of the app mark on an organism record: an app can have
 *     edited a part of it, and the rest is what others wrote.
 *   v1.4.0 -- 2026-12-30 -- noteRecordsReadAsOwner and noteFileReadAsOwner: an agent that gives a model what only
 *     memory:read-as-owner opened to it leaves the owner's feed line, as the memory route's reads do.
 *   v1.3.0 -- 2026-12-24 -- The viewer of an app grant carries memory:read when it lacks it, asked for a record
 *     its owner's space holds (recordWordError; security review portion 33, F-a2e515a103).
 *   v1.2.0 -- 2026-12-22 -- The viewer of an app grant carries the permission it lacks for a stored file of its
 *     owner, storage:read (security review portion 33, F-c06a8d99f2).
 *   v1.1.0 -- 2026-12-22 -- aiFileRefusal takes `noAudit`, for the adopt plan (services/app-space/internal/adopt-access.ts).
 *   v1.0.1 -- 2026-11-05 -- Moved unchanged from src/services/ai-read-viewer.ts to src/services/ai/read-viewer.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.0.0 -- 2026-10-22 -- Initial (secaudit 2026-10, r49, v75).
 */
import type { MemoryRecord, Storage, StorageFileRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isOwnerInPerson, parseGAII } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { READ_AS_OWNER_NOTE, READ_AS_OWNER_SCOPE, visibleToSameOwnerReader } from '../owner-scope/scope-read.js';
import { noteStandingUse } from '../ai-standing/use.js';
import { authorizeRead } from '../access-guard.js';
import { aiUseMissingWord, aiUseRefusal, madeBySameCaller, wroteTheRecord, type AiUseActor } from './use-reach.js';

/**
 * Who a model reads the owner scope for. `readsAll`: the owner in person, an app grant of the owner,
 * or a principal holding memory:read-as-owner. Everyone else reads their own records and what
 * visibility admits a same-owner reader (`owner`, `members`, `public`).
 */
export interface AiReadViewer {
  principal: string;
  /** The bare account name the principal acts for. */
  owner: string;
  readsAll: boolean;
  /** A session from another node. */
  federated?: boolean;
  /** Said after READ_AS_OWNER_NOTE in a refusal, when the reach was narrowed by something the owner can change. */
  note?: string;
  /** The permission this caller lacks for any record, and for any file, of its owner; absent when none is missing. */
  lacks?: { actor: AiUseActor; record?: string; file?: string };
}

/** A named input the viewer may not read. `code` and `status` are what an endpoint answers with. */
export class AiInputHiddenError extends Error {
  readonly code = 'SCOPE_DENIED';
  readonly status = 403;
  /** What the endpoint puts in `error.details` (the missing permission). */
  readonly details?: Record<string, unknown>;
  constructor(message: string, details?: Record<string, unknown>) {
    super(message);
    if (details) this.details = details;
  }
}

/**
 * The viewer for a principal's credential facts (an AI job's starter, or the principal an extension's
 * code reads as). Undefined in, undefined out: no viewer reads as before.
 */
export function aiReadViewerOf(
  who: { principal: string; owner: string; roles: readonly string[]; scopes: readonly string[]; federated?: boolean; app?: string | null } | undefined,
  note?: string,
): AiReadViewer | undefined {
  if (!who) return undefined;
  const readsAll = isOwnerInPerson(who) || who.roles.includes('app') || scopeIsCovered(who.scopes, READ_AS_OWNER_SCOPE);
  const record = aiUseMissingWord(who, 'read-record', who.principal);
  const file = aiUseMissingWord(who, 'read-file', who.principal);
  return {
    principal: who.principal, owner: who.owner, readsAll,
    ...(who.federated ? { federated: true } : {}),
    ...(note ? { note } : {}),
    ...(record || file ? { lacks: { actor: who, ...(record ? { record } : {}), ...(file ? { file } : {}) } } : {}),
  };
}

/**
 * The same viewer without the permission rule, for work the owner's app started before the node asked
 * it (a job stored before 2026-12-22). Undefined in, undefined out.
 */
export function withoutWordRule(viewer: AiReadViewer | undefined): AiReadViewer | undefined {
  if (!viewer?.lacks) return viewer;
  const rest = { ...viewer };
  delete rest.lacks;
  return rest;
}

/** The same viewer asked nothing for a record, for work the owner's app started before 2026-12-24. */
export function withoutRecordWord(viewer: AiReadViewer | undefined): AiReadViewer | undefined {
  if (!viewer?.lacks?.record) return viewer;
  const { actor, file } = viewer.lacks;
  return file ? { ...viewer, lacks: { actor, file } } : withoutWordRule(viewer);
}

/**
 * The refusal when the viewer lacks the permission that reads a record of its owner (memory:read), or
 * null. Asked with the record found, or null when there is none: both are refused alike, so the answer
 * says nothing about which keys exist. A public record and one the same app wrote pass. A record of an
 * organism does not pass on the app's mark: an app that appended to a shared document, or published a
 * draft, is its last writer, and the document holds what others wrote.
 */
export async function recordWordError(
  deps: { storage: Pick<Storage, 'getAppIdentityByApp'>; config: Pick<AimeatConfig, 'nodeId'> },
  viewer: AiReadViewer | undefined, key: string, record: Pick<MemoryRecord, 'writtenByApp' | 'visibility'> | null | undefined,
): Promise<AiInputHiddenError | null> {
  const lacks = viewer?.lacks;
  if (!lacks?.record) return null;
  if (record && (record.visibility === 'public' || (!key.startsWith('organism.') && await wroteTheRecord(deps, record, lacks.actor.app)))) return null;
  const refusal = aiUseRefusal(lacks.actor, lacks.record, `"${key}" names a memory record of the account, and the call would give it to an AI model.`);
  return new AiInputHiddenError(refusal.message, refusal.details);
}

/**
 * The refusal when the viewer lacks the permission that reads a stored file of its owner (storage:read),
 * or null. Asked with the file found, or null when there is none: both are refused alike, so the answer
 * says nothing about which keys exist. A file the same app made with an AI call passes.
 */
export async function fileWordError(
  storage: Pick<Storage, 'getAiProvenance'>, viewer: AiReadViewer | undefined, key: string,
  file: { aiProvenanceId?: string } | null | undefined,
): Promise<AiInputHiddenError | null> {
  const lacks = viewer?.lacks;
  if (!lacks?.file) return null;
  if (file && await madeBySameCaller(storage, file, lacks.actor)) return null;
  const refusal = aiUseRefusal(lacks.actor, lacks.file, `"${key}" names a stored file of the account, and the call would give it to an AI model.`);
  return new AiInputHiddenError(refusal.message, refusal.details);
}

/** The refusal for a record of the owner scope the viewer may not see. */
export function hiddenRecordError(key: string, viewer: AiReadViewer): AiInputHiddenError {
  return new AiInputHiddenError(`"${key}" is a record the owner or another of their agents keeps private, and ${viewer.principal} may not read it. `
    + READ_AS_OWNER_NOTE + (viewer.note ? ` ${viewer.note}` : ''));
}

/**
 * Why `viewer` may not hand this file to a model, or null when it may. No viewer, a viewer that reads
 * as the owner, and a file in the viewer's own storage pass; any other file is asked of authorizeRead
 * as the viewer, so a private file of the owner stays out. Takes the metadata (no bytes are read).
 */
export async function aiFileRefusal(
  storage: Storage,
  config: AimeatConfig,
  viewer: AiReadViewer | undefined,
  file: Pick<StorageFileRecord, 'key' | 'ownerGaii' | 'visibility' | 'groupId' | 'workspaceRef'>,
  /** `noAudit`: a plan over many files, which reads none; a refusal writes no consent audit row. */
  opts: { noAudit?: boolean } = {},
): Promise<string | null> {
  if (!viewer || viewer.readsAll || file.ownerGaii === viewer.principal) return null;
  const decision = await authorizeRead(storage, config, {
    ownerGaii: file.ownerGaii, accessorGaii: viewer.principal, resourceKey: `storage:${file.key}`,
    visibility: file.visibility, groupId: file.groupId, workspaceRef: file.workspaceRef,
    accessorSub: viewer.principal, accessorOwner: viewer.owner, action: 'read',
    ...(viewer.federated ? { accessorFederated: true } : {}), ...(opts.noAudit ? { noAudit: true } : {}),
  });
  if (decision.allowed) return null;
  return `The file "${file.key}" is one the owner keeps private, and ${viewer.principal} may not read it. `
    + READ_AS_OWNER_NOTE + (viewer.note ? ` ${viewer.note}` : '');
}

/**
 * Whether this viewer is an agent that reads as its owner on memory:read-as-owner, the one a read is
 * noted for. The owner in person, an app grant and an ecosystem app read without a line, as readsAsOwner has it.
 */
function readsOnTheWord(viewer: AiReadViewer | undefined): viewer is AiReadViewer {
  return !!viewer?.readsAll && !!parseGAII(viewer.principal);
}

/**
 * Note on the owner's feed (services/ai-standing/use.ts) that an agent gave a model a record that only
 * memory:read-as-owner opened to it. Its own records, and those the owner shows to their agents, need
 * no such permission and leave no line. Called at the read, because a viewer is also built to ask a
 * question that reads nothing.
 */
export function noteRecordsReadAsOwner(viewer: AiReadViewer | undefined, records: ReadonlyArray<Pick<MemoryRecord, 'ownerGaii' | 'visibility'>>): void {
  if (!readsOnTheWord(viewer)) return;
  if (records.some(r => !visibleToSameOwnerReader(r, viewer.principal))) noteStandingUse(viewer.principal, [READ_AS_OWNER_SCOPE]);
}

/** The same line for a stored file: only when the agent would be refused it without the permission. */
export async function noteFileReadAsOwner(
  storage: Storage, config: AimeatConfig, viewer: AiReadViewer | undefined, file: Parameters<typeof aiFileRefusal>[3],
): Promise<void> {
  if (!readsOnTheWord(viewer)) return;
  if (await aiFileRefusal(storage, config, { ...viewer, readsAll: false }, file, { noAudit: true })) noteStandingUse(viewer.principal, [READ_AS_OWNER_SCOPE]);
}
