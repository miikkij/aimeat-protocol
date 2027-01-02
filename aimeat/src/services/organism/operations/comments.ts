/**
 * @file src/services/organism/operations/comments.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Comments / threads on workspace objects (records + documents). A comment targets one
 *   object by (ws, space, instanceId), may be anchored to part of a document (anchor.section or
 *   anchor.quote) or general (no anchor), and may reply to another comment (parentId) to thread.
 *   Memory-backed under `organism.{id}.w.{ws}.meta.comments.{space}~{instance}.{commentId}` — the
 *   meta.* prefix keeps comments OUT of the workspace read + content search. Read/write require the
 *   same workspace-level read authorization as the content (manifest gate). Shared by the REST
 *   routes and the MCP tools so the two surfaces stay identical.
 * @structure
 *   - canAccessWorkspaceComments(...) -- membership + workspace-read gate
 *   - addComment(...) / listComments(storage, reader, ...) -- create + read a target's thread
 *   - storedComment(row) / byCommentTime -- one stored comment, field by field, and the order of a thread
 *   - deleteComment(...) -- author or creator/admin removes one comment
 *   The key prefix and the removal of a row or a whole thread are ./comment-thread.ts.
 * @version-history
 *   2027-01-02 -- A comment an app writes under its grant names the app (writtenByApp).
 *   2026-12-30 -- The text is cut between characters (cutText). A stored comment is read field by
 *     field, so one of another form no longer ends the list (security review portion 98, V1-15).
 *   2026-12-27 -- addComment() asks the writer's storage limits before it stores, and throws CommentRefused
 *     when the comment does not fit (security review portion 72, item 10).
 *   2026-12-25 -- commentPrefix, removeCommentRow and removeDocumentThread moved unchanged to
 *     ./comment-thread.ts: the recycle bin's import of this file closed an import cycle.
 *   2026-12-23 -- A deleted comment's content risk entry stays with it while it is in the bin
 *     (content-risk/risk-keys.ts; security review portion 41).
 *   v1.6.0 -- 2026-12-16 -- removeDocumentThread(): the thread of a document whose last copy the bin
 *     sweep purged goes, by the same removal step deleteComment takes (removeCommentRow); it stayed
 *     for good (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   v1.5.0 -- 2026-11-21 -- addComment() takes the config and hands the comment to the content risk
 *     marks' shared-write point; deleteComment() removes the comment's marks.
 *   v1.4.0 -- 2026-10-08 -- addComment() and listComments() return each comment's `aiProvenanceId`,
 *     read from its row, so a reader of a thread can resolve how a comment was made (aiprov E8).
 *   v1.3.0 -- 2026-09-30 -- deleteComment(): moved out of the DELETE route so the new MCP tool
 *     aimeat_workspace_comment_delete runs the same checks. It also requires the workspace gate that
 *     reading and writing a comment require, so deleting one takes no less than writing one.
 *   v1.2.0 -- 2026-09-29 -- TARGET-082 V4: listComments takes the caller's ContentReader and returns
 *     only the comments it may see (reader.show on each comment record); a warning an AI reader was
 *     shown under rides on the comment as `classificationWarning`.
 *   v1.1.0 -- 2026-08-01 -- TARGET-058 Phase 8b: addComment() takes an optional `aiProvenanceId` and
 *     writes it onto the comment's memory row. A comment IS a memory record, so it already had the
 *     column — the id had nowhere to be passed in, which is a different problem with the same effect.
 *   v1.0.0 -- 2026-06-09 -- Initial: extracted so the MCP comment tools reuse the route logic.
 */
import { randomUUID } from 'node:crypto';
import type { Storage, OrganismRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { canReadWorkspace } from '../../place/access.js';
import { memoryTarget } from '../../classification/labels.js';
import type { ContentReader } from '../../classification/reader.js';
import { classificationWarningOf } from '../../classification/present-memory.js';
import { isOrganismOwner } from '../../place/owners.js';
import { contentRiskAfterWrite } from '../../content/risk-intake.js';
import { commentPrefix, removeCommentRow } from '../../place/comment-thread.js';
import { memoryCeilings } from '../../memory/ceilings.js';
import { heldWhenMeasured, memoryRoom, writeInRoom, type RoomWriter } from '../../quota/room.js';
import { checkMemoryQuotaAlarm } from '../../quota/alarm.js';
import { storeHeldProvenance } from '../../ai-provenance/provenance.js';
import { cutText, objectValue } from '../../../utils/stored-value.js';
import { textOfValue } from '../../../utils/value-text.js';
import type { AiProvenanceRecordRow, MemoryRecord } from '../../../storage/interface.js';
import { appOfWrite } from '../../app-record/app-space-identity.js';

/** A comment its writer's storage limit does not take: nothing was stored. */
export class CommentRefused extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'CommentRefused';
  }
}

