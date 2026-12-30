/**
 * @file src/services/place/archive-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an archive names (the organism, a workspace, a space or a record), checked for its
 *   level. The organism's archive operation and the publish gate both ask it.
 * @structure ArchiveLevel · ArchiveTarget · validateArchiveTarget(id, body)
 * @usage const v = validateArchiveTarget(organismId, body); if (!v.ok) refuse(v.msg);
 * @version-history
 *   2026-12-30 — ArchiveLevel and ArchiveTarget moved here from archive-record/state.ts, unchanged, so that
 *     state.ts can read the workspace registry with place/meta-read.ts (security review portion 98).
 *   2026-12-26 — Moved unchanged out of services/organism/archive-op.ts.
 */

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

/** The target of an archive, checked for its level. The key of a record must lie in its workspace. */
export function validateArchiveTarget(id: string, body: Record<string, unknown>): { ok: true; target: ArchiveTarget } | { ok: false; msg: string } {
  const level = body.level as ArchiveLevel;
  if (!['organism', 'workspace', 'space', 'record'].includes(level)) return { ok: false, msg: 'level must be organism|workspace|space|record' };
  const ws = typeof body.ws === 'string' ? body.ws : undefined;
  const namespace = typeof body.namespace === 'string' ? body.namespace : undefined;
  const key = typeof body.key === 'string' ? body.key : undefined;
  if ((level === 'workspace' || level === 'space' || level === 'record') && !ws) return { ok: false, msg: 'ws is required for workspace/space/record' };
  if (level === 'space' && !namespace) return { ok: false, msg: 'namespace is required for space' };
  if (level === 'record') {
    if (!key) return { ok: false, msg: 'key is required for record' };
    if (!key.startsWith(`organism.${id}.w.${ws}.`)) return { ok: false, msg: 'key must be inside organism.{id}.w.{ws}.' };
  }
  return { ok: true, target: { level, orgId: id, ws, namespace, key } };
}
