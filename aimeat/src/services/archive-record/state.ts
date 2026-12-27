/**
 * @file state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What is archived: the levels, the read of a key's, a record's and a workspace's
 *     archived state, and the role that may archive. The writes are in services/archive/archive.ts.
 * @structure ArchiveLevel · ArchiveTarget · isWorkspaceArchived · ArchivedState · isKeyArchived · RECOR
 * @usage import { ArchiveLevel } from '../archive-record/state.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from archive/archive.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';

/** What level a target sits at. The level fixes the key prefix archived and the `archivedRoot` stamp. */
export type ArchiveLevel = 'organism' | 'workspace' | 'space' | 'record';

export interface ArchiveTarget {
  level: ArchiveLevel;
  orgId: string;
  /** workspace id — required for `workspace`, `space`, `record`. */
  ws?: string;
  /** objectType namespace — required for `space`. */
  namespace?: string;
  /** the record/instance base key — required for `record` (absolute memory key). */
  key?: string;
}

/** Read a workspace's archived state from the registry (the marker, not the row scan). */
export async function isWorkspaceArchived(storage: Storage, orgId: string, ws: string): Promise<boolean> {
  const regKey = `organism.${orgId}.meta.workspaces`;
  const regItems = (await storage.listAllMemory({ prefix: regKey, limit: 1000, archived: 'include' })).items.filter(r => r.key === regKey);
  for (const rec of regItems) {
    const list = ((rec.value as { workspaces?: Array<{ id: string; archived?: boolean }> } | null)?.workspaces) ?? [];
    const e = list.find(w => w.id === ws);
    if (e) return e.archived === true;
  }
  return false;
}

export interface ArchivedState { archived: boolean; level?: ArchiveLevel; root?: string }

/**
 * WRITE GUARD — is a write/delete to `key` forbidden because the key, its workspace, or its organism is
 * archived (read-only)? Checks the cheap container markers first (organism column, workspace registry),
 * then the row itself when the writer's ownerGaii is known. A brand-new key under an archived
 * record-table/space is allowed (space archive seals existing content, not the namespace) — only
 * workspace/organism archive seals against new writes.
 */
export async function isKeyArchived(storage: Storage, key: string, ownerGaii?: string): Promise<ArchivedState> {
  const m = /^organism\.([^.]+)(?:\.w\.([^.]+))?/.exec(key);
  if (m) {
    const orgId = m[1];
    const ws = m[2];
    const org = await storage.getOrganism(orgId);
    if (org?.archived) return { archived: true, level: 'organism', root: `org:${orgId}` };
    if (ws && await isWorkspaceArchived(storage, orgId, ws)) return { archived: true, level: 'workspace', root: `ws:${orgId}/${ws}` };
  }
  if (ownerGaii) {
    const rec: MemoryRecord | null = await storage.getMemory(ownerGaii, key);
    if (rec?.archived) return { archived: true, level: 'record', root: rec.archivedRoot };
  }
  return { archived: false };
}

/** What a write to an archived record is told, on every surface. */
export const RECORD_ARCHIVED = 'This record is archived (read-only). Unarchive it before writing.';

/** The record a stored copy belongs to: its key without `.draft`, `.latest` or `.version.N`. */
export const recordBaseOf = (key: string): string => key.replace(/\.(?:draft|latest|version\.\d+)$/u, '');

/** Records asked per read: three keys each, well inside the bind limit of both providers. */
const RECORD_CHUNK = 1000;

/**
 * Which of these workspace records (base keys) are archived, whoever holds the copies. A record is
 * archived when a copy of it is and none is published and active: isKeyArchived reads one holder's row
 * of one key, so a publish by another member, or over a copy the reads leave out, saw nothing there and
 * wrote over it. With `draftHolder`, an archived draft of that holder counts too, because a write there
 * lands on that row.
 */
export async function archivedRecords(storage: Storage, bases: string[], draftHolder?: string): Promise<Set<string>> {
  const out = new Set<string>();
  const active = new Set<string>();
  const sealed = new Set<string>();
  const unique = [...new Set(bases)];
  for (let i = 0; i < unique.length; i += RECORD_CHUNK) {
    const rows = await storage.getMemoryByKeysAnyOwner(unique.slice(i, i + RECORD_CHUNK).flatMap(b => [b, `${b}.latest`, `${b}.draft`]));
    for (const r of rows) {
      const base = recordBaseOf(r.key);
      const isDraft = r.key.endsWith('.draft');
      if (r.archived) sealed.add(base);
      else if (!isDraft) active.add(base);
      if (r.archived && isDraft && r.ownerGaii === draftHolder) out.add(base);
    }
  }
  for (const base of sealed) if (!active.has(base)) out.add(base);
  return out;
}

/** archivedRecords for one record. */
export async function isRecordArchived(storage: Storage, base: string): Promise<boolean> {
  return (await archivedRecords(storage, [base])).has(base);
}

/** Who is asking to archive: the resolved principal and the bare account name it acts for. */
export interface ArchiveCaller { principal: string; ownerName: string }

/**
 * The caller's role in the organism, as the archive rule reads it: a principal listed among the
 * organism's own agents is a member; anyone else has the role their owner's active membership holds.
 * POST /v1/organisms/:id/archive and ctx.workspace.archiveRecords both ask this, so the creator-or-
 * admin rule is decided in one place.
 */
export async function archiveRoleOf(storage: Storage, organism: { id: string; agentGaiis: string[] }, who: ArchiveCaller): Promise<string | null> {
  if (who.principal && organism.agentGaiis.includes(who.principal)) return 'member';
  if (!who.ownerName) return null;
  const m = await storage.getMembership(organism.id, who.ownerName);
  return m && m.status === 'active' ? m.role : null;
}