export interface CommentAnchor { section?: string; quote?: string }
export interface WorkspaceComment {
  id: string; ws: string; space: string; instanceId: string;
  anchor: CommentAnchor | null; author: string; body: string;
  parentId: string | null; createdAt: string;
  /** Set on a listed comment when an AI reader was shown it under a warning classification. */
  classificationWarning?: { label: string; name: string; says: string };
  /** The provenance record of the body, read from the comment's row; null is UNSTATED. Never stored in the value. */
  aiProvenanceId?: string | null;
}

/**
 * Membership (active member or org agent) AND can read the workspace (manifest gate).
 * Thin alias over the shared {@link canReadWorkspace} gate — comment read/write require the SAME
 * workspace-level read authorization as the content, so the two never drift.
 */
export async function canAccessWorkspaceComments(
  storage: Storage, config: AimeatConfig, organism: OrganismRecord,
  callerSub: string | undefined, callerOwner: string | undefined, callerGaii: string, ws: string,
): Promise<boolean> {
  return canReadWorkspace(storage, config, organism, callerSub, callerOwner, callerGaii, ws);
}

function normaliseAnchor(anchor: unknown): CommentAnchor | null {
  if (!anchor || typeof anchor !== 'object') return null;
  const a = anchor as Record<string, unknown>;
  const section = typeof a.section === 'string' ? a.section.slice(0, 200) : undefined;
  const quote = typeof a.quote === 'string' ? a.quote.slice(0, 1000) : undefined;
  if (!section && !quote) return null;
  return { ...(section ? { section } : {}), ...(quote ? { quote } : {}) };
}

export async function addComment(
  storage: Storage, organismId: string, author: string,
  input: {
    ws: string; space: string; instanceId: string; body: string; anchor?: unknown; parentId?: unknown;
    /** TARGET-058: the provenance record describing this comment's body. Absent means UNSTATED. */
    aiProvenanceId?: string;
    /** The provenance records held back until the comment is stored (services/ai-provenance/provenance.ts `held`). */
    held?: AiProvenanceRecordRow[];
    /** The session that writes, for what may leave the bin to make room (services/quota/room.ts mayEndBinned). */
    writer?: RoomWriter;
  },
  /** For the storage limit, and for the content risk marks of a comment someone other than the workspace's owner writes. */
  config: AimeatConfig,
): Promise<WorkspaceComment> {
  const commentId = randomUUID();
  const now = new Date().toISOString();
  const comment: WorkspaceComment = {
    id: commentId, ws: input.ws, space: input.space, instanceId: input.instanceId,
    anchor: normaliseAnchor(input.anchor), author, body: cutText(input.body, 10000),
    parentId: typeof input.parentId === 'string' ? input.parentId : null, createdAt: now,
  };
  const key = `${commentPrefix(organismId, input.ws, input.space, input.instanceId)}${commentId}`;
  // The comment is a record of its writer, so it asks the writer's limits, as every other record they
  // write in a workspace does (Jouni, 2026-12-27). A comment that does not fit stores nothing.
  const deps = { storage, config };
  const measuredAt = performance.now();
  const fits = await memoryCeilings(deps, author, [{ key, value: comment }], new Map([[key, null]]));
  if (!fits.ok) throw new CommentRefused(fits.refusal.status, fits.refusal.code, fits.refusal.message);
  const writtenByApp = await appOfWrite(storage, config.nodeId);
  const room = memoryRoom(deps, author, fits.measured.addedBytes, input.writer ?? null, heldWhenMeasured(fits.measured, measuredAt));
  const landed = await writeInRoom(deps, room, () => storage.setMemory({
    key, ownerGaii: author, value: comment, visibility: 'private', tags: ['comment'],
    ...(input.aiProvenanceId ? { aiProvenanceId: input.aiProvenanceId } : {}),
    ...(writtenByApp ? { writtenByApp } : {}),
    ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  }));
  if (!landed.ok) throw new CommentRefused(413, 'QUOTA_EXCEEDED', landed.reason);
  if (input.held) await storeHeldProvenance(storage, input.held);
  void checkMemoryQuotaAlarm(config, storage, author, fits.measured);
  // A shared write: the comment's risk marks, when its author is not the workspace's owner
  // (content/risk-intake.ts decides that, off this call).
  contentRiskAfterWrite({ storage, config }, { kind: 'comment', org: organismId, ws: input.ws, key },
    { point: 'shared-write', writer: author, text: comment.body });
  return { ...comment, aiProvenanceId: input.aiProvenanceId ?? null };
}

