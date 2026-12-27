/**
 * @file src/services/place/archive-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an archive names (the organism, a workspace, a space or a record), checked for its
 *   level. The organism's archive operation and the publish gate both ask it.
 * @structure validateArchiveTarget(id, body)
 * @usage const v = validateArchiveTarget(organismId, body); if (!v.ok) refuse(v.msg);
 * @version-history
 *   2026-12-26 — Moved unchanged out of services/organism/archive-op.ts.
 */
import type { ArchiveLevel, ArchiveTarget } from '../archive-record/state.js';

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