export type DeleteCommentResult =
  | { ok: true }
  | { ok: false; status: 403 | 404; code: 'ACCESS_DENIED' | 'NOT_FOUND'; message: string };

/**
 * Delete one comment. The caller must reach the workspace (the same gate as reading and writing a
 * comment), and must be the comment's
 * author or the organism's creator or an admin. The admin test reads the caller's owner name, so an
 * admin's app or agent acting in their name may clean up a thread too; the permission word it needs
 * (organism:write) is enforced by the caller's route or MCP tool. The row is soft-deleted
 * (deleteMemory), as it always was.
 */
export async function deleteComment(
  storage: Storage, config: AimeatConfig, organism: OrganismRecord,
  caller: { sub: string | undefined; owner: string | undefined; gaii: string },
  target: { ws: string; space: string; instanceId: string; commentId: string },
): Promise<DeleteCommentResult> {
  if (!(await canAccessWorkspaceComments(storage, config, organism, caller.sub, caller.owner, caller.gaii, target.ws))) {
    return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'You cannot reach this workspace' };
  }
  const key = `${commentPrefix(organism.id, target.ws, target.space, target.instanceId)}${target.commentId}`;
  const scan = await storage.listAllMemory({ prefix: key, limit: 5 });
  const rec = scan.items.find(r => r.key === key);
  if (!rec) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Comment not found' };
  const isAuthor = rec.ownerGaii === caller.gaii;
  const isAdmin = !!caller.owner && (isOrganismOwner(organism, caller.owner) || organism.admins.includes(caller.owner));
  if (!isAuthor && !isAdmin) {
    return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the comment author or an organism admin can delete it' };
  }
  await removeCommentRow(storage, config, organism.id, target.ws, rec.ownerGaii, key);
  return { ok: true };
}

/**
 * A comment as its row holds it, or null when the value is no comment at all. The row is a memory record,
 * so its values can be of another form than addComment() stores: an id, an author or a time that is no
 * text is the row's own, a target that is no text names none, and a body that is no text is read as its
 * words.
 */
export function storedComment(row: MemoryRecord): WorkspaceComment | null {
  const c = objectValue(row.value);
  if (!c) return null;
  const text = (raw: unknown, otherwise: string) => (typeof raw === 'string' ? raw : otherwise);
  return {
    ...(c as unknown as WorkspaceComment),
    id: text(c.id, row.key.slice(row.key.lastIndexOf('.') + 1)), author: text(c.author, row.ownerGaii),
    space: text(c.space, ''), instanceId: text(c.instanceId, ''),
    body: textOfValue(c.body), createdAt: text(c.createdAt, row.createdAt),
  };
}

/** The order of a thread: oldest first. */
export const byCommentTime = (a: WorkspaceComment, b: WorkspaceComment): number => a.createdAt.localeCompare(b.createdAt);

export async function listComments(
  storage: Storage, reader: ContentReader, organismId: string, ws: string, space: string, instanceId: string,
): Promise<WorkspaceComment[]> {
  const { items } = await storage.listAllMemory({ prefix: commentPrefix(organismId, ws, space, instanceId), limit: 2000 });
  return (await reader.show(items, r => memoryTarget(r.ownerGaii, r.key)))
    .flatMap(r => {
      // An AI shown a warning-classified comment gets the warning on the comment itself.
      const w = classificationWarningOf(r);
      const c = storedComment(r);
      // The record of how the body was made lives on the row, so a reader can resolve its label.
      return c ? [{ ...c, aiProvenanceId: r.aiProvenanceId ?? null, ...(w ? { classificationWarning: w } : {}) }] : [];
    })
    .sort(byCommentTime);
}
